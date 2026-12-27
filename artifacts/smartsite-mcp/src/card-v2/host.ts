/**
 * Card v2: the MCP Apps bridge (postMessage JSON-RPC), with the ChatGPT window.openai fallbacks the existing
 * card uses (openExternal, notifyIntrinsicHeight, toolOutput, set_globals).
 */
import { httpsUrl, rec } from "./contract.js";

export type HostEvents = {
  toolResult(result: unknown): void;
  theme(theme: "light" | "dark"): void;
  displayMode(mode: string): void;
  insets(i: { top: number; right: number; bottom: number; left: number }): void;
};

type OpenAi = {
  theme?: string;
  displayMode?: string;
  toolOutput?: unknown;
  callTool?: (name: string, args: unknown) => Promise<unknown>;
  openExternal?: (o: { href: string }) => void;
  notifyIntrinsicHeight?: (h: number) => void;
  requestDisplayMode?: (o: { mode: string }) => Promise<{ mode?: string }>;
};
const openai = (): OpenAi | undefined => (window as unknown as { openai?: OpenAi }).openai;

/** The in-page host of the hosted card pages (card-host/page.ts): the card talks to it, not to a parent frame. */
type LocalHost = { initialResult: unknown; request(method: string, params: unknown): Promise<unknown> };
export const localHost = (): LocalHost | undefined => (window as unknown as { __ssCardHost?: LocalHost }).__ssCardHost;

const CALL_TIMEOUT_MS = 90_000;

export function createHost(events: HostEvents) {
  let nextId = 1;
  let connected = false;
  let caps: Record<string, unknown> = {};
  let lastOutput: unknown;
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
    const i = rec(c.safeAreaInsets);
    if (i) events.insets({ top: Number(i.top) || 0, right: Number(i.right) || 0, bottom: Number(i.bottom) || 0, left: Number(i.left) || 0 });
  }

  function globals() {
    const oa = openai();
    if (!oa) return;
    context({ theme: oa.theme, displayMode: oa.displayMode });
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
    else if (d.method === "ui/notifications/host-context-changed") context(rec(d.params));
    else if (d.id !== undefined && (d.method === "ping" || d.method === "ui/resource-teardown")) post({ jsonrpc: "2.0", id: d.id, result: {} });
  });
  window.addEventListener("openai:set_globals", globals);

  const ready = request(
    "ui/initialize",
    { protocolVersion: "2026-01-26", appInfo: { name: "SmartSitePropertyCard", version: "2" }, appCapabilities: { availableDisplayModes: ["inline", "fullscreen"] } },
    2500,
  ).then(
    (result) => {
      connected = true;
      caps = rec(rec(result)?.hostCapabilities) ?? {};
      context(rec(rec(result)?.hostContext));
      post({ jsonrpc: "2.0", method: "ui/notifications/initialized" });
    },
    () => undefined,
  );
  globals();
  if (local) void ready.then(() => events.toolResult(local.initialResult));

  return {
    ready,
    async callTool(name: string, args: Record<string, unknown>): Promise<unknown> {
      await ready;
      const oa = openai();
      if (!connected && oa?.callTool) return oa.callTool(name, args);
      return request("tools/call", { name, arguments: args }, CALL_TIMEOUT_MS);
    },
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
