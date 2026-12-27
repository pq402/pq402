import type { ReadinessReport } from '@/lib/readiness-types';
import data from './readiness-baseline.json';

/** Real `pq402 scan` results, each for one commit. scripts/readiness-baseline.mjs writes the JSON. */
export const baseline = data as unknown as { engine: string; reports: ReadinessReport[] };
