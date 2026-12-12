/**
 * Phone-tap fix (Nick 12-12): a control that opens a page is a real anchor.
 * Host iframes on mobile often ignore ui/open-link and block script-driven
 * window.open, so a button that only posts a message does nothing when tapped.
 * An <a href target=_blank> the user taps directly is the one path every
 * sandbox that allows user-initiated popups honours. The click handler
 * (window.__ss.link) only takes the tap over when the host declared openLinks.
 */
import { escapeHtml } from "./panel-lib.js";

/** https only; anything else yields null so the caller falls back to a button. */
export function httpsHref(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const t = value.trim();
  return /^https:\/\/[^\s"'<>]+$/i.test(t) ? t : null;
}

export function pageAnchorHtml(opts: {
  href: string;
  label: string;
  act: string;
  cls?: string;
  node?: string | null;
}): string {
  const href = escapeHtml(opts.href);
  const node = opts.node ? ` data-node="${escapeHtml(opts.node)}"` : "";
  return (
    `<a class="${opts.cls ?? "btn"}" data-act="${opts.act}" data-url="${href}" href="${href}"${node}` +
    ` target="_blank" rel="noopener noreferrer" onclick="window.__ss&&window.__ss.link(this,event)">${opts.label}</a>`
  );
}
