//! Checks every published size, and that the transactions are what they claim to be.

use ml_dsa::{EncodedVerifyingKey, MlDsa44, Signature, VerifyingKey};
use payment_channel_sizes::{
    PROPOSED_LIMIT, Sizes, VOUCHER_CONTEXT, all_fields, bounds, check, inline_settlement, layouts,
    report,
};
use pq402_wire::{Address, MAX_TRANSACTION_BYTES};

const README: &str = include_str!("../README.md");
const FIELDS: &str = include_str!("../FIELDS.txt");
/// The two transactions that the pull request links to, as `getTransaction` returned them.
const EDGENET_STORE: &[u8] = include_bytes!("../edgenet/store.bin");
const EDGENET_CLOSE: &[u8] = include_bytes!("../edgenet/close.bin");

const MESSAGE_HEADER: usize = 42;
const TYPED_SIGNATURE: usize = 1 + 1 + 1312 + 2420;

/// A second reader, which has no size limit and shares no code with the builder.
struct Parsed<'a> {
    message: &'a [u8],
    signatures: &'a [u8],
    signer_count: usize,
    addresses: Vec<Address>,
    limits: &'a [u8],
    instructions: Vec<ParsedInstruction<'a>>,
}

struct ParsedInstruction<'a> {
    program: usize,
    accounts: &'a [u8],
    data: &'a [u8],
}

fn parse(wire: &[u8]) -> Parsed<'_> {
    assert_eq!(wire[0], 130);
    assert_eq!(wire[4..8], [12, 0, 0, 0]);
    let (instruction_count, address_count) = (wire[40] as usize, wire[41] as usize);
    let limits = MESSAGE_HEADER + 32 * address_count;
    let headers = limits + 8;
    let mut end = headers + 4 * instruction_count;
    let mut instructions = Vec::new();
    for header in wire[headers..end].chunks(4) {
        let data = end + header[1] as usize;
        let next = data + u16::from_le_bytes([header[2], header[3]]) as usize;
        instructions.push(ParsedInstruction {
            program: header[0].into(),
            accounts: &wire[end..data],
            data: &wire[data..next],
        });
        end = next;
    }
    Parsed {
        message: &wire[..end],
        signatures: &wire[end..],
        signer_count: wire[1].into(),
        addresses: wire[MESSAGE_HEADER..limits]
            .chunks(32)
            .map(|address| address.try_into().unwrap())
            .collect(),
        limits: &wire[limits..headers],
        instructions,
    }
}

/// A transaction without what differs between two channels: addresses are numbered in the order
/// in which instructions use them, and only the start and length of the data are kept.
#[derive(Debug, PartialEq)]
struct Shape {
    counts: Vec<u8>,
    limits: Vec<u8>,
    instructions: Vec<(Vec<usize>, Vec<u8>, usize)>,
    signature_bytes: usize,
}

fn shape(wire: &[u8]) -> Shape {
    let parsed = parse(wire);
    let mut seen = Vec::new();
    let mut number = |index: usize| {
        if !seen.contains(&index) {
            seen.push(index);
        }
        seen.iter().position(|&i| i == index).unwrap()
    };
    let instructions = parsed.instructions.iter().map(|instruction| {
        let mut used: Vec<_> = instruction
            .accounts
            .iter()
            .map(|&i| number(i.into()))
            .collect();
        used.push(number(instruction.program));
        let start = instruction.data[..instruction.data.len().min(3)].to_vec();
        (used, start, instruction.data.len())
    });
    Shape {
        instructions: instructions.collect(),
        counts: [&wire[..8], &wire[40..42]].concat(),
        limits: parsed.limits.to_vec(),
        signature_bytes: parsed.signatures.len(),
    }
}

fn verifies(public_key: &[u8], message: &[u8], context: &[u8], signature: &[u8]) -> bool {
    let key = EncodedVerifyingKey::<MlDsa44>::try_from(public_key).unwrap();
    let signature = Signature::<MlDsa44>::try_from(signature).unwrap();
    VerifyingKey::<MlDsa44>::decode(&key).verify_with_context(message, context, &signature)
}

/// Both sizes of a layout, where it has them.
fn sizes(name: &str) -> (Option<usize>, Option<usize>) {
    let layout = layouts().into_iter().find(|l| l.name == name).unwrap();
    match layout.sizes {
        Sizes::Same(one) => (Some(one.bytes.len()), None),
        Sizes::Both(one, separate) => (Some(one.bytes.len()), Some(separate.bytes.len())),
        Sizes::Separate(separate) => (None, Some(separate.bytes.len())),
    }
}

#[test]
fn every_size() {
    let expected = [
        ("settleMetered, both vouchers inline", Some(8927), None),
        ("storeMeteredCap", Some(6489), Some(10255)),
        ("settleMetered, stored cap", Some(6424), None),
        (
            "settleMetered, stored cap + closeMeteredCap",
            Some(6432),
            None,
        ),
        (
            "storeMeteredCap + settleMetered in one transaction",
            Some(9001),
            None,
        ),
        (
            "settleAndSeal, both vouchers inline",
            Some(8928),
            Some(12694),
        ),
        ("settleAndSeal, stored cap", Some(6425), Some(10191)),
        (
            "settleAndSeal, stored cap + closeMeteredCap",
            Some(6433),
            Some(10199),
        ),
        (
            "settleAndSeal, no voucher + closeMeteredCap",
            Some(3928),
            Some(7694),
        ),
        ("settleMetered, inline, Ed25519 fee payer", None, Some(5258)),
        ("settleAndSeal, inline, Ed25519 fee payer", None, Some(9025)),
        (
            "settleAndSeal, stored cap + close, Ed25519 fee payer",
            None,
            Some(6530),
        ),
        (
            "Inline cap, payee signs the amount",
            Some(6473),
            Some(10239),
        ),
        (
            "Stored cap, payee signs the amount + closeMeteredCap",
            Some(3978),
            Some(7744),
        ),
        (
            "Client and operator sign the transaction, no vouchers",
            Some(7663),
            Some(11429),
        ),
        ("Cap through a precompile, claim inline", Some(10290), None),
    ];
    assert_eq!(layouts().len(), expected.len());
    for (name, one, separate) in expected {
        assert_eq!(sizes(name), (one, separate), "{name}");
    }

    let bounds = bounds();
    assert_eq!(bounds.signatures_only, 8574);
    assert_eq!(bounds.without_addresses, 8767);
    assert_eq!(bounds.without_fee_payer_key, 7615);
    assert_eq!(inline_settlement().bytes.len(), 8927);
    assert_eq!(MAX_TRANSACTION_BYTES, 8192);
    assert_eq!(PROPOSED_LIMIT, 12288);
    let layouts = layouts();
    let transactions = layouts.iter().flat_map(|l| l.sizes.transactions());
    let over: Vec<_> = transactions
        .map(|t| t.bytes.len())
        .filter(|&len| len > PROPOSED_LIMIT)
        .collect();
    assert_eq!(over, [12694]);
}

#[test]
fn readme_shows_the_report() {
    let report = report();
    assert_eq!(report, payment_channel_sizes::report());
    assert!(
        README.contains(&format!("```text\n{report}```\n")),
        "copy the output of `cargo run --package payment-channel-sizes` to README.md"
    );
}

#[test]
fn fields_file_is_current() {
    assert!(
        FIELDS == all_fields(),
        "run `cargo run --package payment-channel-sizes -- --fields > \
         examples/payment-channel-sizes/FIELDS.txt` from the root of the repository"
    );
}

/// `pq402-wire` refuses what is over the limit, so this covers the larger ones too.
#[test]
fn every_transaction_is_well_formed_and_signed() {
    let layouts = layouts();
    for transaction in layouts
        .iter()
        .flat_map(|layout| layout.sizes.transactions())
    {
        let wire = &transaction.bytes;
        let mut end = 0;
        for part in &transaction.parts {
            assert_eq!(part.offset, end, "{}", part.name);
            end += part.bytes;
        }
        assert_eq!(end, wire.len());
        let fits = wire.len() <= MAX_TRANSACTION_BYTES;
        assert_eq!(check(transaction) == "too large", !fits);

        let parsed = parse(wire);
        // The fields start where the second reader finds them.
        let offset = |name: &str| {
            let part = transaction.parts.iter().find(|part| part.name == name);
            part.unwrap_or_else(|| panic!("{name}")).offset
        };
        assert_eq!(offset("signer 0: scheme"), parsed.message.len());
        for (i, instruction) in parsed.instructions.iter().enumerate() {
            let accounts = instruction.accounts.as_ptr() as usize - wire.as_ptr() as usize;
            assert_eq!(
                offset(&format!("instruction {i}: account indexes")),
                accounts
            );
        }
        let mut rest = parsed.signatures;
        for address in &parsed.addresses[..parsed.signer_count] {
            if rest[0] == 0 {
                rest = &rest[1 + 64..];
                continue;
            }
            let (entry, tail) = rest.split_at(TYPED_SIGNATURE);
            let (key, signature) = entry[2..].split_at(1312);
            let derived = pq402_wire::derive_address(key.try_into().unwrap(), entry[1]);
            assert_eq!(derived.as_ref(), Some(address));
            assert!(verifies(key, parsed.message, address, signature));
            rest = tail;
        }
        assert!(rest.is_empty());
    }
}

/// The vouchers are signed the way the program checks them. The hypothetical precompile puts the
/// client's key on the wire, so its cap can be checked from the bytes alone.
#[test]
fn cap_is_signed_for_the_program() {
    let layout = layouts().pop().unwrap();
    let Sizes::Same(transaction) = layout.sizes else {
        panic!("only the fee payer signs");
    };
    let parsed = parse(&transaction.bytes);
    let [precompile, settle] = &parsed.instructions[..] else {
        panic!("two instructions");
    };
    let (key, rest) = precompile.data[16..].split_at(1312);
    let (signature, cap) = rest.split_at(2420);
    let program = &parsed.addresses[settle.program];
    assert_eq!(cap.len(), 82);
    assert!(verifies(
        key,
        cap,
        &[VOUCHER_CONTEXT, program].concat(),
        signature
    ));
    assert!(!verifies(key, cap, VOUCHER_CONTEXT, signature));
}

/// The author's transactions landed on Edgenet. Ours have the same accounts, limits and data.
#[test]
fn matches_the_edgenet_transactions() {
    let ours = |name: &str| {
        let layout = layouts().into_iter().find(|l| l.name == name).unwrap();
        match layout.sizes {
            Sizes::Both(one, _) => one.bytes,
            _ => panic!("two sizes"),
        }
    };
    for (edgenet, name, len) in [
        (EDGENET_STORE, "storeMeteredCap", 6489),
        (
            EDGENET_CLOSE,
            "settleAndSeal, stored cap + closeMeteredCap",
            6433,
        ),
    ] {
        assert_eq!(edgenet.len(), len);
        let parsed = pq402_wire::Transaction::parse(edgenet).unwrap();
        parsed.verify_signers().unwrap();
        assert_eq!(shape(edgenet), shape(&ours(name)), "{name}");
    }

    // The voucher fields are where this example puts them.
    let store = parse(EDGENET_STORE);
    let close = parse(EDGENET_CLOSE);
    let account = |parsed: &Parsed, instruction: usize, i: usize| {
        parsed.addresses[parsed.instructions[instruction].accounts[i] as usize]
    };
    let cap = &store.instructions[0].data[1..];
    assert_eq!(cap[2..34], account(&store, 0, 1));
    let claim = &close.instructions[0].data[2..];
    assert_eq!(claim[2..34], account(&close, 0, 1));
    // The operator is also the payee, so its key is on the wire and the claim can be checked.
    assert_eq!(cap[50..82], close.addresses[0]);
    let program = &close.addresses[close.instructions[0].program];
    let context = [VOUCHER_CONTEXT, program].concat();
    let (message, signature) = (&claim[..50], &claim[51..]);
    let payee_key = &close.signatures[2..][..1312];
    assert!(verifies(payee_key, message, &context, signature));
    // Both are for the same channel and receipt.
    assert_eq!(account(&store, 0, 1), account(&close, 0, 1));
    assert_eq!(account(&store, 0, 3), account(&close, 0, 2));
}
