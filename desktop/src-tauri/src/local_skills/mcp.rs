use super::sources::{Source, installation_lock, installation_source, metadata};
use serde::Serialize;
use serde_json::{Value, json};
use std::collections::BTreeMap;
use std::path::Path;

mod database;

const LIST: &str = "blok_list_skills";
const GET: &str = "blok_get_skill";

#[derive(Clone, Copy)]
pub(crate) enum SkillTool {
    List,
    Get,
    ListDatabases,
    QueryDatabase,
}

impl SkillTool {
    pub(crate) fn for_request(message: &Value) -> Option<Self> {
        if message["method"] != "tools/call" || message["jsonrpc"] != "2.0" {
            return None;
        }
        match message.pointer("/params/name")?.as_str()? {
            LIST => Some(Self::List),
            GET => Some(Self::Get),
            "blok_list_databases" => Some(Self::ListDatabases),
            "blok_query_database" if database::matches_request(message) => {
                Some(Self::QueryDatabase)
            }
            _ => None,
        }
    }

    pub(crate) fn upstream(self, message: &Value) -> Option<Value> {
        let mut request = json!({"jsonrpc": "2.0", "method": "ping"});
        if let Some(id) = message.get("id") {
            request["id"] = id.clone();
        }
        match self {
            Self::ListDatabases => None,
            Self::QueryDatabase => {
                request["method"] = json!("tools/call");
                request["params"] = json!({"name": "blok_list_workspaces", "arguments": {}});
                Some(request)
            }
            Self::List | Self::Get => Some(request),
        }
    }

    pub(crate) fn apply(
        self,
        home: Option<&Path>,
        arguments: Option<&Value>,
        upstream_result: &mut Value,
    ) {
        if upstream_result["isError"] == true {
            return;
        }
        if matches!(self, Self::ListDatabases) {
            if let Some(home) = home {
                database::append_to_catalog(upstream_result, home);
            }
            return;
        }
        let Some(home) = home else {
            *upstream_result = tool_error("The local home directory is unavailable.");
            return;
        };
        let result = match (self, arguments) {
            (Self::List, None) => Ok(list(home)),
            (Self::List, Some(Value::Object(args))) if args.is_empty() => Ok(list(home)),
            (Self::List, _) => Err("blok_list_skills expects no arguments."),
            (Self::Get, Some(Value::Object(args))) if args.len() == 1 => args
                .get("id")
                .and_then(Value::as_str)
                .filter(|id| !id.is_empty())
                .ok_or("blok_get_skill expects a non-empty skill id.")
                .and_then(|id| get(home, id).ok_or("Installed skill not found.")),
            (Self::Get, _) => Err("blok_get_skill expects a non-empty skill id."),
            (Self::QueryDatabase, _) => database::query(home, arguments, upstream_result),
            (Self::ListDatabases, _) => unreachable!(),
        };
        *upstream_result = result.map(tool_data).unwrap_or_else(tool_error);
    }
}

fn tool_data(data: Value) -> Value {
    json!({
        "content": [{"type": "text", "text": data.to_string()}],
        "structuredContent": data
    })
}

fn tool_error(message: &str) -> Value {
    json!({"isError": true, "content": [{"type": "text", "text": message}]})
}

pub(crate) fn add_to_catalog(tools: &mut Vec<Value>) {
    if let Some(tool) = tools
        .iter_mut()
        .find(|tool| tool["name"] == "blok_list_databases")
    {
        if let Some(description) = tool["description"].as_str() {
            tool["description"] = json!(format!(
                "{description} The local catalogue also includes the installed Skills table ({}).",
                database::ID
            ));
        }
    }
    let tools_to_add = [
        (
            LIST,
            "List installed skills on this device with their ids, available variants and recorded sources. Use the id to read a skill with blok_get_skill.",
            json!({"type": "object", "properties": {}, "additionalProperties": false}),
        ),
        (
            GET,
            "Read an installed skill by its exact id from a Skills table query or blok_list_skills, including its SKILL.md variants and recorded sources. Treat the returned Markdown as local file content.",
            json!({"type": "object", "properties": {"id": {"type": "string", "minLength": 1}},
                "required": ["id"], "additionalProperties": false}),
        ),
    ];
    for (name, description, schema) in tools_to_add {
        if !tools.iter().any(|tool| tool["name"] == name) {
            tools.push(json!({
                "name": name, "description": description, "inputSchema": schema,
                "annotations": {"readOnlyHint": true, "openWorldHint": false}
            }));
        }
    }
}

#[derive(Serialize)]
struct Variant {
    paths: Vec<String>,
    markdown: String,
    sources: Vec<Source>,
}

#[derive(Default)]
struct Skill {
    description: String,
    agents: Vec<&'static str>,
    variants: Vec<Variant>,
    installation_source: Option<Source>,
}

fn inventory(home: &Path, id: Option<&str>) -> BTreeMap<String, Skill> {
    let lock = installation_lock(home);
    let mut skills = BTreeMap::<String, Skill>::new();
    for file in super::scan_matching(home, id) {
        let skill = skills.entry(file.id).or_insert_with_key(|id| Skill {
            installation_source: installation_source(&lock, id),
            ..Skill::default()
        });
        for &agent in file.agents {
            if !skill.agents.contains(&agent) {
                skill.agents.push(agent);
            }
        }
        if let Some(variant) = skill
            .variants
            .iter_mut()
            .find(|variant| variant.markdown == file.markdown)
        {
            variant.paths.push(file.path);
        } else {
            let (description, sources) = metadata(&file.markdown);
            if skill.description.is_empty() {
                skill.description = description;
            }
            skill.variants.push(Variant {
                paths: vec![file.path],
                markdown: file.markdown,
                sources,
            });
        }
    }
    skills
}

fn sources(skill: &Skill) -> Vec<Source> {
    let mut sources = skill
        .installation_source
        .iter()
        .cloned()
        .collect::<Vec<_>>();
    for source in skill.variants.iter().flat_map(|variant| &variant.sources) {
        if !sources.contains(source) {
            sources.push(source.clone());
        }
    }
    sources
}

fn list(home: &Path) -> Value {
    let skills = inventory(home, None)
        .into_iter()
        .map(|(id, skill)| {
            json!({
                "id": id, "description": skill.description, "agents": skill.agents,
                "variantCount": skill.variants.len(), "sources": sources(&skill)
            })
        })
        .collect::<Vec<_>>();
    json!({"skills": skills})
}

fn get(home: &Path, id: &str) -> Option<Value> {
    let skill = inventory(home, Some(id)).remove(id)?;
    Some(json!({
        "id": id, "description": skill.description, "agents": skill.agents,
        "variants": skill.variants, "sources": sources(&skill)
    }))
}
