export const BOOTH_TOKENS_KEY = 'reunion.boothTokens'

export interface StorageLike {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
}

function defaultStorage(): StorageLike | null {
  try {
    return globalThis.localStorage ?? null
  } catch {
    return null
  }
}

export function parseBoothTokens(raw: string | null): Record<string, string> {
  if (!raw) return {}
  try {
    const parsed = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const out: Record<string, string> = {}
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof v === 'string' && v) out[k] = v
    }
    return out
  } catch {
    return {}
  }
}

export function readBoothTokens(storage: StorageLike | null = defaultStorage()): Record<string, string> {
  if (!storage) return {}
  try {
    return parseBoothTokens(storage.getItem(BOOTH_TOKENS_KEY))
  } catch {
    return {}
  }
}

export function readBoothToken(id: number, storage: StorageLike | null = defaultStorage()): string | null {
  return readBoothTokens(storage)[String(id)] ?? null
}

export function saveBoothToken(id: number, token: string, storage: StorageLike | null = defaultStorage()): void {
  if (!storage) return
  try {
    const map = readBoothTokens(storage)
    map[String(id)] = token
    storage.setItem(BOOTH_TOKENS_KEY, JSON.stringify(map))
  } catch {
    /* private browsing or quota full */
  }
}

export function removeBoothToken(id: number, storage: StorageLike | null = defaultStorage()): void {
  if (!storage) return
  try {
    const map = readBoothTokens(storage)
    if (!(String(id) in map)) return
    delete map[String(id)]
    storage.setItem(BOOTH_TOKENS_KEY, JSON.stringify(map))
  } catch {
    /* ignore */
  }
}
