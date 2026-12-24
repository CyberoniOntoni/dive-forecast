export const CONNECTION_ERROR = "Could not save that. Check your connection and try again.";

/**
 * A server action's answer, or `ok: false` when the call itself failed (no signal, or the server did not answer). Left to
 * throw inside a transition, that would replace the whole page with the error screen and lose what was typed.
 */
export async function answered<T>(call: Promise<T>, error: string = CONNECTION_ERROR): Promise<T | { ok: false; error: string }> {
  try {
    return await call;
  } catch {
    return { ok: false, error };
  }
}
