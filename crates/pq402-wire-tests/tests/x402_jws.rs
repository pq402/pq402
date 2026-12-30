//! Checks the signatures in `spec/x402-jws` with the RustCrypto `ml-dsa` crate:
//! ML-DSA-65 offers and receipts as JWS, a format of x402 and not PQ402's own.
//! The key, header and application rules are left to the TypeScript test.

use ml_dsa::{EncodedVerifyingKey, MlDsa65, Signature, VerifyingKey};
use serde_json::Value;

fn base64url(text: &str) -> Vec<u8> {
    const ALPHABET: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    let (mut bytes, mut buffer, mut bits) = (Vec::new(), 0_u32, 0);
    for character in text.bytes() {
        let value = ALPHABET.iter().position(|&c| c == character).unwrap();
        buffer = (buffer << 6) | u32::try_from(value).unwrap();
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            bytes.push((buffer >> bits) as u8);
            buffer &= (1 << bits) - 1;
        }
    }
    assert_eq!(buffer, 0, "unused bits must be zero");
    bytes
}

fn verifies(jws: &str, public_key: &str) -> bool {
    let (signed, signature) = jws.rsplit_once('.').unwrap();
    let key = EncodedVerifyingKey::<MlDsa65>::try_from(&base64url(public_key)[..]).unwrap();
    Signature::<MlDsa65>::try_from(&base64url(signature)[..]).is_ok_and(|signature| {
        VerifyingKey::decode(&key).verify_with_context(signed.as_bytes(), b"", &signature)
    })
}

#[test]
fn signatures() {
    let directory = concat!(env!("CARGO_MANIFEST_DIR"), "/../../spec/x402-jws");
    let read = |name: &str| -> Value {
        let json = std::fs::read_to_string(format!("{directory}/{name}.json")).unwrap();
        serde_json::from_str(&json).unwrap()
    };
    let index = read("index");
    let names = index["vectors"].as_array().unwrap();
    assert_eq!(names.len(), 29);

    let mut valid = 0;
    for name in names {
        let name = name.as_str().unwrap();
        let v = read(name);
        let artifact = v["artifact"].as_str().unwrap();
        let jws = v[artifact]["signature"].as_str().unwrap();
        let header: Value =
            serde_json::from_slice(&base64url(jws.split('.').next().unwrap())).unwrap();
        let key = match v["expected"]["signatureKey"].as_str().unwrap() {
            "jwk" => &header["jwk"],
            "kid" => &v["resolvedKeys"][header["kid"].as_str().unwrap()],
            other => panic!("{name}: unknown key {other}"),
        };
        let ok = verifies(jws, key["pub"].as_str().unwrap());
        assert_eq!(Value::Bool(ok), v["expected"]["signatureValid"], "{name}");
        valid += usize::from(ok);
    }
    // Only the signature cases fail here. Everything else is a matter of the rules.
    assert_eq!(valid, 20);
}
