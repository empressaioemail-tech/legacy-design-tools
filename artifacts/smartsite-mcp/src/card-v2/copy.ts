/**
 * Copy from inside a chat host's sandboxed frame, where navigator.clipboard is often refused (the Claude Android app).
 * The async clipboard is asked first; the old copy command runs in the same turn, while the click is still being
 * handled (iOS and Android WebViews refuse it afterwards). True when either one copied. The MCP Apps bridge has no
 * copy method to fall back on.
 */
export function copyText(text: string): Promise<boolean> {
  const modern = writeClipboard(text);
  return copyBySelection(text) ? Promise.resolve(true) : modern;
}

function writeClipboard(text: string): Promise<boolean> {
  // a frame without clipboard-write is not asked: asking only raises a policy error
  const policy = (document as unknown as { featurePolicy?: { allowsFeature(f: string): boolean } }).featurePolicy;
  if (!navigator.clipboard?.writeText || policy?.allowsFeature("clipboard-write") === false) return Promise.resolve(false);
  try {
    return navigator.clipboard.writeText(text).then(
      () => true,
      () => false,
    );
  } catch {
    return Promise.resolve(false);
  }
}

function copyBySelection(text: string): boolean {
  const before = document.activeElement as HTMLElement | null;
  const area = document.createElement("textarea");
  area.value = text;
  area.setAttribute("readonly", "");
  area.style.cssText = "position:fixed;top:0;left:-9999px;opacity:0";
  document.body.appendChild(area);
  try {
    area.focus({ preventScroll: true });
    area.select();
    area.setSelectionRange(0, text.length);
    return document.execCommand("copy");
  } catch {
    return false;
  } finally {
    area.remove();
    before?.focus?.({ preventScroll: true });
  }
}
