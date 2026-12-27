use solana_packet::PACKET_DATA_SIZE;
use solana_sdk_ids::ed25519_program;

/// 1232 bytes: a number in a comment is not a finding.
pub fn chunk(tx_size: usize) -> usize {
    PACKET_DATA_SIZE.saturating_sub(tx_size)
}

pub fn is_v1(prefix: u8) -> bool {
    match prefix {
        0x81 => true,
        _ => false,
    }
}

pub fn is_check(program_id: &[u8; 32]) -> bool {
    program_id == ed25519_program::ID.as_array()
}

pub fn wallet_signed(signature: &Signature, pubkey: &Pubkey, message: &[u8]) -> bool {
    signature.verify(pubkey.as_ref(), message)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fits() {
        assert!(chunk(0) <= PACKET_DATA_SIZE);
    }
}
