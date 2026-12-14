import { createClient } from '@supabase/supabase-js';

const supabaseUrl = import.meta.env.VITE_SB_URL;
const supabaseAnonKey = import.meta.env.VITE_SB_ANON_KEY;

const isMissingConfig = !supabaseUrl || !supabaseAnonKey;

// Supabase consumes the fragment during initialization and reports invites as ordinary sign-ins.
// Keep only the session ID so setup survives a reload or MFA, never a different login.
function passwordLinkSession() {
  const params = new URLSearchParams(window.location.hash.slice(1));
  const type = params.get('type');
  const id = type === 'invite' || type === 'recovery'
    ? readJwtTiming(params.get('access_token')).sessionId : null;
  try {
    if (id) sessionStorage.setItem('nota_password_setup', id);
    return id ?? sessionStorage.getItem('nota_password_setup');
  } catch {
    return id;
  }
}

export const passwordSetupSession = passwordLinkSession();

let supabaseInitError: Error | null = null;
let supabaseClient: ReturnType<typeof createClient> | null = null;

if (isMissingConfig) {
  supabaseInitError = new Error(
    'Supabase credentials are not configured. Set VITE_SB_URL and VITE_SB_ANON_KEY environment variables.'
  );
  console.error(supabaseInitError.message);
} else {
  try {
    supabaseClient = createClient(supabaseUrl, supabaseAnonKey, {
      realtime: {
        heartbeatIntervalMs: 20_000,
      },
    });
  } catch (error) {
    supabaseInitError = error instanceof Error ? error : new Error(String(error));
    console.error('Failed to initialize Supabase client:', supabaseInitError);
  }
}

export function readJwtTiming(token: string | null | undefined): { iat: number | null; exp: number | null; sessionId: string | null } {
  if (!token) return { iat: null, exp: null, sessionId: null };
  try {
    const parts = token.split('.');
    if (parts.length !== 3) return { iat: null, exp: null, sessionId: null };
    const b64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const padded = b64 + '='.repeat((4 - (b64.length % 4)) % 4);
    const parsed = JSON.parse(atob(padded)) as { iat?: unknown; exp?: unknown; session_id?: unknown };
    return {
      iat: typeof parsed.iat === 'number' && Number.isFinite(parsed.iat) ? parsed.iat : null,
      exp: typeof parsed.exp === 'number' && Number.isFinite(parsed.exp) ? parsed.exp : null,
      sessionId: typeof parsed.session_id === 'string' && parsed.session_id.length > 0 ? parsed.session_id : null,
    };
  } catch {
    return { iat: null, exp: null, sessionId: null };
  }
}

export function isJwtValidFor(token: string | null | undefined, minRemainingSec: number): boolean {
  const { exp } = readJwtTiming(token);
  return exp !== null && exp - Date.now() / 1000 > minRemainingSec;
}

export function setRealtimeAuthIfFresh(token: string | null | undefined): boolean {
  if (!supabaseClient || !token || !isJwtValidFor(token, 2)) return false;
  if (supabaseClient.realtime.accessToken !== token) {
    supabaseClient.realtime.setAuth(token);
  }
  return true;
}

export const supabase = supabaseClient as ReturnType<typeof createClient>;
export { supabaseInitError };
