/** "Start in 3D": only a host that asks gets it. Names and places are made up. */
import express from "express";
import { describe, expect, it, vi } from "vitest";

import { registerCardHost, type CardHostDeps } from "../src/card-host/routes.js";
import type { PublicCard } from "../src/card-host/public-card.js";
import { parseProperty } from "../src/card-v2/contract.js";
import { withHttpServer } from "./http-helper.js";

vi.setConfig({ testTimeout: 20_000 });

const PARCEL = "48021:11111";
const CARD: PublicCard = {
  parcelId: PARCEL,
  address: "100 SAMPLE CREEK DR, BASTROP, TX 78602",
  county: "Bastrop",
  city: "BASTROP",
  acres: 1.5,
  zoning: null,
  floodZone: "X",
  center: [-97.2995, 30.1005],
  outline: null,
  facts: [],
  summary: "A made-up lot.",
  credits: [],
  canonicalUrl: "https://smartsite.cloud/tx/bastrop/bastrop/100-sample-creek-dr-48021_11111",
};

const app = () => {
  const deps = {
    publicCard: async () => ({ ok: true, card: CARD }),
    floodAreas: async () => [],
    cardHtml: () => "<!doctype html><html><head><title>Smart Site property</title></head><body></body></html>",
  } as unknown as CardHostDeps;
  const a = express();
  registerCardHost(a, deps);
  return a;
};

describe("start in 3D", () => {
  it("is off unless the payload says so", () => {
    const base = { v: 2, parcel: { id: PARCEL } };
    expect(parseProperty(base)!.startIn3d).toBe(false);
    expect(parseProperty({ ...base, startView: "map" })!.startIn3d).toBe(false);
    expect(parseProperty({ ...base, startView: "3d" })!.startIn3d).toBe(true);
  });

  it("?view=3d on a card page sets it; the plain page does not carry it", async () => {
    await withHttpServer(app(), async (url) => {
      const read = async (path: string) => (await fetch(url + path)).text();
      expect(await read(`/card/p/${PARCEL}?in=page&view=3d`)).toContain('"startView":"3d"');
      expect(await read(`/card/p/${PARCEL}?in=page`)).not.toContain("startView");
      expect(await read(`/card/p/${PARCEL}?view=map`)).not.toContain("startView");
    });
  });
});
