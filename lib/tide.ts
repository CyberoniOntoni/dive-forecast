/**
 * Harmonic tide: the sea level's tidal part from tidal constants (amplitude and phase per constituent), evaluated at
 * any time. The constants are fitted to the Maldives tide gauges (scripts/tide-fit.ts writes data/tide-constants.json)
 * and carried across the chain with the shape of the ocean model's own tide (tideConstantsAt), so the tide needs no
 * feed: it is the same for every pin and model run, covers every hour of any date, and cannot drift with a feed's
 * clock. FORECAST_MODEL.md § The data.
 *
 * The astronomy is the usual one (Doodson numbers on the mean longitudes of the moon, sun, lunar perigee, lunar node
 * and solar perigee), with Schureman's nodal factors f and u for the 18.6-year cycle of the lunar node. The phases are
 * Greenwich phase lags against that astronomy, so a fit and a prediction must both use this file.
 */

/** One tidal constituent: Doodson numbers on [τ, s, h, p, N′, p₁] (N′ = −N) and a phase offset in degrees. */
type ConstituentDef = {
  name: string;
  doodson: readonly [number, number, number, number, number, number];
  offsetDeg: number;
  nodal: NodalKind;
};

type NodalKind =
  | "none"
  | "M2"
  | "K2"
  | "K1"
  | "O1"
  | "J1"
  | "OO1"
  | "Mm"
  | "Mf"
  | "M1"
  | "L2"
  | "MSf"
  | "M4"
  | "M3"
  | "MK3"
  | "M6";

/**
 * The constituents the gauges are fitted with. The short-period ones (diurnal and faster) make the tide the forecast
 * uses; the long-period ones (Sa to MSf) are fitted only so the seasons and fortnightly swings in the gauges do not
 * leak into the others, and are left out of the tide (the model removes a 25-hour mean anyway).
 */
const DEFS: readonly ConstituentDef[] = [
  { name: "Sa", doodson: [0, 0, 1, 0, 0, 0], offsetDeg: 0, nodal: "none" },
  { name: "Ssa", doodson: [0, 0, 2, 0, 0, 0], offsetDeg: 0, nodal: "none" },
  { name: "Mm", doodson: [0, 1, 0, -1, 0, 0], offsetDeg: 0, nodal: "Mm" },
  { name: "MSf", doodson: [0, 2, -2, 0, 0, 0], offsetDeg: 0, nodal: "MSf" },
  { name: "Mf", doodson: [0, 2, 0, 0, 0, 0], offsetDeg: 0, nodal: "Mf" },
  { name: "Q1", doodson: [1, -2, 0, 1, 0, 0], offsetDeg: -90, nodal: "O1" },
  { name: "rho1", doodson: [1, -2, 2, -1, 0, 0], offsetDeg: -90, nodal: "O1" },
  { name: "O1", doodson: [1, -1, 0, 0, 0, 0], offsetDeg: -90, nodal: "O1" },
  { name: "M1", doodson: [1, 0, 0, 0, 0, 0], offsetDeg: 90, nodal: "M1" },
  { name: "P1", doodson: [1, 1, -2, 0, 0, 0], offsetDeg: -90, nodal: "none" },
  { name: "S1", doodson: [1, 1, -1, 0, 0, 0], offsetDeg: 180, nodal: "none" },
  { name: "K1", doodson: [1, 1, 0, 0, 0, 0], offsetDeg: 90, nodal: "K1" },
  { name: "J1", doodson: [1, 2, 0, -1, 0, 0], offsetDeg: 90, nodal: "J1" },
  { name: "OO1", doodson: [1, 3, 0, 0, 0, 0], offsetDeg: 90, nodal: "OO1" },
  { name: "2N2", doodson: [2, -2, 0, 2, 0, 0], offsetDeg: 0, nodal: "M2" },
  { name: "mu2", doodson: [2, -2, 2, 0, 0, 0], offsetDeg: 0, nodal: "M2" },
  { name: "N2", doodson: [2, -1, 0, 1, 0, 0], offsetDeg: 0, nodal: "M2" },
  { name: "nu2", doodson: [2, -1, 2, -1, 0, 0], offsetDeg: 0, nodal: "M2" },
  { name: "M2", doodson: [2, 0, 0, 0, 0, 0], offsetDeg: 0, nodal: "M2" },
  { name: "lambda2", doodson: [2, 1, -2, 1, 0, 0], offsetDeg: 180, nodal: "M2" },
  { name: "L2", doodson: [2, 1, 0, -1, 0, 0], offsetDeg: 180, nodal: "L2" },
  { name: "T2", doodson: [2, 2, -3, 0, 0, 1], offsetDeg: 0, nodal: "none" },
  { name: "S2", doodson: [2, 2, -2, 0, 0, 0], offsetDeg: 0, nodal: "none" },
  { name: "K2", doodson: [2, 2, 0, 0, 0, 0], offsetDeg: 0, nodal: "K2" },
  { name: "M3", doodson: [3, 0, 0, 0, 0, 0], offsetDeg: 180, nodal: "M3" },
  { name: "MK3", doodson: [3, 1, 0, 0, 0, 0], offsetDeg: 90, nodal: "MK3" },
  { name: "MN4", doodson: [4, -1, 0, 1, 0, 0], offsetDeg: 0, nodal: "M4" },
  { name: "M4", doodson: [4, 0, 0, 0, 0, 0], offsetDeg: 0, nodal: "M4" },
  { name: "MS4", doodson: [4, 2, -2, 0, 0, 0], offsetDeg: 0, nodal: "M2" },
  { name: "S4", doodson: [4, 4, -4, 0, 0, 0], offsetDeg: 0, nodal: "none" },
  { name: "M6", doodson: [6, 0, 0, 0, 0, 0], offsetDeg: 0, nodal: "M6" },
];

const BY_NAME = new Map(DEFS.map((def) => [def.name, def]));

/** Every constituent the fit takes, in a fixed order. */
export const FIT_CONSTITUENTS: readonly string[] = DEFS.map((def) => def.name);

/** Long-period constituents: fitted, never part of the forecast's tide. */
export const LONG_PERIOD: ReadonlySet<string> = new Set(["Sa", "Ssa", "Mm", "MSf", "Mf"]);

const DEG = Math.PI / 180;
const HOUR_MS = 60 * 60 * 1000;
/** The longest stretch tideResiduals takes one set of nodal factors for: 10 days. */
const NODAL_SPAN_MS = 10 * 24 * HOUR_MS;
/** J2000.0, 2000-01-01 12:00 UT: the epoch of the mean longitudes below. The mean sun's hour angle is 0 there. */
const J2000_MS = Date.UTC(2000, 0, 1, 12);

/** Mean longitudes in degrees at a UTC instant: τ (lunar time), s, h, p, N′ (= −N), p₁; and N itself for f and u. */
export function astronomy(utcMs: number): {
  args: [number, number, number, number, number, number];
  nodeDeg: number;
  perigeeDeg: number;
} {
  const hours = (utcMs - J2000_MS) / HOUR_MS;
  const T = hours / (24 * 36525);
  const s = 218.3164477 + 481267.88123421 * T;
  const h = 280.4664567 + 36000.7698278 * T;
  const p = 83.3532465 + 4069.0137287 * T;
  const N = 125.0445479 - 1934.1362891 * T;
  const p1 = 282.9373481 + 1.7195366 * T;
  // Mean lunar time: the mean sun's hour angle (15° an hour from J2000's noon) plus h − s.
  const tau = 15 * hours + h - s;
  return { args: [tau, s, h, p, -N, p1], nodeDeg: N, perigeeDeg: p };
}

/** Speed of a constituent, degrees per hour, from its Doodson numbers. */
export function constituentSpeed(name: string): number {
  const def = BY_NAME.get(name);
  if (!def) throw new Error(`unknown constituent ${name}`);
  const a = astronomy(J2000_MS).args;
  const b = astronomy(J2000_MS + HOUR_MS).args;
  return equilibriumArgument(def, b) - equilibriumArgument(def, a);
}

/**
 * Nodal amplitude factor f and phase correction u (degrees) for the lunar node's longitude N and the lunar perigee's
 * p (degrees). M1 and L2 are each a group of lines that beat with the perigee's 8.85-year cycle as well as the node's,
 * so theirs take p too (Pugh, Tides, Surges and Mean Sea-Level, 1987, table 4.3): M1's f is about 2 here, which its
 * fitted amplitude takes up.
 */
function nodal(kind: NodalKind, nodeDeg: number, perigeeDeg: number): { f: number; u: number } {
  const n = nodeDeg * DEG;
  const p = perigeeDeg * DEG;
  const c1 = Math.cos(n);
  const c2 = Math.cos(2 * n);
  const c3 = Math.cos(3 * n);
  const s1 = Math.sin(n);
  const s2 = Math.sin(2 * n);
  const s3 = Math.sin(3 * n);
  const m2 = { f: 1.0004 - 0.0373 * c1 + 0.0002 * c2, u: -2.14 * s1 };
  const k1 = { f: 1.006 + 0.115 * c1 - 0.0088 * c2 + 0.0006 * c3, u: -8.86 * s1 + 0.68 * s2 - 0.07 * s3 };
  switch (kind) {
    case "none":
      return { f: 1, u: 0 };
    case "M2":
      return m2;
    case "K2":
      return { f: 1.0241 + 0.2863 * c1 + 0.0083 * c2 - 0.0015 * c3, u: -17.74 * s1 + 0.68 * s2 - 0.04 * s3 };
    case "K1":
      return k1;
    case "O1":
      return { f: 1.0089 + 0.1871 * c1 - 0.0147 * c2 + 0.0014 * c3, u: 10.8 * s1 - 1.34 * s2 + 0.19 * s3 };
    case "J1":
      return { f: 1.0129 + 0.1676 * c1 - 0.017 * c2 + 0.0016 * c3, u: -12.94 * s1 + 1.34 * s2 - 0.19 * s3 };
    case "OO1":
      return { f: 1.1027 + 0.6504 * c1 + 0.0317 * c2 - 0.0014 * c3, u: -36.68 * s1 + 4.02 * s2 - 0.57 * s3 };
    case "Mm":
      return { f: 1.0 - 0.1300 * c1 + 0.0013 * c2, u: 0 };
    case "Mf":
      return { f: 1.0429 + 0.4135 * c1 - 0.004 * c2, u: -23.74 * s1 + 2.68 * s2 - 0.38 * s3 };
    case "M4":
      return { f: m2.f * m2.f, u: 2 * m2.u };
    case "M3":
      return { f: Math.pow(m2.f, 1.5), u: 1.5 * m2.u };
    case "MK3":
      return { f: m2.f * k1.f, u: m2.u + k1.u };
    case "M6":
      return { f: m2.f ** 3, u: 3 * m2.u };
    case "MSf":
      // S2 less M2: M2's f, and its u the other way.
      return { f: m2.f, u: -m2.u };
    case "M1":
      return polar(2 * Math.cos(p) + 0.4 * Math.cos(p - n), Math.sin(p) + 0.2 * Math.sin(p - n));
    case "L2":
      return polar(
        1 - 0.2505 * Math.cos(2 * p) - 0.1102 * Math.cos(2 * p - n) - 0.0156 * Math.cos(2 * p - 2 * n) - 0.037 * c1,
        -0.2505 * Math.sin(2 * p) - 0.1102 * Math.sin(2 * p - n) - 0.0156 * Math.sin(2 * p - 2 * n) - 0.037 * s1,
      );
  }
}

/** f and u (degrees) from f cos u and f sin u. */
function polar(cosine: number, sine: number): { f: number; u: number } {
  return { f: Math.hypot(cosine, sine), u: Math.atan2(sine, cosine) / DEG };
}

/** V, the constituent's equilibrium argument in degrees, from the mean longitudes. */
function equilibriumArgument(def: ConstituentDef, args: readonly number[]): number {
  return def.doodson.reduce((sum, n, index) => sum + n * args[index], def.offsetDeg);
}

/** f and V + u (degrees) of each named constituent at one instant. */
export function constituentTerms(names: readonly string[], utcMs: number): { f: number; phaseDeg: number }[] {
  const { args, nodeDeg, perigeeDeg } = astronomy(utcMs);
  return names.map((name) => {
    const def = BY_NAME.get(name);
    if (!def) throw new Error(`unknown constituent ${name}`);
    const { f, u } = nodal(def.nodal, nodeDeg, perigeeDeg);
    return { f, phaseDeg: equilibriumArgument(def, args) + u };
  });
}

/** Tidal constants at one place: amplitude in metres and Greenwich phase lag in degrees, per constituent. */
export type TideConstants = { names: readonly string[]; amplitudeM: readonly number[]; phaseDeg: readonly number[] };

/** The tidal level (metres about the mean) at each UTC instant: Σ f·A·cos(V + u − g). */
export function predictTide(constants: TideConstants, utcMs: readonly number[]): number[] {
  return utcMs.map((ms) => {
    const terms = constituentTerms(constants.names, ms);
    let level = 0;
    terms.forEach((term, index) => {
      level += term.f * constants.amplitudeM[index] * Math.cos((term.phaseDeg - constants.phaseDeg[index]) * DEG);
    });
    return level;
  });
}

export type TideFit = TideConstants & { meanM: number; samples: number; rmsM: number };

/**
 * Least-squares harmonic fit of hourly levels (UTC instants, metres) to the named constituents, with nodal factors
 * evaluated at every sample so a fit across years stays exact. Levels further than `clipSigma` standard deviations
 * from a first fit are dropped and the fit is made again (spikes and datum slips in fast-delivery gauge data).
 */
export function fitTide(
  utcMs: readonly number[],
  levels: readonly number[],
  names: readonly string[] = FIT_CONSTITUENTS,
  clipSigma = 5,
): TideFit {
  const first = solve(utcMs, levels, names, null);
  const residual = levelsLess(first, utcMs, levels);
  const sigma = Math.sqrt(residual.reduce((sum, value) => sum + value * value, 0) / residual.length);
  const keep = residual.map((value) => Math.abs(value) <= clipSigma * sigma);
  const fit = solve(utcMs, levels, names, keep);
  const after = levelsLess(fit, utcMs, levels).filter((_, index) => keep[index]);
  return { ...fit, rmsM: Math.sqrt(after.reduce((sum, value) => sum + value * value, 0) / after.length) };
}

function levelsLess(fit: TideConstants & { meanM: number }, utcMs: readonly number[], levels: readonly number[]): number[] {
  const predicted = predictTide(fit, utcMs);
  return levels.map((level, index) => level - fit.meanM - predicted[index]);
}

function solve(
  utcMs: readonly number[],
  levels: readonly number[],
  names: readonly string[],
  keep: readonly boolean[] | null,
): TideConstants & { meanM: number; samples: number } {
  const size = 1 + 2 * names.length;
  const ata = Array.from({ length: size }, () => new Float64Array(size));
  const atb = new Float64Array(size);
  const row = new Float64Array(size);
  let samples = 0;
  utcMs.forEach((ms, index) => {
    if (keep && !keep[index]) return;
    const terms = constituentTerms(names, ms);
    row[0] = 1;
    terms.forEach((term, k) => {
      row[1 + 2 * k] = term.f * Math.cos(term.phaseDeg * DEG);
      row[2 + 2 * k] = term.f * Math.sin(term.phaseDeg * DEG);
    });
    const y = levels[index];
    for (let i = 0; i < size; i += 1) {
      atb[i] += row[i] * y;
      const ri = row[i];
      const line = ata[i];
      for (let j = i; j < size; j += 1) line[j] += ri * row[j];
    }
    samples += 1;
  });
  for (let i = 0; i < size; i += 1) for (let j = 0; j < i; j += 1) ata[i][j] = ata[j][i];
  const x = choleskySolve(ata, atb);
  // a·cos(V+u) + b·sin(V+u) = A·cos(V + u − g) with A = √(a² + b²), g = atan2(b, a).
  const amplitudeM = names.map((_, k) => Math.hypot(x[1 + 2 * k], x[2 + 2 * k]));
  const phaseDeg = names.map((_, k) => (((Math.atan2(x[2 + 2 * k], x[1 + 2 * k]) / DEG) % 360) + 360) % 360);
  return { names, amplitudeM, phaseDeg, meanM: x[0], samples };
}

function choleskySolve(a: Float64Array[], b: Float64Array): Float64Array {
  const n = b.length;
  const l = Array.from({ length: n }, () => new Float64Array(n));
  for (let i = 0; i < n; i += 1) {
    for (let j = 0; j <= i; j += 1) {
      let sum = a[i][j];
      for (let k = 0; k < j; k += 1) sum -= l[i][k] * l[j][k];
      if (i === j) {
        if (!(sum > 0)) throw new Error("tide fit: normal equations not positive definite (too little data)");
        l[i][i] = Math.sqrt(sum);
      } else {
        l[i][j] = sum / l[j][j];
      }
    }
  }
  const y = new Float64Array(n);
  for (let i = 0; i < n; i += 1) {
    let sum = b[i];
    for (let k = 0; k < i; k += 1) sum -= l[i][k] * y[k];
    y[i] = sum / l[i][i];
  }
  const x = new Float64Array(n);
  for (let i = n - 1; i >= 0; i -= 1) {
    let sum = y[i];
    for (let k = i + 1; k < n; k += 1) sum -= l[k][i] * x[k];
    x[i] = sum / l[i][i];
  }
  return x;
}

/**
 * The tidal constants table (data/tide-constants.json, written by scripts/tide-fit.ts).
 *
 * gauges: full constants per UHSLC gauge, from years of hourly levels.
 * grid: the ocean model's own tide (Open-Meteo sea level, about 99 days, fitted for a few main constituents) on a
 * lat/lon lattice: amplitudeM[ref][lat][lon] and phaseDeg[ref][lat][lon]. Only its shape across the chain is used:
 * the feed's tide runs 30 to 40 minutes early everywhere, so its constants are never taken as they are.
 */
export type TideTable = {
  /** Where the numbers come from. */
  source?: string;
  constituents: string[];
  gauges: {
    id: number;
    name: string;
    lat: number;
    lon: number;
    from: string;
    to: string;
    samples: number;
    rmsM: number;
    amplitudeM: number[];
    phaseDeg: number[];
  }[];
  grid: {
    from: string;
    to: string;
    lats: number[];
    lons: number[];
    refs: string[];
    amplitudeM: number[][][];
    phaseDeg: number[][][];
  };
};

type Complex = { re: number; im: number };

const fromPolar = (amplitude: number, phaseDeg: number): Complex => ({
  re: amplitude * Math.cos(phaseDeg * DEG),
  im: amplitude * Math.sin(phaseDeg * DEG),
});
const times = (a: Complex, b: Complex): Complex => ({ re: a.re * b.re - a.im * b.im, im: a.re * b.im + a.im * b.re });
const over = (a: Complex, b: Complex): Complex => {
  const size = b.re * b.re + b.im * b.im;
  return { re: (a.re * b.re + a.im * b.im) / size, im: (a.im * b.re - a.re * b.im) / size };
};

/**
 * Which of the grid's constituents carries a constituent's change across the chain: its own species' main line
 * (O1 or K1 for the diurnals, M2 or S2 for the semidiurnals, M4 for the quarter-diurnals). The few others (M3, MK3,
 * M6; millimetres here) are taken from the gauges unchanged.
 */
export function gridReference(name: string): string | null {
  if (name === "M3" || name === "MK3" || name === "M6") return null;
  const speed = constituentSpeed(name);
  if (speed > 50) return "M4";
  if (speed > 25) return name === "S2" || name === "K2" || name === "T2" ? "S2" : "M2";
  if (speed > 10) return speed > 14.5 ? "K1" : "O1";
  return null;
}

/** The grid's complex constant for one reference constituent at a point, bilinear in lat and lon, clamped to the grid. */
function gridValue(grid: TideTable["grid"], ref: number, lat: number, lon: number): Complex {
  const cell = (value: number, axis: readonly number[]): [number, number] => {
    if (axis.length === 1) return [0, 0];
    const clamped = Math.min(Math.max(value, axis[0]), axis[axis.length - 1]);
    let index = 0;
    while (index < axis.length - 2 && clamped > axis[index + 1]) index += 1;
    return [index, (clamped - axis[index]) / (axis[index + 1] - axis[index])];
  };
  const [i, u] = cell(lat, grid.lats);
  const [k, w] = cell(lon, grid.lons);
  const at = (a: number, b: number) => {
    const ia = Math.min(a, grid.lats.length - 1);
    const kb = Math.min(b, grid.lons.length - 1);
    return fromPolar(grid.amplitudeM[ref][ia][kb], grid.phaseDeg[ref][ia][kb]);
  };
  const c00 = at(i, k);
  const c01 = at(i, k + 1);
  const c10 = at(i + 1, k);
  const c11 = at(i + 1, k + 1);
  const mix = (part: (c: Complex) => number) =>
    (1 - u) * ((1 - w) * part(c00) + w * part(c01)) + u * ((1 - w) * part(c10) + w * part(c11));
  return { re: mix((c) => c.re), im: mix((c) => c.im) };
}

/**
 * The smallest of the lattice's reference amplitudes at the gauges, metres. tideConstantsAt divides by these, so a
 * gauge in a cell where a reference nearly cancels (M4's phase swings round between nodes near the equator) would
 * scale that species at every point by however small it is.
 */
export function smallestGaugeReference(table: TideTable): number {
  let smallest = Infinity;
  for (const gauge of table.gauges) {
    table.grid.refs.forEach((_, ref) => {
      const value = gridValue(table.grid, ref, gauge.lat, gauge.lon);
      smallest = Math.min(smallest, Math.hypot(value.re, value.im));
    });
  }
  return smallest;
}

/** The short-period names per table: one array, shared by every point's constants (thousands are memoised). */
const shortNames = new WeakMap<TideTable, string[]>();

/**
 * The short-period tidal constants at a point. Each gauge's constants are carried to the point by the ratio of the
 * ocean model's tide there to its tide at the gauge (amplitude ratio and phase difference, per species), and the
 * gauges are blended by latitude between the two that bracket the point (the nearest one beyond the ends). At a gauge
 * this gives that gauge's own constants; between them the ocean model's shape, chiefly the tide arriving later on the
 * east side of the chain, set to the gauges' size and clock.
 */
export function tideConstantsAt(table: TideTable, lat: number, lon: number): TideConstants {
  let names = shortNames.get(table);
  if (!names) {
    names = table.constituents.filter((name) => !LONG_PERIOD.has(name));
    shortNames.set(table, names);
  }
  const columns = names.map((name) => table.constituents.indexOf(name));
  const refs = names.map((name) => {
    const ref = gridReference(name);
    const index = ref == null ? -1 : table.grid.refs.indexOf(ref);
    return index;
  });
  const gauges = [...table.gauges].sort((a, b) => a.lat - b.lat);
  let weights: { gauge: TideTable["gauges"][number]; weight: number }[];
  if (gauges.length === 1 || lat <= gauges[0].lat) weights = [{ gauge: gauges[0], weight: 1 }];
  else if (lat >= gauges[gauges.length - 1].lat) weights = [{ gauge: gauges[gauges.length - 1], weight: 1 }];
  else {
    let index = 0;
    while (lat > gauges[index + 1].lat) index += 1;
    const a = gauges[index];
    const b = gauges[index + 1];
    const share = (lat - a.lat) / (b.lat - a.lat);
    weights = [
      { gauge: a, weight: 1 - share },
      { gauge: b, weight: share },
    ];
  }
  const here = table.grid.refs.map((_, ref) => gridValue(table.grid, ref, lat, lon));
  const sums = names.map(() => ({ re: 0, im: 0 }));
  for (const { gauge, weight } of weights) {
    const there = table.grid.refs.map((_, ref) => gridValue(table.grid, ref, gauge.lat, gauge.lon));
    names.forEach((_, index) => {
      const column = columns[index];
      let value = fromPolar(gauge.amplitudeM[column], gauge.phaseDeg[column]);
      const ref = refs[index];
      if (ref >= 0) value = times(value, over(here[ref], there[ref]));
      sums[index].re += weight * value.re;
      sums[index].im += weight * value.im;
    });
  }
  return {
    names,
    amplitudeM: sums.map((sum) => Math.hypot(sum.re, sum.im)),
    phaseDeg: sums.map((sum) => (((Math.atan2(sum.im, sum.re) / DEG) % 360) + 360) % 360),
  };
}

/** Half the 25-hour window the tide's mean is taken over, hours: the same window as the model's residual. */
const MEAN_HALF_HOURS = 12;

/**
 * The tide less its 25-hour mean (the hourly samples from 12 hours before to 12 after) at each UTC instant, metres.
 * Instants that share one hourly grid (all whole hours, or all half past) are evaluated on that grid by rotating each
 * constituent's phase an hour at a time, so a week costs a few thousand multiplications rather than as many cosines.
 * Nodal factors are taken at the middle of each NODAL_SPAN_MS of the span: the node's move well under a degree in that
 * time, and M1's and L2's, which follow the lunar perigee (about 3.4° a month, L2 twice that), about a degree.
 */
export function tideResiduals(constants: TideConstants, utcMs: readonly number[]): number[] {
  if (utcMs.length === 0) return [];
  // A loop, not Math.min(...utcMs): a spread of a multi-year hourly series overflows the call stack.
  let first = Infinity;
  let last = -Infinity;
  for (const ms of utcMs) {
    if (ms < first) first = ms;
    if (ms > last) last = ms;
  }
  const onGrid = utcMs.every((ms) => Number.isFinite(ms) && (ms - first) % HOUR_MS === 0);
  if (onGrid && last - first >= NODAL_SPAN_MS) {
    // A long span (the calibration scripts' 99 days) in pieces, each with its own nodal factors.
    const out = new Array<number>(utcMs.length);
    const pieces = new Map<number, number[]>();
    utcMs.forEach((ms, index) => {
      const piece = Math.floor((ms - first) / NODAL_SPAN_MS);
      const list = pieces.get(piece);
      if (list) list.push(index);
      else pieces.set(piece, [index]);
    });
    for (const indices of pieces.values()) {
      const values = tideResiduals(constants, indices.map((index) => utcMs[index]));
      indices.forEach((index, k) => (out[index] = values[k]));
    }
    return out;
  }
  if (!onGrid) {
    return utcMs.map((ms) => {
      const window = Array.from({ length: 2 * MEAN_HALF_HOURS + 1 }, (_, k) => ms + (k - MEAN_HALF_HOURS) * HOUR_MS);
      const levels = predictTide(constants, window);
      const mean = levels.reduce((sum, level) => sum + level, 0) / levels.length;
      return levels[MEAN_HALF_HOURS] - mean;
    });
  }
  const start = first - MEAN_HALF_HOURS * HOUR_MS;
  const count = Math.round((last - first) / HOUR_MS) + 2 * MEAN_HALF_HOURS + 1;
  const levels = new Float64Array(count);
  const middle = astronomy((first + last) / 2);
  const { args } = astronomy(start);
  constants.names.forEach((name, index) => {
    const def = BY_NAME.get(name) as ConstituentDef;
    const { f, u } = nodal(def.nodal, middle.nodeDeg, middle.perigeeDeg);
    const amplitude = f * constants.amplitudeM[index];
    if (amplitude === 0) return;
    const angle = (equilibriumArgument(def, args) + u - constants.phaseDeg[index]) * DEG;
    const step = constituentSpeed(name) * DEG;
    let c = Math.cos(angle);
    let s = Math.sin(angle);
    const cs = Math.cos(step);
    const ss = Math.sin(step);
    for (let k = 0; k < count; k += 1) {
      levels[k] += amplitude * c;
      const next = c * cs - s * ss;
      s = s * cs + c * ss;
      c = next;
    }
  });
  const window = 2 * MEAN_HALF_HOURS + 1;
  const means = new Float64Array(count);
  let sum = 0;
  for (let k = 0; k < count; k += 1) {
    sum += levels[k];
    if (k >= window) sum -= levels[k - window];
    if (k >= window - 1) means[k - MEAN_HALF_HOURS] = sum / window;
  }
  return utcMs.map((ms) => {
    const k = Math.round((ms - start) / HOUR_MS);
    return levels[k] - means[k];
  });
}
