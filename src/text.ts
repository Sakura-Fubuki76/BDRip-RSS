const ENTITIES: Record<string, string> = {
  nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", hellip: '…', mdash: '—', ndash: '–',
  rsquo: '’', lsquo: '‘', ldquo: '“', rdquo: '”', middot: '·', copy: '©', reg: '®', trade: '™',
  times: '×', deg: '°', laquo: '«', raquo: '»', bull: '•', frac12: '½', eacute: 'é',
}

function fromCodePoint(code: number): string {
  if (!Number.isFinite(code) || code < 0 || code > 0x10ffff) return ''
  try {
    return String.fromCodePoint(code)
  } catch {
    return ''
  }
}

export function decodeEntities(input: string): string {
  let out = input
  for (let pass = 0; pass < 2; pass += 1) {
    const next = out
      .replace(/&#x([0-9a-f]+);/gi, (_m, hex) => fromCodePoint(Number.parseInt(hex, 16)))
      .replace(/&#(\d+);/g, (_m, dec) => fromCodePoint(Number(dec)))
      .replace(/&([a-z]+);/gi, (m, name: string) => ENTITIES[name.toLowerCase()] ?? m)
    if (next === out) break
    out = next
  }
  return out
}

export function plainText(html: string): string {
  const stripped = html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
  return decodeEntities(stripped)
    .replace(/<[^>]+>/g, ' ')
    .replace(/&(?:[a-z]+|#\d+|#x[0-9a-f]+);/gi, ' ')
    .replace(/\s+/g, ' ')
    .replace(/\s*\[…\]\s*$/, '')
    .replace(/\s*\[\s*\]\s*$/, '')
    .trim()
}

export function clip(text: string, max: number): string {
  const clean = plainText(text)
  if (clean.length <= max) return clean
  return clean.slice(0, max - 1).trimEnd() + '…'
}

const ORIGINAL_SUMMARY_MARKER =
  /(?:^|\r?\n)\s*(?:[\[【(（]\s*(?:简介原文|原文简介|日文简介|日文原文|原文)\s*[\]】)）]|(?:简介原文|原文简介|日文简介|日文原文|原文)\s*[:：]?)\s*(?:\r?\n|$)/

export function cleanBlurb(raw: string | null | undefined): string | null {
  if (!raw) return null
  const trimmed = raw.trim()
  if (!trimmed) return null
  const match = ORIGINAL_SUMMARY_MARKER.exec(trimmed)
  if (match) {
    const before = trimmed.slice(0, match.index).trim()
    if (before.length > 0) return before
    return trimmed.slice(match.index + match[0].length).trim() || null
  }
  return trimmed
}

export function clipSentence(text: string, max: number): string {
  const clean = plainText(text)
  if (clean.length <= max) return clean
  const window = clean.slice(0, max)
  const cut = Math.max(
    window.lastIndexOf('。'),
    window.lastIndexOf('！'),
    window.lastIndexOf('？'),
    window.lastIndexOf('；'),
    window.lastIndexOf('，'),
    window.lastIndexOf('. '),
  )
  const body = cut > max * 0.45 ? window.slice(0, cut + 1) : window
  return body.trimEnd() + '…'
}

export function extractTags(title: string): string[] {
  const tags: string[] = []
  const push = (tag: string) => {
    if (!tags.includes(tag)) tags.push(tag)
  }

  const res = title.match(/\b(480p|540p|720p|1080p|1440p|2160p|4K)\b/i)
  if (res) push('#' + res[1].toLowerCase().replace('4k', '4k'))
  if (/\b10-?bit\b/i.test(title)) push('#10bit')
  else if (/\b8-?bit\b/i.test(title)) push('#8bit')
  if (/\bHEVC\b/i.test(title) || /\bx265\b/i.test(title)) push('#HEVC')
  else if (/\bAVC\b/i.test(title) || /\bx264\b/i.test(title)) push('#AVC')
  for (const source of ['BDRip', 'BDRemux', 'WEB-DL', 'WEBRip', 'DVDrip']) {
    if (new RegExp('\\b' + source.replace('-', '\\-') + '\\b', 'i').test(title)) {
      push('#' + source.replace('-', ''))
      break
    }
  }
  if (/\[[^\]]*Fin[^\]]*\]/i.test(title)) push('#完结')
  else if (/\[[^\]]*S\d+[^\]]*\]/i.test(title)) push('#连载')

  return tags.slice(0, 6)
}

export function escapeHtml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

export function formatStamp(ms: number | null): string {
  if (!ms) return ''
  const parts = new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(new Date(ms))
  const get = (type: string) => parts.find(p => p.type === type)?.value ?? ''
  return `${get('month')}-${get('day')} ${get('hour')}:${get('minute')}`
}
