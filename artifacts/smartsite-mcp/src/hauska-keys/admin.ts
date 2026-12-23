/**
 * /admin/keys: mint, list, patch, revoke. Ported from hauska-mcp-server
 * src/admin.ts (keys routes only; the MCP introspection routes stay behind
 * with hauska-mcp-server and have no caller here). Gated by the
 * X-Hauska-Admin-Key bootstrap key (adminAuthMiddleware).
 *
 *   POST   /admin/keys           mint a key (raw_key returned ONCE)
 *   GET    /admin/keys           list keys (never the raw key or the hash)
 *   PATCH  /admin/keys/:key_id   update tier, product, tenant, status, notes
 *   DELETE /admin/keys/:key_id   revoke (soft: status -> 'revoked')
 */
import { Router } from "express";
import { z } from "zod";

import { defaultKeyLog, type KeyLog } from "./auth.js";
import { generateKey } from "./keys.js";
import type { KeyStatus, KeyStore } from "./store.js";
import { PRODUCTS, TIERS, type Product, type Tier } from "./tiers.js";

const TIER_ENUM = z.enum(TIERS as readonly [Tier, ...Tier[]]);
const PRODUCT_ENUM = z.enum(PRODUCTS as readonly [Product, ...Product[]]);
const STATUS_ENUM = z.enum(["active", "revoked", "past_due", "canceled"] as const satisfies readonly KeyStatus[]);

const CreateBody = z.object({
  tier: TIER_ENUM,
  product: PRODUCT_ENUM.default("public"),
  jurisdiction_tenant: z.string().min(1).max(200).nullable().optional(),
  platform_internal: z.boolean().optional().default(false),
  owner_email: z.string().email(),
  owner_name: z.string().min(1).max(200).optional(),
  notes: z.string().max(2000).optional(),
});

const PatchBody = z
  .object({
    tier: TIER_ENUM.optional(),
    product: PRODUCT_ENUM.optional(),
    jurisdiction_tenant: z.string().min(1).max(200).nullable().optional(),
    platform_internal: z.boolean().optional(),
    status: STATUS_ENUM.optional(),
    notes: z.string().max(2000).nullable().optional(),
    stripe_customer_id: z.string().min(1).max(200).nullable().optional(),
  })
  .refine(
    (v) =>
      v.tier !== undefined ||
      v.product !== undefined ||
      v.jurisdiction_tenant !== undefined ||
      v.platform_internal !== undefined ||
      v.status !== undefined ||
      v.notes !== undefined ||
      v.stripe_customer_id !== undefined,
    "At least one of tier, product, jurisdiction_tenant, platform_internal, status, notes, stripe_customer_id must be provided.",
  );

export function buildAdminRouter(keys: KeyStore, log: KeyLog = defaultKeyLog): Router {
  const router = Router();

  router.post("/keys", async (req, res) => {
    const parsed = CreateBody.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: "Invalid body", details: parsed.error.flatten() });
    }
    const generated = generateKey(parsed.data.tier);
    try {
      const row = await keys.insertKey({
        key_hash: generated.hash,
        tier: parsed.data.tier,
        product: parsed.data.product,
        jurisdiction_tenant: parsed.data.jurisdiction_tenant ?? null,
        platform_internal: parsed.data.platform_internal,
        owner_email: parsed.data.owner_email,
        owner_name: parsed.data.owner_name ?? null,
        notes: parsed.data.notes ?? null,
      });
      log("admin_key_minted", { key_id: row.key_id, tier: row.tier, product: row.product, owner_email: row.owner_email });
      // raw is returned ONCE here. Never logged, never stored after this.
      return res.status(201).json({
        ...row,
        raw_key: generated.raw,
        warning: "The raw_key field is shown only on creation. Store it now; it cannot be retrieved later.",
      });
    } catch (err) {
      log("admin_key_mint_failed", { error: String(err) });
      return res.status(500).json({ error: "Mint failed." });
    }
  });

  router.get("/keys", async (_req, res) => {
    try {
      return res.json({ keys: await keys.listKeys() });
    } catch (err) {
      log("admin_key_list_failed", { error: String(err) });
      return res.status(500).json({ error: "List failed." });
    }
  });

  router.patch("/keys/:key_id", async (req, res) => {
    const parsed = PatchBody.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: "Invalid body", details: parsed.error.flatten() });
    }
    try {
      const row = await keys.updateKey(req.params.key_id, parsed.data);
      if (!row) return res.status(404).json({ error: "Key not found." });
      log("admin_key_patched", { key_id: row.key_id, patch: parsed.data });
      return res.json(row);
    } catch (err) {
      log("admin_key_patch_failed", { error: String(err) });
      return res.status(500).json({ error: "Patch failed." });
    }
  });

  router.delete("/keys/:key_id", async (req, res) => {
    try {
      const row = await keys.revokeKey(req.params.key_id);
      if (!row) return res.status(404).json({ error: "Key not found." });
      log("admin_key_revoked", { key_id: row.key_id });
      return res.json(row);
    } catch (err) {
      log("admin_key_revoke_failed", { error: String(err) });
      return res.status(500).json({ error: "Revoke failed." });
    }
  });

  return router;
}
