## What and why

<!-- What changes, and what problem it solves. Report vulnerabilities to dev@pq402.com, not in a pull request. -->

## Checks

- [ ] A test covers the new behavior. For a fix, the test fails without it.
- [ ] `pnpm lint`, `pnpm typecheck` and `pnpm test` pass. For Rust, so do `cargo fmt`, `cargo clippy` and `cargo test`.
- [ ] If bytes, error codes or endpoints changed, `docs/` and `spec/` changed too.
- [ ] User-visible changes are in `CHANGELOG.md`.
- [ ] There are no seeds, keys or tokens in the code, tests or logs.
