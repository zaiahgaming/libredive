import React, { useEffect, useId, useRef, useState } from 'react';
import clsx from 'clsx';
import {
  Check,
  ChevronDown,
  ChevronRight,
  CircleDot,
  Clock,
  Download,
  Globe,
  Mic,
  Monitor,
  Play,
  Plus,
  RotateCcw,
  Shield,
  Sparkles,
  Terminal,
  Trash2,
  Wrench,
  X,
} from 'lucide-react';
import type { SafetyRiskLevel } from '@libredive/shared';
import {
  getAccessibleAccentPalette,
  restorePreviousFocus,
  useResolvedTheme,
  type ResolvedTheme,
  type SkydiveThemeInput,
} from '../utils/theme.js';

export type DrawerTabId = 'routines' | 'timeline' | 'tools';

export interface RoutineSummaryItem {
  id: string;
  name: string;
  description: string;
  voiceTrigger?: string;
  stepCount: number;
  builtIn?: boolean;
  lastRunAtMs?: number;
}

export interface RoutineTemplateItem {
  id: string;
  name: string;
  description: string;
  mode: 'guide' | 'act';
  category?: string;
  voiceTrigger?: string;
  safetyLabel?: string;
  stepCount?: number;
  installed?: boolean;
}

export interface CompiledRoutinePreviewStep {
  description: string;
  risk: SafetyRiskLevel;
  requiresConfirmation?: boolean;
}

export interface CompiledRoutinePreview {
  name: string;
  description: string;
  voiceTrigger?: string;
  steps: readonly CompiledRoutinePreviewStep[];
}

export interface TimelineStepLatency {
  vadMs: number;
  prefillMs: number;
  modelMs: number;
  groundMs: number;
  actMs: number;
}

export interface TimelineStepItem {
  id: string;
  timestampMs: number;
  actionLabel: string;
  status: 'executed' | 'blocked' | 'guided' | 'undone';
  providerLabel: string;
  modelId: string;
  latency: TimelineStepLatency;
  costUsd: number;
  safetyVerdict: 'allowed' | 'confirmed' | 'blocked' | 'guide';
  undoable?: boolean;
}

export interface McpServerSummary {
  id: string;
  name: string;
  transport: 'stdio' | 'http';
  commandOrUrl: string;
  status: 'connected' | 'connecting' | 'disconnected' | 'error';
  toolCount: number;
  error?: string;
}

export interface McpToolSummary {
  name: string;
  serverName: string;
  description: string;
  risk: SafetyRiskLevel;
}

export interface BrowserBridgeStatusSummary {
  connected: boolean;
  activeUrl?: string;
  domElementCount?: number;
  redactedFieldCount?: number;
}

export interface DisplayTopologySummary {
  id: string;
  label?: string;
  width: number;
  height: number;
  scaleFactor: number;
  primary?: boolean;
}

export interface SkydiveTimelineDrawerProps {
  /** Closed by default so the Skydive HUD stays 100% uncluttered. */
  open?: boolean;
  initialTab?: DrawerTabId;
  activeTab?: DrawerTabId;
  routines?: readonly RoutineSummaryItem[];
  /** Optional curated starter routine templates shelf inside Routines tab. */
  routineTemplates?: readonly RoutineTemplateItem[];
  timeline?: readonly TimelineStepItem[];
  mcpServers?: readonly McpServerSummary[];
  mcpTools?: readonly McpToolSummary[];
  shellFastPathEnabled?: boolean;
  shellWorkspaceRoot?: string;
  isRecordingRoutine?: boolean;
  /** Optional compiled natural-language routine preview shown in Routines tab. */
  compiledRoutinePreview?: CompiledRoutinePreview | null;
  /** Whether a routine compilation request is currently in flight. */
  isCompilingRoutine?: boolean;
  /** Active Per-App Smart Profile badge shown in Timeline tab (e.g. "Photo Studio · Fast · Auto-Profile"). */
  activeProfileName?: string | null;
  /** Live Chrome MV3 Companion Extension bridge status shown in Tools & MCP tab. */
  browserBridgeStatus?: BrowserBridgeStatusSummary;
  /** Detected multi-monitor display topology shown in Tools & MCP tab. */
  displays?: readonly DisplayTopologySummary[];
  theme?: SkydiveThemeInput;
  highContrast?: boolean;
  positioning?: 'fixed' | 'relative';

  onClose?: () => void;
  onTabChange?: (tab: DrawerTabId) => void;
  onRunRoutine?: (id: string) => void;
  onDeleteRoutine?: (id: string) => void;
  onToggleRecordRoutine?: () => void;
  onInstallRoutineTemplate?: (templateId: string) => void;
  onCompileRoutine?: (description: string) => void;
  onSaveCompiledRoutine?: (preview: CompiledRoutinePreview) => void;
  onDismissCompiledPreview?: () => void;
  onUndoLastStep?: () => void;
  onExportTimeline?: () => void;
  onExportSession?: () => void;
  onInvokeTool?: (toolName: string) => void;
  className?: string;
  style?: React.CSSProperties;
}

const DRAWER_TABS: ReadonlyArray<{ id: DrawerTabId; label: string; icon: React.ReactNode }> = [
  { id: 'routines', label: 'Routines', icon: <Play size={13} aria-hidden="true" /> },
  { id: 'timeline', label: 'Timeline', icon: <Clock size={13} aria-hidden="true" /> },
  { id: 'tools', label: 'Tools & MCP', icon: <Wrench size={13} aria-hidden="true" /> },
];

function getRiskColors(level: SafetyRiskLevel, theme: ResolvedTheme): { bg: string; fg: string } {
  const aa = getAccessibleAccentPalette(theme);
  switch (level) {
    case 'low':
      return { bg: aa.emeraldBg, fg: aa.emerald };
    case 'medium':
      return { bg: aa.amberBg, fg: aa.amber };
    case 'high':
      return { bg: aa.orangeBg, fg: aa.orange };
    case 'critical':
      return { bg: aa.dangerBg, fg: aa.danger };
  }
}

function getVerdictBadge(
  verdict: TimelineStepItem['safetyVerdict'],
  theme: ResolvedTheme,
): { label: string; color: string; bg: string } {
  const aa = getAccessibleAccentPalette(theme);
  switch (verdict) {
    case 'allowed':
      return { label: 'ALLOWED', color: aa.emerald, bg: aa.emeraldBg };
    case 'confirmed':
      return { label: 'CONFIRMED', color: aa.blue, bg: aa.blueBg };
    case 'blocked':
      return { label: 'BLOCKED', color: aa.danger, bg: aa.dangerBg };
    case 'guide':
      return { label: 'GUIDE', color: aa.violet, bg: aa.violetBg };
  }
}

/**
 * Discreet Frosted Liquid Glass Slide-Over Drawer (closed by default) for:
 * - Routines (saved/built-in macros, NL Routine Compiler, Starter Library, 1-click Run, Record Session, voice trigger badge)
 * - Timeline (active Smart Profile pill, VAD->Act latency waterfall, $0.00 cost, Undo Last, .libredive-session.json export)
 * - Tools & MCP (Chrome MV3 Extension status, multi-monitor topology, stdio/HTTP MCP servers, tools + risk badges, Sandboxed Shell)
 */
export const SkydiveTimelineDrawer: React.FC<SkydiveTimelineDrawerProps> = ({
  open = false,
  initialTab = 'routines',
  activeTab: controlledTab,
  routines = [],
  routineTemplates = [],
  timeline = [],
  mcpServers = [],
  mcpTools = [],
  shellFastPathEnabled = true,
  shellWorkspaceRoot = '~/workspace',
  isRecordingRoutine = false,
  compiledRoutinePreview = null,
  isCompilingRoutine = false,
  activeProfileName = null,
  browserBridgeStatus,
  displays = [],
  theme = 'system',
  highContrast = false,
  positioning = 'fixed',
  onClose,
  onTabChange,
  onRunRoutine,
  onDeleteRoutine,
  onToggleRecordRoutine,
  onInstallRoutineTemplate,
  onCompileRoutine,
  onSaveCompiledRoutine,
  onDismissCompiledPreview,
  onUndoLastStep,
  onExportTimeline,
  onExportSession,
  onInvokeTool,
  className,
  style,
}) => {
  const resolvedTheme = useResolvedTheme(theme);
  const aa = getAccessibleAccentPalette(resolvedTheme);
  const tabPrefix = useId();
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const drawerRef = useRef<HTMLElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const [internalTab, setInternalTab] = useState<DrawerTabId>(initialTab);
  const [compileInput, setCompileInput] = useState('');
  const [starterLibraryOpen, setStarterLibraryOpen] = useState(true);
  const currentTab = controlledTab ?? internalTab;

  useEffect(() => {
    if (open) {
      if (typeof document !== 'undefined' && document.activeElement instanceof HTMLElement) {
        if (!drawerRef.current || !drawerRef.current.contains(document.activeElement)) {
          previousFocusRef.current = document.activeElement;
        }
      }
    } else if (previousFocusRef.current) {
      const prev = previousFocusRef.current;
      previousFocusRef.current = null;
      restorePreviousFocus(prev);
    }
    return () => {
      if (open && previousFocusRef.current) {
        const prev = previousFocusRef.current;
        previousFocusRef.current = null;
        restorePreviousFocus(prev);
      }
    };
  }, [open]);

  useEffect(() => {
    if (!open || !onClose || typeof window === 'undefined') return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const setTab = (next: DrawerTabId) => {
    if (controlledTab === undefined) setInternalTab(next);
    onTabChange?.(next);
  };

  const handleTabKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>, idx: number) => {
    let targetIdx: number | null = null;
    if (e.key === 'ArrowRight') {
      targetIdx = (idx + 1) % DRAWER_TABS.length;
    } else if (e.key === 'ArrowLeft') {
      targetIdx = (idx - 1 + DRAWER_TABS.length) % DRAWER_TABS.length;
    } else if (e.key === 'Home') {
      targetIdx = 0;
    } else if (e.key === 'End') {
      targetIdx = DRAWER_TABS.length - 1;
    }
    if (targetIdx === null) return;
    e.preventDefault();
    const target = DRAWER_TABS[targetIdx];
    if (target) {
      setTab(target.id);
      tabRefs.current[targetIdx]?.focus();
    }
  };

  const containerStyle: React.CSSProperties =
    positioning === 'fixed'
      ? {
          position: 'fixed',
          top: '68px',
          right: '16px',
          bottom: '16px',
          width: 'min(92vw, 420px)',
          zIndex: 9960,
        }
      : {
          position: 'relative',
          width: 'min(100%, 420px)',
          maxHeight: '640px',
        };

  return (
    <aside
      ref={drawerRef}
      aria-label="LibreDive Routines, Timeline, and MCP Inspector"
      data-skydive-theme={resolvedTheme}
      data-testid="skydive-timeline-drawer"
      className={clsx(
        'skydive-root skydive-animate-enter',
        highContrast && 'skydive-high-contrast',
        className,
      )}
      style={{
        ...containerStyle,
        display: 'flex',
        flexDirection: 'column',
        borderRadius: '18px',
        overflow: 'hidden',
        background:
          resolvedTheme === 'dark' ? 'rgba(22, 24, 30, 0.9)' : 'rgba(248, 250, 254, 0.92)',
        backdropFilter: 'blur(26px) saturate(185%)',
        WebkitBackdropFilter: 'blur(26px) saturate(185%)',
        border:
          resolvedTheme === 'dark'
            ? '1px solid rgba(255, 255, 255, 0.14)'
            : '1px solid rgba(15, 23, 42, 0.12)',
        boxShadow:
          resolvedTheme === 'dark'
            ? '0 24px 64px rgba(0, 0, 0, 0.5)'
            : '0 20px 48px rgba(15, 23, 42, 0.18)',
        color: 'var(--skydive-settings-text)',
        fontFamily: 'var(--skydive-font-sans)',
        ...style,
      }}
    >
      {/* Header */}
      <div
        style={{
          padding: '14px 16px 10px',
          borderBottom: '1px solid var(--skydive-settings-rule)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '8px',
        }}
      >
        <span style={{ fontSize: '14.5px', fontWeight: 600, letterSpacing: '-0.015em' }}>
          LibreDive Inspector
        </span>
        {onClose && (
          <button
            type="button"
            onClick={onClose}
            aria-label="Close inspector drawer"
            style={{
              width: '26px',
              height: '26px',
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
            <X size={14} aria-hidden="true" />
          </button>
        )}
      </div>

      {/* 3-Tab Strip */}
      <div
        role="tablist"
        aria-label="Inspector sections"
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(3, 1fr)',
          gap: '4px',
          padding: '8px 12px',
          borderBottom: '1px solid var(--skydive-settings-rule)',
        }}
      >
        {DRAWER_TABS.map((tab, idx) => {
          const selected = currentTab === tab.id;
          return (
            <button
              key={tab.id}
              ref={(el) => {
                tabRefs.current[idx] = el;
              }}
              id={`${tabPrefix}-tab-${tab.id}`}
              role="tab"
              type="button"
              tabIndex={selected ? 0 : -1}
              aria-selected={selected}
              aria-controls={selected ? `${tabPrefix}-panel-${tab.id}` : undefined}
              onClick={() => setTab(tab.id)}
              onKeyDown={(e) => handleTabKeyDown(e, idx)}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: '5px',
                padding: '6px 8px',
                borderRadius: '9px',
                border: 0,
                background: selected ? 'var(--skydive-settings-action)' : 'transparent',
                color: selected ? 'var(--skydive-settings-text)' : 'var(--skydive-settings-muted)',
                fontSize: '12.5px',
                fontWeight: selected ? 600 : 500,
                cursor: 'pointer',
              }}
            >
              {tab.icon}
              {tab.label}
            </button>
          );
        })}
      </div>

      {/* Panel Body */}
      <div
        role="tabpanel"
        id={`${tabPrefix}-panel-${currentTab}`}
        aria-labelledby={`${tabPrefix}-tab-${currentTab}`}
        style={{
          padding: '12px 14px 20px',
          overflowY: 'auto',
          flex: '1 1 auto',
        }}
      >
        {/* TAB 1: ROUTINES */}
        {currentTab === 'routines' && (
          <div data-testid="skydive-drawer-routines" style={{ display: 'grid', gap: '10px' }}>
            {/* Natural-Language Routine Compiler */}
            <div
              data-testid="skydive-routine-compiler"
              style={{
                padding: '10px 12px',
                borderRadius: '12px',
                background: 'var(--skydive-settings-action)',
                border: '1px solid var(--skydive-settings-rule)',
                display: 'grid',
                gap: '7px',
              }}
            >
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: '6px',
                  fontSize: '12px',
                  fontWeight: 620,
                }}
              >
                <Sparkles size={13} color="#007AFF" aria-hidden="true" />
                <span>Compile from English</span>
              </div>
              <div style={{ display: 'flex', gap: '6px' }}>
                <input
                  type="text"
                  aria-label="Compile routine from English"
                  placeholder="e.g. Open Photo Studio, boost warmth, click Export"
                  value={compileInput}
                  onChange={(e) => setCompileInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && compileInput.trim()) {
                      e.preventDefault();
                      onCompileRoutine?.(compileInput.trim());
                    }
                  }}
                  className="skydive-settings-control"
                  style={{
                    flex: '1 1 auto',
                    minWidth: 0,
                    fontSize: '12px',
                    padding: '5px 9px',
                    cursor: 'text',
                  }}
                />
                <button
                  type="button"
                  data-testid="skydive-compile-routine-btn"
                  disabled={isCompilingRoutine}
                  onClick={() => {
                    const desc = compileInput.trim();
                    if (!desc) return;
                    onCompileRoutine?.(desc);
                  }}
                  style={{
                    flex: 'none',
                    height: '30px',
                    padding: '0 10px',
                    borderRadius: '9px',
                    border: 0,
                    background: aa.ctaBg,
                    color: '#FFFFFF',
                    fontSize: '11.5px',
                    fontWeight: 600,
                    whiteSpace: 'nowrap',
                    cursor: isCompilingRoutine ? 'wait' : 'pointer',
                  }}
                >
                  {isCompilingRoutine ? 'Compiling…' : 'Compile & Preview'}
                </button>
              </div>

              {/* Compiled Routine Steps + SafetyGate Preview */}
              {compiledRoutinePreview && (
                <div
                  data-testid="skydive-compiled-preview"
                  style={{
                    marginTop: '4px',
                    padding: '9px 10px',
                    borderRadius: '10px',
                    background: 'var(--skydive-settings-bg)',
                    border: '1px solid var(--skydive-settings-field)',
                    display: 'grid',
                    gap: '6px',
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '6px' }}>
                    <span style={{ fontSize: '12.5px', fontWeight: 620 }}>
                      {compiledRoutinePreview.name}
                    </span>
                    <span style={{ fontSize: '10.5px', color: 'var(--skydive-settings-muted)' }}>
                      {compiledRoutinePreview.steps.length} steps
                    </span>
                  </div>
                  <div style={{ display: 'grid', gap: '4px' }}>
                    {compiledRoutinePreview.steps.map((step, stepIdx) => {
                      const riskStyle = getRiskColors(step.risk, resolvedTheme);
                      return (
                        <div
                          key={stepIdx}
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            gap: '6px',
                            fontSize: '11.5px',
                          }}
                        >
                          <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                            {stepIdx + 1}. {step.description}
                          </span>
                          <span
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: '3px',
                              whiteSpace: 'nowrap',
                              flexShrink: 0,
                              fontSize: '9.5px',
                              fontWeight: 700,
                              padding: '1px 6px',
                              borderRadius: '999px',
                              background: riskStyle.bg,
                              color: riskStyle.fg,
                            }}
                          >
                            <Shield size={9} aria-hidden="true" />
                            {step.requiresConfirmation ? 'CONFIRM' : step.risk.toUpperCase()}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '6px', marginTop: '2px' }}>
                    {onDismissCompiledPreview && (
                      <button
                        type="button"
                        onClick={onDismissCompiledPreview}
                        className="skydive-settings-action-btn"
                        style={{ fontSize: '11.5px', padding: '4px 9px' }}
                      >
                        Dismiss
                      </button>
                    )}
                    <button
                      type="button"
                      data-testid="skydive-save-compiled-routine-btn"
                      onClick={() => {
                        onSaveCompiledRoutine?.(compiledRoutinePreview);
                        setCompileInput('');
                      }}
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '4px',
                        padding: '4px 10px',
                        borderRadius: '8px',
                        border: 0,
                        background: aa.ctaEmeraldBg,
                        color: '#FFFFFF',
                        fontSize: '11.5px',
                        fontWeight: 600,
                        cursor: 'pointer',
                      }}
                    >
                      <Check size={12} aria-hidden="true" />
                      Save Routine
                    </button>
                  </div>
                </div>
              )}
            </div>

            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span style={{ fontSize: '12px', color: 'var(--skydive-settings-muted)' }}>
                {routines.length} saved routines
              </span>
              <button
                type="button"
                onClick={onToggleRecordRoutine}
                className="skydive-settings-action-btn"
                style={{
                  fontSize: '12px',
                  padding: '5px 10px',
                  color: isRecordingRoutine ? aa.danger : undefined,
                }}
              >
                <CircleDot size={13} aria-hidden="true" />
                {isRecordingRoutine ? 'Stop Recording' : 'Record Session'}
              </button>
            </div>

            {routines.length === 0 ? (
              <div
                style={{
                  padding: '20px 12px',
                  textAlign: 'center',
                  fontSize: '12.5px',
                  color: 'var(--skydive-settings-muted)',
                }}
              >
                No routines recorded yet. Click &ldquo;Record Session&rdquo; to save a reusable workflow.
              </div>
            ) : (
              routines.map((rt) => (
                <div
                  key={rt.id}
                  data-testid={`skydive-routine-${rt.id}`}
                  style={{
                    padding: '10px 12px',
                    borderRadius: '12px',
                    background: 'var(--skydive-settings-action)',
                    border: '1px solid var(--skydive-settings-rule)',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '6px',
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: '8px' }}>
                    <div style={{ minWidth: 0 }}>
                      <div style={{ fontSize: '13.5px', fontWeight: 600 }}>{rt.name}</div>
                      <div style={{ fontSize: '12px', color: 'var(--skydive-settings-muted)' }}>
                        {rt.description}
                      </div>
                    </div>
                    <div style={{ display: 'inline-flex', alignItems: 'center', gap: '5px', flexShrink: 0 }}>
                      <button
                        type="button"
                        onClick={() => onRunRoutine?.(rt.id)}
                        style={{
                          height: '28px',
                          padding: '0 10px',
                          borderRadius: '8px',
                          border: 0,
                          background: aa.ctaBg,
                          color: '#FFFFFF',
                          fontSize: '12px',
                          fontWeight: 600,
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: '4px',
                          cursor: 'pointer',
                        }}
                      >
                        <Play size={11} fill="currentColor" aria-hidden="true" />
                        Run
                      </button>
                      {!rt.builtIn && onDeleteRoutine && (
                        <button
                          type="button"
                          onClick={() => onDeleteRoutine(rt.id)}
                          aria-label={`Delete routine ${rt.name}`}
                          style={{
                            width: '28px',
                            height: '28px',
                            borderRadius: '8px',
                            border: 0,
                            background: 'transparent',
                            color: 'var(--skydive-settings-danger)',
                            display: 'inline-flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            cursor: 'pointer',
                          }}
                        >
                          <Trash2 size={13} aria-hidden="true" />
                        </button>
                      )}
                    </div>
                  </div>

                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap', fontSize: '11px' }}>
                    <span style={{ color: 'var(--skydive-settings-muted)' }}>{rt.stepCount} steps</span>
                    {rt.voiceTrigger && (
                      <span
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: '4px',
                          padding: '1px 7px',
                          borderRadius: '999px',
                          background: 'var(--skydive-settings-bg)',
                          border: '1px solid var(--skydive-settings-field)',
                        }}
                      >
                        <Mic size={10} aria-hidden="true" />
                        &ldquo;{rt.voiceTrigger}&rdquo;
                      </span>
                    )}
                  </div>
                </div>
              ))
            )}

            {/* Optional Curated Starter Routine Templates Shelf */}
            {routineTemplates.length > 0 && (
              <div
                data-testid="skydive-starter-library"
                style={{
                  marginTop: '4px',
                  padding: '10px 12px',
                  borderRadius: '12px',
                  border: '1px solid var(--skydive-settings-rule)',
                  background: 'var(--skydive-settings-action)',
                  display: 'grid',
                  gap: '8px',
                }}
              >
                <button
                  type="button"
                  data-testid="skydive-starter-library-toggle"
                  aria-expanded={starterLibraryOpen}
                  onClick={() => setStarterLibraryOpen((prev) => !prev)}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    width: '100%',
                    border: 0,
                    background: 'transparent',
                    color: 'var(--skydive-settings-text)',
                    padding: 0,
                    fontSize: '12.5px',
                    fontWeight: 620,
                    cursor: 'pointer',
                    textAlign: 'left',
                  }}
                >
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                    {starterLibraryOpen ? (
                      <ChevronDown size={14} aria-hidden="true" />
                    ) : (
                      <ChevronRight size={14} aria-hidden="true" />
                    )}
                    Starter Library ({routineTemplates.length})
                  </span>
                  <span style={{ fontSize: '11px', fontWeight: 500, color: 'var(--skydive-settings-muted)' }}>
                    1-Click Install
                  </span>
                </button>

                {starterLibraryOpen && (
                  <div style={{ display: 'grid', gap: '6px' }}>
                    {routineTemplates.map((tpl) => {
                      const isGuide = tpl.mode === 'guide';
                      return (
                        <div
                          key={tpl.id}
                          data-testid={`skydive-starter-template-${tpl.id}`}
                          style={{
                            padding: '8px 10px',
                            borderRadius: '10px',
                            background: 'var(--skydive-settings-bg)',
                            border: '1px solid var(--skydive-settings-rule)',
                            display: 'flex',
                            justifyContent: 'space-between',
                            alignItems: 'center',
                            gap: '8px',
                          }}
                        >
                          <div style={{ minWidth: 0, display: 'grid', gap: '2px' }}>
                            <div style={{ display: 'inline-flex', alignItems: 'center', gap: '5px', flexWrap: 'wrap' }}>
                              <span style={{ fontSize: '12.5px', fontWeight: 600 }}>{tpl.name}</span>
                              <span
                                style={{
                                  fontSize: '9.5px',
                                  fontWeight: 700,
                                  padding: '1px 6px',
                                  borderRadius: '999px',
                                  background: isGuide ? aa.violetBg : aa.emeraldBg,
                                  color: isGuide ? aa.violet : aa.emerald,
                                  whiteSpace: 'nowrap',
                                }}
                              >
                                {isGuide ? 'GUIDE' : 'ACT'}
                              </span>
                            </div>
                            <div style={{ fontSize: '11px', color: 'var(--skydive-settings-muted)' }}>
                              {tpl.description}
                            </div>
                          </div>

                          <button
                            type="button"
                            data-testid={`skydive-install-template-${tpl.id}`}
                            disabled={tpl.installed}
                            onClick={() => onInstallRoutineTemplate?.(tpl.id)}
                            style={{
                              flex: 'none',
                              height: '26px',
                              padding: '0 9px',
                              borderRadius: '8px',
                              border: tpl.installed ? '1px solid var(--skydive-settings-field)' : 0,
                              background: tpl.installed ? 'var(--skydive-settings-action)' : aa.ctaBg,
                              color: tpl.installed ? aa.emerald : '#FFFFFF',
                              fontSize: '11.5px',
                              fontWeight: 600,
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: '4px',
                              cursor: tpl.installed ? 'default' : 'pointer',
                              whiteSpace: 'nowrap',
                            }}
                          >
                            {tpl.installed ? (
                              <>
                                <Check size={11} aria-hidden="true" />
                                Installed
                              </>
                            ) : (
                              <>
                                <Plus size={11} aria-hidden="true" />
                                Install
                              </>
                            )}
                          </button>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {/* TAB 2: TIMELINE */}
        {currentTab === 'timeline' && (
          <div data-testid="skydive-drawer-timeline" style={{ display: 'grid', gap: '10px' }}>
            {/* Active Per-App Smart Profile Pill */}
            {activeProfileName && (
              <div
                data-testid="skydive-active-profile-pill"
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '6px',
                  padding: '5px 10px',
                  borderRadius: '999px',
                  background:
                    resolvedTheme === 'dark'
                      ? 'rgba(74, 168, 255, 0.14)'
                      : 'rgba(0, 122, 255, 0.08)',
                  border: '1px solid rgba(0, 122, 255, 0.28)',
                  color: 'var(--skydive-settings-text)',
                  fontSize: '11.5px',
                  fontWeight: 580,
                  justifySelf: 'start',
                }}
              >
                <Sparkles size={12} color={aa.ctaBg} aria-hidden="true" />
                <span>{activeProfileName}</span>
              </div>
            )}

            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
              <span style={{ fontSize: '12px', color: 'var(--skydive-settings-muted)' }}>
                {timeline.length} steps logged
              </span>
              <div style={{ display: 'inline-flex', alignItems: 'center', gap: '5px', flexWrap: 'wrap' }}>
                <button
                  type="button"
                  data-testid="skydive-export-session-btn"
                  onClick={() => (onExportSession ? onExportSession() : onExportTimeline?.())}
                  className="skydive-settings-action-btn"
                  style={{ fontSize: '11px', padding: '4px 8px' }}
                >
                  <Download size={11} aria-hidden="true" />
                  Export .libredive-session.json
                </button>
                <button
                  type="button"
                  onClick={onUndoLastStep}
                  disabled={timeline.length === 0}
                  className="skydive-settings-action-btn"
                  style={{ fontSize: '11px', padding: '4px 8px' }}
                >
                  <RotateCcw size={11} aria-hidden="true" />
                  Undo Last
                </button>
              </div>
            </div>

            {timeline.length === 0 ? (
              <div
                style={{
                  padding: '20px 12px',
                  textAlign: 'center',
                  fontSize: '12.5px',
                  color: 'var(--skydive-settings-muted)',
                }}
              >
                Action ledger is empty. Every act, guide step, and safety check will appear here.
              </div>
            ) : (
              timeline.map((step) => {
                const totalMs =
                  step.latency.vadMs +
                  step.latency.prefillMs +
                  step.latency.modelMs +
                  step.latency.groundMs +
                  step.latency.actMs;
                const verdict = getVerdictBadge(step.safetyVerdict, resolvedTheme);
                return (
                  <div
                    key={step.id}
                    data-testid={`skydive-timeline-step-${step.id}`}
                    style={{
                      padding: '10px 12px',
                      borderRadius: '12px',
                      background: 'var(--skydive-settings-action)',
                      border: '1px solid var(--skydive-settings-rule)',
                      opacity: step.status === 'undone' ? 0.58 : 1,
                    }}
                  >
                    <div
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        gap: '6px',
                      }}
                    >
                      <span
                        style={{
                          fontSize: '13px',
                          fontWeight: 580,
                          textDecoration: step.status === 'undone' ? 'line-through' : 'none',
                        }}
                      >
                        {step.actionLabel}
                      </span>
                      <span
                        style={{
                          fontSize: '10px',
                          fontWeight: 700,
                          padding: '1px 6px',
                          borderRadius: '999px',
                          color: verdict.color,
                          background: verdict.bg,
                          whiteSpace: 'nowrap',
                          flexShrink: 0,
                        }}
                      >
                        {verdict.label}
                      </span>
                    </div>

                    <div
                      style={{
                        marginTop: '4px',
                        display: 'flex',
                        justifyContent: 'space-between',
                        fontSize: '11px',
                        color: 'var(--skydive-settings-muted)',
                      }}
                    >
                      <span>{step.providerLabel}</span>
                      <span style={{ fontWeight: 600, color: step.costUsd === 0 ? aa.emerald : undefined }}>
                        {step.costUsd === 0 ? '$0.00' : `$${step.costUsd.toFixed(4)}`} · {totalMs}ms
                      </span>
                    </div>

                    {/* Latency Waterfall Bar (VAD -> Prefill -> Model -> Ground -> Act) */}
                    <div
                      title={`VAD ${step.latency.vadMs}ms · Prefill ${step.latency.prefillMs}ms · Model ${step.latency.modelMs}ms · Ground ${step.latency.groundMs}ms · Act ${step.latency.actMs}ms`}
                      style={{
                        marginTop: '7px',
                        display: 'flex',
                        height: '6px',
                        borderRadius: '999px',
                        overflow: 'hidden',
                        gap: '1.5px',
                      }}
                    >
                      <span style={{ flexGrow: Math.max(1, step.latency.vadMs), background: '#38BDF8' }} />
                      <span style={{ flexGrow: Math.max(1, step.latency.prefillMs), background: '#818CF8' }} />
                      <span style={{ flexGrow: Math.max(1, step.latency.modelMs), background: '#007AFF' }} />
                      <span style={{ flexGrow: Math.max(1, step.latency.groundMs), background: '#10B981' }} />
                      <span style={{ flexGrow: Math.max(1, step.latency.actMs), background: '#F59E0B' }} />
                    </div>
                  </div>
                );
              })
            )}
          </div>
        )}

        {/* TAB 3: TOOLS & MCP */}
        {currentTab === 'tools' && (
          <div data-testid="skydive-drawer-tools" style={{ display: 'grid', gap: '12px' }}>
            {/* Chrome MV3 Companion Extension Status Badge */}
            <div
              data-testid="skydive-browser-bridge-card"
              style={{
                padding: '10px 12px',
                borderRadius: '12px',
                border: '1px solid var(--skydive-settings-rule)',
                background: browserBridgeStatus?.connected
                  ? 'rgba(0, 122, 255, 0.08)'
                  : 'var(--skydive-settings-action)',
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }}>
                <span style={{ fontSize: '12.5px', fontWeight: 620, display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                  <Globe size={14} aria-hidden="true" />
                  Chrome MV3 Companion
                </span>
                <span
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '5px',
                    fontSize: '10.5px',
                    fontWeight: 700,
                    whiteSpace: 'nowrap',
                    color: browserBridgeStatus?.connected ? aa.emerald : 'var(--skydive-settings-muted)',
                  }}
                >
                  <span
                    aria-hidden="true"
                    style={{
                      width: '7px',
                      height: '7px',
                      borderRadius: '50%',
                      background: browserBridgeStatus?.connected ? '#10B981' : '#71717A',
                    }}
                  />
                  {browserBridgeStatus?.connected ? 'CONNECTED' : 'DISCONNECTED'}
                </span>
              </div>
              <div style={{ marginTop: '4px', fontSize: '11.5px', color: 'var(--skydive-settings-muted)' }}>
                {browserBridgeStatus?.connected ? (
                  <>
                    <strong>{browserBridgeStatus.domElementCount ?? 0}</strong> DOM elements ·{' '}
                    <strong>{browserBridgeStatus.redactedFieldCount ?? 0}</strong> fields redacted
                    locally
                  </>
                ) : (
                  'Load apps/chrome-extension/dist for 0.4ms DOM grounding & privacy blackout curtain.'
                )}
              </div>
            </div>

            {/* Multi-Monitor Display Topology Badge */}
            <div
              data-testid="skydive-displays-card"
              style={{
                padding: '10px 12px',
                borderRadius: '12px',
                border: '1px solid var(--skydive-settings-rule)',
                background: 'var(--skydive-settings-action)',
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '6px' }}>
                <span style={{ fontSize: '12.5px', fontWeight: 620, display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                  <Monitor size={14} aria-hidden="true" />
                  Display Topology
                </span>
                <span style={{ fontSize: '11px', fontWeight: 600, color: 'var(--skydive-settings-muted)' }}>
                  {displays.length > 0 ? `${displays.length} ${displays.length === 1 ? 'display' : 'displays'}` : '1 display'}
                </span>
              </div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '5px' }}>
                {(displays.length > 0
                  ? displays
                  : [{ id: 'primary', label: 'Primary', width: 1440, height: 900, scaleFactor: 2, primary: true }]
                ).map((d) => (
                  <span
                    key={d.id}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '5px',
                      padding: '2px 8px',
                      borderRadius: '999px',
                      background: 'var(--skydive-settings-bg)',
                      border: '1px solid var(--skydive-settings-field)',
                      fontSize: '11px',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    <span>{d.label ?? d.id}</span>
                    <span style={{ color: 'var(--skydive-settings-muted)' }}>
                      {d.width}×{d.height} @{d.scaleFactor}x
                    </span>
                  </span>
                ))}
              </div>
            </div>

            {/* Sandboxed Shell Fast-Path Status */}
            <div
              data-testid="skydive-shell-fastpath-card"
              style={{
                padding: '10px 12px',
                borderRadius: '12px',
                border: '1px solid var(--skydive-settings-rule)',
                background: shellFastPathEnabled
                  ? 'rgba(16, 185, 129, 0.08)'
                  : 'var(--skydive-settings-action)',
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span style={{ fontSize: '12.5px', fontWeight: 620, display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                  <Terminal size={14} aria-hidden="true" />
                  Sandboxed Shell Fast-Path
                </span>
                <span
                  style={{
                    fontSize: '10.5px',
                    fontWeight: 700,
                    color: shellFastPathEnabled ? aa.emerald : 'var(--skydive-settings-muted)',
                  }}
                >
                  {shellFastPathEnabled ? 'ACTIVE (60× FASTER)' : 'DISABLED'}
                </span>
              </div>
              <div style={{ marginTop: '4px', fontSize: '11.5px', color: 'var(--skydive-settings-muted)' }}>
                Workspace jail: <code>{shellWorkspaceRoot}</code> · Env keys scrubbed · SafetyGate enforced
              </div>
            </div>

            {/* Connected MCP Servers */}
            <div>
              <div style={{ fontSize: '12px', fontWeight: 600, marginBottom: '6px' }}>
                Connected MCP Servers ({mcpServers.length})
              </div>
              <div style={{ display: 'grid', gap: '6px' }}>
                {mcpServers.length === 0 ? (
                  <div style={{ fontSize: '12px', color: 'var(--skydive-settings-muted)' }}>
                    No MCP servers configured. Add one in Settings → Tools &amp; MCP.
                  </div>
                ) : (
                  mcpServers.map((srv) => (
                    <div
                      key={srv.id}
                      data-testid={`skydive-mcp-server-${srv.id}`}
                      style={{
                        padding: '8px 10px',
                        borderRadius: '10px',
                        background: 'var(--skydive-settings-action)',
                        border: '1px solid var(--skydive-settings-rule)',
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        gap: '8px',
                      }}
                    >
                      <div style={{ minWidth: 0 }}>
                        <div style={{ fontSize: '12.5px', fontWeight: 600, display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                          <span
                            aria-hidden="true"
                            style={{
                              width: '7px',
                              height: '7px',
                              borderRadius: '50%',
                              background:
                                srv.status === 'connected'
                                  ? '#10B981'
                                  : srv.status === 'error'
                                    ? '#EF4444'
                                    : '#F59E0B',
                            }}
                          />
                          {srv.name}
                        </div>
                        <div
                          style={{
                            fontSize: '11px',
                            color: 'var(--skydive-settings-muted)',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {srv.transport.toUpperCase()} · {srv.commandOrUrl}
                        </div>
                      </div>
                      <span style={{ fontSize: '11px', fontWeight: 600, whiteSpace: 'nowrap' }}>
                        {srv.toolCount} tools
                      </span>
                    </div>
                  ))
                )}
              </div>
            </div>

            {/* Discovered Tool List with Risk Badges */}
            <div>
              <div style={{ fontSize: '12px', fontWeight: 600, marginBottom: '6px' }}>
                Available Tools ({mcpTools.length})
              </div>
              <div style={{ display: 'grid', gap: '6px' }}>
                {mcpTools.map((tool) => {
                  const riskStyle = getRiskColors(tool.risk, resolvedTheme);
                  return (
                    <div
                      key={tool.name}
                      data-testid={`skydive-mcp-tool-${tool.name}`}
                      style={{
                        padding: '8px 10px',
                        borderRadius: '10px',
                        border: '1px solid var(--skydive-settings-rule)',
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        gap: '8px',
                      }}
                    >
                      <div style={{ minWidth: 0 }}>
                        <div style={{ fontSize: '12px', fontWeight: 600, fontFamily: 'var(--skydive-font-mono)' }}>
                          {tool.name}
                        </div>
                        <div style={{ fontSize: '11px', color: 'var(--skydive-settings-muted)' }}>
                          {tool.description}
                        </div>
                      </div>
                      <div style={{ display: 'inline-flex', alignItems: 'center', gap: '5px', flexShrink: 0 }}>
                        <span
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: '3px',
                            whiteSpace: 'nowrap',
                            flexShrink: 0,
                            fontSize: '10px',
                            fontWeight: 700,
                            padding: '2px 6px',
                            borderRadius: '999px',
                            background: riskStyle.bg,
                            color: riskStyle.fg,
                          }}
                        >
                          <Shield size={9} aria-hidden="true" />
                          {tool.risk.toUpperCase()}
                        </span>
                        {onInvokeTool && (
                          <button
                            type="button"
                            onClick={() => onInvokeTool(tool.name)}
                            className="skydive-settings-control"
                            style={{ fontSize: '11px', padding: '2px 7px' }}
                          >
                            Test
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        )}
      </div>
    </aside>
  );
};
