'use client';
import { useSyncExternalStore } from 'react';

const QUERY = '(min-width: 900px)';
const subscribe = (listener: () => void) => { const query = matchMedia(QUERY); query.addEventListener('change', listener); return () => query.removeEventListener('change', listener); };
/** Whether the chat and its payments stand side by side, as in AgentChat.module.css. True on the server. */
export const useWide = () => useSyncExternalStore(subscribe, () => matchMedia(QUERY).matches, () => true);
