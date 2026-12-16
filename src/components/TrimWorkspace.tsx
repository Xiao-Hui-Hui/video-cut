import { useRef } from "react";
import type { PointerEvent as ReactPointerEvent } from "react";
import type { CutPiece, LibraryItem } from "../types";
import { clamp, clampTrimIn, clampTrimOut } from "../lib/timeline";
import { formatPrecise } from "../lib/timecode";

export interface TrimRange {
  inMs: number;
  outMs: number;
}

type Props = {
  source: LibraryItem;
  range: TrimRange;
  /** 同一素材已保存的剪切片段，用于在源条上标出已剪区域 */
  savedPieces: CutPiece[];
  playheadMs: number;
  onRangeChange: (range: TrimRange) => void;
  onSeek: (ms: number) => void;
  onSetIn: () => void;
  onSetOut: () => void;
  onSave: () => void;
  onCancel: () => void;
};

/**
 * 素材裁剪区：显示原始素材全时长条。
 * 当前选区高亮、未选中部分置灰；已保存的剪切片段以绿色描边标记；
 * 调整只是草稿，点击「保存这次剪切」才形成剪切好的素材（进入左下素材区）。
 */
export default function TrimWorkspace({
  source,
  range,
  savedPieces,
  playheadMs,
  onRangeChange,
  onSeek,
  onSetIn,
  onSetOut,
  onSave,
  onCancel,
}: Props) {
  const barRef = useRef<HTMLDivElement>(null);
  const durationMs = Math.max(1, source.durationMs);
  const pct = (ms: number) => `${clamp((ms / durationMs) * 100, 0, 100)}%`;

  const onBarPointerDown = (e: ReactPointerEvent) => {
    if ((e.target as HTMLElement).closest(".trim-handle")) return;
    const bar = barRef.current;
    if (!bar) return;
    e.preventDefault();
    const rect = bar.getBoundingClientRect();
    const toMs = (clientX: number) => clamp(((clientX - rect.left) / rect.width) * durationMs, 0, durationMs);
    onSeek(Math.round(toMs(e.clientX)));
    const onMove = (ev: PointerEvent) => onSeek(Math.round(toMs(ev.clientX)));
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  };

  const onHandleDown = (e: ReactPointerEvent, edge: "in" | "out") => {
    e.preventDefault();
    e.stopPropagation();
    const bar = barRef.current;
    if (!bar) return;
    const rect = bar.getBoundingClientRect();
    const msPerPx = durationMs / Math.max(1, rect.width);
    // 指针位移始终相对按下点计算，另一端保持最近一次的值
    const anchorX = e.clientX;
    const anchorIn = range.inMs;
    const anchorOut = range.outMs;
    let latestIn = anchorIn;
    let latestOut = anchorOut;

    const move = (ev: PointerEvent) => {
      const delta = (ev.clientX - anchorX) * msPerPx;
      if (edge === "in") {
        const inMs = clampTrimIn({ inMs: anchorIn, outMs: latestOut }, anchorIn + delta);
        if (inMs !== latestIn) {
          latestIn = inMs;
          onRangeChange({ inMs, outMs: latestOut });
        }
      } else {
        const outMs = clampTrimOut({ inMs: latestIn, outMs: anchorOut }, durationMs, anchorOut + delta);
        if (outMs !== latestOut) {
          latestOut = outMs;
          onRangeChange({ inMs: latestIn, outMs });
        }
      }
    };
    const onUp = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  };

  return (
    <section className="trim-workspace">
      <div className="trim-head">
        <span className="trim-title" title={source.fileName}>
          正在裁剪：{source.fileName}
        </span>
        <span className="muted trim-duration">源时长 {formatPrecise(durationMs)}</span>
        <span className="trim-head-spacer" />
        <button className="primary" onClick={onSave} title="保存后进入左下「已剪片段」">
          保存这次剪切
        </button>
        <button onClick={onCancel} title="取消裁剪，回到时间轴（Esc）">
          取消
        </button>
      </div>

      <div className="trim-bar" ref={barRef} onPointerDown={onBarPointerDown}>
        {savedPieces.map((p) => (
          <div
            key={p.id}
            className="trim-saved"
            style={{
              left: pct(p.inMs),
              width: pct(p.outMs - p.inMs),
            }}
            title={`已剪：${formatPrecise(p.inMs)} → ${formatPrecise(p.outMs)}`}
          />
        ))}
        <div className="trim-dim left" style={{ width: pct(range.inMs) }} />
        <div
          className="trim-dim right"
          style={{ left: pct(range.outMs), right: 0 }}
        />
        <div
          className="trim-selection"
          style={{ left: pct(range.inMs), width: pct(range.outMs - range.inMs) }}
        >
          <span className="trim-label">
            {formatPrecise(range.inMs)} → {formatPrecise(range.outMs)}
          </span>
        </div>
        <div
          className="trim-handle left"
          style={{ left: pct(range.inMs) }}
          title="拖动调整入点"
          onPointerDown={(e) => onHandleDown(e, "in")}
        />
        <div
          className="trim-handle right"
          style={{ left: pct(range.outMs) }}
          title="拖动调整出点"
          onPointerDown={(e) => onHandleDown(e, "out")}
        />
        <div className="trim-playhead" style={{ left: pct(playheadMs) }} />
      </div>

      <div className="trim-meta">
        <span>
          入点 <b>{formatPrecise(range.inMs)}</b>
        </span>
        <span>
          出点 <b>{formatPrecise(range.outMs)}</b>
        </span>
        <span>
          选中时长 <b>{formatPrecise(range.outMs - range.inMs)}</b>
        </span>
        <span>
          播放位置 <b>{formatPrecise(playheadMs)}</b>
        </span>
        <span className="insp-spacer" />
        <button className="insp-point-btn" onClick={onSetIn} title="把当前播放位置设为入点（快捷键 I）">
          设为入点
        </button>
        <button className="insp-point-btn" onClick={onSetOut} title="把当前播放位置设为出点（快捷键 O）">
          设为出点
        </button>
      </div>
    </section>
  );
}
