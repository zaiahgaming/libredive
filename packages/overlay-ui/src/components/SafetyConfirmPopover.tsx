import React, { useEffect, useId, useMemo, useRef } from 'react';
import clsx from 'clsx';
import { Ban, Check, ShieldAlert, ShieldCheck, X } from 'lucide-react';
import type {
  ComputerAction,
  SafetyConfirmDecision,
  SafetyConfirmRequest,
  SafetyRiskLevel,
} from '@libredive/shared';
import { SKYDIVE_DIMENSIONS } from '@libredive/shared';
import {
  getAccessibleAccentPalette,
  restorePreviousFocus,
  useResolvedTheme,
  type ResolvedTheme,
  type SkydiveThemeInput,
} from '../utils/theme.js';

export interface SafetyConfirmPopoverProps {
  request: SafetyConfirmRequest | null;
  theme?: SkydiveThemeInput;
  /** Use native modal <dialog> top-layer when true (default true), or inline card for previews. */
  modal?: boolean;
  onDecision?: (decision: SafetyConfirmDecision) => void;
  /** Optional callback to add the matched pattern or element to the user's Never List. */
  onAddToNeverList?: (pattern: string, request: SafetyConfirmRequest) => void;
  className?: string;
  style?: React.CSSProperties;
}

function getRiskStyle(
  level: SafetyRiskLevel,
  theme: ResolvedTheme,
): { label: string; bg: string; border: string; text: string } {
  const aa = getAccessibleAccentPalette(theme);
  switch (level) {
    case 'low':
      return { label: 'LOW', bg: aa.emeraldBg, border: 'rgba(16, 185, 129, 0.4)', text: aa.emerald };
    case 'medium':
      return { label: 'MEDIUM', bg: aa.amberBg, border: 'rgba(245, 158, 11, 0.44)', text: aa.amber };
    case 'high':
      return { label: 'HIGH', bg: aa.orangeBg, border: 'rgba(249, 115, 22, 0.48)', text: aa.orange };
    case 'critical':
      return { label: 'CRITICAL', bg: aa.dangerBg, border: 'rgba(239, 68, 68, 0.5)', text: aa.danger };
  }
}

export function formatActionPreview(action: ComputerAction): string {
  switch (action.kind) {
    case 'click':
      return action.targetDescription
        ? `click "${action.targetDescription}"`
        : `click (${action.x ?? '?'}, ${action.y ?? '?'})`;
    case 'type':
      return `type "${action.text.slice(0, 80)}${action.text.length > 80 ? '…' : ''}"`;
    case 'key':
      return `hotkey ${action.combo}`;
    case 'open_url':
      return `open_url ${action.url}`;
    case 'focus_app':
      return `focus_app ${action.appName}`;
    case 'drag':
      return `drag (${action.startX},${action.startY}) → (${action.endX},${action.endY})`;
    default:
      return `${action.kind}${action.intent ? `: ${action.intent}` : ''}`;
  }
}

/**
 * Deterministic Safety Confirmation Popover (`ConfirmWindow` / Web Sandbox modal).
 * Uses native `<dialog>` with `showModal()` per Modern Web Guidance, with safe `autoFocus`
 * on the non-destructive "Deny" button and clean keyboard Enter / Escape support.
 */
export const SafetyConfirmPopover: React.FC<SafetyConfirmPopoverProps> = ({
  request,
  theme = 'system',
  modal = true,
  onDecision,
  onAddToNeverList,
  className,
  style,
}) => {
  const resolvedTheme = useResolvedTheme(theme);
  const aa = getAccessibleAccentPalette(resolvedTheme);
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const denyBtnRef = useRef<HTMLButtonElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const titleId = useId();
  const descId = useId();

  useEffect(() => {
    const dialog = dialogRef.current;
    if (request) {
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
      denyBtnRef.current?.focus({ preventScroll: true });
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
      if (request && previousFocusRef.current) {
        const prev = previousFocusRef.current;
        previousFocusRef.current = null;
        restorePreviousFocus(prev);
      }
    };
  }, [request, modal]);

  // Keyboard support (Enter approves, Escape denies)
  useEffect(() => {
    if (!request || typeof window === 'undefined') return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onDecision?.({ requestId: request.id, decision: 'deny', source: 'keyboard' });
      } else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        onDecision?.({ requestId: request.id, decision: 'approve', source: 'keyboard' });
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [request, onDecision]);

  const previewText = useMemo(
    () => (request ? formatActionPreview(request.action) : ''),
    [request],
  );

  if (!request) return null;

  const risk = getRiskStyle(request.riskLevel, resolvedTheme);
  const neverPattern = request.targetElementLabel || request.matchedRule || previewText;

  const card = (
    <div
      data-skydive-theme={resolvedTheme}
      data-testid="skydive-safety-confirm-card"
      data-risk-level={request.riskLevel}
      className={clsx('skydive-root skydive-animate-enter', className)}
      style={{
        width: `min(94vw, ${Math.max(SKYDIVE_DIMENSIONS.confirmWindow.widthPx, 412)}px)`,
        borderRadius: '20px',
        padding: '18px 20px',
        background:
          resolvedTheme === 'dark'
            ? 'linear-gradient(180deg, rgba(32, 34, 41, 0.94) 0%, rgba(22, 24, 29, 0.96) 100%)'
            : 'linear-gradient(180deg, rgba(255, 255, 255, 0.92) 0%, rgba(244, 247, 252, 0.95) 100%)',
        backdropFilter: 'blur(28px) saturate(185%)',
        WebkitBackdropFilter: 'blur(28px) saturate(185%)',
        border: `1.5px solid ${risk.border}`,
        boxShadow:
          resolvedTheme === 'dark'
            ? '0 24px 64px rgba(0, 0, 0, 0.56), inset 0 1px 0 rgba(255, 255, 255, 0.14)'
            : '0 20px 56px rgba(15, 23, 42, 0.22), inset 0 1px 0 rgba(255, 255, 255, 0.92)',
        color: resolvedTheme === 'dark' ? '#F4F4F5' : '#111820',
        fontFamily: 'var(--skydive-font-sans)',
        ...style,
      }}
    >
      {/* Header Row: Shield Icon + Risk Badge + Target App */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '10px',
          marginBottom: '10px',
        }}
      >
        <div style={{ display: 'inline-flex', alignItems: 'center', gap: '8px' }}>
          <span
            style={{
              width: '28px',
              height: '28px',
              borderRadius: '9px',
              background: risk.bg,
              border: `1px solid ${risk.border}`,
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              color: risk.text,
            }}
          >
            <ShieldAlert size={16} aria-hidden="true" />
          </span>
          <span
            data-testid="skydive-risk-pill"
            style={{
              padding: '2px 8px',
              borderRadius: '999px',
              background: risk.bg,
              border: `1px solid ${risk.border}`,
              color: risk.text,
              fontSize: '11px',
              fontWeight: 700,
              letterSpacing: '0.05em',
            }}
          >
            {risk.label} RISK
          </span>
          {request.targetApp && (
            <span
              style={{
                fontSize: '12px',
                color: resolvedTheme === 'dark' ? '#A1A1AA' : '#52525B',
                fontWeight: 500,
              }}
            >
              in {request.targetApp}
            </span>
          )}
        </div>

        <button
          type="button"
          onClick={() =>
            onDecision?.({ requestId: request.id, decision: 'deny', source: 'click' })
          }
          aria-label="Deny and close confirmation"
          style={{
            width: '26px',
            height: '26px',
            borderRadius: '50%',
            border: 0,
            background: 'transparent',
            color: resolvedTheme === 'dark' ? '#A1A1AA' : '#666666',
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            cursor: 'pointer',
          }}
        >
          <X size={15} aria-hidden="true" />
        </button>
      </div>

      {/* Main Heading & Description */}
      <h1
        id={titleId}
        style={{
          margin: 0,
          fontSize: '16.5px',
          fontWeight: 620,
          letterSpacing: '-0.015em',
          lineHeight: 1.3,
        }}
      >
        {request.title}
      </h1>
      <p
        id={descId}
        style={{
          margin: '6px 0 0',
          fontSize: '13.5px',
          lineHeight: 1.45,
          color: resolvedTheme === 'dark' ? '#D4D4D8' : '#3F3F46',
        }}
      >
        {request.description}
      </p>

      {/* Monospaced Action Preview Snippet */}
      <div
        data-testid="skydive-action-preview"
        style={{
          marginTop: '12px',
          padding: '8px 11px',
          borderRadius: '10px',
          background:
            resolvedTheme === 'dark' ? 'rgba(0, 0, 0, 0.38)' : 'rgba(15, 23, 42, 0.05)',
          border:
            resolvedTheme === 'dark'
              ? '1px solid rgba(255, 255, 255, 0.1)'
              : '1px solid rgba(15, 23, 42, 0.08)',
          fontFamily: 'var(--skydive-font-mono)',
          fontSize: '12px',
          lineHeight: 1.4,
          overflowX: 'auto',
          whiteSpace: 'nowrap',
        }}
      >
        {previewText}
      </div>

      <div
        style={{
          marginTop: '6px',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '10px',
          fontSize: '11.5px',
          color: resolvedTheme === 'dark' ? '#A1A1AA' : '#666666',
        }}
      >
        <span
          title={request.matchedRule}
          data-testid="skydive-matched-rule"
          style={{
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
            minWidth: 0,
            flex: '1 1 auto',
          }}
        >
          Rule: {request.matchedRule}
        </span>
        <span style={{ flex: 'none', whiteSpace: 'nowrap' }}>Deterministic Safety Gate</span>
      </div>

      {/* Action Buttons: Deny (safe default autofocus) / Add to Never List / Approve (primary blue) */}
      <div
        style={{
          marginTop: '16px',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '8px',
          flexWrap: 'wrap',
        }}
      >
        <button
          type="button"
          onClick={() => {
            onAddToNeverList?.(neverPattern, request);
            onDecision?.({ requestId: request.id, decision: 'deny', source: 'click' });
          }}
          style={{
            height: '34px',
            padding: '0 11px',
            borderRadius: '10px',
            border: '1px solid transparent',
            background:
              resolvedTheme === 'dark' ? 'rgba(239, 68, 68, 0.14)' : 'rgba(180, 35, 48, 0.08)',
            color: resolvedTheme === 'dark' ? '#FCA5A5' : '#B42330',
            fontSize: '12.5px',
            fontWeight: 560,
            display: 'inline-flex',
            alignItems: 'center',
            gap: '5px',
            cursor: 'pointer',
          }}
        >
          <Ban size={13} aria-hidden="true" />
          Add to Never List
        </button>

        <div style={{ display: 'inline-flex', alignItems: 'center', gap: '8px', marginLeft: 'auto' }}>
          <button
            ref={denyBtnRef}
            type="button"
            autoFocus
            onClick={() =>
              onDecision?.({ requestId: request.id, decision: 'deny', source: 'click' })
            }
            style={{
              height: '34px',
              padding: '0 14px',
              borderRadius: '10px',
              border: '1px solid var(--skydive-settings-field)',
              background:
                resolvedTheme === 'dark' ? 'rgba(255, 255, 255, 0.08)' : 'rgba(17, 24, 32, 0.06)',
              color: 'inherit',
              fontSize: '13px',
              fontWeight: 560,
              cursor: 'pointer',
            }}
          >
            Deny
          </button>

          <button
            type="button"
            onClick={() =>
              onDecision?.({ requestId: request.id, decision: 'approve', source: 'click' })
            }
            style={{
              height: '34px',
              padding: '0 16px',
              borderRadius: '10px',
              border: 0,
              background: aa.ctaBg,
              color: '#FFFFFF',
              fontSize: '13px',
              fontWeight: 600,
              display: 'inline-flex',
              alignItems: 'center',
              gap: '5px',
              cursor: 'pointer',
              boxShadow: '0 2px 10px rgba(0, 122, 255, 0.35)',
            }}
          >
            <Check size={14} strokeWidth={2.5} aria-hidden="true" />
            Approve
          </button>
        </div>
      </div>

      {/* Optional subtle secondary button for non-critical session allow */}
      {request.riskLevel !== 'critical' && (
        <div style={{ marginTop: '8px', textAlign: 'right' }}>
          <button
            type="button"
            onClick={() =>
              onDecision?.({
                requestId: request.id,
                decision: 'always-allow-session',
                source: 'click',
              })
            }
            style={{
              border: 0,
              background: 'transparent',
              color: resolvedTheme === 'dark' ? '#93C5FD' : '#0066CC',
              fontSize: '11.5px',
              fontWeight: 520,
              cursor: 'pointer',
              display: 'inline-flex',
              alignItems: 'center',
              gap: '4px',
              padding: '2px 0',
            }}
          >
            <ShieldCheck size={12} aria-hidden="true" />
            Allow similar actions this session
          </button>
        </div>
      )}
    </div>
  );

  if (!modal) {
    return card;
  }

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      aria-describedby={descId}
      className="skydive-native-dialog"
      onCancel={(e) => {
        e.preventDefault();
        onDecision?.({ requestId: request.id, decision: 'deny', source: 'keyboard' });
      }}
    >
      {card}
    </dialog>
  );
};
