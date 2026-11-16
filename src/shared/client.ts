// The Supabase client for the shared library. Plan §22. Loaded only when sharedOn.
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { supabaseSettings } from './config.ts';

let client: SupabaseClient | null = null;

export function supabase(): SupabaseClient {
  client ??= createClient(supabaseSettings.url, supabaseSettings.key, {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true, flowType: 'pkce' },
  });
  return client;
}

/** The signed-in user's access token, for the import function (§22.3). */
export async function accessToken(): Promise<string | null> {
  const { data } = await supabase().auth.getSession();
  return data.session?.access_token ?? null;
}

/** Turn the database's refusals into sentences. */
export function explain(error: { message?: string; code?: string } | null, fallback: string): Error {
  const msg = error?.message ?? '';
  if (/row-level security/i.test(msg)) {
    return new Error('That is more songs than your account may add in 24 hours. Try again later, or ask the admin for a higher limit.');
  }
  if (/JWT|not authenticated|401/i.test(msg)) return new Error('You are signed out. Sign in again.');
  return new Error(msg ? `${fallback} ${msg}` : fallback);
}
