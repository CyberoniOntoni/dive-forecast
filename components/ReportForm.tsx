"use client";

import { TideLine } from "./TideLine";
import { startTransition, useActionState, useEffect, useRef, useState, useSyncExternalStore } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { compassWord, onCompass, routeDirectionLegend, strengthLabel, turnedRound } from "@/lib/nowcast-glance";
import { addReportAction, type ReportActionState } from "@/lib/actions";
import { callError } from "@/lib/action-call";
import { awardLine } from "@/lib/points-rules";
import { signInHref } from "@/lib/sign-in";
import { MALDIVES_TIME, viewerClock, wallHoursBefore, zoneLabel, type SiteTimeZone } from "@/lib/site-time";
import type { Direction, ForecastRoute, Strength } from "@/lib/types";
import { useWallHour } from "./useWallHour";

const CHOICE =
  "flex min-h-11 items-center gap-2 rounded-xl border border-foam/20 px-3 text-sm font-medium text-foam has-[:checked]:bg-foam/10 focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-incoming";

const INITIAL: ReportActionState = { success: false, error: null };

/** The viewer's own UTC offset, minutes. The server has no viewer, so it renders no conversion line. */
function viewerOffset(): number {
  return -new Date().getTimezoneOffset();
}

function noSubscription(): () => void {
  return () => {};
}

function noViewerOnServer(): number | null {
  return null;
}

/** The quick time choices, hours before the site's current hour. "other" opens the full date and time field. */
const QUICK_HOURS = [0, 1, 2, 3] as const;
type TimeChoice = (typeof QUICK_HOURS)[number] | "other";

function quickLabel(hours: number): string {
  return hours === 0 ? "This hour" : `${hours} h ago`;
}

/**
 * On every route but "channel" (a wall or lagoon site) the two choices are the compass points the axis runs to, stored with the forecast's fixed meaning:
 * "incoming" toward the heading, "outgoing" the opposite way.
 *
 * The time is always the dive site's own country's time (`zone`), never the diver's: it starts on the site's current
 * hour, which moves on while the page stays open, and a diver on another clock sees what that time is for them.
 */
export function ReportForm({
  siteId,
  forecastRoute,
  alongHeadingDeg = null,
  zone = MALDIVES_TIME,
  defaultTime,
  renderedWall,
  diveTime,
  nickname,
  forecast = [],
}: {
  siteId: string;
  /** The signed-in diver; null shows a sign-in button instead of the form. */
  nickname: string | null;
  forecastRoute: ForecastRoute;
  alongHeadingDeg?: number | null;
  zone?: SiteTimeZone;
  /** The site's current hour when the page was made, "YYYY-MM-DDTHH:00"; the phone's clock takes over from there. */
  defaultTime?: string;
  /** The Maldives time when the page was made, to the minute: tells a phone set to the wrong time (useWallHour). */
  renderedWall?: string;
  /** A dive time to start on instead, "YYYY-MM-DDTHH:MM": a dive plan's "Report it" hands its dive over. */
  diveTime?: string;
  /**
   * The forecast hours shown on the page, on the same clock as `zone`. When the chosen time has one, a single tap
   * reports that the current ran as forecast.
   */
  forecast?: readonly { time: string; direction: Direction; strength: Strength }[];
}) {
  const along = onCompass(forecastRoute, alongHeadingDeg)
    ? [compassWord(alongHeadingDeg), compassWord(alongHeadingDeg + 180)]
    : null;
  const formRef = useRef<HTMLFormElement>(null);
  // "Running N" stays ticked when a refresh of the page brings the heading turned round, and "incoming" with it.
  const headingBefore = useRef(alongHeadingDeg);
  useEffect(() => {
    const before = headingBefore.current;
    headingBefore.current = alongHeadingDeg;
    if (before == null || alongHeadingDeg == null || !turnedRound(before, alongHeadingDeg)) return;
    const ticked = formRef.current?.querySelector<HTMLInputElement>('input[name="direction"]:checked')?.value;
    if (!ticked) return;
    const same = formRef.current?.querySelector<HTMLInputElement>(`input[name="direction"][value="${ticked === "incoming" ? "outgoing" : "incoming"}"]`);
    if (same) same.checked = true;
  }, [alongHeadingDeg]);
  const router = useRouter();
  const hourNow = useWallHour(zone, defaultTime ?? "", renderedWall);
  /** The hour the diver settled on: set when a quick choice or anything else in the form is touched, so the clock passing an hour never moves it. */
  const [settled, setSettled] = useState<string | null>(null);
  const [other, setOther] = useState(diveTime != null);
  const [otherTime, setOtherTime] = useState(diveTime ?? defaultTime ?? "");
  const time = other ? otherTime : (settled ?? hourNow);
  // An hour settled on moves down the quick choices as the clock goes, then on to the date and time field.
  const choice: TimeChoice = other ? "other" : (QUICK_HOURS.find((hours) => wallHoursBefore(hourNow, hours) === time.slice(0, 16)) ?? "other");
  // The hour it was at the last save, until something changes. The buttons stay off for that hour, so one dive is not
  // filed twice; the next hour, on a page left open, is another dive's.
  const [savedAt, setSavedAt] = useState<string | null>(null);
  const justSaved = savedAt === hourNow;
  const viewer = useSyncExternalStore(noSubscription, viewerOffset, noViewerOnServer);
  const theirs = viewer == null || !time ? null : viewerClock(time, zone, viewer);
  // The forecast for the chosen hour, for the one-tap "as forecast" report. Only whole hours match.
  const shown = time ? forecast.find((hour) => hour.time.slice(0, 16) === time.slice(0, 16)) : undefined;
  const directionWord = (direction: Direction) =>
    along ? `running ${direction === "incoming" ? along[0] : along[1]}` : direction;
  /** Ticks the forecast's direction and strength and sends the form: one tap when the dive matched it. */
  const reportAsForecast = () => {
    const form = formRef.current;
    if (!form || !shown) return;
    for (const [name, value] of [
      ["direction", shown.direction],
      ["strength", shown.strength],
    ] as const) {
      const choice = form.querySelector<HTMLInputElement>(`input[name="${name}"][value="${value}"]`);
      if (choice) choice.checked = true;
    }
    form.requestSubmit();
  };
  const [state, formAction, pending] = useActionState(
    async (_prev: ReportActionState, formData: FormData) => {
      let next: ReportActionState;
      try {
        next = await addReportAction(siteId, formData);
      } catch (caught) {
        // No signal is common on a boat. The form stays filled in, on the hour it was sent for, however late the retry.
        return { success: false, error: callError(caught, "Could not send that report. Your answers are still here: try again once you have a connection.") };
      }
      if (next.success) {
        setSavedAt(hourNow);
        formRef.current?.reset();
        setOther(false);
        setSettled(null);
        // The new report joins the list on the page, and the hours above take its pull.
        router.refresh();
      }
      return next;
    },
    INITIAL,
  );

  const heading = (
    <div className="flex min-w-0 items-end justify-between gap-3">
      <TideLine />
      <div className="flex min-w-0 flex-col gap-0.5">
        <p className="eyebrow">After your dive</p>
        <h2 id="report-heading" className="card-title">
          Report the current
        </h2>
      </div>
    </div>
  );

  if (!nickname) {
    return (
      <section id="report" className="tideline-card flex min-w-0 scroll-mt-4 flex-col gap-3 surface px-5 pt-10 pb-5 sm:px-6 sm:pb-6" aria-labelledby="report-heading">
        {heading}
        <p className="copy">
          Sign in with your email to report what the current did on your dive. Reports sharpen the forecast for
          everyone, and earn points on the{" "}
          <Link href="/scoreboard" className="inline-link">
            scoreboard
          </Link>
          .
        </p>
        <Link
          // The dive time a plan handed over comes back after signing in too.
          href={signInHref(`/sites/${siteId}${diveTime ? `?at=${encodeURIComponent(diveTime)}` : ""}#report`)}
          className="button-primary w-full sm:w-auto sm:self-start"
        >
          Sign in to report
        </Link>
      </section>
    );
  }

  return (
    <section
      id="report"
      className="tideline-card flex min-w-0 scroll-mt-4 flex-col gap-3 surface px-5 pt-10 pb-5 sm:px-6 sm:pb-6"
      aria-labelledby="report-heading"
    >
      {heading}
      <p className="copy">
        Pick when, then one tap if it ran as forecast, or which way and how strong. Times are {zoneLabel(zone)}.
        Reporting as {nickname}.
      </p>
      <form
        ref={formRef}
        data-unsaved={settled != null}
        action={formAction}
        // React empties a form after its action, a failed one too. Sent by hand, it keeps the answers for another try.
        onSubmit={(event) => {
          event.preventDefault();
          // "As forecast" on an untouched form settles the hour too, or a refused report would move on with the clock.
          setSettled((hour) => hour ?? time);
          const answers = new FormData(event.currentTarget);
          startTransition(() => formAction(answers));
        }}
        onChange={() => {
          setSavedAt(null);
          setSettled((hour) => hour ?? hourNow);
        }}
        className="flex min-w-0 flex-col gap-4"
      >
        <fieldset className="m-0 flex min-w-0 flex-col gap-2 border-0 p-0">
          <legend className="text-sm font-medium text-foam">When were you in the water?</legend>
          <input type="hidden" name="time" value={time} />
          <input type="hidden" name="heading" value={along ? (alongHeadingDeg ?? "") : ""} />
          <div className="grid grid-cols-3 gap-2 sm:grid-cols-5">
            {QUICK_HOURS.map((hours) => (
              <label key={hours} className={`${CHOICE} justify-center has-[:checked]:border-foam`}>
                <input
                  type="radio"
                  name="when"
                  value={hours}
                  checked={choice === hours}
                  onChange={() => {
                    setOther(false);
                    setSettled(wallHoursBefore(hourNow, hours));
                  }}
                  className="sr-only"
                />
                <span className="flex flex-col items-center py-1 leading-tight">
                  {quickLabel(hours)}
                  <span className="text-xs font-normal tabular-nums text-foam/70">{wallHoursBefore(hourNow, hours)?.slice(11, 16)}</span>
                </span>
              </label>
            ))}
            <label className={`${CHOICE} justify-center has-[:checked]:border-foam`}>
              <input
                type="radio"
                name="when"
                value="other"
                checked={choice === "other"}
                onChange={() => {
                  setOther(true);
                  setOtherTime(time);
                }}
                className="sr-only"
              />
              Other
            </label>
          </div>
          {choice === "other" ? (
            <label className="flex min-w-0 flex-col gap-1 text-sm text-foam" htmlFor="report-time">
              Time in the water, {zoneLabel(zone)}
              <input
                id="report-time"
                type="datetime-local"
                required
                value={time}
                onChange={(event) => {
                  setOther(true);
                  setOtherTime(event.currentTarget.value);
                }}
                className="field w-full min-w-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-incoming"
              />
            </label>
          ) : null}
        </fieldset>
        {choice === "other" && theirs ? (
          <p className="-mt-2 meta">
            {time.slice(11, 16)} in the {zone.place} is {theirs.clock}
            {theirs.dayShift > 0 ? " the next day" : theirs.dayShift < 0 ? " the day before" : ""} where you are (
            {theirs.offset}).
          </p>
        ) : null}
        {shown ? (
          <button
            type="button"
            onClick={reportAsForecast}
            disabled={pending || justSaved}
            className="min-h-11 w-full rounded-xl border border-incoming/60 bg-incoming/10 px-4 text-center text-sm font-semibold text-foam hover:bg-foam/10 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-incoming disabled:opacity-50"
          >
            As forecast: {directionWord(shown.direction)}, {strengthLabel(shown.strength)}
          </button>
        ) : null}
        {shown ? (
          <p className="flex items-center gap-3 meta" aria-hidden="true">
            <span className="h-px flex-1 bg-foam/15" />
            or say how it was
            <span className="h-px flex-1 bg-foam/15" />
          </p>
        ) : null}
        <fieldset className="m-0 flex min-w-0 flex-col gap-2 border-0 p-0">
          <legend className="text-sm font-medium text-foam">{routeDirectionLegend(forecastRoute, alongHeadingDeg)}</legend>
          <div className="grid grid-cols-2 gap-2">
            <label className={`${CHOICE} has-[:checked]:border-incoming has-[:checked]:text-incoming`}>
              <input type="radio" name="direction" value="incoming" required className="size-5 accent-incoming" />
              {along ? `Running ${along[0]}` : "Incoming"}
            </label>
            <label className={`${CHOICE} has-[:checked]:border-outgoing has-[:checked]:text-outgoing`}>
              <input type="radio" name="direction" value="outgoing" required className="size-5 accent-outgoing" />
              {along ? `Running ${along[1]}` : "Outgoing"}
            </label>
          </div>
        </fieldset>
        <fieldset className="m-0 flex min-w-0 flex-col gap-2 border-0 p-0">
          <legend className="text-sm font-medium text-foam">How strong</legend>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            <label className={`${CHOICE} has-[:checked]:border-foam`}>
              <input type="radio" name="strength" value="slack" required className="size-5" />
              Slack
            </label>
            <label className={`${CHOICE} has-[:checked]:border-foam`}>
              <input type="radio" name="strength" value="mild" required className="size-5" />
              Mild
            </label>
            <label className={`${CHOICE} has-[:checked]:border-foam`}>
              <input type="radio" name="strength" value="strong" required className="size-5" />
              Strong
            </label>
            <label className={`${CHOICE} has-[:checked]:border-foam`}>
              <input type="radio" name="strength" value="too_strong" required className="size-5" />
              Very strong
            </label>
          </div>
        </fieldset>
        {state.error ? (
          <p role="alert" className="text-sm text-outgoing">
            {state.error}
          </p>
        ) : null}
        {state.success && savedAt != null ? (
          <p role="status" className="text-sm text-foam">
            {state.already ? "That report was already saved." : "Report added."} {state.award ? awardLine(state.award) : null}{" "}
            <Link href="/account" className="inline-link">
              Your points
            </Link>
          </p>
        ) : null}
        <button
          type="submit"
          disabled={pending || justSaved}
          className="button-primary w-full sm:w-auto"
        >
          {pending ? "Adding…" : "Add report"}
        </button>
      </form>
    </section>
  );
}
