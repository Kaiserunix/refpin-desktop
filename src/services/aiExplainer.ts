import type {
  ExplainTargetRequest,
  TranslateProfile,
  TranslateTargetLang,
} from '../domain/desktop';

export interface StreamExplainOptions {
  profile: TranslateProfile;
  onChunk: (delta: string, fullText: string) => void;
  signal?: AbortSignal;
  bypassCache?: boolean;
}

export interface StreamExplainResult {
  markdown: string;
  cached: boolean;
}

export function buildExplainCacheKey(
  request: ExplainTargetRequest,
  targetLang: TranslateTargetLang,
): string {
  return JSON.stringify([
    request.paperHash,
    request.kind,
    request.assetKey ?? request.title,
    request.pageNumber,
    targetLang,
  ]);
}

export async function streamExplainTarget(
  _request: ExplainTargetRequest,
  _opts: StreamExplainOptions,
): Promise<StreamExplainResult> {
  return { markdown: '', cached: false };
}
