#!/usr/bin/env bash
# ==============================================================================
# LibreDive — Turnkey Liquid AI LFM3-Omni-2B (+ Optional LFM3-VL-2B) Launcher
# ==============================================================================
# Downloads/verifies llama.cpp >= v0.8.0 (b11960+, pinned to b13368 / v1.2.0)
# and LiquidAI/LFM3-Omni-2B-GGUF (model + matching vision/audio/codec mmproj)
# into a user cache OUTSIDE the git repository, then launches `llama-server`
# on 127.0.0.1:9931 with `--reasoning off --temp 0` and verifies `/health`.
#
# With `--with-vl`, also downloads/starts `LiquidAI/LFM3-VL-2B-GGUF`
# (`LFM3-VL-2B-QAD-Q4_0.gguf` + `mmproj-LFM3-VL-2B-Q8_0.gguf`) on port 9932
# for the 2-Model Local Cascade (Omni voice/intent + VL dense pixel grounding).
#
# Usage:
#   ./scripts/setup-lfm3.sh                   # Install/cache & start LFM3-Omni (:9931)
#   ./scripts/setup-lfm3.sh --with-vl         # Start BOTH LFM3-Omni (:9931) + LFM3-VL (:9932)
#   ./scripts/setup-lfm3.sh --vl-only         # Start ONLY LFM3-VL-2B (:9932)
#   ./scripts/setup-lfm3.sh --foreground      # Start primary server in foreground (Ctrl+C to stop)
#   ./scripts/setup-lfm3.sh --download-only   # Only download binary & GGUF weights
#   ./scripts/setup-lfm3.sh --status          # Check server health & /props (both ports)
#   ./scripts/setup-lfm3.sh --stop            # Stop ALL managed llama-server instances
#
# Environment overrides:
#   LIBREDIVE_LFM3_CACHE  (default: ~/.cache/libredive-lfm3)
#   QUANT                 (default: Q4_K_M; options: Q4_0, Q4_K_M, Q8_0)
#   VL_QUANT              (default: QAD-Q4_0; options: QAD-Q4_0, Q4_K_M, Q8_0)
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

HF_REPO="LiquidAI/LFM3-Omni-2B-GGUF"
MODEL_ALIAS="${HF_REPO}:${QUANT}"

VL_HF_REPO="LiquidAI/LFM3-VL-2B-GGUF"
VL_MODEL_ALIAS="${VL_HF_REPO}:${VL_QUANT}"

MODE="background"
WITH_VL=0
VL_ONLY=0

for arg in "$@"; do
  case "$arg" in
    --with-vl)         WITH_VL=1 ;;
    --vl-only)         WITH_VL=1; VL_ONLY=1 ;;
    --foreground|-f)   MODE="foreground" ;;
    --download-only)   MODE="download" ;;
    --status)          MODE="status" ;;
    --stop)            MODE="stop" ;;
    --help|-h)
      sed -n '2,33p' "$0"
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

mkdir -p "$LLAMA_DIR" "$MODELS_DIR"

# ------------------------------------------------------------------------------
# 1. Locate or install llama-server (>= b11960 / v0.8.0)
# ------------------------------------------------------------------------------
find_llama_server() {
  local cached_bin="${LLAMA_DIR}/llama-${LLAMA_CPP_TAG}/llama-server"
  if [ -x "$cached_bin" ]; then
    echo "$cached_bin"
    return 0
  fi
  if [ -x "$HOME/.local/bin/llama" ]; then
    echo "$HOME/.local/bin/llama"
    return 0
  fi
  if command -v llama-server >/dev/null 2>&1; then
    command -v llama-server
    return 0
  fi
  return 1
}

install_llama_cpp() {
  local os arch url archive
  os="$(uname -s)"
  arch="$(uname -m)"

  if [ "$os" = "Linux" ] && [ "$arch" = "x86_64" ]; then
    archive="${CACHE_DIR}/llama-${LLAMA_CPP_TAG}-bin-ubuntu-x64.tar.gz"
    url="https://github.com/ggml-org/llama.cpp/releases/download/${LLAMA_CPP_TAG}/llama-${LLAMA_CPP_TAG}-bin-ubuntu-x64.tar.gz"
    echo "[setup-lfm3] Downloading llama.cpp ${LLAMA_CPP_TAG} (Linux x64 CPU w/ AVX-512)..."
    curl -fSL -C - -o "$archive" "$url"
    tar -xzf "$archive" -C "$LLAMA_DIR"
    rm -f "$archive"
    echo "${LLAMA_DIR}/llama-${LLAMA_CPP_TAG}/llama-server"
    return 0
  fi

  if [ "$os" = "Darwin" ]; then
    if [ "$arch" = "arm64" ]; then
      archive="${CACHE_DIR}/llama-${LLAMA_CPP_TAG}-bin-macos-arm64.tar.gz"
      url="https://github.com/ggml-org/llama.cpp/releases/download/${LLAMA_CPP_TAG}/llama-${LLAMA_CPP_TAG}-bin-macos-arm64.tar.gz"
    else
      archive="${CACHE_DIR}/llama-${LLAMA_CPP_TAG}-bin-macos-x64.tar.gz"
      url="https://github.com/ggml-org/llama.cpp/releases/download/${LLAMA_CPP_TAG}/llama-${LLAMA_CPP_TAG}-bin-macos-x64.tar.gz"
    fi
    echo "[setup-lfm3] Downloading llama.cpp ${LLAMA_CPP_TAG} (macOS ${arch})..."
    if curl -fSL -C - -o "$archive" "$url"; then
      tar -xzf "$archive" -C "$LLAMA_DIR"
      rm -f "$archive"
      echo "${LLAMA_DIR}/llama-${LLAMA_CPP_TAG}/llama-server"
      return 0
    fi
  fi

  echo "[setup-lfm3] Falling back to official https://llama.app/install.sh..."
  curl -fsSL https://llama.app/install.sh | sh
  echo "$HOME/.local/bin/llama"
}

LLAMA_BIN="$(find_llama_server || install_llama_cpp)"
echo "[setup-lfm3] Using runtime binary: ${LLAMA_BIN}"
if [ "$(basename "$LLAMA_BIN")" = "llama" ]; then
  "$LLAMA_BIN" version || true
else
  "$LLAMA_BIN" --version || true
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
# 3. Helper to launch a llama-server instance and wait for /health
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
    --host "$HOST"
    --port "$port"
    -c "$CTX_SIZE"
    -t "$THREADS_COUNT"
  )

  local cmd=()
  if [ "$(basename "$LLAMA_BIN")" = "llama" ]; then
    cmd=("$LLAMA_BIN" serve "${server_args[@]}")
  else
    cmd=("$LLAMA_BIN" "${server_args[@]}")
  fi

  echo "[setup-lfm3] Starting ${label} (ctx=${CTX_SIZE}, threads=${THREADS_COUNT}) on http://${HOST}:${port}..."

  if [ "$fg" -eq 1 ]; then
    exec "${cmd[@]}"
  fi

  nohup "${cmd[@]}" >"$log_file" 2>&1 &
  local spid=$!
  echo "$spid" >"$pid_file"

  echo "[setup-lfm3] Waiting for ${label} /health (PID ${spid}, log: ${log_file})..."
  for i in $(seq 1 60); do
    if ! kill -0 "$spid" 2>/dev/null; then
      echo "[setup-lfm3] ERROR: ${label} exited prematurely. Tail of ${log_file}:" >&2
      tail -n 30 "$log_file" >&2 || true
      rm -f "$pid_file"
      return 1
    fi
    if curl -sf "http://${HOST}:${port}/health" >/dev/null 2>&1; then
      echo "[setup-lfm3] ${label} ready in ${i}s!"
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
    start_server_instance "LFM3-VL-2B (${VL_QUANT})" "$VL_MODEL_FILE" "$VL_MMPROJ_FILE" "$VL_MODEL_ALIAS" "$VL_PORT" "$VL_PID_FILE" "$VL_LOG_FILE" 1
  else
    start_server_instance "LFM3-Omni-2B (${QUANT})" "$MODEL_FILE" "$MMPROJ_FILE" "$MODEL_ALIAS" "$PORT" "$PID_FILE" "$LOG_FILE" 1
  fi
  exit 0
fi

if [ "$VL_ONLY" -eq 0 ]; then
  start_server_instance "LFM3-Omni-2B (${QUANT})" "$MODEL_FILE" "$MMPROJ_FILE" "$MODEL_ALIAS" "$PORT" "$PID_FILE" "$LOG_FILE" 0
  echo "[setup-lfm3] Omni HTTP:    http://${HOST}:${PORT}/v1"
  echo "[setup-lfm3] Realtime WS:  ws://${HOST}:${PORT}/v1/realtime"
  echo "[setup-lfm3] Standalone TTS: http://${HOST}:${PORT}/tts"
fi

if [ "$WITH_VL" -eq 1 ]; then
  start_server_instance "LFM3-VL-2B (${VL_QUANT})" "$VL_MODEL_FILE" "$VL_MMPROJ_FILE" "$VL_MODEL_ALIAS" "$VL_PORT" "$VL_PID_FILE" "$VL_LOG_FILE" 0
  echo "[setup-lfm3] VL Grounder HTTP: http://${HOST}:${VL_PORT}/v1"
fi

echo "[setup-lfm3] To stop all servers: $0 --stop"
