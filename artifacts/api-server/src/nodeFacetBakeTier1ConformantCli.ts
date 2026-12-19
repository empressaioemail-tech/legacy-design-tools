#!/usr/bin/env node
/**
 * F-06 Tier-1 facet bake from conformant-v1 hauska_mcp atoms (publish lane).
 * County-scoped via jurisdiction_tenant + shape (never entity_id prefix alone).
 *
 * 2026-08-28 (OPS-19 A-025, CTX card E): the bake projects the FULL Tier-1
 * facet set the old txgio-keyed bake projected — `baseFacts` from the CAD
 * claim, `zoning` from the same zoning-stamp join on `txgio_parcel` keyed by
 * parcel node id, `envelope` from the same derivation, `facetCoverage` and
 * `provenance` from the same predicates — through the shared assembly in
 * `./lib/nodeFacetTier1Assemble.ts` (import, not a fork). Where a facet has
 * no source for a parcel the key is present with an explicit absence.
 * `shapeSource`, `access` (canonical pair), `publishRunId`, `source` and
 * `facets.base` are kept. Tier 2 is untouched (SS-W16).
 *
 * The parcel join is gated by the same effective block set the old bake
 * uses (coverage-ledger `block` verdicts UNION the seed): in a blocked
 * county a CAD prop_id matched into a divergent TxGIO numbering attaches
 * another parcel's stamp and ring, so the prop_id join is refused. Those
 * counties recover on situs address plus the per-match owner gate
 * (`addressJoinKey` + `resolveAddressLandUse`): a recovered land-use
 * carries `source: cad-roll-address-join`, and a situs-keyed `txgio_parcel`
 * row may write ring, centroid, and zoning stamp. `parcelJoin.state` is
 * `joined-situs` on recovery. Owner never enters a payload
 * (`assertNoOwnerKey` before every write). The seed is not lifted.
 *
 * Coordinates: the ring centroid is written when a ring exists; on conflict
 * the 0,0 sentinel never overwrites a real prior coordinate (the serve's
 * city-limits query point reads it).
 *
 * Usage: --county=<fips> [--prop-ids=a.b.c] [--dry-run] [--page-size=5000]
 *        [--shape=conformant-v1]   (accepted for the publish job; the shape
 *                                   predicate is fixed to conformant-v1)
 * Env: HAUSKA_MCP_DATABASE_URL, DATABASE_URL (or DEPLOYMENT_DATABASE_URL),
 *      PUBLISH_RUN_ID (stamped when set). Prints one JSON summary line.
 */
import pg from "pg";
import { TIER1_ADAPTER_KEY } from "./lib/nodeFacetTier1Constants.js";
import { contentHashForPayload } from "./lib/placeLayerUtils.js";
import { conformantCadCountyWhere } from "./lib/conformantStorePredicate.js";
import {
  accountKeyedBlastRadius,
  assertAccountKeyedBlastRadius,
  partitionAccountKeyedWork,
  planAccountKeyedRetirements,
  type PublishedPairMembership,
  type ServedKeyspace,
} from "./lib/accountKeyedWork.js";
import { normalizeAccessPair } from "./lib/serveGuards.js";
import {
  fetchCountyCadPropertyRoll,
  fetchCountyLandUseByAddress,
  fetchCountyLandUseRoll,
  fetchPriorVintageQuickRefRegister,
  fetchPublishedAccountPairExtracts,
  fetchPublishedAccountPairExtractsByAccount,
  loadLedgerBlockedFips,
  resolveAddressLandUse,
  type CountyCadPropertyRoll,
  type CountyLandUseRoll,
  type PropIdCadPropertyEntry,
} from "./lib/joinIntegrityGate.js";
import {
  addressJoinKey,
  cadAccountNumberStem,
  crosswalkBindCorroborated,
  normalizeSitusAddress,
  parcelCrosswalkJoinKey,
} from "./lib/joinNormalize.js";
import { ringCentroid } from "./lib/nodeFacetBakeTier1.js";
import {
  buildPublishedAccountPair,
  buildPublishedNodeKeyByAccountKey,
  chooseRetirementResolution,
  describeRetirementKeyspaces,
  nodeKeyShapeClass,
  type PublishedAccountPair,
  type PublishedAccountPairRow,
  type RetirementResolution,
} from "./lib/retirementAccountResolution.js";
import { COUNTY_NAMES, effectiveBlockedFips, firstRing } from "./lib/nodeFacetTier1Assemble.js";
import { requireZoningSourceAtStartup } from "./lib/zoningSourceCli.js";
import {
  fetchParcelRowsByGeoIds,
  fetchParcelRowsByPropIds,
  fetchParcelRowsBySitusKeys,
  resolveParcelTableForCounty,
  type ParcelJoinRow,
  type ParcelTableSource,
} from "./lib/nodeFacetTier1ParcelJoin.js";
import {
  assertLandUseAbsenceEarned,
  assertNoOwnerKey,
  assertRequiredLeafStatesEarned,
  assertSitusAddressAbsenceEarned,
  buildConformantTier1Payload,
  CONFORMANT_SHAPE_SOURCE,
  CONFORMANT_TIER1_SOURCE,
  parcelNodeIdFromBody,
  readConformantCadClaim,
  resolveConformantAcreageWithoutRing,
  resolveConformantSitusAddress,
  resolveConformantSitusLocality,
  resolveDeclaredRollTrust,
  TIER1_CONFORMANT_FACET_SCHEMA_VERSION,
  type DeclaredRollTrust,
} from "./lib/nodeFacetBakeTier1Conformant.js";

const PLACE_COORD_SENTINEL = "0.00000";
const JOIN_CHUNK = 5000;
const DEFAULT_PARCEL_TABLE = "txgio_parcel";

function placeKeyForNode(parcelNodeId: string): string {
  return `node:${parcelNodeId}`;
}

function parseArgs(argv: string[]) {
  const county = argv.find((a) => a.startsWith("--county="))?.split("=")[1] ?? "48021";
  const dryRun = argv.includes("--dry-run");
  const propIdsRaw = argv.find((a) => a.startsWith("--prop-ids="))?.split("=")[1];
  const propIds = propIdsRaw
    ? propIdsRaw.split(/[.|+]/).map((s) => s.trim()).filter(Boolean)
    : null;
  const pageSizeRaw = argv.find((a) => a.startsWith("--page-size="))?.split("=")[1];
  const pageSize = pageSizeRaw && Number.isFinite(Number(pageSizeRaw)) && Number(pageSizeRaw) > 0
    ? Number(pageSizeRaw)
    : JOIN_CHUNK;
  return { county, dryRun, propIds, pageSize };
}

function publishRunIdFromEnv(): string | undefined {
  const id = process.env.PUBLISH_RUN_ID?.trim();
  return id || undefined;
}

function rawClaimSitusAddress(body: Record<string, unknown>): string | null {
  const claim = body.claim as Record<string, unknown> | undefined;
  return (claim?.situsAddress as string | undefined) ?? (body.situsAddress as string | undefined) ?? null;
}

/**
 * The claim's situs, classified by the ONE shared predicate
 * (`classifyRawSitusAddress` in lib/serveGuards.ts).
 *
 * `situs` is the value the rest of the payload is built from and is null for
 * BOTH null populations, so it can never carry an unusable string into
 * `facets.base.situsAddress`, the address join key, or the serve guard.
 * `unusable` is the discriminator: set means the claim carried something and
 * it was refused (with the raw value and which rule refused it, so the earned
 * absence can quote it verbatim); null means the claim carried nothing at all.
 *
 * CTX-SITUS-SKIP (2026-09-09) built this to thread a punctuation-only
 * refusal. CTX-B6 (2026-09-10) widened it to street-less strings and moved
 * the predicate out of this file, because the bake, this CLI and the serve
 * guard were three independent answers to one question and the widest of the
 * three was still narrow enough to admit `", TX 78756"` on 146,494 Travis
 * rows.
 *
 * CTX-B6 REOPENED, same day: it also stopped reading the claim FIRST. The
 * claim is not the only source and on Travis it is the stale one -- the
 * declared-vintage `cad_property` row this bake already loads for the dollar
 * facets carries a real street for 139,256 of those 146,494 parcels. The
 * preference rule lives in `resolveConformantSitusAddress` so it is pure and
 * testable; this function is now the call site, not the rule.
 */
function situsForBake(
  body: Record<string, unknown>,
  rollSitus: string | null,
  trust: DeclaredRollTrust,
) {
  return resolveConformantSitusAddress({
    claimRaw: rawClaimSitusAddress(body),
    rollRaw: rollSitus,
    trust,
  });
}

/**
 * The same-parcel gate's verdict for one parcel (P-124 CTX-B7). ONE call site,
 * ONE verdict, used by all four roll-preferring leaves and recorded once on the
 * payload -- because they are all reading the SAME row and a payload where two
 * leaves disagreed about whether that row is this parcel would be incoherent.
 *
 * `claim.taxYear` and `claim.situsZip` come off the atom body; the roll's
 * `taxYear` and `situs_zip` come off the row already loaded for the dollars.
 * No query is added.
 */
function declaredRollTrustFor(
  body: Record<string, unknown>,
  rollEntry: { taxYear?: number | null; situsZip?: string | null } | null,
  rollConsulted: boolean,
  declaredTaxYear: number | null,
): DeclaredRollTrust {
  const claim = readConformantCadClaim(body);
  return resolveDeclaredRollTrust({
    rollAbsent: rollConsulted && rollEntry == null,
    claimTaxYear: claim.taxYear,
    declaredTaxYear,
    claimSitusZip: claim.situsZip,
    rollSitusZip: rollEntry?.situsZip ?? null,
  });
}

/**
 * CTX-RETIRE's rule for a RETIRED (roll-absent) record -- the claim's raw
 * value, trimmed, with NO quality guard, because a retirement declaration must
 * not be gated by the very data-quality symptom that used to make these
 * accounts silently skipped -- now lives in `resolveConformantSitusAddress`
 * (lib/nodeFacetBakeTier1Conformant.ts) as its FIRST branch.
 *
 * It moved because CTX-B6 added a source preference in front of it, and a
 * retired-record rule that sits in one file while the preference sits in
 * another is two implementations of one ordering. The resolver reaches the
 * retired branch before it looks at the declared roll at all, and a test
 * proves that ordering rather than trusting it.
 */

function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/**
 * P-351 (2026-09-18). The served atom populations this run holds, split by the
 * SHAPE of the served key, for writer (b)'s blast-radius instrument.
 *
 * WHY SPLIT BY SHAPE, and not one keyspace. One keyspace would only catch the
 * case where the exclusion emptied EVERY served node. That is not the shape of
 * the failure this program has already had twice: on a county whose served keys
 * are the county's own published account numbers, the exclusion's premise
 * ("missing from the parcel table's prop_id column, therefore a hollow
 * account-keyed node") can be true of every key in ONE numbering system while
 * being false of every key in the other, and then the pass retires a whole
 * served keyspace while the other one survives untouched. Splitting by shape is
 * what makes that population measurable.
 *
 * The name says which numbering system, because the refusal has to say which
 * one is being emptied. Nothing here picks an account or classifies a key for
 * any other purpose: `nodeKeyShapeClass` is the one implementation of that
 * classification and it is only ever read by this instrument.
 */
function buildServedKeyspaces(servedKeys: readonly string[]): ServedKeyspace[] {
  const byClass = new Map<string, Set<string>>();
  for (const raw of servedKeys) {
    const key = raw.trim();
    if (key === "") continue;
    const cls = nodeKeyShapeClass(key);
    const bucket = byClass.get(cls);
    if (bucket) bucket.add(key);
    else byClass.set(cls, new Set([key]));
  }
  const names: Record<string, string> = {
    numeric: "the county's numeric served node keys (the parcel index's own numbering)",
    "r-account":
      "the county's R-account served node keys (the CAD roll's own published account numbers)",
    other: "the county's other-shaped served node keys",
  };
  const out: ServedKeyspace[] = [];
  for (const cls of ["numeric", "r-account", "other"]) {
    const keys = byClass.get(cls);
    if (keys) out.push({ name: names[cls] as string, keys });
  }
  return out;
}

/**
 * Join parcel rows for the node ids' prop ids, keyed by prop_id. A prop id
 * with several features keeps the first by feature_index (deterministic) and
 * is counted so the summary shows it.
 */
async function joinParcelRows(
  neondb: pg.Pool,
  county: string,
  src: ParcelTableSource,
  propIds: string[],
  pageSize: number,
): Promise<{ byPropId: Map<string, ParcelJoinRow>; multiFeature: number }> {
  const byPropId = new Map<string, ParcelJoinRow>();
  const seenMulti = new Set<string>();
  for (const ids of chunk(propIds, pageSize)) {
    const rows = await fetchParcelRowsByPropIds(neondb, county, src, ids, false);
    for (const row of rows) {
      const pid = row.prop_id?.trim();
      if (!pid) continue;
      if (byPropId.has(pid)) {
        seenMulti.add(pid);
        continue;
      }
      byPropId.set(pid, row);
    }
  }
  return { byPropId, multiFeature: seenMulti.size };
}

/**
 * Join parcel rows for normalized situs keys. First feature_index wins on a
 * colliding situs. Used only after the county's prop_id join is refused.
 */
async function joinParcelRowsBySitus(
  neondb: pg.Pool,
  county: string,
  src: ParcelTableSource,
  situsKeys: string[],
  pageSize: number,
): Promise<{ bySitus: Map<string, ParcelJoinRow>; multiFeature: number }> {
  const bySitus = new Map<string, ParcelJoinRow>();
  const seenMulti = new Set<string>();
  for (const keys of chunk(situsKeys, pageSize)) {
    const rows = await fetchParcelRowsBySitusKeys(neondb, county, src, keys);
    for (const row of rows) {
      const key = normalizeSitusAddress(row.situs_address);
      if (!key) continue;
      if (bySitus.has(key)) {
        seenMulti.add(key);
        continue;
      }
      bySitus.set(key, row);
    }
  }
  return { bySitus, multiFeature: seenMulti.size };
}

/**
 * Join parcel rows for the county's published Geographic IDs
 * (`cad_property.property_number` against `txgio_parcel.geo_id`), and the
 * corroborating index on the CAD account number (against
 * `txgio_parcel.prop_id`). P-124 CTX-HAYS-REBIND.
 *
 * TWO INDEXES, ON PURPOSE, BUILT FROM ONE FETCH EACH. The bind is only taken
 * when the two published identifiers name the SAME feature, and two indexes
 * built from two different columns is what makes that a check between
 * independent derivations rather than a field compared with itself.
 *
 * First feature_index wins inside each index, matching both sibling joiners.
 * A geo_id or prop_id carried by several features increments `multiFeature`.
 */
async function joinParcelRowsByCrosswalk(
  neondb: pg.Pool,
  county: string,
  src: ParcelTableSource,
  geoIds: string[],
  accountStems: string[],
  pageSize: number,
): Promise<{
  byGeoId: Map<string, ParcelJoinRow>;
  byAccountStem: Map<string, ParcelJoinRow>;
  multiFeature: number;
}> {
  const byGeoId = new Map<string, ParcelJoinRow>();
  const byAccountStem = new Map<string, ParcelJoinRow>();
  const seenMulti = new Set<string>();
  for (const keys of chunk(geoIds, pageSize)) {
    const rows = await fetchParcelRowsByGeoIds(neondb, county, src, keys);
    for (const row of rows) {
      const key = row.geo_id?.trim();
      if (!key) continue;
      if (byGeoId.has(key)) {
        seenMulti.add(key);
        continue;
      }
      byGeoId.set(key, row);
    }
  }
  // The corroborator, SKIPPED ENTIRELY when the Geographic ID index came back
  // empty. Not an optimisation: a county whose parcel table publishes no
  // geo_id can never produce a bind, and fetching a corroborator for binds
  // that cannot happen would run a several-hundred-thousand-key query to
  // corroborate nothing. Williamson 48491 is exactly that county today
  // (0 non-blank geo_id of 304,298 rows), and its CAD export DOES publish a
  // property number, so this branch is the one that keeps a general change
  // cheap on it rather than merely correct.
  if (byGeoId.size === 0) {
    return { byGeoId, byAccountStem, multiFeature: seenMulti.size };
  }
  // `fetchParcelRowsByPropIds` with the owner column ON, because a
  // crosswalk-bound row must still be able to feed the per-match owner gate
  // the land-use recovery runs rather than bypass it.
  for (const ids of chunk(accountStems, pageSize)) {
    const rows = await fetchParcelRowsByPropIds(neondb, county, src, ids, true);
    for (const row of rows) {
      const key = row.prop_id?.trim();
      if (!key) continue;
      if (byAccountStem.has(key)) continue;
      byAccountStem.set(key, row);
    }
  }
  return { byGeoId, byAccountStem, multiFeature: seenMulti.size };
}

async function main() {
  await requireZoningSourceAtStartup("node-facet-bake-t1-conformant");
  const { county, dryRun, propIds, pageSize } = parseArgs(process.argv.slice(2));
  const mcpUrl = process.env.HAUSKA_MCP_DATABASE_URL;
  const neondbUrl = process.env.DATABASE_URL ?? process.env.DEPLOYMENT_DATABASE_URL;
  if (!mcpUrl || !neondbUrl) {
    throw new Error("HAUSKA_MCP_DATABASE_URL and DATABASE_URL required");
  }
  const mcp = new pg.Client({ connectionString: mcpUrl, ssl: { rejectUnauthorized: true } });
  const neondb = new pg.Pool({
    connectionString: neondbUrl,
    ssl: { rejectUnauthorized: true },
    max: 2,
  });
  await mcp.connect();
  const where = conformantCadCountyWhere(1);
  const params: Array<string | string[]> = [county];
  let propFilter = "";
  if (propIds?.length) {
    propFilter = ` AND body->'sourceIdentifiers'->>'prop_id' = ANY($2::text[])`;
    params.push(propIds);
  }
  const { rows: cadRows } = await mcp.query(
    `SELECT entity_id, body FROM atoms WHERE ${where}${propFilter}`,
    params,
  );

  // Pass 1: identity. No node id -> no stable key -> never invented.
  let skippedNoNode = 0;
  const work: Array<{ body: Record<string, unknown>; parcelNodeId: string }> = [];
  for (const { body: rawBody } of cadRows) {
    const body = (rawBody ?? {}) as Record<string, unknown>;
    const parcelNodeId = parcelNodeIdFromBody(body, county);
    if (!parcelNodeId) {
      skippedNoNode += 1;
      continue;
    }
    if (propIds && !propIds.includes(parcelNodeId.split(":")[1] ?? "")) {
      continue;
    }
    work.push({ body, parcelNodeId });
  }

  // The parcel join, gated exactly as the old bake gates its prop_id join.
  // Blocked counties refuse prop_id and recover on situs + owner gate.
  const ledgerBlocked = await loadLedgerBlockedFips(neondb);
  const blockedSet = effectiveBlockedFips(ledgerBlocked);
  const joinGateBlocked = blockedSet.has(county);
  const parcelTable = await resolveParcelTableForCounty(neondb, county);
  // P-180 (2026-09-13): durable retirement of the hollow account-keyed nodes.
  // See isAccountKeyedNodeId. Drop them from the work list BEFORE any prepass
  // so nothing keyed off the account's own (wrong) identity is ever built.
  //
  // P-180 wave 6 (2026-09-14): the dropped items are KEPT here, not discarded.
  // They are retired with the current run id after the fact build, in the pass
  // below -- an excluded node is never rewritten, so without that pass it
  // keeps a stale publishRunId the factory verify-walk refuses.
  let excludedAccountKeyed = 0;
  const excludedWork: Array<{ body: Record<string, unknown>; parcelNodeId: string }> = [];
  // P-370. The two counters the run's own summary carries about the county's
  // published pair: the keys it named to a published prop_id (moved back into
  // the fact build), and the keys it did not name (KEPT AND DECLARED, never
  // retired -- see `accountKeyedMembershipVerdict`). Plus the count of keys the
  // pair named to a prop_id THIS county's parcel index does not publish, which
  // is the cross-county collision the county scoping exists for.
  let reachedByPublishedPairCount = 0;
  let declaredNoPublishedIdentifierCount = 0;
  let pairReachedNoPublishedParcel = 0;
  // P-183 (2026-09-14). The same prepass fetch already reads every work id's
  // row from the parcel table's prop_id column -- the membership test the
  // account-keyed exclusion uses. Those rows are the NODES' OWN parcels, so
  // they are kept rather than dropped after their keys are read: they are the
  // geometry source for the coordinate index and for the ring on a
  // gate-blocked county. No extra query, no extra scan.
  let ownPropIdRows = new Map<string, ParcelJoinRow>();
  if (joinGateBlocked && parcelTable) {
    const workIds = [
      ...new Set(
        work.map((w) => w.parcelNodeId.split(":")[1] ?? "").filter(Boolean),
      ),
    ];
    const txgioPresent = await joinParcelRows(
      neondb,
      county,
      parcelTable,
      workIds,
      pageSize,
    );
    ownPropIdRows = txgioPresent.byPropId;
    const txgioPropIds = new Set(txgioPresent.byPropId.keys());
    // P-370 (2026-09-19). THE MEMBERSHIP TEST ASKS THE NODE'S OWN KEYSPACE.
    //
    // The bare-key test above is only the right question in a county whose
    // served keys ARE this table's keys. Williamson is not: staging holds
    // 304,162 R-prefixed prop_ids and ZERO numeric ones for 48491, while the
    // work list carries 319,480 numeric declared-roll keys -- so the bare test
    // excludes a whole served keyspace that is alive, and P-351's refusal (the
    // thing that exists so the 2026-09-17 emptying cannot repeat) turns the
    // county unable to publish instead. The second published identifier is the
    // county's OWN pair read by the ACCOUNT: a work key the pair names to a
    // prop_id THIS county's parcel table publishes is a key a published
    // identifier reaches a published parcel through, so it is not hollow; a key
    // the pair does not name is KEPT AND DECLARED, never retired (the dispatch's
    // third case, and the reason `publishedPair` presence -- not map size -- is
    // the trigger).
    //
    // Asked only for the keys the first arm is about to exclude AND whose shape
    // is the account shape the pair is keyed by, so a county whose exclusion is
    // already empty adds no query and a one-keyspace county asks for nothing.
    // Handed to `partitionAccountKeyedWork` ONLY when the read returned rows:
    // absent, the partition is the pre-P-370 verdict exactly (Hays' measured
    // shape), and the retirement records keep their old text.
    let publishedPair: PublishedPairMembership | undefined;
    const accountKeysToResolve = [
      ...new Set(
        workIds.filter(
          (id) => !txgioPropIds.has(id) && nodeKeyShapeClass(id) === "numeric",
        ),
      ),
    ];
    if (accountKeysToResolve.length > 0) {
      const pairRead = await fetchPublishedAccountPairExtractsByAccount(
        neondb,
        accountKeysToResolve,
      );
      if (pairRead.rows.length > 0) {
        const bySource = new Map<string, Array<{ accountKey: string; nodeKey: string; source: string }>>();
        for (const r of pairRead.rows) {
          const bucket = bySource.get(r.source);
          if (bucket) bucket.push(r);
          else bySource.set(r.source, [r]);
        }
        const byAccount = buildPublishedNodeKeyByAccountKey([...bySource.values()]);
        publishedPair = {
          nodeKeyByAccountKey: byAccount.byAccountKey,
          sources: byAccount.sources,
          // Measured on THIS run's own read of the parcel table, not assumed:
          // the shape classes of the keys the table publishes. A key of a shape
          // the table does not use at all cannot be judged hollow by its absence
          // from it, which is the whole defect; and a key of a shape the table
          // DOES use (Hays) stays judged exactly as it was.
          parcelTableShapeClasses: new Set([...txgioPropIds].map(nodeKeyShapeClass)),
        };
        pairReachedNoPublishedParcel = [...byAccount.byAccountKey.values()].filter(
          (nodeKey) => !txgioPropIds.has(nodeKey),
        ).length;
        console.log(
          `[node-facet-bake-t1-conformant] published account pair for ${county}: ` +
            `${byAccount.byAccountKey.size} of ${accountKeysToResolve.length} account-shaped key(s) ` +
            `the bare-key test would have excluded is named by a published extract ` +
            `(refused no-prop-id=${byAccount.refusedNoNodeKey}, ambiguous=${byAccount.refusedAmbiguous}, ` +
            `disagreement=${byAccount.refusedDisagreement}, sources=${byAccount.sources.join("+")}, ` +
            `absent=${pairRead.sourcesAbsent.join("+") || "none"}); ` +
            `${pairReachedNoPublishedParcel} of those name a prop_id the parcel index does NOT ` +
            `publish, so the county scoping keeps them out of it`,
        );
      }
    }
    const {
      kept,
      excluded,
      reachedByPublishedPair,
      declaredNoPublishedIdentifier,
    } = partitionAccountKeyedWork(work, txgioPropIds, publishedPair);
    reachedByPublishedPairCount = reachedByPublishedPair;
    declaredNoPublishedIdentifierCount = declaredNoPublishedIdentifier;
    excludedAccountKeyed = excluded.length;
    // P-370. SPREAD IS NOT AN APPEND AT THIS SIZE. `excludedWork.push(...excluded)`
    // threw `RangeError: Maximum call stack size exceeded` on staging 2026-09-19
    // at 602,050 work items / 319,480 exclusions -- i.e. in exactly the case this
    // pass exists to refuse, and BEFORE P-351's refusal below could run: the
    // full-county bake died of the append and never reached the guard whose
    // whole reason for being is a whole-keyspace exclusion. A per-item loop is
    // mechanically identical and has no argument-count limit.
    for (const item of excluded) excludedWork.push(item);
    // P-370. What the county's published pair did, printed rather than inferred:
    // the run that holds a pair and reports 0 reached is the run whose second
    // published identifier changed nothing, and the DECLARED count is what says
    // how many keys stayed in the fact build without a resolvable account
    // instead of being retired.
    if (publishedPair != null) {
      console.log(
        `[node-facet-bake-t1-conformant] node's own keyspace for ${county}: ` +
          `${reachedByPublishedPair} work key(s) the bare-key test called account-keyed are ` +
          `named by the county's published pair to a prop_id the parcel index publishes, so ` +
          `they stay in the fact build; ${declaredNoPublishedIdentifier} more are named by no ` +
          `published identifier and are KEPT AND DECLARED rather than retired`,
      );
    }
    // P-351 (2026-09-18). WRITER (b)'s BLAST-RADIUS REFUSAL, in front of the
    // pass rather than in front of the write. P-327 measured that the pre-bake
    // gate cannot reach this pass: it runs INSIDE the bake, after promotion, so
    // a bake run outside the publish job bypasses the gate entirely and this is
    // the only destructive write in the bake with no reachable refusal in front
    // of it. The instrument is set equality, not a tuned percentage: the
    // exclusion's premise ("a work id missing from the parcel table is an
    // account-keyed HOLLOW node") is measured on Hays' five hollow atoms and is
    // false for a county whose SERVED keyspace is not the parcel table's
    // keyspace, where the excluded set can be a whole keyspace. The keyspaces
    // are the served atom populations this run holds, split by key shape,
    // because that split is exactly the Hays/Williamson difference.
    // `workIds` is read BEFORE the partition above and still holds every served
    // key, so the measurement is of the population, not of what survived it.
    const servedKeyspaces = buildServedKeyspaces(workIds);
    const blastRadius = accountKeyedBlastRadius(excluded, servedKeyspaces);
    for (const k of blastRadius.perKeyspace) {
      console.log(
        `[node-facet-bake-t1-conformant] account-keyed exclusion vs served keyspace ` +
          `"${k.name}" for ${county}: ${k.excluded} of ${k.served} served key(s) excluded`,
      );
    }
    assertAccountKeyedBlastRadius(blastRadius);
    // P-370. Same reason as the exclusion append above: `push(...kept)` is an
    // argument list, and 282,569 of them is past the stack's limit.
    work.length = 0;
    for (const item of kept) work.push(item);
  }
  let parcelRows = new Map<string, ParcelJoinRow>();
  let situsRows = new Map<string, ParcelJoinRow>();
  let txgioMultiFeature = 0;
  const addressLandUse = joinGateBlocked
    ? await fetchCountyLandUseByAddress(neondb, county)
    : null;
  // The CAD roll on the prop_id key: the upstream the OLD bake joined, and
  // the reason this bake stopped writing land use at all when the Factory
  // moved the claim to a flat body without propertyUseCode. CAD-to-CAD:
  // seed does NOT apply (seed risk was TxGIO-to-CAD). 48209 and 48491 are
  // clear on this join. Do not re-impose the seed. Join key is prop_id.
  // Not read for a county whose TxGIO parcel join is gate-blocked: that
  // refuse is the cross-namespace gate, and recovery runs on situs address.
  const landUseRoll: CountyLandUseRoll | null = joinGateBlocked
    ? null
    : await fetchCountyLandUseRoll(neondb, county);
  if (landUseRoll) {
    console.log(
      `[node-facet-bake-t1-conformant] cad_property land-use rows for ${county}: ` +
        `${landUseRoll.byPropId.size} (consulted=${landUseRoll.consulted} ` +
        `declaredTaxYear=${landUseRoll.declaredTaxYear ?? "none"})`,
    );
  }
  // Dollar / living / year / legal / exemption: ALWAYS read cad_property.
  // Gate-block is TxGIO-to-CAD and must not starve Hays/Williamson.
  const cadPropertyRoll: CountyCadPropertyRoll = await fetchCountyCadPropertyRoll(
    neondb,
    county,
  );
  console.log(
    `[node-facet-bake-t1-conformant] cad_property dollar-roll rows for ${county}: ` +
      `${cadPropertyRoll.byPropId.size} (consulted=${cadPropertyRoll.consulted} ` +
      `declaredTaxYear=${cadPropertyRoll.declaredTaxYear ?? "none"})`,
  );
  // CTX-HAYS-REBIND (P-124, 2026-09-10). The CROSSWALK bind, built BEFORE the
  // situs prepass because it is the preferred evidence and because its
  // coverage decides how much the address recovery is still asked to do.
  //
  // The key comes off the DECLARED-VINTAGE cad_property row this bake already
  // loaded -- no new query, the same `cadPropertyRoll.byPropId` map the dollar
  // path uses. A county whose export publishes no Geographic ID contributes an
  // empty key list and this whole block is a no-op, which is the entire reason
  // one code path serves Hays and provably does not touch Williamson: that
  // county's parcel table carries ZERO non-blank geo_id (0 of 304,298 rows,
  // measured read-only on staging AND production 2026-09-10). Its CAD export
  // DOES publish a property number, so the key side is not what holds -- the
  // empty index is.
  //
  // AMBIGUITY IS REFUSED, NOT RESOLVED. A property_number claimed by more than
  // one prop_id at the declared vintage cannot identify a parcel, so every
  // account holding it is dropped from the crosswalk and falls back. Measured
  // on Hays: exactly ONE such property_number, on two personal-property
  // accounts, neither of which has a txgio geo_id anyway. The guard does not
  // depend on that staying true.
  let crosswalkByGeoId = new Map<string, ParcelJoinRow>();
  let crosswalkByAccountStem = new Map<string, ParcelJoinRow>();
  const crosswalkKeyByPropId = new Map<string, string>();
  const accountStemByPropId = new Map<string, string>();
  let crosswalkAmbiguousKeys = 0;
  if (joinGateBlocked && parcelTable && cadPropertyRoll.consulted) {
    const propIdsByCrosswalkKey = new Map<string, string[]>();
    for (const [rollPropId, entry] of cadPropertyRoll.byPropId) {
      const key = parcelCrosswalkJoinKey(county, entry.propertyNumber, blockedSet);
      if (key == null) continue;
      const bucket = propIdsByCrosswalkKey.get(key);
      if (bucket) bucket.push(rollPropId);
      else propIdsByCrosswalkKey.set(key, [rollPropId]);
    }
    for (const [key, owners] of propIdsByCrosswalkKey) {
      if (owners.length > 1) {
        crosswalkAmbiguousKeys += 1;
        continue;
      }
      crosswalkKeyByPropId.set(owners[0] as string, key);
    }
    for (const [rollPropId, entry] of cadPropertyRoll.byPropId) {
      if (!crosswalkKeyByPropId.has(rollPropId)) continue;
      const stem = cadAccountNumberStem(entry.quickRefId);
      if (stem != null) accountStemByPropId.set(rollPropId, stem);
    }
    const joined = await joinParcelRowsByCrosswalk(
      neondb,
      county,
      parcelTable,
      [...new Set(crosswalkKeyByPropId.values())],
      [...new Set(accountStemByPropId.values())],
      pageSize,
    );
    crosswalkByGeoId = joined.byGeoId;
    crosswalkByAccountStem = joined.byAccountStem;
    txgioMultiFeature += joined.multiFeature;
    console.log(
      `[node-facet-bake-t1-conformant] crosswalk index for ${county}: ` +
        `${crosswalkKeyByPropId.size} accounts publish a Geographic ID, ` +
        `${crosswalkByGeoId.size} of those resolve a ${parcelTable.table} row, ` +
        `${accountStemByPropId.size} carry a corroborating account number ` +
        `(${crosswalkByAccountStem.size} resolve), ` +
        `${crosswalkAmbiguousKeys} Geographic IDs refused as ambiguous`,
    );
  }

  // P-177 (2026-09-13). ACCOUNT-ATTRIBUTE CROSSWALK, the reverse of the
  // geometry bind above. THE DEFECT THIS CLOSES: every downstream read of
  // `cadPropertyRoll.byPropId.get(propId)` in this file used the ATOM'S OWN
  // bare TxGIO prop_id as the CAD lookup key. For a gate-blocked county that
  // key can coincidentally equal a REAL, UNRELATED CAD PropertyID (P-175
  // overseer review, 2026-09-13: every one of Hays 97651/97652/97653/97657/
  // 97658 is also a real Mesa Verde or Catalina Ln account), so the bake
  // silently served that colliding account's dollars, structural facts and
  // situs under the TxGIO node's own geometry. P-175's own crosswalk fix
  // (above) only ever affected which RING a node draws; it never touched
  // this lookup, which is why the served label and dollars never changed.
  //
  // THE FIX. `effectiveCadPropertyRoll` is `cadPropertyRoll` UNCHANGED for a
  // non-blocked county (this is a strict no-op there: same object
  // reference, zero behaviour change on Bastrop/Caldwell/McLennan/Travis).
  // For a gate-blocked county it is a REMAPPED view, still keyed by the
  // atom's own bare prop_id (so every existing `.byPropId.get(propId)` call
  // site downstream -- the situs-key prepass below, this function's own
  // per-atom loop, and `buildConformantTier1Payload`'s internal lookup --
  // keeps working unmodified), but each key now points at the CAD account
  // the node's OWN published Geographic ID names via the crosswalk, never
  // the bare-number coincidence. A node whose geo_id resolves no account, or
  // whose resolved account's own QuickRefID stem disagrees, gets NO entry:
  // an honest absence downstream (the same "no-roll-row" shape a genuinely
  // retired account already earns), never the colliding account's data.
  let effectiveCadPropertyRoll: CountyCadPropertyRoll = cadPropertyRoll;
  // P-351. THE SECOND MAP, and why there have to be two. This file's own reads
  // (`effectiveCadPropertyRoll`, above) and the builder's read inside
  // `buildConformantTier1Payload` look at the SAME rows but ask for them by
  // DIFFERENT keys, and this is the trap that cost a debug cycle here:
  //
  //   - the CLI asks for the row belonging to a SERVED NODE, so its map is
  //     keyed by the node's own key (`get(propId)`), which is what P-177 built;
  //   - the builder asks for the row belonging to the ACCOUNT it is about to
  //     retire or serve (`get(cadLookupKey)`, and `cadLookupKey` IS
  //     `resolution.accountKey`), because a retirement decision is a decision
  //     about an ACCOUNT.
  //
  // On a two-keyspace county those keys are different strings, so ONE map
  // cannot answer both: a node-keyed map makes the builder's account lookup
  // miss every time and it retires the county; an account-keyed map makes the
  // CLI's node lookups miss and the node loses its situs, ring and geometry.
  // Both maps hold the SAME row objects, so this costs no extra read.
  //
  // A node whose account could not be named gets NO entry in the second map:
  // the builder then looks up nothing, which is what "no account" means.
  const builderRollByAccount = new Map<string, PropIdCadPropertyEntry>();
  let builderCadPropertyRoll: CountyCadPropertyRoll = cadPropertyRoll;
  let accountAttrBound = 0;
  let accountAttrNoAccount = 0;
  let accountAttrCorroborationRefused = 0;
  // P-351. EVERY NODE GETS ONE RESOLUTION, and the resolution is what the
  // retirement arm reads. Two maps leave this block:
  //   `effectiveCadPropertyRoll` -- the declared-roll row (dollars, structural,
  //     legal, exemption, situs) the node's OWN published identifier names, so
  //     a bare-prop_id coincidence can never serve another account's facts; and
  //   `retirementResolutionByPropId` -- what was compared for this node, or the
  //     named reason no account could be named.
  // The second is the one that did not exist before: without it, "the roll has
  // no row at the key I looked up" reached the retirement arm from BOTH a real
  // absence and a lookup that never happened, and on Hays/Williamson it was
  // almost always the second.
  const retirementKeyspaces = describeRetirementKeyspaces(joinGateBlocked);
  const retirementResolutionByPropId = new Map<string, RetirementResolution>();
  const retirementResolvedByPath: Record<string, number> = {};
  const retirementUnresolvedByReason: Record<string, number> = {};
  let publishedAccountPair: PublishedAccountPair | null = null;
  let priorVintageQuickRefTaxYear: number | null = null;
  const bump = (rec: Record<string, number>, key: string): void => {
    rec[key] = (rec[key] ?? 0) + 1;
  };
  if (joinGateBlocked && parcelTable && cadPropertyRoll.consulted) {
    const geoIdToAccountPropId = new Map<string, string>();
    for (const [cadPropId, key] of crosswalkKeyByPropId) {
      geoIdToAccountPropId.set(key, cadPropId);
    }
    const allPropIds = [
      ...new Set(work.map((w) => w.parcelNodeId.split(":")[1] ?? "").filter(Boolean)),
    ];
    const { byPropId: ownGeoIdRows } = await joinParcelRows(
      neondb,
      county,
      parcelTable,
      allPropIds,
      pageSize,
    );
    // The published-identifier indexes, all built from rows ALREADY LOADED --
    // the same roll read that feeds the dollars, so the resolution and the
    // facts can never disagree about which row is which. A published account
    // number the roll carries twice with different accounts is not indexed at
    // all: it goes into the refusal set instead.
    const propertyNumberByAccountPropId = new Map<string, string>();
    const registerPropIdByQuickRefId = new Map<string, string>();
    const refusedRegisterKeys = new Set<string>();
    for (const [rollPropId, entry] of cadPropertyRoll.byPropId) {
      const pn = entry.propertyNumber?.trim() ?? "";
      if (pn !== "") propertyNumberByAccountPropId.set(rollPropId, pn);
      const qr = entry.quickRefId?.trim().toUpperCase() ?? "";
      if (qr === "") continue;
      const existing = registerPropIdByQuickRefId.get(qr);
      if (existing === undefined) registerPropIdByQuickRefId.set(qr, rollPropId);
      else if (existing !== rollPropId) refusedRegisterKeys.add(qr);
    }
    // P-351: the county's OWN published node-key -> account-key pair, read for
    // exactly the node keys this run holds. Refused keys (no account in any
    // extract, one extract ambiguous, two extracts disagreeing) never reach the
    // map; `buildPublishedAccountPair` counts each refusal separately.
    const pairRead = await fetchPublishedAccountPairExtracts(neondb, allPropIds);
    const pairRowsBySource = new Map<string, PublishedAccountPairRow[]>();
    for (const x of pairRead.extracts) {
      const bucket = pairRowsBySource.get(x.source);
      const row: PublishedAccountPairRow = {
        nodeKey: x.propId,
        accountKey: x.accountPropId,
        source: x.source,
      };
      if (bucket) bucket.push(row);
      else pairRowsBySource.set(x.source, [row]);
    }
    publishedAccountPair = buildPublishedAccountPair([...pairRowsBySource.values()]);
    // P-351: the PRIOR declared vintage's published account-number register,
    // read for IDENTITY ONLY, for the one case the declared roll cannot answer:
    // an account that has LEFT the roll cannot be named off the roll.
    const prior = await fetchPriorVintageQuickRefRegister(neondb, county);
    priorVintageQuickRefTaxYear = prior.taxYear;
    const priorRegisterByQuickRefId = new Map<
      string,
      { propId: string; propertyNumber: string | null }
    >();
    const refusedPriorRegisterKeys = new Set<string>();
    for (const [qr, v] of prior.byQuickRefId) {
      const existing = priorRegisterByQuickRefId.get(qr);
      if (existing === undefined) priorRegisterByQuickRefId.set(qr, v);
      else if (existing.propId !== v.propId) refusedPriorRegisterKeys.add(qr);
    }
    const remapped = new Map<string, PropIdCadPropertyEntry>();
    for (const propId of allPropIds) {
      const ownGeoId = ownGeoIdRows.get(propId)?.geo_id ?? null;
      const resolution = chooseRetirementResolution({
        nodeKey: propId,
        countyFips: county,
        blocked: true,
        nodeGeoId: ownGeoId,
        geoIdToAccountPropId,
        accountStemByPropId,
        propertyNumberByAccountPropId,
        registerPropIdByQuickRefId,
        refusedRegisterKeys,
        priorRegisterByQuickRefId,
        refusedPriorRegisterKeys,
        keyspaces: retirementKeyspaces,
        ...(publishedAccountPair ? { publishedPair: publishedAccountPair } : {}),
      });
      retirementResolutionByPropId.set(propId, resolution);
      if (resolution.status === "resolved" && resolution.path != null) {
        bump(retirementResolvedByPath, resolution.path);
      } else if (resolution.reason != null) {
        bump(retirementUnresolvedByReason, resolution.reason);
      }
      // The three crosswalk counters keep their exact former meaning: they are
      // the GEO BIND's own outcomes, now read off the resolution instead of a
      // second call to the same function.
      if (resolution.path === "crosswalk-geo-id-bind") accountAttrBound += 1;
      else if (resolution.reason === "no-account-publishes-it") accountAttrNoAccount += 1;
      else if (
        resolution.reason === "corroboration-refused" ||
        resolution.reason === "contradicted-by-node-identifier"
      ) {
        accountAttrCorroborationRefused += 1;
      }
      // A prior-vintage account is by construction NOT on the declared roll, so
      // its prop_id is never read as a declared-roll row -- that is what
      // `accountOnDeclaredRoll === false` says, and reading it here would be
      // reading whatever unrelated row sits at the same number.
      if (resolution.accountOnDeclaredRoll === false) continue;
      const entry = resolution.accountKey
        ? (cadPropertyRoll.byPropId.get(resolution.accountKey) ?? null)
        : null;
      if (entry) {
        remapped.set(propId, entry);
        // The second map, keyed the way the BUILDER asks (see above). Two nodes
        // naming the same account share one entry here, which is correct: both
        // are served, or retired, from that one account's row.
        if (resolution.accountKey != null) builderRollByAccount.set(resolution.accountKey, entry);
      }
    }
    effectiveCadPropertyRoll = {
      byPropId: remapped,
      declaredTaxYear: cadPropertyRoll.declaredTaxYear,
      consulted: cadPropertyRoll.consulted,
    };
    builderCadPropertyRoll = {
      byPropId: builderRollByAccount,
      declaredTaxYear: cadPropertyRoll.declaredTaxYear,
      consulted: cadPropertyRoll.consulted,
    };
    console.log(
      `[node-facet-bake-t1-conformant] account-attribute crosswalk for ${county}: ` +
        `bound=${accountAttrBound}, no-crosswalk-account=${accountAttrNoAccount}, ` +
        `corroboration-refused=${accountAttrCorroborationRefused} ` +
        "(a bound row takes its situs, dollars, structural facts and legal/exemption data " +
        "from the account its own published Geographic ID names; a node with no bound " +
        "account earns an honest absence, never the bare-prop_id-matched account)",
    );
    // P-351. The resolution lines, on stdout for every run, for the reason every
    // other counter in this bake is: a path that stops being taken and a
    // refusal that starts being taken are both silent otherwise, and this row's
    // whole defect was a population that could not be seen from the outside.
    console.log(
      `[node-facet-bake-t1-conformant] retirement resolution for ${county}: ` +
        `${JSON.stringify(retirementResolvedByPath)} resolved, ` +
        `${JSON.stringify(retirementUnresolvedByReason)} unresolved, of ${allPropIds.length} ` +
        `served node key(s); published pair sources=${
          publishedAccountPair ? publishedAccountPair.sources.join("+") || "none" : "unread"
        } ` +
        `(refused: no-account=${publishedAccountPair?.refusedNoAccount ?? 0}, ` +
        `ambiguous=${publishedAccountPair?.refusedAmbiguous ?? 0}, ` +
        `disagreement=${publishedAccountPair?.refusedDisagreement ?? 0}), ` +
        `prior declared vintage for identity-only account naming=${
          priorVintageQuickRefTaxYear ?? "none"
        }, declared register accounts=${registerPropIdByQuickRefId.size} ` +
        `(refused ambiguous=${refusedRegisterKeys.size}), ` +
        `resolved rows bound to a declared-roll account=${remapped.size} ` +
        `(builder account-keyed rows=${builderRollByAccount.size}) ` +
        "(a node whose account cannot be named is NOT retired and says so in its payload)",
    );
  } else if (joinGateBlocked) {
    // A gate-blocked county whose declared roll was not consulted gets no
    // resolution at all, and the builder's fallback then behaves exactly as it
    // did before this card. Said out loud rather than left to inference.
    console.log(
      `[node-facet-bake-t1-conformant] retirement resolution for ${county}: NOT RUN ` +
        `(declared cad_property roll consulted=${cadPropertyRoll.consulted}, ` +
        `parcelTable=${parcelTable ? parcelTable.table : "none"}); the arm falls back to ` +
        "its pre-P-351 behaviour for this run",
    );
  }

  if (joinGateBlocked && parcelTable) {
    const situsKeys = [
      ...new Set(
        work
          .map((w) => {
            // CTX-B6: `situs` is already null for every value the predicate
            // refused, so an unusable value can no longer become a join key.
            // That matters: normalizeSitusAddress(", TX 78756") is "TX78756",
            // a key every parcel in that ZIP would collide on, and the situs
            // join keeps the FIRST feature_index on a collision.
            //
            // The declared-roll situs is preferred here too, and must be: the
            // key this prepass builds has to be the key the per-row loop below
            // then looks up, or the recovery join silently misses every parcel
            // whose situs changed source. Same resolver, same inputs.
            const propId = w.parcelNodeId.split(":")[1] ?? "";
            // P-177: effectiveCadPropertyRoll, not cadPropertyRoll -- this key
            // building must use the same crosswalk-corrected entry the main
            // loop below will look up, or the recovery join is keyed off the
            // colliding account's own (wrong) situs address.
            const rollEntry = effectiveCadPropertyRoll.byPropId.get(propId) ?? null;
            const { situs, unusable } = situsForBake(
              w.body,
              rollEntry?.situsAddress ?? null,
              // CTX-B7: the SAME gate the per-row loop applies. If this prepass
              // used a different verdict, the key it builds would not be the
              // key the loop then looks up and the recovery join would silently
              // miss every parcel the gate refused.
              declaredRollTrustFor(
                w.body,
                rollEntry,
                cadPropertyRoll.consulted,
                cadPropertyRoll.declaredTaxYear,
              ),
            );
            if (unusable) return null;
            return addressJoinKey(county, situs, blockedSet);
          })
          .filter((k): k is string => k != null),
      ),
    ];
    const joined = await joinParcelRowsBySitus(
      neondb,
      county,
      parcelTable,
      situsKeys,
      pageSize,
    );
    situsRows = joined.bySitus;
    txgioMultiFeature = joined.multiFeature;
  } else if (!joinGateBlocked && parcelTable) {
    const ids = [...new Set(work.map((w) => w.parcelNodeId.split(":")[1] ?? "").filter(Boolean))];
    const joined = await joinParcelRows(neondb, county, parcelTable, ids, pageSize);
    parcelRows = joined.byPropId;
    txgioMultiFeature = joined.multiFeature;
  }
  const joinTable = parcelTable?.table ?? DEFAULT_PARCEL_TABLE;

  let written = 0;
  let retired = 0;
  // CTX-SITUS-SKIP (2026-09-09): no longer a skip. An on-roll row whose CAD
  // claim's situsAddress is unusable is now WRITTEN, with an earned absence on
  // baseFacts.situsAddress -- these count those rows so the outcome stays
  // countable and visible, never silently absorbed the way `skippedBadSitus`
  // (this counter's old name) was: it incremented for 18,037 rows and was
  // never read by anything that would have caught them.
  //
  // CTX-B6 (2026-09-10): THREE counters, not one. The three populations earn
  // three different absences and a single total would hide which one moved --
  // in particular `situsBlankClaimAbsence` is the population that used to be
  // a bare null and was counted nowhere at all, so a run that turns 22,805
  // silent nulls into 22,805 declared absences must be able to say so.
  let situsPunctuationOnlyAbsence = 0;
  let situsNoStreetAbsence = 0;
  let situsBlankClaimAbsence = 0;
  // CTX-B6 reopened: WHERE the situs came from, counted per run. Without these
  // a re-bake that quietly stopped preferring the declared roll would look
  // identical to one that preferred it, and 139,256 addresses would go back to
  // being absences with nothing in the log to say so.
  let situsFromDeclaredRoll = 0;
  let situsFromClaim = 0;
  let situsRollSupersededClaim = 0;
  // CTX-B7 (2026-09-10). The run-level half of the same-parcel gate. The
  // per-parcel half is `provenance.declaredRollTrust` and
  // `provenance.declaredRollRefused`; these are what make a re-bake that
  // silently stopped refusing visible in one log line instead of only on the
  // rows nobody re-reads. `*RefusedByGate` counts a USABLE roll value the gate
  // would not let win, which is the number that must not quietly go to zero.
  const trustCounts: Record<DeclaredRollTrust, number> = {
    "no-roll-row": 0,
    "same-vintage": 0,
    "zip-corroborated": 0,
    "zip-conflict": 0,
    uncorroborated: 0,
  };
  let situsRollRefusedByGate = 0;
  let cityFromDeclaredRoll = 0;
  let citySupersededClaim = 0;
  let cityRollRefusedByGate = 0;
  let zipFromDeclaredRoll = 0;
  let zipSupersededClaim = 0;
  let zipRollRefusedByGate = 0;
  let acreageFromDeclaredRoll = 0;
  let acreageRollRefusedByGate = 0;
  let skippedBadAccess = 0;
  let txgioJoined = 0;
  let txgioNoRow = 0;
  // P-183. How many gate-blocked rows took their geometry from the node's OWN
  // row rather than from a CAD-keyed one. Zero on every non-blocked county by
  // construction, and on a blocked county it is the number that must be
  // non-zero for the records to be drawing their own parcels.
  let ownPropIdGeometry = 0;
  // CTX-HAYS-REBIND. Four counters, not one, because a single "crosswalk
  // worked" number could not tell a run that bound 115,035 parcels from one
  // that bound none and refused none because the column was never ingested.
  // `crosswalkCorroborationRefused` is the one that must not go quiet: it
  // counts a bind the two published identifiers DISAGREED about.
  let crosswalkBound = 0;
  let crosswalkNoKey = 0;
  let crosswalkKeyNoParcel = 0;
  let crosswalkCorroborationRefused = 0;
  const facetHits = { landUse: 0, acreage: 0, zoning: 0, envelopeDerived: 0 };
  const landUseOrigins = {
    claim: 0,
    cadPropertyPropIdJoin: 0,
    addressJoin: 0,
    absentVerified: 0,
    lookupFailed: 0,
  };
  const publishRunId = publishRunIdFromEnv();
  const nowIso = new Date().toISOString();
  const countyName = COUNTY_NAMES[county] ?? county;

  for (const { body, parcelNodeId } of work) {
    let access: { discoverability: string; entitlement: string };
    let accessNormalizedFrom: string | null = null;
    try {
      ({ access, normalizedFrom: accessNormalizedFrom } = normalizeAccessPair(body.access));
    } catch {
      skippedBadAccess += 1;
      continue;
    }
    const propId = parcelNodeId.split(":")[1] ?? "";
    // CTX-RETIRE (2026-09-09): the SAME miss that starves baseFacts.cadRoll
    // below -- this prop_id has no row anywhere in the declared-vintage
    // cad_property roll -- means the account is not on the current roll.
    // Retired records take a situs read that is never gated by punctuation
    // quality: an honest retirement declaration must not depend on whether
    // the stale claim happens to carry a well-formed address.
    // CTX-B6 (reopened): the situs comes from the DECLARED-VINTAGE roll when
    // that row carries a usable one, then the claim, then an earned absence.
    // `rollEntry` is the exact row the dollar facets below already use --
    // `cadPropertyRoll.byPropId` was loaded once before this loop, so this
    // costs no query. Only one column had to be added to that existing SELECT.
    //
    // `situsForRetiredBake` still exists and is still the rule for a
    // roll-absent record, but the branch now lives inside the resolver so the
    // ordering (retired BEFORE any preference) cannot drift between this call
    // site and the prepass above.
    //
    // CTX-B7 (2026-09-10): and the preference is now GATED on that roll row
    // being provably THIS parcel. `rollAbsent` folded into the trust verdict --
    // `no-roll-row` IS the retired state, so there is one verdict rather than a
    // boolean beside an enum that could disagree with it.
    //
    // P-177 (2026-09-13): effectiveCadPropertyRoll, not cadPropertyRoll. See
    // the account-attribute crosswalk block above this loop -- on a
    // non-blocked county this is the identical object (no behaviour change);
    // on a gate-blocked county `.byPropId.get(propId)` now returns the
    // account the node's own published Geographic ID names via the
    // crosswalk, never the bare-number coincidence.
    const rollEntry = effectiveCadPropertyRoll.consulted
      ? (effectiveCadPropertyRoll.byPropId.get(propId) ?? null)
      : null;
    const declaredRollTrust = declaredRollTrustFor(
      body,
      rollEntry,
      cadPropertyRoll.consulted,
      cadPropertyRoll.declaredTaxYear,
    );
    trustCounts[declaredRollTrust] += 1;
    const resolvedSitus = situsForBake(
      body,
      rollEntry?.situsAddress ?? null,
      declaredRollTrust,
    );
    const situs = resolvedSitus.situs;
    const situsUnusable = resolvedSitus.unusable;
    if (resolvedSitus.refusedRollValue != null) situsRollRefusedByGate += 1;
    // CTX-B7. The two sibling locality leaves and the acreage-without-a-ring,
    // decided by the SAME row and the SAME gate.
    const claimForLocality = readConformantCadClaim(body);
    const situsCityResolved = resolveConformantSitusLocality({
      claimRaw: claimForLocality.situsCity,
      rollRaw: rollEntry?.situsCity ?? null,
      trust: declaredRollTrust,
    });
    const situsZipResolved = resolveConformantSitusLocality({
      claimRaw: claimForLocality.situsZip,
      rollRaw: rollEntry?.situsZip ?? null,
      trust: declaredRollTrust,
    });
    const acreageResolved = resolveConformantAcreageWithoutRing({
      claimLandAcres: claimForLocality.landAcres,
      rollLandAcres: rollEntry?.landAcres ?? null,
      trust: declaredRollTrust,
    });
    if (situsCityResolved.origin === "declared-roll") {
      cityFromDeclaredRoll += 1;
      if (situsCityResolved.supersededClaimValue != null) citySupersededClaim += 1;
    }
    if (situsCityResolved.refusedRollValue != null) cityRollRefusedByGate += 1;
    if (situsZipResolved.origin === "declared-roll") {
      zipFromDeclaredRoll += 1;
      if (situsZipResolved.supersededClaimValue != null) zipSupersededClaim += 1;
    }
    if (situsZipResolved.refusedRollValue != null) zipRollRefusedByGate += 1;
    if (acreageResolved.origin === "declared-roll") acreageFromDeclaredRoll += 1;
    if (acreageResolved.refusedRollAcres != null) acreageRollRefusedByGate += 1;
    if (resolvedSitus.origin === "declared-roll") {
      situsFromDeclaredRoll += 1;
      if (resolvedSitus.supersededClaimValue != null) situsRollSupersededClaim += 1;
    } else if (resolvedSitus.origin === "claim") {
      situsFromClaim += 1;
    } else if (resolvedSitus.origin === "none") {
      if (situsUnusable == null) {
        // Neither source carried anything. This wrote a bare null until
        // 2026-09-10 and now earns claimLeafAbsence in the builder.
        situsBlankClaimAbsence += 1;
      } else if (situsUnusable.reason === "punctuation-only") {
        // Previously: skippedBadSitus += 1; continue -- the row was never
        // written and its snapshot stayed frozen forever. Now: write it, with
        // an earned absence on baseFacts.situsAddress naming why (P-124
        // CTX-SITUS-SKIP). A bad situs is a fact about one leaf, not a reason
        // to discard every other correct fact this row carries.
        situsPunctuationOnlyAbsence += 1;
      } else {
        situsNoStreetAbsence += 1;
      }
    }
    const propIdRow = joinGateBlocked ? null : (parcelRows.get(propId) ?? null);
    // CTX-HAYS-REBIND. The crosswalk bind, decided per row from the county's
    // own two published identifiers. Every outcome is counted, including the
    // three ways it declines, so a run cannot report silence as success.
    let crosswalkRow: ParcelJoinRow | null = null;
    if (joinGateBlocked) {
      const key = crosswalkKeyByPropId.get(propId) ?? null;
      if (key == null) {
        crosswalkNoKey += 1;
      } else {
        const offered = crosswalkByGeoId.get(key) ?? null;
        if (offered == null) {
          crosswalkKeyNoParcel += 1;
        } else {
          const stem = accountStemByPropId.get(propId) ?? null;
          const stemRow = stem != null ? (crosswalkByAccountStem.get(stem) ?? null) : null;
          if (
            crosswalkBindCorroborated(
              offered.feature_index,
              stemRow ? stemRow.feature_index : null,
            )
          ) {
            crosswalkRow = offered;
            crosswalkBound += 1;
          } else {
            // The two published identifiers name DIFFERENT parcels. Positive
            // evidence the crosswalk is wrong for this row, so neither is
            // taken and the row falls back to today's behaviour.
            crosswalkCorroborationRefused += 1;
          }
        }
      }
    }
    let situsRow: ParcelJoinRow | null = null;
    let txgioOwner: string | null = null;
    if (joinGateBlocked && addressLandUse) {
      const addrKey = addressJoinKey(county, situs, blockedSet);
      const offered = addrKey ? (situsRows.get(addrKey) ?? null) : null;
      txgioOwner = offered?.txgio_owner_for_gate ?? null;
      // Pass the situs-keyed row ONLY after the owner gate accepts.
      const hit = resolveAddressLandUse(addrKey, txgioOwner, addressLandUse);
      situsRow = hit ? offered : null;
    }
    // P-183 (2026-09-14). The node's OWN row, when the node id is present in
    // the parcel table's prop_id column (measured above, never assumed). This
    // is the parcel the node IS; the crosswalk and the situs recovery below
    // both name a parcel from the CAD account, whose numbering is the one that
    // diverges on a gate-blocked county.
    const ownPropIdRow = joinGateBlocked ? (ownPropIdRows.get(propId) ?? null) : null;
    // CTX-HAYS-REBIND, re-ranked by P-183. The node's own row wins the
    // geometry; the crosswalk row is the next fallback and the situs recovery
    // the last, so nothing is withdrawn.
    const row = joinGateBlocked
      ? (ownPropIdRow ?? crosswalkRow ?? situsRow)
      : propIdRow;
    if (joinGateBlocked) {
      if (row) {
        if (row === ownPropIdRow) ownPropIdGeometry += 1;
        txgioJoined += 1;
      } else {
        txgioNoRow += 1;
      }
    } else if (propIdRow) {
      txgioJoined += 1;
    } else {
      txgioNoRow += 1;
    }

    const payload = buildConformantTier1Payload({
      body,
      parcelNodeId,
      countyFips: county,
      countyName,
      situsAddress: situs,
      situsAddressUnusable: situsUnusable,
      situsAddressOrigin: resolvedSitus.origin,
      situsAddressSupersededClaim: resolvedSitus.supersededClaimValue,
      situsAddressRefusedRoll: resolvedSitus.refusedRollValue,
      declaredRollTrust,
      situsLocality: { city: situsCityResolved, zip: situsZipResolved },
      acreageWithoutRing: acreageResolved,
      access,
      accessNormalizedFrom,
      publishRunId,
      parcelJoin: {
        table: joinTable,
        row: propIdRow,
        gateBlocked: joinGateBlocked,
        ...(joinGateBlocked ? { situsRow, crosswalkRow, ownRow: ownPropIdRow } : {}),
      },
      ...(joinGateBlocked && addressLandUse
        ? {
            situsRecovery: {
              addressLandUse,
              txgioOwner,
              blockedFips: blockedSet,
            },
          }
        : {}),
      ...(landUseRoll ? { landUseRoll } : {}),
      // P-177: effectiveCadPropertyRoll, not cadPropertyRoll. The builder's
      // own internal `cadPropertyRoll.byPropId.get(apn)` lookup (cadRoll
      // dollars, structural, legal description, exemption codes, record
      // retirement) is unmodified; it now simply reads a roll that is
      // already keyed correctly for a gate-blocked county.
      // P-351: `builderCadPropertyRoll`, NOT `effectiveCadPropertyRoll`. The
      // builder's own internal lookup is keyed by the ACCOUNT
      // (`retirementResolution.accountKey`), while every use of
      // `effectiveCadPropertyRoll` above and beside this call is keyed by the
      // SERVED NODE. On a two-keyspace county those are different strings and
      // handing the builder the node-keyed map retires the county; the note at
      // the second map's declaration has the full reasoning.
      cadPropertyRoll: builderCadPropertyRoll,
      // P-351. THE ONE RESOLUTION this record's retirement arm reads: the
      // account key to look up, or the named reason no account could be named.
      // Supplied only for a gate-blocked county whose roll was consulted, and
      // only for a key this block resolved -- a key the resolution block never
      // saw (it does not happen on this path: the block iterates every work id)
      // would silently fall back to the pre-P-351 rule, which is the defect.
      ...(retirementResolutionByPropId.has(propId)
        ? { retirementResolution: retirementResolutionByPropId.get(propId) as RetirementResolution }
        : {}),
      blockedFips: blockedSet,
      nowIso,
      onSitusFallback: ({ cityKey, situsCity }) => {
        console.warn(
          `[node-facet-bake-t1-conformant] situs fallback jurisdiction=${cityKey} ` +
            `situs_city=${situsCity} county=${county} node=${parcelNodeId}`,
        );
      },
      // P-273. The PIP stamp names a jurisdiction this build has no layer
      // config for, so the setback router will fall back conservatively. The
      // stamp is still authoritative and is served; this is the disclosure
      // the registry check used to make silently.
      onUnregisteredZoningStamp: ({ cityKey }) => {
        console.warn(
          `[node-facet-bake-t1-conformant] UNREGISTERED zoning stamp ` +
            `jurisdiction=${cityKey} county=${county} node=${parcelNodeId} ` +
            `(no ZONING_LAYERS entry; keeping the stamp)`,
        );
      },
    });
    // Owner is never baked: the claim carries ownerName and the builder never
    // reads it; this refuses the write if any owner-shaped key slipped in.
    assertNoOwnerKey(payload);
    // A null land use with no earned absence is refused, not written: the
    // coverage flag is a scoring field and must not read false where the value
    // exists (OPS-19 A-025 items 1 and 5).
    assertLandUseAbsenceEarned(payload);
    // CTX-LEAVES (P-124): a bare null at any leaf this bake owns the cell
    // state of is refused, not written. BP-CONTENT-01 says a present key
    // holding null is none of value|absent-verified|not-applicable|refused,
    // and a walk discovering that on a served row days later is how these
    // four leaves survived unmeasured for months.
    assertRequiredLeafStatesEarned(payload);
    // CTX-SITUS-SKIP (P-124): a punctuation-only situs refusal must reach the
    // write as a well-formed earned absence, never a malformed object -- the
    // same fail-closed discipline as the four leaves above, applied to the
    // one new write path this card introduces.
    assertSitusAddressAbsenceEarned(payload);

    if (payload.provenance.landUseOrigin === "claim") landUseOrigins.claim += 1;
    else if (payload.provenance.landUseOrigin === "cad-property-prop-id-join") {
      landUseOrigins.cadPropertyPropIdJoin += 1;
    } else if (payload.provenance.landUseOrigin === "cad-roll-address-join") {
      landUseOrigins.addressJoin += 1;
    }
    if (payload.provenance.landUseAbsence?.verdict === "absent-verified") {
      landUseOrigins.absentVerified += 1;
    } else if (payload.provenance.landUseAbsence?.verdict === "lookup-failed") {
      landUseOrigins.lookupFailed += 1;
    }

    if (payload.facetCoverage.landUse) facetHits.landUse += 1;
    if (payload.facetCoverage.acreage) facetHits.acreage += 1;
    if (payload.facetCoverage.zoning) facetHits.zoning += 1;
    if (payload.envelope) facetHits.envelopeDerived += 1;

    const ring = row ? firstRing(row.geometry) : null;
    const centroid = ring ? ringCentroid(ring) : null;
    const latRounded = centroid ? centroid.lat.toFixed(5) : PLACE_COORD_SENTINEL;
    const lngRounded = centroid ? centroid.lng.toFixed(5) : PLACE_COORD_SENTINEL;

    const contentHash = contentHashForPayload(payload as unknown as Record<string, unknown>);
    if (!dryRun) {
      await neondb.query(
        `INSERT INTO place_layer_snapshots
           (place_key, adapter_key, lat_rounded, lng_rounded, ll_uuid, payload_json, content_hash, snapshot_at, updated_at)
         VALUES ($1, $2, $3::numeric, $4::numeric, NULL, $5::jsonb, $6, now(), now())
         ON CONFLICT (adapter_key, place_key) DO UPDATE
           SET payload_json = EXCLUDED.payload_json,
               content_hash = EXCLUDED.content_hash,
               snapshot_at = EXCLUDED.snapshot_at,
               updated_at = EXCLUDED.updated_at,
               lat_rounded = CASE
                 WHEN EXCLUDED.lat_rounded = 0 AND EXCLUDED.lng_rounded = 0
                   THEN place_layer_snapshots.lat_rounded
                 ELSE EXCLUDED.lat_rounded END,
               lng_rounded = CASE
                 WHEN EXCLUDED.lat_rounded = 0 AND EXCLUDED.lng_rounded = 0
                   THEN place_layer_snapshots.lng_rounded
                 ELSE EXCLUDED.lng_rounded END`,
        [
          placeKeyForNode(parcelNodeId),
          TIER1_ADAPTER_KEY,
          latRounded,
          lngRounded,
          JSON.stringify(payload),
          contentHash,
        ],
      );
    }
    written += 1;
    if (payload.recordRetirement) retired += 1;
  }

  // -------------------------------------------------------------------------
  // P-180 WAVE 6 (2026-09-14, operator ruling A-146 option B): RETIREMENT PASS
  // OVER THE WORK-LIST EXCLUSIONS, WITH THE CURRENT RUN ID.
  //
  // The fact build above deliberately builds nothing for the hollow
  // account-keyed nodes (they are accounts, not parcels). But an excluded node
  // is also never rewritten, so it keeps the PREVIOUS run's publishRunId --
  // and the factory verify-walk requires the CURRENT id on every swept parcel,
  // including an earned retirement (verify-walk.mjs gradeParcelResponse: the
  // RECORD_RETIRED branch checks responseCarriesPublishRunId first). The
  // street sweep samples whatever shares a street with the anchors, so a Hays
  // republish always fails BP-PUBLISH-RUN-01 on an excluded node until this
  // pass exists. Measured: run factory-bastrop-publish-fwv5s failed on
  // 48209:84629..84639.
  //
  // Both invariants are preserved: the exclusion stands (no facts for a
  // hollow node), and the node is retired with the CURRENT run id in a cheap
  // pass -- no joins, no prepass, no facet derivation, one upsert per node.
  // The payload carries identity, access, the run stamp and the earned
  // retirement and NO facts; the mission's falsifier is that an excluded node
  // serving facts after this step would mean the pass wrote more than a
  // retirement.
  //
  // Writes only when a real bake runs (`!dryRun`), exactly like the fact
  // build. A node whose atom access pair cannot be normalized is counted and
  // skipped rather than given an invented pair -- the fact build skips it for
  // the same reason (`skippedBadAccess`).
  let excludedAccountKeyedRetired = 0;
  let excludedAccountKeyedAccessRefused = 0;
  if (excludedWork.length > 0) {
    const retirementPlan = planAccountKeyedRetirements({
      excluded: excludedWork,
      countyFips: county,
      countyName,
      facetSchemaVersion: TIER1_CONFORMANT_FACET_SCHEMA_VERSION,
      shapeSource: CONFORMANT_SHAPE_SOURCE,
      source: CONFORMANT_TIER1_SOURCE,
      publishRunId,
      asOf: nowIso,
      // The same access normalizer the fact build runs, and the same refusal:
      // a node whose atom pair cannot be normalized gets no invented pair.
      resolveAccess: (input) => {
        try {
          const { access, normalizedFrom } = normalizeAccessPair(input);
          return { ok: true, access, accessNormalizedFrom: normalizedFrom };
        } catch {
          return { ok: false };
        }
      },
      readLastSeenTaxYear: (body) => readConformantCadClaim(body).taxYear,
      // P-370 (2026-09-19). NO PAIR SCOPE IS PASSED HERE, and that is the
      // change, not an omission. This pass only ever sees a key the membership
      // test called HOLLOW, and after P-370 that verdict is reachable ONLY for a
      // county that publishes no pair over this run's account-shaped keys -- the
      // counties whose retirement text was already right. A key a county's own
      // pair does not reach is now kept in the fact build and DECLARED by
      // writer (a)'s resolution, so it never reaches this pass at all.
    });
    excludedAccountKeyedAccessRefused = retirementPlan.accessRefused;
    for (const write of retirementPlan.writes) {
      assertNoOwnerKey(write.payload);
      const contentHash = contentHashForPayload(
        write.payload as unknown as Record<string, unknown>,
      );
      if (!dryRun) {
        // The 0,0 sentinel plus the same CASE the fact build uses: a retirement
        // never overwrites a real prior coordinate, because the serve's
        // city-limits query point reads it.
        await neondb.query(
          `INSERT INTO place_layer_snapshots
             (place_key, adapter_key, lat_rounded, lng_rounded, ll_uuid, payload_json, content_hash, snapshot_at, updated_at)
           VALUES ($1, $2, $3::numeric, $4::numeric, NULL, $5::jsonb, $6, now(), now())
           ON CONFLICT (adapter_key, place_key) DO UPDATE
             SET payload_json = EXCLUDED.payload_json,
                 content_hash = EXCLUDED.content_hash,
                 snapshot_at = EXCLUDED.snapshot_at,
                 updated_at = EXCLUDED.updated_at,
                 lat_rounded = CASE
                   WHEN EXCLUDED.lat_rounded = 0 AND EXCLUDED.lng_rounded = 0
                     THEN place_layer_snapshots.lat_rounded
                   ELSE EXCLUDED.lat_rounded END,
                 lng_rounded = CASE
                   WHEN EXCLUDED.lat_rounded = 0 AND EXCLUDED.lng_rounded = 0
                     THEN place_layer_snapshots.lng_rounded
                   ELSE EXCLUDED.lng_rounded END`,
          [
            placeKeyForNode(write.parcelNodeId),
            TIER1_ADAPTER_KEY,
            PLACE_COORD_SENTINEL,
            PLACE_COORD_SENTINEL,
            JSON.stringify(write.payload),
            contentHash,
          ],
        );
      }
      excludedAccountKeyedRetired += 1;
    }
    // On stdout for every run that excluded anything, for the same reason the
    // situs and crosswalk counters are: a pass that quietly stopped running
    // would be invisible from the outside, and the walk would then fail on a
    // stamp nobody could explain.
    console.log(
      `[node-facet-bake-t1-conformant] P-180 retirement pass for ${county}: ` +
        `${excludedAccountKeyedRetired} of ${excludedWork.length} excluded account-keyed ` +
        `node(s) retired with publishRunId=${publishRunId ?? "none"} and no facts ` +
        `(access-refused=${excludedAccountKeyedAccessRefused}, dryRun=${dryRun})`,
    );
  }
  // CTX-SITUS-SKIP: visible on stdout for every run, not only in the tail
  // summary line -- the old `skippedBadSitus` counter existed but nothing
  // ever surfaced it where it would have been noticed at 16,104 rows for one
  // county. This line makes the count impossible to miss in the bake's own
  // log, matching the visibility the cadPropertyRoll/landUseRoll lines above
  // already give their own counts.
  console.log(
    `[node-facet-bake-t1-conformant] baseFacts.situsAddress source for ${county}: ` +
      `declared-roll=${situsFromDeclaredRoll} (of which ${situsRollSupersededClaim} overrode a ` +
      `different claim value), claim=${situsFromClaim}, retired-claim-ungated=${retired}, ` +
      `earned-absence=${situsPunctuationOnlyAbsence + situsNoStreetAbsence + situsBlankClaimAbsence}`,
  );
  const situsAbsenceTotal =
    situsPunctuationOnlyAbsence + situsNoStreetAbsence + situsBlankClaimAbsence;
  if (situsAbsenceTotal > 0) {
    console.log(
      `[node-facet-bake-t1-conformant] baseFacts.situsAddress earned absences for ${county}: ` +
        `${situsAbsenceTotal} of ${cadRows.length} rows -- ` +
        `punctuation-only=${situsPunctuationOnlyAbsence}, ` +
        `no-street-component=${situsNoStreetAbsence}, ` +
        `blank-claim=${situsBlankClaimAbsence} ` +
        "(all on-roll; written with an earned absence on baseFacts.situsAddress, " +
        "never skipped and never a bare null)",
    );
  }
  // CTX-B7: the same-parcel gate, on stdout for every run. A gate whose
  // refusals are only visible on the rows nobody re-reads is a gate nobody
  // notices going quiet. `*RefusedByGate` is the number that must not silently
  // fall to zero: it counts a USABLE declared-roll value the gate would not let
  // win because the row's own situs ZIP says it is a different parcel.
  console.log(
    `[node-facet-bake-t1-conformant] declared-roll same-parcel gate for ${county}: ` +
      `same-vintage=${trustCounts["same-vintage"]}, ` +
      `zip-corroborated=${trustCounts["zip-corroborated"]}, ` +
      `zip-conflict=${trustCounts["zip-conflict"]}, ` +
      `uncorroborated=${trustCounts.uncorroborated}, ` +
      `no-roll-row=${trustCounts["no-roll-row"]} | refused a usable roll value: ` +
      `situsAddress=${situsRollRefusedByGate}, situsCity=${cityRollRefusedByGate}, ` +
      `situsZip=${zipRollRefusedByGate}, acreage=${acreageRollRefusedByGate} | ` +
      `took the declared roll: situsCity=${cityFromDeclaredRoll} ` +
      `(superseded ${citySupersededClaim}), situsZip=${zipFromDeclaredRoll} ` +
      `(superseded ${zipSupersededClaim}), acreage=${acreageFromDeclaredRoll}`,
  );
  // CTX-HAYS-REBIND. On stdout for every gate-blocked run, for the same
  // reason CTX-B7 put its gate there: a bind that stops happening produces no
  // complaint, and nobody finds the miss from the outside. The three decline
  // counters are printed beside the bind count so a run that binds nothing is
  // legible as WHY it bound nothing -- no key ingested, key with no parcel, or
  // two published identifiers that disagreed.
  if (joinGateBlocked) {
    console.log(
      `[node-facet-bake-t1-conformant] published-identifier crosswalk for ${county}: ` +
        `bound=${crosswalkBound}, no-key=${crosswalkNoKey}, ` +
        `key-but-no-parcel=${crosswalkKeyNoParcel}, ` +
        `corroboration-refused=${crosswalkCorroborationRefused}, ` +
        `ambiguous-keys-dropped=${crosswalkAmbiguousKeys} ` +
        "(a bound row takes its ring, centroid and zoning stamp from the parcel " +
        "its own published Geographic ID names; land use is untouched by this path)",
    );
    // P-183. Beside the crosswalk line, for the same reason: a geometry source
    // that stops being used produces no complaint. This is the count of rows
    // whose ring and coordinate index came from the parcel table's own prop_id
    // -- the node's own parcel -- ahead of both CAD-keyed sources above.
    console.log(
      `[node-facet-bake-t1-conformant] node's own parcel row for ${county}: ` +
        `geometry-from-own-prop-id=${ownPropIdGeometry} of ${txgioJoined} ` +
        `geometry-bearing rows (the coordinate index and the ring both come from ` +
        `it; the CAD-keyed crosswalk and situs recovery remain the fallbacks ` +
        `for a node id that is absent from the parcel table's prop_id column)`,
    );
  }
  console.log(
    JSON.stringify({
      county,
      dryRun,
      crosswalkBound,
      crosswalkNoKey,
      crosswalkKeyNoParcel,
      crosswalkCorroborationRefused,
      crosswalkAmbiguousKeys,
      ownPropIdGeometry,
      crosswalkAccountsWithKey: crosswalkKeyByPropId.size,
      crosswalkParcelsIndexed: crosswalkByGeoId.size,
      accountAttrBound,
      accountAttrNoAccount,
      accountAttrCorroborationRefused,
      // P-351. Per-path and per-reason retirement resolution counts, plus the
      // published-pair refusals and the prior-vintage register's declared year.
      // The dry run's independent query is checked against exactly these.
      retirementResolvedByPath,
      retirementUnresolvedByReason,
      retirementResolutionRows: retirementResolutionByPropId.size,
      retirementBuilderRollRows: builderRollByAccount.size,
      retirementKeyspaces,
      publishedAccountPairSources: publishedAccountPair ? publishedAccountPair.sources : null,
      publishedAccountPairRefusedNoAccount: publishedAccountPair?.refusedNoAccount ?? null,
      publishedAccountPairRefusedAmbiguous: publishedAccountPair?.refusedAmbiguous ?? null,
      publishedAccountPairRefusedDisagreement:
        publishedAccountPair?.refusedDisagreement ?? null,
      priorVintageQuickRefTaxYear,
      propIds,
      schemaVersion: TIER1_CONFORMANT_FACET_SCHEMA_VERSION,
      declaredRollTrust: trustCounts,
      situsRollRefusedByGate,
      cityFromDeclaredRoll,
      citySupersededClaim,
      cityRollRefusedByGate,
      zipFromDeclaredRoll,
      zipSupersededClaim,
      zipRollRefusedByGate,
      acreageFromDeclaredRoll,
      acreageRollRefusedByGate,
      conformantCadRows: cadRows.length,
      written,
      retired,
      excludedAccountKeyed,
      // P-370. The keys the bare-key test called account-keyed and the county's
      // OWN published pair named to a prop_id the parcel index publishes. 0 on a
      // two-keyspace county is the run in which the second published identifier
      // changed nothing.
      reachedByPublishedPair: reachedByPublishedPairCount,
      // P-370. And the account-shaped keys the pair names to NOTHING this county
      // publishes: KEPT AND DECLARED, never retired. Printed beside the reached
      // count because a declaration is not a retirement, and a run that retired
      // them would otherwise report the same `excludedAccountKeyed` as a run
      // that declared them.
      declaredNoPublishedIdentifier: declaredNoPublishedIdentifierCount,
      // P-370. The account-shaped keys whose paired prop_id the parcel index
      // does NOT publish: named by the pair, still no published parcel in THIS
      // county, so the county scoping keeps them out of the second identifier.
      pairReachedNoPublishedParcel,
      // P-180 wave 6: the exclusions retired with the current run id, and the
      // ones that could not be (an unnormalizable access pair -- the fact build
      // skips exactly those too). `excludedAccountKeyed` must equal
      // retired + accessRefused, or the pass dropped a population.
      excludedAccountKeyedRetired,
      excludedAccountKeyedAccessRefused,
      skippedNoNode,
      situsPunctuationOnlyAbsence,
      situsNoStreetAbsence,
      situsBlankClaimAbsence,
      situsFromDeclaredRoll,
      situsFromClaim,
      situsRollSupersededClaim,
      skippedBadAccess,
      parcelTable: parcelTable?.table ?? null,
      joinGateBlocked,
      txgioJoined,
      txgioNoRow,
      txgioMultiFeature,
      landUseRollRows: landUseRoll ? landUseRoll.byPropId.size : null,
      landUseRollConsulted: landUseRoll ? landUseRoll.consulted : false,
      cadPropertyRollRows: cadPropertyRoll.byPropId.size,
      cadPropertyRollConsulted: cadPropertyRoll.consulted,
      landUseOrigins,
      facetHits,
    }),
  );
  await mcp.end();
  await neondb.end();
}

main().catch((err) => {
  console.error(err.code || err.message);
  process.exit(1);
});
