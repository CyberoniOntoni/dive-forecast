import { describe, expect, it } from "vitest";
import { pastWindowBetter } from "./load-site";

describe("pastWindowBetter", () => {
  const tide = (known: number, head: boolean, windowKnown: boolean) => ({
    slopeWindowM: Array.from({ length: 13 }, (_, slot) => (slot < known ? 0.01 : null)),
    rangeM: 0.8,
    throughflowM: 0,
    headWindowM: head ? Array.from({ length: 13 }, () => 0.002) : null,
    windowKnown,
  });

  it("takes the past window when it knows more, or as much and reaches the window's start", () => {
    expect(pastWindowBetter(tide(7, true, false), tide(13, true, true))).toBe(true);
    expect(pastWindowBetter(tide(13, true, false), tide(13, true, true))).toBe(true);
    expect(pastWindowBetter(tide(13, true, false), tide(12, true, true))).toBe(false);
  });

  it("never takes a past window with no head over a week's series that has one", () => {
    expect(pastWindowBetter(tide(13, true, false), tide(13, false, true))).toBe(false);
    expect(pastWindowBetter(tide(7, false, false), tide(13, false, true))).toBe(true);
    // A dive from before the week's series: its head is only zeros and it knows no tide, so the past window wins.
    expect(pastWindowBetter(tide(0, true, false), tide(13, false, true))).toBe(true);
  });
});
