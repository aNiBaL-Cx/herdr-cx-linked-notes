# CX Linked Notes

A pane titled "Linked Notes" beside your terminals that shows the Markdown notes linked to the active space by name. Under a header sits a strip of note names, and the selected note is shown as formatted Markdown below it. One click switches note. **Edit** turns the note into a Markdown editor, and **Obsidian ↗** (or Zed, VS Code, a custom command: the person picks) opens it in another app. Unsaved edits are never dropped.

![CX Linked Notes](preview.png)

## What you see

Top to bottom, in a mod pane opened with `pane.split`:

1. **Header**: 36px tall, 10px side padding, with a 1px bottom border in `theme().border`.
   - Left: a 14px `file-text` icon, then the shown file's name, semibold and truncated, with a tooltip holding its full path (home folder as `~`).
   - Right: buttons at 12px in `theme().muted`, a 13px icon before each label, 8px × 2px padding, 6px corners and a `theme().hover` background on hover. Each has a tooltip saying what it does.
   - Below 360px panel width (measured with `on_size_change`, divided by `settings().zoom`), the buttons show their icon only; the tooltips stay.
   - The buttons are `Edit` (or `View` while editing; `Edit` only with `allow_edit`), then `Save` while editing (`Save •` with unsaved changes, `Saving…` while writing), then the open button (`monitor` icon; `Obsidian ↗`, `Zed ↗`, `VS Code ↗`, or `Open ↗` for a custom command), then `Settings` (`Close settings` while open), always shown.
   - Settings replaces everything under the header with a form: toggles `Create notes` (`allow_create`) and `Edit notes` (`allow_edit`); an `Open with` choice of `Obsidian` / `Zed` / `VS Code` / `Custom` (`open_with`: `obsidian`, `zed`, `vscode`, `custom`), with a `Command` input (`open_command`) and a dim line of rules under it only while `Custom` is picked; text inputs `Notes folder` (`vault`), `New notes in` (`new_in`) and `Template` (`template`), each with a placeholder saying what empty means; a `Create as` choice of `<name>.md` / `<name>/index.md` / `<name>/<name>-index.md` (`new_as`: `note`, `folder`, `index`); a help line; a footer pinned at the bottom with "Esc to cancel", then `Cancel` and a solid primary `Save` on the right, styled like Herdr's own `prompt` and `confirm`. Buttons, headings and the title carry icons from Herdr's shipped `workspace-chrome` mod.
2. **New context notice**, only while a context change waits (see "Busy" below): a row with a 1px bottom border, "New context: <names>" at 12px in `theme().ansi3`, and a `Switch` button styled like the header buttons. With a conflict the text adds "Overwrite or discard your edit to switch." and there is no `Switch`. It shows over the settings form too.
3. **Note strip**, only with two or more notes: wrapped chips at 12px, 4px gap, 10px × 6px padding, with a 1px bottom border.
   - Each chip shows the note's path inside the named folder without `.md` (`ABC-123-plan`, `runs/r1/results`). A note outside the folder shows its file name (`ABC-123 kickoff`).
   - Control characters in names show as `?`.
   - The shown note's chip has `theme().foreground` text on a `theme().border` background; the others are `theme().dim`.
4. **Message lines**: 12px, 14px × 8px padding, an icon then the text. Information is `theme().dim` with a `search` icon while loading (text ending in "…") and `files` otherwise. Errors (search, read, create and open failures) are `theme().ansi1` and warnings ("Search incomplete") `theme().blocked`, with an `x` icon; their text after the first ": " goes on a second `theme().dim` line. They cover search state ("Looking for notes…", "No notes for ABC-123 in ~/notes", with the home folder shown as `~`; "Search incomplete: …"), failures to open the note in another app, note creation failures, "Notes for remote spaces are not supported (this space is on <machine>)." and the fallback hint "Showing notes for <names>: the terminal's folder has no task name."
   - Under "No notes for …", with `allow_create`, a `Create <path>` button naming the file it will write (`<name>.md`, `<name>/index.md` or `<name>/<name>-index.md`); its tooltip shows the full path with `~`.
5. **Status line**, for the shown note's state: conflict or failed save in `theme().ansi1`; outside change while dirty or recovered draft in `theme().blocked`. It carries `Overwrite` and/or `Discard edit` buttons.
6. **Body**: the note as Markdown (`TextView.markdown`, selectable), with 14px padding, scrolling, and the YAML frontmatter hidden (LF or CRLF).
   - Images show between the pieces of text, at their own size or the given width, at most as wide as the body, with 6px above and below and their label as a tooltip. See "Images" below.
   - While editing, the body is a full-height `Editor` with `language: "markdown"`, the terminal font (`settings().font_family`) at 13px, and theme syntax colors: `heading` ansi4, `strong` ansi3, `emphasis` ansi5, `code` ansi2, `quote` dim, `list` ansi6, `link` dim.

## How it behaves

- **Title.** On each load, the mod renames its unnamed panes to "Linked Notes" (`pane.rename`); a name the person gave stays.
- **Context.** `resolve()` is a pure function over `spaces()`, `panes()` and `focused()` for the active space. The first hit gives the folder (`cwd`) and branch:
  1. The focused terminal in the active space: its `panes()` entry's live `cwd` and `branch`. It is remembered per space (pane id). A layout terminal block (`focused().pane` null) gives `focused().cwd`, no branch, and the machine from a `box/t3` address.
  2. The remembered terminal of this space, if it is still in `panes()`, read live. This covers focus on the Notes pane itself and coming back to a space with a mod pane focused.
  3. The first terminal with a `cwd` in the focused tab, then in any tab of the space. This covers a remembered terminal that was closed.
  4. The space folder (empty: `home()`), with no branch.
  - `init()` resolves too: while `pane.split` opens the pane, `focused()` still reports the terminal it was split from, so that terminal is remembered before focus moves.
  - `SpaceInfo.branch` is never read: it follows focus and is `null` while a mod pane has it. No `git` runs: a context without a `panes()` entry (layout block, space folder) has no branch.
- **Remote.** A space with a `machine`, or a layout block on another machine, shows "Notes for remote spaces are not supported (this space is on <machine>)." No search runs and no local notes show.
- **Name.** From the context:
  - First choice: the first ID matching `/[A-Z][A-Z0-9]+-\d+/` in the folder's name, then its worktree folder (the segment after `/.worktrees/`), then the branch, then the space name. So a terminal's ID beats the space's.
  - With no ID, the candidates are the worktree folder name, then the branch's last `/` segment unless the branch is `main`, `master`, `develop` or `HEAD`.
  - The first candidate with notes wins.
  - **No candidate** (a terminal in `/tmp`, a repo on `main`): the space's last names and the folder that gave them, else the names of the space folder (worktree name, ID). A dim line says "Showing notes for X: the terminal's folder has no task name." With neither: "No task, ticket or branch name in this space."
- **Load key.** `[vault, vault ? "" : tree(folder), names]`. With a vault, a `cd` that keeps the names, or focus moving to the Notes pane, never reloads. Without a vault the nearest `notes/` depends on the folder, so the folder stays in the key: `tree()` cuts a folder inside `<repo>/.worktrees/<name>` to that worktree, never to the repo, because a worktree may hold its own `notes/` (a repo and a worktree nested in it are different lookups).
- **Notes folder.** `props().vault` (an Obsidian vault or any folder), with a leading `~` expanded by `home()` and relative paths starting from home. Without it: the nearest folder holding `notes` above the context folder, ending at `/`.
  - The vault is resolved to its physical path (`cd -P`), so note paths match Obsidian's vault paths.
  - A missing folder shows "Notes folder not found". No `notes` folder shows a hint to set `props.vault`.
- **Notes.** One `find` lists every `.md` in the vault, pruning `.git`, `.trash` and `.obsidian` at any depth and not following symlinks. It prints NUL-separated paths.
  - JS keeps only paths inside the vault, then matches literally: a folder segment equal to the name, or a file named `<name>.md`, `<name>-…`, `<name>_…` or `<name> …`.
  - Sort order: `<name>-index.md` or `<name>/index.md` first, then notes inside a `<name>/` folder, then the rest, alphabetically within each group. The first note opens.
  - A `find` error (an unreadable folder) shows "Search incomplete: …" and still lists what was found.
- **Images.** `TextView.markdown` draws no image, so `blocks(text, images)` splits the note into Markdown strings and pictures, and `body()` renders a `TextView` or an `image()` for each. It runs once per text and image set, never on every render. A note without images stays one `TextView` with the id `tn-md`.
  - Recognised: `![[name.png|alt|300]]` and `![alt|300](dest "title")`, with `<dest>`, `%20`, `\|` in tables, and `300x200` read as 300. Left alone: fenced code, code spans, `\!`, lines indented four spaces outside a list, and embeds of anything but an image.
  - An image alone on an unindented line becomes a picture there. Elsewhere its label (the alt text, else the file name) stays in the text, and the picture goes below, at the next unindented line that follows a blank line or is a heading or a list item. Cutting only there keeps tables whole, continuation paragraphs out of code blocks, and list numbers right. Every text piece starts with the note's link definitions (`[ref]: url`), so reference links keep working. A line over 10,000 characters is left as it is (the regex can take quadratic time).
  - A remote `http(s)` image becomes the link `[label ↗](<url>)`. `data:` and other schemes show "Image not shown: …". Errors show in italics in the text: "Image not found", "Image over 20 MB", "Image type not supported" (SVG, AVIF), "Could not load image", and past 50 pictures "Image not shown, over 50 in this note".
  - Resolving: one `find` lists the notes folder's PNG, JPEG, GIF, WebP and BMP files, with the same pruning as the notes and no symlinks followed. `resolveImage()` can only return a path from that list, so nothing outside the notes folder. It compares without case, in NFC, and tries the note's folder, the notes folder, `attachmentFolderPath` from `.obsidian/app.json` (`./x` is beside the note), then any path ending in the target: under the note's folder first, then the shortest. No search runs for a note without local images.
  - Loading: the `LINK` script symlinks each image into `<appHome>/data/cx-linked-notes/images/` as `<cksum of the path>-<cksum of the content>-<size>.<ext>` and removes links over 30 days old. `image()` gets only such a name, checked by `LINK_NAME`, never text from the note. The 20 MB cap is on the file size, not on the pixels.
  - It runs after a note shows, after its text changes on disk, after View, and when the folder watch reports an image. The watch loop never waits for it, so the next watch starts at once.
- **Project.** The space folder's (not the terminal's; empty: `home()`) git repository: `git -C <folder> rev-parse --path-format=absolute --git-common-dir`, minus a trailing `/.git` (a bare repository keeps its common dir). It runs as `env LC_ALL=C git …` so git's messages stay in English. Accepted only when git exits 0 and prints one absolute path (git < 2.31 exits 0 and echoes the unknown `--path-format=absolute`). A non-zero exit whose stderr says `not a git repository` is a confirmed non-git folder: the folder as given, cached like a repository. Any other failure (exec rejects, another error, odd output) is unresolved: not cached, no migration, no marker; the panel uses `props()` alone with a warning line, Settings shows git's error, and the next load or Settings click asks again. `load()` resolves the project before searching and caches it per folder on the copy (`ids`); `render` reads only the cache. While the form is open, `render` schedules resolving a newly shown space folder, and the another-project line shows only once both identities are known and differ, so a sibling worktree of the same repository never gets it.
- **Settings.** `props()` overridden field by field by `shared("cx-linked-notes.settings.v1:<project>").settings`, read on every render (so every copy, whatever its `props`, sees the same value). Save writes all eight fields (`vault`, `new_in`, `template`, `open_command` trimmed, possibly empty; `new_as`; `open_with`; `allow_create`, `allow_edit`), so after a project's first Save no copy's `props` applies there: an empty saved `vault` means the nearest `notes/`, not `props.vault`. This is by design (one value per project, whatever the panel). Settings saved before `open_with` and `open_command` existed lack them, so `props` still decides those two until the next Save. A hidden `Command` keeps its text. A text field whose value is not a string, in `props` or in shared state, is dropped (the other source's string, else the default, applies), so a hand-edited `shared.json` can't break `render`. The form opens with `Project: <folder>` (13px semibold) and keeps that project across space switches; when the shown space is in another project it adds a yellow (`blocked`) line saying saving still changes the project above. It starts from the current shared value and records it (`base`). The first field gets focus. Save re-reads the shared value: unchanged, it writes `{settings, legacy}` with the trimmed values; changed by another copy, the form stays open with a line showing the other value and `Reload form` / `Overwrite` buttons. Cancel, or Escape while a field has focus, drops the form. A changed `vault` changes the load key, so the panel reloads. Inputs are released when the form closes.
- **Migration.** Older versions kept settings in `localStorage` `settings:<old project>` (the space folder up to `/.worktrees/`), one store per `props`. `localStorage.getItem` returns `undefined` for a missing key in Herdr 0.1.20 (`gpui-kit.d.ts` says `null`): test with `== null`, and the test mock returns `undefined`. When a copy first resolves a folder's project, it adopts that store's old value once, marked by `localStorage` `migrated:<old project>` = `{to, outcome}`: shared empty → import `{settings: old, legacy: <raw string>}`; shared equal to the old value (or holding the same raw string in `legacy`) → nothing; different → keep shared and show one warning line. The comparison is key by key, and `open_with` / `open_command` missing from the old value is no difference. Old keys are never written or removed. The form offers `Use this panel's old settings` while this store's old value differs from the shared one; it fills the form, unsaved.
- **Flags.** `allow_create` and `allow_edit` are off unless `true`, because Obsidian or another app may write the same note at the same time. Off, the panel only reads: no `Create`, no `Edit`. An editor already open (or a recovered draft) stays until saved or discarded.
- **Create.** Offered when the search worked, found nothing, and `allow_create` is on; it uses the first name candidate.
  - Path: `<notes folder>/<props.new_in>/` plus `<name>.md` (`new_as` `note` or unset), `<name>/index.md` (`folder`) or `<name>/<name>-index.md` (`index`). The path must pass the same check as found notes (inside the folder, no empty, `.`, `..` or skipped segment), else "new_in must be a folder inside …".
  - Text: `props.template` (`~` expanded; relative paths start from the notes folder) with `{{title}}` replaced by the name and `{{date}}` by today's `YYYY-MM-DD`. Without a template: `# <name>`. A missing template shows "template not found" and creates nothing.
  - `mkdir -p` makes the folders, then `writeTextFile(path, text, null)` writes only if the file doesn't exist. The panel reloads and opens the new note in the editor when `allow_edit` is on.
- **Context change** (another space, terminal or folder whose load key differs) reloads the panel when it is not busy. The load is started from `cx.timer.after(0, …)`, not from `render`, with the subject `render` compared. AGENTS.md says a focus change re-renders mods. With scripted `herdr-app do pane.focus` on Herdr 0.1.20 the panel stayed on the old ticket for up to 14 s, possibly only because the window was in the background, where Herdr skipped `render` entirely. So `init` (not under `checking()`) starts `cx.timer.every(1000, …)`: it computes the load key from `spaces()`, `panes()`, `focused()` and the saved settings, and calls `cx.notify()` only when the key differs from the last tick's. It never searches; `render` does the rest (load, or the Switch notice while busy). `close()` cancels it.
- **Busy.** An open editor (even a clean one), a conflict, or the settings form. While busy, a context change neither reloads nor releases the editor: the notice shows the new names. Closing the editor (View, Discard) or the form switches on the next render. `Switch` saves first (like a chip click), then loads; a failed save or a conflict keeps the edit. The settings form stays open across `Switch`.
- **Clicking a chip** first saves an unsaved edit. If the save fails or a conflict is open, the click does nothing.
- **Edit** creates and focuses the editor. **View** saves, then shows the formatted note, but stays in the editor if the save failed. Leaving the editor (blur) saves.
- **Saving.** One save at a time per note. Each save writes a snapshot `{path, value, base}` with `writeTextFile(path, value, base)`, which writes only if the file still holds `base`.
  - On success, `base` becomes the saved value. Text typed during the save stays unsaved, and `Save •` stays lit.
  - On failure, the file is read again. If it already holds the value, the save counts as done. If it holds other text, the status line shows a conflict with `Overwrite` (read the disk text, then save over it) and `Discard edit` (drop the edit and reload). Any other error shows the error, keeps the edit and offers `Discard edit`.
- **Outside changes.** One `watchFolder` on the shown note's folder.
  - On an event, the note is read again. A formatted view takes the new text. A clean editor takes it with `set_value`, keeping the selection and focus. A dirty editor keeps its text and the status line warns.
  - A watch that resolves empty (Herdr reclaimed it) is re-armed and the note is re-read. A watch that rejects is retried after 5s.
- **Drafts.** When the panel must drop a dirty editor (`close()`, or a load after a failed save), it first writes `{base, value}` to `localStorage` under `draft:<path>`, then saves in the background. The draft is removed once a save of that value lands.
  - Opening a note with a draft shows the draft in the editor with "Recovered unsaved edits". A draft equal to the disk text is removed silently.
- **Open button.** `exec(argv[0], rest, {cwd: home()})`, never through a shell. macOS is `window()?.platform === "macos"`; everything else takes the second form. A missing or unknown `open_with` means `obsidian`.
  - `obsidian`: `open` or `xdg-open`, with `obsidian://open?path=<encodeURIComponent(real path)>`.
  - `zed`: `open -a Zed <path>` or `zed <path>`.
  - `vscode`: `open -a "Visual Studio Code" <path>` or `code <path>`.
  - `custom`: `open_command` split at whitespace, with `"…"` and `'…'` grouping and no escapes; a leading `~` (alone or before `/`) becomes home; then every `{path}` is replaced literally, after the split. No `{path}` or an unclosed quote runs nothing and shows an error.
  - A non-zero exit or a rejection shows "Could not open <app>: …", or "Could not run the open command: …" for `custom`.
  - No preview option: neither app can open one file in its Markdown preview from a command or URL (Zed 1.33, VS Code 1.150). The README names each app's own setting; never send keystrokes.

## Built from

- One mod, `mods/cx-linked-notes/`: `main.js`, and `mod.json` with `{"place": "none"}`.
  - It is opened by a key: `"cmd-shift-o": {"command": "pane.split", "args": {"direction": "right", "mod": "cx-linked-notes", "props": {"vault": "~/notes"}}}`. `props.vault` is optional.
- `herdr`: `spaces`, `panes`, `focused`, `run` (`pane.rename`), `props`, `home`, `appHome` (image links), `exec` (also `git rev-parse` for the project), `readTextFile`, `writeTextFile`, `watchFolder`, `window` (the platform), `theme`, `settings`, `shared`/`setShared` (settings), plus the `localStorage` built-in (drafts, legacy settings, migration markers).
- `gpui-kit`: `View`, `div`, `svg`, `image`. `gpui-base`: `v_flex`, `h_flex`, `TextView`, `Editor`, `EditorState`.
- One `sh` script (`FIND`), run through `exec` with arguments `[vault, folder]` and `cwd: home()`. It uses `cd -P`, `pwd`, `dirname`, `printf` and `find -print0`.
  - Exit 3: no `notes` folder. Exit 4: no vault. Exit 5: `find` error.
  - Output: the vault path, then each note, each NUL-terminated.
- State is `last` (space id → remembered terminal), `memo` (space id → last names and folder), `ids` (space folder → project), `key` (the loaded subject's key), `gen` (loads), `op` (shown document) and `doc = {root, path, base, editor, saving, conflict, changed, recovered, images, shown}`. An async result is applied only while its `gen`/`op` is current. A save mutates only the `doc` it started with.
- `tests/`: Node `node:test` regression tests.
  - Mocks for `herdr`, `gpui-kit` and `gpui-base` make host calls throw during `render` and `notify` throw during `render`, as Herdr does.
  - `tests/fixtures/context/`: real sanitised `focused()`/`panes()`/active-space snapshots from Herdr (home `/home/demo`), fed to `resolve()` and to the view.

## Watch out

- `exec` kills a command at its timeout (30 s by default) and rejects when the program can't start. A custom command must return: `open -a App {path}`, not a foreground GUI program.
- Replace `{path}` with a function replacer: `$&` in a file name is special in a replacement string.
- **Inside `render`, host calls do nothing, and `cx.spawn` runs its body at once.** So a load spawned from `render` silently never searches. Start it with `cx.timer.after(0, …)`. Also, `cx.notify()` during `render` throws.
- **Never use an event `cx` after an `await`.** Click and blur handlers start a `cx.spawn(async (cx) => …)` and work inside it.
- Keep names out of the shell. Glob characters, a leading `-` and trailing spaces then need no quoting, and `find`'s own `-name` matching is never involved.
- Don't follow symlinks (`find -L`). Notes folders often hold symlinks into code folders, and following them leaves the notes folder.
- `writeTextFile(path, text, null)` creates files. Only `Overwrite` of a note deleted on disk uses `null`.
- `close()` gets 250 ms. The draft is written synchronously before the background save starts.
- `localStorage` is per mod and per `props`, so drafts made with one `vault` setting are not seen with another. That is why settings live in `shared()`.
- **`setShared` did not visibly re-render other copies** in a live probe (Herdr 0.1.20). Read `shared()` in `render` and rely on Herdr's re-render on focus, space and pane changes; don't add a poll (Herdr's docs: don't poll shared state). The form re-reads on open and before saving.
- `shared()` is one namespace for every mod: prefix keys with the mod ID. Unset reads `null`; values must be plain data. `herdr-app check` starts with an empty in-memory shared state.
- Git prints physical paths (`/tmp` → `/private/tmp`, symlinks resolved): never compare a project id with a space folder string. `git rev-parse` takes about 10 ms, so it never runs in `render`.
- The pane can't tell which space owns it, so it follows the active space. A hidden copy sees the shown space as active: it reloads for it when idle, and waits with the notice when busy.
- **Never key the load on the raw folder or on `space.branch`.** Focusing the Notes pane makes `space.branch` null and `focused().cwd` null; either in the key reloads the panel and releases its own editor.
- `PaneInfo.branch` lags after an in-place `git switch` (up to about 2 minutes, or until the next `cd`). The names follow it then.
- `/tmp` is reported as `/private/tmp` on macOS.
- **What draws an image** (tested on Herdr 0.1.21). `TextView.markdown` leaves a blank for every `![](…)` and `<img>`: absolute, relative, `file://`, `data:`, relative to Herdr's folder, or `http`. `image(path)` draws only a path relative to Herdr's folder (`mods/…`, `data/…`); absolute paths, `file://`, `../` and `http` stay blank. Neither one made a request to a local test server.
- `image()` follows a symlink out of Herdr's folder. That is observed, not documented. If it stops, the pictures go blank and their tooltips stay; copy the files instead.
- `image()` keeps what it loaded from a path, even when the file or the link's target changes. Hence the content checksum in the link's name.
- An SVG shown with `image()` can draw any local file through `<image href="/absolute/path">`. Don't add SVG to the list.
- A covered Herdr window draws no frames, and an image appears on the frame after the one that first asks for it. So with the window covered, the first `herdr-app shot` shows a blank: take a second one.
- `readTextFile` rejects files over 1 MiB, and the panel shows the error. Never treat that as an empty note.

## Done when

- `node --import ./tests/register.mjs --test tests/*.test.mjs` and `sh tests/install.test.sh` pass, and `herdr-app check mods/cx-linked-notes` passes.
- In a space named `ABC-123`, with `projects/ABC-123/ABC-123-index.md` in the notes folder, `cmd-shift-o` opens a pane titled "Linked Notes" showing that note formatted, without its frontmatter.
- Every `.md` in `ABC-123/` and its subfolders appears as a chip, except under `.obsidian`, `.trash` or `.git`. So does `ABC-123 kickoff.md` elsewhere in the notes folder. `ABC-1234 other.md` does not.
- Clicking a chip shows that note.
- Edit, type, View: the file holds the text.
- Edit, type, change the file in another program, View: the edit stays, a conflict line offers Overwrite and Discard edit, and neither View nor a chip leaves the note until one is chosen.
- Editing the shown note in another program updates the formatted view within a moment.
- Edit, type, close the pane (with saving failing), reopen: the edit comes back as a recovered draft.
- A note with `![[shot.png]]` (a PNG anywhere in the notes folder), a missing image and an `https` image shows the picture, "Image not found: …" and a link, and nothing is downloaded.
- Obsidian ↗ opens the shown note in Obsidian.
- With no notes for the name, `Create …` writes the note from the template in `new_in` and opens it in the editor. A file that appeared meanwhile is never overwritten.
- A space with no ID, worktree or branch name shows "No task, ticket or branch name in this space". A name with no notes shows "No notes for … in …".
- Opening the pane with `cmd-shift-o` from a terminal on `feat/csv-export` shows the `csv-export` notes, and clicking into the pane keeps them (and an open editor).
- With two terminals on different tickets, focusing each (click, or `pane.focus`) switches the notes within about a second, both ways; `cd /tmp` keeps the last notes with the fallback hint.
- With an editor open, focusing the other ticket's terminal shows "New context: …" with Switch; the edit stays until Switch, View or Discard.
- A remote space shows "Notes for remote spaces are not supported".
- Settings saved in one Notes panel show in a second panel of the same repository opened with other `props` (another `vault`), including one in a worktree outside the repository, once that panel is focused.
- With the form open in panel A, saving in panel B, then saving in A shows B's values with `Reload form` and `Overwrite`; neither panel's save is lost silently.
- After a full Herdr restart, `shared.json` still holds `cx-linked-notes.settings.v1:<repository folder>` and every panel opens with those settings. The old `settings:*` values in `data/cx-linked-notes/` are unchanged.
- With `Open with` on Zed or VS Code, the button's label follows and a click opens the shown note there.
- With the picked app absent, everything but the open button works, and the button shows "Could not open <app>: …".
