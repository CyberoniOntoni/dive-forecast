import { describe, expect, it, vi } from "vitest";
import { underLimit } from "./visitor-limit";

describe("underLimit", () => {
  it("counts each visitor and kind apart, and says no past the limit", async () => {
    const seen = new Map<string, number>();
    const limiter = {
      limit: async ({ key }: { key: string }) => {
        seen.set(key, (seen.get(key) ?? 0) + 1);
        return { success: seen.get(key)! <= 1 };
      },
    };
    expect(await underLimit(limiter, "1.2.3.4")).toBe(true);
    expect(await underLimit(limiter, "1.2.3.4")).toBe(false);
    expect(await underLimit(limiter, "1.2.3.4", "new")).toBe(true);
    expect(await underLimit(limiter, "5.6.7.8")).toBe(true);
  });

  it("lets a request through with no limiter, no address, or one that fails", async () => {
    const quiet = vi.spyOn(console, "warn").mockImplementation(() => {});
    const broken = { limit: async () => Promise.reject(new Error("down")) };
    expect(await underLimit(undefined, "1.2.3.4")).toBe(true);
    expect(await underLimit(broken, null)).toBe(true);
    expect(await underLimit(broken, "1.2.3.4")).toBe(true);
    quiet.mockRestore();
  });
});
