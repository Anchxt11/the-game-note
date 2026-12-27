import { useCallback, useEffect, useMemo, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import { Element } from '../types';
import { ipcService, PersonHere } from '../services/ipc';

/** Without a click or a key for this long, somebody isn't working on their card any more. */
const IDLE_MS = 5 * 60 * 1000;

const useIsIdle = (): boolean => {
  const [isIdle, setIsIdle] = useState(false);
  useEffect(() => {
    let last = Date.now();
    const onUse = () => { last = Date.now(); setIsIdle(false); };
    const events = ['pointerdown', 'pointermove', 'keydown', 'wheel'];
    events.forEach((e) => window.addEventListener(e, onUse, { capture: true, passive: true }));
    const timer = setInterval(() => { if (Date.now() - last > IDLE_MS) setIsIdle(true); }, 15000);
    return () => {
      events.forEach((e) => window.removeEventListener(e, onUse, { capture: true }));
      clearInterval(timer);
    };
  }, []);
  return isIdle;
};

/** The card on this board that stands for where `person` is. */
const cardFor = (person: PersonHere, elements: Element[]): Element | undefined => {
  const { card, inside_board: inside } = person;
  const found = inside
    ? elements.find((el) => el.element_type === 'nested_board' && (el.id === inside || el.content?.target_board_id === inside))
    : elements.find((el) => el.id === card);
  const columnId = found?.style?.parent_column_id;
  const column = columnId ? elements.find((el) => el.id === columnId) : undefined;
  return column?.style?.is_collapsed ? column : found;
};

/**
 * Tells the others which card this person is on, and returns who is on which card here:
 * names by card id.
 */
export const usePresence = (boardId: string, cardId: string | null, elements: Element[]): Record<string, string[]> => {
  const [people, setPeople] = useState<PersonHere[]>([]);
  const isIdle = useIsIdle();

  useEffect(() => {
    ipcService.setWhereabouts(isIdle ? null : boardId, isIdle ? null : cardId).catch((e) => console.warn('Presence:', e));
  }, [boardId, cardId, isIdle]);

  const load = useCallback(() => ipcService.getPeopleHere(boardId), [boardId]);
  useEffect(() => {
    let current = true;
    const refresh = () => {
      load().then((found) => { if (current) setPeople(found); }).catch((e) => console.warn('Presence:', e));
    };
    setPeople([]);
    refresh();
    const unlisten = listen('presence-changed', refresh);
    return () => { current = false; unlisten.then((stop) => stop()); };
  }, [load]);

  return useMemo(() => {
    const pins: Record<string, string[]> = {};
    for (const person of people) {
      const id = cardFor(person, elements)?.id;
      if (id && !pins[id]?.includes(person.name)) (pins[id] ||= []).push(person.name);
    }
    return pins;
  }, [people, elements]);
};
