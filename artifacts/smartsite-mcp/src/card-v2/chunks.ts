/** Card v2: assembles a report's bytes from repeated get_report calls (base64 chunks, byte offsets). Pure: no DOM. */
import { httpsUrl, rec } from "./contract.js";

export type ReportFile = { bytes: Uint8Array; fileName: string; url: string | null };
export type ReportOutcome = { ok: true; file: ReportFile } | { ok: false; data: Record<string, unknown> | null };

export const MAX_REPORT_BYTES = 40 * 1024 * 1024;
const MAX_CHUNKS = 2000;

export function decodeBase64(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/**
 * `fetchChunk(offset)` returns the payload of one get_report call. A payload without `base64` is a state
 * (preparing, credit_required, an error) and is handed back to the caller. A chunk out of place, a `next`
 * that does not move forward, or a short total throws: a cut-off PDF is never shown as the report.
 */
export async function assembleReport(
  fetchChunk: (offset: number) => Promise<Record<string, unknown> | null>,
  onProgress?: (received: number, total: number) => void,
): Promise<ReportOutcome> {
  let offset = 0;
  let out: Uint8Array | null = null;
  let fileName = "report.pdf";
  let url: string | null = null;
  for (let i = 0; i < MAX_CHUNKS; i++) {
    const data = rec(await fetchChunk(offset));
    if (!data || typeof data.base64 !== "string") return { ok: false, data };
    const total = data.total;
    if (typeof total !== "number" || !Number.isInteger(total) || total <= 0 || total > MAX_REPORT_BYTES) throw new Error("report_bad_total");
    if (typeof data.offset === "number" && data.offset !== offset) throw new Error("report_chunk_out_of_place");
    if (!out) out = new Uint8Array(total);
    else if (out.length !== total) throw new Error("report_total_changed");
    const part = decodeBase64(data.base64);
    if (offset + part.length > total) throw new Error("report_too_long");
    out.set(part, offset);
    offset += part.length;
    if (typeof data.fileName === "string" && data.fileName) fileName = data.fileName.replace(/[\\/:*?"<>|]+/g, "-");
    url = httpsUrl(data.url) ?? url;
    onProgress?.(offset, total);
    if (data.next === null || data.next === undefined) {
      if (offset !== total) throw new Error("report_short");
      return { ok: true, file: { bytes: out, fileName, url } };
    }
    if (data.next !== offset || part.length === 0) throw new Error("report_bad_next");
  }
  throw new Error("report_too_many_chunks");
}
