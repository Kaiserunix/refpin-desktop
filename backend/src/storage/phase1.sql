CREATE VIRTUAL TABLE IF NOT EXISTS library_fts USING fts5(
    paper_hash UNINDEXED, file_name UNINDEXED, source_kind UNINDEXED, page_number UNINDEXED,
    snippet, tokenize='unicode61 remove_diacritics 2'
);
CREATE TABLE canvas_edges (
    paper_hash TEXT NOT NULL,
    id TEXT NOT NULL,
    payload_json TEXT NOT NULL,
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    deleted_at INTEGER,
    from_id GENERATED ALWAYS AS (json_extract(payload_json, '$.fromId')) VIRTUAL,
    from_port GENERATED ALWAYS AS (json_extract(payload_json, '$.fromPort')) VIRTUAL,
    to_id GENERATED ALWAYS AS (json_extract(payload_json, '$.toId')) VIRTUAL,
    to_port GENERATED ALWAYS AS (json_extract(payload_json, '$.toPort')) VIRTUAL,
    label GENERATED ALWAYS AS (json_extract(payload_json, '$.label')) VIRTUAL,
    style GENERATED ALWAYS AS (json_extract(payload_json, '$.style')) VIRTUAL,
    color GENERATED ALWAYS AS (json_extract(payload_json, '$.color')) VIRTUAL,
    PRIMARY KEY (paper_hash, id)
);
CREATE TABLE canvas_groups (
    paper_hash TEXT NOT NULL,
    id TEXT NOT NULL,
    payload_json TEXT NOT NULL,
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    deleted_at INTEGER,
    title GENERATED ALWAYS AS (json_extract(payload_json, '$.title')) VIRTUAL,
    x GENERATED ALWAYS AS (json_extract(payload_json, '$.x')) VIRTUAL,
    y GENERATED ALWAYS AS (json_extract(payload_json, '$.y')) VIRTUAL,
    width GENERATED ALWAYS AS (json_extract(payload_json, '$.width')) VIRTUAL,
    height GENERATED ALWAYS AS (json_extract(payload_json, '$.height')) VIRTUAL,
    color GENERATED ALWAYS AS (json_extract(payload_json, '$.color')) VIRTUAL,
    collapsed GENERATED ALWAYS AS (json_extract(payload_json, '$.collapsed')) VIRTUAL,
    PRIMARY KEY (paper_hash, id)
);
CREATE TABLE cross_canvas_cards (
    paper_hash TEXT NOT NULL,
    id TEXT NOT NULL,
    payload_json TEXT NOT NULL,
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    deleted_at INTEGER,
    source_paper_hash GENERATED ALWAYS AS (json_extract(payload_json, '$.sourcePaperHash')) VIRTUAL,
    source_file_name GENERATED ALWAYS AS (json_extract(payload_json, '$.sourceFileName')) VIRTUAL,
    asset_key GENERATED ALWAYS AS (json_extract(payload_json, '$.assetKey')) VIRTUAL,
    page_number GENERATED ALWAYS AS (json_extract(payload_json, '$.pageNumber')) VIRTUAL,
    x GENERATED ALWAYS AS (json_extract(payload_json, '$.canvasX')) VIRTUAL,
    y GENERATED ALWAYS AS (json_extract(payload_json, '$.canvasY')) VIRTUAL,
    title GENERATED ALWAYS AS (json_extract(payload_json, '$.title')) VIRTUAL,
    note GENERATED ALWAYS AS (json_extract(payload_json, '$.noteText')) VIRTUAL,
    group_id GENERATED ALWAYS AS (json_extract(payload_json, '$.groupId')) VIRTUAL,
    PRIMARY KEY (paper_hash, id)
);
CREATE TABLE cross_canvas_edges (
    paper_hash TEXT NOT NULL,
    id TEXT NOT NULL,
    payload_json TEXT NOT NULL,
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    deleted_at INTEGER,
    from_id GENERATED ALWAYS AS (json_extract(payload_json, '$.fromId')) VIRTUAL,
    from_port GENERATED ALWAYS AS (json_extract(payload_json, '$.fromPort')) VIRTUAL,
    to_id GENERATED ALWAYS AS (json_extract(payload_json, '$.toId')) VIRTUAL,
    to_port GENERATED ALWAYS AS (json_extract(payload_json, '$.toPort')) VIRTUAL,
    label GENERATED ALWAYS AS (json_extract(payload_json, '$.label')) VIRTUAL,
    style GENERATED ALWAYS AS (json_extract(payload_json, '$.style')) VIRTUAL,
    color GENERATED ALWAYS AS (json_extract(payload_json, '$.color')) VIRTUAL,
    PRIMARY KEY (paper_hash, id)
);

CREATE TABLE paper_pages (
    paper_id TEXT NOT NULL REFERENCES papers(paper_hash) ON DELETE CASCADE,
    page_number INTEGER NOT NULL CHECK (page_number > 0),
    raw_text TEXT NOT NULL,
    text_hash TEXT NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (paper_id, page_number)
);
CREATE VIRTUAL TABLE paper_pages_fts USING fts5(tokens, tokenize='unicode61 remove_diacritics 2');
CREATE TRIGGER paper_pages_delete AFTER DELETE ON paper_pages BEGIN
    DELETE FROM paper_pages_fts WHERE rowid = old.rowid;
END;
