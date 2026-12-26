import React from 'react';

export interface WindowFrameProps {
  title: string;
  subtitle?: string;
  darkChrome?: boolean;
  rightControls?: React.ReactNode;
  onClose?: () => void;
  className?: string;
  children: React.ReactNode;
}

export function WindowFrame({
  title,
  subtitle,
  darkChrome = false,
  rightControls,
  onClose,
  className = '',
  children,
}: WindowFrameProps) {
  return (
    <section
      aria-label={title}
      className={`flex flex-col overflow-hidden rounded-[14px] border shadow-[0_24px_70px_rgba(0,0,0,0.28)] transition-all duration-200 ${
        darkChrome
          ? 'pro-dark-surface border-white/12 bg-[#1e2024] text-[#f2f4f8]'
          : 'pro-light-surface border-black/12 bg-white/95 text-[#111820]'
      } ${className}`}
    >
      <header
        className={`flex h-[42px] shrink-0 items-center justify-between px-4 border-b ${
          darkChrome
            ? 'bg-[#35373b] border-white/8 text-white/92'
            : 'bg-[#f4f5f8] border-black/8 text-[#1d1d1f]'
        }`}
      >
        <div className="flex items-center gap-3 min-w-0">
          <div className="flex items-center gap-[8px]" aria-label="Window controls">
            <button
              type="button"
              onClick={onClose}
              title="Close window"
              className="h-[12px] w-[12px] rounded-full bg-[#ff5f57] border border-black/15 hover:brightness-95 cursor-pointer"
              aria-label={`Close ${title}`}
            />
            <span className="h-[12px] w-[12px] rounded-full bg-[#febc2e] border border-black/15" />
            <span className="h-[12px] w-[12px] rounded-full bg-[#28c840] border border-black/15" />
          </div>
          <div className="flex items-baseline gap-2 min-w-0">
            <span className="text-[13.5px] font-semibold tracking-[-0.01em] truncate">{title}</span>
            {subtitle && (
              <span
                className={`text-[11.5px] truncate ${
                  darkChrome ? 'text-white/50' : 'text-black/45'
                }`}
              >
                {subtitle}
              </span>
            )}
          </div>
        </div>
        {rightControls && <div className="flex items-center gap-2.5">{rightControls}</div>}
      </header>
      <div className="flex-1 min-h-0 flex flex-col overflow-hidden">{children}</div>
    </section>
  );
}
