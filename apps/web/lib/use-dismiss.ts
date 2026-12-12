import { useEffect, useRef } from 'react';

/** Close a popover on outside press or Escape. Escape is handled in the capture phase
 * so a popover closes before any panel behind it (such as the evidence inspector). */
export function useDismiss<T extends HTMLElement>(open: boolean, close: () => void) {
    const ref = useRef<T>(null);
    const latest = useRef(close);
    latest.current = close;
    useEffect(() => {
        if (!open) return;
        const press = (event: PointerEvent) => { if (ref.current && event.target instanceof Node && !ref.current.contains(event.target)) latest.current(); };
        const key = (event: KeyboardEvent) => { if (event.key === 'Escape') { event.stopPropagation(); latest.current(); } };
        document.addEventListener('pointerdown', press);
        document.addEventListener('keydown', key, true);
        return () => { document.removeEventListener('pointerdown', press); document.removeEventListener('keydown', key, true); };
    }, [open]);
    return ref;
}
