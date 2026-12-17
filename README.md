# CX Linked Notes

A [Herdr](https://herdr.dev) desktop mod that shows the Markdown notes linked to your active workspace. Open a space for `ABC-123` or `feature/csv-export`, press `cmd-shift-o`, and the notes about it open in a pane beside your terminals. You can read them, edit them in place, or open them in Obsidian, Zed, VS Code or another app.

![CX Linked Notes: switching notes, a live reload from the terminal, the editor, Settings and the Create button](docs/demo.gif)

![A ticket note open in the panel beside a terminal](preview.png)

*The panel in a customised layout. The **Notes** button in the tab bar is optional and comes from your own layout: see [Optional: a Notes button in the tab bar](#optional-a-notes-button-in-the-tab-bar).*

## Features

- **Automatic linking.** The panel follows the focused terminal: it takes a name from the terminal's folder, its branch or the space (an ID such as `ABC-123`, the worktree folder or the branch) and finds the notes with that name.
- **Every related note.** It lists every `.md` in a folder with that name, plus notes named after it elsewhere in the notes folder, as one-click tabs.
- **Preview and editing.** Notes show as formatted Markdown, and a built-in Markdown editor edits them in place, once you allow it.
- **Images.** Images from the notes folder show in the formatted note, as Obsidian embeds (`![[shot.png]]`) or standard Markdown. Remote images are never downloaded: they show as links.
- **Safe saving.** Saves never overwrite changes made elsewhere, and unsaved edits are never dropped.
- **Create a missing note.** Once you allow it, with no notes yet, one click creates `<name>.md`, `<name>/index.md` or `<name>/<name>-index.md` from your template.
- **Live updates.** Notes reload when another program changes them.
- **Open in the app you pick.** One click opens the note in Obsidian (the default), Zed, VS Code or with your own command. Without any of them, everything else works the same.
- **Fits narrow panes.** Below 360 px the header buttons show icons only; hover any button, or the title, for what it does or the note's full path.

## Requirements

- The Herdr desktop app.
- macOS or Linux, with `sh` and `find`. Both the BSD and the GNU versions work.
- A folder of Markdown notes. Any folder works: an Obsidian vault, a folder in a repository, a synced folder.
- Optional: Obsidian, Zed, VS Code or another app, for the **↗** button.

## Installation

From a clone, run `./install.sh`. It runs `herdr-app check` on the mod, links `mods/cx-linked-notes/` into `~/.config/herdr-app/mods/` (`$HERDR_APP_HOME/mods/` if set), and prints the key binding to merge. It refuses to replace a folder or link it didn't make. Rerun it after moving the repository. It has no copy mode; gallery installs copy the folder themselves.

To install by hand:

1. Copy `mods/cx-linked-notes/` into `~/.config/herdr-app/mods/`.
2. Merge the binding in `keys.json` into `~/.config/herdr-app/keys.json`. It binds `cmd-shift-o`; change the key if you use it for something else.
3. In a space, press `cmd-shift-o`.

To remove the mod, see [Uninstall](#uninstall). Tested with Herdr 0.1.20; images with 0.1.21.

## Configuration

![The Settings form](docs/settings.png)

The easiest way: click **Settings** in the panel's header. It edits whether the panel may create and edit notes, the app that opens them, the notes folder, where new notes go, the template, and the new note's file name. **Save** applies them at once; **Cancel** or `Escape` drops your changes. Settings are kept per project:

- **How saved settings and `props` combine.** Before a project's first Save, every panel uses its own `props`. **Save** stores all eight fields (`vault`, `new_in`, `template`, `new_as`, `allow_create`, `allow_edit`, `open_with`, `open_command`), including empty ones, and each saved field replaces the same `props` value. So after the first Save, no panel's `props` applies in that project any more, even a field you left empty: an empty `vault` means the nearest `notes/` folder, whatever `props.vault` says. To make a panel follow its `props` again, delete the project's key from `shared.json` while Herdr is closed. `props` still apply in every project without saved settings. Settings saved before a field existed (`open_with` and `open_command` are newer) leave that field to `props` until the next Save.
- A project is a git repository: the repository and all its worktrees share settings, wherever the worktrees live (`<repo>/.worktrees/`, `~/.herdr/worktrees/`, a sibling folder). A space folder git says is outside any repository is its own project. If `git` itself fails (not installed, an unsafe repository, an old git without `--path-format`), the panel uses `props` only, says so under the note, and **Settings** shows git's error; it asks again on the next space change or Settings click. Remote spaces have no settings (they are not supported).
- Every Notes panel of a project sees the same settings, whatever its `props`. They are stored in Herdr's shared state (`~/.config/herdr-app/shared.json`, key `cx-linked-notes.settings.v1:<repository folder>`).
- Between panels, the last save wins. A panel shows another panel's save the next time Herdr redraws it (when you focus it, or switch space or project), and the form always opens on the current value. A changed notes folder also shows within about a second. If another panel saved while your form was open, **Save** shows its settings and lets you **Reload form** or **Overwrite**.
- Versions before shared settings kept them per panel `props`, in Herdr's storage for this mod. Those values are kept, never deleted. Each panel imports its old value once, only when the project has no shared settings yet. If its old value differs from the shared one, the panel keeps the shared one and says so once; **Settings > Use this panel's old settings** puts the old value back into the form, and **Save** keeps it.

You can also set them in the key binding's (or layout block's) `props`. Point the panel at your notes folder with `vault`. A leading `~` means your home folder, and a relative path starts from your home folder.

```json
"cmd-shift-o": { "command": "pane.split", "args": { "direction": "right", "mod": "cx-linked-notes", "props": { "vault": "~/notes" } } }
```

Without `vault`, the panel uses the nearest folder named `notes` above the terminal's folder. For example, `~/projects/my-project/notes` is found for a space in `~/projects/my-project/.worktrees/ABC-123`. That `notes` folder may be a symlink, so each project can point at its own notes.

### Creating and editing are off by default

The panel only reads notes until you turn on **Create notes** (`allow_create`) and **Edit notes** (`allow_edit`) in **Settings**, or set them to `true` in `props`. They are off because Obsidian or another app may write the same note at the same time. Saves never overwrite a change made elsewhere, but you then have to choose between the two versions.

## Creating a note

![The empty state with the Create button](docs/create.png)

With `allow_create` on, when the panel finds no notes, it shows a **Create** button under the message. The note gets the first name the panel looked for, opens in the editor (with `allow_edit` on), and is never written over an existing file. Three optional settings control it, in **Settings** or as `props`:

- `new_in`: the folder for new notes, relative to the notes folder (default: the notes folder itself). It must stay inside the notes folder.
- `new_as`: `"note"` (default) creates `<name>.md`; `"folder"` creates `<name>/index.md`; `"index"` creates `<name>/<name>-index.md`.
- `template`: a Markdown file to start from. A leading `~` means your home folder; a relative path starts from the notes folder. `{{title}}` becomes the name and `{{date}}` today's date (`YYYY-MM-DD`). Without a template, the note starts with `# <name>`.

```json
"props": { "vault": "~/notes", "allow_create": true, "allow_edit": true, "new_in": "Tickets", "new_as": "folder", "template": "Templates/ticket.md" }
```

## Optional: a Notes button in the tab bar

The mod can't add a button by itself: Herdr's tab bars only draw Files and Changes, and Herdr's own layouts and mods are read-only. To get a **Notes** button that shows and hides the panel, clone a layout and its tab bar, then edit both clones.

1. Clone your layout and the tab bar mod it uses (`tabs` here; `sheet-tabs` works the same way):

   ```sh
   herdr-app do layout.clone '{"name":"main","as":"my-layout"}'
   herdr-app do mod.clone '{"name":"tabs","as":"my-tabs"}'
   ```

2. In `~/.config/herdr-app/layouts/my-layout.json`, point the tab bar block at `my-tabs`. Then add a hidden `notes` block to the row that holds the terminals, after the `panel` block. To use a specific notes folder, add `"props": { "vault": "~/notes" }` to `content`.

   ```json
   { "id": "notes", "type": "block", "content": { "mod": "cx-linked-notes" }, "size": { "px": 420 }, "min": 280, "max": 900, "hidden": true }
   ```

3. In `~/.config/herdr-app/mods/my-tabs/main.js`, add the button before the Files button (`.when(enabled.includes("files"), …)`):

   ```js
   .when(Boolean(find(root, "notes")), el => {
     const on = !find(root, "notes").hidden;
     return el.child(h_flex().id("panel-notes").h(26).px(8).gap(5).flex_none().items_center().rounded(6)
       .text_size(12).bg(on ? t.selected : t.chrome).text_color(on ? t.foreground : t.muted)
       .hover(s => s.bg(t.hover)).on_mouse_down("left", stop)
       .on_click(() => run("layout.toggle", { id: "notes" }))
       .child(svg("mods/workspace-chrome/file-text.svg").size(14)).child("Notes"));
   })
   ```

4. Run `herdr-app check mods/my-tabs`.

Clones never update with Herdr. After a Herdr update, re-clone if you want its tab bar changes, then repeat steps 2 and 3.

## Note discovery

The panel follows the focused terminal of the active space. When you click into the panel or another mod, it keeps the terminal you used last in that space. With no terminal used yet, it takes a terminal in the current tab, then any tab, then the space's folder.

It looks for one name, in this order:

1. An ID such as `ABC-123` (letters, a dash, digits), taken from the terminal's folder name (or its worktree folder), then its git branch, then the space name.
2. If there is no ID, the worktree folder's name, for a folder under `.worktrees/`.
3. If that finds no notes, the last part of the branch (`feature/csv-export` gives `csv-export`). `main`, `master` and `develop` are ignored.

When the terminal's folder gives no name (for example `/tmp`, or a repository on `main`), the panel keeps the last name it had in that space and says so in a dim line.

It then lists, from anywhere in the notes folder:

- every `.md` file under a folder with exactly that name, subfolders included;
- every note whose file name is the name, or the name followed by `-`, `_` or a space: `ABC-123.md`, `ABC-123-plan.md`, `ABC-123 kickoff.md`.

Names match exactly, so `ABC-12` never shows `ABC-123` notes. `<name>-index.md` or `<name>/index.md` comes first, then the rest of that folder, then notes found elsewhere. Folders named `.git`, `.trash` or `.obsidian` are skipped at any depth. Symlinks inside the notes folder are not followed, so every note shown lives inside it.

## Images

![A note with two images, a missing image and a remote one](docs/images.png)

The formatted note shows PNG, JPEG, GIF, WebP and BMP images that are inside the notes folder:

- **Syntax.** `![[shot.png]]`, `![[shot.png|300]]` (300 px wide), `![alt](path/shot.png)` and `![alt|300](path/shot.png)`. An image never gets wider than the panel.
- **Where it looks.** The note's folder, the notes folder, Obsidian's attachment folder (`attachmentFolderPath` in `.obsidian/app.json`), then any image with that name. If several match, one under the note's folder wins, then the shortest path.
- **Placement.** An image alone on its line shows there. An image inside text, a list or a table leaves its name in place, and the picture shows below that paragraph, list item or table.
- **Remote images** (`https://…`) are never fetched. They show as a link that opens in your browser when you click it.
- **Anything else** shows a short text: an image that is missing, outside the notes folder, over 20 MB, or an SVG or AVIF file. A note shows at most 50 images.

Herdr only draws images from its own folder, so the panel keeps symlinks to the images it has shown in `~/.config/herdr-app/data/cx-linked-notes/images/`. It copies no image. The links hold the full paths of your images, which matters if you sync or publish that folder. Links older than 30 days are removed the next time a note with images opens, and you can delete the folder at any time.

## Editing and saving

![A note in the Markdown editor](docs/editor.png)

- Click a note's tab to show it. **Edit** opens the Markdown editor, and **View** shows the formatted note again.
- The panel saves when you click **Save**, leave the editor, switch notes or click **View**. The button shows `Save •` while there are unsaved changes and `Saving…` while it writes.
- When a save fails, your edit stays in the editor, and the panel won't switch notes until you save again or discard the edit.
- While the editor or Settings is open, or a save conflict is unresolved, the panel stays on the note when you switch spaces or terminals. It shows "New context: …" with a **Switch** button, which saves first. Closing the editor or Settings also switches.
- If you close the pane with unsaved edits, the panel keeps them as a draft and tries to save them. If that save fails, the draft comes back the next time the note opens, ready to save or discard.

## External changes and conflicts

- When another program changes the shown note, the panel reloads it, unless you have unsaved edits. With unsaved edits it keeps your text and warns you.
- A save writes only if the file still holds the version you started from. If the file changed in the meantime, nothing is written. The panel then offers **Overwrite** (replace the file with your edit) or **Discard edit** (load the version on disk).

## Opening the note in another app

![The header with the VS Code button](docs/open-with.png)

The header's **↗** button opens the shown note in the app you pick under **Settings > Open with**, or with `open_with` in `props`. Its label follows the choice. A missing or unknown value means Obsidian.

- **Obsidian** (`"obsidian"`, the default) uses an `obsidian://open?path=…` link, with `open` on macOS or `xdg-open` on Linux. The notes folder must be, or be inside, a vault Obsidian knows.
- **Zed** (`"zed"`) runs `open -a Zed <note>` on macOS and `zed <note>` on Linux. Some Linux packages name the program `zeditor`: use a custom command there.
- **VS Code** (`"vscode"`) runs `open -a "Visual Studio Code" <note>` on macOS and `code <note>` on Linux.
- **Custom** (`"custom"`) runs your own command, from the **Command** field or `open_command`. The button then reads **Open ↗**.

If the app is missing or the command fails, the panel shows the error and everything else keeps working. Editing the note there while the panel's editor has unsaved changes follows [External changes and conflicts](#external-changes-and-conflicts).

### Custom command

```json
"props": { "open_with": "custom", "open_command": "open -a \"Zed Preview\" {path}" }
```

- `{path}` becomes the note's full path, always as part of one argument. It is required.
- Spaces separate words. `"…"` or `'…'` keeps a word with spaces together. A leading `~` means your home folder.
- No shell runs, so variables, globs, pipes and `\` escapes don't work.
- An app's command-line tool may not be on the `PATH` Herdr has. On macOS prefer `open -a <App> {path}` (`open -a Cursor {path}`, `open -a "Visual Studio Code - Insiders" {path}`); elsewhere, give the program's full path.
- Herdr stops a command that runs longer than 30 seconds. Use a launcher that returns, such as `open -a`, not a program that stays in the foreground until you close it.

### Reading mode in Zed and VS Code

The panel itself is the reading view. Neither Zed (1.33) nor VS Code (1.150) has a command-line option or link that opens one file in its Markdown preview, so the button opens the note the way the app is set up to open Markdown files. Both apps have a setting that opens **every** Markdown file in the preview. The mod never changes it; add it yourself if you want it:

- Zed, in `settings.json` (as Zed 1.33 documents it): `"markdown_preview": { "open_markdown_files_in_preview": true }`
- VS Code, in `settings.json`: `"workbench.editorAssociations": { "*.md": "vscode.markdown.preview.editor" }`

## Known limitations

- Notes larger than 1 MiB can't be opened: Herdr's file API refuses them, and the panel says so.
- Images written as HTML (`<img>`) or in reference style (`![alt][ref]`) leave a blank space, as does a damaged image file. A HEIC file shows as missing.
- An HTML block such as `<details>` is cut in two when it holds an image and a blank line.
- Opening or changing a note reads all its images again, to notice changed ones.
- An image changed outside the note's folder shows its new version the next time the note loads.
- Selected text stops at a picture: you can't select across it.
- Spaces on remote machines are not supported: the panel says so and shows no local notes.
- Notes are linked by file and folder name only, not by links, tags or frontmatter.
- The YAML frontmatter is hidden in the formatted view and shown in the editor.
- Drafts are stored in Herdr's storage for this mod (`~/.config/herdr-app/data/`), separately for each `props` value. A pane opened with another `vault` setting doesn't see them.
- After a crash or a forced quit, an edit made since the last save or draft can be lost.
- The pane follows the active space. Herdr gives a mod no way to know which space owns its pane.
- After `git switch` in place, the branch Herdr reports can lag for up to about 2 minutes, or until the next `cd`.

## Uninstall

1. Run `./install.sh --uninstall`. It removes the link only if it points to this repository. A copied folder is yours to delete.
2. Remove the `cmd-shift-o` binding for `cx-linked-notes` from `~/.config/herdr-app/keys.json`, and any layout block that uses the mod.
3. Optional: with Herdr closed, delete the `cx-linked-notes.settings.v1:<repository folder>` keys from `~/.config/herdr-app/shared.json`. They hold the per-project settings.
4. Optional: delete `~/.config/herdr-app/data/cx-linked-notes/`. It holds unsaved drafts, legacy settings, migration markers and the links to shown images. Your notes are never touched.

## Troubleshooting

- **"Image not found":** the image must be inside the notes folder, and not behind a symlink.
- **"No notes/ folder above this space":** set `vault` in Settings or in the key binding's `props`.
- **"No task, ticket or branch name in this space":** name the space or the terminal's folder after an ID such as `ABC-123`, or switch to a feature branch. See [Note discovery](#note-discovery).
- **No Edit or Create button:** both are off by default. Turn them on in Settings.
- **"Not saved: this note changed on disk":** another program wrote the note. Choose **Overwrite** or **Discard edit**.
- **The ↗ button shows an error:** the app picked under **Settings > Open with** must be installed. For Obsidian, the notes folder must also be inside a vault it knows. For a custom command, see [Custom command](#custom-command).
- **The key does nothing:** another binding may use `cmd-shift-o`, or `keys.json` has a syntax error. Run `herdr-app check` on the mod folder.

## Development

```sh
npm test                # regression tests, no dependencies (Node 22 or later)
npm run typecheck       # type-checks the mod against Herdr's declarations
sh tests/install.test.sh   # install.sh cases with a fake herdr-app (also: SH=dash dash tests/install.test.sh)
herdr-app check mods/cx-linked-notes   # load the mod once in Herdr
```

The search tests run the real search script on temporary folders. The panel tests drive the view through mocked Herdr modules (`tests/mocks/`). Herdr's renderer is checked by hand: see "Done when" in [RECIPE.md](RECIPE.md), which is also the technical specification for rebuilding the mod.

`npm run typecheck` runs `scripts/typecheck.sh`. It copies `herdr.d.ts` and `gpui-kit.d.ts` from `$HERDR_APP_HOME` (default `~/.config/herdr-app`) into `mods/cx-linked-notes/`, where git ignores them, then runs `tsc` with `--strict false`. It needs Node, network access for `npx` to fetch TypeScript 5, and an installed Herdr that provides the two files. Some reported errors are known: Herdr's typings declare `theme()` as `Record<string, string>` but color setters want `` `#${string}` ``, and `settings().font_family` is `unknown`.

CI (`.github/workflows/test.yml`) runs `npm test` on Node 22 and 24. It also runs `tests/install.test.sh` under `sh` and `dash`. It does not type-check, because the `.d.ts` files are not in the repository.

## Author

Made by [aNiBaL-Cx](https://github.com/aNiBaL-Cx).

## License

[MIT](LICENSE).
