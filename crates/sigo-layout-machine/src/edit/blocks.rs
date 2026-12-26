use alloc::borrow::ToOwned;
use alloc::string::{String, ToString};
use alloc::vec::Vec;
use serde_json::{Map, Value};
use sigo_types::id::{GroupId, PaneId, TerminalId};

pub(super) fn make_terminal_block(
    pane_id: &PaneId,
    terminal: &TerminalId,
    title: Option<&str>,
) -> Value {
    let mut content = Map::new();
    content.insert(
        String::from("terminal"),
        Value::String(terminal.to_string()),
    );
    let mut block = Map::new();
    block.insert(String::from("id"), Value::String(pane_id.to_string()));
    block.insert(String::from("type"), Value::String(String::from("block")));
    if let Some(t) = title
        && !t.trim().is_empty()
    {
        block.insert(String::from("title"), Value::String(t.trim().to_owned()));
    }
    block.insert(String::from("content"), Value::Object(content));
    Value::Object(block)
}

pub(super) fn make_file_block(pane_id: &PaneId, path: &str) -> Value {
    let mut file = Map::new();
    file.insert(String::from("path"), Value::String(path.to_owned()));
    let mut content = Map::new();
    content.insert(String::from("file"), Value::Object(file));
    let mut block = Map::new();
    block.insert(String::from("id"), Value::String(pane_id.to_string()));
    block.insert(String::from("type"), Value::String(String::from("block")));
    block.insert(String::from("content"), Value::Object(content));
    Value::Object(block)
}

pub(super) fn make_split_node(id: &GroupId, axis_type: &str, children: Vec<Value>) -> Value {
    let mut node = Map::new();
    node.insert(String::from("id"), Value::String(id.to_string()));
    node.insert(String::from("type"), Value::String(axis_type.to_owned()));
    node.insert(String::from("children"), Value::Array(children));
    Value::Object(node)
}
