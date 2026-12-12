'use client';
import { useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { FileText, LockKeyhole } from 'lucide-react';
import { Brand } from './brand';
import { request, messageOf } from '../lib/api';
export function AuthScreen({ onSuccess }: {
    onSuccess: () => Promise<unknown>;
}) {
    const [signup, setSignup] = useState(false), [busy, setBusy] = useState(false), [error, setError] = useState('');
    const submitting = useRef(false);
    async function submit(e: FormEvent<HTMLFormElement>) {
        e.preventDefault();
        if (submitting.current) return;
        submitting.current = true;
        setBusy(true);
        setError('');
        const f = new FormData(e.currentTarget);
        try {
            await request('/api/auth/' + (signup ? 'sign-up/email' : 'sign-in/email'), {
                method: 'POST',
                body: JSON.stringify({ email: f.get('email'), password: f.get('password'), ...(signup ? { name: f.get('name') } : {}) }),
            });
            await onSuccess();
        } catch (error) {
            setError(messageOf(error));
        } finally {
            submitting.current = false;
            setBusy(false);
        }
    }
    return <main className="auth-layout">
        <section className="auth-intro">
            <Brand />
            <div className="auth-story">
                <h1>Answers you can check.</h1>
                <p>Ask questions about your PDFs. Every answer points to the exact passage and page it came from.</p>
                <figure className="auth-demo" aria-label="Example of a sourced answer">
                    <div className="demo-q">How much annual leave do I get?</div>
                    <div className="demo-a">24 days of paid annual leave.<sup>1</sup></div>
                    <div className="demo-sheet"><div className="demo-sheet-head"><FileText size={14}/> Employee handbook<span>Page 12</span></div><p>Full-time employees are entitled to <mark>24 days of paid annual leave</mark> in each calendar year, in addition to public holidays.</p></div>
                </figure>
            </div>
            <p className="auth-foot"><LockKeyhole size={14}/> Your documents stay private to your account.</p>
        </section>
        <section className="auth-form-area">
            <div className="mobile-brand"><Brand /></div>
            <div className="auth-form">
                <h2>{signup ? 'Create your account' : 'Sign in'}</h2>
                <p>{signup ? 'Use at least 12 characters for your password.' : 'Welcome back. Pick up where you left off.'}</p>
                <form onSubmit={submit}>
                    {signup && <label>Full name<input name="name" autoComplete="name" required maxLength={100} placeholder="Your name"/></label>}
                    <label>Email<input type="email" name="email" autoComplete="email" required placeholder="you@example.com"/></label>
                    <label>Password<input type="password" name="password" required autoComplete={signup ? 'new-password' : 'current-password'} minLength={signup ? 12 : undefined} maxLength={128} placeholder={signup ? 'At least 12 characters' : 'Your password'}/></label>
                    {error && <div className="notice error" role="alert">{error}</div>}
                    <button type="submit" className="primary auth-submit" disabled={busy}>{busy ? 'Please wait…' : signup ? 'Create account' : 'Sign in'}</button>
                </form>
                <div className="switch-auth">{signup ? 'Already have an account?' : 'New to DocGround?'} <button type="button" className="text-link" disabled={busy} onClick={() => { setSignup(!signup); setError(''); }}>{signup ? 'Sign in' : 'Create an account'}</button></div>
                <p className="privacy-note">Documents are private to your account. Approved external AI services process document content to provide answers.</p>
            </div>
        </section>
    </main>;
}
