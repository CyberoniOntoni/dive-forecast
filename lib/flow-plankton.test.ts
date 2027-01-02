import { describe, expect, it } from "vitest";
import { stirred } from "./flow-layer";
import type { FlowRaster } from "./flow-raster";
import { gridInParts, MOTE_NUMBERS, Motes, plenty, sameChance, SHUT_RIGHT, waterAt, wayOpen, type WaterGrid } from "./flow-plankton";

const VIEW = { left: 40, top: 40, width: 320, height: 240 };
/** Water running right at 40 px a second (2 knots), with land right of x = 300. */
function sea(vx = 40, vy = 0): WaterGrid {
  const columns = 100;
  const rows = 80;
  const cells = columns * rows;
  const wet = new Uint8Array(cells).map((_, at) => (at % columns < 75 ? 1 : 0));
  return { left: 0, top: 0, cell: 4, columns, rows, vx: new Float32Array(cells).fill(vx), vy: new Float32Array(cells).fill(vy), knots: new Float32Array(cells).fill(2), wet, shut: new Uint8Array(cells), share: 0.75, known: { left: -1e4, top: -1e4, right: 1e4, bottom: 1e4 } };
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

  it("keeps the motes, and the water they read, from one side of a thin reef to the other", () => {
    // A reef thinner than a sample between columns 49 and 50 (x = 200): the water runs right at it, and left beyond it.
    const grid = sea();
    for (let row = 0; row < grid.rows; row += 1) grid.shut[row * grid.columns + 49] = SHUT_RIGHT;
    for (let at = 0; at < grid.vx.length; at += 1) if (at % grid.columns >= 50) grid.vx[at] = -40;
    const out = [0, 0, 0];
    expect(waterAt(grid, 199, 101, out)).toBe(true);
    expect(out[0]).toBeCloseTo(40);
    expect(waterAt(grid, 201, 101, out)).toBe(true);
    expect(out[0]).toBeCloseTo(-40);
    expect(wayOpen(grid, 190, 100, 210, 104)).toBe(false);
    expect(wayOpen(grid, 180, 100, 198, 104)).toBe(true);
    // Round the reef's end, both ways past the corner.
    grid.shut[25 * grid.columns + 49] = 0;
    expect(wayOpen(grid, 198, 102, 202, 102)).toBe(true);
    expect(wayOpen(grid, 198, 99, 202, 102)).toBe(true);
  });

  it("finds a reef between two samples that are both water", () => {
    // Two columns of cells, the left one's east quarter covered; samples 0.6 of a cell apart straddle it.
    const raster = { south: 4, west: 73, north: 4.04, east: 73.04, rows: 20, columns: 20, stepLat: 0.002, stepLon: 0.002, kind: new Uint8Array(400), vEast: new Float32Array(400).fill(1), vNorth: new Float32Array(400), gate: new Uint8Array(400), shore: new Uint16Array(400).map((_, at) => (at % 20 === 9 ? 0x8888 : 0)), jets: [], openRim: true } as unknown as FlowRaster;
    const grid = gridInParts([raster], { left: 0, top: 0, width: 120, height: 120 }, (y) => 4.038 - y * 0.0003, (x) => 73.001 + x * 0.0003, sea().known, 22)(Infinity)!;
    expect(grid.shut.some(Boolean) || grid.wet.some((wet) => !wet)).toBe(true);
    // From 200 m west of it to 200 m east: shut. The same step in open water is not.
    const at = (lon: number) => (lon - 73.001) / 0.0003;
    for (let y = 10; y < 110; y += 7) {
      expect(wayOpen(grid, at(73.0177), y, at(73.0219), y), `${y}`).toBe(false);
      expect(wayOpen(grid, at(73.0077), y, at(73.0119), y), `${y}`).toBe(true);
    }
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
