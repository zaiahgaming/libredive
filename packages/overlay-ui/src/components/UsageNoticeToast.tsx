import React, { useEffect } from 'react';
import clsx from 'clsx';
import { AlertTriangle, Info, Mic, Square, X } from 'lucide-react';
import type { UsageNotice } from '@libredive/shared';
import { SKYDIVE_MOTION } from '@libredive/shared';
import { useResolvedTheme, type SkydiveThemeInput } from '../utils/theme.js';

export interface UsageNoticeToastProps {
  notice: UsageNotice | null;
  theme?: SkydiveThemeInput;
  /** Positioning mode: 'fixed' anchors cleanly under the top-center HUD pill. */
  positioning?: 'fixed' | 'relative';
  onDismiss?: (id: string) => void;
  onContinue?: (id: string) => void;
  onResumeVoice?: (id: string) => void;
  onStop?: (id: string) => void;
  className?: string;
  style?: React.CSSProperties;
}

/**
 * Authentic OpenAI Skydive Usage Notices:
 * 1. Non-blocking translucent glass toast pill (auto-dismisses after 20s)
 * 2. 50% Allowance Mandatory-Pause Card with Continue (Enter), Mic (⌘D), and Stop
 * 3. Warning / Out-of-Usage Error notice beneath bar
 */
export const UsageNoticeToast: React.FC<UsageNoticeToastProps> = ({
  notice,
  theme = 'system',
  positioning = 'relative',
  onDismiss,
  onContinue,
  onResumeVoice,
  onStop,
  className,
  style,
}) => {
  const resolvedTheme = useResolvedTheme(theme);

  const isMandatoryPause = Boolean(
    notice && (notice.level === 'pause-50' || notice.requiresContinue),
  );

  // 20-second auto-dismiss for non-blocking notices
  useEffect(() => {
    if (!notice || isMandatoryPause || !onDismiss) return;
    const ms = notice.autoDismissMs ?? SKYDIVE_MOTION.usageNoticeAutoDismissMs;
    const timer = setTimeout(() => onDismiss(notice.id), ms);
    return () => clearTimeout(timer);
  }, [notice, isMandatoryPause, onDismiss]);

  // Keyboard shortcuts for mandatory 50% pause card (Enter = Continue, Cmd/Ctrl+D = Voice, Esc = Stop)
  useEffect(() => {
    if (!notice || !isMandatoryPause || typeof window === 'undefined') return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        onContinue?.(notice.id);
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'd') {
        e.preventDefault();
        onResumeVoice?.(notice.id);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        onStop?.(notice.id);
      }
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [notice, isMandatoryPause, onContinue, onResumeVoice, onStop]);

  if (!notice) return null;

  const wrapperPos: React.CSSProperties =
    positioning === 'fixed'
      ? {
          position: 'fixed',
          top: '76px',
          left: '50%',
          transform: 'translateX(-50%)',
          zIndex: 9985,
        }
      : { position: 'relative' };

  const accentColor =
    notice.level === 'error'
      ? '#EF4444'
      : notice.level === 'warning' || notice.level === 'pause-50'
        ? '#F59E0B'
        : '#007AFF';

  if (isMandatoryPause) {
    return (
      <div data-skydive-theme={resolvedTheme} className="skydive-root" style={wrapperPos}>
        <div
          data-testid="skydive-usage-pause-card"
          role="alertdialog"
          aria-label="Usage allowance pause"
          className={clsx('skydive-animate-enter', className)}
          style={{
            width: 'min(92vw, 376px)',
            padding: '14px 16px',
            borderRadius: '18px',
            background:
              resolvedTheme === 'dark' ? 'rgba(28, 30, 36, 0.92)' : 'rgba(248, 250, 253, 0.95)',
            backdropFilter: 'blur(24px) saturate(180%)',
            WebkitBackdropFilter: 'blur(24px) saturate(180%)',
            border: `1.5px solid rgba(245, 158, 11, 0.55)`,
            boxShadow: '0 12px 36px rgba(0, 0, 0, 0.22)',
            color: resolvedTheme === 'dark' ? '#F4F4F5' : '#111820',
            fontFamily: 'var(--skydive-font-sans)',
            ...style,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'flex-start', gap: '10px' }}>
            <AlertTriangle
              size={18}
              color="#F59E0B"
              style={{ flexShrink: 0, marginTop: '2px' }}
              aria-hidden="true"
            />
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontSize: '13.5px', fontWeight: 600, lineHeight: 1.35 }}>
                {notice.message}
              </div>
              {notice.percentUsed !== undefined && (
                <div
                  style={{
                    marginTop: '6px',
                    height: '4px',
                    borderRadius: '999px',
                    background:
                      resolvedTheme === 'dark' ? 'rgba(255,255,255,0.12)' : 'rgba(17,24,32,0.1)',
                    overflow: 'hidden',
                  }}
                >
                  <div
                    style={{
                      width: `${Math.min(100, Math.max(0, notice.percentUsed))}%`,
                      height: '100%',
                      background: '#F59E0B',
                      borderRadius: '999px',
                    }}
                  />
                </div>
              )}
            </div>
          </div>

          <div
            style={{
              marginTop: '12px',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'flex-end',
              gap: '8px',
            }}
          >
            <button
              type="button"
              onClick={() => onStop?.(notice.id)}
              style={{
                height: '30px',
                padding: '0 12px',
                borderRadius: '999px',
                border: '1px solid var(--skydive-settings-field)',
                background: 'transparent',
                color: 'inherit',
                fontSize: '12.5px',
                fontWeight: 550,
                display: 'inline-flex',
                alignItems: 'center',
                gap: '5px',
                cursor: 'pointer',
              }}
            >
              <Square size={10} fill="currentColor" aria-hidden="true" />
              Stop
            </button>

            {onResumeVoice && (
              <button
                type="button"
                onClick={() => onResumeVoice(notice.id)}
                aria-label="Resume with voice (Command D)"
                style={{
                  height: '30px',
                  padding: '0 10px',
                  borderRadius: '999px',
                  border: '1px solid var(--skydive-settings-field)',
                  background:
                    resolvedTheme === 'dark' ? 'rgba(255,255,255,0.08)' : 'rgba(17,24,32,0.06)',
                  color: 'inherit',
                  fontSize: '12.5px',
                  fontWeight: 550,
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '4px',
                  cursor: 'pointer',
                }}
              >
                <Mic size={13} aria-hidden="true" />
                ⌘D
              </button>
            )}

            <button
              type="button"
              onClick={() => onContinue?.(notice.id)}
              style={{
                height: '30px',
                padding: '0 14px',
                borderRadius: '999px',
                border: 0,
                background: '#007AFF',
                color: '#FFFFFF',
                fontSize: '12.5px',
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              Continue
            </button>
          </div>
        </div>
      </div>
    );
  }

  // Non-blocking translucent glass notice pill (20s auto-dismiss)
  const durationMs = notice.autoDismissMs ?? SKYDIVE_MOTION.usageNoticeAutoDismissMs;

  return (
    <div data-skydive-theme={resolvedTheme} className="skydive-root" style={wrapperPos}>
      <div
        data-testid="skydive-usage-toast"
        role={notice.level === 'error' ? 'alert' : 'status'}
        aria-live={notice.level === 'error' ? 'assertive' : 'polite'}
        className={clsx('skydive-animate-enter', className)}
        style={{
          position: 'relative',
          display: 'inline-flex',
          alignItems: 'center',
          gap: '8px',
          height: '30px',
          padding: '0 10px 0 12px',
          borderRadius: '999px',
          overflow: 'hidden',
          background:
            resolvedTheme === 'dark' ? 'rgba(32, 34, 40, 0.88)' : 'rgba(244, 246, 250, 0.9)',
          backdropFilter: 'blur(20px) saturate(175%)',
          WebkitBackdropFilter: 'blur(20px) saturate(175%)',
          border: `1px solid ${
            notice.level === 'error'
              ? 'rgba(239, 68, 68, 0.45)'
              : notice.level === 'warning'
                ? 'rgba(245, 158, 11, 0.45)'
                : resolvedTheme === 'dark'
                  ? 'rgba(255, 255, 255, 0.16)'
                  : 'rgba(17, 24, 32, 0.12)'
          }`,
          boxShadow: '0 6px 20px rgba(15, 22, 36, 0.16)',
          color: resolvedTheme === 'dark' ? '#F4F4F5' : '#1D1D1F',
          fontFamily: 'var(--skydive-font-sans)',
          fontSize: '12.5px',
          fontWeight: 520,
          whiteSpace: 'nowrap',
          ...style,
        }}
      >
        {notice.level === 'error' || notice.level === 'warning' ? (
          <AlertTriangle size={13} color={accentColor} aria-hidden="true" />
        ) : (
          <Info size={13} color={accentColor} aria-hidden="true" />
        )}
        <span>{notice.message}</span>
        {onDismiss && (
          <button
            type="button"
            onClick={() => onDismiss(notice.id)}
            aria-label="Dismiss usage notice"
            style={{
              width: '18px',
              height: '18px',
              borderRadius: '50%',
              border: 0,
              background: 'transparent',
              color: 'inherit',
              opacity: 0.65,
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              cursor: 'pointer',
              padding: 0,
            }}
          >
            <X size={11} aria-hidden="true" />
          </button>
        )}
        {/* Subtle 20s countdown hairline */}
        <span
          aria-hidden="true"
          style={{
            position: 'absolute',
            left: 0,
            right: 0,
            bottom: 0,
            height: '2px',
            background: accentColor,
            opacity: 0.45,
            transformOrigin: 'left center',
            animation: `skydive-toast-progress ${durationMs}ms linear forwards`,
          }}
        />
      </div>
    </div>
  );
};
