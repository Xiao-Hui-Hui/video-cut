import type { AutosavePayload } from "../types";

type Props = {
  payload: AutosavePayload;
  onRestore: () => void;
  onDiscard: () => void;
};

function formatSavedAt(ms: number): string {
  if (!ms) return "未知时间";
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getMonth() + 1}月${d.getDate()}日 ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export default function RecoveryModal({ payload, onRestore, onDiscard }: Props) {
  const p = payload.project;
  return (
    <div className="modal-mask">
      <div className="modal">
        <div className="modal-title">发现未保存的工程</div>
        <div className="modal-msg">
          检测到上次自动保存的工程「{p.name || "未命名工程"}」：共 {p.clips.length} 个片段，保存于{" "}
          {formatSavedAt(payload.savedAtMs)}。是否恢复？
        </div>
        <div className="modal-actions">
          <button onClick={onDiscard}>丢弃</button>
          <button className="primary" onClick={onRestore}>
            恢复工程
          </button>
        </div>
      </div>
    </div>
  );
}
