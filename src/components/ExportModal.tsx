import type { Clip } from "../types";
import {
  CRF_OPTIONS,
  FPS_OPTIONS,
  RESOLUTION_OPTIONS,
  estimateSizeMb,
  type ExportUiConfig,
} from "../lib/export";
import { totalDurationMs } from "../lib/timeline";
import { formatClock } from "../lib/timecode";

type Props = {
  clips: Clip[];
  cfg: ExportUiConfig;
  fastCheck: { ok: boolean; reason: string | null };
  exporting: boolean;
  onChange: (patch: Partial<ExportUiConfig>) => void;
  onChooseOutput: () => void;
  onExport: () => void;
  onClose: () => void;
};

function formatSize(mb: number): string {
  return mb >= 1024 ? `${(mb / 1024).toFixed(1)} GB` : `${mb.toFixed(1)} MB`;
}

/** 导出设置弹窗：点击顶栏「导出 MP4」后弹出，配置完点击「开始导出」 */
export default function ExportModal({
  clips,
  cfg,
  fastCheck,
  exporting,
  onChange,
  onChooseOutput,
  onExport,
  onClose,
}: Props) {
  const totalMs = totalDurationMs(clips);
  const sizeMb = estimateSizeMb(clips, cfg);
  const sizeText =
    sizeMb !== null
      ? `预估体积 约 ${formatSize(sizeMb)}`
      : cfg.fastMode
        ? "体积以源文件为准"
        : "预估体积 —";
  const paramLocked = cfg.fastMode || exporting;

  return (
    <div className="modal-mask">
      <div className="modal export-modal">
        <div className="modal-title">导出 MP4</div>

        <div className="export-form">
          <label>
            <span>分辨率</span>
            <select
              value={cfg.resolution}
              disabled={paramLocked}
              onChange={(e) => onChange({ resolution: e.target.value })}
            >
              {RESOLUTION_OPTIONS.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
          </label>

          {cfg.resolution === "custom" && !paramLocked && (
            <div className="custom-res">
              <input
                type="number"
                min={2}
                max={7680}
                step={2}
                value={cfg.customWidth}
                onChange={(e) => onChange({ customWidth: Number(e.target.value) || 2 })}
                title="宽（像素）"
              />
              <span>×</span>
              <input
                type="number"
                min={2}
                max={4320}
                step={2}
                value={cfg.customHeight}
                onChange={(e) => onChange({ customHeight: Number(e.target.value) || 2 })}
                title="高（像素）"
              />
            </div>
          )}

          <label>
            <span>帧率</span>
            <select
              value={cfg.fps}
              disabled={paramLocked}
              onChange={(e) => onChange({ fps: Number(e.target.value) })}
            >
              {FPS_OPTIONS.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
          </label>

          <label>
            <span>质量</span>
            <select
              value={cfg.crf}
              disabled={paramLocked}
              onChange={(e) => onChange({ crf: Number(e.target.value) })}
            >
              {CRF_OPTIONS.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
          </label>

          <label
            className="check-row"
            title={fastCheck.ok ? "不重编码直接流复制，速度快但切点不精确" : (fastCheck.reason ?? "")}
          >
            <input
              type="checkbox"
              checked={cfg.fastMode}
              disabled={!fastCheck.ok || exporting}
              onChange={(e) => onChange({ fastMode: e.target.checked })}
            />
            <span>快速模式（不重编码）</span>
          </label>

          {cfg.fastMode ? (
            <div className="export-warn">切点不精确，误差最大约 2 秒；分辨率 / 帧率以源为准</div>
          ) : !fastCheck.ok && clips.length > 0 ? (
            <div className="export-warn">快速模式不可用：{fastCheck.reason}</div>
          ) : null}

          <label>
            <span>输出路径</span>
            <div className="output-row">
              <input
                className="output-path"
                readOnly
                value={cfg.outputPath}
                placeholder="点击选择保存位置"
                title={cfg.outputPath || "点击选择保存位置"}
                onClick={onChooseOutput}
              />
              <button onClick={onChooseOutput} disabled={exporting}>
                选择
              </button>
            </div>
          </label>

          <div className="export-meta">
            <span>总时长 {formatClock(totalMs)}</span>
            <span>{sizeText}</span>
          </div>
        </div>

        <div className="modal-actions">
          <button onClick={onClose} disabled={exporting}>
            取消
          </button>
          <button
            className="primary"
            onClick={onExport}
            disabled={clips.length === 0 || exporting}
          >
            {exporting ? "导出中…" : "开始导出"}
          </button>
        </div>
      </div>
    </div>
  );
}
