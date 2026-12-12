// 面向界面的时间格式化：短时间内用相对说法，久远时间退回具体日期，
// 比裸 ISO / "MM-DD HH:mm" 更容易一眼判断"多久以前"。

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

function pad(n: number): string {
  return String(n).padStart(2, "0");
}

function sameDay(a: Date, b: Date): boolean {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}

/**
 * 把 ISO 时间格式化成更直观的展示文本。
 *
 * 规则：1 分钟内「刚刚」；1 小时内「N 分钟前」；当天「今天 HH:mm」；
 * 昨天「昨天 HH:mm」；今年「M月D日 HH:mm」；更早带年份。
 *
 * @param iso ISO 8601 时间字符串。
 * @param now 当前时间戳（测试可注入，缺省取系统时间）。
 * @returns 展示文本；无效时间返回 `null`。
 */
export function formatRelativeTime(iso: string | undefined, now: number = Date.now()): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;

  const nowDate = new Date(now);
  const diff = now - d.getTime();
  const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;

  // 未来时间（时钟偏差）按「刚刚」处理，避免出现负数分钟。
  if (diff < MINUTE) return "刚刚";
  if (diff < HOUR) return `${Math.floor(diff / MINUTE)} 分钟前`;
  if (sameDay(d, nowDate)) return `今天 ${hm}`;

  const yesterday = new Date(nowDate);
  yesterday.setDate(yesterday.getDate() - 1);
  if (sameDay(d, yesterday)) return `昨天 ${hm}`;

  if (d.getFullYear() === nowDate.getFullYear()) {
    return `${d.getMonth() + 1}月${d.getDate()}日 ${hm}`;
  }
  return `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日 ${hm}`;
}

/**
 * 完整时间（悬停提示用）。
 *
 * @param iso ISO 8601 时间字符串。
 * @returns 本地化完整时间；无效时间返回 `undefined`。
 */
export function formatFullTime(iso: string | undefined): string | undefined {
  if (!iso) return undefined;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? undefined : d.toLocaleString();
}
