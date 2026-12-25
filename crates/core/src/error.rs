use thiserror::Error;

#[derive(Error, Debug)]
pub enum AppError {
    #[error("Database error: {0}")]
    Db(#[from] rusqlite::Error),

    #[error("Serialization error: {0}")]
    Serde(#[from] serde_json::Error),

    #[error("I/O error: {0}")]
    Io(#[from] std::io::Error),

    #[error("Network/HTTP error: {0}")]
    Http(#[from] reqwest::Error),

    #[error("Entity not found: {0}")]
    NotFound(String),

    #[error("Invalid operation: {0}")]
    InvalidOperation(String),

    #[error("The free daily Cloudflare limit is used up. Changes stay on this device and upload after the reset.")]
    CloudLimitReached,
}

pub type Result<T> = std::result::Result<T, AppError>;
