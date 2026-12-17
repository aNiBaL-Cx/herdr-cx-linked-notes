// Regression tests for mods/cx-linked-notes. Run: node --import ./tests/register.mjs --test tests/
//
// Search tests run the real FIND script with /bin/sh and the system's find on temporary folders.
// Panel tests drive the view through mocked Herdr modules (tests/mocks): clicks call the recorded
// on_click handlers, and file reads, writes and searches are held with controlled promises where a
// test needs a particular order. They do not exercise Herdr's renderer; see README for manual checks.
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, symlinkSync, truncateSync, realpathSync, chmodSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { H, reset } from "herdr";
import { UI, image } from "gpui-kit";
import { editors, TextView } from "gpui-base";
import LinkedNotes, { findNotes, match, subject, resolve, frontmatter, identity, settingsKey, blocks, targets, resolveImage, findImages } from "../mods/cx-linked-notes/main.js";

// The settings saved in shared state for project `id`.
const saved = (id) => H.shared.get(settingsKey(id))?.settings;

// The fictional space folders (/work/...) don't exist: git answers for them as for a folder outside any
// repository, so each is its own project. Real folders get the real git.
const isGit = (a) => a[0] === "env" && a[1][1] === "git";
const NOT_A_REPO = { code: 128, stdout: "", stderr: "fatal: not a git repository (or any of the parent directories): .git\n" };
const realExec = H.exec;
const DEFAULTS = { exec: (...a) => (isGit(a) && a[1][3].startsWith("/work/") ? Promise.resolve(NOT_A_REPO) : realExec(...a)), read: H.read, write: H.write };

afterEach(() => { const errors = cx.errors.splice(0); assert.deepEqual(errors.map(String), []); });

beforeEach(() => {
  reset();
  Object.assign(H, DEFAULTS, { home: tmpdir() });
  UI.clicks.clear(); UI.labels.clear(); UI.tooltips.clear(); UI.sizes.clear();
  editors.length = 0;
  cx.timers.length = 0;
});

// --- helpers ----------------------------------------------------------------------------------

function makeVault(files, name = "vault") {
  const root = join(realpathSync(mkdtempSync(join(tmpdir(), "tn-"))), name);
  mkdirSync(root, { recursive: true });
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), text);
  }
  return root;
}

const space = (name, extra = {}) => ({ id: name, name, folder: `/work/${name}`, branch: null, machine: null, active: true, tabs: [], ...extra });

// Real Herdr snapshots (tests/fixtures/context, home is /home/demo); `step` picks a step, `at` atInit/atFirstRender/now.
const fixture = (n) => JSON.parse(readFileSync(new URL(`./fixtures/context/${n}`, import.meta.url), "utf8")).steps;
const snap = (s) => ({ space: { ...s.space, active: true, tabs: s.space.tabs.map((id) => ({ id })) }, panes: s.panes, focused: s.focused });
// Puts a snapshot into the mocked Herdr state.
function use(s) { const { space: sp, panes, focused } = snap(s); H.spaces = [sp]; H.panes = panes; H.focused = focused; }

function deferred() {
  let resolve, reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

// notify throws during render, as in GPUI; render() below marks that window.
// timer.every only records its handler: poll() fires the ticks, so nothing re-renders on its own, as
// with Herdr 0.1.20 on a focus change.
const cx = {
  errors: [], rendering: false, notified: 0, timers: [],
  notify() { if (cx.rendering) throw new Error("notify during render"); cx.notified++; },
  stop_propagation() {},
  // Like GPUI: calls the body at once and adopts its promise.
  spawn(fn) { const p = (async () => fn(cx))(); p.catch((e) => cx.errors.push(e)); return p; },
  sleep: () => new Promise(() => {}),
  timer: {
    after: (ms, fn) => setTimeout(() => fn(cx), ms),
    every(ms, fn) { const t = { ms, fn, cancelled: false, cancel() { t.cancelled = true; } }; cx.timers.push(t); return t; },
  },
};

function render(view) { cx.rendering = globalThis.__rendering = true; try { view.render(cx); } finally { cx.rendering = globalThis.__rendering = false; } }

const tick = () => new Promise((r) => setTimeout(r, 2));
async function until(check, what = "condition") {
  for (let i = 0; i < 500; i++) { if (check()) return; await tick(); }
  throw new Error(`timed out waiting for ${what}`);
}
const settle = async () => { for (let i = 0; i < 20; i++) await tick(); };
// One tick of every live timer.every; a notify then redraws, as GPUI would.
async function poll(view) {
  const before = cx.notified;
  for (const t of cx.timers) if (!t.cancelled) t.fn(cx);
  if (cx.notified !== before) render(view);
  await settle();
  render(view);
}

async function mount() {
  const view = new LinkedNotes();
  view.init({}, cx);
  render(view);
  await until(() => view.doc || (view.message && view.message !== "Looking for notes…"), "first load");
  render(view);
  return view;
}

async function click(view, id) {
  render(view);
  const handler = UI.clicks.get(id);
  assert.ok(handler, `no clickable ${id}`);
  handler({}, cx);
  await settle();
  render(view);
}

const editor = (view) => view.doc?.editor;
const label = (view, id) => { render(view); return UI.labels.get(id); };

function ticketVault() {
  return makeVault({
    "Tickets/ABC-1/ABC-1-index.md": "---\ntags: ticket\n---\n# ABC-1 index\n",
    "Tickets/ABC-1/ABC-1-plan.md": "# plan\n",
    "Tickets/ABC-1/ABC-1-qa.md": "# qa\n",
    "Tickets/DEF-2/DEF-2-index.md": "# DEF-2 index\n",
  });
}

async function editIndex(view, text) {
  await click(view, "tn-mode");
  assert.ok(editor(view), "editor open");
  editor(view).type(text);
}

// --- 1-9: data integrity and async ------------------------------------------------------------

// N1 (D2): a space switch no longer drops a dirty edit into a draft; the edit stays open with a Switch notice.
test("1. switching spaces keeps a dirty edit open; Switch saves it, and a failed save keeps it", async () => {
  const root = ticketVault(), file = join(root, "Tickets/ABC-1/ABC-1-index.md");
  H.props = { vault: root };
  H.spaces = [space("ABC-1")];
  const view = await mount();
  await editIndex(view, "mine");
  H.write = async () => { throw new Error("disk full"); };
  H.spaces = [space("DEF-2")];
  render(view);
  await settle();
  assert.ok(view.doc.path.endsWith("ABC-1-index.md"), "no reload while editing");
  assert.equal(editor(view)?.value(), "mine");
  assert.equal(label(view, "tn-next"), "New context: DEF-2");
  await click(view, "tn-switch");
  assert.ok(view.doc.path.endsWith("ABC-1-index.md"), "a failed save does not switch");
  assert.equal(editor(view)?.value(), "mine");
  H.write = DEFAULTS.write;
  H.spaces = [space("ABC-1")];
  UI.labels.delete("tn-next"); render(view);
  assert.ok(!UI.labels.has("tn-next"), "back in ABC-1: no notice");
  H.spaces = [space("DEF-2")];
  await click(view, "tn-switch");
  await until(() => view.doc?.path.endsWith("DEF-2-index.md"), "DEF-2 shown");
  assert.equal(readFileSync(file, "utf8"), "mine");
  assert.equal(localStorage.getItem(`draft:${file}`), undefined);
});

test("2. View after a save conflict keeps the edit", async () => {
  const root = ticketVault(), file = join(root, "Tickets/ABC-1/ABC-1-index.md");
  H.props = { vault: root }; H.spaces = [space("ABC-1")];
  const view = await mount();
  await editIndex(view, "mine");
  writeFileSync(file, "theirs");
  await click(view, "tn-mode");
  assert.equal(editor(view)?.value(), "mine");
  assert.equal(view.doc.conflict, "changed");
  assert.equal(readFileSync(file, "utf8"), "theirs");
  await click(view, "tn-overwrite");
  assert.equal(readFileSync(file, "utf8"), "mine");
});

test("3. switching notes after a save conflict keeps the edit", async () => {
  const root = ticketVault(), file = join(root, "Tickets/ABC-1/ABC-1-index.md");
  H.props = { vault: root }; H.spaces = [space("ABC-1")];
  const view = await mount();
  await editIndex(view, "mine");
  writeFileSync(file, "theirs");
  await click(view, "tn-file-1");
  assert.ok(view.doc.path.endsWith("ABC-1-index.md"));
  assert.equal(editor(view)?.value(), "mine");
  await click(view, "tn-discard");
  assert.equal(view.doc.base, "theirs");
  assert.equal(editor(view), null);
});

test("4. an older note read cannot replace a newer selection", async () => {
  H.props = { vault: ticketVault() }; H.spaces = [space("ABC-1")];
  const view = await mount();
  const reads = new Map();
  H.read = (path) => { const d = deferred(); reads.set(path.split("/").pop(), d); return d.promise; };
  await click(view, "tn-file-1");
  await click(view, "tn-file-2");
  reads.get("ABC-1-qa.md").resolve("# qa\n");
  await settle();
  reads.get("ABC-1-plan.md").resolve("# plan\n");
  await settle();
  assert.ok(view.doc.path.endsWith("ABC-1-qa.md"));
  assert.equal(view.doc.base, "# qa\n");
});

// N1 (D2): the switch now waits for Switch, which waits for the save in flight before loading.
test("5. Switch waits for a save in flight; the late save cannot touch the new document", async () => {
  const root = ticketVault();
  H.props = { vault: root }; H.spaces = [space("ABC-1")];
  const view = await mount();
  await editIndex(view, "mine");
  const held = deferred();
  H.write = async (...a) => { await held.promise; return DEFAULTS.write(...a); };
  editor(view).emit("blur", cx);
  await settle();
  H.spaces = [space("DEF-2")];
  await click(view, "tn-switch");
  assert.ok(view.doc.path.endsWith("ABC-1-index.md"), "still saving");
  held.resolve();
  await until(() => view.doc?.path.endsWith("DEF-2-index.md"), "DEF-2 shown");
  await settle();
  assert.equal(view.doc.base, "# DEF-2 index\n");
  assert.equal(view.doc.conflict, null);
  assert.equal(readFileSync(join(root, "Tickets/ABC-1/ABC-1-index.md"), "utf8"), "mine");
  assert.equal(localStorage.getItem(`draft:${join(root, "Tickets/ABC-1/ABC-1-index.md")}`), undefined);
});

test("6. typing during a save stays unsaved and is saved before navigation", async () => {
  const root = ticketVault(), file = join(root, "Tickets/ABC-1/ABC-1-index.md");
  H.props = { vault: root }; H.spaces = [space("ABC-1")];
  const view = await mount();
  await editIndex(view, "v1");
  const held = deferred();
  H.write = async (...a) => { await held.promise; return DEFAULTS.write(...a); };
  await click(view, "tn-save");
  assert.equal(label(view, "tn-save"), "Saving…");
  editor(view).type("v2");
  held.resolve();
  await settle();
  H.write = DEFAULTS.write;
  assert.equal(readFileSync(file, "utf8"), "v1");
  assert.equal(label(view, "tn-save"), "Save •");
  await click(view, "tn-file-1");
  await until(() => view.doc.path.endsWith("ABC-1-plan.md"), "plan shown");
  assert.equal(readFileSync(file, "utf8"), "v2", "saved before navigation");
});

test("7. a watcher reload cannot replace an edit typed while it read the file", async () => {
  const root = ticketVault(), file = join(root, "Tickets/ABC-1/ABC-1-index.md");
  H.props = { vault: root }; H.spaces = [space("ABC-1")];
  const view = await mount();
  await click(view, "tn-mode");
  const held = deferred();
  H.read = () => held.promise;
  H.watches.at(-1).fire([file]);
  await settle();
  editor(view).type("mine");
  held.resolve("theirs");
  await until(() => view.doc.changed, "reload noticed the outside change");
  assert.equal(editor(view).value(), "mine");
});

test("7b. a clean editor takes an outside change without stealing focus", async () => {
  const root = ticketVault(), file = join(root, "Tickets/ABC-1/ABC-1-index.md");
  H.props = { vault: root }; H.spaces = [space("ABC-1")];
  const view = await mount();
  await click(view, "tn-mode");
  const e = editor(view);
  e.focused = false;
  writeFileSync(file, "theirs");
  H.watches.at(-1).fire([file]);
  await until(() => e.value() === "theirs", "reload");
  assert.equal(editor(view), e, "same editor kept");
  assert.equal(e.focused, false);
});

test("8. closing the pane keeps an unsaved edit as a draft", async () => {
  const root = ticketVault();
  H.props = { vault: root }; H.spaces = [space("ABC-1")];
  const view = await mount();
  await editIndex(view, "mine");
  const e = editor(view);
  H.write = async () => { throw new Error("no"); };
  await view.close(cx);
  assert.ok(e.released);
  H.write = DEFAULTS.write;
  const again = await mount();
  await until(() => editor(again), "recovered editor");
  assert.equal(editor(again).value(), "mine");
});

test("9. A -> B -> A space switching ignores the stale loads", async () => {
  H.props = { vault: ticketVault() };
  const calls = [];
  H.exec = (...a) => { if (isGit(a)) return DEFAULTS.exec(...a); const d = deferred(); calls.push({ a, d }); return d.promise; }; // git: the project
  const view = new LinkedNotes();
  view.init({}, cx);
  H.spaces = [space("ABC-1")]; render(view); await settle();
  H.spaces = [space("DEF-2")]; render(view); await settle();
  H.spaces = [space("ABC-1")]; render(view); await settle();
  assert.equal(calls.length, 3);
  for (const i of [2, 1, 0]) { calls[i].d.resolve(await DEFAULTS.exec(...calls[i].a)); await settle(); }
  await until(() => view.doc, "doc");
  assert.ok(view.doc.path.endsWith("ABC-1-index.md"));
  assert.equal(view.files.length, 3);
});

// --- 10-16: search ----------------------------------------------------------------------------

const search = (vault, names, folder = "/") => findNotes({ vault, folder, names });
const rel = (root, files) => files.map((f) => f.path.slice(root.length + 1)).sort();

test("10. glob characters in names are literal", async () => {
  const root = makeVault({ "ABC-123.md": "", "a*.md": "", "abc.md": "", "q?.md": "", "qx.md": "", "[x].md": "", "x.md": "" });
  assert.deepEqual(rel(root, (await search(root, ["a*"])).files), ["a*.md"]);
  assert.deepEqual(rel(root, (await search(root, ["q?"])).files), ["q?.md"]);
  assert.deepEqual(rel(root, (await search(root, ["[x]"])).files), ["[x].md"]);
  assert.deepEqual(match("ABC-1*", root, [join(root, "ABC-123.md")]), []);
});

test("11. a name starting with - (like -n) searches correctly", async () => {
  const root = makeVault({ "-n/note.md": "", "-n.md": "", "other.md": "" });
  assert.deepEqual(rel(root, (await search(root, ["-n"])).files), ["-n.md", "-n/note.md"]);
});

test("12. .git, .trash and .obsidian are skipped at every depth", async () => {
  const root = makeVault({ "ABC-1/ok.md": "", "ABC-1/.obsidian/a.md": "", "ABC-1/sub/.git/b.md": "", "ABC-1/.trash/c.md": "", ".trash/ABC-1.md": "" });
  assert.deepEqual(rel(root, (await search(root, ["ABC-1"])).files), ["ABC-1/ok.md"]);
});

test("13. newlines in file names survive", async () => {
  const root = makeVault({ "ABC-1/new\nline.md": "x" });
  const { files } = await search(root, ["ABC-1"]);
  assert.deepEqual(rel(root, files), ["ABC-1/new\nline.md"]);
  assert.equal(files[0].label, "new?line");
});

test("14. backslashes in file names survive", async () => {
  const root = makeVault({ "ABC-1/back\\slash.md": "x" });
  assert.deepEqual(rel(root, (await search(root, ["ABC-1"])).files), ["ABC-1/back\\slash.md"]);
});

test("15. folder names with trailing whitespace match exactly", async () => {
  const root = makeVault({ "task /a.md": "", "task/b.md": "", "ABC-1/notes /c.md": "" });
  assert.deepEqual(rel(root, (await search(root, ["task "])).files), ["task /a.md"]);
  assert.deepEqual(rel(root, (await search(root, ["ABC-1"])).files), ["ABC-1/notes /c.md"]);
});

test("16. an empty or root space folder ends the notes/ search", async () => {
  H.home = realpathSync(mkdtempSync(join(tmpdir(), "tn-home-")));
  for (const folder of ["", "/", H.home]) {
    const r = await findNotes({ vault: "", folder, names: ["X"] });
    assert.match(r.error, /No notes\/ folder/);
  }
  H.spaces = [space("ABC-1", { folder: "" })];
  assert.equal(subject().folder, H.home);
});

// --- behaviour that must keep working ---------------------------------------------------------

test("search: index first, folder notes, then notes elsewhere; exact ticket boundaries", async () => {
  const root = makeVault({
    "Tickets/ABC-12/ABC-12-index.md": "", "Tickets/ABC-12/ABC-12-plan.md": "", "Tickets/ABC-12/runs/r1/results.md": "",
    "Meetings/ABC-12 kickoff.md": "", "Meetings/ABC-12_notes.md": "", "Tickets/ABC-123/ABC-123-index.md": "", "ABC-120.md": "",
  });
  const { files } = await search(root, ["ABC-12"]);
  assert.deepEqual(files.map((f) => f.label), ["ABC-12-index", "ABC-12-plan", "runs/r1/results", "ABC-12 kickoff", "ABC-12_notes"]);
});

test("search: vault path with spaces, quotes and backslashes; symlinked root; relative vault", async () => {
  const root = makeVault({ "ABC-1.md": "" }, `v a'u"lt\\x`);
  assert.deepEqual(rel(root, (await search(root, ["ABC-1"])).files), ["ABC-1.md"]);
  const link = join(dirname(root), "link");
  symlinkSync(root, link);
  const viaLink = await search(link, ["ABC-1"]);
  assert.equal(viaLink.root, root, "physical vault path");
  H.home = dirname(root);
  assert.equal((await search(`v a'u"lt\\x`, ["ABC-1"])).root, root);
});

test("search: missing vault, nearest notes/, symlinks inside the vault are not followed", async () => {
  assert.match((await search("/nonexistent/vault", ["X"])).error, /Notes folder not found/);
  const base = realpathSync(mkdtempSync(join(tmpdir(), "tn-")));
  mkdirSync(join(base, "notes/ABC-1"), { recursive: true });
  writeFileSync(join(base, "notes/ABC-1/ABC-1-index.md"), "");
  mkdirSync(join(base, "repo/.worktrees/ABC-1"), { recursive: true });
  const outside = makeVault({ "ABC-1-secret.md": "" });
  symlinkSync(outside, join(base, "notes/linked"));
  const r = await findNotes({ vault: "", folder: join(base, "repo/.worktrees/ABC-1"), names: ["ABC-1"] });
  assert.equal(r.root, join(base, "notes"));
  assert.deepEqual(rel(r.root, r.files), ["ABC-1/ABC-1-index.md"]);
});

test("search: an unreadable folder reports an incomplete search and keeps the rest", { skip: process.getuid?.() === 0 }, async () => {
  const root = makeVault({ "ABC-1/a.md": "", "locked/ABC-1-b.md": "" });
  chmodSync(join(root, "locked"), 0o000);
  try {
    const r = await search(root, ["ABC-1"]);
    assert.ok(r.incomplete);
    assert.deepEqual(rel(root, r.files), ["ABC-1/a.md"]);
  } finally { chmodSync(join(root, "locked"), 0o755); }
});

// One terminal pane, focused, in `cwd` on `branch`, in a space named `name`.
function terminal(name, cwd, branch, extra = {}) {
  H.spaces = [space(name, { tabs: [{ id: "tb" }], ...extra })];
  H.panes = [{ pane: "p", terminal: "t1", tab: "tb", cwd, branch }];
  H.focused = { space: name, tab: "tb", pane: "p", terminal: "t1", cwd };
}

test("name: an ID from the terminal's folder, its branch, then the space name; then worktree folder, branch segment", () => {
  terminal("work", "/r/.worktrees/x", "feat/ABC-9-thing");
  assert.deepEqual(subject().names, ["ABC-9"]);
  terminal("work", "/r/.worktrees/csv-export/src", "feat/csv");
  assert.deepEqual(subject().names, ["csv-export", "csv"], "a subfolder keeps the worktree name");
  terminal("SQ-1", "/r/.worktrees/DEF-2", "feat/GHI-3");
  assert.deepEqual(subject().names, ["DEF-2"], "the terminal's ID beats the space's");
  terminal("SQ-1", "/r/.worktrees/fix-login", "fix-login");
  assert.deepEqual(subject().names, ["SQ-1"], "the space's ID beats the terminal's plain names");
  terminal("work", "/r/app", "main");
  assert.equal(subject(), null);
  terminal("work", "/r/app", null, { branch: "feat/ABC-9" });
  assert.equal(subject(), null, "space.branch is never read");
  H.home = "/home/me"; H.props = { vault: "~/Notes" };
  H.panes = []; H.focused = null; H.spaces = [space("ABC-1")];
  assert.equal(subject().vault, "/home/me/Notes");
});

test("frontmatter is hidden for LF and CRLF notes", async () => {
  assert.equal("---\na: 1\n---\n# T\n".replace(frontmatter, ""), "# T\n");
  assert.equal("---\r\na: 1\r\n---\r\n# T\r\n".replace(frontmatter, ""), "# T\r\n");
  assert.equal("# no front\n---\n".replace(frontmatter, ""), "# no front\n---\n");
  H.props = { vault: ticketVault() }; H.spaces = [space("ABC-1")];
  const view = await mount();
  render(view);
  assert.equal(TextView.last, "# ABC-1 index\n");
});

// Clicks the open button with `props` on `platform`; returns the exec calls and the message shown.
async function openWith(props, platform, exec = async () => ({ code: 0, stdout: "", stderr: "" })) {
  const root = makeVault({ "ABC-1/a b&c#$&`x`.md": "" });
  H.exec = DEFAULTS.exec;
  H.props = { vault: root, ...props }; H.spaces = [space("ABC-1")]; H.window = { platform };
  const view = await mount(), seen = [];
  H.exec = async (cmd, args, options) => { seen.push([cmd, ...args]); assert.equal(options.cwd, H.home); return exec(cmd, args, options); };
  UI.labels.clear(); UI.tooltips.clear();
  await click(view, "tn-open");
  return { view, seen, path: join(root, "ABC-1/a b&c#$&`x`.md"), label: UI.labels.get("tn-open"), tip: UI.tooltips.get("tn-open") };
}

test("open with: each choice runs its command, on macOS and Linux, and names the button", async () => {
  const url = (path) => `obsidian://open?path=${encodeURIComponent(path)}`;
  const cases = [
    [undefined, "Obsidian", (p) => ["open", url(p)], (p) => ["xdg-open", url(p)]],
    ["obsidian", "Obsidian", (p) => ["open", url(p)], (p) => ["xdg-open", url(p)]],
    ["nope", "Obsidian", (p) => ["open", url(p)], (p) => ["xdg-open", url(p)]],
    [7, "Obsidian", (p) => ["open", url(p)], (p) => ["xdg-open", url(p)]],
    ["zed", "Zed", (p) => ["open", "-a", "Zed", p], (p) => ["zed", p]],
    ["vscode", "VS Code", (p) => ["open", "-a", "Visual Studio Code", p], (p) => ["code", p]],
  ];
  for (const [open_with, name, mac, linux] of cases) {
    for (const [platform, argv] of [["macos", mac], ["linux", linux]]) {
      const r = await openWith({ open_with }, platform);
      assert.deepEqual(r.seen, [argv(r.path)], `${open_with} on ${platform}`);
      assert.equal(r.view.message, null);
      assert.equal(r.label, `${name} ↗`);
      assert.equal(r.tip, `Open this note in ${name}`);
    }
  }
});

test("open with: a custom command is split once, without a shell; the path stays one argument", async () => {
  const r = await openWith({ open_with: "custom", open_command: `~/bin/ed  --title "my  notes" 'a"b' --file="{path}" {path} $HOME ~x a~/b ~` }, "macos");
  assert.deepEqual(r.seen, [[`${H.home}/bin/ed`, "--title", "my  notes", 'a"b', `--file=${r.path}`, r.path, "$HOME", "~x", "a~/b", H.home]]);
  assert.equal(r.label, "Open ↗");
  assert.equal(r.tip, "Open this note with your command");
});

test("open with: an unusable custom command runs nothing and says why", async () => {
  for (const [open_command, why] of [[undefined, /contains \{path\}/], ["", /contains \{path\}/], ["typora", /contains \{path\}/], ['ed "{path}', /unclosed quote/], ["ed '{path}", /unclosed quote/]]) {
    const r = await openWith({ open_with: "custom", open_command }, "macos");
    assert.deepEqual(r.seen, [], String(open_command));
    assert.match(r.view.message, /^Could not run the open command: /);
    assert.match(r.view.message, why);
    assert.equal(r.view.failed, true);
  }
});

test("open with: a failure is shown with the app's name, and the next success clears it", async () => {
  const fail = async () => ({ code: 1, stdout: "", stderr: "Unable to find application named 'Zed'\n" });
  const r = await openWith({ open_with: "zed" }, "macos", fail);
  assert.equal(r.view.message, "Could not open Zed: Unable to find application named 'Zed'");
  assert.equal(r.view.failed, true);
  H.exec = async () => ({ code: 0, stdout: "", stderr: "" });
  await click(r.view, "tn-open");
  assert.equal(r.view.message, null);
  assert.equal(r.view.failed, false);
  assert.equal((await openWith({}, "linux", async () => ({ code: 3, stdout: "", stderr: "" }))).view.message, "Could not open Obsidian: exit 3");
  const missing = await openWith({ open_with: "custom", open_command: "no-such-program {path}" }, "macos", DEFAULTS.exec);
  assert.match(missing.view.message, /^Could not run the open command: .*no-such-program/);
  assert.equal((await openWith({ open_with: "vscode" }, "linux", async () => { throw new Error("code: not found"); })).view.message, "Could not open VS Code: code: not found");
});

test("open with: settings saved before the field keep props' choice until the next Save, which stores it", async () => {
  const root = makeVault({ "ABC-1.md": "# one\n" }), old = { new_as: "note", allow_create: true, allow_edit: true, vault: root, new_in: "", template: "" };
  H.spaces = [space("ABC-1")];
  H.shared.set(settingsKey("/work/ABC-1"), { settings: old, legacy: null });
  const view = await mount();
  assert.equal(label(view, "tn-open"), "Obsidian ↗", "no field and no props: Obsidian");
  H.props = { open_with: "zed" };
  assert.equal(label(view, "tn-open"), "Zed ↗");
  await click(view, "tn-settings-open");
  assert.equal(view.form.app, "zed");
  await click(view, "tn-app-custom");
  view.form.inputs.open_command.set_value(" ed {path} ");
  await click(view, "tn-settings-save");
  assert.deepEqual(saved("/work/ABC-1"), { ...old, open_with: "custom", open_command: "ed {path}" });
  assert.equal(label(view, "tn-open"), "Open ↗", "the saved value replaces props");
  await click(view, "tn-settings-open");
  await click(view, "tn-app-zed");
  await click(view, "tn-settings-save");
  assert.equal(saved("/work/ABC-1").open_command, "ed {path}", "the hidden command is kept");
  await click(view, "tn-settings-open");
  H.shared.set(settingsKey("/work/ABC-1"), { settings: { open_with: "vscode" }, legacy: null });
  await click(view, "tn-settings-save");
  assert.match(label(view, "tn-settings-stale-text"), /open with VS Code/);
  assert.doesNotMatch(label(view, "tn-settings-stale-text"), /Command/);
  H.shared.set(settingsKey("/work/ABC-1"), { settings: { open_with: "custom", open_command: "ed {path}" }, legacy: null });
  await click(view, "tn-settings-save");
  assert.match(label(view, "tn-settings-stale-text"), /Command ed \{path\}.*open with Custom/);
});

test("open with: old settings without the new fields equal shared ones that have them; another difference is still a conflict", async () => {
  const root = makeVault({ "ABC-1.md": "# one\n" }), old = { new_as: "note", allow_create: true, allow_edit: true, vault: root, new_in: "", template: "" };
  for (const [allow_edit, conflict] of [[true, false], [false, true]]) {
    reset(); H.spaces = [space("ABC-1")];
    localStorage.setItem("settings:/work/ABC-1", JSON.stringify(old));
    H.shared.set(settingsKey("/work/ABC-1"), { settings: { ...old, allow_edit, open_with: "zed", open_command: "" }, legacy: null });
    const view = await mount();
    assert.equal(Boolean(view.notice), conflict);
    await click(view, "tn-settings-open");
    assert.equal(Boolean(view.form.old), conflict, "the recovery button");
  }
});

test("edit, save, view round trip; a clean switch needs no save", async () => {
  const root = ticketVault(), file = join(root, "Tickets/ABC-1/ABC-1-index.md");
  H.props = { vault: root }; H.spaces = [space("ABC-1")];
  const view = await mount();
  await editIndex(view, "saved text");
  assert.equal(label(view, "tn-save"), "Save •");
  await click(view, "tn-mode");
  await until(() => editor(view) === null, "view mode after the save"); // the save is async: slow CI runners finish it after click() returns
  assert.equal(readFileSync(file, "utf8"), "saved text");
  await click(view, "tn-file-2");
  assert.ok(view.doc.path.endsWith("ABC-1-qa.md"));
  assert.equal(H.watches.filter((w) => !w.cancelled).length, 1, "one live watch");
  assert.ok(editors.slice(0, -1).every((e) => e.released) || editors.length === 1);
  assert.ok(!existsSync(join(root, "Tickets/ABC-1/ABC-1-index.md.tmp")));
});

test("the pane is titled Linked Notes unless the person named it", async () => {
  H.props = { vault: ticketVault() }; H.spaces = [space("ABC-1")];
  H.panes = [{ pane: "p1", mod: "cx-linked-notes", name: null }, { pane: "p2", mod: "cx-linked-notes", name: "Mine" }, { pane: "p3", mod: "files", name: null }];
  await mount();
  assert.deepEqual(H.runs, [["pane.rename", { pane: "p1", name: "Linked Notes" }]]);
});

// --- creating a missing note --------------------------------------------------------------------

test("create: a missing note is made from the template and opens in the editor", async () => {
  const root = makeVault({ "Templates/ticket.md": "# {{title}}\nCreated {{date}}\n", "Other/XYZ-9.md": "" });
  H.props = { vault: root, template: "Templates/ticket.md" }; H.spaces = [space("ABC-7")];
  const view = await mount();
  assert.equal(label(view, "tn-create"), "Create ABC-7.md");
  await click(view, "tn-create");
  await until(() => editor(view), "created note open");
  const file = join(root, "ABC-7.md"), text = readFileSync(file, "utf8");
  assert.match(text, /^# ABC-7\nCreated \d{4}-\d{2}-\d{2}\n$/);
  assert.equal(view.doc.path, file);
  assert.ok(editor(view), "editor open");
  assert.equal(view.offer, null);
});

test("create: new_as folder writes <name>/index.md inside new_in, listed first", async () => {
  const root = makeVault({ "Inbox/ABC-7 kickoff.md": "# kickoff\n" });
  H.props = { vault: root, new_in: "Tickets/", new_as: "folder" }; H.spaces = [space("ABC-7")];
  const view = await mount();
  assert.ok(view.doc.path.endsWith("ABC-7 kickoff.md"), "existing note shown, no offer");
  assert.equal(view.offer, null);

  const empty = makeVault({});
  H.props = { vault: empty, new_in: "Tickets", new_as: "folder" }; H.spaces = [space("ABC-8")];
  const v2 = await mount();
  assert.equal(label(v2, "tn-create"), "Create ABC-8/index.md");
  await click(v2, "tn-create");
  await until(() => v2.files[0], "created note listed");
  assert.equal(readFileSync(join(empty, "Tickets/ABC-8/index.md"), "utf8"), "# ABC-8\n");
  assert.equal(v2.files[0].label, "index");

  H.props = { vault: empty, new_in: "Tickets", new_as: "index" }; H.spaces = [space("ABC-9")];
  const v3 = await mount();
  assert.equal(label(v3, "tn-create"), "Create ABC-9/ABC-9-index.md");
  await click(v3, "tn-create");
  await until(() => editor(v3), "created note open");
  assert.equal(readFileSync(join(empty, "Tickets/ABC-9/ABC-9-index.md"), "utf8"), "# ABC-9\n");
});

test("create: refuses a folder outside the notes folder, a missing template and an existing file", async () => {
  const root = makeVault({});
  H.spaces = [space("ABC-7")];
  H.props = { vault: root, new_in: "../out" };
  let view = await mount();
  await click(view, "tn-create");
  await until(() => view.message, "refusal shown");
  assert.match(view.message, /new_in must be a folder inside/);
  assert.ok(!existsSync(join(dirname(root), "out")));

  H.props = { vault: root, template: "nope.md" };
  view = await mount();
  await click(view, "tn-create");
  await until(() => view.message, "refusal shown");
  assert.match(view.message, /template not found: nope.md/);
  assert.ok(!existsSync(join(root, "ABC-7.md")));

  H.props = { vault: root };
  view = await mount();
  writeFileSync(join(root, "ABC-7.md"), "theirs\n"); // appears after the search
  await click(view, "tn-create");
  await until(() => view.message, "refusal shown");
  assert.match(view.message, /Could not create the note: .*changed outside Herdr/);
  assert.equal(readFileSync(join(root, "ABC-7.md"), "utf8"), "theirs\n");
});

// --- settings ---------------------------------------------------------------------------------------

test("settings: saved from the panel, they override props and reload the panel", async () => {
  const first = makeVault({}), second = makeVault({ "Templates/t.md": "# {{title}} from t\n" });
  H.props = { vault: first }; H.spaces = [space("ABC-7")];
  const view = await mount();
  const shown = first.startsWith(`${H.home}/`) ? `~${first.slice(H.home.length)}` : first; // Linux: tmpdir() is the mock home
  assert.equal(view.message, `No notes for ABC-7 in ${shown}`);
  await click(view, "tn-settings-open");
  const fields = Object.fromEntries(Object.entries(view.form.inputs));
  assert.equal(fields.vault.value(), first, "form starts from props");
  fields.vault.set_value(` ${second} `);
  fields.new_in.set_value("Tickets");
  fields.template.set_value("Templates/t.md");
  await click(view, "tn-as-folder");
  await click(view, "tn-settings-save");
  assert.equal(view.form, null);
  assert.ok(Object.values(fields).every((i) => i.released), "inputs released");
  await until(() => view.message?.endsWith(second.slice(H.home.length)), "reload with the new folder");
  assert.equal(label(view, "tn-create"), "Create ABC-7/index.md");
  await click(view, "tn-create");
  assert.equal(readFileSync(join(second, "Tickets/ABC-7/index.md"), "utf8"), "# ABC-7 from t\n");

  await click(view, "tn-settings-open");
  view.form.inputs.vault.set_value("/elsewhere");
  await click(view, "tn-settings-cancel");
  assert.equal(saved("/work/ABC-7").vault, second, "cancel keeps the saved settings");

  await click(view, "tn-settings-open");
  const vault = view.form.inputs.vault;
  assert.ok(vault.focused, "the first field has focus");
  vault.set_value("/elsewhere");
  render(view);
  UI.keys.get("tn-settings")({ keystroke: "escape" }, cx);
  assert.equal(view.form, null, "Escape cancels");
  assert.ok(vault.released);
  assert.equal(saved("/work/ABC-7").vault, second);
});

// A git repository with a commit, a worktree under <repo>/.worktrees/, one in a Herdr-style
// .herdr/worktrees/ folder outside the repository, a subfolder and a plain folder. Physical paths.
function gitLayout() {
  const s = realpathSync(mkdtempSync(join(tmpdir(), "tn-git-")));
  const git = (...a) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...a], { cwd: s, stdio: "pipe" });
  git("init", "-q", "repo");
  git("-C", "repo", "commit", "-q", "--allow-empty", "-m", "init");
  git("-C", "repo", "worktree", "add", "-q", "-b", "ABC-7", ".worktrees/ABC-7");
  git("-C", "repo", "worktree", "add", "-q", "-b", "feat-y", join(s, ".herdr/worktrees/repo/feat-y"));
  mkdirSync(join(s, "repo/sub/deep"), { recursive: true }); mkdirSync(join(s, "plain"));
  return { repo: join(s, "repo"), wt: join(s, "repo/.worktrees/ABC-7"), herdr: join(s, ".herdr/worktrees/repo/feat-y"), plain: join(s, "plain") };
}

test("identity: every worktree of a repository is one project, wherever it lives; a folder outside git is itself", async () => {
  const g = gitLayout();
  for (const f of [g.repo, join(g.repo, "sub/deep"), g.wt, g.herdr]) assert.deepEqual(await identity(f), { id: g.repo }, f);
  assert.deepEqual(await identity(g.plain), { id: g.plain }, "git says: not a git repository");
  assert.ok((await identity("/nonexistent/x")).error, "a folder git can't enter is unresolved");
});

test("identity (R6): only exit 0 with one absolute path is a repository; any failure other than not-a-repo is unresolved", async () => {
  const answer = (r) => { H.exec = async () => r; };
  answer({ code: 0, stdout: "--path-format=absolute\n.git\n", stderr: "" }); // git < 2.31 echoes the unknown flag
  assert.match((await identity("/w")).error, /unexpected git output: --path-format=absolute/);
  answer({ code: 0, stdout: ".git\n", stderr: "" });
  assert.ok((await identity("/w")).error, "relative output");
  answer({ code: 0, stdout: "", stderr: "" });
  assert.ok((await identity("/w")).error, "empty output");
  answer({ code: 128, stdout: "", stderr: "fatal: detected dubious ownership in repository at '/w'\n" });
  assert.match((await identity("/w")).error, /dubious ownership/);
  H.exec = async () => { throw new Error("spawn env ENOENT"); };
  assert.equal((await identity("/w")).error, "spawn env ENOENT");
  answer(NOT_A_REPO);
  assert.deepEqual(await identity("/w"), { id: "/w" });
  answer({ code: 0, stdout: "/r/.git\n", stderr: "" });
  assert.deepEqual(await identity("/r/.worktrees/x"), { id: "/r" });
});

test("identity (R6): a git failure is not cached, migrates nothing and writes no marker; a later success migrates", async () => {
  H.props = {}; H.spaces = [space("ABC-7")];
  const raw = legacy({ new_in: "Old" });
  let fail = true;
  H.exec = (...a) => (fail && isGit(a) ? Promise.resolve({ code: 128, stdout: "", stderr: "fatal: unsafe repository\n" }) : DEFAULTS.exec(...a));
  const view = await mount();
  assert.equal(marker(), undefined, "no marker");
  assert.equal(H.shared.size, 0, "nothing imported");
  assert.equal(view.ids.size, 0, "nothing cached");
  assert.match(view.unresolved, /^Saved settings not applied: git could not tell this space's project \(fatal: unsafe repository\)\.$/);
  await click(view, "tn-settings-open");
  assert.equal(view.form, undefined);
  assert.match(view.message, /^Settings need this space's project, and git could not tell it: fatal: unsafe repository$/);
  fail = false;
  H.spaces = [space("DEF-8")]; render(view); await settle();
  H.spaces = [space("ABC-7")]; render(view); await settle();
  assert.equal(marker(), "imported");
  assert.deepEqual(H.shared.get(KEY), { settings: JSON.parse(raw), legacy: raw });
  assert.equal(view.unresolved, null);
});

test("settings: kept per project, shared by the repository's worktrees wherever they live", async () => {
  const g = gitLayout(), mine = makeVault({}, "mine");
  H.props = { vault: makeVault({}) };
  H.spaces = [space("ABC-7", { folder: g.herdr })];
  const view = await mount();
  await click(view, "tn-settings-open");
  assert.equal(view.form.project, g.repo);
  render(view);
  assert.ok(!UI.labels.has("tn-settings-elsewhere"), "no warning in its own project");
  view.form.inputs.vault.set_value(mine);
  await click(view, "tn-settings-save");
  assert.equal(saved(g.repo).vault, mine);
  await until(() => view.message?.endsWith("/mine"), "reload with the project's vault");

  H.props = { vault: makeVault({}), other: 1 }; // another panel, other props, in the worktree under the repo
  H.spaces = [space("ABC-7", { folder: g.wt })];
  const other = await mount();
  assert.equal(other.current().vault, mine, "same project, same settings");
  H.spaces = [space("ABC-7", { folder: g.plain })];
  render(other);
  await until(() => other.current().project === g.plain, "plain folder resolved");
  assert.notEqual(other.current().vault, mine, "a plain folder is its own project");

  await click(other, "tn-settings-open");
  H.spaces = [space("ABC-7", { folder: g.wt })];
  assert.equal(other.form.project, g.plain, "the form stays on its project after a space switch");
  assert.match(label(other, "tn-settings-elsewhere"), /another project/);
  other.form.inputs.new_in.set_value("Inbox");
  await click(other, "tn-settings-save");
  assert.equal(saved(g.plain).new_in, "Inbox");
  assert.equal(saved(g.repo).new_in, "");
});

// --- N2: settings in shared state, migrated from per-props localStorage --------------------------------

const KEY = settingsKey("/work/ABC-7");
const legacy = (s) => { localStorage.setItem("settings:/work/ABC-7", JSON.stringify(s)); return localStorage.getItem("settings:/work/ABC-7"); };
const marker = () => JSON.parse(localStorage.getItem("migrated:/work/ABC-7") ?? "null")?.outcome;
const notice = /^Kept this project's shared settings/;

test("migration (R1): runs when localStorage.getItem returns undefined for a missing key, as Herdr 0.1.20 does", async () => {
  assert.equal(localStorage.getItem("migrated:/work/ABC-7"), undefined, "the mock behaves like Herdr");
  H.props = {}; H.spaces = [space("ABC-7")];
  const raw = legacy({ new_in: "Old" });
  const view = await mount();
  assert.equal(marker(), "imported");
  assert.equal(saved("/work/ABC-7").new_in, "Old");
  assert.equal(localStorage.getItem("settings:/work/ABC-7"), raw, "the legacy value stays");
  assert.equal(view.notice, undefined);
  localStorage.removeItem("settings:/work/ABC-7"); localStorage.removeItem("migrated:/work/ABC-7");
  H.shared.clear();
  await mount();
  assert.equal(marker(), "none", "no legacy value: an explicit outcome");
  assert.equal(H.shared.size, 0);
});

test("migration: this store's old settings are imported once, with the raw string; the old key stays", async () => {
  const v1 = makeVault({}, "v1");
  H.props = {}; H.spaces = [space("ABC-7")];
  const raw = legacy({ vault: v1, new_in: "" });
  const a = await mount();
  assert.deepEqual(H.shared.get(KEY), { settings: JSON.parse(raw), legacy: raw });
  assert.equal(marker(), "imported");
  assert.ok(a.message.endsWith("/v1"), "the panel uses the imported vault");
  const sets = H.sets;
  const b = await mount(); // a second start with the same props (same store)
  assert.equal(H.sets, sets, "nothing written again");
  assert.equal(b.notice, undefined);
  assert.equal(localStorage.getItem("settings:/work/ABC-7"), raw, "the old key is kept");
});

test("migration: an old value never comes back after the shared value changed", async () => {
  const v1 = makeVault({}, "v1"), v2 = makeVault({}, "v2");
  H.props = {}; H.spaces = [space("ABC-7")];
  const raw = legacy({ vault: v1 });
  const a = await mount();
  await click(a, "tn-settings-open");
  a.form.inputs.vault.set_value(v2);
  await click(a, "tn-settings-save");
  assert.equal(saved("/work/ABC-7").vault, v2);
  assert.equal(H.shared.get(KEY).legacy, raw, "the imported raw string is kept through saves");

  localStorage.removeItem("migrated:/work/ABC-7"); // even with this store's marker lost
  const b = await mount();
  assert.equal(saved("/work/ABC-7").vault, v2);
  assert.equal(marker(), "same");
  assert.equal(b.notice, undefined);

  H.props = { other: 1 }; // another store holding the same old value: no conflict, no import
  localStorage.setItem("settings:/work/ABC-7", raw);
  const c = await mount();
  assert.equal(marker(), "same");
  assert.equal(c.notice, undefined);
  assert.equal(saved("/work/ABC-7").vault, v2);

  H.shared.clear(); // shared state lost (a corrupt shared.json), markers still set: no automatic import
  const d = await mount();
  assert.equal(H.shared.size, 0);
  await click(d, "tn-settings-open");
  assert.ok(UI.clicks.has("tn-settings-old"), "the form offers this panel's old settings");
  await click(d, "tn-settings-old");
  assert.equal(d.form.inputs.vault.value(), v1);
  assert.equal(H.shared.size, 0, "recovery fills the form only; Save keeps it");
});

test("two panels with different props share settings; a different old value keeps the shared one, with one notice", async () => {
  const v1 = makeVault({}, "v1"), v2 = makeVault({}, "v2");
  H.spaces = [space("ABC-7")];
  H.props = { tag: "a" }; const rawA = legacy({ vault: v1 });
  H.props = { tag: "b" }; const rawB = legacy({ vault: v2 });
  H.props = { tag: "a" }; const a = await mount();
  H.props = { tag: "b" }; const b = await mount();
  assert.equal(saved("/work/ABC-7").vault, v1, "the first panel to load imported");
  assert.equal(b.current().vault, v1, "the other panel sees the shared settings");
  assert.equal(marker(), "conflict");
  assert.match(b.notice, notice);
  render(b);
  assert.ok([...UI.labels.values()].some((l) => notice.test(l)), "the notice is shown");
  assert.equal(a.notice, undefined);
  H.props = { tag: "b" };
  const b2 = await mount();
  assert.equal(b2.notice, undefined, "one notice per store");

  await click(b, "tn-settings-open");
  assert.equal(b.notice, null, "opening Settings clears the notice");
  await click(b, "tn-settings-old");
  assert.equal(b.form.inputs.vault.value(), v2);
  await click(b, "tn-settings-save");
  assert.equal(saved("/work/ABC-7").vault, v2, "explicit recovery");
  H.props = { tag: "a" }; assert.equal(localStorage.getItem("settings:/work/ABC-7"), rawA, "old keys kept");
  H.props = { tag: "b" }; assert.equal(localStorage.getItem("settings:/work/ABC-7"), rawB);
});

test("settings: a save over another panel's change asks first: Reload form or Overwrite", async () => {
  H.spaces = [space("ABC-7")];
  H.props = { tag: "a" }; const a = await mount();
  H.props = { tag: "b" }; const b = await mount();
  H.props = { tag: "a" };
  await click(a, "tn-settings-open");
  a.form.inputs.new_in.set_value("A");
  H.props = { tag: "b" };
  await click(b, "tn-settings-open");
  b.form.inputs.new_in.set_value("B");
  await click(b, "tn-settings-save");
  H.props = { tag: "a" };
  await click(a, "tn-settings-save");
  assert.ok(a.form, "the form stays open");
  assert.equal(saved("/work/ABC-7").new_in, "B", "the other panel's save is kept");
  assert.match(label(a, "tn-settings-stale-text"), /^Another panel saved these settings since you opened this form: .*New notes in B/);
  await click(a, "tn-settings-reload");
  assert.equal(a.form.inputs.new_in.value(), "B");
  assert.equal(a.form.stale, null);
  a.form.inputs.new_in.set_value("A2");
  await click(a, "tn-settings-save");
  assert.equal(a.form, null);
  assert.equal(saved("/work/ABC-7").new_in, "A2");

  await click(a, "tn-settings-open");
  a.form.inputs.new_in.set_value("A3");
  H.shared.set(KEY, { settings: { new_in: "C" }, legacy: null }); // another panel again
  await click(a, "tn-settings-save");
  assert.ok(a.form);
  await click(a, "tn-settings-overwrite");
  assert.equal(a.form, null);
  assert.equal(saved("/work/ABC-7").new_in, "A3");
});

test("refresh: another panel's save shows when this panel regains focus, on a project change and when the form opens", async () => {
  const v1 = makeVault({}, "v1"), v2 = makeVault({}, "v2"), v3 = makeVault({}, "v3");
  H.props = {}; H.spaces = [space("ABC-7")];
  H.shared.set(KEY, { settings: { vault: v1 }, legacy: null });
  const view = await mount();
  assert.ok(view.message.endsWith("/v1"));
  H.shared.set(KEY, { settings: { vault: v2 }, legacy: null }); // another panel saved; nothing re-renders this one
  await settle();
  assert.ok(view.message.endsWith("/v1"));
  H.focused = { space: "ABC-7", tab: "t", pane: "notes", terminal: null, cwd: null }; // focus comes back: Herdr renders
  render(view);
  await until(() => view.message?.endsWith("/v2"), "reload on focus");

  H.shared.set(settingsKey("/work/DEF-8"), { settings: { vault: v3 }, legacy: null });
  H.spaces = [space("DEF-8")];
  render(view);
  await until(() => view.message?.endsWith("/v3"), "reload on a project change");

  H.shared.set(settingsKey("/work/DEF-8"), { settings: { vault: v3, new_in: "Y" }, legacy: null });
  await click(view, "tn-settings-open");
  assert.equal(view.form.inputs.new_in.value(), "Y", "the form opens on the current shared value");
});

test("flags: creating and editing are off unless allowed, and the form turns them on", async () => {
  const root = makeVault({ "ABC-1.md": "# one\n" });
  H.props = { vault: root, allow_create: false, allow_edit: false }; H.spaces = [space("ABC-1")];
  const view = await mount();
  UI.clicks.clear(); render(view);
  assert.ok(!UI.clicks.has("tn-mode"), "no Edit button");
  H.spaces = [space("ABC-2")];
  render(view);
  await until(() => view.message?.startsWith("No notes for ABC-2"), "reload");
  UI.clicks.clear(); render(view);
  assert.ok(view.offer && !UI.clicks.has("tn-create"), "no Create button");
  await view.create(cx);
  assert.ok(!existsSync(join(root, "ABC-2.md")), "create refuses");

  await click(view, "tn-settings-open");
  await click(view, "tn-allow_create");
  await click(view, "tn-allow_edit");
  await click(view, "tn-settings-save");
  await click(view, "tn-create");
  await until(() => view.doc?.editor, "created note opens in the editor");
  assert.equal(readFileSync(join(root, "ABC-2.md"), "utf8"), "# ABC-2\n");
});

test("a stale load that finishes after a space switch is dropped", async () => {
  H.props = { vault: ticketVault() };
  const calls = [];
  H.exec = (...a) => { if (isGit(a)) return DEFAULTS.exec(...a); const d = deferred(); calls.push({ a, d }); return d.promise; }; // git: the project
  H.spaces = [space("ABC-1")];
  const view = new LinkedNotes();
  view.init({}, cx);
  await settle();
  H.spaces = [space("DEF-2")]; render(view); await settle();
  assert.equal(calls.length, 2);
  calls[1].d.resolve(await DEFAULTS.exec(...calls[1].a));
  await until(() => view.doc, "DEF-2 shown");
  calls[0].d.resolve(await DEFAULTS.exec(...calls[0].a));
  await settle();
  assert.ok(view.doc.path.endsWith("DEF-2-index.md"), "the late ABC-1 result changed nothing");
  assert.equal(view.files.length, 1);
});

test("settings: Cancel releases the form inputs and drops the changes", async () => {
  H.props = { vault: makeVault({}) }; H.spaces = [space("ABC-7")];
  const view = await mount();
  await click(view, "tn-settings-open");
  const inputs = Object.values(view.form.inputs);
  inputs[0].set_value("/elsewhere");
  await click(view, "tn-settings-cancel");
  assert.equal(view.form, null);
  assert.ok(inputs.every((i) => i.released), "inputs released");
  assert.equal(H.shared.get(settingsKey("/work/ABC-7")), undefined);
});

test("herdr-app check: mounting starts no exec, file read, watch or rename", async () => {
  H.checking = true;
  H.props = { vault: ticketVault() };
  H.spaces = [space("ABC-1")];
  H.panes = [{ pane: "p1", mod: "cx-linked-notes", name: "" }];
  const calls = [];
  H.exec = async (...a) => { calls.push(["exec", a]); return DEFAULTS.exec(...a); };
  H.read = async (...a) => { calls.push(["read", a]); return DEFAULTS.read(...a); };
  H.write = async (...a) => { calls.push(["write", a]); return DEFAULTS.write(...a); };
  const view = new LinkedNotes();
  view.init({}, cx);
  render(view);
  H.spaces = [space("DEF-2")]; // render schedules a deferred load on a space switch
  render(view);
  await settle();
  assert.deepEqual(calls, []);
  assert.equal(H.watches.length, 0);
  assert.deepEqual(H.runs, []);
  assert.equal(cx.timers.length, 0, "no timer");
});

// --- context (N1): which terminal, which names, and when the panel waits ------------------------------

const where = (r) => [r.from, r.cwd.split("/").pop(), r.branch];

test("context: the split seed survives focus moving to the new Notes pane (fixture 1)", () => {
  const [s] = fixture("1-split-mod-pane.json"), last = new Map();
  assert.deepEqual(where(resolve(snap(s.atInit), last)), ["terminal", "shop-web", "feat/discount-codes"]);
  assert.deepEqual(where(resolve(snap(s.atFirstRender), last)), ["last terminal", "shop-web", "feat/discount-codes"]);
});

test("context: a mod pane focused with nothing remembered uses the tab's terminal, not the space (fixture 4)", () => {
  const [s] = fixture("4-mod-pane-focused.json");
  assert.deepEqual(where(resolve(snap(s.now), new Map())), ["tab terminal", "shop-web", "feat/discount-codes"]);
});

test("context: the remembered terminal is read live, and a closed one falls back to the tab (fixtures 2, 5)", () => {
  const last = new Map(), two = fixture("2-two-terminals-focus.json"), five = fixture("5-close-terminal.json");
  assert.deepEqual(where(resolve(snap(two[2].now), last)), ["terminal", "branch-lab", "two"]);
  assert.deepEqual(where(resolve(snap(five[0].now), last)), ["last terminal", "branch-lab", "two"]);
  assert.deepEqual(where(resolve(snap(five[1].now), last)), ["tab terminal", "shop-web", "feat/discount-codes"]);
});

test("context: coming back to a space with the mod focused restores its terminal (fixture 6)", () => {
  const steps = fixture("6-space-switch.json"), last = new Map();
  resolve(snap(steps[1].now), last);
  assert.deepEqual(where(resolve(snap(steps[0].now), last)), ["terminal", "shop-api", "feat/discount-codes"]);
  assert.deepEqual(where(resolve(snap(steps[2].now), last)), ["last terminal", "shop-web", "feat/discount-codes"]);
});

test("context: a layout block has no branch; a block on another machine is remote", () => {
  const space = { id: "s", folder: "/w", tabs: [] };
  const r = resolve({ space, panes: [], focused: { space: "s", tab: "t", pane: null, terminal: "box/t3", cwd: "/srv/x" } }, new Map());
  assert.deepEqual([r.cwd, r.branch, r.machine], ["/srv/x", null, "box"]);
});

test("context: a folder with no name (/tmp) keeps the space's last names; a cd with the same names keeps the key", () => {
  const steps = fixture("3-cd-live.json"), last = new Map(), memo = new Map();
  H.props = { vault: "/v" };
  use(steps[0].now);
  const before = subject(last, memo);
  assert.deepEqual([before.names, before.hint], [["discount-codes"], null]);
  use(steps[2].now);
  assert.equal(H.focused.cwd, "/private/tmp");
  const after = subject(last, memo);
  assert.deepEqual(after.names, ["discount-codes"]);
  assert.match(after.hint, /^Showing notes for discount-codes: the terminal's folder has no task name\.$/);
  assert.equal(after.key, before.key);
  assert.equal(subject(new Map(), new Map()), null, "nothing remembered and no name in the space: no subject");

  terminal("work", "/r/.worktrees/csv-export", null);
  const root = subject().key;
  terminal("work", "/r/.worktrees/csv-export/src", null);
  assert.equal(subject().key, root, "vault set: a subfolder keeps the key");
  H.props = {};
  terminal("ABC-1", "/r/app", null);
  const nearest = subject().key;
  terminal("ABC-1", "/r/app/src", null);
  assert.notEqual(subject().key, nearest, "no vault: the nearest notes/ depends on the folder");
});

test("context: a remote space says so and searches nothing", async () => {
  H.props = { vault: ticketVault() }; H.spaces = [space("ABC-1", { machine: "box" })];
  const calls = [];
  H.exec = async (...a) => { calls.push(a); return DEFAULTS.exec(...a); };
  H.read = async (...a) => { calls.push(a); return DEFAULTS.read(...a); };
  const view = await mount();
  assert.equal(view.message, "Notes for remote spaces are not supported (this space is on box).");
  assert.deepEqual(calls, []);
  assert.equal(view.doc, null);
});

test("context: focusing the Notes pane itself keeps the open editor and reloads nothing (fixture 1)", async () => {
  const [s] = fixture("1-split-mod-pane.json");
  H.props = { vault: makeVault({ "discount-codes/index.md": "# dc\n" }) };
  let searches = 0;
  H.exec = async (...a) => { if (a[0] === "sh") searches++; return DEFAULTS.exec(...a); };
  use(s.atInit);
  const view = new LinkedNotes();
  view.init({}, cx);
  use(s.atFirstRender); // the split moved focus to the new pane: no terminal, space.branch null
  render(view);
  await until(() => view.doc, "note shown");
  await editIndex(view, "mine");
  use(s.now);
  render(view); await settle(); render(view);
  assert.equal(editor(view)?.value(), "mine");
  assert.equal(searches, 1);
  assert.ok(!UI.labels.has("tn-next"), "no new-context notice");
  assert.equal(view.message, null);
});

test("context: an open settings form waits; closing it switches", async () => {
  H.props = { vault: ticketVault() }; H.spaces = [space("ABC-1")];
  const view = await mount();
  await click(view, "tn-settings-open");
  H.spaces = [space("DEF-2")];
  render(view); await settle();
  assert.ok(view.form, "form kept");
  assert.ok(view.doc.path.endsWith("ABC-1-index.md"));
  assert.equal(label(view, "tn-next"), "New context: DEF-2");
  await click(view, "tn-settings-cancel");
  await until(() => view.doc?.path.endsWith("DEF-2-index.md"), "DEF-2 shown");
});

test("context: a conflict waits until Discard, with no Switch button", async () => {
  const root = ticketVault(), file = join(root, "Tickets/ABC-1/ABC-1-index.md");
  H.props = { vault: root }; H.spaces = [space("ABC-1")];
  const view = await mount();
  await editIndex(view, "mine");
  writeFileSync(file, "theirs");
  await click(view, "tn-mode");
  assert.equal(view.doc.conflict, "changed");
  H.spaces = [space("DEF-2")];
  render(view); await settle();
  assert.match(label(view, "tn-next"), /^New context: DEF-2\. Overwrite or discard/);
  assert.ok(!UI.clicks.has("tn-switch"));
  assert.equal(editor(view)?.value(), "mine");
  await click(view, "tn-discard");
  await until(() => view.doc?.path.endsWith("DEF-2-index.md"), "DEF-2 shown");
  assert.equal(readFileSync(file, "utf8"), "theirs");
});

// --- N3: header, tooltips, states ---------------------------------------------------------------

test("header: the title's tooltip is the note's path with ~; actions carry tooltips", async () => {
  H.home = realpathSync(tmpdir());
  const root = ticketVault();
  H.props = { vault: root };
  H.spaces = [space("ABC-1")];
  const view = await mount();
  render(view);
  assert.equal(UI.tooltips.get("tn-title"), `~${join(root, "Tickets/ABC-1/ABC-1-index.md").slice(H.home.length)}`);
  for (const id of ["tn-mode", "tn-open", "tn-settings-open"]) assert.ok(UI.tooltips.get(id), `${id} has a tooltip`);
  assert.equal(UI.labels.get("tn-open"), "Obsidian ↗");
});

test("header: below 360 px (after zoom) actions show icons only and keep their tooltips", async () => {
  const root = ticketVault();
  H.props = { vault: root };
  H.spaces = [space("ABC-1")];
  const view = await mount();
  render(view);
  const resize = (width) => { UI.sizes.get("cx-linked-notes")({ width, height: 600 }, cx); UI.labels.clear(); UI.tooltips.clear(); render(view); };
  resize(359);
  for (const id of ["tn-mode", "tn-open", "tn-settings-open"]) {
    assert.ok(!UI.labels.has(id), `${id} has no label`);
    assert.ok(UI.tooltips.get(id), `${id} keeps its tooltip`);
  }
  H.zoom = 2; resize(700); // 350 px at zoom 2
  assert.ok(!UI.labels.has("tn-open"), "narrow after dividing by zoom");
  H.zoom = 1; resize(360);
  assert.equal(UI.labels.get("tn-open"), "Obsidian ↗");
  assert.equal(UI.labels.get("tn-settings-open"), "Settings");
});

test("states: no notes is a dim info line with a Create tooltip; a failed search is an error with a detail line", async () => {
  const root = ticketVault();
  H.props = { vault: root };
  H.spaces = [space("XYZ-9")];
  const view = await mount();
  assert.equal(view.failed, false);
  render(view);
  assert.match(UI.labels.get("tn-note-0-text"), /^No notes for XYZ-9 in /);
  assert.ok(!UI.labels.has("tn-note-0-detail"), "info stays one line");
  assert.match(UI.tooltips.get("tn-create"), /XYZ-9\.md, then open it$/);
  H.props = { vault: join(root, "missing") };
  H.spaces = [space("XYZ-8")];
  render(view);
  await until(() => view.message?.startsWith("Notes folder not found"), "error");
  assert.equal(view.failed, true);
  UI.labels.clear(); render(view);
  assert.equal(UI.labels.get("tn-note-0-text"), "Notes folder not found");
  assert.equal(UI.labels.get("tn-note-0-detail"), join(root, "missing"));
});

// --- R3: focus moves between terminals without a re-render (Herdr 0.1.20, observed) ------------------

// Two terminals in one space; `focus` is "a" (ABC-1 worktree) or "b" (DEF-2 worktree).
function twoTerminals(focus) {
  H.spaces = [space("work", { tabs: [{ id: "tb" }] })];
  H.panes = [{ pane: "a", terminal: "ta", tab: "tb", cwd: "/r/.worktrees/ABC-1", branch: null },
    { pane: "b", terminal: "tb", tab: "tb", cwd: "/r/.worktrees/DEF-2", branch: null }];
  const p = H.panes.find((x) => x.pane === focus);
  H.focused = { space: "work", tab: "tb", pane: p.pane, terminal: p.terminal, cwd: p.cwd };
}

test("context: a focus change between terminals shows the new notes within one tick, both ways, with no render trigger", async () => {
  H.props = { vault: ticketVault() };
  twoTerminals("a");
  const view = await mount();
  assert.ok(view.doc.path.endsWith("ABC-1-index.md"));
  assert.equal(cx.timers.filter((t) => !t.cancelled).length, 1, "one timer");
  assert.equal(cx.timers[0].ms, 1000);
  twoTerminals("b");
  await settle();
  assert.ok(view.doc.path.endsWith("ABC-1-index.md"), "nothing re-renders by itself");
  await poll(view);
  await until(() => view.doc?.path.endsWith("DEF-2-index.md"), "DEF-2 shown after one tick");
  twoTerminals("a");
  await poll(view);
  await until(() => view.doc?.path.endsWith("ABC-1-index.md"), "ABC-1 shown after one tick");
  await view.close();
  assert.ok(cx.timers.every((t) => t.cancelled), "close cancels the timer");
});

test("context: a tick with an unchanged key searches nothing and redraws nothing", async () => {
  H.props = { vault: ticketVault() };
  twoTerminals("a");
  let searches = 0;
  H.exec = async (...a) => { if (a[0] === "sh") searches++; return DEFAULTS.exec(...a); };
  const view = await mount();
  assert.equal(searches, 1);
  const notified = cx.notified;
  await poll(view);
  H.panes[0].cwd = H.focused.cwd = "/r/.worktrees/ABC-1/src"; // a cd that keeps the names keeps the key
  await poll(view); await poll(view);
  assert.equal(searches, 1);
  assert.equal(cx.notified, notified);
});

test("context: a focus change with an open edit shows the notice and keeps the edit", async () => {
  H.props = { vault: ticketVault() };
  twoTerminals("a");
  let searches = 0;
  H.exec = async (...a) => { if (a[0] === "sh") searches++; return DEFAULTS.exec(...a); };
  const view = await mount();
  await editIndex(view, "mine");
  twoTerminals("b");
  await poll(view); await poll(view);
  assert.equal(editor(view)?.value(), "mine");
  assert.ok(view.doc.path.endsWith("ABC-1-index.md"));
  assert.equal(label(view, "tn-next"), "New context: DEF-2");
  assert.equal(searches, 1);
  await click(view, "tn-switch");
  await until(() => view.doc?.path.endsWith("DEF-2-index.md"), "Switch loads DEF-2");
});

test("context: without a vault, the repo and a worktree nested in it are different notes/ lookups", async () => {
  const r = makeVault({ "notes/SQ-1.md": "# repo\n", ".worktrees/x/notes/SQ-1.md": "# worktree\n", ".worktrees/x/src/a": "" }, "r");
  H.props = {};
  terminal("SQ-1", r, null);
  const view = await mount();
  assert.equal(view.doc?.path, join(r, "notes/SQ-1.md"));
  terminal("SQ-1", join(r, ".worktrees/x"), null);
  render(view);
  await until(() => view.doc?.path === join(r, ".worktrees/x/notes/SQ-1.md"), "root -> nested worktree reloads");
  terminal("SQ-1", join(r, ".worktrees/x/src"), null);
  const key = view.key;
  assert.equal(view.current().key, key, "a cd inside the worktree keeps the key");
  terminal("SQ-1", r, null);
  render(view);
  await until(() => view.doc?.path === join(r, "notes/SQ-1.md"), "nested worktree -> root reloads");
});

// --- P3 ---------------------------------------------------------------------------------------------

test("settings: non-string values in shared state or props are ignored, never crash render", async () => {
  const root = ticketVault();
  H.props = { vault: root, template: 7 }; H.spaces = [space("ABC-1")];
  H.shared.set(settingsKey("/work/ABC-1"), { settings: { vault: 5, new_in: { a: 1 }, template: ["x"], allow_edit: true }, legacy: null });
  const view = await mount();
  assert.ok(view.doc.path.endsWith("ABC-1-index.md"), "the props vault applies");
  await click(view, "tn-settings-open");
  assert.equal(view.form.inputs.vault.value(), root);
  assert.equal(view.form.inputs.new_in.value(), "");
  assert.equal(view.form.inputs.template.value(), "");
  H.shared.set(settingsKey("/work/ABC-1"), { settings: { vault: 9, new_in: null }, legacy: null }); // another panel, hand-edited
  await click(view, "tn-settings-save");
  assert.match(label(view, "tn-settings-stale-text"), /Notes folder \(default\)/);
  H.props = { vault: 3 }; H.shared.clear();
  render(view);
});

test("settings: a sibling worktree outside the repo is the same project, a plain folder is another", async () => {
  const g = gitLayout();
  H.props = { vault: makeVault({}) };
  H.spaces = [space("ABC-7", { folder: g.wt })];
  const view = await mount();
  await click(view, "tn-settings-open");
  assert.equal(view.form.project, g.repo);
  H.spaces = [space("ABC-7", { folder: g.herdr })]; // seen first while the form waits
  UI.labels.clear(); render(view);
  assert.ok(!UI.labels.has("tn-settings-elsewhere"), "unresolved yet: no claim either way");
  await until(() => view.ids.has(g.herdr), "sibling resolved"); UI.labels.clear(); render(view);
  assert.ok(!UI.labels.has("tn-settings-elsewhere"), "same repository: no another-project line");
  H.spaces = [space("ABC-7", { folder: g.plain })];
  render(view); await until(() => view.ids.has(g.plain), "plain resolved");
  assert.match(label(view, "tn-settings-elsewhere"), /another project/);
});

test("editors are released when leaving them: switching notes, View and Discard", async () => {
  const root = ticketVault();
  H.props = { vault: root }; H.spaces = [space("ABC-1")];
  const view = await mount();
  await editIndex(view, "one");
  let e = editor(view);
  await click(view, "tn-file-1");
  await until(() => view.doc?.path.endsWith("ABC-1-plan.md"), "plan shown");
  assert.ok(e.released, "switching notes releases the editor");
  await editIndex(view, "two");
  e = editor(view);
  await click(view, "tn-mode");
  await until(() => editor(view) === null, "View closes the editor");
  assert.ok(e.released, "View releases the editor");
  await editIndex(view, "three");
  e = editor(view);
  writeFileSync(join(root, "Tickets/ABC-1/ABC-1-plan.md"), "theirs");
  await click(view, "tn-save");
  assert.equal(view.doc.conflict, "changed");
  await click(view, "tn-discard");
  assert.ok(e.released, "Discard releases the editor");
  assert.equal(view.doc.base, "theirs");
});

// --- images -----------------------------------------------------------------------------------

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
const shot = new Map([["a.png", { src: "A" }], ["b.png", { src: "B" }]]);
const pic = (src, label = `${src.toLowerCase()}.png`, w = null) => ({ src, label, w }), A = pic("A"), B = pic("B");

test("images: a note without images, or with them only in code, stays one untouched text", () => {
  for (const text of ["# Title\n\ntext", "```md\n![[a.png]]\n```", "```md\r\n![[a.png]]\r\n```\r\n", "~~~\n```\n![[a.png]]\n~~~", "use `![[a.png]]` here", "text\n\n    ![[a.png]]", "\\![a](a.png)", "![[other note]]", "- x\n  ```\n  ![[a.png]]\n  ```"])
    assert.deepEqual(blocks(text, shot), [text]);
});

test("images: one alone on its line becomes a picture in place, with Obsidian's sizes", () => {
  assert.deepEqual(blocks("one\n![[a.png]]\ntwo", shot), ["one", A, "two"]);
  assert.deepEqual(blocks("![x](a.png)", shot), [pic("A", "x")]);
  assert.deepEqual(blocks("![[a.png|300]]\n![[b.png|Alt|20x10]]\n![Alt|40](<a.png> \"title\")", shot),
    [pic("A", "a.png", 300), pic("B", "Alt", 20), pic("A", "Alt", 40)]);
});

test("images: within text, lists and tables the label stays and the picture goes below, never splitting the block", () => {
  assert.deepEqual(blocks("see ![the _form_](a.png) now\nmore\n\nnext", shot), ["see the \\_form\\_ now\nmore\n", pic("A", "the _form_"), "next"]);
  assert.deepEqual(blocks("- one ![[a.png]]\n  - sub\n\n  para\n- two\n  ![[b.png]]", shot), ["- one a.png\n  - sub\n\n  para", A, "- two\n  b.png", B]);
  assert.deepEqual(blocks("| a | b |\n|---|---|\n| ![[a.png\\|50]] | x |\n| y | z |\n# H", shot),
    ["| a | b |\n|---|---|\n| a.png | x |\n| y | z |", pic("A", "a.png", 50), "# H"]);
});

test("images: remote ones become links, embedded, missing and loading ones become text", () => {
  assert.deepEqual(blocks("![logo](https://example.com/a(1).png?x=1)", shot), ["[logo ↗](<https://example.com/a(1).png?x=1>)"]);
  assert.deepEqual(blocks("![](data:image/png;base64,AAAA)", shot), ["*Image not shown: embedded image*"]);
  assert.deepEqual(blocks("![[c.png]]", new Map([["c.png", { error: "Image not found" }]])), ["*Image not found: c.png*"]);
  assert.deepEqual(blocks("![[a.png]]"), ["a.png"]);
  assert.deepEqual(targets("![](https://example.com/a.png) ![[a.png]] ![x](my%20b.png) `![[c.png]]`"), ["a.png", "my b.png"]);
});

test("images: link definitions reach every piece of text, footnotes and fenced ones do not", () => {
  assert.deepEqual(blocks("[docs][d]\n\n![[a.png]]\n\nmore\n\n[d]: https://example.com\n[^1]: foot\n```\n[x]: y\n```", shot),
    ["[d]: https://example.com\n\n[docs][d]\n", A, "[d]: https://example.com\n\n\nmore\n\n[d]: https://example.com\n[^1]: foot\n```\n[x]: y\n```"]);
});

test("images: a very long line stays as it is and costs nothing", () => {
  const line = "![".repeat(20_000), start = Date.now();
  assert.deepEqual(blocks(line, shot), [line]);
  assert.ok(Date.now() - start < 500);
});

test("images: the folder is watched again while the image search still runs", async () => {
  const root = makeVault({ "ABC-1.md": "![[a.png]]", "a.png": PNG });
  H.appHome = makeVault({}, "app"); H.spaces = [space("ABC-1")]; H.props = { vault: root };
  const view = await mount();
  await until(() => view.doc.images.size, "first search");
  const exec = H.exec, n = H.watches.length, gate = deferred();
  H.exec = async (...a) => { await gate.promise; return exec(...a); };
  H.watches.at(-1).fire([join(root, "a.png")]);
  await until(() => H.watches.length > n, "the next watch");
  gate.resolve();
  await settle();
});

test("images: names resolve like Obsidian's and never leave the vault", () => {
  const files = ["/v/n/a.png", "/v/a.png", "/v/att/b.png", "/v/deep/er/b.png", "/v/deep/c.png", "/v/zz/deep/c.png", "/v/n/caf\u0065\u0301.png"];
  const at = (t, att = null) => resolveImage(t, "/v/n/note.md", "/v", att, files);
  assert.equal(at("a.png"), "/v/n/a.png");
  assert.equal(at("../a.png"), "/v/a.png");
  assert.equal(at("/a.png"), "/v/a.png");
  assert.equal(at("/v/att/b.png"), "/v/att/b.png");
  assert.equal(at("b.png"), "/v/att/b.png");
  assert.equal(at("b.png", "deep/er"), "/v/deep/er/b.png");
  assert.equal(at("C.PNG"), "/v/deep/c.png");
  assert.equal(at("caf\u00e9.png"), "/v/n/caf\u0065\u0301.png");
  for (const t of ["../../etc/x.png", "/etc/x.png", "er.png", ""]) assert.equal(at(t), undefined);
});

test("images: found ones are linked under Herdr's folder, a changed one under a new name; outside, large and unsupported ones are not", async () => {
  const root = makeVault({ "n/note.md": "", ".obsidian/app.json": '{"attachmentFolderPath":"att"}', "att/it's $(x) é.png": PNG, "att/big.png": "", ".trash/t.png": PNG, "x.avif": "" });
  const outside = makeVault({ "secret.png": PNG }, "outside");
  symlinkSync(join(outside, "secret.png"), join(root, "n/secret.png"));
  truncateSync(join(root, "att/big.png"), 20 * 1024 * 1024 + 1);
  H.appHome = makeVault({}, "app");
  const text = "![[it's $(x) é.png]] ![[big.png]] ![[secret.png]] ![[t.png]] ![[x.avif]] ![](../../outside/secret.png)";
  const go = () => findImages(text, join(root, "n/note.md"), root);
  const first = await go();
  assert.deepEqual(targets(text).map((t) => first.get(t).error), [undefined, "Image over 20 MB", "Image not found", "Image not found", "Image type not supported", "Image not found"]);
  const src = first.get("it's $(x) é.png").src;
  assert.deepEqual(readFileSync(join(H.appHome, src)), PNG);
  assert.equal((await go()).get("it's $(x) é.png").src, src);
  writeFileSync(join(root, "att/it's $(x) é.png"), "changed");
  const second = (await go()).get("it's $(x) é.png").src;
  assert.notEqual(second, src);
  assert.equal(readFileSync(join(H.appHome, second), "utf8"), "changed");
});

test("images: image() only gets a link name the mod built, whatever the note asks for", async () => {
  const root = makeVault({ "n/note.md": "", "n/ok.png": PNG, "n/evil.svg": "<svg/>", "n/a\nb'\".png": PNG });
  const outside = join(makeVault({ "x.png": PNG }, "outside"), "x.png");
  H.appHome = makeVault({}, "app");
  const bad = ["http://h/ok.png", "HTTP://h/ok.png", "//h/ok.gif", "data:image/png;base64,AA", "smb://h/ok.png", `file://${outside}`, outside, "../../x.png", "evil.svg"];
  for (const t of bad) {
    const text = `![](${t})\n\n![[${t}]]`, shown = blocks(text, await findImages(text, join(root, "n/note.md"), root));
    assert.ok(shown.every((b) => typeof b === "string"), `${t}: ${JSON.stringify(shown)}`);
  }
  const good = `![](ok.png) ![](a%0Ab'%22.png) ![](file://${encodeURI(root)}/n/ok.png)`;
  const shown = blocks(good, await findImages(good, join(root, "n/note.md"), root));
  assert.equal(shown.length, 3);
  for (const b of shown) assert.match(b.src, /^data\/cx-linked-notes\/images\/\d+-\d+-\d+\.png$/);
  assert.equal(shown[1].label, "a?b'\".png");
});

test("images: at most 50 show in a note", () => {
  const shown = blocks("![[a.png]]\n".repeat(52), shot);
  assert.equal(shown.filter((b) => b.src).length, 50);
  assert.match(shown.at(-1), /over 50 in this note: a\.png\*$/m);
});

test("images: at most 50 different ones are linked", async () => {
  const names = Array.from({ length: 52 }, (_, i) => `i${i}.png`);
  const root = makeVault(Object.fromEntries([["n.md", ""], ...names.map((n) => [n, PNG])]));
  H.appHome = makeVault({}, "app");
  const found = await findImages(names.map((n) => `![[${n}]]`).join("\n"), join(root, "n.md"), root);
  assert.equal([...found.values()].filter((v) => v.src).length, 50);
  assert.match(found.get("i51.png").error, /over 50/);
});

test("images: the panel shows the note's image, and one added later when the folder changes", async () => {
  const root = makeVault({ "ABC-1.md": "---\na: b\n---\nbefore\n\n![[a.png]]\n\nafter" });
  H.appHome = makeVault({}, "app"); image.shown.length = 0;
  H.spaces = [space("ABC-1")]; H.props = { vault: root };
  const view = await mount();
  await until(() => view.doc.images.size, "first search");
  render(view);
  assert.equal(image.shown.length, 0);
  writeFileSync(join(root, "a.png"), PNG);
  H.watches.at(-1).fire([join(root, "a.png")]);
  await until(() => view.doc.images.get("a.png")?.src, "the new image");
  render(view);
  assert.match(image.shown.at(-1), /^data\/cx-linked-notes\/images\/\d+-\d+-\d+\.png$/);
  assert.equal(TextView.last, "\nafter");
});
