#!/bin/sh
# Links mods/cx-linked-notes into Herdr for development. Safe to rerun; never replaces a folder or link it didn't make.
#   ./install.sh              check the mod, then link it (or relink after the repository moved)
#   ./install.sh --uninstall  remove the link, only if it points here
# No copy mode: a gallery install copies the folder itself.
# keys.json and layouts are never edited: the script prints what to merge.
set -eu
id=cx-linked-notes
repo=$(cd "$(dirname "$0")" && pwd -P)
app="${HERDR_APP_HOME:-$HOME/.config/herdr-app}"
src="$repo/mods/$id"
dst="$app/mods/$id"
current=$(readlink "$dst" 2>/dev/null || true)
# Physical path behind the link, so a link made through a symlinked path to this repository still counts as ours.
own=$(cd -P "$dst" 2>/dev/null && pwd -P || true)

die() { echo "$*" >&2; exit 1; }

usage() { echo "usage: $0 [--uninstall]" >&2; exit 2; }
[ $# -le 1 ] || usage
case "${1:-}" in
  "") ;;
  --uninstall)
    if [ -L "$dst" ] && [ "$own" = "$src" ]; then rm "$dst"; echo "removed $dst"
    elif [ -e "$dst" ] || [ -L "$dst" ]; then die "left $dst alone: it isn't this repository's link"
    else echo "nothing to remove at $dst"; fi
    echo "Not touched: your keys.json binding, the per-project settings ($id.settings.v1:<project> keys in $app/shared.json) and $app/data/$id (drafts, legacy settings, migration markers). See the README to remove them."
    exit 0;;
  *) usage;;
esac

[ -d "$src" ] || die "$src is missing: run install.sh from a full clone. Nothing installed."

# A link to somewhere that no longer exists (a moved or renamed repository) is replaced.
if [ -L "$dst" ]; then
  if [ "$own" != "$src" ] && [ -e "$dst" ]; then
    die "$dst links to $current, not to this repository. Remove that link first if you want this one."
  fi
elif [ -e "$dst" ]; then
  die "$dst is a real folder (a copy?). Move it aside first if you want the linked version."
fi

if command -v herdr-app >/dev/null 2>&1; then
  herdr-app check "$src" || die "herdr-app check failed for $src (output above). Nothing installed or changed."
else
  echo "herdr-app not found: skipped the check. Run 'herdr-app check $dst' once Herdr is installed."
fi

# Herdr reloads a mod when mods/<id> itself changes, not when files behind a link change,
# so a rerun recreates our own link: that is how you reload after editing.
mkdir -p "$app/mods"
if [ -L "$dst" ] && [ "$own" = "$src" ]; then rm "$dst"; ln -s "$src" "$dst"; echo "relinked $dst -> $src (open panels reload)"
else
  if [ -L "$dst" ]; then rm "$dst"; echo "replaced a broken link to $current"; fi
  ln -s "$src" "$dst"
  echo "linked $dst -> $src"
fi

echo "Key binding: merge this into $app/keys.json yourself (keep your own binding if cmd-shift-o is taken):"
cat "$repo/keys.json"
