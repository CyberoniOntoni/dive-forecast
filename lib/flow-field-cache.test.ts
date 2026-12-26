import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FlowLimited, type FlowFieldView } from "./flow-wire";
import { FORECAST_MODEL_VERSION } from "./forecast";
import type { FetchOptions } from "./marine";

const TAG = FORECAST_MODEL_VERSION.split("/").pop();

// A worker's request context, R2 bucket and edge cache, faked in memory; flowField is counted, not run.
const objects = new Map<string, string>();
const r2Reads: string[] = [];
const background: Promise<unknown>[] = [];
let onWorker = true;
/** Cloudflare's limiter: undefined is a deploy without one. */
let limiter: { limit: (options: { key: string }) => Promise<{ success: boolean }> } | undefined;
vi.mock("@opennextjs/cloudflare", () => ({
  getCloudflareContext: () => {
    if (!onWorker) throw new Error("no Cloudflare context");
    return {
      env: {
        FLOW_BUILDS: limiter,
        DATA: {
          get: async (key: string) => {
            r2Reads.push(key);
            const text = objects.get(key);
            return text === undefined ? null : { text: async () => text, etag: "e" };
          },
          put: async (key: string, value: string) => {
            objects.set(key, value);
            return { etag: "e" };
          },
        },
      },
      ctx: { waitUntil: (promise: Promise<unknown>) => background.push(promise) },
    };
  },
}));
// What a build reads: when its oldest series was fetched (null: none read) and whether a point gave none.
let readOldest: number | null = null;
let readIncomplete = false;
const flowField = vi.fn(async (time: string, options?: FetchOptions): Promise<FlowFieldView> => {
  if (options?.reads && readOldest != null) options.reads.oldest = Math.min(options.reads.oldest, readOldest);
  if (options?.reads && readIncomplete) options.reads.incomplete = true;
  return { time, atolls: [] };
});
vi.mock("./flow-field", () => ({ flowField: (time: string, options?: FetchOptions) => flowField(time, options) }));

// What the saved fields were made from: the deployed data files and the newest series (null: the run is not known yet).
let data = "d1";
let epoch: number | null = null;
// The newest run a check in the background learns when the isolate does not know it yet (null: it learns nothing).
let learnable: number | null = null;
vi.mock("./map-inputs", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./map-inputs")>()),
  dataKey: () => data,
  seriesEpoch: () => epoch,
  learnNewestRun: async () => {
    if (epoch == null) epoch = learnable;
  },
}));

const { buildFlowField, flowHourInWindow, mapFlowField } = await import("./flow-field-cache");

const HOUR = "2026-11-26T16:00";
const KEY = `flowfield/2026-11-26T16-m${TAG}.json`;
const edge = new Map<string, string>();

beforeEach(() => {
  objects.clear();
  edge.clear();
  r2Reads.length = 0;
  background.length = 0;
  flowField.mockClear();
  onWorker = true;
  limiter = undefined;
  data = "d1";
  epoch = null;
  learnable = null;
  readOldest = null;
  readIncomplete = false;
  vi.stubGlobal("caches", {
    default: {
      match: async (url: string) => (edge.has(url) ? new Response(edge.get(url)) : undefined),
      put: async (url: string, response: Response) => void edge.set(url, await response.text()),
    },
  });
  vi.stubEnv("APP_URL", "https://50bar.app");
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const saved = (computedAt: number, marker: string, seriesAsOf = computedAt - 10 * 60 * 1000) =>
  JSON.stringify({ computedAt, dataKey: "d1", seriesAsOf, field: { time: HOUR, atolls: [{ wayId: marker }] } });

describe("flowHourInWindow", () => {
  it("takes hours from a day back to the end of the forecast week, and nothing else", () => {
    // 16:00 in the Maldives is 11:00 UTC.
    const now = Date.parse("2026-11-26T11:00:00Z");
    expect(flowHourInWindow(HOUR, now)).toBe(true);
    expect(flowHourInWindow("2026-11-25T14:00", now)).toBe(true);
    expect(flowHourInWindow("2026-11-25T08:00", now)).toBe(false);
    expect(flowHourInWindow("2026-12-03T16:00", now)).toBe(true);
    expect(flowHourInWindow("2026-12-05T16:00", now)).toBe(false);
    expect(flowHourInWindow("2000-01-01T00:00", now)).toBe(false);
  });
});

describe("mapFlowField", () => {
  it("copies a fresh field from R2 to the data centre, then serves it without R2", async () => {
    vi.useFakeTimers({ now: Date.parse("2026-11-26T11:02:00Z") });
    objects.set(KEY, saved(Date.now(), "r2"));
    expect((await mapFlowField(HOUR)).atolls[0].wayId).toBe("r2");
    await Promise.all(background);
    r2Reads.length = 0;
    expect((await mapFlowField(HOUR)).atolls[0].wayId).toBe("r2");
    expect(r2Reads).toEqual([]);
    expect(flowField).not.toHaveBeenCalled();
  });

  it("behind an old data-centre copy, takes a newer field from R2 rather than rebuilding", async () => {
    vi.useFakeTimers({ now: Date.parse("2026-11-26T11:01:00Z") });
    objects.set(KEY, saved(Date.now(), "old"));
    await mapFlowField(HOUR);
    await Promise.all(background);
    vi.setSystemTime(Date.parse("2026-11-26T11:20:00Z"));
    objects.set(KEY, saved(Date.now(), "new"));
    expect((await mapFlowField(HOUR)).atolls[0].wayId).toBe("old");
    await Promise.all(background);
    await Promise.all(background);
    expect(flowField).not.toHaveBeenCalled();
    expect((await mapFlowField(HOUR)).atolls[0].wayId).toBe("new");
  });

  it("rebuilds behind an old copy when R2 has nothing newer, once a minute at most", async () => {
    vi.useFakeTimers({ now: Date.parse("2026-11-26T11:01:00Z") });
    objects.set(KEY, saved(Date.now(), "old"));
    await mapFlowField(HOUR);
    await Promise.all(background);
    vi.setSystemTime(Date.parse("2026-11-26T11:30:00Z"));
    await Promise.all([1, 2, 3].map(() => mapFlowField(HOUR)));
    await Promise.all(background);
    await Promise.all(background);
    expect(flowField).toHaveBeenCalledTimes(1);
  });

  it("once the newest run is known, rebuilds nothing all hour, then once after a new run", async () => {
    vi.useFakeTimers({ now: Date.parse("2026-11-26T11:01:00Z") });
    epoch = Date.parse("2026-11-26T10:50:00Z");
    objects.set(KEY, saved(Date.now(), "warm", epoch));
    for (const minute of [1, 20, 40, 59]) {
      vi.setSystemTime(Date.parse(`2026-11-26T11:${minute}:00Z`));
      expect((await mapFlowField(HOUR)).atolls[0].wayId).toBe("warm");
      await Promise.all(background);
    }
    expect(flowField).not.toHaveBeenCalled();
    epoch = Date.parse("2026-11-26T11:50:00Z");
    vi.setSystemTime(Date.parse("2026-11-26T12:00:30Z"));
    await mapFlowField(HOUR);
    await Promise.all(background);
    await Promise.all(background);
    expect(flowField).toHaveBeenCalledTimes(1);
    vi.setSystemTime(Date.parse("2026-11-26T12:05:00Z"));
    await mapFlowField(HOUR);
    await Promise.all(background);
    expect(flowField).toHaveBeenCalledTimes(1);
  });

  it("rebuilds a field made from other data files, and one saved before they were kept", async () => {
    vi.useFakeTimers({ now: Date.parse("2026-11-26T11:01:00Z") });
    epoch = Date.parse("2026-11-26T10:50:00Z");
    data = "d2";
    objects.set(KEY, saved(Date.now(), "old deploy", epoch));
    await mapFlowField(HOUR);
    await Promise.all(background);
    expect(flowField).toHaveBeenCalledTimes(1);
    data = "d1";
    objects.set(`flowfield/2026-11-26T17-m${TAG}.json`, JSON.stringify({ computedAt: Date.now(), field: { time: "2026-11-26T17:00", atolls: [] } }));
    await mapFlowField("2026-11-26T17:00");
    await Promise.all(background);
    expect(flowField).toHaveBeenCalledTimes(2);
  });

  it("rebuilds a coming hour's field soon when outlines were left out of it", async () => {
    // 16:40 in the Maldives: a partial 17:00 field saved before the hour.
    vi.useFakeTimers({ now: Date.parse("2026-11-26T11:40:00Z") });
    objects.set(`flowfield/2026-11-26T17-m${TAG}.json`, JSON.stringify({ computedAt: Date.now(), field: { time: "2026-11-26T17:00", atolls: [], missing: 3 } }));
    vi.setSystemTime(Date.parse("2026-11-26T11:41:00Z"));
    await mapFlowField("2026-11-26T17:00");
    await Promise.all(background);
    expect(flowField).toHaveBeenCalledTimes(1);
  });

  it("rebuilds a field that read a series older than the newest run every few minutes, not every minute", async () => {
    // The warm-up after the 10:20 run missed a point: the field still holds its 09:00 series.
    vi.useFakeTimers({ now: Date.parse("2026-11-26T11:10:00Z") });
    epoch = Date.parse("2026-11-26T10:20:00Z");
    objects.set(KEY, saved(Date.now(), "behind", Date.parse("2026-11-26T09:00:00Z")));
    vi.setSystemTime(Date.parse("2026-11-26T11:14:00Z"));
    await mapFlowField(HOUR);
    await Promise.all(background);
    expect(flowField).not.toHaveBeenCalled();
    vi.setSystemTime(Date.parse("2026-11-26T11:16:00Z"));
    await mapFlowField(HOUR);
    await Promise.all(background);
    await Promise.all(background);
    expect(flowField).toHaveBeenCalledTimes(1);
    // The rebuild read the series fetched since: current until the next run or day.
    expect(JSON.parse(objects.get(KEY)!).seriesAsOf).toBe(Date.parse("2026-11-26T11:16:00Z"));
  });

  it("rebuilds a field whose build found a point with no series yet after 5 minutes, not every few seconds", async () => {
    vi.useFakeTimers({ now: Date.parse("2026-11-26T11:10:00Z") });
    epoch = Date.parse("2026-11-26T10:20:00Z");
    readIncomplete = true;
    await buildFlowField(HOUR);
    expect(JSON.parse(objects.get(KEY)!).incomplete).toBe(true);
    readIncomplete = false;
    // The whole field is made again for one point, so it waits as an old field does, not as one with outlines left out.
    vi.setSystemTime(Date.parse("2026-11-26T11:11:00Z"));
    await mapFlowField(HOUR);
    await Promise.all(background);
    expect(flowField).toHaveBeenCalledTimes(1);
    vi.setSystemTime(Date.parse("2026-11-26T11:15:30Z"));
    await mapFlowField(HOUR);
    await Promise.all(background);
    await Promise.all(background);
    expect(flowField).toHaveBeenCalledTimes(2);
    expect(JSON.parse(objects.get(KEY)!).incomplete).toBeUndefined();
  });

  it("in a new isolate, learns the newest run before rebuilding a field it cannot yet judge", async () => {
    vi.useFakeTimers({ now: Date.parse("2026-11-26T11:10:00Z") });
    readOldest = Date.parse("2026-11-26T10:51:00Z");
    await buildFlowField(HOUR);
    learnable = Date.parse("2026-11-26T10:20:00Z");
    vi.setSystemTime(Date.parse("2026-11-26T11:20:00Z"));
    // From the data centre's copy, and from R2 where this data centre has none.
    await mapFlowField(HOUR);
    await Promise.all(background);
    edge.clear();
    epoch = null;
    vi.setSystemTime(Date.parse("2026-11-26T11:22:00Z"));
    await mapFlowField(HOUR);
    await Promise.all(background);
    expect(flowField).toHaveBeenCalledTimes(1);
    expect(edge.size).toBe(1);
  });

  it("rebuilds a field for a later hour after a new run, not only once its hour starts", async () => {
    // A diver looks at tomorrow's 16:00 a day ahead; the field is built from the series of the day.
    vi.useFakeTimers({ now: Date.parse("2026-11-25T08:00:00Z") });
    readOldest = Date.parse("2026-11-25T07:00:00Z");
    await buildFlowField(HOUR);
    vi.setSystemTime(Date.parse("2026-11-25T14:10:00Z"));
    epoch = Date.parse("2026-11-25T13:30:00Z");
    readOldest = Date.parse("2026-11-25T14:05:00Z");
    await mapFlowField(HOUR);
    await Promise.all(background);
    await Promise.all(background);
    expect(flowField).toHaveBeenCalledTimes(2);
    expect(JSON.parse(objects.get(KEY)!).seriesAsOf).toBe(Date.parse("2026-11-25T14:05:00Z"));
  });

  it("retries a coming hour's field with a point still to join 5 minutes after it was made, not after its hour starts", async () => {
    // 15:05 in the Maldives: a diver looks at 16:00 while a ring point is still on its first fetch.
    vi.useFakeTimers({ now: Date.parse("2026-11-26T10:05:00Z") });
    epoch = Date.parse("2026-11-26T09:20:00Z");
    readIncomplete = true;
    await buildFlowField(HOUR);
    readIncomplete = false;
    vi.setSystemTime(Date.parse("2026-11-26T10:11:00Z"));
    await mapFlowField(HOUR);
    await Promise.all(background);
    await Promise.all(background);
    expect(flowField).toHaveBeenCalledTimes(2);
  });

  it("rebuilds a partial field made by another deploy at once", async () => {
    vi.useFakeTimers({ now: Date.parse("2026-11-26T11:10:00Z") });
    data = "d2";
    objects.set(KEY, JSON.stringify({ computedAt: Date.now(), dataKey: "d1", field: { time: HOUR, atolls: [], missing: 1 } }));
    await mapFlowField(HOUR);
    await Promise.all(background);
    expect(flowField).toHaveBeenCalledTimes(1);
  });

  it("builds the map's field without waiting, and the warm-up's with its own options", async () => {
    await buildFlowField(HOUR);
    expect(flowField.mock.calls[0][1]).toMatchObject({ wait: false });
    await buildFlowField(HOUR, { refreshOlderThanMs: 1 });
    expect(flowField.mock.calls[1][1]).not.toHaveProperty("wait");
    expect(flowField.mock.calls[1][1]).toMatchObject({ refreshOlderThanMs: 1 });
  });

  it("on Node, builds an hour once for loads at the same time, and keeps a partial field only briefly", async () => {
    onWorker = false;
    vi.useFakeTimers({ now: Date.parse("2026-11-26T11:00:00Z") });
    await Promise.all([1, 2, 3].map(() => mapFlowField("2026-11-26T18:00")));
    expect(flowField).toHaveBeenCalledTimes(1);
    flowField.mockImplementationOnce(async (time: string) => ({ time, atolls: [], missing: 2 }));
    await mapFlowField("2026-11-26T19:00");
    vi.setSystemTime(Date.parse("2026-11-26T11:00:20Z"));
    await mapFlowField("2026-11-26T19:00");
    expect(flowField).toHaveBeenCalledTimes(3);
  });

  it("makes only so many hours from scratch for one visitor, and never counts a saved one or the warm-up's", async () => {
    vi.useFakeTimers({ now: Date.parse("2026-11-26T11:00:00Z") });
    const counted: string[] = [];
    limiter = {
      limit: async ({ key }) => {
        const success = counted.filter((other) => other === key).length < 2;
        if (success) counted.push(key);
        return { success };
      },
    };
    const visit = (hour: string, from: string | null = "203.0.113.5") => mapFlowField(hour, async () => from);
    objects.set(KEY, saved(Date.now(), "saved"));
    await buildFlowField("2026-11-26T17:00");
    for (let time = 0; time < 5; time += 1) {
      expect((await visit(HOUR)).atolls[0].wayId).toBe("saved");
      await visit("2026-11-26T17:00");
    }
    expect(counted).toEqual([]);
    await visit("2026-11-26T18:00");
    await visit("2026-11-26T19:00");
    flowField.mockClear();
    await expect(visit("2026-11-26T20:00")).rejects.toBeInstanceOf(FlowLimited);
    expect(flowField).not.toHaveBeenCalled();
    // The hours already made still show, another visitor is not held up, and what that one makes is there for all.
    await visit("2026-11-26T18:00");
    await visit("2026-11-26T20:00", "198.51.100.7");
    await visit("2026-11-26T20:00");
    expect(flowField).toHaveBeenCalledTimes(1);
  });

  it("holds back a visitor's remakes of old saved hours too, on a count of their own, and still serves the old ones", async () => {
    vi.useFakeTimers({ now: Date.parse("2026-11-26T11:00:00Z") });
    const counts = new Map<string, number>();
    limiter = {
      limit: async ({ key }) => {
        const success = (counts.get(key) ?? 0) < 2;
        if (success) counts.set(key, (counts.get(key) ?? 0) + 1);
        return { success };
      },
    };
    const visitor = async () => "203.0.113.5";
    const hours = ["20", "21", "22", "23"].map((at) => `2026-11-26T${at}:00`);
    for (const hour of hours) objects.set(`flowfield/${hour.slice(0, 13)}-m${TAG}.json`, saved(Date.now() - 3 * 60 * 60 * 1000, "old"));
    for (const hour of hours) expect((await mapFlowField(hour, visitor)).atolls[0].wayId).toBe("old");
    await Promise.all(background);
    expect(flowField).toHaveBeenCalledTimes(2);
    // Hours not saved yet have their full count left.
    await mapFlowField("2026-11-27T05:00", visitor);
    await mapFlowField("2026-11-27T06:00", visitor);
    expect(flowField).toHaveBeenCalledTimes(4);
  });

  it("lets a build through when the limiter fails, is not there, or the visitor has no address", async () => {
    await mapFlowField("2026-11-26T17:00", async () => "203.0.113.5");
    limiter = { limit: async () => Promise.reject(new Error("down")) };
    await mapFlowField("2026-11-26T18:00", async () => "203.0.113.5");
    limiter = { limit: async () => ({ success: false }) };
    await mapFlowField("2026-11-26T19:00", async () => null);
    expect(flowField).toHaveBeenCalledTimes(3);
  });

  it("on Node, keeps an hour's field for a few minutes", async () => {
    onWorker = false;
    vi.useFakeTimers({ now: Date.parse("2026-11-26T11:00:00Z") });
    await mapFlowField("2026-11-26T17:00");
    await mapFlowField("2026-11-26T17:00");
    expect(flowField).toHaveBeenCalledTimes(1);
    vi.setSystemTime(Date.parse("2026-11-26T11:06:00Z"));
    await mapFlowField("2026-11-26T17:00");
    expect(flowField).toHaveBeenCalledTimes(2);
  });
});
