//! Parsing of the `fs_write` IPC request (ADR 0013 §3), kept out of the Tauri wrapper so it
//! can be tested without a webview.

use crate::error::{FsError, FsErrorCode};

/// Header carrying the grant id for `fs_write`, whose body is the raw file bytes.
pub const GRANT_HEADER: &str = "bp-grant-id";

/// The request body as the wrapper received it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WriteBody<'a> {
    /// `InvokeBody::Raw`: the file bytes.
    Raw(&'a [u8]),
    /// Anything else, e.g. JSON from the `postMessage` IPC fallback.
    NotRaw,
}

/// The detail for a non-raw body. A JSON number array is deliberately not accepted: the
/// fallback only happens when the `ipc:` custom protocol is broken (e.g. a CSP regression),
/// and a 1 GiB document as JSON numbers would be ~4 GiB of text.
pub const RAW_IPC_UNAVAILABLE: &str =
    "raw IPC unavailable: fs_write needs a raw byte body (is the ipc: custom protocol blocked?)";

/// Validates an `fs_write` request: the `bp-grant-id` header must be a plain decimal `u64`
/// (missing or malformed gives `not_granted`), and the body must be raw bytes (otherwise
/// `io` with `RAW_IPC_UNAVAILABLE`). The header is checked first.
pub fn parse_write_request<'a>(
    grant_header: Option<&[u8]>,
    body: WriteBody<'a>,
) -> Result<(u64, &'a [u8]), FsError> {
    let id = grant_header.and_then(parse_id).ok_or_else(|| {
        FsError::with_detail(
            FsErrorCode::NotGranted,
            "missing or malformed bp-grant-id header",
        )
    })?;
    match body {
        WriteBody::Raw(bytes) => Ok((id, bytes)),
        WriteBody::NotRaw => Err(FsError::with_detail(FsErrorCode::Io, RAW_IPC_UNAVAILABLE)),
    }
}

/// 1 to 20 ASCII digits that fit in a `u64`. No sign, whitespace or other forms.
fn parse_id(value: &[u8]) -> Option<u64> {
    if value.is_empty() || value.len() > 20 || !value.iter().all(u8::is_ascii_digit) {
        return None;
    }
    std::str::from_utf8(value).ok()?.parse().ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn header_table() {
        let table: &[(Option<&[u8]>, Option<u64>)] = &[
            (Some(b"7"), Some(7)),
            (Some(b"0"), Some(0)),
            (Some(b"007"), Some(7)),
            (Some(b"18446744073709551615"), Some(u64::MAX)),
            (None, None),
            (Some(b""), None),
            (Some(b"abc"), None),
            (Some(b"7a"), None),
            (Some(b"-1"), None),
            (Some(b"+1"), None),
            (Some(b" 7"), None),
            (Some(b"7 "), None),
            (Some(b"1.0"), None),
            (Some(b"0x10"), None),
            (Some(b"18446744073709551616"), None), // u64::MAX + 1
            (Some(b"999999999999999999999"), None),
            (Some("７".as_bytes()), None), // full-width digit
            (Some(&[0xff, 0x37]), None),
        ];
        for &(header, expected) in table {
            let result = parse_write_request(header, WriteBody::Raw(b"bytes"));
            match expected {
                Some(id) => assert_eq!(result, Ok((id, &b"bytes"[..])), "{header:?}"),
                None => {
                    let error = result.unwrap_err();
                    assert_eq!(error.code, FsErrorCode::NotGranted, "{header:?}");
                    assert_eq!(
                        error.detail.as_deref(),
                        Some("missing or malformed bp-grant-id header")
                    );
                }
            }
        }
    }

    #[test]
    fn a_non_raw_body_is_io_with_a_clear_detail() {
        let error = parse_write_request(Some(b"7"), WriteBody::NotRaw).unwrap_err();

        assert_eq!(error.code, FsErrorCode::Io);
        assert_eq!(error.detail.as_deref(), Some(RAW_IPC_UNAVAILABLE));
    }

    #[test]
    fn the_header_is_checked_before_the_body() {
        let error = parse_write_request(None, WriteBody::NotRaw).unwrap_err();

        assert_eq!(error.code, FsErrorCode::NotGranted);
    }

    #[test]
    fn an_empty_raw_body_is_a_valid_empty_file() {
        assert_eq!(
            parse_write_request(Some(b"1"), WriteBody::Raw(b"")),
            Ok((1, &b""[..]))
        );
    }
}
