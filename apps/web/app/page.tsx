'use client';
import { useState } from 'react';
import { QueryClient, QueryClientProvider, useQuery, useQueryClient } from '@tanstack/react-query';
import { LoaderCircle } from 'lucide-react';
import { Brand } from '../components/brand';
import { AuthScreen } from '../components/auth';
import { Workspace } from '../components/workspace';
import { readSession, request, messageOf } from '../lib/api';

const sessionKey = ['me'] as const;

export default function Page() {
    const [client] = useState(() => new QueryClient({
        defaultOptions: { queries: { retry: false, staleTime: 0, refetchOnWindowFocus: true } },
    }));
    return <QueryClientProvider client={client}><Root /></QueryClientProvider>;
}

function Root() {
    const client = useQueryClient();
    const me = useQuery({
        queryKey: sessionKey,
        queryFn: ({ signal }) => readSession(signal),
        // A signed-out session is valid data. Do not poll or remount the login form.
        refetchInterval: query => query.state.data ? 15000 : false,
        refetchOnWindowFocus: query => Boolean(query.state.data),
        refetchOnReconnect: query => Boolean(query.state.data),
    });

    async function onAuthenticated() {
        await client.cancelQueries();
        const session = await readSession();
        if (!session) {
            throw new Error('Your session could not be established. Use Sign in to try again.');
        }
        client.removeQueries({ predicate: q => q.queryKey[0] !== 'me' });
        client.setQueryData(sessionKey, session);
    }

    async function onSignOut() {
        await request('/api/auth/sign-out', { method: 'POST', body: '{}' });
        await client.cancelQueries();
        client.removeQueries({ predicate: q => q.queryKey[0] !== 'me' });
        client.setQueryData(sessionKey, null);
    }

    if (me.isPending) {
        return <main className="loading"><Brand /><p><LoaderCircle className="spin" size={18}/> Opening your workspace…</p></main>;
    }
    // A failed background session refresh is not a sign-out and must not unmount an active chat.
    if (me.error && !me.data) {
        return <main className="loading"><Brand /><p role="alert">{messageOf(me.error)}</p><button type="button" className="primary" onClick={() => void me.refetch()}>Try again</button></main>;
    }
    if (!me.data) {
        return <AuthScreen onSuccess={onAuthenticated}/>;
    }
    return <Workspace key={me.data.user.id} session={me.data} onSignOut={onSignOut}/>;
}
