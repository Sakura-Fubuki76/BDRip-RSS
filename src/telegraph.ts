import type { Env } from './types'
import type { BgmDetail } from './bangumi'
import { cleanBlurb, clip, formatStamp } from './text'
import { boundedFetch } from './http'

const API = 'https://api.telegra.ph'
const UA = 'rss-worker/0.1 (+https://github.com/Sakura-Fubuki76/BDRip-RSS)'

export interface TgNode {
  tag: string
  attrs?: Record<string, string>
  children?: Array<TgNode | string>
}

interface PageInput {
  title: string
  author: string
  feedTitle: string
  publishedAt: number | null
  rating: number
  summary: string | null
  cover: string | null
  tags: string[]
  originalLink: string | null
  detail: BgmDetail | null
  torrent?: { name: string; url: string; page?: string } | null

  path?: string | null
}

async function call<T>(method: string, params: Record<string, string>): Promise<T | null> {
  try {
    const res = await boundedFetch(`${API}/${method}`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', 'user-agent': UA },
      body: new URLSearchParams(params),
      signal: AbortSignal.timeout(15000),
    })
    const json = (await res.json()) as { ok?: boolean; result?: T }
    if (!res.ok || json.ok !== true || !json.result) return null
    return json.result
  } catch {
    return null
  }
}

function heading(text: string): TgNode {
  return { tag: 'h3', children: [text] }
}

export async function publishPage(env: Env, input: PageInput): Promise<string | null> {
  const token = env.TELEGRAPH_TOKEN
  if (!token) return null

  const nodes: TgNode[] = []
  if (input.cover) {
    nodes.push({ tag: 'figure', children: [{ tag: 'img', attrs: { src: input.cover } }] })
  }

  const meta = input.detail?.meta
  const metaBits = [
    meta?.platform ?? '',
    meta?.episodes ? `全 ${meta.episodes} 话` : '',
    meta?.date ?? '',
    input.rating > 0 ? `★ ${input.rating.toFixed(1)}` : '',
  ].filter(Boolean)
  if (metaBits.length > 0) nodes.push({ tag: 'p', children: [{ tag: 'em', children: [metaBits.join(' · ')] }] })

  const cleanSummary = cleanBlurb(input.summary)
  if (cleanSummary) {
    for (const para of cleanSummary.split(/\n{2,}/)) {
      const text = para.trim()
      if (text) nodes.push({ tag: 'p', children: [text] })
    }
  }

  if (input.torrent?.url) {
    nodes.push({ tag: 'hr' })
    nodes.push(heading('资源下载'))
    if (input.torrent.name) {
      nodes.push({ tag: 'p', children: [{ tag: 'code', children: [input.torrent.name] }] })
    }
    nodes.push({
      tag: 'p',
      children: [
        { tag: 'strong', children: ['种子文件'] },
        '　',
        { tag: 'a', attrs: { href: input.torrent.url }, children: ['下载 .torrent'] },
      ],
    })
    if (input.torrent.page && input.torrent.page !== input.originalLink) {
      nodes.push({
        tag: 'p',
        children: [
          { tag: 'strong', children: ['Nyaa 页面'] },
          '　',
          { tag: 'a', attrs: { href: input.torrent.page }, children: [input.torrent.page.replace(/^https?:\/\//, '')] },
        ],
      })
    }
  }

  if (input.tags.length > 0) {
    nodes.push(heading('标签'))
    nodes.push({ tag: 'p', children: [input.tags.join(' · ')] })
  }

  if (input.originalLink) {
    nodes.push({ tag: 'hr' })
    nodes.push({
      tag: 'p',
      children: [
        { tag: 'strong', children: ['原帖'] },
        '　',
        { tag: 'a', attrs: { href: input.originalLink }, children: [input.originalLink.replace(/^https?:\/\//, '')] },
      ],
    })
  }

  if (input.detail?.id) {
    const subject = `https://bgm.tv/subject/${input.detail.id}`
    nodes.push({
      tag: 'p',
      children: [
        { tag: 'strong', children: ['Bangumi 词条'] },
        '　',
        { tag: 'a', attrs: { href: subject }, children: [subject.replace('https://', '')] },
      ],
    })
  }

  const stamp = formatStamp(input.publishedAt)
  const footer = [input.feedTitle, stamp].filter(Boolean).join(' · ')
  if (footer) nodes.push({ tag: 'p', children: [{ tag: 'em', children: [footer] }] })

  const content = JSON.stringify(nodes)
  if (content.length > 60000) return null

  const group = (input.feedTitle || env.TELEGRAPH_AUTHOR || input.author || '').trim()
  const pageTitle = group && !input.title.toLowerCase().includes(group.toLowerCase())
    ? `${input.title} - ${group}`
    : input.title

  const params: Record<string, string> = {
    access_token: token,
    title: clip(pageTitle, 250),
    author_name: clip(group || 'RSS', 120),
    content,
    return_content: 'false',
  }
  if (input.path) {
    params.path = input.path
    const edited = await call<{ path: string; url: string }>('editPage', params)
    return edited?.url ?? null
  }
  const page = await call<{ path: string; url: string }>('createPage', params)
  return page?.url ?? null
}
