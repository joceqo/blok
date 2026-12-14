use super::{Skill, inventory};
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet};
use std::path::Path;
use unicode_normalization::UnicodeNormalization;

pub(super) const ID: &str = "library:skills";
const TITLE: &str = "Skills";
const PAGE_SIZE: usize = 50;
const COLUMNS: &[(&str, &str, &str)] = &[
    ("name", "Nom", "title"),
    ("description", "Description", "text"),
    ("agents", "Agents détectés", "multiSelect"),
    ("variants", "Variantes", "number"),
    ("source", "Source", "url"),
];

pub(super) fn matches_request(message: &Value) -> bool {
    let args = &message["params"]["arguments"];
    args["database"] == ID && args["page"] == ID
}

fn payload(result: &Value) -> Option<Value> {
    serde_json::from_str(result.pointer("/content/0/text")?.as_str()?).ok()
}

fn agents(skills: &BTreeMap<String, Skill>) -> BTreeSet<&'static str> {
    skills
        .values()
        .flat_map(|skill| skill.agents.iter().copied())
        .collect()
}

pub(super) fn append_to_catalog(result: &mut Value, home: &Path) {
    let Some(mut data) = payload(result) else {
        return;
    };
    let Some(databases) = data["databases"].as_array_mut() else {
        return;
    };
    if databases
        .iter()
        .any(|entry| entry["id"] == ID && entry["page"] == ID)
    {
        return;
    }
    let options = agents(&inventory(home, None))
        .into_iter()
        .map(|agent| json!({"id": agent, "label": agent}))
        .collect::<Vec<_>>();
    let columns = COLUMNS
        .iter()
        .map(|&(id, name, kind)| {
            let options: &[Value] = if id == "agents" { &options } else { &[] };
            json!({"id": id, "name": name, "type": kind, "options": options})
        })
        .collect::<Vec<_>>();
    databases.push(json!({"page": ID, "pageTitle": "Bibliothèque", "id": ID, "title": TITLE, "columns": columns}));
    result["content"][0]["text"] = json!(data.to_string());
    if result.get("structuredContent").is_some() {
        result["structuredContent"] = data;
    }
}

// Match the workspace database reader's case- and accent-insensitive equality.
fn folded(value: &str) -> String {
    value
        .nfd()
        .filter(|letter| !('\u{0300}'..='\u{036f}').contains(letter))
        .collect::<String>()
        .trim()
        .to_lowercase()
}

fn matches_filter(id: &str, skill: &Skill, column: &str, value: &str) -> bool {
    match column {
        "name" => folded(id) == value,
        "description" => folded(&skill.description) == value,
        "agents" => skill.agents.contains(&value),
        "variants" => skill.variants.len().to_string() == value,
        "source" => {
            let source = skill.installation_source.as_ref().or_else(|| {
                skill
                    .variants
                    .iter()
                    .find_map(|variant| variant.sources.first())
            });
            folded(source.map_or("", |source| source.url.as_str())) == value
        }
        _ => false,
    }
}

pub(super) fn query(
    home: &Path,
    args: Option<&Value>,
    upstream: &Value,
) -> Result<Value, &'static str> {
    const INVALID: &str = "Requête de base invalide.";
    let args = args.and_then(Value::as_object).ok_or(INVALID)?;
    if args.keys().any(|key| {
        !matches!(
            key.as_str(),
            "workspace" | "page" | "database" | "filters" | "offset"
        )
    }) {
        return Err(INVALID);
    }
    let workspace = args
        .get("workspace")
        .and_then(Value::as_str)
        .ok_or("Workspace unavailable")?;
    let available = payload(upstream).and_then(|data| {
        Some(
            data["workspaces"]
                .as_array()?
                .iter()
                .any(|entry| entry["id"] == workspace || entry["slug"] == workspace),
        )
    });
    if available != Some(true) {
        return Err("Workspace unavailable");
    }
    let offset = match args.get("offset") {
        None => 0,
        Some(value) => value
            .as_f64()
            .filter(|value| value.fract() == 0.0 && (0.0..=9_007_199_254_740_991.0).contains(value))
            .and_then(|value| usize::try_from(value as u64).ok())
            .ok_or(INVALID)?,
    };
    let filters = args
        .get("filters")
        .and_then(Value::as_array)
        .filter(|filters| filters.len() <= 8)
        .ok_or(INVALID)?;
    let skills = inventory(home, None);
    let options = agents(&skills);
    let filters = filters
        .iter()
        .map(|filter| {
            let filter = filter
                .as_object()
                .filter(|filter| filter.len() == 2)
                .ok_or(INVALID)?;
            let column = filter
                .get("column")
                .and_then(Value::as_str)
                .ok_or(INVALID)?;
            let raw = filter
                .get("value")
                .and_then(Value::as_str)
                .filter(|value| value.encode_utf16().count() <= 1024)
                .ok_or(INVALID)?;
            if !COLUMNS.iter().any(|&(id, _, _)| id == column) {
                return Err("Colonne inconnue.");
            }
            let value = folded(raw);
            if column == "agents" {
                let mut matching = options
                    .iter()
                    .filter(|&&agent| agent == raw || folded(agent) == value);
                let option = matching
                    .next()
                    .filter(|_| matching.next().is_none())
                    .ok_or("Option inconnue ou ambiguë.")?;
                return Ok((column, (*option).to_owned()));
            }
            Ok((column, value))
        })
        .collect::<Result<Vec<_>, _>>()?;
    let matches = skills
        .iter()
        .filter(|(id, skill)| {
            filters
                .iter()
                .all(|(column, value)| matches_filter(id, skill, column, value))
        })
        .map(|(id, _)| id)
        .collect::<Vec<_>>();
    let rows = matches
        .iter()
        .skip(offset)
        .take(PAGE_SIZE)
        .map(|id| json!({"id": id, "title": id}))
        .collect::<Vec<_>>();
    let mut result = json!({"title": TITLE, "total": matches.len(), "rows": rows});
    let next = offset + rows.len();
    if next < matches.len() {
        result["nextOffset"] = json!(next);
    }
    Ok(result)
}
