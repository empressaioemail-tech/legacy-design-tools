import { describe, expect, it } from "vitest";

import { hostedCardPage } from "../src/card-host/page.js";

const BUNDLE = "<html><head><title>Smart Site property</title></head><body><div id=card></div></body></html>";
const PAYLOAD = { parcel: { address: "100 SAMPLE CREEK DR" } } as unknown as Parameters<typeof hostedCardPage>[1];

describe("hosted card page: the framing page still hears the card", () => {
  it("asks the framing page for links and display mode, with a local fallback when not framed", () => {
    const html = hostedCardPage(BUNDLE, PAYLOAD, "/card/p/x/call")!;
    expect(html).toContain('if(method==="ui/open-link")return ask(method,params,{});');
    expect(html).toContain('if(method==="ui/request-display-mode")return ask(method,params,{mode:params.mode});');
    expect(html).toContain("framed=window.parent!==window");
    // tools/call never leaves the page for the parent: it goes to the card host's own /call route.
    expect(html).toContain('if(method==="tools/call")return fetch(callUrl');
  });
});
