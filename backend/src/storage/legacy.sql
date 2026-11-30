CREATE TABLE IF NOT EXISTS papers (
   paper_hash TEXT PRIMARY KEY,
   file_path TEXT,
   file_name TEXT NOT NULL,
   sample_id TEXT,
   num_pages INTEGER NOT NULL DEFAULT 0,
   last_page INTEGER NOT NULL DEFAULT 1,
   last_scroll_top REAL NOT NULL DEFAULT 0,
   scale REAL NOT NULL DEFAULT 1.25,
   last_opened_at INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS pins (
   paper_hash TEXT NOT NULL,
   id TEXT NOT NULL,
   payload_json TEXT NOT NULL,
   sort_order INTEGER NOT NULL DEFAULT 0,
   PRIMARY KEY (paper_hash, id),
   FOREIGN KEY (paper_hash) REFERENCES papers(paper_hash) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS highlights (
   paper_hash TEXT NOT NULL,
   id TEXT NOT NULL,
   payload_json TEXT NOT NULL,
   PRIMARY KEY (paper_hash, id),
   FOREIGN KEY (paper_hash) REFERENCES papers(paper_hash) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS translations (
   paper_hash TEXT NOT NULL,
   block_hash TEXT NOT NULL,
   provider_key TEXT NOT NULL,
   model TEXT NOT NULL,
   target_lang TEXT NOT NULL,
   translated_text TEXT NOT NULL,
   updated_at INTEGER NOT NULL,
   PRIMARY KEY (paper_hash, block_hash, provider_key, model, target_lang)
);
CREATE TABLE IF NOT EXISTS explanations (
   cache_key TEXT PRIMARY KEY,
   paper_hash TEXT NOT NULL,
   markdown TEXT NOT NULL,
   updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS paper_terms (
   paper_hash TEXT NOT NULL,
   term TEXT NOT NULL,
   translation TEXT NOT NULL,
   locked INTEGER NOT NULL DEFAULT 0,
   updated_at INTEGER NOT NULL DEFAULT 0,
   PRIMARY KEY (paper_hash, term)
);
CREATE TABLE IF NOT EXISTS kv (
   key TEXT PRIMARY KEY,
   value_json TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_papers_last_opened ON papers(last_opened_at DESC);
CREATE INDEX IF NOT EXISTS idx_translations_lookup
   ON translations(paper_hash, provider_key, model, target_lang);
CREATE INDEX IF NOT EXISTS idx_explanations_paper ON explanations(paper_hash);
