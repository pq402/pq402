//! Verifies one PQ402 transaction offline: a Solana TransactionV2 (`0x82`) with two ML-DSA-44 signers.
//!
//! Run it from the repository:
//!
//! ```sh
//! cargo run --example verify_txv2               # the bundled Edgenet settlement
//! cargo run --example verify_txv2 -- <hex or base64>
//! cargo run --example verify_txv2 -- - < payment.txt
//! ```

use std::fmt::Write as _;
use std::io::{Read, Write as _};
use std::process::ExitCode;
use std::time::{Duration, Instant};

use pq402_wire::{Error, MAX_TRANSACTION_BYTES, Transaction};

/// A payment settled through pq402.com on Solana Edgenet on 25 December 2026, at 08:22 UTC in slot 769025.
/// These are the bytes that `getTransaction` returned from <https://edgenet.solana.com>. Edgenet is
/// temporary, so they are kept here.
const BUNDLED: &[u8] = include_bytes!("edgenet_settlement.bin");
const BUNDLED_ID: &str = "c665b43b0729f5755fa06d8672084c9c8de635b7b4837ead3a275d0ce758d5b6";

const USAGE: &str = "\
Usage: cargo run --example verify_txv2 [-- <transaction>]

<transaction> is a signed TransactionV2 in hex or base64, or - to read it from stdin.
Without it, the example verifies a bundled Edgenet settlement.";

/// The most text to read: hex, with room for line breaks.
const MAX_TEXT_BYTES: usize = 4 * MAX_TRANSACTION_BYTES;

fn main() -> ExitCode {
    let args: Vec<_> = std::env::args_os().skip(1).collect();
    let args: Vec<_> = args.iter().map(|arg| arg.to_str()).collect();
    let (source, wire) = match args[..] {
        [] => ("bundled Edgenet settlement", Ok(BUNDLED.to_vec())),
        [Some("-h" | "--help")] => {
            print(USAGE);
            return ExitCode::SUCCESS;
        }
        [Some("-")] => ("stdin", read_stdin().and_then(|text| decode(&text))),
        [Some(text)] if !text.starts_with('-') => ("argument", decode(text)),
        _ => {
            eprintln!("{USAGE}");
            return ExitCode::from(2);
        }
    };
    let checked = wire.and_then(|wire| check(source, &wire).map_err(|error| error.to_string()));
    match checked {
        Ok((report, Ok(()))) => {
            print(&report);
            ExitCode::SUCCESS
        }
        Ok((report, Err(error))) => {
            print(&report);
            eprintln!("Not verified: {error}");
            ExitCode::FAILURE
        }
        Err(error) => {
            eprintln!("Error: {error}");
            ExitCode::from(2)
        }
    }
}

/// Unlike `println!`, this doesn't panic when the reader has gone away.
fn print(text: &str) {
    let _ = writeln!(std::io::stdout(), "{text}");
}

/// The report, and whether the transaction verified. Fails if the bytes can't be parsed.
fn check(source: &str, wire: &[u8]) -> Result<(String, Result<(), Error>), Error> {
    let tx = Transaction::parse(wire)?;
    // This parses again, which takes microseconds. The rest is the two addresses and signatures.
    let start = Instant::now();
    let result = pq402_wire::verify(wire).map(|_| ());
    let time = start.elapsed();
    Ok((report(source, wire, &tx, result, time), result))
}

fn report(
    source: &str,
    wire: &[u8],
    tx: &Transaction,
    result: Result<(), Error>,
    time: Duration,
) -> String {
    let id = hex(&tx.id());
    let mut out = String::new();
    let mut row = |label: &str, value: String| {
        let _ = writeln!(out, "{label:<15} {value}");
    };

    row("Source", source.into());
    row("Version", format!("{:#04x}", wire[0]));
    row(
        "Size",
        format!(
            "{} of {} bytes",
            commas(wire.len() as u64),
            commas(MAX_TRANSACTION_BYTES as u64)
        ),
    );
    row(
        "  Message",
        format!(
            "{} bytes: header, blockhash, {} addresses, limits and instructions",
            commas(tx.message().len() as u64),
            tx.addresses().len()
        ),
    );
    if let Some(typed) = tx.signatures().first() {
        let (key, signature) = (typed.public_key.len(), typed.signature.len());
        let total = wire.len() - tx.message().len();
        let count = tx.signatures().len();
        row(
            "  Signatures",
            format!(
                "{count} x {} = {} bytes: scheme, bump, {}-byte key, {}-byte signature",
                commas((total / count) as u64),
                commas(total as u64),
                commas(key as u64),
                commas(signature as u64)
            ),
        );
    }

    // The bytes give the order of the signers. Who they are is known only for the bundled settlement.
    let roles = if id == BUNDLED_ID {
        ["facilitator, fee payer", "payer"]
    } else {
        ["fee payer", "second signer"]
    };
    for (i, (address, _)) in tx.addresses().iter().zip(tx.signatures()).enumerate() {
        let role = roles.get(i).copied().unwrap_or("signer");
        row(
            &format!("Signer {i}"),
            format!("{} ({role})", bs58::encode(address).into_string()),
        );
        row("  ML-DSA-44", state(result, i).into());
    }

    row(
        "Transfer",
        match tx.transfer() {
            Some(transfer) => {
                let to = if transfer.to == &tx.addresses()[0] {
                    "the fee payer".into()
                } else {
                    bs58::encode(transfer.to).into_string()
                };
                format!("{} lamports to {to}", commas(transfer.lamports))
            }
            None => "not a plain two-signer transfer".into(),
        },
    );
    row("Transaction ID", format!("{id} (BLAKE3)"));
    let build = if cfg!(debug_assertions) {
        "debug build"
    } else {
        "release build"
    };
    row(
        "Time",
        format!("{:.2} ms to verify ({build})", time.as_secs_f64() * 1000.0),
    );
    out.push_str(
        "\nThis checks the bytes and signatures only, not whether the payment landed. Edgenet SOL has no value.",
    );
    out
}

/// What the result says about one signature. The crate checks every address, then the signatures in
/// order, and stops at the first failure.
fn state(result: Result<(), Error>, i: usize) -> &'static str {
    match result {
        Ok(()) => "valid",
        Err(Error::InvalidSignature(bad)) if i < bad => "valid",
        Err(Error::InvalidSignature(bad)) if i == bad => "INVALID",
        Err(Error::AddressMismatch(bad)) if i == bad => "ADDRESS MISMATCH",
        Err(_) => "not checked",
    }
}

fn read_stdin() -> Result<String, String> {
    let mut text = String::new();
    std::io::stdin()
        .take(MAX_TEXT_BYTES as u64 + 1)
        .read_to_string(&mut text)
        .map_err(|error| format!("can't read stdin: {error}"))?;
    Ok(text)
}

/// Decodes hex or base64, ignoring whitespace. Base64 of a TransactionV2 starts with `g`, so text
/// that starts with `82` can only be hex.
fn decode(text: &str) -> Result<Vec<u8>, String> {
    let max = commas(MAX_TRANSACTION_BYTES as u64);
    if text.len() > MAX_TEXT_BYTES {
        return Err(format!(
            "the input is too long, the limit is {max} decoded bytes"
        ));
    }
    let text: String = text.split_whitespace().collect();
    if text.is_empty() {
        return Err("the input is empty".into());
    }
    let prefixed = text.strip_prefix("0x").or(text.strip_prefix("0X"));
    let digits = prefixed.unwrap_or(&text);
    let is_hex = digits.bytes().all(|c| c.is_ascii_hexdigit());
    let wire = if prefixed.is_some() || (is_hex && digits.starts_with("82")) {
        decode_hex(digits)?
    } else {
        decode_base64(&text)?
    };
    if wire.len() > MAX_TRANSACTION_BYTES {
        return Err(format!(
            "the input is {} bytes, the limit is {max}",
            commas(wire.len() as u64)
        ));
    }
    Ok(wire)
}

fn decode_hex(text: &str) -> Result<Vec<u8>, String> {
    let digits: Option<Vec<u8>> = text
        .chars()
        .map(|c| c.to_digit(16).map(|d| d as u8))
        .collect();
    let digits = digits.ok_or("the input isn't valid hex")?;
    if digits.len() % 2 != 0 {
        return Err("the hex has an odd number of digits".into());
    }
    Ok(digits.chunks(2).map(|d| d[0] << 4 | d[1]).collect())
}

/// Accepts the standard and URL-safe alphabets, with or without padding.
fn decode_base64(text: &str) -> Result<Vec<u8>, String> {
    let invalid = "the input isn't hex or base64";
    let body = text.trim_end_matches('=');
    let padding = text.len() - body.len();
    if body.len() % 4 == 1 || padding > 2 || (padding > 0 && text.len() % 4 != 0) {
        return Err(invalid.into());
    }
    let mut out = Vec::with_capacity(body.len() * 3 / 4);
    let (mut bits, mut count) = (0u32, 0);
    for c in body.bytes() {
        let value = match c {
            b'A'..=b'Z' => c - b'A',
            b'a'..=b'z' => c - b'a' + 26,
            b'0'..=b'9' => c - b'0' + 52,
            b'+' | b'-' => 62,
            b'/' | b'_' => 63,
            _ => return Err(invalid.into()),
        };
        bits = bits << 6 | u32::from(value);
        count += 6;
        if count >= 8 {
            count -= 8;
            out.push((bits >> count) as u8);
        }
    }
    Ok(out)
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

fn commas(n: u64) -> String {
    let digits = n.to_string();
    let mut out = String::new();
    for (i, digit) in digits.chars().enumerate() {
        if i > 0 && (digits.len() - i).is_multiple_of(3) {
            out.push(',');
        }
        out.push(digit);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bundled_settlement_verifies() {
        let tx = pq402_wire::verify(BUNDLED).unwrap();
        assert_eq!(hex(&tx.id()), BUNDLED_ID);
        assert_eq!(BUNDLED.len(), 7632);
        assert_eq!(tx.message().len(), 164);
        assert_eq!(tx.transfer().unwrap().lamports, 1000);
    }

    #[test]
    fn reports_which_signature_is_invalid() {
        let mut wire = BUNDLED.to_vec();
        *wire.last_mut().unwrap() ^= 1;
        let (report, result) = check("test", &wire).unwrap();
        assert_eq!(result, Err(Error::InvalidSignature(1)));
        assert_eq!((state(result, 0), state(result, 1)), ("valid", "INVALID"));
        assert!(report.contains("INVALID"));
    }

    #[test]
    fn decodes_hex_and_base64() {
        for text in [
            "8200ff",
            "0x8200FF",
            " 82 00\nff ",
            "ggD/",
            "ggD_",
            "gg\nD/",
        ] {
            assert_eq!(decode(text).unwrap(), [0x82, 0, 0xff], "{text}");
        }
        for text in ["ggA=", "ggA"] {
            assert_eq!(decode(text).unwrap(), [0x82, 0], "{text}");
        }
        assert_eq!(decode(&hex(BUNDLED)).unwrap(), BUNDLED);
    }

    #[test]
    fn refuses_bad_input() {
        for text in [
            "", " ", "820", "0xzz", "g", "gg=", "ggD/=", "ggD/====", "hello!", "é",
        ] {
            assert!(decode(text).is_err(), "{text}");
        }
        assert!(decode(&"82".repeat(MAX_TRANSACTION_BYTES)).is_ok());
        assert!(decode(&"82".repeat(MAX_TRANSACTION_BYTES + 1)).is_err());
        assert!(decode(&"g".repeat(MAX_TEXT_BYTES + 1)).is_err());
    }

    #[test]
    fn groups_digits() {
        assert_eq!(
            [0, 999, 1000, 1234567].map(commas),
            ["0", "999", "1,000", "1,234,567"]
        );
    }
}
