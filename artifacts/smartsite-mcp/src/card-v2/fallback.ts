/**
 * What the card says when the chat host never hands it the property (Grok, 12-27: "Opening the property…" for good).
 * The card stops waiting after a few seconds and links the public card page, which needs no host. It keeps listening:
 * a result that arrives later still draws the card.
 */
import { rec, toolPayload } from "./contract.js";

export const CARD_PAGE_ORIGIN = "https://mcp.smartsite.cloud";
/** From the start of the card, with nothing from the host at all. */
export const FALLBACK_AFTER_MS = 8_000;
/** From the tool input: the host is talking, and the open itself can take a while. */
export const FALLBACK_AFTER_INPUT_MS = 20_000;

const PARCEL_ID = /^48\d{3}:[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

/** The one parcel a tool input or result names, if it names exactly one. Never read from a list of candidates. */
export function parcelIdFrom(value: unknown): string | null {
  const data = toolPayload(value).data;
  if (!data) return null;
  for (const v of [rec(data.parcel)?.id, data.parcelId, data.query]) {
    if (typeof v === "string" && PARCEL_ID.test(v.trim())) return v.trim();
  }
  return null;
}

/** `answered`: the host did deliver a result, and it is not a property card. */
export function fallbackHtml(parcelId: string | null, answered: boolean): string {
  const line = answered ? "No property card in this chat for this result." : "This card did not load in this chat.";
  if (!parcelId) return `<div><p>${line}</p><p>See the reply in the chat.</p></div>`;
  // The id matched PARCEL_ID, so it needs no escaping.
  const url = `${CARD_PAGE_ORIGIN}/card/p/${parcelId}`;
  return `<div><p>${line}</p><p><a class="pe-btn cs-btn" data-variant="primary" data-act="open-public" href="${url}" target="_blank" rel="noopener">Open the card</a></p><p style="overflow-wrap:anywhere;user-select:all">${url}</p></div>`;
}

export function createFallback(show: (html: string) => void) {
  let parcelId: string | null = null;
  let loaded = false;
  let shown = false;
  let answered = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const paint = () => {
    clearTimeout(timer);
    shown = true;
    show(fallbackHtml(parcelId, answered));
  };
  const arm = (ms: number) => {
    clearTimeout(timer);
    timer = setTimeout(paint, ms);
  };
  arm(FALLBACK_AFTER_MS);
  return {
    /** The tool's arguments (ui/notifications/tool-input): kept for the link. */
    input(args: unknown): void {
      if (loaded) return;
      parcelId = parcelIdFrom(args) ?? parcelId;
      if (shown) paint();
      else arm(FALLBACK_AFTER_INPUT_MS);
    },
    /** A delivered result the card cannot draw: say so now, not after the wait. */
    undrawable(result: unknown): void {
      if (loaded) return;
      parcelId = parcelIdFrom(result) ?? parcelId;
      answered = true;
      paint();
    },
    /** A property result the card failed to draw (the map or the draw threw): link the public card now. */
    failed(result: unknown): void {
      parcelId = parcelIdFrom(result) ?? parcelId;
      answered = false;
      paint();
    },
    drawn(): void {
      loaded = true;
      clearTimeout(timer);
    },
  };
}
