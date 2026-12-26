import React, { useEffect, useId, useRef } from 'react';
import clsx from 'clsx';
import { Keyboard, MousePointer2, ShieldAlert, X } from 'lucide-react';
import { SkydiveGlyph } from './SkydiveOrb.js';
import { formatShortcutDisplay } from './SkydiveSettingsPanel.js';
import {
  restorePreviousFocus,
  useResolvedTheme,
  type SkydiveThemeInput,
} from '../utils/theme.js';

export interface ShortcutCheatsheetItem {
  id: string;
  keys: string;
  label: string;
  description: string;
  category: 'core' | 'safety' | 'navigation';
}

export interface SkydiveShortcutCheatsheetProps {
  open: boolean;
  /** Render inside native Top-Layer modal <dialog> (default true) or inline card (false). */
  modal?: boolean;
  /** Current configured Open Skydive shortcut (defaults to "Control+Space" -> "⌃Space"). */
  openShortcut?: string;
  theme?: SkydiveThemeInput;
  highContrast?: boolean;
  onClose?: () => void;
  className?: string;
  style?: React.CSSProperties;
}

/**
 * Sleek Apple Liquid Glass Keyboard Shortcut Cheatsheet Modal.
 * Uses native `<dialog>` with `showModal()` (zero HTML `open` attribute) and
 * clean Escape / backdrop-click dismissal with WCAG focus restoration.
 */
export const SkydiveShortcutCheatsheet: React.FC<SkydiveShortcutCheatsheetProps> = ({
  open,
  modal = true,
  openShortcut = 'Control+Space',
  theme = 'system',
  highContrast = false,
  onClose,
  className,
  style,
}) => {
  const resolvedTheme = useResolvedTheme(theme);
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const cardRef = useRef<HTMLDivElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const headingId = useId();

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

  if (!open) return null;

  const items: readonly ShortcutCheatsheetItem[] = [
    {
      id: 'open-skydive',
      keys: formatShortcutDisplay(openShortcut),
      label: 'Open / Toggle Skydive',
      description: 'Summon or dismiss the floating Liquid Glass HUD bar anywhere.',
      category: 'core',
    },
    {
      id: 'toggle-voice',
      keys: '⌘D',
      label: 'Toggle Voice ↔ Text',
      description: 'Switch seamlessly between live 16 kHz voice and keyboard control.',
      category: 'core',
    },
    {
      id: 'emergency-stop',
      keys: 'Esc × 2',
      label: '<15ms Emergency Stop',
      description: 'Immediately aborts actions, cuts audio (<5ms), and releases held keys.',
      category: 'safety',
    },
    {
      id: 'mouse-takeover',
      keys: 'Mouse Move',
      label: 'Physical Human Takeover',
      description: 'Moving your physical mouse >24px immediately pauses autonomous control.',
      category: 'safety',
    },
    {
      id: 'open-settings',
      keys: '⌘,',
      label: 'Skydive Settings',
      description: 'Configure providers, mouse/model speed, privacy blackouts, and MCP.',
      category: 'navigation',
    },
    {
      id: 'open-cheatsheet',
      keys: '⌘/',
      label: 'Shortcut Cheatsheet',
      description: 'Open or close this keyboard & safety reference modal.',
      category: 'navigation',
    },
  ];

  const card = (
    <div
      ref={cardRef}
      tabIndex={-1}
      data-skydive-theme={resolvedTheme}
      data-testid="skydive-shortcut-cheatsheet"
      className={clsx(
        'skydive-root skydive-settings-panel',
        highContrast && 'skydive-high-contrast',
        className,
      )}
      style={{
        width: 'min(94vw, 540px)',
        maxHeight: '88vh',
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
          padding: '16px 20px 12px',
          borderBottom: '1px solid var(--skydive-settings-rule)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '10px',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
          <span
            style={{
              width: '30px',
              height: '30px',
              borderRadius: '9px',
              background: 'var(--skydive-settings-action)',
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              color: 'var(--skydive-settings-text)',
            }}
          >
            <SkydiveGlyph size={18} />
          </span>
          <div>
            <div style={{ fontSize: '11px', color: 'var(--skydive-settings-muted)' }}>
              LibreDive Controls &amp; Safety
            </div>
            <h1
              id={headingId}
              style={{
                margin: 0,
                fontSize: '19px',
                fontWeight: 500,
                letterSpacing: '-0.02em',
                lineHeight: 1.2,
              }}
            >
              Keyboard Shortcuts
            </h1>
          </div>
        </div>

        {onClose && (
          <button
            type="button"
            onClick={onClose}
            aria-label="Close keyboard shortcuts"
            style={{
              width: '28px',
              height: '28px',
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

      {/* Shortcut Rows */}
      <div style={{ padding: '10px 20px 18px', overflowY: 'auto' }}>
        {items.map((item) => (
          <div
            key={item.id}
            data-testid={`skydive-shortcut-item-${item.id}`}
            className="skydive-settings-row"
            style={{ padding: '11px 0' }}
          >
            <div style={{ minWidth: 0, paddingRight: '12px' }}>
              <div
                style={{
                  fontWeight: 540,
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '6px',
                }}
              >
                {item.category === 'safety' ? (
                  item.id === 'mouse-takeover' ? (
                    <MousePointer2 size={13} color="#F59E0B" aria-hidden="true" />
                  ) : (
                    <ShieldAlert size={13} color="#EF4444" aria-hidden="true" />
                  )
                ) : (
                  <Keyboard size={13} color="var(--skydive-settings-muted)" aria-hidden="true" />
                )}
                <span>{item.label}</span>
              </div>
              <small className="skydive-settings-subtext">{item.description}</small>
            </div>

            <kbd
              style={{
                flex: 'none',
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                minWidth: '58px',
                padding: '4px 10px',
                borderRadius: '9px',
                border: '1px solid var(--skydive-settings-field)',
                background: 'var(--skydive-settings-action)',
                color: 'var(--skydive-settings-text)',
                fontFamily: 'var(--skydive-font-mono)',
                fontSize: '12px',
                fontWeight: 620,
                whiteSpace: 'nowrap',
              }}
            >
              {item.keys}
            </kbd>
          </div>
        ))}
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
