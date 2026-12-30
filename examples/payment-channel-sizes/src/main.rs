//! Prints the sizes: `cargo run --package payment-channel-sizes`.
//! With `-- --fields`, prints every field of every transaction instead.

use std::process::ExitCode;

fn main() -> ExitCode {
    let args: Vec<_> = std::env::args().skip(1).collect();
    match args.iter().map(String::as_str).collect::<Vec<_>>()[..] {
        [] => print!("{}", payment_channel_sizes::report()),
        ["--fields"] => print!("{}", payment_channel_sizes::all_fields()),
        _ => {
            eprintln!("Usage: cargo run --package payment-channel-sizes [-- --fields]");
            return ExitCode::from(2);
        }
    }
    ExitCode::SUCCESS
}
