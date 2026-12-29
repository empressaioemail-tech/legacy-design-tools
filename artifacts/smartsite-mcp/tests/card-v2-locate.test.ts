/** "Center on the lot" takes its own slot in the map's control column. It used to be placed over the 3D button. */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const src = (name: string) => readFileSync(new URL(`../src/card-v2/${name}`, import.meta.url), "utf8");

describe("card v2 map controls", () => {
  it("falsifier: the locate button is one of the column's controls and is not positioned over them", () => {
    const column = /id="controls">([\s\S]*?)<\/div>/.exec(src("app.ts"))![1]!;
    expect(column).toContain('id="btn-3d"');
    expect(column).toContain('id="btn-locate"');
    const rule = /#card \.pe-btn\.v2-locate-me \{([^}]*)\}/.exec(src("card.css"))![1]!;
    expect(rule).toContain("position: static");
    expect(rule).not.toMatch(/\btop:/);
  });
});
