CREATE TABLE domain_terms (
    domain TEXT NOT NULL,
    src_lang TEXT NOT NULL,
    dst_lang TEXT NOT NULL,
    norm TEXT NOT NULL,
    term TEXT NOT NULL,
    translation TEXT NOT NULL,
    layer TEXT NOT NULL CHECK(layer IN ('standard','user')),
    locked INTEGER NOT NULL DEFAULT 0,
    pack_version TEXT,
    source_id TEXT,
    updated_at INTEGER NOT NULL,
    deleted_at INTEGER,
    PRIMARY KEY(domain, src_lang, dst_lang, norm, layer)
) WITHOUT ROWID;

CREATE TABLE glossary_packs (
    domain TEXT PRIMARY KEY,
    version TEXT NOT NULL,
    sha256 TEXT NOT NULL,
    source_url TEXT,
    term_count INTEGER NOT NULL,
    installed_at INTEGER NOT NULL
);

ALTER TABLE paper_terms ADD COLUMN origin TEXT NOT NULL DEFAULT 'legacy'
    CHECK(origin IN ('legacy','user','llm'));
ALTER TABLE translations ADD COLUMN stage TEXT NOT NULL DEFAULT 'draft'
    CHECK(stage IN ('draft','polished'));
ALTER TABLE translations ADD COLUMN glossary_fingerprint TEXT NOT NULL DEFAULT '';
ALTER TABLE translations ADD COLUMN reviewed_at INTEGER;
ALTER TABLE translations ADD COLUMN encoded_text TEXT;
ALTER TABLE translations ADD COLUMN base_hash TEXT NOT NULL DEFAULT '';
