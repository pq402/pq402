import nacl from "tweetnacl";

export const MAX_PACKET_SIZE = 1232;
export const check = (message: Uint8Array, signature: Uint8Array, key: Uint8Array) => nacl.sign.detached.verify(message, signature, key);
