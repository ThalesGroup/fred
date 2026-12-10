//! Business process formalism (schema 2): a YAML document with roles, phases,
//! activities and tasks. The YAML text is the single source; this module reads
//! and validates it, derives the displayed statuses from stored facts and
//! classifies a project's adjustments. Pure: no I/O, no authority.

mod apply;
mod model;
mod parse;
mod state;

pub use apply::{ApplyChange, ApplyPlan, diff_for_apply, reconcile_state, rewrite_agents};
pub use model::*;
pub use parse::*;
pub use state::*;

#[cfg(test)]
mod tests;
