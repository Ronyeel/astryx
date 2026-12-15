#!/usr/bin/env sh
# ASTRYX Linux Installer
# Usage:
#   curl -fsSL https://raw.githubusercontent.com/Ronyeel/astryx/main/scripts/install.sh | sh
#
# Optional environment variables:
#   ASTRYX_VERSION=v0.1.0   Install a specific release tag (default: latest)
#   ASTRYX_INSTALL_DIR=...  Install directory for AppImage binary (default: ~/.local/bin)
#   ASTRYX_FORMAT=appimage|deb|rpm  Force package format (default: appimage)

set -eu

REPO="Ronyeel/astryx"
INSTALL_DIR="${ASTRYX_INSTALL_DIR:-$HOME/.local/bin}"
FORMAT="${ASTRYX_FORMAT:-appimage}"
VERSION="${ASTRYX_VERSION:-latest}"

log() {
  printf '%s\n' "$1"
}

fail() {
  printf 'Error: %s\n' "$1" >&2
  exit 1
}

need_cmd() {
  command -v "$1" >/dev/null 2>&1 || fail "Required command '$1' is not installed."
}

need_cmd curl
need_cmd uname
need_cmd grep
need_cmd sed
need_cmd mktemp

OS="$(uname -s)"
if [ "$OS" != "Linux" ]; then
  fail "This installer is for Linux (detected: $OS). On Windows, run scripts/install.ps1."
fi

RAW_ARCH="$(uname -m)"
case "$RAW_ARCH" in
  x86_64|amd64)
    ARCH_PATTERN="amd64|x86_64"
    ;;
  aarch64|arm64)
    ARCH_PATTERN="arm64|aarch64"
    ;;
  *)
    fail "Unsupported Linux architecture: $RAW_ARCH"
    ;;
esac

if [ "$VERSION" = "latest" ]; then
  API_URL="https://api.github.com/repos/${REPO}/releases/latest"
else
  API_URL="https://api.github.com/repos/${REPO}/releases/tags/${VERSION}"
fi

TMP_DIR="$(mktemp -d)"
cleanup() {
  rm -rf "$TMP_DIR"
}
trap cleanup EXIT INT TERM

log "Fetching ASTRYX release metadata (${VERSION})..."
RELEASE_JSON="$TMP_DIR/release.json"
HTTP_CODE="$(curl -sSL -H "Accept: application/vnd.github+json" -H "User-Agent: astryx-installer" -w '%{http_code}' -o "$RELEASE_JSON" "$API_URL" || true)"

if [ "$HTTP_CODE" = "404" ]; then
  fail "No published GitHub release found for ${REPO} (${VERSION}). Publish a release tag (e.g. v0.1.0) first, or build from source with 'pnpm tauri:build'."
fi
if [ "$HTTP_CODE" != "200" ]; then
  fail "GitHub Releases API returned HTTP ${HTTP_CODE}. Check your internet connection or try again later."
fi

TAG_NAME="$(grep -oE '"tag_name"[[:space:]]*:[[:space:]]*"[^"]+"' "$RELEASE_JSON" | head -n 1 | sed -E 's/.*"([^"]+)"$/\1/')"
URLS_FILE="$TMP_DIR/urls.txt"
grep -oE '"browser_download_url"[[:space:]]*:[[:space:]]*"https://[^"]+"' "$RELEASE_JSON" \
  | sed -E 's/.*"([^"]+)"$/\1/' > "$URLS_FILE" || true

pick_asset() {
  ext="$1"
  match="$(grep -iE "\\.${ext}$" "$URLS_FILE" | grep -iE "(${ARCH_PATTERN})" | head -n 1 || true)"
  if [ -z "$match" ]; then
    match="$(grep -iE "\\.${ext}$" "$URLS_FILE" | head -n 1 || true)"
  fi
  printf '%s' "$match"
}

ASSET_URL=""
SELECTED_FORMAT="$FORMAT"
case "$FORMAT" in
  appimage)
    ASSET_URL="$(pick_asset 'AppImage')"
    if [ -z "$ASSET_URL" ]; then
      ASSET_URL="$(pick_asset 'deb')"
      [ -n "$ASSET_URL" ] && SELECTED_FORMAT="deb"
    fi
    ;;
  deb)
    ASSET_URL="$(pick_asset 'deb')"
    ;;
  rpm)
    ASSET_URL="$(pick_asset 'rpm')"
    ;;
  *)
    fail "Unsupported ASTRYX_FORMAT='$FORMAT'. Use appimage, deb, or rpm."
    ;;
esac

if [ -z "$ASSET_URL" ]; then
  fail "Could not find a compatible Linux (${RAW_ARCH}) ${FORMAT} artifact in release ${TAG_NAME:-unknown}."
fi

FILE_NAME="$(basename "$ASSET_URL")"
DOWNLOAD_PATH="$TMP_DIR/$FILE_NAME"

log "Downloading ASTRYX ${TAG_NAME:-} (${FILE_NAME})..."
curl -fL --progress-bar -o "$DOWNLOAD_PATH" "$ASSET_URL"

case "$SELECTED_FORMAT" in
  appimage)
    mkdir -p "$INSTALL_DIR"
    TARGET_BIN="$INSTALL_DIR/astryx"
    mv "$DOWNLOAD_PATH" "$TARGET_BIN"
    chmod +x "$TARGET_BIN"

    DESKTOP_DIR="${XDG_DATA_HOME:-$HOME/.local/share}/applications"
    mkdir -p "$DESKTOP_DIR"
    cat > "$DESKTOP_DIR/astryx.desktop" <<EOF
[Desktop Entry]
Name=ASTRYX
Comment=Local-first code intelligence desktop app
Exec=${TARGET_BIN} %u
Terminal=false
Type=Application
Categories=Development;IDE;
MimeType=x-scheme-handler/astryx;
EOF

    if command -v update-desktop-database >/dev/null 2>&1; then
      update-desktop-database "$DESKTOP_DIR" >/dev/null 2>&1 || true
    fi

    log ""
    log "ASTRYX ${TAG_NAME:-} installed to: ${TARGET_BIN}"
    case ":${PATH}:" in
      *":${INSTALL_DIR}:"*)
        log "Run 'astryx' to launch."
        ;;
      *)
        log "Add '${INSTALL_DIR}' to your PATH, or run '${TARGET_BIN}' directly."
        ;;
    esac
    ;;

  deb)
    log "Installing .deb package (sudo may prompt for your password)..."
    if command -v apt-get >/dev/null 2>&1; then
      sudo apt-get install -y "$DOWNLOAD_PATH"
    else
      sudo dpkg -i "$DOWNLOAD_PATH"
    fi
    log "ASTRYX ${TAG_NAME:-} installed."
    ;;

  rpm)
    log "Installing .rpm package (sudo may prompt for your password)..."
    if command -v dnf >/dev/null 2>&1; then
      sudo dnf install -y "$DOWNLOAD_PATH"
    else
      sudo rpm -Uvh "$DOWNLOAD_PATH"
    fi
    log "ASTRYX ${TAG_NAME:-} installed."
    ;;
esac
