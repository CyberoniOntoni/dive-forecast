import type { RateLimiter } from "./cloudflare";

/**
 * Counts one for this visitor on a limiter from wrangler.jsonc, and says whether they are still under it. No limiter (Node), a
 * visitor with no address, or a limiter that fails lets the request through: it only guards against floods.
 */
export async function underLimit(limiter: RateLimiter | undefined, visitor: string | null | undefined, kind = ""): Promise<boolean> {
  if (!limiter || !visitor) return true;
  try {
    return (await limiter.limit({ key: kind ? `${kind} ${visitor}` : visitor })).success;
  } catch (error) {
    console.warn("A visitor limiter failed", error);
    return true;
  }
}
