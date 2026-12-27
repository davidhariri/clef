function entry(level: string, message: string) {
  return `${new Date().toISOString()} ${level} ${message}`;
}

function cause(error: unknown) {
  return error instanceof Error ? error.name : typeof error;
}

export function logInfo(message: string) {
  console.info(entry("info", message));
}

export function logWarning(message: string, error?: unknown) {
  console.warn(entry("warn", error === undefined ? message : `${message}: ${cause(error)}`));
}
