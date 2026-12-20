/**
 * Idempotency-Key for proof / payment / complete.
 *
 * The backend remembers the key, so a retry after a dropped response returns the
 * first result instead of saving a second proof/payment or firing the webhook twice.
 * Make one key per logical submit (keep it in a screen ref), send the same key on
 * every retry of that submit, and start a new key only after it succeeded.
 */
export function newIdempotencyKey(): string {
  const random = () => Math.random().toString(16).slice(2, 10);
  return `${Date.now().toString(16)}-${random()}-${random()}-${random()}`;
}

/** A kept key and the exact request it was made for. */
export type KeptKey = { key: string; payload: string } | null;

/**
 * The key for this request: the kept one only if the request is exactly the same (a retry after a
 * lost response), otherwise a new one (different details are a different operation).
 */
export function keyForPayload(kept: KeptKey, payload: string): { key: string; payload: string } {
  return kept && kept.payload === payload ? kept : { key: newIdempotencyKey(), payload };
}
