import clsx from 'clsx';
import type { WindowChromeStyle } from '../../domain/desktop';
import { useI18n } from '../../i18n';

export interface WindowChromeControlsProps {
  chromeStyle: WindowChromeStyle;
  isMaximized: boolean;
  onMinimize: () => void;
  onToggleMaximize: () => void;
  onClose: () => void;
}

export function WindowChromeControls({
  chromeStyle,
  isMaximized,
  onMinimize,
  onToggleMaximize,
  onClose,
}: WindowChromeControlsProps) {
  const { t } = useI18n();
  const maximizeLabel = isMaximized ? t('window.restore') : t('window.maximize');

  if (chromeStyle === 'mac') {
    return (
      <div
        data-window-controls="mac"
        onMouseDown={(e) => e.stopPropagation()}
        onDoubleClick={(e) => e.stopPropagation()}
        className="group/traffic mr-0.5 inline-flex h-10 shrink-0 items-center gap-0.5 border-r border-[var(--hairline)] pr-2.5"
      >
        <button
          type="button"
          data-window-control="close"
          aria-label={t('window.close')}
          title={t('window.close')}
          onClick={onClose}
          className="inline-flex h-6 w-[18px] items-center justify-center rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-paper-gold"
        >
          <span className="inline-flex h-[11px] w-[11px] items-center justify-center rounded-full border border-[var(--hairline-strong)] bg-[color:rgb(var(--paper-muted-rgb)/28%)] text-[#5e0f0c] transition-colors group-hover/traffic:border-[#cf453d] group-hover/traffic:bg-[#e55b52] group-focus-within/traffic:border-[#cf453d] group-focus-within/traffic:bg-[#e55b52]">
            <svg
              aria-hidden="true"
              focusable="false"
              viewBox="0 0 8 8"
              className="h-[6px] w-[6px] opacity-0 transition-opacity group-hover/traffic:opacity-100 group-focus-within/traffic:opacity-100"
            >
              <path
                d="M1.6 1.6L6.4 6.4M6.4 1.6L1.6 6.4"
                stroke="currentColor"
                strokeWidth="1.35"
                strokeLinecap="round"
              />
            </svg>
          </span>
        </button>

        <button
          type="button"
          data-window-control="minimize"
          aria-label={t('window.minimize')}
          title={t('window.minimize')}
          onClick={onMinimize}
          className="inline-flex h-6 w-[18px] items-center justify-center rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-paper-gold"
        >
          <span className="inline-flex h-[11px] w-[11px] items-center justify-center rounded-full border border-[var(--hairline-strong)] bg-[color:rgb(var(--paper-muted-rgb)/28%)] text-[#664104] transition-colors group-hover/traffic:border-[#cb8e22] group-hover/traffic:bg-[#e5a93c] group-focus-within/traffic:border-[#cb8e22] group-focus-within/traffic:bg-[#e5a93c]">
            <svg
              aria-hidden="true"
              focusable="false"
              viewBox="0 0 8 8"
              className="h-[6px] w-[6px] opacity-0 transition-opacity group-hover/traffic:opacity-100 group-focus-within/traffic:opacity-100"
            >
              <path
                d="M1.5 4H6.5"
                stroke="currentColor"
                strokeWidth="1.35"
                strokeLinecap="round"
              />
            </svg>
          </span>
        </button>

        <button
          type="button"
          data-window-control="maximize"
          aria-label={maximizeLabel}
          title={maximizeLabel}
          onClick={onToggleMaximize}
          className="inline-flex h-6 w-[18px] items-center justify-center rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-paper-gold"
        >
          <span className="inline-flex h-[11px] w-[11px] items-center justify-center rounded-full border border-[var(--hairline-strong)] bg-[color:rgb(var(--paper-muted-rgb)/28%)] text-[#0c4a17] transition-colors group-hover/traffic:border-[#399949] group-hover/traffic:bg-[#4eb55e] group-focus-within/traffic:border-[#399949] group-focus-within/traffic:bg-[#4eb55e]">
            <svg
              aria-hidden="true"
              focusable="false"
              viewBox="0 0 8 8"
              className="h-[6px] w-[6px] opacity-0 transition-opacity group-hover/traffic:opacity-100 group-focus-within/traffic:opacity-100"
            >
              {isMaximized ? (
                <path
                  d="M2.2 5.8L4.2 3.8M5.8 2.2L3.8 4.2"
                  stroke="currentColor"
                  strokeWidth="1.25"
                  strokeLinecap="round"
                />
              ) : (
                <path
                  d="M1.8 4.6V1.8H4.6M6.2 3.4V6.2H3.4"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              )}
            </svg>
          </span>
        </button>
      </div>
    );
  }

  return (
    <div
      data-window-controls="windows"
      onMouseDown={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      className="ml-1 inline-flex h-10 shrink-0 items-stretch border-l border-[var(--hairline)]"
    >
      <button
        type="button"
        data-window-control="minimize"
        aria-label={t('window.minimize')}
        title={t('window.minimize')}
        onClick={onMinimize}
        className="inline-flex h-10 w-[44px] items-center justify-center rounded-none text-paper-muted transition-colors hover:bg-[var(--hover-wash)] hover:text-paper-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-paper-gold"
      >
        <svg aria-hidden="true" focusable="false" viewBox="0 0 10 10" className="h-[10px] w-[10px]">
          <line x1="1" y1="5.5" x2="9" y2="5.5" stroke="currentColor" strokeWidth="1.1" />
        </svg>
      </button>

      <button
        type="button"
        data-window-control="maximize"
        aria-label={maximizeLabel}
        title={maximizeLabel}
        onClick={onToggleMaximize}
        className="inline-flex h-10 w-[44px] items-center justify-center rounded-none text-paper-muted transition-colors hover:bg-[var(--hover-wash)] hover:text-paper-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-paper-gold"
      >
        <svg aria-hidden="true" focusable="false" viewBox="0 0 10 10" className="h-[10px] w-[10px]">
          {isMaximized ? (
            <g fill="none" stroke="currentColor" strokeWidth="1.05">
              <rect x="1.5" y="3" width="5.5" height="5.5" />
              <path d="M3.2 3V1.5H8.5V6.8H7" />
            </g>
          ) : (
            <rect x="1.5" y="1.5" width="7" height="7" fill="none" stroke="currentColor" strokeWidth="1.1" />
          )}
        </svg>
      </button>

      <button
        type="button"
        data-window-control="close"
        aria-label={t('window.close')}
        title={t('window.close')}
        onClick={onClose}
        className={clsx(
          'inline-flex h-10 w-[44px] items-center justify-center rounded-none text-paper-muted transition-colors',
          'hover:bg-[#c42b1c] hover:text-white active:bg-[#a92316] active:text-white',
          'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-paper-gold',
        )}
      >
        <svg aria-hidden="true" focusable="false" viewBox="0 0 10 10" className="h-[10px] w-[10px]">
          <path
            d="M1.75 1.75L8.25 8.25M8.25 1.75L1.75 8.25"
            stroke="currentColor"
            strokeWidth="1.15"
            strokeLinecap="square"
          />
        </svg>
      </button>
    </div>
  );
}
