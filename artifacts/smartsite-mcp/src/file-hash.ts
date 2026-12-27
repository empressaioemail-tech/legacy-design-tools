/**
 * SHA-256 of an export file behind a download link, so whoever imports the link can check what it got
 * (Naevus import_from_url `expectedSha256`). The bytes hashed are the ones the link route streams.
 */
import { createHash } from "node:crypto";

export const sha256Hex = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");

const MAX_HASH_BYTES = 256 * 1024 * 1024;

/** Hash a response body as it arrives. Null (field left off) when it is empty, over the bound or cut short. */
export async function sha256OfBody(res: Response): Promise<string | null> {
  if (!res.body) return null;
  const hash = createHash("sha256");
  let size = 0;
  try {
    for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
      size += chunk.byteLength;
      if (size > MAX_HASH_BYTES) return null;
      hash.update(chunk);
    }
  } catch {
    return null;
  }
  return size > 0 ? hash.digest("hex") : null;
}
