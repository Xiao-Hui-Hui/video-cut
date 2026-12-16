import type { SequencePlayer } from "../hooks/useSequencePlayer";
import { formatPrecise } from "../lib/timecode";

export type PreviewOverlay =
  | { kind: "empty"; text: string }
  | { kind: "info"; text: string }
  | { kind: "proxy"; text: string; onGenerate: () => void }
  | { kind: "error"; text: string; onRetry?: () => void; onProxy?: () => void };

type Props = {
  player: SequencePlayer;
  totalMs: number;
  hasClips: boolean;
  overlay: PreviewOverlay | null;
};

export default function PreviewStage({ player, totalMs, hasClips, overlay }: Props) {
  return (
    <section className="preview-panel">
      <div className="preview-screen">
        <video
          ref={player.aRef}
          className={`preview-video${player.activeSlot === "a" ? " active" : ""}`}
          playsInline
          preload="auto"
        />
        <video
          ref={player.bRef}
          className={`preview-video${player.activeSlot === "b" ? " active" : ""}`}
          playsInline
          preload="auto"
        />
        {overlay && (
          <div className="preview-overlay">
            <div className="overlay-text">{overlay.text}</div>
            {overlay.kind === "proxy" && (
              <button className="primary" onClick={overlay.onGenerate}>
                生成预览代理（480p）
              </button>
            )}
            {overlay.kind === "error" && overlay.onRetry && (
              <button onClick={overlay.onRetry}>重试</button>
            )}
            {overlay.kind === "error" && overlay.onProxy && (
              <button onClick={overlay.onProxy}>改用 480p 代理预览</button>
            )}
          </div>
        )}
      </div>
      <div className="preview-controls">
        <button className="primary play-btn" onClick={player.togglePlay} disabled={!hasClips}>
          {player.playing ? "暂停" : "播放"}
        </button>
        <span className="timecode">
          {formatPrecise(player.globalMs)} / {formatPrecise(totalMs)}
        </span>
        <span className="muted preview-hint">空格 播放/暂停</span>
      </div>
    </section>
  );
}
