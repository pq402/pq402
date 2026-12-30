use crate::crypto::{derive_address, verify_ml_dsa_44};
use crate::{Address, Error, PublicKey, Signature};

/// The most bytes a transaction may have.
pub const MAX_TRANSACTION_BYTES: usize = 8192;

pub(crate) const SCHEME_ML_DSA_44: u8 = 1;
pub(crate) const SYSTEM_PROGRAM: Address = [0; 32];

const SCHEME_ED25519: u8 = 0;
const VERSION: u8 = 0x82;
// Limits from SIMD-0385.
const MAX_SIGNERS: u8 = 12;
const MAX_ADDRESSES: u8 = 64;
const MAX_INSTRUCTIONS: u8 = 64;
const HEAP_BYTES: std::ops::RangeInclusive<u32> = 32 * 1024..=256 * 1024;

/// A well-formed transaction that borrows from the bytes it was parsed from.
#[derive(Clone, Debug)]
pub struct Transaction<'a> {
    message: &'a [u8],
    lifetime: &'a [u8; 32],
    addresses: &'a [Address],
    /// Program index, account count, and data length in two bytes.
    instruction_headers: &'a [[u8; 4]],
    /// For each instruction, its account indexes and then its data.
    instruction_payloads: &'a [u8],
    signatures: Vec<TypedSignature<'a>>,
}

/// An ML-DSA-44 signature with the key and bump that its signer's address commits to.
#[derive(Clone, Copy, Debug)]
pub struct TypedSignature<'a> {
    /// The byte that was used to derive the address.
    pub bump: u8,
    /// The signer's public key.
    pub public_key: &'a PublicKey,
    /// The signature over the message, with the signer's address as context.
    pub signature: &'a Signature,
}

/// A System Program transfer.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Transfer<'a> {
    /// The payer, which is always signer 1.
    pub from: &'a Address,
    /// The recipient.
    pub to: &'a Address,
    /// The amount.
    pub lamports: u64,
}

/// Parses a PQ402 payment and checks both signers. See the [crate] documentation for
/// what this doesn't check.
///
/// A transaction with one signer, or more than two, isn't a PQ402 payment and is
/// refused as malformed.
pub fn verify(wire: &[u8]) -> Result<Transaction<'_>, Error> {
    const NOT_TWO_SIGNERS: Error = Error::Malformed("a payment has two signers");
    let transaction = match Transaction::parse(wire) {
        // `parse` has read every signer, so byte 1, their number, is there.
        Err(Error::Ed25519Signer(_)) if wire[1] != 2 => return Err(NOT_TWO_SIGNERS),
        parsed => parsed?,
    };
    if transaction.signatures.len() != 2 {
        return Err(NOT_TWO_SIGNERS);
    }
    transaction.verify_signers()?;
    Ok(transaction)
}

impl<'a> Transaction<'a> {
    /// Parses any TransactionV2 without an Ed25519 signer. Use [`verify`] for payments.
    ///
    /// This doesn't check addresses or signatures. It is for transactions that aren't
    /// fully signed, such as a payment the facilitator hasn't co-signed, and for those
    /// that aren't payments.
    pub fn parse(wire: &'a [u8]) -> Result<Self, Error> {
        if wire.len() > MAX_TRANSACTION_BYTES {
            return Err(Error::TooLarge(wire.len()));
        }

        let mut rest = wire;
        let [version, required, readonly_signed, readonly_unsigned] = *take_array(&mut rest)?;
        if version != VERSION {
            return Err(Error::Malformed("the version isn't 0x82"));
        }
        if required > MAX_SIGNERS {
            return Err(Error::Malformed("too many signers"));
        }
        if readonly_signed >= required {
            return Err(Error::Malformed("the fee payer is read-only"));
        }
        let config_mask = u32::from_le_bytes(*take_array(&mut rest)?);
        let lifetime = take_array(&mut rest)?;
        let [instruction_count, address_count] = *take_array(&mut rest)?;
        if instruction_count > MAX_INSTRUCTIONS {
            return Err(Error::Malformed("too many instructions"));
        }
        if address_count > MAX_ADDRESSES {
            return Err(Error::Malformed("too many addresses"));
        }
        if u16::from(address_count) < u16::from(required) + u16::from(readonly_unsigned) {
            return Err(Error::Malformed("too few addresses for the header"));
        }

        let addresses = take_arrays(&mut rest, address_count)?;
        if (1..addresses.len()).any(|i| addresses[..i].contains(&addresses[i])) {
            return Err(Error::Malformed("an address appears twice"));
        }
        check_config(config_mask, &mut rest)?;

        let instruction_headers: &[[u8; 4]] = take_arrays(&mut rest, instruction_count)?;
        let payloads_start = rest;
        for &[program, account_count, data_len @ ..] in instruction_headers {
            let accounts = take(&mut rest, account_count.into())?;
            take(&mut rest, u16::from_le_bytes(data_len).into())?;
            if program >= address_count || accounts.iter().any(|&i| i >= address_count) {
                return Err(Error::Malformed("an account index is out of range"));
            }
            if program == 0 {
                return Err(Error::Malformed("the fee payer can't be a program"));
            }
        }
        let instruction_payloads = &payloads_start[..payloads_start.len() - rest.len()];
        let message = &wire[..wire.len() - rest.len()];

        let mut signatures = Vec::new();
        let mut ed25519 = None;
        for i in 0..required.into() {
            match take_typed_signature(&mut rest)? {
                Some(typed) => signatures.push(typed),
                None => ed25519 = ed25519.or(Some(i)),
            }
        }
        if !rest.is_empty() {
            return Err(Error::Malformed("bytes after the last signature"));
        }
        // Reported last, because every other rule here comes before it.
        if let Some(i) = ed25519 {
            return Err(Error::Ed25519Signer(i));
        }
        Ok(Self {
            message,
            lifetime,
            addresses,
            instruction_headers,
            instruction_payloads,
            signatures,
        })
    }

    /// Checks the address and then the signature of every signer.
    pub fn verify_signers(&self) -> Result<(), Error> {
        let signers = || self.addresses.iter().zip(&self.signatures).enumerate();
        for (i, (address, typed)) in signers() {
            if derive_address(typed.public_key, typed.bump).as_ref() != Some(address) {
                return Err(Error::AddressMismatch(i));
            }
        }
        for (i, (address, typed)) in signers() {
            if !verify_ml_dsa_44(typed.public_key, self.message, address, typed.signature) {
                return Err(Error::InvalidSignature(i));
            }
        }
        Ok(())
    }

    /// The bytes that every signer signs.
    pub fn message(&self) -> &'a [u8] {
        self.message
    }

    /// The recent blockhash.
    pub fn recent_blockhash(&self) -> &'a [u8; 32] {
        self.lifetime
    }

    /// Every address in the message, signers first. In a payment, the first is the
    /// facilitator, which pays the fee, and the second is the payer.
    pub fn addresses(&self) -> &'a [Address] {
        self.addresses
    }

    /// The signatures, in the order of the signers' addresses.
    pub fn signatures(&self) -> &[TypedSignature<'a>] {
        &self.signatures
    }

    /// The transaction ID. It covers the message and not the signatures.
    pub fn id(&self) -> [u8; 32] {
        blake3::Hasher::new()
            .update(b"solana-tx-message-v1")
            .update(self.message)
            .finalize()
            .into()
    }

    /// The base58 key under which Edgenet lists this transaction in blocks.
    pub fn index_key(&self) -> String {
        let mut key = [0xff; 64];
        key[..32].copy_from_slice(&self.id());
        bs58::encode(key).into_string()
    }

    /// Reads the transfer, if there are two signers and the only instruction is a
    /// System Program transfer from the second. Anything else gives `None`.
    ///
    /// The compute and data limits are not checked.
    pub fn transfer(&self) -> Option<Transfer<'a>> {
        let &[[program, 2, 12, 0]] = self.instruction_headers else {
            return None;
        };
        let &[1, to, 2, 0, 0, 0, ref lamports @ ..] = self.instruction_payloads else {
            return None;
        };
        if self.signatures.len() != 2 || self.addresses[usize::from(program)] != SYSTEM_PROGRAM {
            return None;
        }
        Some(Transfer {
            from: &self.addresses[1],
            to: &self.addresses[usize::from(to)],
            lamports: u64::from_le_bytes(lamports.try_into().ok()?),
        })
    }
}

/// Reads one 4-byte value for each bit set in the mask.
fn check_config(mask: u32, rest: &mut &[u8]) -> Result<(), Error> {
    if mask >> 5 != 0 {
        return Err(Error::Malformed("unknown config bit"));
    }
    // Bits 0 and 1 are the two halves of one 64-bit value.
    if matches!(mask & 0b11, 0b01 | 0b10) {
        return Err(Error::Malformed("half a priority fee"));
    }
    let values: &[[u8; 4]] = take_arrays(rest, mask.count_ones() as u8)?;
    // Bit 4 is the highest one, so its value is the last.
    if mask & 1 << 4 != 0
        && let Some(&heap) = values.last()
    {
        let heap = u32::from_le_bytes(heap);
        if !HEAP_BYTES.contains(&heap) || !heap.is_multiple_of(1024) {
            return Err(Error::Malformed("bad heap size"));
        }
    }
    Ok(())
}

/// Returns `None` for an Ed25519 signature.
fn take_typed_signature<'a>(rest: &mut &'a [u8]) -> Result<Option<TypedSignature<'a>>, Error> {
    let [scheme] = *take_array(rest)?;
    match scheme {
        SCHEME_ED25519 => take(rest, 64).map(|_| None),
        SCHEME_ML_DSA_44 => {
            let [bump] = *take_array(rest)?;
            Ok(Some(TypedSignature {
                bump,
                public_key: take_array(rest)?,
                signature: take_array(rest)?,
            }))
        }
        _ => Err(Error::Malformed("unknown signature scheme")),
    }
}

const CUT_SHORT: Error = Error::Malformed("cut short");

fn take<'a>(rest: &mut &'a [u8], len: usize) -> Result<&'a [u8], Error> {
    rest.split_off(..len).ok_or(CUT_SHORT)
}

fn take_array<'a, const N: usize>(rest: &mut &'a [u8]) -> Result<&'a [u8; N], Error> {
    let (array, tail) = rest.split_first_chunk().ok_or(CUT_SHORT)?;
    *rest = tail;
    Ok(array)
}

fn take_arrays<'a, const N: usize>(rest: &mut &'a [u8], count: u8) -> Result<&'a [[u8; N]], Error> {
    Ok(take(rest, N * usize::from(count))?.as_chunks().0)
}
