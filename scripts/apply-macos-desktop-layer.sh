#!/bin/zsh
# Apply desktop-pet window layer on the Mac mini running DesktopFly.
# Safe: does not touch brain/circuit/connectome data.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
STAGE_MAIN="$ROOT/dist/stage/DesktopFly/app/main.js"
SRC_MAIN="$ROOT/windows/main.js"
LABEL="com.xiaobai.desktopfly-electron"
PLIST="$HOME/Library/LaunchAgents/${LABEL}.plist"

echo "== patch check (source) =="
rg -n "desktopIcon|collectionBehavior" "$ROOT/main.swift" || true
rg -n "isDarwin|screen-saver|alwaysOnTop" "$SRC_MAIN" || true

if [[ -f "$STAGE_MAIN" ]]; then
  echo "== syncing stage main.js from windows/main.js =="
  cp "$SRC_MAIN" "$STAGE_MAIN"
  echo "stage patched: $STAGE_MAIN"
  rg -n "isDarwin|screen-saver|alwaysOnTop: !isDarwin" "$STAGE_MAIN" || true
else
  echo "WARN: stage main.js missing: $STAGE_MAIN"
fi

echo "== native rebuild =="
if [[ -x "$ROOT/build.sh" ]]; then
  (cd "$ROOT" && ./build.sh) || echo "BUILD_FAILED"
else
  echo "no build.sh"
fi

echo "== restart LaunchAgent $LABEL =="
UID_NUM="$(id -u)"
if launchctl print "gui/${UID_NUM}/${LABEL}" >/dev/null 2>&1; then
  launchctl kickstart -k "gui/${UID_NUM}/${LABEL}" || {
    echo "kickstart failed; trying unload/load"
    launchctl bootout "gui/${UID_NUM}" "$PLIST" 2>/dev/null || true
    launchctl bootstrap "gui/${UID_NUM}" "$PLIST"
    launchctl kickstart "gui/${UID_NUM}/${LABEL}"
  }
else
  echo "LaunchAgent not loaded; bootstrapping $PLIST"
  [[ -f "$PLIST" ]] || { echo "missing plist $PLIST"; exit 1; }
  launchctl bootstrap "gui/${UID_NUM}" "$PLIST"
  launchctl kickstart "gui/${UID_NUM}/${LABEL}"
fi

sleep 2
echo "== processes =="
pgrep -lf 'DesktopFly|Electron|braind.py' | head -40 || true
echo "DONE"
