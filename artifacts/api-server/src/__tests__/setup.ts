/**
 * Helpers for api-server route integration tests.
 *
 * Lifecycle (one-schema-per-file):
 *   beforeAll: create a fresh test schema, store it on the shared `ctx`,
 *              build a test Express app (router-only — no startQueueWorker
 *              side effect from real `app.ts`).
 *   afterEach: TRUNCATE the explicit table list between tests so sequences
 *              and contents reset without paying for a fresh schema.
 *   afterAll:  drop the schema and close its pool.
 *
 * Test files are responsible for declaring their own `vi.mock` calls (they
 * must be hoisted at the top of the test file) — this module only owns the
 * schema lifecycle and the test-app construction.
 */

import express, { type Express } from "express";
import cookieParser from "cookie-parser";
import { afterAll, afterEach, beforeAll } from "vitest";
import {
  createTestSchema,
  dropTestSchema,
  truncateAll,
} from "@workspace/db/testing";
import { ctx } from "./test-context";
import { sessionMiddleware } from "../middlewares/session";
import { sessionRevocationMiddleware } from "../middlewares/sessionRevocation";
import { userRateLimitMiddleware } from "../middlewares/userRateLimit";
import { browserProxyEndUserMiddleware } from "../middlewares/browserProxyEndUser";

/**
 * Tables that the api-server tests touch. CASCADE handles FK chains, so
 * truncating `engagements` also clears snapshots/sheets/etc.
 *
 * Listed explicitly per the project's "no auto-discovery" rule — if you
 * add a new table that a route writes to, add it here too.
 */
export const TRUNCATE_TABLES: readonly string[] = [
  // Smart Site credits (Dec 6): the ledger and accounts the credit gates read.
  "smartsite_credit_ledger",
  "smartsite_credit_accounts",
  // Starter pack (0124): the runtime setting and the once-per-person keys (no FK, so nothing cascades to them).
  "smartsite_settings",
  "smartsite_signup_grant_keys",
  // Smart Site report push (0119): the runs the sweep tracks.
  "smartsite_report_runs",
  "engagements",
  // Phase 2 shell experience — server-persisted workspace spaces. A standalone
  // table with NO FK to engagements, so the engagements CASCADE does not clear
  // it; must be truncated explicitly so the saved-spaces route suite starts
  // from a known-empty state.
  "saved_workspace_spaces",
  "pe_user_identities",
  "pe_user_entitlements",
  // P-480 — entitlement history references webhook events.
  "pe_user_entitlement_history",
  "pe_stripe_webhook_events",
  // P-87 Claude Sync -- written by the MCP server, read by the PE card.
  "pe_ai_connections",
  // P-98 next-action rail -- shown/acted per ladder rung. Cascades off
  // `users`, but listed explicitly per the "if a route writes to it, it's in
  // this list" invariant so the activation-event suite starts empty and a
  // count assertion cannot pick up another test's rows.
  "pe_activation_events",
  // P-100 item 4 -- once-per-account activation milestone. A different table
  // from `pe_activation_events` and a different subject: that one is per
  // ladder-rung impression, this one is one row per account per milestone.
  "pe_account_activations",
  // P-100 item 3 -- share attribution. Cascades off `users` AND off
  // `pe_share_grants`, but listed explicitly per the "if a route writes to
  // it, it's in this list" invariant so a first-touch assertion cannot pick
  // up another test's row.
  "pe_share_attributions",
  // P-100 item 5 -- the refusal ledger. No FK at all (install ids are not
  // accounts), so nothing else's CASCADE clears it.
  "gtm_event_refusals",
  "pe_team_members",
  "pe_team_invitations",
  "pe_saved_properties",
  // P-91 / P-92 Wave B — screens are a different table from saves.
  "pe_screens",
  "pe_screen_rows",
  // R1 paywall (LOCK 2026-07-29) — per-property unlock record + signed-in
  // free chat counter. Both cascade off `users`, but listed explicitly per
  // the "if a route writes to it, it's in this list" invariant so the
  // property-entitlement suite starts from a known-empty state.
  "pe_property_unlocks",
  "pe_chat_message_counts",
  // WDLL 2026-08-05 item 6 — anonymous claim workbench-state upload target.
  // No FK chain touches it besides `users`, but listed explicitly per the
  // "if a route writes to it, it's in this list" invariant.
  "pe_workbench_state",
  // P-106 constraint search - the projection the constraint route READS.
  // No route writes it (the build job does), but a test that seeds it must
  // not leak rows into the next one, and the "if a test touches it, it is in
  // this list" invariant is the same invariant either way.
  "pe_parcel_constraint_index",
  "pe_parcel_constraint_index_builds",
  "recorded_instruments",
  "restriction_clauses",
  "snapshots",
  "sheets",
  // Manual-QGIS upload tables (DA-PI-1B). `briefing_sources` cascades
  // off `parcel_briefings` which cascades off `engagements`, so the
  // engagements truncate above clears them transitively — but listing
  // them explicitly keeps the "if a route writes to it, it's in this
  // list" invariant honest and means a future test that seeds rows
  // without touching engagements still gets a clean slate.
  "parcel_briefings",
  "briefing_sources",
  // DA-PI-5 Revit-sensor materialization tables. These cascade off
  // engagements / parcel_briefings, but listing them keeps the
  // "if a route writes to it, it's in this list" invariant honest
  // and lets tests that seed bim_models without an engagement
  // (impossible today, defensive) still get a clean slate.
  "bim_models",
  "materializable_elements",
  "briefing_divergences",
  // Track B — server-side IFC ingest. Cascades off `snapshots` (which
  // cascades off `engagements`), but listed explicitly per the
  // "if a route writes to it, it's in this list" invariant so suites
  // that exercise the IFC ingest path always start from a known-empty
  // state.
  "snapshot_ifc_files",
  // DA-PI-3 generation jobs. Cascades off `engagements`, but listed
  // explicitly per the "if a route writes to it, it's in this list"
  // invariant — and also so suites that seed jobs without going
  // through the engagement table still get a clean slate.
  "briefing_generation_jobs",
  "code_atom_fetch_queue",
  "code_atoms",
  "code_atom_sources",
  // `atom_events` has no FK to the entity tables (it stores
  // entity_type+entity_id as opaque text), so the engagements CASCADE
  // does not clear it. Producers like the sheet ingest route now write
  // here, so we must reset it between tests to keep chain assertions
  // independent.
  "atom_events",
  // `users` is the profile-lookup table the actor-hydration helper
  // reads through. Tests that seed display names via this table need
  // it reset between cases so the rows do not leak across `it`s.
  "users",
  // Federal-adapter response cache (Task #180). Tests for the
  // generate-layers route assert hit/miss behaviour, so we must
  // reset the table between cases.
  "adapter_response_cache",
  // Cotality map-proxy caches (0043) — reset between cases for the same
  // hit/miss-assertion reason as adapter_response_cache.
  "cotality_spatial_tile_cache",
  "cotality_property_attr_cache",
  "cotality_geocode_cache",
  // Central TX county-GIS parcels tile cache (0051) — read-through cache
  // for the county provider in front of the dormant Cotality spatial-tile
  // path; reset between cases for the same hit/miss-assertion reason.
  "tx_parcel_tile_cache",
  // Wave 2 Sprint C / Spec 307 — reviewer-annotation rows. Cascades
  // off `submissions` (which cascades off `engagements`), but listed
  // explicitly per the "if a route writes to it, it's in this list"
  // invariant.
  "reviewer_annotations",
  // Track D Phase 2 — engagement-scoped 2D/3D annotations. Cascades off
  // `engagements` (and `finding_id` is ON DELETE SET NULL, no cascade
  // chain), but listed explicitly per the "if a route writes to it, it's
  // in this list" invariant so the annotation-route suite starts clean.
  "engagement_annotations",
  // Track F Phase 1 — annotation-generation seeds attached_documents.
  // Cascades off `engagements`, but listed explicitly per the "if a route
  // writes to it, it's in this list" invariant.
  "attached_documents",
  // Phase 2 Dataroom/Files tile — document->atom association. Cascades off
  // both `attached_documents` and `engagements`, but listed explicitly per
  // the "if a route writes to it, it's in this list" invariant so the
  // dataroom ingest-route suite starts clean.
  "dataroom_document_atoms",
  // Task #431 — reviewer↔architect inline reply thread. Cascades off
  // `submissions`, but listed explicitly per the "if a route writes
  // to it, it's in this list" invariant.
  "submission_comments",
  // PLR-5 — reviewer-sent communication-event rows. Cascades off
  // `submissions`, but listed explicitly per the "if a route writes
  // to it, it's in this list" invariant so a suite that exercises
  // the communications composer always starts from a known-empty
  // state.
  "submission_communications",
  // V1-1 / AIR-1 — finding row + its producing-run row. Both
  // cascade off `submissions`, but listed explicitly per the
  // "if a route writes to it, it's in this list" invariant. `findings`
  // also has a `revision_of` self-FK with `ON DELETE SET NULL`, so
  // truncating the table doesn't trip a cascade chain.
  "findings",
  "finding_runs",
  // WS-C — the in-app agent's `create_response_tasks` tool writes L1
  // response-tasks. Cascades off `engagements`, but listed explicitly
  // per the "if a route writes to it, it's in this list" invariant.
  "response_tasks",
  // Track 1 — auto-classification row (one-to-one with submissions).
  // Cascades off `submissions`, but listed explicitly per the
  // "if a route writes to it, it's in this list" invariant.
  "submission_classifications",
  // Wave 2 Sprint D / V1-2 — reviewer-request rows. Cascades off
  // `engagements`, but listed explicitly per the "if a route writes
  // to it, it's in this list" invariant — and so suites that test
  // the implicit-resolve hook can verify a known starting state
  // without piggy-backing on the engagements truncate.
  "reviewer_requests",
  // PLR-10 — tenant-scoped canned-finding library. No FK to anything,
  // so the engagements truncate above does not clear it. Listed
  // explicitly per the "if a route writes to it, it's in this list"
  // invariant — cannedFindings.test.ts seeds rows directly via drizzle
  // and needs a clean slate between cases.
  "canned_findings",
  // V1-4 / DA-RP-1 (Spec 54 v2) — mnml.ai render rows. `render_outputs`
  // cascades off `viewpoint_renders` which cascades off `engagements`,
  // so the engagements truncate above clears them transitively — but
  // listing them explicitly keeps the "if a route writes to it, it's
  // in this list" invariant honest and means a future test that seeds
  // render rows without going through engagements still gets a clean
  // slate.
  "viewpoint_renders",
  "render_outputs",
  // feat/durable-report-run-state — cross-instance plan-review report-run
  // STATE. No FK to anything (keyed on engagement_id+report_type text, not a
  // real FK — an engagement delete does not cascade to it), so the
  // engagements truncate above does not clear it. Listed per the "if a route
  // writes to it, it's in this list" invariant so the report-run route suite
  // starts from a known-empty state between cases.
  "report_run",
  // Architect inbox read-watermark. No FK to anything, so the
  // engagements truncate above does not clear it. Listed explicitly
  // per the "if a route writes to it, it's in this list" invariant,
  // and so the notifications suite can assert unread-count
  // transitions from a known empty starting state.
  "architect_notification_reads",
  // Task #485 — QA autopilot orchestration tables. `autopilot_findings`
  // and `autopilot_fix_actions` cascade off `autopilot_runs`, so
  // truncating the parent transitively clears the children — but
  // listed explicitly per the "if a route writes to it, it's in this
  // list" invariant so the orchestrator integration suite (and any
  // future suite that queries the latest-run endpoints) starts from
  // a known-empty state between cases.
  "autopilot_runs",
  "autopilot_findings",
  "autopilot_fix_actions",
  // Task #503 — QA triage queue. No FK to anything, so listed
  // explicitly per the "if a route writes to it, it's in this list"
  // invariant.
  "qa_triage_items",
  // Task #482 / #484 — QA dashboard kv (autopilot toggle + notify
  // settings). No FK to anything, so the engagements truncate above
  // does not clear it. qa-autopilot-notify.test.ts seeds it directly.
  "qa_settings",
  "canva_design_pushes",
  "canva_push_jobs",
  "canva_connections",
  "canva_oauth_states",
  "collateral_metering_events",
  "collateral_exports",
  "collateral_export_jobs",
  "place_layer_snapshots",
  "brokerage_brief_runs",
  "brokerage_workspace_shares",
  "brokerage_workspace_attachments",
  "brokerage_workspaces",
  "brokerage_wallet_ledger",
  "brokerage_wallets",
  "brokerage_user_profiles",
  "gtm_events",
  "gtm_consent",
  "user_auth_credentials",
  "brokerage_install_claims",
  "user_usage_metering",
  "workspace_settings",
  // feat/cad-property-store — provider-neutral CAD property-attribute
  // store. No FK to anything (loaded by the @workspace/cad-ingest batch
  // CLI, read by future Property Brief slot adapters), so the
  // engagements truncate above does not clear it. Listed per the
  // "if a route writes to it, it's in this list" invariant so future
  // adapter-route suites start from a known-empty state.
  "cad_property",
  "cad_property_vintage_crosswalk",
  "cad_property_vintage_fallback",
  // feat/txgio-parcel-geometry — self-hosted TxGIO/StratMap parcel
  // geometry store (Hays/Comal). No FK to anything (loaded by the
  // @workspace/cad-ingest txgio-ingest CLI, read by the parcels
  // gis-layer + the point->prop_id resolver), so the engagements
  // truncate does not clear it. Listed per the "if a route writes to
  // it, it's in this list" invariant so store-backed route suites
  // start from a known-empty state.
  "txgio_parcel",
  // feat/txgio-address-points — self-hosted TxGIO/StratMap address-POINT
  // store (point sibling of txgio_parcel). No FK to anything (loaded by
  // the @workspace/cad-ingest address-ingest CLI, read by the geocode /
  // situs->parcel resolver), so the engagements truncate does not clear
  // it. Listed per the "if a route writes to it, it's in this list"
  // invariant so store-backed route suites start from a known-empty
  // state.
  "txgio_address",
  // OPS-9 S1 onboarding ledger, no FK to anything (written by the
  // ingest route from hauska-engine's report wrappers), so the
  // engagements truncate does not clear these. Listed per the "if a
  // route writes to it, it's in this list" invariant so the ingest-route
  // suite starts from a known-empty state.
  "onboarding_ledger_event",
  "jurisdiction_registry_row_mirror",
  "county_gate_cert_state",
  // County Manifest Sprint 1 — county_manifest (254-row denominator) and
  // county_rail (13-row rail dimension) are read by the additive
  // GET /api/county-ledger manifestCells extension but written directly
  // by tests (via drizzle) and by countyManifestSeedCli.ts's generated
  // SQL, not by any route. Listed per the "if a route writes to it, it's
  // in this list" invariant's spirit — countyLedgerRollup/manifest tests
  // seed both tables directly and need a clean slate between cases
  // (county_rail.ordinal carries a UNIQUE constraint, so a second seed
  // pass without truncation between tests would throw).
  "county_manifest",
  "county_rail",
  // feat/manifest-observability-tables — writers in manifestObservability.ts
  // and future county-factory CLIs. FK order: queue/reservation -> run;
  // history/verification optionally reference run.
  "rail_verification",
  "rail_state_history",
  "manifest_slot_queue",
  "manifest_slot_reservation",
  "manifest_jurisdiction_cost",
  "manifest_run",
  // SS-W7 / P-44 — the serving-sweep store. Written by
  // POST /api/serving-sweep/ingest, no FK to anything, so nothing else's
  // CASCADE clears it. Listed per the "if a route writes to it, it's in
  // this list" invariant so the serving-sweep suite starts from a
  // known-empty state (its 503/404 cases assert an EMPTY store, which a
  // row leaked from an earlier test would silently turn green).
  "serving_sweep_county",
  // P-112 email leg — magic-link tokens. No FK to `users` (a token can be
  // requested before any account exists — the verify path is also how a
  // brand-new signup is created), so nothing else's CASCADE clears it.
  "pe_magic_link_tokens",
  "pe_room_invites",
  // T1-A — server-side sessions, per-user token cutoffs and the duplicate-
  // account merge log. No FK to `users` on three of them (they must outlive
  // an account delete), so nothing else's CASCADE clears them.
  "pe_sessions",
  "pe_session_cutoffs",
  "pe_account_merges",
  "pe_account_merge_rows",
  // P-413 / P-492 lifecycle outbox. FK to users — listed so a leftover
  // pending send cannot leak into the next test's lifecycle assertions.
  "pe_lifecycle_outbox",
  // P-492 — the contact record (cascades off users, listed per the
  // invariant), affiliates (no FK to users at all) and the drain's own
  // per-tick record (no FK).
  "ss_contact",
  "affiliate_partner",
  "ss_lifecycle_drain_run",
  // T2-WATCH — Watching tab snapshots, changes and push subscriptions. All
  // cascade off users; listed per the "if a route writes to it" invariant.
  "pe_watch_snapshots",
  "pe_watch_changes",
  "pe_push_subscriptions",
];

/**
 * Construct a fresh Express app that mounts the same router tree the real
 * server uses, but WITHOUT calling startQueueWorker. The background worker
 * would race with our tests' direct queue inserts.
 *
 * Imported lazily so vi.mock declarations in the calling file take effect
 * before the route module graph loads.
 */
export async function buildTestApp(): Promise<Express> {
  const { default: router } = await import("../routes");
  const app = express();
  // Mirror app.ts: cookie-parser → session middleware → routes. Without
  // these, route handlers that read `req.session` (chat, etc.) would
  // crash with "cannot read property 'audience' of undefined" inside the
  // route, which is harder to diagnose than a wiring mismatch caught at
  // setup time. Vitest sets NODE_ENV=test by default, so the dev-only
  // header overrides in `sessionMiddleware` are honored here — that is
  // how route tests opt into a specific audience without minting cookies.
  app.use(cookieParser());
  app.use(express.json({ limit: "10mb" }));
  app.use(express.urlencoded({ extended: true }));
  app.use(sessionMiddleware);
  // Mirror app.ts: browser-proxy end-user identity sits between the session
  // and per-user metering.
  app.use(browserProxyEndUserMiddleware);
  app.use(sessionRevocationMiddleware);
  app.use(userRateLimitMiddleware);
  app.use("/api", router);
  return app;
}

/**
 * G-60: the live `/api/plan-review` mount is a proxy. BFF behavior tests
 * still mount planReviewBff directly so they do not require Cloud Run env.
 */
export async function buildPlanReviewBffTestApp(): Promise<Express> {
  const { default: planReviewBffRouter } = await import(
    "../routes/planReviewBff"
  );
  const app = express();
  app.use(cookieParser());
  app.use(express.json({ limit: "10mb" }));
  app.use(express.urlencoded({ extended: true }));
  app.use(sessionMiddleware);
  app.use(sessionRevocationMiddleware);
  app.use(userRateLimitMiddleware);
  app.use("/api/plan-review", planReviewBffRouter);
  return app;
}

/**
 * Wire up beforeAll/afterEach/afterAll for a route test file. Pass a callback
 * that receives the live `Express` app (rebuilt once after the schema opens).
 */
export function setupRouteTests(
  onReady: (getApp: () => Express) => void = () => {},
  buildApp: () => Promise<Express> = buildTestApp,
): void {
  let app: Express | null = null;

  beforeAll(async () => {
    if (!process.env.PRIVATE_OBJECT_DIR?.trim()) {
      process.env.PRIVATE_OBJECT_DIR = "/test-bucket/private";
    }
    ctx.schema = await createTestSchema();
    app = await buildApp();
    onReady(() => {
      if (!app) throw new Error("setupRouteTests: app not built");
      return app;
    });
  });

  afterEach(async () => {
    if (!ctx.schema) return;
    // A route's detached lifecycle try can still hold a projection transaction;
    // truncating under it deadlocks (CI 2026-10-03). Let it finish first.
    const { settleDetachedLifecycleWork } = await import("../lib/peLifecycleDispatch");
    await settleDetachedLifecycleWork();
    await truncateAll(ctx.schema.pool, TRUNCATE_TABLES);
  });

  afterAll(async () => {
    if (ctx.schema) {
      await dropTestSchema(ctx.schema);
      ctx.schema = null;
    }
    app = null;
  });
}
