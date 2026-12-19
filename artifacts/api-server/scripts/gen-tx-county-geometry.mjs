#!/usr/bin/env node
/**
 * Generates `data/tx_county_geometry_v1.json`: the routing bbox and centroid
 * for every Texas county in `data/texas_county_roster_v1.json` (254), so a
 * newly loaded county needs no hand-written TX_PARCEL_COUNTIES entry
 * (see src/lib/txParcelCountiesDerived.ts).
 *
 * Provenance (public domain, US Census Bureau, vintage 2023):
 *   bbox     = bounding box of the county polygon in the Cartographic Boundary
 *              file cb_2023_us_county_500k.shp (per-record header box), padded
 *              by PAD degrees each side and rounded to 4 decimals. Routing
 *              boxes are deliberately generous, like the hand-written ones.
 *   centroid = the county's Census internal point (INTPTLAT / INTPTLONG) from
 *              2023_Gaz_counties_national.txt. An interior point, not the
 *              parcel-mass centroid the tuned legacy entries carry; it only
 *              arbitrates overlapping bboxes between served counties.
 *
 * Usage (inputs are downloaded by the operator; nothing is fetched here):
 *   node scripts/gen-tx-county-geometry.mjs <cb_2023_us_county_500k.shp> <2023_Gaz_counties_national.txt>
 *   (the .dbf next to the .shp is read for GEOID)
 *   https://www2.census.gov/geo/tiger/GENZ2023/shp/cb_2023_us_county_500k.zip
 *   https://www2.census.gov/geo/docs/maps-data/data/gazetteer/2023_Gazetteer/2023_Gaz_counties_national.zip
 *
 * Deterministic: same inputs, same bytes (counties sorted by fips).
 */
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const PAD = 0.01;
const here = dirname(fileURLToPath(import.meta.url));
const rosterPath = join(here, "..", "data", "texas_county_roster_v1.json");
const outPath = join(here, "..", "data", "tx_county_geometry_v1.json");

const [shpPath, gazPath] = process.argv.slice(2);
if (!shpPath || !gazPath) {
  console.error("usage: gen-tx-county-geometry.mjs <county.shp> <gazetteer.txt>");
  process.exit(2);
}

const round4 = (n) => Math.round(n * 1e4) / 1e4;

// --- DBF: GEOID per record ------------------------------------------------
const dbf = readFileSync(shpPath.replace(/\.shp$/i, ".dbf"));
const nRecords = dbf.readUInt32LE(4);
const headerLen = dbf.readUInt16LE(8);
const recLen = dbf.readUInt16LE(10);
const fields = [];
for (let off = 32; dbf[off] !== 0x0d; off += 32) {
  fields.push({
    name: dbf.toString("latin1", off, off + 11).replace(/\0.*$/, ""),
    len: dbf[off + 16],
  });
}
const geoids = [];
for (let i = 0; i < nRecords; i++) {
  let p = headerLen + i * recLen + 1;
  const row = {};
  for (const f of fields) {
    row[f.name] = dbf.toString("latin1", p, p + f.len).trim();
    p += f.len;
  }
  geoids.push(row.GEOID);
}

// --- SHP: per-record bbox -------------------------------------------------
const shp = readFileSync(shpPath);
const boxes = new Map();
let pos = 100;
let rec = 0;
while (pos + 8 <= shp.length) {
  const contentLen = shp.readUInt32BE(pos + 4) * 2;
  const type = shp.readInt32LE(pos + 8);
  if (type !== 0) {
    boxes.set(geoids[rec], {
      west: shp.readDoubleLE(pos + 12),
      south: shp.readDoubleLE(pos + 20),
      east: shp.readDoubleLE(pos + 28),
      north: shp.readDoubleLE(pos + 36),
    });
  }
  pos += 8 + contentLen;
  rec++;
}
if (rec !== nRecords) throw new Error(`shp has ${rec} records, dbf ${nRecords}`);

// --- Gazetteer internal points -------------------------------------------
const interior = new Map();
const gaz = readFileSync(gazPath, "utf8").split(/\r?\n/);
const head = gaz[0].split("\t").map((s) => s.trim());
const iGeo = head.indexOf("GEOID");
const iLat = head.indexOf("INTPTLAT");
const iLng = head.indexOf("INTPTLONG");
for (const line of gaz.slice(1)) {
  const c = line.split("\t").map((s) => s.trim());
  if (c[iGeo]) interior.set(c[iGeo], { lat: Number(c[iLat]), lng: Number(c[iLng]) });
}

// --- Join to the roster ---------------------------------------------------
const roster = JSON.parse(readFileSync(rosterPath, "utf8"));
const counties = {};
for (const c of [...roster.counties].sort((a, b) => a.fips.localeCompare(b.fips))) {
  const box = boxes.get(c.fips);
  const pt = interior.get(c.fips);
  if (!box || !pt) throw new Error(`no Census geometry for roster county ${c.fips} ${c.name}`);
  counties[c.fips] = {
    bbox: {
      westLng: round4(box.west - PAD),
      southLat: round4(box.south - PAD),
      eastLng: round4(box.east + PAD),
      northLat: round4(box.north + PAD),
    },
    centroid: { latitude: pt.lat, longitude: pt.lng },
  };
}
const n = Object.keys(counties).length;
if (n !== roster.counties.length) throw new Error("count mismatch");

writeFileSync(
  outPath,
  JSON.stringify(
    {
      schema_version: "tx_county_geometry_v1",
      source:
        "US Census Bureau 2023 cartographic boundary cb_2023_us_county_500k (bbox) and 2023 Gazetteer counties (internal point); public domain",
      generator: "artifacts/api-server/scripts/gen-tx-county-geometry.mjs",
      pad_degrees: PAD,
      county_count: n,
      counties,
    },
    null,
    1,
  ) + "\n",
);
console.log(`wrote ${n} counties to ${outPath}`);
