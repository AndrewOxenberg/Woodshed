// Sign-in for the shared library (plan §22.3): Google only, invite-only to start (§13.3).
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import type { Session } from '@supabase/supabase-js';
import { supabase } from './client.ts';
import { AccountContext, type Account } from './account.ts';

interface Profile {
  email: string;
  name: string | null;
  role: 'admin' | 'member';
  daily_limit: number;
  blocked: boolean;
}

type Status =
  | { kind: 'loading' }
  | { kind: 'signed-out'; error?: string }
  | { kind: 'not-allowed'; email: string; blocked: boolean }
  | { kind: 'in'; account: Omit<Account, 'refresh' | 'signOut'> };

export default function AuthGate({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<Status>({ kind: 'loading' });
  const [session, setSession] = useState<Session | null | undefined>(undefined);

  useEffect(() => {
    const client = supabase();
    client.auth.getSession().then(({ data }) => setSession(data.session));
    const { data } = client.auth.onAuthStateChange((_event, next) => setSession(next));
    return () => data.subscription.unsubscribe();
  }, []);

  const load = useCallback(async (s: Session | null | undefined) => {
    if (s === undefined) return;
    if (!s) return setStatus({ kind: 'signed-out' });
    const client = supabase();
    const [{ data: profile, error }, member, left] = await Promise.all([
      client.from('profiles').select('email, name, role, daily_limit, blocked').eq('id', s.user.id).maybeSingle(),
      client.rpc('is_member'),
      client.rpc('adds_left'),
    ]);
    if (error) return setStatus({ kind: 'signed-out', error: `Could not check your account. ${error.message}` });
    const p = profile as Profile | null;
    const email = p?.email ?? s.user.email ?? '';
    if (!p || member.data !== true) return setStatus({ kind: 'not-allowed', email, blocked: !!p?.blocked });
    setStatus({
      kind: 'in',
      account: {
        email,
        name: p.name ?? email.split('@')[0],
        admin: p.role === 'admin',
        addsLeft: typeof left.data === 'number' ? left.data : 0,
        dailyLimit: p.daily_limit,
      },
    });
  }, []);

  useEffect(() => {
    void load(session);
  }, [session, load]);

  const signOut = () => void supabase().auth.signOut();

  if (status.kind === 'loading') return <div className="gate"><p className="gate-note" role="status">Checking your account…</p></div>;

  if (status.kind === 'signed-out') {
    return (
      <div className="gate">
        <h1 className="wordmark">Woodshed</h1>
        <p className="tagline">Slow it down, loop it, learn it.</p>
        <button type="button" className="btn btn-primary gate-btn" onClick={() => {
          void supabase().auth.signInWithOAuth({ provider: 'google', options: { redirectTo: `${location.origin}${location.pathname}` } });
        }}>Sign in with Google</button>
        <p className="gate-note">The library is shared by invitation. Sign in with the Google account you were invited with.</p>
        {status.error && <p className="notice notice-error">{status.error}</p>}
      </div>
    );
  }

  if (status.kind === 'not-allowed') {
    return (
      <div className="gate">
        <h1 className="wordmark">Woodshed</h1>
        <p className="gate-note">
          {status.blocked
            ? `The account ${status.email} has been blocked from this library.`
            : `${status.email} is not on the invite list yet. Ask the admin to invite this address, then sign in again.`}
        </p>
        <button type="button" className="btn" onClick={signOut}>Sign out</button>
      </div>
    );
  }

  const account: Account = { ...status.account, refresh: () => void load(session), signOut };
  return <AccountContext.Provider value={account}>{children}</AccountContext.Provider>;
}
