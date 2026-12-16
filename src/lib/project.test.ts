import { describe, expect, it } from "vitest";
import type { Clip, CutPiece, SourceMeta, VcatOutput } from "../types";
import { DEFAULT_EXPORT_CONFIG, type ExportUiConfig } from "./export";
import { buildVcatProject, outputToUiConfig, projectSignature, uiConfigToOutput } from "./project";

function meta(): SourceMeta {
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
  };
}

function clip(id: string, inMs = 0, outMs = 5000): Clip {
  return {
    id,
    sourcePath: `D:\\v\\${id}.mp4`,
    fileName: `${id}.mp4`,
    inMs,
    outMs,
    sourceDurationMs: 10_000,
    meta: meta(),
  };
}

describe("导出配置与工程 output 互转", () => {
  it("固定预设与保持第一段可无损往返", () => {
    const base: ExportUiConfig = {
      ...DEFAULT_EXPORT_CONFIG,
      resolution: "1920x1080",
      crf: 18,
      fastMode: false,
    };
    const out = uiConfigToOutput([clip("a")], base);
    expect(out).toMatchObject({ width: 1920, height: 1080, matchFirstClip: false, crf: 18 });
    const back = outputToUiConfig(out, base);
    expect(back.resolution).toBe("1920x1080");
    expect(back.crf).toBe(18);

    const srcCfg: ExportUiConfig = { ...base, resolution: "src", fps: 24 };
    const srcOut = uiConfigToOutput([clip("a")], srcCfg);
    expect(srcOut.matchFirstClip).toBe(true);
    expect(outputToUiConfig(srcOut, base).resolution).toBe("src");
    expect(outputToUiConfig(srcOut, base).fps).toBe(24);
  });

  it("非预设尺寸恢复为自定义并保留宽高", () => {
    const out: VcatOutput = {
      width: 1000,
      height: 600,
      fps: 0,
      matchFirstClip: false,
      crf: 28,
      preset: "medium",
      fastMode: true,
    };
    const back = outputToUiConfig(out, DEFAULT_EXPORT_CONFIG);
    expect(back.resolution).toBe("custom");
    expect(back.customWidth).toBe(1000);
    expect(back.customHeight).toBe(600);
    expect(back.fastMode).toBe(true);
    // 旧工程里保存的 preset 按质量档统一归一化
    expect(back.preset).toBe("veryfast");
  });
});

describe("工程签名与构建", () => {
  it("片段区间、导出配置或剪切素材变化都会改变签名", () => {
    const cfg = DEFAULT_EXPORT_CONFIG;
    const base = projectSignature([clip("a", 0, 5000)], cfg, []);
    expect(projectSignature([clip("a", 0, 5000)], cfg, [])).toBe(base);
    expect(projectSignature([clip("a", 100, 5000)], cfg, [])).not.toBe(base);
    expect(projectSignature([clip("a", 0, 5000)], { ...cfg, crf: 18 }, [])).not.toBe(base);

    const piece: CutPiece = {
      id: "p1",
      sourcePath: "D:\\v\\a.mp4",
      fileName: "a.mp4",
      inMs: 0,
      outMs: 3000,
      sourceDurationMs: 10_000,
      meta: meta(),
    };
    expect(projectSignature([clip("a", 0, 5000)], cfg, [piece])).not.toBe(base);
  });

  it("写入工程的片段与剪切素材剥离运行期元数据", () => {
    const piece: CutPiece = {
      id: "p1",
      sourcePath: "D:\\v\\a.mp4",
      fileName: "a.mp4",
      inMs: 100,
      outMs: 900,
      sourceDurationMs: 10_000,
      meta: meta(),
    };
    const project = buildVcatProject({
      name: "p",
      createdAt: 1,
      clips: [clip("a", 100, 900)],
      cfg: DEFAULT_EXPORT_CONFIG,
      pieces: [piece],
      updatedAt: 2,
    });
    expect(project.version).toBe(1);
    expect(project.clips[0]).toEqual({
      id: "a",
      sourcePath: "D:\\v\\a.mp4",
      fileName: "a.mp4",
      inMs: 100,
      outMs: 900,
      sourceDurationMs: 10_000,
    });
    expect("meta" in project.clips[0]).toBe(false);
    expect(project.pieces[0]).toEqual({
      id: "p1",
      sourcePath: "D:\\v\\a.mp4",
      fileName: "a.mp4",
      inMs: 100,
      outMs: 900,
      sourceDurationMs: 10_000,
    });
    expect("meta" in project.pieces[0]).toBe(false);
  });
});
