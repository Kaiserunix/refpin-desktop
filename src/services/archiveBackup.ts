import type { ArchiveBackupPayload } from '../domain/desktop';
import { desktopAdapter } from '../platform/desktopAdapter';

export interface BuildArchiveOptions {
  includeApiKey?: boolean;
  includeTranslations?: boolean;
}

export interface RestoreArchiveResult {
  papersImported: number;
  papersSkipped: number;
  translationsImported: number;
}

export async function buildArchiveBackup(
  opts?: BuildArchiveOptions,
): Promise<ArchiveBackupPayload> {
  const raw = await desktopAdapter.exportArchive(Boolean(opts?.includeApiKey));
  return JSON.parse(raw) as ArchiveBackupPayload;
}

export async function restoreArchiveBackup(json: string): Promise<RestoreArchiveResult> {
  const result = await desktopAdapter.importArchive(json);
  return {
    papersImported: result.papersImported,
    papersSkipped: 0,
    translationsImported: result.translationsImported,
  };
}
