import { describe, expect, it } from "vitest";
import { PLAY_STORE_URL } from "@/lib/android-app";

describe("Android app link", () => {
  it("points at the app.fiftybar store page", () => {
    expect(PLAY_STORE_URL).toBe("https://play.google.com/store/apps/details?id=app.fiftybar");
  });
});
