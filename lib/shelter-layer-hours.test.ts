import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { shelterLayer, type ShelterFieldView } from "./shelter-layer";

const hourAt = (hour: number) => `2026-12-26T${String(hour).padStart(2, "0")}:00`;

/** Just enough of Leaflet and the page for the layer to load hours and write its legend. */
function mount() {
  type Made = { cls: string; tag: string; text: string; disabled?: boolean; onclick?: () => void };
  const made: Made[] = [];
  const element = (tag = "", cls = "") => {
    const item = {
      tag, cls, text: "", style: {}, append(...parts: (string | { text: string })[]) { this.text += parts.map((part) => (typeof part === "string" ? part : part.text)).join(""); },
      set textContent(value: string) { this.text = value; }, get textContent() { return this.text; },
      setAttribute() {}, remove() {}, getContext: () => null,
    };
    made.push(item);
    return item;
  };
  vi.stubGlobal("document", { createElement: element });
  vi.stubGlobal("window", { devicePixelRatio: 1 });
  let zoom = 11;
  const L = {
    Layer: class {},
    Control: class { onAdd() {} addTo() { this.onAdd(); } },
    DomUtil: { create: element, setPosition() {} },
    DomEvent: { disableClickPropagation() {}, disableScrollPropagation() {} },
  };
  const heard = new Map<string, () => void>();
  const map = {
    hasLayer: () => true, getPane: () => ({}), getZoom: () => zoom, getSize: () => ({ x: 1, y: 1 }), containerPointToLayerPoint: () => ({}),
    getBounds: () => ({ getSouth: () => 4, getNorth: () => 5, getWest: () => 73, getEast: () => 74 }),
    on: (name: string, call: () => void) => heard.set(name, call),
  };
  const asked: (string | undefined)[] = [];
  let up = true;
  let slowMs = 0;
  const load = async (_view: unknown, time?: string): Promise<ShelterFieldView> => {
    asked.push(time);
    if (slowMs) await new Promise((resolve) => setTimeout(resolve, slowMs));
    if (!up) throw new Error("no signal");
    return { time: time!, hours: Array.from({ length: 24 }, (_, hour) => hourAt(hour)), atolls: [], stale: false };
  };
  const layer = shelterLayer(L as never, map as never, { load, shapes: async () => null, point: async () => null });
  (layer.layer as unknown as { onAdd: () => void }).onAdd();
  const button = (text: string) => made.find((item) => item.tag === "button" && item.text === text)!;
  const wait = () => vi.advanceTimersByTimeAsync(500);
  return {
    asked,
    setHour: async (picked: string | null, now: string) => (layer.setHour(picked, now), wait()),
    tap: async (text: string) => (button(text).onclick!(), wait()),
    quick: (text: string) => button(text).onclick!(),
    wait,
    slow: (ms: number) => (slowMs = ms),
    signal: (on: boolean) => (up = on),
    zoomTo: async (next: number) => ((zoom = next), heard.get("moveend resize")!(), wait()),
    nowOff: () => button("Now").disabled,
    shown: () => made.find((item) => item.tag === "span" && item.cls === "")!.text,
  };
}

describe("the sheltered-water layer's hour", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("goes with the map's hour and the clock, and counts each quick step", async () => {
    const layer = mount();
    expect(layer.asked).toEqual([]);
    await layer.setHour(null, hourAt(14));
    expect(layer.nowOff()).toBe(true);
    await layer.setHour(null, hourAt(15));
    await layer.setHour(hourAt(18), hourAt(15));
    expect(layer.asked).toEqual([hourAt(14), hourAt(15), hourAt(18)]);
    expect(layer.nowOff()).toBe(false);
    layer.quick("›");
    layer.quick("›");
    await layer.wait();
    expect(layer.asked.slice(3)).toEqual([hourAt(20)]);
    await layer.tap("Now");
    expect(layer.shown()).toContain("15:00");
    expect(layer.nowOff()).toBe(true);
  });

  it("counts quick steps whose earlier hour answers in between", async () => {
    const layer = mount();
    await layer.setHour(null, hourAt(10));
    layer.slow(300);
    layer.quick("›");
    await vi.advanceTimersByTimeAsync(380);
    layer.quick("›");
    await vi.advanceTimersByTimeAsync(60);
    layer.quick("›");
    await vi.advanceTimersByTimeAsync(1000);
    expect(layer.shown()).toContain("13:00");
  });

  it("steps from the hour it shows after one that did not load, and offers now", async () => {
    const layer = mount();
    await layer.setHour(null, hourAt(14));
    layer.signal(false);
    await layer.tap("›");
    expect(layer.shown()).toContain("14:00");
    layer.signal(true);
    await layer.tap("›");
    expect(layer.shown()).toContain("15:00");
    await layer.tap("Now");
    layer.signal(false);
    await layer.setHour(null, hourAt(15));
    expect(layer.shown()).toContain("14:00");
    expect(layer.nowOff()).toBe(false);
  });

  it("asks again for an hour that did not load once it is picked for the map", async () => {
    const layer = mount();
    await layer.setHour(null, hourAt(14));
    layer.signal(false);
    await layer.tap("›");
    layer.signal(true);
    await layer.setHour(hourAt(15), hourAt(14));
    expect(layer.shown()).toContain("15:00");
  });

  it("drops the old hour from the legend when it changes while zoomed out", async () => {
    const layer = mount();
    await layer.setHour(null, hourAt(14));
    await layer.zoomTo(6);
    await layer.setHour(null, hourAt(15));
    expect(layer.shown()).toBe("");
    await layer.zoomTo(11);
    expect(layer.shown()).toContain("15:00");
  });
});
