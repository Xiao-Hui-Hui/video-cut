import type { Clip, CutPiece, VcatClip, VcatOutput, VcatPiece, VcatProject } from "../types";
import { presetForCrf, resolveOutputSpec, type ExportUiConfig } from "./export";

export const PROJECT_VERSION = 1;

/** 界面导出配置 → 工程文件 output 段（分辨率按当前片段解析为具体宽高） */
export function uiConfigToOutput(clips: Clip[], cfg: ExportUiConfig): VcatOutput {
  const spec = resolveOutputSpec(clips, cfg);
  return {
    width: spec.width,
    height: spec.height,
    fps: cfg.fps,
    matchFirstClip: cfg.resolution === "src",
    crf: cfg.crf,
    preset: cfg.preset,
    fastMode: cfg.fastMode,
  };
}

/** 工程文件 output 段 → 界面导出配置（反向映射回下拉预设，非预设宽高归为自定义） */
export function outputToUiConfig(out: VcatOutput, base: ExportUiConfig): ExportUiConfig {
  let resolution: string;
  if (out.matchFirstClip) {
    resolution = "src";
  } else if (out.width === 1920 && out.height === 1080) {
    resolution = "1920x1080";
  } else if (out.width === 1280 && out.height === 720) {
    resolution = "1280x720";
  } else if (out.width === 1080 && out.height === 1920) {
    resolution = "1080x1920";
  } else {
    resolution = "custom";
  }
  return {
    ...base,
    resolution,
    customWidth: out.width || 1920,
    customHeight: out.height || 1080,
    fps: out.fps,
    crf: out.crf,
    // 编码速度统一按质量档推导（旧工程里的 preset 仅作兼容保留）
    preset: presetForCrf(out.crf),
    fastMode: out.fastMode,
  };
}

/** 用于脏检测的工程签名：片段区间 + 导出配置 + 剪切素材（不含原始素材库与路径信息） */
export function projectSignature(clips: Clip[], cfg: ExportUiConfig, pieces: CutPiece[] = []): string {
  return JSON.stringify({
    clips: clips.map((c) => [c.sourcePath, c.inMs, c.outMs]),
    cfg: [cfg.resolution, cfg.customWidth, cfg.customHeight, cfg.fps, cfg.crf, cfg.preset, cfg.fastMode],
    pieces: pieces.map((p) => [p.sourcePath, p.inMs, p.outMs]),
  });
}

/** 组装写入 `.vcat` 的工程对象（剥离运行期元数据） */
export function buildVcatProject(opts: {
  name: string;
  createdAt: number;
  clips: Clip[];
  cfg: ExportUiConfig;
  pieces?: CutPiece[];
  updatedAt?: number;
}): VcatProject {
  const clips: VcatClip[] = opts.clips.map((c) => ({
    id: c.id,
    sourcePath: c.sourcePath,
    fileName: c.fileName,
    inMs: c.inMs,
    outMs: c.outMs,
    sourceDurationMs: c.sourceDurationMs,
  }));
  const pieces: VcatPiece[] = (opts.pieces ?? []).map((p) => ({
    id: p.id,
    sourcePath: p.sourcePath,
    fileName: p.fileName,
    inMs: p.inMs,
    outMs: p.outMs,
    sourceDurationMs: p.sourceDurationMs,
  }));
  return {
    version: PROJECT_VERSION,
    name: opts.name,
    createdAt: opts.createdAt,
    updatedAt: opts.updatedAt ?? Date.now(),
    output: uiConfigToOutput(opts.clips, opts.cfg),
    clips,
    pieces,
  };
}
