# Contributing to LibreDive

Thank you for helping build the free, open-source, multi-provider alternative to OpenAI Skydive.

LibreDive is structured as a TypeScript monorepo (`Node.js >= 22`, `npm >= 10`) with **9 workspaces** (`7` packages + `2` apps) and strict safety, privacy, and visual-fidelity invariants. Please read this guide before opening a pull request.

---

## 1. Local Development Setup

```bash
git clone https://github.com/libredive/libredive.git
cd libredive

# Install dependencies (approves esbuild & electron postinstall if needed)
npm install

# Inspect your environment (Node, ffmpeg, xdotool, Xvfb, AT-SPI2, local AI ports)
npm run doctor

# Run full typecheck + unit/integration test suite + production builds
npm run check
```

> **npm 12+ `allowScripts` Note:** If Electron's binary is missing after a fresh `npm install`, run `node node_modules/electron/install.js`.

### Common Dev Commands

| Command | Purpose |
| :--- | :--- |
| `npm run dev` | Start wired `@libredive/core` daemon (`:43120`) + `@libredive/web-sandbox` (`:5173`) |
| `npm run dev:daemon` | Start the core daemon standalone (`packages/core/src/cli.ts`) |
| `npm run dev:sandbox` | Start the interactive browser sandbox + Frame-Fidelity Studio (`:5173`) |
| `node scripts/libredive.mjs desktop` | Build `@libredive/core` + `@libredive/desktop` and launch the 3-window Electron shell |
| `npm run typecheck` | Run TypeScript typechecking across all 9 workspaces |
| `npm test` | Run the full Vitest suite across the monorepo |
| `npm run build` | Build production bundles for all workspaces |
| `./scripts/setup-lfm3.sh` | Download/cache `llama.cpp b13368` + `LFM3-Omni-2B-Q4_K_M` (~1.33 GiB) outside git and launch `:9931` |
| `npx tsx scripts/benchmark-lfm3.mjs` | Run live end-to-end wire-protocol & latency benchmarks against local `LFM3-Omni-2B` |

---

## 2. Monorepo Workspace Map

| Workspace | Directory | Responsibilities |
| :--- | :--- | :--- |
| `@libredive/shared` | `packages/shared` | Isomorphic Zod schemas, `ComputerAction`, `ProviderKind`, `SKYDIVE_SVG`, `SKYDIVE_MORPH_SHAPES`, constants (zero Node imports!) |
| `@libredive/providers` | `packages/providers` | 29-provider catalog, 5 router presets, 3-role router, discovery, grounding cascade, wire adapters (browser/Vite-safe!) |
| `@libredive/driver` | `packages/driver` | Native OS drivers (`macos`, `windows`, `linux`, `simulated`), `#0A0B0E` pixel blackout, perceptual diff, SoM, takeover & kill-switch |
| `@libredive/core` | `packages/core` | Wired daemon (`:43120`), `SafetyGate`, `Orchestrator`, `VisionBuffer`, `VoicePipeline`, `ActionTimeline`, `RoutineEngine`, `MemoryStore` |
| `@libredive/overlay-ui` | `packages/overlay-ui` | Pixel-exact Liquid Glass Pill/Orb, 96-point CSS morphs, click-through Guide overlay, `SafetyConfirmPopover`, Settings panel |
| `@libredive/audio` | `packages/audio` | Browser/Electron-safe 16 kHz mic capture (`AudioWorklet` + VAD), 24 kHz PCM16 player (`<5 ms` barge-in), 7 procedural SFX, WebGPU LFM3 probe |
| `@libredive/mcp-tools` | `packages/mcp-tools` | Real MCP client (stdio + Streamable HTTP/SSE), workspace-jailed filesystem, SSRF-safe HTTP fetch, risk-classified shell, unified `ToolRouter` |
| `@libredive/desktop` | `apps/desktop` | 3-Window Electron shell (`OverlayWindow`, `PillWindow`, `ConfirmWindow`), global shortcuts, tray menu, daemon bridge |
| `@libredive/web-sandbox` | `apps/web-sandbox` | Zero-install simulated desktop (Photo Studio, Mail, Terminal, Spreadsheet, Vault) + 12-scene Frame-Fidelity Studio (`?scene=...&clean=1`) |

---

## 3. Non-Negotiable Architecture & Safety Invariants

Before modifying code, verify that your change preserves every invariant below (see [`NOTES.md`](./NOTES.md) and [`docs/SECURITY_AND_PRIVACY.md`](./docs/SECURITY_AND_PRIVACY.md) for deeper context):

1. **Isomorphic Boundary:**
   - `packages/shared` and `packages/providers` MUST stay free of top-level `node:*` or `ws` imports so Vite can bundle `apps/web-sandbox` cleanly. Use `globalThis.WebSocket` in browsers and dynamic `import(/* @vite-ignore */ 'ws')` only in Node.
2. **Never Leak API Keys:**
   - Runtime and environment API keys stay strictly in daemon memory. `/api/providers`, `/api/state`, `/api/settings`, `/api/audit`, and all WebSocket broadcasts (`settings_updated`, `state_snapshot`) MUST strip plaintext `apiKey` fields.
3. **Deterministic Pre-Execution Safety:**
   - Never move security checks into LLM system prompts. All destructive shell commands, permanent deletes, financial/payment actions, external sends/publishes, and user Never List patterns MUST be intercepted deterministically in `packages/core/src/safety-gate.ts` and `packages/mcp-tools/src/local-tools.ts`.
4. **Guide Mode Hard Lock:**
   - When `controlMode === 'guide'`, every OS-mutating `ComputerAction` (`click`, `type`, `drag`, `key`, `focus_app`, `open_url`, etc.) MUST be rejected before reaching `DesktopDriver`.
5. **Three-Window Electron Overlay & Takeover Safety:**
   - Never collapse `OverlayWindow`, `PillWindow`, and `ConfirmWindow` into one fullscreen interactive window (Linux X11/XWayland does not support `setIgnoreMouseEvents(true, { forward: true })`).
   - Stamp all synthetic OS input with `AGENT_EVENT_MAGIC = 0x534B5944` (`macOS`/`Windows`) or track expected cursor trajectories (`Linux`), and always sync `ConfirmWindow`/`PillWindow` bounds to `POST /api/whitelist-rects`.
6. **LFM3-Omni-2B Audio Sample Rates:**
   - `llama.cpp /v1/realtime` requires **16 kHz mono PCM16** input (`input_audio_buffer.append`) and outputs **24 kHz mono PCM16** (`response.output_audio.delta`). Never send 24 kHz audio to `llama-server`, and never call `.trim()` on per-delta streamed text chunks.
7. **Pixel-Exact Visual Parity:**
   - Keep the HUD anchored at **top-center** (`12px` macOS / `16px` Win+Linux), preserve dark `#111820` mic glyph on the light idle pill, keep `showPerimeterAura: false` by default, and keep `0` browser console/network errors across all 12 Frame-Fidelity Studio scenes.

---

## 4. Linux X11 Headless Testing (`Xvfb`)

When running real desktop or Electron tests on Linux without a physical monitor:

- Use `DISPLAY=:100` (or `:101`) with **`-noreset`** so the X server does not reset and snap the cursor back when short-lived `xdotool` commands exit:
  ```bash
  Xvfb :100 -screen 0 1280x800x24 +extension COMPOSITE +extension RANDR -ac -noreset &
  ```
- Never pass `--sync` to `xdotool mousemove` on Xvfb (it can hang when the pointer is already at the target coordinates).
- On CPU-only VMs without hardware GPU acceleration, launch Electron with:
  ```bash
  npx electron apps/desktop --no-sandbox --ozone-platform=x11 --enable-transparent-visuals --use-gl=angle --use-angle=swiftshader --enable-unsafe-swiftshader
  ```

---

## 5. Pull Request Checklist

- [ ] `npm run check` passes cleanly (`typecheck`, `vitest run`, and full production `build`).
- [ ] New provider adapters include wire-format unit tests and never hardcode secrets.
- [ ] UI changes verify zero regressions in `apps/web-sandbox` (`?scene=...&clean=1`) with `0` console errors.
- [ ] Security or driver changes include adversarial test coverage (bypass vectors, key redaction, or takeover isolation).
- [ ] Documentation in `docs/` is updated if CLI flags, presets, hotkeys, or security rules changed.
- [ ] Large binary weights (`*.gguf`, `*.onnx`) are NEVER committed to git (store caches in `~/.cache/libredive-lfm3/`).

---

## 6. License

By contributing to LibreDive, you agree that your contributions will be licensed under the [MIT License](./LICENSE).
