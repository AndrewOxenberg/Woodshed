// Is the shared library switched on? Plan §22.1. Kept free of imports so checking it never
// loads the Supabase client into a build that doesn't use it.

const url = import.meta.env.VITE_SUPABASE_URL as string | undefined;
const key = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined;

/** The hosted build with Supabase settings. The local copy (npm run dev) keeps its disk library. */
export const sharedOn = !import.meta.env.DEV && !!url && !!key;

export const supabaseSettings = { url: url ?? '', key: key ?? '' };
