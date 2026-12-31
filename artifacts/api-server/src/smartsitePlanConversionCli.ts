/**
 * One-time conversion of the old Smart Site plan accounts to credits
 * (operator ruling 12-06). See `lib/db/src/smartsiteCredits/planConversion.ts`
 * for the rules.
 *
 *   DATABASE_URL=… STRIPE_SECRET_KEY=sk_test_… pnpm exec tsx src/smartsitePlanConversionCli.ts            # dry run
 *   DATABASE_URL=… STRIPE_SECRET_KEY=sk_test_… SMARTSITE_PLAN_CONVERSION_APPLY=yes \
 *     pnpm exec tsx src/smartsitePlanConversionCli.ts --apply                                              # writes
 *
 * The dry run is the default. It reads the database and READS Stripe (the
 * subscription and its latest paid invoice) and prints, per account, the user
 * id, the source and what it would do. It never prints an email address.
 * `--apply` also requires SMARTSITE_PLAN_CONVERSION_APPLY=yes, so a copied
 * dry-run command line can never write by accident.
 *
 * Stripe: an `sk_live_` key is refused unless `--live` is passed. Run migration
 * 0118 first. Lanes never run this against a remote database; the integration
 * seat does.
 */
import pg from "pg";
import { convertPlanAccounts, makePlanConversionStripePort, assertConversionKey } from "@workspace/db/smartsite-credits";

async function main(): Promise<number> {
  const apply = process.argv.includes("--apply");
  const live = process.argv.includes("--live");
  const url = process.env["DATABASE_URL"];
  if (!url) {
    console.error("DATABASE_URL is required");
    return 2;
  }
  if (apply && process.env["SMARTSITE_PLAN_CONVERSION_APPLY"] !== "yes") {
    console.error("--apply also requires SMARTSITE_PLAN_CONVERSION_APPLY=yes");
    return 2;
  }
  let key: string;
  try {
    key = assertConversionKey(process.env["STRIPE_SECRET_KEY"], live);
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    return 2;
  }
  const stripe = makePlanConversionStripePort({ secretKey: key, allowLive: live });
  const pool = new pg.Pool({ connectionString: url, max: 2 });
  try {
    console.log(`mode: ${apply ? "APPLY" : "dry-run (reads the database and Stripe, writes nothing)"}`);
    console.log(`stripe key: ${key.startsWith("sk_live_") ? "LIVE" : "test"}`);
    const results = await convertPlanAccounts(pool, stripe, { apply });
    for (const r of results) {
      const parts = [
        `user ${r.userId}`,
        `source ${r.source ?? "none"}`,
        `tier ${r.tier ?? "none"}`,
        r.action === "skip" ? `SKIP ${r.skipReason}` : r.action,
      ];
      if (r.action === "convert_subscriber") {
        parts.push(`cancel-at-period-end ${r.cancelScheduled ? "yes" : r.cancelAlreadySet ? "already set" : "no"}`);
        parts.push(`credits ${r.credits}${r.alreadyConverted ? " (already granted)" : ""}`);
      }
      if (r.action !== "skip") parts.push(`free credit ${r.freeGrant}`);
      if (r.error) parts.push(`ERROR ${r.error} (nothing written for this account)`);
      console.log(parts.join(" | "));
    }
    const failed = results.filter((r) => r.error).length;
    console.log(
      `accounts: ${results.length}, convert: ${results.filter((r) => r.action !== "skip" && !r.error).length}, skipped: ${results.filter((r) => r.action === "skip").length}, errors: ${failed}`,
    );
    return failed > 0 ? 1 : 0;
  } finally {
    await pool.end();
  }
}

main().then(
  (code) => process.exit(code),
  (err) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  },
);
