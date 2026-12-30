/** Answers in the chat of a local run, so that no model is called and nothing is paid. It takes the first address and the first amount it finds. */
type Block = { type: string; text?: string; content?: unknown };
type Request = { model: string; messages: { role: string; content: string | Block[] }[]; tool_choice?: { type: string } };

export async function standIn(request: Request): Promise<never> {
  const last = request.messages.at(-1)!, blocks = typeof last.content === 'string' ? [{ type: 'text', text: last.content }] : last.content;
  const said = blocks.map(({ text }) => text ?? '').join(' '), result = blocks.find(({ type }) => type === 'tool_result');
  const to = /[1-9A-HJ-NP-Za-km-z]{32,44}/.exec(said)?.[0], sol = /\d+(\.\d{1,9})?(?=\s*(test )?sol\b)/i.exec(said)?.[0] ?? '1';
  await new Promise((resolve) => { setTimeout(resolve, 900); });
  const words = (text: string) => answer([{ type: 'text', text, citations: null }], 'end_turn');
  if (result) {
    const told = JSON.parse(String(result.content)) as { result: string; reason: string };
    return words(told.result === 'paid' ? 'Done. The payment went through.' : told.result === 'refused' ? `I tried, and the chain said no. ${told.reason}` : `That didn’t work. ${told.reason}`);
  }
  if (to && request.tool_choice?.type !== 'none') return answer([{ type: 'tool_use', id: `t${Date.now()}`, name: 'pay', input: { to, sol } }], 'tool_use');
  if (/\b(sol|pay|send|money)\b/i.test(said)) return words('Happy to try. Which Solana address should I pay, and how much?');
  return words('I can pay test SOL from my own vault. My owner’s rules are in the program that holds it, so I can only try and tell you what the chain said.');

  function answer(content: object[], stop_reason: string): never {
    return { model: request.model, content, stop_reason, usage: { input_tokens: 900, output_tokens: 120, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 } } as never;
  }
}
