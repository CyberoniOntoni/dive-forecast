import { describe, expect, it } from "vitest";
import { driftWeight, PUSH_SHARE_MAX_KM, PUSH_SHARE_SIGMA_KM, pushedOnBearing, smoothedDriftHours } from "./drift-smoothing";
import type { MarineHour } from "./types";

const hour = (time: string, speed: number | null, direction: number | null, level = 0.1): MarineHour => ({
  time,
  seaLevelM: level,
  currentVelocityMs: speed,
  currentDirectionDeg: direction,
});

describe("driftWeight", () => {
  it("is 1 at the same place facing the same way, falls with distance and is 0 past the cut-off", () => {
    expect(driftWeight(0, 0)).toBe(1);
    expect(driftWeight(1, 0)).toBeGreaterThan(driftWeight(3, 0));
    expect(driftWeight(PUSH_SHARE_SIGMA_KM, 0)).toBeCloseTo(Math.exp(-0.5), 12);
    expect(driftWeight(PUSH_SHARE_MAX_KM + 0.1, 0)).toBe(0);
    expect(driftWeight(Number.NaN, 0)).toBe(0);
  });

  it("falls smoothly with the turn between the two sides, either way round north, to 0 from 90 degrees on", () => {
    expect(driftWeight(0, 60)).toBeCloseTo(0.5, 12);
    expect(driftWeight(0, 350)).toBeCloseTo(driftWeight(0, -10), 12);
    expect(driftWeight(0, 90)).toBeCloseTo(0, 12);
    expect(driftWeight(0, 180)).toBe(0);
  });
});

/** A close neighbour's weight. */
const NEAR = 0.96;

describe("smoothedDriftHours", () => {
  it("brings two close sites in different ocean cells to nearly the same drift", () => {
    const a = [hour("2026-11-20T00:00", 0.3, 180)];
    const b = [hour("2026-11-20T00:00", 0, 0)];
    const sa = smoothedDriftHours(a, [{ weight: NEAR, hours: b }])[0];
    const sb = smoothedDriftHours(b, [{ weight: NEAR, hours: a }])[0];
    expect(Math.abs(sa.currentVelocityMs! - sb.currentVelocityMs!)).toBeLessThan(0.01);
    expect(sa.currentVelocityMs!).toBeGreaterThan(0.14);
    expect(sa.currentVelocityMs!).toBeLessThan(0.16);
    expect(sb.currentVelocityMs!).toBeGreaterThan(0.14);
    expect(sa.currentDirectionDeg!).toBeCloseTo(180, 5);
  });

  it("averages as vectors, so opposite currents of equal weight cancel", () => {
    const a = [hour("t", 0.2, 90)];
    const b = { weight: 1, hours: [hour("t", 0.2, 270)] };
    expect(smoothedDriftHours(a, [b])[0].currentVelocityMs).toBeCloseTo(0, 10);
  });

  it("keeps a lone site's own hours, and its sea level always", () => {
    const own = [hour("t", 0.3, 45, 0.42)];
    expect(smoothedDriftHours(own, [{ weight: 0, hours: [hour("t", 1, 225)] }])).toEqual(own);
    const shared = smoothedDriftHours(own, [{ weight: NEAR, hours: [hour("t", 0.1, 45, -0.3)] }])[0];
    expect(shared.seaLevelM).toBe(0.42);
  });

  it("changes only the current: every hour keeps its time and sea level, so the tide and head are the site's own", () => {
    const own = [0, 1, 2, 3].map((i) => hour(`t${i}`, 0.1 * i, 30 * i, 0.2 * i - 0.3));
    const other = { weight: NEAR, hours: [0, 1, 2, 3].map((i) => hour(`t${i}`, 0.4, 200, 9)) };
    const out = smoothedDriftHours(own, [other]);
    expect(out.map((h) => [h.time, h.seaLevelM])).toEqual(own.map((h) => [h.time, h.seaLevelM]));
    expect(out.some((h, i) => h.currentVelocityMs !== own[i].currentVelocityMs)).toBe(true);
  });

  it("skips a neighbour's missing hour or current, and fills an hour with no current of its own from the neighbours", () => {
    const own = [hour("t1", 0.3, 0), hour("t2", null, null)];
    const other = { weight: NEAR, hours: [hour("t2", 0.5, 0), hour("t3", 0.5, 0)] };
    const out = smoothedDriftHours(own, [other]);
    expect(out[0].currentVelocityMs).toBeCloseTo(0.3, 10);
    // No current of its own at t2: the neighbour's alone, not the seasonal curve.
    expect(out[1].currentVelocityMs).toBeCloseTo(0.5, 10);
    // No current of its own and none lent: still none.
    const lone = smoothedDriftHours([hour("t9", null, null)], [other]);
    expect(lone[0].currentVelocityMs).toBeNull();
  });

  it("holds a lender's 25-hour edge mean past the end of its series, so the last day stays shared", () => {
    const at = (i: number) => new Date(Date.UTC(2026, 10, 20, i)).toISOString().slice(0, 16);
    const own = Array.from({ length: 72 }, (_, i) => hour(at(i), 0.3, 180));
    // Fetched a day earlier: ends 24 hours before the site's series. Its tidal swing averages out at the edge.
    const other = {
      weight: NEAR,
      hours: Array.from({ length: 48 }, (_, i) => hour(at(i - 24), i % 2 === 0 ? 0.2 : 0, 0)),
    };
    const out = smoothedDriftHours(own, [other]);
    const north = (h: MarineHour) => h.currentVelocityMs! * Math.cos((h.currentDirectionDeg! * Math.PI) / 180);
    // Inside the lender's range and past its end the site's drift is shared, not its own -0.3 m/s.
    expect(north(out[10])).toBeGreaterThan(-0.3);
    expect(north(out[60])).toBeGreaterThan(-0.3);
    // Past the end it lends its last 25 hours' mean, steady from hour to hour.
    expect(out[60].currentVelocityMs).toBeCloseTo(out[70].currentVelocityMs!, 10);
  });

  it("lends nothing at a lender's masked hours inside its series, only past its real ends", () => {
    const at = (i: number) => new Date(Date.UTC(2026, 10, 20, i)).toISOString().slice(0, 16);
    // The lender's series runs hours 0 to 29, but only hours 10 to 19 have a current.
    const other = {
      weight: 1,
      hours: Array.from({ length: 30 }, (_, i) => (i >= 10 && i < 20 ? hour(at(i), 0.4, 0) : hour(at(i), null, null))),
    };
    const own = Array.from({ length: 40 }, (_, i) => hour(at(i), null, null));
    const out = smoothedDriftHours(own, [other]);
    // Masked hours at either end of its series stay none: the site's own is masked too and no one lends.
    expect(out[5].currentVelocityMs).toBeNull();
    expect(out[25].currentVelocityMs).toBeNull();
    expect(out[15].currentVelocityMs).toBeCloseTo(0.4, 10);
    // Past the series' last hour (29) the edge mean holds.
    expect(out[35].currentVelocityMs).toBeCloseTo(0.4, 10);
  });

  it("holds exactly the 25-hour mean at each end, for 48 hours and no longer", () => {
    const at = (i: number) => new Date(Date.UTC(2026, 10, 20, 0) + i * 3_600_000).toISOString().slice(0, 16);
    // The lender runs from hour 100 to 159, its northward current equal to its hour: every window has its own mean.
    const other = { weight: 1, hours: Array.from({ length: 60 }, (_, i) => hour(at(100 + i), 100 + i, 0)) };
    const own = Array.from({ length: 300 }, (_, i) => hour(at(i), 0, 0));
    const out = smoothedDriftHours(own, [other]);
    const north = (h: MarineHour) => h.currentVelocityMs! * Math.cos((h.currentDirectionDeg! * Math.PI) / 180);
    // Own weight 1 at zero current, lender weight 1: half the lender's value.
    const tail = (135 + 159) / 2; // mean of hours 135..159
    const head = (100 + 124) / 2; // mean of hours 100..124
    expect(north(out[130])).toBeCloseTo(130 / 2, 10); // inside: the hour's own value
    expect(north(out[160])).toBeCloseTo(tail / 2, 10);
    expect(north(out[159 + 48])).toBeCloseTo(tail / 2, 10);
    expect(out[159 + 49].currentVelocityMs).toBe(0);
    expect(north(out[99])).toBeCloseTo(head / 2, 10);
    expect(north(out[100 - 48])).toBeCloseTo(head / 2, 10);
    expect(out[100 - 49].currentVelocityMs).toBe(0);
  });
});

const along = (item: MarineHour, deg: number) => item.currentVelocityMs! * Math.cos(((item.currentDirectionDeg! - deg) * Math.PI) / 180);

describe("pushedOnBearing", () => {
  it("turns the current so its part along the own bearing is the part along the push bearing, the part across kept", () => {
    // 0.6 m/s toward 236.5, nearly along a rim facing 326: projected on 326 and on 329 it differs in sign.
    const hours = [hour("t", 0.6, 236.5), hour("t1", null, null)];
    expect(Math.sign(along(hours[0], 326))).not.toBe(Math.sign(along(hours[0], 329)));
    const [turned, masked] = pushedOnBearing(hours, 326, 329);
    expect(along(turned, 326)).toBeCloseTo(along(hours[0], 329), 9);
    expect(along(turned, 56)).toBeCloseTo(along(hours[0], 56), 9);
    expect(masked).toEqual(hours[1]);
  });
});
