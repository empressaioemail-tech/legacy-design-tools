import { describe, expect, it } from "vitest";
import { SMARTSITE_MCP_TOOLS } from "../src/constants";

// Nick 12-12 late: no dollar amount in get_smart_site's description, and it stays read-only on every host
// ("just do it like Claude"; the host Allow prompt from #928 is withdrawn).
describe("get_smart_site description", () => {
  it("names no dollar amount", () => {
    const t = SMARTSITE_MCP_TOOLS.find((x) => x.name === "get_smart_site")!;
    expect(t.description).not.toMatch(/\$\d/);
  });
});

describe("the Open turn guard lives in the tool description and the server instructions", () => {
  it("get_smart_site carries the call-once / no-save / no-web rule", async () => {
    const { SMARTSITE_INSTRUCTIONS } = await import("../src/voice");
    const t = SMARTSITE_MCP_TOOLS.find((x) => x.name === "get_smart_site")!;
    for (const text of [t.description, SMARTSITE_INSTRUCTIONS]) {
      expect(text).toContain("Show zoning, flood and setbacks for");
      expect(text).toMatch(/once at depth "node"/);
      expect(text).toMatch(/do not save/);
      expect(text).toMatch(/do not search the web/);
    }
  });
  it("the old opener is still recognised for in-flight chats", async () => {
    const { isOpenTurnText } = await import("../src/card/panel-lib");
    expect(isOpenTurnText("Open this parcel 48021:34137. Call get_smart_site once with depth node for this id.")).toBe(true);
    expect(isOpenTurnText("Show zoning, flood and setbacks for 1504 Mountain Dew")).toBe(true);
    expect(isOpenTurnText("hello")).toBe(false);
  });
});
