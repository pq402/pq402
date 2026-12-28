import type { ReactNode } from 'react';

/** Plain line icons for the hub's cards, on a 24 unit grid. None is a brand's logo. */
const shapes = {
  agent: <><rect x="4" y="8" width="16" height="11" rx="3" /><path d="M12 8V4M9 12.5v2M15 12.5v2M1.8 12v3M22.2 12v3" /></>,
  route: <><circle cx="5" cy="18.5" r="2.5" /><circle cx="19" cy="5.5" r="2.5" /><path d="M7.5 18.5H15a3.3 3.3 0 0 0 0-6.6H9a3.2 3.2 0 0 1 0-6.4h7.5" /></>,
  layers: <><path d="m12 3 9 4.6-9 4.6-9-4.6Z" /><path d="m3 12.2 9 4.6 9-4.6M3 16.6l9 4.6 9-4.6" /></>,
  plug: <path d="M8.5 3v5M15.5 3v5M5.5 8h13v3.5a6.5 6.5 0 0 1-13 0ZM12 18v3.5" />,
  flask: <path d="M9 3h6M10 3v6l-5.4 9A2 2 0 0 0 6.3 21h11.4a2 2 0 0 0 1.7-3L14 9V3M7.3 15h9.4" />,
  globe: <><circle cx="12" cy="12" r="9" /><path d="M3 12h18M12 3c5 5.3 5 12.7 0 18M12 3c-5 5.3-5 12.7 0 18" /></>,
  capsule: <><rect x="1.8" y="7.5" width="20.4" height="9" rx="4.5" transform="rotate(-45 12 12)" /><path d="m8.8 8.8 6.4 6.4" /></>,
  plus: <path d="M12 3v18M3 12h18" />,
  open: <><rect x="4" y="11" width="16" height="10" rx="2.5" /><path d="M8 11V7.5a4 4 0 0 1 7.7-1.5" /></>,
  block: <><path d="m12 2.5 8.3 4.75v9.5L12 21.5l-8.3-4.75v-9.5Z" /><path d="m3.7 7.25 8.3 4.75 8.3-4.75M12 12v9.5" /></>,
  receipt: <><path d="M5 3h14v18l-3.5-2.3L12 21l-3.5-2.3L5 21Z" /><path d="m8.8 10.5 2.3 2.3 4.3-4.5" /></>,
  link: <path d="M10 14.2a4.3 4.3 0 0 0 6.3.4l3-3a4.3 4.3 0 0 0-6.1-6.1l-1.3 1.3M14 9.8a4.3 4.3 0 0 0-6.3-.4l-3 3a4.3 4.3 0 0 0 6.1 6.1l1.3-1.3" />,
} satisfies Record<string, ReactNode>;
export type HubIconName = keyof typeof shapes;

export const HubIcon = ({ name }: { name: HubIconName }) => (
  <svg viewBox="0 0 24 24" width="24" height="24" aria-hidden fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">{shapes[name]}</svg>
);
