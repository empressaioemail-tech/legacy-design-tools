/**
 * Card v2 shared map (SMARTSITE_CARD_SHARED_MAP test only): MapLibre's tile worker, run on the page's own thread.
 *
 * A chat host frames the card in a sandbox whose CSP names no worker source (worker-src falls back to script-src, which
 * allows inline script and the declared hosts only). MapLibre's normal worker is a blob: URL, and a worker cannot be
 * loaded from another origin, so neither form can start there. Instead the build (scripts/card-v2/build.mjs, the
 * shared-map variant) inlines MapLibre's own CSP worker bundle as a function that takes its global scope as arguments,
 * and points MapLibre's one `new Worker(...)` at the class below. Messages go through structuredClone with the same
 * transfer list a real worker gets, one task at a time on a MessageChannel, so both sides see what they would see across
 * a real worker boundary. No blob:, data: or eval is used.
 */
import startMapLibreWorker from "ss:maplibre-worker";

type Listener = (e: { data: unknown; target: unknown }) => void;
type PostOptions = StructuredSerializeOptions | Transferable[] | undefined;

const queue: (() => void)[] = [];
let channel: MessageChannel | null = null;
/** One message per task, as a worker's messages arrive; a MessageChannel is not clamped the way setTimeout is. */
function later(fn: () => void): void {
  queue.push(fn);
  if (!channel) {
    channel = new MessageChannel();
    channel.port1.onmessage = () => {
      const next = queue.shift();
      if (queue.length) channel!.port2.postMessage(0);
      next?.();
    };
  }
  if (queue.length === 1) channel.port2.postMessage(0);
}

function copy(data: unknown, options: PostOptions): unknown {
  const transfer = Array.isArray(options) ? options : (options?.transfer ?? []);
  return structuredClone(data, { transfer });
}

class Emitter {
  private listeners = new Set<Listener>();
  onmessage: Listener | null = null;
  addEventListener(type: string, fn: Listener): void {
    if (type === "message") this.listeners.add(fn);
  }
  removeEventListener(type: string, fn: Listener): void {
    if (type === "message") this.listeners.delete(fn);
  }
  emit(data: unknown, target: unknown): void {
    const e = { data, target };
    this.onmessage?.(e);
    for (const fn of [...this.listeners]) fn(e);
  }
  clear(): void {
    this.listeners.clear();
    this.onmessage = null;
  }
}

/** What the worker bundle is given as `self`; `instanceof` it is how the bundle knows it runs as a worker. */
class MainThreadWorkerScope extends Emitter {
  constructor(private readonly toPage: (data: unknown, options: PostOptions) => void) {
    super();
  }
  postMessage(data: unknown, options?: PostOptions): void {
    this.toPage(data, options);
  }
  importScripts(): never {
    // Only the right-to-left text plugin asks for this, and the card never sets it.
    throw new Error("importScripts is not available to the card's map");
  }
}

/** Stands in for `Worker` in MapLibre's worker pool. The URL MapLibre passes is not loaded. */
export class MainThreadWorker extends Emitter {
  private scope: MainThreadWorkerScope | null;
  constructor(_url?: string | URL) {
    super();
    this.scope = new MainThreadWorkerScope((data, options) => {
      const sent = copy(data, options);
      later(() => this.emit(sent, this));
    });
    // Anything the bundle reads from `self` that the scope does not define (fetch, createImageBitmap, OffscreenCanvas,
    // performance...) is the page's own.
    const self = new Proxy(this.scope, {
      get(target, key) {
        if (key in target) return Reflect.get(target, key);
        const v = Reflect.get(globalThis, key);
        return typeof v === "function" && !/^[A-Z]/.test(String(key)) ? v.bind(globalThis) : v;
      },
    });
    startMapLibreWorker(self, MainThreadWorkerScope);
  }
  postMessage(data: unknown, options?: PostOptions): void {
    const scope = this.scope;
    if (!scope) return;
    const sent = copy(data, options);
    later(() => scope.emit(sent, scope));
  }
  terminate(): void {
    this.scope?.clear();
    this.scope = null;
    this.clear();
  }
}

/** Installed before the first map is made; the build's MapLibre reads it in place of the global Worker. */
export function installMainThreadWorker(): void {
  (globalThis as { __ssMapLibreWorker?: unknown }).__ssMapLibreWorker = MainThreadWorker;
}
