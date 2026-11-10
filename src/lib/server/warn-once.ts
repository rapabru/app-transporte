// Process-wide "log once" helper. The registry lives on globalThis because in
// development each route may be bundled with its own copy of this module.
const g = globalThis as { __warnedOnce?: Set<string> };

/** Prints `message` with console.warn the first time `key` is seen in this process. */
export function warnOnce(key: string, message: string): void {
  const seen = (g.__warnedOnce ??= new Set<string>());
  if (seen.has(key)) return;
  seen.add(key);
  console.warn(message);
}

/** Test hook: forget which warnings were already printed. */
export function resetWarnOnce(): void {
  g.__warnedOnce = new Set();
}
