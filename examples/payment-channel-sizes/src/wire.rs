//! Serializes TransactionV2: the message of SIMD-0385 with version byte 130, then the typed
//! signatures of SIMD-0759.

use ml_dsa::{ExpandedSigningKey, MlDsa44};
use pq402_wire::{Address, PublicKey};
use sha2::{Digest, Sha256};

/// What a voucher's signature commits to, before the 32-byte program address.
/// `helpers/typed_voucher.rs` in the payment channels program.
pub const VOUCHER_CONTEXT: &[u8] = b"solana-payment-channels:voucher:v1";

const VERSION: u8 = 130;
/// Compute units and loaded account bytes. There is no priority fee and no heap size.
const CONFIG_MASK: u32 = 0b1100;
const COMPUTE_UNITS: u32 = 1_400_000;
const LOADED_ACCOUNT_BYTES: u32 = 4 * 1024 * 1024;

/// An ML-DSA-44 key and its typed signer address.
pub struct MlDsaSigner {
    key: ExpandedSigningKey<MlDsa44>,
    pub public_key: PublicKey,
    pub bump: u8,
    pub address: Address,
}

impl MlDsaSigner {
    /// A test key. Anyone can derive it, so never send anything to its address.
    pub fn new(name: &str) -> Self {
        let key = ExpandedSigningKey::<MlDsa44>::from_seed(&Sha256::digest(name));
        let public_key = key.verifying_key().encode().into();
        let (bump, address) = (0..=255)
            .rev()
            .find_map(|bump| Some((bump, pq402_wire::derive_address(&public_key, bump)?)))
            .expect("some bump gives an address off the curve");
        Self {
            key,
            public_key,
            bump,
            address,
        }
    }

    /// Signs a voucher for one deployment of the program.
    pub fn sign_voucher(&self, voucher: &[u8], program: &Address) -> Vec<u8> {
        self.sign(voucher, &[VOUCHER_CONTEXT, program].concat())
    }

    fn sign(&self, message: &[u8], context: &[u8]) -> Vec<u8> {
        let signature = self.key.sign_deterministic(message, context);
        signature
            .expect("the context is short enough")
            .encode()
            .to_vec()
    }
}

/// An Ed25519 fee payer. Its signature is 64 zero bytes, because only the size matters here.
pub struct Ed25519Payer {
    pub address: Address,
}

pub enum Signer<'a> {
    MlDsa(&'a MlDsaSigner),
    Ed25519(&'a Ed25519Payer),
}

impl Signer<'_> {
    fn address(&self) -> &Address {
        match self {
            Self::MlDsa(signer) => &signer.address,
            Self::Ed25519(payer) => &payer.address,
        }
    }

    /// The fields of the typed signature, in order.
    fn typed_signature(&self, message: &[u8]) -> Vec<(&'static str, Vec<u8>)> {
        match self {
            Self::MlDsa(signer) => vec![
                ("scheme", vec![1]),
                ("bump", vec![signer.bump]),
                ("ML-DSA-44 public key", signer.public_key.to_vec()),
                ("ML-DSA-44 signature", signer.sign(message, &signer.address)),
            ],
            Self::Ed25519(_) => vec![("scheme", vec![0]), ("Ed25519 signature", vec![0; 64])],
        }
    }
}

#[derive(Clone, Copy)]
pub struct Account {
    pub address: Address,
    pub writable: bool,
}

/// An instruction. Its data is in named parts, so the report can count them.
#[derive(Clone)]
pub struct Instruction {
    pub program: Address,
    pub accounts: Vec<Account>,
    pub data: Vec<(&'static str, Vec<u8>)>,
}

/// One field of a transaction.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Part {
    pub name: String,
    pub offset: usize,
    pub bytes: usize,
}

pub struct Transaction {
    pub bytes: Vec<u8>,
    /// Every byte, in order.
    pub parts: Vec<Part>,
}

/// Builds and signs a transaction. The first signer pays the fee.
///
/// Each address is written once. Signers come first, then writable accounts, then read-only ones.
pub fn build(signers: &[Signer], instructions: &[Instruction]) -> Transaction {
    let accounts = || instructions.iter().flat_map(|i| &i.accounts);
    let is_writable = |address: &Address| accounts().any(|a| a.writable && a.address == *address);

    // A stable sort, so signers with the same access keep their order.
    let mut signers: Vec<_> = signers.iter().collect();
    signers[1..].sort_by_key(|signer| !is_writable(signer.address()));
    let read_only_signers = signers[1..]
        .iter()
        .filter(|signer| !is_writable(signer.address()))
        .count();
    let mut addresses: Vec<_> = signers.iter().map(|signer| *signer.address()).collect();

    let named = accounts()
        .map(|account| account.address)
        .chain(instructions.iter().map(|i| i.program));
    let mut unsigned: Vec<Address> = Vec::new();
    for address in named {
        if !addresses.contains(&address) && !unsigned.contains(&address) {
            unsigned.push(address);
        }
    }
    unsigned.sort_by_key(|address| !is_writable(address));
    let read_only_unsigned = unsigned.iter().filter(|a| !is_writable(a)).count();
    addresses.extend(unsigned);
    let index = |address: &Address| byte(addresses.iter().position(|a| a == address).unwrap());

    let mut writer = Writer::default();
    writer.add("version", &[VERSION]);
    writer.add("signer count", &[byte(signers.len())]);
    writer.add("read-only signer count", &[byte(read_only_signers)]);
    writer.add("read-only unsigned count", &[byte(read_only_unsigned)]);
    writer.add("config mask", &CONFIG_MASK.to_le_bytes());
    writer.add("recent blockhash", &Sha256::digest("blockhash"));
    writer.add("instruction count", &[byte(instructions.len())]);
    writer.add("address count", &[byte(addresses.len())]);
    for (i, address) in addresses.iter().enumerate() {
        writer.add(&format!("address {i}"), address);
    }
    writer.add("compute unit limit", &COMPUTE_UNITS.to_le_bytes());
    writer.add("loaded account limit", &LOADED_ACCOUNT_BYTES.to_le_bytes());
    for (i, instruction) in instructions.iter().enumerate() {
        let len: usize = instruction.data.iter().map(|(_, bytes)| bytes.len()).sum();
        let len = u16::try_from(len).expect("instruction data fits u16");
        let mut add = |name, bytes: &[u8]| writer.add(&format!("instruction {i}: {name}"), bytes);
        add("program index", &[index(&instruction.program)]);
        add("account count", &[byte(instruction.accounts.len())]);
        add("data length", &len.to_le_bytes());
    }
    for (i, instruction) in instructions.iter().enumerate() {
        let indexes: Vec<_> = instruction
            .accounts
            .iter()
            .map(|account| index(&account.address))
            .collect();
        writer.add(&format!("instruction {i}: account indexes"), &indexes);
        for (name, bytes) in &instruction.data {
            writer.add(&format!("instruction {i}: {name}"), bytes);
        }
    }

    let message = writer.bytes.clone();
    for (i, signer) in signers.iter().enumerate() {
        for (name, bytes) in signer.typed_signature(&message) {
            writer.add(&format!("signer {i}: {name}"), &bytes);
        }
    }
    Transaction {
        bytes: writer.bytes,
        parts: writer.parts,
    }
}

#[derive(Default)]
struct Writer {
    bytes: Vec<u8>,
    parts: Vec<Part>,
}

impl Writer {
    fn add(&mut self, name: &str, bytes: &[u8]) {
        self.parts.push(Part {
            name: name.into(),
            offset: self.bytes.len(),
            bytes: bytes.len(),
        });
        self.bytes.extend(bytes);
    }
}

fn byte(n: usize) -> u8 {
    n.try_into().expect("counts are below 256")
}
