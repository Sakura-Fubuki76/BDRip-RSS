import {
  explicitSeason,
  foldCjk,
  hasSeasonHint,
  identityKey,
  isMovieHint,
  looseIdentityKey,
  queryTerms,
  subtitleOf,
  withoutSeason,
  withoutSubtitle,
} from './title'
import { boundedFetch } from './http'

const UA = 'rss-worker/0.1 (+https://github.com/Sakura-Fubuki76/BDRip-RSS)'
const ANILIST_UA = 'Sakura-Fubuki76/mpvRx/2.7.3 (https://github.com/Sakura-Fubuki76/mpvRx)'

export class BangumiTransientError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'BangumiTransientError'
  }
}

export interface BangumiSubject {
  id: number
  name?: string
  name_cn?: string
  summary?: string
  date?: string
  platform?: string
  score?: number
  rating?: { score?: number }
  infobox?: Array<{ key: string; value: unknown }>
  images?: { large?: string; common?: string; medium?: string; small?: string }
}

export interface MatchedSubject {
  id: number
  name: string
  nameCn: string

  displayTitle: string
  cover: string | null

  summary: string
  score: number

  via: 'exact' | 'fuzzy'
}

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms))
}

function similarity(a: string, b: string): number {
  if (!a.length || !b.length) return 0
  const row = new Array<number>(b.length + 1).fill(0)
  let bestLength = 0
  for (let i = 1; i <= a.length; i += 1) {
    let diag = 0
    for (let j = 1; j <= b.length; j += 1) {
      const carry = row[j]
      row[j] = a[i - 1] === b[j - 1] ? diag + 1 : Math.max(row[j], row[j - 1])
      diag = carry
      if (row[j] > bestLength) bestLength = row[j]
    }
  }
  return bestLength / Math.max(a.length, b.length)
}

async function searchSubjectsInternal(
  keyword: string,
  limit = 10,
): Promise<{ items: BangumiSubject[]; transientError: boolean }> {
  if (keyword.length < 2) return { items: [], transientError: false }
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const res = await boundedFetch(`https://api.bgm.tv/v0/search/subjects?limit=${limit}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'user-agent': UA },

        body: JSON.stringify({ keyword, sort: 'match', filter: { type: [2] } }),
        signal: AbortSignal.timeout(8000),
      })
      if (res.status === 429 || res.status >= 500) {
        if (attempt === 0) {
          const retryAfter = Number(res.headers.get('retry-after') ?? 1)
          await sleep(Math.min(Math.max(retryAfter, 1), 3) * 1000)
          continue
        }
        return { items: [], transientError: true }
      }
      if (!res.ok) return { items: [], transientError: false }
      const payload = (await res.json()) as { data?: BangumiSubject[] }
      return { items: payload.data ?? [], transientError: false }
    } catch {
      if (attempt === 0) {
        await sleep(1000)
        continue
      }
      return { items: [], transientError: true }
    }
  }
  return { items: [], transientError: true }
}

export async function searchSubjects(keyword: string, limit = 10): Promise<BangumiSubject[]> {
  return (await searchSubjectsInternal(keyword, limit)).items
}

function primaryNames(subject: BangumiSubject): string[] {
  return [subject.name, subject.name_cn].filter((value): value is string => Boolean(value && value.trim()))
}

export function aliasesOf(subject: BangumiSubject): string[] {
  const out: string[] = []
  for (const item of subject.infobox ?? []) {
    if (item.key !== '别名' && item.key !== '中文名') continue
    if (typeof item.value === 'string') {
      const trimmed = item.value.trim()
      if (trimmed) out.push(trimmed)
    } else if (Array.isArray(item.value)) {
      for (const row of item.value) {
        const val = typeof row === 'string' ? row : (row as { v?: string })?.v
        if (val && val.trim()) out.push(val.trim())
      }
    }
  }
  return out
}

function allNames(subject: BangumiSubject): string[] {
  return [...new Set([...primaryNames(subject), ...aliasesOf(subject)])]
}

function subjectSeason(subject: BangumiSubject): number | null {
  for (const name of primaryNames(subject)) {
    const s = explicitSeason(name)
    if (s !== null) return s
  }
  for (const alias of aliasesOf(subject)) {
    const s = explicitSeason(alias)
    if (s !== null) return s
  }
  return null
}

function coverOf(subject: BangumiSubject): string | null {
  const image = subject.images?.large ?? subject.images?.common ?? subject.images?.medium
  return image ? image.replace(/^http:/, 'https:') : null
}

function nameScore(a: string, b: string): number {
  if (!a.length || !b.length) return 0
  const shorter = a.length <= b.length ? a : b
  const longer = a.length <= b.length ? b : a

  if (shorter.length >= 4 && longer.includes(shorter) && shorter.length / longer.length >= 0.2) return 0.9

  return Math.max(similarity(a, b), similarity(foldCjk(a), foldCjk(b)))
}

function isMovieSubject(subject: BangumiSubject): boolean {
  return subject.platform === '剧场版' || isMovieHint(subject.name ?? '') || isMovieHint(subject.name_cn ?? '')
}

function narrowMovie(candidates: BangumiSubject[], movieQuery: boolean): BangumiSubject[] {
  if (!movieQuery || candidates.length <= 1) return candidates
  const movies = candidates.filter(isMovieSubject)
  return movies.length > 0 ? movies : candidates
}

function coreKeys(input: string | BangumiSubject, format = '', keepSubtitle = false): Set<string> {
  const names = typeof input === 'string' ? [input] : allNames(input)
  const keys = new Set<string>()
  for (const name of names) {
    const seasonless = withoutSeason(name)

    const subtitleless = withoutSubtitle(name)

    const candidates = keepSubtitle
      ? [seasonless]
      : [seasonless, withoutSubtitle(seasonless), withoutSeason(subtitleless)]
    for (const candidate of candidates) {
      const folded = foldCjk(candidate)
      for (const variant of [candidate, folded]) {
        const key = identityKey(variant, format)
        if (key.length >= 2) keys.add(key)
        const loose = looseIdentityKey(variant, format)
        if (loose.length >= 2) keys.add(loose)
      }
    }
  }
  return keys
}

const ROMAJI_SEASON = /^(.*?)[\s:]*(?:season\s*([0-9]+)|(ii|iii|iv)(?=[\s:～~\-]|$))/i
const ROMAN_SEASON: Record<string, number> = { ii: 2, iii: 3, iv: 4 }

function romajiSeasonCore(name: string): { key: string; season: number } | null {
  const match = name.match(ROMAJI_SEASON)
  if (!match) return null
  const prefix = identityKey(match[1])
  if (prefix.length < 2) return null
  const season = match[2] ? Number(match[2]) : ROMAN_SEASON[(match[3] ?? '').toLowerCase()]
  if (!season) return null
  return { key: prefix, season }
}

function subtitleKeys(input: string | BangumiSubject): Set<string> {
  const names = typeof input === 'string' ? [input] : allNames(input)
  const keys = new Set<string>()
  for (const name of names) {
    const subtitle = subtitleOf(name)
    if (!subtitle) continue
    for (const variant of [subtitle, foldCjk(subtitle)]) {
      const key = identityKey(variant)
      if (key.length >= 2) keys.add(key)
    }
  }
  return keys
}

function seasonPreference(
  term: string,
  wantedSeason: number | null,
  hits: BangumiSubject[],
  candidate: BangumiSubject,
): BangumiSubject | null {
  if (wantedSeason === null || wantedSeason < 2) return null
  if (subjectSeason(candidate) === wantedSeason) return null
  const coreWanted = coreKeys(term)
  if (coreWanted.size === 0) return null
  const matching = hits.filter(hit => {
    if (subjectSeason(hit) !== wantedSeason) return false
    const keys = coreKeys(hit)
    for (const key of keys) if (coreWanted.has(key)) return true
    return false
  })
  return matching.length === 1 ? matching[0] : null
}

function pickByScore(candidates: BangumiSubject[], wanted: string): MatchedSubject | null {
  const ranked = candidates
    .map(hit => ({ subject: hit, score: bestScore(wanted, hit) }))
    .sort((a, b) => b.score - a.score)
  if (ranked.length === 1) return toMatched(ranked[0].subject, 'exact')
  if (ranked[0].score >= 0.9 && ranked[0].score - (ranked[1]?.score ?? 0) >= 0.12) {
    return toMatched(ranked[0].subject, 'exact')
  }
  return null
}

function bestScore(wanted: string, subject: BangumiSubject): number {
  return Math.max(
    0,
    ...allNames(subject).map(name => {
      const key = identityKey(name)

      if (key === wanted) return 1
      return nameScore(wanted, key)
    }),
  )
}

const GENERIC_TITLE = /(项目列表|作品列表|公告|索引|目录|说明)/

function normalizeSummary(value: string | undefined): string {
  if (!value) return ''
  return value
    .replace(/\r\n?/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/[ \t]+/g, ' ')
    .trim()
}

function preferEarlierSeason(
  candidates: BangumiSubject[],
  term: string,
  wantedSeason: number | null,
  movieQuery: boolean,
): BangumiSubject[] {
  if (wantedSeason !== null && wantedSeason >= 2) {
    const exactSeason = candidates.filter(hit => subjectSeason(hit) === wantedSeason)
    return exactSeason.length > 0 ? exactSeason : candidates
  }
  if (hasSeasonHint(term) || movieQuery) return candidates
  const base = candidates.filter(
    hit => !primaryNames(hit).some(hasSeasonHint) && !hasSeasonHint(hit.platform ?? ''),
  )
  return base.length > 0 ? base : candidates
}

const COUR_HINT = /(?:第\s*[0-9一二三四2-9]\s*(?:クール|部分|part)|\bcour\b|\bpart\s*[0-9])/i

function preferWholeSeason(candidates: BangumiSubject[], term: string): BangumiSubject[] {
  if (COUR_HINT.test(term)) return candidates
  const whole = candidates.filter(hit => !allNames(hit).some(name => COUR_HINT.test(name)))
  return whole.length > 0 ? whole : candidates
}

function matchBySeasonEvidence(
  term: string,
  wantedSeason: number,
  hits: BangumiSubject[],
): BangumiSubject | null {
  const baseWanted = identityKey(withoutSeason(term))
  const looseBaseWanted = looseIdentityKey(withoutSeason(term))
  if (baseWanted.length < 2) return null

  let seasonHits = hits.filter(hit => subjectSeason(hit) === wantedSeason)
  if (seasonHits.length > 1) seasonHits = preferWholeSeason(seasonHits, term)
  if (seasonHits.length === 0) return null

  const exactBase = seasonHits.filter(hit =>
    allNames(hit).some(name => {

      const stripped = withoutSubtitle(withoutSeason(name))
      return identityKey(stripped) === baseWanted || looseIdentityKey(stripped) === looseBaseWanted
    }),
  )
  if (exactBase.length === 1) return exactBase[0]

  const fuzzyBase = seasonHits
    .map(hit => ({
      subject: hit,
      score: Math.max(0, ...allNames(hit).map(name => nameScore(baseWanted, identityKey(withoutSeason(name))))),
    }))
    .filter(row => row.score >= 0.55)
    .sort((a, b) => b.score - a.score)
  if (fuzzyBase.length === 1) return fuzzyBase[0].subject
  if (fuzzyBase.length > 1 && fuzzyBase[0].score - fuzzyBase[1].score >= 0.12) return fuzzyBase[0].subject
  return null
}

function matchFromCandidates(
  term: string,
  wantedSeason: number | null,
  movieQuery: boolean,
  hits: BangumiSubject[],
): MatchedSubject | null {
  if(wantedSeason!==null) hits=hits.filter(hit=>subjectSeason(hit)===wantedSeason)
  if(movieQuery) hits=hits.filter(isMovieSubject)
  if (hits.length === 0) return null
  const wanted = identityKey(term, movieQuery ? 'MOVIE' : '')
  const looseWanted = looseIdentityKey(term, movieQuery ? 'MOVIE' : '')
  if (wanted.length < 2) return null

  const termHasSeason = explicitSeason(term) !== null
  const fmtOf = (hit: BangumiSubject) =>
    movieQuery && (hit.platform === '剧场版' || isMovieHint(hit.name ?? '') || isMovieHint(hit.name_cn ?? ''))
      ? 'MOVIE'
      : ''

  if (wantedSeason !== null && wantedSeason >= 2 && !termHasSeason) {
    const bySeason = matchBySeasonEvidence(term, wantedSeason, hits)
    if (bySeason) return toMatched(bySeason, 'exact')
  }

  {
    const primaryExact = narrowMovie(
      preferEarlierSeason(
        hits.filter(hit => primaryNames(hit).some(name => identityKey(name, fmtOf(hit)) === wanted)),
        term,
        wantedSeason,
        movieQuery,
      ),
      movieQuery,
    )
    if (primaryExact.length === 1) {
      return toMatched(seasonPreference(term, wantedSeason, hits, primaryExact[0]) ?? primaryExact[0], 'exact')
    }

    const allExact = narrowMovie(
      preferEarlierSeason(
        hits.filter(hit => allNames(hit).some(name => identityKey(name, fmtOf(hit)) === wanted)),
        term,
        wantedSeason,
        movieQuery,
      ),
      movieQuery,
    )
    if (allExact.length === 1) {
      return toMatched(seasonPreference(term, wantedSeason, hits, allExact[0]) ?? allExact[0], 'exact')
    }
    if (allExact.length > 1) return null

    const looseExact = narrowMovie(
      preferEarlierSeason(
        hits.filter(hit => allNames(hit).some(name => looseIdentityKey(name, fmtOf(hit)) === looseWanted)),
        term,
        wantedSeason,
        movieQuery,
      ),
      movieQuery,
    )
    if (looseExact.length === 1) {
      return toMatched(seasonPreference(term, wantedSeason, hits, looseExact[0]) ?? looseExact[0], 'exact')
    }
    if (looseExact.length > 1) return null

    if (wantedSeason !== null && wantedSeason >= 2) {
      const wantedRomaji = romajiSeasonCore(term)
      if (wantedRomaji && wantedRomaji.season === wantedSeason) {
        const romajiHits = hits.filter(hit =>
          allNames(hit).some(name => {
            const info = romajiSeasonCore(name)
            return info !== null && info.key === wantedRomaji.key && info.season === wantedSeason
          }),
        )
        const whole = preferWholeSeason(romajiHits, term)
        if (whole.length === 1) return toMatched(whole[0], 'exact')
        if (whole.length > 1) {
          const picked = pickByScore(whole, wanted)
          if (picked) return picked
        }
      }
    }

    const termHasSubtitle = subtitleOf(term).length >= 2
    const coreWanted = coreKeys(term, movieQuery ? 'MOVIE' : '', termHasSubtitle)
    if (coreWanted.size > 0) {
      const coreExact = narrowMovie(
        preferEarlierSeason(
          hits.filter(hit => {
            const keys = coreKeys(hit, fmtOf(hit), termHasSubtitle)
            for (const key of keys) if (coreWanted.has(key)) return true
            return false
          }),
          term,
          wantedSeason,
          movieQuery,
        ),
        movieQuery,
      )
      if (coreExact.length === 1) return toMatched(coreExact[0], 'exact')
      if (coreExact.length > 1) {

        if (wantedSeason !== null && wantedSeason >= 2) {
          const sameSeason = coreExact.filter(hit => subjectSeason(hit) === wantedSeason)
          if (sameSeason.length === 1) return toMatched(sameSeason[0], 'exact')
          if (sameSeason.length > 1) return pickByScore(sameSeason, wanted) ?? null
          const mainSeries = coreExact.filter(hit => subjectSeason(hit) === null)
          if (mainSeries.length === 1) return toMatched(mainSeries[0], 'exact')
          if (mainSeries.length > 1) return pickByScore(mainSeries, wanted) ?? null
        }

        const wantedSubtitles = subtitleKeys(term)
        if (wantedSubtitles.size > 0) {
          const bySubtitle = coreExact.filter(hit => {
            const keys = subtitleKeys(hit)
            for (const key of keys) if (wantedSubtitles.has(key)) return true
            return false
          })
          if (bySubtitle.length === 1) return toMatched(bySubtitle[0], 'exact')
        }
      }
      if (coreExact.length > 1) {

        const narrowed = coreExact
          .map(hit => ({ subject: hit, score: bestScore(wanted, hit) }))
          .sort((a, b) => b.score - a.score)
        if (narrowed.length === 1) return toMatched(narrowed[0].subject, 'exact')
        if (narrowed[0].score >= 0.9 && narrowed[0].score - (narrowed[1]?.score ?? 0) >= 0.12) {
          return toMatched(narrowed[0].subject, 'exact')
        }
      }
    }
  }

  if (wantedSeason !== null && wantedSeason >= 2 && termHasSeason) {
    const bySeason = matchBySeasonEvidence(term, wantedSeason, hits)
    if (bySeason) return toMatched(bySeason, 'exact')
  }

  const scoreWanted =
    wantedSeason !== null && wantedSeason >= 2 && !termHasSeason
      ? identityKey(withoutSeason(term))
      : wanted
  const hasMainSeries = hits.some(
    hit => !hasSeasonHint(hit.platform ?? '') && bestScore(scoreWanted, hit) >= 0.55,
  )
  const ranked = hits
    .map(hit => {
      let delta = 0
      if (wantedSeason !== null && wantedSeason >= 2) {
        delta = subjectSeason(hit) === wantedSeason ? 0.15 : -0.2
      } else {
        const inName = primaryNames(hit).some(hasSeasonHint)
        const inPlatform = hasMainSeries && hasSeasonHint(hit.platform ?? '')
        if (!hasSeasonHint(term) && !movieQuery && (inName || inPlatform)) delta = -0.2
      }
      return { subject: hit, score: bestScore(scoreWanted, hit) + delta }
    })
    .sort((a, b) => b.score - a.score)

  const best = ranked[0]
  const runnerUp = ranked[1]?.score ?? 0
  if (best && best.score >= 0.55 && best.score - runnerUp >= 0.12) return toMatched(best.subject, 'fuzzy')
  return null
}

interface AniListMedia {
  id: number
  format?: string
  episodes?: number
  title?: { romaji?: string; english?: string; native?: string }
  synonyms?: string[]
}

function hasCjkOrKana(text: string): boolean {
  return /[\u3040-\u30ff\u4e00-\u9fff]/.test(text)
}

async function resolveAniListNativeQueries(term: string, wantedSeason: number | null, movieQuery: boolean): Promise<string[]> {
  if (hasCjkOrKana(term) || term.length < 2) return []
  const searchTerm = wantedSeason !== null && wantedSeason >= 2 ? withoutSeason(term) : term
  try {
    const res = await boundedFetch('https://graphql.anilist.co', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json',
        'user-agent': ANILIST_UA,
      },
      body: JSON.stringify({
        query:
          'query ($search: String) { Page(page: 1, perPage: 20) { media(search: $search, type: ANIME) { id format episodes title { romaji english native } synonyms } } }',
        variables: { search: searchTerm },
      }),
      signal: AbortSignal.timeout(8000),
    })
    if (!res.ok) return []
    const payload = (await res.json()) as { data?: { Page?: { media?: AniListMedia[] } } }
    const candidates = payload.data?.Page?.media ?? []
    if (candidates.length === 0) return []

    const wanted = identityKey(term, movieQuery ? 'MOVIE' : '')
    const looseWanted = looseIdentityKey(term, movieQuery ? 'MOVIE' : '')
    const baseWanted = identityKey(withoutSeason(term), movieQuery ? 'MOVIE' : '')

    const namesOf = (m: AniListMedia): string[] =>
      [m.title?.native, m.title?.romaji, m.title?.english, ...(m.synonyms ?? [])].filter(
        (v): v is string => Boolean(v && v.trim()),
      )

    let matched = candidates.filter(m => {
      const fmt = movieQuery && m.format === 'MOVIE' ? 'MOVIE' : ''
      return namesOf(m).some(n => identityKey(n, fmt) === wanted || looseIdentityKey(n, fmt) === looseWanted)
    })

    if (matched.length === 0 && wantedSeason !== null && wantedSeason >= 2) {
      matched = candidates.filter(m =>
        namesOf(m).some(
          n => explicitSeason(n) === wantedSeason && identityKey(withoutSeason(n)) === baseWanted,
        ),
      )
    }

    if (matched.length > 1 && wantedSeason === null && !movieQuery) {
      const tvOnly = matched.filter(m => m.format === 'TV' || m.format === 'ONA')
      if (tvOnly.length === 1) matched = tvOnly
    }

    const natives = [...new Set(matched.map(m => m.title?.native?.trim()).filter((v): v is string => Boolean(v && hasCjkOrKana(v))))]
    if (natives.length !== 1) return []
    const cjkSynonyms = (matched[0].synonyms ?? []).filter(s => hasCjkOrKana(s))
    return [...new Set([...natives, ...cjkSynonyms])].slice(0,2)
  } catch {
    return []
  }
}

export async function matchSubject(
  title: string,
  options?: { throwOnTransientError?: boolean },
): Promise<MatchedSubject | null> {
  if (GENERIC_TITLE.test(title)) return null
  const terms = queryTerms(title)
  const titleSeason = explicitSeason(title)
  const movieQuery = isMovieHint(title) || /\[\s*MOVIE\b/i.test(title)
  let hadTransientError = false

  let fuzzyFallback: MatchedSubject | null = null

  for (const term of terms) {
    const { items: hits, transientError } = await searchSubjectsInternal(term)
    if (transientError) hadTransientError = true
    const wantedSeason = explicitSeason(term) ?? titleSeason
    const matched = matchFromCandidates(term, wantedSeason, movieQuery || isMovieHint(term), hits)
    if (!matched) continue
    if (matched.via === 'exact') return matched
    fuzzyFallback ??= matched
  }

  for (const term of terms) {
    if (hasCjkOrKana(term)) continue
    const wantedSeason = explicitSeason(term) ?? titleSeason
    const nativeTerms = await resolveAniListNativeQueries(term, wantedSeason, movieQuery || isMovieHint(term))
    for (const nativeTerm of nativeTerms) {
      const { items: hits, transientError } = await searchSubjectsInternal(nativeTerm)
      if (transientError) hadTransientError = true
      const matched = matchFromCandidates(nativeTerm, wantedSeason, movieQuery || isMovieHint(term), hits)
      if (matched) return matched
    }
  }

  if (fuzzyFallback) return fuzzyFallback

  if (hadTransientError && options?.throwOnTransientError) {
    throw new BangumiTransientError(`Bangumi search transiently failed for: ${title}`)
  }
  return null
}

function toMatched(subject: BangumiSubject, via: 'exact' | 'fuzzy'): MatchedSubject {
  const name = subject.name ?? ''
  const nameCn = subject.name_cn ?? ''
  return {
    id: subject.id,
    name,
    nameCn,
    displayTitle: nameCn || name,
    cover: coverOf(subject),
    summary: normalizeSummary(subject.summary),
    score: typeof subject.rating?.score === 'number' ? subject.rating.score : typeof subject.score === 'number' ? subject.score : 0,
    via,
  }
}

export async function subjectDetail(id: number): Promise<BangumiSubject | null> {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const res = await boundedFetch(`https://api.bgm.tv/v0/subjects/${id}`, {
        headers: { 'user-agent': UA, 'content-type': 'application/json' },
        signal: AbortSignal.timeout(8000),
      })
      if (res.status === 429 || res.status >= 500) {
        if (attempt === 0) {
          await sleep(1000)
          continue
        }
        return null
      }
      if (!res.ok) return null
      return (await res.json()) as BangumiSubject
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

export async function resolveSubject(
  title: string,
  options?: { throwOnTransientError?: boolean },
): Promise<MatchedSubject | null> {
  const matched = await matchSubject(title, options)
  if (!matched) return null
  if (matched.summary && matched.cover) return matched
  const detail = await subjectDetail(matched.id)
  if (!detail) return matched
  return {
    ...matched,
    displayTitle: matched.displayTitle || (detail.name_cn || detail.name || ''),
    summary: matched.summary || normalizeSummary(detail.summary),
    cover: matched.cover ?? coverOf(detail),
  }
}
