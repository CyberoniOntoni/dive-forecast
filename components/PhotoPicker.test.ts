import { expect, it, vi } from "vitest";

vi.mock("@/lib/actions", () => ({ addSitePhoto: async () => ({ ok: true }) }));
const { settleUpload, uploadPhotos } = await import("./PhotoPicker");

it("hands back the photos that were not saved, so they stay in the picker", async () => {
  const freed = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
  const photos = ["a", "b", "c"].map((key) => ({ key, blob: new Blob([key]), preview: `blob:${key}` }));
  let call = 0;
  const sent = await uploadPhotos("site", photos, undefined, async () => {
    call += 1;
    if (call === 2) throw new TypeError("Failed to fetch");
    return { ok: true } as never;
  });
  expect(sent.saved).toBe(2);
  expect(sent.unsent.map((photo) => photo.key)).toEqual(["b"]);
  expect(settleUpload(photos, sent)).toBe("One photo was not saved. Check your connection and try again.");
  expect(freed.mock.calls.map(([url]) => url)).toEqual(["blob:a", "blob:c"]);
});
