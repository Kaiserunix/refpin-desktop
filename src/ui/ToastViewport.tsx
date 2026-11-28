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
        'fixed bottom-5 left-1/2 z-50 flex -translate-x-1/2 items-center gap-3 rounded-full bg-paper-ink px-4 py-2 text-xs text-paper-card shadow-float',
        !toast.action && 'pointer-events-none',
      )}
    >
      <span>{formatMessage(toast.notice)}</span>
      {toast.action && (
        <button
          type="button"
          onClick={toast.action.run}
          className="rounded-full px-2 py-0.5 font-medium text-paper-gold hover:bg-paper-card/10"
        >
          {formatMessage(toast.action.label)}
        </button>
      )}
    </div>
  );
}
