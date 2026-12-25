use std::fmt;

/// Why a transaction was refused. Rules are checked in the order listed here, and
/// the first one broken is returned.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Error {
    /// Longer than [`MAX_TRANSACTION_BYTES`](crate::MAX_TRANSACTION_BYTES). Holds the length.
    TooLarge(usize),
    /// Not a TransactionV2 with two signers, or has bytes left over. Holds the detail.
    Malformed(&'static str),
    /// The signer at this index uses Ed25519.
    Ed25519Signer(usize),
    /// The address of the signer at this index isn't derived from its key and bump,
    /// or is on the Ed25519 curve.
    AddressMismatch(usize),
    /// The ML-DSA-44 signature of the signer at this index doesn't verify.
    InvalidSignature(usize),
}

impl Error {
    /// The name of the rule, as used in the shared test vectors.
    pub fn code(&self) -> &'static str {
        match self {
            Self::TooLarge(_) => "too_large",
            Self::Malformed(_) => "malformed",
            Self::Ed25519Signer(_) => "ed25519_signer",
            Self::AddressMismatch(_) => "address_mismatch",
            Self::InvalidSignature(_) => "invalid_signature",
        }
    }
}

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::TooLarge(len) => {
                let max = crate::MAX_TRANSACTION_BYTES;
                write!(f, "transaction is {len} bytes, the limit is {max}")
            }
            Self::Malformed(detail) => write!(f, "malformed transaction: {detail}"),
            Self::Ed25519Signer(i) => write!(f, "signer {i} uses Ed25519"),
            Self::AddressMismatch(i) => {
                write!(f, "address of signer {i} doesn't match its key and bump")
            }
            Self::InvalidSignature(i) => write!(f, "signature of signer {i} is invalid"),
        }
    }
}

impl std::error::Error for Error {}
