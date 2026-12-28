//! What Lark refuses of a card.

use serde_json::Value;

/// The properties that Lark knows of the elements that Sigo uses. Any other one is an error.
fn is_known_element(element: &Value) -> bool {
    let known = |value: &Value, names: &[&str]| {
        let object = value.as_object().unwrap();
        object.keys().all(|key| names.contains(&key.as_str()))
    };
    let is_text =
        |text: &Value| text["tag"] == "plain_text" && known(text, &["tag", "content", "lines"]);
    match element["tag"].as_str().unwrap() {
        "markdown" => known(element, &["tag", "content", "text_size"]),
        "div" => {
            known(element, &["tag", "icon", "text"])
                && known(&element["icon"], &["tag", "token", "color"])
                && is_text(&element["text"])
        }
        "button" => {
            known(element, &["tag", "type", "size", "text", "behaviors"])
                && is_text(&element["text"])
                && element["behaviors"].as_array().unwrap().iter().all(|b| {
                    match b["type"].as_str().unwrap() {
                        "callback" => known(b, &["type", "value"]) && b["value"].is_object(),
                        "open_url" => known(b, &["type", "default_url"]),
                        _ => false,
                    }
                })
        }
        "column_set" => {
            known(
                element,
                &["tag", "flex_mode", "horizontal_spacing", "columns"],
            ) && element["columns"].as_array().unwrap().iter().all(|column| {
                column["tag"] == "column"
                    && known(
                        column,
                        &["tag", "width", "weight", "vertical_align", "elements"],
                    )
                    && column["elements"]
                        .as_array()
                        .unwrap()
                        .iter()
                        .all(is_known_element)
            })
        }
        _ => false,
    }
}

/// Why Lark refuses a card: only what is known from the real one.
pub(super) fn card_problem(card: &Value) -> Option<String> {
    let known = |value: &Value, names: &[&str]| {
        let object = value.as_object().unwrap();
        object.keys().all(|key| names.contains(&key.as_str()))
    };
    if card["schema"] != "2.0"
        || !known(card, &["schema", "config", "header", "body"])
        || !known(&card["config"], &["update_multi", "summary", "width_mode"])
    {
        return Some("ErrCode: 200621; ErrMsg: parse card json err".to_owned());
    }
    let header = &card["header"];
    let known_header = header.is_null()
        || known(header, &["title"]) && known(&header["title"], &["tag", "content"]);
    if !known_header {
        return Some("ErrCode: 200621; ErrMsg: unknown property".to_owned());
    }
    let elements = card["body"]["elements"].as_array().unwrap();
    if !elements.iter().all(is_known_element) {
        return Some("ErrCode: 200621; ErrMsg: unknown property".to_owned());
    }
    let mut tables = 0;
    for element in card["body"]["elements"].as_array().unwrap() {
        let mut code = false;
        for line in element["content"].as_str().unwrap_or_default().lines() {
            if line.starts_with("```") {
                code = !code;
            } else if !code {
                tables += usize::from(line.starts_with("| ---") || line.starts_with("| :--"));
            }
        }
    }
    (tables > 3).then(|| "ErrCode: 11310; ErrMsg: card table number over limit".to_owned())
}
