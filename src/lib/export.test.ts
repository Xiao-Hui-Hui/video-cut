import { describe, expect, it } from "vitest";
import type { Clip, SourceMeta } from "../types";
import {
  checkFastMode,
  DEFAULT_EXPORT_CONFIG,
  defaultOutputName,
  estimateSizeMb,
  presetForCrf,
  resolveOutputSpec,
} from "./export";

function meta(over: Partial<SourceMeta> = {}): SourceMeta {
  return {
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
    ...over,
  };
}

function clip(id: string, over: Partial<Clip> = {}, m: Partial<SourceMeta> = {}): Clip {
  return {
    id,
    sourcePath: `D:\\v\\${id}.mp4`,
    fileName: `${id}.mp4`,
    inMs: 0,
    outMs: 10_000,
    sourceDurationMs: 10_000,
    meta: meta(m),
    ...over,
  };
}

describe("checkFastMode", () => {
  it("参数一致时可用", () => {
    const result = checkFastMode([clip("a"), clip("b")]);
    expect(result).toEqual({ ok: true, reason: null });
  });

  it("第一段与后续任一片段不一致都拒绝并给出片段名", () => {
    const cases: Array<[Partial<SourceMeta>, string]> = [
      [{ vCodec: "hevc" }, "不是 H.264"],
      [{ profile: "Main" }, "profile/level"],
      [{ width: 1280 }, "分辨率"],
      [{ fps: 29.97 }, "帧率"],
      [{ hasAudio: false }, "音轨有无"],
      [{ audioSampleRate: 44100 }, "音频参数"],
      [{ aCodec: "mp3" }, "音频参数"],
    ];
    for (const [over, keyword] of cases) {
      const result = checkFastMode([clip("a"), clip("b", {}, over)]);
      expect(result.ok, JSON.stringify(over)).toBe(false);
      expect(result.reason).toContain(keyword);
      expect(result.reason).toContain("b.mp4");
    }
  });

  it("空时间轴不可用", () => {
    expect(checkFastMode([]).ok).toBe(false);
  });

  it("素材信息缺失（失效文件）给出失效提示", () => {
    const result = checkFastMode([clip("a", {}, { vCodec: "" })]);
    expect(result.ok).toBe(false);
    expect(result.reason).toContain("失效");
  });
});

describe("resolveOutputSpec", () => {
  it("按预设解析固定分辨率与第一段帧率", () => {
    const spec = resolveOutputSpec([clip("a", {}, { fps: 29.97 })], DEFAULT_EXPORT_CONFIG);
    expect(spec).toEqual({ width: 1920, height: 1080, fps: 29.97 });
  });

  it("保持第一段尺寸与自定义分辨率生效", () => {
    const clips = [clip("a", {}, { width: 1280, height: 720 })];
    expect(resolveOutputSpec(clips, { ...DEFAULT_EXPORT_CONFIG, resolution: "src" })).toMatchObject({
      width: 1280,
      height: 720,
    });
    expect(
      resolveOutputSpec(clips, {
        ...DEFAULT_EXPORT_CONFIG,
        resolution: "custom",
        customWidth: 640,
        customHeight: 480,
        fps: 24,
      }),
    ).toEqual({ width: 640, height: 480, fps: 24 });
  });

  it("第一段帧率未知时回退 30", () => {
    expect(resolveOutputSpec([clip("a", {}, { fps: 0 })], DEFAULT_EXPORT_CONFIG).fps).toBe(30);
  });
});

describe("estimateSizeMb", () => {
  it("标准模式给出正数估算，快速模式无法估算返回 null", () => {
    const clips = [clip("a"), clip("b")]; // 20 秒
    const mb = estimateSizeMb(clips, DEFAULT_EXPORT_CONFIG);
    expect(mb).not.toBeNull();
    expect(mb!).toBeGreaterThan(1);
    expect(estimateSizeMb(clips, { ...DEFAULT_EXPORT_CONFIG, fastMode: true })).toBeNull();
    expect(estimateSizeMb([], DEFAULT_EXPORT_CONFIG)).toBeNull();
  });

  it("CRF 越低体积估算越大", () => {
    const clips = [clip("a")];
    const high = estimateSizeMb(clips, { ...DEFAULT_EXPORT_CONFIG, crf: 18 })!;
    const low = estimateSizeMb(clips, { ...DEFAULT_EXPORT_CONFIG, crf: 28 })!;
    expect(high).toBeGreaterThan(low);
  });
});

describe("默认导出配置与质量档", () => {
  it("默认保持第一段尺寸且默认 preset 随质量档推导", () => {
    expect(DEFAULT_EXPORT_CONFIG.resolution).toBe("src");
    expect(DEFAULT_EXPORT_CONFIG.preset).toBe(presetForCrf(DEFAULT_EXPORT_CONFIG.crf));
    expect(presetForCrf(18)).toBe("medium");
    expect(presetForCrf(23)).toBe("fast");
    expect(presetForCrf(28)).toBe("veryfast");
    expect(presetForCrf(32)).toBe("veryfast");
  });

  it("保持第一段尺寸时预估体积按素材实际分辨率计算", () => {
    const clips = [clip("a", {}, { width: 1280, height: 720 })];
    const src = estimateSizeMb(clips, DEFAULT_EXPORT_CONFIG)!;
    const hd = estimateSizeMb(clips, { ...DEFAULT_EXPORT_CONFIG, resolution: "1920x1080" })!;
    expect(src).toBeLessThan(hd);
  });
});

describe("defaultOutputName", () => {
  it("以首段文件名加时间戳生成 mp4 文件名", () => {
    const name = defaultOutputName([clip("a", { fileName: "海边.mkv" })]);
    expect(name).toMatch(/^海边_剪辑_\d{8}_\d{6}\.mp4$/);
  });
});
