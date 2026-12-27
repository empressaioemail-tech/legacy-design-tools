/** The card's Share sheet (ruled 12-27): the link with a copy icon inside it, and one "Make a data room" button. */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ICONS } from "../src/card-v2/icons.js";

const app = readFileSync(new URL("../src/card-v2/app.ts", import.meta.url), "utf8");
const sheet = app.slice(app.indexOf("function shareHtml("), app.indexOf("function renderSheet("));

describe("card v2: share sheet", () => {
  it("has the copy icon button inside the link field", () => {
    expect(sheet).toMatch(/class="sh-field\$\{copyFailed [^`]*`?[\s\S]*?data-act="share-copy" aria-label="Copy link">\$\{copied \? `\$\{ICONS\.check\}<span role="status">Copied<\/span>` : ICONS\.copy\}/);
    expect(ICONS.copy).toContain('width="20"');
    expect(ICONS.check).toContain('width="20"');
  });

  it("shows Copied for 2 s when either way copies", () => {
    expect(app).toContain('void copyText(model.shareUrl ?? "").then((ok) => {');
    expect(app).toContain("copied = ok;");
    expect(app).toContain("copiedTimer = window.setTimeout(() => { copied = false; render(); }, 2000)");
  });

  it("when nothing copies, selects the link in the field and says to press and hold", () => {
    expect(app).toContain('shareNote = ok ? null : "Press and hold the link to copy it.";');
    expect(app).toContain("window.getSelection()?.selectAllChildren(link)");
    expect(sheet).toContain('class="sh-field${copyFailed ? " sh-manual" : ""}"');
    expect(app).toContain(".sh-manual .sh-url { user-select: all;");
    expect(app).not.toContain("Copy this link");
  });

  it("has one Make a data room button that asks the AI", () => {
    expect(sheet).toContain('data-act="share-naevus">Make a data room</button>');
    expect(sheet.match(/<button/g)).toHaveLength(2);
    expect(app).toContain('case "share-naevus": {');
  });

  it("uses the filled pill, and never says Sent", () => {
    expect(sheet).toContain('class="pe-btn sh-b sh-pri" data-variant="bare" data-act="share-naevus"');
    expect(app).toContain('"Your AI is making the room."');
    expect(app).not.toContain("Sent to your AI");
  });

  it("has no Open button and none of the old copy", () => {
    expect(app).not.toContain("share-open");
    for (const old of ["Share this card", "Anyone can open it", "Save or share the files", "Ask my AI to do it", ">Copy link<", ">Open</button>"]) expect(sheet).not.toContain(old);
  });
});
