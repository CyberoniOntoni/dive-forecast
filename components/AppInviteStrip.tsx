"use client";

import { usePathname } from "next/navigation";
import { useSyncExternalStore } from "react";
import { PLAY_STORE_URL } from "@/lib/android-app";

/**
 * localStorage key: once closed, the strip stays closed in this browser. /android stays reachable from /account. Named on
 * /privacy (On your device). A new key, not the beta invite's "android-beta-invite-closed": a diver who closed the call
 * for testers sees once that the app is out.
 */
const DISMISSED_KEY = "android-app-invite-closed";
const CHANGED_EVENT = "android-app-invite-changed";
/** The closed-test invite's old key: cleared on the next visit so the browser keeps nothing /privacy doesn't name. */
const OLD_BETA_KEY = "android-beta-invite-closed";

type View = "hidden" | "android" | "ios";

function subscribe(changed: () => void): () => void {
  window.addEventListener(CHANGED_EVENT, changed);
  window.addEventListener("storage", changed);
  return () => {
    window.removeEventListener(CHANGED_EVENT, changed);
    window.removeEventListener("storage", changed);
  };
}

function isIos(): boolean {
  const ua = navigator.userAgent;
  // iPadOS reports itself as a Mac; a touch screen gives it away.
  return /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
}

let oldKeyCleared = false;

function viewInBrowser(): View {
  try {
    if (!oldKeyCleared) {
      oldKeyCleared = true;
      window.localStorage.removeItem(OLD_BETA_KEY);
    }
    if (window.localStorage.getItem(DISMISSED_KEY)) return "hidden";
  } catch {
    // Storage blocked: show it; closing then lasts for this page only.
  }
  return isIos() ? "ios" : "android";
}

/** Nothing on the server, so a diver who closed it never sees it flash in. */
function viewOnServer(): View {
  return "hidden";
}

let closedHere = false;

/** The pages that show the invite. /android itself never does. */
const STRIP_PAGES = new Set(["/", "/account"]);

function close() {
  closedHere = true;
  try {
    window.localStorage.setItem(DISMISSED_KEY, "1");
  } catch {
    // Storage blocked: closedHere hides it until the page reloads.
  }
  window.dispatchEvent(new Event(CHANGED_EVENT));
}

/**
 * One thin line under the header pointing visitors to the Android app on Google Play, with the iPhone app as coming
 * soon. It costs the map a line on a phone, so it closes for good with one tap.
 */
export function AppInviteStrip() {
  const pathname = usePathname();
  const view = useSyncExternalStore(subscribe, () => (closedHere ? "hidden" : viewInBrowser()), viewOnServer);
  // Only on the map and the account page: a site page, a plan or the scoreboard needs that line of a phone's screen more.
  if (view === "hidden" || !STRIP_PAGES.has(pathname)) return null;

  // Inline, so a narrow line's ellipsis cuts the link's words rather than hiding the link whole; the vertical padding
  // makes the 40 px strip its tap area without changing the line.
  const link =
    "py-2.5 font-medium text-incoming underline decoration-incoming/50 underline-offset-2 hover:decoration-incoming focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-incoming rounded-sm";
  return (
    <aside
      aria-label="50Bar app"
      className="chart-bar flex min-h-10 shrink-0 items-center gap-2 border-b py-0 pr-1 text-sm print:hidden"
    >
      <PhoneIcon />
      <p className="m-0 min-w-0 flex-1 truncate py-2.5">
        {/* Below 640 px (a phone held upright) there is room for about 36 characters beside the close button, so the short
            words go there; wider screens, iPads and phones on their side included, get the full line. */}
        {view === "ios" ? (
          <>
            <span className="text-foam">
              <span className="sm:hidden">iPhone app coming soon.</span>
              <span className="max-sm:hidden">The 50Bar iPhone app is coming soon.</span>
            </span>{" "}
            <a href={PLAY_STORE_URL} className={link} target="_blank" rel="noopener noreferrer">
              <span className="sm:hidden">Android app</span>
              <span className="max-sm:hidden">On Android? Get it on Google Play</span>
            </a>
          </>
        ) : (
          <>
            <span className="text-foam">
              <span className="sm:hidden">50Bar for Android is out.</span>
              <span className="max-sm:hidden">The 50Bar Android app is out.</span>
            </span>{" "}
            <a href={PLAY_STORE_URL} className={link} target="_blank" rel="noopener noreferrer">
              <span className="sm:hidden">Get it</span>
              <span className="max-sm:hidden">Get it on Google Play</span>
            </a>
            <span className="text-foam/65 max-sm:hidden"> · iPhone app coming soon</span>
          </>
        )}
      </p>
      <button
        type="button"
        onClick={close}
        aria-label="Close the app invitation"
        title="Close"
        className="grid size-10 shrink-0 place-items-center rounded-full text-foam/70 hover:text-foam focus-visible:outline-2 focus-visible:outline-offset-[-4px] focus-visible:outline-incoming"
      >
        <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
          <path d="M6 6l12 12M18 6L6 18" />
        </svg>
      </button>
    </aside>
  );
}

function PhoneIcon() {
  return (
    <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" className="shrink-0 text-incoming" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <rect x="6" y="2.5" width="12" height="19" rx="2.5" />
      <path d="M10.5 18.5h3" />
    </svg>
  );
}
