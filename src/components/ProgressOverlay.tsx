import type { ExportProgressEvent } from "../types";
import { formatClock } from "../lib/timecode";

export type ExportUiState =
  | { phase: "idle" }
  | { phase: "running"; jobId: string; progress: ExportProgressEvent | null }
  | { phase: "done"; outputPath: string; elapsedSec: number }
  | { phase: "error"; message: string; cancelled: boolean; log: string | null };

type Props = {
  state: ExportUiState;
  onCancel: () => void;
  onClose: () => void;
  onReveal: (path: string) => void;
};

function etaText(sec: number): string {
  if (!sec || sec <= 0) return "";
  if (sec < 60) return `剩余约 ${Math.ceil(sec)} 秒`;
  const m = Math.floor(sec / 60);
  const s = Math.round(sec % 60);
  return `剩余约 ${m} 分 ${s} 秒`;
}

export default function ProgressOverlay({ state, onCancel, onClose, onReveal }: Props) {
  if (state.phase === "idle") return null;

  if (state.phase === "running") {
    const p = state.progress;
    const percent = Math.min(100, Math.max(0, p?.percent ?? 0));
    return (
      <div className="modal-mask">
        <div className="modal">
          <div className="modal-title">正在导出</div>
          <div className="modal-msg">{p?.message ?? "准备中…"}</div>
          <div className="progress-bar">
            <div className="progress-fill" style={{ width: `${percent}%` }} />
          </div>
          <div className="progress-meta">
            <span>{percent.toFixed(1)}%</span>
            <span>
              {formatClock(p?.processedMs ?? 0)} / {formatClock(p?.totalMs ?? 0)}
            </span>
            <span>{p ? etaText(p.etaSec) : ""}</span>
          </div>
          <div className="modal-actions">
            <button onClick={onCancel}>取消导出</button>
          </div>
        </div>
      </div>
    );
  }

  if (state.phase === "done") {
    return (
      <div className="modal-mask">
        <div className="modal">
          <div className="modal-title ok">导出完成</div>
          <div className="modal-path">{state.outputPath}</div>
          <div className="modal-msg">耗时 {state.elapsedSec.toFixed(1)} 秒</div>
          <div className="modal-actions">
            <button className="primary" onClick={() => onReveal(state.outputPath)}>
              打开所在文件夹
            </button>
            <button onClick={onClose}>关闭</button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="modal-mask">
      <div className="modal">
        <div className="modal-title error">{state.cancelled ? "已取消导出" : "导出失败"}</div>
        <div className="modal-msg selectable">{state.message}</div>
        {state.log && (
          <details className="modal-log">
            <summary>查看 ffmpeg 日志</summary>
            <pre>{state.log}</pre>
          </details>
        )}
        <div className="modal-actions">
          <button onClick={onClose}>关闭</button>
        </div>
      </div>
    </div>
  );
}
