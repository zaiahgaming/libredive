# LibreDive Providers Guide (29 Built-In Providers & 3-Role Routing)

LibreDive decouples **Voice/Omni I/O**, **Reasoning & Planning**, and **Spatial GUI Grounding** into three composable roles. You can run 100% offline with a single 2B omni model (`LFM3-Omni-2B`) or dual-model local cascade (`LFM3-Omni-2B` + `LFM3-VL-2B`), mix free cloud tiers (Gemini Live + Groq + OpenRouter `:free`), or pair frontier BYOK models (GPT-Live 1.2 + Claude Sonnet 5.6 Computer Use) — all without vendor lock-in.

---

## 1. Three-Role Composable Routing

```text
User Voice / Screen ──► [Role A: Voice / Omni Realtime]  (16 kHz / 24 kHz live audio, VAD, Echo Gate, barge-in)
                                │
                                ▼
                        [Role B: Multimodal Planner]     (Vision + AX Tree + Tools -> ActionBatch)
                                │
                                ▼
                        [Role C: 4-Tier GUI Grounder]    (Tier 0A/0B A11y+MV3 -> Tier 1A/1B SoM+CV -> Tier 2 CUA -> Tier 3 Visual)
```

| Role | Responsibility | Examples |
| :--- | :--- | :--- |
| **Role A — Voice / Omni** | Full-duplex voice streaming OR modular cascade (`Silero VAD -> STT -> TTS`) | `LFM3-Omni-2B` (`llama.cpp /v1/realtime`), `gemini-live-1`, `gpt-live-1.2`, `grok-voice-3.0`, or `Silero VAD + Moonshine v2 + Kokoro-82M` |
| **Role B — Planner** | Interprets screen + Accessibility Tree + user intent and emits batched `ComputerAction`s or MCP tool calls | `LFM3-Omni-2B`, `qwen3-vl:8b`, `gemini-helium`, `claude-sonnet-5-6`, `gpt-6.1-terra`, `google/gemma-4-31b-it:free` |
| **Role C — Grounder** | Resolves semantic targets into pixel-exact logical coordinates | **Tier 0A/0B:** OS Accessibility Tree + Chrome MV3 DOM (`0.88 ms`) → **Tier 1A/1B:** Set-of-Mark + Classical CV (`p50 4.80 ms`) → **Tier 2:** Native CUA (`computer_toolset_20260801` / Gemini `0..1000`) → **Tier 3:** Visual Grounder (`LFM3-VL-2B-QAD-Q4_0` w/ 2-stage `768×768` ROI zoom / `UI-TARS-1.5-7B`) |

---

## 2. Zero-Leak Auto-Discovery (`discoverAllProviders()`) & Auto-Apply

Instead of manually editing JSON configs, LibreDive provides a unified zero-leak discovery engine (`discoverAllProviders()` in `@libredive/providers`, exposed via authenticated `GET /api/providers/discover`, `POST /api/providers/auto-apply`, `libredive providers discover`, and `libredive init --auto`):

1. **Parallel Local Runtime Scan (`< 350 ms` timeout; measured `11–14 ms` live):**
   - Probes all 9 local targets in parallel: `llama-cpp-local` (`:9931` `LFM3-Omni-2B`), `llama-cpp-vl` (`:9932` `LFM3-VL-2B`), `llama-cpp-legacy` (`:8080`), `ollama-local` (`:11434`), `lm-studio-local` (`:1234`), `mlx-local` (`:8000`), `vllm-local` (`:8000`), `sglang-local` (`:30000`), `localai-local` (`:8080`), `jan-local` (`:1337`), plus `webgpu-browser` (`navigator.gpu`).
   - When both `:9931` (`LFM3-Omni-2B`) and `:9932` (`LFM3-VL-2B`) respond, LibreDive automatically recommends the **`LFM3-Omni + LFM3-VL Local Cascade ($0/mo)`** preset!
2. **Zero-Leak Cloud Environment Scan (20 Cloud Env Vars):**
   - Checks presence of configured cloud API keys (`GEMINI_API_KEY`, `GROQ_API_KEY`, `OPENROUTER_API_KEY`, `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `XAI_API_KEY`, etc.) and returns boolean **`configured: true | false`** ONLY — **zero secret bytes** ever appear in discovery JSON, CLI output, or written `0600` config files.
3. **Automatic Preset & Multi-Tier `routingChain` Synthesis:**
   - Computes `recommendedPreset` + an ordered `routingChain` (Local Omni/VL → Local Ollama/LM Studio → Free Cloud Turbo → OpenRouter `:free` → BYOK Frontier) that can be applied live in one call (`POST /api/providers/auto-apply` or `libredive init --auto`).

---

## 3. Five Built-In Router Presets

Pass `--preset=<id>` to the daemon CLI, run `libredive init --auto`, or switch live via `libredive providers preset <id>` / Settings → **Models & Providers**:

| Preset ID | Cost | Role A (Voice) | Role B (Planner) | Role C (Grounding) |
| :--- | :---: | :--- | :--- | :--- |
| `free-local-lfm3-omni` *(default)* | **`$0` Local** | `llama-cpp-local` (`LFM3-Omni-2B` WS `:9931`) | Shared `LFM3-Omni-2B` (fallbacks: `ollama-local`, `webgpu-browser`) | A11y → SoM+CV → `LFM3-VL-2B` (`:9932`) |
| `free-local-modular` | **`$0` Local** | `Silero VAD` + `Moonshine v2` + `Kokoro-82M` | `ollama-local` (`qwen3-vl:8b`, fallback `gemma4:e4b`) | A11y → SoM+CV → `UI-TARS-1.5-7B` |
| `free-cloud-turbo` | **`$0` Free Tier** | `gemini` (`gemini-live-1`) / Groq Whisper | `gemini` (`gemini-helium` CUA, fallbacks: `gemini-3.8-flash`, Groq `qwen/qwen3.8-27b`) | Native CUA → A11y → SoM+CV |
| `openrouter-free` | **`$0` Free Tier** | Local `Moonshine v2` + `Kokoro-82M` | `openrouter` (`google/gemma-4-31b-it:free` → `nemotron-3.5-super-vl:free` → `openrouter/free`) | A11y → SoM+CV |
| `byok-frontier-hybrid` | **BYOK Paid** | `openai` (`gpt-live-1.2`) | `anthropic` (`claude-sonnet-5-6` CUA, fallbacks: `gpt-6.1-terra`, `gemini-4-neon`, `grok-4.7`) | Native CUA → A11y → SoM+CV → `UI-TARS-1.5-7B` |

---

## 4. Local & In-Browser Providers (9 Built-Ins — 100% Free & Offline)

Probe all 9 local ports anytime with `libredive providers test --all-local` or `libredive doctor`.

| # | Provider ID | Default Base URL | Optional Env Key | Setup & Notes |
| :---: | :--- | :--- | :--- | :--- |
| 1 | `llama-cpp-local` | `http://127.0.0.1:9931/v1` (WS `ws://127.0.0.1:9931/v1/realtime`, VL `:9932`, legacy `:8080`) | `LLAMA_CPP_API_KEY` | **Flagship local omni engine.** Run `./scripts/setup-lfm3.sh --with-vl`. Requires `llama.cpp >= v0.8.0 (b11960+)` with `--reasoning off --temp 0`. Input audio is **16 kHz PCM16**, output is **24 kHz PCM16**. See [`LFM3_OMNI_GUIDE.md`](./LFM3_OMNI_GUIDE.md). |
| 2 | `ollama-local` | `http://127.0.0.1:11434/v1` | `OLLAMA_API_KEY` | Install [Ollama](https://ollama.com) and run `ollama pull qwen3-vl:8b` or `ollama pull gemma4:e4b`. Auto-discovers exact capabilities via `GET /api/tags` + `POST /api/show`. Images are always sent as base64 data URIs and requests are serialized (`maxConcurrency: 1`). |
| 3 | `lm-studio-local` | `http://127.0.0.1:1234/v1` | `LM_STUDIO_API_KEY` | Enable **Local Server** in LM Studio (port `1234`). Supports `LiquidAI/LFM3-VL-2B-GGUF`, `Qwen3-VL`, and OpenAI/Anthropic wire formats. Text-out only for LFM3-Omni (pair with local TTS). |
| 4 | `mlx-local` | `http://127.0.0.1:8000/v1` (alt `:8080`) | *(none)* | Apple Silicon Metal acceleration via `mlx-openai-server` or `mlx-vlm >= 0.8.0` (`LiquidAI/LFM3-Omni-2B-MLX`). Pair with `mlx_audio.server` for Kokoro/Whisper on Metal. |
| 5 | `vllm-local` | `http://127.0.0.1:8000/v1` | `VLLM_API_KEY` | High-throughput GPU serving: `vllm serve Qwen/Qwen3-VL-8B-Instruct --enable-auto-tool-choice` or `ByteDance-Seed/UI-TARS-1.5-7B` for Role C visual grounding. |
| 6 | `sglang-local` | `http://127.0.0.1:30000/v1` | `SGLANG_API_KEY` | Officially supported by Liquid AI: `python -m sglang.launch_server --model-path LiquidAI/LFM3-Omni-2B --port 30000`. Supports grammar-constrained JSON; text-out only. |
| 7 | `localai-local` | `http://127.0.0.1:8080/v1` (WS `ws://127.0.0.1:8080/v1/realtime`) | `LOCALAI_API_KEY` | LocalAI 5.0 supports OpenAI Chat, Anthropic Messages, and `/v1/realtime` WebSockets across 79 backends. |
| 8 | `jan-local` | `http://127.0.0.1:1337/v1` | `JAN_API_KEY` | Enable **Local API Server** in Jan Desktop (default port `1337`). |
| 9 | `webgpu-browser` | In-process (`WebWorker` + WebGPU) | *(none)* | Zero-install browser fallback (`navigator.gpu` probe + `onnxruntime-web/webgpu` with `Lfm3OmniForConditionalGeneration`, plus Silero VAD + Web Speech / `kokoro-js`). |

---

## 5. Free-Tier Cloud Providers (6 Built-Ins — Zero Credit Card / Generous Free Tiers)

Export the corresponding environment variable before starting the daemon, or paste the key in Settings → **Models & Providers** (stored in daemon memory only and redacted from all API/WS/error payloads):

| # | Provider ID | Base URL | Env Variable | Recommended Models & Notes |
| :---: | :--- | :--- | :--- | :--- |
| 10 | `gemini` | `https://generativelanguage.googleapis.com/v1beta` | `GEMINI_API_KEY` | **Strongest free cloud tier.** Native Realtime WS (`gemini-live-1`, `gemini-live-duplex-1` 1 FPS video), native `computer_use` (`0..1000` normalized grid) on `gemini-helium`, `gemini-3.8-flash`, `gemini-4-neon`, `gemini-4-carbon`. LibreDive automatically handles Gemini Live's 120s inactivity timeout by closing cleanly at 90s idle. |
| 11 | `groq` | `https://api.groq.com/openai/v1` | `GROQ_API_KEY` | Ultra-fast LPU free tier. Use exact IDs: `qwen/qwen3.8-27b` (**450 tok/s** Vision+Tools), `openai/gpt-oss-20b` (**1,000 tok/s**), `openai/gpt-oss-120b` (**500 tok/s**), and `whisper-large-v3-turbo` (~150 ms STT). |
| 12 | `openrouter` | `https://openrouter.ai/api/v1` | `OPENROUTER_API_KEY` | Zero-cost `:free` vision models auto-discovered via `GET /api/v1/models`: `google/gemma-4-31b-it:free`, `nvidia/nemotron-3.5-super-vl:free`, `google/gemma-4-26b-a4b-it:free`, `openrouter/free` auto-router. |
| 13 | `mistral` | `https://api.mistral.ai/v1` | `MISTRAL_API_KEY` | Free Experiment Tier. Vision: `mistral-large-4-0`, `ministral-14b-2512`, `ministral-8b-2512`; Audio: `voxtral-small`. |
| 14 | `nvidia-nim` | `https://integrate.api.nvidia.com/v1` | `NVIDIA_API_KEY` | Free developer tier (`40 RPM` with `nvapi-` key). Nemotron 3.5 Super VL, Qwen3-VL, Llama 4 Vision. |
| 15 | `huggingface` | `https://router.huggingface.co/v1` | `HF_TOKEN` | Unified Hugging Face Inference Router (replaces retired `api-inference.huggingface.co`). Append `:fastest`, `:cheapest`, or `:<provider>` to any Hub model ID. |

---

## 6. Frontier BYOK, Enterprise & Custom Providers (14 Built-Ins)

| # | Provider ID | Base URL | Env Variable | Verified Models & Wire Notes |
| :---: | :--- | :--- | :--- | :--- |
| 16 | `anthropic` | `https://api.anthropic.com/v1` | `ANTHROPIC_API_KEY` | Gold-standard native Computer Use (`computer_toolset_20260801` — **no beta header needed** on Claude 5.x; 17 built-in member tools, up to 2,576 px long edge). Models: `claude-sonnet-5-6` (best speed/accuracy), `claude-opus-5-6`, `claude-haiku-5-5`. |
| 17 | `openai` | `https://api.openai.com/v1` (WS `wss://api.openai.com/v1/live/sessions`) | `OPENAI_API_KEY` | Full-duplex voice + live video via `gpt-live-1.2` (24 kHz PCM16) and Responses CUA via `gpt-6.1-terra`, `gpt-6.2-sol`, `gpt-6.3-astra`, `gpt-6-luna`. |
| 18 | `xai-grok` | `https://api.x.ai/v1` (WS `wss://api.grok.com/v1/realtime`) | `XAI_API_KEY` | `grok-voice-3.0` (`grok-voice-latest` — binary/JSON WS + `force_message` verbatim safety alerts) and `grok-4.7` (500K ctx Vision + Reasoning). |
| 19 | `deepseek` | `https://api.deepseek.com/v1` | `DEEPSEEK_API_KEY` | Low-cost BYOK: `deepseek-v4-pro`, `deepseek-flash` (`DeepSeek-V4.1-Flash-1214`, 1M ctx). *(Replaces retired `deepseek-chat`/`deepseek-reasoner`.)* |
| 20 | `together` | `https://api.together.xyz/v1` | `TOGETHER_API_KEY` | Serverless open VLMs (`Qwen3-VL`, `DeepSeek V4 Pro`, `Llama 4 Vision`) + Whisper STT. |
| 21 | `fireworks` | `https://api.fireworks.ai/inference/v1` | `FIREWORKS_API_KEY` | Fast FP8 serverless inference (`accounts/fireworks/models/deepseek-v4p1-flash-1214`, `Qwen3.6 Plus`). |
| 22 | `cerebras` | `https://api.cerebras.ai/v1` | `CEREBRAS_API_KEY` | Wafer-Scale Engine (`gpt-oss-120b`, ~2,000+ tok/s) — ideal for ultra-fast Role B A11y-tree planning. |
| 23 | `sambanova` | `https://api.sambanova.ai/v1` | `SAMBANOVA_API_KEY` | RDU-accelerated `gpt-oss-120b`, Llama 4, and Qwen models (free dev tier + low-cost BYOK). |
| 24 | `cohere` | `https://api.cohere.com/v2` | `CO_API_KEY` | Free Trial Key (`20 RPM`, 1K calls/mo). `command-a-vision-07-2025` (128K ctx Vision) + `cohere-transcribe-2.0`. |
| 25 | `liquid-cloud` | `https://api.liquid.ai/openai/v1` | `LIQUID_API_KEY` | Liquid AI hosted OpenAI-compatible API (`lfm3-omni-2b`, `lfm3-vl-2b`, `lfm3-audio-2b`, `lfm3-1.7b`). |
| 26 | `azure-openai` | `https://{resource}.openai.azure.com/openai/v1` | `AZURE_OPENAI_API_KEY` | Enterprise Azure OpenAI / Microsoft Foundry REST + `openai/v1/realtime` WS (`api-key` or Entra ID Bearer). |
| 27 | `aws-bedrock` | `https://bedrock-mantle.us-east-1.api.aws/v1` | `AWS_BEARER_TOKEN_BEDROCK` | Enterprise Bedrock OpenAI-compatible Mantle endpoint (and native Converse API for Claude `computer_toolset_20260801`). |
| 28 | `google-vertex` | `https://us-central1-aiplatform.googleapis.com/v1` | `GOOGLE_VERTEX_ACCESS_TOKEN` | Enterprise Google Cloud Vertex AI (Gemini Live, Gemini Computer Use, Claude on Vertex via OAuth2 ADC Bearer). |
| 29 | `custom-openai` | `http://127.0.0.1:8000/v1` *(user-editable)* | `CUSTOM_OPENAI_API_KEY` | Drop-in adapter for any LiteLLM Proxy (`:4000/v1`), Tailscale GPU box, corporate gateway, or custom OpenAI-compatible endpoint. |

---

## 7. Coordinate-Space Normalization (Handled Automatically)

Every provider reports GUI coordinates differently; `@libredive/providers` normalizes and bounds-clamps them transparently into logical display pixels (`mapToLogicalScreen`):

| Provider Family | Wire Coordinate Space | LibreDive Translation |
| :--- | :--- | :--- |
| **Anthropic `computer_toolset_20260801`, OpenAI CUA, UI-TARS** | Screenshot pixel space | `logicalX = round(x * (screenW / screenshotW))` (immune to Retina/HiDPI scaling) |
| **Google Gemini `computer_use`, Qwen3-VL, `LFM3-VL-2B`** | Normalized `0..1000` grid | `logicalX = round((x / 1000) * screenW)` (coerces scalar, array, and quoted numeric strings) |
| **LFM3-Omni-2B, Gemma 4, Any Generic VLM/LLM** | Element ID (`id=2`) via Role C A11y/SoM | Direct center lookup from live OS Accessibility Tree / Chrome MV3 DOM bounding box — **100% immune to resolution drift** |

---

## 8. Circuit-Breaker Failover, RFC 7231 `Retry-After` & Zero-Leak Error Redaction

- **RFC 7231 `Retry-After` Circuit Breaker (`parseRetryAfterMs()`):** When any provider returns HTTP `429` or `503`, `UnifiedProviderRouter` parses **both** integer-second headers (`Retry-After: 45`) **and** RFC 7231 HTTP-date headers (`Retry-After: Sat, 26 Dec 2026 09:01:30 GMT`), opens that provider's circuit breaker for the exact cooldown window, and immediately fails over to the next candidate in the active preset's `fallbacks[]` chain.
- **Zero-Leak Error Redaction (`redactSecrets()`):** Every adapter and router error message is scrubbed via `redactSecrets()` before being logged, emitted over WebSocket, or passed to `onFailover` — ensuring Bearer headers, query `?key=` tokens, `sk-*`, `AIza*`, `gsk_*`, `nvapi-*`, `hf_*`, and `AKIA*` secrets never leak even when an upstream provider echoes back an invalid request URL or auth header.
- **29-Provider Live Wire Contract Matrix (`78 / 78` `@libredive/providers` tests):** Every single built-in `ProviderKind` is verified end-to-end over real HTTP + WebGPU (`packages/providers/src/__tests__/provider-matrix-29.test.ts`), including strict Anthropic role-alternation message coalescing, NDJSON streaming (`readNdjsonLines`), and AWS SigV4 header preservation with full `redactSecrets()` scrubbing.
- **UTF-8 Multi-Byte SSE Safety:** Streaming parsers preserve split UTF-8 multi-byte sequences across chunk boundaries cleanly without mojibake.
- **Zero-Key Demo Fallback:** If no local inference server is running and no cloud API key is configured, the daemon falls back to `DemoMockAdapter` so you can immediately test the full Liquid Glass HUD, Guide overlays, SafetyGate, and Blackout Zones. Pass `--no-demo-fallback` to disable it in production.
