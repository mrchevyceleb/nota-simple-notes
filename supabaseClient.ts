import { createClient } from '@supabase/supabase-js';

// IMPORTANT: Replace with your Supabase project's URL and anon key.
// You can find these in your Supabase project settings under "API".
// FIX: Explicitly type as string to prevent TypeScript from inferring a literal type, which causes comparison errors below.
const supabaseUrl: string = 'https://supabase.example.com';
// FIX: Explicitly type as string to prevent TypeScript from inferring a literal type, which causes comparison errors below.
const supabaseAnonKey: string = 'REDACTED';

if (!supabaseUrl || supabaseUrl === 'YOUR_SUPABASE_URL' || !supabaseAnonKey || supabaseAnonKey === 'YOUR_SUPABASE_ANON_KEY') {
    const warningStyle = 'color: red; font-size: 16px; font-weight: bold;';
    console.warn('%cSupabase credentials are not set!', warningStyle);
    console.warn('Please open `supabaseClient.ts` and replace the placeholder values with your actual Supabase URL and anon key.');
}

export const supabase = createClient(supabaseUrl, supabaseAnonKey);