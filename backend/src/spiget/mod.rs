//! Spiget API v2 client (https://api.spiget.org/v2/). Public API, proxied through the backend
//! with canonical Redis caching, per-user rate limiting, no automatic redirects, and bounded
//! response sizes.

pub mod model;

use crate::common::{CACHE_PREFIX, encode_cache_params, url_with_segments};
use axum::http::StatusCode;
use futures_util::StreamExt;
use model::{
    SpigetAuthor, SpigetAuthorRaw, SpigetCategory, SpigetCategoryRaw, SpigetProject,
    SpigetResource, SpigetSummary, SpigetUpdateRaw, SpigetVersion, SpigetVersionRaw,
};
use serde::{Deserialize, de::DeserializeOwned};
use shared::{State, models::Pagination, response::DisplayError};
use std::{collections::HashMap, sync::LazyLock, time::Duration};
use utoipa::ToSchema;

const API: &str = "https://api.spiget.org/v2";
/// Maximum bytes accepted from a single Spiget API response (4 MiB).
const MAX_RESPONSE_BYTES: usize = 4 * 1024 * 1024;
/// Fields requested on resource list endpoints to omit huge base64 icon blobs.
const LIST_FIELDS: &str = "id,name,tag,external,premium,file,downloads,likes,testedVersions,updateDate,releaseDate,version,author,category,icon.url";
/// Seconds search results, projects and versions are cached for.
const CACHE_TTL: u64 = 300;
/// Seconds categories and author names are cached for.
const LONG_CACHE_TTL: u64 = 6 * 60 * 60;
/// Concurrent author lookups while hydrating a search page.
const AUTHOR_CONCURRENCY: usize = 4;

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
        .expect("failed to build Spiget http client")
});

fn user_error(message: impl Into<String>, status: StatusCode) -> anyhow::Error {
    DisplayError::new(message.into())
        .with_status(status)
        .into()
}

struct JsonWithHeaders<T> {
    body: T,
    total: Option<i64>,
    page_count: Option<i64>,
}

async fn read_bounded_bytes(mut response: reqwest::Response) -> Result<Vec<u8>, anyhow::Error> {
    if let Some(len) = response.content_length()
        && len > MAX_RESPONSE_BYTES as u64
    {
        return Err(user_error(
            "SpigotMC response exceeded size limit",
            StatusCode::BAD_GATEWAY,
        ));
    }

    let mut body = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|err| {
        tracing::warn!("Spiget stream read failed: {err:#}");
        user_error("SpigotMC is unreachable", StatusCode::BAD_GATEWAY)
    })? {
        if body.len().saturating_add(chunk.len()) > MAX_RESPONSE_BYTES {
            return Err(user_error(
                "SpigotMC response exceeded size limit",
                StatusCode::BAD_GATEWAY,
            ));
        }
        body.extend_from_slice(&chunk);
    }
    Ok(body)
}

async fn fetch_json_with_headers<T: DeserializeOwned>(
    request: reqwest::RequestBuilder,
) -> Result<Option<JsonWithHeaders<T>>, anyhow::Error> {
    let response = request.send().await.map_err(|err| {
        tracing::warn!("Spiget request failed: {err:#}");
        user_error("SpigotMC is unreachable", StatusCode::BAD_GATEWAY)
    })?;

    match response.status() {
        status if status.is_success() => {
            let header_i64 = |name: &str| {
                response
                    .headers()
                    .get(name)
                    .and_then(|v| v.to_str().ok())
                    .and_then(|v| v.parse::<i64>().ok())
            };
            let total = header_i64("x-total");
            let page_count = header_i64("x-page-count");
            let bytes = read_bounded_bytes(response).await?;
            let body = serde_json::from_slice::<T>(&bytes).map_err(|err| {
                tracing::warn!("unexpected Spiget response: {err:#}");
                user_error("unexpected response from SpigotMC", StatusCode::BAD_GATEWAY)
            })?;
            Ok(Some(JsonWithHeaders {
                body,
                total,
                page_count,
            }))
        }
        reqwest::StatusCode::NOT_FOUND => Ok(None),
        status => {
            tracing::warn!(%status, "Spiget returned an error");
            Err(user_error(
                format!("SpigotMC returned HTTP {}", status.as_u16()),
                StatusCode::BAD_GATEWAY,
            ))
        }
    }
}

async fn fetch_json<T: DeserializeOwned>(
    request: reqwest::RequestBuilder,
) -> Result<T, anyhow::Error> {
    fetch_json_with_headers(request)
        .await?
        .map(|res| res.body)
        .ok_or_else(|| user_error("not found on SpigotMC", StatusCode::NOT_FOUND))
}

fn get(url: String) -> reqwest::RequestBuilder {
    CLIENT.get(url).header("Accept", "application/json")
}

/// Spiget resource and author IDs are positive numbers.
pub fn parse_id(id: &str) -> Result<i64, anyhow::Error> {
    id.parse::<i64>()
        .ok()
        .filter(|&id| id > 0)
        .ok_or_else(|| user_error("invalid SpigotMC id", StatusCode::NOT_FOUND))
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
    pub category: Option<i64>,
    pub sort: SortMode,
    pub page: i64,
    pub per_page: i64,
}

pub fn search_cache_key(params: &[(&str, String)]) -> String {
    format!(
        "{CACHE_PREFIX}::spiget::search::{}",
        encode_cache_params(params)
    )
}

pub async fn categories(state: &State) -> Result<Vec<SpigetCategory>, anyhow::Error> {
    state
        .cache
        .cached(
            &format!("{CACHE_PREFIX}::spiget::categories"),
            LONG_CACHE_TTL,
            || async {
                let raw: Vec<SpigetCategoryRaw> = fetch_json(
                    get(format!("{API}/categories")).query(&[("size", "100")]),
                )
                .await?;
                Ok::<_, anyhow::Error>(model::map_categories(raw))
            },
        )
        .await
}

pub async fn author(state: &State, id: i64) -> Result<SpigetAuthor, anyhow::Error> {
    state
        .cache
        .cached(
            &format!("{CACHE_PREFIX}::spiget::author::{id}"),
            LONG_CACHE_TTL,
            || async {
                let raw: SpigetAuthorRaw = fetch_json(
                    get(format!("{API}/authors/{id}")).query(&[("fields", "id,name")]),
                )
                .await?;
                Ok::<_, anyhow::Error>(SpigetAuthor {
                    id: raw.id.to_string(),
                    name: raw.name,
                })
            },
        )
        .await
}

async fn resolve_author_name(state: &State, author_id: Option<i64>) -> Option<String> {
    let id = author_id.filter(|&id| id > 0)?;
    author(state, id).await.ok().map(|a| a.name)
}

pub async fn search(
    state: &State,
    query: SearchQuery,
) -> Result<Pagination<SpigetSummary>, anyhow::Error> {
    let sort_param = match query.sort {
        SortMode::Relevance => "-downloads",
        SortMode::Downloads => "-downloads",
        SortMode::Follows => "-likes",
        SortMode::Newest => "-releaseDate",
        SortMode::Updated => "-updateDate",
    };

    let mut key_params: Vec<(&str, String)> = vec![
        ("page", query.page.to_string()),
        ("per_page", query.per_page.to_string()),
        ("sort", sort_param.to_string()),
    ];
    if let Some(ref text) = query.query {
        key_params.push(("query", text.clone()));
    }
    if let Some(category) = query.category {
        key_params.push(("category", category.to_string()));
    }
    let cache_key = search_cache_key(&key_params);

    let (total, data): (i64, Vec<SpigetSummary>) = state
        .cache
        .cached(&cache_key, CACHE_TTL, || async {
            let mut request_params: Vec<(&str, String)> = vec![
                ("size", query.per_page.to_string()),
                ("page", query.page.to_string()),
                ("sort", sort_param.to_string()),
                ("fields", LIST_FIELDS.to_string()),
            ];

            let (url, treat_404_empty) = if let Some(ref text) = query.query {
                request_params.push(("field", "name".to_string()));
                (url_with_segments(API, &["search", "resources", text]), true)
            } else if let Some(category) = query.category {
                (
                    format!("{API}/categories/{category}/resources"),
                    true,
                )
            } else {
                (format!("{API}/resources/free"), false)
            };

            let fetched = match fetch_json_with_headers::<Vec<SpigetResource>>(
                get(url).query(&request_params),
            )
            .await?
            {
                Some(result) => result,
                None if treat_404_empty => return Ok((0, Vec::new())),
                None => return Err(user_error("not found on SpigotMC", StatusCode::NOT_FOUND)),
            };

            let category_map: HashMap<String, String> = categories(state)
                .await
                .unwrap_or_default()
                .into_iter()
                .map(|c| (c.id, c.name))
                .collect();

            let mut author_ids: Vec<i64> = fetched
                .body
                .iter()
                .filter_map(|r| r.author.as_ref().map(|a| a.id))
                .filter(|&id| id > 0)
                .collect();
            author_ids.sort_unstable();
            author_ids.dedup();

            let author_names: HashMap<i64, String> = futures_util::stream::iter(author_ids)
                .map(|id| async move {
                    let name = author(state, id).await.ok().map(|a| a.name);
                    name.map(|n| (id, n))
                })
                .buffer_unordered(AUTHOR_CONCURRENCY)
                .filter_map(|entry| async move { entry })
                .collect()
                .await;

            let summaries: Vec<SpigetSummary> = fetched
                .body
                .iter()
                .map(|resource| {
                    let author_name = resource
                        .author
                        .as_ref()
                        .and_then(|a| author_names.get(&a.id))
                        .map(String::as_str);
                    let category_name = resource
                        .category
                        .as_ref()
                        .and_then(|c| category_map.get(&c.id.to_string()))
                        .map(String::as_str);
                    model::summarize(resource, author_name, category_name)
                })
                .collect();

            let total = fetched
                .total
                .or_else(|| fetched.page_count.map(|pages| pages.saturating_mul(query.per_page)))
                .unwrap_or(summaries.len() as i64);

            Ok::<_, anyhow::Error>((total, summaries))
        })
        .await?;

    Ok(Pagination {
        total,
        per_page: query.per_page,
        page: query.page,
        data,
    })
}

async fn raw_resource(state: &State, id: i64) -> Result<SpigetResource, anyhow::Error> {
    state
        .cache
        .cached(
            &format!("{CACHE_PREFIX}::spiget::raw-resource::{id}"),
            CACHE_TTL,
            || async { fetch_json(get(format!("{API}/resources/{id}"))).await },
        )
        .await
}

pub async fn project(state: &State, id: i64) -> Result<SpigetProject, anyhow::Error> {
    state
        .cache
        .cached(
            &format!("{CACHE_PREFIX}::spiget::project::{id}"),
            CACHE_TTL,
            || async {
                let resource = raw_resource(state, id).await?;
                let author_name =
                    resolve_author_name(state, resource.author.as_ref().map(|a| a.id)).await;
                let category_name = match resource.category.as_ref().map(|c| c.id.to_string()) {
                    Some(cat_id) => categories(state)
                        .await
                        .ok()
                        .and_then(|cats| cats.into_iter().find(|c| c.id == cat_id))
                        .map(|c| c.name),
                    None => None,
                };
                Ok::<_, anyhow::Error>(model::project_details(
                    &resource,
                    author_name.as_deref(),
                    category_name.as_deref(),
                ))
            },
        )
        .await
}

pub async fn versions(state: &State, id: i64) -> Result<Vec<SpigetVersion>, anyhow::Error> {
    state
        .cache
        .cached(
            &format!("{CACHE_PREFIX}::spiget::versions::{id}"),
            CACHE_TTL,
            || async {
                let (resource, raw_versions, raw_updates) = tokio::try_join!(
                    raw_resource(state, id),
                    fetch_json::<Vec<SpigetVersionRaw>>(
                        get(format!("{API}/resources/{id}/versions"))
                            .query(&[("size", "50"), ("sort", "-releaseDate")]),
                    ),
                    async {
                        // Updates are optional (used for changelogs); treat 404 or transient errors as empty.
                        Ok::<Vec<SpigetUpdateRaw>, anyhow::Error>(
                            fetch_json::<Vec<SpigetUpdateRaw>>(
                                get(format!("{API}/resources/{id}/updates"))
                                    .query(&[("size", "50"), ("sort", "-date")]),
                            )
                            .await
                            .unwrap_or_default(),
                        )
                    }
                )?;
                Ok::<_, anyhow::Error>(model::map_versions(&resource, raw_versions, &raw_updates))
            },
        )
        .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_only_positive_ids() {
        assert_eq!(parse_id("34315").unwrap(), 34315);
        assert!(parse_id("0").is_err());
        assert!(parse_id("-5").is_err());
        assert!(parse_id("vault").is_err());
        assert!(parse_id("12/34").is_err());
    }

    #[test]
    fn search_cache_key_prevents_param_injection() {
        let injected = search_cache_key(&[
            ("page", "1".into()),
            ("query", "vault&category=23".into()),
        ]);
        let legitimate = search_cache_key(&[
            ("page", "1".into()),
            ("query", "vault".into()),
            ("category", "23".into()),
        ]);
        assert_ne!(injected, legitimate);
    }
}
