//! `/mcplugins/spiget/...`: SpigotMC (Spiget v2) lookups. Every route checks `files.read` first,
//! then counts against the user's rate limit.

use shared::{State, models::user::PermissionManager, response::ApiResponse};
use utoipa_axum::{router::OpenApiRouter, routes};

/// Requests per user and minute for browsing SpigotMC.
const BROWSE_LIMIT: u64 = 120;

async fn guard(state: &State, permissions: &PermissionManager) -> Result<(), ApiResponse> {
    permissions.has_server_permission(super::READ_PERMISSION)?;
    super::ratelimit(state, permissions, "spiget", BROWSE_LIMIT).await
}

mod search {
    use crate::spiget::{SearchQuery, SortMode, model::SpigetSummary};
    use axum::{extract::Query, http::StatusCode};
    use garde::Validate;
    use serde::{Deserialize, Serialize};
    use shared::{
        ApiError, GetState,
        models::{Pagination, user::GetPermissionManager},
        response::{ApiResponse, ApiResponseResult},
    };
    use utoipa::{IntoParams, ToSchema};

    fn default_per_page() -> i64 {
        18
    }

    #[derive(ToSchema, IntoParams, Validate, Deserialize)]
    #[into_params(parameter_in = Query)]
    pub struct Params {
        #[garde(range(min = 1, max = 1_000))]
        #[serde(default = "Pagination::default_page")]
        page: i64,
        #[garde(range(min = 1, max = 50))]
        #[serde(default = "default_per_page")]
        per_page: i64,
        #[garde(length(chars, max = 128))]
        query: Option<String>,
        #[garde(length(chars, max = 32))]
        category: Option<String>,
        #[garde(skip)]
        #[serde(default)]
        sort: SortMode,
    }

    #[derive(ToSchema, Serialize)]
    struct Response {
        #[schema(inline)]
        plugins: Pagination<SpigetSummary>,
    }

    fn filled(value: Option<String>) -> Option<String> {
        value
            .map(|value| value.trim().to_string())
            .filter(|value| !value.is_empty())
    }

    #[utoipa::path(get, path = "/", responses(
        (status = OK, body = inline(Response)),
        (status = BAD_REQUEST, body = ApiError),
        (status = UNAUTHORIZED, body = ApiError),
        (status = TOO_MANY_REQUESTS, body = ApiError),
    ), params(("server" = uuid::Uuid, description = "The server ID"), Params))]
    pub async fn route(
        state: GetState,
        permissions: GetPermissionManager,
        Query(params): Query<Params>,
    ) -> ApiResponseResult {
        super::guard(&state, &permissions).await?;

        if let Err(errors) = shared::utils::validate_data(&params) {
            return ApiResponse::new_serialized(ApiError::new_strings_value(errors))
                .with_status(StatusCode::BAD_REQUEST)
                .ok();
        }

        let category = filled(params.category)
            .map(|cat| crate::spiget::parse_id(&cat))
            .transpose()?;

        let plugins = crate::spiget::search(
            &state,
            SearchQuery {
                query: filled(params.query),
                category,
                sort: params.sort,
                page: params.page,
                per_page: params.per_page,
            },
        )
        .await?;

        ApiResponse::new_serialized(Response { plugins }).ok()
    }
}

mod categories {
    use crate::spiget::model::SpigetCategory;
    use serde::Serialize;
    use shared::{
        ApiError, GetState,
        models::user::GetPermissionManager,
        response::{ApiResponse, ApiResponseResult},
    };
    use utoipa::ToSchema;

    #[derive(ToSchema, Serialize)]
    struct Response {
        #[schema(inline)]
        categories: Vec<SpigetCategory>,
    }

    #[utoipa::path(get, path = "/", responses(
        (status = OK, body = inline(Response)),
        (status = UNAUTHORIZED, body = ApiError),
        (status = TOO_MANY_REQUESTS, body = ApiError),
    ), params(("server" = uuid::Uuid, description = "The server ID")))]
    pub async fn route(state: GetState, permissions: GetPermissionManager) -> ApiResponseResult {
        super::guard(&state, &permissions).await?;

        let categories = crate::spiget::categories(&state).await?;

        ApiResponse::new_serialized(Response { categories }).ok()
    }
}

mod project {
    use crate::spiget::model::SpigetProject;
    use axum::extract::Path;
    use serde::Serialize;
    use shared::{
        ApiError, GetState,
        models::user::GetPermissionManager,
        response::{ApiResponse, ApiResponseResult},
    };
    use utoipa::ToSchema;

    #[derive(ToSchema, Serialize)]
    struct Response {
        #[schema(inline)]
        project: SpigetProject,
    }

    #[utoipa::path(get, path = "/", responses(
        (status = OK, body = inline(Response)),
        (status = UNAUTHORIZED, body = ApiError),
        (status = NOT_FOUND, body = ApiError),
        (status = TOO_MANY_REQUESTS, body = ApiError),
    ), params(
        ("server" = uuid::Uuid, description = "The server ID"),
        ("project" = String, description = "The SpigotMC resource ID", example = "34315"),
    ))]
    pub async fn route(
        state: GetState,
        permissions: GetPermissionManager,
        Path((_server, project)): Path<(String, String)>,
    ) -> ApiResponseResult {
        super::guard(&state, &permissions).await?;

        let id = crate::spiget::parse_id(&project)?;
        let project = crate::spiget::project(&state, id).await?;

        ApiResponse::new_serialized(Response { project }).ok()
    }
}

mod versions {
    use crate::spiget::model::SpigetVersion;
    use axum::extract::Path;
    use serde::Serialize;
    use shared::{
        ApiError, GetState,
        models::user::GetPermissionManager,
        response::{ApiResponse, ApiResponseResult},
    };
    use utoipa::ToSchema;

    #[derive(ToSchema, Serialize)]
    struct Response {
        #[schema(inline)]
        versions: Vec<SpigetVersion>,
    }

    #[utoipa::path(get, path = "/", responses(
        (status = OK, body = inline(Response)),
        (status = UNAUTHORIZED, body = ApiError),
        (status = NOT_FOUND, body = ApiError),
        (status = TOO_MANY_REQUESTS, body = ApiError),
    ), params(
        ("server" = uuid::Uuid, description = "The server ID"),
        ("project" = String, description = "The SpigotMC resource ID", example = "34315"),
    ))]
    pub async fn route(
        state: GetState,
        permissions: GetPermissionManager,
        Path((_server, project)): Path<(String, String)>,
    ) -> ApiResponseResult {
        super::guard(&state, &permissions).await?;

        let id = crate::spiget::parse_id(&project)?;
        let versions = crate::spiget::versions(&state, id).await?;

        ApiResponse::new_serialized(Response { versions }).ok()
    }
}

mod author {
    use crate::spiget::model::SpigetAuthor;
    use axum::extract::Path;
    use serde::Serialize;
    use shared::{
        ApiError, GetState,
        models::user::GetPermissionManager,
        response::{ApiResponse, ApiResponseResult},
    };
    use utoipa::ToSchema;

    #[derive(ToSchema, Serialize)]
    struct Response {
        #[schema(inline)]
        author: SpigetAuthor,
    }

    #[utoipa::path(get, path = "/", responses(
        (status = OK, body = inline(Response)),
        (status = UNAUTHORIZED, body = ApiError),
        (status = NOT_FOUND, body = ApiError),
        (status = TOO_MANY_REQUESTS, body = ApiError),
    ), params(
        ("server" = uuid::Uuid, description = "The server ID"),
        ("author" = String, description = "The SpigotMC author ID", example = "35252"),
    ))]
    pub async fn route(
        state: GetState,
        permissions: GetPermissionManager,
        Path((_server, author)): Path<(String, String)>,
    ) -> ApiResponseResult {
        super::guard(&state, &permissions).await?;

        let id = crate::spiget::parse_id(&author)?;
        let author = crate::spiget::author(&state, id).await?;

        ApiResponse::new_serialized(Response { author }).ok()
    }
}

pub fn router(state: &State) -> OpenApiRouter<State> {
    let leaf = |router: OpenApiRouter<State>| router.with_state(state.clone());

    OpenApiRouter::new()
        .nest(
            "/search",
            leaf(OpenApiRouter::new().routes(routes!(search::route))),
        )
        .nest(
            "/categories",
            leaf(OpenApiRouter::new().routes(routes!(categories::route))),
        )
        .nest(
            "/authors/{author}",
            leaf(OpenApiRouter::new().routes(routes!(author::route))),
        )
        .nest(
            "/projects/{project}",
            leaf(OpenApiRouter::new().routes(routes!(project::route)).nest(
                "/versions",
                leaf(OpenApiRouter::new().routes(routes!(versions::route))),
            )),
        )
        .with_state(state.clone())
}
