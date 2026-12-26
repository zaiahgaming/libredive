#!/usr/bin/env bash
# ==============================================================================
# LibreDive Docker Entrypoint
# ==============================================================================
# Starts an isolated X11 desktop (`Xvfb :100 -noreset` + `openbox` + `x11vnc` +
# `noVNC`), the wired `@libredive/core` daemon (`:43120`), and the
# `@libredive/web-sandbox` preview server (`:4173`) with clean signal shutdown.
# ==============================================================================

set -euo pipefail

export DISPLAY="${DISPLAY:-:100}"
SCREEN_GEOMETRY="${SCREEN_GEOMETRY:-1280x800x24}"
NOVNC_PORT="${NOVNC_PORT:-6080}"
VNC_PORT="${VNC_PORT:-5900}"
SANDBOX_PORT="${SANDBOX_PORT:-4173}"
LIBREDIVE_HOST="${LIBREDIVE_HOST:-0.0.0.0}"
LIBREDIVE_PORT="${LIBREDIVE_PORT:-43120}"
LIBREDIVE_DRIVER="${LIBREDIVE_DRIVER:-linux}"
LIBREDIVE_PRESET="${LIBREDIVE_PRESET:-free-local-lfm3-omni}"
LIBREDIVE_MEMORY_FILE="${LIBREDIVE_MEMORY_FILE:-/data/memory.json}"

PIDS=()

cleanup() {
  echo "[entrypoint] Shutting down LibreDive container services..."
  for pid in "${PIDS[@]}"; do
    if [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null; then
      kill "$pid" 2>/dev/null || true
    fi
  done
  wait 2>/dev/null || true
  echo "[entrypoint] Clean exit."
}

trap cleanup INT TERM EXIT

# 1. Start Xvfb with -noreset (prevents X server reset & cursor snap when xdotool exits)
echo "[entrypoint] Starting Xvfb ${DISPLAY} (${SCREEN_GEOMETRY})..."
Xvfb "${DISPLAY}" -screen 0 "${SCREEN_GEOMETRY}" +extension COMPOSITE +extension RANDR -ac -noreset &
PIDS+=("$!")

# Wait for X socket to be ready
for _ in $(seq 1 30); do
  if xdpyinfo -display "${DISPLAY}" >/dev/null 2>&1; then
    break
  fi
  sleep 0.2
done

# 2. Start lightweight window manager
echo "[entrypoint] Starting openbox window manager..."
openbox &
PIDS+=("$!")

# 3. Start x11vnc + noVNC (websockify)
VNC_AUTH_ARGS=(-nopw)
if [ -n "${VNC_PASSWORD:-}" ]; then
  mkdir -p "$HOME/.vnc"
  x11vnc -storepasswd "${VNC_PASSWORD}" "$HOME/.vnc/passwd" >/dev/null 2>&1
  VNC_AUTH_ARGS=(-rfbauth "$HOME/.vnc/passwd")
fi

echo "[entrypoint] Starting x11vnc on :${VNC_PORT}..."
x11vnc -display "${DISPLAY}" -forever -shared -rfbport "${VNC_PORT}" "${VNC_AUTH_ARGS[@]}" -quiet &
PIDS+=("$!")

NOVNC_WEB="/usr/share/novnc"
if [ -d "$NOVNC_WEB" ]; then
  echo "[entrypoint] Starting noVNC on http://0.0.0.0:${NOVNC_PORT}/vnc.html ..."
  websockify --web="${NOVNC_WEB}" "${NOVNC_PORT}" "127.0.0.1:${VNC_PORT}" >/dev/null 2>&1 &
  PIDS+=("$!")
fi

# 4. Start @libredive/web-sandbox preview server
echo "[entrypoint] Starting Web Sandbox UI on http://0.0.0.0:${SANDBOX_PORT} ..."
npm run preview --workspace=@libredive/web-sandbox -- --port "${SANDBOX_PORT}" --host 0.0.0.0 &
PIDS+=("$!")

# 5. Start wired @libredive/core daemon
DAEMON_ARGS=(
  "--host=${LIBREDIVE_HOST}"
  "--port=${LIBREDIVE_PORT}"
  "--driver=${LIBREDIVE_DRIVER}"
  "--preset=${LIBREDIVE_PRESET}"
  "--memory-file=${LIBREDIVE_MEMORY_FILE}"
  "--discover"
)

if [ "${LIBREDIVE_NO_DEMO_FALLBACK:-0}" = "1" ]; then
  DAEMON_ARGS+=("--no-demo-fallback")
fi

echo "[entrypoint] Starting LibreDive Core Daemon on http://${LIBREDIVE_HOST}:${LIBREDIVE_PORT} ..."
node /app/packages/core/dist/cli.js "${DAEMON_ARGS[@]}" &
DAEMON_PID="$!"
PIDS+=("$DAEMON_PID")

echo "[entrypoint] Services running:"
echo "  - LibreDive Daemon:   http://localhost:${LIBREDIVE_PORT}/health"
echo "  - Web Sandbox UI:     http://localhost:${SANDBOX_PORT}"
echo "  - noVNC Desktop:      http://localhost:${NOVNC_PORT}/vnc.html"

wait "$DAEMON_PID"
