import { XMLParser } from 'fast-xml-parser'
import { boundedFetch, HttpError, retryAfterMs, safeLink } from './http'
import { plainText, decodeEntities } from './text'

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  textNodeName: '#text',
  trimValues: true,
  parseTagValue: false,
  processEntities: false,
})

export interface ParsedItem {
  guid: string
  title: string
  link: string
  publishedAt: number | null
  summary: string
  torrent?: { id: number; name: string; url: string; magnet: string | null }
}

export interface ParsedFeed {
  title: string
  siteUrl: string
  items: ParsedItem[]
}

function text(value: unknown): string {
  if (value === null || value === undefined) return ''
  if (typeof value === 'string') return decodeEntities(value.trim())
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  if (Array.isArray(value)) return value.map(text).filter(Boolean).join(' ')
  if (typeof value === 'object') {
    const obj = value as Record<string, unknown>
    if ('#text' in obj) return text(obj['#text'])
    if ('@_href' in obj) return text(obj['@_href'])
    return ''
  }
  return ''
}

function linkOf(value: unknown): string {
  if (Array.isArray(value)) {
    const ordered = [...value].sort((a, b) => Number(b?.['@_rel'] === 'alternate' || !b?.['@_rel']) - Number(a?.['@_rel'] === 'alternate' || !a?.['@_rel']))
    for (const candidate of ordered) {
      const href = linkOf(candidate)
      if (href) return href
    }
    return ''
  }
  if (typeof value === 'object' && value !== null) {
    const obj = value as Record<string, unknown>
    if (obj['@_rel'] && obj['@_rel'] !== 'alternate') return ''
    if (typeof obj['@_href'] === 'string') return text(obj['@_href'])
    if ('#text' in obj) return text(obj['#text'])
  }
  return text(value)
}

function asArray<T>(value: T | T[] | undefined | null): T[] {
  if (value === null || value === undefined) return []
  return Array.isArray(value) ? value : [value]
}

function contentText(value: unknown): string {
  const direct=text(value)
  if(direct)return direct
  if(value&&typeof value==='object')return Object.entries(value).filter(([key])=>!key.startsWith('@_')).map(([,v])=>Array.isArray(v)?v.map(contentText).join(' '):contentText(v)).join(' ')
  return ''
}

function toTimestamp(value: unknown): number | null {
  const raw = text(value)
  if (!raw) return null
  const ms = Date.parse(raw)
  return Number.isFinite(ms) ? ms : null
}

function stripHtml(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/\s+/g, ' ')
    .trim()
}

const MAX_SUMMARY = 1200

function nyaaFeedTitle(sourceUrl?: string): string {
  if (!sourceUrl) return ''
  try {
    const u = new URL(sourceUrl)
    if (u.hostname !== 'nyaa.si') return ''
    const user = (u.searchParams.get('u') ?? '').trim()
    if (user) return user.toLowerCase() === 'djatom' ? 'Beatrice-Raws' : user
    const query = (u.searchParams.get('q') ?? '').trim().replace(/^[\["']+|[\]"']+$/g, '')
    if (query) return query
  } catch {}
  return ''
}

export function parseFeed(xml: string, sourceUrl?: string): ParsedFeed {
  if (/<!DOCTYPE|<!ENTITY/i.test(xml)) throw new Error('DTD and custom XML entities are not supported')
  const doc = parser.parse(xml) as Record<string, any>
  const rssChannel = doc.rss?.channel ?? doc['rdf:RDF']?.channel ?? null
  const atom = doc.feed ?? null

  if (rssChannel) {
    const channel = asArray(rssChannel)[0] ?? {}
    const base = safeLink(channel['@_xml:base'], sourceUrl) || sourceUrl
    let isNyaa = false
    try { isNyaa = Boolean(sourceUrl && new URL(sourceUrl).hostname === 'nyaa.si') } catch { isNyaa = false }
    const items = asArray(channel.item ?? doc['rdf:RDF']?.item).slice(0, 200).map((item: any): ParsedItem => {
      const title = plainText(text(item.title))
      const rawLink = safeLink(linkOf(item.link), base) || safeLink(text(item.guid))
      const summary = plainText(text(item['content:encoded']) || text(item.description)).slice(0, MAX_SUMMARY)
      const publishedAt = toTimestamp(item.pubDate) ?? toTimestamp(item['dc:date']) ?? null
      const guid = text(item.guid) || rawLink || `${title}|${publishedAt ?? ''}`
      const idMatch = /\/(?:view|download)\/(\d+)/.exec(guid) ?? /\/(?:view|download)\/(\d+)/.exec(rawLink)
      const nyaaId = Number(text(item['nyaa:id'])) || Number(idMatch?.[1] ?? 0)
      const hash = text(item['nyaa:infoHash'])
      const torrent = isNyaa && Number.isSafeInteger(nyaaId) && nyaaId > 0
        ? { id: nyaaId, name: title, url: `https://nyaa.si/download/${nyaaId}.torrent`, magnet: /^[a-f0-9]{40}$/i.test(hash) ? `magnet:?xt=urn:btih:${hash}` : null } : undefined
      const link = torrent && /\.torrent(?:$|\?)/i.test(rawLink) ? `https://nyaa.si/view/${torrent.id}` : rawLink
      return { guid, title: title || '(无标题)', link, publishedAt, summary, torrent }
    })
    const rawTitle = text(channel.title)
    const derivedTitle = isNyaa && /^Nyaa\s*-\s*.*\s*-\s*Torrent File RSS$/i.test(rawTitle) ? nyaaFeedTitle(sourceUrl) : ''
    return {
      title: derivedTitle || rawTitle,
      siteUrl: safeLink(linkOf(channel.link), base),
      items: items.filter(i => i.guid),
    }
  }

  if (atom) {
    const feed = asArray(atom)[0] ?? {}
    const base = safeLink(feed['@_xml:base'], sourceUrl) || sourceUrl
    const items = asArray(feed.entry).slice(0, 200).map((entry: any): ParsedItem => {
      const title = plainText(text(entry.title))
      const entryBase = safeLink(entry['@_xml:base'], base) || base
      const link = safeLink(linkOf(entry.link), entryBase) || safeLink(text(entry.id))
      const summary = plainText(contentText(entry.content) || contentText(entry.summary)).slice(0, MAX_SUMMARY)
      const publishedAt = toTimestamp(entry.published) ?? toTimestamp(entry.updated) ?? null
      const guid = text(entry.id) || link || `${title}|${publishedAt ?? ''}`
      return { guid, title: title || '(无标题)', link, publishedAt, summary }
    })
    return {
      title: text(feed.title),
      siteUrl: safeLink(linkOf(feed.link), base),
      items: items.filter(i => i.guid),
    }
  }

  throw new Error('不是可识别的 RSS/Atom 文档')
}

export interface FetchResult {
  notModified: boolean
  etag: string | null
  lastModified: string | null
  feed?: ParsedFeed
}

function nyaaTranslateUrl(sourceUrl: string): string | null {
  try {
    const u = new URL(sourceUrl)
    if (u.hostname !== 'nyaa.si') return null
    const params = new URLSearchParams(u.searchParams)
    params.delete('page')
    params.set('_x_tr_sl', 'auto')
    params.set('_x_tr_tl', 'en')
    params.set('_x_tr_hl', 'en')
    return `https://nyaa-si.translate.goog/?${params.toString()}`
  } catch {
    return null
  }
}

export function parseNyaaHtml(html: string, sourceUrl: string): ParsedFeed {
  const items: ParsedItem[] = []
  const rowPattern = /<tr[^>]*class="[^"]*\b(?:default|success|danger)\b[^"]*"[\s\S]*?<\/tr>/g
  for (const row of html.match(rowPattern) ?? []) {
    const links = [...row.matchAll(/<a([^>]*)href="([^"]*\/view\/(\d+)[^"]*)"([^>]*)>/gi)]
    let id = 0
    let title = ''
    for (const match of links) {
      const attrs = `${match[1]} ${match[4]}`
      const href = match[2]
      if (href.includes('#comments') || /\bclass="[^"]*\bcomments\b/i.test(attrs)) continue
      const titleMatch = /\btitle="([^"]+)"/i.exec(attrs)
      if (!titleMatch) continue
      id = Number(match[3])
      title = plainText(decodeEntities(titleMatch[1]))
      if (Number.isSafeInteger(id) && id > 0 && title) break
    }
    if (!id || !title) continue
    const magnetRaw = /href="(magnet:[^"]+)"/i.exec(row)?.[1]
    const magnet = magnetRaw ? decodeEntities(magnetRaw).replace(/&_x_tr_[^&]*/g, '') : null
    const tsMatch = /data-timestamp="(\d+)"/i.exec(row)?.[1]
    const publishedAt = tsMatch ? Number(tsMatch) * 1000 : null
    const viewUrl = `https://nyaa.si/view/${id}`
    items.push({
      guid: viewUrl,
      title,
      link: viewUrl,
      publishedAt: Number.isFinite(publishedAt) ? publishedAt : null,
      summary: '',
      torrent: { id, name: title, url: `https://nyaa.si/download/${id}.torrent`, magnet },
    })
  }
  if (items.length === 0) throw new Error('nyaa fallback returned 0 rows')
  return {
    title: nyaaFeedTitle(sourceUrl) || 'Nyaa',
    siteUrl: 'https://nyaa.si/',
    items,
  }
}

export function parseNyaaJinaRss(markdown: string, sourceUrl: string): ParsedFeed {
  const items: ParsedItem[] = []
  const blocks = markdown.split(/^###\s+/m).slice(1)
  for (const block of blocks) {
    const viewMatch = /\[#(\d+)\s*\|\s*([\s\S]*?)\]\(https?:\/\/nyaa\.si\/view\/\1\)\s*\|([^\r\n]*)/i.exec(block)
    const headMatch = /^\[((?:[^\[\]]|\[[^\]]*\])*)\]\(https?:\/\/nyaa\.si\/download\/(\d+)\.torrent\)/i.exec(block.trim())
    const id = Number(viewMatch?.[1] ?? headMatch?.[2] ?? 0)
    const rawTitle = viewMatch?.[2] ?? headMatch?.[1] ?? ''
    const title = plainText(decodeEntities(rawTitle))
    if (!Number.isSafeInteger(id) || id <= 0 || !title) continue
    const hashMatch = /\b([a-f0-9]{40})\b/i.exec(viewMatch?.[3] ?? block)
    const dateMatch = /(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun),\s+\d{1,2}\s+[A-Za-z]{3}\s+\d{4}\s+\d{2}:\d{2}:\d{2}\s+[+-]\d{4}/.exec(block)
    const publishedAt = dateMatch ? toTimestamp(dateMatch[0]) : null
    const viewUrl = `https://nyaa.si/view/${id}`
    items.push({
      guid: viewUrl,
      title,
      link: viewUrl,
      publishedAt,
      summary: '',
      torrent: {
        id,
        name: title,
        url: `https://nyaa.si/download/${id}.torrent`,
        magnet: hashMatch ? `magnet:?xt=urn:btih:${hashMatch[1].toLowerCase()}` : null,
      },
    })
  }
  if (items.length === 0) throw new Error('nyaa jina fallback returned 0 rows')
  return {
    title: nyaaFeedTitle(sourceUrl) || 'Nyaa',
    siteUrl: 'https://nyaa.si/',
    items,
  }
}

export async function fetchFeed(url: string, etag?: string | null, lastModified?: string | null): Promise<FetchResult> {
  const headers: Record<string, string> = {
    'user-agent': 'rss-worker/0.1 (+https://github.com/)',
    accept: 'application/rss+xml, application/atom+xml, application/xml, text/xml, */*',
  }
  if (etag) headers['if-none-match'] = etag
  if (lastModified) headers['if-modified-since'] = lastModified

  const fallbackUrl = nyaaTranslateUrl(url)
  const errors: string[] = []
  try {
    const res = await boundedFetch(url, { headers }, {timeoutMs: 12000, maxBytes: 2 * 1024 * 1024})
    const nextEtag = res.headers.get('etag') ?? (res.status === 304 ? etag : null) ?? null
    const nextLastModified = res.headers.get('last-modified') ?? (res.status === 304 ? lastModified : null) ?? null

    if (res.status === 304) return { notModified: true, etag: nextEtag, lastModified: nextLastModified }
    if (!res.ok) throw new HttpError(`HTTP ${res.status}`, res.status, retryAfterMs(res.headers.get('retry-after')))

    const body = await res.text()
    return { notModified: false, etag: nextEtag, lastModified: nextLastModified, feed: parseFeed(body, url) }
  } catch (error) {
    if (!fallbackUrl) throw error
    errors.push(`direct: ${error instanceof Error ? error.message : String(error)}`)
    try {
      const res = await boundedFetch(fallbackUrl, {
        headers: {
          'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
          accept: 'text/html,application/xhtml+xml',
        },
      }, { timeoutMs: 20000, maxBytes: 2 * 1024 * 1024 })
      if (!res.ok) throw new HttpError(`HTTP ${res.status}`, res.status)
      const html = await res.text()
      return { notModified: false, etag: null, lastModified: null, feed: parseNyaaHtml(html, url) }
    } catch (translateErr) {
      errors.push(`translate: ${translateErr instanceof Error ? translateErr.message : String(translateErr)}`)
    }
    try {
      const res = await boundedFetch(`https://r.jina.ai/${url}`, {
        headers: { accept: 'text/plain' },
      }, { timeoutMs: 20000, maxBytes: 2 * 1024 * 1024 })
      if (!res.ok) throw new HttpError(`HTTP ${res.status}`, res.status)
      const md = await res.text()
      return { notModified: false, etag: null, lastModified: null, feed: parseNyaaJinaRss(md, url) }
    } catch (jinaErr) {
      errors.push(`jina: ${jinaErr instanceof Error ? jinaErr.message : String(jinaErr)}`)
    }
    throw new HttpError(errors.join(' | '), error instanceof HttpError ? error.status : 502)
  }
}

export async function itemId(feedId: string, guid: string): Promise<string> {
  const data = new TextEncoder().encode(`${feedId}|${guid}`)
  const digest = await crypto.subtle.digest('SHA-256', data)
  return [...new Uint8Array(digest)].slice(0, 16).map(b => b.toString(16).padStart(2, '0')).join('')
}
