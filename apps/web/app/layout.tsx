import type { Metadata } from 'next';
import './globals.css';
export const metadata: Metadata = { title: 'DocGround — Your documents, understood.', description: 'A private, evidence-first workspace for your documents.' };
export default function RootLayout({ children }: {
    children: React.ReactNode;
}) { return <html lang="en"><body>{children}</body></html>; }
