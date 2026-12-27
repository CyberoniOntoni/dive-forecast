import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SiteNowcast } from "./nowcast";
import type { WeekSite } from "./nowcast-week";
import type { Site } from "./types";
import { FORECAST_MODEL_VERSION } from "./forecast";

const TAG = FORECAST_MODEL_VERSION.split("/").pop();

// A worker's request context and R2 bucket, faked in memory; nowcastSites is counted, not run.
const objects = new Map<string, string>();
const r2Reads: string[] = [];
const background: Promise<unknown>[] = [];
let onWorker = true;
vi.mock("@opennextjs/cloudflare", () => ({
  getCloudflareContext: () => {
    if (!onWorker) throw new Error("no Cloudflare context");
    return {
      env: {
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
// The nowcasts are counted, not run: `made` lists the sites each build made, and each site's input stamp is set here.
const made: string[][] = [];
const stamps = new Map<string, string>();
let unavailable = new Set<string>();
// What each site's load read: when its oldest series was fetched (default: now) and whether a point gave none.
const fetchedAt = new Map<string, number>();
let incomplete = new Set<string>();
// The hour each build was asked for, and the nowcast's hour: none for a site that is unavailable.
const walls: string[] = [];
const nowcastOf = (site: Site, time = walls.at(-1)) => {
  const none = unavailable.has(site.id);
  return { siteId: site.id, unavailable: none, hour: none ? null : { time } } as SiteNowcast;
};
// A site's week, marked with its input stamp, to tell which build it came from.
const weekOf = (site: Site) => ({ siteId: site.id, from: "2026-10-30T00:00", codes: stamps.get(site.id) ?? "s0" }) as WeekSite;
const nowcastSites = vi.fn(async (sites: readonly Site[]) => sites.map((site) => nowcastOf(site)));
vi.mock("./nowcast", async (importOriginal) => ({
  nowcastHourWall: (await importOriginal<typeof import("./nowcast")>()).nowcastHourWall,
  nowcastSites: (...args: [readonly Site[]]) => nowcastSites(...args),
  nowcastInputs: (sites: readonly Site[]) => sites.map((site) => ({ site, reports: [], stamp: stamps.get(site.id) ?? "s0" })),
  nowcastsFor: async (
    inputs: readonly { site: Site }[],
    _atolls: unknown,
    wall: string,
    _options: unknown,
    kept: ReadonlyMap<string, SiteNowcast> = new Map(),
    nextHour?: string,
  ) => {
    walls.push(wall);
    made.push(inputs.filter(({ site }) => !kept.has(site.id)).map(({ site }) => site.id));
    return inputs.map(({ site }) => {
      const same = kept.get(site.id);
      if (same) return { nowcast: same, week: null, reads: null };
      const next = nextHour ? { next: nowcastOf(site, nextHour) } : {};
      return { nowcast: nowcastOf(site), ...next, week: weekOf(site), reads: { oldest: fetchedAt.get(site.id) ?? Date.now(), incomplete: incomplete.has(site.id) } };
    });
  },
}));
// The store snapshot the inputs are read from: a new report makes a new snapshot (setStamp).
let snapshot = {};
let merged: Site[] = [];
vi.mock("./store", () => ({ readStore: () => snapshot, listMergedSites: () => merged }));
const setStamp = (siteId: string, stamp: string) => {
  stamps.set(siteId, stamp);
  snapshot = {};
};
// What the saved lists were made from: the deployed data files and the newest series (null: the run is not known yet).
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

const { buildMapNowcasts, listedNowcasts, listedWeek, mapNowcasts, mapWeek } = await import("./nowcast-cache");

const sites = [{ id: "a" }, { id: "b" }] as Site[];
const WALL = "2026-10-30T16:20";
const KEY = `nowcast/2026-10-30T16-m${TAG}.json`;
const WEEK_KEY = `nowcast-week/m${TAG}.json`;

beforeEach(() => {
  objects.clear();
  r2Reads.length = 0;
  background.length = 0;
  made.length = 0;
  stamps.clear();
  snapshot = {};
  unavailable = new Set();
  fetchedAt.clear();
  incomplete = new Set();
  data = "d1";
  epoch = null;
  learnable = null;
  walls.length = 0;
  nowcastSites.mockClear();
  onWorker = true;
});

afterEach(() => {
  vi.useRealTimers();
});

const at = (utc: string) => Date.parse(`${utc}Z`);

describe("mapNowcasts", () => {
  it("saves every site's list whoever asks, and gives each diver the sites they see listed", async () => {
    merged = sites;
    const [a] = sites;
    expect((await listedNowcasts([a], [], WALL)).map((item) => item.siteId)).toEqual(["a"]);
    expect((await listedWeek([a], [], WALL)).map((item) => item.siteId)).toEqual(["a"]);
    expect((await listedNowcasts(sites, [], WALL)).map((item) => item.siteId)).toEqual(["a", "b"]);
    expect((await listedWeek(sites, [], WALL)).map((item) => item.siteId)).toEqual(["a", "b"]);
    expect(made).toEqual([["a", "b"]]);
  });

  it("serves a saved list for the same hour and sites without remaking it", async () => {
    await mapNowcasts(sites, [], WALL);
    expect(made).toEqual([["a", "b"]]);
    const again = await mapNowcasts(sites, [], "2026-10-30T16:29");
    expect(again.map((item) => item.siteId)).toEqual(["a", "b"]);
    expect(made).toHaveLength(1);
    expect(background).toHaveLength(0);
  });

  it("while the newest model run is not known, serves a list over 5 minutes old at once and remakes it behind", async () => {
    vi.useFakeTimers({ now: at("2026-10-30T11:00:00") });
    await mapNowcasts(sites, [], WALL);
    vi.setSystemTime(at("2026-10-30T11:06:00"));
    await mapNowcasts(sites, [], WALL);
    expect(background).toHaveLength(1);
    await Promise.all(background);
    expect(made).toEqual([["a", "b"], ["a", "b"]]);
    expect(JSON.parse(objects.get(KEY)!).computedAt).toBe(at("2026-10-30T11:06:00"));
  });

  it("once the newest run is known, remakes nothing all hour while no input changes", async () => {
    vi.useFakeTimers({ now: at("2026-10-30T11:00:00") });
    epoch = at("2026-10-30T10:20:00");
    // A map build at 11:00 reads series the 10:50 warm-up fetched after the 10:20 run.
    fetchedAt.set("a", at("2026-10-30T10:51:00"));
    await mapNowcasts(sites, [], WALL);
    for (const minute of [10, 25, 40, 59]) {
      vi.setSystemTime(at(`2026-10-30T11:${minute}:00`));
      await mapNowcasts(sites, [], WALL);
    }
    expect(background).toHaveLength(0);
    expect(made).toEqual([["a", "b"]]);
  });

  it("remakes every site once after a new model run or Maldives day", async () => {
    vi.useFakeTimers({ now: at("2026-10-30T11:00:00") });
    epoch = at("2026-10-30T10:50:00");
    await mapNowcasts(sites, [], WALL);
    vi.setSystemTime(at("2026-10-30T12:00:00"));
    epoch = at("2026-10-30T11:50:00");
    await mapNowcasts(sites, [], "2026-10-30T16:59");
    await Promise.all(background);
    vi.setSystemTime(at("2026-10-30T12:05:00"));
    await mapNowcasts(sites, [], "2026-10-30T16:59");
    expect(made).toEqual([["a", "b"], ["a", "b"]]);
  });

  it("remakes only the sites whose reports changed, and serves the rest as saved", async () => {
    vi.useFakeTimers({ now: at("2026-10-30T11:00:00") });
    epoch = at("2026-10-30T10:50:00");
    const three = [...sites, { id: "c" } as Site];
    await mapNowcasts(three, [], WALL);
    // A report at b: its stamp changes.
    vi.setSystemTime(at("2026-10-30T11:10:00"));
    setStamp("b", "s1");
    await mapNowcasts(three, [], WALL);
    await Promise.all(background);
    expect(made).toEqual([["a", "b", "c"], ["b"]]);
    // Twenty more reports at b inside a minute start no more than one rebuild between them.
    vi.setSystemTime(at("2026-10-30T11:20:00"));
    for (let report = 2; report < 22; report += 1) {
      setStamp("b", `s${report}`);
      await mapNowcasts(three, [], WALL);
    }
    await Promise.all(background);
    expect(made).toEqual([["a", "b", "c"], ["b"], ["b"]]);
    const saved = JSON.parse(objects.get(KEY)!);
    expect(saved.entries.map((entry: { stamp: string }) => entry.stamp)).toEqual(["s0", "s2", "s0"]);
    // a and c keep the time they were made.
    expect(saved.entries[0].builtAt).toBe(at("2026-10-30T11:00:00"));
  });

  it("tries a site with no hour again after 5 minutes while a point it reads has no series yet, and keeps the others", async () => {
    vi.useFakeTimers({ now: at("2026-10-30T11:00:00") });
    epoch = at("2026-10-30T10:50:00");
    unavailable = new Set(["b"]);
    incomplete = new Set(["b"]);
    await mapNowcasts(sites, [], WALL);
    vi.setSystemTime(at("2026-10-30T11:04:00"));
    await mapNowcasts(sites, [], WALL);
    expect(background).toHaveLength(0);
    unavailable = new Set();
    incomplete = new Set();
    vi.setSystemTime(at("2026-10-30T11:06:00"));
    await mapNowcasts(sites, [], WALL);
    await Promise.all(background);
    expect(made).toEqual([["a", "b"], ["b"]]);
    expect((await mapNowcasts(sites, [], WALL)).map((item) => item.unavailable)).toEqual([false, false]);
  });

  it("keeps a site with no hour that read every point, such as a pin with no atoll, until an input changes", async () => {
    vi.useFakeTimers({ now: at("2026-10-30T11:00:00") });
    epoch = at("2026-10-30T10:50:00");
    unavailable = new Set(["b"]);
    await mapNowcasts(sites, [], WALL);
    vi.setSystemTime(at("2026-10-30T11:25:00"));
    await mapNowcasts(sites, [], WALL);
    expect(background).toHaveLength(0);
    expect(made).toEqual([["a", "b"]]);
  });

  it("makes a pin just added before answering, keeping the sites already made", async () => {
    vi.useFakeTimers({ now: at("2026-10-30T11:00:00") });
    epoch = at("2026-10-30T10:50:00");
    await mapNowcasts(sites, [], WALL);
    const withPin = [sites[0], { id: "pin" } as Site, sites[1]];
    expect((await mapNowcasts(withPin, [], WALL)).map((item) => item.siteId)).toEqual(["a", "pin", "b"]);
    expect(made).toEqual([["a", "b"], ["pin"]]);
  });

  it("remakes every site for a new hour or a deploy with new data files", async () => {
    epoch = Date.now() - 60 * 60 * 1000;
    await mapNowcasts(sites, [], WALL);
    // 17:00's list was saved with 16:00's; 18:00's was not.
    await mapNowcasts(sites, [], "2026-10-30T18:00");
    data = "d2";
    await mapNowcasts(sites, [], "2026-10-30T18:00");
    await Promise.all(background);
    expect(made).toEqual([["a", "b"], ["a", "b"], ["a", "b"]]);
  });

  it("serves a list saved before stamps were kept, then remakes every site once", async () => {
    epoch = Date.now() - 60 * 60 * 1000;
    const old = { computedAt: Date.now(), sitesKey: "2:abc", nowcasts: [{ siteId: "a" }, { siteId: "b" }] };
    objects.set(KEY, JSON.stringify(old));
    expect((await mapNowcasts(sites, [], WALL)).map((item) => item.siteId)).toEqual(["a", "b"]);
    await Promise.all(background);
    expect(made).toEqual([["a", "b"]]);
    await mapNowcasts(sites, [], WALL);
    expect(made).toHaveLength(1);
  });

  it("keeps a copy in the data centre, serves it without R2, and checks R2 behind one that is not current", async () => {
    const entries = new Map<string, string>();
    vi.stubGlobal("caches", {
      default: {
        match: async (url: string) => (entries.has(url) ? new Response(entries.get(url)) : undefined),
        put: async (url: string, response: Response) => void entries.set(url, await response.text()),
      },
    });
    vi.stubEnv("APP_URL", "https://50bar.app");
    try {
      vi.useFakeTimers({ now: at("2026-10-30T11:00:00") });
      // A rebuild in this data centre saves the list in R2 and here.
      await buildMapNowcasts(sites, [], WALL);
      await Promise.all(background);
      // This hour's list only: the next one's, saved in R2 too, may be made again before its hour.
      expect([...entries.keys()].filter((url) => url.includes("/nowcast/"))).toHaveLength(1);
      expect([...objects.keys()].filter((key) => key.startsWith("nowcast/"))).toHaveLength(2);
      r2Reads.length = 0;
      await mapNowcasts(sites, [], WALL);
      expect(r2Reads).toEqual([]);
      expect(made).toHaveLength(1);

      // Another data centre's rebuild put a newer, current list in R2: the copy here is served, then replaced from R2.
      vi.setSystemTime(at("2026-10-30T11:08:00"));
      const entry = { stamp: "s0", hour: "2026-10-30T16:00", builtAt: Date.now(), seriesAsOf: Date.now() };
      const newer = { computedAt: Date.now(), dataKey: "d1", entries: [entry, entry], nowcasts: [{ siteId: "a" }, { siteId: "b", marker: 1 }] };
      objects.set(KEY, JSON.stringify(newer));
      expect((await mapNowcasts(sites, [], WALL)).map((item) => "marker" in item)).toEqual([false, false]);
      await Promise.all(background);
      await Promise.all(background);
      expect(r2Reads).toEqual([KEY]);
      expect(made).toHaveLength(1);
      expect((await mapNowcasts(sites, [], WALL)).map((item) => "marker" in item)).toEqual([false, true]);
    } finally {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    }
  });

  it("counts a list the warm-up built before its hour as new when the hour starts", async () => {
    // 15:50 in the Maldives: the warm-up builds the 16:00 list.
    vi.useFakeTimers({ now: at("2026-11-01T10:50:00") });
    await buildMapNowcasts(sites, [], "2026-11-01T16:00");
    vi.setSystemTime(at("2026-11-01T11:03:00"));
    await mapNowcasts(sites, [], "2026-11-01T16:03");
    expect(background).toHaveLength(0);
    // Past 5 minutes into the hour, while the newest run is not known, it is remade behind the response.
    vi.setSystemTime(at("2026-11-01T11:06:00"));
    await mapNowcasts(sites, [], "2026-11-01T16:06");
    expect(background).toHaveLength(1);
  });

  it("counts the warm-up's list as current when every series it read was fetched after the newest run", async () => {
    // A new run was ready at 10:20; the 10:50 warm-up refreshes the series and builds the 16:00 list.
    vi.useFakeTimers({ now: at("2026-11-01T10:50:00") });
    await buildMapNowcasts(sites, [], "2026-11-01T16:00", { refreshOlderThanMs: 1 });
    vi.setSystemTime(at("2026-11-01T11:30:00"));
    epoch = at("2026-11-01T10:20:00");
    await mapNowcasts(sites, [], "2026-11-01T16:30");
    expect(background).toHaveLength(0);
  });

  it("tries a site again every 5 minutes while a series it read is older than the newest run", async () => {
    // The warm-up after the 10:20 run did not refresh b's series: it is still the one fetched at 09:00.
    vi.useFakeTimers({ now: at("2026-11-01T11:10:00") });
    epoch = at("2026-11-01T10:20:00");
    fetchedAt.set("b", at("2026-11-01T09:00:00"));
    await mapNowcasts(sites, [], "2026-11-01T16:10");
    vi.setSystemTime(at("2026-11-01T11:14:00"));
    await mapNowcasts(sites, [], "2026-11-01T16:14");
    expect(background).toHaveLength(0);
    // Refreshed since: the next try holds it, and b is current from then on.
    fetchedAt.set("b", at("2026-11-01T11:12:00"));
    vi.setSystemTime(at("2026-11-01T11:16:00"));
    await mapNowcasts(sites, [], "2026-11-01T16:16");
    await Promise.all(background);
    expect(made).toEqual([["a", "b"], ["b"]]);
    vi.setSystemTime(at("2026-11-01T11:28:00"));
    await mapNowcasts(sites, [], "2026-11-01T16:28");
    expect(made).toHaveLength(2);
  });

  it("tries a site again after 5 minutes when a point it reads gave no series yet", async () => {
    vi.useFakeTimers({ now: at("2026-11-02T11:10:00") });
    epoch = at("2026-11-02T10:20:00");
    incomplete = new Set(["a"]);
    await mapNowcasts(sites, [], "2026-11-02T16:10");
    incomplete = new Set();
    vi.setSystemTime(at("2026-11-02T11:16:00"));
    await mapNowcasts(sites, [], "2026-11-02T16:16");
    await Promise.all(background);
    expect(made).toEqual([["a", "b"], ["a"]]);
    expect(JSON.parse(objects.get("nowcast/2026-11-02T16-m" + TAG + ".json")!).entries[0].incomplete).toBeUndefined();
  });

  it("never serves this hour's list past half past, when the map shows the next hour", async () => {
    vi.useFakeTimers({ now: at("2026-10-30T11:10:00") });
    epoch = at("2026-10-30T10:20:00");
    await mapNowcasts(sites, [], "2026-10-30T16:10");
    expect(walls).toEqual(["2026-10-30T16:00"]);
    vi.setSystemTime(at("2026-10-30T11:30:00"));
    await mapNowcasts(sites, [], "2026-10-30T16:30");
    expect(background).toHaveLength(0);
    // From 16:31 the map shows 17:00: with no list saved for it, even the first answer is made for 17:00.
    objects.delete(`nowcast/2026-10-30T17-m${TAG}.json`);
    vi.setSystemTime(at("2026-10-30T11:31:00"));
    const first = await mapNowcasts(sites, [], "2026-10-30T16:31");
    expect(first.map((item) => item.hour?.time)).toEqual(["2026-10-30T17:00", "2026-10-30T17:00"]);
    expect(walls).toEqual(["2026-10-30T16:00", "2026-10-30T17:00"]);
    expect(made).toEqual([["a", "b"], ["a", "b"]]);
    vi.setSystemTime(at("2026-10-30T11:50:00"));
    const late = await mapNowcasts(sites, [], "2026-10-30T16:50");
    expect(late.map((item) => item.hour?.time)).toEqual(["2026-10-30T17:00", "2026-10-30T17:00"]);
    expect(made).toHaveLength(2);
  });

  it("past half past, serves the next hour's list the warm-up saved from the same loads, with no build", async () => {
    // 15:50 in the Maldives: the warm-up builds the 16:00 list, and 17:00's with it.
    vi.useFakeTimers({ now: at("2026-11-01T10:50:00") });
    epoch = at("2026-11-01T10:20:00");
    await buildMapNowcasts(sites, [], "2026-11-01T16:00");
    vi.setSystemTime(at("2026-11-01T11:31:00"));
    const late = await mapNowcasts(sites, [], "2026-11-01T16:31");
    expect(late.map((item) => item.hour?.time)).toEqual(["2026-11-01T17:00", "2026-11-01T17:00"]);
    expect(made).toEqual([["a", "b"]]);
    expect(background).toHaveLength(0);
    // A report since then still makes its site again, for 17:00.
    setStamp("b", "s1");
    vi.setSystemTime(at("2026-11-01T11:33:00"));
    await mapNowcasts(sites, [], "2026-11-01T16:33");
    await Promise.all(background);
    expect(made).toEqual([["a", "b"], ["b"]]);
    expect(walls.at(-1)).toBe("2026-11-01T17:00");
  });

  it("puts a site made again for a report, or a new pin, into the next hour's saved list too", async () => {
    vi.useFakeTimers({ now: at("2026-11-01T10:50:00") });
    epoch = at("2026-11-01T10:20:00");
    await buildMapNowcasts(sites, [], "2026-11-01T16:00");
    setStamp("b", "s1");
    const withPin = [...sites, { id: "pin" } as Site];
    vi.setSystemTime(at("2026-11-01T11:10:00"));
    await mapNowcasts(withPin, [], "2026-11-01T16:10");
    await Promise.all(background);
    expect(made).toEqual([["a", "b"], ["b", "pin"]]);
    background.length = 0;
    vi.setSystemTime(at("2026-11-01T11:31:00"));
    const late = await mapNowcasts(withPin, [], "2026-11-01T16:31");
    expect(late.map((item) => `${item.siteId} ${item.hour?.time}`)).toEqual(["a 2026-11-01T17:00", "b 2026-11-01T17:00", "pin 2026-11-01T17:00"]);
    expect(made).toHaveLength(2);
    expect(background).toHaveLength(0);
  });

  it("checks a list saved two hours ahead at once, not 5 minutes into its hour, when it cannot tell it is current", async () => {
    vi.useFakeTimers({ now: at("2026-11-01T09:50:00") });
    await buildMapNowcasts(sites, [], "2026-11-01T15:00");
    // 16:00's own warm-up did not run: the list for it is 70 minutes old when its hour starts.
    vi.setSystemTime(at("2026-11-01T11:00:00"));
    await mapNowcasts(sites, [], "2026-11-01T16:00");
    expect(background).toHaveLength(1);
  });

  it("does not hold up the check of a list a visitor's build made at :48, which the warm-up at :50 made again", async () => {
    vi.useFakeTimers({ now: at("2026-11-03T10:48:00") });
    await mapNowcasts(sites, [], "2026-11-03T15:48");
    vi.setSystemTime(at("2026-11-03T11:00:00"));
    await mapNowcasts(sites, [], "2026-11-03T16:00");
    expect(background).toHaveLength(1);
  });

  it("does not serve a list whose sites show another hour, whatever key it is under", async () => {
    epoch = Date.now() - 60 * 60 * 1000;
    const entry = { stamp: "s0", hour: "2026-10-30T15:00", builtAt: Date.now(), seriesAsOf: Date.now() };
    objects.set(KEY, JSON.stringify({ computedAt: Date.now(), dataKey: "d1", entries: [entry, entry], nowcasts: [{ siteId: "a" }, { siteId: "b" }] }));
    expect((await mapNowcasts(sites, [], WALL)).map((item) => item.hour?.time)).toEqual(["2026-10-30T16:00", "2026-10-30T16:00"]);
  });

  it("in a new isolate, learns the newest run before remaking a list it cannot yet judge", async () => {
    vi.useFakeTimers({ now: at("2026-10-30T11:00:00") });
    // The list was made at 11:00 from series fetched after the 10:20 run; this isolate has not learnt that run.
    await mapNowcasts(sites, [], WALL);
    learnable = at("2026-10-30T10:20:00");
    vi.setSystemTime(at("2026-10-30T11:06:00"));
    await mapNowcasts(sites, [], WALL);
    await Promise.all(background);
    expect(made).toHaveLength(1);
    // Once learnt, the list is current: nothing is checked again.
    background.length = 0;
    vi.setSystemTime(at("2026-10-30T11:20:00"));
    await mapNowcasts(sites, [], WALL);
    expect(background).toHaveLength(0);
    expect(made).toHaveLength(1);
  });

  it("starts one rebuild for a burst of loads that find a list in R2 that is not current", async () => {
    vi.useFakeTimers({ now: at("2026-11-01T11:00:00") });
    await mapNowcasts(sites, [], "2026-11-01T16:00");
    vi.setSystemTime(at("2026-11-01T11:30:00"));
    await Promise.all([1, 2, 3].map(() => mapNowcasts(sites, [], "2026-11-01T16:30")));
    await Promise.all(background);
    expect(made).toHaveLength(2);
  });

  it("always computes on Node", async () => {
    onWorker = false;
    await mapNowcasts(sites, [], WALL);
    await mapNowcasts(sites, [], WALL);
    expect(nowcastSites).toHaveBeenCalledTimes(2);
    expect(objects.size).toBe(0);
  });
});

describe("mapWeek", () => {
  const codes = (weeks: readonly WeekSite[]) => weeks.map((week) => `${week.siteId}:${week.codes}`);

  it("serves the weeks the map's build saved on the way, with no build of its own", async () => {
    await buildMapNowcasts(sites, [], WALL);
    expect(codes(await mapWeek(sites, [], WALL))).toEqual(["a:s0", "b:s0"]);
    expect(made).toHaveLength(1);
  });

  it("builds and saves every site's week when there is none", async () => {
    expect(codes(await mapWeek(sites, [], WALL))).toEqual(["a:s0", "b:s0"]);
    await mapWeek(sites, [], WALL);
    expect(made).toEqual([["a", "b"]]);
    expect(objects.has(WEEK_KEY)).toBe(true);
  });

  it("puts only a changed site's new week over the saved ones", async () => {
    vi.useFakeTimers({ now: at("2026-10-30T11:00:00") });
    epoch = at("2026-10-30T10:50:00");
    await mapNowcasts(sites, [], WALL);
    vi.setSystemTime(at("2026-10-30T11:10:00"));
    setStamp("b", "s1");
    await mapNowcasts(sites, [], WALL);
    await Promise.all(background);
    expect(made).toEqual([["a", "b"], ["b"]]);
    expect(codes(await mapWeek(sites, [], WALL))).toEqual(["a:s0", "b:s1"]);
  });

  it("adds a pin just made, and leaves out one taken down", async () => {
    vi.useFakeTimers({ now: at("2026-10-30T11:00:00") });
    epoch = at("2026-10-30T10:50:00");
    await mapNowcasts(sites, [], WALL);
    const withPin = [...sites, { id: "pin" } as Site];
    await mapNowcasts(withPin, [], WALL);
    expect(codes(await mapWeek(withPin, [], WALL))).toEqual(["a:s0", "b:s0", "pin:s0"]);
    expect(codes(await mapWeek(sites, [], WALL))).toEqual(["a:s0", "b:s0"]);
  });

  it("does not mix a site's week into another deploy's", async () => {
    vi.useFakeTimers({ now: at("2026-10-30T11:00:00") });
    epoch = at("2026-10-30T10:50:00");
    await mapNowcasts(sites, [], WALL);
    const other = JSON.stringify({ dataKey: "d0", sites: [{ siteId: "a", codes: "old" }, { siteId: "b", codes: "old" }] });
    objects.set(WEEK_KEY, other);
    vi.setSystemTime(at("2026-10-30T11:10:00"));
    setStamp("b", "s1");
    await mapNowcasts(sites, [], WALL);
    await Promise.all(background);
    expect(objects.get(WEEK_KEY)).toBe(other);
  });

  it("computes the week on Node, where nothing is saved", async () => {
    onWorker = false;
    expect(codes(await mapWeek(sites, [], WALL))).toEqual(["a:s0", "b:s0"]);
    expect(objects.size).toBe(0);
  });
});
