import type { Clip } from "../types";
import { formatPrecise } from "../lib/timecode";

type Props = {
  clip: Clip | null;
};

/** 时间轴选中片段信息（只读；复制/删除/播放等在右键菜单，排序直接拖动片段） */
export default function ClipInspector({ clip }: Props) {
  if (!clip) {
    return (
      <div className="clip-inspector">
        <span className="muted">未选中片段</span>
      </div>
    );
  }

  return (
    <div className="clip-inspector">
      <span className="insp-name" title={clip.sourcePath}>
        {clip.fileName}
      </span>
      <span className="insp-range">
        源区间 {formatPrecise(clip.inMs)} → {formatPrecise(clip.outMs)}
      </span>
      <span className="insp-dur">时长 {formatPrecise(clip.outMs - clip.inMs)}</span>
    </div>
  );
}
