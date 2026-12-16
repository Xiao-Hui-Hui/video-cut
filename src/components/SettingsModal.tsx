import type { Settings } from "../types";
import { CRF_OPTIONS } from "../lib/export";

type Props = {
  settings: Settings;
  onClose: () => void;
  onPatch: (patch: Partial<Settings>) => void;
  onClearCache: () => void;
  onOpenRecent: (path: string) => void;
};

export default function SettingsModal({
  settings,
  onClose,
  onPatch,
  onClearCache,
  onOpenRecent,
}: Props) {
  return (
    <div className="modal-mask">
      <div className="modal settings-modal">
        <div className="modal-title">设置</div>

        <label className="settings-row">
          <span>新工程默认导出质量</span>
          <select value={settings.crf} onChange={(e) => onPatch({ crf: Number(e.target.value) })}>
            {CRF_OPTIONS.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        </label>

        <div className="settings-block">
          <div className="settings-label">
            <span>最近打开的工程</span>
            {settings.recentProjects.length > 0 && (
              <button className="link-btn" onClick={() => onPatch({ recentProjects: [] })}>
                清空
              </button>
            )}
          </div>
          {settings.recentProjects.length === 0 ? (
            <div className="settings-empty">暂无记录</div>
          ) : (
            <div className="recent-list">
              {settings.recentProjects.map((p) => (
                <div className="recent-item" key={p}>
                  <span className="recent-path" title={p}>
                    {p}
                  </span>
                  <button onClick={() => onOpenRecent(p)}>打开</button>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="settings-block">
          <div className="settings-label">缓存</div>
          <div className="settings-cache-row">
            <span className="muted">缩略图与预览代理缓存在 data/ 下，清空后按需重新生成</span>
            <button onClick={onClearCache}>清空缓存</button>
          </div>
        </div>

        <div className="settings-note muted">
          数据目录 data/：settings.json 设置、autosave.vcat 自动保存、thumbs/ 缩略图、proxy/ 预览缓存；
          整个程序目录可直接拷贝迁移
        </div>

        <div className="modal-actions">
          <button className="primary" onClick={onClose}>
            关闭
          </button>
        </div>
      </div>
    </div>
  );
}
