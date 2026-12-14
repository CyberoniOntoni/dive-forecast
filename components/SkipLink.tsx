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
      element.addEventListener("blur", () => element.removeAttribute("tabindex"), { once: true });
    }
    element.focus({ preventScroll: true });
    // replaceState keeps the router's own state on the entry, which is what a plain hash link loses.
    if (shareable) window.history.replaceState(window.history.state, "", `#${target}`);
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
