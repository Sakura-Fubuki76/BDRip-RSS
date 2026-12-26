import type { Env } from './types'
import { ensureDetail } from './bangumi'

export async function refreshMetadata(env: Env): Promise<{ checked: number; available: boolean }> {
  const now = Date.now()
  await env.DB.prepare('DELETE FROM subject_matches WHERE key IN (SELECT key FROM subject_matches WHERE expires_at<? LIMIT 500)').bind(now).run()
  const row = await env.DB.prepare(`
    SELECT i.id,i.subject_id,i.bgm_json FROM items i
    JOIN feeds f ON f.id=i.feed_id LEFT JOIN subjects s ON s.id=i.subject_id
    WHERE f.disabled=0 AND i.subject_id IS NOT NULL AND i.metadata_checked_at<=?
      AND (s.id IS NULL OR s.expires_at<=?)
    ORDER BY i.metadata_checked_at ASC,i.id ASC LIMIT 1
  `).bind(now-20*60000,now).first<{id:string;subject_id:number;bgm_json:string|null}>()
  if (!row) return {checked:0,available:false}

  await env.DB.prepare('UPDATE items SET metadata_checked_at=? WHERE subject_id=?').bind(now,row.subject_id).run()
  const detail = await ensureDetail(env,row)
  return {checked:1,available:detail!==null}
}
