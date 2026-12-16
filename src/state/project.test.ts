import { describe, expect, it } from "vitest";
import type { MediaInfo } from "../types";
import { initialProjectState, MAX_HISTORY, projectReducer, type ProjectAction, type ProjectState } from "./project";

function media(over: Partial<MediaInfo> = {}): MediaInfo {
  return {
    path: "D:\\v\\a.mp4",
    fileName: "a.mp4",
    durationMs: 10_000,
    width: 1920,
    height: 1080,
    fps: 30,
    vCodec: "h264",
    aCodec: "aac",
    profile: "High",
    level: 40,
    hasAudio: true,
    audioSampleRate: 48000,
    audioChannels: 2,
    rotation: 0,
    previewMode: "direct",
    error: null,
    ...over,
  };
}

function run(state: ProjectState, ...actions: ProjectAction[]): ProjectState {
  return actions.reduce(projectReducer, state);
}

describe("素材加入时间轴", () => {
  it("正常素材追加到末尾并选中，默认整段", () => {
    const s = run(initialProjectState, { type: "clip/add", source: media() });
    expect(s.clips).toHaveLength(1);
    expect(s.clips[0].inMs).toBe(0);
    expect(s.clips[0].outMs).toBe(10_000);
    expect(s.selectedId).toBe(s.clips[0].id);
  });

  it("探测失败或时长为 0 的素材被拒绝", () => {
    const s = run(
      initialProjectState,
      { type: "clip/add", source: media({ error: "无法解析" }) },
      { type: "clip/add", source: media({ durationMs: 0 }) },
    );
    expect(s).toBe(initialProjectState);
  });

  it("指定索引时插入到对应位置", () => {
    const a = run(initialProjectState, { type: "clip/add", source: media({ fileName: "a.mp4" }) });
    const s = run(
      a,
      { type: "clip/add", source: media({ fileName: "b.mp4" }) },
      { type: "clip/add", source: media({ fileName: "c.mp4" }), index: 1 },
    );
    expect(s.clips.map((c) => c.fileName)).toEqual(["a.mp4", "c.mp4", "b.mp4"]);
  });
});

describe("片段操作与选中回退", () => {
  it("复制产生新 id 且插在原片段之后", () => {
    const s0 = run(
      initialProjectState,
      { type: "clip/add", source: media({ fileName: "a.mp4" }) },
      { type: "clip/add", source: media({ fileName: "b.mp4" }) },
    );
    const first = s0.clips[0];
    const s1 = run(s0, { type: "clip/duplicate", id: first.id });
    expect(s1.clips.map((c) => c.fileName)).toEqual(["a.mp4", "a.mp4", "b.mp4"]);
    expect(s1.clips[1].id).not.toBe(first.id);
    expect(s1.clips[1].outMs).toBe(first.outMs);
  });

  it("删除选中片段后回退到相邻片段，删空则取消选中", () => {
    const s0 = run(
      initialProjectState,
      { type: "clip/add", source: media({ fileName: "a.mp4" }) },
      { type: "clip/add", source: media({ fileName: "b.mp4" }) },
    );
    const b = s0.clips[1];
    const s1 = run(s0, { type: "clip/remove", id: b.id });
    expect(s1.clips.map((c) => c.fileName)).toEqual(["a.mp4"]);
    expect(s1.selectedId).toBe(s1.clips[0].id);

    const s2 = run(s1, { type: "clip/remove", id: s1.clips[0].id });
    expect(s2.clips).toHaveLength(0);
    expect(s2.selectedId).toBeNull();
  });

  it("复制粘贴（clip/insert）不会与该片段共享 id", () => {
    const s0 = run(initialProjectState, { type: "clip/add", source: media() });
    const c = s0.clips[0];
    const s1 = run(s0, {
      type: "clip/insert",
      clip: {
        sourcePath: c.sourcePath,
        fileName: c.fileName,
        inMs: 1000,
        outMs: 4000,
        sourceDurationMs: c.sourceDurationMs,
        meta: c.meta,
      },
      index: 1,
    });
    expect(s1.clips).toHaveLength(2);
    expect(s1.clips[1].id).not.toBe(c.id);
    expect(s1.clips[1].inMs).toBe(1000);
    expect(s1.clips[1].outMs).toBe(4000);
  });
});

describe("入点/出点调整与撤销栈", () => {
  it("拖动过程中的中间态不产生历史，首帧才记录一次", () => {
    const s0 = run(initialProjectState, { type: "clip/add", source: media() });
    const id = s0.clips[0].id;
    const s1 = run(
      s0,
      { type: "clip/range", id, inMs: 1000, outMs: 10_000, checkpoint: true },
      { type: "clip/range", id, inMs: 2000, outMs: 10_000, checkpoint: false },
    );
    expect(s1.clips[0].inMs).toBe(2000);
    expect(s1.past).toHaveLength(2);

    const s2 = run(s1, { type: "history/undo" });
    expect(s2.clips[0].inMs).toBe(0);
    expect(s2.past).toHaveLength(1);
    expect(s2.future).toHaveLength(1);
  });

  it("出点超过源时长被截断，入点不能越过出点", () => {
    const s0 = run(initialProjectState, { type: "clip/add", source: media({ durationMs: 5000 }) });
    const id = s0.clips[0].id;
    const s1 = run(s0, { type: "clip/range", id, inMs: 0, outMs: 99_999, checkpoint: true });
    expect(s1.clips[0].outMs).toBe(5000);
    const s2 = run(s1, { type: "clip/range", id, inMs: 99_999, outMs: 5000, checkpoint: true });
    expect(s2.clips[0].inMs).toBe(4900);
  });

  it("撤销后可重做，新改动清空重做栈", () => {
    const s0 = run(
      initialProjectState,
      { type: "clip/add", source: media({ fileName: "a.mp4" }) },
      { type: "clip/add", source: media({ fileName: "b.mp4" }) },
    );
    const s1 = run(s0, { type: "history/undo" });
    expect(s1.clips.map((c) => c.fileName)).toEqual(["a.mp4"]);
    const s2 = run(s1, { type: "history/redo" });
    expect(s2.clips.map((c) => c.fileName)).toEqual(["a.mp4", "b.mp4"]);

    const s3 = run(s1, { type: "clip/add", source: media({ fileName: "c.mp4" }) });
    expect(s3.future).toHaveLength(0);
    expect(run(s3, { type: "history/redo" })).toBe(s3);
  });

  it("历史栈上限为 50 步", () => {
    let s = initialProjectState;
    for (let i = 0; i < MAX_HISTORY + 10; i++) {
      s = run(s, { type: "clip/add", source: media({ fileName: `v${i}.mp4` }) });
    }
    expect(s.past.length).toBe(MAX_HISTORY);
    expect(s.clips.length).toBe(MAX_HISTORY + 10);
  });
});

describe("工程重置与加载", () => {
  it("重置清空片段与历史栈", () => {
    const s0 = run(initialProjectState, { type: "clip/add", source: media() });
    const s1 = run(s0, { type: "project/reset" });
    expect(s1.clips).toHaveLength(0);
    expect(s1.selectedId).toBeNull();
    expect(s1.past).toHaveLength(0);
    expect(s1.future).toHaveLength(0);
  });

  it("加载工程替换片段且不产生历史，选中项清空", () => {
    const s0 = run(initialProjectState, { type: "clip/add", source: media() });
    const loaded = [
      {
        id: "c_loaded",
        sourcePath: "D:\\v\\x.mp4",
        fileName: "x.mp4",
        inMs: 100,
        outMs: 900,
        sourceDurationMs: 5000,
        meta: s0.clips[0].meta,
      },
    ];
    const s1 = run(s0, { type: "project/load", clips: loaded });
    expect(s1.clips.map((c) => c.id)).toEqual(["c_loaded"]);
    expect(s1.past).toHaveLength(0);
    expect(s1.future).toHaveLength(0);
    expect(s1.selectedId).toBeNull();
  });
});
