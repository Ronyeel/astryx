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

pub(crate) struct ActiveAnalysisGuard {
    control: Arc<AnalysisControl>,
    project_id: String,
}

impl Drop for ActiveAnalysisGuard {
    fn drop(&mut self) {
        self.control.finish(&self.project_id);
    }
}

impl AnalysisControl {
    pub fn start(
        self: &Arc<Self>,
        project_id: String,
    ) -> Result<(Arc<AtomicBool>, ActiveAnalysisGuard), CommandError> {
        let mut active = self
            .active
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        if active.is_some() {
            return Err(CommandError::analysis_already_running());
        }

        let cancellation = Arc::new(AtomicBool::new(false));
        *active = Some(ActiveAnalysis {
            project_id: project_id.clone(),
            cancellation: Arc::clone(&cancellation),
        });
        Ok((
            cancellation,
            ActiveAnalysisGuard {
                control: Arc::clone(self),
                project_id,
            },
        ))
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
