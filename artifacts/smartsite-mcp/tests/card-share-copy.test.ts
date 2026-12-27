/** The copy icon's fallback order: async clipboard, then the copy command inside the click, then neither. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { copyText } from "../src/card-v2/copy.js";

const URL_ = "https://smartsite.cloud/tx/bastrop/1305-fayette-st-48021-32342";

function frame(opts: { writeText?: (t: string) => Promise<void>; command: boolean | Error; allowed?: boolean }) {
  const log: string[] = [];
  let value = "";
  const area = {
    set value(v: string) { value = v; },
    style: { cssText: "" },
    setAttribute: (n: string) => log.push(n),
    focus: () => log.push("focus"),
    select: () => log.push("select"),
    setSelectionRange: (a: number, b: number) => log.push(`range ${a} ${b}`),
    remove: () => log.push("remove"),
  };
  vi.stubGlobal("document", {
    activeElement: null,
    featurePolicy: opts.allowed === undefined ? undefined : { allowsFeature: () => opts.allowed },
    createElement: () => area,
    body: { appendChild: () => log.push("append") },
    execCommand: (c: string) => {
      log.push(`exec ${c} ${value}`);
      if (opts.command instanceof Error) throw opts.command;
      return opts.command;
    },
  });
  const writeText = opts.writeText && vi.fn((t: string) => (log.push("writeText"), opts.writeText!(t)));
  vi.stubGlobal("navigator", { clipboard: writeText ? { writeText } : undefined });
  return { log, writeText };
}
const refused = () => Promise.reject(new Error("NotAllowedError"));

afterEach(() => vi.unstubAllGlobals());

describe("card v2: copy link", () => {
  it("asks the clipboard, then runs the copy command before the click handler returns", async () => {
    const f = frame({ writeText: refused, command: true });
    const result = copyText(URL_);
    expect(f.log).toEqual(["writeText", "readonly", "append", "focus", "select", `range 0 ${URL_.length}`, `exec copy ${URL_}`, "remove"]);
    expect(await result).toBe(true);
    expect(f.writeText).toHaveBeenCalledWith(URL_);
  });

  it("succeeds on the clipboard alone", async () => {
    frame({ writeText: () => Promise.resolve(), command: false });
    expect(await copyText(URL_)).toBe(true);
  });

  it("fails when both are refused, and removes the hidden field even when the command throws", async () => {
    frame({ writeText: refused, command: false });
    expect(await copyText(URL_)).toBe(false);
    const f = frame({ command: new Error("blocked") });
    expect(await copyText(URL_)).toBe(false);
    expect(f.log).toContain("remove");
  });

  it("does not ask a clipboard the frame's policy refuses", async () => {
    const f = frame({ writeText: refused, command: true, allowed: false });
    expect(await copyText(URL_)).toBe(true);
    expect(f.writeText).not.toHaveBeenCalled();
  });
});
