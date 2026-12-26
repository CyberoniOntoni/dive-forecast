import { afterEach, describe, expect, it, vi } from "vitest";
import type { StoreData } from "@/lib/types";

const SECRET = "dev-only-auth-secret-not-for-production";

const state = vi.hoisted(() => ({ cookie: "", users: [] as { id: string; nickname: string }[], loaded: false }));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: (name: string) => (state.cookie ? { name, value: state.cookie } : undefined) }),
  headers: async () => new Headers(),
}));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`redirect ${to}`);
  },
}));
vi.mock("@/components/SignInForm", () => ({ SignInForm: () => null }));
// As on a worker: the store cannot be read until the request has loaded it.
vi.mock("@/lib/ready", () => ({
  ready: async () => {
    state.loaded = true;
  },
}));
vi.mock("@/lib/store", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/store")>()),
  peekStore: () => (state.loaded ? ({ users: state.users } as unknown as StoreData) : null),
}));

const { default: LoginPage } = await import("@/app/login/page");
const { signSession } = await import("@/lib/session-token");

const open = () => LoginPage({ searchParams: Promise.resolve({ next: "/account" }) });

afterEach(() => {
  state.cookie = "";
  state.users = [];
  state.loaded = false;
});

describe("the sign-in page", () => {
  it("sends a signed-in diver on", async () => {
    state.users = [{ id: "ann", nickname: "Ann" }];
    state.cookie = await signSession({ userId: "ann", nickname: "Ann", issuedAt: Date.now() }, SECRET);
    await expect(open()).rejects.toThrow("redirect /account");
  });

  it("shows the form to a cookie whose account is gone, instead of sending it round in a circle", async () => {
    state.cookie = await signSession({ userId: "ann", nickname: "Ann", issuedAt: Date.now() }, SECRET);
    await expect(open()).resolves.toBeTruthy();
  });
});
