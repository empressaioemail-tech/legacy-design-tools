/** The phone app's icons (DOM and paths copied from its components, via the approved prototype). */
const svg = (inner: string, size = "") =>
  `<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"${size}>${inner}</svg>`;
const stroke = (d: string) => `<path d="${d}" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>`;

export const ICONS = {
  siteplan: svg(stroke("M6 3h8l4 4v14H6V3Zm8 0v4h4")),
  feasibility: svg(stroke("M4 12.5 9.5 18 20 6.5")),
  flood: svg(stroke("M3 9c3-3 6-3 9 0s6 3 9 0M3 15c3-3 6-3 9 0s6 3 9 0")),
  details: svg(stroke("m9 5 7 7-7 7")),
  back: svg(stroke("M15 18l-6-6 6-6")),
  close: svg(stroke("M18 6 6 18M6 6l12 12")),
  info: svg(stroke("M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18Zm0 8v5m0-8.5v.01"), ' width="16" height="16"'),
  layers: svg(stroke("m12 3 9 5-9 5-9-5 9-5Zm-9 9 9 5 9-5M3 16l9 5 9-5"), ' width="22" height="22"'),
  locate: `<svg width="24" height="24" viewBox="0 0 24 24" aria-hidden="true" fill="none"><circle cx="12" cy="12" r="4" stroke="currentColor" stroke-width="2.2"/><path d="M12 2v4m0 12v4M2 12h4m12 0h4" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/><circle cx="12" cy="12" r="1.7" fill="var(--ss-logo-dot)"/></svg>`,
  copy: svg(stroke("M9 9h11v11H9V9ZM5 15H4V4h11v1"), ' width="20" height="20"'),
  check: svg(stroke("M4 12.5 9.5 18 20 6.5"), ' width="20" height="20"'),
  brand: `<svg width="16" height="16" viewBox="0 0 76 76" fill="none" aria-hidden="true" stroke="currentColor" stroke-width="6"><circle cx="38" cy="38" r="26"/><path d="M38 2v14M38 60v14M2 38h14M60 38h14"/></svg>`,
};
