import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flowLayer } from "./flow-layer";
import { FlowLimited, type FlowFieldView } from "./flow-wire";

/** Just enough of Leaflet and the page for the layer to load fields and write its legend. */
function mount(load: (time: string) => Promise<FlowFieldView>) {
  let looks = 0;
  let wiped = 0;
  const heard = new Map<string, () => void>();
  const made: { cls: string; textContent: string; style: { display?: string } }[] = [];
  const element = (cls = "") => {
    const item = { cls, textContent: "", style: {}, dataset: {}, append() {}, setAttribute() {}, remove() {}, getContext: (kind: string) => kind !== "2d" ? null : ({ clearRect: () => (wiped += 1) }) };
    made.push(item);
    return item;
  };
  const L = {
    Layer: class {},
    Control: class {
      onAdd() {}
      addTo() {
        this.onAdd();
      }
    },
    DomUtil: { create: (_tag: string, cls: string) => element(cls), setPosition() {} },
    DomEvent: { disableClickPropagation() {}, disableScrollPropagation() {}, on: (_on: unknown, name: string, call: (event: unknown) => void) => heard.set(name, () => call({ preventDefault() {} })) },
  };
  const pane = element("pane");
  const map = {
    hasLayer: () => true,
    getPane: () => pane,
    getZoom: () => 11,
    getSize: () => ({ x: 100, y: 100 }),
    getBounds: () => {
      looks += 1;
      return { getSouth: () => 4, getNorth: () => 5, getWest: () => 73, getEast: () => 74 };
    },
    containerPointToLayerPoint: () => ({ x: 0, y: 0 }),
    containerPointToLatLng: () => ({ lat: 5, lng: 73 }),
    on: (name: string, call: () => void) => heard.set(name, call),
  };
  const flow = flowLayer(L as never, map as never, { load, shapes: async () => null });
  (flow.layer as unknown as { onAdd: () => void }).onAdd();
  return {
    /** How often the layer set the flow up for the view: each time starts the particles over. */
    looks: () => looks,
    zoom: () => {
      heard.get("zoomstart")?.();
      heard.get("zoomend")?.();
    },
    /** Something the page tells the map or a canvas. */
    tell: (name: string) => heard.get(name)?.(),
    /** The plankton's canvas: the first the layer makes. */
    seaStyle: () => made.find((item) => item.cls.startsWith("dive-flow-canvas"))!.style,
    opacity: () => (pane.style as { opacity?: string }).opacity,
    /** How often the drawing was wiped. */
    wiped: () => wiped,
    pick: (time: string) => flow.setArrows(time, new Map()),
    hour: () => made.find((item) => item.cls === "dive-flow-time")?.textContent,
  };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const field = (time: string): FlowFieldView => ({ time, atolls: [], missing: 0, land: [] });

describe("the flow layer's hour", () => {
  beforeEach(() => {
    vi.stubGlobal("window", { devicePixelRatio: 1, matchMedia: () => ({ matches: false }) });
    vi.stubGlobal("requestAnimationFrame", () => 1);
    vi.stubGlobal("cancelAnimationFrame", () => {});
  });
  afterEach(() => vi.unstubAllGlobals());

  it("hides the plankton's canvas once the graphics chip is taken back, or it covers the map in white", () => {
    const { tell, seaStyle } = mount(() => new Promise(() => {}));
    // Showing, as in a browser with WebGL.
    seaStyle().display = "";
    tell("webglcontextlost");
    expect(seaStyle().display).toBe("none");
    // Given back but of no use: it stays away.
    tell("webglcontextrestored");
    expect(seaStyle().display).toBe("none");
  });

  it("asks for a newly picked hour at once, and keeps it when the earlier one answers late", async () => {
    const answers = new Map<string, (value: FlowFieldView) => void>();
    const { pick, hour } = mount((time) => new Promise((resolve) => answers.set(time, resolve)));
    pick("2026-12-25T13:00");
    expect(hour()).toBe("Fri 13:00 · loading…");
    pick("2026-12-26T07:00");
    expect([...answers.keys()]).toEqual(["2026-12-25T13:00", "2026-12-26T07:00"]);
    answers.get("2026-12-25T13:00")?.(field("2026-12-25T13:00"));
    await settle();
    expect(hour()).toBe("Sat 07:00 · loading…");
    answers.get("2026-12-26T07:00")?.(field("2026-12-26T07:00"));
    await settle();
    expect(hour()).toBe("Sat 07:00");
  });

  it("has two hours on the way at most, then asks only for the one it stopped on", async () => {
    const answers = new Map<string, (value: FlowFieldView) => void>();
    const { pick, hour } = mount((time) => new Promise((resolve) => answers.set(time, resolve)));
    for (const at of ["06", "07", "08", "09", "10"]) pick(`2026-12-26T${at}:00`);
    expect([...answers.keys()]).toEqual(["2026-12-26T06:00", "2026-12-26T07:00"]);
    expect(hour()).toBe("Sat 10:00 · loading…");
    answers.get("2026-12-26T06:00")?.(field("2026-12-26T06:00"));
    await settle();
    expect([...answers.keys()].slice(2)).toEqual(["2026-12-26T10:00"]);
    answers.get("2026-12-26T10:00")?.(field("2026-12-26T10:00"));
    await settle();
    expect(hour()).toBe("Sat 10:00");
  });

  it("goes on drawing the flow it has when the map zooms while a newer one is on the way, or did not come", async () => {
    vi.useFakeTimers();
    try {
      let answer: (value: FlowFieldView) => void = () => {};
      let fail: (error: Error) => void = () => {};
      let asked = 0;
      const { pick, looks, zoom } = mount(() => {
        asked += 1;
        return new Promise((resolve, reject) => ([answer, fail] = [resolve, reject]));
      });
      const hour = "2026-12-26T07:00";
      pick(hour);
      answer({ ...field(hour), atolls: [{ wayId: "1", ocean: [], channels: [], walls: [] } as never] });
      await vi.advanceTimersByTimeAsync(0);
      vi.advanceTimersByTime(24 * 60 * 60 * 1000);
      zoom();
      expect(asked).toBe(2);
      let before = looks();
      zoom();
      expect(looks()).toBeGreaterThan(before);
      fail(new Error("no signal"));
      await vi.advanceTimersByTimeAsync(0);
      before = looks();
      zoom();
      expect(looks()).toBeGreaterThan(before);
    } finally {
      vi.useRealTimers();
    }
  });

  it("leaves the flow on the map running when an hour since left answers", async () => {
    const answers = new Map<string, (value: FlowFieldView) => void>();
    const { pick, looks } = mount((time) => new Promise((resolve) => answers.set(time, resolve)));
    pick("2026-12-25T13:00");
    pick("2026-12-26T07:00");
    answers.get("2026-12-26T07:00")?.(field("2026-12-26T07:00"));
    await settle();
    const before = looks();
    expect(before).toBeGreaterThan(0);
    answers.get("2026-12-25T13:00")?.(field("2026-12-25T13:00"));
    await settle();
    expect(looks()).toBe(before);
  });

  it("draws an hour come back to while its flow was on the way, and does not ask for it twice", async () => {
    const answers = new Map<string, (value: FlowFieldView) => void>();
    const asked: string[] = [];
    const { pick, hour, looks } = mount((time) => {
      asked.push(time);
      return new Promise((resolve) => answers.set(time, resolve));
    });
    const [slow, quick] = ["2026-12-26T07:00", "2026-12-26T12:00"];
    // Back to the slow hour with the other one still on the way, then again once that one has loaded.
    for (const quickFirst of [false, true]) {
      asked.length = 0;
      pick(slow);
      pick(quick);
      if (quickFirst) answers.get(quick)?.(field(quick));
      await settle();
      pick(slow);
      expect(hour()).toBe("Sat 07:00 · loading…");
      const before = looks();
      answers.get(slow)?.(field(slow));
      await settle();
      expect(hour()).toBe("Sat 07:00");
      expect(looks()).toBeGreaterThan(before);
      expect(asked).toEqual([slow, quick]);
      answers.get(quick)?.(field(quick));
      await settle();
      pick("2026-12-26T18:00");
      answers.get("2026-12-26T18:00")?.(field("2026-12-26T18:00"));
      await settle();
    }
  });

  it("wipes the last hour's flow at once with reduced motion: its lines stand still, and would stay under the new pins", async () => {
    vi.stubGlobal("window", { devicePixelRatio: 1, matchMedia: (query: string) => ({ matches: query.includes("reduced-motion") }) });
    const { pick, wiped } = mount((time) => (time === "2026-12-26T07:00" ? Promise.resolve(field(time)) : new Promise(() => {})));
    pick("2026-12-26T07:00");
    await settle();
    const before = wiped();
    pick("2026-12-26T12:00");
    expect(wiped()).toBeGreaterThan(before);
  });

  it("melts the last hour's flow away within a fifth of a second", async () => {
    vi.useFakeTimers();
    try {
      const { pick, wiped, opacity } = mount((time) => (time === "2026-12-26T07:00" ? Promise.resolve(field(time)) : new Promise(() => {})));
      pick("2026-12-26T07:00");
      await vi.advanceTimersByTimeAsync(1000);
      const before = wiped();
      pick("2026-12-26T12:00");
      expect(opacity()).toBe("0");
      expect(wiped()).toBe(before);
      await vi.advanceTimersByTimeAsync(200);
      expect(wiped()).toBeGreaterThan(before);
    } finally {
      vi.useRealTimers();
    }
  });

  it("waits when the server asks it to, then loads the hour by itself, and an hour that is ready meanwhile at once", async () => {
    vi.useFakeTimers();
    const limited = new Set(["2026-12-26T07:00"]);
    const asked: string[] = [];
    const { pick, hour } = mount(async (time) => {
      asked.push(time);
      if (limited.has(time)) throw new FlowLimited();
      return field(time);
    });
    pick("2026-12-26T07:00");
    await vi.advanceTimersByTimeAsync(0);
    expect(hour()).toBe("Sat 07:00 · waiting…");
    pick("2026-12-26T12:00");
    await vi.advanceTimersByTimeAsync(20_000);
    expect(hour()).toBe("Sat 12:00");
    expect(asked).toEqual(["2026-12-26T07:00", "2026-12-26T12:00"]);
    // Back on the hour that waits: turned away twice more, then let in, with nobody touching the map.
    pick("2026-12-26T07:00");
    await vi.advanceTimersByTimeAsync(16_000);
    expect(hour()).toBe("Sat 07:00 · waiting…");
    limited.clear();
    await vi.advanceTimersByTimeAsync(15_000);
    expect(hour()).toBe("Sat 07:00");
    expect(asked.slice(2)).toEqual(Array(3).fill("2026-12-26T07:00"));
    vi.useRealTimers();
  });

  it("says an hour whose flow did not load is unavailable", async () => {
    const { pick, hour } = mount(() => Promise.reject(new Error("no signal")));
    pick("2026-12-26T07:00");
    await settle();
    expect(hour()).toBe("Sat 07:00 · unavailable");
  });
});
