/** Every refusal and status code reaches the assistant as one plain sentence. Code stays in structuredContent. */
import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { PLAIN_CODE_SENTENCES, isRawCode, plainifyResult, plainSentenceForCode } from "../src/plain-codes.js";

describe("no raw codes in assistant-visible text", () => {
  const codeOf = (text: string) => text;
  it("turns every registered code into one plain sentence, code kept in structuredContent", () => {
    for (const code of Object.keys(PLAIN_CODE_SENTENCES)) {
      const raw = { status: "refused", reason: code, error: code, errorClass: "serve_refused", message: "x" };
      const out = plainifyResult({
        content: [{ type: "text" as const, text: JSON.stringify(raw) }],
        structuredContent: raw,
        isError: true,
      });
      const text = codeOf((out.content[0] as { text: string }).text);
      if (/[_-]/.test(code)) expect(text, code).not.toContain(code);
      expect(text).not.toContain("serve_refused");
      const body = JSON.parse(text) as Record<string, string>;
      expect(body.reason).toBe(plainSentenceForCode(code));
      expect(isRawCode(body.reason), code).toBe(false);
      expect(out.structuredContent).toMatchObject({ code, reason: code });
    }
  });

  it("covers every code the server source can emit", () => {
    const dir = join(__dirname, "../src");
    const found = new Set<string>();
    const patterns = [/(?:Result|Refusal)\(\s*"([a-z][a-z0-9_]*)"/g, /\breason: "([a-z][a-z0-9_-]*)"/g, /\berror: "([a-z][a-z0-9_]*)"/g];
    for (const file of readdirSync(dir).filter((f) => f.endsWith(".ts") && f !== "plain-codes.ts")) {
      const src = readFileSync(join(dir, file), "utf8");
      for (const re of patterns) for (const m of src.matchAll(re)) found.add(m[1]!);
    }
    expect(found.size).toBeGreaterThan(20);
    const unmapped = [...found].filter((c) => !(c in PLAIN_CODE_SENTENCES) && !c.startsWith("file_link_"));
    expect(unmapped).toEqual([]);
  });

  it("the sentence for a code names no code", () => {
    for (const code of Object.keys(PLAIN_CODE_SENTENCES)) {
      expect(/[a-z]+_[a-z_]+/.test(plainSentenceForCode(code)), code).toBe(false);
    }
  });
});
