//! Parses and verifies PQ402 payments: Solana TransactionV2 (version `0x82`)
//! with two ML-DSA-44 signers and no Ed25519 signer.
//!
//! [`verify`] checks that the bytes are well formed and that both signers signed
//! them. **That is not proof of payment.** It does not check:
//!
//! - the amount, the recipient, or what the instructions do. [`Transaction::transfer`]
//!   reads a plain transfer, and the caller has to compare it with the price.
//! - replay, or whether the blockhash is recent.
//! - whether the transaction was sent, landed or succeeded.
//!
//! These transactions run only on Solana Edgenet, a temporary test network. This crate has had
//! no independent audit.
//!
//! ```no_run
//! let wire = std::fs::read("payment.bin")?;
//! let tx = pq402_wire::verify(&wire)?;
//! let transfer = tx.transfer().ok_or("not a plain transfer")?;
//!
//! println!("{} lamports, {}", transfer.lamports, tx.index_key());
//! # Ok::<(), Box<dyn std::error::Error>>(())
//! ```

#![forbid(unsafe_code)]
#![deny(missing_docs)]

mod crypto;
mod error;
mod transaction;

pub use crypto::{derive_address, receipt_hash, verify_receipt};
pub use error::Error;
pub use transaction::{MAX_TRANSACTION_BYTES, Transaction, Transfer, TypedSignature, verify};

/// A 32-byte Solana address.
pub type Address = [u8; 32];
/// An ML-DSA-44 public key.
pub type PublicKey = [u8; 1312];
/// An ML-DSA-44 signature.
pub type Signature = [u8; 2420];
