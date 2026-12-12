import { describe, expect, test } from "bun:test";
import { formatRelativeTime } from "@/lib/time";

describe("formatRelativeTime", () => {
  const now = new Date(2026, 11, 12, 10, 30, 0).getTime();

  test("1 分钟内显示刚刚", () => {
    expect(formatRelativeTime(new Date(now - 20_000).toISOString(), now)).toBe("刚刚");
  });

  test("1 小时内显示分钟数", () => {
    expect(formatRelativeTime(new Date(now - 5 * 60_000).toISOString(), now)).toBe("5 分钟前");
  });

  test("当天更早显示今天 + 时分", () => {
    expect(formatRelativeTime(new Date(2026, 11, 12, 8, 5).toISOString(), now)).toBe("今天 08:05");
  });

  test("昨天显示昨天 + 时分", () => {
    expect(formatRelativeTime(new Date(2026, 11, 11, 22, 10).toISOString(), now)).toBe("昨天 22:10");
  });

  test("同年更早显示月日 + 时分", () => {
    expect(formatRelativeTime(new Date(2026, 2, 5, 9, 0).toISOString(), now)).toBe("3月5日 09:00");
  });

  test("跨年显示完整年月日 + 时分", () => {
    expect(formatRelativeTime(new Date(2025, 11, 31, 23, 59).toISOString(), now)).toBe(
      "2025年12月31日 23:59",
    );
  });

  test("无效或缺失时间返回 null", () => {
    expect(formatRelativeTime(undefined, now)).toBeNull();
    expect(formatRelativeTime("not-a-date", now)).toBeNull();
  });
});
