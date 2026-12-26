export class HttpError extends Error {
  constructor(message: string, public status = 0, public retryAfter = 0) { super(message) }
}

export function publicUrl(raw: string, base?: string): URL {
  const url = new URL(raw, base)
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '')
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password ||
      (url.port && !['80', '443'].includes(url.port)) || !host.includes('.') || host.endsWith('.local') ||
      host.endsWith('.internal') || host === 'localhost' || host.includes(':') ||
      /^(?:0|10|127|169\.254|192\.168|172\.(?:1[6-9]|2\d|3[01])|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])|192\.0\.0|198\.(?:18|19)|22[4-9]|23\d|24\d|25\d)\./.test(host)) {
    throw new HttpError('URL must address a public HTTP(S) host', 400)
  }
  url.hash = ''
  return url
}

export function retryAfterMs(value: string | null): number {
  if (!value) return 0
  const seconds = Number(value)
  const delay = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(value) - Date.now()
  return Number.isFinite(delay) ? Math.min(86400000, Math.max(0, delay)) : 0
}

export async function readBytes(response: Response, maxBytes: number): Promise<Uint8Array> {
  if (Number(response.headers.get('content-length')) > maxBytes) {
    await response.body?.cancel()
    throw new HttpError('Response exceeds size limit', 413)
  }
  const reader = response.body?.getReader()
  if (!reader) return new Uint8Array()
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    for (;;) {
      const {done, value} = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > maxBytes) throw new HttpError('Response exceeds size limit', 413)
      chunks.push(value)
    }
  } catch (error) {
    await reader.cancel().catch(() => {})
    throw error
  } finally { reader.releaseLock() }
  const out = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) { out.set(chunk, offset); offset += chunk.length }
  return out
}

export async function boundedFetch(raw: string, init: RequestInit = {}, options: {
  timeoutMs?: number; maxBytes?: number; allow?: (url: URL) => boolean
} = {}): Promise<Response> {
  let url = publicUrl(raw)
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(new Error('Upstream deadline exceeded')), options.timeoutMs ?? 12000)
  const abort = () => controller.abort(init.signal?.reason)
  init.signal?.addEventListener('abort', abort, {once: true})
  if (init.signal?.aborted) abort()
  const headers = new Headers(init.headers)
  try {
    for (let hop = 0; hop <= 4; hop++) {
      if (options.allow && !options.allow(url)) throw new HttpError('Upstream URL not allowed', 403)
      const response = await fetch(url.toString(), {...init, headers, redirect: 'manual', signal: controller.signal})
      if ([301, 302, 303, 307, 308].includes(response.status)) {
        const location = response.headers.get('location')
        await response.body?.cancel()
        if (!location || hop === 4 || (init.method && init.method !== 'GET' && init.method !== 'HEAD')) throw new HttpError('Unsupported upstream redirect', 502)
        const next = publicUrl(location, url.toString())
        if (next.origin !== url.origin) { headers.delete('authorization'); headers.delete('cookie') }
        url = next
        continue
      }
      const bytes = await readBytes(response, options.maxBytes ?? 2 * 1024 * 1024)
      const resultHeaders = new Headers(response.headers)
      resultHeaders.delete('content-encoding')
      resultHeaders.delete('content-length')
      return new Response([204, 205, 304].includes(response.status) ? null : bytes, {status:response.status, headers:resultHeaders})
    }
    throw new HttpError('Too many redirects', 502)
  } finally {
    clearTimeout(timer)
    init.signal?.removeEventListener('abort', abort)
  }
}

export function safeLink(raw: string | null | undefined, base?: string): string {
  if (!raw) return ''
  try { return publicUrl(raw, base).toString() } catch { return '' }
}
