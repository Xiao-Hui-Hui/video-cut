import { describe, expect, it } from "vitest";
import { formatClock, formatPrecise, parsePrecise } from "./timecode";

describe("formatClock", () => {
  it("未满一小时只显示分秒", () => {
    expect(formatClock(0)).toBe("00:00");
    expect(formatClock(65_000)).toBe("01:05");
  });

  it("满一小时显示时分秒", () => {
    expect(formatClock(3_665_000)).toBe("01:01:05");
  });
});

describe("formatPrecise", () => {
  it("补零到 HH:MM:SS.mmm", () => {
    expect(formatPrecise(0)).toBe("00:00:00.000");
    expect(formatPrecise(3_723_004)).toBe("01:02:03.004");
  });
});

describe("parsePrecise", () => {
  it("支持时码与秒数两种输入", () => {
    expect(parsePrecise("00:00:05.250")).toBe(5250);
    expect(parsePrecise("1:02.5")).toBe(62_500);
    expect(parsePrecise("12.5")).toBe(12_500);
  });

  it("与 formatPrecise 互为逆运算", () => {
    for (const ms of [0, 100, 59_999, 3_600_000, 7_359_123]) {
      expect(parsePrecise(formatPrecise(ms))).toBe(ms);
    }
  });

  it("非法输入返回 null", () => {
    expect(parsePrecise("")).toBeNull();
    expect(parsePrecise("abc")).toBeNull();
    expect(parsePrecise("1:2:3:4")).toBeNull();
    expect(parsePrecise("1::2")).toBeNull();
    expect(parsePrecise("-1:00")).toBeNull();
  });
});
