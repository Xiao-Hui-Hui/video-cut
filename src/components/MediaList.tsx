import { useCallback, useRef, useState } from "react";
import type { PointerEvent as ReactPointerEvent } from "react";
import type { CutPiece, LibraryItem } from "../types";
import { formatClock, formatPrecise } from "../lib/timecode";
import ContextMenu, { type ContextMenuItem } from "./ContextMenu";

type Props = {
  /** 上半区：原素材 */
  items: LibraryItem[];
  /** 下半区：已剪片段 */
  pieces: CutPiece[];
  /** 当前正在裁剪的原素材路径 */
  trimSourcePath: string | null;
  onSelectSource: (id: string) => void;
  onRemoveSource: (id: string) => void;
  onGenerateProxy: (path: string) => void;
  onReveal: (path: string) => void;
  onAddPiece: (pieceId: string) => void;
  onRemovePiece: (pieceId: string) => void;
};

type MenuState =
  | { kind: "source"; x: number; y: number; item: LibraryItem }
  | { kind: "piece"; x: number; y: number; piece: CutPiece };

const DRAG_THRESHOLD_PX = 5;

export default function MediaList({
  items,
  pieces,
  trimSourcePath,
  onSelectSource,
  onRemoveSource,
  onGenerateProxy,
  onReveal,
  onAddPiece,
  onRemovePiece,
}: Props) {
  const [menu, setMenu] = useState<MenuState | null>(null);
  /** 剪切好的素材拖拽时的跟随标签位置 */
  const [ghost, setGhost] = useState<{ x: number; y: number } | null>(null);
  /** 拖拽结束后抑制紧随其后的 click，避免误触"单击加入时间轴" */
  const suppressClickRef = useRef(false);

  const buildMenu = useCallback(
    (state: MenuState): ContextMenuItem[] => {
      if (state.kind === "source") {
        const { item } = state;
        const list: ContextMenuItem[] = [];
        if (!item.error) {
          list.push({ label: "开始裁剪该素材", onClick: () => onSelectSource(item.id) });
          if (item.previewMode === "proxy") {
            list.push({
              label: "生成预览代理（480p）",
              onClick: () => onGenerateProxy(item.path),
            });
          }
        }
        list.push({ label: "在资源管理器中显示", onClick: () => onReveal(item.path) });
        list.push({
          label: "移除素材",
          danger: true,
          separatorBefore: true,
          onClick: () => onRemoveSource(item.id),
        });
        return list;
      }
      const { piece } = state;
      return [
        { label: "加入时间轴末尾", onClick: () => onAddPiece(piece.id) },
        { label: "在资源管理器中显示", onClick: () => onReveal(piece.sourcePath) },
        {
          label: "移除已剪片段",
          danger: true,
          separatorBefore: true,
          onClick: () => onRemovePiece(piece.id),
        },
      ];
    },
    [onSelectSource, onRemoveSource, onGenerateProxy, onReveal, onAddPiece, onRemovePiece],
  );

  const closeMenu = useCallback(() => setMenu(null), []);

  /** 已剪片段：按下后移动超过阈值即进入拖拽，松手落在时间轴上则加入时间轴末尾 */
  const onPiecePointerDown = (e: ReactPointerEvent, piece: CutPiece) => {
    if (e.button !== 0) return;
    // 点在行内的按钮（× 移除）上时不做拖拽捕获，否则指针捕获会把 click 重定向到整行，误触"加入时间轴"
    if ((e.target as HTMLElement | null)?.closest("button")) return;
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
      }
      if (moved) setGhost({ x: ev.clientX, y: ev.clientY });
    };

    const cleanup = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
    };

    const onUp = (ev: PointerEvent) => {
      cleanup();
      if (!moved) return;
      setGhost(null);
      const el = document.elementFromPoint(ev.clientX, ev.clientY) as HTMLElement | null;
      const track = el?.closest(".timeline-track") as HTMLElement | null;
      if (track && !track.classList.contains("inactive")) {
        onAddPiece(piece.id);
      }
      // 当前事件循环结束后再恢复 click 响应
      window.setTimeout(() => {
        suppressClickRef.current = false;
      }, 0);
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  };

  return (
    <aside className="panel media-panel">
      {/* 上半区：原素材 */}
      <div className="media-section">
        <div className="panel-head">
          <span>原素材</span>
          {items.length > 0 && <span className="panel-count">{items.length}</span>}
        </div>
        <div className="media-list">
          {items.length === 0 ? (
            <div className="empty-tip">还没有素材，点击「导入素材」或拖入视频</div>
          ) : (
            items.map((item) => (
              <div
                className={`media-item${item.error ? " is-error" : ""}${
                  trimSourcePath === item.path ? " is-trim-active" : ""
                }`}
                key={item.id}
                title={item.error ? item.path : `${item.path}\n单击开始裁剪 · 右键更多操作`}
                onClick={() => {
                  if (!item.error) onSelectSource(item.id);
                }}
                onContextMenu={(e) => {
                  e.preventDefault();
                  setMenu({ kind: "source", x: e.clientX, y: e.clientY, item });
                }}
              >
                <div className="media-thumb">
                  {item.thumb ? (
                    <img src={item.thumb} alt="" draggable={false} />
                  ) : (
                    <span className="thumb-placeholder">
                      {item.error ? "!" : item.thumbFailed ? "无图" : "…"}
                    </span>
                  )}
                </div>
                <div className="media-meta">
                  <div className="media-name">{item.fileName}</div>
                  {item.error ? (
                    <div className="media-sub error-text">{item.error}</div>
                  ) : (
                    <div className="media-sub">
                      {formatClock(item.durationMs)} · {item.width}×{item.height}
                    </div>
                  )}
                </div>
                {!item.error && item.previewMode !== "direct" && (
                  <span
                    className="badge"
                    title={
                      item.previewMode === "remux"
                        ? "容器不受支持，预览前需无损转封装"
                        : "编码不受支持，预览前需生成低清代理"
                    }
                  >
                    {item.previewMode === "remux" ? "转封装" : "需代理"}
                  </span>
                )}
                <div className="media-actions">
                  <button
                    className="media-act"
                    title="移除素材"
                    onClick={(e) => {
                      e.stopPropagation();
                      onRemoveSource(item.id);
                    }}
                  >
                    ×
                  </button>
                </div>
              </div>
            ))
          )}
        </div>
      </div>

      {/* 下半区：已剪片段 */}
      <div className="media-section piece-section">
        <div className="panel-head">
          <span>已剪片段</span>
          {pieces.length > 0 && <span className="panel-count">{pieces.length}</span>}
        </div>
        <div className="media-list">
          {pieces.length === 0 ? (
            <div className="empty-tip">暂无已剪片段</div>
          ) : (
            pieces.map((piece) => (
              <div
                className={`media-item piece-item${piece.sourceMissing ? " is-error" : ""}`}
                key={piece.id}
                title={`${piece.fileName}\n${formatPrecise(piece.inMs)} → ${formatPrecise(piece.outMs)}\n单击加入时间轴末尾，也可拖到时间轴`}
                onPointerDown={(e) => onPiecePointerDown(e, piece)}
                onDragStart={(e) => e.preventDefault()}
                onClick={() => {
                  if (suppressClickRef.current) return;
                  onAddPiece(piece.id);
                }}
                onContextMenu={(e) => {
                  e.preventDefault();
                  setMenu({ kind: "piece", x: e.clientX, y: e.clientY, piece });
                }}
              >
                <div className="media-thumb piece-thumb">
                  {piece.thumb ? <img src={piece.thumb} alt="" draggable={false} /> : <span>切</span>}
                </div>
                <div className="media-meta">
                  <div className="media-name">{piece.fileName}</div>
                  <div className="media-sub">
                    {piece.sourceMissing
                      ? "源文件已失效"
                      : `${formatPrecise(piece.inMs)} → ${formatPrecise(piece.outMs)} · ${formatClock(
                          piece.outMs - piece.inMs,
                        )}`}
                  </div>
                </div>
                <div className="media-actions">
                  <button
                    className="media-act"
                    title="移除已剪片段"
                    onClick={(e) => {
                      e.stopPropagation();
                      onRemovePiece(piece.id);
                    }}
                  >
                    ×
                  </button>
                </div>
              </div>
            ))
          )}
        </div>
      </div>

      {ghost && (
        <div className="drag-ghost" style={{ left: ghost.x, top: ghost.y }}>
          松手加入时间轴末尾
        </div>
      )}

      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          items={buildMenu(menu)}
          onClose={closeMenu}
        />
      )}
    </aside>
  );
}
