import clsx from 'clsx';
import { formatMessage, useI18n } from '../i18n';
import { useOverlayStore } from '../state/overlayStore';

export function ToastViewport() {
  useI18n();
  const toast = useOverlayStore((s) => s.toast);
  if (!toast) return null;

  return (
    <div
      role="status"
      className={clsx(
        'fixed bottom-14 left-1/2 z-50 flex max-w-[min(92vw,520px)] -translate-x-1/2 items-center gap-3 rounded-xl border border-[var(--hairline-strong)] bg-[var(--surface-elevated)] px-3.5 py-2 text-xs text-paper-ink shadow-[var(--card-shadow-hover)] backdrop-blur-md',
        !toast.action && 'pointer-events-none',
      )}
    >
      <span>{formatMessage(toast.notice)}</span>
      {toast.action && (
        <button
          type="button"
          onClick={toast.action.run}
          className="shrink-0 rounded-md px-1.5 py-0.5 font-medium text-paper-goldtext transition-colors hover:bg-[var(--hover-wash)] hover:underline"
        >
          {formatMessage(toast.action.label)}
        </button>
      )}
    </div>
  );
}
