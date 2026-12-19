/**
 * The owner-named legacy-served counties (Bexar 48029, Comal 48091; ruling 2026-12-19, "keep Bexar
 * and Comal live"). Served outside the one door until they are onboarded; retire this set then.
 * Dependency-free so every gate can import it. `brokerageTxParcels.LEGACY_SERVED_TX_PARCEL_COUNTIES`
 * must list exactly these (pinned by legacyServedBexarComal.test.ts).
 */
export const LEGACY_SERVED_FIPS: ReadonlySet<string> = new Set(["48029", "48091"]);
