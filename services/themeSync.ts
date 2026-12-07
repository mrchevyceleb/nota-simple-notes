import { supabase } from '../supabaseClient';
import { sanitizeThemeConfig } from '../themes/engine';
import { ThemeConfig } from '../themes/types';

export interface RemoteThemePreference {
  config: ThemeConfig;
  updatedAt: string;
}

export type FetchRemoteThemeResult =
  | { status: 'ok'; pref: RemoteThemePreference }
  | { status: 'missing' }
  | { status: 'error' };

export async function fetchRemoteThemeConfig(
  userId: string
): Promise<FetchRemoteThemeResult> {
  if (!supabase || !userId) return { status: 'error' };
  try {
    const { data, error } = await supabase
      .from('user_preferences')
      .select('theme_config, updated_at')
      .eq('user_id', userId)
      .maybeSingle();

    if (error) {
      return { status: 'error' };
    }
    if (!data) {
      return { status: 'missing' };
    }

    const row = data as { theme_config?: unknown; updated_at?: string };
    const sanitized = sanitizeThemeConfig(row.theme_config);
    if (!sanitized) return { status: 'missing' };

    const updatedAt = typeof row.updated_at === 'string' ? row.updated_at : sanitized.updatedAt;
    return {
      status: 'ok',
      pref: {
        config: { ...sanitized, updatedAt },
        updatedAt,
      },
    };
  } catch {
    return { status: 'error' };
  }
}

export async function saveRemoteThemeConfig(
  userId: string,
  config: ThemeConfig
): Promise<{ ok: boolean; updatedAt?: string }> {
  if (!supabase || !userId) return { ok: false };
  try {
    const { data, error } = await supabase
      .from('user_preferences')
      .upsert(
        {
          user_id: userId,
          theme_config: config,
        },
        { onConflict: 'user_id' }
      )
      .select('updated_at')
      .maybeSingle();

    if (error) {
      return { ok: false };
    }
    const updatedAt = (data as { updated_at?: string } | null)?.updated_at;
    return { ok: true, updatedAt };
  } catch {
    return { ok: false };
  }
}
