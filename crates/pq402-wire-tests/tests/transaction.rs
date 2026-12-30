//! Cases built here because the shared vectors can't express them, and properties
//! that hold for every input.

use ml_dsa::{ExpandedSigningKey, MlDsa44, MlDsa65};
use pq402_wire::{Error, MAX_TRANSACTION_BYTES, PublicKey, Transaction, verify};
use proptest::prelude::*;
use sha2::{Digest, Sha256};

type Key = ExpandedSigningKey<MlDsa44>;
type Change = fn(&mut Vec<u8>);

const FACILITATOR: usize = 42;
const PAYER: usize = 74;
const SYSTEM_PROGRAM: usize = 106;
const CONFIG_MASK: usize = 4;
const CONFIG_VALUES: usize = 138;
const PROGRAM_INDEX: usize = 146;
const DATA_LEN: usize = 148;
const FROM_INDEX: usize = 150;
const INSTRUCTION_KIND: usize = 152;
const TYPED_SIGNATURE_BYTES: usize = 3734;

fn key(seed: u8) -> Key {
    Key::from_seed(&Sha256::digest([seed; 32]))
}

fn public_key(key: &Key) -> PublicKey {
    key.verifying_key().encode().into()
}

fn canonical_bump(key: &Key) -> u8 {
    let public_key = public_key(key);
    (0..=255)
        .rev()
        .find(|&bump| pq402_wire::derive_address(&public_key, bump).is_some())
        .unwrap()
}

/// The derivation in the document, without the curve check.
fn address(public_key: &PublicKey, bump: u8) -> [u8; 32] {
    Sha256::new()
        .chain_update(b"typed-signer\x01")
        .chain_update(Sha256::digest(public_key))
        .chain_update([bump])
        .chain_update([0; 32])
        .chain_update(b"ProgramDerivedAddress")
        .finalize()
        .into()
}

/// The 164-byte message from docs/WIRE-FORMAT.md, for 1,000 lamports.
fn message(facilitator: &[u8; 32], payer: &[u8; 32]) -> Vec<u8> {
    let mut message = hex::decode("820200010c000000").unwrap();
    message.extend([5; 32]);
    message.extend([1, 3]);
    message.extend(facilitator);
    message.extend(payer);
    message.extend([0; 32]);
    message.extend(hex::decode("400d03000000040002020c00010002000000e803000000000000").unwrap());
    message
}

/// Appends a signature from each key, with the address for that bump as context.
fn sign<const N: usize>(mut message: Vec<u8>, signers: [(&Key, u8); N]) -> Vec<u8> {
    let signatures = signers.map(|(key, bump)| {
        let context = address(&public_key(key), bump);
        let signature = key.sign_deterministic(&message, &context).unwrap().encode();
        [&[1, bump], &public_key(key)[..], &signature[..]].concat()
    });
    message.extend(signatures.concat());
    message
}

fn signed_with_bumps(bumps: [u8; 2]) -> Vec<u8> {
    let (facilitator, payer) = (key(1), key(2));
    let message = message(
        &address(&public_key(&facilitator), bumps[0]),
        &address(&public_key(&payer), bumps[1]),
    );
    sign(message, [(&facilitator, bumps[0]), (&payer, bumps[1])])
}

/// A payment whose message is changed before it is signed, so its signatures are good.
fn signed_after(change: impl FnOnce(&mut Vec<u8>)) -> Vec<u8> {
    let (facilitator, payer) = (key(1), key(2));
    let bumps = [canonical_bump(&facilitator), canonical_bump(&payer)];
    let mut message = message(
        &address(&public_key(&facilitator), bumps[0]),
        &address(&public_key(&payer), bumps[1]),
    );
    change(&mut message);
    sign(message, [(&facilitator, bumps[0]), (&payer, bumps[1])])
}

fn payment() -> Vec<u8> {
    signed_after(|_| {})
}

fn code(wire: &[u8]) -> &'static str {
    verify(wire).expect_err("a refusal").code()
}

fn set_heap(message: &mut [u8], bytes: u32) {
    message[CONFIG_MASK] = 0x14;
    message[CONFIG_VALUES + 4..][..4].copy_from_slice(&bytes.to_le_bytes());
}

#[test]
fn malformed_messages_are_refused_even_when_signed() {
    verify(&payment()).unwrap();
    // The detail shows that the intended rule refused it, and not a later one.
    let cases: [(&str, Change); 16] = [
        ("bytes after the last signature", |m| m[1] = 1),
        ("cut short", |m| (m[1], m[3]) = (3, 0)),
        ("too many signers", |m| m[1] = 13),
        ("the fee payer is read-only", |m| m[2] = 2),
        ("too few addresses for the header", |m| m[3] = 2),
        ("too many instructions", |m| m[40] = 65),
        ("too many addresses", |m| m[41] = 65),
        ("an address appears twice", |m| {
            m.copy_within(PAYER..PAYER + 32, SYSTEM_PROGRAM)
        }),
        ("unknown config bit", |m| m[CONFIG_MASK] = 0x24),
        ("half a priority fee", |m| m[CONFIG_MASK] = 0x09),
        ("bad heap size", |m| set_heap(m, 31 * 1024)),
        ("bad heap size", |m| set_heap(m, 257 * 1024)),
        ("bad heap size", |m| set_heap(m, 32 * 1024 + 1)),
        ("an account index is out of range", |m| m[PROGRAM_INDEX] = 3),
        ("the fee payer can't be a program", |m| m[PROGRAM_INDEX] = 0),
        ("an account index is out of range", |m| {
            m[FROM_INDEX + 1] = 3
        }),
    ];
    for (detail, change) in cases {
        let error = verify(&signed_after(change)).expect_err(detail);
        assert_eq!(error, Error::Malformed(detail));
    }
}

/// A real transaction from Edgenet. It has one signer and four instructions.
#[test]
fn a_transaction_that_is_not_a_payment() {
    let path = "../../packages/sdk/test/fixtures/edgenet-v2-tx.bin";
    let wire = std::fs::read(path).unwrap();
    let tx = Transaction::parse(&wire).unwrap();
    tx.verify_signers().unwrap();
    assert_eq!(
        hex::encode(tx.id()),
        "941da7845a160243b8036109a0ce925b4ead1c72cda742a789a0fee32b60373c"
    );
    assert_eq!(tx.transfer(), None);
    assert_eq!(
        verify(&wire).unwrap_err(),
        Error::Malformed("a payment has two signers")
    );
}

#[test]
fn the_number_of_signers_is_checked_before_their_scheme() {
    let (first, second) = (key(1), key(2));
    let signer = |key| address(&public_key(key), canonical_bump(key));
    for signers in [1, 2, 3] {
        let mut wire = message(&signer(&first), &signer(&second));
        wire[1] = signers;
        // The system program is the third address, so it is a signer too, or at least not read-only.
        wire[3] = 0;
        for _ in 0..signers {
            wire.extend([0; 65]);
        }
        assert_eq!(
            Transaction::parse(&wire).unwrap_err().code(),
            "ed25519_signer"
        );
        let expected = if signers == 2 {
            "ed25519_signer"
        } else {
            "malformed"
        };
        assert_eq!(code(&wire), expected, "{signers} signers");
    }
}

#[test]
fn a_transfer_from_an_address_that_did_not_sign_is_not_read() {
    let facilitator = key(1);
    let bump = canonical_bump(&facilitator);
    let mut message = message(&address(&public_key(&facilitator), bump), &[9; 32]);
    message[1] = 1;
    let wire = sign(message, [(&facilitator, bump)]);
    let tx = Transaction::parse(&wire).unwrap();
    tx.verify_signers().unwrap();
    assert_eq!(tx.transfer(), None);
}

#[test]
fn every_config_value_is_read() {
    let wire = signed_after(|m| {
        m[CONFIG_MASK] = 0x1f;
        m.splice(CONFIG_VALUES..CONFIG_VALUES, [7; 8]);
        m.splice(
            CONFIG_VALUES + 16..CONFIG_VALUES + 16,
            262_144u32.to_le_bytes(),
        );
    });
    assert_eq!(verify(&wire).unwrap().transfer().unwrap().lamports, 1_000);
}

#[test]
fn only_a_transfer_from_the_payer_is_read_as_one() {
    let cases: [(&str, Change); 5] = [
        ("from the facilitator", |m| m[FROM_INDEX] = 0),
        ("another program", |m| m[SYSTEM_PROGRAM] = 1),
        ("another System instruction", |m| m[INSTRUCTION_KIND] = 3),
        ("extra data", |m| {
            m[DATA_LEN] = 13;
            m.push(0);
        }),
        ("a second instruction", |m| {
            m[40] = 2;
            m.splice(FROM_INDEX..FROM_INDEX, [2, 0, 0, 0]);
        }),
    ];
    for (name, change) in cases {
        let wire = signed_after(change);
        assert_eq!(verify(&wire).expect(name).transfer(), None, "{name}");
    }
}

#[test]
fn an_address_on_the_curve_is_refused() {
    let facilitator = key(1);
    let payer = public_key(&key(2));
    let good = canonical_bump(&facilitator);
    let on_curve = (0..=255)
        .find(|&bump| pq402_wire::derive_address(&payer, bump).is_none())
        .unwrap();
    let wire = signed_with_bumps([good, on_curve]);
    assert_eq!(verify(&wire).unwrap_err(), Error::AddressMismatch(1));
}

/// SIMD-0759: any bump that gives an address off the curve is valid.
#[test]
fn a_smaller_bump_is_accepted() {
    let good = canonical_bump(&key(1));
    let payer = public_key(&key(2));
    let smaller = (0..canonical_bump(&key(2)))
        .rev()
        .find(|&bump| pq402_wire::derive_address(&payer, bump).is_some())
        .unwrap();
    verify(&signed_with_bumps([good, smaller])).unwrap();
}

#[test]
fn rules_are_checked_in_order() {
    let mut wire = payment();
    let payer_slot = wire.len() - TYPED_SIGNATURE_BYTES;

    wire[payer_slot - 1000] ^= 1;
    assert_eq!(verify(&wire).unwrap_err(), Error::InvalidSignature(0));
    wire[payer_slot + 1] ^= 1;
    assert_eq!(verify(&wire).unwrap_err(), Error::AddressMismatch(1));
    wire[FACILITATOR] ^= 1;
    assert_eq!(verify(&wire).unwrap_err(), Error::AddressMismatch(0));

    let mut ed25519 = wire[..payer_slot].to_vec();
    ed25519.extend([0; 65]);
    assert_eq!(verify(&ed25519).unwrap_err(), Error::Ed25519Signer(1));
    ed25519.push(0);
    assert_eq!(code(&ed25519), "malformed");
    ed25519.resize(MAX_TRANSACTION_BYTES, 0);
    assert_eq!(code(&ed25519), "malformed");
    ed25519.push(0);
    assert_eq!(verify(&ed25519).unwrap_err(), Error::TooLarge(8193));
}

#[test]
fn two_ed25519_signers_are_refused() {
    let mut wire = payment();
    wire.truncate(wire.len() - 2 * TYPED_SIGNATURE_BYTES);
    wire.extend([0; 130]);
    assert_eq!(verify(&wire).unwrap_err(), Error::Ed25519Signer(0));
}

#[test]
fn a_change_to_any_byte_is_refused() {
    let mut wire = payment();
    for i in 0..wire.len() {
        let bit = 1 << (i % 8);
        wire[i] ^= bit;
        assert!(verify(&wire).is_err(), "byte {i}");
        wire[i] ^= bit;
    }
    verify(&wire).unwrap();
}

#[test]
fn a_transaction_cut_at_any_point_is_malformed() {
    let wire = payment();
    for len in 0..wire.len() {
        assert_eq!(code(&wire[..len]), "malformed", "{len} bytes");
    }
}

#[test]
fn receipts() {
    let signer = ExpandedSigningKey::<MlDsa65>::from_seed(&[3; 32].into());
    let public_key = signer.verifying_key().encode();
    let other_key = ExpandedSigningKey::<MlDsa65>::from_seed(&[4; 32].into())
        .verifying_key()
        .encode();
    let bytes = b"pq402-delivery-receipt-v1\0{}";
    let hash = pq402_wire::receipt_hash(bytes);
    let sign = |context: &[u8]| signer.sign_deterministic(bytes, context).unwrap().encode();
    let signature = sign(b"pq402-archival-receipt");
    let changed = b"pq402-delivery-receipt-v1\0[]";

    use pq402_wire::verify_receipt;
    assert!(verify_receipt(bytes, &hash, &public_key, &signature));
    assert!(!verify_receipt(bytes, &[0; 32], &public_key, &signature));
    assert!(!verify_receipt(bytes, &hash, &other_key, &signature));
    assert!(!verify_receipt(
        bytes,
        &hash,
        &public_key,
        &sign(b"pq402-mainnet-bridge")
    ));
    let changed_hash = pq402_wire::receipt_hash(changed);
    assert!(!verify_receipt(
        changed,
        &changed_hash,
        &public_key,
        &signature
    ));
}

/// Verification keeps its large tables on the heap. A stack overflow would abort the process.
#[test]
fn verifies_on_a_small_stack() {
    let wire = payment();
    let signer = ExpandedSigningKey::<MlDsa65>::from_seed(&[3; 32].into());
    let public_key = signer.verifying_key().encode();
    let bytes = b"pq402-delivery-receipt-v1\0{}";
    let signature = signer
        .sign_deterministic(bytes, b"pq402-archival-receipt")
        .unwrap()
        .encode();
    std::thread::Builder::new()
        .stack_size(96 * 1024)
        .spawn(move || {
            verify(&wire).unwrap();
            let hash = pq402_wire::receipt_hash(bytes);
            assert!(pq402_wire::verify_receipt(
                bytes,
                &hash,
                &public_key,
                &signature
            ));
        })
        .unwrap()
        .join()
        .unwrap();
}

proptest! {
    #[test]
    fn a_payment_with_random_changes_is_refused(
        changes in prop::collection::vec((any::<prop::sample::Index>(), 1u8..), 1..4),
    ) {
        let original = payment();
        let mut wire = original.clone();
        for (index, mask) in changes {
            wire[index.index(original.len())] ^= mask;
        }
        prop_assume!(wire != original);
        prop_assert!(verify(&wire).is_err());
    }

    #[test]
    fn arbitrary_bytes_never_panic(wire in prop::collection::vec(any::<u8>(), 0..9000)) {
        prop_assert!(verify(&wire).is_err());
    }

    /// Starts like a real message, so the input gets past the first checks.
    #[test]
    fn an_arbitrary_message_never_panics(
        mask in 0u8..32,
        instructions in 0u8..5,
        addresses in 2u8..6,
        rest in prop::collection::vec(prop_oneof![0u8..6, any::<u8>()], 0..8000),
    ) {
        let mut wire = vec![0x82, 2, 0, 0, mask, 0, 0, 0];
        wire.extend([5; 32]);
        wire.extend([instructions, addresses]);
        wire.extend(rest);
        if let Ok(tx) = Transaction::parse(&wire) {
            tx.transfer();
        }
        prop_assert!(verify(&wire).is_err());
    }
}
