#!/usr/bin/env bash
# ==============================================================================
# LibreDive — Cross-Platform Turnkey Installer (macOS & Linux)
# ==============================================================================
# Installs dependencies, verifies Node.js >= 22 and native OS automation tools,
# builds the 13-workspace LibreDive monorepo, and optionally downloads & caches
# Liquid AI LFM3-Omni-2B (llama.cpp b13368 + 1.33 GiB Q4_K_M GGUF + mmproj).
#
# Usage:
#   ./scripts/install.sh [options]
#
# Options:
#   --with-lfm3          Also download & cache local LFM3-Omni-2B (~1.33 GiB)
#   --dry-run            Print planned steps and preflight checks without changes
#   --skip-build         Skip `npm run build` after `npm install`
#   --skip-system-deps   Skip OS package install hints/checks (ffmpeg/xdotool/AT-SPI2)
#   --install-dir <dir>  Clone target when run outside an existing LibreDive repo
#   -h, --help           Show this help message
# ==============================================================================

set -euo pipefail

REPO_URL="${LIBREDIVE_REPO_URL:-https://github.com/zaiahgaming/libredive.git}"
INSTALL_DIR="${LIBREDIVE_DIR:-$HOME/libredive}"
WITH_LFM3=0
DRY_RUN=0
SKIP_BUILD=0
SKIP_SYSTEM_DEPS=0

while [ $# -gt 0 ]; do
  case "$1" in
    --with-lfm3)
      WITH_LFM3=1
      shift
      ;;
    --dry-run)
      DRY_RUN=1
      shift
      ;;
    --skip-build)
      SKIP_BUILD=1
      shift
      ;;
    --skip-system-deps)
      SKIP_SYSTEM_DEPS=1
      shift
      ;;
    --install-dir)
      if [ $# -lt 2 ]; then
        echo "[install] ERROR: --install-dir requires a path argument" >&2
        exit 1
      fi
      INSTALL_DIR="$2"
      shift 2
      ;;
    --install-dir=*)
      INSTALL_DIR="${1#*=}"
      shift
      ;;
    -h|--help)
      sed -n '2,20p' "$0"
      exit 0
      ;;
    *)
      echo "[install] ERROR: Unknown option '$1' (use --help)" >&2
      exit 1
      ;;
  esac
done

log() {
  printf '[libredive-install] %s\n' "$*"
}

run_step() {
  if [ "$DRY_RUN" -eq 1 ]; then
    printf '[dry-run] %s\n' "$*"
  else
    "$@"
  fi
}

detect_repo_root() {
  local script_dir candidate
  script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" 2>/dev/null && pwd || true)"
  if [ -n "$script_dir" ]; then
    candidate="$(cd "${script_dir}/.." 2>/dev/null && pwd || true)"
    if [ -f "${candidate}/package.json" ] && grep -q '"name": "libredive"' "${candidate}/package.json" 2>/dev/null; then
      echo "$candidate"
      return 0
    fi
  fi
  if [ -f "${PWD}/package.json" ] && grep -q '"name": "libredive"' "${PWD}/package.json" 2>/dev/null; then
    echo "$PWD"
    return 0
  fi
  return 1
}

check_node_version() {
  if ! command -v node >/dev/null 2>&1; then
    log "ERROR: Node.js >= 22.0.0 is required but 'node' was not found on PATH."
    log "Install Node.js 22 LTS from https://nodejs.org or via nvm/brew/fnm and re-run."
    return 1
  fi
  local version major
  version="$(node -v)"
  major="${version#v}"
  major="${major%%.*}"
  if [ "$major" -lt 22 ]; then
    log "ERROR: Found Node.js ${version}, but LibreDive requires Node.js >= 22.0.0."
    return 1
  fi
  log "Node.js ${version} OK (npm $(npm -v 2>/dev/null || echo 'unknown'))"
}

check_os_deps() {
  local os="$1"
  if [ "$SKIP_SYSTEM_DEPS" -eq 1 ]; then
    log "Skipping OS dependency checks (--skip-system-deps)."
    return 0
  fi

  if [ "$os" = "Linux" ]; then
    local missing=()
    for tool in ffmpeg xdotool curl git; do
      if ! command -v "$tool" >/dev/null 2>&1; then
        missing+=("$tool")
      fi
    done

    local atspi_ok=0
    if [ -x /usr/bin/python3 ] && /usr/bin/python3 -c 'import gi; gi.require_version("Atspi", "2.0"); from gi.repository import Atspi' >/dev/null 2>&1; then
      atspi_ok=1
    fi

    if [ "${#missing[@]}" -gt 0 ] || [ "$atspi_ok" -eq 0 ]; then
      log "Linux desktop tools check:"
      if [ "${#missing[@]}" -gt 0 ]; then
        log "  Missing binaries: ${missing[*]}"
      fi
      if [ "$atspi_ok" -eq 0 ]; then
        log "  AT-SPI2 Python bindings not detected (xdotool/CDP fallback still works)."
      fi
      if command -v apt-get >/dev/null 2>&1; then
        log "  Recommended Ubuntu/Debian install command:"
        log "    sudo apt-get update && sudo apt-get install -y ffmpeg xdotool xvfb python3-gi gir1.2-atspi-2.0 at-spi2-core"
      fi
    else
      log "Linux desktop tools OK (ffmpeg, xdotool, AT-SPI2)."
    fi
  elif [ "$os" = "Darwin" ]; then
    log "macOS detected ($(uname -m)). Native ScreenCaptureKit/screencapture & AXUIElement ready."
    log "Reminder: Grant Accessibility & Screen Recording permissions to Terminal/Electron in:"
    log "  System Settings -> Privacy & Security -> Accessibility & Screen Recording"
  else
    log "Detected OS: ${os} (continuing with generic Unix setup)."
  fi
}

main() {
  local os arch repo_root
  os="$(uname -s)"
  arch="$(uname -m)"

  log "LibreDive Installer — OS: ${os} (${arch}) | with-lfm3=${WITH_LFM3} | dry-run=${DRY_RUN}"

  check_node_version
  check_os_deps "$os"

  if repo_root="$(detect_repo_root)"; then
    log "Using existing LibreDive workspace: ${repo_root}"
  else
    repo_root="$INSTALL_DIR"
    if [ -d "${repo_root}/.git" ]; then
      log "Updating existing checkout in ${repo_root}"
      run_step git -C "$repo_root" pull --ff-only
    else
      log "Cloning LibreDive into ${repo_root}"
      run_step git clone "$REPO_URL" "$repo_root"
    fi
  fi

  log "Step 1/4: Installing npm workspace dependencies..."
  run_step npm --prefix "$repo_root" install

  if [ "$DRY_RUN" -eq 1 ]; then
    log "[dry-run] Would verify Electron binary (running node node_modules/electron/install.js if missing)."
  elif [ -f "${repo_root}/node_modules/electron/install.js" ] && [ ! -f "${repo_root}/node_modules/electron/path.txt" ]; then
    log "Fetching Electron runtime binary (npm postinstall fallback)..."
    node "${repo_root}/node_modules/electron/install.js"
  fi

  if [ "$SKIP_BUILD" -eq 0 ]; then
    log "Step 2/4: Building all 13 LibreDive workspaces..."
    run_step npm --prefix "$repo_root" run build
  else
    log "Step 2/4: Skipping workspace build (--skip-build)."
  fi

  if [ "$WITH_LFM3" -eq 1 ]; then
    log "Step 3/4: Downloading & caching local Liquid AI LFM3-Omni-2B (~1.33 GiB outside git)..."
    run_step "${repo_root}/scripts/setup-lfm3.sh" --download-only
  else
    log "Step 3/4: Skipping LFM3-Omni-2B download (re-run with --with-lfm3 or run ./scripts/setup-lfm3.sh anytime)."
  fi

  log "Step 4/4: Running LibreDive environment doctor..."
  run_step node "${repo_root}/scripts/libredive.mjs" doctor

  echo ""
  log "Installation complete!"
  echo "Next steps:"
  local step=1
  if [ "$WITH_LFM3" -eq 1 ]; then
    echo "  ${step}. Start local LFM3-Omni-2B (:9931):  ${repo_root}/scripts/setup-lfm3.sh"
    step=$((step + 1))
  fi
  echo "  ${step}. Launch daemon + Web Sandbox:       cd \"${repo_root}\" && npm run dev"
  step=$((step + 1))
  echo "  ${step}. Launch 3-Window Electron Desktop:  cd \"${repo_root}\" && node scripts/libredive.mjs desktop"
  step=$((step + 1))
  echo "  ${step}. Optional Free Cloud Turbo:         GEMINI_API_KEY=... node scripts/libredive.mjs dev --preset=free-cloud-turbo"
}

main
