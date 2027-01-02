/**
 * Card v2: the MCP Apps bridge (postMessage JSON-RPC), with the ChatGPT window.openai fallbacks the existing
 * card uses (openExternal, notifyIntrinsicHeight, toolOutput, set_globals).
 */
import { httpsUrl, rec } from "./contract.js";

/** What Smart Site's page answers when a call came without the tap's user activation; the card shows it as it is. */
export const TAP_AGAIN = "Tap the button again to do that.";
/** The page's "tap again" answer from a failed call, or null for any other failure. */
export function tapAgain(err: unknown): string | null {
  return err instanceof Error && err.message.trim() === TAP_AGAIN ? TAP_AGAIN : null;
}

export type HostEvents = {
  toolResult(result: unknown): void;
  toolInput(args: unknown): void;
  theme(theme: "light" | "dark"): void;
  displayMode(mode: string): void;
  /** hostContext.ai "none": the embedding host has no AI to act for the person. */
  noAi(): void;
  insets(i: { top: number; right: number; bottom: number; left: number }): void;
};

type OpenAi = {
  theme?: string;
  displayMode?: string;
  toolInput?: unknown;
  toolOutput?: unknown;
  callTool?: (name: string, args: unknown) => Promise<unknown>;
  openExternal?: (o: { href: string }) => void;
  notifyIntrinsicHeight?: (h: number) => void;
  requestDisplayMode?: (o: { mode: string }) => Promise<{ mode?: string }>;
};
const openai = (): OpenAi | undefined => (window as unknown as { openai?: OpenAi }).openai;

/** The in-page host of the hosted card pages (card-host/page.ts): the card talks to it, not to a parent frame. */
type LocalHost = {
  initialResult: unknown;
  request(method: string, params: unknown): Promise<unknown>;
  /** ?bridge=parent: the card again, as the parent's signed-in session makes it (page.ts). */
  subscribe?(fn: (result: unknown) => void): void;
};
export const localHost = (): LocalHost | undefined => (window as unknown as { __ssCardHost?: LocalHost }).__ssCardHost;

const CALL_TIMEOUT_MS = 90_000;
/** How long the card waits on ui/initialize before going on without the answer. */
export const INIT_WAIT_MS = 2500;
/** How long a late ui/initialize answer is still taken. */
const INIT_TIMEOUT_MS = 60_000;

export function createHost(events: HostEvents) {
  let nextId = 1;
  let connected = false;
  let caps: Record<string, unknown> = {};
  let lastOutput: unknown;
  let lastInput: unknown;
  const waiting = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  const local = localHost();
  const framed = window.parent !== window;
  const post = (msg: unknown) => {
    // With an in-page host (the card host page), requests are answered locally, but notifications (size-changed,
    // the resize message) still go to the page that frames the card, so it can size the frame.
    const isNotification = !!msg && typeof msg === "object" && !("id" in (msg as object));
    if (!local || (framed && isNotification)) window.parent.postMessage(msg, "*");
  };

  function request(method: string, params: unknown, timeoutMs: number): Promise<unknown> {
    if (local) return local.request(method, params);
    const id = nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        waiting.delete(id);
        reject(new Error("host_timeout"));
      }, timeoutMs);
      waiting.set(id, {
        resolve: (v) => (clearTimeout(timer), resolve(v)),
        reject: (e) => (clearTimeout(timer), reject(e)),
      });
      post({ jsonrpc: "2.0", id, method, params });
    });
  }

  function context(c: Record<string, unknown> | null) {
    if (!c) return;
    if (c.theme === "light" || c.theme === "dark") events.theme(c.theme);
    if (typeof c.displayMode === "string") events.displayMode(c.displayMode);
    // hostContext.startView is not read: the card always opens on the lot in the 2D map (only ?view=3d on our own page opts in).
    if (c.ai === "none") events.noAi();
    const i = rec(c.safeAreaInsets);
    if (i) events.insets({ top: Number(i.top) || 0, right: Number(i.right) || 0, bottom: Number(i.bottom) || 0, left: Number(i.left) || 0 });
  }

  function globals() {
    const oa = openai();
    if (!oa) return;
    context({ theme: oa.theme, displayMode: oa.displayMode });
    if (oa.toolInput && oa.toolInput !== lastInput) {
      lastInput = oa.toolInput;
      events.toolInput(oa.toolInput);
    }
    if (oa.toolOutput && oa.toolOutput !== lastOutput) {
      lastOutput = oa.toolOutput;
      events.toolResult({ structuredContent: oa.toolOutput });
    }
  }

  window.addEventListener("message", (ev) => {
    if (ev.source !== window.parent) return;
    const d = rec(ev.data);
    if (!d || d.jsonrpc !== "2.0") return;
    if (typeof d.method !== "string") {
      const w = waiting.get(d.id as number);
      if (!w) return;
      waiting.delete(d.id as number);
      if (d.error) w.reject(new Error(String(rec(d.error)?.message ?? "host_error")));
      else w.resolve(d.result);
      return;
    }
    if (d.method === "ui/notifications/tool-result") events.toolResult(d.params);
    else if (d.method === "ui/notifications/tool-input") events.toolInput(rec(d.params)?.arguments);
    else if (d.method === "ui/notifications/host-context-changed") context(rec(d.params));
    else if (d.id !== undefined && (d.method === "ping" || d.method === "ui/resource-teardown")) post({ jsonrpc: "2.0", id: d.id, result: {} });
  });
  window.addEventListener("openai:set_globals", globals);

  // A host sends the tool result only after `initialized`. A slow answer to ui/initialize must not cost the card
  // that message, so it goes out after the short wait either way, and a late answer is still read.
  let announced = false;
  const announce = () => {
    if (announced) return;
    announced = true;
    post({ jsonrpc: "2.0", method: "ui/notifications/initialized" });
  };
  const handshake = request(
    "ui/initialize",
    { protocolVersion: "2026-01-26", appInfo: { name: "SmartSitePropertyCard", version: "2" }, appCapabilities: { availableDisplayModes: ["inline", "fullscreen"] } },
    INIT_TIMEOUT_MS,
  ).then(
    (result) => {
      connected = true;
      caps = rec(rec(result)?.hostCapabilities) ?? {};
      context(rec(rec(result)?.hostContext));
      announce();
    },
    () => undefined,
  );
  const ready = new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      announce();
      resolve();
    }, INIT_WAIT_MS);
    void handshake.then(() => {
      clearTimeout(timer);
      resolve();
    });
  });
  globals();
  if (local) {
    void ready.then(() => {
      events.toolResult(local.initialResult);
      local.subscribe?.((r) => events.toolResult(r));
    });
  }

  let isReady = false;
  void ready.then(() => (isReady = true));
  const send = (name: string, args: Record<string, unknown>): Promise<unknown> => {
    const oa = openai();
    if (!connected && oa?.callTool) return oa.callTool(name, args);
    return request("tools/call", { name, arguments: args }, CALL_TIMEOUT_MS);
  };

  return {
    ready,
    /**
     * Once the host is ready the call goes out in the same task as the tap that made it (no await, no timer first):
     * Smart Site's own page (the signed-in bridge) asks for the tap's user activation on property_details, run_study,
     * open_property, keep_plan and place_my_plan, and Safari keeps it only about a second.
     */
    callTool(name: string, args: Record<string, unknown>): Promise<unknown> {
      if (isReady) return send(name, args);
      return ready.then(() => send(name, args));
    },
    /** Whether openLink reaches a host; without one, a plain link in the card is the better way out. */
    canOpenLinks: (): boolean => connected || !!openai()?.openExternal,
    openLink(url: string | null, askPage = false): void {
      const href = httpsUrl(url);
      if (!href) return;
      if (local) {
        // A hosted page never opens windows or moves the frame. With askPage (the sign-in button on Smart Site's own
        // parcel page) the framing page is asked to open the link; opened on its own, the card page goes there itself.
        if (!askPage) return;
        if (framed) void local.request("ui/open-link", { url: href });
        else window.location.assign(href);
        return;
      }
      const oa = openai();
      if (oa?.openExternal) oa.openExternal({ href });
      else request("ui/open-link", { url: href }, 10_000).catch(() => {
        try {
          window.open(href, "_blank", "noopener");
        } catch {
          /* a sandbox without popups */
        }
      });
    },
    /** Puts a message in the chat as the user, for the AI to act on. False when the host cannot. */
    async sendMessage(text: string): Promise<boolean> {
      await ready;
      const oa = openai() as unknown as { sendFollowUpMessage?: (a: { prompt: string }) => Promise<void> } | undefined;
      if (!connected && oa?.sendFollowUpMessage) {
        await oa.sendFollowUpMessage({ prompt: text });
        return true;
      }
      try {
        await request("ui/message", { role: "user", content: [{ type: "text", text }] }, 10_000);
        return true;
      } catch {
        return false;
      }
    },
    /**
     * Tells the AI something the person did on the card, without posting a message: ui/update-model-context, or the
     * Apps SDK's widget state. A host with neither is left alone.
     */
    async updateModelContext(text: string): Promise<void> {
      await ready;
      const oa = openai() as unknown as { setWidgetState?: (s: unknown) => void } | undefined;
      try {
        oa?.setWidgetState?.({ modelContent: text });
      } catch {
        /* older Apps SDK */
      }
      if (!connected && oa) return;
      await request("ui/update-model-context", { content: [{ type: "text", text }] }, 10_000).catch(() => undefined);
    },
    async requestDisplayMode(mode: "inline" | "fullscreen"): Promise<void> {
      try {
        const oa = openai();
        const res = oa?.requestDisplayMode ? await oa.requestDisplayMode({ mode }) : await request("ui/request-display-mode", { mode }, 5000);
        const got = rec(res)?.mode;
        if (typeof got === "string") events.displayMode(got);
      } catch {
        /* The host keeps the card inline; the viewer works inside the card. */
      }
    },
    /** Uses the host's download when it offers one; otherwise a blob link (which a sandbox may ignore). */
    download(bytes: Uint8Array, fileName: string, base64: () => string, mimeType = "application/pdf"): void {
      if (caps.downloadFile) {
        request("ui/download-file", { contents: [{ type: "resource", resource: { uri: "file:///" + encodeURIComponent(fileName), mimeType, blob: base64() } }] }, 30_000).catch(() => undefined);
        return;
      }
      const a = document.createElement("a");
      a.href = URL.createObjectURL(new Blob([bytes as BlobPart], { type: mimeType }));
      a.download = fileName;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
    },
    notifyHeight(height: number): void {
      post({ jsonrpc: "2.0", method: "ui/notifications/size-changed", params: { height } });
      /* Hosts that do not read the MCP Apps notification: the MCP-UI resize message (Grok) and the Apps SDK call (ChatGPT). */
      post({ type: "ui-size-change", payload: { height } });
      try {
        openai()?.notifyIntrinsicHeight?.(height);
      } catch {
        /* older Apps SDK */
      }
    },
  };
}
export type Host = ReturnType<typeof createHost>;
