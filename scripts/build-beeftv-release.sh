#!/usr/bin/env bash

set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DESKTOP_DIR="$ROOT_DIR/backend/cmd/desktop"
GO_DIR="${BEEFTV_GO_DIR:-/tmp/beeftv-go.rpIfVN/go}"

HOST_OS="$(uname -s | tr '[:upper:]' '[:lower:]')"
AGENT_TARGET="${BEEFTV_WAILS_PLATFORM:-$HOST_OS/$(uname -m)}"
[[ "$AGENT_TARGET" != "darwin/x86_64" ]] || AGENT_TARGET="darwin/amd64"
[[ "$AGENT_TARGET" != "linux/x86_64" ]] || AGENT_TARGET="linux/amd64"
if [[ "$AGENT_TARGET" == linux/* && ( "$HOST_OS" != linux || "$AGENT_TARGET" != linux/amd64 || "$(uname -m)" != x86_64 ) ]]; then
  echo "Linux releases require a native Linux x64 host" >&2
  exit 1
fi
# A clean build host has no installed BeefTV; the native LGPL media runtime
# (ffmpeg + ffprobe) is built and verified from pinned source below.
bun "$ROOT_DIR/scripts/package-agent-host.mjs" "$AGENT_TARGET" --verify-runtime

if [[ ! -f "$ROOT_DIR/VERSION" ]]; then
  echo "VERSION file is required" >&2
  exit 1
fi

VERSION_VALUE="$(tr -d '[:space:]' < "$ROOT_DIR/VERSION")"
if [[ ! "$VERSION_VALUE" =~ ^v[0-9]+\.[0-9]+\.[0-9]+([.-][0-9A-Za-z.-]+)?$ ]]; then
  echo "Invalid VERSION: $VERSION_VALUE" >&2
  exit 1
fi

if ! command -v go >/dev/null 2>&1 && [[ -x "$GO_DIR/bin/go" ]]; then
  export PATH="$GO_DIR/bin:$PATH"
fi

if ! command -v go >/dev/null 2>&1; then
  echo "Go is required (set BEEFTV_GO_DIR when using a bundled toolchain)" >&2
  exit 1
fi

# Use the shared size gate default; an explicit BEEFTV_WEB_BUDGET_MIB override
# applies consistently to local and CI builds.

if [[ "${BEEFTV_SKIP_LOCAL_VERIFY:-}" != "1" ]]; then
  "$ROOT_DIR/scripts/verify-beeftv-local-release.sh"
fi

COMMIT_VALUE="$(git -C "$ROOT_DIR" rev-parse --short HEAD 2>/dev/null || echo unknown)"
BUILD_TIME_VALUE="${CANVAS_BUILD_TIME:-$(date -u +%Y-%m-%dT%H:%M:%SZ)}"
export CANVAS_BUILD_VERSION="$VERSION_VALUE"
export BEEFTV_DIST_PLATFORM="${AGENT_TARGET/\//-}"
export GOTOOLCHAIN="${GOTOOLCHAIN:-local}"

LDFLAGS="-X infinite-canvas/backend/internal/buildinfo.Version=$VERSION_VALUE -X infinite-canvas/backend/internal/buildinfo.Commit=$COMMIT_VALUE -X infinite-canvas/backend/internal/buildinfo.BuildTime=$BUILD_TIME_VALUE"
if [[ -n "${BEEFTV_UPDATER_PUBLIC_KEY:-}" ]]; then
  UPDATER_LDFLAGS="$(
    cd "$ROOT_DIR/backend"
    go run ./cmd/update-release print-ldflags
  )"
  LDFLAGS="$LDFLAGS $UPDATER_LDFLAGS"
fi
if [[ -n "${BEEFTV_EXTRA_LDFLAGS:-}" ]]; then
  LDFLAGS="$LDFLAGS $BEEFTV_EXTRA_LDFLAGS"
fi

if [[ "$AGENT_TARGET" == darwin/* ]]; then
  # Go's cgo driver passes the target -arch flag for GOARCH automatically;
  # exporting -arch globally breaks Wails' host bindings compilation.
  export CGO_ENABLED=1
fi

echo "Building BeefTV $VERSION_VALUE ($COMMIT_VALUE)"

# The frontend embeds the source index, so the native packet must exist before
# Wails builds it. Keep the runtime outside Wails' -clean output directory.
if [[ "$AGENT_TARGET" == darwin/* ]]; then
  MEDIA_RUNTIME_STAGE="$(mktemp -d "${TMPDIR:-/tmp}/beeftv-release-media.XXXXXX")"
  trap 'rm -rf "$MEDIA_RUNTIME_STAGE"' EXIT
  MACOS_SOURCE_PACKET="${BEEFTV_MEDIA_SOURCE_PACKET:-$ROOT_DIR/dist/BeefTV-${VERSION_VALUE}-ffmpeg-${AGENT_TARGET/\//-}-sources.tar.gz}"
  if [[ -n "${BEEFTV_MEDIA_RUNTIME:-}" ]]; then
    python3 - "$BEEFTV_MEDIA_RUNTIME" "$AGENT_TARGET" "$MACOS_SOURCE_PACKET" <<'PY'
import hashlib, json, pathlib, sys, tarfile
root, target, packet_path = pathlib.Path(sys.argv[1]), sys.argv[2], pathlib.Path(sys.argv[3])
m = json.loads((root / "manifest.json").read_text())
probe_sha = hashlib.sha256((root / "ffprobe").read_bytes()).hexdigest()
enc_sha = hashlib.sha256((root / "ffmpeg").read_bytes()).hexdigest()
if m.get("target") != target or not m.get("probeSHA256") or not m.get("encoderSHA256") or probe_sha != m["probeSHA256"] or enc_sha != m["encoderSHA256"]:
    raise SystemExit("Media runtime target or checksum mismatch")
if not packet_path.is_file():
    raise SystemExit(f"Corresponding macOS media source packet is required: {packet_path}")
with tarfile.open(packet_path, "r:gz") as archive:
    pm = json.loads(archive.extractfile("manifest.json").read().decode("utf-8"))
if pm.get("id") != f"ffmpeg-{target.replace('/', '-')}" or pm.get("provenance", {}).get("target") != target or pm.get("binaryHashes") != {"ffmpeg": enc_sha, "ffprobe": probe_sha}:
    raise SystemExit("Corresponding macOS media source packet does not match media runtime")
PY
    if [[ "$MACOS_SOURCE_PACKET" != "$ROOT_DIR/dist/BeefTV-${VERSION_VALUE}-ffmpeg-${AGENT_TARGET/\//-}-sources.tar.gz" ]]; then
      mkdir -p "$ROOT_DIR/dist"
      cp "$MACOS_SOURCE_PACKET" "$ROOT_DIR/dist/BeefTV-${VERSION_VALUE}-ffmpeg-${AGENT_TARGET/\//-}-sources.tar.gz"
    fi
    cp -R "$BEEFTV_MEDIA_RUNTIME" "$MEDIA_RUNTIME_STAGE/media-runtime"
  else
    bash "$ROOT_DIR/scripts/package-media-runtime-macos.sh" "$AGENT_TARGET" \
      "$MEDIA_RUNTIME_STAGE/media-runtime" "" \
      "$ROOT_DIR/dist/BeefTV-${VERSION_VALUE}-ffmpeg-${AGENT_TARGET/\//-}-sources.tar.gz"
  fi
  export BEEFTV_MEDIA_RUNTIME_DIR="$MEDIA_RUNTIME_STAGE/media-runtime"
fi

mkdir -p "$DESKTOP_DIR/build"
cp "$ROOT_DIR/assets/app-icon.png" "$DESKTOP_DIR/build/appicon.png"

(
  cd "$DESKTOP_DIR"
  if [[ "$AGENT_TARGET" == linux/amd64 ]]; then
    go run github.com/wailsapp/wails/v2/cmd/wails@v2.16.0 build \
      -clean -trimpath -platform linux/amd64 -tags webkit2_41 -ldflags "$LDFLAGS"
  elif [[ -n "${BEEFTV_WAILS_PLATFORM:-}" ]]; then
    go run github.com/wailsapp/wails/v2/cmd/wails@v2.16.0 build \
      -clean \
      -trimpath \
      -platform "$BEEFTV_WAILS_PLATFORM" \
      -ldflags "$LDFLAGS"
  else
    go run github.com/wailsapp/wails/v2/cmd/wails@v2.16.0 build \
      -clean \
      -trimpath \
      -ldflags "$LDFLAGS"
  fi
)

copy_bundled_plugin_dirs() {
  local dest_root="$1"
  local manifest_file="$ROOT_DIR/plugin-packages/bundled-plugin-dirs.txt"
  [[ -f "$manifest_file" ]] || { echo "Bundled plugin manifest missing: $manifest_file" >&2; exit 1; }
  rm -rf "$dest_root"
  mkdir -p "$dest_root"
  local copied=0
  local dir_name
  while IFS= read -r dir_name || [[ -n "$dir_name" ]]; do
    dir_name="${dir_name%%#*}"
    dir_name="$(printf '%s' "$dir_name" | tr -d '[:space:]')"
    [[ -n "$dir_name" ]] || continue
    local src_dir="$ROOT_DIR/plugin-packages/$dir_name"
    [[ -f "$src_dir/package.json" ]] || { echo "Bundled plugin source missing package.json: $src_dir" >&2; exit 1; }
    cp -R "$src_dir" "$dest_root/$dir_name"
    [[ -f "$dest_root/$dir_name/package.json" ]] || { echo "Bundled plugin copy missing package.json: $dest_root/$dir_name" >&2; exit 1; }
    copied=$((copied + 1))
  done < "$manifest_file"
  [[ "$copied" -gt 0 ]] || { echo "No bundled plugin directories listed in $manifest_file" >&2; exit 1; }
}

if [[ "$AGENT_TARGET" == linux/amd64 ]]; then
  LINUX_BUNDLE="$DESKTOP_DIR/build/bin/BeefTV-linux"
  mkdir -p "$LINUX_BUNDLE/plugin-packages" "$LINUX_BUNDLE/cli"
  mv "$DESKTOP_DIR/build/bin/BeefTV" "$LINUX_BUNDLE/BeefTV"
  sh "$ROOT_DIR/plugin-packages/build-packages.sh" "$LINUX_BUNDLE/plugin-packages"
  cp "$ROOT_DIR/docs/linux-install.md" "$LINUX_BUNDLE/README.md"
  bun "$ROOT_DIR/scripts/package-agent-host.mjs" "$AGENT_TARGET" "$LINUX_BUNDLE/agent-host"
  copy_bundled_plugin_dirs "$LINUX_BUNDLE/agent-host/bundled-plugins"
  bun "$ROOT_DIR/scripts/distribution-notices.mjs" "${AGENT_TARGET/\//-}" "$LINUX_BUNDLE/agent-host/licenses" "$VERSION_VALUE"
  (
    cd "$ROOT_DIR/backend"
    go build -trimpath -ldflags "$LDFLAGS" -o "$LINUX_BUNDLE/cli/beeftv" ./cmd/beeftv
  )
  chmod 755 "$LINUX_BUNDLE/BeefTV" "$LINUX_BUNDLE/cli/beeftv"
  echo "Release bundle: $LINUX_BUNDLE"
  exit 0
fi

# Official protocol packages are runtime dependencies. Finder launches use the
# bundle Resources directory and must never depend on the caller's cwd.
APP_BUNDLE="$DESKTOP_DIR/build/bin/BeefTV.app"
PLUGIN_RESOURCE_DIR="$APP_BUNDLE/Contents/Resources/plugin-packages"
mkdir -p "$PLUGIN_RESOURCE_DIR"
sh "$ROOT_DIR/plugin-packages/build-packages.sh" "$PLUGIN_RESOURCE_DIR"

bun "$ROOT_DIR/scripts/package-agent-host.mjs" "$AGENT_TARGET" \
  "$APP_BUNDLE/Contents/Resources/agent-host"
copy_bundled_plugin_dirs "$APP_BUNDLE/Contents/Resources/agent-host/bundled-plugins"
cp -R "$MEDIA_RUNTIME_STAGE/media-runtime" "$APP_BUNDLE/Contents/Resources/agent-host/media-runtime"
bun "$ROOT_DIR/scripts/distribution-notices.mjs" "${AGENT_TARGET/\//-}" \
  "$APP_BUNDLE/Contents/Resources/agent-host/licenses" "$VERSION_VALUE" "$ROOT_DIR/dist" \
  "$APP_BUNDLE/Contents/Resources/agent-host/media-runtime"
if [[ "$AGENT_TARGET" == "darwin/$(uname -m)" ]] || { [[ "$AGENT_TARGET" == darwin/amd64 ]] && { [[ "$(uname -m)" == x86_64 ]] || /usr/bin/arch -x86_64 /usr/bin/true >/dev/null 2>&1; }; }; then
  bash "$ROOT_DIR/scripts/test-media-runtime-macos.sh" "$APP_BUNDLE/Contents/Resources/agent-host/media-runtime"
fi

# The beeftv CLI ships inside the bundle. External agents (Codex, Claude Code,
# Cursor) connect through it with their own client credential, so the installed
# app must carry it -- PATH is not a prerequisite.
#
# It goes in Contents/MacOS/cli, not directly next to the app binary: macOS
# volumes are case-insensitive by default, so a file named beeftv beside BeefTV
# is the same file and would overwrite the app binary.
CLI_BINARY="$APP_BUNDLE/Contents/MacOS/cli/beeftv"
mkdir -p "$(dirname "$CLI_BINARY")"
(
  cd "$ROOT_DIR/backend"
  if [[ -n "${BEEFTV_WAILS_PLATFORM:-}" ]]; then
    GOOS="${BEEFTV_WAILS_PLATFORM%%/*}" GOARCH="${BEEFTV_WAILS_PLATFORM##*/}" \
      go build -trimpath -ldflags "$LDFLAGS" -o "$CLI_BINARY" ./cmd/beeftv
  else
    go build -trimpath -ldflags "$LDFLAGS" -o "$CLI_BINARY" ./cmd/beeftv
  fi
)
if [[ ! -x "$CLI_BINARY" ]]; then
  echo "beeftv CLI was not built into the bundle: $CLI_BINARY" >&2
  exit 1
fi
EXPECTED_MAC_ARCH="${AGENT_TARGET##*/}"
[[ "$EXPECTED_MAC_ARCH" != amd64 ]] || EXPECTED_MAC_ARCH=x86_64
for bin_path in "$APP_BUNDLE/Contents/MacOS/BeefTV" "$CLI_BINARY"; do
  file "$bin_path" | grep -q "$EXPECTED_MAC_ARCH" || {
    echo "Wrong Mach-O architecture for $bin_path (expected $EXPECTED_MAC_ARCH): $(file "$bin_path")" >&2
    exit 1
  }
done
# Adding a Mach-O binary to Contents/MacOS invalidates the bundle signature.
# Sign the CLI ad-hoc before sealing the outer bundle below.
if command -v codesign >/dev/null 2>&1; then
  codesign --force --sign - "$CLI_BINARY"
fi

# Keep the generated macOS bundle metadata aligned with the repository version.
APP_PLIST="$APP_BUNDLE/Contents/Info.plist"
if [[ -f "$APP_PLIST" ]] && command -v plutil >/dev/null 2>&1; then
  MACOS_VERSION="${VERSION_VALUE#v}"
  MACOS_VERSION="${MACOS_VERSION%%-*}"
  plutil -replace CFBundleShortVersionString -string "$MACOS_VERSION" "$APP_PLIST"
  plutil -replace CFBundleVersion -string "$MACOS_VERSION" "$APP_PLIST"
  plutil -replace NSMicrophoneUsageDescription -string "BeefTV 需要使用麦克风进行实时语音导演对话。" "$APP_PLIST"
fi

# The plist edit and the bundled CLI both invalidate Wails' ad-hoc signature;
# sign nested agent-host runtime if needed without re-signing media-runtime
# binaries (already signed before recording SHA-256), then seal the outer bundle.
if command -v codesign >/dev/null 2>&1; then
  find "$APP_BUNDLE/Contents/Resources/agent-host" -path "*/media-runtime" -prune -o -type f \( -name "node" -o -name "*.node" -o -name "*.dylib" \) -print0 | while IFS= read -r -d '' bin; do
    codesign --force --sign - "$bin"
  done
  codesign --force --sign - "$APP_BUNDLE"
  codesign --verify --deep --strict "$APP_BUNDLE"
fi
python3 - "$APP_BUNDLE/Contents/Resources/agent-host/media-runtime" "$APP_BUNDLE/Contents/Resources/agent-host/licenses/sources.json" "$ROOT_DIR/web/dist/licenses/sources.json" <<'PY'
import hashlib, json, pathlib, sys
rt = pathlib.Path(sys.argv[1])
actual = {
    "ffmpeg": hashlib.sha256((rt / "ffmpeg").read_bytes()).hexdigest(),
    "ffprobe": hashlib.sha256((rt / "ffprobe").read_bytes()).hexdigest(),
}
for raw_path in sys.argv[2:]:
    sources = json.loads(pathlib.Path(raw_path).read_text())
    comp = next(c for c in sources["components"] if c["id"].startswith("ffmpeg-darwin-"))
    if comp.get("binaryHashes") != actual:
        raise SystemExit(f"Final bundle binaryHashes mismatch in {raw_path}: {comp.get('binaryHashes')} != {actual}")
PY

echo "Release bundle: $APP_BUNDLE"
