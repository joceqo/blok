use reqwest::Url;
use serde::Serialize;
use serde_json::Value;
use std::fs;
use std::path::Path;

pub(super) fn installation_lock(home: &Path) -> Value {
    fs::read(home.join(".agents/.skill-lock.json"))
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default()
}

#[derive(Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Source {
    pub(super) url: String,
    evidence: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    commit: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    skill_path: Option<String>,
}

fn web_url(raw: &str) -> Option<String> {
    let mut url = Url::parse(raw.trim().strip_prefix("git+").unwrap_or(raw.trim())).ok()?;
    if !matches!(url.scheme(), "http" | "https")
        || !url.has_host()
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return None;
    }
    url.set_query(None);
    url.set_fragment(None);
    Some(url.into())
}

fn frontmatter(markdown: &str) -> Option<serde_yaml_ng::Value> {
    let (opening, rest) = markdown.trim_start_matches('\u{feff}').split_once('\n')?;
    if opening.trim_end() != "---" {
        return None;
    }
    let mut end = 0;
    for line in rest.split_inclusive('\n') {
        if line.trim_end() == "---" {
            return serde_yaml_ng::from_str(&rest[..end]).ok();
        }
        end += line.len();
    }
    None
}

pub(super) fn metadata(markdown: &str) -> (String, Vec<Source>) {
    let Some(frontmatter) = frontmatter(markdown) else {
        return (String::new(), Vec::new());
    };
    let description = frontmatter["description"]
        .as_str()
        .map(|value| value.split_whitespace().collect::<Vec<_>>().join(" "))
        .unwrap_or_default();
    let mut sources = Vec::new();
    for fields in [&frontmatter, &frontmatter["metadata"]] {
        for key in [
            "repository",
            "source",
            "sourceUrl",
            "source_url",
            "homepage",
        ] {
            let field = &fields[key];
            let Some(url) = field
                .as_str()
                .or_else(|| field["url"].as_str())
                .and_then(web_url)
            else {
                continue;
            };
            if !sources.iter().any(|source: &Source| source.url == url) {
                sources.push(Source {
                    url,
                    evidence: "frontmatter",
                    commit: None,
                    skill_path: None,
                });
            }
        }
    }
    (description, sources)
}

pub(super) fn installation_source(lock: &Value, id: &str) -> Option<Source> {
    let entry = lock.get("skills")?.get(id)?;
    Some(Source {
        url: web_url(entry["sourceUrl"].as_str()?)?,
        evidence: "install-lock",
        commit: entry["commit"].as_str().map(str::to_owned),
        skill_path: entry["skillPath"].as_str().map(str::to_owned),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn body_links_do_not_claim_to_be_a_skills_source() {
        let (_, declared) = metadata("---\nrepository: https://example.com/skill\n---\n# Skill");
        let (_, body_links) = metadata("---\ndescription: Skill\n---\nhttps://example.com/example");
        assert_eq!(declared[0].url, "https://example.com/skill");
        assert!(body_links.is_empty());
    }
}
