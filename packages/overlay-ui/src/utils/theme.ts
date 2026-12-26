import { useEffect, useState } from 'react';
import type { ThemeMode } from '@libredive/shared';

export type SkydiveThemeInput = ThemeMode | 'auto';
export type ResolvedTheme = 'light' | 'dark';

/**
 * Resolves 'light' | 'dark' | 'auto' | 'system' safely in both Browser and SSR/Node.
 */
export function resolveThemeStatic(theme: SkydiveThemeInput = 'system'): ResolvedTheme {
  if (theme === 'light' || theme === 'dark') {
    return theme;
  }
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }
  return 'light';
}

/**
 * Reactive theme hook listening to `prefers-color-scheme` change events
 * per Modern Web Guidance whenever theme is 'auto' or 'system'.
 */
export function useResolvedTheme(theme: SkydiveThemeInput = 'system'): ResolvedTheme {
  const [resolved, setResolved] = useState<ResolvedTheme>(() => resolveThemeStatic(theme));

  useEffect(() => {
    if (theme === 'light' || theme === 'dark') {
      setResolved(theme);
      return;
    }
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      setResolved('light');
      return;
    }
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const sync = () => setResolved(mq.matches ? 'dark' : 'light');
    sync();
    mq.addEventListener('change', sync);
    return () => mq.removeEventListener('change', sync);
  }, [theme]);

  return resolved;
}

/**
 * Computes WCAG-safe foreground text color for any custom hex callout background
 * (e.g. #33C557 green -> #0A0A0C dark text, #216EE9 blue -> #FFFFFF light text).
 */
export function pickContrastingTextColor(hexColor: string): '#0A0A0C' | '#FFFFFF' {
  const cleaned = hexColor.trim().replace(/^#/, '');
  if (!/^[0-9a-fA-F]{6}$/.test(cleaned)) {
    return '#0A0A0C';
  }
  const r = parseInt(cleaned.slice(0, 2), 16) / 255;
  const g = parseInt(cleaned.slice(2, 4), 16) / 255;
  const b = parseInt(cleaned.slice(4, 6), 16) / 255;
  const toLinear = (c: number) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  const lum = 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
  return lum > 0.34 ? '#0A0A0C' : '#FFFFFF';
}

export interface AccessibleAccentPalette {
  emerald: string;
  emeraldBg: string;
  amber: string;
  amberBg: string;
  orange: string;
  orangeBg: string;
  indigo: string;
  indigoBg: string;
  violet: string;
  violetBg: string;
  danger: string;
  dangerBg: string;
  blue: string;
  blueBg: string;
  ctaBg: string;
  ctaEmeraldBg: string;
}

/**
 * WCAG 2.2 AA (`>= 4.5:1`) semantic badge & CTA accent tokens.
 * Preserves luminous dark-mode accents while guaranteeing `>= 4.9:1` on light surfaces.
 */
export function getAccessibleAccentPalette(theme: ResolvedTheme): AccessibleAccentPalette {
  if (theme === 'dark') {
    return {
      emerald: '#34D399',
      emeraldBg: 'rgba(16, 185, 129, 0.16)',
      amber: '#FBBF24',
      amberBg: 'rgba(245, 158, 11, 0.18)',
      orange: '#FB923C',
      orangeBg: 'rgba(249, 115, 22, 0.18)',
      indigo: '#A5B4FC',
      indigoBg: 'rgba(99, 102, 241, 0.2)',
      violet: '#C4B5FD',
      violetBg: 'rgba(139, 92, 246, 0.2)',
      danger: '#FCA5A5',
      dangerBg: 'rgba(239, 68, 68, 0.2)',
      blue: '#60A5FA',
      blueBg: 'rgba(0, 122, 255, 0.18)',
      ctaBg: '#0062CC',
      ctaEmeraldBg: '#047857',
    };
  }
  return {
    emerald: '#047857',
    emeraldBg: 'rgba(16, 185, 129, 0.12)',
    amber: '#92400E',
    amberBg: 'rgba(245, 158, 11, 0.14)',
    orange: '#9A3412',
    orangeBg: 'rgba(249, 115, 22, 0.12)',
    indigo: '#4338CA',
    indigoBg: 'rgba(99, 102, 241, 0.12)',
    violet: '#6D28D9',
    violetBg: 'rgba(139, 92, 246, 0.12)',
    danger: '#B91C1C',
    dangerBg: 'rgba(239, 68, 68, 0.12)',
    blue: '#0056B3',
    blueBg: 'rgba(0, 98, 204, 0.12)',
    ctaBg: '#0062CC',
    ctaEmeraldBg: '#047857',
  };
}

/**
 * Restores keyboard focus cleanly to the element that triggered a modal/drawer.
 * Uses a microtask fallback so native `<dialog>.close()` cannot drop focus back to `<body>`.
 */
export function restorePreviousFocus(el: HTMLElement | null): void {
  if (!el || typeof document === 'undefined') return;
  const apply = () => {
    if (el.isConnected && typeof el.focus === 'function') {
      el.focus({ preventScroll: true });
    }
  };
  apply();
  if (typeof queueMicrotask === 'function') {
    queueMicrotask(() => {
      if (
        typeof document !== 'undefined' &&
        (document.activeElement === document.body || document.activeElement === null)
      ) {
        apply();
      }
    });
  }
}
