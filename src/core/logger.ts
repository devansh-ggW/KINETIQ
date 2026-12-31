export const LOG_LEVELS = ['debug', 'info', 'warn', 'error'] as const;
export type LogLevel = (typeof LOG_LEVELS)[number];
export type Logger = Record<LogLevel, (message: string, fields?: Record<string, unknown>) => void>;

/** One JSON object per line, on stderr. Never pass secrets or request bodies. */
export function createLogger(
  min: LogLevel,
  write: (line: string) => void = (l) => void process.stderr.write(l + '\n'),
): Logger {
  const at = (level: LogLevel) => (message: string, fields: Record<string, unknown> = {}) => {
    if (LOG_LEVELS.indexOf(level) < LOG_LEVELS.indexOf(min)) return;
    write(JSON.stringify({ ...fields, time: new Date().toISOString(), level, message }));
  };
  return { debug: at('debug'), info: at('info'), warn: at('warn'), error: at('error') };
}
