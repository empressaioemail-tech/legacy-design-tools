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
