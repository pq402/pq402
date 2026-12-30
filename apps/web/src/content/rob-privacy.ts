import type { RobConfig } from '@/lib/rob-agent/config';

/** What /privacy and /terms say about the game and what can still change before launch, all in one place. Both pages use it only with ROB_AGENT_CONFIG. */
export const GAME = {
  /** The day of the launch, filled in then, such as '9 March 2031'. */
  launched: '30 December 2026' as string | null,
  /** Who hosts the game's server, and for how many days it keeps copies of the disk. */
  host: 'Fly.io', hostCopyDays: 14,
  /** Whose Solana nodes the server uses. */
  nodes: 'Alchemy',
  /** True only in the same deploy that turns the game's chat on. */
  chat: false,
};

/** The day in "Last updated", or null for the one the page has without the game. Both pages are made during the build, so it stops when nobody has filled the day in. */
export function updatedFor(game: RobConfig | null): string | null {
  if (!game || (game.cluster === 'local' && !GAME.launched)) return null;
  if (!GAME.launched) throw new Error('ROB_AGENT_CONFIG is set, but the day of the launch is missing. Fill in `launched` in src/content/rob-privacy.ts.');
  return GAME.launched.replaceAll(' ', '\u00a0');
}
