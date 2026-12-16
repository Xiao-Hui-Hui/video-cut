import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { confirm, open, save } from "@tauri-apps/plugin-dialog";
import TopBar from "./components/TopBar";
import MediaList from "./components/MediaList";
import PreviewStage, { type PreviewOverlay } from "./components/PreviewStage";
import ExportModal from "./components/ExportModal";
import TimelinePanel from "./components/TimelinePanel";
import ProgressOverlay, { type ExportUiState } from "./components/ProgressOverlay";
import SettingsModal from "./components/SettingsModal";
import RecoveryModal from "./components/RecoveryModal";
import TrimWorkspace, { type TrimRange } from "./components/TrimWorkspace";
import type {
  AutosavePayload,
  Clip,
  CutPiece,
  ExportDoneEvent,
  ExportErrorEvent,
  ExportProgressEvent,
  LibraryItem,
  MediaInfo,
  PreviewMode,
  Settings,
  SourceMeta,
  VcatProject,
} from "./types";
import { initialProjectState, projectReducer } from "./state/project";
import { MIN_CLIP_MS, setTrimPoint, totalDurationMs } from "./lib/timeline";
import { formatPrecise } from "./lib/timecode";
import { useSequencePlayer } from "./hooks/useSequencePlayer";
import { toSourceMeta } from "./lib/meta";
import {
  checkFastMode,
  DEFAULT_EXPORT_CONFIG,
  defaultOutputName,
  presetForCrf,
  resolveOutputSpec,
  type ExportUiConfig,
} from "./lib/export";
import { buildVcatProject, outputToUiConfig, projectSignature } from "./lib/project";
import "./App.css";

const VIDEO_EXTS = [
  "mp4", "mkv", "avi", "mov", "wmv", "flv", "webm", "m4v", "ts", "m2ts", "mpg", "mpeg", "rmvb", "rm", "3gp", "vob", "ogv",
];

const DEFAULT_SETTINGS: Settings = {
  lastOutputDir: "",
  recentProjects: [],
  exportPreset: "fast",
  crf: 23,
};

const FALLBACK_META: SourceMeta = {
  previewMode: "proxy",
  vCodec: "",
  aCodec: "",
  profile: "",
  level: 0,
  width: 0,
  height: 0,
  fps: 0,
  hasAudio: false,
  audioSampleRate: 0,
  audioChannels: 0,
};

/** 与 Rust 侧 norm_key 对齐：统一分隔符、剥离 \\?\ 前缀、小写化 */
function normKey(raw: string): string {
  return raw.replace(/\//g, "\\").replace(/^\\\\\?\\/, "").toLowerCase();
}

function pathStem(path: string): string {
  const base = path.split(/[\\/]/).pop() ?? path;
  return base.replace(/\.[^.]+$/, "");
}

type SourceState =
  | { status: "ready"; url: string }
  | { status: "remuxing" }
  | { status: "proxy-needed" }
  | { status: "proxy-building"; percent: number }
  | { status: "failed"; message: string };

function App() {
  const [items, setItems] = useState<LibraryItem[]>([]);
  const [importing, setImporting] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [toast, setToast] = useState("");
  /** 时间轴用到的非直出源的前置状态：转封装 / 代理 */
  const [sources, setSources] = useState<Record<string, SourceState>>({});
  const [exportCfg, setExportCfg] = useState<ExportUiConfig>(DEFAULT_EXPORT_CONFIG);
  const [exportState, setExportState] = useState<ExportUiState>({ phase: "idle" });
  const [cacheEpoch, setCacheEpoch] = useState(0);
  /** 剪切好的素材（左下素材区） */
  const [cutPieces, setCutPieces] = useState<CutPiece[]>([]);
  /** 正在裁剪的原始素材与草稿选区 */
  const [trimTarget, setTrimTarget] = useState<LibraryItem | null>(null);
  const [trimRange, setTrimRange] = useState<TrimRange>({ inMs: 0, outMs: 0 });

  /** 工程状态 */
  const [projectName, setProjectName] = useState("未命名工程");
  const [projectPath, setProjectPath] = useState<string | null>(null);
  const [savedSig, setSavedSig] = useState(() => projectSignature([], DEFAULT_EXPORT_CONFIG));
  const [settings, setSettings] = useState<Settings>(DEFAULT_SETTINGS);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [recovery, setRecovery] = useState<AutosavePayload | null>(null);

  const [project, dispatch] = useReducer(projectReducer, initialProjectState);
  const clipboardRef = useRef<Omit<Clip, "id"> | null>(null);

  const itemsRef = useRef<LibraryItem[]>([]);
  const sourcesRef = useRef(sources);
  const exportStateRef = useRef(exportState);
  const projectRef = useRef(project);
  const exportCfgRef = useRef(exportCfg);
  const settingsRef = useRef(settings);
  const projectNameRef = useRef(projectName);
  const projectPathRef = useRef(projectPath);
  const projectCreatedRef = useRef(Date.now());
  const savedSigRef = useRef(savedSig);
  const cutPiecesRef = useRef<CutPiece[]>([]);
  const trimTargetRef = useRef<LibraryItem | null>(null);
  const trimRangeRef = useRef<TrimRange>({ inMs: 0, outMs: 0 });
  const pieceSeq = useRef(0);
  const importingRef = useRef(false);
  const preparingRef = useRef<Set<string>>(new Set());
  const idSeq = useRef(0);

  useEffect(() => {
    itemsRef.current = items;
  }, [items]);

  useEffect(() => {
    sourcesRef.current = sources;
  }, [sources]);

  useEffect(() => {
    exportStateRef.current = exportState;
  }, [exportState]);

  useEffect(() => {
    projectRef.current = project;
  }, [project]);

  useEffect(() => {
    exportCfgRef.current = exportCfg;
  }, [exportCfg]);

  useEffect(() => {
    savedSigRef.current = savedSig;
  }, [savedSig]);

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(""), 3500);
    return () => clearTimeout(timer);
  }, [toast]);

  /** 屏蔽 WebView 默认右键菜单（返回/刷新/另存为/打印等），只保留应用内自定义菜单与输入框粘贴菜单 */
  useEffect(() => {
    const onContextMenu = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA")) return;
      e.preventDefault();
    };
    window.addEventListener("contextmenu", onContextMenu);
    return () => window.removeEventListener("contextmenu", onContextMenu);
  }, []);

  /* ---------------------------------------------------------------- 设置 */

  const patchSettings = useCallback((patch: Partial<Settings>) => {
    const next = { ...settingsRef.current, ...patch };
    settingsRef.current = next;
    setSettings(next);
    void invoke("save_settings", { settings: next }).catch((e) => console.error("保存设置失败:", e));
  }, []);

  const touchRecent = useCallback(
    (path: string) => {
      const list = [
        path,
        ...settingsRef.current.recentProjects.filter((p) => normKey(p) !== normKey(path)),
      ].slice(0, 8);
      patchSettings({ recentProjects: list });
    },
    [patchSettings],
  );

  /** 启动时加载设置，并把默认导出质量应用到空白工程 */
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const s = await invoke<Settings>("get_settings");
        if (cancelled) return;
        const merged = { ...DEFAULT_SETTINGS, ...s };
        settingsRef.current = merged;
        setSettings(merged);
        const nextCfg: ExportUiConfig = {
          ...DEFAULT_EXPORT_CONFIG,
          crf: merged.crf || 23,
          preset: presetForCrf(merged.crf || 23),
        };
        setExportCfg(nextCfg);
        exportCfgRef.current = nextCfg;
        setSavedSig(projectSignature([], nextCfg, []));
      } catch (e) {
        console.error("读取设置失败:", e);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  /* ---------------------------------------------------------------- 导入 */

  /** 按 2 并发拉取缩略图，避免大批量导入时同时起太多 ffmpeg 进程 */
  const loadThumbs = useCallback(async (list: LibraryItem[]) => {
    const queue = list.filter((i) => !i.error);
    if (queue.length === 0) return;
    const worker = async () => {
      while (queue.length > 0) {
        const item = queue.shift();
        if (!item) break;
        try {
          const atMs = item.durationMs > 0 ? Math.min(1000, Math.floor(item.durationMs / 3)) : 0;
          const file = await invoke<string>("make_thumb", { path: item.path, atMs });
          const url = convertFileSrc(file);
          setItems((prev) => prev.map((x) => (x.id === item.id ? { ...x, thumb: url } : x)));
        } catch {
          setItems((prev) => prev.map((x) => (x.id === item.id ? { ...x, thumbFailed: true } : x)));
        }
      }
    };
    const workers = Math.min(2, queue.length);
    await Promise.all(Array.from({ length: workers }, () => worker()));
  }, []);

  const importPaths = useCallback(
    async (rawPaths: string[]) => {
      if (rawPaths.length === 0 || importingRef.current) return;
      importingRef.current = true;
      setImporting(true);
      try {
        const infos = await invoke<MediaInfo[]>("probe_media", { paths: rawPaths });
        const existing = new Set(itemsRef.current.map((i) => normKey(i.path)));
        const fresh: LibraryItem[] = [];
        for (const info of infos) {
          const key = normKey(info.path);
          if (existing.has(key)) continue;
          existing.add(key);
          fresh.push({ ...info, id: `m_${++idSeq.current}` });
        }
        const dupCount = infos.length - fresh.length;
        const failedCount = fresh.filter((f) => f.error).length;
        if (fresh.length > 0) {
          setItems((prev) => [...prev, ...fresh]);
          void loadThumbs(fresh);
        }

        const parts = [`导入 ${fresh.length} 个`];
        if (dupCount > 0) parts.push(`跳过重复 ${dupCount}`);
        if (failedCount > 0) parts.push(`解析失败 ${failedCount}`);
        if (infos.length === 0) parts[0] = "未找到视频文件";
        setToast(parts.join("，"));
      } catch (e) {
        setToast(`导入失败：${String(e)}`);
      } finally {
        importingRef.current = false;
        setImporting(false);
      }
    },
    [loadThumbs],
  );

  const handleImport = useCallback(async () => {
    try {
      const picked = await open({
        multiple: true,
        title: "选择视频素材",
        filters: [{ name: "视频文件", extensions: VIDEO_EXTS }],
      });
      if (!picked) return;
      const list = Array.isArray(picked) ? picked : [picked];
      await importPaths(list);
    } catch (e) {
      setToast(`打开文件选择框失败：${String(e)}`);
    }
  }, [importPaths]);

  const handleRemove = useCallback((id: string) => {
    setItems((prev) => prev.filter((x) => x.id !== id));
    itemsRef.current = itemsRef.current.filter((x) => x.id !== id);
    setToast("已移除素材，时间轴与已剪片段不受影响");
  }, []);

  /* ---------------------------------------------------------------- 时间轴 */

  const handleUndo = useCallback(() => dispatch({ type: "history/undo" }), []);
  const handleRedo = useCallback(() => dispatch({ type: "history/redo" }), []);

  /* ---------------------------------------------------------------- 预览源准备 */

  /** 预览用的片段列表：裁剪素材时预览该原始素材全长，否则预览时间轴 */
  const previewClips = useMemo<Clip[]>(() => {
    if (!trimTarget) return project.clips;
    return [
      {
        id: "__trim_source__",
        sourcePath: trimTarget.path,
        fileName: trimTarget.fileName,
        inMs: 0,
        outMs: trimTarget.durationMs,
        sourceDurationMs: trimTarget.durationMs,
        meta: toSourceMeta(trimTarget),
      },
    ];
  }, [trimTarget, project.clips]);

  const trimTargetPath = trimTarget?.path ?? null;

  const modeByPath = useMemo(() => {
    const map = new Map<string, PreviewMode>();
    for (const c of previewClips) map.set(c.sourcePath, c.meta.previewMode);
    return map;
  }, [previewClips]);

  const resolveUrl = useCallback(
    (path: string): string | null => {
      const src = sources[path];
      if (src?.status === "ready") return src.url;
      if (modeByPath.get(path) === "direct") return convertFileSrc(path);
      return null;
    },
    [sources, modeByPath],
  );

  const player = useSequencePlayer(previewClips, resolveUrl);
  const togglePlay = player.togglePlay;
  const pausePlayer = player.pause;

  /* ---------------------------------------------------------------- 素材裁剪 */

  const handleSelectSource = useCallback(
    (id: string) => {
      const item = itemsRef.current.find((x) => x.id === id);
      if (!item || item.error || item.durationMs <= 0) return;
      const range: TrimRange = { inMs: 0, outMs: item.durationMs };
      trimTargetRef.current = item;
      trimRangeRef.current = range;
      setTrimTarget(item);
      setTrimRange(range);
      player.seekTo(0, { play: false });
    },
    [player.seekTo],
  );

  const exitTrim = useCallback(() => {
    if (!trimTargetRef.current) return;
    trimTargetRef.current = null;
    setTrimTarget(null);
    player.seekTo(0, { play: false });
  }, [player.seekTo]);

  /** 进入/切换裁剪素材时播放头回到起点 */
  useEffect(() => {
    if (!trimTargetPath) return;
    player.seekTo(0, { play: false });
  }, [trimTargetPath, player.seekTo]);

  const handleTrimRangeChange = useCallback((range: TrimRange) => {
    trimRangeRef.current = range;
    setTrimRange(range);
  }, []);

  /** 把当前暂停帧设为裁剪选区的入点 / 出点（播放中先暂停；入出成对规则见 setTrimPoint） */
  const trimSetPoint = useCallback(
    (kind: "in" | "out") => {
      const target = trimTargetRef.current;
      if (!target) return;
      pausePlayer();
      const pos = Math.round(player.globalMsRef.current);
      const next = setTrimPoint(trimRangeRef.current, target.durationMs, pos, kind);
      trimRangeRef.current = next;
      setTrimRange(next);
    },
    [pausePlayer, player.globalMsRef],
  );

  /** 异步生成已剪片段入点首帧缩略图（失败保持「切」字占位） */
  const attachPieceThumb = useCallback((pieceId: string, path: string, atMs: number) => {
    void invoke<string>("make_thumb", { path, atMs })
      .then((file) => {
        const url = convertFileSrc(file);
        cutPiecesRef.current = cutPiecesRef.current.map((p) =>
          p.id === pieceId ? { ...p, thumb: url } : p,
        );
        setCutPieces(cutPiecesRef.current);
      })
      .catch(() => undefined);
  }, []);

  /** 保存这次剪切：生成已剪片段，进入左下已剪片段区并异步抽取首帧缩略图 */
  const saveCut = useCallback(() => {
    const target = trimTargetRef.current;
    const range = trimRangeRef.current;
    if (!target) return;
    if (range.outMs - range.inMs < MIN_CLIP_MS) {
      setToast("选中片段过短（至少 0.1 秒）");
      return;
    }
    const piece: CutPiece = {
      id: `p_${Date.now().toString(36)}_${++pieceSeq.current}`,
      sourcePath: target.path,
      fileName: target.fileName,
      inMs: range.inMs,
      outMs: range.outMs,
      sourceDurationMs: target.durationMs,
      meta: toSourceMeta(target),
    };
    const next = [...cutPiecesRef.current, piece];
    cutPiecesRef.current = next;
    setCutPieces(next);
    attachPieceThumb(piece.id, target.path, piece.inMs);
    // 保存后选区重置为整段，方便继续圈选下一段（先设入点时出点默认最后一帧）
    const reset: TrimRange = { inMs: 0, outMs: target.durationMs };
    trimRangeRef.current = reset;
    setTrimRange(reset);
    setToast(
      `已保存片段：${target.fileName}（${formatPrecise(range.inMs)} → ${formatPrecise(range.outMs)}），可继续选择下一段`,
    );
  }, [attachPieceThumb]);

  /** 把已剪片段加入时间轴末尾（允许重复加入） */
  const addPieceToEnd = useCallback((pieceId: string) => {
    const piece = cutPiecesRef.current.find((p) => p.id === pieceId);
    if (!piece) return;
    dispatch({
      type: "clip/insert",
      clip: {
        sourcePath: piece.sourcePath,
        fileName: piece.fileName,
        inMs: piece.inMs,
        outMs: piece.outMs,
        sourceDurationMs: piece.sourceDurationMs,
        meta: piece.meta,
        sourceMissing: piece.sourceMissing,
      },
    });
  }, []);

  const removePiece = useCallback(async (pieceId: string) => {
    const piece = cutPiecesRef.current.find((p) => p.id === pieceId);
    if (!piece) return;
    const ok = await confirm(`确定移除已剪片段「${piece.fileName}」？时间轴上的片段不受影响。`, {
      title: "移除已剪片段",
      kind: "warning",
      okLabel: "移除",
      cancelLabel: "取消",
    });
    if (!ok) return;
    const next = cutPiecesRef.current.filter((p) => p.id !== pieceId);
    cutPiecesRef.current = next;
    setCutPieces(next);
    setToast("已移除已剪片段");
  }, []);

  /** 删除时间轴片段（可撤销）：统一由此处给提示 */
  const deleteClip = useCallback((id: string) => {
    dispatch({ type: "clip/remove", id });
    setToast("已删除片段，Ctrl+Z 可撤销");
  }, []);

  const prepareRemux = useCallback(async (path: string) => {
    if (preparingRef.current.has(path)) return;
    preparingRef.current.add(path);
    setSources((prev) => ({ ...prev, [path]: { status: "remuxing" } }));
    try {
      const res = await invoke<{ kind: string; path: string }>("prepare_preview", { path });
      if (res.kind === "direct" || res.kind === "remuxed") {
        setSources((prev) => ({ ...prev, [path]: { status: "ready", url: convertFileSrc(res.path) } }));
      } else {
        setSources((prev) => ({ ...prev, [path]: { status: "proxy-needed" } }));
      }
    } catch (e) {
      setSources((prev) => ({ ...prev, [path]: { status: "failed", message: String(e) } }));
    } finally {
      preparingRef.current.delete(path);
    }
  }, []);

  const generateProxy = useCallback(async (path: string) => {
    if (sourcesRef.current[path]?.status === "proxy-building") return;
    setSources((prev) => ({ ...prev, [path]: { status: "proxy-building", percent: 0 } }));
    try {
      const outPath = await invoke<string>("make_proxy", { path });
      setSources((prev) => ({ ...prev, [path]: { status: "ready", url: convertFileSrc(outPath) } }));
    } catch (e) {
      setSources((prev) => ({ ...prev, [path]: { status: "failed", message: String(e) } }));
    }
  }, []);

  /** 预览用到的非直出源自动准备（转封装 / 标记需代理）；清缓存后重新准备 */
  useEffect(() => {
    void cacheEpoch;
    for (const clip of previewClips) {
      const path = clip.sourcePath;
      const mode = clip.meta.previewMode;
      if (mode === "direct") continue;
      if (sourcesRef.current[path]) continue;
      if (mode === "proxy") {
        setSources((prev) => (prev[path] ? prev : { ...prev, [path]: { status: "proxy-needed" } }));
      } else {
        void prepareRemux(path);
      }
    }
  }, [previewClips, prepareRemux, cacheEpoch]);

  /** 代理生成进度 */
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let disposed = false;
    listen<{ path: string; percent: number }>("proxy-progress", (event) => {
      const { path, percent } = event.payload;
      setSources((prev) => {
        const cur = prev[path];
        if (!cur || cur.status !== "proxy-building") return prev;
        return { ...prev, [path]: { status: "proxy-building", percent } };
      });
    })
      .then((fn) => {
        if (disposed) fn();
        else unlisten = fn;
      })
      .catch((e) => console.error("监听代理进度失败:", e));
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  const totalMs = useMemo(() => totalDurationMs(previewClips), [previewClips]);
  const currentClip = previewClips[player.currentIndex] ?? null;

  /* ---------------------------------------------------------------- 预览遮罩 */

  let overlay: PreviewOverlay | null = null;
  if (previewClips.length === 0) {
    overlay = { kind: "empty", text: "暂无预览" };
  } else if (currentClip) {
    if (currentClip.sourceMissing) {
      overlay = {
        kind: "error",
        text: `素材文件已失效：${currentClip.fileName}（文件被移动或删除，可从时间轴删除该片段）`,
      };
    } else {
      const src = sources[currentClip.sourcePath];
      if (src?.status === "remuxing") {
        overlay = { kind: "info", text: `正在无损转封装「${currentClip.fileName}」，请稍候…` };
      } else if (src?.status === "proxy-building") {
        overlay = {
          kind: "info",
          text: `正在生成预览代理 ${Math.round(src.percent)}%（${currentClip.fileName}）`,
        };
      } else if (src?.status === "failed") {
        overlay = {
          kind: "error",
          text: src.message,
          onRetry: () => void prepareRemux(currentClip.sourcePath),
          onProxy: () => void generateProxy(currentClip.sourcePath),
        };
      } else if (src?.status === "proxy-needed" || (!src && currentClip.meta.previewMode === "proxy")) {
        overlay = {
          kind: "proxy",
          text: `「${currentClip.fileName}」的编码无法直接预览，可生成 480p 代理后再预览（不影响导出）`,
          onGenerate: () => void generateProxy(currentClip.sourcePath),
        };
      }
    }
  }

  /* ---------------------------------------------------------------- 导出 */

  const fastCheck = useMemo(() => checkFastMode(project.clips), [project.clips]);

  /** 快速模式不可用时自动关闭并提示 */
  useEffect(() => {
    if (exportCfg.fastMode && !fastCheck.ok) {
      setExportCfg((prev) => ({ ...prev, fastMode: false }));
      setToast(`快速模式已关闭：${fastCheck.reason ?? "片段参数不一致"}`);
    }
  }, [exportCfg.fastMode, fastCheck]);

  const exporting = exportState.phase === "running";

  useEffect(() => {
    const unlisteners: Array<() => void> = [];
    let disposed = false;
    const register = async () => {
      const p = await listen<ExportProgressEvent>("export-progress", (event) => {
        setExportState((prev) =>
          prev.phase === "running" ? { ...prev, progress: event.payload } : prev,
        );
      });
      const d = await listen<ExportDoneEvent>("export-done", (event) => {
        setExportState({
          phase: "done",
          outputPath: event.payload.outputPath,
          elapsedSec: event.payload.elapsedSec,
        });
      });
      const er = await listen<ExportErrorEvent>("export-error", (event) => {
        setExportState({
          phase: "error",
          message: event.payload.message,
          cancelled: event.payload.cancelled,
          log: event.payload.log,
        });
        if (event.payload.clipId) {
          dispatch({ type: "clip/select", id: event.payload.clipId });
        }
      });
      if (disposed) {
        p();
        d();
        er();
      } else {
        unlisteners.push(p, d, er);
      }
    };
    void register().catch((e) => console.error("监听导出事件失败:", e));
    return () => {
      disposed = true;
      unlisteners.forEach((fn) => fn());
    };
  }, []);

  const handleExportChange = useCallback((patch: Partial<ExportUiConfig>) => {
    setExportCfg((prev) => ({
      ...prev,
      ...patch,
      ...(patch.crf !== undefined ? { preset: presetForCrf(patch.crf) } : {}),
    }));
  }, []);

  const chooseOutput = useCallback(async (): Promise<string | null> => {
    try {
      const dir = settingsRef.current.lastOutputDir;
      const fileName = defaultOutputName(projectRef.current.clips);
      const defaultPath = dir ? `${dir.replace(/[\\/]+$/, "")}\\${fileName}` : fileName;
      const picked = await save({
        title: "选择导出位置",
        defaultPath,
        filters: [{ name: "MP4 视频", extensions: ["mp4"] }],
      });
      if (picked) {
        setExportCfg((prev) => ({ ...prev, outputPath: picked }));
        const outDir = picked.replace(/[\\/][^\\/]*$/, "");
        if (outDir && normKey(outDir) !== normKey(dir)) {
          patchSettings({ lastOutputDir: outDir });
        }
        return picked;
      }
      return null;
    } catch (e) {
      setToast(`打开保存框失败：${String(e)}`);
      return null;
    }
  }, [patchSettings]);

  /** 启动导出；返回 true 表示任务已提交（或已展示错误弹窗），调用方据此关闭配置弹窗 */
  const startExport = useCallback(async (): Promise<boolean> => {
    const clips = projectRef.current.clips;
    if (clips.length === 0) return false;
    if (exportStateRef.current.phase === "running") return false;
    const cfg = exportCfgRef.current;

    let outputPath = cfg.outputPath;
    if (!outputPath) {
      const picked = await chooseOutput();
      if (!picked) return false;
      outputPath = picked;
    }

    const check = checkFastMode(clips);
    if (cfg.fastMode && !check.ok) {
      setToast(`快速模式不可用：${check.reason ?? "片段参数不一致"}`);
      return false;
    }

    const spec = resolveOutputSpec(clips, cfg);
    const clipsPayload = clips.map((c) => ({
      id: c.id,
      sourcePath: c.sourcePath,
      fileName: c.fileName,
      inMs: c.inMs,
      outMs: c.outMs,
      meta: c.meta,
    }));

    setExportState({ phase: "running", jobId: "", progress: null });
    try {
      const jobId = await invoke<string>("export_project", {
        clips: clipsPayload,
        config: {
          width: spec.width,
          height: spec.height,
          fps: spec.fps,
          crf: cfg.crf,
          preset: cfg.preset,
          fastMode: cfg.fastMode,
        },
        outputPath,
      });
      setExportState((prev) => (prev.phase === "running" ? { ...prev, jobId } : prev));
    } catch (e) {
      setExportState({ phase: "error", message: String(e), cancelled: false, log: null });
    }
    return true;
  }, [chooseOutput]);

  const handleExportConfirm = useCallback(async () => {
    const submitted = await startExport();
    if (submitted) setExportOpen(false);
  }, [startExport]);

  const cancelExport = useCallback(() => {
    const st = exportStateRef.current;
    if (st.phase !== "running" || !st.jobId) return;
    void invoke("cancel_job", { jobId: st.jobId });
  }, []);

  const closeExportModal = useCallback(() => setExportState({ phase: "idle" }), []);

  const revealOutput = useCallback((path: string) => {
    void invoke("reveal_in_explorer", { path }).catch((e) => setToast(String(e)));
  }, []);

  /* ---------------------------------------------------------------- 工程管理 */

  const projectSig = useMemo(
    () => projectSignature(project.clips, exportCfg, cutPieces),
    [project.clips, exportCfg, cutPieces],
  );
  const dirty = projectSig !== savedSig;
  const dirtyRef = useRef(dirty);
  useEffect(() => {
    dirtyRef.current = dirty;
  }, [dirty]);

  /** 把读入的工程应用到界面：探测素材、补元数据、同步素材库与导出配置 */
  const applyLoadedProject = useCallback(
    async (vc: VcatProject, path: string | null, fromAutosave = false) => {
      const vcPieces = vc.pieces ?? [];
      const uniquePaths = Array.from(
        new Set([...vc.clips.map((c) => c.sourcePath), ...vcPieces.map((p) => p.sourcePath)]),
      );
      let infos: MediaInfo[] = [];
      const metaByKey = new Map<string, SourceMeta>();
      if (uniquePaths.length > 0) {
        try {
          infos = await invoke<MediaInfo[]>("probe_media", { paths: uniquePaths });
        } catch (e) {
          console.error("探测工程素材失败:", e);
        }
        for (const info of infos) {
          if (!info.error) metaByKey.set(normKey(info.path), toSourceMeta(info));
        }
      }

      const missingKeys = new Set<string>();
      const clips: Clip[] = vc.clips.map((c) => {
        const meta = metaByKey.get(normKey(c.sourcePath));
        if (!meta) missingKeys.add(normKey(c.sourcePath));
        return {
          id: c.id,
          sourcePath: c.sourcePath,
          fileName: c.fileName,
          inMs: c.inMs,
          outMs: c.outMs,
          sourceDurationMs: c.sourceDurationMs,
          meta: meta ?? FALLBACK_META,
          sourceMissing: !meta,
        };
      });
      const pieces: CutPiece[] = vcPieces.map((p) => {
        const meta = metaByKey.get(normKey(p.sourcePath));
        if (!meta) missingKeys.add(normKey(p.sourcePath));
        return {
          id: p.id,
          sourcePath: p.sourcePath,
          fileName: p.fileName,
          inMs: p.inMs,
          outMs: p.outMs,
          sourceDurationMs: p.sourceDurationMs,
          meta: meta ?? FALLBACK_META,
          sourceMissing: !meta,
        };
      });

      // 合并素材库（跳过已存在）
      const existing = new Set(itemsRef.current.map((i) => normKey(i.path)));
      const fresh: LibraryItem[] = [];
      for (const info of infos) {
        const key = normKey(info.path);
        if (existing.has(key)) continue;
        existing.add(key);
        fresh.push({ ...info, id: `m_${++idSeq.current}` });
      }
      if (fresh.length > 0) {
        setItems((prev) => [...prev, ...fresh]);
        void loadThumbs(fresh);
      }

      const nextCfg: ExportUiConfig = {
        ...outputToUiConfig(vc.output, exportCfgRef.current),
        outputPath: "",
      };
      setExportCfg(nextCfg);
      dispatch({ type: "project/load", clips });
      cutPiecesRef.current = pieces;
      setCutPieces(pieces);
      for (const p of pieces) {
        if (!p.sourceMissing) attachPieceThumb(p.id, p.sourcePath, p.inMs);
      }
      trimTargetRef.current = null;
      setTrimTarget(null);
      trimRangeRef.current = { inMs: 0, outMs: 0 };
      setTrimRange({ inMs: 0, outMs: 0 });
      const name = vc.name || "未命名工程";
      setProjectName(name);
      projectNameRef.current = name;
      setProjectPath(path);
      projectPathRef.current = path;
      projectCreatedRef.current = vc.createdAt || Date.now();
      if (!fromAutosave) {
        const sig = projectSignature(clips, nextCfg, pieces);
        setSavedSig(sig);
        savedSigRef.current = sig;
      }
      if (path) touchRecent(path);
      setToast(
        `已打开工程「${name}」${missingKeys.size > 0 ? `，${missingKeys.size} 个素材文件失效` : ""}`,
      );
    },
    [loadThumbs, touchRecent, attachPieceThumb],
  );

  const openProjectByPath = useCallback(
    async (path: string) => {
      try {
        const vc = await invoke<VcatProject>("load_project", { path });
        await applyLoadedProject(vc, path);
      } catch (e) {
        setToast(`打开工程失败：${String(e)}`);
      }
    },
    [applyLoadedProject],
  );

  const handleNew = useCallback(async () => {
    if (dirtyRef.current) {
      const ok = await confirm("当前工程有未保存的修改，确定新建吗？", {
        title: "新建工程",
        kind: "warning",
        okLabel: "新建",
        cancelLabel: "取消",
      });
      if (!ok) return;
    }
    const newCrf = settingsRef.current.crf || 23;
    const nextCfg: ExportUiConfig = {
      ...DEFAULT_EXPORT_CONFIG,
      crf: newCrf,
      preset: presetForCrf(newCrf),
    };
    setExportCfg(nextCfg);
    exportCfgRef.current = nextCfg;
    dispatch({ type: "project/reset" });
    cutPiecesRef.current = [];
    setCutPieces([]);
    trimTargetRef.current = null;
    setTrimTarget(null);
    trimRangeRef.current = { inMs: 0, outMs: 0 };
    setTrimRange({ inMs: 0, outMs: 0 });
    setProjectName("未命名工程");
    projectNameRef.current = "未命名工程";
    setProjectPath(null);
    projectPathRef.current = null;
    projectCreatedRef.current = Date.now();
    const sig = projectSignature([], nextCfg, []);
    setSavedSig(sig);
    savedSigRef.current = sig;
    void invoke("clear_autosave").catch(() => undefined);
    setToast("已新建工程");
  }, []);

  const saveProjectToPath = useCallback(
    async (path: string): Promise<boolean> => {
      const proj = projectRef.current;
      const cfg = exportCfgRef.current;
      const currentName = projectNameRef.current;
      const name =
        currentName && currentName !== "未命名工程" ? currentName : pathStem(path) || "未命名工程";
      const pieces = cutPiecesRef.current;
      const payload = buildVcatProject({
        name,
        createdAt: projectCreatedRef.current,
        clips: proj.clips,
        cfg,
        pieces,
      });
      try {
        const actual = await invoke<string>("save_project", { path, project: payload });
        setProjectPath(actual);
        projectPathRef.current = actual;
        setProjectName(name);
        projectNameRef.current = name;
        const sig = projectSignature(proj.clips, cfg, pieces);
        setSavedSig(sig);
        savedSigRef.current = sig;
        touchRecent(actual);
        void invoke("clear_autosave").catch(() => undefined);
        setToast(`已保存工程：${actual}`);
        return true;
      } catch (e) {
        setToast(`保存失败：${String(e)}`);
        return false;
      }
    },
    [touchRecent],
  );

  const handleSave = useCallback(async (): Promise<boolean> => {
    if (projectRef.current.clips.length === 0 && cutPiecesRef.current.length === 0) {
      setToast("时间轴为空，没有可保存的内容");
      return false;
    }
    let path = projectPathRef.current;
    if (!path) {
      try {
        const picked = await save({
          title: "保存工程",
          defaultPath: `${projectNameRef.current || "未命名工程"}.vcat`,
          filters: [{ name: "VideoCut 工程", extensions: ["vcat"] }],
        });
        if (!picked) return false;
        path = picked;
      } catch (e) {
        setToast(`打开保存框失败：${String(e)}`);
        return false;
      }
    }
    return saveProjectToPath(path);
  }, [saveProjectToPath]);

  const confirmDiscard = useCallback(async (title: string, okLabel: string): Promise<boolean> => {
    if (!dirtyRef.current) return true;
    return confirm("当前工程有未保存的修改，继续将丢失这些修改。", {
      title,
      kind: "warning",
      okLabel,
      cancelLabel: "取消",
    });
  }, []);

  const handleOpen = useCallback(async () => {
    if (!(await confirmDiscard("打开工程", "继续打开"))) return;
    try {
      const picked = await open({
        multiple: false,
        title: "打开工程",
        filters: [{ name: "VideoCut 工程", extensions: ["vcat"] }],
      });
      if (!picked || Array.isArray(picked)) return;
      await openProjectByPath(picked);
    } catch (e) {
      setToast(`打开工程失败：${String(e)}`);
    }
  }, [confirmDiscard, openProjectByPath]);

  const handleOpenRecent = useCallback(
    async (path: string) => {
      setSettingsOpen(false);
      if (!(await confirmDiscard("打开工程", "继续打开"))) return;
      await openProjectByPath(path);
    },
    [confirmDiscard, openProjectByPath],
  );

  const handleClearCache = useCallback(async () => {
    try {
      const freed = await invoke<number>("clear_proxy_cache");
      setSources({});
      sourcesRef.current = {};
      setCacheEpoch((e) => e + 1);
      setItems((prev) => prev.map((i) => ({ ...i, thumb: undefined, thumbFailed: false })));
      void loadThumbs(itemsRef.current);
      cutPiecesRef.current = cutPiecesRef.current.map((p) => ({ ...p, thumb: undefined }));
      setCutPieces(cutPiecesRef.current);
      for (const p of cutPiecesRef.current) {
        if (!p.sourceMissing) attachPieceThumb(p.id, p.sourcePath, p.inMs);
      }
      const mb = freed / 1024 / 1024;
      setToast(`已清理缓存 ${mb >= 0.1 ? `${mb.toFixed(1)} MB` : `${Math.round(freed / 1024)} KB`}，缩略图将按需重新生成`);
    } catch (e) {
      setToast(`清理缓存失败：${String(e)}`);
    }
  }, [loadThumbs, attachPieceThumb]);

  /* ---------- 启动恢复：读取自动保存 ---------- */

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const payload = await invoke<AutosavePayload | null>("load_autosave");
        const hasContent =
          !!payload &&
          (payload.project.clips.length > 0 ||
            (payload.project.pieces?.length ?? 0) > 0);
        if (!cancelled && payload && hasContent) {
          setRecovery(payload);
        }
      } catch (e) {
        console.error("读取自动保存失败:", e);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const handleRestoreRecovery = useCallback(async () => {
    const payload = recovery;
    if (!payload) return;
    setRecovery(null);
    await applyLoadedProject(payload.project, null, true);
    const pieceCount = payload.project.pieces?.length ?? 0;
    setToast(
      `已恢复自动保存的工程（${payload.project.clips.length} 个片段${
        pieceCount > 0 ? `、${pieceCount} 个已剪片段` : ""
      }）`,
    );
  }, [recovery, applyLoadedProject]);

  const handleDiscardRecovery = useCallback(() => {
    setRecovery(null);
    void invoke("clear_autosave").catch(() => undefined);
  }, []);

  /* ---------- 30 秒自动保存 ---------- */

  const projectSigRef = useRef(projectSig);
  useEffect(() => {
    projectSigRef.current = projectSig;
  }, [projectSig]);

  const recoveryOpenRef = useRef(false);
  useEffect(() => {
    recoveryOpenRef.current = !!recovery;
  }, [recovery]);

  useEffect(() => {
    const timer = setInterval(() => {
      const proj = projectRef.current;
      const pieces = cutPiecesRef.current;
      if (proj.clips.length === 0 && pieces.length === 0) return;
      if (projectSigRef.current === savedSigRef.current) return;
      if (exportStateRef.current.phase !== "idle") return;
      if (recoveryOpenRef.current) return;
      const payload = buildVcatProject({
        name: projectNameRef.current,
        createdAt: projectCreatedRef.current,
        clips: proj.clips,
        cfg: exportCfgRef.current,
        pieces,
      });
      void invoke("autosave_project", { project: payload }).catch(() => undefined);
    }, 30_000);
    return () => clearInterval(timer);
  }, []);

  /* ---------- 窗口标题与关闭确认 ---------- */

  useEffect(() => {
    const title = `${projectName}${dirty ? " *" : ""} - VideoCut`;
    void getCurrentWindow().setTitle(title).catch(() => undefined);
  }, [projectName, dirty]);

  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let disposed = false;
    getCurrentWindow()
      .onCloseRequested(async (event) => {
        if (exportStateRef.current.phase === "running") {
          event.preventDefault();
          setToast("正在导出，无法关闭；请等待导出完成或先取消导出");
          return;
        }
        if (dirtyRef.current) {
          event.preventDefault();
          const ok = await confirm("当前工程有未保存的修改，确定直接关闭吗？", {
            title: "退出确认",
            kind: "warning",
            okLabel: "关闭",
            cancelLabel: "取消",
          });
          if (ok) {
            await getCurrentWindow().destroy();
          }
        }
      })
      .then((fn) => {
        if (disposed) fn();
        else unlisten = fn;
      })
      .catch((e) => console.error("监听关闭事件失败:", e));
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  /* ---------------------------------------------------------------- 拖入导入 */

  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let disposed = false;
    getCurrentWebview()
      .onDragDropEvent((event) => {
        const payload = event.payload;
        if (payload.type === "enter" || payload.type === "over") {
          setDragging(true);
        } else if (payload.type === "drop") {
          setDragging(false);
          void importPaths(payload.paths);
        } else {
          setDragging(false);
        }
      })
      .then((fn) => {
        if (disposed) fn();
        else unlisten = fn;
      })
      .catch((e) => console.error("监听拖拽事件失败:", e));
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [importPaths]);

  /* ---------------------------------------------------------------- 快捷键 */

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const editable =
        !!target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable);
      if (editable) return;
      if (exportOpen && e.key === "Escape") {
        e.preventDefault();
        setExportOpen(false);
        return;
      }
      // 弹窗打开时屏蔽编辑快捷键
      if (exportStateRef.current.phase !== "idle" || settingsOpen || recovery || exportOpen) return;

      const ctrl = e.ctrlKey || e.metaKey;
      const key = e.key.toLowerCase();

      if (ctrl && key === "s") {
        e.preventDefault();
        void handleSave();
        return;
      }

      // 裁剪素材模式：只保留播放 / 设点 / 取消 / 保存，屏蔽时间轴编辑快捷键
      if (trimTargetRef.current) {
        if (e.code === "Space" && !ctrl && target?.tagName !== "BUTTON") {
          e.preventDefault();
          togglePlay();
          return;
        }
        if (!ctrl && (key === "i" || key === "o")) {
          e.preventDefault();
          trimSetPoint(key === "i" ? "in" : "out");
          return;
        }
        if (e.key === "Escape") {
          e.preventDefault();
          exitTrim();
          return;
        }
        return;
      }

      if (ctrl && key === "z") {
        e.preventDefault();
        dispatch({ type: e.shiftKey ? "history/redo" : "history/undo" });
        return;
      }
      if (ctrl && key === "y") {
        e.preventDefault();
        dispatch({ type: "history/redo" });
        return;
      }
      if (ctrl && key === "c") {
        const clip = project.clips.find((c) => c.id === project.selectedId);
        if (clip) {
          clipboardRef.current = {
            sourcePath: clip.sourcePath,
            fileName: clip.fileName,
            inMs: clip.inMs,
            outMs: clip.outMs,
            sourceDurationMs: clip.sourceDurationMs,
            meta: clip.meta,
          };
          e.preventDefault();
        }
        return;
      }
      if (ctrl && key === "v") {
        const source = clipboardRef.current;
        if (!source) return;
        e.preventDefault();
        const idx = project.clips.findIndex((c) => c.id === project.selectedId);
        const index = idx >= 0 ? idx + 1 : project.clips.length;
        dispatch({ type: "clip/insert", clip: source, index });
        return;
      }
      if (!ctrl && (e.key === "Delete" || e.key === "Backspace") && project.selectedId) {
        e.preventDefault();
        deleteClip(project.selectedId);
        return;
      }
      if (e.code === "Space" && !ctrl && target?.tagName !== "BUTTON") {
        e.preventDefault();
        togglePlay();
        return;
      }
      if (!ctrl && (key === "i" || key === "o")) {
        e.preventDefault();
        setToast("先在左上「原素材」点击要裁剪的素材，再按 I / O 设入点 / 出点");
        return;
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [
    project.clips,
    project.selectedId,
    togglePlay,
    trimSetPoint,
    exitTrim,
    handleSave,
    deleteClip,
    settingsOpen,
    exportOpen,
    recovery,
  ]);

  return (
    <div className={`app${dragging ? " drag-active" : ""}`}>
      <TopBar
        importing={importing}
        canUndo={project.past.length > 0}
        canRedo={project.future.length > 0}
        canSave={project.clips.length > 0 || cutPieces.length > 0 || projectPath !== null}
        canExport={project.clips.length > 0}
        exporting={exporting}
        projectName={projectName}
        dirty={dirty}
        onImport={handleImport}
        onNew={() => void handleNew()}
        onOpen={() => void handleOpen()}
        onSave={() => void handleSave()}
        onUndo={handleUndo}
        onRedo={handleRedo}
        onSettings={() => setSettingsOpen(true)}
        onExport={() => setExportOpen(true)}
      />
      <main className="main">
        <MediaList
          items={items}
          pieces={cutPieces}
          trimSourcePath={trimTarget?.path ?? null}
          onSelectSource={handleSelectSource}
          onRemoveSource={handleRemove}
          onGenerateProxy={(path) => void generateProxy(path)}
          onReveal={revealOutput}
          onAddPiece={addPieceToEnd}
          onRemovePiece={removePiece}
        />
        <PreviewStage
          player={player}
          totalMs={totalMs}
          hasClips={previewClips.length > 0}
          overlay={overlay}
        />
      </main>
      {trimTarget && (
        <TrimWorkspace
          source={trimTarget}
          range={trimRange}
          savedPieces={cutPieces.filter((p) => normKey(p.sourcePath) === normKey(trimTarget.path))}
          playheadMs={player.globalMs}
          onRangeChange={handleTrimRangeChange}
          onSeek={(ms) => player.seekTo(ms, { play: false })}
          onSetIn={() => trimSetPoint("in")}
          onSetOut={() => trimSetPoint("out")}
          onSave={saveCut}
          onCancel={exitTrim}
        />
      )}
      <TimelinePanel
        clips={project.clips}
        selectedId={project.selectedId}
        dispatch={dispatch}
        playheadMs={trimTarget ? 0 : player.globalMs}
        onSeek={(ms) => player.seekTo(ms, { play: false })}
        onPlayClip={player.playClip}
        onDeleteClip={deleteClip}
        trimActive={!!trimTarget}
        onReveal={revealOutput}
      />

      {dragging && (
        <div className="drop-overlay">
          <div className="drop-box">松开导入视频素材</div>
        </div>
      )}

      {recovery && (
        <RecoveryModal
          payload={recovery}
          onRestore={() => void handleRestoreRecovery()}
          onDiscard={handleDiscardRecovery}
        />
      )}

      {settingsOpen && (
        <SettingsModal
          settings={settings}
          onClose={() => setSettingsOpen(false)}
          onPatch={patchSettings}
          onClearCache={() => void handleClearCache()}
          onOpenRecent={(p) => void handleOpenRecent(p)}
        />
      )}

      {exportOpen && (
        <ExportModal
          clips={project.clips}
          cfg={exportCfg}
          fastCheck={fastCheck}
          exporting={exporting}
          onChange={handleExportChange}
          onChooseOutput={() => void chooseOutput()}
          onExport={() => void handleExportConfirm()}
          onClose={() => setExportOpen(false)}
        />
      )}

      <ProgressOverlay
        state={exportState}
        onCancel={cancelExport}
        onClose={closeExportModal}
        onReveal={revealOutput}
      />
      {toast && <div className="toast">{toast}</div>}
    </div>
  );
}

export default App;
