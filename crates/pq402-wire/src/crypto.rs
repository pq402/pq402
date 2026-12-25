use curve25519_dalek::edwards::CompressedEdwardsY;
use ml_dsa::{EncodedVerifyingKey, MlDsa44, MlDsa65, MlDsaParams, Signature, VerifyingKey};
use sha2::{Digest, Sha256};

use crate::transaction::{SCHEME_ML_DSA_44, SYSTEM_PROGRAM};
use crate::{Address, PublicKey};

const RECEIPT_CONTEXT: &[u8] = b"pq402-archival-receipt";

/// Derives the address of an ML-DSA-44 key for one bump. Returns `None` if the
/// result is on the Ed25519 curve, where an Ed25519 key could also exist for it.
pub fn derive_address(public_key: &PublicKey, bump: u8) -> Option<Address> {
    let address = Sha256::new()
        .chain_update(b"typed-signer")
        .chain_update([SCHEME_ML_DSA_44])
        .chain_update(Sha256::digest(public_key))
        .chain_update([bump])
        .chain_update(SYSTEM_PROGRAM)
        .chain_update(b"ProgramDerivedAddress")
        .finalize()
        .into();
    // The same test as Solana's: an encoding is on the curve if it decompresses.
    let on_curve = CompressedEdwardsY(address).decompress().is_some();
    (!on_curve).then_some(address)
}

/// The BLAKE3 hash of a receipt's signed bytes, which the receipt carries as `hash`.
pub fn receipt_hash(signed_bytes: &[u8]) -> [u8; 32] {
    blake3::hash(signed_bytes).into()
}

/// Checks the ML-DSA-65 signature and the BLAKE3 hash of a PQ402 receipt.
///
/// Take `public_key` from the facilitator, not from the receipt. Anyone can sign a
/// receipt with their own key. This doesn't read `signed_bytes`: the caller has to
/// build them from the receipt's fields. A key or signature of the wrong length fails.
#[must_use]
pub fn verify_receipt(
    signed_bytes: &[u8],
    hash: &[u8; 32],
    public_key: &[u8],
    signature: &[u8],
) -> bool {
    receipt_hash(signed_bytes) == *hash
        && verify_ml_dsa::<MlDsa65>(public_key, signed_bytes, RECEIPT_CONTEXT, signature)
}

pub(crate) fn verify_ml_dsa_44(
    public_key: &PublicKey,
    message: &[u8],
    context: &[u8],
    signature: &crate::Signature,
) -> bool {
    verify_ml_dsa::<MlDsa44>(public_key, message, context, signature)
}

fn verify_ml_dsa<P: MlDsaParams>(
    public_key: &[u8],
    message: &[u8],
    context: &[u8],
    signature: &[u8],
) -> bool {
    let Ok(key) = EncodedVerifyingKey::<P>::try_from(public_key) else {
        return false;
    };
    let Ok(signature) = Signature::<P>::try_from(signature) else {
        return false;
    };
    VerifyingKey::<P>::decode(&key).verify_with_context(message, context, &signature)
}
