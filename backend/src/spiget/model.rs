//! Spiget API v2 payloads (https://spiget.org/documentation/) and their mapping onto the shared
//! plugin model. Kept free of panel types so parsing and classification can be tested directly.

use crate::common::{http_link, is_https_url_on, is_valid_jar_name, newest_first, non_empty};
use base64::Engine;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use utoipa::ToSchema;

/// Only downloads served from Spiget's own CDN / API hosts are handed to the node.
pub const DOWNLOAD_HOSTS: &[&str] = &["cdn.spiget.org", "api.spiget.org"];
const SPIGOT_SITE: &str = "https://www.spigotmc.org";
const SPIGET_CDN_BASE: &str = "https://cdn.spiget.org/file/spiget-resources";

/// Non-plugin SpigotMC categories omitted from the plugin category dropdown.
const EXCLUDED_CATEGORY_IDS: &[i64] = &[
    19, // Standalone
    20, // Premium
    27, // Web
    28, // No Rating
    29, // Data Pack
];

#[derive(Serialize, Deserialize, Default, Clone)]
#[serde(rename_all = "camelCase")]
pub struct SpigetFile {
    #[serde(rename = "type", default)]
    pub file_type: String,
    #[serde(default)]
    pub size: f64,
    #[serde(default)]
    pub size_unit: String,
    #[serde(default)]
    pub external_url: Option<String>,
}

#[derive(Serialize, Deserialize, Default, Clone)]
pub struct SpigetIdRef {
    #[serde(default)]
    pub id: i64,
}

#[derive(Serialize, Deserialize, Default, Clone)]
pub struct SpigetIcon {
    #[serde(default)]
    pub url: String,
}

#[derive(Serialize, Deserialize, Default, Clone)]
#[serde(rename_all = "camelCase")]
pub struct SpigetResource {
    pub id: i64,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub tag: String,
    #[serde(default)]
    pub external: bool,
    #[serde(default)]
    pub premium: bool,
    #[serde(default)]
    pub file: SpigetFile,
    #[serde(default)]
    pub downloads: i64,
    #[serde(default)]
    pub likes: i64,
    #[serde(default)]
    pub tested_versions: Vec<String>,
    #[serde(default)]
    pub update_date: Option<i64>,
    #[serde(default)]
    pub release_date: Option<i64>,
    #[serde(default)]
    pub version: Option<SpigetIdRef>,
    #[serde(default)]
    pub author: Option<SpigetIdRef>,
    #[serde(default)]
    pub category: Option<SpigetIdRef>,
    #[serde(default)]
    pub icon: Option<SpigetIcon>,
    #[serde(default)]
    pub description: Option<String>,
    #[serde(default)]
    pub links: HashMap<String, String>,
}

#[derive(Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct SpigetVersionRaw {
    pub id: i64,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub downloads: i64,
    #[serde(default)]
    pub release_date: Option<i64>,
}

#[derive(Deserialize, Clone)]
pub struct SpigetUpdateRaw {
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub description: Option<String>,
    #[serde(default)]
    pub date: Option<i64>,
}

#[derive(Deserialize, Clone)]
pub struct SpigetCategoryRaw {
    pub id: i64,
    pub name: String,
}

#[derive(Deserialize, Clone)]
pub struct SpigetAuthorRaw {
    pub id: i64,
    #[serde(default)]
    pub name: String,
}

#[derive(ToSchema, Serialize, Deserialize, Clone)]
pub struct SpigetAuthor {
    pub id: String,
    pub name: String,
}

#[derive(ToSchema, Serialize, Deserialize, Clone)]
pub struct SpigetCategory {
    pub id: String,
    pub name: String,
}

#[derive(ToSchema, Serialize, Deserialize, Clone)]
pub struct SpigetSummary {
    pub id: String,
    pub slug: String,
    pub title: String,
    pub description: String,
    pub author: String,
    pub icon_url: Option<String>,
    pub downloads: i64,
    pub follows: i64,
    pub categories: Vec<String>,
    pub updated: Option<String>,
    pub url: String,
    pub game_versions: Vec<String>,
    pub loaders: Vec<String>,
    /// Whether this resource is directly downloadable as a `.jar` from Spiget CDN.
    pub direct_download: bool,
    pub external: bool,
    pub premium: bool,
}

#[derive(ToSchema, Serialize, Deserialize, Clone)]
pub struct ProjectLink {
    pub label: String,
    pub url: String,
}

#[derive(ToSchema, Serialize, Deserialize, Clone)]
pub struct SpigetProject {
    #[schema(inline)]
    pub summary: SpigetSummary,
    /// Decoded HTML description.
    pub body: String,
    #[schema(inline)]
    pub links: Vec<ProjectLink>,
}

#[derive(ToSchema, Serialize, Deserialize, Clone)]
pub struct SpigetVersionFile {
    /// Direct download URL on `cdn.spiget.org`, or `None` for external/premium/non-jar/older versions.
    pub url: Option<String>,
    /// External download URL (or SpigotMC history page for older versions).
    pub external_url: Option<String>,
    pub filename: String,
    pub size: i64,
}

#[derive(ToSchema, Serialize, Deserialize, Clone)]
pub struct SpigetVersion {
    pub id: String,
    pub project_id: String,
    pub name: String,
    pub version_number: String,
    pub channel: String,
    pub loaders: Vec<String>,
    pub game_versions: Vec<String>,
    pub downloads: i64,
    pub published: String,
    /// Decoded HTML changelog matched from Spiget resource updates, if available.
    pub changelog: Option<String>,
    #[schema(inline)]
    pub file: Option<SpigetVersionFile>,
}

/// Converts Unix epoch seconds to RFC 3339 UTC timestamp string.
pub fn epoch_to_rfc3339(secs: Option<i64>) -> Option<String> {
    let secs = secs.filter(|&value| value > 0)?;
    chrono::DateTime::<chrono::Utc>::from_timestamp(secs, 0).map(|dt| dt.to_rfc3339())
}

/// Decodes Base64-encoded UTF-8 HTML returned by Spiget (tolerating whitespace/newlines).
pub fn decode_base64_html(encoded: Option<&str>) -> String {
    let Some(raw) = encoded.map(str::trim).filter(|s| !s.is_empty()) else {
        return String::new();
    };
    let compact: String = raw.chars().filter(|ch| !ch.is_ascii_whitespace()).collect();
    base64::engine::general_purpose::STANDARD
        .decode(compact.as_bytes())
        .map(|bytes| String::from_utf8_lossy(&bytes).into_owned())
        .unwrap_or_default()
}

/// Converts Spiget's `(size, sizeUnit)` pair into approximate byte count.
pub fn file_size_bytes(size: f64, unit: &str) -> i64 {
    if !size.is_finite() || size <= 0.0 {
        return 0;
    }
    let multiplier = match unit.trim().to_ascii_uppercase().as_str() {
        "B" | "" => 1.0,
        "KB" | "KIB" => 1024.0,
        "MB" | "MIB" => 1024.0 * 1024.0,
        "GB" | "GIB" => 1024.0 * 1024.0 * 1024.0,
        _ => 1.0,
    };
    let bytes = size * multiplier;
    if bytes >= (i64::MAX as f64) {
        0
    } else {
        bytes.round() as i64
    }
}

/// Whether a Spiget resource is eligible for direct `.jar` download from Spiget CDN.
pub fn is_direct_jar(resource: &SpigetResource) -> bool {
    !resource.external
        && !resource.premium
        && resource.file.file_type.trim().eq_ignore_ascii_case(".jar")
}

/// Resource page URL on SpigotMC.
pub fn resource_page_url(id: i64) -> String {
    format!("{SPIGOT_SITE}/resources/{id}/")
}

/// Direct Spiget CDN `.jar` download URL for the latest version of a direct-hosted resource.
pub fn cdn_download_url(id: i64) -> Option<String> {
    if id <= 0 {
        return None;
    }
    let url = format!("{SPIGET_CDN_BASE}/{id}.jar");
    is_https_url_on(&url, DOWNLOAD_HOSTS).then_some(url)
}

/// Resolves a Spiget icon URL (absolute or relative `data/resource_icons/...`) into a safe HTTP(S) URL.
pub fn resolve_icon_url(icon: Option<&SpigetIcon>) -> Option<String> {
    let raw = icon?.url.trim();
    if raw.is_empty() {
        return None;
    }
    if raw.starts_with("http://") || raw.starts_with("https://") {
        return http_link(Some(raw.to_string()));
    }
    if raw.starts_with("//") || raw.contains("..") || raw.contains('\\') {
        return None;
    }
    let trimmed = raw.trim_start_matches('/');
    http_link(Some(format!("{SPIGOT_SITE}/{trimmed}")))
}

/// Generates a URL-safe slug from a resource name.
pub fn slugify(name: &str, id: i64) -> String {
    let mut slug = String::new();
    let mut prev_dash = false;
    for ch in name.chars() {
        if ch.is_ascii_alphanumeric() {
            slug.push(ch.to_ascii_lowercase());
            prev_dash = false;
        } else if !prev_dash && !slug.is_empty() {
            slug.push('-');
            prev_dash = true;
        }
    }
    let slug = slug.trim_matches('-').to_string();
    if slug.is_empty() {
        format!("spigot-{id}")
    } else {
        slug
    }
}

/// Builds a safe `.jar` filename for a Spiget resource version.
pub fn safe_jar_filename(resource_name: &str, version_name: &str, resource_id: i64) -> String {
    let clean = |input: &str, max: usize| -> String {
        let mut out = String::new();
        for ch in input.chars() {
            if ch.is_ascii_alphanumeric() || matches!(ch, '-' | '_' | '.') {
                out.push(ch);
                if out.len() >= max {
                    break;
                }
            } else if ch.is_whitespace() && !out.ends_with('-') && !out.is_empty() {
                out.push('-');
            }
        }
        out.trim_matches(|c| c == '.' || c == '-').to_string()
    };

    let base = clean(resource_name, 80);
    let base = if base.is_empty() {
        format!("Spigot-{resource_id}")
    } else {
        base
    };
    let ver = clean(version_name, 40);
    let mut candidate = if ver.is_empty() {
        format!("{base}.jar")
    } else {
        format!("{base}-{ver}.jar")
    };
    if candidate.to_ascii_lowercase().ends_with("-sources.jar") {
        candidate = format!("{base}-plugin.jar");
    }
    if is_valid_jar_name(&candidate) {
        candidate
    } else {
        format!("Spigot-{resource_id}.jar")
    }
}

/// Determines compatible plugin loaders for a Spiget resource based on its SpigotMC category and metadata.
pub fn loaders_for(resource: &SpigetResource) -> Vec<String> {
    let category_id = resource.category.as_ref().map(|c| c.id).unwrap_or(4);
    let mut loaders: Vec<String> = match category_id {
        // Bungee - Proxy and its subcategories
        3 | 10..=13 => vec!["bungeecord".into(), "waterfall".into()],
        // Bungee - Spigot, its subcategories, and Universal
        2 | 5..=9 | 21 => vec![
            "spigot".into(),
            "bukkit".into(),
            "paper".into(),
            "purpur".into(),
            "bungeecord".into(),
            "waterfall".into(),
        ],
        // Spigot and remaining plugin categories
        _ => vec![
            "spigot".into(),
            "bukkit".into(),
            "paper".into(),
            "purpur".into(),
        ],
    };

    let mentions_folia = [resource.name.as_str(), resource.tag.as_str()]
        .iter()
        .any(|text| text.to_ascii_lowercase().contains("folia"));
    if mentions_folia && !loaders.iter().any(|l| l == "folia") {
        loaders.push("folia".into());
    }
    loaders
}

/// Disambiguates Spiget's duplicate category names (Chat/Misc/Tools exist under Spigot, Bungee - Spigot, and Bungee - Proxy).
pub fn category_display_name(id: i64, raw_name: &str) -> String {
    match id {
        5..=9 => format!("Bungee / Spigot — {raw_name}"),
        10..=13 => format!("Bungee Proxy — {raw_name}"),
        _ => raw_name.to_string(),
    }
}

pub fn map_categories(categories: Vec<SpigetCategoryRaw>) -> Vec<SpigetCategory> {
    let mut mapped: Vec<SpigetCategory> = categories
        .into_iter()
        .filter(|cat| !EXCLUDED_CATEGORY_IDS.contains(&cat.id) && !cat.name.trim().is_empty())
        .map(|cat| SpigetCategory {
            id: cat.id.to_string(),
            name: category_display_name(cat.id, cat.name.trim()),
        })
        .collect();
    mapped.sort_by(|a, b| a.name.cmp(&b.name));
    mapped
}

pub fn summarize(
    resource: &SpigetResource,
    author_name: Option<&str>,
    category_name: Option<&str>,
) -> SpigetSummary {
    let direct = is_direct_jar(resource);
    SpigetSummary {
        id: resource.id.to_string(),
        slug: slugify(&resource.name, resource.id),
        title: if resource.name.trim().is_empty() {
            format!("Resource #{}", resource.id)
        } else {
            resource.name.trim().to_string()
        },
        description: resource.tag.trim().to_string(),
        author: author_name.unwrap_or_default().trim().to_string(),
        icon_url: resolve_icon_url(resource.icon.as_ref()),
        downloads: resource.downloads.max(0),
        follows: resource.likes.max(0),
        categories: category_name
            .map(str::trim)
            .filter(|name| !name.is_empty())
            .map(|name| vec![name.to_string()])
            .unwrap_or_default(),
        updated: epoch_to_rfc3339(resource.update_date.or(resource.release_date)),
        url: resource_page_url(resource.id),
        game_versions: newest_first(resource.tested_versions.clone()),
        loaders: loaders_for(resource),
        direct_download: direct,
        external: resource.external,
        premium: resource.premium,
    }
}

pub fn project_details(
    resource: &SpigetResource,
    author_name: Option<&str>,
    category_name: Option<&str>,
) -> SpigetProject {
    let mut links = Vec::new();
    let mut push_link = |label: &str, url: Option<String>| {
        if let Some(valid) = http_link(url)
            && !links.iter().any(|existing: &ProjectLink| existing.url == valid)
        {
            links.push(ProjectLink {
                label: label.to_string(),
                url: valid,
            });
        }
    };

    if let Some(info) = resource.links.get("additionalInformation") {
        push_link("Website", Some(info.clone()));
    }
    if let Some(support) = resource.links.get("alternativeSupport") {
        push_link("Support", Some(support.clone()));
    }
    if let Some(discussion) = resource.links.get("discussion") {
        let trimmed = discussion.trim();
        let full = if trimmed.starts_with("http://") || trimmed.starts_with("https://") {
            Some(trimmed.to_string())
        } else if !trimmed.is_empty() && !trimmed.contains("..") && !trimmed.contains('\\') {
            Some(format!("{SPIGOT_SITE}/{}", trimmed.trim_start_matches('/')))
        } else {
            None
        };
        push_link("Discussion", full);
    }

    SpigetProject {
        summary: summarize(resource, author_name, category_name),
        body: decode_base64_html(resource.description.as_deref()),
        links,
    }
}

/// Maps Spiget versions alongside matched update changelogs, newest first.
pub fn map_versions(
    resource: &SpigetResource,
    versions: Vec<SpigetVersionRaw>,
    updates: &[SpigetUpdateRaw],
) -> Vec<SpigetVersion> {
    let direct = is_direct_jar(resource);
    let loaders = loaders_for(resource);
    let game_versions = newest_first(resource.tested_versions.clone());
    let latest_version_id = resource
        .version
        .as_ref()
        .map(|v| v.id)
        .filter(|&id| id > 0)
        .or_else(|| versions.first().map(|v| v.id));
    let latest_size = file_size_bytes(resource.file.size, &resource.file.size_unit);
    let external_link = http_link(non_empty(resource.file.external_url.clone()))
        .or_else(|| Some(resource_page_url(resource.id)));
    let history_link = Some(format!("{SPIGOT_SITE}/resources/{}/history", resource.id));

    let mut mapped: Vec<SpigetVersion> = versions
        .into_iter()
        .map(|version| {
            let is_latest = latest_version_id == Some(version.id);
            let filename = safe_jar_filename(&resource.name, &version.name, resource.id);

            let file = if resource.premium {
                None
            } else if resource.external {
                Some(SpigetVersionFile {
                    url: None,
                    external_url: external_link.clone(),
                    filename,
                    size: 0,
                })
            } else if direct {
                if is_latest {
                    Some(SpigetVersionFile {
                        url: cdn_download_url(resource.id),
                        external_url: None,
                        filename,
                        size: latest_size,
                    })
                } else {
                    // Spiget CDN only mirrors the latest build; older versions live on SpigotMC's history page.
                    Some(SpigetVersionFile {
                        url: None,
                        external_url: history_link.clone(),
                        filename,
                        size: 0,
                    })
                }
            } else {
                // Non-.jar archives (e.g. .zip) cannot be dropped straight into plugins/.
                None
            };

            let changelog = version.release_date.and_then(|rel_ts| {
                updates
                    .iter()
                    .find(|upd| upd.date.is_some_and(|d| (d - rel_ts).abs() <= 120))
                    .and_then(|upd| {
                        let html = decode_base64_html(upd.description.as_deref());
                        let trimmed = html.trim();
                        if trimmed.is_empty() {
                            non_empty(Some(upd.title.clone()))
                        } else if !upd.title.trim().is_empty() {
                            Some(format!("<h4>{}</h4>\n{}", upd.title.trim(), trimmed))
                        } else {
                            Some(trimmed.to_string())
                        }
                    })
            });

            let version_label = if version.name.trim().is_empty() {
                version.id.to_string()
            } else {
                version.name.trim().to_string()
            };
            let published = epoch_to_rfc3339(version.release_date)
                .or_else(|| epoch_to_rfc3339(resource.update_date.or(resource.release_date)))
                .unwrap_or_else(|| "1970-01-01T00:00:00+00:00".to_string());

            let lower = version_label.to_ascii_lowercase();
            let channel = if ["alpha", "snapshot", "dev", "nightly"]
                .iter()
                .any(|marker| lower.contains(marker))
            {
                "alpha"
            } else if ["beta", "rc", "pre"].iter().any(|marker| lower.contains(marker)) {
                "beta"
            } else {
                "release"
            };

            SpigetVersion {
                id: version.id.to_string(),
                project_id: resource.id.to_string(),
                name: version_label.clone(),
                version_number: version_label,
                channel: channel.to_string(),
                loaders: loaders.clone(),
                game_versions: game_versions.clone(),
                downloads: version.downloads.max(0),
                published,
                changelog,
                file,
            }
        })
        .collect();

    mapped.sort_by(|a, b| b.published.cmp(&a.published).then_with(|| b.id.cmp(&a.id)));
    mapped
}

#[cfg(test)]
mod tests {
    use super::*;

    fn direct_resource() -> SpigetResource {
        serde_json::from_value(serde_json::json!({
            "id": 34315,
            "name": "Vault",
            "tag": "Permissions, Chat, & Economy API",
            "external": false,
            "premium": false,
            "file": {
                "type": ".jar",
                "size": 265.9,
                "sizeUnit": "KB",
                "url": "resources/vault.34315/download?version=344916"
            },
            "downloads": 2857082,
            "likes": 167,
            "testedVersions": ["1.8", "1.20.6", "1.21", "26.1"],
            "updateDate": 1595004900,
            "version": { "id": 344916 },
            "author": { "id": 35252 },
            "category": { "id": 23 },
            "icon": { "url": "data/resource_icons/34/34315.jpg?123" },
            "description": "PGI+SGVsbG88L2I+",
            "links": {
                "additionalInformation": "https://example.com/vault",
                "discussion": "threads/vault.12345/",
                "alternativeSupport": "javascript:alert(1)"
            }
        }))
        .unwrap()
    }

    #[test]
    fn classifies_direct_external_premium_and_non_jar_resources() {
        let direct = direct_resource();
        assert!(is_direct_jar(&direct));

        let versions = map_versions(
            &direct,
            vec![
                SpigetVersionRaw {
                    id: 344916,
                    name: "1.7.3".into(),
                    downloads: 1000,
                    release_date: Some(1595004900),
                },
                SpigetVersionRaw {
                    id: 271004,
                    name: "1.7.2".into(),
                    downloads: 500,
                    release_date: Some(1556479860),
                },
            ],
            &[SpigetUpdateRaw {
                title: "Vault 1.7.3".into(),
                description: Some("PHA+Rml4ZWQgYnVnczwvcD4=".into()),
                date: Some(1595004900),
            }],
        );
        assert_eq!(versions.len(), 2);
        let latest = &versions[0];
        assert_eq!(latest.version_number, "1.7.3");
        assert_eq!(
            latest.file.as_ref().and_then(|f| f.url.as_deref()),
            Some("https://cdn.spiget.org/file/spiget-resources/34315.jar")
        );
        assert_eq!(latest.file.as_ref().unwrap().filename, "Vault-1.7.3.jar");
        assert!(latest.changelog.as_deref().unwrap().contains("Fixed bugs"));

        // Older versions point to SpigotMC history (external), not direct download.
        let older = &versions[1];
        assert!(older.file.as_ref().unwrap().url.is_none());
        assert_eq!(
            older.file.as_ref().unwrap().external_url.as_deref(),
            Some("https://www.spigotmc.org/resources/34315/history")
        );

        // External resource -> external URL, no direct download.
        let mut ext = direct_resource();
        ext.external = true;
        ext.file.file_type = "external".into();
        ext.file.external_url = Some("https://github.com/example/releases".into());
        assert!(!is_direct_jar(&ext));
        let ext_versions = map_versions(
            &ext,
            vec![SpigetVersionRaw {
                id: 344916,
                name: "1.7.3".into(),
                downloads: 10,
                release_date: Some(1595004900),
            }],
            &[],
        );
        assert!(ext_versions[0].file.as_ref().unwrap().url.is_none());
        assert_eq!(
            ext_versions[0].file.as_ref().unwrap().external_url.as_deref(),
            Some("https://github.com/example/releases")
        );

        // Premium resource -> None file (unavailable).
        let mut prem = direct_resource();
        prem.premium = true;
        assert!(!is_direct_jar(&prem));
        let prem_versions = map_versions(
            &prem,
            vec![SpigetVersionRaw {
                id: 344916,
                name: "1.7.3".into(),
                downloads: 10,
                release_date: Some(1595004900),
            }],
            &[],
        );
        assert!(prem_versions[0].file.is_none());

        // Non-.jar archive -> None file (unavailable).
        let mut zip = direct_resource();
        zip.file.file_type = ".zip".into();
        assert!(!is_direct_jar(&zip));
        let zip_versions = map_versions(
            &zip,
            vec![SpigetVersionRaw {
                id: 344916,
                name: "1.7.3".into(),
                downloads: 10,
                release_date: Some(1595004900),
            }],
            &[],
        );
        assert!(zip_versions[0].file.is_none());
    }

    #[test]
    fn decodes_base64_and_sanitizes_links_and_icons() {
        let details = project_details(&direct_resource(), Some("wDev"), Some("Economy"));
        assert_eq!(details.body, "<b>Hello</b>");
        assert_eq!(details.summary.author, "wDev");
        assert_eq!(
            details.summary.icon_url.as_deref(),
            Some("https://www.spigotmc.org/data/resource_icons/34/34315.jpg?123")
        );
        let urls: Vec<&str> = details.links.iter().map(|l| l.url.as_str()).collect();
        assert_eq!(
            urls,
            [
                "https://example.com/vault",
                "https://www.spigotmc.org/threads/vault.12345/"
            ]
        );
    }

    #[test]
    fn resolves_loaders_by_category_and_folia_hint() {
        let mut res = direct_resource();
        res.category = Some(SpigetIdRef { id: 3 });
        assert_eq!(loaders_for(&res), ["bungeecord", "waterfall"]);

        res.category = Some(SpigetIdRef { id: 21 });
        assert!(loaders_for(&res).contains(&"paper".to_string()));
        assert!(loaders_for(&res).contains(&"bungeecord".to_string()));

        res.category = Some(SpigetIdRef { id: 4 });
        res.tag = "Supports Paper & Folia".into();
        assert!(loaders_for(&res).contains(&"folia".to_string()));
    }

    #[test]
    fn generates_safe_jar_filenames_and_converts_sizes() {
        assert_eq!(safe_jar_filename("My Plugin!", "1.2.3", 10), "My-Plugin-1.2.3.jar");
        assert_eq!(safe_jar_filename("...", "", 42), "Spigot-42.jar");
        assert!(is_valid_jar_name(&safe_jar_filename("../evil", "sources", 99)));
        assert_eq!(file_size_bytes(265.9, "KB"), 272282);
        assert_eq!(file_size_bytes(1.5, "MB"), 1572864);
        assert_eq!(file_size_bytes(-5.0, "KB"), 0);
    }

    #[test]
    fn maps_categories_excluding_non_plugins_and_disambiguating_duplicates() {
        let mapped = map_categories(vec![
            SpigetCategoryRaw { id: 6, name: "Chat".into() },
            SpigetCategoryRaw { id: 11, name: "Chat".into() },
            SpigetCategoryRaw { id: 14, name: "Chat".into() },
            SpigetCategoryRaw { id: 20, name: "Premium".into() },
            SpigetCategoryRaw { id: 29, name: "Data Pack".into() },
        ]);
        let names: Vec<&str> = mapped.iter().map(|c| c.name.as_str()).collect();
        assert_eq!(
            names,
            ["Bungee / Spigot — Chat", "Bungee Proxy — Chat", "Chat"]
        );
    }

    #[test]
    fn converts_epoch_timestamps_cleanly() {
        assert_eq!(
            epoch_to_rfc3339(Some(1595004900)).as_deref(),
            Some("2020-07-17T16:55:00+00:00")
        );
        assert!(epoch_to_rfc3339(Some(0)).is_none());
        assert!(epoch_to_rfc3339(Some(-10)).is_none());
        assert!(epoch_to_rfc3339(None).is_none());
    }
}
