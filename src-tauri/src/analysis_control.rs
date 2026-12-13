use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc, Mutex,
};

use crate::errors::CommandError;

#[derive(Default)]
pub(crate) struct AnalysisControl {
    active: Mutex<Option<ActiveAnalysis>>,
}

struct ActiveAnalysis {
    project_id: String,
    cancellation: Arc<AtomicBool>,
}

impl AnalysisControl {
    pub fn start(&self, project_id: String) -> Result<Arc<AtomicBool>, CommandError> {
        let mut active = self
            .active
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        if active.is_some() {
            return Err(CommandError::analysis_already_running());
        }

        let cancellation = Arc::new(AtomicBool::new(false));
        *active = Some(ActiveAnalysis {
            project_id,
            cancellation: Arc::clone(&cancellation),
        });
        Ok(cancellation)
    }

    pub fn cancel(&self, project_id: &str) -> Result<(), CommandError> {
        let active = self
            .active
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        let Some(scan) = active.as_ref().filter(|scan| scan.project_id == project_id) else {
            return Err(CommandError::analysis_not_running());
        };
        scan.cancellation.store(true, Ordering::Relaxed);
        Ok(())
    }

    pub fn finish(&self, project_id: &str) {
        let mut active = self
            .active
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        if active
            .as_ref()
            .is_some_and(|scan| scan.project_id == project_id)
        {
            *active = None;
        }
    }
}
