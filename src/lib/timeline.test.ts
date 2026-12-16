import { describe, expect, it } from "vitest";
import type { Clip } from "../types";
import {
  clipDurationMs,
  clipStartMs,
  clipTimeToGlobal,
  clampIn,
  clampOut,
  clampTrimIn,
  clampTrimOut,
  insertClipAt,
  locateGlobalTime,
  moveClipTo,
  setTrimPoint,
  totalDurationMs,
} from "./timeline";

function clip(id: string, inMs: number, outMs: number, sourceDurationMs = 60_000): Clip {
  return {
    id,
    sourcePath: `D:\\v\\${id}.mp4`,
    fileName: `${id}.mp4`,
    inMs,
    outMs,
    sourceDurationMs,
    meta: {
      previewMode: "direct",
      vCodec: "h264",
      aCodec: "aac",
      profile: "High",
      level: 40,
      width: 1920,
      height: 1080,
      fps: 30,
      hasAudio: true,
      audioSampleRate: 48000,
      audioChannels: 2,
    },
  };
}

describe("边界约束", () => {
  it("入点不能越过出点前一个最短片段", () => {
    const c = clip("a", 1000, 5000);
    expect(clampIn(c, -500)).toBe(0);
    expect(clampIn(c, 4900)).toBe(4900);
    expect(clampIn(c, 6000)).toBe(4900);
  });

  it("出点不能小于入点加最短片段，也不能超过源时长", () => {
    const c = clip("a", 1000, 5000, 8000);
    expect(clampOut(c, 500)).toBe(1100);
    expect(clampOut(c, 9000)).toBe(8000);
    expect(clampOut(c, 6000)).toBe(6000);
  });
});

describe("裁剪区入点/出点约束", () => {
  const range = { inMs: 1000, outMs: 5000 };

  it("入点夹在 [0, 出点-100]，出点夹在 [入点+100, 源时长]", () => {
    expect(clampTrimIn(range, -500)).toBe(0);
    expect(clampTrimIn(range, 1500)).toBe(1500);
    expect(clampTrimIn(range, 9999)).toBe(4900);
    expect(clampTrimOut(range, 8000, 500)).toBe(1100);
    expect(clampTrimOut(range, 8000, 6000)).toBe(6000);
    expect(clampTrimOut(range, 8000, 99_999)).toBe(8000);
  });

  it("源时长极短时出点仍不小于入点+最短片段，不产生非法区间", () => {
    const r = { inMs: 0, outMs: 100 };
    expect(clampTrimOut(r, 50, 10)).toBe(100);
  });
});

describe("按暂停帧设入点/出点（成对选择规则）", () => {
  const FULL = { inMs: 0, outMs: 10_000 };

  it("先设入点再设出点：出点保持到最后一帧再落到指定位置", () => {
    const r1 = setTrimPoint(FULL, 10_000, 1000, "in");
    expect(r1).toEqual({ inMs: 1000, outMs: 10_000 });
    const r2 = setTrimPoint(r1, 10_000, 4000, "out");
    expect(r2).toEqual({ inMs: 1000, outMs: 4000 });
  });

  it("保存后选区重置为整段，第二段直接设入点不再被旧出点卡住", () => {
    const afterSave = { inMs: 0, outMs: 10_000 };
    const r1 = setTrimPoint(afterSave, 10_000, 6000, "in");
    expect(r1).toEqual({ inMs: 6000, outMs: 10_000 });
    const r2 = setTrimPoint(r1, 10_000, 8000, "out");
    expect(r2).toEqual({ inMs: 6000, outMs: 8000 });
  });

  it("旧选区未重置时：新入点越过旧出点，自动把出点重置为最后一帧", () => {
    const old = { inMs: 1000, outMs: 4000 };
    expect(setTrimPoint(old, 10_000, 6000, "in")).toEqual({ inMs: 6000, outMs: 10_000 });
  });

  it("新出点落在当前入点之前，自动把入点重置为第一帧", () => {
    const old = { inMs: 6000, outMs: 8000 };
    expect(setTrimPoint(old, 10_000, 5000, "out")).toEqual({ inMs: 0, outMs: 5000 });
    expect(setTrimPoint(FULL, 10_000, 3000, "out")).toEqual({ inMs: 0, outMs: 3000 });
  });

  it("在合法范围内设点只改当前这一端", () => {
    const old = { inMs: 1000, outMs: 4000 };
    expect(setTrimPoint(old, 10_000, 2000, "in")).toEqual({ inMs: 2000, outMs: 4000 });
    expect(setTrimPoint(old, 10_000, 3000, "out")).toEqual({ inMs: 1000, outMs: 3000 });
  });

  it("贴边时仍遵守最短 0.1 秒约束", () => {
    expect(setTrimPoint(FULL, 10_000, 9950, "in")).toEqual({ inMs: 9900, outMs: 10_000 });
    expect(setTrimPoint(FULL, 10_000, 50, "out")).toEqual({ inMs: 0, outMs: 100 });
  });
});

describe("insertClipAt", () => {
  it("索引越界时收敛到两端", () => {
    const list = [clip("a", 0, 1000), clip("b", 0, 1000)];
    const c = clip("x", 0, 1000);
    expect(insertClipAt(list, c, -3).map((x) => x.id)).toEqual(["x", "a", "b"]);
    expect(insertClipAt(list, c, 99).map((x) => x.id)).toEqual(["a", "b", "x"]);
    expect(insertClipAt(list, c, 1).map((x) => x.id)).toEqual(["a", "x", "b"]);
  });
});

describe("moveClipTo", () => {
  const ids = (list: Clip[]) => list.map((c) => c.id);
  const list = [clip("a", 0, 1000), clip("b", 0, 1000), clip("c", 0, 1000)];

  it("把片段拖到更靠后的位置", () => {
    expect(ids(moveClipTo(list, "a", 3))).toEqual(["b", "c", "a"]);
    expect(ids(moveClipTo(list, "a", 2))).toEqual(["b", "a", "c"]);
  });

  it("把片段拖到更靠前的位置", () => {
    expect(ids(moveClipTo(list, "c", 0))).toEqual(["c", "a", "b"]);
    expect(ids(moveClipTo(list, "b", 0))).toEqual(["b", "a", "c"]);
  });

  it("落在原位两侧视为无变化并返回原引用", () => {
    expect(moveClipTo(list, "b", 1)).toBe(list);
    expect(moveClipTo(list, "b", 2)).toBe(list);
  });

  it("未知 id 返回原引用", () => {
    expect(moveClipTo(list, "zzz", 0)).toBe(list);
  });
});

describe("全局时间与片段内时间换算", () => {
  const list = [clip("a", 0, 2000), clip("b", 0, 3000), clip("c", 0, 1000)];

  it("总时长按片段有效区间累计", () => {
    expect(totalDurationMs(list)).toBe(6000);
    expect(clipDurationMs(clip("x", 1500, 4000))).toBe(2500);
  });

  it("片段起点按顺序累加", () => {
    expect(clipStartMs(list, 0)).toBe(0);
    expect(clipStartMs(list, 1)).toBe(2000);
    expect(clipStartMs(list, 2)).toBe(5000);
    expect(clipStartMs(list, 99)).toBe(6000);
  });

  it("全局时间定位到片段与偏移", () => {
    expect(locateGlobalTime(list, 0)).toEqual({ index: 0, offsetMs: 0 });
    expect(locateGlobalTime(list, 2500)).toEqual({ index: 1, offsetMs: 500 });
    expect(locateGlobalTime(list, 6000)).toEqual({ index: 2, offsetMs: 1000 });
    expect(locateGlobalTime(list, 9999)).toEqual({ index: 2, offsetMs: 1000 });
    expect(locateGlobalTime([], 100)).toBeNull();
  });

  it("片段内时间换算回全局时间", () => {
    expect(clipTimeToGlobal(list, "b", 500)).toBe(2500);
    expect(clipTimeToGlobal(list, "c", 9999)).toBe(6000);
  });
});
