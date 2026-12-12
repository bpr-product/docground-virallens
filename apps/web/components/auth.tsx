'use client';
import { useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { ArrowRight, Check, FileText, LockKeyhole, ShieldCheck } from 'lucide-react';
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
    return <main className="auth-layout"><section className="auth-intro"><Brand /><div className="auth-story"><span className="eyebrow inverse"><span className="tiny-dot"/> EVIDENCE-FIRST AI</span><h1>Less searching.<br />More understanding.</h1><p>Turn a pile of documents into answers you can trace back to the original page.</p><div className="auth-example"><div className="example-top"><FileText size={18}/> Employee handbook.pdf <span>Page 12</span></div><div className="example-question">How much annual leave is available?</div><div className="example-answer"><Check size={16}/> 24 days of paid annual leave.<sup>1</sup></div><div className="example-source">[1] Full-time employees are entitled to 24 days of paid annual leave.</div></div><div className="auth-promises"><span><ShieldCheck size={16}/> Source-backed answers</span><span><LockKeyhole size={16}/> Private workspace</span></div></div><div className="auth-foot">Document intelligence, made clear.</div></section><section className="auth-form-area"><div className="mobile-brand"><Brand /></div><div className="auth-form"><span className="eyebrow">YOUR PERSONAL WORKSPACE</span><h2>{signup ? 'Create your account' : 'Welcome back'}</h2><p>{signup ? 'Start asking better questions about your documents.' : 'Sign in to continue exploring your documents.'}</p><form onSubmit={submit}>{signup && <label>Full name<input name="name" autoComplete="name" required maxLength={100} placeholder="Your name"/></label>}<label>Email address<input type="email" name="email" autoComplete="email" required placeholder="you@example.com"/></label><label>Password<input type="password" name="password" required autoComplete={signup ? 'new-password' : 'current-password'} minLength={signup ? 12 : undefined} maxLength={128} placeholder={signup ? 'At least 12 characters' : 'Enter your password'}/></label>{error && <div className="notice error" role="alert">{error}</div>}<button type="submit" className="primary auth-submit" disabled={busy}>{busy ? 'Please wait…' : signup ? 'Create account' : 'Sign in'}<ArrowRight size={18}/></button></form><div className="switch-auth">{signup ? 'Already have an account?' : 'New to DocGround?'} <button type="button" className="text-link" disabled={busy} onClick={() => { setSignup(!signup); setError(''); }}>{signup ? 'Sign in' : 'Create an account'}</button></div><p className="privacy-note"><LockKeyhole size={14}/> Documents are private to your account. Approved external AI services process document content to provide answers.</p></div></section></main>;
}
