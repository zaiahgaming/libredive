#!/usr/bin/env bash
# ==============================================================================
# LibreDive — Turnkey Liquid AI LFM3-Omni-2B (+ Optional LFM3-VL-2B) Launcher
# ==============================================================================
# Auto-detects GPU hardware and picks the fastest zero-key local backend:
#   - Linux AMD Radeon (incl. Polaris / Ellesmere RX 470/480/570/580/590) & Intel:
#     Downloads official prebuilt llama.cpp Vulkan binary (`ubuntu-vulkan-x64`)
#     and enables GPU offload (`-ngl 99`) via Mesa RADV — NO ROCm, NO CUDA!
#   - Linux CPU fallback (or `--cpu`): downloads CPU binary with `-ngl 0`.
#   - macOS (Apple Silicon & Intel): downloads macOS binary with Metal offload.
#
# Automatically retries on CPU (`-ngl 0`) if Vulkan fails to initialize on launch.
#
# Usage:
#   ./scripts/setup-lfm3.sh                   # Install/cache & start LFM3-Omni (:9931)
#   ./scripts/setup-lfm3.sh --with-vl         # Start BOTH LFM3-Omni (:9931) + LFM3-VL (:9932)
#   ./scripts/setup-lfm3.sh --vl-only         # Start ONLY LFM3-VL-2B (:9932)
#   ./scripts/setup-lfm3.sh --vulkan          # Force Vulkan GPU build & offload (-ngl 99)
#   ./scripts/setup-lfm3.sh --cpu             # Force CPU-only build & offload (-ngl 0)
#   ./scripts/setup-lfm3.sh --dry-run         # Print detected GPU, backend & download plan
#   ./scripts/setup-lfm3.sh --foreground      # Start primary server in foreground (Ctrl+C to stop)
#   ./scripts/setup-lfm3.sh --download-only   # Only download binary & GGUF weights
#   ./scripts/setup-lfm3.sh --status          # Check server health & /props (both ports)
#   ./scripts/setup-lfm3.sh --stop            # Stop ALL managed llama-server instances
#
# Environment overrides:
#   LIBREDIVE_LFM3_CACHE  (default: ~/.cache/libredive-lfm3)
#   QUANT                 (default: Q4_K_M; options: Q4_0, Q4_K_M, Q8_0)
#   VL_QUANT              (default: QAD-Q4_0; options: QAD-Q4_0, Q4_K_M, Q8_0)
#   GPU_LAYERS            (default: auto -> 99 for Vulkan/Metal, 0 for CPU)
#   BACKEND               (default: auto; options: auto, vulkan, cpu)
#   HOST                  (default: 127.0.0.1)
#   PORT                  (default: 9931)
#   VL_PORT               (default: 9932)
#   CTX_SIZE              (default: 8192)
#   THREADS               (default: auto-detected CPU count)
#   LLAMA_CPP_TAG         (default: b13368)
# ==============================================================================

set -euo pipefail

CACHE_DIR="${LIBREDIVE_LFM3_CACHE:-${XDG_CACHE_HOME:-$HOME/.cache}/libredive-lfm3}"
LLAMA_DIR="${CACHE_DIR}/llama-cpp"
MODELS_DIR="${CACHE_DIR}/models"

PID_FILE="${CACHE_DIR}/llama-server.pid"
LOG_FILE="${CACHE_DIR}/llama-server.log"
VL_PID_FILE="${CACHE_DIR}/llama-vl-server.pid"
VL_LOG_FILE="${CACHE_DIR}/llama-vl-server.log"

QUANT="${QUANT:-Q4_K_M}"
VL_QUANT="${VL_QUANT:-QAD-Q4_0}"
HOST="${HOST:-127.0.0.1}"
PORT="${PORT:-9931}"
VL_PORT="${VL_PORT:-9932}"
CTX_SIZE="${CTX_SIZE:-8192}"
LLAMA_CPP_TAG="${LLAMA_CPP_TAG:-b13368}"
BACKEND="${BACKEND:-auto}"
GPU_LAYERS="${GPU_LAYERS:-auto}"

HF_REPO="LiquidAI/LFM3-Omni-2B-GGUF"
MODEL_ALIAS="${HF_REPO}:${QUANT}"

VL_HF_REPO="LiquidAI/LFM3-VL-2B-GGUF"
VL_MODEL_ALIAS="${VL_HF_REPO}:${VL_QUANT}"

MODE="background"
WITH_VL=0
VL_ONLY=0
DRY_RUN=0

for arg in "$@"; do
  case "$arg" in
    --with-vl)         WITH_VL=1 ;;
    --vl-only)         WITH_VL=1; VL_ONLY=1 ;;
    --vulkan)          BACKEND="vulkan" ;;
    --cpu)             BACKEND="cpu" ;;
    --dry-run)         DRY_RUN=1 ;;
    --foreground|-f)   MODE="foreground" ;;
    --download-only)   MODE="download" ;;
    --status)          MODE="status" ;;
    --stop)            MODE="stop" ;;
    --help|-h)
      sed -n '2,38p' "$0"
      exit 0
      ;;
    *)
      echo "[setup-lfm3] Unknown flag: $arg (use --help)" >&2
      exit 1
      ;;
  esac
done

detect_threads() {
  if [ -n "${THREADS:-}" ]; then
    echo "$THREADS"
    return
  fi
  if command -v nproc >/dev/null 2>&1; then
    nproc
  elif command -v sysctl >/dev/null 2>&1; then
    sysctl -n hw.ncpu 2>/dev/null || echo 4
  else
    echo 4
  fi
}

detect_gpu_summary() {
  if command -v lspci >/dev/null 2>&1; then
    lspci 2>/dev/null | grep -iE 'VGA|3D|Display' | head -n 3 || true
  fi
}

has_vulkan_runtime() {
  if command -v vulkaninfo >/dev/null 2>&1; then
    return 0
  fi
  if command -v ldconfig >/dev/null 2>&1 && ldconfig -p 2>/dev/null | grep -q 'libvulkan\.so\.1'; then
    return 0
  fi
  for f in /usr/lib/*/libvulkan.so.1 /usr/lib64/libvulkan.so.1 /usr/lib/libvulkan.so.1; do
    if [ -e "$f" ]; then
      return 0
    fi
  done
  return 1
}

has_vulkan_gpu_hardware() {
  # Detect AMD (incl. Polaris/Ellesmere RX 470/480/570/580/590), Intel, or NVIDIA via lspci
  if command -v lspci >/dev/null 2>&1; then
    if lspci 2>/dev/null | grep -iE 'VGA|3D|Display' | grep -qiE 'AMD|ATI|Radeon|Ellesmere|Polaris|Intel|NVIDIA'; then
      return 0
    fi
  fi
  if ls /dev/dri/renderD* >/dev/null 2>&1; then
    return 0
  fi
  return 1
}

resolve_backend() {
  local os arch gpu_info
  os="$(uname -s)"
  arch="$(uname -m)"

  if [ "$BACKEND" = "vulkan" ] || [ "$BACKEND" = "cpu" ]; then
    echo "$BACKEND"
    return 0
  fi

  if [ "$os" = "Darwin" ]; then
    echo "metal"
    return 0
  fi

  if [ "$os" = "Linux" ] && [ "$arch" = "x86_64" ]; then
    gpu_info="$(detect_gpu_summary)"
    if has_vulkan_gpu_hardware; then
      if has_vulkan_runtime; then
        echo "vulkan"
        return 0
      else
        echo "[setup-lfm3] NOTE: GPU detected (${gpu_info:-render node}), but libvulkan1/mesa-vulkan-drivers not found." >&2
        echo "[setup-lfm3] Install fast Vulkan GPU drivers with:" >&2
        echo "[setup-lfm3]   sudo apt-get update && sudo apt-get install -y mesa-vulkan-drivers libvulkan1 vulkan-tools" >&2
        echo "[setup-lfm3] Falling back to CPU for now (re-run with --vulkan after installing drivers)." >&2
      fi
    fi
    echo "cpu"
    return 0
  fi

  if [ "$os" = "Linux" ] && [ "$arch" = "aarch64" ] && has_vulkan_gpu_hardware && has_vulkan_runtime; then
    echo "vulkan"
    return 0
  fi

  echo "cpu"
}

resolve_gpu_layers() {
  local backend="$1"
  if [ "$GPU_LAYERS" != "auto" ]; then
    echo "$GPU_LAYERS"
    return 0
  fi
  if [ "$backend" = "vulkan" ] || [ "$backend" = "metal" ]; then
    echo "99"
  else
    echo "0"
  fi
}

print_one_status() {
  local label="$1"
  local port="$2"
  local base="http://${HOST}:${port}"
  if curl -sf "${base}/health" >/dev/null 2>&1; then
    echo "[setup-lfm3] ${label} LIVE at ${base}"
    echo "[setup-lfm3] /health: $(curl -s "${base}/health")"
    if command -v jq >/dev/null 2>&1; then
      echo "[setup-lfm3] /props summary:"
      curl -s "${base}/props" | jq '{model_alias, build_info, n_ctx: .default_generation_settings.n_ctx, modalities, voices}'
    else
      echo "[setup-lfm3] /v1/models: $(curl -s "${base}/v1/models" | head -c 300)"
    fi
    return 0
  else
    echo "[setup-lfm3] ${label} is NOT reachable at ${base}" >&2
    return 1
  fi
}

print_status() {
  local ok=0
  if [ "$VL_ONLY" -eq 0 ]; then
    print_one_status "LFM3-Omni-2B" "$PORT" || ok=1
  fi
  if [ "$WITH_VL" -eq 1 ] || curl -sf "http://${HOST}:${VL_PORT}/health" >/dev/null 2>&1; then
    print_one_status "LFM3-VL-2B" "$VL_PORT" || ok=1
  fi
  return "$ok"
}

stop_one_pidfile() {
  local label="$1"
  local pf="$2"
  if [ -f "$pf" ]; then
    local pid
    pid="$(cat "$pf" 2>/dev/null || true)"
    if [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null; then
      echo "[setup-lfm3] Stopping ${label} (PID ${pid})..."
      kill "$pid" 2>/dev/null || true
      for _ in $(seq 1 20); do
        if ! kill -0 "$pid" 2>/dev/null; then
          break
        fi
        sleep 0.25
      done
      if kill -0 "$pid" 2>/dev/null; then
        kill -9 "$pid" 2>/dev/null || true
      fi
      echo "[setup-lfm3] ${label} stopped."
    else
      echo "[setup-lfm3] No running ${label} found for PID ${pid:-none}."
    fi
    rm -f "$pf"
  fi
}

stop_server() {
  stop_one_pidfile "LFM3-Omni-2B llama-server" "$PID_FILE"
  stop_one_pidfile "LFM3-VL-2B llama-server" "$VL_PID_FILE"
}

if [ "$MODE" = "status" ]; then
  print_status
  exit $?
fi

if [ "$MODE" = "stop" ]; then
  stop_server
  exit 0
fi

SELECTED_BACKEND="$(resolve_backend)"
SELECTED_NGL="$(resolve_gpu_layers "$SELECTED_BACKEND")"
GPU_LINE="$(detect_gpu_summary | tr '\n' ' ' | sed 's/  */ /g')"

if [ -n "$GPU_LINE" ]; then
  echo "[setup-lfm3] Detected GPU: ${GPU_LINE}"
fi
if echo "$GPU_LINE" | grep -qiE 'Ellesmere|Polaris|RX 470|RX 480|RX 570|RX 580|RX 590'; then
  echo "[setup-lfm3] AMD Polaris/Ellesmere detected (ROCm dropped gfx803 -> using Vulkan/RADV GPU acceleration!)."
fi
echo "[setup-lfm3] Backend: ${SELECTED_BACKEND} | GPU offload layers (-ngl): ${SELECTED_NGL} | Tag: ${LLAMA_CPP_TAG}"

if [ "$DRY_RUN" -eq 1 ]; then
  echo "[dry-run] Cache dir: ${CACHE_DIR}"
  echo "[dry-run] Would use llama.cpp ${LLAMA_CPP_TAG} (${SELECTED_BACKEND}) with -ngl ${SELECTED_NGL}"
  echo "[dry-run] Omni model: ${HF_REPO} (${QUANT}) on http://${HOST}:${PORT}/v1"
  if [ "$WITH_VL" -eq 1 ]; then
    echo "[dry-run] VL model: ${VL_HF_REPO} (${VL_QUANT}) on http://${HOST}:${VL_PORT}/v1"
  fi
  exit 0
fi

mkdir -p "$LLAMA_DIR" "$MODELS_DIR"

# ------------------------------------------------------------------------------
# 1. Locate or install llama-server (>= b11960 / v0.8.0) matching selected backend
# ------------------------------------------------------------------------------
BIN_BASE_DIR="${LLAMA_DIR}/llama-${LLAMA_CPP_TAG}-${SELECTED_BACKEND}"
BACKEND_MARKER="${BIN_BASE_DIR}/.backend"

find_llama_server() {
  if [ -f "$BACKEND_MARKER" ]; then
    if [ -x "${BIN_BASE_DIR}/llama-server" ]; then
      echo "${BIN_BASE_DIR}/llama-server"
      return 0
    fi
    local nested
    nested="$(find "$BIN_BASE_DIR" -maxdepth 3 -type f -name llama-server 2>/dev/null | head -n 1 || true)"
    if [ -n "$nested" ] && [ -x "$nested" ]; then
      echo "$nested"
      return 0
    fi
  fi
  # Legacy cached CPU path (only reuse if CPU was selected so Vulkan GPUs auto-upgrade!)
  if [ "$SELECTED_BACKEND" = "cpu" ] && [ -x "${LLAMA_DIR}/llama-${LLAMA_CPP_TAG}/llama-server" ]; then
    echo "${LLAMA_DIR}/llama-${LLAMA_CPP_TAG}/llama-server"
    return 0
  fi
  if [ "$SELECTED_BACKEND" != "vulkan" ]; then
    if [ -x "$HOME/.local/bin/llama" ]; then
      echo "$HOME/.local/bin/llama"
      return 0
    fi
    if command -v llama-server >/dev/null 2>&1; then
      command -v llama-server
      return 0
    fi
  fi
  return 1
}

install_llama_cpp() {
  local os arch url archive asset
  os="$(uname -s)"
  arch="$(uname -m)"

  if [ "$os" = "Linux" ] && [ "$arch" = "x86_64" ]; then
    if [ "$SELECTED_BACKEND" = "vulkan" ]; then
      asset="llama-${LLAMA_CPP_TAG}-bin-ubuntu-vulkan-x64.tar.gz"
      echo "[setup-lfm3] Downloading llama.cpp ${LLAMA_CPP_TAG} (Linux x64 Vulkan — works on AMD Polaris/RDNA, Intel & NVIDIA!)..." >&2
    else
      asset="llama-${LLAMA_CPP_TAG}-bin-ubuntu-x64.tar.gz"
      echo "[setup-lfm3] Downloading llama.cpp ${LLAMA_CPP_TAG} (Linux x64 CPU)..." >&2
    fi
    archive="${CACHE_DIR}/${asset}"
    url="https://github.com/ggml-org/llama.cpp/releases/download/${LLAMA_CPP_TAG}/${asset}"
    mkdir -p "$BIN_BASE_DIR"
    curl -fSL -C - -o "$archive" "$url"
    tar -xzf "$archive" -C "$BIN_BASE_DIR" --strip-components=1
    rm -f "$archive"
    # Handle archives that extract directly without top-level directory
    if [ ! -x "${BIN_BASE_DIR}/llama-server" ]; then
      local found
      found="$(find "$BIN_BASE_DIR" -maxdepth 3 -type f -name llama-server | head -n 1 || true)"
      if [ -n "$found" ]; then
        chmod +x "$found"
        echo "$SELECTED_BACKEND" >"$BACKEND_MARKER"
        echo "$found"
        return 0
      fi
    fi
    echo "$SELECTED_BACKEND" >"$BACKEND_MARKER"
    echo "${BIN_BASE_DIR}/llama-server"
    return 0
  fi

  if [ "$os" = "Linux" ] && [ "$arch" = "aarch64" ]; then
    if [ "$SELECTED_BACKEND" = "vulkan" ]; then
      asset="llama-${LLAMA_CPP_TAG}-bin-ubuntu-vulkan-arm64.tar.gz"
    else
      asset="llama-${LLAMA_CPP_TAG}-bin-ubuntu-arm64.tar.gz"
    fi
    archive="${CACHE_DIR}/${asset}"
    url="https://github.com/ggml-org/llama.cpp/releases/download/${LLAMA_CPP_TAG}/${asset}"
    mkdir -p "$BIN_BASE_DIR"
    curl -fSL -C - -o "$archive" "$url"
    tar -xzf "$archive" -C "$BIN_BASE_DIR" --strip-components=1
    rm -f "$archive"
    echo "$SELECTED_BACKEND" >"$BACKEND_MARKER"
    echo "${BIN_BASE_DIR}/llama-server"
    return 0
  fi

  if [ "$os" = "Darwin" ]; then
    if [ "$arch" = "arm64" ]; then
      asset="llama-${LLAMA_CPP_TAG}-bin-macos-arm64.tar.gz"
    else
      asset="llama-${LLAMA_CPP_TAG}-bin-macos-x64.tar.gz"
    fi
    archive="${CACHE_DIR}/${asset}"
    url="https://github.com/ggml-org/llama.cpp/releases/download/${LLAMA_CPP_TAG}/${asset}"
    echo "[setup-lfm3] Downloading llama.cpp ${LLAMA_CPP_TAG} (macOS ${arch})..." >&2
    if curl -fSL -C - -o "$archive" "$url"; then
      mkdir -p "$BIN_BASE_DIR"
      tar -xzf "$archive" -C "$BIN_BASE_DIR" --strip-components=1
      rm -f "$archive"
      echo "$SELECTED_BACKEND" >"$BACKEND_MARKER"
      echo "${BIN_BASE_DIR}/llama-server"
      return 0
    fi
  fi

  echo "[setup-lfm3] Falling back to official https://llama.app/install.sh..." >&2
  curl -fsSL https://llama.app/install.sh | sh
  echo "$HOME/.local/bin/llama"
}

LLAMA_BIN="$(find_llama_server || install_llama_cpp)"
LLAMA_BIN_DIR="$(dirname "$LLAMA_BIN")"
echo "[setup-lfm3] Using runtime binary: ${LLAMA_BIN}"
if [ "$(basename "$LLAMA_BIN")" = "llama" ]; then
  LD_LIBRARY_PATH="${LLAMA_BIN_DIR}${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}" "$LLAMA_BIN" version || true
else
  LD_LIBRARY_PATH="${LLAMA_BIN_DIR}${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}" "$LLAMA_BIN" --version || true
fi

# ------------------------------------------------------------------------------
# 2. Download GGUF weights + matching mmproj files into external cache
# ------------------------------------------------------------------------------
download_if_missing() {
  local dest="$1"
  local url="$2"
  local label="$3"
  if [ ! -f "$dest" ]; then
    echo "[setup-lfm3] Downloading ${label}..."
    curl -fSL -C - -o "${dest}.part" "$url"
    mv "${dest}.part" "$dest"
  else
    echo "[setup-lfm3] Cached: ${dest}"
  fi
}

MODEL_FILE="${MODELS_DIR}/LFM3-Omni-2B-${QUANT}.gguf"
MMPROJ_FILE="${MODELS_DIR}/mmproj-LFM3-Omni-2B-${QUANT}.gguf"

if [ "$VL_ONLY" -eq 0 ]; then
  download_if_missing "$MODEL_FILE" \
    "https://huggingface.co/${HF_REPO}/resolve/main/LFM3-Omni-2B-${QUANT}.gguf" \
    "${HF_REPO} -> LFM3-Omni-2B-${QUANT}.gguf"
  download_if_missing "$MMPROJ_FILE" \
    "https://huggingface.co/${HF_REPO}/resolve/main/mmproj-LFM3-Omni-2B-${QUANT}.gguf" \
    "${HF_REPO} -> mmproj-LFM3-Omni-2B-${QUANT}.gguf"
fi

VL_MODEL_FILE="${MODELS_DIR}/LFM3-VL-2B-${VL_QUANT}.gguf"
VL_MMPROJ_FILE="${MODELS_DIR}/mmproj-LFM3-VL-2B-Q8_0.gguf"

if [ "$WITH_VL" -eq 1 ]; then
  download_if_missing "$VL_MODEL_FILE" \
    "https://huggingface.co/${VL_HF_REPO}/resolve/main/LFM3-VL-2B-${VL_QUANT}.gguf" \
    "${VL_HF_REPO} -> LFM3-VL-2B-${VL_QUANT}.gguf"
  download_if_missing "$VL_MMPROJ_FILE" \
    "https://huggingface.co/${VL_HF_REPO}/resolve/main/mmproj-LFM3-VL-2B-Q8_0.gguf" \
    "${VL_HF_REPO} -> mmproj-LFM3-VL-2B-Q8_0.gguf"
fi

if [ "$MODE" = "download" ]; then
  echo "[setup-lfm3] Download complete. Cached in ${CACHE_DIR}."
  exit 0
fi

# ------------------------------------------------------------------------------
# 3. Helper to launch a llama-server instance (with automatic CPU retry if Vulkan fails)
# ------------------------------------------------------------------------------
THREADS_COUNT="$(detect_threads)"

start_server_instance() {
  local label="$1"
  local model_path="$2"
  local mmproj_path="$3"
  local alias_name="$4"
  local port="$5"
  local pid_file="$6"
  local log_file="$7"
  local fg="$8"
  local ngl="$9"

  if curl -sf "http://${HOST}:${port}/health" >/dev/null 2>&1; then
    echo "[setup-lfm3] ${label} is already live on http://${HOST}:${port}!"
    print_one_status "$label" "$port"
    return 0
  fi

  local server_args=(
    -m "$model_path"
    --mmproj "$mmproj_path"
    --alias "$alias_name"
    --reasoning off
    --temp 0
    --repeat-penalty 1.15
    --repeat-last-n 64
    --host "$HOST"
    --port "$port"
    -c "$CTX_SIZE"
    -t "$THREADS_COUNT"
    -ngl "$ngl"
  )

  if [ "$ngl" -gt 0 ]; then
    server_args+=(
      --mmproj-offload
      -fa on
      -ctk q8_0
      -ctv q8_0
      -b 2048
      -ub 1024
      --image-max-tokens 256
    )
  fi

  local cmd=()
  if [ "$(basename "$LLAMA_BIN")" = "llama" ]; then
    cmd=("$LLAMA_BIN" serve "${server_args[@]}")
  else
    cmd=("$LLAMA_BIN" "${server_args[@]}")
  fi

  echo "[setup-lfm3] Starting ${label} (backend=${SELECTED_BACKEND}, ngl=${ngl}, ctx=${CTX_SIZE}, threads=${THREADS_COUNT}) on http://${HOST}:${port}..."

  # Ensure libggml-vulkan.so & sibling shared libraries inside BIN_BASE_DIR are resolvable.
  local bin_dir
  bin_dir="$(dirname "$LLAMA_BIN")"

  if [ "$fg" -eq 1 ]; then
    LD_LIBRARY_PATH="${bin_dir}${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}" exec "${cmd[@]}"
  fi

  LD_LIBRARY_PATH="${bin_dir}${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}" nohup "${cmd[@]}" >"$log_file" 2>&1 &
  local spid=$!
  echo "$spid" >"$pid_file"

  echo "[setup-lfm3] Waiting for ${label} /health (PID ${spid}, log: ${log_file})..."
  for i in $(seq 1 60); do
    if ! kill -0 "$spid" 2>/dev/null; then
      echo "[setup-lfm3] ERROR: ${label} exited prematurely with -ngl ${ngl}. Tail of ${log_file}:" >&2
      tail -n 30 "$log_file" >&2 || true
      rm -f "$pid_file"
      if [ "$ngl" -gt 0 ]; then
        echo "[setup-lfm3] Retrying ${label} on CPU (-ngl 0) as automatic fallback..." >&2
        start_server_instance "$label" "$model_path" "$mmproj_path" "$alias_name" "$port" "$pid_file" "$log_file" 0 0
        return $?
      fi
      return 1
    fi
    if curl -sf "http://${HOST}:${port}/health" >/dev/null 2>&1; then
      echo "[setup-lfm3] ${label} ready in ${i}s! (ngl=${ngl})"
      print_one_status "$label" "$port"
      return 0
    fi
    sleep 1
  done

  echo "[setup-lfm3] Timed out waiting for ${label} after 60s." >&2
  return 1
}

if [ "$MODE" = "foreground" ]; then
  if [ "$VL_ONLY" -eq 1 ]; then
    start_server_instance "LFM3-VL-2B (${VL_QUANT})" "$VL_MODEL_FILE" "$VL_MMPROJ_FILE" "$VL_MODEL_ALIAS" "$VL_PORT" "$VL_PID_FILE" "$VL_LOG_FILE" 1 "$SELECTED_NGL"
  else
    start_server_instance "LFM3-Omni-2B (${QUANT})" "$MODEL_FILE" "$MMPROJ_FILE" "$MODEL_ALIAS" "$PORT" "$PID_FILE" "$LOG_FILE" 1 "$SELECTED_NGL"
  fi
  exit 0
fi

if [ "$VL_ONLY" -eq 0 ]; then
  start_server_instance "LFM3-Omni-2B (${QUANT})" "$MODEL_FILE" "$MMPROJ_FILE" "$MODEL_ALIAS" "$PORT" "$PID_FILE" "$LOG_FILE" 0 "$SELECTED_NGL"
  echo "[setup-lfm3] Omni HTTP:    http://${HOST}:${PORT}/v1"
  echo "[setup-lfm3] Realtime WS:  ws://${HOST}:${PORT}/v1/realtime"
  echo "[setup-lfm3] Standalone TTS: http://${HOST}:${PORT}/tts"
fi

if [ "$WITH_VL" -eq 1 ]; then
  start_server_instance "LFM3-VL-2B (${VL_QUANT})" "$VL_MODEL_FILE" "$VL_MMPROJ_FILE" "$VL_MODEL_ALIAS" "$VL_PORT" "$VL_PID_FILE" "$VL_LOG_FILE" 0 "$SELECTED_NGL"
  echo "[setup-lfm3] VL Grounder HTTP: http://${HOST}:${VL_PORT}/v1"
fi

echo "[setup-lfm3] To stop all servers: $0 --stop"
