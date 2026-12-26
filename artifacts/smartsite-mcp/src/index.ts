import dotenv from "dotenv";

import { SERVER_NAME } from "./constants.js";
import {
  MAPBOX_CARD_TOKEN_ENV_NAME,
  MapboxCardTokenError,
  requireMapboxCardToken,
} from "./mapbox-card-token.js";
import {
  PARCEL_TILES_ORIGIN_ENV_NAME,
  ParcelTilesOriginError,
  requireParcelTilesOrigin,
} from "./parcel-tiles-origin.js";

dotenv.config();

const PORT = parseInt(process.env.PORT ?? "8080", 10);

/** P-446: refuse to boot without parcel tile origin (D-42), not at page-build time only. */
export function assertParcelTilesOriginConfigured(): void {
  requireParcelTilesOrigin();
}

/** P-462: refuse to boot without a public Mapbox card token. No Esri fallback. */
export function assertMapboxCardTokenConfigured(): void {
  requireMapboxCardToken();
}

async function main(): Promise<void> {
  // Local preview over fixture records (property card v2). Before the production boot checks and before
  // anything that opens the database is imported; refuses to start when DATABASE_URL is set.
  if (process.env.SMARTSITE_PREVIEW === "1" || process.argv.includes("--preview")) {
    const { startPreview } = await import("./property-card-v2/preview.js");
    await startPreview(PORT);
    return;
  }
  try {
    assertParcelTilesOriginConfigured();
    assertMapboxCardTokenConfigured();
  } catch (err) {
    if (err instanceof ParcelTilesOriginError || err instanceof MapboxCardTokenError) {
      console.error(
        JSON.stringify({
          event: "smartsite_mcp_boot_refused",
          refusal: err.refusal,
          message: err.message,
          env: err instanceof MapboxCardTokenError ? MAPBOX_CARD_TOKEN_ENV_NAME : PARCEL_TILES_ORIGIN_ENV_NAME,
        }),
      );
      process.exit(1);
    }
    throw err;
  }
  if (process.argv.includes("--print-app-html")) {
    const { buildAppHtml } = await import("./mcp-app.js");
    // Exit only once stdout has drained. On a POSIX pipe the write is asynchronous, and exiting
    // straight after it cut the page off mid-script in CI (P-456, #947): the card never booted.
    await new Promise<void>((resolve, reject) =>
      process.stdout.write(buildAppHtml(), (err) => (err ? reject(err) : resolve())),
    );
    process.exit(0);
  }
  const { createSmartsiteMcpApp } = await import("./app.js");
  const { isAuthConfigured, loadAuthConfig } = await import("./auth.js");
  const authConfig = loadAuthConfig();
  const app = createSmartsiteMcpApp({ authConfig });

  app.listen(PORT, () => {
    console.log(
      JSON.stringify({
        event: "smartsite_mcp_listen",
        port: PORT,
        name: SERVER_NAME,
        authConfigured: isAuthConfigured(authConfig),
      }),
    );
  });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
