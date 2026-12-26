import type { Env } from './types'
import { fetchFeed } from './feed'
import { itemStatements } from './ingest'
import { HttpError } from './http'

interface FeedRow {
  id: string
  url: string
  etag: string | null
  last_modified: string | null
  failure_count: number
}

export interface RefreshResult {
  feeds: number
  changedItems: number
  errors: number
}

async function refreshOne(env: Env, row: FeedRow, now: number): Promise<number> {
  const res = await fetchFeed(row.url, row.etag, row.last_modified)

  if (res.notModified) {
    await env.DB.prepare('UPDATE feeds SET last_fetch_at = ?, etag = ?, last_modified = ?, last_error = NULL, failure_count=0, next_fetch_at=0 WHERE id = ?')
      .bind(now, res.etag, res.lastModified, row.id).run()
    return 0
  }

  const feed = res.feed
  if (!feed) throw new Error('empty feed')

  const prepared = await itemStatements(env,row.id,feed.items,now)

  const batch = prepared.length > 0 ? await env.DB.batch(prepared) : []
  const changed = batch.reduce((sum, result) => sum + (result.meta?.changes ?? 0), 0)

  await env.DB.prepare(
    "UPDATE feeds SET title = COALESCE(NULLIF(title, ''), NULLIF(?, '')), site_url = COALESCE(NULLIF(?, ''), site_url), etag = ?, last_modified = ?, last_fetch_at = ?, last_error = NULL, failure_count=0, next_fetch_at=0 WHERE id = ?",
  ).bind(feed.title, feed.siteUrl, res.etag, res.lastModified, now, row.id).run()

  return changed
}

const SAME_HOST_GAP_MS = 2500
const MAX_PER_HOST = 2
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

function hostOf(url: string): string {
  try { return new URL(url).hostname.toLowerCase() } catch { return url }
}

export async function refreshAll(env: Env, limit = 8): Promise<RefreshResult> {
  const feeds = await env.DB.prepare(
    'SELECT id, url, etag, last_modified, failure_count FROM feeds WHERE disabled = 0 AND next_fetch_at <= ? ORDER BY COALESCE(last_fetch_at, 0) ASC LIMIT ?',
  ).bind(Date.now(),limit).all<FeedRow>()

  const rows = feeds.results ?? []
  const now = Date.now()
  let changedItems = 0
  let errors = 0

  const byHost = new Map<string, FeedRow[]>()
  for (const row of rows) {
    const host = hostOf(row.url)
    const list = byHost.get(host) ?? []
    if (list.length < MAX_PER_HOST) list.push(row)
    byHost.set(host, list)
  }

  const hostQueues = [...byHost.values()]
  const processed = hostQueues.reduce((sum, queue) => sum + queue.length, 0)
  for (let i = 0; i < hostQueues.length; i += 4) {
    const slice = hostQueues.slice(i, i + 4)
    await Promise.all(slice.map(async queue => {
      for (let idx = 0; idx < queue.length; idx++) {
        if (idx > 0) await sleep(SAME_HOST_GAP_MS)
        const row = queue[idx]
        try {
          changedItems += await refreshOne(env, row, Date.now())
        } catch (reason) {
          errors += 1
          const message = reason instanceof Error ? reason.message : String(reason)
          const failures=(row.failure_count??0)+1
          const delay=Math.max(reason instanceof HttpError ? reason.retryAfter : 0,Math.min(86400000,1200000*2**Math.min(failures-1,6)))
          await env.DB.prepare('UPDATE feeds SET last_fetch_at = ?, last_error = ?, failure_count=?, next_fetch_at=? WHERE id = ?')
            .bind(now, message.slice(0, 300), failures, now+delay, row.id).run()
        }
      }
    }))
  }

  return { feeds: processed, changedItems, errors }
}
