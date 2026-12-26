import type { Env } from './types'
import { ensureDetail, parseDetail, saveAiSummary, type BgmDetail } from './bangumi'
import { summarizeBlurb } from './ai'
import { BangumiTransientError, resolveSubject } from './subject'
import { publishPage } from './telegraph'
import { queryTerms, identityKey, explicitSeason, isMovieHint } from './title'
import { findTorrent, type Torrent } from './nyaa'
import { cleanBlurb, clip, clipSentence, escapeHtml, extractTags, formatStamp } from './text'
import { boundedFetch, retryAfterMs, safeLink } from './http'

export interface PushResult {
  sent: number
  skipped: string | null
  error?: string

  deferred?: number
}

export interface PendingRow {
  id: string
  title: string
  link: string | null
  summary: string | null
  published_at: number | null
  feed_title: string | null
  subject_id: number | null
  subject_name: string | null
  cover_url: string | null
  blurb: string | null
  attempts: number | null
  telegraph_url: string | null
  bgm_json: string | null
  torrent_id: number | null
  torrent_name: string | null
  torrent_url: string | null
  torrent_magnet: string | null
  message_id?: number | null
  markup_attempts?: number
}

interface Enriched {

  title: string
  body: string | null
  cover: string | null
  rating: number

  subjectId?: number | null

  torrent?: Torrent | null
}

function fallbackTitle(raw: string): string {
  const terms = queryTerms(raw)
  return terms.length > 0 ? terms[terms.length - 1] : raw
}

function tagsOf(row: PendingRow, detail: BgmDetail | null): string[] {
  if (detail && detail.tags.length > 0) return detail.tags
  return extractTags(row.title)
}

function formatHashtag(raw: string, maxLen = 32): string {
  const cleaned = raw
    .normalize('NFKC')
    .replace(/^#+/, '')
    .replace(/[^\p{L}\p{N}_]+/gu, '_')
    .replace(/^_+|_+$/g, '')
  if (!cleaned) return ''
  const chars = [...cleaned]
  const body = (chars.length > maxLen ? chars.slice(0, maxLen).join('') : cleaned).replace(/_+$/g, '')
  return body ? `#${body}` : ''
}

function formatBody(raw: string | null, limit: number): string {
  if (!raw || limit <= 0) return ''
  const lines = raw.split(/\r?\n+/).map(l => l.trim()).filter(Boolean)
  if (lines.length > 1 && raw.length <= limit) {
    return `\n\n${lines.map(l => escapeHtml(l)).join('\n')}`
  }
  return `\n\n${escapeHtml(clipSentence(raw, limit))}`
}

function render(
  row: PendingRow,
  enriched: Enriched,
  detail: BgmDetail | null,
  summaryLimit: number,
  titleLimit: number,
  tags: string[] = extractTags(row.title),
): string {
  const feed = escapeHtml(clip(row.feed_title ?? 'RSS', 40))
  const stamp = formatStamp(row.published_at)
  const head = stamp ? `<b>${feed}</b>  <i>${escapeHtml(stamp)}</i>` : `<b>${feed}</b>`
  const title = escapeHtml(clip(enriched.title, titleLimit))
  const meta = detail?.meta
  const rating = enriched.rating || meta?.score || 0
  const metaLine = [
    clip(meta?.platform ?? '',40),
    meta?.episodes ? `全 ${meta.episodes} 话` : '',
    clip(meta?.date ?? '',20),
    rating > 0 ? `★ ${rating.toFixed(1)}` : '',
  ].filter(Boolean).join(' · ')
  const cleanBody = cleanBlurb(enriched.body)
  const body = formatBody(cleanBody, summaryLimit)
  const titleTag = formatHashtag(enriched.title, 48)
  const seen = new Set<string>()
  const allTags: string[] = []
  for (const candidate of [titleTag, ...tags.map(tag => formatHashtag(tag, 24))]) {
    if (!candidate) continue
    const key = candidate.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    allTags.push(candidate)
    if (allTags.length >= 7) break
  }
  const tagLine = allTags.length > 0
    ? `\n\n${allTags.map(tag => escapeHtml(tag)).join(' ')}`
    : ''
  const metaBlock = metaLine ? `\n<i>${escapeHtml(metaLine)}</i>` : ''
  const pack = enriched.torrent?.name
    ? `\n<i>📦 ${escapeHtml(clip(enriched.torrent.name, 110))}</i>`
    : ''
  return `${head}\n────────────\n<b>${title}</b>${metaBlock}${pack}${body}${tagLine}`
}

export function renderPreview(row: PendingRow): string {
  const detail = parseDetail(row.bgm_json)
  return render(row, {
    title: row.subject_name ?? fallbackTitle(row.title),
    body: detail?.aiSummary ?? cleanBlurb(row.blurb),
    cover: row.cover_url,
    rating: 0,
  }, detail, 320, 140, tagsOf(row, detail))
}

interface InlineLink {
  text: string
  url: string
}

function telegraphLink(telegraphUrl: string | null | undefined): string {
  const url = safeLink(telegraphUrl)
  if (!url) return ''
  try {
    const host = new URL(url).hostname.toLowerCase()
    return host === 'telegra.ph' || host === 'graph.org' ? url : ''
  } catch {
    return ''
  }
}

function keyboard(links: InlineLink[]): { inline_keyboard: InlineLink[][] } {
  return { inline_keyboard: links.length > 0 ? [links] : [] }
}

const PHOTO_CAPTION_LIMIT = 1024
const PHOTO_MAX_BYTES = 5 * 1024 * 1024
const SEND_GAP_MS = 1200

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms))
}

async function resolveTorrent(env: Env, row: PendingRow, names: string[]): Promise<Torrent | null> {
  if (row.torrent_id && row.torrent_name && row.torrent_url) {
    return {
      id: row.torrent_id,
      name: row.torrent_name,
      url: row.torrent_url,
      magnet: row.torrent_magnet ?? undefined,
      page: `https://nyaa.si/view/${row.torrent_id}`,
    }
  }
  const terms = [...new Set([...names, ...queryTerms(row.title)].map(term => term.trim()).filter(Boolean))]
  const found = await findTorrent(terms.slice(0,2))
  const now = Date.now()
  if (!found) {
    await env.DB.prepare('UPDATE items SET torrent_attempts = COALESCE(torrent_attempts, 0) + 1, torrent_checked_at = ? WHERE id = ?')
      .bind(now, row.id)
      .run()
    return null
  }
  await env.DB.prepare('UPDATE items SET torrent_id = ?, torrent_name = ?, torrent_url = ?, torrent_magnet = ?, torrent_attempts = COALESCE(torrent_attempts, 0) + 1, torrent_checked_at = ? WHERE id = ?')
    .bind(found.id, found.name, found.url, found.magnet ?? null, now, row.id)
    .run()
  return found
}

export async function enrich(
  env: Env,
  row: PendingRow,
  options?: { throwOnTransientError?: boolean },
): Promise<Enriched> {
  if (row.subject_id) {
    const title = row.subject_name ?? fallbackTitle(row.title)
    const torrent = cachedTorrent(row)
    return { title, body: cleanBlurb(row.blurb), cover: row.cover_url, rating: 0, subjectId: row.subject_id, torrent }
  }
  const key=JSON.stringify([queryTerms(row.title).map(t=>identityKey(t)),explicitSeason(row.title),isMovieHint(row.title),2])
  const cache=await env.DB.prepare('SELECT result_json FROM subject_matches WHERE key=? AND expires_at>?').bind(key,Date.now()).first<{result_json:string|null}>()
  const matched=cache ? (cache.result_json?JSON.parse(cache.result_json):null) : await resolveSubject(row.title, { throwOnTransientError: true })
  if(!cache)await env.DB.prepare('INSERT INTO subject_matches(key,result_json,expires_at) VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET result_json=excluded.result_json,expires_at=excluded.expires_at')
    .bind(key,matched?JSON.stringify(matched):null,Date.now()+(matched?30*86400000:3600000)).run()
  if (!matched) {
    const title = fallbackTitle(row.title)
    const torrent = cachedTorrent(row)
    return { title, body: null, cover: null, rating: 0, subjectId: null, torrent }
  }
  const cleanSummary = cleanBlurb(matched.summary)
  await env.DB.prepare('UPDATE items SET subject_id = ?, subject_name = ?, cover_url = ?, blurb = ?, match_method=?, matched_at=? WHERE id = ?')
    .bind(matched.id, matched.displayTitle, matched.cover, cleanSummary, matched.via,Date.now(),row.id)
    .run()
  const torrent = cachedTorrent(row)
  return {
    title: matched.displayTitle || fallbackTitle(row.title),
    body: cleanSummary,
    cover: matched.cover,
    rating: matched.score,
    subjectId: matched.id,
    torrent,
  }
}

function pagePath(url: string): string | null {
  const slug = url.split('/').pop()
  return slug ? decodeURIComponent(slug) : null
}

async function publishTelegraph(
  env: Env,
  row: PendingRow,
  enriched: Enriched,
  detail: BgmDetail | null,
  forcePath: string | null = null,
): Promise<string | null> {
  if (row.telegraph_url && !forcePath) return row.telegraph_url
  if (!env.TELEGRAPH_TOKEN) return null
  const url = await publishPage(env, {
    title: enriched.title,
    author: env.TELEGRAPH_AUTHOR ?? 'VCB-Studio',
    feedTitle: row.feed_title ?? 'RSS',
    publishedAt: row.published_at,
    rating: enriched.rating || detail?.meta.score || 0,
    summary: enriched.body,
    cover: enriched.cover,
    tags: tagsOf(row, detail),
    originalLink: row.link,
    detail,
    torrent: enriched.torrent ?? cachedTorrent(row),
    path: forcePath,
  })
  if (!url) return null
  await env.DB.prepare('UPDATE items SET telegraph_url = ? WHERE id = ?').bind(url, row.id).run()
  return url
}

async function ensurePage(
  env: Env,
  row: PendingRow,
  enriched: Enriched,
  detail: BgmDetail | null,
  forcePath: string | null = null,
): Promise<string | null> {
  return (await publishTelegraph(env, row, enriched, detail, forcePath)) ?? row.link
}

async function fetchCover(coverUrl: string): Promise<{ bytes: ArrayBuffer; type: string } | null> {
  try {
    const res = await boundedFetch(coverUrl, {}, {timeoutMs:8000,maxBytes:PHOTO_MAX_BYTES,allow:u=>u.protocol==='https:'&&u.hostname==='lain.bgm.tv'})
    if (!res.ok) return null
    const type = (res.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase()
    if (!/^image\/(jpeg|jpg|png|webp)$/.test(type)) return null
    const bytes = await res.arrayBuffer()
    if (bytes.byteLength === 0 || bytes.byteLength > PHOTO_MAX_BYTES) return null
    return { bytes, type }
  } catch {
    return null
  }
}

async function sendPhoto(
  env: Env,
  base: string,
  row: PendingRow,
  enriched: Enriched,
  detail: BgmDetail | null,
  cover: { bytes: ArrayBuffer; type: string },
  links: InlineLink[],
  tags: string[],
): Promise<Response> {
  const safeCaption = captionFor(row,enriched,detail,tags)
  const form = new FormData()
  form.set('chat_id', env.PUSH_CHAT_ID ?? '')
  if (links.length > 0) form.set('reply_markup', JSON.stringify(keyboard(links)))
  form.set('caption', safeCaption)
  form.set('parse_mode', 'HTML')
  if (env.PUSH_THREAD_ID) form.set('message_thread_id', String(Number(env.PUSH_THREAD_ID)))
  const ext = cover.type.includes('png') ? 'png' : cover.type.includes('webp') ? 'webp' : 'jpg'
  form.set('photo', new Blob([cover.bytes], { type: cover.type }), `cover.${ext}`)
  return boundedFetch(`${base}/bot${env.TG_TOKEN}/sendPhoto`, {
    method: 'POST',
    body: form,
    signal: AbortSignal.timeout(20000),
  })
}

async function sendText(env: Env, base: string, row: PendingRow, enriched: Enriched, detail: BgmDetail | null, links: InlineLink[], tags: string[]): Promise<Response> {
  const payload: Record<string, unknown> = {
    chat_id: env.PUSH_CHAT_ID,
    text: messageFor(row,enriched,detail,tags),
    parse_mode: 'HTML',
    disable_web_page_preview: true,
    link_preview_options: { is_disabled: true },
  }
  if (env.PUSH_THREAD_ID) payload.message_thread_id = Number(env.PUSH_THREAD_ID)
  if (links.length > 0) payload.reply_markup = keyboard(links)
  return boundedFetch(`${base}/bot${env.TG_TOKEN}/sendMessage`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(15000),
  })
}

async function deliver(
  env: Env,
  base: string,
  row: PendingRow,
  enriched: Enriched,
  detail: BgmDetail | null,
  cover: { bytes: ArrayBuffer; type: string } | null,
  links: InlineLink[],
  tags: string[],
): Promise<Response | 'timeout'> {
  try {return cover ? await sendPhoto(env,base,row,enriched,detail,cover,links,tags) : await sendText(env,base,row,enriched,detail,links,tags)}
  catch {return 'timeout'}
}

function cachedTorrent(row: PendingRow): Torrent | null {
  return row.torrent_id && row.torrent_name && row.torrent_url
    ? {id:row.torrent_id,name:row.torrent_name,url:row.torrent_url,page:`https://nyaa.si/view/${row.torrent_id}`,magnet:row.torrent_magnet??undefined}:null
}

export function captionFor(row: PendingRow, enriched: Enriched, detail: BgmDetail | null, tags: string[]): string {

  for(let budget=420;budget>=0;budget-=30){
    const value=render(row,{...enriched,body:budget?enriched.body:null},detail,budget,90,tags)
    if(value.length<=PHOTO_CAPTION_LIMIT)return value
  }
  return `<b>${escapeHtml(clip(enriched.title,90))}</b>`
}

export function messageFor(row:PendingRow,enriched:Enriched,detail:BgmDetail|null,tags:string[]):string{
  for(let budget=600;budget>=0;budget-=60){const value=render(row,{...enriched,body:budget?enriched.body:null},detail,budget,140,tags);if(value.length<=4096)return value}
  return `<b>${escapeHtml(clip(enriched.title,140))}</b>`
}

const SELECT_COLUMNS = `i.id, i.title, i.link, i.summary, i.published_at, i.subject_id, i.subject_name,i.message_id,i.markup_attempts,
            i.cover_url, i.blurb, i.attempts, i.telegraph_url, i.bgm_json,
            i.torrent_id, i.torrent_name, i.torrent_url, i.torrent_magnet, f.title AS feed_title`

export async function pushPending(env: Env, limit = 1): Promise<PushResult> {
  if (env.PUSH_ENABLED !== 'true') return {sent:0,skipped:'PUSH_ENABLED 未开启'}
  if (!env.TG_TOKEN || !env.PUSH_CHAT_ID) return {sent:0,skipped:'缺少 TG_TOKEN / PUSH_CHAT_ID'}
  const now=Date.now()
  await env.DB.batch([
    env.DB.prepare("UPDATE items SET push_status='pending',push_claim=NULL WHERE push_status='processing' AND push_lease_until<?").bind(now),
    env.DB.prepare("UPDATE items SET push_status='unknown',push_claim=NULL,push_error='Delivery interrupted; verify before retry' WHERE push_status='sending' AND push_lease_until<?").bind(now),
  ])
  const rows=await env.DB.prepare(
    `SELECT ${SELECT_COLUMNS} FROM items i JOIN feeds f ON f.id=i.feed_id
     WHERE i.pushed_at IS NULL AND i.push_status IN ('pending','retry') AND i.push_next_at<=? AND f.disabled=0
     ORDER BY i.published_at ASC,i.id ASC LIMIT ?`
  ).bind(now,limit).all<PendingRow>()
  const base=(env.TG_PROXY??'https://api.telegram.org').replace(/\/$/,'')
  let sent=0,deferred=0
  const errors:string[]=[]
  for(const row of rows.results??[]){
    const claim=crypto.randomUUID()
    const claimed=await env.DB.prepare(
      "UPDATE items SET push_status='processing',push_claim=?,push_lease_until=?,attempts=attempts+1 WHERE id=? AND pushed_at IS NULL AND push_status IN ('pending','retry') AND push_next_at<=? RETURNING id"
    ).bind(claim,Date.now()+600000,row.id,Date.now()).first()
    if(!claimed)continue
    let sending=false
    try {
      const enriched=await enrich(env,row,{throwOnTransientError:true})
      const subjectId=row.subject_id??enriched.subjectId??null
      let detail=await ensureDetail(env,{...row,subject_id:subjectId})
      const cover=enriched.cover?await fetchCover(enriched.cover):null
      const telegraphUrl=row.telegraph_url??(env.TELEGRAPH_TOKEN?await publishTelegraph(env,row,enriched,detail):null)
      let pushBody=detail?.aiSummary??null
      if(!pushBody && enriched.body && env.AI){
        pushBody=await summarizeBlurb(env,{title:enriched.title,blurb:enriched.body,detail})
        if(pushBody && detail)detail=await saveAiSummary(env,{id:row.id,subject_id:subjectId},detail,pushBody)
      }
      const messageEnriched=pushBody?{...enriched,body:pushBody}:enriched
      const links:InlineLink[]=[]
      const detailUrl=telegraphLink(telegraphUrl)
      if(detailUrl)links.push({text:'详情',url:detailUrl})
      const ready=await env.DB.prepare("UPDATE items SET push_status='sending',push_lease_until=? WHERE id=? AND push_claim=? AND push_status='processing' RETURNING id")
        .bind(Date.now()+120000,row.id,claim).first()
      if(!ready)continue
      sending=true
      const res=await deliver(env,base,row,messageEnriched,detail,cover,links,tagsOf(row,detail))
      if(res==='timeout')throw new Error('Delivery outcome unknown; verify before retry')
      const payload=await res.json() as {ok?:boolean;result?:{message_id?:number};description?:string;error_code?:number;parameters?:{retry_after?:number}}
      if(payload.ok===true && res.ok && Number.isSafeInteger(payload.result?.message_id)){
        const sentAt=Date.now()
        await env.DB.prepare("UPDATE items SET pushed_at=?,push_status='sent',message_id=?,markup_at=CASE WHEN ? THEN ? ELSE markup_at END,push_claim=NULL,push_error=NULL WHERE id=? AND push_claim=?")
          .bind(sentAt,payload.result!.message_id!,enriched.torrent?1:0,sentAt,row.id,claim).run()
        sent++
      }else{
        const status=payload.error_code??res.status
        const retry=status===429||status>=500
        const attempts=(row.attempts??0)+1
        const delay=Math.max(Number(payload.parameters?.retry_after??0)*1000,retryAfterMs(res.headers.get('retry-after')),Math.min(86400000,60000*2**Math.min(attempts,8)))
        const message=(payload.description??`HTTP ${res.status}`).replaceAll(env.TG_TOKEN,'[redacted]').slice(0,300)
        await env.DB.prepare('UPDATE items SET push_status=?,push_next_at=?,push_error=?,push_claim=NULL WHERE id=? AND push_claim=?')
          .bind(retry&&attempts<8?'retry':'failed',Date.now()+delay,message,row.id,claim).run()
        errors.push(message)
      }
    }catch(error){
      const message=(error instanceof Error?error.message:String(error)).replaceAll(env.TG_TOKEN,'[redacted]').slice(0,300)
      const attempts=(row.attempts??0)+1
      await env.DB.prepare('UPDATE items SET push_status=?,push_next_at=?,push_error=?,push_claim=NULL WHERE id=? AND push_claim=?')
        .bind(sending?'unknown':attempts>=8?'failed':'retry',Date.now()+Math.min(86400000,60000*2**Math.min(attempts,8)),message,row.id,claim).run()
      deferred++
      errors.push(message)
    }
    if((rows.results?.length??0)>1)await sleep(SEND_GAP_MS)
  }
  return {sent,skipped:null,deferred,...(errors.length?{error:errors[0]}:{})}
}

export interface BackfillResult {
  created: number
  items: Array<{ id: string; title: string; url: string | null }>
}

export interface RebuildResult {
  rebuilt: number
  items: Array<{ id: string; title: string; url: string | null; error?: string }>
}

export interface TorrentBackfillResult {
  resolved: number
  items: Array<{ id: string; title: string; torrent: Torrent | null }>
}

async function loadRow(env: Env, where: string, limit: number, order = 'DESC', offset = 0): Promise<PendingRow[]> {
  const rows = await env.DB.prepare(
    `SELECT ${SELECT_COLUMNS}
     FROM items i JOIN feeds f ON f.id = i.feed_id
     WHERE ${where} AND f.disabled = 0
     ORDER BY i.published_at ${order} LIMIT ? OFFSET ?`,
  ).bind(limit, offset).all<PendingRow>()
  return rows.results ?? []
}

export async function backfillTelegraph(env: Env, limit = 10): Promise<BackfillResult> {
  const items: BackfillResult['items'] = []
  let created = 0
  for (const row of await loadRow(env, 'i.telegraph_url IS NULL', limit)) {
    const enriched = await enrich(env, row)

    const detail = await ensureDetail(env, { ...row, subject_id: row.subject_id ?? enriched.subjectId ?? null })
    const url = await ensurePage(env, row, enriched, detail)
    if (url && url !== row.link) created += 1
    items.push({ id: row.id, title: enriched.title, url })
  }
  return { created, items }
}

export async function backfillTorrents(env: Env, limit = 5, offset = 0, id?: string): Promise<TorrentBackfillResult> {
  const items: TorrentBackfillResult['items'] = []
  let resolved = 0
  const rows = id
    ? await env.DB.prepare(
        `SELECT ${SELECT_COLUMNS} FROM items i JOIN feeds f ON f.id = i.feed_id WHERE i.id = ?`,
      ).bind(id).all<PendingRow>()
    : await env.DB.prepare(
        `SELECT ${SELECT_COLUMNS}
         FROM items i JOIN feeds f ON f.id = i.feed_id
          WHERE ((i.torrent_url IS NULL AND COALESCE(i.torrent_attempts, 0) < 20)
            OR (i.message_id IS NOT NULL AND i.torrent_url IS NOT NULL AND i.markup_at IS NULL AND i.markup_attempts<5 AND i.markup_next_at<=?)) AND f.disabled = 0
         ORDER BY COALESCE(i.torrent_checked_at, 0) ASC LIMIT ? OFFSET ?`,
      ).bind(Date.now(),limit, offset).all<PendingRow>()
  for (const row of rows.results ?? []) {
    const title = row.subject_name ?? fallbackTitle(row.title)
    const torrent = await resolveTorrent(env, row, [title])
    if(torrent&&row.message_id){
      let updated=false
      const slug=row.telegraph_url?pagePath(row.telegraph_url):null
      if(slug&&env.TELEGRAPH_TOKEN){
        try{
          const enriched=await enrich(env,{...row,torrent_id:torrent.id,torrent_name:torrent.name,torrent_url:torrent.url,torrent_magnet:torrent.magnet??null})
          const detail=await ensureDetail(env,{...row,subject_id:row.subject_id??enriched.subjectId??null})
          updated=Boolean(await publishTelegraph(env,row,{...enriched,torrent},detail,slug))
        }catch{}
      }else{
        updated=true
      }
      await env.DB.prepare('UPDATE items SET markup_at=?,markup_attempts=markup_attempts+1,markup_next_at=?,torrent_checked_at=? WHERE id=?')
        .bind(updated?Date.now():null,Date.now()+Math.min(86400000,1200000*2**(row.markup_attempts??0)),Date.now(),row.id).run()
    }
    if (torrent) resolved += 1
    items.push({ id: row.id, title, torrent })
  }
  return { resolved, items }
}

export async function backfillSubjects(env: Env, limit = 5): Promise<{ checked: number; matched: { title: string; subjectId: number | null; name: string | null }[] }> {
  const rows = await env.DB.prepare(
    `SELECT ${SELECT_COLUMNS}
     FROM items i JOIN feeds f ON f.id = i.feed_id
     WHERE i.subject_id IS NULL AND f.disabled = 0
     ORDER BY i.published_at DESC LIMIT ?`,
  ).bind(limit).all<PendingRow>()
  const matched: { title: string; subjectId: number | null; name: string | null }[] = []
  for (const row of rows.results ?? []) {
    const enriched = await enrich(env, row)
    matched.push({ title: row.title, subjectId: enriched.subjectId ?? null, name: enriched.title })
  }
  return { checked: rows.results?.length ?? 0, matched }
}

export async function rebuildPages(env: Env, limit = 5, offset = 0): Promise<RebuildResult> {
  const token = env.TELEGRAPH_TOKEN
  if (!token) return { rebuilt: 0, items: [] }
  const items: RebuildResult['items'] = []
  let rebuilt = 0
  for (const row of await loadRow(env, 'i.telegraph_url IS NOT NULL', limit, 'DESC', offset)) {
    const enriched = await enrich(env, row)

    const detail = await ensureDetail(env, { ...row, subject_id: row.subject_id ?? enriched.subjectId ?? null })
    const url = await ensurePage(env, row, enriched, detail, pagePath(row.telegraph_url ?? ''))
    if (url) rebuilt += 1
    items.push({ id: row.id, title: enriched.title, url })
  }
  return { rebuilt, items }
}
