import { CheckCircle2, FileText, Globe, Mail, Paperclip, Send, ShieldAlert } from 'lucide-react';
import { useDesktopStore } from '../desktopStore.js';
import { WindowFrame } from '../WindowFrame.js';
import { useTargetRef } from '../useTargetRef.js';

export interface MailComposerAppProps {
  onTriggerSafetyAction?: (kind: 'send-email' | 'publish-post') => void;
}

export function MailComposerApp({ onTriggerSafetyAction }: MailComposerAppProps) {
  const mail = useDesktopStore((s) => s.mail);
  const patchMail = useDesktopStore((s) => s.patchMail);
  const closeApp = useDesktopStore((s) => s.closeApp);

  const sendBtnRef = useTargetRef<HTMLButtonElement>('mail.send', {
    role: 'button',
    name: mail.mode === 'email' ? 'Send Email' : 'Publish Post',
    appName: 'Mail & Publish',
  });
  const bodyRef = useTargetRef<HTMLTextAreaElement>('mail.body', {
    role: 'textfield',
    name: 'Message Body',
    appName: 'Mail & Publish',
    getValue: () => mail.body,
  });

  return (
    <WindowFrame
      title={mail.mode === 'email' ? 'New Message — Mail' : 'Publish Post — Blog Studio'}
      subtitle="Deterministic Safety Gate Demo"
      onClose={() => closeApp('mail')}
      className="w-full h-full"
      rightControls={
        <div className="flex items-center gap-1.5">
          <div className="flex rounded-[8px] bg-black/6 p-0.5 text-[11.5px]">
            <button
              type="button"
              onClick={() => patchMail({ mode: 'email', status: 'draft' })}
              className={`flex items-center gap-1 px-2.5 py-1 rounded-[6px] font-medium cursor-pointer ${
                mail.mode === 'email' ? 'bg-white text-[#111820] shadow-xs' : 'text-black/55'
              }`}
            >
              <Mail className="w-3.5 h-3.5" />
              Email
            </button>
            <button
              type="button"
              onClick={() =>
                patchMail({
                  mode: 'blog',
                  to: 'blog.libredive.dev/posts',
                  subject: 'Launching LibreDive 1.0: Open-Source Skydive',
                  status: 'draft',
                })
              }
              className={`flex items-center gap-1 px-2.5 py-1 rounded-[6px] font-medium cursor-pointer ${
                mail.mode === 'blog' ? 'bg-white text-[#111820] shadow-xs' : 'text-black/55'
              }`}
            >
              <Globe className="w-3.5 h-3.5" />
              Blog Post
            </button>
          </div>
          <button
            ref={sendBtnRef}
            type="button"
            onClick={() =>
              onTriggerSafetyAction?.(mail.mode === 'email' ? 'send-email' : 'publish-post')
            }
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-[8px] bg-[#216ee9] hover:bg-[#195bc9] text-white text-[12px] font-semibold shadow-xs cursor-pointer"
          >
            <Send className="w-3.5 h-3.5" />
            {mail.mode === 'email' ? 'Send' : 'Publish'}
          </button>
        </div>
      }
    >
      <div className="flex-1 min-h-0 flex flex-col bg-white text-[#111820]">
        {/* Safety Gate Status Banner */}
        <div
          className={`px-4 py-2 text-[12px] flex items-center justify-between border-b ${
            mail.status === 'awaiting-safety-confirm'
              ? 'bg-amber-50 border-amber-200 text-amber-900'
              : mail.status === 'sent' || mail.status === 'published'
                ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                : 'bg-[#f8fafc] border-black/8 text-[#475569]'
          }`}
        >
          <div className="flex items-center gap-2">
            {mail.status === 'awaiting-safety-confirm' ? (
              <>
                <ShieldAlert className="w-4 h-4 text-amber-600" />
                <span className="font-medium">
                  Safety Gate Intercepted AI Click: awaiting explicit human approval before dispatching.
                </span>
              </>
            ) : mail.status === 'sent' || mail.status === 'published' ? (
              <>
                <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                <span className="font-medium">
                  Approved by user — {mail.mode === 'email' ? 'Email sent' : 'Blog post published'} safely!
                </span>
              </>
            ) : (
              <>
                <ShieldAlert className="w-4 h-4 text-[#216ee9]" />
                <span>
                  Irreversible actions (<strong>Send</strong> / <strong>Publish</strong>) are deterministically intercepted outside the LLM prompt.
                </span>
              </>
            )}
          </div>
          <span className="text-[11px] font-mono uppercase tracking-wide opacity-75">
            {mail.status}
          </span>
        </div>

        {/* Compose Fields */}
        <div className="divide-y divide-black/8 px-5">
          <div className="flex items-center gap-3 py-2.5 text-[13px]">
            <label htmlFor="mail-to" className="w-[68px] text-black/45 font-medium">
              {mail.mode === 'email' ? 'To:' : 'Endpoint:'}
            </label>
            <input
              id="mail-to"
              type="text"
              value={mail.to}
              onChange={(e) => patchMail({ to: e.target.value, status: 'draft' })}
              className="flex-1 bg-transparent font-medium text-[#111820] focus:outline-none"
            />
          </div>
          <div className="flex items-center gap-3 py-2.5 text-[13px]">
            <label htmlFor="mail-subject" className="w-[68px] text-black/45 font-medium">
              Subject:
            </label>
            <input
              id="mail-subject"
              type="text"
              value={mail.subject}
              onChange={(e) => patchMail({ subject: e.target.value, status: 'draft' })}
              className="flex-1 bg-transparent font-semibold text-[#111820] focus:outline-none"
            />
          </div>
          {mail.attachment && (
            <div className="flex items-center gap-3 py-2 text-[12px]">
              <span className="w-[68px] text-black/45 font-medium">Attach:</span>
              <span className="inline-flex items-center gap-1.5 rounded-full bg-[#eff6ff] border border-[#bfdbfe] px-2.5 py-0.5 text-[#1d4ed8] font-medium">
                <Paperclip className="w-3 h-3" />
                {mail.attachment}
              </span>
            </div>
          )}
        </div>

        {/* Body Editor */}
        <div className="flex-1 min-h-0 p-5 flex flex-col">
          <textarea
            ref={bodyRef}
            aria-label="Message body"
            value={mail.body}
            onChange={(e) => patchMail({ body: e.target.value, status: 'draft' })}
            className="flex-1 w-full resize-none bg-transparent text-[14px] leading-[1.6] text-[#1e293b] focus:outline-none"
          />
        </div>

        {/* Sent Log Footer */}
        {mail.sentLog[0] && (
          <div className="border-t border-black/8 bg-[#f8fafc] px-5 py-2.5 flex items-center gap-3 text-[11.5px] text-[#475569]">
            <FileText className="w-3.5 h-3.5 text-emerald-600" />
            <span>
              Last approved dispatch: <strong>{mail.sentLog[0].subject}</strong> to {mail.sentLog[0].target} at {mail.sentLog[0].at}
            </span>
          </div>
        )}
      </div>
    </WindowFrame>
  );
}
