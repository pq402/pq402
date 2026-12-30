//! Runs the vectors in `spec/vectors`, which the TypeScript SDK also runs.

use std::collections::BTreeMap;

use ml_dsa::{ExpandedSigningKey, MlDsa44, MlDsa65};
use pq402_wire::{Transaction, receipt_hash, verify_receipt};
use serde::Deserialize;
use serde::de::DeserializeOwned;
use sha2::{Digest, Sha256};

/// Structs that describe a vector file use `deny_unknown_fields`, so a field that
/// the tests don't check is an error.
fn load<T: DeserializeOwned>(file: &str) -> T {
    let path = format!("{}/../../spec/vectors/{file}", env!("CARGO_MANIFEST_DIR"));
    let json = std::fs::read_to_string(&path).expect("read the vector file");
    serde_json::from_str(&json).expect("a known format")
}

fn unhex<const N: usize>(text: &str) -> [u8; N] {
    hex::decode(text).unwrap().try_into().unwrap()
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct TransactionFile {
    format: u32,
    valid: Vec<Valid>,
    invalid: Vec<Invalid>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Valid {
    name: String,
    fee_payer_seed: String,
    payer_seed: String,
    fee_payer: Signer,
    payer: Signer,
    pay_to_hex: String,
    lamports: String,
    recent_blockhash_hex: String,
    message_hex: String,
    wire_hex: String,
    wire_bytes: usize,
    transaction_id: String,
    index_key: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Signer {
    address: String,
    address_hex: String,
    bump: u8,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Invalid {
    name: String,
    from: Option<String>,
    #[serde(default)]
    patch: Vec<Patch>,
    truncate_to: Option<usize>,
    append: Option<Append>,
    wire_hex: Option<String>,
    error: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Patch {
    offset: usize,
    hex: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Append {
    hex: String,
    repeat: usize,
}

impl Invalid {
    fn wire(&self, valid: &[Valid]) -> Vec<u8> {
        if let Some(wire) = &self.wire_hex {
            return hex::decode(wire).unwrap();
        }
        let from = self.from.as_ref().expect("`from` or `wireHex`");
        let base = valid
            .iter()
            .find(|v| v.name == *from)
            .expect("a known `from`");
        let mut wire = hex::decode(&base.wire_hex).unwrap();
        for patch in &self.patch {
            let bytes = hex::decode(&patch.hex).unwrap();
            wire[patch.offset..][..bytes.len()].copy_from_slice(&bytes);
        }
        if let Some(len) = self.truncate_to {
            assert!(
                len <= wire.len(),
                "{}: truncateTo is past the end",
                self.name
            );
            wire.truncate(len);
        }
        if let Some(append) = &self.append {
            wire.extend(hex::decode(&append.hex).unwrap().repeat(append.repeat));
        }
        wire
    }
}

#[test]
fn valid_transactions() {
    let file: TransactionFile = load("transaction-v2.json");
    assert_eq!(file.format, 1);
    assert!(!file.valid.is_empty());

    for v in &file.valid {
        let name = &v.name;
        let wire = hex::decode(&v.wire_hex).unwrap();
        let tx = pq402_wire::verify(&wire).unwrap_or_else(|e| panic!("{name}: {e}"));

        assert_eq!(wire.len(), v.wire_bytes, "{name}");
        assert_eq!(hex::encode(tx.message()), v.message_hex, "{name}");
        assert_eq!(
            hex::encode(tx.recent_blockhash()),
            v.recent_blockhash_hex,
            "{name}"
        );
        assert_eq!(hex::encode(tx.id()), v.transaction_id, "{name}");
        assert_eq!(tx.index_key(), v.index_key, "{name}");

        let transfer = tx.transfer().expect("a transfer");
        assert_eq!(hex::encode(transfer.from), v.payer.address_hex, "{name}");
        assert_eq!(hex::encode(transfer.to), v.pay_to_hex, "{name}");
        assert_eq!(transfer.lamports.to_string(), v.lamports, "{name}");

        let signers = [(&v.fee_payer, &v.fee_payer_seed), (&v.payer, &v.payer_seed)];
        for (i, (signer, seed)) in signers.into_iter().enumerate() {
            let address = &tx.addresses()[i];
            let typed = &tx.signatures()[i];
            assert_eq!(hex::encode(address), signer.address_hex, "{name}");
            assert_eq!(
                bs58::encode(address).into_string(),
                signer.address,
                "{name}"
            );
            assert_eq!(typed.bump, signer.bump, "{name}");

            // The bump is the largest that gives an address off the curve.
            let derived = (0..=255)
                .rev()
                .find_map(|bump| Some((bump, pq402_wire::derive_address(typed.public_key, bump)?)));
            assert_eq!(derived, Some((signer.bump, *address)), "{name}");

            // The key and the signature follow from the seed.
            let xi = Sha256::new()
                .chain_update(b"solana-ml-dsa-44-key-derive-v1")
                .chain_update(unhex::<32>(seed))
                .finalize();
            let key = ExpandedSigningKey::<MlDsa44>::from_seed(&xi);
            let signature = key.sign_deterministic(tx.message(), address).unwrap();
            assert_eq!(
                key.verifying_key().encode()[..],
                typed.public_key[..],
                "{name}"
            );
            assert_eq!(signature.encode()[..], typed.signature[..], "{name}");
        }
    }
}

#[test]
fn invalid_transactions() {
    let file: TransactionFile = load("transaction-v2.json");
    assert!(!file.invalid.is_empty());

    for case in &file.invalid {
        let wire = case.wire(&file.valid);
        let error = pq402_wire::verify(&wire).expect_err(&case.name);
        assert_eq!(error.code(), case.error, "{}: {error}", case.name);
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct IdFile {
    format: u32,
    prefix_hex: String,
    valid: Vec<IdCase>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct IdCase {
    name: String,
    message_hex: String,
    transaction_id: String,
    index_key: String,
    wire_hex: Vec<String>,
}

#[test]
fn transaction_ids() {
    let file: IdFile = load("transaction-id.json");
    assert_eq!(file.format, 1);
    assert_eq!(file.prefix_hex, hex::encode("solana-tx-message-v1"));
    assert!(!file.valid.is_empty());

    for case in &file.valid {
        let name = &case.name;
        assert!(!case.wire_hex.is_empty(), "{name}");
        for wire in &case.wire_hex {
            let wire = hex::decode(wire).unwrap();
            let tx = Transaction::parse(&wire).unwrap_or_else(|e| panic!("{name}: {e}"));
            tx.verify_signers()
                .unwrap_or_else(|e| panic!("{name}: {e}"));
            assert_eq!(hex::encode(tx.message()), case.message_hex, "{name}");
            assert_eq!(hex::encode(tx.id()), case.transaction_id, "{name}");
            assert_eq!(tx.index_key(), case.index_key, "{name}");
        }
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct ReceiptFile {
    format: u32,
    key_seed_hex: String,
    domain_hex: String,
    context_hex: String,
    valid: Vec<ReceiptCase>,
    invalid: Vec<InvalidReceipt>,
    requirements: Vec<Requirement>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct ReceiptCase {
    name: String,
    fields: BTreeMap<String, String>,
    canonical_json: String,
    signed_bytes_hex: String,
    signature_hex: String,
    public_key_hex: String,
    hash: String,
}

/// Holds only what differs from the `valid` entry named in `from`.
#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct InvalidReceipt {
    name: String,
    from: String,
    fields: Option<BTreeMap<String, String>>,
    signed_bytes_hex: Option<String>,
    signature_hex: Option<String>,
    public_key_hex: Option<String>,
    pinned_public_key_hex: Option<String>,
    hash: Option<String>,
    reason: String,
}

/// What someone who takes a receipt asks of it. The crate checks signatures and
/// leaves this to its user, so here only the receipt itself is checked.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Requirement {
    name: String,
    from: String,
    #[serde(rename = "options")]
    _options: serde_json::Value,
    #[serde(rename = "reason")]
    _reason: Option<String>,
}

/// These fields are all strings, so sorted keys and serde_json's escaping give the
/// canonical JSON.
fn signed_bytes(domain_hex: &str, fields: &BTreeMap<String, String>) -> String {
    let json = serde_json::to_string(fields).unwrap();
    format!("{domain_hex}{}", hex::encode(json))
}

#[test]
fn receipts() {
    let file: ReceiptFile = load("receipt.json");
    assert_eq!(file.format, 1);
    assert_eq!(file.domain_hex, hex::encode("pq402-delivery-receipt-v1\0"));
    assert_eq!(file.context_hex, hex::encode("pq402-archival-receipt"));
    assert!(!file.valid.is_empty() && !file.invalid.is_empty());
    let bytes = |text: &str| hex::decode(text).unwrap();

    let key = ExpandedSigningKey::<MlDsa65>::from_seed(&unhex(&file.key_seed_hex).into());
    for v in &file.valid {
        let name = &v.name;
        let signed = bytes(&v.signed_bytes_hex);
        assert_eq!(
            serde_json::to_string(&v.fields).unwrap(),
            v.canonical_json,
            "{name}"
        );
        assert_eq!(
            signed_bytes(&file.domain_hex, &v.fields),
            v.signed_bytes_hex,
            "{name}"
        );
        let (public_key, signature) = (bytes(&v.public_key_hex), bytes(&v.signature_hex));
        assert!(
            verify_receipt(&signed, &unhex(&v.hash), &public_key, &signature),
            "{name}"
        );
        assert_eq!(key.verifying_key().encode()[..], public_key, "{name}");
        let own = key
            .sign_deterministic(&signed, &bytes(&file.context_hex))
            .unwrap();
        assert_eq!(own.encode()[..], signature, "{name}");
    }

    for case in &file.invalid {
        let name = &case.name;
        let base = file.valid.iter().find(|v| v.name == case.from).expect(name);
        let signed_hex = case
            .signed_bytes_hex
            .as_ref()
            .unwrap_or(&base.signed_bytes_hex);
        if let Some(fields) = &case.fields {
            assert_eq!(
                signed_bytes(&file.domain_hex, fields),
                *signed_hex,
                "{name}"
            );
        }
        let signed = bytes(signed_hex);
        let signature = bytes(case.signature_hex.as_ref().unwrap_or(&base.signature_hex));
        let own_key = case.public_key_hex.as_ref().unwrap_or(&base.public_key_hex);
        let pinned = bytes(case.pinned_public_key_hex.as_ref().unwrap_or(own_key));
        let hash = unhex(case.hash.as_ref().unwrap_or(&base.hash));

        assert!(
            !verify_receipt(&signed, &hash, &pinned, &signature),
            "{name}"
        );
        // With the right hash and the receipt's own key, only a bad signature fails.
        let signature_ok =
            verify_receipt(&signed, &receipt_hash(&signed), &bytes(own_key), &signature);
        let hash_ok = receipt_hash(&signed) == hash;
        match case.reason.as_str() {
            "invalid_receipt_signature" => assert!(!signature_ok, "{name}"),
            "facilitator_key_mismatch" => assert!(signature_ok && hash_ok, "{name}"),
            "receipt_hash_mismatch" => assert!(signature_ok && !hash_ok, "{name}"),
            other => panic!("{name}: unknown reason {other}"),
        }
    }

    assert!(!file.requirements.is_empty());
    for Requirement { name, from, .. } in &file.requirements {
        let v = file.valid.iter().find(|v| v.name == *from).expect(name);
        assert!(
            verify_receipt(
                &bytes(&v.signed_bytes_hex),
                &unhex(&v.hash),
                &bytes(&v.public_key_hex),
                &bytes(&v.signature_hex)
            ),
            "{name}"
        );
    }
}
