use axum::http::StatusCode;
use shared::{
    extensions::settings::{
        ExtensionSettings, SettingsDeserializeExt, SettingsDeserializer, SettingsSerializeExt,
        SettingsSerializer,
    },
    response::DisplayError,
};

/// Maximum number of entries allowed in `blocked_projects` or `recommended_projects`.
pub const MAX_POLICY_ENTRIES: usize = 200;
/// Maximum length of the project identifier part after `source:`.
const MAX_POLICY_ID_LEN: usize = 128;

const ALLOWED_SOURCES: &[&str] = &["modrinth", "curseforge", "hangar", "spiget"];

#[derive(Clone, Default)]
pub struct ExtensionSettingsData {
    /// CurseForge Core API key, stored encrypted and never sent to clients.
    /// CurseForge is offered as a plugin source only while a key is set.
    pub curseforge_api_key: Option<String>,
    /// Admin-blocked plugins in normalized `source:id` format (e.g. `modrinth:worldedit`).
    pub blocked_projects: Vec<String>,
    /// Admin-recommended plugins in normalized `source:id` format.
    pub recommended_projects: Vec<String>,
}

/// Validates and normalizes a single `source:id` policy entry to lowercase.
pub fn normalize_policy_entry(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    let (source, id) = trimmed.split_once(':')?;
    let source = source.trim().to_ascii_lowercase();
    let id = id.trim().to_ascii_lowercase();

    if !ALLOWED_SOURCES.contains(&source.as_str()) {
        return None;
    }
    if id.is_empty()
        || id.len() > MAX_POLICY_ID_LEN
        || id.chars().any(|ch| ch.is_whitespace() || ch.is_control())
    {
        return None;
    }
    // Only Hangar allows `author/slug` with a single slash.
    let valid_chars = match source.as_str() {
        "hangar" => {
            let mut parts = id.split('/');
            let first = parts.next().unwrap_or_default();
            let second = parts.next();
            let extra = parts.next();
            extra.is_none()
                && !first.is_empty()
                && first
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'.' | b'-'))
                && second.is_none_or(|part| {
                    !part.is_empty()
                        && part
                            .bytes()
                            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'.' | b'-'))
                })
        }
        "curseforge" | "spiget" => id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'.' | b'-')),
        _ => id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'.' | b'-')),
    };
    if !valid_chars {
        return None;
    }

    Some(format!("{source}:{id}"))
}

/// Normalizes and deduplicates a policy list, returning an error on invalid entries or excessive length.
pub fn normalize_policy_list(
    entries: impl IntoIterator<Item = String>,
) -> Result<Vec<String>, anyhow::Error> {
    let mut result: Vec<String> = Vec::new();
    for raw in entries {
        if raw.trim().is_empty() {
            continue;
        }
        let normalized = normalize_policy_entry(&raw).ok_or_else(|| -> anyhow::Error {
            DisplayError::new(format!(
                "invalid plugin policy entry '{raw}' (expected source:id, e.g. modrinth:worldedit)"
            ))
            .with_status(StatusCode::BAD_REQUEST)
            .into()
        })?;
        if !result.contains(&normalized) {
            if result.len() >= MAX_POLICY_ENTRIES {
                return Err(DisplayError::new(format!(
                    "policy list cannot exceed {MAX_POLICY_ENTRIES} entries"
                ))
                .with_status(StatusCode::BAD_REQUEST)
                .into());
            }
            result.push(normalized);
        }
    }
    Ok(result)
}

/// Best-effort normalization when reading stored settings so corrupt/legacy entries never break startup.
pub fn sanitize_stored_policy_list(entries: Vec<String>) -> Vec<String> {
    let mut result = Vec::new();
    for raw in entries {
        if let Some(normalized) = normalize_policy_entry(&raw)
            && !result.contains(&normalized)
            && result.len() < MAX_POLICY_ENTRIES
        {
            result.push(normalized);
        }
    }
    result
}

#[async_trait::async_trait]
impl SettingsSerializeExt for ExtensionSettingsData {
    async fn serialize(
        &self,
        serializer: SettingsSerializer,
    ) -> Result<SettingsSerializer, anyhow::Error> {
        let serializer = match self.curseforge_api_key.as_deref() {
            Some(key) => {
                serializer
                    .write_raw_encrypted_setting("curseforge_api_key", key)
                    .await?
            }
            None => serializer.write_raw_setting("curseforge_api_key", ""),
        };
        let serializer = serializer
            .write_serde_setting("blocked_projects", &self.blocked_projects)?
            .write_serde_setting("recommended_projects", &self.recommended_projects)?;
        Ok(serializer)
    }
}

pub struct ExtensionSettingsDataDeserializer;

#[async_trait::async_trait]
impl SettingsDeserializeExt for ExtensionSettingsDataDeserializer {
    async fn deserialize_boxed(
        &self,
        deserializer: SettingsDeserializer<'_>,
    ) -> Result<ExtensionSettings, anyhow::Error> {
        let curseforge_api_key = match deserializer.read_raw_setting("curseforge_api_key") {
            Some(value) if !value.is_empty() => Some(
                deserializer
                    .database
                    .decrypt_base64(value)
                    .await?
                    .to_string(),
            ),
            _ => None,
        };

        let blocked_projects = deserializer
            .read_serde_setting::<Option<Vec<String>>>("blocked_projects")
            .ok()
            .flatten()
            .map(sanitize_stored_policy_list)
            .unwrap_or_default();

        let recommended_projects = deserializer
            .read_serde_setting::<Option<Vec<String>>>("recommended_projects")
            .ok()
            .flatten()
            .map(sanitize_stored_policy_list)
            .unwrap_or_default();

        Ok(Box::new(ExtensionSettingsData {
            curseforge_api_key,
            blocked_projects,
            recommended_projects,
        }))
    }
}

/// The configured CurseForge API key, if any.
pub async fn curseforge_key(state: &shared::State) -> Result<Option<String>, anyhow::Error> {
    Ok(state
        .settings
        .get()
        .await?
        .find_extension_settings::<ExtensionSettingsData>()?
        .curseforge_api_key
        .clone())
}

/// Read-only snapshot of extension settings safe to expose to server users.
pub struct ServerPolicySnapshot {
    pub curseforge: bool,
    pub blocked_projects: Vec<String>,
    pub recommended_projects: Vec<String>,
}

pub async fn server_policy(state: &shared::State) -> Result<ServerPolicySnapshot, anyhow::Error> {
    let settings = state.settings.get().await?;
    let data = settings.find_extension_settings::<ExtensionSettingsData>()?;
    Ok(ServerPolicySnapshot {
        curseforge: data.curseforge_api_key.is_some(),
        blocked_projects: data.blocked_projects.clone(),
        recommended_projects: data.recommended_projects.clone(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_valid_policy_entries_case_insensitively() {
        assert_eq!(
            normalize_policy_entry(" Modrinth:WorldEdit ").as_deref(),
            Some("modrinth:worldedit")
        );
        assert_eq!(
            normalize_policy_entry("CURSEFORGE:31043").as_deref(),
            Some("curseforge:31043")
        );
        assert_eq!(
            normalize_policy_entry("Hangar:ViaVersion/ViaVersion").as_deref(),
            Some("hangar:viaversion/viaversion")
        );
        assert_eq!(
            normalize_policy_entry("Spiget:34315").as_deref(),
            Some("spiget:34315")
        );
    }

    #[test]
    fn rejects_invalid_policy_entries() {
        for bad in [
            "",
            "worldedit",
            "unknown:123",
            "modrinth:",
            "modrinth:foo bar",
            "modrinth:foo/bar",
            "hangar:a/b/c",
            "hangar:/slug",
            "hangar:owner/",
            "spiget:123\n456",
            &format!("modrinth:{}", "a".repeat(MAX_POLICY_ID_LEN + 1)),
        ] {
            assert!(
                normalize_policy_entry(bad).is_none(),
                "{bad:?} should be rejected"
            );
        }
    }

    #[test]
    fn policy_list_deduplicates_and_enforces_limit() {
        let normalized = normalize_policy_list([
            "Modrinth:WorldEdit".into(),
            "modrinth:worldedit".into(),
            "  ".into(),
            "Spiget:34315".into(),
        ])
        .unwrap();
        assert_eq!(normalized, ["modrinth:worldedit", "spiget:34315"]);

        assert!(normalize_policy_list(["bad-entry".into()]).is_err());

        let too_many = (0..=MAX_POLICY_ENTRIES).map(|i| format!("spiget:{i}"));
        assert!(normalize_policy_list(too_many).is_err());
    }

    #[test]
    fn stored_policy_sanitization_drops_invalid_entries_silently() {
        let cleaned = sanitize_stored_policy_list(vec![
            "Modrinth:LuckPerms".into(),
            "invalid".into(),
            "modrinth:luckperms".into(),
            "Hangar:PaperMC/ViaVersion".into(),
        ]);
        assert_eq!(cleaned, ["modrinth:luckperms", "hangar:papermc/viaversion"]);
    }

    #[test]
    fn policy_lists_round_trip_through_json_serialization() {
        let data = ExtensionSettingsData {
            curseforge_api_key: None,
            blocked_projects: vec!["modrinth:worldedit".into(), "spiget:34315".into()],
            recommended_projects: vec!["hangar:viaversion/viaversion".into()],
        };
        let blocked_json = serde_json::to_string(&data.blocked_projects).unwrap();
        let recommended_json = serde_json::to_string(&data.recommended_projects).unwrap();

        let parsed_blocked: Vec<String> = serde_json::from_str(&blocked_json).unwrap();
        let parsed_recommended: Vec<String> = serde_json::from_str(&recommended_json).unwrap();

        assert_eq!(sanitize_stored_policy_list(parsed_blocked), data.blocked_projects);
        assert_eq!(
            sanitize_stored_policy_list(parsed_recommended),
            data.recommended_projects
        );
    }
}
