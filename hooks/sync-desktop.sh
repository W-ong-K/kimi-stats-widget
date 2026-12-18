#!/bin/sh
# Hook fallback for macOS / Linux when Node.js is not on PATH.
# Mirrors hooks/sync-desktop.mjs: keeps the desktop renderer patch in sync.
HERE=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
ROOT=${KIMI_PLUGIN_ROOT:-$(dirname "$HERE")}
SCRIPT_NAME=kimi-stats-widget.js
ICON_NAME=kimi-stats-widget-icon.svg
TAG="<script src=\"/$SCRIPT_NAME\"></script>"
CACHE="$ROOT/.resources-path"
SRC_SCRIPT="$ROOT/assets/$SCRIPT_NAME"
SRC_ICON="$ROOT/assets/icon.svg"

has_res() {
  [ -n "$1" ] || return 1
  case "$1" in
    *desktop-dist|*desktop-dist/) [ -f "$1/index.html" ] ;;
    *) [ -f "$1/desktop-dist/index.html" ] ;;
  esac
}

RES=""
if [ -f "$CACHE" ]; then
  CACHED=$(tr -d '\r\n' < "$CACHE" 2>/dev/null)
  if has_res "$CACHED"; then RES="$CACHED"; fi
fi
if [ -z "$RES" ] && has_res "$KIMI_CODE_RESOURCES"; then RES="$KIMI_CODE_RESOURCES"; fi
if [ -z "$RES" ]; then
  for c in "/Applications/Kimi Code.app/Contents/Resources" "$HOME/Applications/Kimi Code.app/Contents/Resources" "/opt/Kimi Code/resources" "/usr/lib/kimi-code/resources"; do
    if has_res "$c"; then RES="$c"; break; fi
  done
fi
if [ -z "$RES" ] && command -v ps >/dev/null 2>&1; then
  EXE=$(ps -axo comm= 2>/dev/null | grep -m1 'Kimi Code' | sed 's/^[[:space:]]*//;s/[[:space:]]*$//')
  if [ -n "$EXE" ]; then
    CAND="$(dirname "$(dirname "$EXE")")/Resources"
    if has_res "$CAND"; then RES="$CAND"; fi
  fi
fi

[ -n "$RES" ] || exit 0

case "$RES" in
  *desktop-dist|*desktop-dist/) DIST="${RES%/}" ;;
  *) DIST="$RES/desktop-dist" ;;
esac

printf '%s' "$RES" > "$CACHE" 2>/dev/null
[ -f "$SRC_SCRIPT" ] || exit 0

if ! cmp -s "$SRC_SCRIPT" "$DIST/$SCRIPT_NAME" 2>/dev/null; then
  cp -f "$SRC_SCRIPT" "$DIST/$SCRIPT_NAME" 2>/dev/null
fi
if [ -f "$SRC_ICON" ] && ! cmp -s "$SRC_ICON" "$DIST/$ICON_NAME" 2>/dev/null; then
  cp -f "$SRC_ICON" "$DIST/$ICON_NAME" 2>/dev/null
fi

INDEX="$DIST/index.html"
[ -f "$INDEX" ] || exit 0

if ! grep -qF "$TAG" "$INDEX" 2>/dev/null && grep -qF '</head>' "$INDEX" 2>/dev/null; then
  if [ ! -f "$DIST/index.html.kmc-backup" ]; then
    cp -f "$INDEX" "$DIST/index.html.kmc-backup" 2>/dev/null
  fi
  TMP="$INDEX.kmc-tmp"
  awk -v tag="$TAG" '
    {
      line = $0
      had = (index(line, "kimi-stats-widget.js") > 0)
      gsub(/<script[^>]*kimi-stats-widget\.js[^>]*><\/script>/, "", line)
      if (had && line ~ /^[ \t]*$/) next
      print line
      if (!done && line ~ /<head([ \t>]|$)/) { print "    " tag; done = 1 }
    }
  ' "$INDEX" > "$TMP" 2>/dev/null && mv -f "$TMP" "$INDEX" 2>/dev/null
  rm -f "$TMP" 2>/dev/null
fi

exit 0
