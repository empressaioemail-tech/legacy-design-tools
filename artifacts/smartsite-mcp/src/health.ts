import { isAuthConfigured, loadAuthConfig, type AuthConfig } from "./auth.js";
import { LISTED_TOOLS, SERVER_NAME, SERVER_VERSION } from "./constants.js";
import {
  loadHauskaMcpConfig,
  probeHauskaMcpHealth,
  type HauskaDepHealth,
} from "./hauska-client.js";

export type HealthReport = {
  status: "ok" | "degraded";
  service: "smartsite-mcp";
  name: typeof SERVER_NAME;
  version: typeof SERVER_VERSION;
  authConfigured: boolean;
  cortexConfigured: boolean;
  revision: string;
  /** Smart Site liveness only; Hauska MCP is on GET /health/dependencies. */
  failureDomain: "smartsite-mcp";
};

export type DependenciesHealthReport = {
  service: "smartsite-mcp-dependencies";
  dependencies: {
    hauska_mcp: HauskaDepHealth;
  };
};

/**
 * `authConfigured` is the /mcp gate predicate itself (auth.ts
 * isAuthConfigured), so /health cannot report ok while /mcp 503s on
 * auth_not_configured. Pass the app's AuthConfig to keep the two on one
 * object; the default reads the same env the gate reads at boot.
 */
export function buildHealthReport(
  authConfig: AuthConfig = loadAuthConfig(),
): HealthReport {
  const authConfigured = isAuthConfigured(authConfig);
  const cortexConfigured = Boolean(
    process.env.CORTEX_API_BASE_URL && process.env.SERVICE_API_KEY,
  );

  return {
    status: authConfigured && cortexConfigured ? "ok" : "degraded",
    service: "smartsite-mcp",
    name: SERVER_NAME,
    version: SERVER_VERSION,
    authConfigured,
    cortexConfigured,
    // SOURCE_REVISION is the full commit SHA, baked in by do-image.yml (--build-arg). K_REVISION is the retired Cloud Run name.
    revision: process.env.SOURCE_REVISION || process.env.K_REVISION || "local",
    failureDomain: "smartsite-mcp",
  };
}

export async function buildDependenciesHealthReport(): Promise<DependenciesHealthReport> {
  const hauskaConfig = loadHauskaMcpConfig();
  const hauska_mcp = await probeHauskaMcpHealth(hauskaConfig);
  return {
    service: "smartsite-mcp-dependencies",
    dependencies: { hauska_mcp },
  };
}

export function renderLlmsTxt(publicHost = "https://mcp.smartsite.cloud"): string {
  const toolLines = LISTED_TOOLS.map((t) => `- ${t.title} (\`${t.name}\`): ${t.description}`).join("\n");

  return `# Smart Site MCP

Smart Site is the Empressa property intelligence product. This MCP server exposes Smart Site jobs, each charged from the caller's credit.

Endpoint: ${publicHost}/mcp
Protocol: Streamable HTTP (MCP 2025-03-26)
Authorization: OAuth 2.1 + PKCE against the Smart Site account (WorkOS AuthKit). Requests without a signed-in account are not accepted.

Tools (${LISTED_TOOLS.length}):
${toolLines}
`;
}
