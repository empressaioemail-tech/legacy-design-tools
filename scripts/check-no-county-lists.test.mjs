import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const script = path.join(path.dirname(fileURLToPath(import.meta.url)), "check-no-county-lists.mjs");

describe("check-no-county-lists.mjs", () => {
  it("passes on the repo tree", () => {
    execFileSync(process.execPath, [script], { stdio: "pipe", cwd: path.dirname(script) });
  });

  it("FALSIFIER: regex flags a forbidden 48xxx array literal", () => {
    const text = `export const BAD = ["48021", "48055", "48209", "48309", "48453", "48491"];`;
    expect(
      /\[\s*(?:\/\*[\s\S]*?\*\/)?\s*(?:(?:"|')48\d{3}(?:"|')\s*,\s*){4,}(?:"|')48\d{3}(?:"|')/.test(text),
    ).toBe(true);
  });

  it("runs the script against a temp tree and flags a planted list", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ldt-list-check-"));
    try {
      const badDir = path.join(tmp, "src");
      fs.mkdirSync(badDir, { recursive: true });
      fs.writeFileSync(
        path.join(badDir, "planted.mjs"),
        `export const BAD = ["48021", "48055", "48209", "48309", "48453", "48491"];`,
        "utf8",
      );
      const run = () =>
        execFileSync(process.execPath, [script, tmp], {
          stdio: "pipe",
          cwd: path.dirname(script),
        });
      expect(run).toThrow();
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});