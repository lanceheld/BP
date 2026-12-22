//! Parsing of the IPC requests with raw bodies, `fs_write` (ADR 0013 §3) and `recovery_write`
//! (ADR 0021 9b.3), kept out of the Tauri wrapper so it can be tested without a webview.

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
    "raw IPC unavailable: a raw byte body is needed (is the ipc: custom protocol blocked?)";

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

/// Header of `recovery_write` with the copy's time, in milliseconds since the Unix epoch.
pub const RECOVERY_SAVED_AT_HEADER: &str = "bp-recovery-saved-at";
/// Header of `recovery_write` with the document's name, as `encodeURIComponent` writes it.
pub const RECOVERY_NAME_HEADER: &str = "bp-recovery-name";

/// The latest time a JavaScript `Date` holds.
pub(crate) const MAX_SAVED_AT: u64 = 8_640_000_000_000_000;
/// The longest name header, in bytes.
const MAX_NAME_HEADER_BYTES: usize = 3060;
const MAX_NAME_UNITS: usize = 255;

/// A validated `recovery_write` request.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RecoveryWrite<'a> {
    pub saved_at: u64,
    pub name: Option<String>,
    pub bytes: &'a [u8],
}

/// Validates a `recovery_write` request: the headers first, then the body, which must be raw
/// bytes. The size limit is the store's.
pub fn parse_recovery_write_request<'a>(
    saved_at_header: Option<&[u8]>,
    name_header: Option<&[u8]>,
    body: WriteBody<'a>,
) -> Result<RecoveryWrite<'a>, FsError> {
    let malformed = || FsError::with_detail(FsErrorCode::Io, "malformed recovery header");
    let saved_at = saved_at_header
        .and_then(parse_saved_at)
        .ok_or_else(malformed)?;
    let name = name_header
        .map(|value| parse_name(value).ok_or_else(malformed))
        .transpose()?;
    match body {
        WriteBody::Raw(bytes) => Ok(RecoveryWrite {
            saved_at,
            name,
            bytes,
        }),
        WriteBody::NotRaw => Err(FsError::with_detail(FsErrorCode::Io, RAW_IPC_UNAVAILABLE)),
    }
}

/// 1 to 16 ASCII digits, at most `MAX_SAVED_AT`.
pub(crate) fn parse_saved_at(value: &[u8]) -> Option<u64> {
    if value.is_empty() || value.len() > 16 || !value.iter().all(u8::is_ascii_digit) {
        return None;
    }
    let millis: u64 = std::str::from_utf8(value).ok()?.parse().ok()?;
    (millis <= MAX_SAVED_AT).then_some(millis)
}

/// A valid name from its header.
fn parse_name(value: &[u8]) -> Option<String> {
    decode_name(value).filter(|name| is_valid_recovery_name(name))
}

/// Decodes what `encodeURIComponent` writes, up to `MAX_NAME_HEADER_BYTES`.
fn decode_name(value: &[u8]) -> Option<String> {
    if value.len() > MAX_NAME_HEADER_BYTES {
        return None;
    }
    let mut decoded = Vec::with_capacity(value.len());
    let mut rest = value.iter().copied();
    while let Some(byte) = rest.next() {
        match byte {
            b'%' => {
                let mut digit = || char::from(rest.next()?).to_digit(16);
                decoded.push(u8::try_from(digit()? * 16 + digit()?).ok()?);
            }
            b'-' | b'_' | b'.' | b'!' | b'~' | b'*' | b'\'' | b'(' | b')' => decoded.push(byte),
            _ if byte.is_ascii_alphanumeric() => decoded.push(byte),
            _ => return None,
        }
    }
    String::from_utf8(decoded).ok()
}

/// 1 to 255 UTF-16 units with no control or bidi control character.
pub(crate) fn is_valid_recovery_name(name: &str) -> bool {
    (1..=MAX_NAME_UNITS).contains(&name.encode_utf16().count())
        && !name.chars().any(|c| c.is_control() || is_bidi_control(c))
}

/// The characters that reorder how text is shown, which can disguise a name.
pub(crate) fn is_bidi_control(c: char) -> bool {
    matches!(
        c,
        '\u{61c}' | '\u{200e}' | '\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}'
    )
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

    const BIDI: [char; 12] = [
        '\u{61c}', '\u{200e}', '\u{200f}', '\u{202a}', '\u{202b}', '\u{202c}', '\u{202d}',
        '\u{202e}', '\u{2066}', '\u{2067}', '\u{2068}', '\u{2069}',
    ];

    /// What `encodeURIComponent` would send, escaping every byte.
    fn encode(name: &str) -> Vec<u8> {
        name.bytes()
            .flat_map(|b| format!("%{b:02X}").into_bytes())
            .collect()
    }

    fn recovery(
        saved_at: Option<&[u8]>,
        name: Option<&[u8]>,
    ) -> Result<(u64, Option<String>), FsError> {
        parse_recovery_write_request(saved_at, name, WriteBody::Raw(b"bytes"))
            .map(|request| (request.saved_at, request.name))
    }

    fn assert_malformed(result: Result<(u64, Option<String>), FsError>, what: &str) {
        let error = result.expect_err(what);
        assert_eq!(error.code, FsErrorCode::Io, "{what}");
        assert_eq!(
            error.detail.as_deref(),
            Some("malformed recovery header"),
            "{what}"
        );
    }

    #[test]
    fn saved_at_table() {
        let good: &[(&[u8], u64)] = &[
            (b"0", 0),
            (b"007", 7),
            (b"1766400000000", 1_766_400_000_000),
            (b"8640000000000000", 8_640_000_000_000_000),
        ];
        for &(header, expected) in good {
            assert_eq!(recovery(Some(header), None), Ok((expected, None)));
        }
        let bad: &[&[u8]] = &[
            b"",
            b"-1",
            b"+1",
            b" 1",
            b"1 ",
            b"1.5",
            b"1e3",
            b"now",
            b"8640000000000001",
            b"00000000000000001", // 17 digits
        ];
        for &header in bad {
            assert_malformed(recovery(Some(header), None), &format!("{header:?}"));
        }
        assert_malformed(recovery(None, None), "missing");
    }

    #[test]
    fn name_header_table() {
        let name = |header: &[u8]| recovery(Some(b"1"), Some(header));
        let ok = |expected: &str| Ok((1, Some(expected.to_owned())));
        assert_eq!(name(b"Landing.bp"), ok("Landing.bp"));
        assert_eq!(name(b"a%20b%c3%A9!~*'()-_.bp"), ok("a b\u{e9}!~*'()-_.bp"));
        assert_eq!(name(&encode(&"a".repeat(255))), ok(&"a".repeat(255)));
        // 127 astral characters are 254 UTF-16 units; one more unit reaches 255.
        let astral = format!("{}a", "\u{1f600}".repeat(127));
        assert_eq!(name(&encode(&astral)), ok(&astral));

        for bad in [
            &b""[..],
            b"a b",
            b"a/b",
            b"%",
            b"%2",
            b"%zz",
            b"%+1",
            b"%ff",       // invalid UTF-8
            b"%ED%A0%80", // a surrogate
            &[0xc3, 0xa9],
        ] {
            assert_malformed(name(bad), &format!("{bad:?}"));
        }
        for c in ['\0', '\n', '\u{1f}', '\u{7f}', '\u{85}', '\u{9f}']
            .into_iter()
            .chain(BIDI)
        {
            assert_malformed(name(&encode(&format!("a{c}.bp"))), &format!("{c:?}"));
        }
        assert_malformed(name(&encode(&"a".repeat(256))), "256 units");
        assert_malformed(name(&encode(&"\u{1f600}".repeat(128))), "256 astral units");
    }

    /// Tested on the decoder: every name this long is also over 255 units, so the request as a
    /// whole would be refused with or without the limit.
    #[test]
    fn a_name_header_is_at_most_3060_bytes() {
        assert_eq!(decode_name(&[b'a'; 3060]), Some("a".repeat(3060)));
        assert_eq!(decode_name(&[b'a'; 3061]), None);
    }

    #[test]
    fn a_recovery_body_must_be_raw() {
        let error = parse_recovery_write_request(Some(b"1"), None, WriteBody::NotRaw).unwrap_err();

        assert_eq!(error.code, FsErrorCode::Io);
        assert_eq!(error.detail.as_deref(), Some(RAW_IPC_UNAVAILABLE));
    }
}
