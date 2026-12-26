import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import type { Env } from './types'
import { fetchFeed } from './feed'
import { addFeed } from './ingest'
import { integer } from './params'
import { publicUrl } from './http'
import { authorized } from './security'
import { refreshAll } from './refresh'
import { backfillSubjects, backfillTelegraph, backfillTorrents, pushPending, rebuildPages, renderPreview } from './push'
import { pickTorrent, searchNyaaDebug } from './nyaa'
import { summarizeBlurbDebug } from './ai'
import { renderAtom } from './atom'
import { queryTerms } from './title'
import { resolveSubject, searchSubjects, subjectDetail } from './subject'
import { ensureDetail } from './bangumi'
import { runJob } from './jobs'
import { refreshMetadata } from './maintenance'
import { matchesEtag } from './cache'

const app = new Hono<{ Bindings: Env }>()
app.use('/api/*',bodyLimit({maxSize:16384,onError:c=>c.json({error:'request too large'},413)}))

app.use('*',async(c,next)=>{
  c.header('X-Content-Type-Options','nosniff')
  c.header('Referrer-Policy','no-referrer')
  c.header('X-Frame-Options','DENY')
  c.header('Permissions-Policy','camera=(), microphone=(), geolocation=()')
  if(c.req.path.startsWith('/api/'))c.header('Cache-Control','no-store')
  if(!['GET','HEAD'].includes(c.req.method)){
    if(!await authorized(c.req.header('authorization'),c.env.ADMIN_TOKEN))return c.json({error:'unauthorized'},401)
    const origin=c.req.header('origin')
    if(origin&&origin!==new URL(c.req.url).origin)return c.json({error:'origin not allowed'},403)
    if(Number(c.req.header('content-length')??0)>16384)return c.json({error:'request too large'},413)
  }
  await next()

  c.res.headers.set('X-Content-Type-Options','nosniff')
  c.res.headers.set('Referrer-Policy','no-referrer')
  c.res.headers.set('X-Frame-Options','DENY')
  c.res.headers.set('Permissions-Policy','camera=(), microphone=(), geolocation=()')
})
app.onError((error,c)=>{console.error(JSON.stringify({event:'request_error',path:c.req.path,type:error.name}));return c.json({error:'请求失败，请稍后重试'},500)})
app.use('*',async(c,next)=>{
  const path=c.req.path
  if(c.req.method!=='GET'||!path.startsWith('/feed/')||typeof caches==='undefined')return next()
  const key=new Request(c.req.url,{method:'GET'})
  const hit=await caches.default.match(key)
  if(hit){if(matchesEtag(c.req.header('if-none-match'),hit.headers.get('etag')))return new Response(null,{status:304,headers:hit.headers});return new Response(hit.body,hit)}
  await next()
  if(c.res.status===200)c.executionCtx.waitUntil(caches.default.put(key,c.res.clone()))
})

app.get('/', async c => {
  const [feeds, items] = await Promise.all([
    c.env.DB.prepare('SELECT COUNT(*) AS n FROM feeds').first<{ n: number }>(),
    c.env.DB.prepare('SELECT COUNT(*) AS n FROM items').first<{ n: number }>(),
  ])
  return c.json({ ok: true, service: 'rss-worker', feeds: feeds?.n ?? 0, items: items?.n ?? 0 })
})
app.get('/api/admin/status',async c=>{
  if(!await authorized(c.req.header('authorization'),c.env.ADMIN_TOKEN))return c.json({error:'unauthorized'},401)
  const [counts,items,runs]=await Promise.all([
    c.env.DB.prepare('SELECT CASE WHEN pushed_at IS NOT NULL THEN \'sent\' ELSE push_status END AS status,COUNT(*) AS n FROM items GROUP BY status').all<{status:string;n:number}>(),
    c.env.DB.prepare("SELECT id,title,push_status,push_error,attempts,push_next_at FROM items WHERE pushed_at IS NULL ORDER BY fetched_at DESC LIMIT 50").all(),
    c.env.DB.prepare('SELECT * FROM job_runs ORDER BY started_at DESC LIMIT 10').all(),
  ])
  return c.json({counts:Object.fromEntries((counts.results??[]).map(r=>[r.status,r.n])),items:items.results??[],runs:runs.results??[]})
})
app.post('/api/items/:id/retry',async c=>{
  const body=await c.req.json<{acknowledgeUnknown?:boolean}>().catch(()=>({acknowledgeUnknown:false}))
  const row=await c.env.DB.prepare('SELECT push_status FROM items WHERE id=? AND pushed_at IS NULL').bind(c.req.param('id')).first<{push_status:string}>()
  if(!row)return c.json({error:'pending item not found'},404)
  if(row.push_status==='unknown'&&body.acknowledgeUnknown!==true)return c.json({error:'verify the message was not delivered before retrying'},409)
  const result=await c.env.DB.prepare("UPDATE items SET push_status='pending',push_claim=NULL,push_next_at=0,push_error=NULL,attempts=0 WHERE id=? AND push_status IN ('failed','unknown','retry') AND pushed_at IS NULL").bind(c.req.param('id')).run()
  return c.json({ok:result.meta.changes>0})
})
app.post('/api/items/:id/subject',async c=>{
  const body=await c.req.json<{subjectId?:number}>().catch(()=>({subjectId:0}))
  if(!Number.isSafeInteger(body.subjectId)||Number(body.subjectId)<1)return c.json({error:'invalid subjectId'},400)
  const exists=await c.env.DB.prepare('SELECT id FROM items WHERE id=?').bind(c.req.param('id')).first()
  if(!exists)return c.json({error:'item not found'},404)
  const subject=await subjectDetail(body.subjectId!)
  if(!subject)return c.json({error:'Bangumi subject unavailable'},502)
  await c.env.DB.prepare("UPDATE items SET subject_id=?,subject_name=?,cover_url=?,blurb=?,bgm_json=NULL,match_method='manual',match_locked=1,matched_at=?,updated_at=? WHERE id=?")
    .bind(subject.id,subject.name_cn||subject.name||'',subject.images?.large??subject.images?.common??null,subject.summary??null,Date.now(),Date.now(),c.req.param('id')).run()
  await ensureDetail(c.env,{id:c.req.param('id'),subject_id:subject.id,bgm_json:null})
  return c.json({ok:true})
})

app.get('/api/feeds', async c => {
  const rows = await c.env.DB.prepare(
    'SELECT id, title, last_fetch_at, disabled FROM feeds ORDER BY created_at DESC',
  ).all()
  return c.json({ feeds: rows.results ?? [] })
})

app.post('/api/feeds', async c => {
  if (!await authorized(c.req.header('authorization'), c.env.ADMIN_TOKEN)) return c.json({ error: 'unauthorized' }, 401)
  const body = await c.req.json<{ url?: unknown; title?: unknown; history?: boolean }>().catch(() => ({} as {url?:unknown;title?:unknown;history?:boolean}))
  if (typeof body.url !== 'string' || body.url.length>2048) return c.json({error:'need a valid URL'},400)
  const customTitle = typeof body.title === 'string' ? body.title.trim().slice(0, 100) : undefined
  let url: string
  try {url=publicUrl(body.url.trim()).toString()} catch {return c.json({error:'need a public http(s) URL'},400)}
  try {
    const res = await fetchFeed(url)
    if (res.notModified || !res.feed) return c.json({ error: 'feed returned 304 on first fetch' }, 502)
    const feed = res.feed
    const result=await addFeed(c.env,url,feed,res.etag,res.lastModified,body.history===true,customTitle)
    return c.json({ok:true,...result,title:customTitle || feed.title})
  } catch (error) {
    return c.json({ error: error instanceof Error ? error.message : String(error) }, 502)
  }
})

app.delete('/api/feeds/:id', async c => {
  if (!await authorized(c.req.header('authorization'), c.env.ADMIN_TOKEN)) return c.json({ error: 'unauthorized' }, 401)
  const id = c.req.param('id')
  await c.env.DB.batch([
    c.env.DB.prepare('DELETE FROM items WHERE feed_id = ?').bind(id),
    c.env.DB.prepare('DELETE FROM feeds WHERE id = ?').bind(id),
  ])
  return c.json({ ok: true })
})

app.get('/api/items', async c => {
  const feedId = c.req.query('feed')
  const limit = integer(c.req.query('limit'),50,200)
  const before=c.req.query('before')??''
  const [stamp,cursorId]=before.split(':')
  const time=Number(stamp)
  if(before && (!Number.isSafeInteger(time)||!cursorId||cursorId.length>100)) return c.json({error:'invalid cursor'},400)
  const fields='id,feed_id,title,link,COALESCE(published_at,fetched_at) AS published_at,subject_id,subject_name,cover_url,summary,torrent_name'
  const cursor=before?' AND (COALESCE(published_at,fetched_at) < ? OR (COALESCE(published_at,fetched_at)=? AND id<?))':''
  const stmt = feedId
    ? c.env.DB.prepare(`SELECT ${fields} FROM items WHERE feed_id=?${cursor} ORDER BY COALESCE(published_at,fetched_at) DESC,id DESC LIMIT ?`).bind(feedId,...(before?[time,time,cursorId]:[]),limit)
    : c.env.DB.prepare(`SELECT ${fields} FROM items WHERE 1=1${cursor} ORDER BY COALESCE(published_at,fetched_at) DESC,id DESC LIMIT ?`).bind(...(before?[time,time,cursorId]:[]),limit)
  const rows = await stmt.all()
  const last=rows.results?.[rows.results.length-1]
  return c.json({ items: rows.results ?? [], next:rows.results?.length===limit&&last?`${last.published_at}:${last.id}`:null })
})

app.get('/feed/:id', async c => {
  const id = c.req.param('id').replace(/\.xml$/, '')
  const feed = await c.env.DB.prepare('SELECT id, title, site_url FROM feeds WHERE id = ?').bind(id).first<{ id: string; title: string | null; site_url: string | null }>()
  if (!feed) return c.text('not found', 404)
  const items = await c.env.DB.prepare(
    'SELECT id, title, link, published_at, summary,fetched_at,updated_at FROM items WHERE feed_id = ? ORDER BY published_at DESC,id DESC LIMIT 50',
  ).bind(id).all<{ id: string; title: string; link: string | null; published_at: number | null; summary: string | null }>()
  const xml=renderAtom(feed,items.results??[],c.env.PAGE_BASE??new URL(c.req.url).origin)
  const hash=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(xml))
  const etag='"'+[...new Uint8Array(hash)].map(b=>b.toString(16).padStart(2,'0')).join('')+'"'
  const headers={'content-type':'application/atom+xml; charset=utf-8','cache-control':'public, max-age=120, must-revalidate',etag}
  const unchanged=matchesEtag(c.req.header('if-none-match'),etag)
  return new Response(unchanged?null:xml,{status:unchanged?304:200,headers})
})

app.get('/api/cover', async c => {
  if (!await authorized(c.req.header('authorization'), c.env.ADMIN_TOKEN)) return c.json({ error: 'unauthorized' }, 401)
  const q = c.req.query('q') ?? ''
  const terms = queryTerms(q)
  const matched = await resolveSubject(q)
  const hits = await searchSubjects(terms[0] ?? q, 6)
  return c.json({
    terms,
    matched,
    candidates: hits.map(hit => ({ id: hit.id, name: hit.name, name_cn: hit.name_cn, score: hit.score })),
  })
})

app.get('/api/preview', async c => {
  if (!await authorized(c.req.header('authorization'), c.env.ADMIN_TOKEN)) return c.json({ error: 'unauthorized' }, 401)
  const limit = integer(c.req.query('limit'),3,10)
  const rows = await c.env.DB.prepare(
    `SELECT i.id, i.title, i.link, i.summary, i.published_at, i.subject_id, i.subject_name, i.cover_url, i.blurb, i.attempts, i.telegraph_url, i.bgm_json,
            f.title AS feed_title
     FROM items i JOIN feeds f ON f.id = i.feed_id
     ORDER BY i.published_at DESC LIMIT ?`,
  ).bind(limit).all()
  return c.json({ messages: (rows.results ?? []).map(row => renderPreview(row as never)) })
})

app.post('/api/refresh', async c => {
  if (!await authorized(c.req.header('authorization'), c.env.ADMIN_TOKEN)) return c.json({ error: 'unauthorized' }, 401)
  const limit = integer(c.req.query('limit'),5,10)
  const result = await runJob(c.env,'refresh',()=>refreshAll(c.env))
  const pushed = await runJob(c.env,'push',()=>pushPending(c.env,Math.min(limit,2)))
  return c.json({ ok: true, ...result, pushed })
})

app.post('/api/push', async c => {
  if (!await authorized(c.req.header('authorization'), c.env.ADMIN_TOKEN)) return c.json({ error: 'unauthorized' }, 401)
  const limit = integer(c.req.query('limit'),1,10)
  const pushed = await runJob(c.env,'push',()=>pushPending(c.env,Math.min(limit,2)))
  return c.json({ ok: true, pushed })
})

app.post('/api/subjects', async c => {
  if (!await authorized(c.req.header('authorization'), c.env.ADMIN_TOKEN)) return c.json({ error: 'unauthorized' }, 401)
  const limit = integer(c.req.query('limit'),5,10)
  const result = await runJob(c.env,'subjects',()=>backfillSubjects(c.env,Math.min(limit,2)))
  return c.json({ ok: true, ...result })
})

app.get('/api/telegraph', async c => {
  if (!await authorized(c.req.header('authorization'), c.env.ADMIN_TOKEN)) return c.json({ error: 'unauthorized' }, 401)
  const rows = await c.env.DB.prepare(
    'SELECT id, title, subject_name, telegraph_url FROM items WHERE telegraph_url IS NOT NULL ORDER BY published_at DESC LIMIT 20',
  ).all()
  return c.json({ enabled: Boolean(c.env.TELEGRAPH_TOKEN), pages: rows.results ?? [] })
})

app.post('/api/telegraph', async c => {
  if (!await authorized(c.req.header('authorization'), c.env.ADMIN_TOKEN)) return c.json({ error: 'unauthorized' }, 401)
  if (!c.env.TELEGRAPH_TOKEN) return c.json({ error: '缺少 TELEGRAPH_TOKEN' }, 400)
  const limit = integer(c.req.query('limit'),5,10)
  const result = await runJob(c.env,'telegraph',()=>backfillTelegraph(c.env,Math.min(limit,2)))
  return c.json({ ok: true, ...result })
})

app.post('/api/rebuild', async c => {
  if (!await authorized(c.req.header('authorization'), c.env.ADMIN_TOKEN)) return c.json({ error: 'unauthorized' }, 401)
  const limit = integer(c.req.query('limit'),5,10)
  const offset = integer(c.req.query('offset'),0,10000,0)
  const result = await runJob(c.env,'telegraph',()=>rebuildPages(c.env,Math.min(limit,2),offset))
  return c.json({ ok: true, ...result })
})

app.post('/api/torrents', async c => {
  if (!await authorized(c.req.header('authorization'), c.env.ADMIN_TOKEN)) return c.json({ error: 'unauthorized' }, 401)
  const limit = integer(c.req.query('limit'),5,10)
  const offset = integer(c.req.query('offset'),0,10000,0)
  const id = (c.req.query('id') ?? '').trim() || undefined
  const result = await runJob(c.env,'torrents',()=>backfillTorrents(c.env,Math.min(limit,1),offset,id))
  return c.json({ ok: true, ...result })
})

app.get('/api/nyaa', async c => {
  if (!await authorized(c.req.header('authorization'), c.env.ADMIN_TOKEN)) return c.json({ error: 'unauthorized' }, 401)
  const q = (c.req.query('q') ?? '').trim()
  if (!q) return c.json({ error: 'missing q' }, 400)
  const result = await searchNyaaDebug(q)
  return c.json({ q, via: result.via, error: result.error, count: result.items.length, candidates: result.items.slice(0, 4), picked: pickTorrent(result.items, [q]) })
})

app.get('/api/ai', async c => {
  if (!await authorized(c.req.header('authorization'), c.env.ADMIN_TOKEN)) return c.json({ error: 'unauthorized' }, 401)
  const title = (c.req.query('title') ?? '测试动画').trim()
  const text = (c.req.query('text') ?? '').trim()
  const model = (c.req.query('model') ?? '').trim()
  if (!text) return c.json({ error: 'missing text' }, 400)
  if (model && !/^@cf\/[a-z0-9._/-]+$/i.test(model)) return c.json({ error: 'invalid model' }, 400)
  return c.json(await summarizeBlurbDebug(c.env, { title, blurb: text }, model || undefined))
})

app.get('/magnet', c => {
  const xt = (c.req.query('xt') ?? '').trim()
  if (!/^[a-z0-9]{32,40}$/i.test(xt)) return c.json({ error: 'bad xt' }, 400)
  const name = (c.req.query('n') ?? '').trim()
  const query = name ? `&dn=${encodeURIComponent(name)}` : ''
  return c.redirect(`magnet:?xt=urn:btih:${xt}${query}`, 302)
})

app.get('/health', c => c.json({ ok: true }))
app.all('*', c => c.json({ error: 'not found' }, 404))

export default {
  fetch: app.fetch,
  async scheduled(event: ScheduledController, env: Env, ctx: ExecutionContext) {
    ctx.waitUntil((async () => {
      for(const [kind,work] of [
        ['refresh',()=>refreshAll(env)],
        ['push',()=>pushPending(env,1)],

        ...(Math.floor(event.scheduledTime/1200000)%2===0
          ? [['metadata',()=>refreshMetadata(env)] as const]
          : [['torrents',()=>backfillTorrents(env,1)] as const]),
      ] as const){try{await runJob(env,kind,work as ()=>Promise<unknown>)}catch{}}
    })())
  },
}
