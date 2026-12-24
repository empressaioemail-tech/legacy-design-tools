/**
 * The formats export_instrument offers per kind, in customer words, and what each one is upstream.
 *
 * One run of a report unlocks every format of that report for 30 days (decision F1), so choosing a format
 * never changes the price: the charge is per kind, parcel and run window (credits.ts), not per format.
 * The first format listed for a kind is its default.
 */
import type { ToolResult } from "./tools-types.js";
import type { FileLinkKind } from "./file-links.js";

export type ExportKindName = "flood" | "terrain" | "feasibility" | "siteplan" | "sitecontext";

export type FormatSpec = {
  /** What the customer types. */
  word: string;
  /** What the upstream or the engine calls it. */
  upstream: string;
  contentType: string;
  ext: string;
  /** File name stem: `<stem>-<parcel>.<ext>`. */
  stem: string;
  /** The signed-link route for this file; null when no link route exists for it. */
  linkKind: FileLinkKind | null;
};

const SPECS: Record<ExportKindName, readonly FormatSpec[]> = {
  siteplan: [
    { word: "pdf", upstream: "pdf-site-plan", contentType: "application/pdf", ext: "pdf", stem: "site-plan", linkKind: "siteplan-pdf" },
    { word: "dxf", upstream: "dxf-site-plan", contentType: "application/dxf", ext: "dxf", stem: "site-plan", linkKind: "siteplan-dxf" },
    { word: "ifc", upstream: "ifc-site-plan", contentType: "application/x-step", ext: "ifc", stem: "site-plan", linkKind: "siteplan-ifc" },
  ],
  terrain: [
    { word: "glb", upstream: "glb", contentType: "model/gltf-binary", ext: "glb", stem: "terrain", linkKind: "terrain-glb" },
    { word: "dxf-contour", upstream: "dxf-contour", contentType: "application/dxf", ext: "dxf", stem: "terrain-contours", linkKind: "terrain-dxf-contour" },
    { word: "dxf-surface", upstream: "dxf-3dface", contentType: "application/dxf", ext: "dxf", stem: "terrain-surface", linkKind: "terrain-dxf-surface" },
    { word: "ifc", upstream: "ifc", contentType: "application/x-step", ext: "ifc", stem: "terrain", linkKind: "terrain-ifc" },
    // The contour sheet with slope bands (engine #645, mcp-server #96). Made by the same terrain run, so the same charge and 30-day window.
    { word: "pdf", upstream: "pdf-terrain", contentType: "application/pdf", ext: "pdf", stem: "terrain-sheet", linkKind: "terrain-pdf" },
  ],
  flood: [
    { word: "pdf", upstream: "pdf-flood-drainage", contentType: "application/pdf", ext: "pdf", stem: "flood-and-drainage", linkKind: "flood" },
    { word: "csv", upstream: "csv-flood-drainage", contentType: "text/csv; charset=utf-8", ext: "csv", stem: "flood-and-drainage-data", linkKind: "flood-data" },
    { word: "geojson", upstream: "geojson-flood-zones", contentType: "application/geo+json", ext: "geojson", stem: "flood-and-drainage-zones", linkKind: "flood-zones" },
    // flood-study/1 (contract 7.9 Ask 1), for Hauska. Same run and price as the other formats of the study; its waterSurface values file rides beside it.
    { word: "flood-study", upstream: "json-flood-study-1", contentType: "application/json", ext: "json", stem: "flood-study-1", linkKind: "flood-study" },
  ],
  // site-context/1 (contract 7.9 Ask 3): one call makes the document and every part (terrain heights, optional mesh, orthophoto).
  sitecontext: [
    { word: "site-context", upstream: "site-context-1", contentType: "application/json", ext: "json", stem: "site-context-1", linkKind: "site-context-document" },
  ],
  feasibility: [
    { word: "pdf", upstream: "pdf-feasibility", contentType: "application/pdf", ext: "pdf", stem: "feasibility", linkKind: "feasibility" },
  ],
};

const KIND_LABEL: Record<ExportKindName, string> = {
  flood: "Flood and Drainage study",
  terrain: "Terrain export",
  feasibility: "Feasibility study",
  siteplan: "Site plan",
  sitecontext: "Site context",
};

export function formatsFor(kind: ExportKindName): readonly FormatSpec[] {
  return SPECS[kind];
}

export function defaultFormat(kind: ExportKindName): FormatSpec {
  return SPECS[kind][0]!;
}

/** Plain-words list for the tool description and the refusal. */
export function formatWordsFor(kind: ExportKindName): string[] {
  return SPECS[kind].map((f) => f.word);
}

export type ResolvedFormat = { ok: true; spec: FormatSpec } | { ok: false; result: ToolResult };

/**
 * Absent means the kind's default. Anything else must be one of that kind's own words (case and surrounding space ignored);
 * a refusal names the formats the kind has and is never charged (the caller checks before the charge).
 */
export function resolveExportFormat(kind: ExportKindName, raw: unknown): ResolvedFormat {
  if (raw === undefined || raw === null || raw === "") return { ok: true, spec: defaultFormat(kind) };
  const word = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  const spec = SPECS[kind].find((f) => f.word === word);
  if (spec) return { ok: true, spec };
  const shown = typeof raw === "string" ? raw.replace(/[^0-9A-Za-z_.-]/g, "").slice(0, 32) : "";
  const formats = formatWordsFor(kind);
  const list = formats.length === 1 ? `${formats[0]} only` : formats.join(", ");
  return {
    ok: false,
    result: {
      content: [
        {
          type: "text",
          text: JSON.stringify({
            status: "error",
            tool: "export_instrument",
            kind,
            reason: "export_format_unknown",
            formats,
            message: `The ${KIND_LABEL[kind]} comes as ${list}.${shown ? ` "${shown}" is not one of them.` : ""} Nothing was charged.`,
          }),
        },
      ],
      isError: true,
    },
  };
}

/** The words for a file name: `<stem>-<parcel>.<ext>`. */
export function exportFileName(spec: FormatSpec, parcelNodeId: string): string {
  return `${spec.stem}-${parcelNodeId.replace(/[^0-9A-Za-z_-]/g, "_")}.${spec.ext}`;
}
