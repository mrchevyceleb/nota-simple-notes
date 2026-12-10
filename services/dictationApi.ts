import { supabase } from '../supabaseClient';
import { getNotaApiBaseUrl } from './securityApi';

export interface DictationChunkResult {
  text: string;
  warning?: string;
}

function getDictationBaseUrl(): string {
  try {
    return getNotaApiBaseUrl();
  } catch {
    throw new Error('Voice dictation is not configured for this app yet.');
  }
}

function sleepWithAbort(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason);
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

export async function transcribeDictationChunk(
  chunkId: string,
  audio: Blob,
  signal: AbortSignal
): Promise<DictationChunkResult> {
  const baseUrl = getDictationBaseUrl();
  const { data: { session } } = await supabase.auth.getSession();
  const accessToken = session?.access_token;
  if (!accessToken) {
    throw new Error('Your session expired. Sign in again to dictate.');
  }

  const combined = AbortSignal.any([signal, AbortSignal.timeout(45_000)]);

  for (let attempt = 0; attempt < 2; attempt++) {
    let response: Response;
    try {
      response = await fetch(`${baseUrl}/v1/dictation/chunks`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/octet-stream',
          'X-Dictation-Chunk': chunkId,
          Accept: 'application/json',
        },
        body: audio,
        signal: combined,
      });
    } catch (err) {
      if (signal.aborted) throw err;
      throw new Error('Could not reach the dictation service. Check your connection and tap retry.');
    }

    const data = await response.json().catch(() => null) as {
      text?: unknown;
      warning?: unknown;
      message?: unknown;
      error?: unknown;
    } | null;

    if (response.ok) {
      if (!data || typeof data.text !== 'string') {
        throw new Error('Unexpected transcription response. Tap retry to try again.');
      }
      return {
        text: data.text,
        ...(typeof data.warning === 'string' && data.warning ? { warning: data.warning } : {}),
      };
    }

    if (response.status === 429 && attempt === 0) {
      const retryAfter = Number(response.headers.get('Retry-After'));
      if (!Number.isFinite(retryAfter) || retryAfter <= 5) {
        const waitMs = Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : 2000;
        await sleepWithAbort(waitMs, combined);
        continue;
      }
    }

    if (response.status === 401) {
      throw new Error('Your session expired. Sign in again to dictate.');
    }

    const message = typeof data?.message === 'string' && data.message
      ? data.message
      : `Could not transcribe right now (${response.status}). Tap retry to try again.`;
    throw new Error(message);
  }

  throw new Error('Transcription service is busy. Tap retry in a moment.');
}
