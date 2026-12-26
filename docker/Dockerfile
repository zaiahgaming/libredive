# ==============================================================================
# LibreDive — Sandboxed Linux Desktop + Daemon + Web Sandbox + noVNC Image
# ==============================================================================
# Provides a zero-host-risk isolated Ubuntu 24.04 X11 desktop (`Xvfb :100` +
# `openbox` + `x11vnc` + `noVNC :6080`) with `ffmpeg`, `xdotool`, AT-SPI2,
# Node.js 22, the wired `@libredive/core` daemon (`:43120`), and the
# `@libredive/web-sandbox` preview UI (`:4173`).
# ==============================================================================

FROM ubuntu:24.04

ENV DEBIAN_FRONTEND=noninteractive \
    DISPLAY=:100 \
    SCREEN_GEOMETRY=1280x800x24 \
    LIBREDIVE_HOST=0.0.0.0 \
    LIBREDIVE_PORT=43120 \
    LIBREDIVE_DRIVER=linux \
    LIBREDIVE_PRESET=free-local-lfm3-omni \
    NOVNC_PORT=6080 \
    VNC_PORT=5900 \
    SANDBOX_PORT=4173 \
    NO_AT_BRIDGE=0

# 1. Install system runtime, Xvfb, openbox, x11vnc, noVNC, ffmpeg, xdotool, AT-SPI2, and Node.js 22
RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates \
    curl \
    gnupg \
    git \
    jq \
    xvfb \
    openbox \
    x11vnc \
    novnc \
    websockify \
    x11-utils \
    xdotool \
    ffmpeg \
    dbus-x11 \
    python3 \
    python3-gi \
    gir1.2-atspi-2.0 \
    at-spi2-core \
    fonts-dejavu-core \
    fonts-liberation \
    && mkdir -p /etc/apt/keyrings \
    && curl -fsSL https://deb.nodesource.com/gpgkey/nodesource-repo.gpg.key \
       | gpg --dearmor -o /etc/apt/keyrings/nodesource.gpg \
    && echo "deb [signed-by=/etc/apt/keyrings/nodesource.gpg] https://deb.nodesource.com/node_22.x nodistro main" \
       > /etc/apt/sources.list.d/nodesource.list \
    && apt-get update \
    && apt-get install -y --no-install-recommends nodejs \
    && rm -rf /var/lib/apt/lists/*

# 2. Create non-root runtime user
RUN useradd -m -s /bin/bash libredive \
    && mkdir -p /app /data \
    && chown -R libredive:libredive /app /data

WORKDIR /app

# 3. Copy package manifests first for clean Docker layer caching
COPY --chown=libredive:libredive package.json package-lock.json tsconfig.base.json tsconfig.json ./
COPY --chown=libredive:libredive packages/shared/package.json packages/shared/package.json
COPY --chown=libredive:libredive packages/providers/package.json packages/providers/package.json
COPY --chown=libredive:libredive packages/driver/package.json packages/driver/package.json
COPY --chown=libredive:libredive packages/core/package.json packages/core/package.json
COPY --chown=libredive:libredive packages/overlay-ui/package.json packages/overlay-ui/package.json
COPY --chown=libredive:libredive packages/audio/package.json packages/audio/package.json
COPY --chown=libredive:libredive packages/mcp-tools/package.json packages/mcp-tools/package.json
COPY --chown=libredive:libredive packages/cli/package.json packages/cli/package.json
COPY --chown=libredive:libredive packages/benchmark/package.json packages/benchmark/package.json
COPY --chown=libredive:libredive packages/browser-bridge/package.json packages/browser-bridge/package.json
COPY --chown=libredive:libredive apps/desktop/package.json apps/desktop/package.json
COPY --chown=libredive:libredive apps/web-sandbox/package.json apps/web-sandbox/package.json
COPY --chown=libredive:libredive apps/chrome-extension/package.json apps/chrome-extension/package.json

USER libredive

# Skip Electron binary download inside headless desktop-daemon container (saves ~120 MB)
ENV ELECTRON_SKIP_BINARY_DOWNLOAD=1

RUN npm ci --no-audit --no-fund

# 4. Copy full monorepo source & build production artifacts
COPY --chown=libredive:libredive packages ./packages
COPY --chown=libredive:libredive apps ./apps
COPY --chown=libredive:libredive scripts ./scripts
COPY --chown=libredive:libredive docker/entrypoint.sh /usr/local/bin/libredive-entrypoint.sh

RUN npm run build

USER root
RUN chmod +x /usr/local/bin/libredive-entrypoint.sh
USER libredive

# Exposed ports:
#   43120 — LibreDive wired HTTP/WS daemon
#   4173  — @libredive/web-sandbox UI
#   6080  — noVNC browser desktop viewer
#   5900  — x11vnc raw VNC server
EXPOSE 43120 4173 6080 5900

HEALTHCHECK --interval=15s --timeout=5s --start-period=15s --retries=3 \
    CMD curl -sf http://127.0.0.1:43120/health >/dev/null || exit 1

ENTRYPOINT ["/usr/local/bin/libredive-entrypoint.sh"]
