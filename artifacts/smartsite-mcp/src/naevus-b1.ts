/**
 * The connector's door to the person's Naevus rooms, on the PUBLIC Naevus developer API (B1, naevus.io /v1/*) and nothing else
 * (Smart Site on Naevus ledger: every Naevus capability Smart Site uses is one any developer can use).
 *
 * Same identity model as the web app (hauska-map api/_lib/naevus-b1): one app credential (server only), and every call names the
 * Smart Site account it acts for as a delegated end user, external_user_id "ss_<Smart Site user id>". POST /v1/end-users is
 * idempotent on that id, so the web app and the connector reach the same rooms with no mapping table.
 *
 * What the own-plan-file flow needs (board 3ey37a4s, Nick 12-13):
 *   - the room about a property: GET /v1/rooms, client_ref "ss1;p=<parcelNodeId>[;b=...]" (hauska-map room-property.ts);
 *   - its files: GET /v1/rooms/:id/files;
 *   - one file's bytes: POST /v1/files/:id/download-links (shares scope, editor role, never owner_only), then a server-side GET;
 *   - the placed building record: POST /v1/rooms/:id/files (raw bytes, X-Naevus-File-Name).
 * Never an in-app Allow, never the Smart Files MCP create_download_link.
 *
 * A download link's URL is a bearer secret: it is never logged, never returned to the caller, never put in an error.
 */

export const B1_DEFAULT_TTL_SECONDS = 120;
/** A plan file larger than this is not read (the DXF reader's own cap is 30 MB). */
export const B1_PLAN_FILE_MAX_BYTES = 30 * 1024 * 1024;
const CALL_TIMEOUT_MS = 15_000;
const BYTES_TIMEOUT_MS = 30_000;

/** A room's job (job rooms board SZCSeNZ5, Nick 12-13): the Hauska job name or SP-XXXX stock plan, and the one parcel it is on. */
export type B1RoomJob = { key: string; parcel_id: string | null; address?: string | null; set_at?: string | null };
export type B1Room = {
  id: string;
  name: string;
  /** Your role on your own room; the clamped grant role on a room shared into you. */
  role: string;
  archived: boolean;
  client_ref?: string;
  created_at?: string | null;
  /** "own" or "shared" (a room an owner added this app to). Absent on a server before job rooms. */
  access?: "own" | "shared";
  job?: B1RoomJob | null;
};
export type B1RoomFile = {
  id: string;
  room_id: string;
  name: string;
  kind: string;
  content_type?: string | null;
  size: number;
  version: number;
  sha256: string | null;
  share_policy: "owner_only" | null;
  client_ref?: string;
  created_at: string | null;
};

export class B1CallError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(code);
  }
}

export type B1Config = { baseUrl: string; appKey: string };

/** The B1 config, or null when rooms are not switched on for the connector (SS_ROOMS_ENABLED=1, same switch as the web app). */
export function b1ConfigFromEnv(env: NodeJS.ProcessEnv = process.env): B1Config | null {
  if (env.SS_ROOMS_ENABLED !== "1") return null;
  const baseUrl = (env.NAEVUS_B1_BASE_URL ?? "").trim().replace(/\/+$/, "");
  const appKey = (env.NAEVUS_B1_APP_KEY ?? "").trim();
  if (!/^https:\/\//.test(baseUrl) || !appKey) return null;
  return { baseUrl, appKey };
}

/** The room's property, when its client_ref names one ("ss1;p=<parcelNodeId>..."). Never throws. */
export function roomParcelNodeId(clientRef: unknown): string | null {
  if (typeof clientRef !== "string" || clientRef.length > 128) return null;
  const m = /^ss1;p=([0-9]{5}:[A-Za-z0-9._-]{1,40})(?:;|$)/.exec(clientRef);
  return m ? m[1]! : null;
}

export type B1Deps = { fetchImpl?: typeof fetch; newKey?: () => string };

export class B1 {
  private readonly f: typeof fetch;
  private readonly newKey: () => string;
  constructor(
    private readonly cfg: B1Config,
    deps: B1Deps = {},
  ) {
    this.f = deps.fetchImpl ?? fetch;
    this.newKey = deps.newKey ?? (() => globalThis.crypto.randomUUID());
  }

  private async call<T>(
    method: "GET" | "POST",
    path: string,
    o: { as?: string; json?: unknown; raw?: Uint8Array; headers?: Record<string, string>; idem?: string } = {},
  ): Promise<T> {
    const headers: Record<string, string> = { Accept: "application/json", Authorization: `Bearer ${this.cfg.appKey}`, ...o.headers };
    if (o.as) headers["X-Naevus-On-Behalf-Of"] = o.as;
    if (method === "POST") headers["Idempotency-Key"] = o.idem ?? this.newKey();
    let body: RequestInit["body"];
    if (o.raw) {
      headers["Content-Type"] = "application/octet-stream";
      body = o.raw as unknown as RequestInit["body"];
    } else if (o.json !== undefined) {
      headers["Content-Type"] = "application/json";
      body = JSON.stringify(o.json);
    }
    const t = AbortSignal.timeout(CALL_TIMEOUT_MS);
    let res: Response;
    try {
      res = await this.f(`${this.cfg.baseUrl}${path}`, { method, headers, body, signal: t });
    } catch {
      throw new B1CallError(0, "upstream_unreachable");
    }
    const parsed = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok) throw new B1CallError(res.status, typeof parsed.error === "string" ? parsed.error : `http_${res.status}`);
    return parsed as T;
  }

  /** The delegated end user (eu_...) for one Smart Site account. Idempotent on external_user_id. */
  async endUser(smartSiteUserId: string): Promise<string> {
    const ext = `ss_${smartSiteUserId}`;
    const r = await this.call<{ id?: unknown }>("POST", "/v1/end-users", { json: { external_user_id: ext }, idem: `eu:${ext}` });
    if (typeof r.id !== "string") throw new B1CallError(502, "end_user_unreadable");
    return r.id;
  }

  /** Own rooms and rooms shared into the end user. parcel_id / job_key filter on the room's job (rooms with no job never match). */
  async rooms(as: string, q: { parcel_id?: string; job_key?: string } = {}): Promise<B1Room[]> {
    const qs = new URLSearchParams();
    if (q.parcel_id) qs.set("parcel_id", q.parcel_id);
    if (q.job_key) qs.set("job_key", q.job_key);
    const qstr = qs.toString();
    const r = await this.call<{ rooms?: unknown }>("GET", `/v1/rooms${qstr ? `?${qstr}` : ""}`, { as });
    return Array.isArray(r.rooms) ? (r.rooms as B1Room[]) : [];
  }

  async files(as: string, roomId: string): Promise<B1RoomFile[]> {
    const r = await this.call<{ files?: unknown }>("GET", `/v1/rooms/${encodeURIComponent(roomId)}/files`, { as });
    return Array.isArray(r.files) ? (r.files as B1RoomFile[]) : [];
  }

  /**
   * One file's bytes, read server-side through a short-lived download link. The link is used once, here, and dropped.
   * Refuses (file_too_large) before reading past maxBytes.
   */
  async fileBytes(as: string, fileId: string, maxBytes = B1_PLAN_FILE_MAX_BYTES): Promise<Uint8Array> {
    const link = await this.call<{ url?: unknown; size?: unknown }>("POST", `/v1/files/${encodeURIComponent(fileId)}/download-links`, {
      as,
      json: { ttl_seconds: B1_DEFAULT_TTL_SECONDS },
    });
    if (typeof link.url !== "string" || !/^https:\/\//.test(link.url)) throw new B1CallError(502, "download_link_unreadable");
    if (typeof link.size === "number" && link.size > maxBytes) throw new B1CallError(413, "file_too_large");
    let res: Response;
    try {
      res = await this.f(link.url, { method: "GET", signal: AbortSignal.timeout(BYTES_TIMEOUT_MS) });
    } catch {
      throw new B1CallError(0, "download_failed");
    }
    if (!res.ok || !res.body) {
      await res.body?.cancel().catch(() => undefined);
      throw new B1CallError(res.status || 502, res.status === 410 ? "link_expired" : "download_failed");
    }
    const reader = res.body.getReader();
    const parts: Uint8Array[] = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new B1CallError(413, "file_too_large");
      }
      parts.push(value);
    }
    const out = new Uint8Array(total);
    let at = 0;
    for (const p of parts) {
      out.set(p, at);
      at += p.byteLength;
    }
    return out;
  }

  /** Adds a file to the room (B1 keeps every earlier one; the newest by name is the current record). */
  async addFile(as: string, roomId: string, name: string, bytes: Uint8Array, clientRef: string, idem: string): Promise<B1RoomFile> {
    return this.call<B1RoomFile>("POST", `/v1/rooms/${encodeURIComponent(roomId)}/files`, {
      as,
      raw: bytes,
      headers: { "X-Naevus-File-Name": name, "X-Naevus-Client-Ref": clientRef },
      idem,
    });
  }
}
