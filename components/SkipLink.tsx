"use client";

import type { MouseEvent, ReactNode } from "react";

/**
 * A "skip to" link that moves focus without touching the URL. A plain `#id` link pushes a history entry the app router
 * cannot go back to (its state is null), so Back after a later in-app link would change the address but not the page.
 */
export function SkipLink({ target, children }: { target: string; children: ReactNode }) {
  const skip = (event: MouseEvent<HTMLAnchorElement>) => {
    const element = document.getElementById(target);
    if (!element) return;
    event.preventDefault();
    element.scrollIntoView({ block: "start" });
    element.focus({ preventScroll: true });
  };
  return (
    <a href={`#${target}`} className="skip-link" onClick={skip}>
      {children}
    </a>
  );
}
