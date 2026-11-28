import type { PDFDocumentProxy } from 'pdfjs-dist';
import type {
  CitationBacklink,
  GlossaryEntry,
  GlossaryMention,
  Highlight,
  InlineCitation,
  JumpPosition,
  OutlineItem,
  PaperAsset,
  PinnedItem,
  ReferenceEntry,
} from '../types/paper';

export type Theme = 'light' | 'sepia' | 'dark';
export type DrawerSection = 'assets' | 'outline' | 'glossary' | 'highlights';
export type TranslateViewMode = 'off' | 'overlay' | 'split';
export type TranslateTargetLang = 'zh-CN' | 'en';

export interface TranslateProfile {
  apiBaseUrl: string;
  apiKey: string;
  model: string;
  targetLang: TranslateTargetLang;
  concurrency: number;
  useGlossaryPrompt: boolean;
}

export const DEFAULT_TRANSLATE_PROFILE: TranslateProfile = {
  apiBaseUrl: 'https://api.deepseek.com/v1',
  apiKey: '',
  model: 'deepseek-chat',
  targetLang: 'zh-CN',
  concurrency: 3,
  useGlossaryPrompt: true,
};

export const TRANSLATE_PRESETS = [
  {
    id: 'deepseek',
    label: 'DeepSeek',
    apiBaseUrl: 'https://api.deepseek.com/v1',
    model: 'deepseek-chat',
  },
  {
    id: 'siliconflow',
    label: 'SiliconFlow',
    apiBaseUrl: 'https://api.siliconflow.cn/v1',
    model: 'Qwen/Qwen2.5-7B-Instruct',
  },
  {
    id: 'ollama',
    label: 'Ollama (Local)',
    apiBaseUrl: 'http://127.0.0.1:11434/v1',
    model: 'qwen2.5:7b',
  },
  {
    id: 'openai',
    label: 'OpenAI',
    apiBaseUrl: 'https://api.openai.com/v1',
    model: 'gpt-4o-mini',
  },
] as const;

export interface RecentPaperRecord {
  paperHash: string;
  filePath?: string | null;
  fileName: string;
  sampleId?: string | null;
  numPages: number;
  lastPage: number;
  lastScrollTop: number;
  scale: number;
  lastOpenedAt: number;
  pinCount: number;
}

export interface PersistedTabDescriptor {
  filePath?: string | null;
  sampleId?: string | null;
  fileName: string;
  paperHash?: string | null;
}

export interface PaperTabSession {
  id: string;
  fileName: string;
  filePath: string | null;
  sampleId: string | null;
  paperHash: string | null;
  pdfDoc: PDFDocumentProxy | null;
  numPages: number;
  currentPage: number;
  scale: number;
  scrollTop: number;

  isOpening: boolean;
  isParsing: boolean;
  parseProgress: number;
  error: string | null;
  isImageOnly: boolean;

  outline: OutlineItem[];
  assetsMap: Record<string, PaperAsset>;
  referencesMap: Record<string, ReferenceEntry>;
  citationsByPage: Record<number, InlineCitation[]>;
  glossaryMap: Record<string, GlossaryEntry>;
  glossaryMentionsByPage: Record<number, GlossaryMention[]>;
  backlinksMap: Record<string, CitationBacklink[]>;

  pinnedItems: PinnedItem[];
  highlights: Highlight[];
  jumpHistory: Array<{ origin: JumpPosition; target: JumpPosition }>;
  historyCursor: number;
  historyVisible: boolean;
}
