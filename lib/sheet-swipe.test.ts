import { describe, expect, it } from "vitest";
import { endsOpen, swipeOwner, type SwipeStart } from "@/lib/sheet-swipe";

const closed: SwipeStart = { open: false, onBar: true, barFixed: true, scrolled: 0, scrollLeft: 0 };
const list: SwipeStart = { open: true, onBar: false, barFixed: true, scrolled: 0, scrollLeft: 900 };

describe("who a swipe on the site list belongs to", () => {
  it("leaves a tap that wobbles alone", () => {
    expect(swipeOwner(closed, 2, -3)).toBeNull();
  });

  it("moves the sheet from its bar, however far the list is scrolled", () => {
    expect(swipeOwner(closed, 3, -20)).toBe("sheet");
    expect(swipeOwner({ ...list, onBar: true, scrolled: 400 }, 0, 20)).toBe("sheet");
  });

  it("pulls the sheet down from the list only at its top, and otherwise lets the list scroll", () => {
    expect(swipeOwner(list, 0, 20)).toBe("sheet");
    expect(swipeOwner({ ...list, scrolled: 1 }, 0, 20)).toBe("page");
    expect(swipeOwner(list, 0, -20)).toBe("page");
    expect(swipeOwner(list, 30, 20)).toBe("page");
  });

  it("lets a sideways phone scroll by the bar, which moves with the list there", () => {
    const sideways = { ...list, onBar: true, barFixed: false };
    expect(swipeOwner(sideways, 0, -20)).toBe("page");
    expect(swipeOwner({ ...sideways, scrolled: 50 }, 0, 20)).toBe("page");
    expect(swipeOwner({ ...closed, barFixed: false }, 0, -20)).toBe("sheet");
    expect(swipeOwner({ ...closed, barFixed: false, scrollLeft: 40 }, 0, -20)).toBe("page");
  });
});

describe("where a swiped sheet settles", () => {
  it("follows a flick, however short", () => {
    expect(endsOpen(false, 120, 100, 500, -0.8)).toBe(true);
    expect(endsOpen(true, 480, 100, 500, 0.8)).toBe(false);
  });

  it("goes back after a flick the other way", () => {
    expect(endsOpen(false, 400, 100, 500, 0.8)).toBe(false);
  });

  it("changes on a slow swipe past about a third of the way, else goes back", () => {
    expect(endsOpen(false, 240, 100, 500, 0)).toBe(true);
    expect(endsOpen(false, 180, 100, 500, 0)).toBe(false);
    expect(endsOpen(true, 360, 100, 500, 0)).toBe(false);
    expect(endsOpen(true, 440, 100, 500, 0)).toBe(true);
  });
});
