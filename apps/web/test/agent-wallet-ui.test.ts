import { createElement, type ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { AgentWallet, formatLimit, sameLimit, WALLET_LIMITS, watchAccount } from "@/components/tools/AgentWallet";
import { MAINNET_TOOLS } from "@/lib/agent-chat-rules";
import type { StandardWallet } from "@/lib/wallet-standard";

const address = "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr";
const connected = { name: "Test Wallet", address, signTransaction: async (bytes: Uint8Array) => bytes };
const nothing = () => {};
const base: ComponentProps<typeof AgentWallet> = { available: true, network: "mainnet", onNetwork: nothing, wallet: null, onWallet: nothing, asset: "SOL", onAsset: nothing, limit: 500_000, onLimit: nothing, locked: false };
const show = (props: Partial<typeof base>) => renderToStaticMarkup(createElement(AgentWallet, { ...base, ...props }));

describe("what the strip offers", () => {
  it("puts the visitor's wallet first and the free try second, and says who signs what", () => {
    const html = show({});
    expect(html.indexOf("Connect wallet")).toBeGreaterThan(0);
    expect(html.indexOf("Try it free")).toBeGreaterThan(html.indexOf("Connect wallet"));
    expect(html).toContain("test SOL, no value");
    expect(html).toContain("You approve every payment in your wallet.");
    expect(html).toContain("post-quantum ML-DSA-65 signature goes on the authorization and the receipt");
    expect(html).toContain("settles the transfer with Ed25519");
  });
  it("offers nothing until it knows, and only the free try when Mainnet is off", () => {
    expect(show({ available: null })).not.toMatch(/<button|Connect|free/i);
    for (const network of ["mainnet", "test"] as const) {
      const html = show({ available: false, network });
      expect(html).toContain("Free try.");
      expect(html).toContain("no value");
      expect(html).not.toMatch(/<button|Connect wallet|Ed25519/);
    }
  });
  it("shows the wallet, the asset and the limits", () => {
    const both = { wallet: connected, assets: ["USDC", "SOL"] as const };
    const html = show({ ...both, asset: "USDC", limit: 50_000 });
    expect(html).toContain("Test Wallet");
    expect(html.indexOf("<span>SOL<")).toBeLessThan(html.indexOf("<span>USDC<"));
    expect(html).toContain("Memo…fcHr");
    expect(html).toContain("Disconnect");
    for (const text of ["0.02", "0.05", "0.10"]) expect(html).toContain(`<span>${text}<`);
    for (const text of ["0.0002", "0.0005", "0.001"]) expect(show(both)).toContain(`<span>${text}<`);
    expect(html.match(/checked=""/g)).toHaveLength(2);
  });
  it("with one asset shows its limits, no asset choice and no word of the other", () => {
    for (const props of [{}, { assets: ["SOL"] as const }, { asset: "USDC" as const, limit: 50_000 }]) {
      const html = show({ wallet: connected, ...props });
      expect(html).not.toMatch(/USDC|Pay with/);
      expect(html).toContain("Limit per payment, SOL");
      expect(html.match(/type="radio"/g)).toHaveLength(3);
      expect(html).toMatch(/checked=""[^>]*\/><span>0\.0005</);
    }
    expect(show({})).not.toContain("USDC");
  });
  it("when locked keeps the limit in words and Disconnect, and takes the choices away", () => {
    const html = show({ wallet: connected, locked: true });
    expect(html).toContain("0.0005 SOL");
    expect(html).toContain("Disconnect");
    expect(html).not.toContain('type="radio"');
    expect(show({ network: "test", locked: true })).not.toContain("<button");
  });
  it("never uses the internal network names", () => {
    for (const props of [{}, { wallet: connected }, { network: "test" as const }, { available: false }]) expect(show(props)).not.toMatch(/edgenet|testnet|—/i);
  });
});

describe("limits", () => {
  it("cover the price of every tool in both assets", () => {
    for (const asset of ["SOL", "USDC"] as const) for (const tool of Object.values(MAINNET_TOOLS)) expect(WALLET_LIMITS[asset][0]).toBeGreaterThanOrEqual(tool.price[asset]);
  });
  it("keep their step when the asset changes, and an unknown one becomes the lowest", () => {
    expect(sameLimit(100_000, "USDC", "SOL")).toBe(1_000_000);
    expect(sameLimit(200_000, "SOL", "USDC")).toBe(20_000);
    expect(sameLimit(7, "SOL", "USDC")).toBe(20_000);
    expect(formatLimit(100_000, "USDC")).toBe("0.10");
    expect(formatLimit(200_000, "SOL")).toBe("0.0002");
  });
});

describe("a connected wallet that changes", () => {
  function fake(events?: unknown) {
    let listener: (change: unknown) => void = nothing;
    const off = vi.fn();
    const wallet = { name: "Test", icon: "", chains: ["solana:mainnet"], accounts: [], features: {
      "standard:connect": { connect: async () => ({ accounts: [] }) }, "solana:signTransaction": { signTransaction: async () => [] },
      "standard:events": events ?? { on: (_: string, call: typeof listener) => { listener = call; return off; } },
    } } as unknown as StandardWallet;
    return { wallet, off, change: (change: unknown) => listener(change) };
  }
  it("is let go once, when it disconnects or moves to another account", () => {
    for (const [accounts, words] of [[[], "disconnected"], [[{ address: "Other" }], "changed"]] as const) {
      const { wallet, off, change } = fake(), gone = vi.fn();
      watchAccount(wallet, address, gone);
      change({ accounts });
      change({ accounts });
      expect(gone).toHaveBeenCalledExactlyOnceWith(expect.stringContaining(words));
      expect(off).toHaveBeenCalledOnce();
    }
  });
  it("is let go when it can no longer sign on Mainnet", () => {
    const { wallet, change } = fake(), gone = vi.fn();
    watchAccount(wallet, address, gone);
    (wallet as unknown as { chains: string[] }).chains = ["solana:devnet"];
    change({ chains: wallet.chains });
    expect(gone).toHaveBeenCalledOnce();
  });
  it("stays while its account does, and after the page stops listening", () => {
    const { wallet, change } = fake(), gone = vi.fn();
    const stop = watchAccount(wallet, address, gone);
    change({ accounts: [{ address: "Other" }, { address }] });
    change({ features: {} });
    change(undefined);
    stop();
    change({ accounts: [] });
    expect(gone).not.toHaveBeenCalled();
  });
  it("isn't stopped by a wallet with no events or broken ones", () => {
    for (const events of [{}, { on: () => { throw new Error("broken"); } }, { on: () => undefined }]) expect(() => watchAccount(fake(events).wallet, address, nothing)()).not.toThrow();
  });
});
