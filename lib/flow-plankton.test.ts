import { describe, expect, it } from "vitest";
import { stirred } from "./flow-layer";
import { gridInParts, MOTE_NUMBERS, Motes, plenty, sameChance, waterAt, type WaterGrid } from "./flow-plankton";

const VIEW = { left: 40, top: 40, width: 320, height: 240 };
/** Water running right at 40 px a second (2 knots), with land right of x = 300. */
function sea(vx = 40, vy = 0): WaterGrid {
  const columns = 100;
  const rows = 80;
  const cells = columns * rows;
  const wet = new Uint8Array(cells).map((_, at) => (at % columns < 75 ? 1 : 0));
  return { left: 0, top: 0, cell: 4, columns, rows, vx: new Float32Array(cells).fill(vx), vy: new Float32Array(cells).fill(vy), knots: new Float32Array(cells).fill(2), wet, share: 0.75, known: { left: -1e4, top: -1e4, right: 1e4, bottom: 1e4 } };
}
const lit = (motes: Motes) => Array.from({ length: motes.count }, (_, at) => motes.numbers.slice(at * MOTE_NUMBERS, (at + 1) * MOTE_NUMBERS)).filter((mote) => mote[4] > 0);

describe("flow plankton", () => {
  it("reads the water between samples and gives land no say", () => {
    const out = [0, 0, 0];
    expect(waterAt(sea(), 299, 100, out)).toBe(true);
    expect(out[0]).toBeCloseTo(40);
    expect(waterAt(sea(), 301, 100, out)).toBe(false);
    expect(waterAt(sea(), -1, 100, out)).toBe(false);
  });

  it("fills the view, runs with the water and keeps off the land", () => {
    const grid = sea();
    const motes = new Motes(600, stirred, 22, sameChance());
    motes.fill(grid, VIEW);
    motes.step(1 / 60, grid, VIEW);
    expect(lit(motes).length).toBeGreaterThan(300);
    for (let frame = 0; frame < 300; frame += 1) motes.step(1 / 60, grid, VIEW);
    const seen = lit(motes);
    expect(seen.length).toBeGreaterThan(300);
    expect(seen.every((mote) => mote[2] > 0)).toBe(true);
    expect(seen.every((mote) => mote[0] + VIEW.left <= 300)).toBe(true);
  });

  it("follows a drag onto new water", () => {
    const grid = sea();
    const motes = new Motes(600, stirred, 22, sameChance());
    motes.fill(grid, { ...VIEW, width: 120 });
    motes.step(1 / 60, grid, { ...VIEW, width: 120 });
    const moved = { ...VIEW, left: 150, width: 120 };
    for (let frame = 0; frame < 60; frame += 1) motes.step(1 / 60, grid, moved);
    const seen = lit(motes);
    expect(seen.length).toBeGreaterThan(300);
    expect(seen.every((mote) => mote[0] >= -30 && mote[0] <= 150)).toBe(true);
  });

  it("lets the ones too many go out and brings them back when wanted", () => {
    const grid = sea();
    const motes = new Motes(600, stirred, 22, sameChance());
    motes.fill(grid, VIEW);
    const run = (seconds: number) => {
      for (let frame = 0; frame < seconds * 60; frame += 1) motes.step(1 / 60, grid, VIEW);
      return lit(motes).length;
    };
    const full = run(1);
    motes.wanted = 200;
    // None vanishes at once.
    expect(run(1 / 60)).toBeGreaterThan(full * 0.95);
    expect(run(2)).toBeLessThanOrEqual(200);
    motes.wanted = 600;
    expect(run(4)).toBeGreaterThan(full * 0.8);
  });

  it("makes the same still picture twice", () => {
    const draw = () => {
      const grid = sea();
      const motes = new Motes(200, stirred, 22, sameChance());
      motes.fill(grid, VIEW);
      for (let step = 0; step < 12; step += 1) motes.step(0.2, grid, VIEW);
      return [...motes.numbers];
    };
    expect(draw()).toEqual(draw());
  });

  it("keeps the bend through a frame that takes no time", () => {
    const grid = sea();
    const motes = new Motes(200, stirred, 22, sameChance());
    motes.fill(grid, VIEW);
    for (let frame = 0; frame < 60; frame += 1) motes.step(1 / 60, grid, VIEW);
    const bends = () => lit(motes).map((mote) => mote[8]);
    const before = bends();
    motes.step(0, grid, VIEW);
    motes.step(0, grid, VIEW);
    expect(bends()).toEqual(before);
  });

  it("bends a mote's smear along the way it came", () => {
    // Water turning round (160, 160), clockwise on screen: every path is a circle.
    const grid = sea();
    grid.wet.fill(1);
    for (let at = 0; at < grid.vx.length; at += 1) {
      const x = ((at % grid.columns) + 0.5) * grid.cell - 160;
      const y = (Math.floor(at / grid.columns) + 0.5) * grid.cell - 160;
      grid.vx[at] = -y / 2;
      grid.vy[at] = x / 2;
    }
    grid.knots.fill(0.0001);
    const motes = new Motes(600, () => 1, 22, sameChance());
    motes.fill(grid, VIEW);
    for (let frame = 0; frame < 120; frame += 1) motes.step(1 / 60, grid, VIEW);
    const round = lit(motes).filter((mote) => {
      const away = Math.hypot(mote[0] + VIEW.left - 160, mote[1] + VIEW.top - 160);
      return away > 40 && away < 80;
    });
    expect(round.length).toBeGreaterThan(20);
    const off = round.map((mote) => mote[8] * Math.hypot(mote[0] + VIEW.left - 160, mote[1] + VIEW.top - 160)).sort((a, b) => a - b);
    // One over the circle's radius, turning right.
    expect(off[Math.floor(off.length / 2)]).toBeGreaterThan(0.8);
    expect(off[Math.floor(off.length / 2)]).toBeLessThan(1.2);
  });

  it("combs the plankton along the current, not across it", () => {
    const change = (grid: WaterGrid, dx: number, dy: number) => {
      let sum = 0;
      for (let at = 0; at < 400; at += 1) {
        const x = 60 + (at % 20) * 10;
        const y = 60 + Math.floor(at / 20) * 10;
        sum += Math.abs(plenty(grid, x, y, 0) - plenty(grid, x + dx, y + dy, 0));
      }
      return sum;
    };
    expect(change(sea(40, 0), 9, 0)).toBeLessThan(change(sea(40, 0), 0, 9) / 2);
    expect(change(sea(0, 40), 0, 9)).toBeLessThan(change(sea(0, 40), 9, 0) / 2);
  });

  it("samples in parts and finds no water where there is no raster", () => {
    const part = gridInParts([], { left: 0, top: 0, width: 80, height: 40 }, () => 0, () => 0, { left: 0, top: 0, right: 0, bottom: 0 }, 22);
    let grid = null;
    for (let turn = 0; turn < 20 && !grid; turn += 1) grid = part(0);
    expect(grid?.share).toBe(0);
  });
});
