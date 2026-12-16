import type { Clip } from "../types";

/** 单个片段最短时长（毫秒），与需求文档 4.2 一致 */
export const MIN_CLIP_MS = 100;

export function clipDurationMs(clip: Clip): number {
  return Math.max(0, clip.outMs - clip.inMs);
}

export function totalDurationMs(clips: Clip[]): number {
  return clips.reduce((sum, clip) => sum + clipDurationMs(clip), 0);
}

/** 某片段在全局时间轴上的起点（毫秒） */
export function clipStartMs(clips: Clip[], index: number): number {
  let acc = 0;
  for (let i = 0; i < index && i < clips.length; i++) acc += clipDurationMs(clips[i]);
  return acc;
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/** 入点约束：[0, 出点 - 最短片段] */
export function clampIn(clip: Clip, inMs: number): number {
  return clamp(Math.round(inMs), 0, Math.max(0, clip.outMs - MIN_CLIP_MS));
}

/** 出点约束：[入点 + 最短片段, 源时长] */
export function clampOut(clip: Clip, outMs: number): number {
  return clamp(Math.round(outMs), clip.inMs + MIN_CLIP_MS, Math.max(clip.inMs + MIN_CLIP_MS, clip.sourceDurationMs));
}

/** 裁剪区入点约束：[0, 出点 - 最短片段] */
export function clampTrimIn(range: { inMs: number; outMs: number }, value: number): number {
  return clamp(Math.round(value), 0, Math.max(0, range.outMs - MIN_CLIP_MS));
}

/** 裁剪区出点约束：[入点 + 最短片段, 源时长] */
export function clampTrimOut(
  range: { inMs: number; outMs: number },
  sourceDurationMs: number,
  value: number,
): number {
  return clamp(Math.round(value), range.inMs + MIN_CLIP_MS, Math.max(range.inMs + MIN_CLIP_MS, sourceDurationMs));
}

/**
 * 按当前播放位置设置裁剪选区的入点或出点（入/出成对选择）：
 * - 设为入点：新位置越过当前出点时，出点重置为源时长最后一帧，再设置入点；
 * - 设为出点：新位置落在当前入点之前时，入点重置为源开头第一帧，再设置出点。
 */
export function setTrimPoint(
  range: { inMs: number; outMs: number },
  sourceDurationMs: number,
  posMs: number,
  kind: "in" | "out",
): { inMs: number; outMs: number } {
  const pos = clamp(Math.round(posMs), 0, sourceDurationMs);
  if (kind === "in") {
    if (pos > range.outMs - MIN_CLIP_MS) {
      return {
        inMs: clampTrimIn({ inMs: 0, outMs: sourceDurationMs }, pos),
        outMs: sourceDurationMs,
      };
    }
    return { inMs: clampTrimIn(range, pos), outMs: range.outMs };
  }
  if (pos < range.inMs + MIN_CLIP_MS) {
    return {
      inMs: 0,
      outMs: clampTrimOut({ inMs: 0, outMs: sourceDurationMs }, sourceDurationMs, pos),
    };
  }
  return { inMs: range.inMs, outMs: clampTrimOut(range, sourceDurationMs, pos) };
}

/** 在指定位置插入片段；越界索引收敛到列表两端 */
export function insertClipAt(clips: Clip[], clip: Clip, index: number): Clip[] {
  const i = clamp(index, 0, clips.length);
  return [...clips.slice(0, i), clip, ...clips.slice(i)];
}

/**
 * 移动片段到「插入位置」。
 * insertIndex 语义为在原始列表中插入到第几个元素之前（0..len），
 * 与拖拽指示线的位置一致，内部自动修正移除原元素后的偏移。
 */
export function moveClipTo(clips: Clip[], id: string, insertIndex: number): Clip[] {
  const from = clips.findIndex((c) => c.id === id);
  if (from < 0) return clips;
  const target = clamp(insertIndex, 0, clips.length);
  if (target === from || target === from + 1) return clips;
  const moved = clips[from];
  const rest = clips.filter((_, i) => i !== from);
  const to = target > from ? target - 1 : target;
  return [...rest.slice(0, to), moved, ...rest.slice(to)];
}

/** 把 globalMs 映射为（片段索引, 片段内偏移）；超出末尾返回最后一个片段的末尾，空列表返回 null */
export function locateGlobalTime(
  clips: Clip[],
  globalMs: number,
): { index: number; offsetMs: number } | null {
  if (clips.length === 0) return null;
  let remain = Math.max(0, globalMs);
  for (let i = 0; i < clips.length; i++) {
    const dur = clipDurationMs(clips[i]);
    if (remain < dur || i === clips.length - 1) {
      return { index: i, offsetMs: Math.min(remain, dur) };
    }
    remain -= dur;
  }
  return null;
}

/** 片段内偏移映射回全局时间 */
export function clipTimeToGlobal(clips: Clip[], clipId: string, offsetMs: number): number {
  let acc = 0;
  for (const clip of clips) {
    const dur = clipDurationMs(clip);
    if (clip.id === clipId) {
      return acc + clamp(offsetMs, 0, dur);
    }
    acc += dur;
  }
  return acc;
}
