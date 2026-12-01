export interface SchedulerConfig {
  fastModel: string;
  strongModel: string;
  rpm: number;
  tpm: number;
  inputUsdPerMillion: number;
  outputUsdPerMillion: number;
  strongInputUsdPerMillion?: number | null;
  strongOutputUsdPerMillion?: number | null;
  embeddings: { provider: 'local' | 'ollama' | 'openai'; endpoint: string; model: string };
}

export interface SchedulerStatus {
  paused: boolean;
  offline: boolean;
  queued: number;
  running: number;
}
export interface ModelProfile {
  endpoint: string;
  model: string;
  provider: string;
}
export interface SchedulerRequest extends ModelProfile {
  paperHash?: string;
  taskKind: 'batch_translate' | 'deep_explain' | 'term_extract' | 'section_polish';
  priority?: number;
  polishMode?: 'off' | 'fast' | 'strong';
  stream?: boolean;
  generation?: number;
  messages: Array<{ role: string; content: string }>;
}
export interface LlmStreamDelta {
  requestId: string;
  paperHash: string | null;
  generation: number;
  delta: string;
}
export interface TokenUsage {
  promptTokens: number;
  completionTokens: number;
  estimatedCostUsd: number;
}
export interface UsageSummary {
  total: TokenUsage;
  today: TokenUsage;
  perModel: Record<string, TokenUsage>;
}
export interface IndexStats {
  papers: number;
  chunks: number;
  embeddings: number;
}
export interface RagSource {
  pageNumber: number;
  assetId?: string;
  assetLabel?: string;
  text: string;
}
export interface Citation {
  paperHash: string;
  paperTitle: string;
  pageNumber: number;
  assetId: string | null;
  assetLabel: string | null;
  excerpt: string;
  score: number;
}
export interface LibraryAnswer {
  answer: string | null;
  citations: Citation[];
  synthesisFailed?: boolean;
}
export interface UpdateReport {
  status: 'not_configured' | 'up_to_date' | 'update_available' | 'offline' | 'error';
  currentVersion: string;
  availableVersion?: string;
  releaseNotes?: string;
  message?: string;
}
