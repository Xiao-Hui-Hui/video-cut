import type { MediaInfo, SourceMeta } from "../types";

/** 从探测结果提取片段所需的源编码信息 */
export function toSourceMeta(info: MediaInfo): SourceMeta {
  return {
    previewMode: info.previewMode,
    vCodec: info.vCodec,
    aCodec: info.aCodec,
    profile: info.profile,
    level: info.level,
    width: info.width,
    height: info.height,
    fps: info.fps,
    hasAudio: info.hasAudio,
    audioSampleRate: info.audioSampleRate,
    audioChannels: info.audioChannels,
  };
}
