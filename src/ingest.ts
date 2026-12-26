import type { Env } from './types'
import { itemId, type ParsedFeed, type ParsedItem } from './feed'
import { isSingleVolume } from './title'

export async function itemStatements(env: Env, feedId: string, items: ParsedItem[], now: number, skipHistory = false) {
  return Promise.all(items.filter(item => !isSingleVolume(item.title)).slice(0, 100).map(async item => env.DB.prepare(`
    INSERT INTO items (id, feed_id, guid, title, link, published_at, summary, fetched_at, updated_at, pushed_at, torrent_id, torrent_name, torrent_url, torrent_magnet)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET title=excluded.title, link=excluded.link,
      published_at=COALESCE(excluded.published_at,items.published_at), summary=COALESCE(NULLIF(excluded.summary,''),items.summary), updated_at=excluded.updated_at,
      torrent_id=COALESCE(excluded.torrent_id,items.torrent_id), torrent_name=COALESCE(excluded.torrent_name,items.torrent_name),
      torrent_url=COALESCE(excluded.torrent_url,items.torrent_url), torrent_magnet=COALESCE(excluded.torrent_magnet,items.torrent_magnet)
    WHERE items.title IS NOT excluded.title OR items.link IS NOT excluded.link
       OR (excluded.summary IS NOT NULL AND excluded.summary != '' AND items.summary IS NOT excluded.summary)
       OR (items.torrent_id IS NULL AND excluded.torrent_id IS NOT NULL)
  `).bind(await itemId(feedId,item.guid),feedId,item.guid,item.title.slice(0,1000),item.link,item.publishedAt,item.summary,now,now,
    skipHistory ? now : null,item.torrent?.id??null,item.torrent?.name??null,item.torrent?.url??null,item.torrent?.magnet??null)))
}

export async function addFeed(env: Env, url: string, feed: ParsedFeed, etag: string|null, modified: string|null, history = false, customTitle?: string) {
  const existing=await env.DB.prepare('SELECT id FROM feeds WHERE url=?').bind(url).first<{id:string}>()
  if(existing) return {id:existing.id,existing:true,items:0}
  const id=crypto.randomUUID(), now=Date.now()
  const title=customTitle?.trim() || feed.title
  const claim=await env.DB.prepare(`INSERT INTO feeds (id,url,title,site_url,etag,last_modified,last_fetch_at,created_at)
    VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(url) DO NOTHING RETURNING id`).bind(id,url,title,feed.siteUrl,null,null,null,now).first<{id:string}>()
  if(!claim) {
    const row=await env.DB.prepare('SELECT id FROM feeds WHERE url=?').bind(url).first<{id:string}>()
    if(!row) throw new Error('Feed creation conflict')
    return {id:row.id,existing:true,items:0}
  }
  const items=await itemStatements(env,id,feed.items,now,!history)

  await env.DB.batch([...items,env.DB.prepare('UPDATE feeds SET etag=?,last_modified=?,last_fetch_at=? WHERE id=?').bind(etag,modified,now,id)])
  return {id,existing:false,items:items.length}
}
