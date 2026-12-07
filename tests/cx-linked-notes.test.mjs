// Regression tests for mods/cx-linked-notes. Run: node --import ./tests/register.mjs --test tests/
//
// Search tests run the real FIND script with /bin/sh and the system's find on temporary folders.
// Panel tests drive the view through mocked Herdr modules (tests/mocks): clicks call the recorded
// on_click handlers, and file reads, writes and searches are held with controlled promises where a
// test needs a particular order. They do not exercise Herdr's renderer; see README for manual checks.
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, symlinkSync, realpathSync, chmodSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { H, reset } from "herdr";
import { UI } from "gpui-kit";
import { editors, TextView } from "gpui-base";
import LinkedNotes, { findNotes, match, subject, frontmatter } from "../mods/cx-linked-notes/main.js";

const DEFAULTS = { exec: H.exec, read: H.read, write: H.write };

afterEach(() => { const errors = cx.errors.splice(0); assert.deepEqual(errors.map(String), []); });

beforeEach(() => {
  reset();
  Object.assign(H, DEFAULTS, { home: tmpdir() });
  UI.clicks.clear(); UI.labels.clear();
  editors.length = 0;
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

const space = (name, extra = {}) => ({ name, folder: `/work/${name}`, branch: null, machine: null, active: true, tabs: [], ...extra });

function deferred() {
  let resolve, reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

// notify throws during render, as in GPUI; render() below marks that window.
const cx = {
  errors: [], rendering: false,
  notify() { if (cx.rendering) throw new Error("notify during render"); },
  stop_propagation() {},
  // Like GPUI: calls the body at once and adopts its promise.
  spawn(fn) { const p = (async () => fn(cx))(); p.catch((e) => cx.errors.push(e)); return p; },
  sleep: () => new Promise(() => {}),
  timer: { after: (ms, fn) => setTimeout(() => fn(cx), ms) },
};

function render(view) { cx.rendering = globalThis.__rendering = true; try { view.render(cx); } finally { cx.rendering = globalThis.__rendering = false; } }

const tick = () => new Promise((r) => setTimeout(r, 2));
async function until(check, what = "condition") {
  for (let i = 0; i < 500; i++) { if (check()) return; await tick(); }
  throw new Error(`timed out waiting for ${what}`);
}
const settle = async () => { for (let i = 0; i < 20; i++) await tick(); };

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

test("1. switching spaces keeps a dirty edit as a draft and recovers it", async () => {
  const root = ticketVault();
  H.props = { vault: root };
  H.spaces = [space("ABC-1")];
  const view = await mount();
  await editIndex(view, "mine");
  H.write = async () => { throw new Error("disk full"); };
  H.spaces = [space("DEF-2")];
  render(view);
  await until(() => view.doc?.path.endsWith("DEF-2-index.md"), "DEF-2 shown");
  H.write = DEFAULTS.write;
  H.spaces = [space("ABC-1")];
  render(view);
  await until(() => view.doc?.path.endsWith("ABC-1-index.md"), "ABC-1 shown");
  assert.equal(editor(view)?.value(), "mine");
  assert.ok(view.doc.recovered);
  await click(view, "tn-save");
  assert.equal(readFileSync(join(root, "Tickets/ABC-1/ABC-1-index.md"), "utf8"), "mine");
  assert.equal(localStorage.getItem(`draft:${view.doc.path}`), null);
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

test("5. a save that lands after a space switch cannot touch the new document", async () => {
  const root = ticketVault();
  H.props = { vault: root }; H.spaces = [space("ABC-1")];
  const view = await mount();
  await editIndex(view, "mine");
  const held = deferred();
  H.write = async (...a) => { await held.promise; return DEFAULTS.write(...a); };
  editor(view).emit("blur", cx);
  await settle();
  H.spaces = [space("DEF-2")];
  render(view);
  await until(() => view.doc?.path.endsWith("DEF-2-index.md"), "DEF-2 shown");
  held.resolve();
  await settle();
  assert.equal(view.doc.base, "# DEF-2 index\n");
  assert.equal(view.doc.conflict, null);
  assert.equal(readFileSync(join(root, "Tickets/ABC-1/ABC-1-index.md"), "utf8"), "mine");
  assert.equal(localStorage.getItem(`draft:${join(root, "Tickets/ABC-1/ABC-1-index.md")}`), null);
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
  H.exec = (...a) => { const d = deferred(); calls.push({ a, d }); return d.promise; };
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

test("name: ID from space name, folder or branch; worktree then branch fallback", () => {
  H.spaces = [space("work", { folder: "/r/.worktrees/x", branch: "feat/ABC-9-thing" })];
  assert.deepEqual(subject().names, ["ABC-9"]);
  H.spaces = [space("work", { folder: "/r/.worktrees/csv-export", branch: "feat/csv" })];
  assert.deepEqual(subject().names, ["csv-export", "csv"]);
  H.spaces = [space("work", { folder: "/r/app", branch: "main" })];
  assert.equal(subject(), null);
  H.spaces = [space("work", { folder: "/r/app", branch: "feat/thing", machine: "remote" })];
  assert.equal(subject(), null);
  H.home = "/home/me"; H.props = { vault: "~/Notes" };
  H.spaces = [space("ABC-1")];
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

test("Obsidian gets an encoded obsidian:// URL; a failure is shown", async () => {
  const root = makeVault({ "ABC-1/a b&c#.md": "" });
  H.props = { vault: root }; H.spaces = [space("ABC-1")];
  const view = await mount();
  const seen = [];
  H.exec = async (cmd, args) => { seen.push(args.at(-1)); return { code: 1, stdout: "", stderr: "no handler" }; };
  await click(view, "tn-obsidian");
  assert.equal(seen[0], `obsidian://open?path=${encodeURIComponent(join(root, "ABC-1/a b&c#.md"))}`);
  assert.match(view.message, /Could not open Obsidian: no handler/);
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
  assert.equal(JSON.parse(localStorage.getItem("settings:/work/ABC-7")).vault, second, "cancel keeps the saved settings");

  await click(view, "tn-settings-open");
  const vault = view.form.inputs.vault;
  assert.ok(vault.focused, "the first field has focus");
  vault.set_value("/elsewhere");
  render(view);
  UI.keys.get("tn-settings")({ keystroke: "escape" }, cx);
  assert.equal(view.form, null, "Escape cancels");
  assert.ok(vault.released);
  assert.equal(JSON.parse(localStorage.getItem("settings:/work/ABC-7")).vault, second);
});

test("settings: kept per project, shared by the project's worktrees", async () => {
  const mine = makeVault({}), base = makeVault({});
  H.props = { vault: base };
  localStorage.setItem("settings:/repo", JSON.stringify({ vault: mine }));
  H.spaces = [space("ABC-7", { folder: "/repo/.worktrees/ABC-7" })];
  assert.equal(subject().vault, mine, "a worktree uses its repo's settings");
  H.spaces = [space("ABC-7", { folder: "/repo" })];
  assert.equal(subject().vault, mine, "the repo itself too");
  H.spaces = [space("ABC-7", { folder: "/other" })];
  assert.equal(subject().vault, base, "another project keeps props");

  H.spaces = [space("ABC-7", { folder: "/other/.worktrees/ABC-7" })];
  const view = await mount();
  await click(view, "tn-settings-open");
  assert.equal(view.form.project, "/other");
  render(view);
  assert.ok(!UI.labels.has("tn-settings-elsewhere"), "no warning in its own project");
  H.spaces = [space("ABC-7", { folder: "/repo/.worktrees/ABC-7" })];
  assert.equal(view.form.project, "/other", "the form stays on its project after a space switch");
  assert.match(label(view, "tn-settings-elsewhere"), /another project/);
  view.form.inputs.new_in.set_value("Inbox");
  await click(view, "tn-settings-save");
  assert.equal(JSON.parse(localStorage.getItem("settings:/other")).new_in, "Inbox");
  assert.equal(JSON.parse(localStorage.getItem("settings:/repo")).new_in, undefined);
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
  H.exec = (...a) => { const d = deferred(); calls.push({ a, d }); return d.promise; };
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
  assert.equal(localStorage.getItem("settings:/work/ABC-7"), null);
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
});
