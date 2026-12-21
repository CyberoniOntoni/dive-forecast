import fs from "fs";
import os from "os";
import path from "path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST as requestCode } from "@/app/api/v1/sign-in/code/route";
import { POST as getToken } from "@/app/api/v1/sign-in/token/route";
import { GET as getPinMove, POST as askPinMove } from "@/app/api/v1/sites/[id]/pin-move/route";
import { DELETE as withdraw } from "@/app/api/v1/sites/[id]/pin-move/[moveId]/route";
import { reviewMove } from "@/lib/pin-moves";
import { findSite, mutateStore, readStore, setStoreDir } from "@/lib/store";

/** A throwaway store folder: tests never write into data/. */
let storeDir = "";

/** The request's cookies and headers, as next/headers reads them in a route handler. */
const jar = vi.hoisted(() => new Map<string, string>());
const incoming = vi.hoisted(() => ({ headers: new Headers() }));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (jar.has(name) ? { name, value: jar.get(name)! } : undefined),
    set: (name: string, value: string) => jar.set(name, value),
    delete: (name: string) => jar.delete(name),
  }),
  headers: async () => incoming.headers,
}));

let sent: URLSearchParams[] = [];
const realFetch = globalThis.fetch;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-09-28T00:00:00Z") });
  storeDir = fs.mkdtempSync(path.join(os.tmpdir(), "api-pin-move-"));
  setStoreDir(storeDir);
  jar.clear();
  incoming.headers = new Headers();
  sent = [];
  vi.stubEnv("MAILGUN_API_KEY", "key-test");
  vi.stubEnv("MAILGUN_DOMAIN", "mg.example.com");
  globalThis.fetch = (async (_url: string, init: RequestInit) => {
    sent.push(init.body as URLSearchParams);
    return new Response("{}", { status: 200 });
  }) as typeof fetch;
});

afterEach(() => {
  vi.useRealTimers();
  globalThis.fetch = realFetch;
  vi.unstubAllEnvs();
  setStoreDir(null);
  fs.rmSync(storeDir, { recursive: true, force: true });
});

/** A request as the app sends it; next/headers sees the same headers, as in a real route handler. */
function call(url: string, init: { method?: string; body?: unknown; token?: string; type?: string } = {}): Request {
  const headers = new Headers();
  if (init.body !== undefined) headers.set("content-type", init.type ?? "application/json");
  if (init.token) headers.set("authorization", `Bearer ${init.token}`);
  incoming.headers = headers;
  return new Request(`https://50bar.app${url}`, {
    method: init.method ?? (init.body === undefined ? "GET" : "POST"),
    headers,
    body:
      init.body === undefined
        ? undefined
        : typeof init.body === "string" || init.body instanceof Uint8Array
          ? (init.body as BodyInit)
          : JSON.stringify(init.body),
  });
}

const site = (id: string) => ({ params: Promise.resolve({ id }) });

function codeFromEmail(): string {
  return /code is (\d{6})/.exec(sent[sent.length - 1].get("text") ?? "")![1];
}

async function signInApp(email: string, nickname: string): Promise<string> {
  const asked = await requestCode(call("/api/v1/sign-in/code", { body: { email } }));
  expect(asked.status).toBe(200);
  const response = await getToken(call("/api/v1/sign-in/token", { body: { email, code: codeFromEmail(), nickname, acceptTerms: true } }));
  expect(response.status).toBe(200);
  const body = await response.json();
  expect(body).toMatchObject({ apiVersion: 1, nickname, token: expect.any(String), expiresAt: expect.any(Number) });
  expect(response.headers.get("cache-control")).toBe("private, no-store");
  return body.token;
}

const SITE = "banana-reef";
const move = (id: string, moveId: string) => ({ params: Promise.resolve({ id, moveId }) });

describe("API v1 pin moves", () => {
  it("reads the form, asks, changes and withdraws a move of a catalog pin, with no diver id in any answer", async () => {
    const token = await signInApp("a@example.com", "Ann");
    const userId = readStore().users[0].id;
    const pin = findSite(SITE)!;

    const form = await getPinMove(call(`/api/v1/sites/${SITE}/pin-move`, { token }), site(SITE));
    expect(form.status).toBe(200);
    expect(form.headers.get("cache-control")).toBe("private, no-store");
    expect(await form.json()).toEqual({
      apiVersion: 1,
      siteId: SITE,
      pin: { lat: pin.lat, lon: pin.lon },
      catalog: true,
      canAsk: true,
      needsTerms: false,
      moderator: false,
      own: false,
      mine: null,
      moved: false,
      limits: { note: 300, minMetres: 10, maxKm: 10 },
    });

    const far = await askPinMove(call(`/api/v1/sites/${SITE}/pin-move`, { token, body: { lat: pin.lat + 0.5, lon: pin.lon } }), site(SITE));
    expect(far.status).toBe(400);
    expect((await far.json()).error.message).toContain("new site");

    const to = { lat: Math.round((pin.lat + 0.002) * 1e6) / 1e6, lon: Math.round((pin.lon + 0.001) * 1e6) / 1e6 };
    const asked = await askPinMove(call(`/api/v1/sites/${SITE}/pin-move`, { token, body: { ...to, note: "GPS from the boat." } }), site(SITE));
    expect(asked.status).toBe(200);
    const first = await asked.json();
    expect(first.mine).toMatchObject({ status: "pending", to, note: "GPS from the boat.", rejectReason: null, waitingForCatalog: false });
    expect(first.pin).toEqual({ lat: pin.lat, lon: pin.lon });
    expect(JSON.stringify(first)).not.toContain(userId);

    const again = await askPinMove(call(`/api/v1/sites/${SITE}/pin-move`, { token, body: { lat: to.lat, lon: to.lon + 0.001 } }), site(SITE));
    expect((await again.json()).mine.id).toBe(first.mine.id);
    expect(readStore().pinMoves).toHaveLength(1);

    // Another diver cannot withdraw it, nor can it be withdrawn through another site.
    const bob = await signInApp("b@example.com", "Bob");
    expect((await withdraw(call(`/api/v1/sites/${SITE}/pin-move/${first.mine.id}`, { method: "DELETE", token: bob }), move(SITE, first.mine.id))).status).toBe(404);
    const gone = await withdraw(call(`/api/v1/sites/${SITE}/pin-move/${first.mine.id}`, { method: "DELETE", token }), move(SITE, first.mine.id));
    expect(gone.status).toBe(200);
    expect((await gone.json()).mine).toBeNull();
    expect(readStore().pinMoves).toHaveLength(0);
  });

  it("needs a token, and says the move waits for the catalog once approved", async () => {
    expect((await getPinMove(call(`/api/v1/sites/${SITE}/pin-move`), site(SITE))).status).toBe(401);
    const token = await signInApp("a@example.com", "Ann");
    const pin = findSite(SITE)!;
    const asked = await (await askPinMove(call(`/api/v1/sites/${SITE}/pin-move`, { token, body: { lat: pin.lat + 0.002, lon: pin.lon } }), site(SITE))).json();
    await mutateStore((store) => reviewMove(store, asked.mine.id, "approve", "mod", null, Date.now(), undefined, store.pinMoves[0].createdAt));
    const form = await (await getPinMove(call(`/api/v1/sites/${SITE}/pin-move`, { token }), site(SITE))).json();
    expect(form.mine).toMatchObject({ status: "approved", waitingForCatalog: true });
    // A catalog pin is never moved by the app.
    expect(findSite(SITE)).toMatchObject({ lat: pin.lat, lon: pin.lon });
  });
});
