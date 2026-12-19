import type { CoverageCountyWire } from "./wire";
import type { CoverageSnapshot } from "./coverageClient";
import { seedCoverageRegistryForTests } from "./coverageClient";

const TXGIO_URL =
  "https://data.geographic.texas.gov/0fa04328-872e-481c-b453-126a74777593/resources/stratmap25-landparcels";

/** Minimal Anderson County row for L07 acceptance (48001). */
export function andersonRegistryRow(mode: "on" | "off" = "on"): CoverageCountyWire {
  return {
    countyFips: "48001",
    name: "Anderson",
    bbox: { west: -96.15, south: 31.65, east: -95.35, north: 32.2 },
    centroid: { lon: -95.75, lat: 31.92 },
    parcelCount: 100,
    loaded: true,
    oneDoorMode: mode,
    addressSource: "txgio-situs",
    rollSource: null,
    rollYear: null,
    tier: "stratmap-roll",
    routing: "bbox",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
}

export function centralTexasLegacyRows(): CoverageCountyWire[] {
  const on = (fips: string, name: string, bbox: CoverageCountyWire["bbox"], centroid: CoverageCountyWire["centroid"]): CoverageCountyWire => ({
    countyFips: fips,
    name,
    bbox,
    centroid,
    parcelCount: 1,
    loaded: true,
    oneDoorMode: "on",
    addressSource: "txgio-situs",
    rollSource: null,
    rollYear: null,
    tier: "cad-export",
    routing: fips === "48053" ? "fips-only" : "bbox",
    updatedAt: "2026-01-01T00:00:00.000Z",
  });
  return [
    on("48453", "Travis", { west: -98.19, south: 30.01, east: -97.36, north: 30.65 }, { lon: -97.6719, lat: 30.3595 }),
    on("48491", "Williamson", { west: -98.06, south: 30.39, east: -97.14, north: 30.91 }, { lon: -97.7093, lat: 30.5926 }),
    on("48029", "Bexar", { west: -98.82, south: 29.1, east: -98.11, north: 29.77 }, { lon: -98.5324, lat: 29.4775 }),
    on("48021", "Bastrop", { west: -97.55, south: 29.9, east: -96.95, north: 30.45 }, { lon: -97.31, lat: 30.104 }),
    on("48209", "Hays", { west: -98.31, south: 29.74, east: -97.7, north: 30.37 }, { lon: -98.031, lat: 30.058 }),
    on("48091", "Comal", { west: -98.66, south: 29.58, east: -97.99, north: 30.05 }, { lon: -98.278, lat: 29.808 }),
    on("48027", "Bell", { west: -97.94, south: 30.72, east: -97.05, north: 31.42 }, { lon: -97.5432, lat: 31.0744 }),
    on("48309", "McLennan", { west: -97.62, south: 31.23, east: -96.78, north: 31.88 }, { lon: -97.1794, lat: 31.544 }),
    on("48187", "Guadalupe", { west: -98.33, south: 29.35, east: -97.62, north: 29.87 }, { lon: -98.075, lat: 29.6026 }),
    on("48055", "Caldwell", { west: -97.95, south: 29.5, east: -97.3, north: 30.1 }, { lon: -97.62, lat: 29.837 }),
    on("48053", "Burnet", { west: -98.47, south: 30.41, east: -97.82, north: 31.05 }, { lon: -98.2484, lat: 30.6849 }),
  ];
}

export function snapshotFromRows(
  counties: CoverageCountyWire[],
  partial?: Partial<CoverageSnapshot>,
): CoverageSnapshot {
  return {
    ok: true,
    stale: false,
    readAt: "2026-01-01T00:00:00.000Z",
    revision: "test",
    refusalCode: null,
    refusalReason: null,
    counties,
    ...partial,
  };
}

export function installFakeCoverageClient(counties: CoverageCountyWire[]): void {
  seedCoverageRegistryForTests(snapshotFromRows(counties));
}
/**
 * Prod-shaped registry for the served-county gate (12-19): the seven `on` counties; Montgomery loaded
 * but off; Wichita shadow; Bexar and Comal OFF (served only through the legacy set); Bell, Guadalupe,
 * Collin, Harris and El Paso loaded but off (situs rows, no one-door service).
 */
export function servedGateProdRows(): CoverageCountyWire[] {
  const row = (fips: string, name: string, mode: CoverageCountyWire["oneDoorMode"]): CoverageCountyWire => ({
    ...andersonRegistryRow(),
    countyFips: fips,
    name,
    oneDoorMode: mode,
  });
  return [
    row("48021", "Bastrop", "on"),
    row("48053", "Burnet", "on"),
    row("48055", "Caldwell", "on"),
    row("48209", "Hays", "on"),
    row("48309", "McLennan", "on"),
    row("48453", "Travis", "on"),
    row("48491", "Williamson", "on"),
    row("48339", "Montgomery", "off"),
    row("48485", "Wichita", "shadow"),
    row("48029", "Bexar", "off"),
    row("48091", "Comal", "off"),
    row("48027", "Bell", "off"),
    row("48187", "Guadalupe", "off"),
    row("48085", "Collin", "off"),
    row("48201", "Harris", "off"),
    row("48141", "El Paso", "off"),
  ];
}
