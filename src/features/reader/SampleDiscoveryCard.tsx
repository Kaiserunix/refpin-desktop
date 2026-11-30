import { useEffect, useState } from 'react';
import { Check, Sparkles, X } from 'lucide-react';
import clsx from 'clsx';
import { useI18n } from '../../i18n';

export const SAMPLE_DISCOVERY_STORAGE_KEY = 'refpin.discovery.sample.v1';
export const SAMPLE_DISCOVERY_REPLAY_EVENT = 'refpin:discovery-replay';

export function readSampleDiscoveryState(): 'active' | 'done' | 'dismissed' {
  try {
    const raw = window.localStorage?.getItem(SAMPLE_DISCOVERY_STORAGE_KEY);
    if (raw === 'done' || raw === 'dismissed') return raw;
  } catch {
    // Ignore storage errors in sandboxed/test contexts
  }
  return 'active';
}

export function writeSampleDiscoveryState(state: 'active' | 'done' | 'dismissed'): void {
  try {
    if (state === 'active') {
      window.localStorage?.removeItem(SAMPLE_DISCOVERY_STORAGE_KEY);
    } else {
      window.localStorage?.setItem(SAMPLE_DISCOVERY_STORAGE_KEY, state);
    }
  } catch {
    // Ignore storage errors
  }
}

export function replaySampleDiscovery(): void {
  writeSampleDiscoveryState('active');
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(SAMPLE_DISCOVERY_REPLAY_EVENT));
  }
}

export interface SampleDiscoveryCardProps {
  visible: boolean;
  compact?: boolean;
  hasPinnedCard: boolean;
  hasPeekedCitation: boolean;
  hasUsedOverlay: boolean;
  onLocateSampleCitation?: () => void;
}

export function SampleDiscoveryCard({
  visible,
  compact = false,
  hasPinnedCard,
  hasPeekedCitation,
  hasUsedOverlay,
  onLocateSampleCitation,
}: SampleDiscoveryCardProps) {
  const { t } = useI18n();
  const [status, setStatus] = useState<'active' | 'done' | 'dismissed'>(() =>
    readSampleDiscoveryState(),
  );
  const [fadingOut, setFadingOut] = useState(false);
  const [hoverExpanded, setHoverExpanded] = useState(false);

  useEffect(() => {
    const onReplay = () => {
      setFadingOut(false);
      setStatus('active');
    };
    window.addEventListener(SAMPLE_DISCOVERY_REPLAY_EVENT, onReplay);
    return () => window.removeEventListener(SAMPLE_DISCOVERY_REPLAY_EVENT, onReplay);
  }, []);

  const allCompleted = hasPinnedCard && hasPeekedCitation && hasUsedOverlay;

  useEffect(() => {
    if (!visible || status !== 'active' || !allCompleted) return;
    const fadeTimer = window.setTimeout(() => setFadingOut(true), 2000);
    const finishTimer = window.setTimeout(() => {
      writeSampleDiscoveryState('done');
      setStatus('done');
    }, 2400);
    return () => {
      window.clearTimeout(fadeTimer);
      window.clearTimeout(finishTimer);
    };
  }, [visible, status, allCompleted]);

  if (!visible || status !== 'active') return null;

  const steps = [
    { id: 'drag', done: hasPinnedCard, label: t('discovery.stepDrag') },
    { id: 'peek', done: hasPeekedCitation, label: t('discovery.stepPeek') },
    { id: 'overlay', done: hasUsedOverlay, label: t('discovery.stepOverlay') },
  ];
  const doneCount = steps.filter((s) => s.done).length;

  const showCollapsedPill = compact && !hoverExpanded && !allCompleted;

  return (
    <aside
      data-sample-discovery="true"
      data-compact={showCollapsedPill ? 'true' : 'false'}
      aria-label={t('discovery.sampleTitle')}
      onMouseEnter={() => {
        if (compact) setHoverExpanded(true);
      }}
      onMouseLeave={() => {
        if (compact) setHoverExpanded(false);
      }}
      className={clsx(
        'pointer-events-auto absolute bottom-3 left-3 z-20 hidden rounded-[12px] border border-[color:var(--hairline-strong)] bg-[var(--surface-elevated)] text-[11.5px] text-paper-ink shadow-[var(--card-shadow)] backdrop-blur-[16px] md:block',
        showCollapsedPill ? 'w-auto px-2.5 py-1.5' : 'w-[236px] p-3',
        'motion-safe:transition-opacity motion-safe:duration-300',
        fadingOut ? 'opacity-0' : 'opacity-100',
      )}
    >
      <div className={clsx('flex items-center justify-between gap-2', !showCollapsedPill && 'mb-2')}>
        <div className="flex min-w-0 items-center gap-1.5">
          <Sparkles className="h-3.5 w-3.5 shrink-0 text-paper-gold" aria-hidden="true" />
          <span className="truncate font-medium tracking-tight text-paper-ink">
            {t('discovery.sampleTitle')}
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <span className="font-mono text-[10px] text-paper-muted">{doneCount}/3</span>
          <button
            type="button"
            data-sample-discovery-dismiss="true"
            aria-label={t('discovery.dismiss')}
            onClick={() => {
              writeSampleDiscoveryState('dismissed');
              setStatus('dismissed');
            }}
            className="rounded p-0.5 text-paper-muted transition-colors hover:bg-[var(--hover-wash)] hover:text-paper-ink"
          >
            <X className="h-3 w-3" aria-hidden="true" />
          </button>
        </div>
      </div>

      {!showCollapsedPill &&
        (allCompleted ? (
          <p className="text-[11px] leading-relaxed text-paper-goldtext">{t('discovery.done')}</p>
        ) : (
          <ul className="space-y-1.5">
            {steps.map((step) => (
              <li
                key={step.id}
                data-discovery-step={step.id}
                data-done={step.done ? 'true' : 'false'}
                className="flex items-start gap-2 leading-snug"
              >
                <span
                  aria-hidden="true"
                  className={clsx(
                    'mt-[1px] flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-full border',
                    step.done
                      ? 'border-paper-gold bg-paper-gold text-white'
                      : 'border-[color:var(--hairline-strong)] bg-transparent',
                  )}
                >
                  {step.done && <Check className="h-2.5 w-2.5 stroke-[2.6]" />}
                </span>
                {step.id === 'peek' && !step.done && onLocateSampleCitation ? (
                  <button
                    type="button"
                    onClick={onLocateSampleCitation}
                    className="text-left text-[11px] text-[var(--paper-ink-2)] underline decoration-paper-gold/60 underline-offset-2 transition-colors hover:text-paper-goldtext"
                  >
                    {step.label}
                  </button>
                ) : (
                  <span
                    className={clsx(
                      'text-[11px]',
                      step.done ? 'text-paper-muted line-through' : 'text-[var(--paper-ink-2)]',
                    )}
                  >
                    {step.label}
                  </span>
                )}
              </li>
            ))}
          </ul>
        ))}
    </aside>
  );
}
