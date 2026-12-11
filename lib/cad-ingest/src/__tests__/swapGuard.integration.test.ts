/**
 * P-328 blast-radius guard on the two county-swap writers -- real Postgres
 * (`withTestSchema`), violation first.
 *
 * THE FAILURE SHAPE: a short source read atomically replaces a full county
 * with a partial one. Delete-then-insert in one transaction is atomic, so
 * the old code commits it happily. The first test in each block runs the
 * ORIGINAL swap logic (reproduced verbatim as `legacy*Swap`, the body of
 * `replaceCountyParcels` / `swapCountyAddresses` on main before this PR) and
 * shows the county shrinking 100 -> 90; the next test shows the guarded
 * writer REFUSING the same input with the county untouched.
 *
 * Skipped without TEST_DATABASE_URL / DATABASE_URL (CI always provides one).
 */
import { describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { openSecondHandle, withTestSchema } from "@workspace/db/testing";
import { txgioAddress, txgioParcel } from "@workspace/db/schema";
import {
  countCountyParcels,
  deleteCountyParcels,
  measureTxgioCountySwap,
  replaceCountyParcels,
  scanTxgioIncoming,
  upsertTxgioParcels,
  type TxgioTransactionalDb,
} from "../txgio/ingest";
import {
  countCountyAddresses,
  deleteCountyAddresses,
  measureAddressCountySwap,
  scanAddressIncoming,
  swapCountyAddresses,
  upsertAddresses,
  type AddressTransactionalDb,
} from "../address/ingest";
import { normalizeTxgioFeature, type TxgioParcelRecord } from "../txgio/parse";
import type { TxgioAddressRecord } from "../address/parse";
import { newCounters } from "../types";
import {
  ADDRESS_WRITER,
  AUTHORISATION_ENV_VAR,
  BlastRadiusRefusal,
  TXGIO_PARCEL_WRITER,
  guardReportLines,
  judgeSwap,
  measureSwapLoss,
  overrideFromEnv,
} from "../swapGuard";

const hasDb =
  process.env.TEST_DATABASE_URL !== undefined ||
  process.env.DATABASE_URL !== undefined;

// ---------------------------------------------------------------------------
// pure
// ---------------------------------------------------------------------------

describe("swapGuard (pure)", () => {
  it("measures rows lost = existing rows whose key is absent from the incoming set", () => {
    const m = measureSwapLoss(
      [
        { key: "A", rows: 2 },
        { key: "B", rows: 1 },
        { key: "C", rows: 1 },
      ],
      new Set(["A", "Z"]),
      0,
      5,
    );
    expect(m).toEqual({ existing: 4, incoming: 5, affected: 2 });
  });

  it("rows with no identity are compared by count shortfall", () => {
    expect(measureSwapLoss([{ key: null, rows: 10 }], new Set(), 7, 7).affected).toBe(3);
    expect(measureSwapLoss([{ key: null, rows: 10 }], new Set(), 12, 12).affected).toBe(0);
  });

  it("override env var is read the way the rest of the codebase reads it", () => {
    expect(overrideFromEnv(undefined, { [AUTHORISATION_ENV_VAR]: "x:y:1/2" })).toBe("x:y:1/2");
    expect(overrideFromEnv("flag:1:1/2", { [AUTHORISATION_ENV_VAR]: "env" })).toBe("flag:1:1/2");
    expect(overrideFromEnv(undefined, {})).toBeNull();
  });

  it("refuses over 5% with the writer:scope:affected/population token; 0 existing is a pure fill", () => {
    const refused = judgeSwap({
      writer: TXGIO_PARCEL_WRITER,
      scope: "48209",
      measure: { existing: 100, incoming: 90, affected: 10 },
    });
    expect(refused.refusal?.code).toBe("BLAST_RADIUS_EXCEEDED");
    expect(refused.token).toBe(`${AUTHORISATION_ENV_VAR}=txgio-parcel-ingest:48209:10/100`);
    const fill = judgeSwap({
      writer: TXGIO_PARCEL_WRITER,
      scope: "48209",
      measure: { existing: 0, incoming: 90, affected: 0 },
    });
    expect(fill.verdict?.basis).toBe("no-population");
  });

  it("dry-run report format", () => {
    const j = judgeSwap({
      writer: ADDRESS_WRITER,
      scope: "48029",
      measure: { existing: 100, incoming: 90, affected: 10 },
    });
    expect(guardReportLines(j)).toEqual([
      "guard writer:     address-ingest",
      "guard scope:      48029",
      "rows existing:    100",
      "rows incoming:    90",
      "rows lost:        10 (existing keys absent from the incoming read)",
      "share lost:       10.00% (max 5.00%)",
      `guard verdict:    REFUSE BLAST_RADIUS_EXCEEDED (token: ${AUTHORISATION_ENV_VAR}=address-ingest:48029:10/100)`,
    ]);
  });
});

// ---------------------------------------------------------------------------
// txgio_parcel
// ---------------------------------------------------------------------------

const TX_FIPS = "48209";
const TX_OPTS = { sourceFile: "f.zip", sourceVintage: "v1" };

/** One small single-cell parcel with a stable Prop_ID. */
function parcel(i: number, featureIndex = i, propId: string | null = `P${i}`): TxgioParcelRecord {
  const lng = -97.94 + (i % 10) * 0.0001;
  const lat = 29.88 + Math.floor(i / 10) * 0.0001;
  const props: Record<string, unknown> = {};
  if (propId !== null) props.Prop_ID = propId;
  else props.GEO_ID = `G${i}`;
  const rec = normalizeTxgioFeature(
    TX_FIPS,
    featureIndex,
    {
      geometry: {
        type: "Polygon",
        coordinates: [
          [
            [lng, lat],
            [lng + 0.00005, lat],
            [lng + 0.00005, lat + 0.00005],
            [lng, lat + 0.00005],
            [lng, lat],
          ],
        ],
      },
      properties: props,
    } as never,
    newCounters(),
  );
  if (!rec) throw new Error("fixture failed to normalize");
  return rec;
}

const parcels = (from: number, to: number) =>
  Array.from({ length: to - from }, (_, k) => parcel(from + k));

/**
 * The ORIGINAL `replaceCountyParcels` body (main before P-328): count,
 * delete, upsert, in one transaction, with no measurement. Reproduced here
 * so the falsifier is runnable inside this file, independent of the guard.
 */
async function legacyTxgioSwap(
  db: TxgioTransactionalDb,
  fips: string,
  records: TxgioParcelRecord[],
) {
  return await db.transaction(async (tx) => {
    const rowsDeleted = await countCountyParcels(tx, fips);
    await deleteCountyParcels(tx, fips);
    const summary = await upsertTxgioParcels(tx, records, TX_OPTS);
    return { ...summary, rowsDeleted };
  });
}

describe.skipIf(!hasDb)("txgio_parcel county swap -- P-328 blast radius", () => {
  it("FALSIFIER: the ORIGINAL swap commits a 10%-short read, shrinking the county 100 -> 90", async () => {
    await withTestSchema(async ({ db }) => {
      const h = db as unknown as TxgioTransactionalDb;
      await replaceCountyParcels(h, TX_FIPS, parcels(0, 100), TX_OPTS);
      expect(await countCountyParcels(h, TX_FIPS)).toBe(100);

      await legacyTxgioSwap(h, TX_FIPS, parcels(0, 90));
      // Silently committed: 10 parcels gone, no refusal anywhere.
      expect(await countCountyParcels(h, TX_FIPS)).toBe(90);
    });
  });

  it("a 10%-short read REFUSES (BLAST_RADIUS_EXCEEDED, exact token) and the county is untouched", async () => {
    await withTestSchema(async ({ db }) => {
      const h = db as unknown as TxgioTransactionalDb;
      await replaceCountyParcels(h, TX_FIPS, parcels(0, 100), TX_OPTS);

      const err = await replaceCountyParcels(h, TX_FIPS, parcels(0, 90), TX_OPTS).catch((e) => e);
      expect(err).toBeInstanceOf(BlastRadiusRefusal);
      expect(err.code).toBe("BLAST_RADIUS_EXCEEDED");
      expect(err.detail.expectedToken).toBe(
        `${AUTHORISATION_ENV_VAR}=txgio-parcel-ingest:48209:10/100`,
      );
      expect(err.message).toContain("NOTHING WAS WRITTEN");
      expect(await countCountyParcels(h, TX_FIPS)).toBe(100);
    });
  });

  it("a full reload passes (renumbered feature_index, same prop_ids: identity is prop_id, not position)", async () => {
    await withTestSchema(async ({ db }) => {
      const h = db as unknown as TxgioTransactionalDb;
      await replaceCountyParcels(h, TX_FIPS, parcels(0, 100), TX_OPTS);
      const reload = Array.from({ length: 100 }, (_, i) => parcel(i, i + 5000));
      const s = await replaceCountyParcels(h, TX_FIPS, reload, TX_OPTS);
      expect(s.rowsDeleted).toBe(100);
      expect(s.rowsInserted).toBe(100);
      expect(s.guard.measure.affected).toBe(0);
      expect(await countCountyParcels(h, TX_FIPS)).toBe(100);
    });
  });

  it("a read within the 5% share passes (4 of 100 lost)", async () => {
    await withTestSchema(async ({ db }) => {
      const h = db as unknown as TxgioTransactionalDb;
      await replaceCountyParcels(h, TX_FIPS, parcels(0, 100), TX_OPTS);
      const s = await replaceCountyParcels(h, TX_FIPS, parcels(0, 96), TX_OPTS);
      expect(s.guard.verdict?.basis).toBe("within-threshold");
      expect(await countCountyParcels(h, TX_FIPS)).toBe(96);
    });
  });

  it("a county with 0 existing rows is a pure fill and passes", async () => {
    await withTestSchema(async ({ db }) => {
      const h = db as unknown as TxgioTransactionalDb;
      const s = await replaceCountyParcels(h, TX_FIPS, parcels(0, 10), TX_OPTS);
      expect(s.rowsDeleted).toBe(0);
      expect(s.guard.verdict?.basis).toBe("no-population");
      expect(await countCountyParcels(h, TX_FIPS)).toBe(10);
    });
  });

  it("the exact override token allows the 10%-short case; a wrong token does not", async () => {
    await withTestSchema(async ({ db }) => {
      const h = db as unknown as TxgioTransactionalDb;
      await replaceCountyParcels(h, TX_FIPS, parcels(0, 100), TX_OPTS);

      await expect(
        replaceCountyParcels(h, TX_FIPS, parcels(0, 90), {
          ...TX_OPTS,
          blastRadiusOverride: "txgio-parcel-ingest:48209:11/100",
        }),
      ).rejects.toMatchObject({ code: "BLAST_RADIUS_OVERRIDE_MISMATCH" });
      expect(await countCountyParcels(h, TX_FIPS)).toBe(100);

      const s = await replaceCountyParcels(h, TX_FIPS, parcels(0, 90), {
        ...TX_OPTS,
        blastRadiusOverride: "txgio-parcel-ingest:48209:10/100",
      });
      expect(s.guard.verdict?.basis).toBe("override-authorised");
      expect(await countCountyParcels(h, TX_FIPS)).toBe(90);
    });
  });

  it("rows with no prop_id are compared by count: a shortfall of them is a loss too", async () => {
    await withTestSchema(async ({ db }) => {
      const h = db as unknown as TxgioTransactionalDb;
      const keyless = (n: number) => Array.from({ length: n }, (_, i) => parcel(i, i, null));
      await replaceCountyParcels(h, TX_FIPS, keyless(20), TX_OPTS);
      await expect(replaceCountyParcels(h, TX_FIPS, keyless(10), TX_OPTS)).rejects.toMatchObject({
        code: "BLAST_RADIUS_EXCEEDED",
      });
      expect(await countCountyParcels(h, TX_FIPS)).toBe(20);
    });
  });

  it("another county is never measured or touched", async () => {
    await withTestSchema(async ({ db }) => {
      const h = db as unknown as TxgioTransactionalDb;
      await replaceCountyParcels(h, TX_FIPS, parcels(0, 10), TX_OPTS);
      await replaceCountyParcels(
        h,
        "48091",
        parcels(0, 10).map((r) => ({ ...r, countyFips: "48091" })),
        TX_OPTS,
      );
      await replaceCountyParcels(h, TX_FIPS, parcels(0, 10), TX_OPTS);
      expect(await countCountyParcels(h, "48091")).toBe(10);
    });
  });

  it("a two-pass source whose load pass reads fewer rows than the measuring pass rolls back", async () => {
    await withTestSchema(async ({ db }) => {
      const h = db as unknown as TxgioTransactionalDb;
      await replaceCountyParcels(h, TX_FIPS, parcels(0, 100), TX_OPTS);
      let pass = 0;
      // Measuring pass sees all 100 (guard passes); the load pass is cut
      // to 99 -- the inserted-count check must roll the delete back.
      const source = () => (pass++ === 0 ? parcels(0, 100) : parcels(0, 99));
      await expect(replaceCountyParcels(h, TX_FIPS, source, TX_OPTS)).rejects.toThrow(
        /SwapCountMismatch/,
      );
      expect(await countCountyParcels(h, TX_FIPS)).toBe(100);
    });
  });

  it("two concurrent swaps of one county serialize on the advisory lock: the second FAILS FAST while the first holds it, and waits then measures the committed state otherwise", async () => {
    await withTestSchema(async ({ db, schemaName }) => {
      const h = db as unknown as TxgioTransactionalDb;
      await replaceCountyParcels(h, TX_FIPS, parcels(0, 100), TX_OPTS);
      const second = openSecondHandle(schemaName);
      const h2 = second.db as unknown as TxgioTransactionalDb;
      let release: () => void = () => {};
      try {
        // A holds the transaction open after its load is verified.
        const held = new Promise<void>((r) => (release = r));
        let reached!: () => void;
        const atCommit = new Promise<void>((r) => (reached = r));
        const swapA = replaceCountyParcels(h, TX_FIPS, parcels(0, 100), {
          ...TX_OPTS,
          onBeforeCommit: async () => {
            reached();
            await held;
          },
        });
        await atCommit;

        // (1) B with a short lock_timeout refuses rather than interleaving.
        const refused = await replaceCountyParcels(h2, TX_FIPS, parcels(0, 100), {
          ...TX_OPTS,
          lockTimeoutOverride: "200ms",
        }).then(
          () => null,
          (e: { message?: string; cause?: { message?: string } }) => e,
        );
        // drizzle wraps the driver error: the lock-timeout text is on .cause.
        expect(`${refused?.message} ${refused?.cause?.message}`).toMatch(/lock timeout/i);

        // (2) B with a patient timeout WAITS: it cannot finish until A commits.
        const events: string[] = [];
        const swapB = replaceCountyParcels(h2, TX_FIPS, parcels(0, 100), {
          ...TX_OPTS,
          lockTimeoutOverride: "20s",
        }).then((s) => {
          events.push("B-committed");
          return s;
        });
        await new Promise((r) => setTimeout(r, 300));
        expect(events).toEqual([]); // still blocked behind A
        // ...and it is blocked on the ADVISORY lock specifically (granted=false),
        // not merely on a row lock further down.
        const waiting = (await db.execute(
          sql`SELECT count(*)::int AS n FROM pg_locks WHERE locktype = 'advisory' AND NOT granted`,
        )) as unknown as { rows: Array<{ n: number }> };
        expect(waiting.rows[0]!.n).toBe(1);
        events.push("A-releasing");
        release();
        await swapA;
        const sB = await swapB;
        expect(events).toEqual(["A-releasing", "B-committed"]);
        // B measured the state A committed (100 rows), not a half-swapped one.
        expect(sB.guard.measure.existing).toBe(100);
        expect(sB.rowsDeleted).toBe(100);
        expect(await countCountyParcels(h, TX_FIPS)).toBe(100);
      } finally {
        release();
        await second.pool.end();
      }
    });
  });

  it("dry-run measurement is read-only and reports existing/incoming/affected", async () => {
    await withTestSchema(async ({ db }) => {
      const h = db as unknown as TxgioTransactionalDb;
      await replaceCountyParcels(h, TX_FIPS, parcels(0, 100), TX_OPTS);
      const scan = await scanTxgioIncoming(parcels(0, 90));
      const m = await measureTxgioCountySwap(h, TX_FIPS, scan);
      expect(m).toEqual({ existing: 100, incoming: 90, affected: 10 });
      expect(await countCountyParcels(h, TX_FIPS)).toBe(100);
      const rows = await db.select({ n: sql<number>`count(*)::int` }).from(txgioParcel);
      expect(rows[0]!.n).toBe(100);
    });
  });
});

// ---------------------------------------------------------------------------
// txgio_address
// ---------------------------------------------------------------------------

const AD_FIPS = "48029";
const AD_OPTS = { sourceFile: "layer", sourceVintage: "v1" };

function addr(i: number, objectId = i): TxgioAddressRecord {
  return {
    countyFips: AD_FIPS,
    fullAddr: `${i} MAIN ST`,
    unit: "",
    objectId,
    addNumber: String(i),
    stName: "Main",
    postComm: "San Antonio",
    postCode: "78245",
    state: "TX",
    countyName: "Bexar",
    source: "SAGIS",
    dateAcq: "2025-04-07",
    longitude: -98.5,
    latitude: 29.4,
    tileKey: "g0.02:-98.50000,29.40000",
  };
}
const addrs = (from: number, to: number, idOffset = 0) =>
  Array.from({ length: to - from }, (_, k) => addr(from + k, from + k + idOffset));

/** The ORIGINAL `swapCountyAddresses` body (main before P-328), minus the lock/timeouts. */
async function legacyAddressSwap(
  db: AddressTransactionalDb,
  fips: string,
  records: TxgioAddressRecord[],
) {
  return await db.transaction(async (tx) => {
    await deleteCountyAddresses(tx, fips);
    await upsertAddresses(tx, records, AD_OPTS);
  });
}

describe.skipIf(!hasDb)("txgio_address county swap -- P-328 blast radius", () => {
  it("FALSIFIER: the ORIGINAL swap commits a 10%-short read, shrinking the county 100 -> 90", async () => {
    await withTestSchema(async ({ db }) => {
      const h = db as unknown as AddressTransactionalDb;
      await swapCountyAddresses(h, AD_FIPS, addrs(0, 100), AD_OPTS);
      expect(await countCountyAddresses(h, AD_FIPS)).toBe(100);

      await legacyAddressSwap(h, AD_FIPS, addrs(0, 90));
      expect(await countCountyAddresses(h, AD_FIPS)).toBe(90);
    });
  });

  it("a 10%-short read REFUSES (BLAST_RADIUS_EXCEEDED, exact token) and the county is untouched", async () => {
    await withTestSchema(async ({ db }) => {
      const h = db as unknown as AddressTransactionalDb;
      await swapCountyAddresses(h, AD_FIPS, addrs(0, 100), AD_OPTS);

      const err = await swapCountyAddresses(h, AD_FIPS, addrs(0, 90), AD_OPTS).catch((e) => e);
      expect(err).toBeInstanceOf(BlastRadiusRefusal);
      expect(err.code).toBe("BLAST_RADIUS_EXCEEDED");
      expect(err.detail.expectedToken).toBe(`${AUTHORISATION_ENV_VAR}=address-ingest:48029:10/100`);
      expect(await countCountyAddresses(h, AD_FIPS)).toBe(100);
    });
  });

  it("a full reload passes even with EVERY objectid renumbered (identity is the address, not OBJECTID)", async () => {
    await withTestSchema(async ({ db }) => {
      const h = db as unknown as AddressTransactionalDb;
      await swapCountyAddresses(h, AD_FIPS, addrs(0, 100), AD_OPTS);
      const s = await swapCountyAddresses(h, AD_FIPS, addrs(0, 100, 90000), AD_OPTS);
      expect(s.rowsDeleted).toBe(100);
      expect(s.rowsInserted).toBe(100);
      expect(s.guard.measure.affected).toBe(0);
    });
  });

  it("a read within the 5% share passes (4 of 100 lost)", async () => {
    await withTestSchema(async ({ db }) => {
      const h = db as unknown as AddressTransactionalDb;
      await swapCountyAddresses(h, AD_FIPS, addrs(0, 100), AD_OPTS);
      const s = await swapCountyAddresses(h, AD_FIPS, addrs(0, 96), AD_OPTS);
      expect(s.guard.verdict?.basis).toBe("within-threshold");
      expect(await countCountyAddresses(h, AD_FIPS)).toBe(96);
    });
  });

  it("a county with 0 existing rows is a pure fill and passes", async () => {
    await withTestSchema(async ({ db }) => {
      const h = db as unknown as AddressTransactionalDb;
      const s = await swapCountyAddresses(h, AD_FIPS, addrs(0, 10), AD_OPTS);
      expect(s.rowsDeleted).toBe(0);
      expect(s.guard.verdict?.basis).toBe("no-population");
    });
  });

  it("the exact override token allows the 10%-short case; a wrong token does not", async () => {
    await withTestSchema(async ({ db }) => {
      const h = db as unknown as AddressTransactionalDb;
      await swapCountyAddresses(h, AD_FIPS, addrs(0, 100), AD_OPTS);
      await expect(
        swapCountyAddresses(h, AD_FIPS, addrs(0, 90), {
          ...AD_OPTS,
          blastRadiusOverride: "address-ingest:48029:9/100",
        }),
      ).rejects.toMatchObject({ code: "BLAST_RADIUS_OVERRIDE_MISMATCH" });
      expect(await countCountyAddresses(h, AD_FIPS)).toBe(100);

      const s = await swapCountyAddresses(h, AD_FIPS, addrs(0, 90), {
        ...AD_OPTS,
        blastRadiusOverride: "address-ingest:48029:10/100",
      });
      expect(s.guard.verdict?.basis).toBe("override-authorised");
      expect(await countCountyAddresses(h, AD_FIPS)).toBe(90);
    });
  });

  it("dry-run measurement is read-only and reports existing/incoming/affected", async () => {
    await withTestSchema(async ({ db }) => {
      const h = db as unknown as AddressTransactionalDb;
      await swapCountyAddresses(h, AD_FIPS, addrs(0, 100), AD_OPTS);
      const m = await measureAddressCountySwap(h, AD_FIPS, scanAddressIncoming(addrs(0, 90)));
      expect(m).toEqual({ existing: 100, incoming: 90, affected: 10 });
      const rows = await db.select({ n: sql<number>`count(*)::int` }).from(txgioAddress);
      expect(rows[0]!.n).toBe(100);
    });
  });
});
