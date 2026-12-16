/**
 * 时间工具：内部统一使用毫秒整数，对外按需格式化为时钟 / 精确时码。
 */

/** 00:00 或 00:00:00（满 1 小时才显示小时位），用于素材列表与总时长 */
export function formatClock(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  return h > 0 ? `${pad(h)}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

/** HH:MM:SS.mmm，用于精确时码显示 */
export function formatPrecise(ms: number): string {
  const value = Math.max(0, Math.round(ms));
  const h = Math.floor(value / 3_600_000);
  const m = Math.floor((value % 3_600_000) / 60_000);
  const s = Math.floor((value % 60_000) / 1000);
  const milli = value % 1000;
  const pad = (n: number, len = 2) => String(n).padStart(len, "0");
  return `${pad(h)}:${pad(m)}:${pad(s)}.${pad(milli, 3)}`;
}

/** 解析 HH:MM:SS.mmm / MM:SS.mmm / SS.mmm，非法输入返回 null */
export function parsePrecise(text: string): number | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  const parts = trimmed.split(":");
  if (parts.length > 3) return null;

  let total = 0;
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    if (!/^\d+(\.\d+)?$/.test(part)) return null;
    const isSeconds = i === parts.length - 1;
    const value = Number(part);
    total += isSeconds ? value * 1000 : value * (i === parts.length - 2 ? 60_000 : 3_600_000);
  }
  return Math.round(total);
}
