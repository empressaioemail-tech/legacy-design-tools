/**
 * The hosted card pages (/card/...) framed by another page: tell it how tall the content is, and stay usable while the
 * frame is shorter than that. Kept apart from app.ts so it can run without a page.
 */

/** Sent to the framing page. It identifies the sender by event.source, so it is posted to "*". */
export const CARD_HEIGHT_MESSAGE = "smartsite:card-height";

/** One post per animation frame at most, and only when the whole-pixel height changed. Nothing when not framed. */
export function createHeightPoster(deps: {
  framed: boolean;
  /** The full content height in CSS px; null when there is nothing to measure. */
  height(): number | null;
  post(message: { type: typeof CARD_HEIGHT_MESSAGE; height: number }): void;
  frame(run: () => void): void;
}): () => void {
  let pending = false;
  let sent: number | null = null;
  return () => {
    if (!deps.framed || pending) return;
    pending = true;
    deps.frame(() => {
      pending = false;
      const raw = deps.height();
      if (raw === null) return;
      const height = Math.ceil(raw);
      if (height <= 0 || height === sent) return;
      sent = height;
      deps.post({ type: CARD_HEIGHT_MESSAGE, height });
    });
  };
}

/**
 * The content's height with the map at its normal height, and whether the frame is too short for it. The height never
 * depends on the short layout, so a framing page that sizes the frame to it gets the normal card and stays there.
 */
export function frameFit(m: { cardHeight: number; stageHeight: number; stageNormal: number; frameHeight: number }): { natural: number; short: boolean } {
  const natural = Math.ceil(m.cardHeight + (m.stageHeight > 0 ? m.stageNormal - m.stageHeight : 0));
  return { natural, short: natural > m.frameHeight + 1 };
}
