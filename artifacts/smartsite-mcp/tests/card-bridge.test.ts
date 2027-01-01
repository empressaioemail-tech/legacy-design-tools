/**
 * ?bridge=parent on /card/p and /card/browse: the hosted card page's in-page host (card-host/page.ts) sends tools/call up
 * to the framing page, takes its answer only from a frame-ancestors origin, is the signed-in card after the parent's
 * smartsite:session, and falls back to the public /call when no parent answers. The page's own script runs here in a
 * bare VM with a fake parent, fetch and clock. Made-up places; no network.
 */
import vm from "node:vm";
import express from "express";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { parentBridge } from "../src/card-host/browse.js";
import { BRIDGE_FALLBACK_MS, BRIDGE_SESSION_WAIT_MS, BRIDGE_TIMEOUT_MESSAGE, BRIDGE_TIMEOUT_MS, hostedCardPage } from "../src/card-host/page.js";
import type { PublicCard } from "../src/card-host/public-card.js";
import { cardFrameAncestors, registerCardHost, type CardHostDeps } from "../src/card-host/routes.js";
import type { CardV2Payload } from "../src/property-card-v2-contract.js";

const CARD_HTML = "<!doctype html><html><head><title>Smart Site property</title></head><body><main id=card></main></body></html>";
const PARCEL = "48021:33333";
const PAYLOAD = {
  v: 2,
  parcel: { id: PARCEL, address: "300 SAMPLE BEND RD, BASTROP, TX 78602" },
  account: { signedIn: false, canRun: false, creditsUrl: "https://smartsite.cloud/?signin=1" },
  channel: "public",
  hostPage: true,
  ai: "none",
} as unknown as CardV2Payload;
const ORIGINS = ["https://smartsite.cloud", "https://*.naevus.io"];
const PUBLIC_ANSWER = { structuredContent: { v: 2, parcel: { id: PARCEL }, account: { signedIn: false }, channel: "public", hostPage: true }, content: [] };

type Posted = { msg: Record<string, unknown>; target: string };
type Host = {
  initialResult: { structuredContent: Record<string, unknown> };
  subscribe(fn: (r: unknown) => void): void;
  request(method: string, params?: unknown): Promise<unknown>;
};

/** Runs the page's in-page host script with a fake parent frame at `ancestor`. */
function boot(o: { ancestor?: string | null; bridge?: readonly string[] | null } = {}) {
  const html = hostedCardPage(CARD_HTML, PAYLOAD, `/card/p/${PARCEL}/call`, { bridgeOrigins: o.bridge === undefined ? ORIGINS : o.bridge })!;
  const script = /<body>\n<script>([\s\S]*?)<\/script>/.exec(html)![1]!;
  const posted: Posted[] = [];
  const listeners: Array<(e: unknown) => void> = [];
  const parent = { postMessage: (msg: Record<string, unknown>, target: string) => posted.push({ msg, target }) };
  const win: Record<string, unknown> = { parent, addEventListener: (t: string, fn: (e: unknown) => void) => t === "message" && listeners.push(fn) };
  const fetched: Array<{ url: string; body: unknown }> = [];
  const fetch = async (url: string, init: { body: string }) => {
    fetched.push({ url, body: JSON.parse(init.body) });
    return { json: async () => PUBLIC_ANSWER };
  };
  const ancestor = o.ancestor === undefined ? "https://smartsite.cloud" : o.ancestor;
  vm.runInNewContext(script, {
    window: win,
    location: { href: `https://mcp.smartsite.cloud/card/p/${PARCEL}?bridge=parent`, ancestorOrigins: ancestor ? [ancestor] : [] },
    fetch, URL, setTimeout, clearTimeout, Promise, JSON, Error,
  });
  const send = (data: unknown, origin = ancestor ?? "https://smartsite.cloud", source: unknown = parent) => {
    for (const fn of listeners) fn({ data, origin, source });
  };
  const calls = () => posted.filter((p) => p.msg.type === "smartsite:call");
  return { host: win.__ssCardHost as Host, posted, fetched, send, calls };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("parent bridge: the round trip", () => {
  it("says hello to the parent, becomes the signed-in card on smartsite:session, and runs calls through the parent", async () => {
    const b = boot();
    expect(b.posted[0]).toEqual({ msg: { type: "smartsite:hello" }, target: "https://smartsite.cloud" });
    let inited = false;
    void b.host.request("ui/initialize").then(() => (inited = true));
    await vi.advanceTimersByTimeAsync(10);
    expect(inited).toBe(false); // the first render waits for the session
    b.send({ type: "smartsite:session", signedIn: true });
    await vi.advanceTimersByTimeAsync(0);
    expect(inited).toBe(true);
    const first = b.host.initialResult.structuredContent;
    expect(first.account).toEqual({ signedIn: true, canRun: true, creditsUrl: null });
    expect(first.channel).toBe("web");
    expect(first.hostPage).toBeUndefined();
    expect(first.ai).toBe("none");

    const out = b.host.request("tools/call", { name: "run_study", arguments: { kind: "flood" } });
    const [c] = b.calls();
    expect(c!.target).toBe("https://smartsite.cloud");
    expect(c!.msg).toMatchObject({ type: "smartsite:call", name: "run_study", arguments: { kind: "flood" } });
    const answer = { structuredContent: { state: "preparing" }, content: [] };
    b.send({ type: "smartsite:result", id: c!.msg.id, result: answer });
    await expect(out).resolves.toEqual(answer);
    expect(b.fetched).toHaveLength(0);
  });

  it("a lot the parent returns is the signed-in card too", async () => {
    const b = boot();
    b.send({ type: "smartsite:session", signedIn: true });
    const out = b.host.request("tools/call", { name: "open_lot", arguments: { parcelId: PARCEL } });
    b.send({ type: "smartsite:result", id: b.calls()[0]!.msg.id, result: PUBLIC_ANSWER });
    const got = (await out) as { structuredContent: Record<string, unknown> };
    expect(got.structuredContent).toMatchObject({ channel: "web", account: { signedIn: true } });
    expect(got.structuredContent.hostPage).toBeUndefined();
  });

  it("smartsite:error rejects the call with the parent's message", async () => {
    const b = boot();
    b.send({ type: "smartsite:session", signedIn: true });
    const out = b.host.request("tools/call", { name: "run_study", arguments: {} });
    b.send({ type: "smartsite:error", id: b.calls()[0]!.msg.id, message: "Out of credit." });
    await expect(out).rejects.toThrow("Out of credit.");
  });

  it("a session that comes late draws the open lot again, signed in", async () => {
    const b = boot();
    await vi.advanceTimersByTimeAsync(BRIDGE_SESSION_WAIT_MS + 10);
    expect(b.host.initialResult.structuredContent.account).toMatchObject({ signedIn: false });
    const seen: unknown[] = [];
    b.host.subscribe((r) => seen.push(r));
    b.send({ type: "smartsite:session", signedIn: true });
    expect(seen).toHaveLength(1);
    expect((seen[0] as { structuredContent: Record<string, unknown> }).structuredContent).toMatchObject({ channel: "web", account: { signedIn: true } });
  });

  it("a parent that answered once but goes quiet: the call fails after 60 seconds with a clear error", async () => {
    const b = boot();
    b.send({ type: "smartsite:session", signedIn: false });
    const out = b.host.request("tools/call", { name: "site_model", arguments: {} });
    const caught = out.catch((e: Error) => e.message);
    await vi.advanceTimersByTimeAsync(BRIDGE_FALLBACK_MS + 10);
    expect(b.fetched).toHaveLength(0); // the parent is alive: no fallback
    await vi.advanceTimersByTimeAsync(BRIDGE_TIMEOUT_MS);
    expect(await caught).toBe(BRIDGE_TIMEOUT_MESSAGE);
  });
});

describe("parent bridge: origins", () => {
  it("answers from an origin off the list, or from another window, are ignored", async () => {
    const b = boot();
    const out = b.host.request("tools/call", { name: "run_study", arguments: {} });
    const id = b.calls()[0]!.msg.id;
    b.send({ type: "smartsite:session", signedIn: true }, "https://evil.example");
    b.send({ type: "smartsite:result", id, result: { structuredContent: { forged: true } } }, "https://evil.example");
    b.send({ type: "smartsite:result", id, result: { structuredContent: { forged: true } } }, "https://smartsite.cloud", {});
    b.send({ type: "smartsite:result", id, result: { structuredContent: { forged: true } } }, "https://naevus.io"); // the bare host is not *.naevus.io
    expect(b.host.initialResult.structuredContent.account).toMatchObject({ signedIn: false });
    // Nobody on the list answered: the public route, signed out.
    await vi.advanceTimersByTimeAsync(BRIDGE_FALLBACK_MS + 10);
    await expect(out).resolves.toEqual(PUBLIC_ANSWER);
    expect(b.fetched).toEqual([{ url: `https://mcp.smartsite.cloud/card/p/${PARCEL}/call`, body: { name: "run_study", arguments: {} } }]);
  });

  it("a subdomain on a wildcard entry is trusted", async () => {
    const b = boot({ ancestor: "https://app.naevus.io" });
    expect(b.posted[0]!.target).toBe("https://app.naevus.io");
    const out = b.host.request("tools/call", { name: "site_model", arguments: {} });
    b.send({ type: "smartsite:result", id: b.calls()[0]!.msg.id, result: { ok: 1 } }, "https://app.naevus.io");
    await expect(out).resolves.toEqual({ ok: 1 });
  });

  it("a framing page off the list gets nothing posted, and every call takes the public route at once", async () => {
    const b = boot({ ancestor: "https://partner.example" });
    expect(b.posted).toHaveLength(0);
    await expect(b.host.request("tools/call", { name: "site_model", arguments: {} })).resolves.toEqual(PUBLIC_ANSWER);
    expect(b.fetched).toHaveLength(1);
  });
});

describe("parent bridge: fallback", () => {
  it("no parent answers within about 2 s of the first call: the public route, and every later call goes there at once", async () => {
    const b = boot();
    const first = b.host.request("tools/call", { name: "site_model", arguments: { offset: 0 } });
    await vi.advanceTimersByTimeAsync(BRIDGE_FALLBACK_MS - 100);
    expect(b.fetched).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(200);
    await expect(first).resolves.toEqual(PUBLIC_ANSWER);
    expect(b.fetched).toHaveLength(1);
    const second = b.host.request("tools/call", { name: "site_model", arguments: { offset: 1 } });
    await expect(second).resolves.toEqual(PUBLIC_ANSWER);
    expect(b.fetched).toHaveLength(2);
    expect(b.calls()).toHaveLength(1);
    expect(b.host.initialResult.structuredContent.account).toMatchObject({ signedIn: false });
  });

  it("without ?bridge=parent nothing goes to the parent: the public route as before", async () => {
    const b = boot({ bridge: null });
    expect(b.posted).toHaveLength(0);
    await expect(b.host.request("ui/initialize")).resolves.toMatchObject({ hostInfo: { name: "SmartSiteCardPage" } });
    await expect(b.host.request("tools/call", { name: "site_model", arguments: {} })).resolves.toEqual(PUBLIC_ANSWER);
    expect(b.calls()).toHaveLength(0);
  });
});

describe("parent bridge: routes", () => {
  const CARD: PublicCard = {
    parcelId: PARCEL, address: "300 SAMPLE BEND RD, BASTROP, TX 78602", county: "Bastrop", city: "BASTROP", acres: 1, zoning: null, floodZone: "X",
    center: [-97.2995, 30.1005], outline: null, facts: [], summary: "A made-up lot.", credits: [],
    canonicalUrl: "https://smartsite.cloud/tx/bastrop/bastrop/300-sample-bend-rd-48021_33333",
  };
  const app = () => {
    const a = express();
    registerCardHost(a, {
      publicCard: async () => ({ ok: true, card: CARD }), floodAreas: async () => [], siteModel: async () => ({ content: [] }),
      studyHeadline: async () => null, fullRead: async () => null, floodMap: async () => ({ content: [] }), floodReport: async () => null,
      keys: { insert: async () => {}, listByOwner: async () => [], findByHash: async () => null, revoke: async () => false },
      cardHtml: () => CARD_HTML, permitPlansUrl: "", parcelTiles: async () => null, browse: true,
    } as CardHostDeps);
    return a;
  };
  const bridgeOf = (html: string) => JSON.parse(/var bridge=(null|\{.*?\});/.exec(html)![1]!) as { origins: string[] } | null;

  it("/card/p and /card/browse carry the frame-ancestors list with ?bridge=parent, and nothing without it", async () => {
    vi.useRealTimers();
    const list = cardFrameAncestors().split(/\s+/);
    for (const path of [`/card/p/${PARCEL}?in=page&bridge=parent`, "/card/browse?bridge=parent", `/card/browse?p=${PARCEL}&bridge=parent`]) {
      expect(bridgeOf((await request(app()).get(path)).text), path).toEqual({ origins: list });
    }
    for (const path of [`/card/p/${PARCEL}?in=page`, "/card/browse", `/card/p/${PARCEL}?bridge=other`, `/card/p/${PARCEL}?bridge=parent&frame=envelope`]) {
      expect(bridgeOf((await request(app()).get(path)).text), path).toBeNull();
    }
  });

  it("parentBridge reads only bridge=parent", () => {
    expect(parentBridge({ bridge: "parent" }, "https://a.test  https://*.b.test")).toEqual(["https://a.test", "https://*.b.test"]);
    expect(parentBridge({ bridge: "PARENT" }, "https://a.test")).toBeNull();
    expect(parentBridge({}, "https://a.test")).toBeNull();
  });
});
