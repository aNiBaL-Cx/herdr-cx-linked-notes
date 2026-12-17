import { View, div, svg, image } from "gpui-kit";
import { v_flex, h_flex, TextView, Editor, EditorState, InputState, Input } from "gpui-base";
import { spaces, panes, run, exec, readTextFile, writeTextFile, watchFolder, theme, settings, props, home, appHome, checking, focused, window, shared, setShared } from "herdr";

// CX Linked Notes: the Markdown notes linked to the active space by name, from a notes folder: every .md
// under a folder named after it, plus notes named after it anywhere else in the folder. Viewed as
// Markdown, edited in place, optionally opened in Obsidian, Zed, VS Code or with a custom command.
//
// Notes folder: props.vault (keys.json: pane.split {mod: "cx-linked-notes", props: {vault: "~/notes"}}),
// else the nearest notes/ folder above the terminal's folder.
// Context: the focused terminal of the active space, remembered per space while focus is elsewhere
// (this pane included); else a terminal in the focused tab, then any tab; else the space folder.
// Name: an ID such as ABC-123 from the terminal's folder, its branch or the space name; else the
// worktree folder name, else the branch's last segment (feature/csv-export -> csv-export). A folder
// with no name (/tmp) keeps the space's last names, else the space folder's.
// Remote spaces are not supported.
//
// No notes yet: Create writes <name>.md, <name>/index.md (props.new_as "folder") or <name>/<name>-index.md
// ("index") in props.new_in
// (a folder inside the notes folder), from props.template ({{title}}, {{date}}) or a plain heading.
//
// Settings (the panel's Settings button) are saved per project (its git repository, else the space
// folder) in Herdr's shared state, so every Notes panel of the project sees them whatever its props,
// and override the same props. Settings saved in localStorage by older versions are imported once.
// Creating and editing notes are off unless allow_create / allow_edit is true: another app may write
// the same file at the same time.
//
// Images: TextView.markdown draws none, and image() only reads paths under Herdr's own folder. So the note is
// split around its images, and each image found in the notes folder gets a symlink in IMAGES. Remote images
// are never fetched: they become links.
//
// Unsaved edits never vanish: saves are compare-and-swap (writeTextFile's expected text), navigation
// waits for a clean save, a context change waits while an editor, a conflict or the settings form
// is open (Switch moves on after saving), and an edit the panel must drop (pane close) is kept as a
// draft in localStorage and offered again when its note reopens.

const MOD = "cx-linked-notes", TITLE = "Linked Notes";
const ID = /[A-Z][A-Z0-9]+-\d+/;
const MAIN = new Set(["main", "master", "develop", "HEAD"]);
const SKIP = new Set([".git", ".trash", ".obsidian"]);
// A path for people to read: the home folder as ~.
const tilde = (path) => (path === home() || path.startsWith(`${home()}/`) ? `~${path.slice(home().length)}` : path);
// Herdr's shipped workspace-chrome mod carries these Lucide icons.
const icon = (name, size = 13) => svg(`mods/workspace-chrome/${name}.svg`).size(size).flex_none();

// Image types shown. Obsidian's other two are refused: Herdr 0.1.21 draws nothing for AVIF, and an SVG can
// make it read any file by absolute path.
const DRAWN = ["png", "jpg", "jpeg", "gif", "webp", "bmp"], REFUSED = ["avif", "svg"];
const IMAGES = "data/cx-linked-notes/images"; // under appHome()
const MAX_PICTURES = 50, OVER = `Image not shown, over ${MAX_PICTURES} in this note`; // the body is not virtualised
const IMAGE_FILE = new RegExp(`\\.(${DRAWN.join("|")})$`, "i"), LINK_NAME = new RegExp(`^\\d+-\\d+-\\d+\\.(${DRAWN.join("|")})$`, "i");
const MAX_IMAGE = 20 * 1024 * 1024;
const PRUNE = "\\( -name .git -o -name .trash -o -name .obsidian \\) -prune -o -type f";

// $1 vault ("" = the nearest notes/ above $2), $2 space folder. Prints the vault's physical path, then
// every .md under it, each NUL-terminated. Never follows symlinks inside the vault. Names are matched
// in JS, so nothing from the space reaches the shell source. Exit 3: no notes/ above $2; 4: no vault;
// 5: find hit an error (permissions), output still valid.
export const FIND = `
v=$1
if [ -z "$v" ]; then
  d=$(cd -P -- "$2" 2>/dev/null && pwd) || exit 3
  until [ -d "$d/notes" ]; do [ "$d" = / ] && exit 3; d=$(dirname "$d"); done
  v=$d/notes
fi
v=$(cd -P -- "$v" 2>/dev/null && pwd) || exit 4
printf '%s\\0' "$v"
find "$v" ${PRUNE} -name '*.md' -print0 || exit 5
`;

// $1 notes folder. Prints every image under it, NUL-terminated, with FIND's rules.
const FIND_IMAGES = `find "$1" ${PRUNE} \\( ${DRAWN.map((e) => `-iname '*.${e}'`).join(" -o ")} \\) -print0`;

// $1 IMAGES, $2 largest size in bytes, then image paths. Prints one line for each: the name of its symlink in
// $1, or "big" or "gone". The name holds checksums of the path and of the content: Herdr may keep an image it
// loaded from a path, so a changed image needs a new one. Links over 30 days old go; an open note makes its own again.
const LINK = `
mkdir -p -- "$1" && cd -- "$1" || exit 3
max=$2; shift 2
find . -type l -mtime +30 -exec rm -f {} +
for p; do
  n=$(wc -c 2>/dev/null < "$p") || { echo gone; continue; }
  [ "$n" -le "$max" ] || { echo big; continue; }
  a=$(printf %s "$p" | cksum); b=$(cksum < "$p") || { echo gone; continue; }
  l=\${a%% *}-\${b%% *}-$((n)).\${p##*.}
  [ -L "$l" ] || ln -s -- "$p" "$l" 2>/dev/null || [ -L "$l" ] || exit 4
  echo "$l"
done
`;

// Settings the panel can edit, with what an empty field means.
export const FIELDS = [
  ["vault", "Notes folder", "the nearest notes/ folder above the space", "folder"],
  ["new_in", "New notes in", "the notes folder itself", "folder-plus"],
  ["template", "Template", "none: the note starts with # <name>", "file-text"],
  ["open_command", "Command", "for example: open -a Cursor {path}", "terminal"], // shown only with open_with "custom"
];

// open_with values and their names; anything else means the first. Then the command that opens the note at `path`
// (absolute), run without a shell. On macOS `open -a` finds an app that has no command on PATH.
export const APPS = [["obsidian", "Obsidian"], ["zed", "Zed"], ["vscode", "VS Code"], ["custom", "Custom"]];
export const app = (p) => APPS.find(([k]) => k === p.open_with) ?? APPS[0];
export function openArgv(p, path, mac) {
  switch (app(p)[0]) {
    case "zed": return mac ? ["open", "-a", "Zed", path] : ["zed", path];
    case "vscode": return mac ? ["open", "-a", "Visual Studio Code", path] : ["code", path];
    case "custom": return customArgv(p.open_command ?? "", path);
    default: return [mac ? "open" : "xdg-open", `obsidian://open?path=${encodeURIComponent(path)}`];
  }
}

// Splits a custom command at whitespace; "…" and '…' keep words together. No escapes, variables or globs. A leading ~
// is the home folder. {path} is replaced after the split, so a path never becomes more than its own argument.
function customArgv(command, path) {
  const word = /(?:"[^"]*"|'[^']*'|[^\s"'])+/g, words = command.match(word) ?? [];
  if (!command.includes("{path}")) throw new Error("set a command that contains {path} in Settings");
  if (command.replace(word, "").trim()) throw new Error("the command has an unclosed quote");
  return words.map((w) => w.replace(/"([^"]*)"|'([^']*)'/g, (_m, a, b) => a ?? b).replace(/^~(?=\/|$)/, () => home()).replaceAll("{path}", () => path));
}

// The old project of a space folder: the repo above /.worktrees/, else the folder itself. It still keys
// the legacy localStorage settings (`settings:<project>`).
export const project = (folder) => (folder.includes("/.worktrees/") ? folder.slice(0, folder.indexOf("/.worktrees/")) : folder);

// The project a local folder belongs to, {id} or {error}: its git repository's common dir (minus /.git
// unless bare), so every worktree of a repo shares it wherever it lives; a folder git confirms is in no
// repository ("not a git repository") is its own project. Accepted only on exit 0 with one absolute path:
// git < 2.31 echoes the unknown --path-format flag. Any other failure is {error}: not cached, no migration.
// LC_ALL=C keeps git's message in English. Git prints physical paths. About 10 ms: resolve it in load and
// cache it, never in render.
export async function identity(folder) {
  let r;
  try { r = await exec("env", ["LC_ALL=C", "git", "-C", folder, "rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd: home() }); }
  catch (e) { return { error: errorText(e) }; }
  const out = r.stdout.trim();
  if (r.code === 0 && out.startsWith("/") && !out.includes("\n")) return { id: out.endsWith("/.git") ? out.slice(0, -5) : out };
  if (r.code !== 0 && r.stderr.includes("not a git repository")) return { id: folder };
  return { error: r.stderr.trim().split("\n")[0] || (r.code ? `git exit ${r.code}` : `unexpected git output: ${out.split("\n")[0]}`) };
}

// The shared-state key of a project's settings, {settings, legacy}: `legacy` is the raw localStorage
// string first imported, so a store holding that same old value doesn't report a conflict after an edit.
export const settingsKey = (id) => `${MOD}.settings.v1:${id}`;
/** @returns {{ settings?: Record<string, any>, legacy?: string | null } | null} */
const stored = (id) => /** @type {any} */ (shared(settingsKey(id)));

const parse = (raw) => { try { const v = JSON.parse(raw); return v && typeof v === "object" ? v : null; } catch { return null; } };
// Whether legacy settings equal the shared ones, key by key. Settings saved before open_with and open_command
// existed lack them: that alone is no difference.
const same = (old, cur) => Boolean(cur) && [...new Set([...Object.keys(old), ...Object.keys(cur)])].every((k) =>
  (!(k in old) && ["open_with", "open_command"].includes(k)) || JSON.stringify(old[k]) === JSON.stringify(cur[k]));

// Where the nearest notes/ is looked up from, for the load key: a folder inside <repo>/.worktrees/<name>
// counts as that worktree (not the repo: a worktree may hold its own notes/), anything else as itself.
export const tree = (folder) => folder.match(/^.*?\/\.worktrees\/[^/]+/)?.[0] ?? folder;

// The active space on this machine and its folder (empty: home).
function here() {
  const s = spaces().find((s) => s.active);
  if (!s || s.machine) return null;
  return { s, folder: s.folder || home() };
}

// props, overridden by the settings saved from the panel for project `id` (null: not resolved yet).
// Read on every render, never cached on the copy: Herdr renders a copy again when focus, spaces or panes
// change, so a panel picks up another panel's save when it regains focus or its project changes (the
// load key holds the vault, so a changed vault reloads). A live probe showed setShared does not visibly
// re-render other copies; the 1 s context check (init) catches a changed vault, and other fields show at
// the next render. The form re-reads on open and save.
export function config(id) {
  return { ...strings(props()), ...strings(id ? stored(id)?.settings : null) };
}

// Drops a text field (FIELDS) whose value is not a string, so a hand-edited shared.json or
// props value can't break render; the props value, if any, then applies.
const strings = (o) => Object.fromEntries(Object.entries(o && typeof o === "object" ? o : {})
  .filter(([k, v]) => typeof v === "string" || !FIELDS.some(([f]) => f === k)));

// A settings value for people to read, for the stale-form notice.
const describe = (raw) => ((s) => [...FIELDS.filter(([k]) => k !== "open_command" || app(s)[0] === "custom").map(([k, label]) => `${label} ${s[k] ? tilde(s[k]) : "(default)"}`),
  `open with ${app(s)[1]}`, `create as ${s.new_as ?? "note"}`, `create ${s.allow_create === true ? "on" : "off"}`, `edit ${s.allow_edit === true ? "on" : "off"}`].join(", "))(strings(raw));

// Where the active space's context comes from, from Herdr's state only (no host calls). `last` maps a
// space id to the terminal last focused there, {pane} or a layout block's {cwd, machine}; this updates it.
// space.branch is never read: it follows focus and is null while a mod pane has it.
export function resolve({ space, panes, focused }, last) {
  const tabs = new Set(space.tabs.map((t) => t.id));
  const terms = panes.filter((p) => p.terminal && p.cwd && tabs.has(p.tab));
  const f = focused?.space === space.id ? focused : null;
  if (f?.terminal) {
    const p = f.pane && terms.find((x) => x.pane === f.pane);
    if (p) { last.set(space.id, { pane: p.pane }); return { cwd: p.cwd, branch: p.branch ?? null, from: "terminal" }; }
    if (!f.pane && f.cwd) { // a layout terminal block: no panes() entry, so no branch; `box/t3` is on machine box
      const block = { cwd: f.cwd, machine: f.terminal.includes("/") ? f.terminal.split("/")[0] : null };
      last.set(space.id, block);
      return { ...block, branch: null, from: "terminal" };
    }
  }
  const l = last.get(space.id), kept = l?.pane ? terms.find((p) => p.pane === l.pane) : l;
  if (kept) return { cwd: kept.cwd, branch: kept.branch ?? null, machine: kept.machine, from: "last terminal" };
  const seed = terms.find((p) => p.tab === f?.tab) ?? terms[0];
  if (seed) return { cwd: seed.cwd, branch: seed.branch ?? null, from: "tab terminal" };
  return { cwd: space.folder, branch: null, from: "space" };
}

// An ID from the folder (or its worktree), the branch or the space name; else the worktree folder,
// then the branch's last segment.
export function names(folder, branch, spaceName) {
  const base = folder.split("/").pop(), worktree = folder.split("/.worktrees/")[1]?.split("/")[0];
  const id = [base, worktree, branch, spaceName].map((x) => x?.match(ID)?.[0]).find(Boolean);
  return id ? [id] : [...new Set([worktree, branch && !MAIN.has(branch) ? branch.split("/").pop() : null].filter(Boolean))];
}

// What the panel shows for the active space. `last`, `memo` (space id -> last {names, folder}) and `ids`
// (space folder -> project identity) belong to one panel; `project` is null until load resolves it.
// The key leaves the folder out unless the notes/ folder depends on it, so a cd that keeps the names,
// or focus moving to this pane, never reloads.
export function subject(last = new Map(), memo = new Map(), ids = new Map()) {
  const s = spaces().find((s) => s.active);
  if (!s) return null;
  const c = resolve({ space: s, panes: panes(), focused: focused() }, last), machine = c.machine || s.machine;
  if (machine) return { remote: machine, key: JSON.stringify(["remote", machine]) };
  const space = s.folder || home(), proj = ids.get(space) ?? null, vault = (config(proj).vault ?? "").replace(/^~(?=\/|$)/, home());
  let folder = c.cwd || home(), found = names(folder, c.branch, s.name), hint = null;
  if (found.length) memo.set(s.id, { names: found, folder });
  else {
    ({ names: found, folder } = memo.get(s.id) ?? { names: names(s.folder || home(), null, s.name), folder: s.folder || home() });
    if (!found.length) return null;
    hint = `Showing notes for ${found.join(" or ")}: the terminal's folder has no task name.`;
  }
  return { names: found, folder, space, project: proj, vault, hint, key: JSON.stringify([vault, vault ? "" : tree(folder), found]) };
}

// A path find printed: inside the vault, a .md, no empty, dot or skipped segment.
export function inside(root, path) {
  return path.startsWith(root + "/") && path.endsWith(".md") &&
    path.slice(root.length + 1).split("/").every((s) => s && s !== "." && s !== ".." && !SKIP.has(s));
}

// Literal matches: a folder named `name` anywhere above the note, or a note named name.md, name-*, name_*, "name *".
export function match(name, root, paths) {
  return paths.filter((p) => {
    const segs = p.slice(root.length + 1).split("/"), file = segs.pop();
    return segs.includes(name) || file === `${name}.md` || ["-", "_", " "].some((c) => file.startsWith(name + c));
  });
}

// Index first, then the named folder's notes, then the rest; each labelled from where it lives.
export function arrange(name, paths) {
  const rank = (p) => (p.endsWith(`/${name}-index.md`) || p.endsWith(`/${name}/index.md`) ? 0 : p.includes(`/${name}/`) ? 1 : 2);
  return [...paths].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b)).map((path) => {
    const at = path.lastIndexOf(`/${name}/`);
    const label = (at >= 0 ? path.slice(at + name.length + 2) : path.split("/").pop()).replace(/\.md$/, "");
    return { path, label: label.replace(/[\u0000-\u001f\u007f]/g, "?") };
  });
}

export async function findNotes(t) {
  const r = await exec("sh", ["-c", FIND, "sh", t.vault, t.folder], { cwd: home() });
  if (r.code === 3) return { error: "No notes/ folder above this space: set props.vault in keys.json." };
  if (r.code === 4) return { error: `Notes folder not found: ${t.vault}` };
  const parts = r.stdout.split("\0");
  if (!parts[0] || (r.code !== 0 && r.code !== 5)) return { error: `Search failed: ${r.stderr.trim() || `exit ${r.code}`}` };
  const root = parts[0], paths = parts.slice(1, -1).filter((p) => inside(root, p));
  const incomplete = r.code === 5 || parts.at(-1) !== "" ? r.stderr.trim().split("\n")[0] || "output cut short" : null;
  for (const name of t.names) {
    const found = match(name, root, paths);
    if (found.length) return { root, name, files: arrange(name, found), incomplete };
  }
  return { root, files: [], incomplete };
}

// new_as values: the new note's path for `name`, relative to new_in.
export const SHAPES = { note: (n) => `${n}.md`, folder: (n) => `${n}/index.md`, index: (n) => `${n}/${n}-index.md` };
export const shape = (p, name) => (SHAPES[p.new_as] ?? SHAPES.note)(name);

// Where a new note for `name` goes, or null when props.new_in leaves the notes folder.
export function newNote(root, name, p) {
  const path = [root, p.new_in?.replace(/\/+$/, ""), shape(p, name)].filter(Boolean).join("/");
  const dir = path.slice(0, path.lastIndexOf("/"));
  return inside(root, path) && !/[\u0000-\u001f\u007f]/.test(path) ? { dir, path } : null;
}

// Obsidian's core template variables: {{title}} and {{date}} (YYYY-MM-DD, local time).
export function fill(template, title, now = new Date()) {
  const date = [now.getFullYear(), now.getMonth() + 1, now.getDate()].map((n) => String(n).padStart(2, "0")).join("-");
  return template.replaceAll("{{title}}", title).replaceAll("{{date}}", date);
}

export const frontmatter = /^---\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/;

// Code spans and escapes first, so an image inside one stays text; then ![[name|…]] and ![alt](dest "title").
const IMAGE = /\\.|(`+)(?!`).*?[^`]\1(?!`)|!\[\[([^\]|]+)((?:\|[^\]|]*)*)\]\]|!\[((?:\\.|[^\]\\])*)\]\(\s*(<[^>]*>|[^\s()]*(?:\([^\s()]*\)[^\s()]*)*)(?:\s+(?:"[^"]*"|'[^']*'))?\s*\)/g;
const SCHEME = /^[a-z][a-z0-9+.-]+:/i;
const decode = (s) => { try { return decodeURIComponent(s); } catch { return s; } };
const escape = (s) => s.replace(/[\\`*_{}[\]<>()#+!|~$]/g, "\\$&");

// An image match of IMAGE: {target, label, remote, w}, or null for anything else (code, ![[a note]]).
function picture([, , wiki, pipes, alt, dest]) {
  if (wiki === undefined && dest === undefined) return null;
  const parts = (wiki === undefined ? alt : pipes.slice(1)).split("|").map((x) => x.replace(/\\$/, "").trim());
  const size = parts.at(-1).match(/^(\d+)(?:x\d+)?$/);
  if (size) parts.pop();
  let target = wiki === undefined ? dest.replace(/^<|>$/g, "") : wiki.replace(/\\$/, "").trim();
  const remote = wiki === undefined && SCHEME.test(target) && !/^file:/i.test(target);
  if (!remote) target = wiki === undefined ? decode(target.replace(/^file:\/\/(localhost)?/i, "").replace(/[?#].*/, "")) : target.replace(/#.*/, "");
  if (wiki !== undefined && ![...DRAWN, ...REFUSED].includes(target.split(".").pop().toLowerCase())) return null;
  const name = /^data:/i.test(target) ? "embedded image" : target.split("/").pop() || target;
  return { target, remote, label: (parts.filter(Boolean).join(" ") || name).replace(/[\u0000-\u001f\u007f]/g, "?"), w: size ? Number(size[1]) : null };
}

// The note as a list of Markdown strings and pictures {src, label, w}. `images` maps a target to {src} or
// {error}; a target it lacks is still loading. An image alone on its line becomes a picture there. Within text, a
// list, a quote or a table its label stays, and the picture goes below, at the next line where a new TextView
// reads the rest the same: after a blank line, at a heading or at a list item, none of them indented. Each text
// starts with the note's link definitions ([ref]: url), which show nothing.
export function blocks(text, images = new Map()) {
  if (!text.includes("![")) return [text];
  let count = 0;
  const out = [], defs = []; let lines = [], held = [], fence = null, list = false, blank = true;
  const flush = () => { if (lines.some((l) => l.trim())) out.push(lines.join("\n")); out.push(...held); lines = []; held = []; };
  for (const line of text.split("\n")) {
    const mark = line.match(/^[ \t>]*(?:(?:[-*+]|\d+[.)])[ \t]+)*(`{3,}|~{3,})([^]*)$/), item = /^(?:[-*+]|\d+[.)])\s/.test(line);
    if (held.length && !fence && /^\S/.test(line) && (blank || item || /^#{1,6}\s/.test(line))) flush();
    if (fence) { if (mark?.[1].startsWith(fence) && !mark[2].trim()) fence = null; lines.push(line); blank = false; continue; }
    if (mark && !(mark[1][0] === "`" && mark[2].includes("`"))) { fence = mark[1]; lines.push(line); blank = false; continue; }
    if (/^ {0,3}\[[^\]^][^\]]*\]:\s*\S/.test(line)) defs.push(line);
    if (/^\S/.test(line)) list = item || (list && !blank);
    blank = !line.trim();
    // Over 10,000 characters a line stays as it is: IMAGE can take quadratic time.
    if (!line.includes("![") || line.length > 10_000 || (!list && /^(?: {4}|\t)/.test(line))) { lines.push(line); continue; }
    const found = [];
    const kept = line.replace(IMAGE, (...m) => {
      const p = picture(/** @type {any} */ (m));
      if (!p) return m[0];
      if (p.remote) return /^https?:/i.test(p.target) ? `[${escape(p.label)} ↗](<${p.target.replace(/[<>]/g, encodeURIComponent)}>)` : `*Image not shown: ${escape(p.label)}*`;
      const at = images.get(p.target);
      if (at?.error) return `*${at.error}: ${escape(p.label)}*`;
      if (at && ++count > MAX_PICTURES) return `*${OVER}: ${escape(p.label)}*`;
      if (at) found.push({ src: at.src, label: p.label, w: p.w });
      return at && /^\S/.test(line) ? `\0${escape(p.label)}\0` : escape(p.label);
    });
    held.push(...found);
    if (found.length && /^\S/.test(line) && !kept.replace(/\0[^\0]*\0/g, "").trim()) { flush(); blank = true; list = false; }
    else lines.push(kept.replaceAll("\0", ""));
  }
  flush();
  return defs.length && out.length > 1 ? out.map((b) => (typeof b === "string" ? `${defs.join("\n")}\n\n${b}` : b)) : out;
}

// The local images a note asks for.
export function targets(text) {
  const found = new Set();
  blocks(text, /** @type {any} */ ({ get: (target) => { found.add(target); } }));
  return [...found];
}

// The vault's image a target means, or undefined. Only a path `find` listed can come back, so nothing outside
// the vault. Like Obsidian: the note's folder, the vault's root, the attachment folder (./x: beside the note),
// then any image with that name or path ending, the note's folder first, then the shortest path.
export function resolveImage(target, note, root, attachments, files) {
  const fold = (s) => s.normalize("NFC").toLowerCase(), by = new Map(files.map((f) => [fold(f), f]));
  const dir = note.slice(0, note.lastIndexOf("/"));
  const join = (...parts) => { const o = []; for (const s of parts.join("/").split("/")) { if (s === "..") o.pop(); else if (s && s !== ".") o.push(s); } return `/${o.join("/")}`; };
  const folder = attachments?.startsWith("./") ? join(dir, attachments) : join(root, attachments ?? "");
  for (const p of [...(target.startsWith("/") ? [join(target)] : [join(dir, target)]), join(root, target), join(folder, target)]) {
    const hit = by.get(fold(p));
    if (hit) return hit;
  }
  const end = fold(join(target)), near = (f) => (f.startsWith(`${dir}/`) ? 0 : 1);
  return files.filter((f) => fold(f).endsWith(end)).sort((a, b) => near(a) - near(b) || a.length - b.length || a.localeCompare(b))[0];
}

// target -> {src} (a path for image()) or {error} for the images `text` asks for.
export async function findImages(text, note, root) {
  const wanted = targets(text), images = new Map();
  if (!wanted.length) return images;
  const r = await exec("sh", ["-c", FIND_IMAGES, "sh", root], { cwd: home() });
  const files = r.stdout.split("\0").slice(0, -1);
  const app = parse(await readTextFile(`${root}/.obsidian/app.json`).catch(() => null));
  const attachments = typeof app?.attachmentFolderPath === "string" ? app.attachmentFolderPath : null;
  const paths = new Map();
  for (const t of wanted) {
    const path = resolveImage(t, note, root, attachments, files);
    if (path && paths.size >= MAX_PICTURES) images.set(t, { error: OVER });
    else if (path) paths.set(t, path);
    else images.set(t, { error: REFUSED.includes(t.split(".").pop().toLowerCase()) ? "Image type not supported" : "Image not found" });
  }
  if (!paths.size) return images;
  const links = await exec("sh", ["-c", LINK, "sh", `${appHome()}/${IMAGES}`, String(MAX_IMAGE), ...paths.values()], { cwd: home() });
  const names = links.stdout.split("\n");
  [...paths.keys()].forEach((t, i) => {
    const name = links.code ? "" : names[i];
    images.set(t, name === "big" ? { error: "Image over 20 MB" } : name === "gone" ? { error: "Image not found" } : LINK_NAME.test(name) ? { src: `${IMAGES}/${name}` } : { error: "Could not load image" });
  });
  return images;
}

const drafts = {
  key: (path) => `draft:${path}`,
  get(path) { try { return JSON.parse(localStorage.getItem(this.key(path))); } catch { return null; } },
  set(path, base, value) { localStorage.setItem(this.key(path), JSON.stringify({ base, value })); },
  // Drops the draft, or only a draft holding `value` (a save of that value landed).
  drop(path, value) { if (value === undefined || this.get(path)?.value === value) localStorage.removeItem(this.key(path)); },
};

const errorText = (e) => e?.message ?? String(e);

export default class LinkedNotes extends View {
  // Never use an event cx after an await: async work runs in cx.spawn, whose cx may cross awaits.
  // `gen` counts space loads and `op` counts shown documents; a result applies only if its count is current.
  init(_props, cx) {
    this.gen = 0; this.op = 0; this.files = []; this.doc = null; this.last = new Map(); this.memo = new Map(); this.ids = new Map();
    // During init the terminal this pane was split from still has focus: resolving now remembers it.
    const t = this.current();
    this.key = this.seen = t?.key ?? null;
    cx.spawn((cx) => this.load(cx, t));
    // AGENTS.md says a focus change re-renders mods. With scripted focus changes on Herdr 0.1.20 the panel stayed
    // stale, possibly only because the window was in the background. Each second, compare the context key from cheap host reads; on a change, render handles it
    // (load, or the Switch notice while busy). No search per tick.
    if (!checking()) this.poll = cx.timer.every(1000, (cx) => {
      const key = this.current()?.key ?? null;
      if (key !== this.seen) { this.seen = key; cx.notify(); }
    });
  }

  current() { return subject(this.last, this.memo, this.ids); }

  // The active local space's project, from the cache only (render calls this).
  projectId() { return this.ids.get(here()?.folder); }

  // A space folder's project, cached per folder on this copy; the first time, this store's legacy
  // settings for it are adopted.
  // Null when git can't tell (this.idError says why): nothing cached, no migration, no marker; retried
  // on the next load or settings open.
  async identify(folder) {
    if (!this.ids.has(folder)) {
      const r = await identity(folder);
      if (!r.id) { this.idError = r.error; return null; }
      if (this.ids.has(folder)) return this.ids.get(folder);
      this.ids.set(folder, r.id);
      this.adopt(r.id, project(folder));
    }
    return this.ids.get(folder);
  }

  // Imports this localStorage store's old settings (`settings:<legacy>`) into project `id`, once per store
  // (marker `migrated:<legacy>`), and only into an empty shared value: so an obsolete old value never comes
  // back after the shared one changed. A different shared value wins, with one notice. Old keys are never
  // written or removed. No await: no other copy runs between the read and the write.
  adopt(id, legacy) {
    const mark = `migrated:${legacy}`;
    if (localStorage.getItem(mark) != null) return; // Herdr 0.1.20 returns undefined, not null, for a missing key
    const raw = localStorage.getItem(`settings:${legacy}`), old = parse(raw), cur = stored(id);
    let outcome = raw == null ? "none" : "unreadable";
    if (old && !cur) { setShared(settingsKey(id), { settings: old, legacy: raw }); outcome = "imported"; }
    else if (old && (raw === cur.legacy || same(old, cur.settings))) outcome = "same";
    else if (old) {
      outcome = "conflict";
      this.notice = "Kept this project's shared settings: this panel had other settings before they were shared. Settings > Use this panel's old settings brings them back.";
    }
    localStorage.setItem(mark, JSON.stringify({ to: id, outcome }));
  }

  // An open editor (even clean), a conflict or the settings form: a context change waits.
  busy() { return Boolean(this.doc?.editor || this.doc?.conflict || this.form); }

  // Switch: save the edit, then load the new context. The settings form stays open.
  async switch(cx) {
    if (!(await this.settle(cx))) return;
    const t = this.current();
    this.key = t?.key ?? null;
    await this.load(cx, t);
  }

  async close() { this.poll?.cancel(); await this.leave(); }

  // Names this mod's unnamed panes, so the header reads "Linked Notes" rather than the mod ID.
  title() {
    for (const p of panes()) if (p.mod === MOD && !p.name) run("pane.rename", { pane: p.pane, name: TITLE });
  }

  // `t`: the subject whose key render compared, so the load and the key agree.
  async load(cx, t = this.current()) {
    if (checking()) return; // `herdr-app check` runs init and render for real: start nothing (exec, reads, watches, renames)
    const gen = ++this.gen;
    // The project (so the settings, so the vault) first; the key render compared changes with it.
    let unresolved = null;
    while (t?.project === null) {
      const id = await this.identify(t.space);
      if (gen !== this.gen) return;
      if (!id) { unresolved = `Saved settings not applied: git could not tell this space's project (${this.idError}).`; break; }
      t = this.current(); this.key = t?.key ?? null;
    }
    this.leave();
    this.files = []; this.warning = null; this.offer = null; this.failed = false; this.unresolved = unresolved;
    this.message = t?.remote ? `Notes for remote spaces are not supported (this space is on ${t.remote}).`
      : t ? "Looking for notes…" : "No task, ticket or branch name in this space.";
    cx.notify();
    if (!t?.names) return;
    let found;
    try { found = await findNotes(t); } catch (e) { found = { error: `Search failed: ${errorText(e)}` }; }
    if (gen !== this.gen) return;
    this.title(); // after an await: the pane isn't listed yet while init runs
    this.failed = Boolean(found.error);
    this.message = found.error ?? (found.files.length ? null : `No notes for ${t.names.join(" or ")} in ${tilde(found.root)}`);
    this.files = found.files ?? []; this.root = found.root;
    this.offer = found.error || this.files.length ? null : { root: found.root, name: t.names[0], project: t.project };
    this.warning = found.incomplete ? `Search incomplete: ${found.incomplete}` : null;
    cx.notify();
    if (this.files.length) await this.show(this.files[0].path, cx);
  }

  // Creates the missing note (never over an existing file: expected null), then opens it in the editor.
  async create(cx) {
    const offer = this.offer, gen = this.gen, p = config(offer?.project);
    if (!offer || p.allow_create !== true) return;
    const at = newNote(offer.root, offer.name, p);
    if (!at) { this.failed = true; this.message = `Can't create a note there: new_in must be a folder inside ${tilde(offer.root)}.`; return; }
    try {
      let text = `# ${offer.name}\n`;
      if (p.template) {
        const file = p.template.replace(/^~(?=\/|$)/, home());
        const template = await readTextFile(file.startsWith("/") ? file : `${offer.root}/${file}`);
        if (template === null) throw new Error(`template not found: ${p.template}`);
        text = fill(template, offer.name);
      }
      const r = await exec("mkdir", ["-p", "--", at.dir]);
      if (r.code) throw new Error(r.stderr.trim() || `mkdir exit ${r.code}`);
      await writeTextFile(at.path, text, null);
    } catch (e) {
      if (gen === this.gen) { this.failed = true; this.message = `Could not create the note: ${errorText(e)}`; }
      return;
    }
    if (gen !== this.gen) return;
    await this.load(cx);
    if (this.doc?.path === at.path && !this.doc.editor && p.allow_edit === true) this.edit(this.doc);
  }

  // Drops the shown document without asking (a load while not busy, pane close). An unsaved edit is kept as a
  // draft first, then saved in the background; the draft goes once that save lands.
  leave() {
    const doc = this.doc;
    this.doc = null; this.op++; this.watch?.cancel();
    if (!doc?.editor) return Promise.resolve();
    const path = doc.path, value = doc.editor.value();
    doc.editor.release(); doc.editor = null;
    if (value === doc.base) return Promise.resolve();
    drafts.set(path, doc.base, value);
    return Promise.resolve(doc.saving)
      .then(() => writeTextFile(path, value, doc.base))
      .then(() => drafts.drop(path, value), () => {});
  }

  // Lets the person leave the shown document only once it is saved.
  async settle(cx) {
    const doc = this.doc;
    return !doc?.editor || (await this.save(doc, cx));
  }

  async navigate(path, cx) {
    const gen = this.gen;
    if (!(await this.settle(cx)) || gen !== this.gen) return;
    this.doc?.editor?.release();
    this.doc = null; this.op++; this.watch?.cancel();
    await this.show(path, cx);
  }

  async show(path, cx) {
    const op = ++this.op;
    this.watch?.cancel();
    let text;
    try { text = await readTextFile(path); } catch (e) { text = e; }
    if (op !== this.op) return;
    if (typeof text !== "string") {
      this.failed = true;
      this.message = `Could not read ${path.split("/").pop()}: ${text === null ? "the file is gone" : errorText(text)}`;
      return cx.notify();
    }
    const doc = this.doc = { root: this.root, path, base: text, editor: null, saving: null, conflict: null, changed: false, recovered: false, images: new Map() };
    this.message = null; this.failed = false;
    const draft = drafts.get(path);
    if (draft?.value === text) drafts.drop(path);
    else if (draft) { doc.base = draft.base; doc.recovered = true; this.edit(doc, draft.value, false); }
    this.follow(doc, op, cx);
    cx.notify();
    await this.pictures(doc, cx);
  }

  // Finds the shown note's images again; the note shows meanwhile. A newer call wins.
  async pictures(doc, cx) {
    if (doc.editor) return;
    const run = doc.run = (doc.run ?? 0) + 1;
    const images = await findImages(doc.base.replace(frontmatter, ""), doc.path, doc.root).catch(() => null);
    if (!images || doc !== this.doc || run !== doc.run) return;
    doc.images = images;
    cx.notify();
  }

  edit(doc, value = doc.base, focus = true) {
    const t = /** @type {Record<string, import("gpui-kit").Color>} */ (theme());
    doc.editor = EditorState.new({ language: "markdown", value, font_family: /** @type {string} */ (settings().font_family),
      syntax: { heading: t.ansi4, strong: t.ansi3, emphasis: t.ansi5, code: t.ansi2, quote: t.dim, list: t.ansi6, link: t.dim } });
    doc.editor.on("change", (_e, cx) => cx.notify());
    doc.editor.on("blur", (_e, cx) => { cx.spawn((cx) => this.save(doc, cx)); });
    if (focus) doc.editor.focus();
  }

  dirty(doc) { return Boolean(doc?.editor) && doc.editor.value() !== doc.base; }

  // Saves one snapshot at a time; true when the editor is saved. A failure keeps the edit.
  async save(doc, cx) {
    while (doc.saving) await doc.saving;
    if (!this.dirty(doc)) return !doc.conflict;
    const snap = { path: doc.path, value: doc.editor.value(), base: doc.base };
    doc.saving = this.write(doc, snap).finally(() => { doc.saving = null; });
    cx.notify();
    await doc.saving;
    if (doc === this.doc) await this.refresh(doc, this.op, cx);
    cx.notify();
    return !this.dirty(doc) && !doc.conflict;
  }

  async write(doc, snap) {
    try {
      await writeTextFile(snap.path, snap.value, snap.base);
    } catch (e) {
      const disk = await readTextFile(snap.path).catch(() => null);
      if (disk !== snap.value) { doc.conflict = typeof disk === "string" && disk !== snap.base ? "changed" : errorText(e); return; }
    }
    doc.base = snap.value; doc.conflict = null; doc.changed = false; doc.recovered = false;
    drafts.drop(snap.path, snap.value);
  }

  // After an outside change: a view or a clean editor takes the new text; a dirty editor keeps the edit.
  async refresh(doc, op, cx) {
    let text;
    try { text = await readTextFile(doc.path); } catch { return; }
    if (op !== this.op || doc.saving || typeof text !== "string" || text === doc.base) return;
    if (!doc.editor) doc.base = text;
    else if (!this.dirty(doc)) {
      const r = doc.editor.selected_range();
      doc.base = text;
      doc.editor.set_value(text);
      doc.editor.set_selected_range({ start: Math.min(r.start, text.length), end: Math.min(r.end, text.length) });
    } else doc.changed = true;
    cx.notify();
  }

  // One watch on the shown note's folder, re-armed when Herdr reclaims it, retried when it fails.
  follow(doc, op, cx) {
    const dir = doc.path.slice(0, doc.path.lastIndexOf("/"));
    cx.spawn(async (cx) => {
      while (op === this.op) {
        const watch = this.watch = watchFolder(dir);
        let changed;
        try { changed = await watch; } catch { await cx.sleep(5000); continue; }
        if (op !== this.op) return;
        if (!changed.length) await cx.sleep(1000);
        const before = doc.base;
        await this.refresh(doc, op, cx);
        // Not awaited: the next watch must start at once, or it misses the last save of a burst.
        if (doc.base !== before || changed.some((p) => p === dir || IMAGE_FILE.test(p))) cx.spawn((cx) => this.pictures(doc, cx));
      }
    });
  }

  // Conflict: write this edit over the note as it is on disk now.
  async overwrite(cx) {
    const doc = this.doc;
    if (!doc?.editor) return;
    let disk;
    try { disk = await readTextFile(doc.path); } catch (e) { doc.conflict = errorText(e); return; }
    if (doc !== this.doc) return;
    doc.base = disk; doc.conflict = null; doc.changed = false;
    await this.save(doc, cx);
  }

  async discard(cx) {
    const path = this.doc?.path;
    if (!path) return;
    drafts.drop(path);
    this.doc.editor?.release();
    this.doc = null; this.op++; this.watch?.cancel();
    await this.show(path, cx);
  }

  async view(cx) {
    const doc = this.doc;
    if ((await this.settle(cx)) && doc === this.doc && doc.editor) { doc.editor.release(); doc.editor = null; cx.notify(); await this.pictures(doc, cx); }
  }

  // Opens the shown note in the app the settings pick.
  async open() {
    const p = config(this.projectId()), [key, name] = app(p);
    let error = null;
    try {
      const [command, ...args] = openArgv(p, this.doc.path, window()?.platform === "macos");
      const r = await exec(command, args, { cwd: home() });
      if (r.code) error = r.stderr.trim() || `exit ${r.code}`;
    } catch (e) { error = errorText(e); }
    this.failed = Boolean(error);
    this.message = error && `${key === "custom" ? "Could not run the open command" : `Could not open ${name}`}: ${error}`;
  }

  // Opens the form on the shared value as it is now. `base` is that value, to detect a save from another
  // panel meanwhile; `old` is this store's legacy settings when they differ (the recovery button).
  async openSettings() {
    const h = here();
    if (!h) { this.failed = false; this.message = "Settings need a space on this computer."; return; }
    const id = await this.identify(h.folder);
    if (!id) { this.failed = true; this.message = `Settings need this space's project, and git could not tell it: ${this.idError}`; return; }
    if (this.form) return;
    const cur = stored(id), old = parse(localStorage.getItem(`settings:${project(h.folder)}`));
    this.notice = null;
    this.form = { project: id, base: JSON.stringify(cur ?? null), old: old && !same(old, cur?.settings) ? old : null, stale: null,
      inputs: Object.fromEntries(FIELDS.map(([k, , placeholder]) => [k, InputState.new({ placeholder })])) };
    this.fillForm(config(id));
    this.form.inputs.vault.focus(); // keys reach the form's Escape handler only through a focused field
  }

  // Puts settings into the open form's fields, unsaved.
  fillForm(c) {
    const f = this.form;
    f.as = c.new_as in SHAPES ? c.new_as : "note";
    f.app = app(c)[0];
    f.allow = { allow_create: c.allow_create === true, allow_edit: c.allow_edit === true };
    for (const [k] of FIELDS) f.inputs[k].set_value(typeof c[k] === "string" ? c[k] : "");
  }

  // Stale form: take the other panel's settings into the form.
  reloadSettings() {
    const f = this.form, cur = stored(f.project);
    f.base = JSON.stringify(cur ?? null); f.stale = null;
    this.fillForm(config(f.project));
  }

  // Save re-reads the shared value: if another panel saved since the form opened, it keeps the form open
  // with that value shown, until the person reloads the form or saves with `force` (Overwrite).
  closeSettings(save, force = false) {
    if (save) {
      const f = this.form, cur = stored(f.project);
      if (!force && JSON.stringify(cur ?? null) !== f.base) { f.stale = describe(cur?.settings); return; }
      const s = { new_as: f.as, open_with: f.app, ...f.allow };
      for (const [k] of FIELDS) s[k] = f.inputs[k].value().trim();
      setShared(settingsKey(f.project), { settings: s, legacy: cur?.legacy ?? null }); // a changed vault changes subject().key: render reloads
    }
    for (const i of Object.values(this.form.inputs)) i.release();
    this.form = null;
  }

  settings(t) {
    const heading = (glyph, label) => h_flex().gap(6).items_center().text_size(12).text_color(t.dim).child(icon(glyph)).child(label);
    // One of the values of form field `k` ("as" or "app").
    const f = this.form, choice = (k, value, label) => div().id(`tn-${k}-${value}`).px(8).py(2).rounded(6).cursor_pointer().text_size(12)
      .text_color(f[k] === value ? t.foreground : t.dim).when(f[k] === value, (s) => s.bg(t.border))
      .on_click((_e, cx) => { f[k] = value; cx.notify(); }).child(label);
    const field = (/** @type {string[]} */ [k, label, , glyph]) => v_flex().gap(4).child(heading(glyph, label))
      .child(Input.new(f.inputs[k]).h(30).px(8).rounded(8).border_1().border_color(t.input).bg(t.background).text_size(12));
    // Like Herdr's prompt and confirm: Cancel then a solid primary button, bottom right.
    const action = (id, label, primary, onClick) => h_flex().id(id).h(30).px(12).items_center().rounded(8).border_1()
      .border_color(primary ? t.solid : t.input).bg(primary ? t.solid : t.raised).text_color(primary ? t.solid_foreground : t.foreground)
      .text_size(12).font_medium().cursor_pointer().hover((s) => s.opacity(0.88)).on_click((_e, cx) => { onClick(); cx.notify(); }).child(label);
    return v_flex().id("tn-settings").flex_1().min_h(0)
      .on_key_down((e, cx) => { if (e.keystroke === "escape") { this.closeSettings(false); cx.stop_propagation(); cx.notify(); } })
      .child(v_flex().id("tn-settings-body").flex_1().min_h(0).overflow_y_scrollbar().p(14).gap(10)
      .child(v_flex().id("tn-settings-project").gap(2)
        .child(h_flex().gap(6).items_center().text_size(13).font_semibold().text_color(t.foreground)
          .child(icon("git-branch", 14)).child(`Project: ${tilde(f.project)}`))
        .child(div().text_size(12).text_color(t.dim).child("These settings apply to every Notes panel in this repository and its worktrees (or this folder, outside git)."))
        .when(Boolean(f.old), (el) => el.child(h_flex().child(this.button("tn-settings-old", "Use this panel's old settings", t, () => this.fillForm({ ...props(), ...f.old }),
          "clock", "Fill the form with the settings this panel had before settings were shared; Save keeps them"))))
        .when(Boolean(this.projectId()) && f.project !== this.projectId(), (el) => el.child(div().id("tn-settings-elsewhere").text_size(12).text_color(t.blocked)
          .child("The shown space is in another project: saving still changes the project above."))))
      .child(v_flex().gap(4).child(heading("circle-check", "Allow"))
        .child(div().text_size(12).text_color(t.dim).child("Off by default: Obsidian or another app may write the same note at the same time."))
        .child(h_flex().flex_wrap().gap(4).children([["allow_create", "Create notes"], ["allow_edit", "Edit notes"]].map(([k, label]) =>
          h_flex().id(`tn-${k}`).gap(4).items_center().px(8).py(2).rounded(6).cursor_pointer().text_size(12)
            .text_color(f.allow[k] ? t.foreground : t.dim).when(f.allow[k], (s) => s.bg(t.border))
            .on_click((_e, cx) => { f.allow[k] = !f.allow[k]; cx.notify(); }).child(icon(f.allow[k] ? "check" : "x")).child(label)))))
      .child(v_flex().gap(4).child(heading("monitor", "Open with"))
        .child(h_flex().flex_wrap().gap(4).children(APPS.map(([k, label]) => choice("app", k, label)))))
      .when(f.app === "custom", (el) => el.child(v_flex().id("tn-settings-command").gap(4).child(field(FIELDS.find(([k]) => k === "open_command")))
        .child(div().text_size(12).text_color(t.dim).child("{path} becomes the note's path. Quote words that contain spaces. Runs without a shell and must exit within 30 seconds."))))
      .children(FIELDS.filter(([k]) => k !== "open_command").map(field))
      .child(v_flex().gap(4).child(heading("layers", "Create as"))
        .child(h_flex().flex_wrap().gap(4).children(Object.keys(SHAPES).map((as) => choice("as", as, shape({ new_as: as }, "<name>"))))))
      .child(div().text_size(12).text_color(t.dim)
        .child("A leading ~ means your home folder. New notes in and Template are relative to the notes folder; Template may also start with ~ or /. In the template, {{title}} becomes the name and {{date}} today's date.")))
      .when(Boolean(f.stale), (el) => el.child(h_flex().id("tn-settings-stale").flex_none().flex_wrap().px(14).py(8).gap(8).items_center().border_t(1).border_color(t.border)
        .child(div().id("tn-settings-stale-text").flex_1().min_w(0).text_size(12).text_color(t.blocked).child(`Another panel saved these settings since you opened this form: ${f.stale}.`))
        .child(action("tn-settings-reload", "Reload form", false, () => this.reloadSettings()))
        .child(action("tn-settings-overwrite", "Overwrite", false, () => this.closeSettings(true, true)))))
      .child(h_flex().flex_none().px(14).py(10).gap(8).items_center().border_t(1).border_color(t.border)
        .child(div().flex_1().text_size(11).text_color(t.dim).child("Esc to cancel"))
        .child(action("tn-settings-cancel", "Cancel", false, () => this.closeSettings(false)))
        .child(action("tn-settings-save", "Save", true, () => this.closeSettings(true))));
  }

  // label null: icon only (a narrow header); `tip` is then the only text, so header actions always pass one.
  button(id, label, t, onClick, glyph, tip) {
    return h_flex().id(id).gap(4).items_center().px(8).py(2).rounded(6).cursor_pointer().text_size(12).text_color(t.muted).hover((s) => s.bg(t.hover))
      .on_click((_e, cx) => { cx.spawn(async (cx) => { await onClick(cx); cx.notify(); }); })
      .when(Boolean(tip), (el) => el.tooltip(tip))
      .when(Boolean(glyph), (el) => el.child(icon(glyph))).when(label !== null, (el) => el.child(label));
  }

  // One state line: icon, then the message; errors and warnings put the part after the first ": " on a dim line below.
  state(i, text, tone, t) {
    const [head, ...rest] = tone === "info" ? [text] : text.split(": "), detail = rest.join(": ");
    const color = { error: t.ansi1, warning: t.blocked, info: t.dim }[tone];
    return h_flex().id(`tn-note-${i}`).px(14).py(8).gap(6).items_start().text_size(12)
      .child(div().pt(2).text_color(color).child(icon(tone === "info" ? (text.endsWith("…") ? "search" : "files") : "x")))
      .child(v_flex().flex_1().min_w(0).gap(2).child(div().id(`tn-note-${i}-text`).text_color(color).child(head))
        .when(Boolean(detail), (el) => el.child(div().id(`tn-note-${i}-detail`).text_color(t.dim).child(detail))));
  }

  // The formatted note: its blocks are computed once per text and images, not on every render.
  body(doc) {
    if (doc.shown?.base !== doc.base || doc.shown.images !== doc.images)
      doc.shown = { base: doc.base, images: doc.images, blocks: blocks(doc.base.replace(frontmatter, ""), doc.images) };
    return doc.shown.blocks.map((b, i) => (typeof b === "string" ? TextView.markdown(i ? `tn-md-${i}` : "tn-md", b).selectable(true)
      : h_flex().id(`tn-image-${i}`).flex_none().py(6).tooltip(b.label).child(image(b.src).max_w_full().when(Boolean(b.w), (el) => el.w(b.w)))));
  }

  // [text, offers Discard (and Overwrite on a conflict)] for the shown document, or null.
  status(doc) {
    if (!doc) return null;
    if (doc.conflict === "changed") return ["Not saved: this note changed on disk. Overwrite it with your edit, or discard your edit.", true];
    if (doc.conflict) return [`Not saved: ${doc.conflict}. Your edit is still here: save again, or discard it.`, true];
    if (doc.changed && this.dirty(doc)) return ["This note changed on disk. Saving will ask before overwriting.", false];
    if (doc.recovered) return ["Recovered unsaved edits. Save to keep them, or discard them.", true];
    return null;
  }

  render(cx) {
    const next = this.current(), key = next?.key ?? null;
    // Host calls (exec, file reads) don't run inside render, and a spawned body starts there: defer the load.
    // While busy the context waits: the notice below offers Switch, and closing the editor or form switches.
    if (key !== this.key && !this.busy()) { this.key = key; cx.timer.after(0, (cx) => { cx.spawn((cx) => this.load(cx, next)); }); }
    const t = /** @type {Record<string, import("gpui-kit").Color>} */ (theme()), doc = this.doc, editing = Boolean(doc?.editor), status = this.status(doc), p = config(this.projectId());
    const [openWith, opener] = app(p), custom = openWith === "custom";
    // The open form compares projects: resolve a space folder seen only while the form waited.
    const folder = here()?.folder;
    if (this.form && folder && !this.ids.has(folder) && this.pending !== folder) {
      this.pending = folder;
      cx.timer.after(0, (cx) => { cx.spawn(async (cx) => { if (await this.identify(folder)) this.pending = null; cx.notify(); }); });
    }
    const notes = [[this.message, this.failed ? "error" : "info"], [this.warning, "warning"], [this.unresolved, "warning"], [this.notice, "warning"], [key === this.key && next?.hint, "info"]].filter(([m]) => m);
    // Header actions go icon-only below 360 px (on_size_change reports window px: divide by zoom).
    const narrow = this.width > 0 && this.width < 360;
    const head = (id, label, onClick, glyph, tip) => this.button(id, narrow ? null : label, t, onClick, glyph, tip);
    const waiting = key !== this.key && `New context: ${next?.names?.join(" or ") ?? (next?.remote ? `a space on ${next.remote}` : "no task name")}` +
      (doc?.conflict ? ". Overwrite or discard your edit to switch." : "");
    const at = this.offer && newNote(this.offer.root, this.offer.name, p);
    const save = doc?.saving ? "Saving…" : this.dirty(doc) ? "Save •" : "Save";
    return v_flex().id(MOD).size_full().min_h(0).overflow_hidden().text_color(t.foreground).text_size(13)
      .on_size_change((size, cx) => { this.width = size.width / (Number(settings().zoom) || 1); cx.notify(); })
      .child(h_flex().h(36).flex_none().px(10).gap(4).items_center().border_b(1).border_color(t.border)
        .child(icon("file-text", 14))
        .child(div().id("tn-title").flex_1().min_w(0).truncate().font_semibold().when(Boolean(doc), (el) => el.tooltip(tilde(doc.path)))
          .child(doc?.path.split("/").pop() ?? TITLE))
        .when(Boolean(doc), (el) => el
          .when(editing || p.allow_edit === true, (el) => el.child(head("tn-mode", editing ? "View" : "Edit", async (cx) => { if (editing) await this.view(cx); else this.edit(doc); },
            editing ? "file-text" : "square-pen", editing ? "Save and show the note as Markdown" : "Edit this note here")))
          .when(editing, (el) => el.child(head("tn-save", save, (cx) => this.save(doc, cx), "check", save === "Save •" ? "Save: unsaved changes" : save)))
          .child(head("tn-open", `${custom ? "Open" : opener} ↗`, () => this.open(), "monitor", custom ? "Open this note with your command" : `Open this note in ${opener}`)))
        .child(head("tn-settings-open", this.form ? "Close settings" : "Settings", () => (this.form ? this.closeSettings(false) : this.openSettings()),
          this.form ? "x" : "settings", this.form ? "Close settings without saving" : "Notes folder, new notes, permissions and the app to open notes in, for this project")))
      .when(Boolean(waiting), (el) => el.child(h_flex().px(14).py(8).gap(4).items_center().border_b(1).border_color(t.border)
        .child(div().id("tn-next").flex_1().min_w(0).text_size(12).text_color(t.ansi3).child(waiting))
        .when(!doc?.conflict, (el) => el.child(this.button("tn-switch", "Switch", t, (cx) => this.switch(cx), "chevron-right")))))
      .when(Boolean(this.form), (el) => el.child(this.settings(t)))
      .when(this.files.length > 1 && !this.form, (el) => el.child(h_flex().flex_none().flex_wrap().gap(4).px(10).py(6).border_b(1).border_color(t.border)
        .children(this.files.map((f, i) => div().id(`tn-file-${i}`).px(8).py(2).rounded(6).cursor_pointer().text_size(12)
          .text_color(f.path === doc?.path ? t.foreground : t.dim).when(f.path === doc?.path, (s) => s.bg(t.border))
          .on_click((_e, cx) => { cx.spawn((cx) => this.navigate(f.path, cx)); })
          .child(f.label)))))
      .children((this.form ? [] : notes).map(([m, tone], i) => this.state(i, m, tone, t)))
      .when(Boolean(this.offer) && p.allow_create === true && !this.form, (el) => el.child(h_flex().px(10).child(this.button("tn-create",
        `Create ${shape(p, this.offer.name)}`, t, (cx) => this.create(cx), p.new_as in { folder: 1, index: 1 } ? "folder-plus" : "plus",
        at ? `Write ${tilde(at.path)}, then open it` : `New notes in must be a folder inside ${tilde(this.offer.root)}`))))
      .when(Boolean(status) && !this.form, (el) => el.child(h_flex().id("tn-status").px(14).py(8).gap(4).items_center().text_size(12).text_color(doc?.conflict ? t.ansi1 : t.blocked)
        .child(div().flex_1().min_w(0).child(status[0]))
        .when(doc?.conflict === "changed", (el) => el.child(this.button("tn-overwrite", "Overwrite", t, (cx) => this.overwrite(cx))))
        .when(Boolean(status?.[1]), (el) => el.child(this.button("tn-discard", "Discard edit", t, (cx) => this.discard(cx), "x")))))
      .when(Boolean(doc) && !editing && !this.form, (el) => el.child(v_flex().id("tn-body").flex_1().min_h(0).overflow_y_scrollbar().p(14)
        .children(this.body(doc))))
      .when(editing && !this.form, (el) => el.child(Editor.new(doc.editor).font_family(/** @type {string} */ (settings().font_family)).text_size(13).flex_1().min_h(0)));
  }
}
