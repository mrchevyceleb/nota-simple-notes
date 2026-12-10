import { useCallback, useEffect, useRef, useState } from 'react';
import { supabase } from '../supabaseClient';
import { getNotaApiBaseUrl } from '../services/securityApi';
import { startMicCapture, type CaptureHandle } from '../utils/dictation/capture';

export type DictationPhase = 'idle' | 'starting' | 'recording' | 'transcribing' | 'error';

async function transcribeWav(audio: Blob, signal: AbortSignal): Promise<string> {
  let baseUrl: string;
  try { baseUrl = getNotaApiBaseUrl(); } catch { throw new Error('Voice dictation is not configured for this app yet.'); }
  const { data: { session } } = await supabase.auth.getSession();
  if (!session?.access_token) throw new Error('Your session expired. Sign in again to dictate.');

  let res: Response;
  try {
    res = await fetch(`${baseUrl}/v1/dictation`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${session.access_token}`, 'Content-Type': 'application/octet-stream', Accept: 'application/json' },
      body: audio,
      signal: AbortSignal.any([signal, AbortSignal.timeout(45_000)]),
    });
  } catch (err) {
    if (signal.aborted) throw err;
    throw new Error('Could not reach the dictation service. Check your connection and try again.');
  }
  const data = await res.json().catch(() => null) as { text?: unknown; message?: unknown } | null;
  if (!res.ok) {
    if (res.status === 401) throw new Error('Your session expired. Sign in again to dictate.');
    throw new Error(typeof data?.message === 'string' && data.message ? data.message : 'Could not transcribe right now. Try again.');
  }
  if (!data || typeof data.text !== 'string') throw new Error('Unexpected transcription response. Try again.');
  return data.text.trim();
}

export function useDictation(onText: (text: string) => void) {
  const [phase, setPhase] = useState<DictationPhase>('idle');
  const [seconds, setSeconds] = useState(0);
  const [level, setLevel] = useState(0);
  const [message, setMessage] = useState('');

  const phaseRef = useRef<DictationPhase>('idle');
  const runIdRef = useRef(0);
  const micRef = useRef<CaptureHandle | undefined>(undefined);
  const abortRef = useRef<AbortController | undefined>(undefined);
  const jobsRef = useRef<Promise<string>[]>([]);
  const finishingRef = useRef<Promise<boolean> | null>(null);
  const onTextRef = useRef(onText);
  onTextRef.current = onText;

  const setPhaseState = useCallback((next: DictationPhase) => { phaseRef.current = next; setPhase(next); }, []);
  const stopMic = useCallback((flush = true) => {
    const mic = micRef.current;
    micRef.current = undefined;
    return mic ? mic.stop(flush) : Promise.resolve({ hadSignal: false });
  }, []);

  const finish = useCallback((interrupted = false): Promise<boolean> => {
    if (finishingRef.current) return finishingRef.current;
    const id = runIdRef.current;
    setPhaseState('transcribing');
    setLevel(0);
    const p = (async (): Promise<boolean> => {
      try {
        const { hadSignal } = await stopMic(true);
        if (runIdRef.current !== id) return false;
        const results = await Promise.allSettled(jobsRef.current);
        if (runIdRef.current !== id) return false;
        jobsRef.current = [];
        const parts = results.filter((r): r is PromiseFulfilledResult<string> => r.status === 'fulfilled' && Boolean(r.value)).map(r => r.value);
        const failed = results.find((r): r is PromiseRejectedResult => r.status === 'rejected');
        const text = parts.join('\n\n');
        if (text) onTextRef.current(text);
        if (failed) {
          const reason = failed.reason instanceof Error && failed.reason.message ? failed.reason.message : 'Dictation was interrupted. Try again.';
          setMessage(text ? `Kept earlier words, but part failed: ${reason}` : reason);
          setPhaseState('error');
          return false;
        }
        if (text) setMessage('');
        else if (!interrupted) {
          setMessage(hadSignal ? 'No speech heard. Try speaking a bit closer to the mic.' : 'No audio came from your microphone. Check that it is not muted.');
        }
        setPhaseState('idle');
        return true;
      } catch (err) {
        if (runIdRef.current === id) {
          setMessage(err instanceof Error && err.message ? err.message : 'Dictation was interrupted. Try again.');
          setPhaseState('error');
        }
        return false;
      } finally {
        if (finishingRef.current === p) finishingRef.current = null;
      }
    })();
    finishingRef.current = p;
    return p;
  }, [setPhaseState, stopMic]);

  const start = useCallback(async () => {
    const id = ++runIdRef.current;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    jobsRef.current = [];
    finishingRef.current = null;
    setPhaseState('starting');
    setMessage(''); setSeconds(0); setLevel(0);
    try {
      const mic = await startMicCapture(
        audio => {
          if (runIdRef.current !== id) return;
          const job = transcribeWav(audio, controller.signal);
          job.catch(() => {});
          jobsRef.current.push(job);
        },
        () => { if (runIdRef.current === id) { setMessage('Microphone paused or disconnected. Keeping what you said.'); void finish(true); } },
        next => { if (runIdRef.current === id) setLevel(prev => prev * 0.45 + next * 0.55); }
      );
      if (runIdRef.current !== id || finishingRef.current) { void mic.stop(false); return; }
      micRef.current = mic;
      setPhaseState('recording');
    } catch (err) {
      if (runIdRef.current !== id) return;
      void stopMic(false);
      setMessage(err instanceof Error && err.message ? err.message : 'Could not access the microphone.');
      setPhaseState('error');
    }
  }, [finish, setPhaseState, stopMic]);

  const cancel = useCallback(() => {
    runIdRef.current += 1;
    abortRef.current?.abort();
    abortRef.current = undefined;
    jobsRef.current = [];
    finishingRef.current = null;
    setPhaseState('idle');
    setSeconds(0); setLevel(0); setMessage('');
    void stopMic(false);
  }, [setPhaseState, stopMic]);

  const finishBeforeLeave = useCallback(async (): Promise<boolean> => {
    const cur = phaseRef.current;
    if (cur === 'transcribing' && finishingRef.current) return finishingRef.current;
    if (cur === 'recording') return finish(false);
    if (cur === 'starting') { cancel(); return true; }
    return true;
  }, [cancel, finish]);

  useEffect(() => () => { runIdRef.current += 1; abortRef.current?.abort(); void stopMic(false); }, [stopMic]);

  useEffect(() => {
    if (phase !== 'recording') return;
    const t = window.setInterval(() => setSeconds(s => s + 1), 1000);
    return () => window.clearInterval(t);
  }, [phase]);

  const isLive = phase === 'starting' || phase === 'recording' || phase === 'transcribing';
  useEffect(() => {
    if (!isLive) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.isComposing || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
      if (document.querySelector('[aria-modal="true"], dialog:modal')) return;
      e.preventDefault(); e.stopPropagation(); cancel();
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [cancel, isLive]);

  return { phase, seconds, level, message, start, stop: () => finish(false), finishBeforeLeave, cancel, dismiss: () => setMessage('') };
}
