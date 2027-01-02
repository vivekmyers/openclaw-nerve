import { useEffect, type RefObject } from 'react';

/**
 * A press outside the page of a task puts it away. The page stands over the board on the right, so
 * what is outside it is the lanes, the graph and the tools — a press anywhere there closes it, the
 * way the Back button does.
 *
 * A press on a card is left alone: a card opens its own task, so pressing one moves the page
 * rather than closing it. A menu, a list or a window opened from the page is left alone too, since
 * it stands over the board without being a press outside the page.
 */
export function useCloseAside(aside: RefObject<HTMLElement | null>, open: boolean, onClose: () => void): void {
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      if (aside.current?.contains(target)) return;
      // A card opens the task it stands for: it moves the page, it does not put it away
      if (target.closest('[data-card]')) return;
      // A menu, list, or window that came from the page stands outside it in the DOM
      if (target.closest('[role="listbox"], [role="dialog"], [role="alertdialog"], [data-slot="dialog-content"], [data-slot="dialog-overlay"], [data-radix-popper-content-wrapper]')) return;
      onClose();
    };
    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, [aside, open, onClose]);
}
