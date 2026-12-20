import { ringLevelFromSeries, ringSamples, type AtollRing } from "../lib/atoll-ring";
import { balancedSources, CHANNEL_WEIGHT_KM, channelSource, channelWeights, gapSources, LAGOON_BANDS, lagoonDepthFactor, lagoonSink, lagoonVelocity, mainAxisDeg, openRimSources, rimLessGaps, rimSources, type LagoonSink, type LagoonSource } from "../lib/lagoon-flow";
import { readOpenings } from "../lib/openings";
import { readIslands } from "../lib/islands";
import { seawardPoint } from "../lib/marine";
import { seawardKmFor } from "../lib/seaward-floor";
import { rimForAtoll, rimWayId, type RimRing } from "../lib/rim";
import { crossesRim } from "../lib/site-type";
import { bearingOnOwnAtoll, outlineAtolls } from "../lib/load-site";
import { readCatalog } from "../lib/store";
import type { MarineHour, Site } from "../lib/types";
import { limited, longTidedSeries } from "./long-series";

/**
 * Checks and calibrates the lagoon flow (HYDRODYNAMICS_PLAN §4.10) on about 99 days of ocean data.
 *
 *   npm run lagoon-calibrate
 *
 * For each atoll: the porous rim from its ring points and the channel openings, then the lagoon current at every
 * lagoon site, hour by hour. For the openings before model 46 (each channel pin group CHANNEL_WEIGHT_KM on top of the
 * rim) and the app's own since (the reef gaps by width, taken off the rim beside them: gapSources, rimLessGaps) it prints:
 * 1. turns per day along each site's main axis (the tide should turn it);
 * 2. whether sites across one lagoon point different ways at once, and whether thilas near the rim run away from
 *    it on the flood;
 * 3. whether the 99-day mean flow crosses the lagoon with the season's drift (eastward in the SW monsoon);
 * 4. the spread of the flow index, to set LAGOON_BANDS, and the thilas near channels;
 * 5. for the app's openings, the bands that give each band the share of hours the old openings gave at LAGOON_BANDS
 *    (the bands the owner checked on the old openings, carried over to the new ones).
 * Reads and fills the same long-series cache as strength-calibrate.
 */
/** The openings compared: before model 46, and the app's own. */
const MODES = ["pins", "gaps"] as const;
/** LAGOON_TAU=Infinity switches the head across the atoll off for the openings, to see what drives the flow. */
const TAU = process.env.LAGOON_TAU ? Number(process.env.LAGOON_TAU) : undefined;
const KM_PER_DEG_LAT = 110.57;
const KM_PER_DEG_LON = 111.32;

type Atoll = {
  id: string;
  ring: AtollRing;
  /** The atoll's outline, so its rim openings lose the stretches islands close (openRimSources), as in the app. */
  rim: RimRing;
  /** The outline's reef gaps (data/openings.json), for the app's openings. */
  wayId: string;
  sinks: Map<string, LagoonSink>;
  lagoon: Site[];
  channels: { site: Site; bearing: number; hours: MarineHour[] }[];
};

const quantile = (values: number[], q: number) => {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  return sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] : Number.NaN;
};
const pct = (value: number) => (Number.isFinite(value) ? `${Math.round(100 * value)} %` : "n/a");
const km = (a: { lat: number; lon: number }, b: { lat: number; lon: number }) =>
  Math.hypot((a.lat - b.lat) * KM_PER_DEG_LAT, (a.lon - b.lon) * KM_PER_DEG_LON * Math.cos((a.lat * Math.PI) / 180));

async function loadAtolls(): Promise<Atoll[]> {
  const catalog = readCatalog();
  const atolls: Atoll[] = [];
  // One entry per outline: atolls sharing one (Ari, Huvadhoo) are one lagoon, counted once.
  const seen = new Set<string>();
  // Flow-only outlines have no sites to calibrate against.
  for (const atoll of catalog.atolls.filter((item) => !item.flowOnly)) {
    const rim = rimForAtoll(atoll);
    if (!rim) continue;
    const outline = rimWayId(atoll) || atoll.id;
    if (seen.has(outline)) continue;
    seen.add(outline);
    const owners = new Map(outlineAtolls(atoll).map((owner) => [owner.id, owner]));
    const lagoon = catalog.sites.filter((site) => owners.has(site.atollId) && site.siteType === "lagoon");
    if (lagoon.length === 0) continue;
    const samples = ringSamples(rim);
    const series = await limited(samples.map((sample) => () => longTidedSeries(sample.seaward.lat, sample.seaward.lon)));
    const usable = series.filter((hours): hours is MarineHour[] => hours != null);
    if (usable.length < 9) continue;
    const ring: AtollRing = { samples, series, level: ringLevelFromSeries(usable) };
    // Every channel round the outline, those of an atoll sharing it included, each from its own atoll (as lagoonSources).
    const across = catalog.sites.filter((site) => owners.has(site.atollId) && crossesRim(site, catalog.sites));
    const channels = (
      await limited(
        across.map((site) => async () => {
          const { deg } = bearingOnOwnAtoll(site, catalog.sites, owners, atoll);
          const point = seawardPoint(site.lat, site.lon, deg, seawardKmFor(site.id));
          const hours = await longTidedSeries(point.lat, point.lon);
          return hours ? { site, bearing: deg, hours } : null;
        }),
      )
    ).filter((item): item is Atoll["channels"][number] => item != null);
    const sinks = new Map(lagoon.map((site) => [site.id, lagoonSink(site, rim)]));
    atolls.push({ id: atoll.id, ring, rim, wayId: rimWayId(atoll), sinks, lagoon, channels });
  }
  return atolls;
}

/** Hours where the ring level rises fastest: the top quarter of its rising slopes. */
function floodHours(ring: AtollRing): Set<string> {
  const level = ring.level;
  // Each slope is the change into its hour, as the forecast takes it since model 21 (it matches the tide gauges' timing).
  const slopes = level.slice(1).map((item, index) => ({ time: item.time, slope: item.levelM - level[index].levelM }));
  const rising = slopes.filter((item) => item.slope > 0);
  const cut = quantile(rising.map((item) => item.slope), 0.75);
  return new Set(rising.filter((item) => item.slope >= cut).map((item) => item.time));
}

async function main(): Promise<void> {
  const atolls = await loadAtolls();
  const islands = readIslands().map((island) => island.ring);
  const sites = atolls.reduce((sum, atoll) => sum + atoll.lagoon.length, 0);
  console.log(`${atolls.length} atolls, ${sites} lagoon sites, ${atolls.reduce((s, a) => s + a.channels.length, 0)} channels.\n`);
  const oldShares: number[] = [];
  const openings = readOpenings();
  for (const mode of MODES) {
    const turns: number[] = [];
    const coherence: number[] = [];
    let awayHits = 0;
    let awayTotal = 0;
    let eastward = 0;
    let atollCount = 0;
    const hourly: number[] = [];
    const peaks: number[] = [];
    const nearChannel: string[] = [];
    for (const atoll of atolls) {
      const porous = openRimSources(rimSources(atoll.ring, TAU), atoll.rim, islands);
      let sources: LagoonSource[];
      if (mode === "pins") {
        // Before model 46: pins in one channel share CHANNEL_WEIGHT_KM, on top of the whole rim.
        const channelKm = channelWeights(atoll.channels.map((item) => item.site));
        sources = balancedSources([
          ...porous,
          ...atoll.channels.map((item, index) =>
            channelSource(item.site, item.hours, item.bearing, atoll.ring.level, channelKm[index], TAU),
          ),
        ]);
      } else {
        // As lagoonSources builds them (lib/load-site.ts).
        const pinned = atoll.channels.map((item) => ({
          source: channelSource(item.site, item.hours, item.bearing, atoll.ring.level, undefined, TAU),
          widthM: item.site.atlasWidthConfidence === "checked" ? item.site.atlasWidthM : item.site.gapWidthM,
        }));
        const gaps = gapSources(openings.filter((opening) => opening.wayId === atoll.wayId), atoll.rim, atoll.ring, pinned, TAU);
        sources = balancedSources([...rimLessGaps(porous, gaps), ...gaps]);
      }
      const times = atoll.ring.level.map((item) => item.time);
      const flood = floodHours(atoll.ring);
      const rimPoints = atoll.ring.samples.map((sample) => sample.on);
      const vectors = new Map<string, Map<string, { east: number; north: number }>>();
      let meanEast = 0;
      let meanCount = 0;
      for (const site of atoll.lagoon) {
        const byTime = new Map<string, { east: number; north: number }>();
        for (const time of times) {
          const u = lagoonVelocity(site, sources, time, atoll.sinks.get(site.id));
          if (u) byTime.set(time, u);
        }
        vectors.set(site.id, byTime);
        const list = [...byTime.values()];
        if (list.length < 48) continue;
        const axis = (mainAxisDeg(list) * Math.PI) / 180;
        const along = list.map((u) => u.east * Math.sin(axis) + u.north * Math.cos(axis));
        turns.push((along.slice(1).filter((v, i) => Math.sign(v) !== Math.sign(along[i])).length * 24) / along.length);
        // The forecast bands the flow after the floor's factor (lagoonDepthFactor), so the bands are fitted to it too.
        const floor = lagoonDepthFactor(site.gridFloorDepthM);
        for (const v of along) hourly.push(Math.abs(v) * floor);
        const days = new Map<string, number>();
        [...byTime.keys()].forEach((time, index) => {
          const day = time.slice(0, 10);
          days.set(day, Math.max(days.get(day) ?? 0, Math.abs(along[index]) * floor));
        });
        peaks.push(...days.values());
        for (const u of list) {
          meanEast += u.east;
          meanCount += 1;
        }
        // Thilas near the rim on the flood: away from their nearest rim point means a positive dot product.
        const nearest = rimPoints.reduce((best, point) => (km(site, point) < km(site, best) ? point : best), rimPoints[0]);
        if (km(site, nearest) <= 3) {
          const awayEast = (site.lon - nearest.lon) * KM_PER_DEG_LON * Math.cos((site.lat * Math.PI) / 180);
          const awayNorth = (site.lat - nearest.lat) * KM_PER_DEG_LAT;
          for (const time of flood) {
            const u = byTime.get(time);
            if (!u) continue;
            awayTotal += 1;
            if (u.east * awayEast + u.north * awayNorth > 0) awayHits += 1;
          }
        }
        if (mode === "gaps") {
          const channel = atoll.channels.reduce<{ name: string; d: number } | null>((best, item) => {
            const d = km(site, item.site);
            return d < 2 && (!best || d < best.d) ? { name: item.site.name, d } : best;
          }, null);
          if (channel) nearChannel.push(`${site.name} (${channel.name} ${channel.d.toFixed(1)} km): peak p50 ${quantile([...days.values()], 0.5).toFixed(3)}`);
        }
      }
      if (meanCount > 0) {
        atollCount += 1;
        if (meanEast > 0) eastward += 1;
      }
      if (atoll.lagoon.length >= 3) {
        for (const time of times) {
          let east = 0;
          let north = 0;
          let n = 0;
          for (const site of atoll.lagoon) {
            const u = vectors.get(site.id)?.get(time);
            if (!u) continue;
            const length = Math.hypot(u.east, u.north);
            if (length === 0) continue;
            east += u.east / length;
            north += u.north / length;
            n += 1;
          }
          if (n >= 3) coherence.push(Math.hypot(east, north) / n);
        }
      }
    }
    console.log(mode === "pins" ? `Openings before model 46 (pin groups ${CHANNEL_WEIGHT_KM} km on the rim)` : "Openings since model 46 (reef gaps off the rim)");
    console.log(`  1. turns per day along the main axis: median ${quantile(turns, 0.5).toFixed(1)}, p25 ${quantile(turns, 0.25).toFixed(1)} (gate: median ≥ 2)`);
    console.log(`  2. sites across a lagoon pointing the same way (1 = all one way): median ${quantile(coherence, 0.5).toFixed(2)}`);
    console.log(`     thilas within 3 km of the rim running away from it at mid-flood: ${pct(awayHits / awayTotal)} of ${awayTotal} site-hours`);
    console.log(`  3. atolls whose 99-day mean lagoon flow heads east (SW monsoon): ${eastward} of ${atollCount}`);
    console.log(`  4. flow index |v|: hourly p25 ${quantile(hourly, 0.25).toFixed(3)}, p50 ${quantile(hourly, 0.5).toFixed(3)}, p90 ${quantile(hourly, 0.9).toFixed(3)}`);
    console.log(`     daily peak p50 ${quantile(peaks, 0.5).toFixed(3)}, p90 ${quantile(peaks, 0.9).toFixed(3)}, p97 ${quantile(peaks, 0.97).toFixed(3)}, p99 ${quantile(peaks, 0.99).toFixed(3)}`);
    const band = (v: number) => (v < LAGOON_BANDS.slack ? 0 : v < LAGOON_BANDS.mild ? 1 : v < LAGOON_BANDS.strong ? 2 : 3);
    const fractions = [0, 1, 2, 3].map((b) => hourly.filter((v) => band(v) === b).length / hourly.length);
    const shares = fractions.map(pct);
    const veryDays = pct(peaks.filter((v) => v >= LAGOON_BANDS.strong).length / peaks.length);
    console.log(`     bands ${LAGOON_BANDS.slack}/${LAGOON_BANDS.mild}/${LAGOON_BANDS.strong}: hours slack ${shares[0]}, mild ${shares[1]}, strong ${shares[2]}, very ${shares[3]}; days peaking very strong ${veryDays}`);
    for (const line of nearChannel.slice(0, 8)) console.log(`     near a channel: ${line}`);
    if (mode === "pins") oldShares.push(...fractions);
    else {
      // Each band's edge where the new openings' hours leave it the old openings' share at LAGOON_BANDS.
      const edge = (below: number) => quantile(hourly, oldShares.slice(0, below).reduce((sum, value) => sum + value, 0));
      console.log(`  5. bands giving the old shares: ${edge(1).toFixed(3)} / ${edge(2).toFixed(3)} / ${edge(3).toFixed(3)} (now ${LAGOON_BANDS.slack}/${LAGOON_BANDS.mild}/${LAGOON_BANDS.strong})`);
    }
    console.log("");
  }
}

void main();
