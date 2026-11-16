// npm test (offline). The shared library's database rules (plan §22.2), in PGlite: real Postgres
// in Node, with small stand-ins for the parts of Supabase the schema leans on (auth.users,
// auth.uid(), the authenticated role, storage tables).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';

const SCHEMA = join(dirname(fileURLToPath(import.meta.url)), '..', 'supabase', 'schema.sql');

const SUPABASE_STANDINS = `
  create schema auth;
  create table auth.users (id uuid primary key, email text not null, raw_user_meta_data jsonb not null default '{}');
  create function auth.uid() returns uuid language sql stable as $$
    select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
  $$;
  create role authenticated nologin;
  create schema storage;
  create table storage.buckets (id text primary key, name text, public boolean);
  create table storage.objects (
    id uuid primary key default gen_random_uuid(), bucket_id text, name text, owner uuid default auth.uid()
  );
  alter table storage.objects enable row level security;
  grant usage on schema public, auth, storage to authenticated;
  grant select, insert, delete on storage.objects to authenticated;
  grant execute on function auth.uid() to authenticated;
`;

const ID = {
  andrew: '00000000-0000-0000-0000-00000000000a',
  friend: '00000000-0000-0000-0000-00000000000f',
  stranger: '00000000-0000-0000-0000-000000000005',
};

async function setup() {
  const db = new PGlite();
  await db.exec(SUPABASE_STANDINS);
  await db.exec(await readFile(SCHEMA, 'utf8'));
  await db.exec(`insert into public.invites (email, role) values ('andrew@example.com', 'admin'), ('friend@example.com', 'member')`);
  for (const [who, uid] of Object.entries(ID)) {
    await db.query(`insert into auth.users (id, email, raw_user_meta_data) values ($1, $2, $3)`,
      [uid, `${who}@example.com`, JSON.stringify({ full_name: who[0].toUpperCase() + who.slice(1) })]);
  }
  /** Run sql as a signed-in user, the way Supabase's API does. */
  const as = async (who, sql, params = []) => {
    await db.exec(`set role authenticated; select set_config('request.jwt.claim.sub', '${ID[who]}', false);`);
    try {
      return await db.query(sql, params);
    } finally {
      await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false);`);
    }
  };
  const song = (n) => [`file-song-${n}`, 'file', `Song ${n}`, 1, '{"guitar":[0],"bass":[],"drums":[],"other":[]}', 'Guitar Pro'];
  const add = (who, n) => as(who,
    `insert into public.songs (id, kind, title, tracks, instruments, format) values ($1, $2, $3, $4, $5::jsonb, $6)`, song(n));
  const one = async (who, sql) => (await as(who, sql)).rows[0];
  return { db, as, add, one };
}

test('shared library: a new sign-in gets a profile, roles come from the invite', async () => {
  const { db } = await setup();
  const { rows } = await db.query(`select email, name, role from public.profiles order by email`);
  assert.deepEqual(rows, [
    { email: 'andrew@example.com', name: 'Andrew', role: 'admin' },
    { email: 'friend@example.com', name: 'Friend', role: 'member' },
    { email: 'stranger@example.com', name: 'Stranger', role: 'member' },
  ]);
});

test('shared library: five adds in 24 hours, the sixth refused, a day later five again', async () => {
  const { db, as, add, one } = await setup();
  assert.equal((await one('friend', 'select public.adds_left() as n')).n, 5);
  for (let n = 1; n <= 5; n++) await add('friend', n);
  await assert.rejects(add('friend', 6), /row-level security/);
  assert.equal((await one('friend', 'select public.adds_left() as n')).n, 0);
  // Who added it is stamped by the database, not trusted from the page.
  assert.deepEqual((await as('friend', `select added_by_name from public.songs where id = 'file-song-1'`)).rows, [{ added_by_name: 'Friend' }]);
  await db.exec(`update public.songs set added_at = now() - interval '25 hours'`);
  assert.equal((await one('friend', 'select public.adds_left() as n')).n, 5);
  await add('friend', 6);
});

test('shared library: strangers and blocked accounts see and add nothing', async () => {
  const { as, add, one } = await setup();
  await add('friend', 1);
  assert.equal((await as('stranger', 'select id from public.songs')).rows.length, 0);
  await assert.rejects(add('stranger', 2), /row-level security/);
  assert.equal((await one('stranger', 'select public.is_member() as m')).m, false);
  await as('andrew', `update public.profiles set blocked = true where email = 'friend@example.com'`);
  assert.equal((await as('friend', 'select id from public.songs')).rows.length, 0);
  await assert.rejects(add('friend', 3), /row-level security/);
});

test('shared library: an invite added later lets an account in', async () => {
  const { as, one } = await setup();
  await as('andrew', `insert into public.invites (email) values ('stranger@example.com')`);
  assert.equal((await one('stranger', 'select public.is_member() as m')).m, true);
});

test('shared library: members cannot raise their own limit or invite; the admin can', async () => {
  const { db, as, add, one } = await setup();
  const r = await as('friend', `update public.profiles set daily_limit = 100 where email = 'friend@example.com'`);
  assert.equal(r.affectedRows, 0);
  await assert.rejects(as('friend', `insert into public.invites (email) values ('pal@example.com')`), /row-level security/);
  await as('andrew', `update public.profiles set daily_limit = 7 where email = 'friend@example.com'`);
  assert.equal((await one('friend', 'select public.adds_left() as n')).n, 7);
  const stats = (await as('andrew', 'select count(*)::int as n from public.user_stats()')).rows[0].n;
  assert.equal(stats, 3);
  assert.equal((await as('friend', 'select count(*)::int as n from public.user_stats()')).rows[0].n, 0);
  for (let n = 1; n <= 8; n++) await add('andrew', n); // admin: no limit
  assert.equal((await db.query('select count(*)::int as n from public.songs')).rows[0].n, 8);
});

test('shared library: one row per song id; only the admin removes', async () => {
  const { as, add } = await setup();
  await add('friend', 1);
  await assert.rejects(add('andrew', 1), /duplicate key/);
  assert.equal((await as('friend', `delete from public.songs where id = 'file-song-1'`)).affectedRows, 0);
  assert.equal((await as('andrew', `delete from public.songs where id = 'file-song-1'`)).affectedRows, 1);
});

test('shared library: song files follow the same rules', async () => {
  const { as } = await setup();
  await as('friend', `insert into storage.objects (bucket_id, name) values ('songs', 'file-song-1/score.gp')`);
  await assert.rejects(as('stranger', `insert into storage.objects (bucket_id, name) values ('songs', 'x/score.gp')`), /row-level security/);
  assert.equal((await as('friend', `select name from storage.objects`)).rows.length, 1);
  assert.equal((await as('stranger', `select name from storage.objects`)).rows.length, 0);
});

test('import function: only signed-in members with adds left, when the shared library is on', async () => {
  const { memberCheck } = await import('../server/songsterr-handler.mjs');
  const env = { SUPABASE_URL: 'https://x.supabase.co', SUPABASE_ANON_KEY: 'anon' };
  const reply = (status, body) => async () => new Response(JSON.stringify(body), { status });
  const req = (auth) => ({ headers: auth ? { authorization: auth } : {} });
  assert.equal(await memberCheck(req(), {}, reply(200, true)), null, 'off without settings');
  assert.equal((await memberCheck(req(), env, reply(200, true)))[0], 401, 'no sign-in');
  assert.equal((await memberCheck(req('Bearer old'), env, reply(401, { message: 'JWT expired' })))[0], 401, 'stale sign-in');
  assert.equal((await memberCheck(req('Bearer ok'), env, reply(200, false)))[0], 403, 'no adds left');
  assert.equal(await memberCheck(req('Bearer ok'), env, reply(200, true)), null, 'allowed');
  assert.equal((await memberCheck(req('Bearer ok'), env, async () => { throw new Error('down'); }))[0], 503, 'unreachable');
  let asked;
  await memberCheck(req('Bearer tok'), env, async (url, init) => { asked = { url, init }; return new Response('true'); });
  assert.equal(asked.url, 'https://x.supabase.co/rest/v1/rpc/can_add');
  assert.equal(asked.init.headers.Authorization, 'Bearer tok');
});
