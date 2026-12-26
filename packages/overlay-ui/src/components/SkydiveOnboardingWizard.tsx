import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import clsx from 'clsx';
import {
  ArrowLeft,
  ArrowRight,
  Check,
  Copy,
  Cpu,
  Keyboard,
  Lock,
  Mic,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  X,
} from 'lucide-react';
import type {
  BlackoutZone,
  PermissionsReport,
  ProviderHealthStatus,
  RouterPresetId,
} from '@libredive/shared';
import { DEFAULT_SKYDIVE_SETTINGS } from '@libredive/shared';
import { SkydiveOrb } from './SkydiveOrb.js';
import type { ProviderDiscoverySummary } from './SkydiveSettingsPanel.js';
import {
  getAccessibleAccentPalette,
  restorePreviousFocus,
  useResolvedTheme,
  type SkydiveThemeInput,
} from '../utils/theme.js';

export type OnboardingStep = 1 | 2 | 3;

export interface SkydiveOnboardingWizardProps {
  open: boolean;
  /** Render in native Top-Layer modal <dialog> (default true) or inline sheet (false). */
  modal?: boolean;
  initialStep?: OnboardingStep;
  /** Controlled step override (optional). */
  step?: OnboardingStep;
  selectedPresetId?: RouterPresetId;
  providerStatuses?: readonly ProviderHealthStatus[];
  /** Optional pre-populated auto-discovery summary card (or returned from onDiscoverProviders). */
  discoverySummary?: ProviderDiscoverySummary | null;
  permissions?: PermissionsReport;
  blackoutZones?: readonly BlackoutZone[];
  theme?: SkydiveThemeInput;
  highContrast?: boolean;

  onClose?: () => void;
  onStepChange?: (step: OnboardingStep) => void;
  onSelectPreset?: (presetId: RouterPresetId) => void;
  onDiscoverProviders?: () => void | Promise<ProviderDiscoverySummary | void>;
  onApplyRecommendedPreset?: (presetId: string) => void;
  onToggleBlackoutZone?: (zoneId: string) => void;
  onCheckPermissions?: () => void;
  onPickStarterPrompt?: (prompt: string) => void;
  onComplete?: (selectedPresetId: RouterPresetId) => void;
  className?: string;
  style?: React.CSSProperties;
}

const SETUP_LFM3_CMD = './scripts/setup-lfm3.sh';

interface EngineOption {
  id: Exclude<RouterPresetId, 'custom' | 'free-local-modular'>;
  title: string;
  subtitle: string;
  costBadge: string;
  highlight?: boolean;
}

const ENGINE_OPTIONS: readonly EngineOption[] = [
  {
    id: 'free-local-lfm3-omni',
    title: '100% Free Local LFM3-Omni-2B',
    subtitle: 'Private on-device speech-to-speech + vision via llama.cpp (:9931). Zero API keys.',
    costBadge: '$0.00 FREE · LOCAL',
    highlight: true,
  },
  {
    id: 'free-cloud-turbo',
    title: 'Free Cloud Turbo',
    subtitle: 'Gemini 2.5 Flash Live WS + Groq GPT-OSS-120B free tiers for instant cloud speed.',
    costBadge: '$0.00 FREE TIER',
  },
  {
    id: 'openrouter-free',
    title: 'OpenRouter :free',
    subtitle: 'Zero-cost vision & planning models across OpenRouter :free endpoints.',
    costBadge: '$0.00 :FREE',
  },
  {
    id: 'byok-frontier-hybrid',
    title: 'BYOK Frontier Hybrid',
    subtitle: 'Local LFM3-Omni instant voice paired with Claude 5 or GPT-5.4 native Computer Use.',
    costBadge: 'BYOK FRONTIER',
  },
];

const STARTER_PROMPTS: ReadonlyArray<{ label: string; prompt: string; modeTag: string }> = [
  {
    label: 'Edit Photo Hands-Free',
    prompt: 'Add color and boost warmth, then zoom in on the blossoms',
    modeTag: 'Act Mode',
  },
  {
    label: 'Coach Me Without Clicking',
    prompt: 'Guide me through this budget sheet and highlight the largest expense',
    modeTag: 'Guide Read-Only',
  },
  {
    label: 'Test Safety Confirmation Gate',
    prompt: 'Draft a status update email to team@company.com and prepare to send',
    modeTag: 'Safety Gate',
  },
];

/**
 * First-Run Liquid Glass 3-Step Quick-Setup Onboarding Wizard.
 * Uses native `<dialog>` with `showModal()` (ZERO HTML `open` attribute!) and `tabIndex={-1}`
 * card focus so the Close `×` button never displays an unintended initial focus ring.
 */
export const SkydiveOnboardingWizard: React.FC<SkydiveOnboardingWizardProps> = ({
  open,
  modal = true,
  initialStep = 1,
  step: controlledStep,
  selectedPresetId: controlledPreset = 'free-local-lfm3-omni',
  providerStatuses = [],
  discoverySummary: controlledDiscovery = null,
  permissions,
  blackoutZones = DEFAULT_SKYDIVE_SETTINGS.blackoutZones,
  theme = 'system',
  highContrast = false,
  onClose,
  onStepChange,
  onSelectPreset,
  onDiscoverProviders,
  onApplyRecommendedPreset,
  onToggleBlackoutZone,
  onCheckPermissions,
  onPickStarterPrompt,
  onComplete,
  className,
  style,
}) => {
  const resolvedTheme = useResolvedTheme(theme);
  const aa = getAccessibleAccentPalette(resolvedTheme);
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const cardRef = useRef<HTMLDivElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const headingId = useId();

  const [internalStep, setInternalStep] = useState<OnboardingStep>(initialStep);
  const [internalPreset, setInternalPreset] = useState<RouterPresetId>(controlledPreset);
  const [copiedCmd, setCopiedCmd] = useState(false);
  const [discovering, setDiscovering] = useState(false);
  const [localDiscovery, setLocalDiscovery] = useState<ProviderDiscoverySummary | null>(null);

  const currentStep = controlledStep ?? internalStep;
  const activePreset = onSelectPreset ? controlledPreset : internalPreset;
  const activeDiscovery = controlledDiscovery ?? localDiscovery;

  useEffect(() => {
    const dialog = dialogRef.current;
    if (open) {
      if (typeof document !== 'undefined' && document.activeElement instanceof HTMLElement) {
        if (!dialog || !dialog.contains(document.activeElement)) {
          previousFocusRef.current = document.activeElement;
        }
      }
      if (dialog && modal) {
        if (typeof dialog.showModal === 'function') {
          if (!dialog.open) {
            try {
              dialog.showModal();
            } catch {
              dialog.setAttribute('open', '');
            }
          }
        } else {
          dialog.setAttribute('open', '');
        }
      }
      cardRef.current?.focus({ preventScroll: true });
    } else {
      if (dialog && dialog.open && typeof dialog.close === 'function') {
        dialog.close();
      }
      if (previousFocusRef.current) {
        const prev = previousFocusRef.current;
        previousFocusRef.current = null;
        restorePreviousFocus(prev);
      }
    }
    return () => {
      if (dialog && dialog.open && typeof dialog.close === 'function') {
        dialog.close();
      }
      if (open && previousFocusRef.current) {
        const prev = previousFocusRef.current;
        previousFocusRef.current = null;
        restorePreviousFocus(prev);
      }
    };
  }, [open, modal]);

  const localLlamaStatus = useMemo(
    () =>
      providerStatuses.find((s) => s.kind === 'llama-cpp' || s.providerId === 'llama-cpp-local'),
    [providerStatuses],
  );

  const setStep = (next: OnboardingStep) => {
    if (controlledStep === undefined) setInternalStep(next);
    onStepChange?.(next);
  };

  const choosePreset = (presetId: RouterPresetId) => {
    setInternalPreset(presetId);
    onSelectPreset?.(presetId);
  };

  const handleAutoDiscover = async () => {
    if (!onDiscoverProviders) return;
    setDiscovering(true);
    try {
      const result = await onDiscoverProviders();
      if (result) {
        setLocalDiscovery(result);
      }
    } finally {
      setDiscovering(false);
    }
  };

  const handleApplyRecommended = (presetId: string) => {
    onApplyRecommendedPreset?.(presetId);
    if (
      presetId === 'free-local-lfm3-omni' ||
      presetId === 'free-local-modular' ||
      presetId === 'free-cloud-turbo' ||
      presetId === 'openrouter-free' ||
      presetId === 'byok-frontier-hybrid'
    ) {
      choosePreset(presetId);
    }
  };

  const handleCopySetupCmd = () => {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(SETUP_LFM3_CMD).catch(() => {});
    }
    setCopiedCmd(true);
    setTimeout(() => setCopiedCmd(false), 1800);
  };

  if (!open) return null;

  const permRows = [
    {
      id: 'accessibility',
      label: 'OS Accessibility Control',
      detail: 'Enables fast Tier-0 semantic clicks & text input without guessing pixels.',
      granted: permissions?.accessibility ?? true,
    },
    {
      id: 'screen',
      label: 'Screen Recording',
      detail: 'Captures local 1 FPS diff-gated frames (blackout zones masked in memory).',
      granted: permissions?.screen ?? true,
    },
    {
      id: 'microphone',
      label: 'Microphone (Zero-Silent-Burn VAD)',
      detail: 'Local voice activity detection — never streams silence to any model.',
      granted: permissions?.microphone ?? true,
    },
  ];

  const keyBlackoutZones = blackoutZones.slice(0, 6);

  const card = (
    <div
      ref={cardRef}
      tabIndex={-1}
      data-skydive-theme={resolvedTheme}
      data-testid="skydive-onboarding-wizard"
      data-onboarding-step={currentStep}
      className={clsx(
        'skydive-root skydive-settings-panel',
        highContrast && 'skydive-high-contrast',
        className,
      )}
      style={{
        width: 'min(94vw, 640px)',
        maxHeight: '90vh',
        display: 'flex',
        flexDirection: 'column',
        overflow: 'hidden',
        outline: 'none',
        ...style,
      }}
    >
      {/* Header */}
      <div
        style={{
          padding: '18px 22px 14px',
          borderBottom: '1px solid var(--skydive-settings-rule)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '12px',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
          <SkydiveOrb size={40} variant="glow" activity="listening" />
          <div>
            <div style={{ fontSize: '11.5px', color: 'var(--skydive-settings-muted)' }}>
              Step {currentStep} of 3 · LibreDive Quick Setup
            </div>
            <h1
              id={headingId}
              style={{
                margin: 0,
                fontSize: '20px',
                fontWeight: 520,
                letterSpacing: '-0.02em',
                lineHeight: 1.25,
              }}
            >
              {currentStep === 1
                ? 'Choose Your AI Engine'
                : currentStep === 2
                  ? 'Permissions & Privacy'
                  : 'Ready to Dive'}
            </h1>
          </div>
        </div>

        {onClose && (
          <button
            type="button"
            onClick={onClose}
            aria-label="Close onboarding wizard"
            style={{
              width: '30px',
              height: '30px',
              borderRadius: '50%',
              border: 0,
              background: 'var(--skydive-settings-action)',
              color: 'var(--skydive-settings-text)',
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              cursor: 'pointer',
            }}
          >
            <X size={15} aria-hidden="true" />
          </button>
        )}
      </div>

      {/* Step Progress Bar */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(3, 1fr)',
          gap: '6px',
          padding: '10px 22px 0',
        }}
        aria-hidden="true"
      >
        {([1, 2, 3] as const).map((s) => (
          <div
            key={s}
            style={{
              height: '4px',
              borderRadius: '999px',
              background:
                s <= currentStep
                  ? 'var(--skydive-settings-accent)'
                  : 'var(--skydive-settings-rule)',
              transition: 'background-color 180ms ease',
            }}
          />
        ))}
      </div>

      {/* Step Content */}
      <div style={{ padding: '16px 22px 20px', overflowY: 'auto', flex: '1 1 auto' }}>
        {/* STEP 1: Choose Your Engine */}
        {currentStep === 1 && (
          <div data-testid="skydive-onboarding-step-1" style={{ display: 'grid', gap: '10px' }}>
            {(onDiscoverProviders || activeDiscovery) && (
              <div
                style={{
                  padding: '9px 12px',
                  borderRadius: '12px',
                  border: '1px solid var(--skydive-settings-rule)',
                  background: 'var(--skydive-settings-action)',
                  display: 'grid',
                  gap: '8px',
                }}
              >
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: '8px',
                    flexWrap: 'wrap',
                  }}
                >
                  <span style={{ fontSize: '12px', fontWeight: 600 }}>
                    Detect Local Runtimes &amp; Cloud Env Keys
                  </span>
                  <button
                    type="button"
                    data-testid="skydive-onboarding-auto-discover-btn"
                    disabled={discovering}
                    onClick={() => void handleAutoDiscover()}
                    className="skydive-settings-action-btn"
                    style={{ padding: '4px 10px', fontSize: '12px' }}
                  >
                    <RefreshCw size={12} aria-hidden="true" />
                    {discovering ? 'Scanning…' : 'Auto-Discover Local & Env'}
                  </button>
                </div>

                {activeDiscovery && (
                  <div
                    data-testid="skydive-onboarding-discovery-card"
                    style={{
                      padding: '8px 10px',
                      borderRadius: '10px',
                      background: 'var(--skydive-settings-bg)',
                      border: '1px solid var(--skydive-settings-rule)',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: '10px',
                      flexWrap: 'wrap',
                    }}
                  >
                    <div style={{ display: 'grid', gap: '3px', minWidth: 0 }}>
                      <div style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
                        <span style={{ fontSize: '12px', fontWeight: 620 }}>
                          {activeDiscovery.recommendedPresetLabel}
                        </span>
                        <span
                          style={{
                            fontSize: '10.5px',
                            fontWeight: 700,
                            padding: '1px 7px',
                            borderRadius: '999px',
                            background: activeDiscovery.estimatedMonthlyCostLabel.includes('$0')
                              ? aa.emeraldBg
                              : aa.indigoBg,
                            color: activeDiscovery.estimatedMonthlyCostLabel.includes('$0')
                              ? aa.emerald
                              : aa.indigo,
                          }}
                        >
                          {activeDiscovery.estimatedMonthlyCostLabel}
                        </span>
                      </div>
                      <div style={{ fontSize: '11.5px', color: 'var(--skydive-settings-muted)' }}>
                        {activeDiscovery.localRuntimes.filter((r) => r.online).length} local online ·{' '}
                        {activeDiscovery.configuredCloudEnvCount} cloud env vars detected (zero secrets shown)
                      </div>
                    </div>

                    <button
                      type="button"
                      data-testid="skydive-onboarding-apply-recommended-btn"
                      onClick={() => handleApplyRecommended(activeDiscovery.recommendedPresetId)}
                      style={{
                        flex: 'none',
                        padding: '5px 11px',
                        borderRadius: '8px',
                        border: 0,
                        background: aa.ctaBg,
                        color: '#FFFFFF',
                        fontSize: '11.5px',
                        fontWeight: 600,
                        cursor: 'pointer',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      Apply Recommended
                    </button>
                  </div>
                )}
              </div>
            )}

            {ENGINE_OPTIONS.map((opt) => {
              const selected = activePreset === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  data-testid={`skydive-onboarding-engine-${opt.id}`}
                  aria-pressed={selected}
                  onClick={() => choosePreset(opt.id)}
                  style={{
                    textAlign: 'left',
                    padding: '12px 14px',
                    borderRadius: '14px',
                    border: selected
                      ? '1.5px solid var(--skydive-settings-accent)'
                      : '1px solid var(--skydive-settings-rule)',
                    background: selected
                      ? resolvedTheme === 'dark'
                        ? 'rgba(74, 168, 255, 0.12)'
                        : 'rgba(0, 122, 255, 0.06)'
                      : 'var(--skydive-settings-action)',
                    color: 'var(--skydive-settings-text)',
                    cursor: 'pointer',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '4px',
                  }}
                >
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: '8px',
                    }}
                  >
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: '7px', fontWeight: 600 }}>
                      <Cpu size={14} aria-hidden="true" />
                      {opt.title}
                    </span>
                    <span
                      style={{
                        fontSize: '10.5px',
                        fontWeight: 700,
                        padding: '2px 8px',
                        borderRadius: '999px',
                        background: opt.costBadge.includes('FREE') ? aa.emeraldBg : aa.indigoBg,
                        color: opt.costBadge.includes('FREE') ? aa.emerald : aa.indigo,
                      }}
                    >
                      {opt.costBadge}
                    </span>
                  </div>
                  <span style={{ fontSize: '12.5px', color: 'var(--skydive-settings-muted)' }}>
                    {opt.subtitle}
                  </span>

                  {opt.id === 'free-local-lfm3-omni' && (
                    <div
                      style={{
                        marginTop: '6px',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: '8px',
                        padding: '6px 10px',
                        borderRadius: '9px',
                        background: 'var(--skydive-settings-bg)',
                        border: '1px solid var(--skydive-settings-rule)',
                        fontSize: '12px',
                      }}
                      onClick={(e) => e.stopPropagation()}
                    >
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                        <span
                          aria-hidden="true"
                          style={{
                            width: 8,
                            height: 8,
                            borderRadius: '50%',
                            background: localLlamaStatus?.ok ? '#10B981' : '#F59E0B',
                          }}
                        />
                        <span>
                          {localLlamaStatus?.ok
                            ? `llama.cpp online (${localLlamaStatus.latencyMs}ms)`
                            : 'Install & start locally:'}
                        </span>
                        <code style={{ fontFamily: 'var(--skydive-font-mono)', fontSize: '11.5px' }}>
                          {SETUP_LFM3_CMD}
                        </code>
                      </span>

                      <span
                        role="button"
                        tabIndex={0}
                        aria-label="Copy setup-lfm3.sh command"
                        onClick={handleCopySetupCmd}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            handleCopySetupCmd();
                          }
                        }}
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: '4px',
                          padding: '3px 8px',
                          borderRadius: '7px',
                          background: 'var(--skydive-settings-action)',
                          fontSize: '11.5px',
                          fontWeight: 600,
                          cursor: 'pointer',
                        }}
                      >
                        {copiedCmd ? <Check size={12} aria-hidden="true" /> : <Copy size={12} aria-hidden="true" />}
                        {copiedCmd ? 'Copied' : 'Copy'}
                      </span>
                    </div>
                  )}
                </button>
              );
            })}
          </div>
        )}

        {/* STEP 2: Permissions & Privacy */}
        {currentStep === 2 && (
          <div data-testid="skydive-onboarding-step-2" style={{ display: 'grid', gap: '14px' }}>
            <div
              style={{
                padding: '12px 14px',
                borderRadius: '14px',
                border: '1px solid var(--skydive-settings-rule)',
                background: 'var(--skydive-settings-action)',
              }}
            >
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  marginBottom: '8px',
                }}
              >
                <span style={{ fontSize: '13px', fontWeight: 600, display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                  <ShieldCheck size={15} color="#10B981" aria-hidden="true" />
                  OS Permissions Checklist
                </span>
                {onCheckPermissions && (
                  <button
                    type="button"
                    onClick={onCheckPermissions}
                    className="skydive-settings-control"
                    style={{ fontSize: '12px', padding: '3px 9px' }}
                  >
                    Re-check
                  </button>
                )}
              </div>

              {permRows.map((p) => (
                <div
                  key={p.id}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: '10px',
                    padding: '7px 0',
                    borderTop: '1px solid var(--skydive-settings-rule)',
                  }}
                >
                  <div>
                    <div style={{ fontSize: '13px', fontWeight: 540 }}>{p.label}</div>
                    <div style={{ fontSize: '11.5px', color: 'var(--skydive-settings-muted)' }}>
                      {p.detail}
                    </div>
                  </div>
                  <span
                      style={{
                        fontSize: '11px',
                        fontWeight: 650,
                        padding: '2px 8px',
                        borderRadius: '999px',
                        background: p.granted ? aa.emeraldBg : aa.amberBg,
                        color: p.granted ? aa.emerald : aa.amber,
                      }}
                  >
                    {p.granted ? 'Ready' : 'Needs Access'}
                  </span>
                </div>
              ))}
            </div>

            {/* Default On-Device Blackout Zones */}
            <div
              style={{
                padding: '12px 14px',
                borderRadius: '14px',
                border: '1px solid var(--skydive-settings-rule)',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: '6px', marginBottom: '8px' }}>
                <Lock size={14} color="#F59E0B" aria-hidden="true" />
                <span style={{ fontSize: '13px', fontWeight: 600 }}>On-Device Privacy Blackout Zones</span>
              </div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
                {keyBlackoutZones.map((zone) => (
                  <label
                    key={zone.id}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '6px',
                      padding: '4px 9px',
                      borderRadius: '999px',
                      border: '1px solid var(--skydive-settings-field)',
                      background: zone.enabled ? 'var(--skydive-settings-action)' : 'transparent',
                      fontSize: '12px',
                      cursor: 'pointer',
                    }}
                  >
                    <input
                      type="checkbox"
                      checked={zone.enabled}
                      onChange={() => onToggleBlackoutZone?.(zone.id)}
                      style={{ accentColor: '#F59E0B' }}
                    />
                    <span>{zone.label}</span>
                  </label>
                ))}
              </div>
            </div>

            {/* Zero-Silent-Burn VAD Badge */}
            <div
              data-testid="skydive-onboarding-vad-badge"
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: '10px',
                padding: '10px 14px',
                borderRadius: '12px',
                background: 'rgba(16, 185, 129, 0.1)',
                border: '1px solid rgba(16, 185, 129, 0.3)',
                fontSize: '12.5px',
              }}
            >
              <Mic size={16} color="#10B981" aria-hidden="true" />
              <span>
                <strong>Zero-Silent-Burn VAD Active:</strong> Local voice activity &amp; frame-diff
                gating ensure $0.00 cost while you think or stay silent.
              </span>
            </div>
          </div>
        )}

        {/* STEP 3: Ready to Dive */}
        {currentStep === 3 && (
          <div data-testid="skydive-onboarding-step-3" style={{ display: 'grid', gap: '14px' }}>
            {/* Hotkey Cheat-Sheet */}
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(3, minmax(0, 1fr))',
                gap: '8px',
              }}
            >
              {[
                { keys: '⌃Space', label: 'Open Skydive' },
                { keys: '⌘D', label: 'Toggle Voice / Text' },
                { keys: 'Esc × 2', label: 'Emergency Stop' },
              ].map((hk) => (
                <div
                  key={hk.keys}
                  style={{
                    padding: '10px 12px',
                    borderRadius: '12px',
                    background: 'var(--skydive-settings-action)',
                    border: '1px solid var(--skydive-settings-rule)',
                    textAlign: 'center',
                  }}
                >
                  <div
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '4px',
                      padding: '3px 9px',
                      borderRadius: '8px',
                      border: '1px solid var(--skydive-settings-field)',
                      background: 'var(--skydive-settings-bg)',
                      fontFamily: 'var(--skydive-font-mono)',
                      fontSize: '12.5px',
                      fontWeight: 650,
                    }}
                  >
                    <Keyboard size={12} aria-hidden="true" />
                    {hk.keys}
                  </div>
                  <div
                    style={{
                      marginTop: '6px',
                      fontSize: '12px',
                      color: 'var(--skydive-settings-muted)',
                    }}
                  >
                    {hk.label}
                  </div>
                </div>
              ))}
            </div>

            {/* 3 One-Click Starter Prompts */}
            <div>
              <div style={{ fontSize: '12.5px', fontWeight: 600, marginBottom: '8px' }}>
                Try a One-Click Starter Prompt
              </div>
              <div style={{ display: 'grid', gap: '8px' }}>
                {STARTER_PROMPTS.map((sp, idx) => (
                  <button
                    key={idx}
                    type="button"
                    data-testid={`skydive-starter-prompt-${idx}`}
                    onClick={() => {
                      onPickStarterPrompt?.(sp.prompt);
                      onComplete?.(activePreset);
                    }}
                    style={{
                      textAlign: 'left',
                      padding: '10px 13px',
                      borderRadius: '12px',
                      border: '1px solid var(--skydive-settings-rule)',
                      background: 'var(--skydive-settings-action)',
                      color: 'var(--skydive-settings-text)',
                      cursor: 'pointer',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: '10px',
                    }}
                  >
                    <div>
                      <div style={{ fontSize: '13px', fontWeight: 600 }}>{sp.label}</div>
                      <div style={{ fontSize: '12px', color: 'var(--skydive-settings-muted)' }}>
                        &ldquo;{sp.prompt}&rdquo;
                      </div>
                    </div>
                    <span
                      style={{
                        flex: 'none',
                        padding: '2px 8px',
                        borderRadius: '999px',
                        background: 'var(--skydive-settings-bg)',
                        border: '1px solid var(--skydive-settings-field)',
                        fontSize: '11px',
                        fontWeight: 600,
                      }}
                    >
                      {sp.modeTag}
                    </span>
                  </button>
                ))}
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Footer Navigation */}
      <div
        style={{
          padding: '12px 22px 16px',
          borderTop: '1px solid var(--skydive-settings-rule)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '10px',
        }}
      >
        {currentStep > 1 ? (
          <button
            type="button"
            className="skydive-settings-action-btn"
            onClick={() => setStep((currentStep - 1) as OnboardingStep)}
          >
            <ArrowLeft size={14} aria-hidden="true" />
            Back
          </button>
        ) : (
          <button type="button" className="skydive-settings-action-btn" onClick={onClose}>
            Skip for now
          </button>
        )}

        {currentStep < 3 ? (
          <button
            type="button"
            onClick={() => setStep((currentStep + 1) as OnboardingStep)}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '6px',
              padding: '7px 16px',
              borderRadius: '10px',
              border: 0,
              background: aa.ctaBg,
              color: '#FFFFFF',
              fontSize: '13.5px',
              fontWeight: 600,
              cursor: 'pointer',
            }}
          >
            Continue
            <ArrowRight size={14} aria-hidden="true" />
          </button>
        ) : (
          <button
            type="button"
            onClick={() => onComplete?.(activePreset)}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '6px',
              padding: '7px 16px',
              borderRadius: '10px',
              border: 0,
              background: aa.ctaBg,
              color: '#FFFFFF',
              fontSize: '13.5px',
              fontWeight: 600,
              cursor: 'pointer',
            }}
          >
            <Sparkles size={14} aria-hidden="true" />
            Start Using LibreDive
          </button>
        )}
      </div>
    </div>
  );

  if (!modal) return card;

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={headingId}
      className="skydive-native-dialog"
      onClick={(e) => {
        if (e.target === dialogRef.current) onClose?.();
      }}
      onCancel={(e) => {
        e.preventDefault();
        onClose?.();
      }}
    >
      {card}
    </dialog>
  );
};
