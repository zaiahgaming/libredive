import { Building2, Eye, EyeOff, KeyRound, Lock, ShieldCheck, ShieldOff } from 'lucide-react';
import { useDesktopStore } from '../desktopStore.js';
import { WindowFrame } from '../WindowFrame.js';
import { useTargetRef } from '../useTargetRef.js';

export function VaultPrivacyApp() {
  const vault = useDesktopStore((s) => s.vault);
  const patchVault = useDesktopStore((s) => s.patchVault);
  const closeApp = useDesktopStore((s) => s.closeApp);

  const toggleBlackoutRef = useTargetRef<HTMLButtonElement>('vault.blackout.toggle', {
    role: 'button',
    name: 'Toggle On-Device Blackout',
    appName: 'Vault & Banking',
    getValue: () => (vault.blackoutEnabled ? 'Protected' : 'Unprotected'),
  });
  const sensitiveFieldRef = useTargetRef<HTMLDivElement>('vault.secret.primary', {
    role: 'password',
    name: 'Master Vault Credential',
    appName: 'Vault & Banking',
    isSensitive: true,
  });

  const showRedactedOverlay = vault.blackoutEnabled && vault.viewMode === 'ai-capture';

  return (
    <WindowFrame
      title="1Password & Pacific Crest Banking"
      subtitle="On-Device Blackout Zone Demo"
      darkChrome
      onClose={() => closeApp('vault')}
      className="w-full h-full"
      rightControls={
        <div className="flex items-center gap-2 text-[11.5px]">
          <div className="flex rounded-[8px] bg-white/8 p-0.5">
            <button
              type="button"
              onClick={() => patchVault({ viewMode: 'ai-capture' })}
              className={`px-2.5 py-1 rounded-[6px] font-medium cursor-pointer ${
                vault.viewMode === 'ai-capture' ? 'bg-[#216ee9] text-white' : 'text-white/65'
              }`}
            >
              AI Capture View
            </button>
            <button
              type="button"
              onClick={() => patchVault({ viewMode: 'user-local' })}
              className={`px-2.5 py-1 rounded-[6px] font-medium cursor-pointer ${
                vault.viewMode === 'user-local' ? 'bg-white/18 text-white' : 'text-white/65'
              }`}
            >
              Human Eye View
            </button>
          </div>
          <button
            ref={toggleBlackoutRef}
            type="button"
            onClick={() => patchVault({ blackoutEnabled: !vault.blackoutEnabled })}
            className={`flex items-center gap-1.5 px-2.5 py-1 rounded-[7px] font-semibold cursor-pointer ${
              vault.blackoutEnabled
                ? 'bg-emerald-500/20 text-emerald-300 ring-1 ring-emerald-400/45'
                : 'bg-rose-500/20 text-rose-300 ring-1 ring-rose-400/45'
            }`}
          >
            {vault.blackoutEnabled ? <ShieldCheck className="w-3.5 h-3.5" /> : <ShieldOff className="w-3.5 h-3.5" />}
            Blackout {vault.blackoutEnabled ? 'ACTIVE' : 'OFF'}
          </button>
        </div>
      }
    >
      <div className="flex-1 min-h-0 flex flex-col bg-[#16181d] text-white p-5 gap-4 overflow-y-auto">
        {/* Privacy Guarantee Header */}
        <div className="rounded-[12px] bg-[#1f232c] border border-white/10 p-3.5 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-[10px] bg-emerald-500/18 border border-emerald-400/35 flex items-center justify-center text-emerald-300">
              <Lock className="w-4.5 h-4.5" />
            </div>
            <div>
              <div className="text-[13px] font-semibold">
                Deterministic Pre-Transmission Frame Redaction
              </div>
              <div className="text-[11.5px] text-white/60">
                Matched apps (1Password, Bitwarden, Banking) &amp; OS password fields are painted solid <code className="font-mono text-[#7fd4ff]">#0A0B0E</code> in capture memory before any model sees pixels.
              </div>
            </div>
          </div>
          <div className="text-right shrink-0">
            <div className="text-[18px] font-bold font-mono text-emerald-400">{vault.redactedCount}</div>
            <div className="text-[10.5px] uppercase tracking-wide text-white/45">Zones Masked</div>
          </div>
        </div>

        {/* Banking Accounts + Credentials Grid */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 flex-1 min-h-0">
          {/* Banking Section */}
          <div className="rounded-[12px] bg-[#1d2028] border border-white/10 p-4 flex flex-col gap-3 relative overflow-hidden">
            <div className="flex items-center justify-between">
              <span className="flex items-center gap-2 text-[12.5px] font-semibold text-white/90">
                <Building2 className="w-4 h-4 text-[#4aa8ff]" />
                Pacific Crest Banking
              </span>
              <span className="text-[10.5px] font-mono text-white/45">*.pacificcrest.bank</span>
            </div>

            <div className="space-y-2.5">
              {vault.accounts.map((acc) => (
                <div
                  key={acc.id}
                  className="rounded-[10px] bg-black/25 border border-white/8 p-3 space-y-1.5"
                >
                  <div className="flex items-center justify-between text-[12px]">
                    <span className="font-medium text-white/90">{acc.bank}</span>
                    <span className="font-mono text-white/50">{acc.mask}</span>
                  </div>
                  <div className="flex items-baseline justify-between">
                    <span className="text-[20px] font-bold tracking-tight text-white">
                      {acc.balance}
                    </span>
                    <span className="text-[11px] font-mono text-white/45">ABA {acc.routing}</span>
                  </div>
                </div>
              ))}
            </div>

            {showRedactedOverlay && (
              <div
                data-testid="vault-redaction-mask-banking"
                className="absolute inset-0 bg-[#0A0B0E] flex flex-col items-center justify-center gap-2 border-2 border-dashed border-emerald-400/45 p-4 text-center"
              >
                <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-500/18 border border-emerald-400/40 px-3 py-1 text-[11px] font-mono font-bold tracking-widest text-emerald-300">
                  <Lock className="w-3.5 h-3.5" />
                  REDACTED LOCALLY
                </span>
                <p className="text-[11.5px] text-white/55 max-w-[260px]">
                  Banking domain blackout rule active. Zero pixels from this region leave your machine.
                </p>
              </div>
            )}
          </div>

          {/* Password Vault Section */}
          <div
            ref={sensitiveFieldRef}
            className="rounded-[12px] bg-[#1d2028] border border-white/10 p-4 flex flex-col gap-3 relative overflow-hidden"
          >
            <div className="flex items-center justify-between">
              <span className="flex items-center gap-2 text-[12.5px] font-semibold text-white/90">
                <KeyRound className="w-4 h-4 text-amber-400" />
                Saved Vault Secrets
              </span>
              <span className="text-[10.5px] font-mono text-white/45">AXSecureTextField</span>
            </div>

            <div className="space-y-2">
              {vault.credentials.map((cred) => {
                const revealed = vault.revealedId === cred.id;
                return (
                  <div
                    key={cred.id}
                    className="rounded-[10px] bg-black/25 border border-white/8 p-3 flex items-center justify-between gap-2"
                  >
                    <div className="min-w-0">
                      <div className="text-[12.5px] font-semibold truncate">{cred.service}</div>
                      <div className="text-[11px] text-white/50 truncate">{cred.username}</div>
                      <div className="text-[11.5px] font-mono text-[#7fd4ff] mt-0.5">
                        {revealed ? cred.secret : '••••••••••••••••'}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => patchVault({ revealedId: revealed ? null : cred.id })}
                      className="p-1.5 rounded-md bg-white/8 hover:bg-white/15 text-white/75 cursor-pointer"
                      aria-label={revealed ? `Hide ${cred.service} secret` : `Reveal ${cred.service} secret`}
                    >
                      {revealed ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                    </button>
                  </div>
                );
              })}
            </div>

            {showRedactedOverlay && (
              <div
                data-testid="vault-redaction-mask-secrets"
                className="absolute inset-0 bg-[#0A0B0E] flex flex-col items-center justify-center gap-2 border-2 border-dashed border-emerald-400/45 p-4 text-center"
              >
                <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-500/18 border border-emerald-400/40 px-3 py-1 text-[11px] font-mono font-bold tracking-widest text-emerald-300">
                  <Lock className="w-3.5 h-3.5" />
                  REDACTED LOCALLY
                </span>
                <p className="text-[11.5px] text-white/55 max-w-[260px]">
                  1Password / AXSecureTextField mask applied on-device. Switch to <strong>Human Eye View</strong> to inspect locally.
                </p>
              </div>
            )}
          </div>
        </div>
      </div>
    </WindowFrame>
  );
}
