//! CurseForge Core API client (https://docs.curseforge.com/rest-api/). The API key never leaves
//! the backend; the frontend only sees normalized results.

pub mod model;

use crate::common::{CACHE_PREFIX, encode_cache_params};
use axum::http::StatusCode;
use futures_util::{StreamExt, TryStreamExt};
use model::{
    BUKKIT_PLUGINS_CLASS_ID, Category, Envelope, FingerprintMatches, Mod, Paged, PluginProject,
    PluginSummary, PluginVersion,
};
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use shared::{State, models::Pagination, response::DisplayError};
use std::{
    collections::{HashMap, HashSet},
    sync::LazyLock,
    time::Duration,
};
use utoipa::ToSchema;

const API: &str = "https://api.curseforge.com";
const MINECRAFT_GAME_ID: &str = "432";
/// CurseForge rejects searches where `index + pageSize` exceeds this.
const MAX_SEARCH_WINDOW: i64 = 10_000;
const FILES_PAGE_SIZE: i64 = 50;
/// Upper bound of files loaded for one plugin.
const MAX_FILES: i64 = 1_000;
/// File pages requested at the same time.
const FILES_PAGE_CONCURRENCY: usize = 3;
/// Concurrent Redis operations per batch.
const REDIS_CONCURRENCY: usize = 16;
/// Seconds listings (search, projects, files, mod summaries) are cached for.
const CACHE_TTL: u64 = 300;
/// Seconds categories are cached for.
const LONG_CACHE_TTL: u64 = 6 * 60 * 60;
/// Seconds an immutable fingerprint -> file hit is cached for.
const FINGERPRINT_HIT_CACHE_TTL: u64 = 24 * 60 * 60;
/// Seconds a fingerprint miss is cached for.
const FINGERPRINT_MISS_CACHE_TTL: u64 = 5 * 60;

static CLIENT: LazyLock<reqwest::Client> = LazyLock::new(|| {
    reqwest::Client::builder()
        .user_agent(concat!(
            "Caloptreyx/MC-Plugins-Installer/",
            env!("CARGO_PKG_VERSION"),
            " (Calagopus extension dev.caloptreyx.mcplugins)"
        ))
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(10))
        .timeout(Duration::from_secs(30))
        .build()
        .expect("failed to build CurseForge http client")
});

pub fn user_error(message: impl Into<String>, status: StatusCode) -> anyhow::Error {
    DisplayError::new(message.into())
        .with_status(status)
        .into()
}

/// Validates a CurseForge API key as an ASCII HTTP header value and marks it sensitive so it is
/// redacted in debug logs.
pub fn api_key_header(key: &str) -> Result<reqwest::header::HeaderValue, anyhow::Error> {
    if !key.is_ascii() {
        return Err(user_error(
            "CurseForge API key contains invalid characters",
            StatusCode::BAD_REQUEST,
        ));
    }
    let mut value = reqwest::header::HeaderValue::from_str(key).map_err(|_| {
        user_error(
            "CurseForge API key contains invalid characters",
            StatusCode::BAD_REQUEST,
        )
    })?;
    value.set_sensitive(true);
    Ok(value)
}

fn unreachable_error(err: reqwest::Error) -> anyhow::Error {
    tracing::warn!("CurseForge request failed: {err:#}");
    user_error("CurseForge is unreachable", StatusCode::BAD_GATEWAY)
}

async fn fetch_json<T: DeserializeOwned>(
    request: reqwest::RequestBuilder,
) -> Result<T, anyhow::Error> {
    let response = request.send().await.map_err(unreachable_error)?;

    match response.status() {
        status if status.is_success() => response.json::<T>().await.map_err(|err| {
            tracing::warn!("unexpected CurseForge response: {err:#}");
            user_error(
                "unexpected response from CurseForge",
                StatusCode::BAD_GATEWAY,
            )
        }),
        reqwest::StatusCode::NOT_FOUND => {
            Err(user_error("not found on CurseForge", StatusCode::NOT_FOUND))
        }
        status @ (reqwest::StatusCode::UNAUTHORIZED | reqwest::StatusCode::FORBIDDEN) => {
            tracing::warn!(%status, "CurseForge rejected the API key");
            Err(user_error(
                "CurseForge rejected the request, check the configured API key",
                StatusCode::BAD_GATEWAY,
            ))
        }
        status => {
            tracing::warn!(%status, "CurseForge returned an error");
            Err(user_error(
                format!("CurseForge returned HTTP {}", status.as_u16()),
                StatusCode::BAD_GATEWAY,
            ))
        }
    }
}

fn get(key: &str, path: &str) -> Result<reqwest::RequestBuilder, anyhow::Error> {
    Ok(CLIENT
        .get(format!("{API}{path}"))
        .header("x-api-key", api_key_header(key)?)
        .header("Accept", "application/json"))
}

fn post(
    key: &str,
    path: &str,
    body: &impl Serialize,
) -> Result<reqwest::RequestBuilder, anyhow::Error> {
    Ok(CLIENT
        .post(format!("{API}{path}"))
        .header("x-api-key", api_key_header(key)?)
        .header("Accept", "application/json")
        .json(body))
}

/// CurseForge ids are positive numbers; reject anything else before building URLs.
pub fn parse_id(id: &str) -> Result<i64, anyhow::Error> {
    id.parse::<i64>()
        .ok()
        .filter(|id| *id > 0)
        .ok_or_else(|| user_error("invalid CurseForge id", StatusCode::NOT_FOUND))
}

/// Computes the 0-based CurseForge search index without overflowing, returning `None` when the
/// requested window exceeds [`MAX_SEARCH_WINDOW`].
fn search_offset(page: i64, per_page: i64) -> Option<i64> {
    let per_page = per_page.max(0);
    let index = page.saturating_sub(1).max(0).saturating_mul(per_page);
    (index.saturating_add(per_page) <= MAX_SEARCH_WINDOW).then_some(index)
}

fn search_cache_key(params: &[(&str, String)]) -> String {
    format!(
        "{CACHE_PREFIX}::curseforge::search::{}",
        encode_cache_params(params)
    )
}

#[derive(ToSchema, Deserialize, Clone, Copy, Default)]
#[serde(rename_all = "lowercase")]
pub enum SortMode {
    #[default]
    Relevance,
    Downloads,
    Follows,
    Newest,
    Updated,
}

pub struct SearchQuery {
    pub query: Option<String>,
    pub game_version: Option<String>,
    pub category: Option<i64>,
    pub sort: SortMode,
    pub page: i64,
    pub per_page: i64,
}

pub async fn search(
    state: &State,
    key: &str,
    query: SearchQuery,
) -> Result<Pagination<PluginSummary>, anyhow::Error> {
    let Some(index) = search_offset(query.page, query.per_page) else {
        return Ok(Pagination {
            total: MAX_SEARCH_WINDOW,
            per_page: query.per_page,
            page: query.page,
            data: Vec::new(),
        });
    };

    let mut params: Vec<(&str, String)> = vec![
        ("gameId", MINECRAFT_GAME_ID.to_string()),
        ("classId", BUKKIT_PLUGINS_CLASS_ID.to_string()),
        ("sortOrder", "desc".to_string()),
        ("index", index.to_string()),
        ("pageSize", query.per_page.to_string()),
        (
            "sortField",
            match query.sort {
                // CurseForge has no relevance order; popularity is what its website uses.
                SortMode::Relevance => "2",
                SortMode::Downloads => "6",
                SortMode::Follows => "12",
                SortMode::Newest => "11",
                SortMode::Updated => "3",
            }
            .to_string(),
        ),
    ];
    if let Some(text) = query.query {
        params.push(("searchFilter", text));
    }
    if let Some(game_version) = query.game_version {
        params.push(("gameVersion", game_version));
    }
    if let Some(category) = query.category {
        params.push(("categoryId", category.to_string()));
    }

    let cache_key = search_cache_key(&params);

    let (total, data): (i64, Vec<PluginSummary>) = state
        .cache
        .cached(&cache_key, CACHE_TTL, || async {
            let response: Paged<Mod> =
                fetch_json(get(key, "/v1/mods/search")?.query(&params)).await?;
            Ok::<_, anyhow::Error>((
                response.pagination.total_count.min(MAX_SEARCH_WINDOW),
                response.data.iter().map(model::summarize).collect(),
            ))
        })
        .await?;

    Ok(Pagination {
        total,
        per_page: query.per_page,
        page: query.page,
        data,
    })
}

pub async fn categories(state: &State, key: &str) -> Result<Vec<Category>, anyhow::Error> {
    state
        .cache
        .cached(
            &format!("{CACHE_PREFIX}::curseforge::categories"),
            LONG_CACHE_TTL,
            || async {
                let categories: Envelope<Vec<model::CfCategory>> =
                    fetch_json(get(key, "/v1/categories")?.query(&[
                        ("gameId", MINECRAFT_GAME_ID.to_string()),
                        ("classId", BUKKIT_PLUGINS_CLASS_ID.to_string()),
                    ]))
                    .await?;
                Ok::<_, anyhow::Error>(model::map_categories(categories.data))
            },
        )
        .await
}

fn not_a_plugin() -> anyhow::Error {
    user_error("this project is not a Bukkit plugin", StatusCode::NOT_FOUND)
}

pub async fn project(state: &State, key: &str, id: i64) -> Result<PluginProject, anyhow::Error> {
    state
        .cache
        .cached(
            &format!("{CACHE_PREFIX}::curseforge::project::{id}"),
            CACHE_TTL,
            || async {
                let (project, description): (Envelope<Mod>, Envelope<String>) = tokio::try_join!(
                    fetch_json(get(key, &format!("/v1/mods/{id}"))?),
                    fetch_json(get(key, &format!("/v1/mods/{id}/description"))?),
                )?;
                if project.data.class_id != Some(BUKKIT_PLUGINS_CLASS_ID) {
                    return Err(not_a_plugin());
                }
                Ok(model::project_details(project.data, description.data))
            },
        )
        .await
}

async fn files_page(key: &str, id: i64, index: i64) -> Result<Paged<model::File>, anyhow::Error> {
    fetch_json(get(key, &format!("/v1/mods/{id}/files"))?.query(&[
        ("index", index.to_string()),
        ("pageSize", FILES_PAGE_SIZE.to_string()),
    ]))
    .await
}

/// Every file of a plugin, newest first.
pub async fn versions(
    state: &State,
    key: &str,
    id: i64,
) -> Result<Vec<PluginVersion>, anyhow::Error> {
    state
        .cache
        .cached(
            &format!("{CACHE_PREFIX}::curseforge::versions::{id}"),
            CACHE_TTL,
            || async {
                // Verify the project is a Bukkit plugin (and check allow_mod_distribution) before
                // paginating up to 20 pages of files.
                let project: Envelope<Mod> =
                    fetch_json(get(key, &format!("/v1/mods/{id}"))?).await?;
                if project.data.class_id != Some(BUKKIT_PLUGINS_CLASS_ID) {
                    return Err(not_a_plugin());
                }

                let first = files_page(key, id, 0).await?;
                let total = first.pagination.total_count.min(MAX_FILES);
                let indices: Vec<i64> = if (first.data.len() as i64) < FILES_PAGE_SIZE {
                    Vec::new()
                } else {
                    (1..)
                        .map(|page| page * FILES_PAGE_SIZE)
                        .take_while(|index| *index < total)
                        .collect()
                };

                let rest: Vec<Paged<model::File>> = futures_util::stream::iter(indices)
                    .map(|index| files_page(key, id, index))
                    .buffered(FILES_PAGE_CONCURRENCY)
                    .try_collect()
                    .await?;

                let files: Vec<model::File> = std::iter::once(first)
                    .chain(rest)
                    .flat_map(|page| page.data)
                    .collect();

                Ok(model::map_files(
                    files,
                    project.data.allow_mod_distribution,
                ))
            },
        )
        .await
}

#[derive(ToSchema, Serialize, Deserialize, Clone)]
pub struct FingerprintMatch {
    pub fingerprint: u64,
    #[schema(inline)]
    pub project: PluginSummary,
    #[schema(inline)]
    pub version: PluginVersion,
    /// The project's latest files, newest first.
    #[schema(inline)]
    pub latest_files: Vec<PluginVersion>,
}

/// Immutable mapping from a jar fingerprint to its CurseForge file record.
#[derive(Serialize, Deserialize, Clone)]
struct CachedFingerprint {
    file: model::File,
}

/// Short-lived project metadata and latest files for update checks.
#[derive(Serialize, Deserialize, Clone)]
struct CachedModSummary {
    summary: PluginSummary,
    allow_distribution: Option<bool>,
    latest_files: Vec<PluginVersion>,
}

fn fingerprint_cache_key(fingerprint: u64) -> String {
    format!("{CACHE_PREFIX}::curseforge::fingerprint-file::{fingerprint}")
}

fn mod_summary_cache_key(mod_id: i64) -> String {
    format!("{CACHE_PREFIX}::curseforge::mod-summary::{mod_id}")
}

/// Identifies jars by their CurseForge fingerprint; files that are not Bukkit plugins are left
/// out. Immutable fingerprint -> file matches are cached for 24h (misses for 5m), while project
/// metadata and `latest_files` are cached for 5m so update detection stays fresh.
pub async fn match_fingerprints(
    state: &State,
    key: &str,
    fingerprints: &[u64],
) -> Result<Vec<FingerprintMatch>, anyhow::Error> {
    let mut unique: Vec<u64> = Vec::with_capacity(fingerprints.len());
    let mut seen = HashSet::with_capacity(fingerprints.len());
    for fingerprint in fingerprints {
        if seen.insert(*fingerprint) {
            unique.push(*fingerprint);
        }
    }

    let cached_fps: Vec<_> = futures_util::stream::iter(unique.iter().copied())
        .map(|fingerprint| async move {
            let found = state
                .cache
                .get::<Option<CachedFingerprint>>(&fingerprint_cache_key(fingerprint))
                .await;
            (fingerprint, found)
        })
        .buffer_unordered(REDIS_CONCURRENCY)
        .collect()
        .await;

    let mut matched_files: HashMap<u64, CachedFingerprint> = HashMap::with_capacity(unique.len());
    let mut uncached_fps: Vec<u64> = Vec::new();
    for (fingerprint, entry) in cached_fps {
        match entry {
            Ok(Some(Some(hit))) => {
                matched_files.insert(fingerprint, hit);
            }
            Ok(Some(None)) => {}
            Ok(None) => uncached_fps.push(fingerprint),
            Err(err) => {
                tracing::warn!("failed to read a cached CurseForge fingerprint: {err:#}");
                uncached_fps.push(fingerprint);
            }
        }
    }

    if !uncached_fps.is_empty() {
        let fresh = lookup_fingerprint_files(key, &uncached_fps).await?;
        let to_cache: Vec<(u64, Option<CachedFingerprint>)> = uncached_fps
            .into_iter()
            .map(|fingerprint| {
                let entry = fresh.get(&fingerprint).cloned();
                if let Some(hit) = entry.clone() {
                    matched_files.insert(fingerprint, hit);
                }
                (fingerprint, entry)
            })
            .collect();

        futures_util::stream::iter(to_cache)
            .map(|(fingerprint, entry)| async move {
                let ttl = if entry.is_some() {
                    FINGERPRINT_HIT_CACHE_TTL
                } else {
                    FINGERPRINT_MISS_CACHE_TTL
                };
                if let Err(err) = state
                    .cache
                    .set(&fingerprint_cache_key(fingerprint), ttl, &entry)
                    .await
                {
                    tracing::warn!("failed to cache a CurseForge fingerprint: {err:#}");
                }
            })
            .buffer_unordered(REDIS_CONCURRENCY)
            .collect::<Vec<_>>()
            .await;
    }

    let mut mod_ids: Vec<i64> = matched_files.values().map(|hit| hit.file.mod_id).collect();
    mod_ids.sort_unstable();
    mod_ids.dedup();
    if mod_ids.is_empty() {
        return Ok(Vec::new());
    }

    let cached_mods: Vec<_> = futures_util::stream::iter(mod_ids.iter().copied())
        .map(|mod_id| async move {
            let found = state
                .cache
                .get::<Option<CachedModSummary>>(&mod_summary_cache_key(mod_id))
                .await;
            (mod_id, found)
        })
        .buffer_unordered(REDIS_CONCURRENCY)
        .collect()
        .await;

    let mut mod_summaries: HashMap<i64, CachedModSummary> = HashMap::with_capacity(mod_ids.len());
    let mut uncached_mods: Vec<i64> = Vec::new();
    for (mod_id, entry) in cached_mods {
        match entry {
            Ok(Some(Some(summary))) => {
                mod_summaries.insert(mod_id, summary);
            }
            Ok(Some(None)) => {}
            Ok(None) => uncached_mods.push(mod_id),
            Err(err) => {
                tracing::warn!("failed to read a cached CurseForge mod summary: {err:#}");
                uncached_mods.push(mod_id);
            }
        }
    }

    if !uncached_mods.is_empty() {
        let fresh_mods = lookup_mod_summaries(key, &uncached_mods).await?;
        let to_cache: Vec<(i64, Option<CachedModSummary>)> = uncached_mods
            .into_iter()
            .map(|mod_id| {
                let entry = fresh_mods.get(&mod_id).cloned();
                if let Some(summary) = entry.clone() {
                    mod_summaries.insert(mod_id, summary);
                }
                (mod_id, entry)
            })
            .collect();

        futures_util::stream::iter(to_cache)
            .map(|(mod_id, entry)| async move {
                if let Err(err) = state
                    .cache
                    .set(&mod_summary_cache_key(mod_id), CACHE_TTL, &entry)
                    .await
                {
                    tracing::warn!("failed to cache a CurseForge mod summary: {err:#}");
                }
            })
            .buffer_unordered(REDIS_CONCURRENCY)
            .collect::<Vec<_>>()
            .await;
    }

    Ok(unique
        .into_iter()
        .filter_map(|fingerprint| {
            let hit = matched_files.remove(&fingerprint)?;
            let mod_summary = mod_summaries.get(&hit.file.mod_id)?;
            Some(FingerprintMatch {
                fingerprint,
                project: mod_summary.summary.clone(),
                version: model::map_file(hit.file, mod_summary.allow_distribution),
                latest_files: mod_summary.latest_files.clone(),
            })
        })
        .collect())
}

/// Asks CurseForge which files match `fingerprints`.
async fn lookup_fingerprint_files(
    key: &str,
    fingerprints: &[u64],
) -> Result<HashMap<u64, CachedFingerprint>, anyhow::Error> {
    let matches: Envelope<FingerprintMatches> = fetch_json(post(
        key,
        &format!("/v1/fingerprints/{MINECRAFT_GAME_ID}"),
        &serde_json::json!({ "fingerprints": fingerprints }),
    )?)
    .await?;

    let mut found = HashMap::new();
    for matched in matches.data.exact_matches {
        let file = matched.file;
        let Some(fingerprint) = file.file_fingerprint else {
            continue;
        };
        if !fingerprints.contains(&fingerprint) {
            continue;
        }
        found
            .entry(fingerprint)
            .or_insert_with(|| CachedFingerprint { file });
    }
    Ok(found)
}

/// Loads project metadata and `latest_files` for Bukkit plugin `mod_ids` in one batch.
async fn lookup_mod_summaries(
    key: &str,
    mod_ids: &[i64],
) -> Result<HashMap<i64, CachedModSummary>, anyhow::Error> {
    let projects: Envelope<Vec<Mod>> = fetch_json(post(
        key,
        "/v1/mods",
        &serde_json::json!({ "modIds": mod_ids }),
    )?)
    .await?;

    Ok(projects
        .data
        .into_iter()
        .filter(|project| project.class_id == Some(BUKKIT_PLUGINS_CLASS_ID))
        .map(|mut project| {
            let summary = model::summarize(&project);
            let allow_distribution = project.allow_mod_distribution;
            let latest_files =
                model::map_files(std::mem::take(&mut project.latest_files), allow_distribution);
            (
                project.id,
                CachedModSummary {
                    summary,
                    allow_distribution,
                    latest_files,
                },
            )
        })
        .collect())
}

/// HTML changelog for a single CurseForge file, cached for 5 minutes.
pub async fn changelog(
    state: &State,
    key: &str,
    mod_id: i64,
    file_id: i64,
) -> Result<String, anyhow::Error> {
    state
        .cache
        .cached(
            &format!("{CACHE_PREFIX}::curseforge::changelog::{mod_id}::{file_id}"),
            CACHE_TTL,
            || async {
                let project: Envelope<Mod> =
                    fetch_json(get(key, &format!("/v1/mods/{mod_id}"))?).await?;
                if project.data.class_id != Some(BUKKIT_PLUGINS_CLASS_ID) {
                    return Err(not_a_plugin());
                }
                let result: Envelope<String> = fetch_json(get(
                    key,
                    &format!("/v1/mods/{mod_id}/files/{file_id}/changelog"),
                )?)
                .await?;
                Ok::<_, anyhow::Error>(result.data)
            },
        )
        .await
}

/// Checks an API key against CurseForge without touching the stored settings.
pub async fn verify_key(key: &str) -> Result<(), anyhow::Error> {
    let response = get(key, &format!("/v1/games/{MINECRAFT_GAME_ID}"))?
        .send()
        .await
        .map_err(unreachable_error)?;

    match response.status() {
        status if status.is_success() => Ok(()),
        reqwest::StatusCode::UNAUTHORIZED | reqwest::StatusCode::FORBIDDEN => Err(user_error(
            "CurseForge rejected the API key",
            StatusCode::BAD_REQUEST,
        )),
        status => {
            tracing::warn!(%status, "CurseForge returned an error while checking a key");
            Err(user_error(
                format!("CurseForge returned HTTP {}", status.as_u16()),
                StatusCode::BAD_GATEWAY,
            ))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn api_key_header_marks_sensitive_and_rejects_invalid_chars() {
        let header = api_key_header("$2a$10$validKeyValue_123").unwrap();
        assert!(header.is_sensitive());
        assert!(api_key_header("bad\nkey").is_err());
        assert!(api_key_header("bad\r\nX-Injected: 1").is_err());
        assert!(api_key_header("non-ascii-é").is_err());
    }

    #[test]
    fn search_offset_handles_bounds_and_overflow_without_panicking() {
        assert_eq!(search_offset(1, 18), Some(0));
        assert_eq!(search_offset(2, 18), Some(18));
        assert_eq!(search_offset(200, 50), Some(9_950));
        assert_eq!(search_offset(201, 50), None);
        assert_eq!(search_offset(10_000, 50), None);
        assert_eq!(search_offset(i64::MAX, 50), None);
        assert_eq!(search_offset(i64::MAX, i64::MAX), None);
    }

    #[test]
    fn search_cache_key_prevents_param_injection() {
        let injected = search_cache_key(&[
            ("gameId", "432".into()),
            ("searchFilter", "world&gameVersion=1.21.4".into()),
        ]);
        let legitimate = search_cache_key(&[
            ("gameId", "432".into()),
            ("searchFilter", "world".into()),
            ("gameVersion", "1.21.4".into()),
        ]);
        assert_ne!(injected, legitimate);
    }
}
