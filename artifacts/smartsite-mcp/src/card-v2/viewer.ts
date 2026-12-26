/**
 * Card v2: the in-chat PDF viewer. pdf.js is bundled and runs on the main thread (its "fake worker"): handing it
 * the worker module on globalThis means no blob or network worker, which a chat sandbox may refuse.
 */
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.min.mjs";
import * as pdfWorker from "pdfjs-dist/legacy/build/pdf.worker.min.mjs";

(globalThis as unknown as { pdfjsWorker: unknown }).pdfjsWorker = pdfWorker;

const MAX_CANVAS_PIXELS = 4_000_000;

export async function showPdf(bytes: Uint8Array, well: HTMLElement) {
  const doc = await pdfjs.getDocument({ data: bytes.slice(), isEvalSupported: false, useSystemFonts: true }).promise;
  const pages = await Promise.all(Array.from({ length: doc.numPages }, (_, i) => doc.getPage(i + 1)));
  const holder = document.createElement("div");
  holder.className = "v2-reader-pages";
  let zoom = 1;
  let generation = 0;
  let observer: IntersectionObserver | null = null;
  let closed = false;
  // pdf.js refuses two renders on one page at once, so renders run one at a time.
  let queue: Promise<void> = Promise.resolve();

  function layout() {
    const gen = ++generation;
    observer?.disconnect();
    const width = Math.max(200, well.clientWidth - 16) * zoom;
    holder.textContent = "";
    observer = new IntersectionObserver((entries) => {
      for (const e of entries) {
        if (!e.isIntersecting) continue;
        const slot = e.target as HTMLElement;
        observer!.unobserve(slot);
        queue = queue.then(() => paint(slot, gen, width)).catch(() => undefined);
      }
    }, { root: well, rootMargin: "600px 0px" });
    pages.forEach((page, i) => {
      const v = page.getViewport({ scale: 1 });
      const slot = document.createElement("div");
      slot.className = "v2-page";
      slot.dataset.page = String(i + 1);
      slot.style.width = width + "px";
      slot.style.height = (width * v.height) / v.width + "px";
      holder.appendChild(slot);
      observer!.observe(slot);
    });
  }

  async function paint(slot: HTMLElement, gen: number, width: number) {
    if (closed || gen !== generation) return;
    const page = pages[Number(slot.dataset.page) - 1]!;
    const base = page.getViewport({ scale: 1 });
    let scale = (width / base.width) * Math.min(2, window.devicePixelRatio || 1);
    scale = Math.min(scale, Math.sqrt(MAX_CANVAS_PIXELS / (base.width * base.height)));
    const viewport = page.getViewport({ scale });
    const canvas = document.createElement("canvas");
    canvas.className = "v2-reader-canvas";
    canvas.width = Math.floor(viewport.width);
    canvas.height = Math.floor(viewport.height);
    canvas.style.width = width + "px";
    canvas.style.maxWidth = "none";
    await page.render({ canvasContext: canvas.getContext("2d")!, viewport }).promise;
    if (closed || gen !== generation) return;
    slot.textContent = "";
    slot.appendChild(canvas);
    slot.dataset.rendered = "1";
  }

  well.textContent = "";
  well.appendChild(holder);
  layout();

  return {
    pages: doc.numPages,
    zoomBy(factor: number): number {
      const next = Math.min(4, Math.max(0.5, zoom * factor));
      if (next !== zoom) {
        const at = well.scrollTop / Math.max(1, well.scrollHeight);
        zoom = next;
        layout();
        well.scrollTop = at * well.scrollHeight;
      }
      return zoom;
    },
    relayout: layout,
    close() {
      closed = true;
      observer?.disconnect();
      well.textContent = "";
      void doc.destroy();
    },
  };
}
export type PdfView = Awaited<ReturnType<typeof showPdf>>;
