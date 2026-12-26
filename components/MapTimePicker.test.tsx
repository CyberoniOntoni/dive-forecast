import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { pickOf } from "@/lib/map-view";
import { MapTimePicker, pickedHour } from "./MapTimePicker";

const time = {
  shown: null, week: null, picked: null, now: "2026-12-25T12:00", length: 0, open: false, failed: false,
  pick() {}, setOpen() {}, retry() {},
};
const draw = (over: object, maldivesWall = "2026-12-25T11:51") =>
  renderToStaticMarkup(<MapTimePicker time={{ ...time, ...over }} maldivesWall={maldivesWall} />);

describe("MapTimePicker", () => {
  it("says the map shows now until an hour is picked, then the hour and the way back", () => {
    const now = draw({});
    expect(now).toContain("Now · 11:51 Maldives");
    expect(now).not.toContain("Back to now");
    const picked = draw({ picked: "2026-12-26T07:00", shown: "2026-12-26T07:00", length: 48 });
    expect(picked).toContain("Tomorrow · 26 Dec 07:00");
    expect(picked).toContain("Back to now");
  });

  it("does not claim a picked hour whose forecast has not loaded", () => {
    const loading = draw({ picked: "2026-12-26T07:00" });
    expect(loading).toContain("Now · 11:51 Maldives");
    expect(loading).toContain("Loading Tomorrow · 26 Dec 07:00");
    expect(draw({ picked: "2026-12-26T07:00", failed: true })).toContain("Tomorrow · 26 Dec 07:00 did not load. This is now.");
  });

  it("offers a day per button and the picked day's hours on the slider, the last day only as far as it goes", () => {
    const open = draw({ open: true, picked: "2026-12-27T03:00", shown: "2026-12-27T03:00", length: 54 });
    expect(open.match(/aria-pressed/g)).toHaveLength(3);
    expect(open).toContain('aria-pressed="true" aria-label="Sun 27"');
    expect(open).toContain('min="48" max="53"');
    expect(open).toContain('value="51"');
  });

  it("offers a retry when the week did not load", () => {
    expect(draw({ open: true, failed: true })).toContain("Try again");
  });
});

describe("pickedHour", () => {
  it("drops a pick from an earlier day, and one that is now", () => {
    const now = "2026-12-25T12:00";
    const at = (kept: string | null) => pickedHour(kept && pickOf(kept, now), now, "2026-12-25");
    expect(at("2026-12-25T07:00")).toBe("2026-12-25T07:00");
    expect(at("2026-12-26T07:00")).toBe("2026-12-26T07:00");
    expect(at("2026-12-24T23:00")).toBeNull();
    expect(at("2026-12-25T12:00")).toBeNull();
    expect(at(null)).toBeNull();
  });

  it("drops a pick past the end of the week once the week has loaded, so the slider and the map both say now", () => {
    const at = (length: number) => pickedHour("2026-12-27T06:00", "2026-12-25T12:00", "2026-12-25", length);
    expect(at(0)).toBe("2026-12-27T06:00");
    expect(at(55)).toBe("2026-12-27T06:00");
    expect(at(54)).toBeNull();
  });

  it("lets an hour picked ahead go for good once the clock reaches it", () => {
    const kept = pickOf("2026-12-25T15:00", "2026-12-25T13:00");
    const at = (now: string) => pickedHour(kept, `2026-12-25T${now}`, "2026-12-25");
    expect(at("14:00")).toBe("2026-12-25T15:00");
    expect(at("15:00")).toBeNull();
    expect(at("16:00")).toBeNull();
    // Nor does the hour a tab kept from before it was saved with its pick.
    expect(pickedHour("2026-12-25T15:00", "2026-12-25T16:00", "2026-12-25")).toBeNull();
  });

  it("keeps today's hours just before midnight, when now is tomorrow's first", () => {
    expect(pickedHour(pickOf("2026-12-25T23:00", "2026-12-26T00:00"), "2026-12-26T00:00", "2026-12-25")).toBe("2026-12-25T23:00");
  });
});
