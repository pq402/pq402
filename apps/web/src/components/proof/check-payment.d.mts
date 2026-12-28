import type { ProofRecord } from '@/content/proof';

type Sdk = typeof import('@pq402xyz/sdk');
export type ProofCheck = { id: string; name: string; ok: boolean };
export function checkPayment(record: ProofRecord, sdk: Sdk): ProofCheck[];
export function changeOneByte(record: ProofRecord, sdk: Sdk): ProofRecord;
