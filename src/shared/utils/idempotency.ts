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
