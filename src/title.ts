const SEASON_SUFFIX: Record<string, string> = { ii: '2', iii: '3', iv: '4' }
const CN_SEASON_NUM: Record<string, number> = { 二: 2, 三: 3, 四: 4, 五: 5 }

function latinWithoutDiacritics(raw: string): string {
  let out = ''
  for (const ch of raw) {
    const code = ch.codePointAt(0) ?? 0
    out += code <= 0x024f ? ch.normalize('NFD').replace(/\p{M}+/gu, '') : ch
  }
  return out
}

export function isMovieHint(raw: string): boolean {
  return /(?:\b(?:gekijouban|the\s+movie|movie)\b|剧场版|劇場版)/i.test(raw)
}

export function identityKey(raw: string, format = ''): string {
  if (!raw) return ''
  const movie = format.toUpperCase() === 'MOVIE' || format === '剧场版'
  const base = latinWithoutDiacritics(raw)
    .normalize('NFKC')
    .toLowerCase()
  const movieStripped = movie
    ? base.replace(/(?:\b(?:gekijouban|the\s+movie|movie)\b|剧场版|劇場版)/g, ' ')
    : base
  return movieStripped
    .replace(
      /(^|[\s\u3040-\u30ff\u4e00-\u9fff])(iii|ii|iv)$/,
      (_all, lead: string, numeral: string) => `${lead}${SEASON_SUFFIX[numeral] ?? numeral}`,
    )
    .replace(/\b(oad|ova)s\b/g, '$1')
    .replace(/second\s+season|2nd\s+season/g, 'season2')
    .replace(/third\s+season|3rd\s+season/g, 'season3')
    .replace(/fourth\s+season|4th\s+season/g, 'season4')
    .replace(/\bha\b/g, 'wa')
    .replace(/[\u3041-\u3096]/g, ch => String.fromCharCode(ch.charCodeAt(0) + 0x60))
    .split('')
    .filter(ch => /[\p{L}\p{N}]/u.test(ch) || '!?+♪'.includes(ch))
    .join('')
}

export function looseIdentityKey(raw: string, format = ''): string {
  return identityKey(raw, format)
    .replace(/oh|oo|ou/g, 'o')
    .replace(/uu/g, 'u')
}

const BRACKET_SINGLE_SEASON =
  /\[\s*(?:S0?([2-9])|Season\s*([2-9]))(?:\s+(?:Reseed(?:\s+V\d+)?|Fin|\d+p|BDRip|BDRemux|WEB-?DL|WEBRip|HEVC|AVC|10-?bit|8-?bit))*\s*\]/i

const INLINE_SEASON =
  /(?:\bseason\s*([2-9])\b|\b([2-9])(?:nd|rd|th)\s+season\b|第([二三四五2-9])[季期]|([2-9])期|(?:\s|^|[\u3040-\u30ff\u4e00-\u9fff])(ii|iii|iv)$)/i

export function explicitSeason(raw: string): number | null {
  if (!raw) return null
  const bracket = BRACKET_SINGLE_SEASON.exec(raw)
  if (bracket) {
    const n = Number(bracket[1] ?? bracket[2])
    if (Number.isFinite(n) && n >= 2) return n
  }
  const normalized = raw.normalize('NFKC').trim()

  const match = INLINE_SEASON.exec(normalized) ?? INLINE_SEASON.exec(withoutSubtitle(normalized))
  if (!match) return null
  if (match[1]) return Number(match[1])
  if (match[2]) return Number(match[2])
  if (match[3]) return CN_SEASON_NUM[match[3]] ?? Number(match[3])
  if (match[4]) return Number(match[4])
  const roman = match[5]?.toLowerCase()
  if (roman === 'ii') return 2
  if (roman === 'iii') return 3
  if (roman === 'iv') return 4
  return null
}

export function withoutSeason(raw: string): string {
  return stripReleaseNoise(raw.normalize('NFKC'))
    .replace(RELEASE_NOISE, ' ')
    .replace(/\b(?:season\s*[2-9]|[2-9](?:nd|rd|th)\s+season)\b/gi, ' ')
    .replace(/第[二三四五2-9][季期]|[2-9]期/g, ' ')
    .replace(/(^|[\s\u3040-\u30ff\u4e00-\u9fff])(?:ii|iii|iv)$/i, '$1')
    .replace(/\s+/g, ' ')
    .trim()
}

export function subtitleOf(raw: string): string {
  const tildes = /[～~]([^～~]{1,80})[～~]/.exec(raw)
  if (tildes) return tildes[1].trim()
  const dashed = /(?:^|\s)-(?!\s)([^-]{1,80})-(?=\s|$)/.exec(raw)
  if (dashed) return dashed[1].trim()
  return ''
}

export function withoutSubtitle(raw: string): string {
  const stripped = raw
    .replace(/[～~][^～~]{1,80}[～~]/g, ' ')
    .replace(/(?:^|\s)-(?!\s)[^-]{1,80}-(?=\s|$)/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  return stripped.length >= 2 ? stripped : raw.trim()
}

const CJK_VARIANT: Record<string, string> = {
  優: '优', 橋: '桥', 髙: '高', 澤: '泽', 櫻: '樱', 篠: '筱', 峯: '峰', 邊: '边', 黒: '黑',
  広: '广', 島: '岛', 瀬: '濑', 浜: '滨', 納: '纳', 絵: '绘', 畫: '画', 塚: '冢', 樹: '树',
  紀: '纪', 衛: '卫', 戸: '户', 恵: '惠', 穂: '穗', 紗: '纱', 蘭: '兰', 龍: '龙', 鳳: '凤',
  響: '响', 華: '华', 葉: '叶', 実: '实', 鉄: '铁', 東: '东', 郷: '乡', 嵜: '崎', 場: '场',
  戦: '战', 闘: '斗', 滅: '灭', 劇: '剧', 記: '记', 說: '说', 説: '说', 語: '语', 読: '读',
  愛: '爱', 時: '时', 間: '间', 帰: '归', 還: '还', 進: '进', 達: '达', 変: '变', 転: '转',
  學: '学', 園: '园', 會: '会', 剣: '剑', 劍: '剑', 術: '术', 呪: '咒', 廻: '回', 無: '无',
  職: '职', 薬: '药', 姫: '姬', 様: '样', 樣: '样', 編: '编', 遊: '游', 絆: '绊', 車: '车',
  議: '议', 窩: '窝', 鍛: '锻', 稽: '稽', 郭: '郭', 浅: '浅', 霊: '灵', 癒: '愈', 剋: '克',
  書: '书', 為: '为', 選: '选', 領: '领', 養: '养', 国: '国', 節: '节', 騒: '骚', 動: '动',
  誌: '志', 続: '续', 総: '总', 戦記: '战记', 猫: '猫', 犬: '犬',
}

export function foldCjk(raw: string): string {
  let out = ''
  for (const ch of raw) out += CJK_VARIANT[ch] ?? ch
  return out
}

export const SEASON_HINT =
  /(第[二三四五2-9][季期]|[2-9]期|season\s*[2-9]|[2-9](?:nd|rd|th)\s+season|part\s*[2-9]|剧场版|劇場版|gekijouban|\bmovie\b|\bova\b|\boad\b|特别篇|番外|(?:^|\s)(?:ii|iii|iv)$)/i

export function hasSeasonHint(raw: string): boolean {
  return SEASON_HINT.test(raw.normalize('NFKC').toLowerCase()) || SEASON_HINT.test(identityKey(raw))
}

const NOISE_TOKEN =
  /\b(?:480p|540p|720p|1080p|1440p|2160p|4K|\d{3,4}x\d{3,4}|8-?bit|10-?bit|12-?bit|BD|BDRip|BDRemux|DCPrip|WEB-?DL|WEBRip|DVDrip|HEVC(?:-YUV420P\d*)?|AVC|AV1|x265|x264|YUV420P\d*|Ma10p|FLAC(?:x\d+)?|AAC(?:x\d+)?|OPUS|TrueHD|DTS(?:-HD)?|AC3|Hi10P|MKV|MP4|Fin|Reseed|batch|Dual[\s-]?Audio|Multi[\s-]?Sub|S\d|Season\s*\d|OVA|OAD|MOVIE|SP)\b/i

const BRACKETS = /\[([^\]]*)\]/g
const PARENS = /\(([^)]*)\)/g

const RELEASE_NOISE =
  /\b(?:480p|540p|720p|1080p|1440p|2160p|4K|\d{3,4}x\d{3,4}|8-?bit|10-?bit|12-?bit|BDRip|BDRemux|DCPrip|WEB-?DL|WEBRip|DVDrip|HEVC(?:-YUV420P\d*)?|AVC|AV1|x265|x264|YUV420P\d*|Ma10p|FLAC(?:x\d+)?|AAC(?:x\d+)?|OPUS|TrueHD|DTS(?:-HD)?|AC3|Hi10P|MKV|MP4|Fin|batch|Reseed(?:\s+V\d+)?|Vol\.?\s*\d+(?:-\d+)?)\b/gi

function stripReleaseNoise(raw: string): string {
  return raw
    .replace(BRACKETS, (_all, inner: string) => (NOISE_TOKEN.test(inner) ? ' ' : ` ${inner} `))
    .replace(PARENS, (_all, inner: string) => (NOISE_TOKEN.test(inner) ? ' ' : ` (${inner}) `))
    .replace(/\.(?:mkv|mp4|avi|ts)\b/gi, ' ')
    .replace(/_rev\d+\b/gi, ' ')
}

function splitCompactSlashes(text: string): string[] {
  const parts = text.split(/(?<=\p{Script=Han}|\p{Script=Hiragana}|\p{Script=Katakana})\/(?=[A-Za-z0-9])|(?<=[A-Za-z0-9])\/(?=\p{Script=Han}|\p{Script=Hiragana}|\p{Script=Katakana})/u)
  return parts.map(p => p.trim()).filter(Boolean)
}

function expandTermVariants(part: string): string[] {
  const out: string[] = []
  const parenMatch = /^(.{2,}?)\s*\(([^()]{2,})\)\s*$/.exec(part)
  if (parenMatch) {
    out.push(parenMatch[1].trim(), parenMatch[2].trim())
  }
  const cjkSplit = /^([A-Za-z0-9][A-Za-z0-9\s:'’!?.,&+-]{3,}?)\s+([\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}].{2,})$/u.exec(part)
  if (cjkSplit) {
    out.push(cjkSplit[2].trim(), cjkSplit[1].trim())
  }
  if (!parenMatch && !cjkSplit) out.push(part)
  return out
}

const SINGLE_VOLUME = /\bVol(?:ume)?\.?\s*0*\d{1,2}\b(?!\s*(?:[-~～–+&,]|\bto\b)\s*(?:Vol(?:ume)?\.?\s*)?\d)/i

export function isSingleVolume(raw: string): boolean {
  if (!raw) return false
  if (/\b(?:batch|complete|fin)\b/i.test(raw)) return false
  return SINGLE_VOLUME.test(raw)
}

export function queryTerms(title: string): string[] {
  const withoutGroup = title.replace(/^\s*\[[^\]]{1,60}\]\s*/, '')
  const cleaned = stripReleaseNoise(withoutGroup)
    .replace(RELEASE_NOISE, ' ')
    .replace(/\s+[\/|]\s+/g, ' / ')
    .replace(/\s+/g, ' ')
    .trim()
  const rawParts = cleaned
    .split(' / ')
    .flatMap(splitCompactSlashes)
    .flatMap(expandTermVariants)
    .map(part => part.replace(/^[\s/|]+|[\s/|]+$/g, '').replace(/\s+/g, ' ').trim())
    .filter(part => part.length >= 2)
  return [...new Set(rawParts)].slice(0, 4)
}
