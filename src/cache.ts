export function matchesEtag(value: string | undefined, etag: string | null): boolean {
  if (!value || !etag) return false
  return value.split(',').some(tag => tag.trim()==='*' || tag.trim().replace(/^W\//,'')===etag.replace(/^W\//,''))
}
