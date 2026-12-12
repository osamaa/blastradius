/**
 * The package is type-checked without the DOM and Node libraries (the engine
 * must not reach for either). The Forge backend needs only these two globals
 * from the runtime, declared here by hand.
 */
declare function setTimeout(callback: () => void, ms: number): unknown;
declare const console: {
  log(...args: unknown[]): void;
  warn(...args: unknown[]): void;
  error(...args: unknown[]): void;
};
