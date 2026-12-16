import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import { PLAY_STORE_URL, SUPPORT_EMAIL } from "@/lib/android-app";

export const metadata: Metadata = {
  title: "Get the Android app · 50Bar",
  description:
    "50Bar: Maldives Dive Currents for Android is on Google Play. Free, no ads. The iPhone app is coming soon.",
};

const PROSE =
  "flex flex-col gap-2 text-sm leading-6 text-foam/85 [&_a]:underline [&_a]:decoration-foam/40 [&_a]:underline-offset-4 [&_a:hover]:text-foam [&_ul]:list-disc [&_ul]:space-y-1 [&_ul]:pl-5";

function Section({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section id={id} className="flex min-w-0 scroll-mt-4 flex-col gap-2 surface p-4 sm:p-5" aria-labelledby={`${id}-heading`}>
      <h2 id={`${id}-heading`} className="text-base font-semibold text-foam">
        {title}
      </h2>
      <div className={PROSE}>{children}</div>
    </section>
  );
}

const BUTTON =
  "button-primary w-fit !no-underline hover:!text-ink";

/** The Android app on Google Play (lib/android-app.ts), linked from /account. Once the closed test's how-to-join page. */
export default function AndroidAppPage() {
  return (
    <main className="mx-auto flex min-h-0 w-full max-w-3xl min-w-0 flex-1 flex-col gap-5 overflow-y-auto px-4 py-5 sm:px-8 sm:py-8">
      <header className="rise-in flex min-w-0 flex-col gap-2">
        <p className="eyebrow">Android app</p>
        <h1 className="text-2xl font-semibold tracking-tight text-foam">50Bar for Android</h1>
        <p className="text-sm leading-6 text-foam/80">
          50Bar: Maldives Dive Currents is on Google Play. Anyone who dives here knows the current makes or breaks a
          channel dive, and guessing it from tide tables is not good enough. The app puts the same forecast as
          50bar.app in your pocket, with saved atolls for when there is no signal. It is free, with no ads.
        </p>
        <a href={PLAY_STORE_URL} className={BUTTON} target="_blank" rel="noopener noreferrer">
          Get it on Google Play
        </a>
      </header>

      <Section id="what" title="What it does">
        <ul>
          <li>Current forecast for 300+ dive sites across all atolls: strength, direction, tide and slack times, for the week ahead</li>
          <li>Map with live current arrows and a sheltered water layer, so you can see where it&rsquo;s calm</li>
          <li>Report the current after your dive</li>
          <li>Rate and review sites, with photos</li>
          <li>Daily and weekly dive plans you can share with your group or guests</li>
          <li>Boat route preview to sites, with the forecast current along the route</li>
          <li>Save whole atolls for offline use, for liveaboards and remote spots with no signal</li>
        </ul>
      </Section>

      <Section id="reports" title="Why your dive reports matter most">
        <p>
          The best way to find out how accurate the forecast really is, and to make it better, is with real dives.
          After a dive, open the site in the app or here on 50bar.app and report what the current
          actually was: its strength and direction.
        </p>
        <p>
          Please report as accurately as you can. Every report changes the forecast for that site, so an honest
          &ldquo;it was mild&rdquo; helps far more than a guess. If you&rsquo;re not sure, say so or leave it out.
        </p>
      </Section>

      <Section id="no-android" title="No Android?">
        <p>
          The iPhone app is coming soon. Until then, everything is free <Link href="/">here on 50bar.app</Link>, on any
          phone or computer, with no install.
        </p>
      </Section>

      <p className="text-sm leading-6 text-foam/75">
        Bugs, odd forecasts and ideas are all welcome at{" "}
        <a href={`mailto:${SUPPORT_EMAIL}`} className="underline decoration-foam/40 underline-offset-4 hover:text-foam">
          {SUPPORT_EMAIL}
        </a>
        . If a forecast is wrong for a site you know well, we especially want to hear about it.
      </p>
    </main>
  );
}
