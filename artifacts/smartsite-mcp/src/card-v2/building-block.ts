/**
 * Building blocks in the card's 3D model, at true one-to-one scale. The model is in metres on all three axes and the
 * ground is drawn as read (no vertical stretch), so a block's height is its real height and nothing resizes it: a
 * footprint's size comes only from its dimensions or the plan file.
 */
// @ts-ignore vendored three.js r128 has no types
import * as THREE_ from "./vendor/three.module.js";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const THREE: any = THREE_;

export const FOOT_M = 0.3048;
/** One storey, used when no height or storey count is on record. */
export const ONE_STORY_FT = 12;
/** Each storey of a building known to have more than one. */
export const PER_STORY_FT = 10;
export const DEFAULT_BUILDING_HEIGHT_M = ONE_STORY_FT * FOOT_M;
/** How far a block reaches below the lowest ground under it, so no gap shows. Its top is not affected. */
export const SINK_M = 0.3;

export const storyHeightM = (stories: number, oneStoryM: number = DEFAULT_BUILDING_HEIGHT_M): number =>
  stories > 1 ? stories * PER_STORY_FT * FOOT_M : oneStoryM;

/**
 * A footprint (model metres, X east, Y north, centred on cx, cy) as a block standing on ground at scene height baseY.
 * Returns the geometry (Y up) and the y to place it at: the top is exactly baseY + heightM.
 */
export function buildingBlock(ring: [number, number][], cx: number, cy: number, baseY: number, heightM: number) {
  const shape = new THREE.Shape(ring.map(([x, y]) => new THREE.Vector2(x - cx, y - cy)));
  const geometry = new THREE.ExtrudeGeometry(shape, { depth: heightM + SINK_M, bevelEnabled: false });
  geometry.rotateX(-Math.PI / 2);
  return { geometry, y: baseY - SINK_M };
}
