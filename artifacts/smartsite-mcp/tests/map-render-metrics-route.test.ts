import { describe, expect, it, beforeEach, vi } from "vitest";

import { createSmartsiteMcpApp } from "../src/app.js";
import {
  recordMapRenderSent,
  resetMapRenderMetricsForTests,
} from "../src/render-metrics.js";
import { mintMapRenderReportToken } from "../src/seat-metrics-auth.js";
import { withHttpServer } from "./http-helper.js";

describe("map render metrics routes (P-456b)", () => {
  beforeEach(() => {
    resetMapRenderMetricsForTests();
    process.env.SERVICE_API_KEY = "seat-route-key";
  });

  const app = createSmartsiteMcpApp({
    authConfig: {
      workosClientId: "client_test",
      workosIssuer: "https://happy-asteroid-26.authkit.app",
      jwksUri: "https://happy-asteroid-26.authkit.app/oauth2/jwks",
      devMode: false,
    },
  });

  it("refuses GET /internal/map-render-metrics without the seat key", async () => {
    await withHttpServer(app, async (base) => {
      const res = await fetch(`${base}/internal/map-render-metrics`);
      expect(res.status).toBe(401);
    });
  });

  it("returns the same in-process store the recorder writes", async () => {
    recordMapRenderSent("claude.ai", "get_smart_site", "ok");
    await withHttpServer(app, async (base) => {
      const res = await fetch(`${base}/internal/map-render-metrics`, {
        headers: { Authorization: "Bearer seat-route-key" },
      });
      expect(res.status).toBe(200);
      const body = (await res.json()) as {
        hosts: Record<string, { sent: number; unconfirmed: number }>;
      };
      expect(body.hosts["claude.ai"]?.sent).toBe(1);
      expect(body.hosts["claude.ai"]?.unconfirmed).toBe(1);
    });
  });

  it("accepts card report via HMAC report token", async () => {
    const id = recordMapRenderSent("claude.ai", "get_smart_site", "ok");
    const token = mintMapRenderReportToken(id)!;
    await withHttpServer(app, async (base) => {
      const post = await fetch(`${base}/internal/map-render-report`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          correlationId: id,
          reportToken: token,
          outcome: "drawn",
          reasonCode: "ok",
        }),
      });
      expect(post.status).toBe(204);
      const snap = await fetch(`${base}/internal/map-render-metrics`, {
        headers: { Authorization: "Bearer seat-route-key" },
      });
      const body = (await snap.json()) as {
        hosts: Record<string, { drawn: number; unconfirmed: number }>;
      };
      expect(body.hosts["claude.ai"]?.drawn).toBe(1);
      expect(body.hosts["claude.ai"]?.unconfirmed).toBe(0);
    });
  });

  it("accepts the card's text/plain report (a CORS simple request, no preflight)", async () => {
    const id = recordMapRenderSent("claude.ai", "find_parcel", "ok");
    const token = mintMapRenderReportToken(id)!;
    await withHttpServer(app, async (base) => {
      const post = await fetch(`${base}/internal/map-render-report`, {
        method: "POST",
        headers: { "Content-Type": "text/plain;charset=UTF-8" },
        body: JSON.stringify({ correlationId: id, reportToken: token, outcome: "drawn", reasonCode: "ok" }),
      });
      expect(post.status).toBe(204);
      const bad = await fetch(`${base}/internal/map-render-report`, {
        method: "POST",
        headers: { "Content-Type": "text/plain;charset=UTF-8" },
        body: "{not json",
      });
      expect(bad.status).toBe(400);
    });
  });

  it("accepts the card's text/plain probe", async () => {
    const spy = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      await withHttpServer(createSmartsiteMcpApp(), async (base) => {
        const res = await fetch(`${base}/internal/map-render-probe`, {
          method: "POST",
          headers: { "Content-Type": "text/plain;charset=UTF-8" },
          body: JSON.stringify({ v: 1, kind: "empty", tool: "find_parcel", hasContent: false, contentTypes: [], firstTextIsJson: false, hasStructured: true, structuredKeyCount: 1, hasMeta: false, hasOpenai: true, openaiHasToolOutput: false, messagesSeen: 1 }),
        });
        expect(res.status).toBe(204);
      });
    } finally {
      spy.mockRestore();
    }
  });

  describe("POST /internal/map-render-probe", () => {
    const valid = {
      v: 1,
      kind: "empty",
      tool: "find_parcel",
      hasContent: true,
      contentTypes: ["text"],
      firstTextIsJson: false,
      hasStructured: false,
      structuredKeyCount: 0,
      hasMeta: false,
      hasOpenai: false,
      openaiHasToolOutput: false,
      messagesSeen: 1,
    };
    const post = (base: string, body: unknown, raw?: string) =>
      fetch(`${base}/internal/map-render-probe`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: raw ?? JSON.stringify(body),
      });

    it("accepts a valid body with 204, no auth, and logs one validated line", async () => {
      const lines: string[] = [];
      const spy = vi.spyOn(console, "log").mockImplementation((m: unknown) => {
        lines.push(String(m));
      });
      try {
        await withHttpServer(createSmartsiteMcpApp(), async (base) => {
          const res = await post(base, valid);
          expect(res.status).toBe(204);
        });
      } finally {
        spy.mockRestore();
      }
      const logged = lines.map((l) => JSON.parse(l) as Record<string, unknown>).filter((l) => l.event === "map_render.probe");
      expect(logged).toEqual([{ event: "map_render.probe", ...valid }]);
    });

    it("rejects an extra key, a string field, a bad enum, and an oversized body with 400", async () => {
      await withHttpServer(createSmartsiteMcpApp(), async (base) => {
        expect((await post(base, { ...valid, extra: 1 })).status).toBe(400);
        expect((await post(base, { ...valid, messagesSeen: "1" })).status).toBe(400);
        expect((await post(base, { ...valid, tool: "Find Parcel!" })).status).toBe(400);
        expect((await post(base, { ...valid, kind: "drawn" })).status).toBe(400);
        expect((await post(base, { ...valid, contentTypes: ["text", "text"] })).status).toBe(400);
        expect((await post(base, { ...valid, structuredKeyCount: 51 })).status).toBe(400);
        const { hasMeta: _drop, ...missing } = valid;
        expect((await post(base, missing)).status).toBe(400);
        expect((await post(base, [valid])).status).toBe(400);
        expect((await post(base, null, "{not json")).status).toBe(400);
        const big = await post(base, { ...valid, pad: "x".repeat(4000) });
        expect(big.status).toBe(400);
        expect(await big.json()).toEqual({ ok: false });
      });
    });

    it("accepts a v2 probe (key names + text kind) and logs it; rejects bad v2 fields", async () => {
      const v2 = { ...valid, v: 2, structuredKeys: ["answerGuidance", "runId", "draw"], textKind: "parcel" };
      const lines: string[] = [];
      const spy = vi.spyOn(console, "log").mockImplementation((m: unknown) => {
        lines.push(String(m));
      });
      try {
        await withHttpServer(createSmartsiteMcpApp(), async (base) => {
          expect((await post(base, v2)).status).toBe(204);
          expect((await post(base, { ...v2, textKind: null })).status).toBe(204);
          expect((await post(base, { ...v2, structuredKeys: ["has space"] })).status).toBe(400);
          expect((await post(base, { ...v2, structuredKeys: ["a", "a"] })).status).toBe(400);
          expect((await post(base, { ...v2, textKind: "Parcel!" })).status).toBe(400);
          expect((await post(base, { ...valid, structuredKeys: [], textKind: null })).status).toBe(400);
          const { textKind: _t, ...v2missing } = v2;
          expect((await post(base, v2missing)).status).toBe(400);
        });
      } finally {
        spy.mockRestore();
      }
      const logged = lines.map((l) => JSON.parse(l) as Record<string, unknown>).filter((l) => l.event === "map_render.probe");
      expect(logged[0]).toEqual({ event: "map_render.probe", ...v2 });
    });

    it("caps accepted probes at 120 per minute with 429", async () => {
      const spy = vi.spyOn(console, "log").mockImplementation(() => {});
      try {
        await withHttpServer(createSmartsiteMcpApp(), async (base) => {
          for (let i = 0; i < 120; i += 1) {
            expect((await post(base, valid)).status).toBe(204);
          }
          expect((await post(base, valid)).status).toBe(429);
          /* a rejected body does not need a slot to be told no */
          expect((await post(base, { ...valid, extra: 1 })).status).toBe(400);
        });
      } finally {
        spy.mockRestore();
      }
    });
  });
});
