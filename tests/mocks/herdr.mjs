// The `herdr` module, driven by tests through `H`. exec and the file functions are real by default
// (writeTextFile keeps Herdr's compare-and-swap contract); tests replace them to control timing.
import { execFile } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";

export const H = {
  spaces: [], props: {}, home: "/nonexistent-home",
  // Like Herdr: rejects when the program can't start, else resolves with its exit code and output.
  exec: (command, args, options = {}) => new Promise((resolve, reject) => {
    execFile(command, args, { cwd: options.cwd, encoding: "utf8", maxBuffer: 8 << 20 }, (err, stdout, stderr) => {
      if (err && typeof err.code !== "number") reject(err);
      else resolve({ code: err ? err.code : 0, stdout, stderr });
    });
  }),
  read: async (path) => { try { return await readFile(path, "utf8"); } catch (e) { if (e.code === "ENOENT") return null; throw e; } },
  write: async (path, text, expected) => {
    const now = await H.read(path);
    if (now !== expected) throw new Error("`herdr.writeTextFile`: The file changed outside Herdr. Reload before saving; your draft is still here.");
    await writeFile(path, text);
  },
  watches: [],
  appHome: "/nonexistent-app-home", checking: false, focused: null, window: null,
};
// Back to a clean slate; each test's beforeEach calls this.
export function reset() {
  Object.assign(H, { spaces: [], panes: [], runs: [], props: {}, watches: [], checking: false, focused: null, window: null, zoom: 1, sets: 0 });
  H.shared.clear(); stores.clear();
}

// Herdr host calls do nothing inside render; the tests' render() sets this flag, and these throw.
const host = (fn) => (...a) => { if (globalThis.__rendering) throw new Error("host call during render"); return fn(...a); };

export const spaces = () => H.spaces;
export const panes = () => H.panes ?? [];
export const run = host((name, args) => { (H.runs ??= []).push([name, args]); return null; });
// Tests run with creating and editing allowed unless a test sets them false.
export const props = () => ({ allow_create: true, allow_edit: true, ...H.props });
export const home = () => H.home;
export const appHome = () => H.appHome;
export const checking = () => H.checking;
export const focused = () => H.focused;
export const window = () => H.window;
export const exec = host((...a) => H.exec(...a));
export const readTextFile = host((path) => H.read(path));
export const writeTextFile = host((path, text, expected) => H.write(path, text, expected));
export const watchFolder = host(watch);
function watch(dir) {
  let resolve;
  const p = new Promise((r) => { resolve = r; });
  const w = Object.assign(p, { dir, cancelled: false, fire: (paths = [dir]) => resolve(paths), cancel() { w.cancelled = true; resolve([]); } });
  H.watches.push(w);
  return w;
}
// The tokens herdr.d.ts documents above theme(); anything else is a typo that Herdr would render as no color.
const TOKENS = new Set(["background", "surface", "canvas", "chrome", "popover", "raised", "hover", "selected", "border", "input",
  "foreground", "muted", "dim", "accent", "accent_foreground", "solid", "solid_foreground", "selection", "working", "blocked",
  "done", "idle", "unknown", ...Array.from({ length: 16 }, (_, i) => `ansi${i}`)]);
export const theme = () => new Proxy({}, { get: (_t, k) => {
  if (typeof k === "string" && !TOKENS.has(k)) throw new Error(`theme(): unknown token ${k}`);
  return "#888888";
} });
export const settings = () => ({ font_family: "Mono", zoom: H.zoom });

// Like Herdr: one shared state for every copy (unset is null, values copied, plain data only), and one
// localStorage store per props value. Tests switch copies' stores by setting H.props.
H.shared = new Map();
export const shared = (k) => (H.shared.has(k) ? structuredClone(H.shared.get(k)) : null);
export const setShared = (k, v) => { H.shared.set(k, structuredClone(v ?? null)); H.sets++; return null; };
const stores = new Map();
const store = () => { const k = JSON.stringify(H.props ?? null); if (!stores.has(k)) stores.set(k, new Map()); return stores.get(k); };
globalThis.localStorage = {
  // Herdr 0.1.20 returns undefined for a missing key (gpui-kit.d.ts declares string | null): test the real one.
  getItem: (k) => (store().has(k) ? store().get(k) : undefined),
  setItem: (k, v) => store().set(k, String(v)),
  removeItem: (k) => store().delete(k),
  clear: () => store().clear(),
};
