/** direct: 原文件直接预览；remux: 需无损转封装；proxy: 需低清代理 */
export type PreviewMode = "direct" | "remux" | "proxy";

export interface MediaInfo {
  path: string;
  fileName: string;
  durationMs: number;
  width: number;
  height: number;
  fps: number;
  vCodec: string;
  aCodec: string;
  /** 视频编码 profile（如 High / Main），快速模式校验用 */
  profile: string;
  /** 视频编码 level（0 表示未知） */
  level: number;
  hasAudio: boolean;
  /** 音频采样率 Hz，无音轨为 0 */
  audioSampleRate: number;
  /** 音频声道数，无音轨为 0 */
  audioChannels: number;
  rotation: number;
  previewMode: PreviewMode;
  error: string | null;
}

/** 素材列表项：MediaInfo + 前端本地状态 */
export interface LibraryItem extends MediaInfo {
  id: string;
  /** 缩略图可访问 URL（convertFileSrc 转换后） */
  thumb?: string;
  thumbFailed?: boolean;
}

/** 导出校验与参数计算所需的源编码信息（挂在片段上的运行期元数据，不写入工程文件） */
export interface SourceMeta {
  previewMode: PreviewMode;
  vCodec: string;
  aCodec: string;
  profile: string;
  level: number;
  width: number;
  height: number;
  fps: number;
  hasAudio: boolean;
  audioSampleRate: number;
  audioChannels: number;
}

/** 时间轴片段：源文件路径 + 入点/出点（毫秒） */
export interface Clip {
  id: string;
  sourcePath: string;
  fileName: string;
  inMs: number;
  outMs: number;
  /** 源文件总时长，用于出点上限约束 */
  sourceDurationMs: number;
  meta: SourceMeta;
  /** 运行期标记：打开工程时源文件不存在/无法解析 */
  sourceMissing?: boolean;
}

/** 已剪片段：从原素材上裁剪出来的一段固定区间，可反复加入时间轴 */
export interface CutPiece {
  id: string;
  sourcePath: string;
  fileName: string;
  inMs: number;
  outMs: number;
  sourceDurationMs: number;
  meta: SourceMeta;
  sourceMissing?: boolean;
  /** 运行期字段：入点处首帧缩略图 URL，不写入工程文件 */
  thumb?: string;
}

/* ---------- 工程文件 .vcat ---------- */

export interface VcatOutput {
  width: number;
  height: number;
  /** 0 表示保持第一段帧率 */
  fps: number;
  matchFirstClip: boolean;
  crf: number;
  preset: string;
  fastMode: boolean;
}

export interface VcatClip {
  id: string;
  sourcePath: string;
  fileName: string;
  inMs: number;
  outMs: number;
  sourceDurationMs: number;
}

export interface VcatPiece {
  id: string;
  sourcePath: string;
  fileName: string;
  inMs: number;
  outMs: number;
  sourceDurationMs: number;
}

export interface VcatProject {
  version: number;
  name: string;
  createdAt: number;
  updatedAt: number;
  output: VcatOutput;
  clips: VcatClip[];
  pieces: VcatPiece[];
}

export interface AutosavePayload {
  project: VcatProject;
  savedAtMs: number;
}

export interface Settings {
  lastOutputDir: string;
  recentProjects: string[];
  exportPreset: string;
  crf: number;
}

/* ---------- 导出事件载荷 ---------- */

export interface ExportProgressEvent {
  jobId: string;
  stage: string;
  percent: number;
  processedMs: number;
  totalMs: number;
  etaSec: number;
  message: string;
}

export interface ExportDoneEvent {
  jobId: string;
  outputPath: string;
  elapsedSec: number;
}

export interface ExportErrorEvent {
  jobId: string;
  message: string;
  cancelled: boolean;
  clipId: string | null;
  log: string | null;
}
