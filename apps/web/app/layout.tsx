import type { Metadata, Viewport } from 'next';
import './globals.css';
import { themeBootScript } from '../lib/theme-boot';
export const metadata: Metadata = { title: 'DocGround — Answers you can check', description: 'Ask questions about your PDFs. Document answers link to supporting passages.' };
export const viewport: Viewport = { themeColor: [{ media: '(prefers-color-scheme: light)', color: '#ffffff' }, { media: '(prefers-color-scheme: dark)', color: '#141a18' }] };
export default function RootLayout({ children }: {
    children: React.ReactNode;
}) { return <html lang="en" suppressHydrationWarning><head><script dangerouslySetInnerHTML={{ __html: themeBootScript }}/></head><body>{children}</body></html>; }
