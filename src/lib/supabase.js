import { createBrowserClient } from '@supabase/ssr';

const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL;
const SUPABASE_ANON_KEY = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

// One sign-in for every DOG PPL app. The session lives in a cookie shared by
// all *.dogppl.co sites (Den, Dispatch, Boneyard, Fetch), not per-site storage.
// On localhost there is no shared domain, so it stays a normal cookie.
const onDogppl = typeof window !== 'undefined' && window.location.hostname.endsWith('dogppl.co');

export const supabase = SUPABASE_URL && SUPABASE_ANON_KEY
  ? createBrowserClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
      cookieOptions: { domain: onDogppl ? '.dogppl.co' : undefined, path: '/', sameSite: 'lax' },
    })
  : null;
