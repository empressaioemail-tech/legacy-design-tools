/** The framed card page's height messages: posted on a change, once a frame at most, and never when unframed. */
import { describe, expect, it } from "vitest";

import { CARD_HEIGHT_MESSAGE, createHeightPoster, frameFit } from "../src/card-v2/card-height.js";

function rig(framed: boolean) {
  const frames: Array<() => void> = [];
  const posts: unknown[] = [];
  const state = { height: 600 as number | null };
  const schedule = createHeightPoster({ framed, height: () => state.height, post: (m) => posts.push(m), frame: (run) => frames.push(run) });
  const paint = () => frames.splice(0).forEach((run) => run());
  return { schedule, paint, frames, posts, state };
}

describe("card height poster", () => {
  it("posts the whole-pixel height under the agreed name", () => {
    const r = rig(true);
    r.state.height = 668.4;
    r.schedule();
    expect(r.posts).toEqual([]);
    r.paint();
    expect(CARD_HEIGHT_MESSAGE).toBe("smartsite:card-height");
    expect(r.posts).toEqual([{ type: "smartsite:card-height", height: 669 }]);
  });

  it("throttles to one a frame and posts the latest height on a resize, never the same one twice", () => {
    const r = rig(true);
    r.schedule();
    r.schedule();
    r.state.height = 900;
    r.schedule();
    expect(r.frames).toHaveLength(1);
    r.paint();
    r.schedule();
    r.paint();
    r.state.height = 899.6;
    r.schedule();
    r.paint();
    r.state.height = 610;
    r.schedule();
    r.paint();
    expect(r.posts.map((m) => (m as { height: number }).height)).toEqual([900, 610]);
  });

  it("posts nothing when not framed, or with nothing to measure", () => {
    const alone = rig(false);
    alone.schedule();
    expect(alone.frames).toEqual([]);
    alone.paint();
    expect(alone.posts).toEqual([]);
    const r = rig(true);
    r.state.height = null;
    r.schedule();
    r.paint();
    expect(r.posts).toEqual([]);
  });
});

describe("frame fit", () => {
  it("reports the height with the map at its normal size, so sizing the frame to it is stable", () => {
    // unresized 500 px frame: the map was shrunk to 275 px of its 440
    expect(frameFit({ cardHeight: 455, stageHeight: 275, stageNormal: 440, frameHeight: 500 })).toEqual({ natural: 620, short: true });
    // the framing page sizes the frame to the reported height: not short, same height
    expect(frameFit({ cardHeight: 455, stageHeight: 275, stageNormal: 440, frameHeight: 620 })).toEqual({ natural: 620, short: false });
    expect(frameFit({ cardHeight: 620, stageHeight: 440, stageNormal: 440, frameHeight: 620 })).toEqual({ natural: 620, short: false });
    // no map stage on screen yet
    expect(frameFit({ cardHeight: 80, stageHeight: 0, stageNormal: 440, frameHeight: 500 })).toEqual({ natural: 80, short: false });
  });
});
