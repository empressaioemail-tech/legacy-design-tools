/** Grok, 12-27: the host never hands the card its result. The card stops waiting and links the public card. */
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createFallback, FALLBACK_AFTER_INPUT_MS, FALLBACK_AFTER_MS, parcelIdFrom } from "../src/card-v2/fallback.js";
import { createHost, INIT_WAIT_MS } from "../src/card-v2/host.js";

const ID = "48021:121413";
const URL_ = `https://mcp.smartsite.cloud/card/p/${ID}`;
const textOnly = { content: [{ type: "text", text: JSON.stringify({ status: "ok", parcelId: ID }) }] };

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const run = () => {
  const shown: string[] = [];
  return { shown, fallback: createFallback((html) => shown.push(html)) };
};

describe("card v2: fallback when the host delivers no property", () => {
  it("waits a few seconds, then says so, with no link when nothing named a parcel", () => {
    const { shown } = run();
    vi.advanceTimersByTime(FALLBACK_AFTER_MS - 1);
    expect(shown).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(shown).toHaveLength(1);
    expect(shown[0]).toContain("This card did not load in this chat.");
    expect(shown[0]).not.toContain("href");
  });

  it("waits longer once the tool input is in, then links the public card", () => {
    const { shown, fallback } = run();
    fallback.input({ query: ID });
    vi.advanceTimersByTime(FALLBACK_AFTER_INPUT_MS - 1);
    expect(shown).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(shown[0]).toContain(`href="${URL_}"`);
    expect(shown[0]).toContain('data-act="open-public"');
  });

  it("adds the link when the input arrives after the wait", () => {
    const { shown, fallback } = run();
    vi.advanceTimersByTime(FALLBACK_AFTER_MS);
    fallback.input({ query: ID });
    expect(shown.at(-1)).toContain(URL_);
  });

  it("a result it cannot draw shows at once, with the parcel from its text", () => {
    const { shown, fallback } = run();
    fallback.input({ query: "305 Hoffman Rd" });
    fallback.undrawable(textOnly);
    expect(shown.at(-1)).toContain("No property card in this chat for this result.");
    expect(shown.at(-1)).toContain(URL_);
  });

  it("shows nothing once the card has drawn", () => {
    const { shown, fallback } = run();
    fallback.drawn();
    fallback.input({ query: ID });
    fallback.undrawable(textOnly);
    vi.advanceTimersByTime(FALLBACK_AFTER_INPUT_MS * 2);
    expect(shown).toEqual([]);
  });

  it("a property result the card failed to draw links the public card at once", () => {
    const { shown, fallback } = run();
    fallback.failed({ structuredContent: { parcel: { id: ID } } });
    expect(shown.at(-1)).toContain("This card did not load in this chat.");
    expect(shown.at(-1)).toContain(`href="${URL_}"`);
  });

  it("is armed, with the host listening, before the map is built (Grok, 12-27: a map that throws left it spinning)", () => {
    const app = readFileSync(new URL("../src/card-v2/app.ts", import.meta.url), "utf8");
    const map = app.indexOf("const map = createMap(");
    expect(app.indexOf("const fallback = createFallback(")).toBeLessThan(map);
    expect(app.indexOf("const host = createHost(")).toBeLessThan(map);
    // A result handed over while the host is made (ChatGPT toolOutput) is drawn only once the module has run.
    expect(app.indexOf("queueMicrotask(")).toBeGreaterThan(map);
    expect(app).toContain("fallback.failed(result);");
  });

  it("takes one parcel id only, never an address, a candidate list or markup", () => {
    expect(parcelIdFrom({ structuredContent: { parcel: { id: ID } } })).toBe(ID);
    expect(parcelIdFrom(textOnly)).toBe(ID);
    expect(parcelIdFrom({ query: "305 Hoffman Rd" })).toBeNull();
    expect(parcelIdFrom({ query: '48021:1"><script>' })).toBeNull();
    expect(parcelIdFrom({ content: [{ type: "text", text: JSON.stringify({ candidates: [{ parcelId: ID }] }) }] })).toBeNull();
    expect(parcelIdFrom(undefined)).toBeNull();
  });

  it("the card wires it: input, undrawable and drawn results, and a link that works before any property", () => {
    const app = readFileSync(new URL("../src/card-v2/app.ts", import.meta.url), "utf8");
    expect(app).toContain("if (!next) return fallback.undrawable(result);");
    expect(app).toMatch(/toolInput: \(args\) => \{[\s\S]{0,300}?fallback\.input\(args\);/);
    expect(app.indexOf('=== "open-public"')).toBeLessThan(app.indexOf("if (!el || !model) return;"));
  });
});

/** A framed window whose parent records what the card posts. */
function fakeHost() {
  const posted: Array<Record<string, any>> = [];
  let listener: ((ev: unknown) => void) | undefined;
  const parent = { postMessage: (m: Record<string, any>) => void posted.push(m) };
  vi.stubGlobal("window", { parent, addEventListener: (type: string, f: (ev: unknown) => void) => void (type === "message" && (listener = f)) });
  const events = { toolResult: vi.fn(), toolInput: vi.fn(), theme: vi.fn(), displayMode: vi.fn(), insets: vi.fn() };
  const host = createHost(events);
  const send = (data: unknown) => listener!({ source: parent, data });
  const answerInit = () =>
    send({ jsonrpc: "2.0", id: posted.find((m) => m.method === "ui/initialize")!.id, result: { hostContext: { theme: "light" } } });
  const initialized = () => posted.filter((m) => m.method === "ui/notifications/initialized").length;
  return { host, events, send, answerInit, initialized };
}

describe("card v2: the bridge", () => {
  it("a prompt host: initialized right after the answer, once", async () => {
    const h = fakeHost();
    h.answerInit();
    await vi.advanceTimersByTimeAsync(0);
    expect(h.initialized()).toBe(1);
    await vi.advanceTimersByTimeAsync(INIT_WAIT_MS * 2);
    expect(h.initialized()).toBe(1);
  });

  it("a slow host still gets initialized, and its late answer is read", async () => {
    const h = fakeHost();
    await vi.advanceTimersByTimeAsync(INIT_WAIT_MS);
    expect(h.initialized()).toBe(1);
    expect(h.host.canOpenLinks()).toBe(false);
    h.answerInit();
    await vi.advanceTimersByTimeAsync(0);
    expect(h.events.theme).toHaveBeenCalledWith("light");
    expect(h.host.canOpenLinks()).toBe(true);
    expect(h.initialized()).toBe(1);
  });

  it("passes on the tool input and the tool result", () => {
    const h = fakeHost();
    h.send({ jsonrpc: "2.0", method: "ui/notifications/tool-input", params: { arguments: { query: ID } } });
    h.send({ jsonrpc: "2.0", method: "ui/notifications/tool-result", params: textOnly });
    expect(h.events.toolInput).toHaveBeenCalledWith({ query: ID });
    expect(h.events.toolResult).toHaveBeenCalledWith(textOnly);
  });
});
