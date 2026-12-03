//! `/mcplugins/verify`: compares the hash of one file in `plugins/` with the hash its source
//! published, or (for sources without upstream checksums such as Spiget) checks that the file is a
//! non-empty ZIP/JAR archive. Logs verification events to the server activity log.

use serde::{Deserialize, Serialize};
use shared::State;
use utoipa::ToSchema;
use utoipa_axum::{router::OpenApiRouter, routes};

#[derive(ToSchema, Serialize, Deserialize, Clone, Copy, PartialEq, Eq, Debug)]
#[serde(rename_all = "lowercase")]
pub enum Algorithm {
    Sha1,
    Sha256,
    Sha512,
    Curseforge,
    /// Structural check (non-empty regular file with ZIP/JAR magic header `PK\x03\x04`) for
    /// sources such as Spiget that do not publish file checksums.
    Jar,
}

impl Algorithm {
    fn wings(self) -> Option<wings_api::Algorithm> {
        match self {
            Algorithm::Sha1 => Some(wings_api::Algorithm::Sha1),
            Algorithm::Sha256 => Some(wings_api::Algorithm::Sha256),
            Algorithm::Sha512 => Some(wings_api::Algorithm::Sha512),
            Algorithm::Curseforge => Some(wings_api::Algorithm::Curseforge),
            Algorithm::Jar => None,
        }
    }

    fn expected_hex_len(self) -> Option<usize> {
        match self {
            Algorithm::Sha1 => Some(40),
            Algorithm::Sha256 => Some(64),
            Algorithm::Sha512 => Some(128),
            Algorithm::Curseforge | Algorithm::Jar => None,
        }
    }
}

/// Minimum valid size of a ZIP/JAR archive (End of Central Directory record is 22 bytes).
const MIN_JAR_FILE_SIZE: u64 = 22;

/// Whether the leading bytes of a file match a standard ZIP/JAR local file header (`PK\x03\x04`)
/// or empty archive header (`PK\x05\x06`).
pub fn is_zip_magic(header: &[u8]) -> bool {
    header.len() >= 4 && matches!(&header[..4], b"PK\x03\x04" | b"PK\x05\x06")
}

/// Whether `name` is a temporary upload name: `.mcpi-upload-` + 8 to 32 letters or digits + `.tmp`.
fn is_upload_name(name: &str) -> bool {
    name.strip_prefix(super::plugins::UPLOAD_PREFIX)
        .and_then(|rest| rest.strip_suffix(".tmp"))
        .is_some_and(|token| {
            (8..=32).contains(&token.len()) && token.bytes().all(|b| b.is_ascii_alphanumeric())
        })
}

/// Whether `name` is a single file name inside `plugins/` that may be checked: a plugin jar
/// (`.jar` or `.jar.disabled`, no leading dot) or a temporary upload.
fn is_verifiable_name(name: &str) -> bool {
    if name.is_empty()
        || name.len() > 255
        || name == "."
        || name == ".."
        || name.contains(['/', '\\'])
        || name.chars().any(char::is_control)
    {
        return false;
    }

    let lower = name.to_ascii_lowercase();
    let jar =
        !name.starts_with('.') && (lower.ends_with(".jar") || lower.ends_with(".jar.disabled"));
    jar || is_upload_name(name)
}

/// Whether `value` has the expected format and digest length for `algorithm`.
fn is_valid_digest(algorithm: Algorithm, value: &str) -> bool {
    let value = value.trim();
    match algorithm {
        Algorithm::Jar => true,
        Algorithm::Curseforge => {
            !value.is_empty()
                && value.bytes().all(|b| b.is_ascii_digit())
                && value.parse::<u64>().is_ok()
        }
        Algorithm::Sha1 | Algorithm::Sha256 | Algorithm::Sha512 => algorithm
            .expected_hex_len()
            .is_some_and(|len| value.len() == len && value.bytes().all(|b| b.is_ascii_hexdigit())),
    }
}

/// Compares hashes: hex case-insensitively with exact digest lengths, CurseForge fingerprints as
/// numbers.
fn hashes_match(algorithm: Algorithm, actual: &str, expected: &str) -> bool {
    if algorithm == Algorithm::Jar
        || !is_valid_digest(algorithm, actual)
        || !is_valid_digest(algorithm, expected)
    {
        return false;
    }
    let (actual, expected) = (actual.trim(), expected.trim());
    match algorithm {
        Algorithm::Curseforge => matches!(
            (actual.parse::<u64>(), expected.parse::<u64>()),
            (Ok(actual), Ok(expected)) if actual == expected
        ),
        Algorithm::Sha1 | Algorithm::Sha256 | Algorithm::Sha512 => {
            actual.eq_ignore_ascii_case(expected)
        }
        Algorithm::Jar => false,
    }
}

mod post {
    use super::Algorithm;
    use axum::http::StatusCode;
    use garde::Validate;
    use serde::{Deserialize, Serialize};
    use shared::{
        ApiError, GetState,
        models::{
            server::{GetServer, GetServerActivityLogger},
            user::GetPermissionManager,
        },
        response::{ApiResponse, ApiResponseResult},
    };
    use tokio::io::AsyncReadExt;
    use utoipa::ToSchema;

    /// Checks per user and minute; one runs after every install.
    const LIMIT: u64 = 30;
    /// Maximum file size (256 MiB) we will ask Wings to hash or inspect.
    const MAX_VERIFY_FILE_SIZE: u64 = 256 * 1024 * 1024;

    #[derive(ToSchema, Validate, Deserialize)]
    pub struct Payload {
        /// File name inside `plugins/`.
        #[garde(length(bytes, min = 1, max = 255))]
        #[schema(max_length = 255)]
        file: compact_str::CompactString,
        #[garde(skip)]
        algorithm: Algorithm,
        /// Hex hash, or the CurseForge fingerprint as a decimal number. Omit for `jar` checks.
        #[garde(length(bytes, max = 128))]
        #[schema(max_length = 128)]
        #[serde(default)]
        expected: Option<String>,
    }

    #[derive(ToSchema, Serialize)]
    struct Response {
        /// `false` also when the file doesn't exist.
        matches: bool,
        /// Lowercase hex SHA-256 of the verified file, returned only for `jar` checks when the user
        /// also has `files.read-content` (used to record Spiget installs in the state file).
        #[serde(skip_serializing_if = "Option::is_none")]
        sha256: Option<compact_str::CompactString>,
    }

    #[utoipa::path(post, path = "/", responses(
        (status = OK, body = inline(Response)),
        (status = BAD_REQUEST, body = ApiError),
        (status = UNAUTHORIZED, body = ApiError),
        (status = NOT_FOUND, body = ApiError),
        (status = PAYLOAD_TOO_LARGE, body = ApiError),
        (status = TOO_MANY_REQUESTS, body = ApiError),
        (status = BAD_GATEWAY, body = ApiError),
    ), params(
        (
            "server" = uuid::Uuid,
            description = "The server ID",
            example = "123e4567-e89b-12d3-a456-426614174000",
        ),
    ), request_body = inline(Payload))]
    pub async fn route(
        state: GetState,
        permissions: GetPermissionManager,
        mut server: GetServer,
        activity_logger: GetServerActivityLogger,
        shared::Payload(data): shared::Payload<Payload>,
    ) -> ApiResponseResult {
        permissions.has_server_permission("files.create")?;
        super::super::ratelimit(&state, &permissions, "verify", LIMIT).await?;

        if let Err(errors) = shared::utils::validate_data(&data) {
            return ApiResponse::new_serialized(ApiError::new_strings_value(errors))
                .with_status(StatusCode::BAD_REQUEST)
                .ok();
        }
        if !super::is_verifiable_name(&data.file) {
            return ApiResponse::error("invalid plugin file name")
                .with_status(StatusCode::BAD_REQUEST)
                .ok();
        }
        let expected = data.expected.as_deref().unwrap_or_default();
        if data.algorithm != Algorithm::Jar
            && (expected.trim().is_empty() || !super::is_valid_digest(data.algorithm, expected))
        {
            return ApiResponse::error("invalid expected hash")
                .with_status(StatusCode::BAD_REQUEST)
                .ok();
        }

        let path = super::super::plugins::plugin_path(&data.file);
        if server.is_ignored(super::super::plugins::PLUGINS_DIRECTORY, true)
            || server.is_ignored(path.as_str(), false)
        {
            return ApiResponse::error("file not found")
                .with_status(StatusCode::NOT_FOUND)
                .ok();
        }

        let ignored = server.0.subuser_ignored_files.clone();
        let client = server
            .node
            .fetch_cached(&state.database)
            .await?
            .api_client(&state.database)
            .await?
            .ignoring(ignored.clone().unwrap_or_default());

        // Check that the target is a regular file within the size limit before asking Wings to hash/read it.
        let stat_body = wings_api::servers_server_files_stat::post::RequestBody {
            root: super::super::plugins::PLUGINS_DIRECTORY.into(),
            files: vec![data.file.clone()],
        };
        let mut file_size: Option<u64> = None;
        match client
            .post_servers_server_files_stat(server.uuid, &stat_body)
            .await
        {
            Ok(response) => {
                let entry = response
                    .entries
                    .iter()
                    .find(|entry| entry.name == data.file)
                    .or_else(|| response.entries.first());
                let Some(entry) = entry else {
                    return ApiResponse::new_serialized(Response {
                        matches: false,
                        sha256: None,
                    })
                    .ok();
                };
                if !entry.file || entry.directory {
                    return ApiResponse::new_serialized(Response {
                        matches: false,
                        sha256: None,
                    })
                    .ok();
                }
                if entry.size > MAX_VERIFY_FILE_SIZE {
                    return ApiResponse::error("plugin file is too large to verify")
                        .with_status(StatusCode::PAYLOAD_TOO_LARGE)
                        .ok();
                }
                file_size = Some(entry.size);
            }
            Err(wings_api::client::ApiHttpError::Http(StatusCode::NOT_FOUND, _)) => {
                return ApiResponse::new_serialized(Response {
                    matches: false,
                    sha256: None,
                })
                .ok();
            }
            Err(wings_api::client::ApiHttpError::Http(
                StatusCode::METHOD_NOT_ALLOWED | StatusCode::NOT_IMPLEMENTED,
                _,
            )) => {}
            Err(err) => {
                tracing::warn!(server = %server.uuid, "failed to stat a plugin before verification: {err:?}");
                return ApiResponse::error("the node could not check the file")
                    .with_status(StatusCode::BAD_GATEWAY)
                    .ok();
            }
        }

        let (matches, sha256) = if let Some(wings_algorithm) = data.algorithm.wings() {
            let query = wings_api::servers_server_files_fingerprints::get::Query {
                algorithm: Some(wings_algorithm),
                files: Some(vec![path]),
                ignored,
                ..Default::default()
            };
            let fingerprints = match client
                .get_servers_server_files_fingerprints(server.uuid, &query)
                .await
            {
                Ok(response) => response.fingerprints,
                Err(wings_api::client::ApiHttpError::Http(StatusCode::NOT_FOUND, _)) => {
                    return ApiResponse::new_serialized(Response {
                        matches: false,
                        sha256: None,
                    })
                    .ok();
                }
                Err(err) => {
                    tracing::warn!(server = %server.uuid, "failed to fingerprint a plugin: {err:?}");
                    return ApiResponse::error("the node could not check the file")
                        .with_status(StatusCode::BAD_GATEWAY)
                        .ok();
                }
            };

            let matches = super::super::plugins::find_fingerprint(&fingerprints, &data.file)
                .is_some_and(|actual| super::hashes_match(data.algorithm, &actual, expected));
            (matches, None)
        } else {
            // Structural JAR check: must be non-empty (>= 22 bytes) and start with a ZIP magic header.
            if file_size.is_some_and(|size| size < super::MIN_JAR_FILE_SIZE) {
                (false, None)
            } else {
                let contents_query = wings_api::servers_server_files_contents::get::Query {
                    file: Some(path.clone()),
                    max_size: Some(MAX_VERIFY_FILE_SIZE),
                    ignored: ignored.clone(),
                    ..Default::default()
                };
                let mut reader = match client
                    .get_servers_server_files_contents(server.uuid, &contents_query)
                    .await
                {
                    Ok(reader) => reader,
                    Err(wings_api::client::ApiHttpError::Http(StatusCode::NOT_FOUND, _)) => {
                        return ApiResponse::new_serialized(Response {
                            matches: false,
                            sha256: None,
                        })
                        .ok();
                    }
                    Err(wings_api::client::ApiHttpError::Http(
                        StatusCode::PAYLOAD_TOO_LARGE,
                        _,
                    )) => {
                        return ApiResponse::error("plugin file is too large to verify")
                            .with_status(StatusCode::PAYLOAD_TOO_LARGE)
                            .ok();
                    }
                    Err(err) => {
                        tracing::warn!(server = %server.uuid, "failed to read plugin header for verification: {err:?}");
                        return ApiResponse::error("the node could not check the file")
                            .with_status(StatusCode::BAD_GATEWAY)
                            .ok();
                    }
                };

                let mut header = [0u8; 4];
                let valid_zip = reader.read_exact(&mut header).await.is_ok()
                    && super::is_zip_magic(&header);
                drop(reader);

                let sha256 = if valid_zip
                    && permissions
                        .has_server_permission("files.read-content")
                        .is_ok()
                {
                    let fp_query = wings_api::servers_server_files_fingerprints::get::Query {
                        algorithm: Some(wings_api::Algorithm::Sha256),
                        files: Some(vec![path]),
                        ignored,
                        ..Default::default()
                    };
                    client
                        .get_servers_server_files_fingerprints(server.uuid, &fp_query)
                        .await
                        .ok()
                        .and_then(|response| {
                            super::super::plugins::find_fingerprint(
                                &response.fingerprints,
                                &data.file,
                            )
                        })
                        .map(|hash| hash.to_ascii_lowercase())
                } else {
                    None
                };

                (valid_zip, sha256)
            }
        };

        activity_logger
            .log(
                "server:mcplugins.verify",
                serde_json::json!({
                    "file": data.file,
                    "algorithm": data.algorithm,
                    "matches": matches,
                }),
            )
            .await;

        ApiResponse::new_serialized(Response { matches, sha256 }).ok()
    }
}

pub fn router(state: &State) -> OpenApiRouter<State> {
    OpenApiRouter::new()
        .routes(routes!(post::route))
        .with_state(state.clone())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn zip_magic_recognizes_jar_headers() {
        assert!(is_zip_magic(b"PK\x03\x04extra"));
        assert!(is_zip_magic(b"PK\x05\x06"));
        assert!(!is_zip_magic(b"PK\x03"));
        assert!(!is_zip_magic(b"<!DOCTYPE html>"));
        assert!(!is_zip_magic(b""));
    }

    #[test]
    fn plugin_jars_and_upload_names_can_be_checked() {
        for name in [
            "WorldEdit.jar",
            "WorldEdit.JAR",
            "WorldEdit.jar.disabled",
            "WorldEdit.Jar.Disabled",
            ".mcpi-upload-abcd1234.tmp",
            ".mcpi-upload-ABCDEFGHijklmnop0123456789abcdef.tmp",
            &format!("{}.jar", "a".repeat(251)),
        ] {
            assert!(is_verifiable_name(name), "{name} should be accepted");
        }
        // 130 two-byte chars = 260 bytes (> 255 bytes even though <= 255 chars).
        let multibyte_too_long = format!("{}.jar", "ä".repeat(130));
        assert!(multibyte_too_long.chars().count() < 255);
        assert!(multibyte_too_long.len() > 255);

        for name in [
            "",
            ".",
            "..",
            "../WorldEdit.jar",
            "sub/WorldEdit.jar",
            "sub\\WorldEdit.jar",
            ".WorldEdit.jar",
            "WorldEdit\n.jar",
            "WorldEdit.zip",
            "WorldEdit.jar.backup",
            ".mcpi-upload-abc.tmp",
            ".mcpi-upload-abcd1234.jar",
            ".mcpi-upload-abcd-1234.tmp",
            ".mcpi-upload-abcdefghijklmnopqrstuvwxyz0123456.tmp",
            &format!("{}.jar", "a".repeat(252)),
            &multibyte_too_long,
        ] {
            assert!(!is_verifiable_name(name), "{name:?} should be rejected");
        }
    }

    #[test]
    fn digests_validate_format_and_length() {
        let sha1 = "0123456789abcdef0123456789abcdef01234567";
        let sha256 = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
        let sha512 = format!("{sha256}{sha256}");

        assert!(is_valid_digest(Algorithm::Sha1, sha1));
        assert!(is_valid_digest(Algorithm::Sha1, &sha1.to_uppercase()));
        assert!(!is_valid_digest(Algorithm::Sha1, "abcdef01"));
        assert!(!is_valid_digest(Algorithm::Sha1, sha256));
        assert!(!is_valid_digest(
            Algorithm::Sha1,
            "zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz"
        ));

        assert!(is_valid_digest(Algorithm::Sha256, sha256));
        assert!(!is_valid_digest(Algorithm::Sha256, sha1));

        assert!(is_valid_digest(Algorithm::Sha512, &sha512));
        assert!(!is_valid_digest(Algorithm::Sha512, sha256));

        assert!(is_valid_digest(Algorithm::Curseforge, "3000000000"));
        assert!(!is_valid_digest(Algorithm::Curseforge, ""));
        assert!(!is_valid_digest(Algorithm::Curseforge, "-1"));
        assert!(!is_valid_digest(Algorithm::Curseforge, "+42"));
        assert!(!is_valid_digest(Algorithm::Curseforge, "42abc"));

        assert!(is_valid_digest(Algorithm::Jar, ""));
    }

    #[test]
    fn hex_hashes_compare_case_insensitively() {
        let sha1 = "0123456789abcdef0123456789abcdef01234567";
        let sha256 = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
        let sha256_diff = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcde0";
        let sha512 = format!("{sha256}{sha256}");

        assert!(hashes_match(Algorithm::Sha1, sha1, &sha1.to_uppercase()));
        assert!(hashes_match(Algorithm::Sha512, &sha512, &sha512));
        assert!(!hashes_match(Algorithm::Sha256, sha256, sha256_diff));
        assert!(!hashes_match(Algorithm::Sha1, "abcdef01", "ABCDEF01"));
        assert!(!hashes_match(Algorithm::Sha1, "", ""));
        assert!(!hashes_match(Algorithm::Jar, sha1, sha1));
    }

    #[test]
    fn curseforge_fingerprints_compare_as_numbers() {
        assert!(hashes_match(
            Algorithm::Curseforge,
            "3000000000",
            "3000000000"
        ));
        assert!(hashes_match(Algorithm::Curseforge, "42", "042"));
        assert!(!hashes_match(Algorithm::Curseforge, "42", "43"));
        assert!(!hashes_match(Algorithm::Curseforge, "42", "forty-two"));
    }
}
