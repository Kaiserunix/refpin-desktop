CREATE TABLE llm_usage_ledger (
 id INTEGER PRIMARY KEY, task_kind TEXT NOT NULL, model TEXT NOT NULL, provider TEXT NOT NULL,
 prompt_tokens INTEGER NOT NULL, completion_tokens INTEGER NOT NULL, estimated_cost_usd REAL NOT NULL,
 paper_hash TEXT, created_at INTEGER NOT NULL DEFAULT (unixepoch())
);
CREATE INDEX llm_usage_date ON llm_usage_ledger(created_at);
CREATE TABLE paper_chunks (
 id INTEGER PRIMARY KEY AUTOINCREMENT, paper_hash TEXT NOT NULL REFERENCES papers(paper_hash) ON DELETE CASCADE,
 page_number INTEGER NOT NULL CHECK(page_number>0), chunk_index INTEGER NOT NULL,
 asset_id TEXT, asset_label TEXT, chunk_text TEXT NOT NULL, text_hash TEXT NOT NULL,
 updated_at INTEGER NOT NULL DEFAULT (unixepoch())
);
CREATE UNIQUE INDEX paper_chunk_source ON paper_chunks(paper_hash,page_number,ifnull(asset_id,''),chunk_index);
CREATE TABLE paper_chunk_embeddings (
 chunk_id INTEGER NOT NULL REFERENCES paper_chunks(id) ON DELETE CASCADE, embedding_model TEXT NOT NULL,
 embedding_dim INTEGER NOT NULL CHECK(embedding_dim>0), embedding_blob BLOB NOT NULL CHECK(length(embedding_blob)=4*embedding_dim),
 updated_at INTEGER NOT NULL DEFAULT (unixepoch()), PRIMARY KEY(chunk_id,embedding_model)
);
CREATE VIRTUAL TABLE paper_chunks_fts USING fts5(tokens);
CREATE TRIGGER paper_chunk_removed AFTER DELETE ON paper_chunks BEGIN
 DELETE FROM paper_chunks_fts WHERE rowid=OLD.id;
END;
CREATE TRIGGER paper_chunks_soft_delete AFTER UPDATE OF deleted_at ON papers WHEN NEW.deleted_at IS NOT NULL BEGIN
 DELETE FROM paper_chunks WHERE paper_hash=NEW.paper_hash;
END;
