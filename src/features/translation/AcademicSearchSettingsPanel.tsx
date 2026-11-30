import { useId, useState } from 'react';
import { KeyRound, Trash2 } from 'lucide-react';
import type { AcademicSearchConfig } from '../../domain/desktop';
import { useI18n } from '../../i18n';
import { isValidEzproxyPrefix } from '../../services/academicSearchUtils';

interface Props {
  draft: AcademicSearchConfig;
  onChange: (next: AcademicSearchConfig) => void;
  hasStoredS2Key: boolean;
  onClearStoredS2Key: () => Promise<void>;
  ezproxyError?: string | null;
  onClearEzproxyError?: () => void;
}

const fieldClass =
  'mt-1 w-full rounded-lg border border-[color:var(--hairline-strong)] bg-paper-card/70 px-2.5 py-1.5 text-xs text-paper-ink transition-colors focus:border-[color:var(--amber-line)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-paper-gold';

export function AcademicSearchSettingsPanel({
  draft,
  onChange,
  hasStoredS2Key,
  onClearStoredS2Key,
  ezproxyError = null,
  onClearEzproxyError,
}: Props) {
  const { t } = useI18n();
  const enableId = useId();
  const emailId = useId();
  const emailHintId = useId();
  const s2KeyId = useId();
  const ezproxyId = useId();
  const ezproxyHintId = useId();
  const ezproxyErrorId = useId();

  const [clearingKey, setClearingKey] = useState(false);
  const [localEzproxyError, setLocalEzproxyError] = useState<string | null>(null);

  const visibleEzproxyError = ezproxyError || localEzproxyError;

  return (
    <div className="space-y-3 py-3 text-xs text-paper-ink">
      <p className="text-[11px] leading-relaxed text-paper-muted">
        {t('searchSettings.sectionHint')}
      </p>

      {/* Primary toggle: Enable Spotlight online academic search */}
      <div className="flex items-start gap-2.5 rounded-xl border border-[color:var(--hairline)] bg-[var(--hover-wash)] px-3 py-2.5">
        <input
          id={enableId}
          type="checkbox"
          checked={draft.enabled}
          onChange={(e) => onChange({ ...draft, enabled: e.target.checked })}
          className="mt-0.5 h-3.5 w-3.5 shrink-0 accent-amber-700"
        />
        <div className="min-w-0 flex-1">
          <label htmlFor={enableId} className="block cursor-pointer font-medium text-paper-ink">
            {t('searchSettings.enableTitle')}
          </label>
          <p className="mt-0.5 text-[11px] leading-relaxed text-paper-muted">
            {t('searchSettings.enableDesc')}
          </p>
        </div>
      </div>

      {/* Contact Email (Polite Pool) */}
      <div>
        <label htmlFor={emailId} className="block font-medium text-paper-ink">
          {t('searchSettings.emailLabel')}
        </label>
        <input
          id={emailId}
          name="scholarContactEmail"
          type="email"
          autoComplete="email"
          autoCorrect="off"
          autoCapitalize="none"
          spellCheck={false}
          value={draft.contactEmail}
          onChange={(e) => onChange({ ...draft, contactEmail: e.target.value })}
          placeholder={t('searchSettings.emailPlaceholder')}
          aria-describedby={emailHintId}
          className={fieldClass}
        />
        <p id={emailHintId} className="mt-1 text-[11px] leading-relaxed text-paper-muted">
          {t('searchSettings.emailHint')}
        </p>
      </div>

      {/* Optional Semantic Scholar API Key (OS Keyring) */}
      <div>
        <div className="flex items-center justify-between gap-2">
          <label htmlFor={s2KeyId} className="font-medium text-paper-ink">
            {t('searchSettings.s2KeyLabel')}
          </label>
          {hasStoredS2Key && (
            <span className="inline-flex items-center gap-1 rounded-md bg-[var(--amber-soft)] px-1.5 py-0.5 text-[10px] font-medium text-paper-goldtext">
              <KeyRound className="h-2.5 w-2.5" aria-hidden="true" />
              {t('settings.storedInKeyring')}
            </span>
          )}
        </div>
        <div className="mt-1 flex items-center gap-1.5">
          <input
            id={s2KeyId}
            name="semanticScholarApiKey"
            type="password"
            autoComplete="new-password"
            autoCorrect="off"
            autoCapitalize="none"
            spellCheck={false}
            value={draft.semanticScholarApiKey}
            onChange={(e) => onChange({ ...draft, semanticScholarApiKey: e.target.value })}
            placeholder={
              hasStoredS2Key
                ? t('settings.savedKeyPlaceholder')
                : t('searchSettings.s2KeyPlaceholder')
            }
            className="min-w-0 flex-1 rounded-lg border border-[color:var(--hairline-strong)] bg-paper-card/70 px-2.5 py-1.5 text-xs text-paper-ink transition-colors focus:border-[color:var(--amber-line)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-paper-gold"
          />
          {hasStoredS2Key && (
            <button
              type="button"
              disabled={clearingKey}
              onClick={async () => {
                setClearingKey(true);
                try {
                  await onClearStoredS2Key();
                } finally {
                  setClearingKey(false);
                }
              }}
              aria-label={t('settings.clearKey')}
              title={t('settings.clearKey')}
              className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-[color:var(--hairline-strong)] px-2 py-1.5 text-[11px] text-paper-muted transition-colors hover:bg-[var(--hover-wash)] hover:text-paper-ink disabled:opacity-50"
            >
              <Trash2 className="h-3 w-3" aria-hidden="true" />
              <span>{t('settings.clearKey')}</span>
            </button>
          )}
        </div>
      </div>

      {/* Optional Institution EZproxy Prefix */}
      <div>
        <label htmlFor={ezproxyId} className="block font-medium text-paper-ink">
          {t('searchSettings.ezproxyLabel')}
        </label>
        <input
          id={ezproxyId}
          name="ezproxyPrefix"
          type="url"
          autoCorrect="off"
          autoCapitalize="none"
          spellCheck={false}
          value={draft.ezproxyPrefix}
          onChange={(e) => {
            onChange({ ...draft, ezproxyPrefix: e.target.value });
            if (localEzproxyError) setLocalEzproxyError(null);
            onClearEzproxyError?.();
          }}
          onBlur={() => {
            if (draft.ezproxyPrefix.trim() && !isValidEzproxyPrefix(draft.ezproxyPrefix)) {
              setLocalEzproxyError(t('searchSettings.ezproxyInvalid'));
            }
          }}
          placeholder={t('searchSettings.ezproxyPlaceholder')}
          aria-invalid={visibleEzproxyError ? 'true' : undefined}
          aria-describedby={visibleEzproxyError ? `${ezproxyHintId} ${ezproxyErrorId}` : ezproxyHintId}
          className={fieldClass}
        />
        <p id={ezproxyHintId} className="mt-1 text-[11px] leading-relaxed text-paper-muted">
          {t('searchSettings.ezproxyHint')}
        </p>
        {visibleEzproxyError && (
          <p
            id={ezproxyErrorId}
            role="alert"
            className="mt-1 rounded-md border border-red-500/35 bg-red-500/10 px-2.5 py-1 text-[11px] text-paper-ink"
          >
            {visibleEzproxyError}
          </p>
        )}
      </div>
    </div>
  );
}
