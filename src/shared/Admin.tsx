// The admin page (plan §13.3, §22.3): invites, users and their limits, songs, reports.
// The database refuses all of this to non-admins; the page only hides it.
import { useCallback, useEffect, useState } from 'react';
import { supabase, explain } from './client.ts';
import { useAccount } from './account.ts';
import { IconBack } from '../ui/icons.tsx';

interface Invite { email: string; role: 'admin' | 'member'; created_at: string }
interface User { id: string; email: string; name: string | null; role: 'admin' | 'member'; daily_limit: number; blocked: boolean; joined_at: string }
interface Stat { id: string; songs: number; last_day: number }
interface Song { id: string; title: string; artist: string; added_by_name: string | null; added_at: string }
interface Report { id: number; song_id: string; reason: string; created_at: string }

const day = (iso: string) => new Date(iso).toLocaleDateString();

export default function AdminPage() {
  const account = useAccount();
  const [invites, setInvites] = useState<Invite[]>([]);
  const [users, setUsers] = useState<User[]>([]);
  const [stats, setStats] = useState<Record<string, Stat>>({});
  const [songs, setSongs] = useState<Song[]>([]);
  const [reports, setReports] = useState<Report[]>([]);
  const [openSignup, setOpenSignup] = useState(false);
  const [email, setEmail] = useState('');
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    const db = supabase();
    const [i, u, st, s, r, set] = await Promise.all([
      db.from('invites').select('*').order('created_at'),
      db.from('profiles').select('*').order('joined_at'),
      db.rpc('user_stats'),
      db.from('songs').select('id, title, artist, added_by_name, added_at').order('added_at', { ascending: false }).limit(300),
      db.from('reports').select('*').order('created_at', { ascending: false }),
      db.from('settings').select('open_signup').maybeSingle(),
    ]);
    const failed = [i, u, st, s, r, set].find((x) => x.error);
    if (failed?.error) setError(explain(failed.error, 'Could not load the admin page.').message);
    setInvites((i.data ?? []) as Invite[]);
    setUsers((u.data ?? []) as User[]);
    setStats(Object.fromEntries(((st.data ?? []) as Stat[]).map((x) => [x.id, x])));
    setSongs((s.data ?? []) as Song[]);
    setReports((r.data ?? []) as Report[]);
    setOpenSignup(!!(set.data as { open_signup?: boolean } | null)?.open_signup);
  }, []);

  useEffect(() => {
    if (account?.admin) void load();
  }, [account?.admin, load]);

  const run = async (work: PromiseLike<{ error: { message: string } | null }>, what: string) => {
    setError(null);
    const { error: e } = await work;
    if (e) setError(explain(e, what).message);
    await load();
  };

  if (!account?.admin) {
    return (
      <div className="admin">
        <a className="back" href="#/"><IconBack /><span>Library</span></a>
        <p className="gate-note">This page is for the admin.</p>
      </div>
    );
  }

  const db = supabase();
  const title = (id: string) => songs.find((s) => s.id === id)?.title ?? id;

  return (
    <div className="admin">
      <header className="admin-head">
        <a className="back" href="#/"><IconBack /><span>Library</span></a>
        <h1>Admin</h1>
      </header>
      {error && <p className="notice notice-error" role="alert">{error}</p>}

      <section>
        <h2>Invites</h2>
        <p className="hint">Only these Google accounts can sign in{openSignup ? ' (sign-up is open to everyone right now)' : ''}.</p>
        <form className="admin-row" onSubmit={(e) => {
          e.preventDefault();
          const address = email.trim().toLowerCase();
          if (!address.includes('@')) return;
          setEmail('');
          void run(db.from('invites').insert({ email: address }), 'Could not add the invite.');
        }}>
          <input type="email" placeholder="friend@gmail.com" value={email} onChange={(e) => setEmail(e.target.value)} aria-label="Email to invite" />
          <button type="submit" className="btn btn-primary">Invite</button>
        </form>
        <ul className="admin-list">
          {invites.map((inv) => (
            <li key={inv.email}>
              <span>{inv.email}{inv.role === 'admin' ? ' · admin' : ''}</span>
              {inv.email !== account.email && (
                <button type="button" className="btn" onClick={() => void run(db.from('invites').delete().eq('email', inv.email), 'Could not remove the invite.')}>Remove</button>
              )}
            </li>
          ))}
        </ul>
        <label className="check">
          <input type="checkbox" checked={openSignup}
            onChange={(e) => void run(db.from('settings').update({ open_signup: e.target.checked }).eq('id', true), 'Could not change sign-up.')} />
          <span>Let anyone with a Google account in (open sign-up)</span>
        </label>
      </section>

      <section>
        <h2>Users</h2>
        <table className="admin-table">
          <thead><tr><th>Account</th><th>Joined</th><th>Songs</th><th>Last 24 h</th><th>Daily limit</th><th /></tr></thead>
          <tbody>
            {users.map((u) => (
              <tr key={u.id} className={u.blocked ? 'is-blocked' : undefined}>
                <td>{u.name ?? u.email}<br /><small>{u.email}{u.role === 'admin' ? ' · admin' : ''}</small></td>
                <td>{day(u.joined_at)}</td>
                <td>{stats[u.id]?.songs ?? 0}</td>
                <td>{stats[u.id]?.last_day ?? 0}</td>
                <td>
                  {u.role === 'admin' ? 'no limit' : (
                    <input type="number" min={0} max={500} defaultValue={u.daily_limit} aria-label={`Daily limit for ${u.email}`}
                      onBlur={(e) => {
                        const v = Number(e.target.value);
                        if (Number.isInteger(v) && v >= 0 && v !== u.daily_limit) void run(db.from('profiles').update({ daily_limit: v }).eq('id', u.id), 'Could not change the limit.');
                      }} />
                  )}
                </td>
                <td>
                  {u.email !== account.email && (
                    <button type="button" className="btn" onClick={() => void run(db.from('profiles').update({ blocked: !u.blocked }).eq('id', u.id), 'Could not change the block.')}>
                      {u.blocked ? 'Unblock' : 'Block'}
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <section>
        <h2>Reports</h2>
        {!reports.length && <p className="hint">Nothing reported.</p>}
        <ul className="admin-list">
          {reports.map((r) => (
            <li key={r.id}>
              <span><a href={`#/song/${r.song_id}`}>{title(r.song_id)}</a>: {r.reason} <small>({day(r.created_at)})</small></span>
              <span className="admin-actions">
                <button type="button" className="btn" onClick={() => void run(db.from('reports').delete().eq('id', r.id), 'Could not clear the report.')}>Clear</button>
              </span>
            </li>
          ))}
        </ul>
      </section>

      <section>
        <h2>Songs</h2>
        <ul className="admin-list">
          {songs.map((s) => (
            <li key={s.id}>
              <span><a href={`#/song/${s.id}`}>{s.title}</a> {s.artist && `· ${s.artist}`} <small>added by {s.added_by_name ?? 'someone'} on {day(s.added_at)}</small></span>
              <button type="button" className="btn" onClick={() => {
                if (!window.confirm(`Remove "${s.title}" from the library for everyone?`)) return;
                void (async () => {
                  setError(null);
                  const { error: e } = await db.from('songs').delete().eq('id', s.id);
                  if (e) setError(explain(e, 'Could not remove it.').message);
                  else await db.storage.from('songs').remove([`${s.id}/score.gp`, `${s.id}/extras.json`]);
                  await load();
                })();
              }}>Remove</button>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
