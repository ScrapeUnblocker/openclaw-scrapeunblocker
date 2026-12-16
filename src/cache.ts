const MAX_ENTRIES = 100;
const DEFAULT_TTL_MINUTES = 15;

/** `tools.web.search.cacheTtlMinutes` in milliseconds: 15 minutes by default, 0 turns the cache off. */
export function cacheTtlMs(cacheTtlMinutes: unknown): number {
  const minutes =
    typeof cacheTtlMinutes === "number" && Number.isFinite(cacheTtlMinutes) ? cacheTtlMinutes : DEFAULT_TTL_MINUTES;
  return Math.max(0, minutes) * 60_000;
}

export class TtlCache<T> {
  private readonly entries = new Map<string, { storedAt: number; value: T }>();

  get(key: string, ttlMs: number, now = Date.now()): T | undefined {
    const entry = this.entries.get(key);
    return entry && now - entry.storedAt < ttlMs ? entry.value : undefined;
  }

  set(key: string, value: T, now = Date.now()): void {
    this.entries.delete(key);
    this.entries.set(key, { storedAt: now, value });
    const oldest = this.entries.keys().next().value;
    if (this.entries.size > MAX_ENTRIES && oldest !== undefined) this.entries.delete(oldest);
  }
}
