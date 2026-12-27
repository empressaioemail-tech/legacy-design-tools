/**
 * The card's read of the 3D model: the chunks of site_model, asked again while the server says the model is still
 * being built. Kept apart from app.ts so it can run without a page.
 */

export const ASK_AGAIN_MS = 5_000;
export const GIVE_UP_AFTER_MS = 2 * 60_000;
export const SLOW_MESSAGE = "The 3D model is taking longer than usual. Try again in a minute.";
const UNREADABLE = "The 3D model could not be loaded just now. Try again in a minute.";
const MAX_CHUNKS = 60;

export type SiteModelLoad = { ok: true; model: unknown } | { ok: false; message: string; retry: boolean };

/** Null when nobody is waiting any more (alive() turned false). */
export async function loadSiteModel(
  ask: (offset: number) => Promise<Record<string, unknown> | null | undefined>,
  opts: { alive(): boolean; onPreparing(message: string): void; sleep?: (ms: number) => Promise<void>; now?: () => number },
): Promise<SiteModelLoad | null> {
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const now = opts.now ?? Date.now;
  const started = now();
  try {
    let text = "";
    let offset = 0;
    for (let chunks = 0; chunks < MAX_CHUNKS; ) {
      const data = await ask(offset);
      if (!opts.alive()) return null;
      const message = typeof data?.message === "string" ? data.message : null;
      if (data?.state === "preparing") {
        if (now() - started >= GIVE_UP_AFTER_MS) return { ok: false, message: SLOW_MESSAGE, retry: true };
        opts.onPreparing(message ?? "Building the 3D model\u2026");
        await sleep(ASK_AGAIN_MS);
        if (!opts.alive()) return null;
        continue;
      }
      if (data?.state !== "ready" || typeof data.chunk !== "string") {
        return { ok: false, message: message ?? UNREADABLE, retry: data?.retry !== false };
      }
      text += data.chunk;
      chunks++;
      if (typeof data.next !== "number") break;
      offset = data.next;
    }
    return { ok: true, model: JSON.parse(text) as unknown };
  } catch {
    return opts.alive() ? { ok: false, message: UNREADABLE, retry: true } : null;
  }
}
