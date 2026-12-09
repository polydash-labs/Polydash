/** Five-field cron (minute hour day-of-month month day-of-week), local time. */

export interface CronParts {
  minute: string;
  hour: string;
  dayOfMonth: string;
  month: string;
  dayOfWeek: string;
}

export function parseCron(expression: string): CronParts {
  const fields = expression.trim().split(/\s+/);
  if (fields.length !== 5) throw new Error("Cron needs 5 fields: minute hour day month weekday.");
  for (const field of fields) {
    if (!/^(\*|\d+|\d+-\d+)(\/\d+)?(,(\*|\d+|\d+-\d+)(\/\d+)?)*$/.test(field)) {
      throw new Error(`Invalid cron field "${field}".`);
    }
  }
  return {
    minute: fields[0],
    hour: fields[1],
    dayOfMonth: fields[2],
    month: fields[3],
    dayOfWeek: fields[4],
  };
}

export function cronMatches(expression: string, date: Date): boolean {
  const parts = parseCron(expression);
  const minute = date.getMinutes();
  const hour = date.getHours();
  const day = date.getDate();
  const month = date.getMonth() + 1;
  const weekday = date.getDay();
  if (!fieldMatches(parts.minute, minute, 0, 59)) return false;
  if (!fieldMatches(parts.hour, hour, 0, 23)) return false;
  if (!fieldMatches(parts.month, month, 1, 12)) return false;
  const dayRestricted = parts.dayOfMonth !== "*";
  const weekRestricted = parts.dayOfWeek !== "*";
  const dayOk = fieldMatches(parts.dayOfMonth, day, 1, 31);
  const weekOk = fieldMatches(parts.dayOfWeek, weekday, 0, 6);
  if (dayRestricted && weekRestricted) return dayOk || weekOk;
  return dayOk && weekOk;
}

export function routineDue(input: { cron: string; lastRunAt: number | null; enabled: boolean }, now: Date): boolean {
  if (!input.enabled) return false;
  if (!cronMatches(input.cron, now)) return false;
  if (input.lastRunAt == null) return true;
  const last = new Date(input.lastRunAt);
  return (
    last.getFullYear() !== now.getFullYear() ||
    last.getMonth() !== now.getMonth() ||
    last.getDate() !== now.getDate() ||
    last.getHours() !== now.getHours() ||
    last.getMinutes() !== now.getMinutes()
  );
}

function fieldMatches(field: string, value: number, min: number, max: number): boolean {
  return field.split(",").some((piece) => pieceMatches(piece, value, min, max));
}

/** Plain-language schedules. The picker builds the cron; the UI never shows a cron field unless the user picks "Custom". */

export type SchedulePattern = "daily" | "weekdays" | "weekends";

const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

export function formatTime12h(hour: number, minute: number): string {
  const period = hour < 12 ? "AM" : "PM";
  const twelve = hour % 12 || 12;
  return `${twelve}:${String(minute).padStart(2, "0")} ${period}`;
}

/** Build a five-field cron from a plain schedule pick and a "HH:MM" time. */
export function buildCron(pattern: SchedulePattern, time: string): string {
  const [rawHour, rawMinute] = time.split(":").map(Number);
  const hour = Number.isInteger(rawHour) && rawHour >= 0 && rawHour <= 23 ? rawHour : 8;
  const minute = Number.isInteger(rawMinute) && rawMinute >= 0 && rawMinute <= 59 ? rawMinute : 0;
  const dayOfWeek = pattern === "daily" ? "*" : pattern === "weekdays" ? "1-5" : "0,6";
  return `${minute} ${hour} * * ${dayOfWeek}`;
}

/** Describe a cron in the same plain words the picker uses. Falls back to the raw cron when it does not match a known pattern. */
export function describeCron(cron: string): string {
  let parts: CronParts;
  try {
    parts = parseCron(cron);
  } catch {
    return `On schedule ${cron}`;
  }
  const minute = Number(parts.minute);
  const hour = Number(parts.hour);
  if (!Number.isInteger(minute) || !Number.isInteger(hour) || minute < 0 || minute > 59 || hour < 0 || hour > 23) {
    return `On schedule ${cron}`;
  }
  if (parts.dayOfMonth !== "*" || parts.month !== "*") return `On schedule ${cron}`;
  const time = formatTime12h(hour, minute);
  if (parts.dayOfWeek === "*") return `Every day at ${time}`;
  if (parts.dayOfWeek === "1-5") return `Weekdays at ${time}`;
  if (parts.dayOfWeek === "0,6" || parts.dayOfWeek === "6,0") return `Weekends at ${time}`;
  const single = Number(parts.dayOfWeek);
  if (Number.isInteger(single) && single >= 0 && single <= 6) return `Every ${WEEKDAYS[single]} at ${time}`;
  return `On schedule ${cron}`;
}

function pieceMatches(piece: string, value: number, min: number, max: number): boolean {
  const [rangePart, stepPart] = piece.split("/");
  const step = stepPart ? Number(stepPart) : 1;
  if (!Number.isInteger(step) || step <= 0) return false;
  let start = min;
  let end = max;
  if (rangePart !== "*") {
    if (rangePart.includes("-")) {
      const [from, to] = rangePart.split("-").map(Number);
      start = from;
      end = to;
    } else {
      start = Number(rangePart);
      end = start;
    }
  }
  if (value < start || value > end) return false;
  return (value - start) % step === 0;
}
