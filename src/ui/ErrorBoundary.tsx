import { Component, type ErrorInfo, type ReactNode } from 'react';
import { AlertTriangle, RotateCcw, X } from 'lucide-react';
import { useI18n } from '../i18n';
import { desktopAdapter } from '../platform/desktopAdapter';
import { RefPinLogoMark } from '../features/reader/RefPinLogoMark';

interface ErrorBoundaryProps {
  scope: 'app' | 'tab';
  tabName?: string;
  onCloseTab?: () => void;
  children: ReactNode;
}

interface ErrorBoundaryState {
  error: Error | null;
}

function ErrorFallbackView({
  scope,
  tabName,
  error,
  onRetry,
  onCloseTab,
}: {
  scope: 'app' | 'tab';
  tabName?: string;
  error: Error;
  onRetry: () => void;
  onCloseTab?: () => void;
}) {
  const { t } = useI18n();
  const title = scope === 'app' ? t('error.appTitle') : t('error.tabTitle');

  return (
    <div
      role="alert"
      data-error-boundary={scope}
      className="flex h-full min-h-[240px] flex-col items-center justify-center bg-paper-bg px-6 py-10 text-center text-paper-ink"
    >
      <div className="w-full max-w-md rounded-2xl border border-paper-border bg-paper-card p-6 shadow-paper">
        <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-xl border border-paper-goldborder bg-paper-goldbg text-paper-gold">
          {scope === 'app' ? (
            <RefPinLogoMark variant="micro" className="h-6 w-6" />
          ) : (
            <AlertTriangle className="h-5 w-5" />
          )}
        </div>
        <h2 className="mt-3.5 text-sm font-semibold text-paper-ink">{title}</h2>
        {tabName && (
          <p className="mt-1 truncate font-mono text-[11px] text-paper-muted">{tabName}</p>
        )}
        <p className="mt-2 break-words rounded-lg border border-paper-border/70 bg-paper-bg/70 px-3 py-2 text-left font-mono text-[11px] text-paper-muted">
          {error.message || 'Unknown rendering error'}
        </p>

        <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
          {scope === 'app' ? (
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-paper-gold px-3.5 py-1.5 text-xs font-medium text-white transition hover:opacity-90"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              {t('error.reloadApp')}
            </button>
          ) : (
            <>
              <button
                type="button"
                onClick={onRetry}
                className="inline-flex items-center gap-1.5 rounded-lg bg-paper-gold px-3.5 py-1.5 text-xs font-medium text-white transition hover:opacity-90"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                {t('error.retryTab')}
              </button>
              {onCloseTab && (
                <button
                  type="button"
                  onClick={onCloseTab}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-paper-border bg-paper-bg px-3 py-1.5 text-xs font-medium text-paper-ink transition hover:border-paper-gold"
                >
                  <X className="h-3.5 w-3.5" />
                  {t('error.closeTab')}
                </button>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    const scope = this.props.scope;
    const stackLine = info.componentStack?.trim().split('\n')[0] ?? '';
    const summary = `${error.name}: ${error.message}${stackLine ? ` (${stackLine})` : ''}`;
    void desktopAdapter.logDiagnosticEvent('error', `ui.${scope}`, summary).catch(() => {});
  }

  private handleRetry = () => {
    this.setState({ error: null });
  };

  render() {
    if (this.state.error) {
      return (
        <ErrorFallbackView
          scope={this.props.scope}
          tabName={this.props.tabName}
          error={this.state.error}
          onRetry={this.handleRetry}
          onCloseTab={this.props.onCloseTab}
        />
      );
    }
    return this.props.children;
  }
}
