'use client';
import { useState } from 'react';
import { themeKey as key } from './theme-boot';

export type ThemeChoice = 'system' | 'light' | 'dark';
function read(): ThemeChoice {
    try { const t = localStorage.getItem(key); return t === 'light' || t === 'dark' ? t : 'system'; } catch { return 'system'; }
}
export function useTheme() {
    const [theme, setState] = useState<ThemeChoice>(() => typeof window === 'undefined' ? 'system' : read());
    function setTheme(next: ThemeChoice) {
        const apply = () => {
            if (next === 'system') delete document.documentElement.dataset.theme;
            else document.documentElement.dataset.theme = next;
            setState(next);
        };
        try { if (next === 'system') localStorage.removeItem(key); else localStorage.setItem(key, next); } catch { /* The choice still applies to this tab. */ }
        const doc = document as Document & { startViewTransition?: (cb: () => void) => unknown };
        if (doc.startViewTransition && !matchMedia('(prefers-reduced-motion: reduce)').matches) doc.startViewTransition(apply);
        else apply();
    }
    return { theme, setTheme };
}
