CREATE TABLE scholar_reference_cache (
    lookup_key TEXT PRIMARY KEY, record TEXT NOT NULL CHECK(json_valid(record)),
    title TEXT AS (record ->> '$.title'), authors_json TEXT AS (record -> '$.authors'),
    year INTEGER AS (record ->> '$.year'), venue TEXT AS (record ->> '$.venue'),
    citation_count INTEGER AS (record ->> '$.citedByCount'), abstract_text TEXT AS (record ->> '$.abstractSnippet'),
    oa_pdf_url TEXT AS (record ->> '$.openAccessPdfUrl'), bibtex TEXT AS (record ->> '$.bibtex'),
    doi TEXT AS (record ->> '$.doi'), arxiv_id TEXT AS (record ->> '$.arxivId'), openalex_id TEXT,
    source TEXT AS (record ->> '$.sources[0]'), updated_at INTEGER NOT NULL DEFAULT (unixepoch())
) WITHOUT ROWID;
CREATE TABLE scholar_graph_cache (
    work_key TEXT NOT NULL, direction TEXT NOT NULL, works_json TEXT NOT NULL CHECK(json_valid(works_json)),
    updated_at INTEGER NOT NULL DEFAULT (unixepoch()), PRIMARY KEY(work_key,direction)
) WITHOUT ROWID;
