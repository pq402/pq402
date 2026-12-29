//! Verifies the bundled payment's signatures, recipient, and amount offline.
//!
//! ```sh
//! cargo run --example verify_merchant_payment
//! ```
//!
//! A successful check does not show that the payment landed on Solana or that it
//! has not been used before. Edgenet is a temporary test network; its SOL has no value.

use std::process::ExitCode;

use pq402_wire::Address;

const BUNDLED: &[u8] = include_bytes!("edgenet_settlement.bin");
const EXPECTED_RECIPIENT: &str = "DNQojCoh8EgXcxag2zNs3t7Ez6BcbE33ZEUbAe7L6qKV";
const EXPECTED_LAMPORTS: u64 = 1_000;

fn main() -> ExitCode {
    let expected_recipient = match decode_address(EXPECTED_RECIPIENT) {
        Ok(address) => address,
        Err(error) => {
            eprintln!("Error: {error}");
            return ExitCode::FAILURE;
        }
    };

    match verify_merchant_payment(BUNDLED, &expected_recipient, EXPECTED_LAMPORTS) {
        Ok(()) => {
            println!(
                "Verified transaction signatures and transfer: {EXPECTED_LAMPORTS} lamports to {EXPECTED_RECIPIENT}."
            );
            println!("This does not prove the payment landed or has not been used before.");
            ExitCode::SUCCESS
        }
        Err(error) => {
            eprintln!("Payment refused: {error}");
            ExitCode::FAILURE
        }
    }
}

fn verify_merchant_payment(
    wire: &[u8],
    expected_recipient: &Address,
    expected_lamports: u64,
) -> Result<(), String> {
    let transaction = pq402_wire::verify(wire)
        .map_err(|error| format!("transaction verification failed: {error}"))?;
    let transfer = transaction
        .transfer()
        .ok_or_else(|| "transaction is not a plain System Program transfer".to_string())?;

    if transfer.to != expected_recipient {
        return Err(format!(
            "recipient mismatch: expected {}, got {}",
            bs58::encode(expected_recipient).into_string(),
            bs58::encode(transfer.to).into_string()
        ));
    }
    if transfer.lamports != expected_lamports {
        return Err(format!(
            "amount mismatch: expected {expected_lamports} lamports, got {}",
            transfer.lamports
        ));
    }

    Ok(())
}

fn decode_address(encoded: &str) -> Result<Address, String> {
    let bytes = bs58::decode(encoded)
        .into_vec()
        .map_err(|error| format!("invalid expected recipient: {error}"))?;
    bytes
        .try_into()
        .map_err(|bytes: Vec<u8>| format!("expected recipient has {} bytes, not 32", bytes.len()))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn expected_recipient() -> Address {
        decode_address(EXPECTED_RECIPIENT).unwrap()
    }

    #[test]
    fn accepts_the_bundled_payment_to_the_expected_recipient_and_amount() {
        assert_eq!(
            verify_merchant_payment(BUNDLED, &expected_recipient(), EXPECTED_LAMPORTS),
            Ok(())
        );
    }

    #[test]
    fn rejects_a_different_recipient() {
        let mut wrong_recipient = expected_recipient();
        wrong_recipient[0] ^= 1;

        let error =
            verify_merchant_payment(BUNDLED, &wrong_recipient, EXPECTED_LAMPORTS).unwrap_err();
        assert!(error.starts_with("recipient mismatch:"), "{error}");
    }

    #[test]
    fn rejects_a_different_amount() {
        let error = verify_merchant_payment(BUNDLED, &expected_recipient(), EXPECTED_LAMPORTS + 1)
            .unwrap_err();
        assert!(error.starts_with("amount mismatch:"), "{error}");
    }

    #[test]
    fn rejects_a_changed_signature_before_checking_the_transfer() {
        let mut changed = BUNDLED.to_vec();
        *changed.last_mut().unwrap() ^= 1;

        let error = verify_merchant_payment(&changed, &expected_recipient(), EXPECTED_LAMPORTS)
            .unwrap_err();
        assert!(
            error.starts_with("transaction verification failed:"),
            "{error}"
        );
        assert!(error.to_lowercase().contains("signature"), "{error}");
    }
}
