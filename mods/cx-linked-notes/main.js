import { View, div } from "gpui-kit";
import { v_flex, h_flex, TextView, Editor, EditorState } from "gpui-base";
import { spaces, panes, run, exec, readTextFile, writeTextFile, watchFolder, theme, settings, props, home } from "herdr";

// CX Linked Notes: the Markdown notes linked to the active space by name, from a notes folder: every .md
// under a folder named after it, plus notes named after it anywhere else in the folder. Viewed as
// Markdown, edited in place, optionally opened in Obsidian.
//
// Notes folder: props.vault (keys.json: pane.split {mod: "cx-linked-notes", props: {vault: "~/notes"}}),
// else the nearest notes/ folder above the space folder.
// Name: an ID such as ABC-123 from the space name, folder or branch; else the worktree folder name,
// else the branch's last segment (feature/csv-export -> csv-export).
//
// Unsaved edits never vanish: saves are compare-and-swap (writeTextFile's expected text), navigation
// waits for a clean save, and an edit the panel must drop (space switch, pane close) is kept as a
// draft in localStorage and offered again when its note reopens.

const MOD = "cx-linked-notes", TITLE = "Linked Notes";
const ID = /[A-Z][A-Z0-9]+-\d+/;
const MAIN = new Set(["main", "master", "develop", "HEAD"]);
const SKIP = new Set([".git", ".trash", ".obsidian"]);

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
find "$v" \\( -name .git -o -name .trash -o -name .obsidian \\) -prune -o -type f -name '*.md' -print0 || exit 5
`;

export function subject() {
  const s = spaces().find((s) => s.active);
  if (!s || s.machine) return null;
  const folder = s.folder || home(), base = folder.split("/").pop();
  const branch = s.branch && !MAIN.has(s.branch) ? s.branch.split("/").pop() : null;
  const id = [s.name, base, s.branch].map((x) => x?.match(ID)?.[0]).find(Boolean);
  const names = [...new Set(id ? [id] : [folder.includes("/.worktrees/") ? base : null, branch].filter(Boolean))];
  const vault = (props()?.vault ?? "").replace(/^~(?=\/|$)/, home());
  return names.length ? { names, folder, vault, key: JSON.stringify([vault, folder, names]) } : null;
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
  const rank = (p) => (p.endsWith(`/${name}-index.md`) ? 0 : p.includes(`/${name}/`) ? 1 : 2);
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

export const frontmatter = /^---\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/;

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
    this.gen = 0; this.op = 0; this.files = []; this.doc = null; this.key = subject()?.key ?? null;
    cx.spawn((cx) => this.load(cx));
  }

  async close() { await this.leave(); }

  // Names this mod's unnamed panes, so the header reads "Linked Notes" rather than the mod ID.
  title() {
    for (const p of panes()) if (p.mod === MOD && !p.name) run("pane.rename", { pane: p.pane, name: TITLE });
  }

  async load(cx) {
    const gen = ++this.gen, t = subject();
    this.leave();
    this.files = []; this.warning = null;
    this.message = t ? "Looking for notes…" : "No task, ticket or branch name in this space.";
    cx.notify();
    if (!t) return;
    let found;
    try { found = await findNotes(t); } catch (e) { found = { error: `Search failed: ${errorText(e)}` }; }
    if (gen !== this.gen) return;
    this.title(); // after an await: the pane isn't listed yet while init runs
    this.message = found.error ?? (found.files.length ? null : `No notes for ${t.names.join(" or ")} in ${found.root}`);
    this.files = found.files ?? [];
    this.warning = found.incomplete ? `Search incomplete: ${found.incomplete}` : null;
    cx.notify();
    if (this.files.length) await this.show(this.files[0].path, cx);
  }

  // Drops the shown document without asking (space switch, pane close). An unsaved edit is kept as a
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
      this.message = `Could not read ${path.split("/").pop()}: ${text === null ? "the file is gone" : errorText(text)}`;
      return cx.notify();
    }
    const doc = this.doc = { path, base: text, editor: null, saving: null, conflict: null, changed: false, recovered: false };
    this.message = null;
    const draft = drafts.get(path);
    if (draft?.value === text) drafts.drop(path);
    else if (draft) { doc.base = draft.base; doc.recovered = true; this.edit(doc, draft.value, false); }
    this.follow(doc, op, cx);
    cx.notify();
  }

  edit(doc, value = doc.base, focus = true) {
    const t = theme();
    doc.editor = EditorState.new({ language: "markdown", value, font_family: settings().font_family,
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
        await this.refresh(doc, op, cx);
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
    if ((await this.settle(cx)) && doc === this.doc && doc.editor) { doc.editor.release(); doc.editor = null; }
  }

  async obsidian() {
    const url = `obsidian://open?path=${encodeURIComponent(this.doc.path)}`;
    try {
      const r = await exec("sh", ["-c", 'if command -v open >/dev/null 2>&1; then exec open "$1"; else exec xdg-open "$1"; fi', "sh", url]);
      this.message = r.code ? `Could not open Obsidian: ${r.stderr.trim() || `exit ${r.code}`}` : null;
    } catch (e) { this.message = `Could not open Obsidian: ${errorText(e)}`; }
  }

  button(id, label, t, onClick) {
    return div().id(id).px(8).py(2).rounded(6).cursor_pointer().text_size(12).text_color(t.muted).hover((s) => s.bg(t.border))
      .on_click((_e, cx) => { cx.spawn(async (cx) => { await onClick(cx); cx.notify(); }); }).child(label);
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
    const key = subject()?.key ?? null;
    // Host calls (exec, file reads) don't run inside render, and a spawned body starts there: defer the load.
    if (key !== this.key) { this.key = key; cx.timer.after(0, (cx) => { cx.spawn((cx) => this.load(cx)); }); }
    const t = theme(), doc = this.doc, editing = Boolean(doc?.editor), status = this.status(doc);
    const notes = [this.message, this.warning].filter(Boolean);
    return v_flex().id(MOD).size_full().min_h(0).overflow_hidden().text_color(t.foreground).text_size(13)
      .child(h_flex().h(36).flex_none().px(10).gap(4).items_center().border_b(1).border_color(t.border)
        .child(div().flex_1().min_w(0).truncate().font_semibold().child(doc?.path.split("/").pop() ?? TITLE))
        .when(Boolean(doc), (el) => el
          .child(this.button("tn-mode", editing ? "View" : "Edit", t, async (cx) => { if (editing) await this.view(cx); else this.edit(doc); }))
          .when(editing, (el) => el.child(this.button("tn-save", doc.saving ? "Saving…" : this.dirty(doc) ? "Save •" : "Save", t, (cx) => this.save(doc, cx))))
          .child(this.button("tn-obsidian", "Obsidian ↗", t, () => this.obsidian()))))
      .when(this.files.length > 1, (el) => el.child(h_flex().flex_none().flex_wrap().gap(4).px(10).py(6).border_b(1).border_color(t.border)
        .children(this.files.map((f, i) => div().id(`tn-file-${i}`).px(8).py(2).rounded(6).cursor_pointer().text_size(12)
          .text_color(f.path === doc?.path ? t.foreground : t.dim).when(f.path === doc?.path, (s) => s.bg(t.border))
          .on_click((_e, cx) => { cx.spawn((cx) => this.navigate(f.path, cx)); })
          .child(f.label)))))
      .children(notes.map((m, i) => div().id(`tn-note-${i}`).px(14).py(8).text_size(12).text_color(t.dim).child(m)))
      .when(Boolean(status), (el) => el.child(h_flex().id("tn-status").px(14).py(8).gap(4).items_center().text_size(12).text_color(t.foreground)
        .child(div().flex_1().min_w(0).child(status[0]))
        .when(doc?.conflict === "changed", (el) => el.child(this.button("tn-overwrite", "Overwrite", t, (cx) => this.overwrite(cx))))
        .when(Boolean(status?.[1]), (el) => el.child(this.button("tn-discard", "Discard edit", t, (cx) => this.discard(cx))))))
      .when(Boolean(doc) && !editing, (el) => el.child(v_flex().id("tn-body").flex_1().min_h(0).overflow_y_scrollbar().p(14)
        .child(TextView.markdown("tn-md", doc.base.replace(frontmatter, "")).selectable(true))))
      .when(editing, (el) => el.child(Editor.new(doc.editor).font_family(settings().font_family).text_size(13).flex_1().min_h(0)));
  }
}
