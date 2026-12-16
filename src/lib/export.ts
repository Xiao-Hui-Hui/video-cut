import type { Clip } from "../types";
import { totalDurationMs } from "./timeline";

export interface ExportUiConfig {
  /** "1920x1080" | "1280x720" | "1080x1920" | "src" | "custom" */
  resolution: string;
  customWidth: number;
  customHeight: number;
  /** 0 表示保持第一段帧率 */
  fps: number;
  crf: number;
  preset: string;
  fastMode: boolean;
  outputPath: string;
}

export const DEFAULT_EXPORT_CONFIG: ExportUiConfig = {
  // 默认跟随第一段素材尺寸，避免把低分辨率源无意义放大
  resolution: "src",
  customWidth: 1920,
  customHeight: 1080,
  fps: 0,
  crf: 23,
  preset: "fast",
  fastMode: false,
  outputPath: "",
};

export const RESOLUTION_OPTIONS = [
  { value: "1920x1080", label: "1920×1080" },
  { value: "1280x720", label: "1280×720" },
  { value: "1080x1920", label: "竖屏 1080×1920" },
  { value: "src", label: "保持第一段尺寸" },
  { value: "custom", label: "自定义" },
];

export const FPS_OPTIONS = [
  { value: 0, label: "保持第一段" },
  { value: 24, label: "24" },
  { value: 25, label: "25" },
  { value: 30, label: "30" },
  { value: 50, label: "50" },
  { value: 60, label: "60" },
];

export const CRF_OPTIONS = [
  { value: 18, label: "高质量（CRF 18）" },
  { value: 23, label: "标准（CRF 23）" },
  { value: 28, label: "小体积（CRF 28）" },
  { value: 32, label: "更小体积（CRF 32）" },
];

/** 质量档 → x264 编码 preset：质量越高越慢，越低越快 */
export function presetForCrf(crf: number): string {
  if (crf <= 20) return "medium";
  if (crf <= 25) return "fast";
  return "veryfast";
}

/**
 * 快速模式 6 条前置校验（与 Rust 侧 fast_compatible 保持一致）：
 * 编码 h264、profile/level 一致、分辨率一致、帧率一致、音轨有无一致、音频参数一致
 */
export function checkFastMode(clips: Clip[]): { ok: boolean; reason: string | null } {
  if (clips.length === 0) return { ok: false, reason: "时间轴为空" };
  const first = clips[0].meta;
  for (const clip of clips) {
    const m = clip.meta;
    if (!m.vCodec) {
      return { ok: false, reason: `「${clip.fileName}」素材信息缺失或文件已失效` };
    }
    if (m.vCodec !== "h264") {
      return { ok: false, reason: `「${clip.fileName}」不是 H.264 编码` };
    }
    if (m.profile !== first.profile || m.level !== first.level) {
      return { ok: false, reason: `「${clip.fileName}」编码 profile/level 与第一段不一致` };
    }
    if (m.width !== first.width || m.height !== first.height) {
      return { ok: false, reason: `「${clip.fileName}」分辨率与第一段不一致` };
    }
    if (Math.abs(m.fps - first.fps) > 0.01) {
      return { ok: false, reason: `「${clip.fileName}」帧率与第一段不一致` };
    }
    if (m.hasAudio !== first.hasAudio) {
      return { ok: false, reason: `「${clip.fileName}」音轨有无与第一段不一致` };
    }
    if (
      first.hasAudio &&
      (m.aCodec !== first.aCodec ||
        m.audioSampleRate !== first.audioSampleRate ||
        m.audioChannels !== first.audioChannels)
    ) {
      return { ok: false, reason: `「${clip.fileName}」音频参数与第一段不一致` };
    }
  }
  return { ok: true, reason: null };
}

/** 把界面配置解析为具体导出宽高与帧率 */
export function resolveOutputSpec(
  clips: Clip[],
  cfg: ExportUiConfig,
): { width: number; height: number; fps: number } {
  const first = clips[0]?.meta;
  let width = 1920;
  let height = 1080;
  if (cfg.resolution === "src") {
    width = first?.width || 1920;
    height = first?.height || 1080;
  } else if (cfg.resolution === "custom") {
    width = cfg.customWidth;
    height = cfg.customHeight;
  } else {
    const parts = cfg.resolution.split("x").map((x) => Number(x));
    width = parts[0] || 1920;
    height = parts[1] || 1080;
  }
  let fps = cfg.fps;
  if (!fps || fps <= 0) {
    fps = first && first.fps > 0 ? Math.round(first.fps * 1000) / 1000 : 30;
  }
  return {
    width: Math.max(2, Math.round(width)),
    height: Math.max(2, Math.round(height)),
    fps,
  };
}

/** 预估导出体积（MB）：按 1080p CRF23 ≈ 5Mbps 经验值线性推算，CRF 每降 6 码率约翻倍 */
export function estimateSizeMb(clips: Clip[], cfg: ExportUiConfig): number | null {
  if (clips.length === 0 || cfg.fastMode) return null;
  const { width, height } = resolveOutputSpec(clips, cfg);
  const baseKbps = (5000 * width * height) / (1920 * 1080);
  const crfFactor = Math.pow(2, (23 - cfg.crf) / 6);
  const kbps = baseKbps * crfFactor;
  const seconds = totalDurationMs(clips) / 1000;
  return (kbps * seconds) / 8 / 1024;
}

/** 默认输出文件名：{首段文件名}_剪辑_yyyymmdd_HHMMSS.mp4 */
export function defaultOutputName(clips: Clip[]): string {
  const first = clips[0];
  const stem = first ? first.fileName.replace(/\.[^.]+$/, "") : "未命名";
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  const stamp = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
  return `${stem}_剪辑_${stamp}.mp4`;
}
