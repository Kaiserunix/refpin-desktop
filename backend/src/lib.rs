pub mod cache;
pub mod credentials;
pub mod library_bridge;
#[cfg(test)]
mod library_bridge_tests;
pub mod llm;
#[cfg(test)]
mod mock_http;
pub mod parser;
pub mod proxy;
pub mod rag;
pub mod schema;
pub mod scholar;
pub mod storage;
pub mod sync;
pub mod terminology;

use std::fmt;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum BackendError {
    NotImplemented(&'static str),
    InvalidInput(String),
    Io(String),
    Network(String),
    Conflict(String),
    Security(String),
    SchemaTooNew(i64),
}

impl fmt::Display for BackendError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::NotImplemented(feature) => {
                write!(f, "backend feature not implemented: {feature}")
            }
            Self::InvalidInput(msg) => write!(f, "invalid input: {msg}"),
            Self::Io(msg) => write!(f, "io error: {msg}"),
            Self::Network(msg) => write!(f, "network error: {msg}"),
            Self::Conflict(msg) => write!(f, "sync conflict: {msg}"),
            Self::SchemaTooNew(version) => {
                write!(f, "SchemaTooNew: unsupported database version {version}")
            }
            Self::Security(msg) => write!(f, "security error: {msg}"),
        }
    }
}

impl std::error::Error for BackendError {}

pub type BackendResult<T> = Result<T, BackendError>;
