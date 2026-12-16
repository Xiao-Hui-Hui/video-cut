import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { RefObject } from "react";
import type { Clip } from "../types";
import { clamp, clipDurationMs, clipStartMs, locateGlobalTime, totalDurationMs } from "../lib/timeline";

export type Slot = "a" | "b";

interface SlotInfo {
  /** 该元素当前加载的片段索引，-1 表示未加载 */
  index: number;
  url: string;
  /** 元数据就绪后需要应用的 seek 位置（秒），null 表示已应用 */
  seekSec: number | null;
  /** 元数据就绪后是否自动播放 */
  autoPlay: boolean;
}

const emptySlot = (): SlotInfo => ({ index: -1, url: "", seekSec: null, autoPlay: false });
const otherSlot = (slot: Slot): Slot => (slot === "a" ? "b" : "a");

export interface SequencePlayer {
  aRef: RefObject<HTMLVideoElement | null>;
  bRef: RefObject<HTMLVideoElement | null>;
  activeSlot: Slot;
  playing: boolean;
  /** 全局播放位置（毫秒），播放时约 25fps 刷新 */
  globalMs: number;
  /** 最新全局位置的同步访问（供快捷键等异步场景读取，避免闭包过期） */
  globalMsRef: RefObject<number>;
  currentIndex: number;
  togglePlay: () => void;
  pause: () => void;
  seekTo: (ms: number, opts?: { play?: boolean }) => void;
  playClip: (index: number) => void;
}

/**
 * 序列播放引擎：双 <video> A/B 轮换。
 * - 当前片段播放时，备用元素预加载下一片段并 seek 到入点
 * - rAF 轮询 currentTime（粒度约 16ms，优于 timeupdate 的 250ms）
 * - 到出点自动切下一段，末段结束停在末尾
 */
export function useSequencePlayer(clips: Clip[], resolveUrl: (path: string) => string | null): SequencePlayer {
  const aRef = useRef<HTMLVideoElement | null>(null);
  const bRef = useRef<HTMLVideoElement | null>(null);

  const [activeSlot, setActiveSlot] = useState<Slot>("a");
  const activeRef = useRef<Slot>("a");
  const [playing, setPlaying] = useState(false);
  const playingRef = useRef(false);
  const [globalMs, setGlobalMs] = useState(0);
  const globalMsRef = useRef(0);
  const [currentIndex, setCurrentIndex] = useState(0);
  const currentIndexRef = useRef(0);

  const clipsRef = useRef(clips);
  clipsRef.current = clips;
  const resolveRef = useRef(resolveUrl);
  resolveRef.current = resolveUrl;

  const slotRef = useRef<{ a: SlotInfo; b: SlotInfo }>({ a: emptySlot(), b: emptySlot() });
  const rafRef = useRef<number | null>(null);
  const lastDisplayRef = useRef(0);

  const videoOf = useCallback(
    (slot: Slot): HTMLVideoElement | null => (slot === "a" ? aRef.current : bRef.current),
    [],
  );

  const stopRaf = useCallback(() => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
  }, []);

  /** 从激活元素的 currentTime 反推全局位置；seek 尚未落地或未加载时返回 null */
  const readGlobal = useCallback((): number | null => {
    const slot = activeRef.current;
    const v = videoOf(slot);
    const st = slotRef.current[slot];
    const list = clipsRef.current;
    if (!v || st.index < 0 || st.index >= list.length || st.seekSec !== null) return null;
    const clip = list[st.index];
    const local = clamp(v.currentTime * 1000 - clip.inMs, 0, clipDurationMs(clip));
    return clipStartMs(list, st.index) + local;
  }, [videoOf]);

  /** 把片段装载进指定元素；同一 url 已就绪时直接 seek，避免重设 src 导致重新解码 */
  const loadSlot = useCallback(
    (slot: Slot, index: number, offsetMs: number, autoPlay: boolean): boolean => {
      const list = clipsRef.current;
      const clip = list[index];
      if (!clip) return false;
      const url = resolveRef.current(clip.sourcePath);
      const v = videoOf(slot);
      if (!url || !v) return false;

      const st = slotRef.current[slot];
      const seekSec = (clip.inMs + clamp(offsetMs, 0, clipDurationMs(clip))) / 1000;
      st.index = index;
      st.autoPlay = autoPlay;

      if (st.url !== url) {
        st.url = url;
        st.seekSec = seekSec;
        v.src = url;
        v.load();
      } else if (v.readyState >= 1) {
        st.seekSec = null;
        try {
          v.currentTime = seekSec;
        } catch {
          /* 忽略非法 seek 位置 */
        }
        if (autoPlay) void v.play().catch(() => undefined);
      } else {
        st.seekSec = seekSec;
      }
      return true;
    },
    [videoOf],
  );

  /** 选定激活元素并装载指定片段；优先复用已预加载好的备用元素实现无缝切换 */
  const activateIndex = useCallback(
    (index: number, offsetMs: number, autoPlay: boolean): boolean => {
      const list = clipsRef.current;
      const clip = list[index];
      if (!clip) return false;
      const url = resolveRef.current(clip.sourcePath);
      if (!url) return false;

      const active = activeRef.current;
      const standby = otherSlot(active);
      const stStandby = slotRef.current[standby];
      const target: Slot = stStandby.index === index && stStandby.url === url ? standby : active;

      activeRef.current = target;
      setActiveSlot(target);
      currentIndexRef.current = index;
      setCurrentIndex(index);

      // 另一个元素立即暂停，避免两路声音同时出声
      videoOf(otherSlot(target))?.pause();

      return loadSlot(target, index, offsetMs, autoPlay);
    },
    [loadSlot, videoOf],
  );

  /** 预加载下一片段到备用元素（不播放） */
  const preloadFollowing = useCallback(
    (index: number) => {
      const list = clipsRef.current;
      const nextIndex = index + 1;
      if (nextIndex >= list.length) return;
      const nextClip = list[nextIndex];
      const url = resolveRef.current(nextClip.sourcePath);
      if (!url) return;
      const standby = otherSlot(activeRef.current);
      const st = slotRef.current[standby];
      if (st.index === nextIndex && st.url === url) return;
      videoOf(standby)?.pause();
      loadSlot(standby, nextIndex, 0, false);
    },
    [loadSlot, videoOf],
  );

  const pauseInternal = useCallback(
    (syncGlobal: boolean) => {
      playingRef.current = false;
      stopRaf();
      const slot = activeRef.current;
      const v = videoOf(slot);
      // 允许后续恢复播放前，元数据就绪也不能自动起播
      slotRef.current[slot].autoPlay = false;
      if (v) {
        if (syncGlobal) {
          const g = readGlobal();
          if (g !== null) {
            globalMsRef.current = g;
            setGlobalMs(g);
          }
        }
        v.pause();
      }
      setPlaying(false);
    },
    [readGlobal, stopRaf, videoOf],
  );

  const tickRef = useRef<() => void>(() => undefined);

  const schedule = useCallback(() => {
    if (playingRef.current && rafRef.current === null) {
      rafRef.current = requestAnimationFrame(() => tickRef.current());
    }
  }, []);

  const tick = useCallback(() => {
    rafRef.current = null;
    if (!playingRef.current) return;

    const list = clipsRef.current;
    const slot = activeRef.current;
    const v = videoOf(slot);
    const st = slotRef.current[slot];
    const clip = list[st.index];

    if (!v || !clip) {
      pauseInternal(false);
      return;
    }

    const endSec = clip.outMs / 1000;
    const reachedEnd = st.seekSec === null && (v.ended || v.currentTime >= endSec - 0.005);

    if (reachedEnd) {
      const nextIndex = st.index + 1;
      if (nextIndex >= list.length) {
        const endGlobal = clipStartMs(list, st.index) + clipDurationMs(clip);
        globalMsRef.current = endGlobal;
        setGlobalMs(endGlobal);
        playingRef.current = false;
        st.autoPlay = false;
        setPlaying(false);
        try {
          v.currentTime = endSec;
        } catch {
          /* ignore */
        }
        v.pause();
        return;
      }
      const started = activateIndex(nextIndex, 0, true);
      if (!started) {
        pauseInternal(false);
        return;
      }
      preloadFollowing(nextIndex);
      schedule();
      return;
    }

    const g = readGlobal();
    if (g !== null) {
      globalMsRef.current = g;
      if (currentIndexRef.current !== st.index) {
        currentIndexRef.current = st.index;
        setCurrentIndex(st.index);
      }
      const now = performance.now();
      if (now - lastDisplayRef.current >= 40) {
        lastDisplayRef.current = now;
        setGlobalMs(g);
      }
    }
    schedule();
  }, [activateIndex, pauseInternal, preloadFollowing, readGlobal, schedule, videoOf]);

  tickRef.current = tick;

  const play = useCallback(() => {
    const list = clipsRef.current;
    if (list.length === 0) return;
    const total = totalDurationMs(list);
    // 停在末尾时按播放从头开始
    if (globalMsRef.current >= total - 5) {
      globalMsRef.current = 0;
      setGlobalMs(0);
    }
    const target = locateGlobalTime(list, globalMsRef.current);
    if (!target) return;
    const ok = activateIndex(target.index, target.offsetMs, true);
    if (!ok) {
      // 当前片段源未就绪（转封装 / 代理未完成）
      setPlaying(false);
      playingRef.current = false;
      return;
    }
    playingRef.current = true;
    setPlaying(true);
    preloadFollowing(target.index);
    schedule();
  }, [activateIndex, preloadFollowing, schedule]);

  const pause = useCallback(() => {
    if (playingRef.current) pauseInternal(true);
  }, [pauseInternal]);

  const togglePlay = useCallback(() => {
    if (playingRef.current) pauseInternal(true);
    else play();
  }, [pauseInternal, play]);

  const seekTo = useCallback(
    (ms: number, opts?: { play?: boolean }) => {
      const list = clipsRef.current;
      if (list.length === 0) return;
      const total = totalDurationMs(list);
      const playAfter = opts?.play ?? playingRef.current;
      const g = clamp(Math.round(ms), 0, total);
      const atEnd = g >= total;
      const probe = locateGlobalTime(list, atEnd ? Math.max(0, total - 1) : g);
      if (!probe) return;

      globalMsRef.current = g;
      setGlobalMs(g);

      const offsetMs = atEnd ? Math.max(0, clipDurationMs(list[probe.index]) - 1) : probe.offsetMs;
      const ok = activateIndex(probe.index, offsetMs, playAfter);
      if (!ok) {
        playingRef.current = false;
        stopRaf();
        videoOf(activeRef.current)?.pause();
        setPlaying(false);
        return;
      }
      playingRef.current = playAfter;
      setPlaying(playAfter);
      if (playAfter) {
        preloadFollowing(probe.index);
        schedule();
      } else {
        stopRaf();
        // 同源片段直接 seek 时元素可能仍在播放，这里显式停住
        const v = videoOf(activeRef.current);
        if (v) {
          slotRef.current[activeRef.current].autoPlay = false;
          v.pause();
        }
      }
    },
    [activateIndex, preloadFollowing, schedule, stopRaf],
  );

  const playClip = useCallback(
    (index: number) => {
      const list = clipsRef.current;
      if (!list[index]) return;
      seekTo(clipStartMs(list, index), { play: true });
    },
    [seekTo],
  );

  /** 元数据就绪：应用待定 seek，必要时自动播放（仅当该元素仍是激活元素） */
  useEffect(() => {
    const va = aRef.current;
    const vb = bRef.current;
    if (!va || !vb) return;
    const handleMeta = (slot: Slot, v: HTMLVideoElement) => {
      const st = slotRef.current[slot];
      if (st.seekSec !== null) {
        try {
          v.currentTime = st.seekSec;
        } catch {
          /* ignore */
        }
        st.seekSec = null;
      }
      if (st.autoPlay && activeRef.current === slot) {
        void v.play().catch(() => undefined);
      }
    };
    const ha = () => handleMeta("a", va);
    const hb = () => handleMeta("b", vb);
    va.addEventListener("loadedmetadata", ha);
    vb.addEventListener("loadedmetadata", hb);
    return () => {
      va.removeEventListener("loadedmetadata", ha);
      vb.removeEventListener("loadedmetadata", hb);
    };
  }, []);

  /** 时间轴结构变化：暂停并把画面同步到当前全局位置 */
  useEffect(() => {
    if (playingRef.current) pauseInternal(false);
    const list = clipsRef.current;
    if (list.length === 0) {
      stopRaf();
      globalMsRef.current = 0;
      setGlobalMs(0);
      setCurrentIndex(0);
      currentIndexRef.current = 0;
      videoOf("a")?.pause();
      videoOf("b")?.pause();
      slotRef.current.a = emptySlot();
      slotRef.current.b = emptySlot();
      return;
    }
    const total = totalDurationMs(list);
    const g = clamp(globalMsRef.current, 0, total);
    if (g !== globalMsRef.current) {
      globalMsRef.current = g;
      setGlobalMs(g);
    }
    seekTo(g, { play: false });
  }, [clips, pauseInternal, seekTo, stopRaf, videoOf]);

  /** 任一源的可播放 URL 变化（转封装 / 代理完成）：暂停状态下同步装载 */
  const resolveKey = useMemo(
    () => clips.map((c) => resolveUrl(c.sourcePath) ?? "").join("|"),
    [clips, resolveUrl],
  );

  useEffect(() => {
    if (playingRef.current) return;
    if (clipsRef.current.length === 0) return;
    seekTo(globalMsRef.current, { play: false });
  }, [resolveKey, seekTo]);

  useEffect(() => {
    return () => {
      stopRaf();
      videoOf("a")?.pause();
      videoOf("b")?.pause();
    };
  }, [stopRaf, videoOf]);

  return {
    aRef,
    bRef,
    activeSlot,
    playing,
    globalMs,
    globalMsRef,
    currentIndex,
    togglePlay,
    pause,
    seekTo,
    playClip,
  };
}
