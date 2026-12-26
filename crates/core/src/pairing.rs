use base64::prelude::*;
use qrcode::render::svg;
use qrcode::QrCode;
use rand::RngCore;
use serde::{Deserialize, Serialize};

use crate::crypto::KEY_SIZE;
use crate::error::{AppError, Result};
use crate::transport::mailbox::normalize_relay_url;

pub const PAIRING_VERSION: u32 = 1;

/// Payload of the pairing codes made by earlier versions, which can still be used to join.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PairingPayload {
    pub v: u32,
    pub sync_secret: String, // hex-encoded 32-byte secret
    pub hub_hints: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub mailbox_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub hub_site_id: Option<String>,
}

/// Generates a fresh cryptographically secure 32-byte sync secret.
pub fn generate_sync_secret() -> [u8; KEY_SIZE] {
    let mut secret = [0u8; KEY_SIZE];
    rand::thread_rng().fill_bytes(&mut secret);
    secret
}

/// Serializes and base64-encodes the pairing payload into a shareable string code.
pub fn encode_pairing_code(payload: &PairingPayload) -> Result<String> {
    let json = serde_json::to_string(payload)?;
    Ok(BASE64_STANDARD.encode(json.as_bytes()))
}

/// Decodes and validates a base64 pairing string code.
pub fn decode_pairing_code(code: &str) -> Result<PairingPayload> {
    let trimmed = code.trim();
    let bytes = BASE64_STANDARD
        .decode(trimmed)
        .map_err(|e| AppError::InvalidOperation(format!("Invalid base64 pairing code: {}", e)))?;

    let payload: PairingPayload = serde_json::from_slice(&bytes)
        .map_err(|e| AppError::InvalidOperation(format!("Malformed pairing payload: {}", e)))?;

    if payload.v != PAIRING_VERSION {
        return Err(AppError::InvalidOperation(format!(
            "Unsupported pairing version: {}",
            payload.v
        )));
    }

    let secret_bytes = hex::decode(&payload.sync_secret)
        .map_err(|e| AppError::InvalidOperation(format!("Invalid sync secret hex: {}", e)))?;

    if secret_bytes.len() != KEY_SIZE {
        return Err(AppError::InvalidOperation(format!(
            "Invalid secret length: expected {} bytes, found {}",
            KEY_SIZE,
            secret_bytes.len()
        )));
    }

    Ok(payload)
}

/// Everything somebody needs to join a board.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ShareInvite {
    pub secret: [u8; KEY_SIZE],
    pub relay_url: Option<String>,
    /// Addresses of the sharing device on its own network.
    pub hub_hints: Vec<String>,
    pub hub_site_id: Option<String>,
    pub name: Option<String>,
    pub owner: Option<String>,
}

/// The part of a share link after `SHARE_MARK`. Keys are short to keep the QR code easy to scan.
#[derive(Serialize, Deserialize)]
struct SharePayload {
    k: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    h: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    s: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    n: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    o: Option<String>,
}

/// Browsers and servers never send what follows `#`, so the relay can't see the key.
const SHARE_MARK: &str = "/join#gn2.";
/// Stands in for the relay address in links that only work on the same network.
const NO_RELAY: &str = "gamenote:/";

/// Builds the link others join with: the relay's address, then the key and the board's name.
pub fn encode_share_link(invite: &ShareInvite) -> Result<String> {
    let payload = SharePayload {
        k: BASE64_URL_SAFE_NO_PAD.encode(invite.secret),
        h: invite.hub_hints.clone(),
        s: invite.hub_site_id.clone(),
        n: invite.name.clone(),
        o: invite.owner.clone(),
    };
    let relay = invite.relay_url.as_deref().unwrap_or(NO_RELAY).trim_end_matches('/');
    let relay = if invite.relay_url.is_some() { relay } else { NO_RELAY };
    Ok(format!("{}{}{}", relay, SHARE_MARK, BASE64_URL_SAFE_NO_PAD.encode(serde_json::to_vec(&payload)?)))
}

/// Reads a share link, or a pairing code from an earlier version.
pub fn decode_share_code(code: &str) -> Result<ShareInvite> {
    let bad = || AppError::InvalidOperation("That isn't a complete Game Note link. Copy the whole link and try again.".to_string());
    // Chat apps wrap long links, and wrapped text pastes with line breaks in it.
    let code: String = code.split_whitespace().collect();

    let Some((relay, payload)) = code.split_once(SHARE_MARK) else {
        let old = decode_pairing_code(&code).map_err(|_| bad())?;
        let secret = hex::decode(&old.sync_secret).ok().and_then(|b| b.try_into().ok()).ok_or_else(bad)?;
        return Ok(ShareInvite {
            secret,
            relay_url: old.mailbox_url.filter(|u| !u.is_empty()).map(|u| normalize_relay_url(&u)).transpose()?,
            hub_hints: old.hub_hints,
            hub_site_id: old.hub_site_id.filter(|s| !s.is_empty()),
            name: None,
            owner: None,
        });
    };

    let bytes = BASE64_URL_SAFE_NO_PAD.decode(payload).map_err(|_| bad())?;
    let payload: SharePayload = serde_json::from_slice(&bytes).map_err(|_| bad())?;
    let secret = BASE64_URL_SAFE_NO_PAD.decode(&payload.k).ok().and_then(|b| b.try_into().ok()).ok_or_else(bad)?;
    let text = |s: Option<String>| s.map(|s| s.trim().chars().take(64).collect::<String>()).filter(|s| !s.is_empty());
    Ok(ShareInvite {
        secret,
        relay_url: if relay == NO_RELAY { None } else { Some(normalize_relay_url(relay)?) },
        hub_hints: payload.h,
        hub_site_id: payload.s.filter(|s| !s.is_empty()),
        name: text(payload.n),
        owner: text(payload.o),
    })
}

/// Renders a share link as an SVG QR code.
pub fn generate_share_qr_svg(link: &str) -> Result<String> {
    let qr = QrCode::with_error_correction_level(link.as_bytes(), qrcode::EcLevel::L)
        .map_err(|e| AppError::InvalidOperation(format!("Failed to generate QR code: {}", e)))?;

    let svg_xml = qr
        .render::<svg::Color>()
        .min_dimensions(240, 240)
        // Dark on light: many scanners can't read the reverse.
        .dark_color(svg::Color("#000000"))
        .light_color(svg::Color("#ffffff"))
        .build();

    Ok(svg_xml)
}

/// Formats the sync secret into a human-readable recovery code:
/// 8 groups of 4 uppercase hex characters separated by hyphens (`XXXX-XXXX-XXXX-...`).
pub fn export_recovery_code(secret: &[u8; KEY_SIZE]) -> String {
    let hex_str = hex::encode(secret).to_uppercase();
    hex_str
        .as_bytes()
        .chunks(4)
        .map(|c| std::str::from_utf8(c).unwrap_or(""))
        .collect::<Vec<_>>()
        .join("-")
}

/// Parses and validates a human-readable recovery code back into a 32-byte secret.
pub fn import_recovery_code(code: &str) -> Result<[u8; KEY_SIZE]> {
    let clean = code.replace(['-', ' ', '\n', '\r', '\t'], "").to_lowercase();
    let bytes = hex::decode(&clean)
        .map_err(|e| AppError::InvalidOperation(format!("Invalid recovery code hex: {}", e)))?;

    if bytes.len() != KEY_SIZE {
        return Err(AppError::InvalidOperation(format!(
            "Invalid recovery code length: expected {} bytes, found {}",
            KEY_SIZE,
            bytes.len()
        )));
    }

    let mut secret = [0u8; KEY_SIZE];
    secret.copy_from_slice(&bytes);
    Ok(secret)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_pairing_code_encode_decode_roundtrip() {
        let secret = generate_sync_secret();
        let payload = PairingPayload {
            v: PAIRING_VERSION,
            sync_secret: hex::encode(secret),
            hub_hints: vec![
                "http://192.168.1.10:8765".to_string(),
                "http://laptop.tailnet.ts.net:8765".to_string(),
            ],
            mailbox_url: Some("https://sync.example.workers.dev".to_string()),
            hub_site_id: Some("0123456789abcdef0123456789abcdef".to_string()),
        };

        let code = encode_pairing_code(&payload).unwrap();
        assert!(!code.is_empty());

        let decoded = decode_pairing_code(&code).unwrap();
        assert_eq!(payload, decoded);

        // Backwards compatibility: payload without hub_site_id should decode with hub_site_id = None
        let legacy_json = r#"{"v":1,"sync_secret":"0000000000000000000000000000000000000000000000000000000000000000","hub_hints":["http://127.0.0.1:8765"]}"#;
        let legacy_code = BASE64_STANDARD.encode(legacy_json.as_bytes());
        let legacy_decoded = decode_pairing_code(&legacy_code).unwrap();
        assert_eq!(legacy_decoded.hub_site_id, None);
    }

    fn invite(relay: Option<&str>) -> ShareInvite {
        ShareInvite {
            secret: [5; KEY_SIZE],
            relay_url: relay.map(str::to_string),
            hub_hints: vec!["http://192.168.1.10:8765".to_string()],
            hub_site_id: Some("0123456789abcdef0123456789abcdef".to_string()),
            name: Some("Café factory".to_string()),
            owner: Some("Anchit".to_string()),
        }
    }

    #[test]
    fn share_links_carry_the_relay_and_the_key() {
        let shared = invite(Some("https://sync.example.workers.dev"));
        let link = encode_share_link(&shared).unwrap();
        assert!(link.starts_with("https://sync.example.workers.dev/join#"));
        assert_eq!(decode_share_code(&link).unwrap(), shared);

        // As pasted from a chat app that wrapped it.
        let (a, b) = link.split_at(60);
        assert_eq!(decode_share_code(&format!("  {}\n{} ", a, b)).unwrap(), shared);

        let wifi_only = invite(None);
        assert_eq!(decode_share_code(&encode_share_link(&wifi_only).unwrap()).unwrap(), wifi_only);

        assert!(generate_share_qr_svg(&link).unwrap().contains("</svg>"));
        for broken in ["", "hello", "https://sync.example.workers.dev", &link[..link.len() - 9]] {
            assert!(decode_share_code(broken).is_err(), "{}", broken);
        }
    }

    #[test]
    fn codes_from_earlier_versions_still_join() {
        let code = encode_pairing_code(&PairingPayload {
            v: PAIRING_VERSION,
            sync_secret: hex::encode([5u8; KEY_SIZE]),
            hub_hints: vec![],
            mailbox_url: Some("https://sync.example.workers.dev/".to_string()),
            hub_site_id: None,
        })
        .unwrap();
        let joined = decode_share_code(&code).unwrap();
        assert_eq!(joined.secret, [5; KEY_SIZE]);
        assert_eq!(joined.relay_url.as_deref(), Some("https://sync.example.workers.dev"));
    }

    #[test]
    fn test_recovery_code_export_import_roundtrip() {
        let secret = generate_sync_secret();
        let code = export_recovery_code(&secret);
        assert_eq!(code.matches('-').count(), 15); // 16 chunks of 4 -> 15 hyphens

        let imported = import_recovery_code(&code).unwrap();
        assert_eq!(secret, imported);

        // Also succeeds with whitespace or lowercase
        let with_spaces = code.replace('-', " ");
        let imported_spaces = import_recovery_code(&with_spaces).unwrap();
        assert_eq!(secret, imported_spaces);
    }

    #[test]
    fn test_invalid_pairing_code_rejected() {
        assert!(decode_pairing_code("invalid-not-base64").is_err());
        let empty_json = BASE64_STANDARD.encode(b"{}");
        assert!(decode_pairing_code(&empty_json).is_err());
    }
}
