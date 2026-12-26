import { identityKey, explicitSeason, isMovieHint } from './title'
import { boundedFetch } from './http'

export interface Torrent {
  id: number

  name: string

  url: string

  page: string

  magnet?: string
}

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36'

function decodeEntities(text: string): string {
  return text
    .replace(/&amp;/g, '&')
    .replace(/&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
}

function searchUrl(term: string): string {
  return `https://nyaa.si/?f=0&c=0_0&q=${encodeURIComponent(term)}&u=VCB-Studio`
}

function toTorrent(id: number, name: string, magnet?: string): Torrent {
  return {
    id,
    name: decodeEntities(name).trim(),
    url: `https://nyaa.si/download/${id}.torrent`,
    page: `https://nyaa.si/view/${id}`,
    magnet: magnet ? decodeEntities(magnet) : undefined,
  }
}

function parseHtml(html: string): Torrent[] {
  const found: Torrent[] = []
  const rowPattern = /<tr[^>]*class="[^"]*\b(?:default|success|danger)\b[^"]*"[\s\S]*?<\/tr>/g
  for (const row of html.match(rowPattern) ?? []) {

    const links = [...row.matchAll(/<a([^>]*)href="([^"]*\/view\/(\d+)[^"]*)"([^>]*)>/gi)]
    let id = 0
    let title = ''
    for (const match of links) {
      const attrs = `${match[1]} ${match[4]}`
      if (match[2].includes('#comments') || /\bclass="[^"]*\bcomments\b/i.test(attrs)) continue
      const titleMatch = /\btitle="([^"]+)"/i.exec(attrs)
      if (!titleMatch) continue
      id = Number(match[3])
      title = titleMatch[1]
      if (Number.isFinite(id) && title) break
    }
    if (!id || !title) continue
    const magnet = /href="(magnet:[^"]+)"/.exec(row)?.[1]
    found.push(toTorrent(id, title, magnet))
  }
  return found
}

function translateUrl(term: string): string {
  return `https://nyaa-si.translate.goog/?f=0&c=0_0&q=${encodeURIComponent(term)}&u=VCB-Studio&_x_tr_sl=auto&_x_tr_tl=en&_x_tr_hl=en`
}

function parseMarkdown(text: string): Torrent[] {
  const found: Torrent[] = []

  const pattern = /\[((?:[^\[\]]|\[[^\]]*\])*)\]\(https?:\/\/(?:www\.)?nyaa\.si\/view\/(\d+)/g
  for (const match of text.matchAll(pattern)) {
    const id = Number(match[2])
    if (!Number.isFinite(id) || !match[1]) continue
    found.push(toTorrent(id, match[1]))
  }
  return found
}

export interface NyaaSearchResult {
  items: Torrent[]
  via: 'direct' | 'jina' | 'translate' | null
  error: string | null
}

export async function searchNyaaDebug(term: string): Promise<NyaaSearchResult> {
  const query = term.trim()
  if (!query) return { items: [], via: null, error: 'empty query' }
  const target = searchUrl(query)
  const errors: string[] = []
  try {
    const res = await boundedFetch(target, {
      headers: { 'user-agent': UA, accept: 'text/html,application/xhtml+xml' },
      signal: AbortSignal.timeout(10000),
    })
    if (res.ok) {
      const found = parseHtml(await res.text())
      if (found.length > 0) return { items: found, via: 'direct', error: null }
      errors.push('direct: 200 but 0 rows')
    } else {
      errors.push(`direct: HTTP ${res.status}`)
    }
  } catch (cause) {
    errors.push(`direct: ${cause instanceof Error ? cause.message : String(cause)}`)
  }
  for (let attempt = 0; attempt < 1; attempt += 1) {
    try {
        const res = await boundedFetch(`https://r.jina.ai/${target}`, {
        headers: { accept: 'text/plain' },
        signal: AbortSignal.timeout(20000),
      })
      if (res.ok) {
        const body = await res.text()
        const found = parseMarkdown(body)
        if (found.length > 0) return { items: found, via: 'jina', error: null }
        errors.push('jina: 200 but 0 rows head=' + body.slice(0, 70).replace(/\s+/g, ' '))
      } else {
        errors.push(`jina: HTTP ${res.status}`)
      }
    } catch (cause) {
      errors.push(`jina: ${cause instanceof Error ? cause.message : String(cause)}`)
    }
  }
  try {
    const res = await boundedFetch(translateUrl(query), {
      headers: { 'user-agent': UA, accept: 'text/html,application/xhtml+xml' },
      signal: AbortSignal.timeout(20000),
    })
    if (res.ok) {
      const found = parseHtml(await res.text())
      if (found.length > 0) return { items: found, via: 'translate', error: null }
      errors.push('translate: 200 but 0 rows')
    } else {
      errors.push(`translate: HTTP ${res.status}`)
    }
  } catch (cause) {
    errors.push(`translate: ${cause instanceof Error ? cause.message : String(cause)}`)
  }
  return { items: [], via: null, error: errors.join(' | ') }
}

export async function searchNyaa(term: string): Promise<Torrent[]> {
  return (await searchNyaaDebug(term)).items
}

export function pickTorrent(candidates: Torrent[], terms: string[]): Torrent | null {
  const keys = terms.map(term => identityKey(term)).filter(key => key.length >= 2)
  if (keys.length === 0 || candidates.length === 0) return null
  let best: Torrent | null = null
  let bestScore = 0
  for (const candidate of candidates) {
    const season=terms.map(explicitSeason).find(n=>n!==null)
    if(season!==undefined && explicitSeason(candidate.name)!==season)continue
    if(terms.some(isMovieHint) && !isMovieHint(candidate.name))continue
    const nameKey = identityKey(candidate.name)
    const matchedKeys = keys.filter(key => nameKey.includes(key)).length
    if (matchedKeys === 0) continue
    let score = matchedKeys
    if (/\bFin\b/i.test(candidate.name)) score += 3
    if (/BDRip|BDRemux|Blu-?ray/i.test(candidate.name)) score += 2
    if (/\b(?:1080p|2160p|4K)\b/i.test(candidate.name)) score += 1
    if (/\[(?:OVA|OAD|SP|Special)\b/i.test(candidate.name)) score -= 1
    if (/\s-\s\d{1,3}(?:v\d)?(?:\s|\[|$)|\bE\d{1,3}\b|\b\d{1,3}话\b/.test(candidate.name)) score -= 3
    if (score > bestScore) {
      bestScore = score
      best = candidate
    }
  }
  return bestScore > 0 ? best : null
}

export async function findTorrent(terms: string[]): Promise<Torrent | null> {
  const tried = new Set<string>()
  for (const term of terms) {
    const query = term.trim()
    if (query.length < 2 || tried.has(query)) continue
    tried.add(query)
    const candidates = await searchNyaa(query)
    const picked = pickTorrent(candidates, terms)
    if (picked) return picked
  }
  return null
}
