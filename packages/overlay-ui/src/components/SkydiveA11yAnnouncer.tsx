import React, { useMemo } from 'react';
import type {
  ControlMode,
  GuideAnnotation,
  HudVisualState,
  SafetyConfirmRequest,
  UsageNotice,
} from '@libredive/shared';

export interface A11yAnnouncementInput {
  hudState?: HudVisualState;
  controlMode?: ControlMode;
  liveTaskTitle?: string;
  lastReplyText?: string | null;
  lastActionSummary?: string | null;
  annotations?: readonly GuideAnnotation[];
  pendingConfirm?: SafetyConfirmRequest | null;
  usageNotice?: UsageNotice | null;
}

export interface A11yAnnouncementOutput {
  polite: string;
  assertive: string;
}

const HUD_STATE_DESCRIPTIONS: Partial<Record<HudVisualState, string>> = {
  'expanded-idle': 'Skydive ready. Type a command or start voice.',
  'expanded-voice': 'Skydive voice connected. Listening.',
  'expanded-submitting': 'Skydive processing your request.',
  'expanded-acting': 'Skydive acting on screen.',
  'compact-listening': 'Skydive compact mode listening.',
  'compact-acting': 'Skydive acting.',
  'paused-takeover': 'Skydive paused because you took manual control.',
  confirming: 'Safety confirmation required before Skydive proceeds.',
};

/**
 * Pure builder deriving WCAG 2.2 AA polite & assertive screen-reader messages
 * from live Skydive HUD state, Guide callouts, AI actions, and Safety Confirmations.
 */
export function buildA11yAnnouncement(input: A11yAnnouncementInput): A11yAnnouncementOutput {
  const assertiveParts: string[] = [];
  const politeParts: string[] = [];

  // Assertive (urgent interrupts): Safety confirmation, physical takeover, error/pause notices
  if (input.pendingConfirm) {
    assertiveParts.push(
      `Safety confirmation required (${input.pendingConfirm.riskLevel} risk): ${input.pendingConfirm.title}. ${input.pendingConfirm.description}`,
    );
  }
  if (input.hudState === 'paused-takeover') {
    assertiveParts.push(HUD_STATE_DESCRIPTIONS['paused-takeover']!);
  }
  if (
    input.usageNotice &&
    (input.usageNotice.level === 'error' ||
      input.usageNotice.level === 'pause-50' ||
      input.usageNotice.requiresContinue)
  ) {
    assertiveParts.push(`Skydive notice: ${input.usageNotice.message}`);
  }

  // Polite (non-disruptive updates): Phase, live task, reply, action summary, latest Guide callout
  if (input.hudState && input.hudState !== 'hidden' && input.hudState !== 'paused-takeover') {
    const stateDesc = HUD_STATE_DESCRIPTIONS[input.hudState];
    if (stateDesc) {
      const modeSuffix =
        input.controlMode === 'guide'
          ? ' Guide read-only mode active.'
          : input.controlMode === 'dry-run'
            ? ' Dry-run preview mode active.'
            : '';
      politeParts.push(`${stateDesc}${modeSuffix}`);
    }
  }

  if (input.liveTaskTitle && input.liveTaskTitle !== 'Listening') {
    politeParts.push(`Current task: ${input.liveTaskTitle}.`);
  }

  if (input.lastActionSummary) {
    politeParts.push(`Action: ${input.lastActionSummary}.`);
  }

  if (input.lastReplyText) {
    politeParts.push(`Skydive says: ${input.lastReplyText}`);
  }

  if (input.annotations && input.annotations.length > 0) {
    const callouts = input.annotations.filter(
      (a): a is Extract<GuideAnnotation, { kind: 'callout' }> =>
        a.kind === 'callout' && a.text.trim().length > 0 && !a.isStreaming,
    );
    const latest = callouts[callouts.length - 1];
    if (latest) {
      politeParts.push(`Guide callout: ${latest.text}`);
    }
  }

  if (
    input.usageNotice &&
    input.usageNotice.level !== 'error' &&
    input.usageNotice.level !== 'pause-50' &&
    !input.usageNotice.requiresContinue
  ) {
    politeParts.push(`Usage notice: ${input.usageNotice.message}`);
  }

  return {
    polite: politeParts.join(' '),
    assertive: assertiveParts.join(' '),
  };
}

export interface SkydiveA11yAnnouncerProps extends A11yAnnouncementInput {
  /** Optional custom announcement override for manual events. */
  customPoliteMessage?: string | null;
  customAssertiveMessage?: string | null;
}

/**
 * WCAG 2.2 AA Screen-Reader Live Region Announcer for Blind / Low-Vision Users.
 * Announces HUD phase transitions, streaming Guide callouts, AI actions, and
 * Deterministic Safety Confirmation prompts without altering visual layout.
 */
export const SkydiveA11yAnnouncer: React.FC<SkydiveA11yAnnouncerProps> = ({
  hudState,
  controlMode,
  liveTaskTitle,
  lastReplyText,
  lastActionSummary,
  annotations,
  pendingConfirm,
  usageNotice,
  customPoliteMessage,
  customAssertiveMessage,
}) => {
  const announcements = useMemo(
    () =>
      buildA11yAnnouncement({
        hudState,
        controlMode,
        liveTaskTitle,
        lastReplyText,
        lastActionSummary,
        annotations,
        pendingConfirm,
        usageNotice,
      }),
    [
      hudState,
      controlMode,
      liveTaskTitle,
      lastReplyText,
      lastActionSummary,
      annotations,
      pendingConfirm,
      usageNotice,
    ],
  );

  const politeText = customPoliteMessage ?? announcements.polite;
  const assertiveText = customAssertiveMessage ?? announcements.assertive;

  return (
    <div data-testid="skydive-a11y-announcer" className="skydive-sr-only">
      <div
        role="status"
        aria-live="polite"
        aria-atomic="true"
        data-testid="skydive-a11y-polite"
      >
        {politeText}
      </div>
      <div
        role="alert"
        aria-live="assertive"
        aria-atomic="true"
        data-testid="skydive-a11y-assertive"
      >
        {assertiveText}
      </div>
    </div>
  );
};
