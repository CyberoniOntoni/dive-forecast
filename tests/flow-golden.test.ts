import fs from "fs";
import path from "path";
import { describe, expect, it } from "vitest";
import { flowGolden, flowGoldenSolved, type FlowGoldenInput } from "./flow-golden";

/**
 * The Android app's port of the current-flow field is checked against android/app/src/test/resources/flow-golden.json.
 * This keeps that file true to the web code: change lib/flow-raster.ts or gatesOf and it fails until the file is
 * written again (npx tsx scripts/flow-golden.ts) and the app's port follows.
 */
describe("the Android app's flow golden file", () => {
  it("still says what lib/flow-raster.ts builds from its inputs", () => {
    const file = path.join(process.cwd(), "android/app/src/test/resources/flow-golden.json");
    const { input, output, solved } = JSON.parse(fs.readFileSync(file, "utf8")) as { input: FlowGoldenInput; output: unknown; solved: unknown };
    expect(JSON.parse(JSON.stringify(flowGolden(input)))).toEqual(output);
    expect(JSON.parse(JSON.stringify(flowGoldenSolved(input)))).toEqual(solved);
  });
});
