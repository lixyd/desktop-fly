#!/bin/zsh
# package-mac.sh — build the drag-free DesktopFly-mac distribution.
#
# Output: dist/DesktopFly-mac.zip  — unzip, double-click 启动果蝇, done.
# No system Python, no npm, no network needed on the target machine.
set -euo pipefail
cd "$(dirname "$0")/.."
ROOT="$(pwd)"

PY_VERSION="3.12.14"
PBS_TAG="20260901"
PBS_URL="https://github.com/astral-sh/python-build-standalone/releases/download/${PBS_TAG}/cpython-${PY_VERSION}+${PBS_TAG}-aarch64-apple-darwin-install_only.tar.gz"

STAGE="$ROOT/dist/stage"
PKG="$STAGE/DesktopFly"
mkdir -p "$PKG"
rm -f "$ROOT/dist/DesktopFly-mac.zip"

echo "==> 1/6 app bundle (windows/)"
mkdir -p "$PKG/app"
rsync -a --delete \
  --exclude '.git*' --exclude '/test' \
  "$ROOT/windows/" "$PKG/app/"

echo "==> 2/6 portable Python runtime"
mkdir -p "$PKG/runtime"
UV_PY="$HOME/.local/share/uv/python/cpython-3.11.15-macos-aarch64-none"
if [ -x "$UV_PY/bin/python3" ]; then
  echo "    using local uv runtime ($UV_PY)"
  rsync -a --delete "$UV_PY/" "$PKG/runtime/"
else
  echo "    downloading python-build-standalone ${PY_VERSION}+${PBS_TAG}"
  curl -L --retry 8 --retry-delay 5 --retry-all-errors --continue-at - \
    "$PBS_URL" -o "$ROOT/dist/pbs.tar.gz"
  tar xzf "$ROOT/dist/pbs.tar.gz" -C "$PKG/runtime" --strip-components=1
  rm -f "$ROOT/dist/pbs.tar.gz"
fi

echo "==> 3/6 brain: daemon + dependencies"
mkdir -p "$PKG/brain"
cp "$ROOT/brain/braind.py" "$PKG/brain/"
cp "$ROOT/brain/fly_brain.py" "$PKG/brain/"
"$PKG/runtime/bin/python3" -m pip install --quiet --no-warn-script-location \
  --target "$PKG/brain/brain-pylib" numpy scipy numba pandas

echo "==> 4/6 neural data"
mkdir -p "$PKG/data"
cp ~/Projects/fly-brain/fly-data/weights.npz "$PKG/data/"
cp ~/Projects/fly-brain/fly-data/brain.npz "$PKG/data/"
cp ~/Projects/fly-brain/fly-data/DATA_LICENSE.md "$PKG/data/" 2>/dev/null || true
cp "$ROOT/data/circuit.json" "$PKG/data/"
cp "$ROOT/data/locomotor_circuit.json" "$PKG/data/"
cp "$ROOT/data/brain_points.json" "$PKG/data/"
cp "$ROOT/data/LOCOMOTOR_PROVENANCE.md" "$PKG/data/" 2>/dev/null || true

echo "==> 5/6 launchers"
cp "$ROOT/scripts/启动果蝇.command" "$PKG/"
cp "$ROOT/scripts/先读我.txt" "$PKG/"
chmod +x "$PKG/启动果蝇.command"

# DesktopFly.app wrapper: a double-clickable bundle that runs the launcher
APP="$PKG/DesktopFly.app/Contents/MacOS"
mkdir -p "$APP" "$PKG/DesktopFly.app/Contents/Resources"
cat > "$PKG/DesktopFly.app/Contents/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleName</key><string>DesktopFly</string>
  <key>CFBundleDisplayName</key><string>DesktopFly</string>
  <key>CFBundleIdentifier</key><string>com.xiaobai.desktopfly</string>
  <key>CFBundleVersion</key><string>1.2.0</string>
  <key>CFBundleExecutable</key><string>DesktopFly</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>LSUIElement</key><true/>
</dict></plist>
PLIST
cat > "$APP/DesktopFly" <<'WRAP'
#!/bin/zsh
exec "${0:A:h}/../../../启动果蝇.command"
WRAP
chmod +x "$APP/DesktopFly"

echo "==> 6/6 zip"
mkdir -p "$ROOT/dist"
ditto -c -k --keepParent "$PKG" "$ROOT/dist/DesktopFly-mac.zip"
du -sh "$PKG" "$ROOT/dist/DesktopFly-mac.zip"
echo "built: $ROOT/dist/DesktopFly-mac.zip"
