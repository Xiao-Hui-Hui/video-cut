import type { Clip, MediaInfo } from "../types";
import {
  clampIn,
  clampOut,
  insertClipAt,
  moveClipTo,
} from "../lib/timeline";
import { toSourceMeta } from "../lib/meta";

export interface ProjectState {
  clips: Clip[];
  selectedId: string | null;
  /** 历史快照栈（片段数组），上限 50 步 */
  past: Clip[][];
  future: Clip[][];
}

export const MAX_HISTORY = 50;

export const initialProjectState: ProjectState = {
  clips: [],
  selectedId: null,
  past: [],
  future: [],
};

export type ProjectAction =
  | { type: "clip/add"; source: MediaInfo; index?: number }
  | { type: "clip/insert"; clip: Omit<Clip, "id">; index?: number }
  | { type: "clip/move"; id: string; insertIndex: number }
  | { type: "clip/remove"; id: string }
  | { type: "clip/duplicate"; id: string }
  | { type: "clip/select"; id: string | null }
  | { type: "clip/range"; id: string; inMs: number; outMs: number; checkpoint: boolean }
  | { type: "history/undo" }
  | { type: "history/redo" }
  | { type: "project/reset" }
  | { type: "project/load"; clips: Clip[] };

let seq = 0;
function nextClipId(): string {
  seq += 1;
  return `c_${Date.now().toString(36)}_${seq}`;
}

/** 把一次改动记入历史栈，返回新状态 */
function commit(state: ProjectState, clips: Clip[], selectedId: string | null = state.selectedId): ProjectState {
  return {
    clips,
    selectedId,
    past: [...state.past, state.clips].slice(-MAX_HISTORY),
    future: [],
  };
}

/** 选中项失效时回退到最近的相邻片段 */
function fallbackSelection(clips: Clip[], removedIndex: number): string | null {
  if (clips.length === 0) return null;
  const idx = Math.min(removedIndex, clips.length - 1);
  return clips[idx].id;
}

export function projectReducer(state: ProjectState, action: ProjectAction): ProjectState {
  switch (action.type) {
    case "clip/add": {
      const { source, index } = action;
      if (source.error || source.durationMs <= 0) return state;
      const clip: Clip = {
        id: nextClipId(),
        sourcePath: source.path,
        fileName: source.fileName,
        inMs: 0,
        outMs: source.durationMs,
        sourceDurationMs: source.durationMs,
        meta: toSourceMeta(source),
      };
      const clips = insertClipAt(state.clips, clip, index ?? state.clips.length);
      return commit(state, clips, clip.id);
    }

    case "clip/insert": {
      const clip: Clip = { ...action.clip, id: nextClipId() };
      const clips = insertClipAt(state.clips, clip, action.index ?? state.clips.length);
      return commit(state, clips, clip.id);
    }

    case "clip/move": {
      const clips = moveClipTo(state.clips, action.id, action.insertIndex);
      if (clips === state.clips) return state;
      return commit(state, clips);
    }

    case "clip/remove": {
      const idx = state.clips.findIndex((c) => c.id === action.id);
      if (idx < 0) return state;
      const clips = state.clips.filter((c) => c.id !== action.id);
      const selectedId =
        state.selectedId === action.id ? fallbackSelection(clips, idx) : state.selectedId;
      return commit(state, clips, selectedId);
    }

    case "clip/duplicate": {
      const idx = state.clips.findIndex((c) => c.id === action.id);
      if (idx < 0) return state;
      const source = state.clips[idx];
      const copy: Clip = { ...source, id: nextClipId() };
      const clips = insertClipAt(state.clips, copy, idx + 1);
      return commit(state, clips, copy.id);
    }

    case "clip/select": {
      if (state.selectedId === action.id) return state;
      return { ...state, selectedId: action.id };
    }

    case "clip/range": {
      const idx = state.clips.findIndex((c) => c.id === action.id);
      if (idx < 0) return state;
      const current = state.clips[idx];
      // 单次只调整一个边界，各自按当前另一端约束，不会互相越界
      const inMs = clampIn(current, action.inMs);
      const outMs = clampOut(current, action.outMs);
      if (inMs === current.inMs && outMs === current.outMs) return state;
      const updated: Clip = { ...current, inMs, outMs };
      const clips = state.clips.map((c, i) => (i === idx ? updated : c));
      if (!action.checkpoint) return { ...state, clips };
      return commit(state, clips);
    }

    case "history/undo": {
      if (state.past.length === 0) return state;
      const previous = state.past[state.past.length - 1];
      const exists = state.selectedId && previous.some((c) => c.id === state.selectedId);
      return {
        clips: previous,
        selectedId: exists ? state.selectedId : null,
        past: state.past.slice(0, -1),
        future: [state.clips, ...state.future].slice(0, MAX_HISTORY),
      };
    }

    case "history/redo": {
      if (state.future.length === 0) return state;
      const next = state.future[0];
      const exists = state.selectedId && next.some((c) => c.id === state.selectedId);
      return {
        clips: next,
        selectedId: exists ? state.selectedId : null,
        past: [...state.past, state.clips].slice(-MAX_HISTORY),
        future: state.future.slice(1),
      };
    }

    case "project/reset": {
      return initialProjectState;
    }

    case "project/load": {
      // 打开工程/恢复自动保存：清空历史栈，避免跨工程撤销
      return { clips: action.clips, selectedId: null, past: [], future: [] };
    }

    default:
      return state;
  }
}
