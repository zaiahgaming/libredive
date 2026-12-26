import React, { useEffect, useState } from 'react';
import {
  Film,
  Image as ImageIcon,
  Lock,
  Mail,
  Moon,
  Settings,
  Sun,
  Table2,
  Wifi,
  WifiOff,
} from 'lucide-react';
import { SKYDIVE_SVG } from '@libredive/shared';
import { useDesktopStore, type DesktopAppId } from './desktopStore.js';
import { PhotoStudioApp } from './apps/PhotoStudioApp.js';
import { TimelineStudioApp } from './apps/TimelineStudioApp.js';
import { MailComposerApp } from './apps/MailComposerApp.js';
import { VaultPrivacyApp } from './apps/VaultPrivacyApp.js';
import { BudgetHikeApp } from './apps/BudgetHikeApp.js';

export interface DesktopShellProps {
  daemonConnected: boolean;
  providerLabel: string;
  onSummonSkydive: () => void;
  onOpenSettings: () => void;
  onTriggerSafetyAction: (kind: 'send-email' | 'publish-post') => void;
}

const APP_META: Record<
  DesktopAppId,
  {
    name: string;
    shortName: string;
    menus: string[];
    gradient: string;
    icon: React.ComponentType<{ className?: string }>;
  }
> = {
  photo: {
    name: 'Photo Studio',
    shortName: 'Photo',
    menus: ['File', 'Edit', 'Image', 'Layer', 'Select', 'Filter', 'View', 'Window'],
    gradient: 'from-[#1d4ed8] via-[#2563eb] to-[#0284c7]',
    icon: ImageIcon,
  },
  timeline: {
    name: 'Timeline Studio',
    shortName: 'Timeline',
    menus: ['File', 'Edit', 'Clip', 'Sequence', 'Markers', 'Graphics and Titles', 'View', 'Window', 'Help'],
    gradient: 'from-[#4f46e5] via-[#6d28d9] to-[#1e1b4b]',
    icon: Film,
  },
  mail: {
    name: 'Mail & Publish',
    shortName: 'Mail',
    menus: ['File', 'Edit', 'View', 'Mailbox', 'Message', 'Format', 'Window'],
    gradient: 'from-[#0ea5e9] via-[#2563eb] to-[#1d4ed8]',
    icon: Mail,
  },
  vault: {
    name: 'Vault & Banking',
    shortName: 'Vault',
    menus: ['File', 'Edit', 'Vault', 'Security', 'Blackout', 'Window'],
    gradient: 'from-[#059669] via-[#047857] to-[#064e3b]',
    icon: Lock,
  },
  budget: {
    name: 'Budget & Hike',
    shortName: 'Guide',
    menus: ['File', 'Edit', 'Insert', 'Table', 'Chart', 'Guide', 'Window'],
    gradient: 'from-[#16a34a] via-[#15803d] to-[#14532d]',
    icon: Table2,
  },
};

export function DesktopShell({
  daemonConnected,
  providerLabel,
  onSummonSkydive,
  onOpenSettings,
  onTriggerSafetyAction,
}: DesktopShellProps) {
  const wallpaper = useDesktopStore((s) => s.wallpaper);
  const setWallpaper = useDesktopStore((s) => s.setWallpaper);
  const activeApp = useDesktopStore((s) => s.activeApp);
  const focusApp = useDesktopStore((s) => s.focusApp);

  const [clock, setClock] = useState(() =>
    new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }),
  );

  useEffect(() => {
    const id = window.setInterval(() => {
      setClock(new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }));
    }, 15_000);
    return () => window.clearInterval(id);
  }, []);

  const currentMeta = APP_META[activeApp];
  const isDarkWallpaper = wallpaper === 'dark';

  return (
    <div
      className={`relative w-full h-full flex flex-col overflow-hidden transition-colors duration-300 ${
        isDarkWallpaper ? 'desktop-wallpaper-dark text-white' : 'desktop-wallpaper-light text-[#111820]'
      }`}
    >
      {/* macOS Top Menu Bar */}
      <header
        aria-label="Desktop menu bar"
        className={`h-[28px] shrink-0 px-3.5 flex items-center justify-between text-[12.5px] z-20 backdrop-blur-xl border-b ${
          isDarkWallpaper
            ? 'bg-black/45 border-white/8 text-white/90'
            : 'bg-white/32 border-white/30 text-[#0f172a]'
        }`}
      >
        <div className="flex items-center gap-3.5 min-w-0">
          <button
            type="button"
            onClick={onSummonSkydive}
            title="Open LibreDive (⌃Space)"
            className="flex items-center gap-1.5 font-bold tracking-tight hover:opacity-80 cursor-pointer"
          >
            <svg viewBox={SKYDIVE_SVG.cloudCursorMonochrome.viewBox} className="w-[15px] h-[15px]">
              <path
                fill="currentColor"
                fillRule="evenodd"
                d={SKYDIVE_SVG.cloudCursorMonochrome.path}
              />
            </svg>
            <span>{currentMeta.name}</span>
          </button>
          <nav className="hidden md:flex items-center gap-3 text-[12px] opacity-85" aria-label="App menus">
            {currentMeta.menus.map((item) => (
              <span key={item} className="cursor-default hover:opacity-100">
                {item}
              </span>
            ))}
          </nav>
        </div>

        <div className="flex items-center gap-2.5 text-[11.5px] font-medium">
          <span
            className={`hidden sm:inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10.5px] ${
              daemonConnected
                ? 'bg-emerald-500/20 text-emerald-700 dark:text-emerald-300'
                : isDarkWallpaper
                  ? 'bg-white/10 text-white/75'
                  : 'bg-black/8 text-[#0f172a]/80'
            }`}
            title={daemonConnected ? 'Connected to live LibreDive daemon ws://127.0.0.1:43120/ws' : 'Standalone Sandbox Engine active'}
          >
            {daemonConnected ? <Wifi className="w-3 h-3" /> : <WifiOff className="w-3 h-3 opacity-70" />}
            <span className="max-w-[160px] truncate">{providerLabel}</span>
          </span>

          <button
            type="button"
            onClick={() => setWallpaper(isDarkWallpaper ? 'light' : 'dark')}
            className={`p-1 rounded hover:bg-black/10 cursor-pointer ${
              isDarkWallpaper ? 'hover:bg-white/12' : 'hover:bg-black/10'
            }`}
            title={`Switch to ${isDarkWallpaper ? 'Light' : 'Dark'} desktop wallpaper`}
            aria-label={`Switch to ${isDarkWallpaper ? 'Light' : 'Dark'} desktop wallpaper`}
          >
            {isDarkWallpaper ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
          </button>

          <button
            type="button"
            onClick={onOpenSettings}
            className={`p-1 rounded cursor-pointer ${
              isDarkWallpaper ? 'hover:bg-white/12' : 'hover:bg-black/10'
            }`}
            title="LibreDive Settings"
            aria-label="Open LibreDive Settings"
          >
            <Settings className="w-3.5 h-3.5" />
          </button>

          <button
            type="button"
            onClick={onSummonSkydive}
            className={`p-1 rounded cursor-pointer ${
              isDarkWallpaper ? 'hover:bg-white/12' : 'hover:bg-black/10'
            }`}
            title="Toggle Skydive HUD"
            aria-label="Toggle Skydive HUD"
          >
            <svg viewBox={SKYDIVE_SVG.cloudCursorMonochrome.viewBox} className="w-[15px] h-[15px]">
              <path
                fill="currentColor"
                fillRule="evenodd"
                d={SKYDIVE_SVG.cloudCursorMonochrome.path}
              />
            </svg>
          </button>

          <span className="tabular-nums opacity-90 pl-0.5">{clock}</span>
        </div>
      </header>

      {/* Main Desktop Stage (leaves clean top runway for floating Skydive Pill/Orb) */}
      <main className="flex-1 min-h-0 relative px-4 sm:px-8 pt-[72px] pb-[78px] flex items-center justify-center">
        <div className="w-full h-full max-w-[1160px] max-h-[680px]">
          {activeApp === 'photo' && <PhotoStudioApp />}
          {activeApp === 'timeline' && <TimelineStudioApp />}
          {activeApp === 'mail' && (
            <MailComposerApp onTriggerSafetyAction={onTriggerSafetyAction} />
          )}
          {activeApp === 'vault' && <VaultPrivacyApp />}
          {activeApp === 'budget' && <BudgetHikeApp />}
        </div>
      </main>

      {/* macOS Glass Dock */}
      <footer className="absolute bottom-2.5 left-1/2 -translate-x-1/2 z-20">
        <div
          aria-label="Desktop Dock"
          className={`flex items-center gap-2 px-2.5 py-1.5 rounded-[18px] backdrop-blur-2xl border shadow-[0_14px_38px_rgba(0,0,0,0.28)] ${
            isDarkWallpaper
              ? 'bg-[#1c1e24]/75 border-white/15'
              : 'bg-white/45 border-white/60'
          }`}
        >
          {/* Official Glowing Skydive Squircle Dock Icon */}
          <button
            type="button"
            onClick={onSummonSkydive}
            title="Open Skydive / LibreDive (⌃Space)"
            aria-label="Open LibreDive"
            className="group relative flex flex-col items-center cursor-pointer"
          >
            <div
              className="w-[42px] h-[42px] rounded-[10.5px] flex items-center justify-center shadow-md transition-transform duration-150 group-hover:-translate-y-1.5 group-hover:scale-105"
              style={{
                background: 'linear-gradient(180deg, #eff4fb 0%, #e4ecf8 100%)',
                boxShadow: 'inset 0 1px 1px rgba(255,255,255,0.9), 0 4px 12px rgba(22, 65, 135, 0.25)',
              }}
            >
              <svg viewBox={SKYDIVE_SVG.cloudOutline.viewBox} className="w-[30px] h-[30px]">
                <defs>
                  <radialGradient id="dock-cloud-grad" cx="62%" cy="28%" r="72%">
                    <stop offset="0%" stopColor="#58d9fb" />
                    <stop offset="46%" stopColor="#26b4f7" />
                    <stop offset="76%" stopColor="#0088f0" />
                    <stop offset="100%" stopColor="#265cff" />
                  </radialGradient>
                </defs>
                <path
                  d={SKYDIVE_SVG.cloudOutline.path}
                  fill="url(#dock-cloud-grad)"
                  stroke="#ffffff"
                  strokeWidth="18"
                  strokeOpacity="0.7"
                />
                <path
                  transform="translate(362 358) scale(17.5)"
                  d={SKYDIVE_SVG.roundedPointer.path}
                  fill="#003970"
                />
              </svg>
            </div>
            <span className="mt-0.5 w-1 h-1 rounded-full bg-[#216ee9]" />
          </button>

          <div
            className={`w-[1px] h-7 mx-0.5 ${isDarkWallpaper ? 'bg-white/15' : 'bg-black/15'}`}
            aria-hidden="true"
          />

          {/* 5 Interactive Simulated Desktop Apps */}
          {(['photo', 'timeline', 'mail', 'vault', 'budget'] as DesktopAppId[]).map((appId) => {
            const meta = APP_META[appId];
            const Icon = meta.icon;
            const isActive = activeApp === appId;
            return (
              <button
                key={appId}
                type="button"
                onClick={() => focusApp(appId)}
                title={meta.name}
                aria-label={`Open ${meta.name}`}
                aria-pressed={isActive}
                className="group relative flex flex-col items-center cursor-pointer"
              >
                <div
                  className={`w-[42px] h-[42px] rounded-[10.5px] bg-gradient-to-br ${meta.gradient} text-white flex items-center justify-center shadow-md transition-transform duration-150 group-hover:-translate-y-1.5 group-hover:scale-105 ${
                    isActive ? 'ring-2 ring-white/85' : 'opacity-90 hover:opacity-100'
                  }`}
                >
                  <Icon className="w-5 h-5" />
                </div>
                <span
                  className={`mt-0.5 w-1 h-1 rounded-full transition-opacity ${
                    isActive
                      ? isDarkWallpaper
                        ? 'bg-white opacity-100'
                        : 'bg-[#111820] opacity-100'
                      : 'opacity-0'
                  }`}
                />
                {/* Hover Label Tooltip */}
                <span className="pointer-events-none opacity-0 group-hover:opacity-100 transition-opacity absolute -top-8 left-1/2 -translate-x-1/2 whitespace-nowrap rounded-full bg-[#18181b] text-white text-[11px] font-medium px-2.5 py-0.5 shadow-lg">
                  {meta.name}
                </span>
              </button>
            );
          })}
        </div>
      </footer>
    </div>
  );
}
