/** Card v2: the way out of full screen. The map's own expand button sits under every panel, so each panel header carries one. */

const COLLAPSE = `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5"/></svg>`;

/** A panel header's "Exit full screen" button; nothing in the chat. data-act="expand" is the map button's own request. */
export function exitFullButton(displayMode: string): string {
  if (displayMode !== "fullscreen") return "";
  return `<button type="button" class="pe-btn cs-x cs-exit" data-variant="bare" data-act="expand" aria-label="Exit full screen" title="Exit full screen">${COLLAPSE}</button>`;
}

export type EscapeState = { displayMode: string; reader: boolean; details: boolean; asking: boolean; sheet: boolean; menu: boolean };
export type EscapeStep = "reader" | "details" | "asking" | "sheet" | "menu" | "exit";

/** What one Esc does in full screen: close what is open on top, else leave full screen. Null in the chat. */
export function escapeStep(s: EscapeState): EscapeStep | null {
  if (s.displayMode !== "fullscreen") return null;
  if (s.reader) return "reader";
  if (s.details) return "details";
  if (s.asking) return "asking";
  if (s.sheet) return "sheet";
  return s.menu ? "menu" : "exit";
}
