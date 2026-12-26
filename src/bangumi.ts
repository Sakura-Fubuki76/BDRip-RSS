import type { Env } from './types'
import { aliasesOf } from './subject'
import { boundedFetch } from './http'

const API = 'https://api.bgm.tv'
const UA = 'rss-worker/0.1 (+https://github.com/Sakura-Fubuki76/BDRip-RSS)'

export const DETAIL_VERSION = 10

export interface BgmDetail {
  complete?: boolean
  fetchedAt?: number
  v?: number

  id?: number

  name?: string

  aiSummary?: string
  tags: string[]
  meta: { platform: string; date: string; score: number; studio: string; source: string; episodes: number }
}

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms))
}

async function bgm<T>(path: string): Promise<T | null> {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const res = await boundedFetch(`${API}${path}`, {
        headers: { 'user-agent': UA, accept: 'application/json' },
        signal: AbortSignal.timeout(12000),
      })
      if (res.status === 429 || res.status >= 500) {
        if (attempt === 0) {
          await sleep(1000)
          continue
        }
        return null
      }
      if (!res.ok) return null
      return (await res.json()) as T
    } catch {
      if (attempt === 0) {
        await sleep(1000)
        continue
      }
      return null
    }
  }
  return null
}

function infoValue(value: unknown): string {
  if (typeof value === 'string') return value
  if (Array.isArray(value)) {
    return value.map(row => (typeof row === 'string' ? row : (row as { v?: string })?.v ?? '')).filter(Boolean).join('、')
  }
  return ''
}

const TAG_NOISE = /^(日本|中国|TV|TV动画|WEB|OVA|OAD|动画|动画电影|剧场版|电影|短片|完结|连载|2020年代)$/
const TAG_DATE = /^(\d{4}年?)?\d{1,2}月$|^\d{4}年?$|^\d{4}(春|夏|秋|冬)$/

const VARIANT: Record<string, string> = {
  優: '优', 橋: '桥', 髙: '高', 澤: '泽', 櫻: '樱', 篠: '筱', 峯: '峰', 邊: '边', 黒: '黑',
  広: '广', 島: '岛', 瀬: '濑', 浜: '滨', 納: '纳', 絵: '绘', 畫: '画', 塚: '冢', 樹: '树',
  紀: '纪', 衛: '卫', 戸: '户', 恵: '惠', 穂: '穗', 紗: '纱', 蘭: '兰', 龍: '龙', 鳳: '凤',
  響: '响', 華: '华', 葉: '叶', 実: '实', 鉄: '铁', 東: '东', 郷: '乡', 嵜: '崎', 場: '场',
}

const norm = (value: string): string =>
  value
    .replace(/[\s·・:：!！?？~～\-—_.,，。()（）\[\]【】]/g, '')
    .replace(/./gu, char => VARIANT[char] ?? char)
    .toLowerCase()

function pickTags(raw: Array<{ name: string }>, skip: string[], limit: number): string[] {
  const banned = new Set(skip.map(name => name.trim().toLowerCase()).filter(Boolean))
  const bannedNorm = new Set(skip.map(norm).filter(name => name.length >= 2))

  const tails = new Set(
    skip
      .map(norm)
      .filter(name => name.length >= 3)
      .map(name => name.slice(-2)),
  )
  const out: string[] = []
  for (const tag of raw) {
    const name = tag.name?.trim()
    if (!name || out.includes(name)) continue
    if (TAG_NOISE.test(name) || TAG_DATE.test(name)) continue
    if (banned.has(name.toLowerCase())) continue
    if (bannedNorm.has(norm(name))) continue
    if (tails.has(norm(name).slice(-2))) continue

    if (name.length >= 4 && /^[A-Za-z0-9.&\-+]+$/.test(name)) continue
    out.push(name)
    if (out.length >= limit) break
  }
  return out
}

export function parseDetail(json: string | null): BgmDetail | null {
  if (!json) return null
  try {
    const value=JSON.parse(json) as BgmDetail
    if(!value||!Array.isArray(value.tags)||!value.meta)return null
    if(!value.tags.every(t=>typeof t==='string'))return null
    return value
  } catch {
    return null
  }
}

export function formatDetail(detail: BgmDetail): string {
  return JSON.stringify(detail)
}

export async function fetchDetail(id: number): Promise<BgmDetail | null> {
  const subject = await bgm<{
    id?: number
    name?: string
    name_cn?: string
    date?: string
    platform?: string
    tags?: Array<{ name: string; count: number }>
    infobox?: Array<{ key: string; value: unknown }>
    rating?: { score?: number }
    eps?: number
    total_episodes?: number
  }>(`/v0/subjects/${id}`)
  if (!subject) return null

  const box = subject.infobox ?? []
  const studio = infoValue(box.find(row => row.key === '动画制作')?.value)
  const source = infoValue(box.find(row => row.key === '原作')?.value)

  const aliases = aliasesOf({ id, infobox: box })
  const skip = [
    studio,
    subject.name ?? '',
    subject.name_cn ?? '',
    ...aliases,
  ]
  return {
    v: DETAIL_VERSION,
    complete: true,
    fetchedAt: Date.now(),
    id,
    name: subject.name ?? '',
    tags: pickTags(subject.tags ?? [], skip, 9),
    meta: {
      platform: subject.platform ?? '',
      date: subject.date ?? '',
      score: Number(subject.rating?.score ?? 0) || 0,
      studio,
      source,
      episodes: Number(subject.total_episodes ?? subject.eps ?? 0) || 0,
    },
  }
}

export async function ensureDetail(env: Env, row: { id: string; subject_id: number | null; bgm_json: string | null }): Promise<BgmDetail | null> {
  if (!row.subject_id) return null
  const shared=await env.DB.prepare('SELECT detail_json,expires_at FROM subjects WHERE id=?').bind(row.subject_id).first<{detail_json:string;expires_at:number}>()
  const cached = parseDetail(shared?.detail_json??row.bgm_json)
  if (cached && cached.v === DETAIL_VERSION && (shared?.expires_at??((cached.fetchedAt??0)+86400000))>Date.now()) return cached
  const detail = await fetchDetail(row.subject_id)
  if (!detail) return cached
  if (cached?.aiSummary) detail.aiSummary = cached.aiSummary
  const now=Date.now(),json=formatDetail(detail)
  await env.DB.batch([
    env.DB.prepare('INSERT INTO subjects(id,detail_json,updated_at,expires_at) VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET detail_json=excluded.detail_json,updated_at=excluded.updated_at,expires_at=excluded.expires_at').bind(row.subject_id,json,now,now+7*86400000),
    env.DB.prepare('UPDATE items SET bgm_json=?,updated_at=? WHERE id=?').bind(json,now,row.id),
  ])
  return detail
}

export async function saveAiSummary(env: Env, row: { id: string; subject_id: number | null }, detail: BgmDetail | null, summary: string): Promise<BgmDetail | null> {
  if (!detail) return null
  const updated: BgmDetail = { ...detail, aiSummary: summary }
  const now = Date.now(), json = formatDetail(updated)
  if (row.subject_id) {
    await env.DB.batch([
      env.DB.prepare('INSERT INTO subjects(id,detail_json,updated_at,expires_at) VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET detail_json=excluded.detail_json,updated_at=excluded.updated_at').bind(row.subject_id, json, now, now + 7 * 86400000),
      env.DB.prepare('UPDATE items SET bgm_json=?,updated_at=? WHERE id=?').bind(json, now, row.id),
    ])
  } else {
    await env.DB.prepare('UPDATE items SET bgm_json=?,updated_at=? WHERE id=?').bind(json, now, row.id).run()
  }
  return updated
}
