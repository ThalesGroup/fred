//! Declarative project organization validation, without I/O or authority.
//! Callers authenticate users and resolve source document versions.

mod model;
mod workspace;
mod workspace_evaluate;

pub use model::*;
pub use workspace::*;
pub use workspace_evaluate::{preview_workspace, validate_workspace};

#[cfg(test)]
mod workspace_tests;
