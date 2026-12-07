# CX Linked Notes

A pane titled "Linked Notes" beside your terminals that shows the Markdown notes linked to the active space by name. Under a header sits a strip of note names, and the selected note is shown as formatted Markdown below it. One click switches note. **Edit** turns the note into a Markdown editor, and the optional **Obsidian ↗** opens it in Obsidian. Unsaved edits are never dropped.

![CX Linked Notes](preview.png)

## What you see

Top to bottom, in a mod pane opened with `pane.split`:

1. **Header**: 36px tall, 10px side padding, with a 1px bottom border in `theme().border`.
   - Left: the shown file's name, semibold and truncated.
   - Right: text buttons at 12px in `theme().muted`, with 8px × 2px padding, 6px corners and a `theme().border` background on hover.
   - The buttons are `Edit` (or `View` while editing; `Edit` only with `allow_edit`), then `Save` while editing (`Save •` with unsaved changes, `Saving…` while writing), then `Obsidian ↗`, then `Settings` (`Close settings` while open), always shown.
   - Settings replaces everything under the header with a form: toggles `Create notes` (`allow_create`) and `Edit notes` (`allow_edit`); text inputs `Notes folder` (`vault`), `New notes in` (`new_in`) and `Template` (`template`), each with a placeholder saying what empty means; a `Create as` choice of `<name>.md` / `<name>/index.md` / `<name>/<name>-index.md` (`new_as`: `note`, `folder`, `index`); a help line; a footer pinned at the bottom with "Esc to cancel", then `Cancel` and a solid primary `Save` on the right, styled like Herdr's own `prompt` and `confirm`. Buttons, headings and the title carry icons from Herdr's shipped `workspace-chrome` mod.
2. **Note strip**, only with two or more notes: wrapped chips at 12px, 4px gap, 10px × 6px padding, with a 1px bottom border.
   - Each chip shows the note's path inside the named folder without `.md` (`ABC-123-plan`, `runs/r1/results`). A note outside the folder shows its file name (`ABC-123 kickoff`).
   - Control characters in names show as `?`.
   - The shown note's chip has `theme().foreground` text on a `theme().border` background; the others are `theme().dim`.
3. **Message lines**: 12px `theme().dim` text with 14px × 8px padding. They cover search state ("Looking for notes…", "No notes for ABC-123 in ~/notes", with the home folder shown as `~`; "Search incomplete: …"), Obsidian failures and note creation failures.
   - Under "No notes for …", with `allow_create`, a `Create <path>` button naming the file it will write (`<name>.md`, `<name>/index.md` or `<name>/<name>-index.md`).
4. **Status line**, for the shown note's state: conflict, failed save, outside change while dirty, recovered draft. It carries `Overwrite` and/or `Discard edit` buttons.
5. **Body**: the note as Markdown (`TextView.markdown`, selectable), with 14px padding, scrolling, and the YAML frontmatter hidden (LF or CRLF).
   - While editing, the body is a full-height `Editor` with `language: "markdown"`, the terminal font (`settings().font_family`) at 13px, and theme syntax colors: `heading` ansi4, `strong` ansi3, `emphasis` ansi5, `code` ansi2, `quote` dim, `list` ansi6, `link` dim.

## How it behaves

- **Title.** On each load, the mod renames its unnamed panes to "Linked Notes" (`pane.rename`); a name the person gave stays.
- **Name.** Taken from the active space (`spaces().find(s => s.active)`); an empty space folder means `home()`.
  - First choice: the first ID matching `/[A-Z][A-Z0-9]+-\d+/` in the space name, then the folder name, then the branch.
  - With no ID, the candidates are the folder name (only under `/.worktrees/`), then the branch's last `/` segment unless the branch is `main`, `master`, `develop` or `HEAD`.
  - The first candidate with notes wins. Spaces with a `machine` are skipped.
- **Notes folder.** `props().vault` (an Obsidian vault or any folder), with a leading `~` expanded by `home()` and relative paths starting from home. Without it: the nearest folder holding `notes` above the space folder, ending at `/`.
  - The vault is resolved to its physical path (`cd -P`), so note paths match Obsidian's vault paths.
  - A missing folder shows "Notes folder not found". No `notes` folder shows a hint to set `props.vault`.
- **Notes.** One `find` lists every `.md` in the vault, pruning `.git`, `.trash` and `.obsidian` at any depth and not following symlinks. It prints NUL-separated paths.
  - JS keeps only paths inside the vault, then matches literally: a folder segment equal to the name, or a file named `<name>.md`, `<name>-…`, `<name>_…` or `<name> …`.
  - Sort order: `<name>-index.md` or `<name>/index.md` first, then notes inside a `<name>/` folder, then the rest, alphabetically within each group. The first note opens.
  - A `find` error (an unreadable folder) shows "Search incomplete: …" and still lists what was found.
- **Settings.** Kept per project: the space folder up to `/.worktrees/`, else the whole folder (empty: `home()`). The form opens with `Project: <folder>` (13px semibold) and keeps that project across space switches; when the shown space is in another project it adds a yellow (`ansi3`) line saying saving still changes the project above. It starts from the effective settings: `props()` overridden by `localStorage` `settings:<project>`. The first field gets focus. Save stores the trimmed values there; Cancel, or Escape while a field has focus, drops the form. A changed `vault` changes the load key, so the panel reloads. Inputs are released when the form closes.
- **Flags.** `allow_create` and `allow_edit` are off unless `true`, because Obsidian may write the same note at the same time. Off, the panel only reads: no `Create`, no `Edit`. An editor already open (or a recovered draft) stays until saved or discarded.
- **Create.** Offered when the search worked, found nothing, and `allow_create` is on; it uses the first name candidate.
  - Path: `<notes folder>/<props.new_in>/` plus `<name>.md` (`new_as` `note` or unset), `<name>/index.md` (`folder`) or `<name>/<name>-index.md` (`index`). The path must pass the same check as found notes (inside the folder, no empty, `.`, `..` or skipped segment), else "new_in must be a folder inside …".
  - Text: `props.template` (`~` expanded; relative paths start from the notes folder) with `{{title}}` replaced by the name and `{{date}}` by today's `YYYY-MM-DD`. Without a template: `# <name>`. A missing template shows "template not found" and creates nothing.
  - `mkdir -p` makes the folders, then `writeTextFile(path, text, null)` writes only if the file doesn't exist. The panel reloads and opens the new note in the editor when `allow_edit` is on.
- **Space switch** reloads the panel. The load is started from `cx.timer.after(0, …)`, not from `render`.
- **Clicking a chip** first saves an unsaved edit. If the save fails or a conflict is open, the click does nothing.
- **Edit** creates and focuses the editor. **View** saves, then shows the formatted note, but stays in the editor if the save failed. Leaving the editor (blur) saves.
- **Saving.** One save at a time per note. Each save writes a snapshot `{path, value, base}` with `writeTextFile(path, value, base)`, which writes only if the file still holds `base`.
  - On success, `base` becomes the saved value. Text typed during the save stays unsaved, and `Save •` stays lit.
  - On failure, the file is read again. If it already holds the value, the save counts as done. If it holds other text, the status line shows a conflict with `Overwrite` (read the disk text, then save over it) and `Discard edit` (drop the edit and reload). Any other error shows the error, keeps the edit and offers `Discard edit`.
- **Outside changes.** One `watchFolder` on the shown note's folder.
  - On an event, the note is read again. A formatted view takes the new text. A clean editor takes it with `set_value`, keeping the selection and focus. A dirty editor keeps its text and the status line warns.
  - A watch that resolves empty (Herdr reclaimed it) is re-armed and the note is re-read. A watch that rejects is retried after 5s.
- **Drafts.** When the panel must drop a dirty editor (space switch, `close()`), it first writes `{base, value}` to `localStorage` under `draft:<path>`, then saves in the background. The draft is removed once a save of that value lands.
  - Opening a note with a draft shows the draft in the editor with "Recovered unsaved edits". A draft equal to the disk text is removed silently.
- **Obsidian ↗** opens `obsidian://open?path=<encodeURIComponent(real path)>` with `open` (macOS) or `xdg-open`. A non-zero exit shows "Could not open Obsidian: …".

## Built from

- One mod, `mods/cx-linked-notes/`: `main.js`, and `mod.json` with `{"place": "none"}`.
  - It is opened by a key: `"cmd-shift-o": {"command": "pane.split", "args": {"direction": "right", "mod": "cx-linked-notes", "props": {"vault": "~/notes"}}}`. `props.vault` is optional.
- `herdr`: `spaces`, `panes`, `run` (`pane.rename`), `props`, `home`, `exec`, `readTextFile`, `writeTextFile`, `watchFolder`, `theme`, `settings`, plus the `localStorage` built-in.
- `gpui-kit`: `View`, `div`. `gpui-base`: `v_flex`, `h_flex`, `TextView`, `Editor`, `EditorState`.
- One `sh` script (`FIND`), run through `exec` with arguments `[vault, folder]` and `cwd: home()`. It uses `cd -P`, `pwd`, `dirname`, `printf` and `find -print0`.
  - Exit 3: no `notes` folder. Exit 4: no vault. Exit 5: `find` error.
  - Output: the vault path, then each note, each NUL-terminated.
- State is `gen` (space loads), `op` (shown document) and `doc = {path, base, editor, saving, conflict, changed, recovered}`. An async result is applied only while its `gen`/`op` is current. A save mutates only the `doc` it started with.
- `tests/`: Node `node:test` regression tests.
  - Mocks for `herdr`, `gpui-kit` and `gpui-base` make host calls throw during `render` and `notify` throw during `render`, as Herdr does.

## Watch out

- **Inside `render`, host calls do nothing, and `cx.spawn` runs its body at once.** So a load spawned from `render` silently never searches. Start it with `cx.timer.after(0, …)`. Also, `cx.notify()` during `render` throws.
- **Never use an event `cx` after an `await`.** Click and blur handlers start a `cx.spawn(async (cx) => …)` and work inside it.
- Keep names out of the shell. Glob characters, a leading `-` and trailing spaces then need no quoting, and `find`'s own `-name` matching is never involved.
- Don't follow symlinks (`find -L`). Notes folders often hold symlinks into code folders, and following them leaves the notes folder.
- `writeTextFile(path, text, null)` creates files. Only `Overwrite` of a note deleted on disk uses `null`.
- `close()` gets 250 ms. The draft is written synchronously before the background save starts.
- `localStorage` is per mod and per `props`, so drafts made with one `vault` setting are not seen with another.
- The pane can't tell which space owns it, so it follows the active space. If Herdr renders a hidden copy while another space is active, that copy reloads for the active space; an unsaved edit becomes a draft and comes back when its note shows again.
- `readTextFile` rejects files over 1 MiB, and the panel shows the error. Never treat that as an empty note.

## Done when

- `node --import ./tests/register.mjs --test tests/*.test.mjs` passes, and `herdr-app check mods/cx-linked-notes` passes.
- In a space named `ABC-123`, with `projects/ABC-123/ABC-123-index.md` in the notes folder, `cmd-shift-o` opens a pane titled "Linked Notes" showing that note formatted, without its frontmatter.
- Every `.md` in `ABC-123/` and its subfolders appears as a chip, except under `.obsidian`, `.trash` or `.git`. So does `ABC-123 kickoff.md` elsewhere in the notes folder. `ABC-1234 other.md` does not.
- Clicking a chip shows that note.
- Edit, type, View: the file holds the text.
- Edit, type, change the file in another program, View: the edit stays, a conflict line offers Overwrite and Discard edit, and neither View nor a chip leaves the note until one is chosen.
- Editing the shown note in another program updates the formatted view within a moment.
- Edit, type, close the pane (with saving failing), reopen: the edit comes back as a recovered draft.
- Obsidian ↗ opens the shown note in Obsidian.
- With no notes for the name, `Create …` writes the note from the template in `new_in` and opens it in the editor. A file that appeared meanwhile is never overwritten.
- A space with no ID, worktree or branch name shows "No task, ticket or branch name in this space". A name with no notes shows "No notes for … in …".
- With Obsidian absent, everything but Obsidian ↗ works, and Obsidian ↗ shows "Could not open Obsidian: …".
