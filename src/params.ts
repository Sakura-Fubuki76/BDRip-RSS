export function integer(value: string | undefined, fallback: number, max: number, min = 1): number {
  if (value === undefined) return fallback
  const n = Number(value)
  return Number.isSafeInteger(n) ? Math.min(max, Math.max(min,n)) : fallback
}
