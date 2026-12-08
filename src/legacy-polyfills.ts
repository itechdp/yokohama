// Built-ins missing from old Android WebViews (factory WebView 79 on Android 10
// tablets that never got an update). Syntax is lowered by `build.target` in
// vite.config.ts; this file covers runtime APIs that a dependency calls without
// checking first. Each one is only added when the browser lacks it, so newer
// browsers keep their own. Imported before anything else in main.tsx.

// Array/String/TypedArray.prototype.at: Chrome 92+. Used by a PNG decoder in
// the export libraries (`frames.at(-1)`).
function at<T>(this: ArrayLike<T>, index: number): T | undefined {
  const length = this.length;
  let i = Math.trunc(index) || 0;
  if (i < 0) i += length;
  return i < 0 || i >= length ? undefined : this[i];
}

const TypedArray = Object.getPrototypeOf(Uint8Array);
for (const proto of [Array.prototype, String.prototype, TypedArray.prototype]) {
  if (!("at" in proto)) {
    Object.defineProperty(proto, "at", { value: at, writable: true, configurable: true });
  }
}

export {};
