"use client";

import type { MouseEvent, ReactNode } from "react";

/**
 * A link to a place on the same page that scrolls there and moves focus without touching the URL. A plain `#id` link
 * pushes a history entry the app router cannot go back to (its state is null), so Back after a later in-app link would
 * change the address but not the page. The target gets `tabindex="-1"` only while it holds that focus, so a click
 * elsewhere on the page never lands focus on a whole-page wrapper.
 */
export function InPageLink({
  target,
  className,
  children,
  shareable = false,
}: {
  target: string;
  className?: string;
  children: ReactNode;
  /** Put `#target` in the address bar too (a plan day to send someone), replacing the entry so Back still works. */
  shareable?: boolean;
}) {
  const jump = (event: MouseEvent<HTMLAnchorElement>) => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const element = document.getElementById(target);
    if (!element) return;
    event.preventDefault();
    element.scrollIntoView({ block: "start" });
    if (!element.hasAttribute("tabindex")) {
      element.setAttribute("tabindex", "-1");
      // Off again on blur, or at the next press anywhere (a click inside the target would focus it, not blur it).
      const listening = new AbortController();
      const drop = () => {
        element.removeAttribute("tabindex");
        listening.abort();
      };
      element.addEventListener("blur", drop, { signal: listening.signal });
      document.addEventListener("pointerdown", drop, { capture: true, signal: listening.signal });
    }
    element.focus({ preventScroll: true });
    // Null state: the app router then copies its own state onto the entry and takes the new URL as its own, so a later
    // refresh keeps the hash (a plain hash link leaves the entry with no router state at all).
    if (shareable) window.history.replaceState(null, "", `#${target}`);
  };
  return (
    <a href={`#${target}`} className={className} onClick={jump}>
      {children}
    </a>
  );
}

/** Hidden until a keyboard user tabs to it ("Skip to content", "Skip to the map"). */
export function SkipLink({ target, children }: { target: string; children: ReactNode }) {
  return (
    <InPageLink target={target} className="skip-link">
      {children}
    </InPageLink>
  );
}
