/** The card's full screen always has a way out: a button on every panel header, and Esc. */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { escapeStep, exitFullButton, type EscapeState } from "../src/card-v2/fullscreen.js";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");
const app = read("../src/card-v2/app.ts");

const full: EscapeState = { displayMode: "fullscreen", reader: false, details: false, asking: false, sheet: false };

describe("card v2: leaving full screen", () => {
  it("has an exit button in full screen only, using the map button's own action", () => {
    expect(exitFullButton("inline")).toBe("");
    expect(exitFullButton("fullscreen")).toContain('data-act="expand" aria-label="Exit full screen"');
    expect(app).toContain('void host.requestDisplayMode(displayMode === "fullscreen" ? "inline" : "fullscreen")');
  });

  it("puts it on the sheet and record headers; the report reader has its own", () => {
    expect(app).toContain("<span>${esc(title)}</span>${exitFullButton(displayMode)}<button");
    expect(app).toContain("</span></button>${exitFullButton(displayMode)}</div>");
    expect(app).toContain('mode === "fullscreen" ? "Exit full screen" : "Full screen"');
  });

  it("Esc closes what is on top first, then leaves full screen, and does nothing in the chat", () => {
    expect(escapeStep(full)).toBe("exit");
    expect(escapeStep({ ...full, sheet: true })).toBe("sheet");
    expect(escapeStep({ ...full, sheet: true, reader: true })).toBe("reader");
    expect(escapeStep({ ...full, details: true })).toBe("details");
    expect(escapeStep({ ...full, asking: true })).toBe("asking");
    expect(escapeStep({ ...full, displayMode: "inline", sheet: true })).toBeNull();
    expect(app).toContain('else if (step === "exit") void host.requestDisplayMode("inline");');
  });
});
