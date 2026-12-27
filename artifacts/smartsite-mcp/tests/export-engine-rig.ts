/**
 * A fake engine-api for the site plan and terrain export tests.
 *
 * The export code calls engine-api directly over fetch. This rig answers those calls from a script keyed by the
 * operation the call is (status, refresh, download), and records each call under that operation's name with the
 * arguments that mattered, so a test can read the sequence the code ran.
 *
 *   check_parcel_site_plan_export_status   GET  /v1/property-nodes/{id}/site-plan-export[?footprint=]
 *   refresh_parcel_site_plan_export        POST /v1/property-nodes/{id}/site-plan-export/refresh
 *   download_parcel_site_plan_export       GET  /v1/property-nodes/{id}/site-plan-export/download?format=[&footprint=]
 *   refresh_parcel_terrain_export          POST /v1/property-nodes/{id}/terrain-export/refresh
 *   download_parcel_terrain_export         GET  /v1/property-nodes/{id}/terrain-export/download?format=
 *
 * A script answer is { data, isError?, status? }. `data` is the engine's JSON body (a { data: ... } envelope is unwrapped,
 * since older fixtures still carry one). isError answers with HTTP 500 and the body text (`raw` when given). A download
 * answer whose data has `download.base64` answers the file's bytes; one with only `download.byteCount` answers a file the
 * engine reports as big (content-length, no read needed); one with no download answers an empty 200.
 */
export type ScriptAnswer = { data: unknown; isError?: boolean; status?: number };
export type Call = { name: string; args: Record<string, unknown>; headers: Record<string, string>; url: string; method: string };

export const ENGINE_BASE = "https://engine.test";
export const ENGINE_CONFIG = { baseUrl: ENGINE_BASE, gateToken: "gate-token-for-tests" };

export function engineRig(answers: Record<string, ScriptAnswer[]>, startMs = Date.parse("2026-12-13T19:06:15Z")) {
  const calls: Call[] = [];
  let t = startMs;
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = init?.method ?? "GET";
    const headers = Object.fromEntries(Object.entries((init?.headers ?? {}) as Record<string, string>).map(([k, v]) => [k.toLowerCase(), v]));
    const m = url.pathname.match(/^\/v1\/property-nodes\/([^/]+)\/(site-plan-export|terrain-export)(\/refresh|\/download)?$/);
    if (!m) throw new Error(`unexpected engine call ${method} ${url.pathname}`);
    const parcel = decodeURIComponent(m[1]!);
    const kind = m[2] === "site-plan-export" ? "site_plan" : "terrain";
    const leg = m[3] === "/refresh" ? "refresh" : m[3] === "/download" ? "download" : "check";
    const name = `${leg === "check" ? "check" : leg}_parcel_${kind}_export${leg === "check" ? "_status" : ""}`;
    const args: Record<string, unknown> = { parcel_node_id: parcel };
    if (leg === "download") args.format = url.searchParams.get("format");
    const fp = url.searchParams.get("footprint");
    if (fp) args.footprint_key = fp;
    if (leg === "refresh" && init?.body) {
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      if (body.proposedFootprint) args.proposed_footprint = body.proposedFootprint;
    }
    calls.push({ name, args, headers, url: url.toString(), method });
    const q = answers[name];
    if (!q || q.length === 0) throw new Error(`unexpected call ${name}`);
    const next = q.length > 1 ? q.shift()! : q[0]!;
    const raw = next.data as Record<string, unknown>;
    const body = (raw && typeof raw.data === "object" && raw.data ? raw.data : raw) as Record<string, unknown>;
    if (next.isError || (next.status && next.status >= 400)) {
      const text = typeof body?.raw === "string" ? body.raw : JSON.stringify(body ?? {});
      return new Response(text, { status: next.status ?? 500 });
    }
    if (leg === "download") {
      const dl = (body?.download ?? {}) as { base64?: string; contentType?: string; byteCount?: number };
      const type = dl.contentType ?? "application/octet-stream";
      if (typeof dl.base64 === "string") return new Response(Buffer.from(dl.base64, "base64"), { status: 200, headers: { "content-type": type } });
      if (typeof dl.byteCount === "number") return new Response(null, { status: 200, headers: { "content-type": type, "content-length": String(dl.byteCount) } });
      return new Response(new Uint8Array(0), { status: 200, headers: { "content-type": type } });
    }
    return new Response(JSON.stringify(body ?? {}), { status: leg === "refresh" && kind === "site_plan" ? 202 : 200 });
  }) as typeof fetch;
  const deps = {
    loadConfig: () => ENGINE_CONFIG,
    fetchImpl,
    sleep: async (ms: number) => {
      t += ms;
    },
    now: () => t,
  };
  return { deps, calls, names: () => calls.map((c) => c.name) };
}
