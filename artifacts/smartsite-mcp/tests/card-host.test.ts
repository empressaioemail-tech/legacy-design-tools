/**
 * The dedicated card host (/card/...), its share keys, the bare site model, shareUrl and the export fingerprints.
 * Everything runs over fakes: no database, no engine, no network. Names and places are made up.
 */
import { createHash } from "node:crypto";

import express from "express";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { afterEach, describe, expect, it, vi } from "vitest";

import { CARD_TEXT_MAX_BYTES, cardFactsText } from "../src/card-host/facts-text.js";
import { registerCardKeyTools, type CardKeyToolDeps } from "../src/card-host/key-tools.js";
import { CARD_KEY_RE, hashCardKey, mintCardKey, type CardKeyStore, type CardShareKey } from "../src/card-host/keys.js";
import { lotRing, parsePublicPage, type PublicCard } from "../src/card-host/public-card.js";
import { publicParcelUrl } from "../src/card-host/public-parcel-url.js";
import { cardFrameAncestors, DEFAULT_CARD_FRAME_ANCESTORS, permitPlansLink, registerCardHost, type CardHostDeps } from "../src/card-host/routes.js";
import { cardParts, parseProperty, placeLabel } from "../src/card-v2/contract.js";
import { executeExportInstrument } from "../src/export-instrument.js";
import { sha256OfBody } from "../src/file-hash.js";
import { buildSiteModel } from "../src/property-card-v2/site-model.js";
import { siteModelChunk } from "../src/property-card-v2/live.js";
import { runWithAuth } from "../src/request-context.js";
import { withHttpServer } from "./http-helper.js";

// These suites start servers and build card payloads; under a loaded CI runner some take over 5 s.
vi.setConfig({ testTimeout: 20_000 });

const PARCEL = "48021:11111";
const RING: [number, number][] = [[-97.3, 30.1], [-97.299, 30.1], [-97.299, 30.101], [-97.3, 30.101], [-97.3, 30.1]];
const CARD_HTML = "<!doctype html><html><head><title>Smart Site property</title></head><body><main id=card></main></body></html>";

const CARD: PublicCard = {
  parcelId: PARCEL,
  address: "100 SAMPLE CREEK DR, BASTROP, TX 78602",
  county: "Bastrop",
  city: "BASTROP",
  acres: 1.5,
  zoning: "SF-1",
  floodZone: "X",
  center: [-97.2995, 30.1005],
  outline: { type: "Polygon", coordinates: [RING] },
  facts: [{ group: "Facts on record", rows: [{ label: "Land use", value: "Single family", state: "ok" }] }],
  summary: "A made-up lot.",
  credits: ["Sample credit."],
  canonicalUrl: "https://smartsite.cloud/tx/bastrop/bastrop/100-sample-creek-dr-48021_11111",
};

function fakeStore(): CardKeyStore & { rows: CardShareKey[] } {
  const rows: CardShareKey[] = [];
  return {
    rows,
    async insert(r) { rows.push({ ...r }); },
    async listByOwner(owner) { return rows.filter((r) => r.ownerUserId === owner); },
    async findByHash(h) { return rows.find((r) => r.keyHash === h) ?? null; },
    async revoke(owner, id, at) {
      const r = rows.find((x) => x.id === id && x.ownerUserId === owner && !x.revokedAt);
      if (r) r.revokedAt = at;
      return !!r;
    },
  };
}

function fakeDeps(over: Partial<CardHostDeps> = {}) {
  const calls: Array<{ parcelId: string; overlay: boolean }> = [];
  const keys = fakeStore();
  const deps: CardHostDeps = {
    publicCard: async (id) => (id === PARCEL ? { ok: true, card: CARD } : { ok: false, reason: "not_found" }),
    floodAreas: async () => [],
    siteModel: async (parcelId, _offset, overlay) => {
      calls.push({ parcelId, overlay });
      return { content: [{ type: "text", text: "ok" }], structuredContent: { overlay } };
    },
    studyHeadline: async () => ({ storms: [{ years: 100, inches: 12.5, deepestFt: 2.1, pondedSqFt: 900 }], floorFt: 420.5, catchmentAcres: 7 }),
    fullRead: async () => null,
    floodMap: async (parcelId) => ({ content: [{ type: "text", text: "ok" }], structuredContent: { parcelId, state: "ready" } }),
    floodReport: async () => Buffer.from("%PDF-1.7 sample"),
    permitPlansUrl: "",
    keys,
    cardHtml: () => CARD_HTML,
    ...over,
  };
  return { deps, calls, keys };
}

function appWith(deps: CardHostDeps) {
  const app = express();
  registerCardHost(app, deps);
  return app;
}

const call = (base: string, path: string, name: string, args: Record<string, unknown> = { parcelId: PARCEL }) =>
  fetch(`${base}${path}/call`, { method: "POST", headers: { "Content-Type": "text/plain" }, body: JSON.stringify({ name, arguments: args }) });

function expectCardHeaders(res: Response) {
  expect(res.headers.get("content-security-policy")).toBe(
    "frame-ancestors https://naevus.io https://*.naevus.io https://smartsite.cloud https://www.smartsite.cloud https://centexblueprint.net https://www.centexblueprint.net",
  );
  expect(res.headers.get("x-content-type-options")).toBe("nosniff");
  expect(res.headers.get("set-cookie")).toBeNull();
  expect(res.headers.get("x-frame-options")).toBeNull();
}

describe("card host: pages and headers", () => {
  it("serves the public card with the framing, sniffing, cache and no-cookie headers", async () => {
    const { deps, keys } = fakeDeps();
    const { key } = await mintCardKey(keys, { ownerUserId: "u1", parcelNodeId: PARCEL, includeStudy: false });
    await withHttpServer(appWith(deps), async (base) => {
      const pub = await fetch(`${base}/card/p/${PARCEL}`);
      expect(pub.status).toBe(200);
      expectCardHeaders(pub);
      expect(pub.headers.get("cache-control")).toBe("private, max-age=300");
      expect(pub.headers.get("content-type")).toContain("text/html");
      const html = await pub.text();
      expect(html).toContain("__ssCardHost");
      expect(html).toContain('"channel":"public"');
      expect(html).toContain(`"shareUrl":"${CARD.canonicalUrl}"`);

      // ?frame=envelope: the Naevus envelope's sandboxed (opaque-origin) page can frame it, so no frame-ancestors.
      const keyed = await fetch(`${base}/card/k/${key}?frame=envelope`);
      expect(keyed.headers.get("content-security-policy")).toBeNull();
      expect(keyed.headers.get("x-frame-options")).toBeNull();
      expect(keyed.headers.get("set-cookie")).toBeNull();
      expect(keyed.headers.get("cache-control")).toBe("private, no-store");
      expect(await keyed.text()).toContain('"channel":"envelope"');
      const plainKey = await fetch(`${base}/card/k/${key}`);
      expectCardHeaders(plainKey);
      expect(await plainKey.text()).toContain('"channel":"public"');
      // the public path too (Nick, 12-27), view only, and never with the page's lot bar
      const pubEnv = await fetch(`${base}/card/p/${PARCEL}?frame=envelope&in=page`);
      expect(pubEnv.headers.get("content-security-policy")).toBeNull();
      const pubEnvHtml = await pubEnv.text();
      expect(pubEnvHtml).toContain('"channel":"envelope"');
      expect(pubEnvHtml).not.toContain('"hostPage":true');
      // every other request keeps the list
      expectCardHeaders(await fetch(`${base}/card/p/${PARCEL}?in=page`));

      const missing = await fetch(`${base}/card/p/48021:99999`);
      expect(missing.status).toBe(404);
      expectCardHeaders(missing);
      expect(missing.headers.get("cache-control")).toBe("no-store");
    });
  });

  it("takes the frame list from SS_CARD_FRAME_ANCESTORS on every framed route", async () => {
    const { deps, keys } = fakeDeps();
    const { key } = await mintCardKey(keys, { ownerUserId: "u1", parcelNodeId: PARCEL, includeStudy: true });
    await withHttpServer(appWith(deps), async (base) => {
      try {
        vi.stubEnv("SS_CARD_FRAME_ANCESTORS", "  https://one.test.invalid   https://*.two.test.invalid ");
        const want = "frame-ancestors https://one.test.invalid https://*.two.test.invalid";
        for (const path of [`/card/p/${PARCEL}`, `/card/p/${PARCEL}?in=page`, `/card/k/${key}`, `/card/k/${key}/report/flood.pdf`, "/card/p/48021:99999"]) {
          expect((await fetch(`${base}${path}`)).headers.get("content-security-policy"), path).toBe(want);
        }
        expect((await call(base, `/card/p/${PARCEL}`, "site_model")).headers.get("content-security-policy")).toBe(want);
        expect((await fetch(`${base}/card/k/${key}?frame=envelope`)).headers.get("content-security-policy")).toBeNull();
      } finally {
        vi.unstubAllEnvs();
      }
    });
  });

  it("keeps only https origins in the frame list, and the default when none is left", () => {
    expect(cardFrameAncestors("https://a.example.com:8443 http://b.example.com * https: 'self' https://c.example.com/path https://d.example.com; https://*")).toBe("https://a.example.com:8443");
    for (const value of [undefined, "", "   ", "*", "http://centexblueprint.net"]) expect(cardFrameAncestors(value), String(value)).toBe(DEFAULT_CARD_FRAME_ANCESTORS);
  });

  it("answers 503 when the card bundle is not built", async () => {
    const { PLACEHOLDER_HTML } = await import("../src/property-card-v2/resource.js");
    const { deps } = fakeDeps({ cardHtml: () => PLACEHOLDER_HTML });
    await withHttpServer(appWith(deps), async (base) => {
      expect((await fetch(`${base}/card/p/${PARCEL}`)).status).toBe(503);
    });
  });

  it("escapes payload text placed in the page script and title", async () => {
    const bad = { ...CARD, address: '</script><img src=x onerror=1> "A" ST, BASTROP, TX 78602', summary: "</script>" };
    const { deps } = fakeDeps({ publicCard: async () => ({ ok: true, card: bad }) });
    await withHttpServer(appWith(deps), async (base) => {
      const html = await (await fetch(`${base}/card/p/${PARCEL}`)).text();
      expect(html).not.toContain("</script><img");
      expect(html.match(/<\/script>/g)).toHaveLength(1);
    });
  });
});

describe("card host: Smart Site's own parcel page (?in=page)", () => {
  const payloadOf = (html: string) => JSON.parse(/var payload=(\{.*?\}),callUrl=/s.exec(html)![1]!);

  it("marks the public card: three studies not started, signed out, a sign-in link, nothing priced", async () => {
    const { deps, calls } = fakeDeps();
    await withHttpServer(appWith(deps), async (base) => {
      const payload = payloadOf(await (await fetch(`${base}/card/p/${PARCEL}?in=page`)).text());
      expect(payload.hostPage).toBe(true);
      expect(payload.channel).toBe("public");
      expect(payload.studies.map((s: { kind: string; state: string; usesCredits: boolean }) => [s.kind, s.state, s.usesCredits])).toEqual([
        ["siteplan", "not_started", false],
        ["feasibility", "not_started", false],
        ["flood", "not_started", false],
      ]);
      expect(payload.account).toMatchObject({ signedIn: false, canRun: false });
      const signIn = new URL(payload.account.creditsUrl);
      expect(signIn.origin).toBe("https://smartsite.cloud");
      expect(signIn.searchParams.get("signin")).toBe("1");
      expect(signIn.searchParams.get("returnTo")).toContain(`parcelNodeId=${encodeURIComponent(PARCEL)}`);

      const model = parseProperty(payload)!;
      expect(model.hostPage).toBe(true);
      // the lot bar shows; no More row, and no facts list on the card
      expect(cardParts(model)).toEqual({ lotBar: true, moreRow: false, factsList: false });

      // the page still offers only the site model
      for (const name of ["run_study", "study_status"]) expect((await call(base, `/card/p/${PARCEL}`, name)).status).toBe(403);
      expect(calls).toEqual([]);
    });
  });

  it("leaves bare links and envelopes view only", async () => {
    const { deps, keys } = fakeDeps();
    const { key } = await mintCardKey(keys, { ownerUserId: "u1", parcelNodeId: PARCEL, includeStudy: false });
    await withHttpServer(appWith(deps), async (base) => {
      for (const path of [`/card/p/${PARCEL}`, `/card/p/${PARCEL}?in=other`, `/card/p/${PARCEL}?frame=envelope&in=page`, `/card/k/${key}?frame=envelope`, `/card/k/${key}?frame=envelope&in=page`]) {
        const payload = payloadOf(await (await fetch(`${base}${path}`)).text());
        expect(payload.hostPage, path).toBeUndefined();
        expect(payload.studies, path).toEqual([]);
        expect(payload.account.creditsUrl, path).toBeNull();
        expect(payload.link, path).toBeUndefined();
        expect(cardParts(parseProperty(payload)!), path).toEqual({ lotBar: false, moreRow: false, factsList: true });
      }
    });
  });

  it("gives the parcel page no link extras and no study as ready", async () => {
    const { deps } = fakeDeps();
    await withHttpServer(appWith(deps), async (base) => {
      const payload = payloadOf(await (await fetch(`${base}/card/p/${PARCEL}?in=page`)).text());
      expect(payload.link).toBeUndefined();
      expect(payload.studies.map((s: { state: string }) => s.state)).toEqual(["not_started", "not_started", "not_started"]);
      expect(parseProperty(payload)!.link).toBeNull();
      expect((await call(base, `/card/p/${PARCEL}`, "flood_map")).status).toBe(403);
      expect((await fetch(`${base}/card/p/${PARCEL}/report/flood.pdf`)).status).toBe(404);
    });
  });

  it("ignores hostPage off the public channel", () => {
    const base = { v: 2, parcel: { id: PARCEL }, hostPage: true };
    for (const channel of ["envelope", "chat", "web"]) expect(parseProperty({ ...base, channel })!.hostPage, channel).toBe(false);
    expect(cardParts(parseProperty({ ...base, channel: "chat" })!)).toEqual({ lotBar: true, moreRow: true, factsList: false });
  });
});

describe("card host: a shared link (/card/k) is the parcel page's card", () => {
  const payloadOf = (html: string) => JSON.parse(/var payload=(\{.*?\}),callUrl=/s.exec(html)![1]!);
  const states = (p: { studies: { kind: string; state: string }[] }) => p.studies.map((s) => [s.kind, s.state]);

  it("shows the lot bar, asks to sign in for studies not carried, and shares the public card link", async () => {
    const { deps, keys } = fakeDeps();
    const { key } = await mintCardKey(keys, { ownerUserId: "u1", parcelNodeId: PARCEL, includeStudy: false });
    await withHttpServer(appWith(deps), async (base) => {
      const res = await fetch(`${base}/card/k/${key}`);
      expectCardHeaders(res);
      expect(res.headers.get("cache-control")).toBe("private, no-store");
      const payload = payloadOf(await res.text());
      const page = payloadOf(await (await fetch(`${base}/card/p/${PARCEL}?in=page`)).text());
      // the same card as the page, plus the link's own block; Share gives this link, the page its public one
      const { link, shareUrl, ...rest } = payload;
      // the sample houses are the public page's alone: a share link offers none
      const { shareUrl: pageShare, ai: pageAi, ...pageRest } = page;
      expect(rest).toEqual(pageRest);
      expect(pageAi).toBe("none");
      expect(shareUrl).toBe(`https://mcp.smartsite.cloud/card/k/${key}`);
      expect(parseProperty(payload)!.shareUrl).toBe(shareUrl);
      expect(pageShare).toBe(CARD.canonicalUrl);
      expect(link).toEqual({ pdf: {}, buildUrl: page.account.creditsUrl });
      expect(cardParts(parseProperty(payload)!)).toEqual({ lotBar: true, moreRow: false, factsList: false });
      for (const name of ["run_study", "study_status", "get_report", "property_details", "flood_map"]) expect((await call(base, `/card/k/${key}`, name)).status, name).toBe(403);
      const pdf = await fetch(`${base}/card/k/${key}/report/flood.pdf`);
      expect(pdf.status).toBe(404);
      expect(await pdf.text()).toContain("report_not_on_this_link");
    });
  });

  it("opens a carried flood study as ready, with its map and PDF", async () => {
    const { deps, keys } = fakeDeps();
    const { key } = await mintCardKey(keys, { ownerUserId: "u1", parcelNodeId: PARCEL, includeStudy: true });
    await withHttpServer(appWith(deps), async (base) => {
      const payload = payloadOf(await (await fetch(`${base}/card/k/${key}`)).text());
      expect(states(payload)).toEqual([["siteplan", "not_started"], ["feasibility", "not_started"], ["flood", "ready"]]);
      expect(payload.studyShared).toBe(true);
      const model = parseProperty(payload)!;
      expect(model.studies.flood.state).toBe("ready");
      expect(model.link!.pdf.flood).toBe(`https://mcp.smartsite.cloud/card/k/${key}/report/flood.pdf`);
      expect(model.link!.pdf.siteplan).toBeUndefined();
      expect((await call(base, `/card/k/${key}`, "flood_map")).status).toBe(200);
      expect((await call(base, `/card/k/${key}`, "flood_map", { parcelId: "48021:22222" })).status).toBe(403);
      // inside an envelope the same key stays view only
      const envelope = payloadOf(await (await fetch(`${base}/card/k/${key}?frame=envelope`)).text());
      expect(envelope.link).toBeUndefined();
      expect(envelope.hostPage).toBeUndefined();
      expect(envelope.studies).toEqual([]);
    });
  });

  it("serves the carried PDF without a sign-in until the key is revoked", async () => {
    const report = vi.fn(async () => Buffer.from("%PDF-1.7 sample"));
    const { deps, keys } = fakeDeps({ floodReport: report });
    const { key, row } = await mintCardKey(keys, { ownerUserId: "u1", parcelNodeId: PARCEL, includeStudy: true });
    await withHttpServer(appWith(deps), async (base) => {
      const res = await fetch(`${base}/card/k/${key}/report/flood.pdf`);
      expect(res.status).toBe(200);
      expectCardHeaders(res);
      expect(res.headers.get("content-type")).toBe("application/pdf");
      expect(res.headers.get("content-disposition")).toMatch(/^attachment; filename="[^"]+\.pdf"$/);
      expect(res.headers.get("cache-control")).toBe("private, no-store");
      expect(await res.text()).toBe("%PDF-1.7 sample");
      expect(report).toHaveBeenCalledWith(PARCEL);
      await keys.revoke("u1", row.id, new Date());
      expect((await fetch(`${base}/card/k/${key}/report/flood.pdf`)).status).toBe(410);
      expect((await fetch(`${base}/card/k/ck_${"a".repeat(43)}/report/flood.pdf`)).status).toBe(404);
      expect(report).toHaveBeenCalledTimes(1);
    });
  });

  it("answers 503 when the report cannot be read", async () => {
    const { deps, keys } = fakeDeps({ floodReport: async () => null });
    const { key } = await mintCardKey(keys, { ownerUserId: "u1", parcelNodeId: PARCEL, includeStudy: true });
    await withHttpServer(appWith(deps), async (base) => {
      expect((await fetch(`${base}/card/k/${key}/report/flood.pdf`)).status).toBe(503);
    });
  });

  it("shows the permit plans button only when SS_PERMIT_PLANS_URL is an https address", async () => {
    const { deps, keys } = fakeDeps({ permitPlansUrl: undefined });
    const { key } = await mintCardKey(keys, { ownerUserId: "u1", parcelNodeId: PARCEL, includeStudy: false });
    const read = async (base: string, path: string) => parseProperty(payloadOf(await (await fetch(`${base}${path}`)).text()))!.permitPlansUrl;
    await withHttpServer(appWith(deps), async (base) => {
      try {
        for (const [value, want] of [["", null], ["javascript:alert(1)", null], ["http://plans.test.invalid/start", null], ["https://plans.test.invalid/start", "https://plans.test.invalid/start"]] as const) {
          vi.stubEnv("SS_PERMIT_PLANS_URL", value);
          for (const path of [`/card/p/${PARCEL}?in=page`, `/card/k/${key}`]) expect(await read(base, path), `${value} ${path}`).toBe(want);
        }
      } finally {
        vi.unstubAllEnvs();
      }
    });
  });

  const TEMPLATE = "https://plans.test.invalid/services?utm_source=smartsite&utm_medium={medium}&parcel={parcel}&address={address}";

  it("fills the lot view and share link mediums, and offers no button on a bare card or an envelope", async () => {
    const { deps, keys } = fakeDeps({ permitPlansUrl: TEMPLATE });
    const { key } = await mintCardKey(keys, { ownerUserId: "u1", parcelNodeId: PARCEL, includeStudy: false });
    const filled = (medium: string) =>
      `https://plans.test.invalid/services?utm_source=smartsite&utm_medium=${medium}&parcel=48021%3A11111&address=100%20SAMPLE%20CREEK%20DR%2C%20BASTROP%2C%20TX%2078602`;
    await withHttpServer(appWith(deps), async (base) => {
      const read = async (path: string) => payloadOf(await (await fetch(`${base}${path}`)).text());
      expect((await read(`/card/p/${PARCEL}?in=page`)).permitPlansUrl).toBe(filled("lot_view"));
      expect((await read(`/card/k/${key}`)).permitPlansUrl).toBe(filled("share_link"));
      for (const path of [`/card/p/${PARCEL}`, `/card/p/${PARCEL}?frame=envelope&in=page`, `/card/k/${key}?frame=envelope`]) {
        expect((await read(path)).permitPlansUrl, path).toBeUndefined();
      }
    });
  });

  it("encodes the values and leaves the address param out when there is no address", () => {
    const values = { medium: "lot_view" as const, parcel: "48491:R1", address: "7 O'CONNOR & SONS #2 <A>" };
    const url = new URL(permitPlansLink(TEMPLATE, values)!);
    expect(url.searchParams.get("address")).toBe(values.address);
    expect(url.searchParams.get("parcel")).toBe(values.parcel);
    expect([...url.searchParams.keys()]).toEqual(["utm_source", "utm_medium", "parcel", "address"]);
    expect(url.href).toContain("O%27CONNOR%20%26%20SONS%20%232");
    const none = { ...values, address: null };
    expect(permitPlansLink(TEMPLATE, none)).toBe("https://plans.test.invalid/services?utm_source=smartsite&utm_medium=lot_view&parcel=48491%3AR1");
    expect(permitPlansLink("https://p.test.invalid/s?address={address}&parcel={parcel}", none)).toBe("https://p.test.invalid/s?parcel=48491%3AR1");
    expect(permitPlansLink("https://p.test.invalid/s?address={address}", none)).toBe("https://p.test.invalid/s");
    expect(permitPlansLink("https://p.test.invalid/s?a=1&address={address}#top", none)).toBe("https://p.test.invalid/s?a=1#top");
  });

  it("never reads a permit link into a chat or envelope card", () => {
    const base = { v: 2, parcel: { id: PARCEL }, hostPage: true, permitPlansUrl: "https://plans.test.invalid/start" };
    for (const channel of ["envelope", "chat", "web"]) expect(parseProperty({ ...base, channel })!.permitPlansUrl, channel).toBeNull();
    expect(parseProperty({ ...base, channel: "public" })!.permitPlansUrl).toBe(base.permitPlansUrl);
  });
});

describe("card host: the page's tools", () => {
  it("offers only the site model; paid tools and everything else are refused without running", async () => {
    const { deps, calls } = fakeDeps();
    await withHttpServer(appWith(deps), async (base) => {
      for (const name of ["run_study", "get_report", "licensed_item", "property_details", "terrain_file", "study_status", "flood_map", "climate_facts", "open_property", "get_smart_site", "__proto__"]) {
        const res = await call(base, `/card/p/${PARCEL}`, name);
        expect(res.status, name).toBe(403);
        expect(res.headers.get("set-cookie")).toBeNull();
      }
      expect(calls).toEqual([]);
      const other = await call(base, `/card/p/${PARCEL}`, "site_model", { parcelId: "48021:22222" });
      expect(other.status).toBe(403);
      expect(calls).toEqual([]);
      const ok = await call(base, `/card/p/${PARCEL}`, "site_model");
      expect(ok.status).toBe(200);
      expect(ok.headers.get("access-control-allow-origin")).toBe("*");
      expect(calls).toEqual([{ parcelId: PARCEL, overlay: false }]);
    });
  });

  it("gives the study overlay only to a key that carries it", async () => {
    const { deps, calls, keys } = fakeDeps();
    const bare = await mintCardKey(keys, { ownerUserId: "u1", parcelNodeId: PARCEL, includeStudy: false });
    const full = await mintCardKey(keys, { ownerUserId: "u1", parcelNodeId: PARCEL, includeStudy: true });
    await withHttpServer(appWith(deps), async (base) => {
      await call(base, `/card/k/${bare.key}`, "site_model");
      await call(base, `/card/k/${full.key}`, "site_model");
    });
    expect(calls.map((c) => c.overlay)).toEqual([false, true]);
  });
});

describe("card host: plain text", () => {
  it("only ?format=text is shared-cached; the edge ignores Vary: Accept, so negotiated answers stay private", async () => {
    const { deps } = fakeDeps();
    await withHttpServer(appWith(deps), async (base) => {
      const explicit = await fetch(`${base}/card/p/${PARCEL}?format=text`);
      expect(explicit.headers.get("content-type")).toBe("text/plain; charset=utf-8");
      expect(explicit.headers.get("x-max-bytes")).toBe("8192");
      expect(explicit.headers.get("cache-control")).toBe("public, max-age=300");
      const negotiated = await fetch(`${base}/card/p/${PARCEL}`, { headers: { Accept: "text/plain" } });
      expect(negotiated.headers.get("cache-control")).toBe("private, max-age=300");
      const html = await fetch(`${base}/card/p/${PARCEL}`);
      expect(html.headers.get("content-type")).toContain("text/html");
      expect(html.headers.get("cache-control")).toBe("private, max-age=300");
    });
  });

  it("states its size cap and carries study figures only for a study key", async () => {
    const { deps, keys } = fakeDeps();
    const full = await mintCardKey(keys, { ownerUserId: "u1", parcelNodeId: PARCEL, includeStudy: true });
    await withHttpServer(appWith(deps), async (base) => {
      const res = await fetch(`${base}/card/p/${PARCEL}`, { headers: { Accept: "text/plain" } });
      expectCardHeaders(res);
      expect(res.headers.get("content-type")).toBe("text/plain; charset=utf-8");
      expect(res.headers.get("x-max-bytes")).toBe("8192");
      expect(res.headers.get("vary")).toBe("Accept");
      const text = await res.text();
      for (const want of ["Address: 100 SAMPLE CREEK DR", "County: Bastrop", "Acres: 1.5", "Zoning: SF-1", "FEMA flood zone: X", "Land use: Single family", CARD.canonicalUrl]) expect(text).toContain(want);
      expect(text).not.toContain("storm");
      const keyed = await (await fetch(`${base}/card/k/${full.key}`, { headers: { Accept: "text/plain" } })).text();
      expect(keyed).toContain("100-year storm, 12.5 in");
      expect(keyed).toContain("Suggested floor: 420.5 ft");
    });
  });

  it("never exceeds the cap", () => {
    const rows = Array.from({ length: 500 }, (_, i) => ({ label: `Fact ${i}`, value: "é".repeat(60), state: "ok" as const }));
    const text = cardFactsText({ ...CARD, facts: [{ group: "g", rows }] }, null);
    expect(Buffer.byteLength(text, "utf8")).toBeLessThanOrEqual(CARD_TEXT_MAX_BYTES);
    expect(text).toContain("(cut to the size limit)");
  });
});

describe("card share keys", () => {
  it("stores the hash only, and a revoked link stops at once", async () => {
    const { deps, keys } = fakeDeps();
    const { key, row } = await mintCardKey(keys, { ownerUserId: "u1", parcelNodeId: PARCEL, includeStudy: true });
    expect(key).toMatch(CARD_KEY_RE);
    expect(row.keyHash).toBe(hashCardKey(key));
    expect(JSON.stringify(keys.rows)).not.toContain(key);
    await withHttpServer(appWith(deps), async (base) => {
      expect((await fetch(`${base}/card/k/${key}`)).status).toBe(200);
      expect(await keys.revoke("someone-else", row.id, new Date())).toBe(false);
      expect((await fetch(`${base}/card/k/${key}`)).status).toBe(200);
      expect(await keys.revoke("u1", row.id, new Date())).toBe(true);
      for (const res of [await fetch(`${base}/card/k/${key}`), await fetch(`${base}/card/k/${key}`, { headers: { Accept: "text/plain" } }), await call(base, `/card/k/${key}`, "site_model")]) {
        expect(res.status).toBe(410);
        expectCardHeaders(res);
      }
      expect((await fetch(`${base}/card/k/ck_${"a".repeat(43)}`)).status).toBe(404);
      expect((await fetch(`${base}/card/k/short`)).status).toBe(404);
    });
  });

  it("tools make, list and revoke the signed-in owner's links only", async () => {
    const keys = fakeStore();
    const deps: CardKeyToolDeps = { keys, studyPaid: async (u) => u === "paid-user", fullReadPaid: async (u) => u === "paid-user", parcelExists: async (id) => (id === PARCEL ? "yes" : "no") };
    const server = new McpServer({ name: "t", version: "0" });
    registerCardKeyTools(server, deps);
    type Handler = (args: unknown, extra: unknown) => Promise<{ content: { text: string }[]; isError?: boolean }>;
    const tools = (server as unknown as { _registeredTools: Record<string, { handler: Handler }> })._registeredTools;
    const as = (userId: string, name: string, args: Record<string, unknown>) =>
      runWithAuth({ userId, email: null, devRole: false }, async () => {
        const out = await tools[name]!.handler(args, {});
        return { ...(JSON.parse(out.content[0]!.text) as Record<string, any>), isError: out.isError === true };
      });

    expect((await as("u1", "create_card_link", { parcelId: "48021:22222" })).status).toBe("not_found");
    expect((await as("u1", "create_card_link", { parcelId: PARCEL, includeStudy: true })).status).toBe("study_not_run");
    expect(keys.rows).toHaveLength(0);
    expect((await as("paid-user", "create_card_link", { parcelId: PARCEL, includeStudy: true })).includeStudy).toBe(true);
    expect(keys.rows[0]!.includeFullRead).toBe(true);
    const made = await as("u1", "create_card_link", { parcelId: PARCEL });
    expect(made.url).toMatch(/^https:\/\/mcp\.smartsite\.cloud\/card\/k\/ck_/);
    expect(made.envelopeUrl).toBe(`${made.url}?frame=envelope`);
    // the Naevus handoff: the key's own id is the read id; the card is a page, so it has no sha256
    expect(made).toMatchObject({ readId: made.id, parcelId: PARCEL, contentType: "text/html", fileName: `property-card-${PARCEL.replace(":", "_")}.html` });
    expect(made.expectedSha256).toBeUndefined();
    expect(made.includesPublicRecordFacts).toBe(false);
    const listed = await as("u1", "list_card_links", {});
    expect(listed.links).toHaveLength(1);
    expect(JSON.stringify(listed)).not.toContain(made.url.split("/").pop());
    expect((await as("paid-user", "revoke_card_link", { id: made.id })).status).toBe("not_found");
    expect((await as("u1", "revoke_card_link", { id: made.id })).status).toBe("ok");
    expect((await as("u1", "list_card_links", {})).links[0].revokedAt).toBeTruthy();
    await expect(tools.list_card_links!.handler({}, {})).rejects.toThrow();
  });
});

/** A 3 x 3 terrain GLB over about 96 x 111 m, the shape the engine's export has. */
function glb(): Buffer {
  const pos: number[] = [];
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) pos.push(c * 48, (2 - r) * 55.5, 100 + r + c);
  const idx: number[] = [];
  for (let r = 0; r < 2; r++) for (let c = 0; c < 2; c++) { const a = r * 3 + c; idx.push(a, a + 3, a + 1, a + 1, a + 3, a + 4); }
  const pb = Buffer.from(new Float32Array(pos).buffer), ib = Buffer.from(new Uint32Array(idx).buffer);
  const bin = Buffer.concat([pb, ib]);
  let jb = Buffer.from(JSON.stringify({
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1 }] }],
    bufferViews: [{ byteOffset: 0, byteStride: 12 }, { byteOffset: pb.length }],
    accessors: [{ bufferView: 0, componentType: 5126, count: 9 }, { bufferView: 1, componentType: 5125, count: idx.length }],
  }));
  if (jb.length % 4) jb = Buffer.concat([jb, Buffer.alloc(4 - (jb.length % 4), 0x20)]);
  const head = Buffer.alloc(20);
  head.writeUInt32LE(0x46546c67, 0); head.writeUInt32LE(2, 4); head.writeUInt32LE(28 + jb.length + bin.length, 8);
  head.writeUInt32LE(jb.length, 12); head.writeUInt32LE(0x4e4f534a, 16);
  const bh = Buffer.alloc(8); bh.writeUInt32LE(bin.length, 0); bh.writeUInt32LE(0x004e4942, 4);
  return Buffer.concat([head, jb, bh, bin]);
}

const lotPoly = { type: "Polygon", coordinates: [RING] };
const floats = (n: number, v: number) => Buffer.from(new Float32Array(n).fill(v).buffer).toString("base64");
const STUDY = {
  data: {
    study: {
      address: "100 SAMPLE CREEK DR, BASTROP, TX 78602",
      parcelRingWgs84: RING,
      catchmentGeoJson: { type: "FeatureCollection", features: [{ type: "Feature", geometry: lotPoly, properties: {} }] },
      drainageZonesGeoJson: { type: "FeatureCollection", features: [{ type: "Feature", geometry: lotPoly, properties: { concentration: 1 } }] },
      flowPaths: [{ coordinates: [[-97.2998, 30.1002], [-97.2992, 30.1008]], strength: 1 }],
      flowExits: [{ lng: -97.299, lat: 30.1, bearingDeg: 90 }],
      reportExtras: { floor: { suggestedFt: 420, pondingFt: 1 }, elevation: { lowFt: 1, highFt: 2 } },
      stats: { catchmentAreaSqFt: 43560 },
      wow: {
        modelGrid: { bbox: { westLng: -97.302, eastLng: -97.297, southLat: 30.098, northLat: 30.103 }, width: 20, height: 20, elevationBase64: floats(400, 101) },
        stormFrames: [{ returnPeriodYears: 100, depthInches: 12.5, deepestWaterFeet: 2, pondingDepthBase64: floats(400, 1), rainfallResultGeoJson: { type: "FeatureCollection", features: [{ type: "Feature", geometry: lotPoly }] } }],
      },
    },
  },
};

function expectNoWater(m: Record<string, any>) {
  expect(m.storms).toEqual([]);
  expect(m.zones).toEqual([]);
  expect(m.paths).toEqual([]);
  expect(m.exits).toEqual([]);
  expect(m.context.wet).toEqual([]);
  expect(m.context.catchment).toEqual([]);
  for (const k of ["floorFt", "floorBasis", "pondingAtLowFt", "catchmentAcres", "soil", "curveNumber"]) expect(m.facts[k], k).toBeNull();
}

describe("bare site model", () => {
  it("is ground and surroundings only, whatever the study holds", async () => {
    const full = await buildSiteModel(PARCEL, "100 Sample", STUDY, glb());
    const bare = await buildSiteModel(PARCEL, "100 Sample", STUDY, glb(), { bare: true });
    if (!full.ok || !bare.ok) throw new Error("not built");
    expect(JSON.parse(full.json).storms).toHaveLength(1);
    const m = JSON.parse(bare.json);
    expectNoWater(m);
    expect(m.glb.length).toBeGreaterThan(0);
    expect(m.context.elev.length).toBeGreaterThan(0);
  });

  afterEach(() => vi.unstubAllGlobals());

  it("is cached apart from the study model, so a public read after an owner's never carries water", async () => {
    const env = { u: process.env.HAUSKA_ENGINE_API_URL, k: process.env.HAUSKA_ENGINE_API_KEY, s: process.env.SMARTSITE_PUBLIC_SITE_URL };
    process.env.HAUSKA_ENGINE_API_URL = "https://engine.test.invalid";
    process.env.HAUSKA_ENGINE_API_KEY = "test";
    process.env.SMARTSITE_PUBLIC_SITE_URL = "https://site.test.invalid";
    const page = `<script id="parcel-page-data" type="application/json">${JSON.stringify({ parcelNodeId: PARCEL, canonicalUrl: CARD.canonicalUrl, card: { address: CARD.address, countyName: "Bastrop", tiles: [], groups: [], map: { center: { lat: 30.1005, lng: -97.2995 }, outline: { geojson: lotPoly } } } })}</script>`;
    vi.stubGlobal("fetch", vi.fn(async (input: string | URL) => {
      const url = String(input);
      if (url.startsWith("https://site.test.invalid")) return new Response(page);
      if (url.includes("/flood-drainage/study")) return Response.json(STUDY);
      if (url.includes("/terrain-export/download")) return new Response(new Uint8Array(glb()));
      return new Response("", { status: 404 });
    }));
    try {
      const read = async (overlay: boolean) => {
        const out = (await siteModelChunk(PARCEL, 0, overlay)).structuredContent as { chunk: string };
        return JSON.parse(out.chunk) as Record<string, any>;
      };
      expect((await read(true)).storms).toHaveLength(1);
      expectNoWater(await read(false));
    } finally {
      for (const [k, v] of [["HAUSKA_ENGINE_API_URL", env.u], ["HAUSKA_ENGINE_API_KEY", env.k], ["SMARTSITE_PUBLIC_SITE_URL", env.s]] as const) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  });
});

describe("shareUrl, public page data and the room label", () => {
  it("builds the public page URL in the pages' own format", () => {
    expect(publicParcelUrl({ parcelId: "48021:72821", county: "Bastrop County", address: "380 WOODLANDS DR, BASTROP, TX 78602" })).toBe(
      "https://smartsite.cloud/tx/bastrop/bastrop/380-woodlands-dr-48021_72821",
    );
    expect(publicParcelUrl({ parcelId: "48453:1", county: null, address: null })).toBe("https://smartsite.cloud/tx/texas/other/parcel-48453_1");
    expect(publicParcelUrl({ parcelId: "12086:1", county: "Miami-Dade", address: null })).toBeNull();
  });

  it("reads the public page and keeps setbacks, drainage and sign-in actions off the card", () => {
    const html = `<script id="parcel-page-data" type="application/json">${JSON.stringify({
      parcelNodeId: PARCEL,
      canonicalUrl: CARD.canonicalUrl,
      card: {
        address: CARD.address,
        countyName: "Bastrop",
        tiles: [{ label: "Zoning", value: "SF-1" }, { label: "Flood", value: "Zone X" }, { label: "Lot", value: "6.48 acres · 282,268 sq ft" }, { label: "Setbacks", value: "10 ft" }],
        groups: [{ title: "g", rows: [{ label: "Drainage", value: "x" }, { label: "Land use", value: "Single family" }] }],
        map: { center: { lat: 30.1, lng: -97.3 }, outline: { geojson: lotPoly } },
      },
      actions: [{ href: "https://smartsite.cloud/sign-in" }],
    })}</script>`;
    const card = parsePublicPage(html, PARCEL)!;
    expect(card).toMatchObject({ acres: 6.48, zoning: "SF-1", floodZone: "X", center: [-97.3, 30.1], city: "BASTROP" });
    expect(JSON.stringify(card)).not.toMatch(/Setbacks|Drainage|sign-in/);
    expect(lotRing(card.outline)).toHaveLength(5);
    expect(parsePublicPage(html, "48021:22222")).toBeNull();
    expect(parsePublicPage("<html></html>", PARCEL)).toBeNull();
  });

  it('names a property "street, city, state"', () => {
    expect(placeLabel({ id: PARCEL, address: "380 WOODLANDS DR, BASTROP, TX 78602", city: "BASTROP" })).toBe("380 Woodlands Dr, Bastrop, TX");
    expect(placeLabel({ id: PARCEL, address: "1204 US 290 W, Elgin, TX 78621", city: "Elgin" })).toBe("1204 US 290 W, Elgin, TX");
    expect(placeLabel({ id: PARCEL, address: PARCEL, city: "" })).toBe(PARCEL);
    const m = parseProperty({ v: 2, parcel: { id: PARCEL, address: CARD.address, city: "BASTROP" }, channel: "public" })!;
    expect(placeLabel(m.parcel)).toBe("100 Sample Creek Dr, Bastrop, TX");
  });
});

describe("export fingerprints", () => {
  it("hashes a streamed body", async () => {
    expect(await sha256OfBody(new Response("%PDF-1.7 x"))).toBe(createHash("sha256").update("%PDF-1.7 x").digest("hex"));
    expect(await sha256OfBody(new Response(""))).toBeNull();
  });

  it("puts expectedSha256 and our media type on a linked terrain file", async () => {
    const prev = process.env.SMARTSITE_FILE_LINK_SECRET;
    process.env.SMARTSITE_FILE_LINK_SECRET = "test-secret";
    const bytes = Buffer.from("solid ground");
    const hex = createHash("sha256").update(bytes).digest("hex");
    // inline: the engine answers the bytes; linked only: a declared size past the inline cap, so they are not read
    const run = (linkOnly: boolean) =>
      executeExportInstrument(
        { parcelNodeId: PARCEL, kind: "terrain", format: "glb", callerTier: "public-paid" },
        {
          loadConfig: () => ({ baseUrl: "https://x.test.invalid", gateToken: "g" }),
          fetchImpl: (async (input: string | URL) =>
            String(input).endsWith("/refresh")
              ? Response.json({})
              : new Response(bytes, {
                  headers: { "content-type": "application/octet-stream", ...(linkOnly ? { "content-length": String(1024 * 1024) } : {}) },
                })) as typeof fetch,
          hashLinked: async () => hex,
        },
      );
    try {
      for (const linkOnly of [false, true]) {
        const out = JSON.parse((await run(linkOnly)).content[0]!.text as string).download;
        expect(out.url).toContain("/files/");
        expect(out.expectedSha256).toBe(hex);
        expect(out.contentType).toBe("model/gltf-binary");
      }
    } finally {
      if (prev === undefined) delete process.env.SMARTSITE_FILE_LINK_SECRET;
      else process.env.SMARTSITE_FILE_LINK_SECRET = prev;
    }
  });
});

describe("the page's tools never pass an owner through", () => {
  it("leaves owner and value fields of a study out of the model and the map layers", async () => {
    const { floodMapLayers } = await import("../src/property-card-v2/flood-map.js");
    const owned = { data: { study: { ...STUDY.data.study, ownerName: "SAMPLE OWNER NAME", marketValue: 511345, receivingParcels: [{ ownerName: "SAMPLE OWNER NAME" }], flowExits: [{ lng: -97.299, lat: 30.1, bearingDeg: 90, ownerName: "SAMPLE OWNER NAME" }] } } };
    const model = await buildSiteModel(PARCEL, "100 Sample", owned, glb());
    if (!model.ok) throw new Error("not built");
    for (const out of [model.json, JSON.stringify(floodMapLayers(owned))]) expect(out).not.toMatch(/SAMPLE OWNER NAME|511,?345|ownerName|marketValue/);
  });
});
