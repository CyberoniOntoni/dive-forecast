import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {} }) }));
vi.mock("@/lib/actions", () => ({ addReportAction: async () => ({ success: true, error: null }) }));

const { ReportForm } = await import("@/components/ReportForm");

const hour = { time: "2026-11-04T10:00", direction: "incoming" as const, strength: "too_strong" as const };

describe("report form", () => {
  it("offers a one-tap report of the forecast for the chosen hour", () => {
    const html = renderToStaticMarkup(
      <ReportForm siteId="s" forecastRoute="channel" nickname="Diver" defaultTime="2026-11-04T10:00" forecast={[hour]} />,
    );
    expect(html).toContain("As forecast: incoming, very strong");
  });

  it("shows the clock time each quick choice files", () => {
    const html = renderToStaticMarkup(
      <ReportForm siteId="s" forecastRoute="channel" nickname="Diver" defaultTime="2026-11-04T01:00" forecast={[]} />,
    );
    expect([...html.matchAll(/tabular-nums[^>]*>(\d\d:\d\d)</g)].map((match) => match[1])).toEqual(["01:00", "00:00", "23:00", "22:00"]);
    expect(html).toContain('name="time" value="2026-11-04T01:00"');
  });

  it("names the compass way on a wall", () => {
    const html = renderToStaticMarkup(
      <ReportForm
        siteId="s"
        forecastRoute="along-reef"
        alongHeadingDeg={45}
        nickname="Diver"
        defaultTime="2026-11-04T10:00"
        forecast={[{ ...hour, direction: "outgoing", strength: "mild" }]}
      />,
    );
    expect(html).toContain("As forecast: running SW, mild");
    // The heading those words are for goes with the report.
    expect(html).toContain('name="heading" value="45"');
  });

  it("leaves it out when the chosen hour has no forecast", () => {
    const html = renderToStaticMarkup(
      <ReportForm siteId="s" forecastRoute="channel" nickname="Diver" defaultTime="2026-11-04T11:00" forecast={[hour]} />,
    );
    expect(html).not.toContain("As forecast");
    expect(html).toContain("Add report");
  });

  it("opens on a plan's dive time, and keeps it through sign-in", () => {
    const signedIn = renderToStaticMarkup(
      <ReportForm siteId="s" forecastRoute="channel" nickname="Diver" defaultTime="2026-11-04T11:00" diveTime="2026-11-03T07:00" forecast={[]} />,
    );
    expect(signedIn).toContain('value="2026-11-03T07:00"');
    const signedOut = renderToStaticMarkup(
      <ReportForm siteId="s" forecastRoute="channel" nickname={null} diveTime="2026-11-03T07:00" />,
    );
    const next = new URLSearchParams(/href="\/login\?([^"]+)"/.exec(signedOut)![1].replaceAll("&amp;", "&")).get("next");
    expect(next).toBe("/sites/s?at=2026-11-03T07%3A00#report");
  });
});
