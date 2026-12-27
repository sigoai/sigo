use rusqlite::{Row, types::Type};
use sigo_types::id::IdError;

/// Validate an identifier in a TEXT column, retaining the column and cause on failure.
pub fn row_id<T>(row: &Row<'_>, index: usize) -> rusqlite::Result<T>
where
    T: for<'a> TryFrom<&'a str, Error = IdError>,
{
    parse(row.get_ref(index)?.as_str()?, index)
}

/// Only SQL NULL denotes an absent identifier.
pub fn row_optional_id<T>(row: &Row<'_>, index: usize) -> rusqlite::Result<Option<T>>
where
    T: for<'a> TryFrom<&'a str, Error = IdError>,
{
    let value = row.get_ref(index)?;
    if value == rusqlite::types::ValueRef::Null {
        return Ok(None);
    }
    parse(value.as_str()?, index).map(Some)
}

fn parse<T>(value: &str, index: usize) -> rusqlite::Result<T>
where
    T: for<'a> TryFrom<&'a str, Error = IdError>,
{
    T::try_from(value)
        .map_err(|err| rusqlite::Error::FromSqlConversionFailure(index, Type::Text, Box::new(err)))
}
