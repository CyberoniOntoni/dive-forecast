import { unstable_isUnrecognizedActionError as isOldPageError } from "next/navigation";

export const CONNECTION_ERROR = "Could not save that. Check your connection and try again.";

/** What to tell the diver when a server action's call failed: `offline`, or, on a page older than the running version, to reload it. */
export function callError(caught: unknown, offline: string = CONNECTION_ERROR): string {
  return isOldPageError(caught) ? "50Bar was updated since you opened this page. Reload the page, then try again." : offline;
}

/**
 * A server action's answer, or `ok: false` when the call itself failed (no signal, or the server did not answer). Left to
 * throw inside a transition, that would replace the whole page with the error screen and lose what was typed.
 */
export async function answered<T>(call: Promise<T>, error: string = CONNECTION_ERROR): Promise<T | { ok: false; error: string }> {
  try {
    return await call;
  } catch (caught) {
    return { ok: false, error: callError(caught, error) };
  }
}
