use std::{io, path::Path};

use tracing_appender::non_blocking::WorkerGuard;
use tracing_subscriber::{filter::EnvFilter, fmt, util::SubscriberInitExt};

pub fn initialize(log_directory: &Path) -> io::Result<WorkerGuard> {
    std::fs::create_dir_all(log_directory)?;

    let file_appender = tracing_appender::rolling::daily(log_directory, "astryx.log");
    let (writer, guard) = tracing_appender::non_blocking(file_appender);
    let filter = EnvFilter::try_from_default_env().unwrap_or_else(|_| EnvFilter::new("info"));

    fmt()
        .json()
        .with_env_filter(filter)
        .with_writer(writer)
        .finish()
        .try_init()
        .map_err(io::Error::other)?;

    Ok(guard)
}
