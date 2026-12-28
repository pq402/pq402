/** pump.fun's pill, redrawn as a small vector: white above, green below, tilted to the right. Only for links to pump.fun. */
export const PumpPill = ({ className }: { className?: string }) => (
  <svg viewBox="0 0 24 24" aria-hidden className={className}>
    <g transform="rotate(45 12 12)">
      <path fill="#f4fbf6" d="M6.2 12V6.8a5.8 5.8 0 0 1 11.6 0V12Z" />
      <path fill="#5fcb88" d="M6.2 12h11.6v5.2a5.8 5.8 0 0 1-11.6 0Z" />
      <path fill="#2f9e5c" d="M15 12h2.8v5.2a5.8 5.8 0 0 1-5.8 5.8c2-1.3 3-3 3-5.8Z" />
      <path fill="#c9dccf" d="M15 12V6.8c0-2.8-1-4.5-3-5.8a5.8 5.8 0 0 1 5.8 5.8V12Z" />
      <path fill="none" stroke="#fff" strokeWidth="1.5" strokeLinecap="round" d="M8.9 14.6v2.8" />
    </g>
  </svg>
);
