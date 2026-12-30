//! The instructions, and the transactions that carry them.
//!
//! Accounts and data follow `docs/pq-metered-settlement.md` and `instructions/pq_metered.rs` of
//! <https://github.com/beriktassuly/payment-channels/tree/0187525e64ff30799a41cf7e65e5498c33711ab8>.

use pq402_wire::Address;
use sha2::{Digest, Sha256};

use crate::wire::{Account, Ed25519Payer, Instruction, MlDsaSigner, Signer, Transaction, build};

/// The Edgenet deployment, from `Solex.toml`.
const PROGRAM: &str = "7v9FqAs6c9qeobG8tPzUo8RnqbYHFmN1DoZ8TM8rZrhD";
const INSTRUCTIONS_SYSVAR: &str = "Sysvar1nstructions1111111111111111111111111";

/// Made up, because there is no such program.
const PRECOMPILE: &str = "ML-DSA-44 precompile";

const CAP: u64 = 80;
const CLAIM: u64 = 80;
const NO_EXPIRY: i64 = 0;

/// Whether a layout works, in the order of the report.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Status {
    /// The instructions are in the pull request.
    PullRequest,
    /// The instructions are in the pull request, in transactions that it doesn't list.
    Combination,
    /// Tried on Edgenet by the author of the pull request, which leaves the instruction out.
    Tried,
    /// The runtime allows it. The program would need a new instruction.
    NewInstruction,
    /// Needs something that Solana doesn't have.
    Hypothetical,
}

impl Status {
    pub fn title(self) -> &'static str {
        match self {
            Self::PullRequest => "In the pull request",
            Self::Combination => "Other transactions with the pull request's instructions",
            Self::Tried => "Tried by the author on Edgenet, not in the pull request",
            Self::NewInstruction => "Needs a new instruction",
            Self::Hypothetical => "Hypothetical: Solana has no ML-DSA-44 precompile",
        }
    }
}

pub enum Sizes {
    /// Only the fee payer signs, and it can be anyone.
    Same(Transaction),
    /// With a fee payer that has to sign anyway, and then with one that has no other role.
    Both(Transaction, Transaction),
    /// Only makes sense with a separate fee payer.
    Separate(Transaction),
}

impl Sizes {
    pub fn transactions(&self) -> Vec<&Transaction> {
        match self {
            Self::Same(one) | Self::Separate(one) => vec![one],
            Self::Both(one, separate) => vec![one, separate],
        }
    }
}

pub struct Layout {
    pub name: &'static str,
    pub status: Status,
    pub sizes: Sizes,
}

/// Sizes that no layout can go below, or that the protocol rules out.
pub struct Bounds {
    pub signatures_only: usize,
    pub without_addresses: usize,
    pub without_fee_payer_key: usize,
}

struct Channel {
    program: Address,
    channel: Address,
    client_key: Address,
    operator_key: Address,
    receipt: Address,
    /// Pays the fee, and has no other role.
    sponsor: MlDsaSigner,
    ed25519_sponsor: Ed25519Payer,
    client: MlDsaSigner,
    operator: MlDsaSigner,
    payee: MlDsaSigner,
}

/// What the account at an address is for.
pub fn role(address: &[u8]) -> &'static str {
    let c = Channel::new();
    let roles = [
        (c.sponsor.address, "fee payer"),
        (c.ed25519_sponsor.address, "Ed25519 fee payer"),
        (c.payee.address, "payee"),
        (c.client.address, "client"),
        (c.operator.address, "operator"),
        (c.channel, "channel"),
        (c.client_key, "client key account"),
        (c.operator_key, "operator key account"),
        (c.receipt, "receipt"),
        (c.program, "payment channels program"),
        ([0; 32], "System Program"),
        (decode(INSTRUCTIONS_SYSVAR), "instructions sysvar"),
        (placeholder(PRECOMPILE), "ML-DSA-44 precompile"),
    ];
    let found = roles.iter().find(|(known, _)| known == address);
    found.expect("a known address").1
}

type Data = Vec<(&'static str, Vec<u8>)>;

/// The transaction in the title of the report.
pub fn inline_settlement() -> Transaction {
    let c = Channel::new();
    build(&[Signer::MlDsa(&c.sponsor)], &[c.settle_inline()])
}

pub fn bounds() -> Bounds {
    let inline = inline_settlement();
    let total = |wanted: &str| -> usize {
        let parts = inline.parts.iter().filter(|p| p.name.contains(wanted));
        parts.map(|part| part.bytes).sum()
    };
    let public_key = Channel::new().sponsor.public_key.len();
    Bounds {
        signatures_only: total("signer 0: ") + total("voucher signature"),
        without_addresses: inline.bytes.len() - (total("address ") - total("address count")),
        without_fee_payer_key: inline.bytes.len() - public_key,
    }
}

pub fn layouts() -> Vec<Layout> {
    let c = Channel::new();
    let sponsor = || Signer::MlDsa(&c.sponsor);
    let payee = || Signer::MlDsa(&c.payee);
    let ed25519 = || Signer::Ed25519(&c.ed25519_sponsor);
    let payer = c.sponsor.address;
    let seller = c.payee.address;

    // Anyone can send these, so there is nobody else to sign.
    let anyone = |instructions: &[Instruction]| Sizes::Same(build(&[sponsor()], instructions));
    // The payee has to sign these. Rent goes back to whoever pays the fee.
    let close = |instructions: &dyn Fn(Address) -> Vec<Instruction>| {
        Sizes::Both(
            build(&[payee()], &instructions(seller)),
            build(&[sponsor(), payee()], &instructions(payer)),
        )
    };
    let client_and_operator = [c.settle_signed()];

    use Status::*;
    let layout = |status, name, sizes| Layout {
        name,
        status,
        sizes,
    };
    vec![
        layout(
            PullRequest,
            "settleMetered, both vouchers inline",
            anyone(&[c.settle_inline()]),
        ),
        layout(
            PullRequest,
            "storeMeteredCap",
            Sizes::Both(
                build(&[sponsor()], &[c.store(payer)]),
                build(&[sponsor(), payee()], &[c.store(seller)]),
            ),
        ),
        layout(
            PullRequest,
            "settleMetered, stored cap",
            anyone(&[c.settle_stored()]),
        ),
        layout(
            PullRequest,
            "settleMetered, stored cap + closeMeteredCap",
            anyone(&[c.settle_stored(), c.close_receipt(payer)]),
        ),
        layout(
            PullRequest,
            "storeMeteredCap + settleMetered in one transaction",
            anyone(&[c.store(payer), c.settle_stored()]),
        ),
        layout(
            PullRequest,
            "settleAndSeal, both vouchers inline",
            close(&|_| vec![c.seal(3, c.client_key, c.cap_and_claim())]),
        ),
        layout(
            PullRequest,
            "settleAndSeal, stored cap",
            close(&|_| vec![c.seal(2, c.receipt, c.claim())]),
        ),
        layout(
            PullRequest,
            "settleAndSeal, stored cap + closeMeteredCap",
            close(&|rent| vec![c.seal(2, c.receipt, c.claim()), c.close_receipt(rent)]),
        ),
        layout(
            Combination,
            "settleAndSeal, no voucher + closeMeteredCap",
            close(&|rent| vec![c.seal_only(), c.close_receipt(rent)]),
        ),
        layout(
            Combination,
            "settleMetered, inline, Ed25519 fee payer",
            Sizes::Separate(build(&[ed25519()], &[c.settle_inline()])),
        ),
        layout(
            Combination,
            "settleAndSeal, inline, Ed25519 fee payer",
            Sizes::Separate(build(
                &[ed25519(), payee()],
                &[c.seal(3, c.client_key, c.cap_and_claim())],
            )),
        ),
        layout(
            Combination,
            "settleAndSeal, stored cap + close, Ed25519 fee payer",
            Sizes::Separate(build(
                &[ed25519(), payee()],
                &[
                    c.seal(2, c.receipt, c.claim()),
                    c.close_receipt(c.ed25519_sponsor.address),
                ],
            )),
        ),
        layout(
            Tried,
            "Inline cap, payee signs the amount",
            close(&|_| {
                let data = [c.cap(), amount_and_expiry()].concat();
                vec![c.seal(5, c.client_key, data)]
            }),
        ),
        layout(
            Tried,
            "Stored cap, payee signs the amount + closeMeteredCap",
            close(&|rent| {
                vec![
                    c.seal(4, c.receipt, amount_and_expiry()),
                    c.close_receipt(rent),
                ]
            }),
        ),
        layout(
            NewInstruction,
            "Client and operator sign the transaction, no vouchers",
            Sizes::Both(
                build(
                    &[Signer::MlDsa(&c.operator), Signer::MlDsa(&c.client)],
                    &client_and_operator,
                ),
                build(
                    &[
                        sponsor(),
                        Signer::MlDsa(&c.operator),
                        Signer::MlDsa(&c.client),
                    ],
                    &client_and_operator,
                ),
            ),
        ),
        layout(
            Hypothetical,
            "Cap through a precompile, claim inline",
            anyone(&[c.precompile_cap(), c.settle_after_precompile()]),
        ),
    ]
}

impl Channel {
    fn new() -> Self {
        Self {
            program: decode(PROGRAM),
            channel: placeholder("channel"),
            client_key: placeholder("client key account"),
            operator_key: placeholder("operator key account"),
            receipt: placeholder("receipt"),
            sponsor: MlDsaSigner::new("sponsor"),
            ed25519_sponsor: Ed25519Payer {
                address: placeholder("ed25519 sponsor"),
            },
            client: MlDsaSigner::new("client"),
            operator: MlDsaSigner::new("operator"),
            payee: MlDsaSigner::new("payee"),
        }
    }

    /// The client's ceiling for the operator: 82 bytes, a scheme byte and a signature.
    fn cap(&self) -> Data {
        let voucher = self.cap_message();
        let signature = self.client.sign_voucher(&voucher, &self.program);
        vec![
            ("cap: magic, channel, amount, expiry, operator", voucher),
            ("cap: scheme", vec![1]),
            ("cap: voucher signature", signature),
        ]
    }

    fn cap_message(&self) -> Vec<u8> {
        [
            &[0x56, 0x03],
            &self.channel[..],
            &CAP.to_le_bytes(),
            &NO_EXPIRY.to_le_bytes(),
            &self.operator.address,
        ]
        .concat()
    }

    /// The operator's claim for actual use: 50 bytes, a scheme byte and a signature.
    fn claim(&self) -> Data {
        let voucher = [
            &[0x56, 0x04],
            &self.channel[..],
            &CLAIM.to_le_bytes(),
            &NO_EXPIRY.to_le_bytes(),
        ]
        .concat();
        let signature = self.operator.sign_voucher(&voucher, &self.program);
        vec![
            ("claim: magic, channel, amount, expiry", voucher),
            ("claim: scheme", vec![1]),
            ("claim: voucher signature", signature),
        ]
    }

    fn cap_and_claim(&self) -> Data {
        [self.cap(), self.claim()].concat()
    }

    fn instruction(&self, accounts: Vec<Account>, data: Data) -> Instruction {
        Instruction {
            program: self.program,
            accounts,
            data,
        }
    }

    fn store(&self, rent_payer: Address) -> Instruction {
        self.instruction(
            vec![
                writable(rent_payer),
                read_only(self.channel),
                read_only(self.client_key),
                writable(self.receipt),
                read_only([0; 32]),
            ],
            [vec![("tag", vec![17])], self.cap()].concat(),
        )
    }

    fn settle_inline(&self) -> Instruction {
        self.instruction(
            vec![
                writable(self.channel),
                read_only(self.client_key),
                read_only(self.operator_key),
            ],
            [vec![("tag and mode", vec![14, 1])], self.cap_and_claim()].concat(),
        )
    }

    fn settle_stored(&self) -> Instruction {
        self.instruction(
            vec![
                writable(self.channel),
                read_only(self.receipt),
                read_only(self.operator_key),
            ],
            [vec![("tag and mode", vec![14, 0])], self.claim()].concat(),
        )
    }

    /// `settleAndSeal` with a voucher. `source` is the receipt or the client's key account.
    fn seal(&self, mode: u8, source: Address, data: Data) -> Instruction {
        self.instruction(
            vec![
                read_only(self.payee.address),
                writable(self.channel),
                read_only(source),
                read_only(self.operator_key),
            ],
            [vec![("tag and mode", vec![4, mode])], data].concat(),
        )
    }

    /// `settleAndSeal` without a voucher, which locks the amount that is already settled.
    fn seal_only(&self) -> Instruction {
        self.instruction(
            vec![read_only(self.payee.address), writable(self.channel)],
            vec![("tag and mode", vec![4, 0])],
        )
    }

    fn close_receipt(&self, rent_payer: Address) -> Instruction {
        self.instruction(
            vec![
                read_only(self.channel),
                writable(self.receipt),
                writable(rent_payer),
            ],
            vec![("tag", vec![18])],
        )
    }

    /// Both parties sign the transaction instead of vouchers, so the amount is enough.
    fn settle_signed(&self) -> Instruction {
        self.instruction(
            vec![
                writable(self.channel),
                read_only(self.client.address),
                read_only(self.operator.address),
            ],
            vec![
                ("tag and mode", vec![14, 2]),
                ("amount", CLAIM.to_le_bytes().to_vec()),
            ],
        )
    }

    /// The layout of SIMD-0152, with the sizes of ML-DSA-44. Precompiles don't load accounts, so
    /// the key has to be in the data. The program address is made up.
    fn precompile_cap(&self) -> Instruction {
        const KEY: u16 = 2 + 14;
        const SIGNATURE: u16 = KEY + 1312;
        const MESSAGE: u16 = SIGNATURE + 2420;
        const THIS: u16 = u16::MAX;
        let message = self.cap_message();
        let len = message.len() as u16;
        let offsets = [SIGNATURE, THIS, KEY, THIS, MESSAGE, len, THIS];
        let signature = self.client.sign_voucher(&message, &self.program);
        Instruction {
            program: placeholder(PRECOMPILE),
            accounts: vec![],
            data: vec![
                ("precompile: count and padding", vec![1, 0]),
                (
                    "precompile: offsets",
                    offsets.map(u16::to_le_bytes).concat(),
                ),
                ("precompile: public key", self.client.public_key.to_vec()),
                ("precompile: signature", signature),
                ("precompile: cap", message),
            ],
        }
    }

    /// Reads the cap from the instruction before it, and has the claim in its own data.
    fn settle_after_precompile(&self) -> Instruction {
        self.instruction(
            vec![
                writable(self.channel),
                read_only(decode(INSTRUCTIONS_SYSVAR)),
                read_only(self.operator_key),
            ],
            [vec![("tag and mode", vec![14, 2])], self.claim()].concat(),
        )
    }
}

fn amount_and_expiry() -> Data {
    vec![
        ("amount", CLAIM.to_le_bytes().to_vec()),
        ("expiry", NO_EXPIRY.to_le_bytes().to_vec()),
    ]
}

fn writable(address: Address) -> Account {
    Account {
        address,
        writable: true,
    }
}

fn read_only(address: Address) -> Account {
    Account {
        address,
        writable: false,
    }
}

/// An address for an account that isn't a signer. Only its length matters.
fn placeholder(name: &str) -> Address {
    Sha256::digest(name).into()
}

fn decode(address: &str) -> Address {
    let bytes = bs58::decode(address).into_vec().expect("valid base58");
    bytes.try_into().expect("32 bytes")
}
