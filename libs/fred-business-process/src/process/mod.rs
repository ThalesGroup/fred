//! Business process formalism (schema 2): a YAML document with roles, phases,
//! activities nested in them (two levels at most) and checkpoints between phases or
//! between the activities of a phase or an activity.
//! The YAML text is the single source; this module reads and validates it, derives
//! the displayed statuses from stored facts and classifies a project's adjustments.
//! Pure: no I/O, no authority.

mod apply;
mod edit;
mod model;
mod outline;
mod parse;
mod references;
mod state;
mod summary;
mod upgrade;

pub use apply::{ApplyChange, ApplyPlan, diff_for_apply, reconcile_state, rewrite_agents};
pub use edit::{
    EditOutcome, EditRefusal, FORMAT_REFERENCE, MAX_OPERATIONS, ProcessOperation, apply_operations,
    write_whole,
};
pub use model::*;
pub use outline::{OutlineEntry, outline};
pub use parse::*;
pub use references::ReferenceChange;
pub use state::*;
pub use summary::{DraftChange, DraftChanges};
pub use upgrade::{
    GateDecision, GateUpgrade, MovedGate, upgrade_gate_state, upgrade_gates, upgrade_guidance,
    upgrade_review_state, upgrade_reviews,
};

#[cfg(test)]
mod checkpoint_tests;
#[cfg(test)]
mod edit_tests;
#[cfg(test)]
mod nested_tests;
#[cfg(test)]
mod reference_tests;
#[cfg(test)]
mod scale_tests;
#[cfg(test)]
mod tests;
