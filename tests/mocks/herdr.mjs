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
};

// Herdr host calls do nothing inside render; the tests' render() sets this flag, and these throw.
const host = (fn) => (...a) => { if (globalThis.__rendering) throw new Error("host call during render"); return fn(...a); };

export const spaces = () => H.spaces;
export const panes = () => H.panes ?? [];
export const run = host((name, args) => { (H.runs ??= []).push([name, args]); return null; });
// Tests run with creating and editing allowed unless a test sets them false.
export const props = () => ({ allow_create: true, allow_edit: true, ...H.props });
export const home = () => H.home;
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
export const theme = () => new Proxy({}, { get: () => "#888888" });
export const settings = () => ({ font_family: "Mono" });

const store = new Map();
globalThis.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => store.set(k, String(v)),
  removeItem: (k) => store.delete(k),
  clear: () => store.clear(),
};
