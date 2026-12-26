# Live `LiquidAI/LFM3-Omni-2B` Verification & Wire-Protocol Audit Report

> **Verification Date:** December 26, 2026  
> **Runtime Tested:** Official `ggml-org/llama.cpp` **`v1.2.0-dev` (`b13368`, commit `7b923e60a`)** Linux x64 CPU (`libggml-cpu-zen4.so` — AVX-512F/DQ/BW/VL/VNNI/BF16/VBMI2)  
> **Model Tested:** Real `LiquidAI/LFM3-Omni-2B-GGUF` (`LFM3-Omni-2B-Q4_K_M.gguf` 1.05 GiB + `mmproj-LFM3-Omni-2B-Q4_K_M.gguf` 278 MiB = **1.33 GiB total**, cached outside git at `/home/antigravity/.cache/libredive-lfm3/`)  
> **Host Hardware:** `Intel Xeon Platinum 8581C @ 2.10 GHz` (4 vCPUs, CPU-only, 14 GiB free RAM, no GPU)  
> **Adapters Exercised Live (Zero Mocks):** `@libredive/providers` — `ProviderDiscoveryService`, `LlamaCppAdapter`, `Lfm3OmniRealtimeAdapter`  
> **Reproducible Artifacts:**
> - Turnkey installer/launcher: `scripts/setup-lfm3.sh` (tested cold boot from cache in **4s**, `--status`, `--stop`)
> - Live benchmark runner: `scripts/benchmark-lfm3.mjs` (`npx tsx scripts/benchmark-lfm3.mjs`)
> - Raw structured results & transcripts: `qa/lfm3/benchmark-results.json`, `qa/lfm3/benchmark-run.log`, `qa/lfm3/raw-realtime-transcript.json`, `qa/lfm3/raw-realtime-tool-cancel.json`, `qa/lfm3/llama-server.log`

---

## 1. Executive Summary

**Real `LiquidAI/LFM3-Omni-2B` runs cleanly, fast, and 100% locally even on a 4-core CPU-only Linux VM** with only **2.18 GiB peak RSS** (`2,285,396 KiB`) and a **4–5 second cold load time** from local cache:

- **Auto-Discovery:** `ProviderDiscoveryService.discoverLocal({ timeoutMs: 350 })` discovered live `llama-server` on `:9931` in **13–14 ms** (25× faster than the 350 ms budget) and inferred full omni capabilities (`vision`, `audioIn`, `audioOut`, `videoStream`, `realtimeWS`, `toolCalling`).
- **Live Vision + Tool Calling + Speech-In:**
  - Text decode speed on 4 AVX-512 cores: **20.6 – 21.3 tok/s** (`~47 ms/tok`), prompt prefill **74.4 – 101.7 tok/s** (`cache_prompt: true` confirmed `99` cached tokens on warm turn).
  - Multimodal HTTP (`800×500 PNG screenshot + 16 kHz spoken WAV + AX tree + tools`): **HTTP 200 OK** in **1,487 ms warm** (6,799 ms cold) with native `finish_reason: "tool_calls"` calling `desktop_click`.
  - Vision OCR accuracy: Accurately read `"Save Document — quarterly-report.md"` and located `"the blue button at the bottom right of the dialog"` directly from pixels.
- **Live `/v1/realtime` Omni Speech-to-Speech (Audio-In -> Interleaved Text + 24 kHz LiquidCodec Speech-Out):**
  - Connected in **3 ms**, understood a real 16 kHz mono PCM16 spoken English utterance (`"Click the Save button on the screen."`) with zero external ASR, and streamed **interleaved text + 24,000 Hz mono PCM16 speech** (`120` chunks, `9.52 s` audio, RMS `0.0347`) with **1,581 ms TTFT / 1,878 ms TTFA** after audio commit (and **323–556 ms TTFT / 665–923 ms TTFA** on text turns / server-side `response.created`).
- **Standalone TTS (`POST /tts` & `POST /v1/audio/speech`):** Both return **HTTP 200 OK** with **24,000 Hz 16-bit mono RIFF WAVE** at **~1.01× real-time on CPU** (`1,905 ms` to synthesize `1.92 s` of speech via `LlamaCppAdapter.synthesizeSpeech()`).
- **Critical Value of Live Testing:** Running the real adapters against live `llama-server b13368` uncovered **6 concrete wire-protocol bugs** (3 **P0**, 3 **P1**) in `@libredive/providers` that unit tests with mocks could not detect. All 6 have exact root causes, live reproductions, and drop-in fixes for `@providers-builder` in Section 4.

---

## 2. Live Measured Performance Benchmarks (4-Core Xeon 8581C AVX-512, CPU-Only)

| Test Case | Endpoint / Adapter | Cold Latency | Warm (`cache_prompt`) Latency | Throughput / Output Quality | Status |
| :--- | :--- | :---: | :---: | :--- | :---: |
| **Server Boot (from cache)** | `llama-server` (`b13368`) | `4.0–5.3 s` | `4.0 s` | Peak RSS **2.18 GiB** (`n_ctx=8192`, `n_slots=4`, `t=4`) | **PASS** |
| **Test 1: Auto-Discovery** | `ProviderDiscoveryService.discoverLocal()` | `14 ms` | `13 ms` | Discovered `LiquidAI/LFM3-Omni-2B-GGUF:Q4_K_M` (`< 350 ms`) | **PASS** |
| **Test 2A: Vision + AX + Tool Call** | `LlamaCppAdapter.streamTurn()` | `8,946 ms` total | **`1,510 ms`** total | Native `desktop_click` tool call + translated `ComputerAction` | **PASS** *(see note #6)* |
| **Test 2B: Vision OCR (800×500 PNG)** | `LlamaCppAdapter.streamTurn()` | `4,913 ms` TTFT / `7,035 ms` total | **`93 ms` TTFT** / **`2,195 ms`** total | Accurately read title & blue Save button *(spaces stripped by P0-1!)* | **P0-1 FOUND** |
| **Test 2C: Text Prefill + Decode** | `POST /v1/chat/completions` (`cache_prompt: true`) | `101.66 tok/s` prefill / **`20.55 tok/s`** decode | `74.43 tok/s` prefill (`99` cached) / **`21.25 tok/s`** decode | Deterministic greedy output (`temp=0`, `--reasoning off`) | **PASS** |
| **Test 2D: Standalone TTS** | `LlamaCppAdapter.synthesizeSpeech()` -> `POST /tts` | `2,075 ms` (`1.76 s` WAV) | **`1,905 ms`** (`1.92 s` WAV) | **24,000 Hz mono PCM16**, RMS `0.067–0.074` (~1.0× RT on CPU) | **PASS** |
| **Test 3A: Realtime Speech-to-Speech** | `Lfm3OmniRealtimeAdapter` (`ws://.../v1/realtime`) | `3 ms` connect; `1,581 ms` TTFT; `1,878 ms` TTFA; `14,118 ms` total | Server `response.created -> first text`: **`323–556 ms`**; `first audio`: **`665–923 ms`** | **120** audio chunks = `228,480` samples (`9.52 s` @ 24 kHz, RMS `0.0347`) *(spaces stripped by P0-1!)* | **P0-1 / P1-4 FOUND** |
| **Test 3B: Realtime Barge-In Cancel** | `Lfm3OmniRealtimeAdapter.interruptResponse()` | Server stops in `< 5 ms` | — | Server emits `response.done { status: "cancelled" }` -> adapter emits spurious `turn_complete`! | **P0-3 FOUND** |
| **Test 3C: Realtime `sendVideoFrame()`** | `Lfm3OmniRealtimeAdapter.sendVideoFrame()` | `< 5 ms` error | — | **REJECTED**: `conversation.item.create: unsupported content type: input_image` | **P0-2 FOUND** |
| **Test 4A: Voice Name Validation** | `session.update` (`voice: "alloy"`) | `< 5 ms` error | — | **REJECTED**: `unknown voice "alloy", see "voices" in GET /props` | **P1-5 FOUND** |
| **Test 4B: HTTP Image + Audio + Tools** | `POST /v1/chat/completions` (`image_url` + `input_audio` WAV + `tools`) | `6,799 ms` | **`1,487 ms`** | HTTP 200, `finish_reason: "tool_calls"`, `desktop_click` emitted | **PASS** |
| **Test 4C: SSE `include_usage: true`** | `POST /v1/chat/completions` (`stream: true`) | `217 ms` prefill / `141 ms` decode | — | `96.69 tok/s` prefill, **`21.32 tok/s`** decode; returns full `usage` + `timings`; spaces preserved (`"Helping ready"`) | **P1-6 FOUND** |

---

## 3. Live `llama-server b13368` Wire-Format Reference (Byte-for-Byte Verified)

### 3.1 `GET /props` (Actual Live JSON Excerpt)
```json
{
  "default_generation_settings": {
    "n_ctx": 8192,
    "params": {
      "temperature": 0.0,
      "chat_format": "Content-only",
      "reasoning_format": "none",
      "reasoning_in_content": false
    }
  },
  "total_slots": 4,
  "model_alias": "LiquidAI/LFM3-Omni-2B-GGUF:Q4_K_M",
  "model_ftype": "Q4_K - Medium",
  "modalities": { "vision": true, "video": true, "audio": true },
  "build_info": "b13368-7b923e60a",
  "voices": ["female", "male"],
  "chat_template_caps": {
    "supports_tool_calls": true,
    "supports_tools": true,
    "supports_parallel_tool_calls": true,
    "supports_reasoning_effort": false
  }
}
```

### 3.2 `GET /v1/models` (Actual Live JSON Excerpt)
```json
{
  "object": "list",
  "data": [
    {
      "id": "LiquidAI/LFM3-Omni-2B-GGUF:Q4_K_M",
      "object": "model",
      "owned_by": "llamacpp",
      "architecture": {
        "input_modalities": ["text", "image", "audio", "video"],
        "output_modalities": ["text", "audio"]
      },
      "meta": {
        "n_vocab": 128000,
        "n_ctx": 8192,
        "n_params": 1728801600,
        "size": 1091380480,
        "ftype": "Q4_K - Medium"
      }
    }
  ]
}
```

### 3.3 `ws://127.0.0.1:9931/v1/realtime` Exact Server Event Sequence (Observed Live + Confirmed in `server-realtime.cpp`)
1. Immediately on WS open (`+8 ms`): `session.created` (`audio.input.format = { type: "audio/pcm", rate: 16000 }`, `audio.output.format = { type: "audio/pcm", rate: 24000 }`)
2. After client `session.update`: `session.updated` (note: `reasoning` and `temperature` inside `session` are silently ignored; only `instructions`, `output_modalities`, `max_output_tokens`, `tools`, `tool_choice`, `audio.input.format.rate`, `audio.output.voice`, `audio.output.language` are parsed; `voice` MUST be in `/props.voices` = `["female", "male"]`, and `instructions`/`tools`/`voice` cannot change after first audio or message!)
3. After `input_audio_buffer.append` + `input_audio_buffer.commit`: `input_audio_buffer.committed` -> `conversation.item.added` -> `conversation.item.done`
4. After `response.create`:
   - `response.created`
   - `response.output_item.added`
   - `response.content_part.added` (`part.type = "output_text"`)
   - `response.output_text.delta` (streamed BPE tokens with leading spaces!)
   - `response.content_part.added` (`part.type = "output_audio"`)
   - `response.output_audio.delta` (base64 **24 kHz mono PCM16** chunks from LiquidCodec!)
   - If tool call occurs: `response.output_item.added` (`type: "function_call"`) -> `response.function_call_arguments.delta` -> `response.function_call_arguments.done` (includes `call_id`, `name`, AND `arguments`!)
   - Completion (or cancel): `response.output_text.done` -> `response.content_part.done` -> `response.output_audio.done` -> `response.content_part.done` -> `response.output_item.done` -> `response.done` (`response.status` is `"completed"` OR `"cancelled"` — **never** a separate `response.cancelled` event!)
5. **Unsupported in `/v1/realtime` (`b13368` `server-realtime.cpp:540-544`):** `conversation.item.create` ONLY supports `content[].type === "input_text"`. Sending `input_image` returns `error` (`"conversation.item.create: unsupported content type: input_image"`). Multimodal image + audio + tools works cleanly over HTTP `POST /v1/chat/completions` instead!

---

## 4. Wire-Protocol Audit: Actionable Bug Tickets for `@providers-builder`

| Priority | File & Line | Exact Live-Reproduced Bug | Exact Fix |
| :---: | :--- | :--- | :--- |
| **P0-1** | `packages/providers/src/translator.ts:829-831`<br>`packages/providers/src/adapters/llama-cpp.ts:144,429` | **All word spaces are stripped in streamed LFM3 text & voice transcripts!** `stripToolCallXml()` calls `.trim()`, and `LlamaCppAdapter.streamTurn()` + `Lfm3OmniRealtimeAdapter` call it on *every single BPE token delta* (which carry leading spaces). Live output became `"Theopenwindowisthe\"SaveDocument..."` and `"Ican'tclickbuttonsonthescreen..."`. Also, multi-chunk `<tool_call>...</tool_call>` tags cannot be stripped per-token statelessly. | Remove `.trim()` from `stripToolCallXml()` (or add a stateful streaming XML tag filter `createToolCallXmlStripper()` that preserves whitespace outside `<tool_call>...</tool_call>` blocks and buffers partial `<tool_call` prefixes across deltas). |
| **P0-2** | `packages/providers/src/adapters/llama-cpp.ts:325-341` | **`Lfm3OmniRealtimeAdapter.sendVideoFrame()` triggers server `invalid_request_error` on every frame!** `llama.cpp b13368` `server-realtime.cpp:540-544` rejects `conversation.item.create` with `type: "input_image"` (`"conversation.item.create: unsupported content type: input_image"`), pushing an `error` event into the live voice queue on every frame. | Do NOT send `input_image` frames over `llama.cpp /v1/realtime`. Either no-op `sendVideoFrame` (with optional compact AX-tree `input_text` summary injection when needed) and route visual turns (screenshot + optional WAV audio) through `LlamaCppAdapter.streamTurn()` (`/v1/chat/completions`), which we proved succeeds in `1.48s` warm! |
| **P0-3** | `packages/providers/src/adapters/llama-cpp.ts:465-471` | **Barge-in `response.cancel` emits a spurious `turn_complete`!** Live `llama-server` NEVER sends `type: "response.cancelled"`; it sends `type: "response.done"` with `response.status === "cancelled"`. `handleServerMessage()` unconditionally maps `response.done` -> `turn_complete` (confirmed live: `spuriousTurnCompleteOnCancelled=true`). | In `case 'response.done'`, inspect `(msg.response as { status?: string } | undefined)?.status === 'cancelled'`. If `'cancelled'`, do NOT push `turn_complete` (either emit `interrupted` only if not already emitted by `interruptResponse()`, or ignore). |
| **P1-4** | `packages/providers/src/adapters/llama-cpp.ts:250-258, 405-408` | **Duplicate `session_ready` + `ws.onMessage` race condition.** `llama-server` sends `session.created` within `8 ms` of WS open. `connect()` registers `ws.onMessage` *after* `await waitForWsOpen(ws)` and pushes `session_ready` on *both* `session.created` and `session.updated` (confirmed live: `sessionReadyCount=2`). | Register `ws.onMessage` / `onError` / `onClose` BEFORE `await waitForWsOpen(ws)`, and emit `session_ready` only on `session.updated` (or guard with a `readyEmitted` boolean). |
| **P1-5** | `packages/providers/src/adapters/llama-cpp.ts:296-302` | **Unvalidated `opts.voice` crashes `session.update`.** Live `llama-server` strictly validates `audio.output.voice` against `/props.voices` (`["female", "male"]` for `LFM3-Omni-2B`). Passing generic voice IDs like `"alloy"` returns `error: session.update: unknown voice "alloy"`. | Normalize/map `opts.voice` for `llama-cpp` to `'female'` or `'male'` (or omit `voice` if not in `['female', 'male']`, letting `llama-server` pick its default voice). |
| **P1-6** | `packages/providers/src/adapters/openai-compat.ts:281-288` | **Streaming SSE turns always report `usage: null` (`LlamaCppAdapter.streamTurn()`).** `body` sends `stream: true` without `stream_options: { include_usage: true }`. Live Test 4C proved adding `stream_options: { include_usage: true }` makes `llama-server` emit both `usage` (`prompt_tokens`, `completion_tokens`, `cached_tokens`) AND `timings` in the final SSE chunk! | Add `stream_options: { include_usage: true }` for `llama-cpp` (and OpenAI-compatible providers that support it) when `stream: true`. |

### Additional Practical Notes Observed Live
- **AX-Tree Prompt Formatting for 2B Models (`translator.ts:776`):** In Round 1, `[2] button "Save" (639,406)` caused `LFM3-Omni-2B` to pass `element_id: 639` on image turns. After `@providers-builder` updated `formatAccessibilityElementsForPrompt()` to `id=2 role=button name="Save"` (omitting raw `(x,y)` by default), Round 2 verified **100% accurate `element_id: 2` grounding** on BOTH HTTP Vision+AX and HTTP Image+Audio+AX turns, AND over `/v1/realtime` via `sendScreenContextSummary()`!
- **Method Naming Note (`discovery.ts`):** `@providers-builder` added the `ProviderDiscoveryService.discoverAll()` alias, verified live in Round 2 (**11 ms total**).

---

## 5. Round 2 Live Re-Verification (Post-Fix — 8/8 ALL PASS)

After `@providers-builder` landed fixes for all 6 wire-protocol tickets + both bonus items (#37), we restarted real `llama-server b13368` via `./scripts/setup-lfm3.sh` (**4 s** cold boot from cache) and executed the updated `npx tsx scripts/benchmark-lfm3.mjs` live end-to-end (zero mocks):

| Ticket / Check | Round 1 (Before Fix) | Round 2 (Live After Fix) | Verdict |
| :--- | :--- | :--- | :---: |
| **`P0-1`: Streaming word spacing** | Collapsed (`"Theopenwindowisthe..."`, `"Ican'tclickbuttons..."`) | HTTP OCR: `"The open window is \"Save Document&quarterly-report.md\" and the blue button is labeled \"Save\"."`<br>Realtime Voice: **`"I'll click the Save button with ID 2."`** | **PASS** |
| **`P0-2`: `sendVideoFrame()` WS safety** | Rejected (`conversation.item.create: unsupported content type: input_image`) | `cachedFrameOk=true`, **`wsErrors=0`**, `sendScreenContextSummary()` injected AX context cleanly over `input_text` | **PASS** |
| **`P0-3`: Barge-in `response.cancel`** | Spurious `turn_complete` on `response.done { status: "cancelled" }` | `interruptedEvents=1`, **`spuriousTurnCompleteOnCancelled=false`** | **PASS** |
| **`P1-4`: Single `session_ready`** | `sessionReadyCount=2` + `ws.onMessage` race | **`sessionReadyCount=1`** | **PASS** |
| **`P1-5`: Cloud voice clamping (`"alloy"`)** | Rejected (`unknown voice "alloy"`) | **`passed=true`**, `sessionReady=1`, **`errors=[]`** | **PASS** |
| **`P1-6`: SSE `usage` populated** | `usage=null` on streamed turns | 2A: `{"inputTokens":860,"outputTokens":29}`<br>2B: `{"inputTokens":443,"outputTokens":24}` | **PASS** |
| **`BONUS-1`: Exact `element_id: 2` grounding** | Picked X-coord `639` | 2A Vision+AX: **`desktop_click({ element_id: 2, target_description: "Save button" })`**<br>4A Image+Audio+AX: **`desktop_click({ element_id: 2, target_description: "Save button" })`** | **PASS** |
| **`BONUS-2`: `discoverAll()` alias (`< 350 ms`)** | Only `discoverLocal()` existed | **`11 ms`** total / **`10 ms`** llama-cpp probe (`< 350 ms`) | **PASS** |

**Round 2 Live Realtime Speech-to-Speech Metrics (`Test 3A`):**
- Connect: **`4 ms`** | TTFT: **`2,131 ms`** | TTFA: **`2,488 ms`** | Total turn: **`7,145 ms`**
- Spoken + Text Output: **`"I'll click the Save button with ID 2."`** (`40` chunks = **`74,880` samples = `3.12 s` @ 24,000 Hz PCM16**, RMS `0.0412`)
- Standalone TTS (`Test 2D`): **`2,386 ms`** for **`1.92 s`** of 24 kHz mono PCM16 speech (RMS `0.0765`)
- *(Note: Round 2 ran concurrently with Chromium/Electron Playwright QA on the shared 4-vCPU VM; uncontended CPU decode benchmark from Round 1 remains **20.6–21.3 tok/s**, warm prefill **74.4–101.7 tok/s**.)*

**Overall Round 2 Verdict:** **ALL PASS (8/8)** — `LFM3-Omni-2B` + `@libredive/providers` is 100% live-verified end-to-end across HTTP Vision, Multimodal Image+Audio+Tools, Standalone 24 kHz TTS, Auto-Discovery, and `/v1/realtime` Speech-to-Speech with Barge-In!

---

## 6. Quick Instant Restart Instructions (Zero Download Wait)

Weights (`1.33 GiB`) and `llama.cpp b13368` (`24 MB`) are cached outside git at `/home/antigravity/.cache/libredive-lfm3/`. The server has been cleanly stopped after verification so zero RAM is left pinned.

To restart live `LFM3-Omni-2B` in **~4 seconds** at any time:
```bash
./scripts/setup-lfm3.sh             # Starts on http://127.0.0.1:9931 (verified /health + /props)
npx tsx scripts/benchmark-lfm3.mjs  # Re-runs all 4 live tests + 8/8 fix scorecard
./scripts/setup-lfm3.sh --stop      # Cleanly stops llama-server
```
