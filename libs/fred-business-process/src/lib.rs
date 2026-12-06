//! Deterministic method validation and review preview, without I/O or authority.
//! Callers authenticate users and resolve document versions before constructing a review.

mod evaluate;
mod examples;
mod model;

pub use evaluate::{preview, validate_method};
pub use examples::example_methods;
pub use model::*;
