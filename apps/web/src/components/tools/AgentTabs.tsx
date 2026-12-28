'use client';
import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { AgentChat } from './AgentChat';
import { AgentSession } from './AgentSession';
import { AgentTool } from './AgentTool';
import css from './AgentSession.module.css';

const TABS = [{ id: 'chat', label: 'Chat' }, { id: 'limits', label: 'Spending limits' }, { id: 'session', label: 'Prepaid sessions' }] as const;
type Tab = (typeof TABS)[number]['id'];

/** Every panel stays mounted, so switching tabs doesn't lose a conversation, a signed limit or an open session. `/agent#limits` and `/agent#session` open the others. */
export function AgentTabs() {
  const [tab, setTab] = useState<Tab>('chat');
  const list = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const read = () => { const id = location.hash.slice(1); if (TABS.some((one) => one.id === id)) setTab(id as Tab); };
    read();
    addEventListener('hashchange', read);
    return () => removeEventListener('hashchange', read);
  }, []);

  function choose(next: Tab) {
    setTab(next);
    history.replaceState(history.state, '', next === 'chat' ? location.pathname + location.search : `#${next}`);
  }
  function move(event: KeyboardEvent) {
    const at = TABS.findIndex(({ id }) => id === tab);
    const to = { ArrowRight: (at + 1) % TABS.length, ArrowLeft: (at + TABS.length - 1) % TABS.length, Home: 0, End: TABS.length - 1 }[event.key];
    if (to === undefined) return;
    event.preventDefault();
    choose(TABS[to]!.id);
    list.current?.querySelectorAll<HTMLButtonElement>('[role=tab]')[to]?.focus();
  }

  return (
    <div>
      <div ref={list} role="tablist" aria-label="Agent payment tools" className={css.tabs} onKeyDown={move}>
        {TABS.map(({ id, label }) => (
          <button key={id} type="button" role="tab" id={`tab-${id}`} aria-controls={`panel-${id}`} aria-selected={tab === id} tabIndex={tab === id ? 0 : -1} onClick={() => choose(id)}>{label}</button>
        ))}
      </div>
      <div role="tabpanel" id="panel-chat" aria-labelledby="tab-chat" hidden={tab !== 'chat'}><AgentChat /></div>
      <div role="tabpanel" id="panel-limits" aria-labelledby="tab-limits" hidden={tab !== 'limits'}><AgentTool /></div>
      <div role="tabpanel" id="panel-session" aria-labelledby="tab-session" hidden={tab !== 'session'}><AgentSession /></div>
    </div>
  );
}
