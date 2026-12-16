type Props = {
  importing: boolean;
  canUndo: boolean;
  canRedo: boolean;
  canSave: boolean;
  canExport: boolean;
  exporting: boolean;
  projectName: string;
  dirty: boolean;
  onImport: () => void;
  onNew: () => void;
  onOpen: () => void;
  onSave: () => void;
  onUndo: () => void;
  onRedo: () => void;
  onSettings: () => void;
  onExport: () => void;
};

export default function TopBar({
  importing,
  canUndo,
  canRedo,
  canSave,
  canExport,
  exporting,
  projectName,
  dirty,
  onImport,
  onNew,
  onOpen,
  onSave,
  onUndo,
  onRedo,
  onSettings,
  onExport,
}: Props) {
  return (
    <header className="topbar">
      <div className="brand">VideoCut</div>
      <span className="project-chip" title={dirty ? "有未保存的修改" : "已保存"}>
        {projectName}
        {dirty ? " *" : ""}
      </span>
      <div className="topbar-group">
        <button className="primary" onClick={onImport} disabled={importing}>
          {importing ? "导入中…" : "导入素材"}
        </button>
        <button onClick={onNew} title="新建工程">
          新建
        </button>
        <button onClick={onOpen} title="打开工程（.vcat）">
          打开
        </button>
        <button onClick={onSave} disabled={!canSave} title="保存工程 Ctrl+S">
          保存
        </button>
      </div>
      <div className="topbar-group">
        <button onClick={onUndo} disabled={!canUndo} title="撤销 Ctrl+Z">
          撤销
        </button>
        <button onClick={onRedo} disabled={!canRedo} title="重做 Ctrl+Shift+Z">
          重做
        </button>
      </div>
      <div className="topbar-spacer" />
      <button onClick={onSettings} title="设置与缓存">
        设置
      </button>
      <button className="primary" onClick={onExport} disabled={!canExport || exporting}>
        {exporting ? "导出中…" : "导出 MP4"}
      </button>
    </header>
  );
}
