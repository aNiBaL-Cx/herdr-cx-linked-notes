#!/bin/sh
# Type-checks the mod against Herdr's API declarations. Local only: the .d.ts files ship with the
# installed Herdr app and are not in this repo. Needs Node (npx), network for the first typescript download.
set -eu
root=$(cd "$(dirname "$0")/.." && pwd)
home=${HERDR_APP_HOME:-$HOME/.config/herdr-app}
for f in herdr.d.ts gpui-kit.d.ts; do
  [ -f "$home/$f" ] || { echo "typecheck: $home/$f not found. Install Herdr, or set HERDR_APP_HOME to its folder." >&2; exit 1; }
  cp "$home/$f" "$root/mods/cx-linked-notes/$f"
done
exec npx -y -p typescript@5 tsc -p "$root/mods/cx-linked-notes/jsconfig.json" --strict false --noEmit "$@"
