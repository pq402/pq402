import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { AgentChatView } from "@/components/tools/AgentChat";
import type { ChatState, Entry } from "@/lib/agent-chat-rules";
import { createChatEngine } from "@/lib/agent-chat-client";

let state: "up" | "ended" = "ended";
vi.mock("@/lib/test-network-client", async (original) => ({ ...(await original<object>()), useTestNetwork: () => ({ state, mainnet: false }) }));

const engine = createChatEngine();
const show = (change: Partial<ChatState>) => renderToStaticMarkup(createElement(AgentChatView, { state: { ...engine.getState(), chat: true, network: "test", mainnet: false, ...change }, engine, build: () => "buy.mts" }));
const FORM = /type="radio"|<textarea|<input|aria-disabled|See a payment refused|buy\.mts|Budget left/;

it("with test SOL over and Mainnet off there is no form, no task and no code to buy with", () => {
  state = "ended";
  const html = show({});
  expect(html).not.toMatch(FORM);
  expect(html).toContain("The agent can’t pay for a task right now");
  expect(html).toContain('href="/proof"');
});
it("still shows what was paid before", () => {
  state = "ended";
  const said: Entry = { id: "a", kind: "agent", by: "preset", text: "An earlier answer" };
  const html = show({ entries: [said] });
  expect(html).toContain("An earlier answer");
  expect(html).toContain("The agent can’t pay for a task right now");
  expect(html).not.toMatch(/type="radio"|<textarea|See a payment refused/);
});
it("asks for a wallet instead when Mainnet is on", () => {
  state = "ended";
  const html = show({ mainnet: true });
  expect(html).toContain("pay from your own wallet on Mainnet");
  expect(html).toContain("Connect wallet");
  expect(html).not.toMatch(/type="radio"|See a payment refused/);
});
it("has everything while the network runs, and tasks on Mainnet afterwards", () => {
  state = "up";
  expect(show({})).toMatch(/See a payment refused/);
  state = "ended";
  const html = show({ mainnet: true, network: "mainnet" });
  expect(html).toContain("Suggested tasks");
  expect(html).not.toContain("can’t pay for a task");
});
