'use client';

import { useEffect, useState } from 'react';
import { DotArt } from '../dot-matrix/DotArt';
import { hexvault, hexvaultAt } from '../dot-matrix/art/hexvault';

/** Keeps the visitor's own time. With reduced motion it has no second hand and moves once a minute. */
export function Clock() {
  const [rows, setRows] = useState(hexvault);

  useEffect(() => {
    const query = matchMedia('(prefers-reduced-motion: reduce)');
    let timer = 0;
    const tick = () => {
      clearTimeout(timer);
      const now = new Date(), step = query.matches ? 60_000 : 1000;
      setRows(hexvaultAt(now.getHours(), now.getMinutes(), query.matches ? undefined : now.getSeconds()));
      // Aims just past the next second, so a timer that fires early never shows the same one twice.
      timer = window.setTimeout(tick, step - (now.getTime() % step) + 10);
    };
    tick();
    query.addEventListener('change', tick);
    return () => { clearTimeout(timer); query.removeEventListener('change', tick); };
  }, []);

  return <DotArt rows={rows} pitch={10} />;
}
