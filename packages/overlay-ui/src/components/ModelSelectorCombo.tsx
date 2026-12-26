import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Check, ChevronDown } from 'lucide-react';

export interface ModelSelectorComboProps {
  value: string;
  options: readonly string[];
  ariaLabel: string;
  placeholder?: string;
  onChange: (modelId: string) => void;
}

/**
 * Crisp, click-to-open, searchable model selector combobox replacing Chromium's
 * clunky native `<datalist>` (which hides other models whenever an input already has a value).
 * - Shows ALL models on click/chevron even with a model already selected.
 * - Filters live while typing without spamming `onChange` per keystroke.
 * - Commits only on option click, Enter, or blur.
 * - Stops `Escape` propagation while open so parent dialogs stay open.
 */
export const ModelSelectorCombo: React.FC<ModelSelectorComboProps> = ({
  value,
  options,
  ariaLabel,
  placeholder = 'Select or type model ID',
  onChange,
}) => {
  const listId = useId();
  const rootRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const blurTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(value);
  const [filterMode, setFilterMode] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);

  const clearBlurTimer = () => {
    if (blurTimerRef.current !== null) {
      clearTimeout(blurTimerRef.current);
      blurTimerRef.current = null;
    }
  };

  useEffect(() => () => clearBlurTimer(), []);

  useEffect(() => {
    setDraft(value);
    if (!open) setFilterMode(false);
  }, [value, open]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        clearBlurTimer();
        setOpen(false);
        setFilterMode(false);
        setActiveIndex(-1);
        const trimmed = draft.trim();
        if (trimmed && trimmed !== value) {
          onChange(trimmed);
        } else {
          setDraft(value);
        }
      }
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    return () => document.removeEventListener('pointerdown', onPointerDown, true);
  }, [draft, onChange, open, value]);

  const dedupedOptions = useMemo(() => {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const opt of options) {
      if (opt && !seen.has(opt)) {
        seen.add(opt);
        out.push(opt);
      }
    }
    return out;
  }, [options]);

  const visibleOptions = useMemo(() => {
    if (!filterMode) return dedupedOptions;
    const q = draft.trim().toLowerCase();
    if (!q) return dedupedOptions;
    return dedupedOptions.filter((opt) => opt.toLowerCase().includes(q));
  }, [dedupedOptions, draft, filterMode]);

  const commit = (next: string) => {
    clearBlurTimer();
    const trimmed = next.trim();
    if (trimmed) {
      setDraft(trimmed);
      if (trimmed !== value) {
        onChange(trimmed);
      }
    } else {
      setDraft(value);
    }
    setOpen(false);
    setFilterMode(false);
    setActiveIndex(-1);
  };

  const showCustomOption =
    draft.trim().length > 0 && !dedupedOptions.includes(draft.trim());

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Escape') {
      if (open) {
        e.preventDefault();
        e.stopPropagation();
        clearBlurTimer();
        setOpen(false);
        setFilterMode(false);
        setDraft(value);
        setActiveIndex(-1);
      }
      return;
    }

    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (!open) {
        setOpen(true);
        setFilterMode(false);
        setActiveIndex(0);
      } else {
        setActiveIndex((prev) =>
          visibleOptions.length === 0 ? -1 : Math.min(visibleOptions.length - 1, prev + 1),
        );
      }
      return;
    }

    if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (open) {
        setActiveIndex((prev) => Math.max(0, prev - 1));
      }
      return;
    }

    if (e.key === 'Enter') {
      e.preventDefault();
      if (open && activeIndex >= 0 && visibleOptions[activeIndex]) {
        commit(visibleOptions[activeIndex]!);
      } else {
        commit(draft);
      }
    }
  };

  return (
    <div ref={rootRef} style={{ position: 'relative', width: '100%' }}>
      <input
        ref={inputRef}
        type="text"
        role="combobox"
        aria-label={ariaLabel}
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-autocomplete="list"
        aria-activedescendant={
          open && activeIndex >= 0 && visibleOptions[activeIndex]
            ? `${listId}-opt-${activeIndex}`
            : undefined
        }
        value={draft}
        placeholder={placeholder}
        title={draft}
        onFocus={() => {
          clearBlurTimer();
          setOpen(true);
          setFilterMode(false);
          setActiveIndex(-1);
        }}
        onClick={() => {
          clearBlurTimer();
          setOpen(true);
          setFilterMode(false);
        }}
        onChange={(e) => {
          setDraft(e.target.value);
          setFilterMode(true);
          setOpen(true);
          setActiveIndex(-1);
        }}
        onKeyDown={handleKeyDown}
        onBlur={() => {
          // Delay briefly so option pointerdown/click fires before blur closes menu.
          clearBlurTimer();
          const currentDraft = draft;
          blurTimerRef.current = setTimeout(() => {
            blurTimerRef.current = null;
            if (
              rootRef.current &&
              typeof document !== 'undefined' &&
              rootRef.current.contains(document.activeElement)
            ) {
              return;
            }
            const trimmed = currentDraft.trim();
            if (trimmed && trimmed !== value) {
              onChange(trimmed);
            } else {
              setDraft(value);
            }
            setOpen(false);
            setFilterMode(false);
            setActiveIndex(-1);
          }, 120);
        }}
        className="skydive-settings-control"
        style={{
          width: '100%',
          boxSizing: 'border-box',
          cursor: 'text',
          fontSize: '12.5px',
          paddingRight: '28px',
          textOverflow: 'ellipsis',
        }}
      />
      <button
        type="button"
        tabIndex={-1}
        aria-label={`Toggle ${ariaLabel} menu`}
        onPointerDown={(e) => {
          e.preventDefault();
          setOpen((prev) => {
            const next = !prev;
            if (next) {
              setFilterMode(false);
              setActiveIndex(-1);
              inputRef.current?.focus();
            }
            return next;
          });
        }}
        style={{
          position: 'absolute',
          right: '2px',
          top: '50%',
          transform: 'translateY(-50%)',
          width: '24px',
          height: '24px',
          border: 0,
          background: 'transparent',
          color: 'var(--skydive-settings-muted)',
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          cursor: 'pointer',
          padding: 0,
        }}
      >
        <ChevronDown
          size={14}
          aria-hidden="true"
          style={{
            transform: open ? 'rotate(180deg)' : 'rotate(0deg)',
            transition: 'transform 100ms ease',
          }}
        />
      </button>

      {open && (
        <ul
          id={listId}
          role="listbox"
          data-testid="skydive-model-listbox"
          style={{
            position: 'absolute',
            top: 'calc(100% + 4px)',
            left: 0,
            right: 0,
            zIndex: 9999,
            margin: 0,
            padding: '4px',
            listStyle: 'none',
            maxHeight: '220px',
            overflowY: 'auto',
            borderRadius: '10px',
            border: '1px solid var(--skydive-settings-field)',
            background: 'var(--skydive-settings-sheet-bg)',
            boxShadow: '0 12px 32px rgba(0, 0, 0, 0.28)',
          }}
        >
          {visibleOptions.map((opt, idx) => {
            const selected = opt === value;
            const highlighted = idx === activeIndex;
            return (
              <li
                key={opt}
                id={`${listId}-opt-${idx}`}
                role="option"
                aria-selected={selected}
                onPointerDown={(e) => {
                  e.preventDefault();
                  commit(opt);
                }}
                onMouseEnter={() => setActiveIndex(idx)}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: '8px',
                  padding: '6px 9px',
                  borderRadius: '7px',
                  fontSize: '12px',
                  cursor: 'pointer',
                  color: 'var(--skydive-settings-text)',
                  background: highlighted
                    ? 'var(--skydive-settings-action-hover)'
                    : selected
                      ? 'var(--skydive-settings-action)'
                      : 'transparent',
                }}
              >
                <span
                  style={{
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                    fontFamily: 'var(--skydive-font-mono)',
                    fontSize: '11.5px',
                  }}
                  title={opt}
                >
                  {opt}
                </span>
                {selected && <Check size={13} color="#007AFF" aria-hidden="true" />}
              </li>
            );
          })}

          {showCustomOption && (
            <li
              role="option"
              aria-selected={false}
              onPointerDown={(e) => {
                e.preventDefault();
                commit(draft);
              }}
              style={{
                padding: '6px 9px',
                borderRadius: '7px',
                fontSize: '11.5px',
                cursor: 'pointer',
                color: 'var(--skydive-settings-accent)',
                borderTop:
                  visibleOptions.length > 0 ? '1px solid var(--skydive-settings-rule)' : undefined,
                marginTop: visibleOptions.length > 0 ? '3px' : 0,
              }}
            >
              Use custom model: <strong>{draft.trim()}</strong>
            </li>
          )}

          {visibleOptions.length === 0 && !showCustomOption && (
            <li
              style={{
                padding: '8px 9px',
                fontSize: '11.5px',
                color: 'var(--skydive-settings-muted)',
              }}
            >
              Type any model ID and press Enter
            </li>
          )}
        </ul>
      )}
    </div>
  );
};
