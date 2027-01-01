/**
 * The 3D view's layer sheet. It turns layers on and off and hands out the model files. It has no control that resizes
 * or stretches anything: the model is drawn at true scale.
 */
import type { Model3d, ModelBase, ModelOver } from "./model3d.js";

export function layers3dHtml(v: Pick<Model3d, "base" | "over" | "hasAerial" | "hasWater" | "hasPaths" | "hasZones" | "hasContext" | "facts">, opts: { files: boolean }): string {
  const radio = (b: ModelBase, label: string) => `<label class="cs-check"><input type="radio" name="base3d" data-base3d="${b}"${v.base === b ? " checked" : ""}><span>${label}</span></label>`;
  const check = (k: keyof ModelOver, label: string) => `<label class="cs-check"><input type="checkbox" data-over3d="${k}"${v.over[k] ? " checked" : ""}><span>${label}</span></label>`;
  return `<div class="cs-l3"><h5>Ground</h5>${radio("elev", "Elevation colours")}${radio("slope", "Slope")}${v.hasAerial ? radio("aerial", "Aerial photo") : ""}${radio("clay", "Plain model")}
<h5>On top</h5>${check("contours", "Contours, 1 ft (labelled every 5 ft)")}${v.hasWater ? check("water", "Standing water (pick a storm)") : ""}${v.hasPaths ? check("paths", "Flow paths and exits") : ""}${v.hasZones ? check("zones", "Where water gathers") : ""}${v.facts.floorFt !== null ? check("floor", `Suggested floor, ${v.facts.floorFt} ft`) : ""}${check("buildings", "Buildings (blocks)")}${check("lot", "Lot line")}${check("dim", "Shade outside the lot")}${v.hasContext ? check("context", "Surrounding ground and where water comes from") : ""}
${opts.files ? `<h5>Take the model</h5><div class="m3-files"><button type="button" class="pe-btn m3-file" data-variant="bare" data-act="v3d-file" data-f="glb">GLB · 3D model</button><button type="button" class="pe-btn m3-file" data-variant="bare" data-act="v3d-file" data-f="dxf-surface">DXF · surface</button><button type="button" class="pe-btn m3-file" data-variant="bare" data-act="v3d-file" data-f="dxf-contour">DXF · contours</button><button type="button" class="pe-btn m3-file" data-variant="bare" data-act="v3d-file" data-f="ifc">IFC</button></div><p class="m3-note">The same model you see here. Opens in Revit, Rhino, SketchUp, Civil 3D or AutoCAD.</p>` : ""}</div>`;
}
