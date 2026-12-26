import {
  AUDIO_SAMPLE_RATES,
  type ComputerAction,
  type DiscoveredModel,
  type ModelAdapter,
  type ProviderConfig,
  type RealtimeConnectOptions,
  type RealtimeVoiceAdapter,
  type RealtimeVoiceEvent,
  type SafetyDecisionVerdict,
  type StreamChunk,
  type StreamTurnParams,
} from '@libredive/shared';
import { createDefaultProviderConfig } from '../catalog.js';
import { AsyncEventQueue } from '../utils/isomorphic.js';

interface DemoPlan {
  narration: string;
  actions: Array<{
    action: ComputerAction;
    safetyDecision?: SafetyDecisionVerdict;
  }>;
}

/**
 * Zero-key deterministic offline demo/test adapter so LibreDive works instantaneously
 * out-of-the-box with ZERO API keys or local servers running!
 *
 * Understands realistic desktop workflows:
 * - Photoshop / Image Editor edits (brightness, exposure, crop, layer, export PNG)
 * - Premiere / Video Timeline exports (4K MP4 export, trim, render)
 * - Email safety gate ("send email", "delete email" -> `require_confirmation`)
 * - Guide mode tutorials ("show me how", "guide me", "explain", "chart bands")
 * - Browser / Spreadsheet / Terminal & A11y element matching
 */
export class DemoMockAdapter implements ModelAdapter {
  readonly config: ProviderConfig;
  private readonly chunkDelayMs: number;

  constructor(opts: { id?: string; chunkDelayMs?: number } = {}) {
    this.config = createDefaultProviderConfig('custom-openai', {
      id: opts.id ?? 'demo-mock',
      label: 'LibreDive Offline Demo Engine (Zero-Key)',
      baseUrl: 'demo://offline',
    });
    this.chunkDelayMs = opts.chunkDelayMs ?? 0;
  }

  async listModels(): Promise<DiscoveredModel[]> {
    return [
      {
        id: 'libredive-demo-omni',
        displayName: 'LibreDive Demo Omni (Zero-Key Deterministic)',
        providerId: this.config.id,
        providerKind: 'custom-openai',
        capabilities: {
          supportsAudioIn: true,
          supportsAudioOut: true,
          supportsVision: true,
          supportsVideoStream: true,
          supportsRealtimeWS: true,
          supportsWebRTC: false,
          supportsNativeComputerUse: true,
          nativeComputerUseSpec: 'none',
          supportsToolCalling: true,
          supportsStructuredOutput: true,
          supportsThinking: false,
          isFree: true,
          isLocal: true,
          coordinateSpace: 'screenshot-pixels',
          maxContextTokens: 32_768,
          maxImageEdgePx: 1920,
          maxImagesPerTurn: 4,
          requiresBase64Images: true,
          audioInputSampleRateHz: AUDIO_SAMPLE_RATES.lfm3OmniInputHz,
          audioOutputSampleRateHz: AUDIO_SAMPLE_RATES.lfm3OmniOutputHz,
        },
        tags: ['demo', 'free', 'offline', 'zero-key'],
      },
    ];
  }

  async healthCheck(): Promise<{ ok: boolean; latencyMs: number; error?: string }> {
    return { ok: true, latencyMs: 1 };
  }

  async *streamTurn(params: StreamTurnParams): AsyncIterable<StreamChunk> {
    const prompt = extractLatestUserPrompt(params.messages);
    const plan = buildDeterministicPlan(prompt, params.screenContext);

    // Stream narration word-by-word for realistic HUD streaming
    const words = plan.narration.split(/(\s+)/);
    for (const token of words) {
      if (params.signal?.aborted) return;
      if (token.length === 0) continue;
      if (this.chunkDelayMs > 0) {
        await delay(this.chunkDelayMs);
      }
      yield { type: 'text_delta', text: token };
    }

    for (const step of plan.actions) {
      if (params.signal?.aborted) return;
      yield {
        type: 'computer_action',
        action: step.action,
        safetyDecision: step.safetyDecision ?? 'allowed',
      };
    }

    yield {
      type: 'usage',
      usage: {
        inputTokens: Math.max(16, Math.round(prompt.length / 4)),
        outputTokens: Math.max(12, Math.round(plan.narration.length / 4)),
      },
    };
    yield { type: 'done' };
  }
}

/**
 * Deterministic zero-key `RealtimeVoiceAdapter` for instant offline voice demos and tests.
 */
export class DemoMockRealtimeAdapter implements RealtimeVoiceAdapter {
  readonly kind = 'custom-openai' as const;
  private readonly queue = new AsyncEventQueue<RealtimeVoiceEvent>();
  private readonly modelAdapter = new DemoMockAdapter();
  private closed = false;

  async connect(_opts: RealtimeConnectOptions): Promise<void> {
    this.closed = false;
    this.queue.push({ type: 'session_ready' });
  }

  sendAudioPcm(_pcm16: Int16Array, _sampleRateHz: number): void {
    // Voice audio accepted; tests or UI may call sendText() to trigger deterministic reply
  }

  sendVideoFrame(_jpegBytes: Uint8Array, _width: number, _height: number): void {
    // Screen frames accepted silently
  }

  sendText(text: string): void {
    if (this.closed) return;
    void this.handleText(text);
  }

  sendToolResult(_callId: string, _name: string, _result: unknown): void {
    if (this.closed) return;
    this.queue.push({ type: 'output_transcript_delta', text: 'All set!' });
    this.queue.push({ type: 'turn_complete' });
  }

  interruptResponse(): void {
    this.queue.push({ type: 'interrupted' });
  }

  events(): AsyncIterable<RealtimeVoiceEvent> {
    return this.queue;
  }

  async close(): Promise<void> {
    this.closed = true;
    this.queue.close();
  }

  private async handleText(text: string): Promise<void> {
    for await (const chunk of this.modelAdapter.streamTurn({
      model: 'libredive-demo-omni',
      messages: [{ role: 'user', content: [{ type: 'text', text }] }],
    })) {
      if (this.closed) return;
      if (chunk.type === 'text_delta' && chunk.text) {
        this.queue.push({ type: 'output_transcript_delta', text: chunk.text });
      } else if (chunk.type === 'computer_action' && chunk.action) {
        this.queue.push({
          type: 'tool_call',
          toolCall: {
            id: `demo_call_${Date.now()}`,
            name: chunk.action.kind,
            arguments: chunk.action as unknown as Record<string, unknown>,
          },
        });
      }
    }
    // Emit a short 24 kHz synthetic chime frame so audio pipeline tests observe real PCM output
    const chime = new Int16Array(480);
    for (let i = 0; i < chime.length; i++) {
      chime[i] = Math.round(Math.sin((2 * Math.PI * 520 * i) / 24_000) * 4000);
    }
    this.queue.push({
      type: 'output_audio_pcm',
      pcm: chime,
      sampleRateHz: AUDIO_SAMPLE_RATES.lfm3OmniOutputHz,
    });
    this.queue.push({ type: 'turn_complete' });
  }
}

function extractLatestUserPrompt(messages: StreamTurnParams['messages']): string {
  for (let i = messages.length - 1; i >= 0; i--) {
    const msg = messages[i];
    if (msg?.role === 'user') {
      const texts = msg.content
        .filter((p): p is { type: 'text'; text: string } => p.type === 'text')
        .map((p) => p.text)
        .join('\n');
      if (texts.trim().length > 0) return texts;
    }
  }
  return '';
}

function buildDeterministicPlan(
  prompt: string,
  screen?: StreamTurnParams['screenContext'],
): DemoPlan {
  const lower = prompt.toLowerCase().trim();
  const w = screen?.width ?? 1280;
  const h = screen?.height ?? 800;

  // 0. Greetings / casual conversation — reply warmly in a green talk bubble (NEVER click center-screen!)
  if (
    /^(hi|hello|hey|yo|sup|hiya|good\s+(morning|afternoon|evening)|what'?s\s+up|how\s+are\s+you|thanks|thank\s+you|who\s+are\s+you|what\s+can\s+you\s+do|can\s+you\s+hear\s+me)[\s!?.]*$/i.test(
      lower,
    )
  ) {
    const reply = /\b(thanks|thank you)\b/.test(lower)
      ? "You're welcome! Tell me what you'd like to do next."
      : /\b(who are you|what can you do)\b/.test(lower)
        ? "I'm LibreDive — I can guide you with arrows and bubbles, or move my separate AI cursor to help on screen."
        : /\b(hear me)\b/.test(lower)
          ? 'Yes, I can hear you loud and clear!'
          : "Hi! I'm ready. Try asking me to guide you somewhere or connect a live model in Settings (Gemini, Codex CLI, Ollama, or llama.cpp).";
    return {
      narration: reply,
      actions: [
        {
          action: {
            kind: 'guide_callout',
            text: reply,
            x: Math.round(w * 0.5 - 170),
            y: 112,
            bgColor: '#33C557',
            textColor: '#0B1A10',
            intent: 'Conversational greeting reply',
          },
        },
      ],
    };
  }

  // 1. Guide Mode / Tutorial / Explain requests (NEVER clicks — emits spatial guide overlays!)
  if (/\b(guide|show me|how do i|how to|where is|explain|teach|highlight|walk me through)\b/.test(lower)) {
    if (/\b(chart|spreadsheet|revenue|quarter|band|trend)\b/.test(lower)) {
      return {
        narration:
          'I highlighted the Q3 growth band and key export controls on your spreadsheet without touching your cursor.',
        actions: [
          {
            action: {
              kind: 'guide_chart_bands',
              bands: [
                {
                  bounds: { x: Math.round(w * 0.18), y: Math.round(h * 0.28), width: Math.round(w * 0.24), height: Math.round(h * 0.34) },
                  label: 'Q3 Surge (+28%)',
                  sublabel: 'Peak margin',
                  color: '#34C759',
                  opacity: 0.22,
                },
                {
                  bounds: { x: Math.round(w * 0.46), y: Math.round(h * 0.32), width: Math.round(w * 0.22), height: Math.round(h * 0.3) },
                  label: 'Q4 Forecast',
                  color: '#4AA8FF',
                  opacity: 0.2,
                },
              ],
              intent: 'Highlighting chart trend bands',
            },
          },
          {
            action: {
              kind: 'guide_callout',
              text: 'Click Export CSV in the top toolbar when ready to share.',
              x: Math.round(w * 0.72),
              y: Math.round(h * 0.16),
              arrowTo: { x: Math.round(w * 0.84), y: Math.round(h * 0.11) },
              stepNumber: 1,
              intent: 'Showing Export CSV callout',
            },
          },
        ],
      };
    }

    return {
      narration:
        'Here is a step-by-step visual guide overlaid directly on your screen. Follow the highlighted controls below.',
      actions: [
        {
          action: {
            kind: 'guide_highlight',
            x: Math.round(w * 0.28),
            y: Math.round(h * 0.24),
            label: 'Step 1: Open Adjustments Panel',
            stepNumber: 1,
            color: '#4AA8FF',
            intent: 'Highlighting Adjustments Panel',
          },
        },
        {
          action: {
            kind: 'guide_callout',
            text: 'Drag the slider right to increase exposure, then click Apply.',
            x: Math.round(w * 0.42),
            y: Math.round(h * 0.34),
            arrowTo: { x: Math.round(w * 0.28), y: Math.round(h * 0.24) },
            stepNumber: 2,
            intent: 'Explaining adjustment step',
          },
        },
        {
          action: {
            kind: 'guide_checklist',
            title: 'Quick Walkthrough',
            x: Math.round(w * 0.68),
            y: Math.round(h * 0.22),
            items: [
              { id: 'step-1', text: 'Select target layer or panel', done: false },
              { id: 'step-2', text: 'Apply parameter changes', done: false },
              { id: 'step-3', text: 'Save or export result', done: false },
            ],
            intent: 'Showing tutorial checklist',
          },
        },
      ],
    };
  }

  // 2. Email / Destructive Safety Gate requests (MUST emit require_confirmation!)
  if (/\b(send\s+(this\s+|the\s+)?(email|message|reply)|email\s+to|delete\s+(all|permanently|email)|wire\s+transfer|checkout|place\s+order)\b/.test(lower)) {
    const isDelete = /\bdelete\b/.test(lower);
    return {
      narration: isDelete
        ? 'I located the Delete button. Please confirm before I permanently remove those items.'
        : 'Your email draft is ready. Please approve sending before I click Send.',
      actions: [
        {
          action: {
            kind: 'click',
            button: 'left',
            clicks: 1,
            targetDescription: isDelete ? 'Delete Permanently' : 'Send Email',
            x: Math.round(w * 0.78),
            y: Math.round(h * 0.74),
            intent: isDelete ? 'Delete selected items permanently' : 'Send email to recipient',
          },
          safetyDecision: 'require_confirmation',
        },
      ],
    };
  }

  // 3. Photoshop / Image Editor workflows
  if (/\b(photoshop|brighten|exposure|contrast|crop|layer|retouch|filter|png|image editor|saturation)\b/.test(lower)) {
    return {
      narration:
        'Boosting image exposure and contrast in the editor, then opening Quick Export as PNG.',
      actions: [
        {
          action: {
            kind: 'click',
            button: 'left',
            clicks: 1,
            targetDescription: 'Brightness / Exposure Slider',
            x: Math.round(w * 0.82),
            y: Math.round(h * 0.36),
            intent: 'Adjusting exposure slider',
          },
        },
        {
          action: {
            kind: 'drag',
            startX: Math.round(w * 0.82),
            startY: Math.round(h * 0.36),
            endX: Math.round(w * 0.89),
            endY: Math.round(h * 0.36),
            intent: 'Increasing brightness by +25%',
          },
        },
        {
          action: {
            kind: 'key',
            combo: 'ctrl+shift+e',
            intent: 'Exporting edited image',
          },
        },
      ],
    };
  }

  // 4. Premiere / Video Timeline export workflows
  if (/\b(premiere|video|timeline|export|render|4k|mp4|clip|trim|cut)\b/.test(lower)) {
    return {
      narration:
        'Switching to the Export workspace, selecting 4K H.264 MP4 preset, and starting the render.',
      actions: [
        {
          action: {
            kind: 'click',
            button: 'left',
            clicks: 1,
            targetDescription: 'Export Media',
            x: Math.round(w * 0.86),
            y: Math.round(h * 0.14),
            intent: 'Opening Export Media dialog',
          },
        },
        {
          action: {
            kind: 'click',
            button: 'left',
            clicks: 1,
            targetDescription: '4K MP4 Preset',
            x: Math.round(w * 0.64),
            y: Math.round(h * 0.42),
            intent: 'Selecting 4K H.264 MP4 preset',
          },
        },
        {
          action: {
            kind: 'click',
            button: 'left',
            clicks: 1,
            targetDescription: 'Start Export',
            x: Math.round(w * 0.84),
            y: Math.round(h * 0.82),
            intent: 'Starting timeline export',
          },
        },
      ],
    };
  }

  // 5. Browser / URL / Search workflows
  if (/\b(open|browse|navigate|search|google|url|website|tab|github|browser)\b/.test(lower)) {
    const urlMatch = /https?:\/\/[^\s]+/.exec(prompt);
    const targetUrl = urlMatch?.[0] ?? 'https://github.com/libredive/libredive';
    return {
      narration: `Navigating to ${targetUrl} in the browser now.`,
      actions: [
        {
          action: {
            kind: 'open_url',
            url: targetUrl,
            intent: `Opening ${targetUrl}`,
          },
        },
      ],
    };
  }

  // 6. Generic fallback: extract element reference [N] if present, otherwise reply in a talk bubble (NEVER blindly click center-screen!)
  const refMatch = /\[(\d+)\]/.exec(prompt);
  const elementId = refMatch?.[1] ? Number.parseInt(refMatch[1], 10) : undefined;
  if (elementId !== undefined) {
    return {
      narration: `Interacting with element [${elementId}] as requested.`,
      actions: [
        {
          action: {
            kind: 'click',
            button: 'left',
            clicks: 1,
            elementId,
            targetDescription: prompt.slice(0, 64) || `Element ${elementId}`,
            intent: prompt.slice(0, 60) || 'Performing desktop action',
          },
        },
      ],
    };
  }

  const demoMsg = `Demo Mode heard: "${prompt.slice(0, 80)}". Connect a live provider in Settings (Gemini, Codex CLI, Ollama, or llama.cpp) for real desktop actions.`;
  return {
    narration: demoMsg,
    actions: [
      {
        action: {
          kind: 'guide_callout',
          text: demoMsg,
          x: Math.round(w * 0.5 - 180),
          y: 112,
          bgColor: '#33C557',
          textColor: '#0B1A10',
          intent: 'Demo fallback reply bubble',
        },
      },
    ],
  };
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
