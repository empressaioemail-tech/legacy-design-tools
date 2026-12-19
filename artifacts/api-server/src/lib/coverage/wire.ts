/**
 * L07 consumer mirror of hauska-engine `services/retrieval-api/src/county-registry/wire.ts`.
 * Do not drift: the retrieval-api `GET /coverage` body matches this contract.
 */

export const COVERAGE_CONTRACT = "hauska-coverage/1" as const;

export type CountyAddressSource = "txgio-situs" | "address-points" | "none";
export type CountyRouting = "bbox" | "fips-only";
export type CountyOneDoorMode = "off" | "shadow" | "on";

export interface CountyRegistryCentroid {
  readonly lon: number;
  readonly lat: number;
}

export interface CountyRegistryBbox {
  readonly west: number;
  readonly south: number;
  readonly east: number;
  readonly north: number;
}

export interface CoverageCountyWire {
  countyFips: string;
  name: string;
  bbox: CountyRegistryBbox | null;
  centroid: CountyRegistryCentroid | null;
  parcelCount: number;
  loaded: boolean;
  oneDoorMode: CountyOneDoorMode | null;
  addressSource: CountyAddressSource | null;
  rollSource: string | null;
  rollYear: number | null;
  tier: string | null;
  routing: CountyRouting | null;
  updatedAt: string;
}

export interface CoverageResponseBody {
  contract: typeof COVERAGE_CONTRACT;
  readAt: string | null;
  stale: boolean;
  counties: CoverageCountyWire[];
  revision: string | null;
  /** Present when the registry could not be read and there is no fresh snapshot. */
  refusal?: { code: string; reason: string };
}