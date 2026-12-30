/** The comparison on /quantum. test/home.test.ts checks the sizes against the SDK. */
export const schemeTable = {
  columns: ['Scheme', 'Post-quantum', 'Signature', 'Where it is used'],
  rows: [
    { name: 'Ed25519', standard: 'Elliptic curve, RFC 8032', state: 'today', safe: 'No', size: '64 bytes', sizeNote: '', role: 'Solana’s signature today, including every Mainnet transfer in Bridge Mode' },
    { name: 'ML-DSA-44', standard: 'Lattice, NIST FIPS 204', state: 'today', safe: 'Yes', size: '2,420 bytes', sizeNote: '3,734 in TransactionV2, with its public key', role: 'PQ402’s native payments, not on Mainnet yet, and the first post-quantum scheme in Solana 3.0' },
    { name: 'ML-DSA-65', standard: 'Lattice, NIST FIPS 204', state: 'today', safe: 'Yes', size: '3,309 bytes', sizeNote: '', role: 'PQ402 receipts and webhooks, and payment authorizations in Mainnet Bridge Mode' },
    { name: 'Winternitz OTS', standard: 'Hash-based, one-time keys', state: 'planned', safe: 'Yes, if each key signs once', size: 'Not chosen yet', sizeNote: 'Depends on its parameters', role: 'Planned for Mainnet vaults in v0.13. PQ402 hasn’t built it yet' },
  ],
  note: 'A Winternitz key is safe for one signature. SLH-DSA, the hash-based standard in FIPS 205, builds on Winternitz so that one key can sign many times, with much larger signatures.',
};
