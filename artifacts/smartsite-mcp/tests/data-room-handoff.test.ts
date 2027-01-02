/** The "make a data room" handoff to Naevus: what the AI is told, what results carry, and what it reads. */

import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { SMARTSITE_MCP_TOOLS } from "../src/constants.js";
import { isCustomerText } from "../src/customer-payload.js";
import { modelRecordText, trimModelText } from "../src/model-record.js";
import { CARD_FILING_NOTE, FILE_FILING_NOTE, withExportHandoff, withReadId } from "../src/naevus-handoff.js";
import type { ToolResult } from "../src/tools-types.js";
import { PROPERTY_CARD_V2_INSTRUCTIONS } from "../src/property-card-v2/register.js";
import { freeFacts, fullFacts, withDrainageFromStudy } from "../src/property-card-v2/shape.js";
import { SMARTSITE_INSTRUCTIONS } from "../src/voice.js";

const result = (body: unknown, isError = false): ToolResult => ({ content: [{ type: "text", text: JSON.stringify(body) }], isError });
const body = (r: ToolResult) => JSON.parse((r.content[0] as { text: string }).text) as Record<string, any>;

describe("Data room instructions", () => {
  const section = SMARTSITE_INSTRUCTIONS.slice(SMARTSITE_INSTRUCTIONS.indexOf("Data room\n"), SMARTSITE_INSTRUCTIONS.indexOf("Coverage:"));

  it("names the two Naevus tools and the card link tool", () => {
    expect(section).toContain("create_card_link");
    expect(section).toContain("build_property_room");
    // build_property_room may not be live on Naevus yet: the instructions carry the fallback.
    expect(section).toMatch(/build_property_room if Naevus offers it/);
    expect(section).toContain("call import_from_url with the card link (it becomes a live card document), and import_from_url for each study file");
    expect(section).toContain("export_instrument");
    expect(section).toContain("import_from_url");
  });

  it("treats the request as the go-ahead, and keeps bytes and written reports out", () => {
    expect(section).toContain("do it without asking again");
    expect(section).toContain("asking for a study");
    expect(section).toContain("Never download, paste or re-encode");
    expect(section).toContain("never write a report of your own");
    expect(section).toContain("Never state a price");
  });

  it("puts only the card link and the PDF reports in a data room, never machine files unless asked by name", () => {
    expect(section).toContain("only the live card link and files a person can read: the PDF report of each study already run");
    expect(section).toContain("Never put JSON, GLB, F32, CSV, GeoJSON, DXF or IFC files in it unless the user asks for that file by name");
    expect(section).toContain("give only the PDF download to Naevus");
    expect(section).not.toContain("unless the user names another format");
    expect(section).not.toContain("it files the studies too");
    expect(PROPERTY_CARD_V2_INSTRUCTIONS).toContain("PDF reports of the studies already run, nothing else");
    expect(readFileSync(new URL("../src/card-host/key-tools.ts", import.meta.url), "utf8")).toContain("studies' PDF reports only: never JSON");
    expect(readFileSync(new URL("../src/card-v2/app.ts", import.meta.url), "utf8")).toContain("the PDF reports of the studies already run, with no data or model files");
    expect(SMARTSITE_MCP_TOOLS.find((x) => x.name === "export_instrument")!.description).toContain("asking for its PDF reports and the card link");
  });

  it("sharing with a client: build_property_room with share \"link\", and only the viewUrl goes to the client", () => {
    expect(section).toContain("a request to share the property with a client, give someone a read-only link, or give someone the package is the go-ahead");
    expect(section).toContain('Call build_property_room with the card link, the PDF of each study already run, and share "link"');
    expect(section).toContain("Give the user only its viewUrl (the view-only /v/ link) as the link for the client");
    expect(section).toContain('Never give out the room link (labelled "Open in Naevus (you)", it is for the user alone) or a /mcp/room link');
    expect(section).not.toMatch(/separate step|approves/i);
    const keyTools = readFileSync(new URL("../src/card-host/key-tools.ts", import.meta.url), "utf8");
    expect(keyTools).toContain('call build_property_room with share \\"link\\" and give the user only its viewUrl (the view-only /v/ link), never the room link or a /mcp/room link');
  });

  it("keeps the copy rules and says nothing about market data", () => {
    expect(section).not.toMatch(/\bsend\b|\bagent\b|binder|comps|comparable|\$\d/i);
  });

  it("is also on the export tool's description (some hosts never pass instructions to the model)", () => {
    const tool = SMARTSITE_MCP_TOOLS.find((t) => t.name === "export_instrument")!;
    expect(tool.description).toContain("import_from_url");
    expect(tool.description).toContain("data room");
  });
});

describe("handoff fields on export results", () => {
  const download = { url: "https://mcp.smartsite.cloud/files/feasibility/t.s", expiresAt: "2026-12-27T12:15:00.000Z", contentType: "application/pdf", expectedSha256: "ab".repeat(32) };
  const base = { status: "ok", tool: "export_instrument", parcelNodeId: "48021:34137" };

  it("adds readId from the engine job, the file name feasibility lacked, and the filing note", () => {
    const out = body(withExportHandoff(result({ ...base, kind: "feasibility", jobRef: "job-7", generatedAt: "2026-12-27T12:00:00Z", download })));
    expect(out.readId).toBe("feasibility:48021:34137:job-7");
    expect(out.download).toEqual({ ...download, fileName: "feasibility-48021_34137.pdf" });
    expect(out.filing).toBe(FILE_FILING_NOTE);
  });

  it("uses exportId first, then the finish time, then the bytes", () => {
    const read = (extra: object, dl: object = {}) => body(withExportHandoff(result({ ...base, kind: "siteplan", requestedFormat: "dxf", ...extra, download: { ...download, ...dl } }))).readId;
    expect(read({ jobRef: "j" }, { exportId: "e1" })).toBe("siteplan:48021:34137:e1");
    expect(read({}, { generatedAt: "2026-12-27T12:00:00Z" })).toBe("siteplan:48021:34137:2026-12-27T12:00:00Z");
    expect(read({})).toBe(`siteplan:48021:34137:sha256-${"ab".repeat(32)}`);
  });

  it("names the flood data table too", () => {
    const out = body(withExportHandoff(result({ ...base, kind: "flood", requestedFormat: "pdf", download: { ...download, fileName: "f.pdf" }, dataCsv: { url: "u", contentType: "text/csv" } })));
    expect(out.dataCsv.fileName).toBe("flood-and-drainage-data-48021_34137.csv");
    expect(out.download.fileName).toBe("f.pdf");
  });

  it("leaves errors and in-progress answers alone, and writes no filing note without a link", () => {
    const failed = result({ status: "error" }, true);
    const waiting = result({ ...base, status: "in_progress", kind: "flood" });
    expect(withExportHandoff(failed)).toBe(failed);
    expect(withExportHandoff(waiting)).toBe(waiting);
    expect(body(withExportHandoff(result({ ...base, kind: "terrain", download: { base64: "AA==" } }))).filing).toBeUndefined();
  });

  it("the filing notes survive the customer-words filter (a tool name would be stripped)", () => {
    expect(isCustomerText(FILE_FILING_NOTE)).toBe(true);
    expect(isCustomerText(CARD_FILING_NOTE)).toBe(true);
  });
});

describe("get_smart_site: readId and the AI's text", () => {
  const fixture = JSON.parse(readFileSync(new URL("./fixtures/burnet-48053-22875-node.json", import.meta.url), "utf8")) as Record<string, any>;
  const text = JSON.stringify(fixture);

  it("readId is the record's runId, per parcel on a list, and absent where there is nothing to name", () => {
    expect(body(withReadId(result(fixture))).readId).toBe(fixture.runId);
    const list = body(withReadId(result({ parcels: [{ parcelNodeId: "48021:1", runId: "r1" }, { parcelNodeId: "48021:2", bakedAt: "2026-12-01" }, { parcelNodeId: "48021:3" }] })));
    expect(list.parcels.map((p: { readId?: string }) => p.readId)).toEqual(["r1", "read:48021:2:2026-12-01", undefined]);
  });

  it("drops the boundary, edges, footprints and card blocks; keeps the facts and the point", () => {
    const record = {
      ...fixture,
      draw: { ...fixture.draw, edges: [{ id: "e0", a: [0, 0], b: [1, 1] }], overlays: [{ id: "envelope", label: "Buildable envelope", geom: [[0, 0], [1, 0], [1, 1]] }, { id: "flood", geom: "none" }] },
      boundaryEdgeFact: { edges: [{ id: "e0" }] },
      buildingFootprintFact: { state: "present", footprintGeometry: { type: "Polygon", coordinates: [[[0, 0]]] } },
    };
    const out = JSON.parse(modelRecordText(JSON.stringify(record)));
    expect(JSON.stringify(out)).not.toMatch(/"ring"|"edges"|"coordinates"|footprintGeometry|boundaryEdgeFact|inlineCard/);
    expect(out.draw.overlays).toEqual([{ id: "envelope", label: "Buildable envelope" }, { id: "flood", geom: "none" }]);
    expect(out.facts).toEqual(fixture.facts);
    expect(out.brief).toEqual(fixture.brief);
    expect(out.anchor).toEqual(fixture.anchor);
    expect(out.buildingFootprintFact).toEqual({ state: "present" });
  });

  it("is smaller than the record it came from, and leaves other text alone", () => {
    expect(modelRecordText(text).length).toBeLessThan(text.length);
    expect(modelRecordText("A summary.")).toBe("A summary.");
    expect(modelRecordText('{"vocabulary":[]}')).toBe('{"vocabulary":[]}');
  });

  it("a list keeps each outline for the compare grid, and drops the rest of the shapes", () => {
    const parcel = { parcelNodeId: "48021:1", draw: { ring: [[0, 0], [1, 0], [1, 1]], edges: [{ id: "e0" }] } };
    const out = JSON.parse(modelRecordText(JSON.stringify({ parcels: [parcel, { parcelNodeId: "48021:2" }] })));
    expect(out.parcels).toEqual([{ parcelNodeId: "48021:1", draw: { ring: parcel.draw.ring } }, { parcelNodeId: "48021:2" }]);
  });

  it("Grok keeps the full text, which its card draws from", () => {
    const r = result(fixture);
    expect(trimModelText(r, "grok")).toBe(r);
    expect((trimModelText(r, "claude-ai").content[0] as { text: string }).text).not.toContain('"ring"');
  });
});

describe("an unzoned, whole-lot parcel on the card reads as site facts does", () => {
  const studies = [{ kind: "flood" as const, label: "Flood and Drainage", state: "ready" as const, usesCredits: false, readyAt: null }];
  const value = (groups: ReturnType<typeof freeFacts>, label: string) => groups.flatMap((g) => g.rows).find((r) => r.label === label)?.value;

  it("free card: zoning does not apply, the envelope is the whole lot, drainage points at the flood study", () => {
    const free = freeFacts(
      { zoning: "absent-verified", envelope: "absent-verified", drainage: "unread", values: { zoningNote: "Does not apply: the county does not zone", setbacksNote: "Does not apply: the county does not zone. Whole lot: no setbacks on record" } },
      "48021:1",
      "1 EXAMPLE ST",
    );
    const out = withDrainageFromStudy(free, studies);
    expect(value(out, "Zoning")).toBe("Does not apply: the county does not zone");
    expect(value(out, "Setbacks and envelope")).toContain("Whole lot: no setbacks on record");
    expect(value(out, "Drainage")).toBe("Covered by the Flood and Drainage study");
    expect(value(withDrainageFromStudy(free, []), "Drainage")).toBeNull();
  });

  it("full read: the same words, from the one-door facts", () => {
    const { facts } = fullFacts({
      brief: { sections: [{ id: "zoning", disposition: "absent-verified", data: null, oneDoor: { state: "not-applicable" } }] },
      facts: { envelopeBasis: { state: "value", value: "whole_lot_no_setbacks_on_record" } },
    });
    expect(value(facts, "Zoning")).toBe("Does not apply: the county does not zone");
    expect(value(facts, "Setbacks")).toBe("Does not apply: the county does not zone. Whole lot: no setbacks on record");
    expect(value(facts, "Front setback")).toBeUndefined();
  });
});
