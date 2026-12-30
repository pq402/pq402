//! Builds the metered settlement transactions of
//! <https://github.com/solana-foundation/payment-channels/pull/115> and some alternatives, and
//! reports their sizes. Nothing is sent, and nothing here runs the program.

mod layouts;
mod wire;

pub use layouts::{Bounds, Layout, Sizes, Status, bounds, inline_settlement, layouts, role};
pub use wire::{
    Account, Ed25519Payer, Instruction, MlDsaSigner, Part, Signer, Transaction, VOUCHER_CONTEXT,
    build,
};

use pq402_wire::{Error, MAX_TRANSACTION_BYTES};

/// The limit that SIMD-0791 proposes. It is a draft.
pub const PROPOSED_LIMIT: usize = 12_288;

/// What `pq402-wire` says about a transaction that this example built.
///
/// Every transaction within the limit has to be well formed. Its ML-DSA-44 signers have to verify,
/// unless there is an Ed25519 signer: the crate refuses those, after it has checked everything else.
pub fn check(transaction: &Transaction) -> &'static str {
    let wire = &transaction.bytes;
    match pq402_wire::Transaction::parse(wire) {
        Ok(parsed) => {
            parsed.verify_signers().expect("every signer verifies");
            "verified"
        }
        Err(Error::Ed25519Signer(0)) => "well formed, Ed25519 fee payer",
        Err(Error::TooLarge(len)) if len == wire.len() => "too large",
        Err(error) => panic!("{error}"),
    }
}

/// The whole report. The same every time.
pub fn report() -> String {
    let inline = inline_settlement();
    let mut out = format!(
        "settleMetered with both vouchers inline: {} bytes, {} over the limit of {}\n\n",
        commas(inline.bytes.len()),
        commas(inline.bytes.len() - MAX_TRANSACTION_BYTES),
        commas(MAX_TRANSACTION_BYTES),
    );
    out += &fields(&inline);

    out += "\nBytes per transaction, and the margin to the limit\n\n";
    out += &format!(
        "{:<58} {:>15}  {:>18}\n",
        "", "No extra signer", "Separate fee payer"
    );
    let mut status = None;
    let mut over_proposed = String::new();
    for layout in layouts() {
        if status != Some(layout.status) {
            status = Some(layout.status);
            out += &format!("{}\n", layout.status.title());
        }
        for transaction in layout.sizes.transactions() {
            let len = transaction.bytes.len();
            if len > PROPOSED_LIMIT {
                over_proposed += &format!("{:>7}  {}\n", commas(len), layout.name);
            }
        }
        let (one, separate) = match &layout.sizes {
            Sizes::Same(one) => (size(one), "same".into()),
            Sizes::Both(one, separate) => (size(one), size(separate)),
            Sizes::Separate(separate) => ("-".into(), size(separate)),
        };
        out += &format!("  {:<56} {one:>15}  {separate:>18}\n", layout.name);
    }

    out += &format!(
        "\nOver the {} bytes that SIMD-0791, a draft, proposes\n\n{over_proposed}",
        commas(PROPOSED_LIMIT)
    );

    let Bounds {
        signatures_only,
        without_addresses,
        without_fee_payer_key,
    } = bounds();
    out += &format!(
        "\nWhy both signatures can't be inline with an ML-DSA-44 fee payer\n\n\
         {:>7}  the fee payer's typed signature and two raw voucher signatures, and nothing else\n\
         {:>7}  settleMetered inline without any account address\n\
         {:>7}  settleMetered inline without the fee payer's public key, which SIMD-0759 requires\n",
        commas(signatures_only),
        commas(without_addresses),
        commas(without_fee_payer_key),
    );
    out
}

/// Every field of every transaction in the report, with its offset and length.
pub fn all_fields() -> String {
    let mut out = String::new();
    for layout in layouts() {
        let titles: &[&str] = match layout.sizes {
            Sizes::Same(_) => &["only the fee payer signs"],
            Sizes::Both(..) => &["no extra signer", "separate fee payer"],
            Sizes::Separate(_) => &["separate fee payer"],
        };
        for (title, transaction) in titles.iter().zip(layout.sizes.transactions()) {
            let len = commas(transaction.bytes.len());
            out += &format!("{}; {title}: {len} bytes\n\n", layout.name);
            out += &fields(transaction);
            out.push('\n');
        }
    }
    out
}

fn fields(transaction: &Transaction) -> String {
    let mut out = format!("{:>7} {:>7}  Field\n", "Offset", "Length");
    for part in &transaction.parts {
        let Part {
            name,
            offset,
            bytes,
        } = part;
        let mut name = name.clone();
        if name.starts_with("address ") && *bytes == 32 {
            let address = &transaction.bytes[*offset..][..32];
            name += &format!(": {}", role(address));
        }
        out += &format!("{:>7} {:>7}  {name}\n", commas(*offset), commas(*bytes));
    }
    out += &format!("{:>7}          end\n", commas(transaction.bytes.len()));
    out
}

fn size(transaction: &Transaction) -> String {
    check(transaction);
    let len = transaction.bytes.len();
    let margin = if len <= MAX_TRANSACTION_BYTES {
        format!("+{}", commas(MAX_TRANSACTION_BYTES - len))
    } else {
        format!("-{}", commas(len - MAX_TRANSACTION_BYTES))
    };
    format!("{} {margin:>7}", commas(len))
}

fn commas(n: usize) -> String {
    if n < 1000 {
        return n.to_string();
    }
    format!("{},{:03}", n / 1000, n % 1000)
}
