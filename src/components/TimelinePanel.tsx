import { useCallback, useEffect, useRef, useState } from "react";
import type { Dispatch, MouseEvent as ReactMouseEvent, PointerEvent as ReactPointerEvent } from "react";
import type { Clip } from "../types";
import type { ProjectAction } from "../state/project";
import { clamp, clipDurationMs, clipStartMs, totalDurationMs } from "../lib/timeline";
import { formatClock } from "../lib/timecode";
import ClipInspector from "./ClipInspector";
import ContextMenu, { type ContextMenuItem } from "./ContextMenu";

type Props = {
  clips: Clip[];
  selectedId: string | null;
  dispatch: Dispatch<ProjectAction>;
  /** 全局播放头位置（毫秒） */
  playheadMs: number;
  /** 拖动播放头 / 点击空白定位，定位后保持暂停 */
  onSeek: (ms: number) => void;
  /** 双击片段：从该片段开头播放 */
  onPlayClip: (index: number) => void;
  /** 删除片段（由外层统一提示可撤销） */
  onDeleteClip: (id: string) => void;
  /** 正在裁剪素材时时间轴置灰不可操作 */
  trimActive: boolean;
  onReveal: (path: string) => void;
};

const TRACK_PADDING = 12;
const MIN_CLIP_WIDTH = 24;
const DRAG_THRESHOLD_PX = 4;

interface ClipMenuState {
  x: number;
  y: number;
  id: string;
}

export default function TimelinePanel({
  clips,
  selectedId,
  dispatch,
  playheadMs,
  onSeek,
  onPlayClip,
  onDeleteClip,
  trimActive,
  onReveal,
}: Props) {
  const trackRef = useRef<HTMLDivElement>(null);
  const clipsRef = useRef<HTMLDivElement>(null);
  const [trackWidth, setTrackWidth] = useState(0);
  const [drop, setDrop] = useState<{ index: number; x: number } | null>(null);
  const [dragId, setDragId] = useState<string | null>(null);
  const [menu, setMenu] = useState<ClipMenuState | null>(null);
  /** 拖动排序结束后抑制紧随其后的 click，避免误触"选中并定位" */
  const suppressClickRef = useRef(false);

  useEffect(() => {
    const el = trackRef.current;
    if (!el) return;
    const update = () => setTrackWidth(Math.max(0, el.clientWidth - TRACK_PADDING * 2));
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const totalMs = totalDurationMs(clips);
  const scale = totalMs > 0 ? trackWidth / totalMs : 0;
  const selectedClip = clips.find((c) => c.id === selectedId) ?? null;

  const closeMenu = useCallback(() => setMenu(null), []);

  /** 根据鼠标 X 计算插入位置与指示线坐标 */
  const computeDrop = useCallback((clientX: number): { index: number; x: number } => {
    const track = trackRef.current;
    if (!track) return { index: 0, x: TRACK_PADDING };
    const els = Array.from(track.querySelectorAll<HTMLElement>("[data-clip-id]"));
    let index = els.length;
    for (let i = 0; i < els.length; i++) {
      const rect = els[i].getBoundingClientRect();
      if (clientX < rect.left + rect.width / 2) {
        index = i;
        break;
      }
    }
    let x = TRACK_PADDING;
    if (index > 0) {
      const prev = els[index - 1];
      x = prev.offsetLeft + prev.offsetWidth;
    }
    return { index, x };
  }, []);

  /** 按视口 X 坐标换算全局毫秒（基于当前片段容器与缩放） */
  const xToMs = useCallback(
    (clientX: number, pxPerMs: number): number => {
      const container = clipsRef.current;
      if (!container || pxPerMs <= 0) return 0;
      const rect = container.getBoundingClientRect();
      return clamp((clientX - rect.left - TRACK_PADDING) / pxPerMs, 0, totalMs);
    },
    [totalMs],
  );

  /** 时间轴片段：按住拖动超过阈值进入排序拖拽，松手按落点插入 */
  const onClipPointerDown = (e: ReactPointerEvent, clip: Clip) => {
    if (e.button !== 0 || trimActive) return;
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      /* 忽略捕获失败，仍依赖 window 监听 */
    }
    const startX = e.clientX;
    const startY = e.clientY;
    let moved = false;

    const onMove = (ev: PointerEvent) => {
      if (!moved && Math.hypot(ev.clientX - startX, ev.clientY - startY) > DRAG_THRESHOLD_PX) {
        moved = true;
        suppressClickRef.current = true;
        setDragId(clip.id);
        setMenu(null);
      }
      if (moved) {
        const pos = computeDrop(ev.clientX);
        setDrop((prev) => (prev && prev.index === pos.index && prev.x === pos.x ? prev : pos));
      }
    };

    const cleanup = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
    };

    const onUp = (ev: PointerEvent) => {
      cleanup();
      if (!moved) return;
      const pos = computeDrop(ev.clientX);
      setDragId(null);
      setDrop(null);
      dispatch({ type: "clip/move", id: clip.id, insertIndex: pos.index });
      window.setTimeout(() => {
        suppressClickRef.current = false;
      }, 0);
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  };

  const handlePlayheadDown = (e: ReactPointerEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setMenu(null);
    if (totalMs <= 0 || scale <= 0) return;
    const pxPerMs = scale;
    onSeek(xToMs(e.clientX, pxPerMs));
    const onMove = (ev: PointerEvent) => {
      onSeek(xToMs(ev.clientX, pxPerMs));
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  };

  const handleBlankClick = (e: ReactMouseEvent) => {
    if (e.target !== clipsRef.current) return;
    setMenu(null);
    dispatch({ type: "clip/select", id: null });
    if (totalMs > 0 && scale > 0) {
      onSeek(xToMs(e.clientX, scale));
    }
  };

  const playheadX = totalMs > 0 ? TRACK_PADDING + playheadMs * scale : 0;

  const clipMenuItems = (state: ClipMenuState): ContextMenuItem[] => {
    const index = clips.findIndex((c) => c.id === state.id);
    const target = index >= 0 ? clips[index] : null;
    return [
      {
        label: "从该片段开头播放",
        disabled: index < 0,
        onClick: () => onPlayClip(index),
      },
      { label: "复制片段", onClick: () => dispatch({ type: "clip/duplicate", id: state.id }) },
      {
        label: "在资源管理器中显示",
        disabled: !target,
        onClick: () => {
          if (target) onReveal(target.sourcePath);
        },
      },
      {
        label: "删除片段",
        danger: true,
        separatorBefore: true,
        onClick: () => onDeleteClip(state.id),
      },
    ];
  };

  return (
    <footer className="timeline-panel">
      <div className="timeline-head">
        <span>
          时间轴 <span className="muted">总时长 {formatClock(totalMs)}</span>
        </span>
      </div>

      {trimActive ? (
        <div className="clip-inspector">
          <span className="muted">裁剪中</span>
        </div>
      ) : (
        <ClipInspector clip={selectedClip} />
      )}

      <div
        className={`timeline-track${trimActive ? " inactive" : ""}`}
        ref={trackRef}
      >
        <div className="timeline-clips" ref={clipsRef} onClick={handleBlankClick}>
          {clips.map((clip, index) => {
            const dur = clipDurationMs(clip);
            const selected = clip.id === selectedId;
            const width = Math.max(MIN_CLIP_WIDTH, Math.round(dur * scale));
            return (
              <div
                key={clip.id}
                data-clip-id={clip.id}
                className={`clip-block${selected ? " selected" : ""}${dragId === clip.id ? " dragging" : ""}`}
                style={{ width }}
                onPointerDown={(e) => onClipPointerDown(e, clip)}
                onDragStart={(e) => e.preventDefault()}
                onClick={() => {
                  if (suppressClickRef.current) return;
                  dispatch({ type: "clip/select", id: clip.id });
                  onSeek(clipStartMs(clips, index));
                }}
                onDoubleClick={() => onPlayClip(index)}
                onContextMenu={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  dispatch({ type: "clip/select", id: clip.id });
                  setMenu({ x: e.clientX, y: e.clientY, id: clip.id });
                }}
                title={`${clip.fileName}\n${formatClock(clip.inMs)} → ${formatClock(clip.outMs)}（${formatClock(dur)}）\n拖动排序 · 右键更多操作`}
              >
                <div className="clip-info">
                  <span className="clip-name">{clip.fileName}</span>
                  <span className="clip-dur">{formatClock(dur)}</span>
                </div>
              </div>
            );
          })}
          {clips.length === 0 && (
            <div className="empty-tip timeline-empty">点击或拖入左侧已剪片段</div>
          )}
          {clips.length > 0 && !trimActive && (
            <div className="playhead" style={{ left: playheadX }} onPointerDown={handlePlayheadDown}>
              <div className="playhead-knob" />
            </div>
          )}
          {drop && <div className="drop-indicator" style={{ left: drop.x }} />}
        </div>
      </div>

      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          items={clipMenuItems(menu)}
          onClose={closeMenu}
        />
      )}
    </footer>
  );
}
