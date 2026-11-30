use super::Request;
use crate::storage::SqliteStorage;
use rusqlite::{params, Row};
use serde::Serialize;
use std::collections::BTreeMap;
#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Usage {
    pub prompt_tokens: u64,
    pub completion_tokens: u64,
    pub estimated_cost_usd: f64,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UsageSummary {
    pub total: Usage,
    pub today: Usage,
    pub per_model: BTreeMap<String, Usage>,
}
fn read(row: &Row<'_>) -> rusqlite::Result<Usage> {
    Ok(Usage {
        prompt_tokens: row.get(0)?,
        completion_tokens: row.get(1)?,
        estimated_cost_usd: row.get(2)?,
    })
}
impl SqliteStorage {
    pub(super) fn record_usage(
        &self,
        req: &Request,
        model: &str,
        usage: Usage,
    ) -> Result<(), String> {
        self.lock_connection().map_err(|e|e.to_string())?.execute("INSERT INTO llm_usage_ledger(task_kind,model,provider,prompt_tokens,completion_tokens,estimated_cost_usd,paper_hash) VALUES(?,?,?,?,?,?,?)",params![req.task_kind.name(),model,req.provider,usage.prompt_tokens,usage.completion_tokens,usage.estimated_cost_usd,req.paper_hash]).map_err(|e|e.to_string())?;
        Ok(())
    }
    pub fn clear_usage(&self) -> Result<(), String> {
        self.lock_connection()
            .map_err(|e| e.to_string())?
            .execute("DELETE FROM llm_usage_ledger", [])
            .map_err(|e| e.to_string())?;
        Ok(())
    }
    pub fn usage_summary(&self) -> Result<UsageSummary, String> {
        let conn = self.lock_connection().map_err(|e| e.to_string())?;
        let sums="coalesce(sum(prompt_tokens),0),coalesce(sum(completion_tokens),0),coalesce(sum(estimated_cost_usd),0)";
        let totals = |filter: &str| {
            conn.query_row(
                &format!("SELECT {sums} FROM llm_usage_ledger {filter}"),
                [],
                read,
            )
            .map_err(|e| e.to_string())
        };
        let mut q = conn
            .prepare(&format!(
                "SELECT {sums},model FROM llm_usage_ledger GROUP BY model"
            ))
            .map_err(|e| e.to_string())?;
        let per_model = q
            .query_map([], |r| Ok((r.get::<_, String>(3)?, read(r)?)))
            .map_err(|e| e.to_string())?
            .collect::<Result<_, _>>()
            .map_err(|e| e.to_string())?;
        Ok(UsageSummary {
            total: totals("")?,
            today: totals("WHERE created_at >= unixepoch('now','localtime','start of day','utc')")?,
            per_model,
        })
    }
}
