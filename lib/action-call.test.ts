import { expect, it } from "vitest";
import { answered, CONNECTION_ERROR } from "./action-call";

it("passes an action's answer on, and turns a call that failed into an error to show", async () => {
  await expect(answered(Promise.resolve({ ok: true, id: 7 }))).resolves.toEqual({ ok: true, id: 7 });
  await expect(answered(Promise.reject(new TypeError("Failed to fetch")))).resolves.toEqual({ ok: false, error: CONNECTION_ERROR });
});
