import fs from "fs";
import path from "path";
import { describe, expect, it } from "vitest";
import { flowGolden, flowGoldenPlankton, flowGoldenSolved, type FlowGoldenInput } from "./flow-golden";

/**
 * The Android app's port of the current-flow field is checked against android/app/src/test/resources/flow-golden.json.
 * This keeps that file true to the web code: change lib/flow-raster.ts or gatesOf and it fails until the file is
 * written again (npx tsx scripts/flow-golden.ts) and the app's port follows.
 */
describe("the Android app's flow golden file", () => {
  it("still says what lib/flow-raster.ts builds from its inputs", () => {
    const file = path.join(process.cwd(), "android/app/src/test/resources/flow-golden.json");
    const { input, output, solved, plankton } = JSON.parse(fs.readFileSync(file, "utf8")) as { input: FlowGoldenInput; output: unknown; solved: unknown; plankton: unknown };
    expect(JSON.parse(JSON.stringify(flowGolden(input)))).toEqual(output);
    expect(JSON.parse(JSON.stringify(flowGoldenSolved(input)))).toEqual(solved);
    expect(JSON.parse(JSON.stringify(flowGoldenPlankton(input)))).toEqual(plankton);
  });

  it("draws the plankton with the web's own shaders", () => {
    const read = (file: string) => fs.readFileSync(path.join(process.cwd(), file), "utf8");
    const web = read("lib/flow-plankton.ts");
    const app = read("android/app/src/main/kotlin/app/fiftybar/divecurrent/ui/map/PlanktonGl.kt");
    // The web's text with its two constants written in, and the shared part left to the app's own MOTE_LIGHT.
    const filled = (text: string) =>
      text.replace("${SHUTTER_S.toFixed(2)}", "0.34").replace("${((2 * Math.PI) / TURN_S).toFixed(7)}", ((2 * Math.PI) / 600).toFixed(7)).replace("${MOTE_LIGHT}", "");
    expect(web).toContain("const SHUTTER_S = 0.34;");
    expect(web).toContain("const TURN_S = 600;");
    for (const name of ["MOTE_VERTEX", "MOTE_LIGHT", "MOTE_SHARP", "MOTE_WAKE", "FLAT_VERTEX", "FADE", "BLUR", "DEVELOP"]) {
      const ours = web.match(new RegExp(`const ${name} = \`([^\`]*)\``))?.[1];
      const theirs = app.match(new RegExp(`const val ${name} = (?:MOTE_LIGHT \\+ )?"""([\\s\\S]*?)"""`))?.[1];
      expect(theirs, name).toBeDefined();
      expect(theirs, name).toBe(filled(ours ?? ""));
    }
  });
});
