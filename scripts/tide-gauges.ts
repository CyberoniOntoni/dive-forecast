/**
 * The Maldives tide gauges (UHSLC hourly, fast-delivery data) for tide-check and tide-fit. Needs
 * uhslc.soest.hawaii.edu.
 */

export type Gauge = { id: number; name: string; lat: number; lon: number };

/** UHSLC hourly gauges in the Maldives. The ids are UHSLC's (Gan is 109; 103 is another station). */
export const GAUGES: Gauge[] = [
  { id: 117, name: "Hanimaadhoo", lat: 6.764, lon: 73.1725 },
  { id: 108, name: "Malé", lat: 4.187, lon: 73.525 },
  { id: 109, name: "Gan (Addu)", lat: -0.6878, lon: 73.152 },
];

/** UHSLC's missing value, in millimetres. */
const MISSING_MM = -32767;

/**
 * A gauge's whole hourly record: UTC instants (ms) and levels (metres), oldest first, missing hours left out. The CSV
 * is year, month, day, hour (GMT), millimetres. Null when UHSLC does not answer.
 */
export async function gaugeRecord(gauge: Gauge): Promise<{ utcMs: number[]; levelsM: number[] } | null> {
  const response = await fetch(`https://uhslc.soest.hawaii.edu/data/csv/fast/hourly/h${gauge.id}.csv`);
  if (!response.ok) return null;
  const utcMs: number[] = [];
  const levelsM: number[] = [];
  for (const line of (await response.text()).split("\n")) {
    const parts = line.split(",").map((part) => Number(part.trim()));
    if (parts.length < 5 || parts.some((part) => !Number.isFinite(part))) continue;
    const [year, month, day, hour, mm] = parts;
    if (mm === MISSING_MM) continue;
    utcMs.push(Date.UTC(year, month - 1, day, hour));
    levelsM.push(mm / 1000);
  }
  return { utcMs, levelsM };
}
