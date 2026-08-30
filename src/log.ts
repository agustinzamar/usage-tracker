// Minimal safe logger. Never logs secrets: callers must pass only safe strings.
// Uses stderr so stdout stays clean for any future machine parsing if needed.

export type LogLevel = "debug" | "info" | "warn" | "error";

const LEVEL_ORDER: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
};

const rawLevel = process.env.UT_LOG_LEVEL?.toLowerCase();
const mappedLevel = rawLevel ? LEVEL_ORDER[rawLevel as LogLevel] : undefined;
const threshold: number = mappedLevel ?? LEVEL_ORDER.info;

function emit(level: LogLevel, msg: string): void {
  if (LEVEL_ORDER[level] < threshold) return;
  const ts = new Date().toISOString();
  const line = `${ts} [${level.toUpperCase()}] ${msg}`;
  if (level === "error" || level === "warn") {
    console.error(line);
  } else {
    console.log(line);
  }
}

export const log = {
  debug: (msg: string) => emit("debug", msg),
  info: (msg: string) => emit("info", msg),
  warn: (msg: string) => emit("warn", msg),
  error: (msg: string) => emit("error", msg),
};
