import { describe, expect, it, vi } from 'vitest';
import type { AccessibilityElement, CapturedFrame, ForegroundWindowInfo } from '@libredive/shared';
import {
  buildCompactAxPrompt,
  computeDHashHammingDistance,
  foldHistoryForContext,
  VisionRingBuffer,
} from '../vision-buffer.js';
import type { TurnHistoryEntry } from '../types.js';
import { VirtualDesktopDriver } from '../fallback-driver.js';

function makeFrame(id: string, dHash: string, diffRatio = 0.25): CapturedFrame {
  return {
    id,
    timestampMs: Date.now(),
    base64: `ZmFrZS1pbWFnZS0${id}`,
    mimeType: 'image/jpeg',
    width: 1280,
    height: 720,
    logicalWidth: 1440,
    logicalHeight: 900,
    dpiScale: 1,
    dHash,
    diffRatio,
    dirtyRects: diffRatio > 0 ? [{ x: 0, y: 0, width: 100, height: 100, madScore: 20 }] : [],
    redactedZones: [],
  };
}

describe('VisionRingBuffer & Distant Screenshot Folding', () => {
  it('switches adaptively between idle 1 fps and active 5-10 fps', () => {
    const buffer = new VisionRingBuffer({ idleFps: 1, activeFps: 8, activeCooldownMs: 5000 });
    expect(buffer.getTargetFps()).toBe(1);
    expect(buffer.isActive()).toBe(false);

    buffer.setActive(true);
    expect(buffer.isActive()).toBe(true);
    expect(buffer.getTargetFps()).toBe(8);

    buffer.setActiveFps(10);
    expect(buffer.getTargetFps()).toBe(10);

    buffer.setActive(false);
    expect(buffer.getTargetFps()).toBe(1);
  });

  it('skips unchanged frames for zero silent burn and respects rolling ring capacity', () => {
    const buffer = new VisionRingBuffer({ capacity: 3, diffThreshold: 0.02, hammingThreshold: 3 });

    const first = buffer.ingestFrame(makeFrame('1', '0000000000000001', 0));
    expect(first.changed).toBe(true);

    // Identical dHash, diffRatio 0, no dirtyRects -> skipped!
    const dup = buffer.ingestFrame(makeFrame('2', '0000000000000001', 0));
    expect(dup.changed).toBe(false);
    expect(buffer.getStats().skippedUnchangedFrames).toBe(1);
    expect(buffer.getStats().bufferedFrames).toBe(1);

    // Distinct frames fill and evict oldest past capacity=3
    buffer.ingestFrame(makeFrame('3', '00000000000000ff', 0.2));
    buffer.ingestFrame(makeFrame('4', '000000000000ff00', 0.2));
    buffer.ingestFrame(makeFrame('5', '0000000000ff0000', 0.2));

    const recent = buffer.getRecentEntries();
    expect(recent).toHaveLength(3);
    expect(recent.map((e) => e.frame.id)).toEqual(['3', '4', '5']);
  });

  it('enforces Distant Screenshot Folding with at most 2 full screenshots in active LLM context', () => {
    const turns: TurnHistoryEntry[] = [];
    for (let i = 1; i <= 8; i++) {
      turns.push({
        turnIndex: i,
        timestampMs: Date.now() + i * 1000,
        userPrompt: `Step ${i} prompt`,
        assistantReply: `Completed step ${i}`,
        actionSummary: `Clicked [${i}] "Button ${i}"`,
        frame: makeFrame(`hist-${i}`, `00000000000000${i.toString(16).padStart(2, '0')}`, 0.2),
        appName: 'Browser',
      });
    }

    const currentFrame = makeFrame('live-now', 'ffffffffffffffff', 0.3);
    const folded = foldHistoryForContext(turns, {
      maxRecentImages: 2,
      systemPrompt: 'System prompt',
      latestAxPrompt: '[1] button "Save" (200,100)',
      currentUserPrompt: 'Now click Save',
      currentFrame,
    });

    // Count all image ContentParts across all ChatMessages
    const imageParts = folded.messages.flatMap((m) =>
      m.content.filter((part) => part.type === 'image'),
    );

    expect(imageParts).toHaveLength(2);
    expect(folded.retainedImageCount).toBe(2);
    expect(folded.foldedTurnCount).toBe(7);
    expect(folded.estimatedTokensSaved).toBeGreaterThan(5000);

    // Verify older turns were folded into compact [t-N] text summaries
    const foldedTextMessage = folded.messages.find((m) =>
      m.content.some(
        (p) => p.type === 'text' && p.text.includes('Prior steps (folded screenshots):'),
      ),
    );
    expect(foldedTextMessage).toBeDefined();
    const textContent = foldedTextMessage!.content
      .filter((p): p is { type: 'text'; text: string } => p.type === 'text')
      .map((p) => p.text)
      .join('\n');
    expect(textContent).toContain('[t-8]');
    expect(textContent).toContain('Clicked [1] "Button 1"');
  });

  it('computes accurate 64-bit dHash Hamming distance and redacts sensitive AX values', () => {
    expect(computeDHashHammingDistance('0000000000000000', '000000000000000f')).toBe(4);
    expect(computeDHashHammingDistance('abcdef0123456789', 'abcdef0123456789')).toBe(0);

    const elements: AccessibilityElement[] = [
      {
        id: 1,
        role: 'textbox',
        name: 'Email',
        value: 'alex@example.com',
        bounds: { x: 100, y: 100, width: 200, height: 32 },
        enabled: true,
      },
      {
        id: 2,
        role: 'password',
        name: 'Password',
        value: 'super-secret-password',
        bounds: { x: 100, y: 150, width: 200, height: 32 },
        enabled: true,
        isSensitive: true,
      },
    ];
    const win: ForegroundWindowInfo = {
      pid: 42,
      windowId: 'win-1',
      title: 'Sign In',
      appName: 'Chrome',
      isSensitive: false,
      bounds: { x: 0, y: 0, width: 1440, height: 900 },
    };

    const axText = buildCompactAxPrompt(elements, win);
    expect(axText).toContain('APP: Chrome | WINDOW: "Sign In" (1440x900)');
    expect(axText).toContain('[1] textbox "Email" value="alex@example.com" (200,116)');
    expect(axText).toContain('value="[REDACTED]"');
    expect(axText).not.toContain('super-secret-password');
  });

  it('captures frames from DesktopDriver and notifies frame subscribers', async () => {
    const driver = new VirtualDesktopDriver();
    const buffer = new VisionRingBuffer({ idleFps: 1, activeFps: 6 }, driver);
    const onFrame = vi.fn();
    buffer.onFrame(onFrame);

    const first = await buffer.captureNow();
    expect(first?.changed).toBe(true);
    expect(onFrame).toHaveBeenCalledTimes(1);

    // Second capture without any UI change is skipped (zero silent burn)
    const second = await buffer.captureNow();
    expect(second?.changed).toBe(false);
    expect(onFrame).toHaveBeenCalledTimes(1);
    expect(buffer.getStats().skippedUnchangedFrames).toBe(1);
  });
});
