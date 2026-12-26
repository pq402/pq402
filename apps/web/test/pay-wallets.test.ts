import { describe, expect, it, vi } from "vitest";
import { canPay, connectWallet, walletIcon, watchWallets, WalletError, type StandardWallet } from "@/lib/wallet-standard";

const account = { address: "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr", chains: ["solana:mainnet"], features: ["solana:signTransaction"] };
function wallet(name = "Test Wallet", changes: Record<string, unknown> = {}): StandardWallet {
  return {
    name, icon: "data:image/png;base64,AAAA", chains: ["solana:mainnet"], accounts: [],
    features: { "standard:connect": { connect: async () => ({ accounts: [account] }) }, "solana:signTransaction": { supportedTransactionVersions: ["legacy", 0], signTransaction: async ({ transaction }: { transaction: Uint8Array }) => [{ signedTransaction: transaction }] }, ...changes },
  } as unknown as StandardWallet;
}
/** What a wallet's own script does. */
function announce(target: EventTarget, item: unknown) {
  const callback = ({ register }: { register: (...wallets: unknown[]) => () => void }) => register(item);
  target.addEventListener("wallet-standard:app-ready", (event) => callback((event as CustomEvent).detail));
  target.dispatchEvent(new CustomEvent("wallet-standard:register-wallet", { detail: callback }));
}

describe("finding wallets", () => {
  it("finds one that loaded first, one that loads later, and none twice", () => {
    const target = new EventTarget(), seen = vi.fn(), early = wallet("Early"), late = wallet("Late");
    announce(target, early);
    const stop = watchWallets(seen, target);
    expect(seen).toHaveBeenLastCalledWith([early]);
    announce(target, late);
    expect(seen).toHaveBeenLastCalledWith([early, late]);
    announce(target, late);
    expect(seen).toHaveBeenLastCalledWith([early, late]);
    stop();
    announce(target, wallet("After"));
    expect(seen).toHaveBeenLastCalledWith([early, late]);
  });
  it("reports that there is none, and that one went away", () => {
    const target = new EventTarget(), seen = vi.fn();
    watchWallets(seen, target);
    expect(seen).toHaveBeenLastCalledWith([]);
    let remove = () => {};
    target.dispatchEvent(new CustomEvent("wallet-standard:register-wallet", { detail: (api: { register: (item: unknown) => () => void }) => { remove = api.register(wallet()); } }));
    expect(seen.mock.lastCall![0]).toHaveLength(1);
    remove();
    expect(seen).toHaveBeenLastCalledWith([]);
  });
  it("isn't stopped by a broken wallet", () => {
    const target = new EventTarget(), seen = vi.fn();
    watchWallets(seen, target);
    target.dispatchEvent(new CustomEvent("wallet-standard:register-wallet", { detail: () => { throw new Error("broken"); } }));
    target.dispatchEvent(new CustomEvent("wallet-standard:register-wallet", { detail: "nonsense" }));
    announce(target, null);
    announce(target, wallet("Fine"));
    expect(seen.mock.lastCall![0]).toHaveLength(1);
  });
  it("offers only wallets that can sign a legacy Mainnet transaction", () => {
    expect(canPay(wallet())).toBe(true);
    expect(canPay({ ...wallet(), chains: ["solana:devnet"] })).toBe(false);
    expect(canPay({ ...wallet(), chains: ["eip155:1"] })).toBe(false);
    expect(canPay(wallet("x", { "solana:signTransaction": undefined }))).toBe(false);
    expect(canPay(wallet("x", { "solana:signTransaction": { supportedTransactionVersions: [0], signTransaction: async () => [] } }))).toBe(false);
  });
  it("shows only inline icons", () => {
    expect(walletIcon(wallet())).toMatch(/^data:image\/png/);
    for (const icon of ["https://example.com/i.png", "data:text/html;base64,AAAA", "javascript:alert(1)", undefined]) expect(walletIcon({ ...wallet(), icon: icon as string })).toBeNull();
  });
});

describe("using a wallet", () => {
  it("signs with the Mainnet account and copies the bytes", async () => {
    const sign = vi.fn(async ({ transaction }: { transaction: Uint8Array }) => [{ signedTransaction: transaction }]);
    const connected = await connectWallet(wallet("Test", { "solana:signTransaction": { signTransaction: sign } }));
    const bytes = Uint8Array.of(1, 2, 3), signed = await connected.signTransaction(bytes);
    expect(connected.address).toBe(account.address);
    expect(signed).toEqual(bytes);
    expect(signed).not.toBe(bytes);
    expect(sign).toHaveBeenCalledWith({ account, transaction: bytes, chain: "solana:mainnet" });
  });
  it("tells a refusal by the person from a failure, and never passes the wallet's own words on", async () => {
    const failing = (error: unknown) => connectWallet(wallet("Test", { "standard:connect": { connect: async () => { throw error; } } })).catch((caught: WalletError) => caught);
    expect(await failing({ code: 4001, message: "x" })).toMatchObject({ code: "rejected" });
    expect(await failing(new Error("User rejected the request."))).toMatchObject({ code: "rejected" });
    const failed = (await failing(new Error("https://rpc.example.com/secret"))) as WalletError;
    expect(failed.code).toBe("failed");
    expect(failed.message).not.toContain("secret");
  });
  it("needs a Mainnet account that can sign", async () => {
    for (const accounts of [[], [{ ...account, chains: ["solana:devnet"] }], [{ ...account, features: ["solana:signMessage"] }], undefined]) {
      await expect(connectWallet(wallet("Test", { "standard:connect": { connect: async () => ({ accounts }) } }))).rejects.toMatchObject({ code: "no_account" });
    }
  });
  it("refuses an answer without a transaction", async () => {
    for (const answer of [[], [{}], [{ signedTransaction: "base64" }]]) {
      const connected = await connectWallet(wallet("Test", { "solana:signTransaction": { signTransaction: async () => answer } }));
      await expect(connected.signTransaction(Uint8Array.of(1))).rejects.toMatchObject({ code: "failed" });
    }
  });
});
