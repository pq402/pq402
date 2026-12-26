import type { Facilitator, MemoryPaymentStore } from "@pq402xyz/sdk";

/** Kept apart from the helpers, and without imports from the app: the mock of its facilitator loads this file. */
export const shared: { facilitator?: Facilitator; payments?: MemoryPaymentStore } = {};
export const facilitatorDouble = { getFacilitator: () => shared.facilitator!, paymentStore: () => shared.payments! };
