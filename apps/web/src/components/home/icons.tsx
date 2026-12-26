/** 16px line icons for the product cards. */
const Icon = ({ d }: { d: string }) => <svg viewBox="0 0 16 16" aria-hidden width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" strokeLinejoin="round"><path d={d} /></svg>;
export const Check = () => <Icon d="M8 1.5a6.5 6.5 0 1 0 .01 0M5.2 8.2l2 2 3.7-4.2" />;
export const Stop = () => <Icon d="M8 1.5a6.5 6.5 0 1 0 .01 0M3.5 3.5l9 9" />;
export const Lock = () => <Icon d="M3.5 7h9v6.5h-9ZM5.5 7V5a2.5 2.5 0 0 1 5 0v2M8 9.5v1.5" />;
export const Unlock = () => <Icon d="M3.5 7h9v6.5h-9ZM5.5 7V4.5a2.5 2.5 0 0 1 4.8-1M8 9.5v1.5" />;
