//! Document and Project link aliases. An empty legacy field means the alias must be derived.

use std::fmt;
use std::marker::PhantomData;

use serde::{Deserialize, Serialize};
use sigo_types::id::{DocumentId, ProjectId};

pub type DocumentShortId = ShortId<DocumentId>;
pub type ProjectShortId = ShortId<ProjectId>;

#[derive(Clone, Debug, Eq, PartialEq, Deserialize, Serialize)]
#[serde(transparent)]
pub struct ShortId<I> {
    value: String,
    #[serde(skip)]
    owner: PhantomData<I>,
}

impl<I> Default for ShortId<I> {
    fn default() -> Self {
        Self::from(String::new())
    }
}

impl<I> From<String> for ShortId<I> {
    fn from(value: String) -> Self {
        Self {
            value,
            owner: PhantomData,
        }
    }
}

impl<I> ShortId<I> {
    pub fn as_str(&self) -> &str {
        &self.value
    }

    pub fn is_empty(&self) -> bool {
        self.value.is_empty()
    }
}

impl<I> fmt::Display for ShortId<I> {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.value)
    }
}
