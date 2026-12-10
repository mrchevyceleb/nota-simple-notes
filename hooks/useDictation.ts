import { useCallback, useEffect, useRef, useState } from 'react';
import { startMicCapture, type CaptureHandle, type CaptureStopResult } from '../utils/dictation/capture';
import { transcribeDictationChunk } from '../services/dictationApi';

export type DictationPhase = 'idle' | 'starting' | 'recording' | 'transcribing' | 'error';

interface DictationSection {
  sessionId: string;
  index: number;
  audio?: Blob;
  text?: string;
}

const EMPTY_STOP: CaptureStopResult = { hadSignal: false };

export interface UseDictationResult {
  phase: DictationPhase;
  seconds: number;
  level: number;
  readySections: number;
  error: string;
  notice: string;
  canRetry: boolean;
  start: () => Promise<void>;
  stop: () => Promise<void>;
  retry: () => Promise<void>;
  cancel: () => void;
  dismissNotice: () => void;
}

export function useDictation(onText: (text: string) => void): UseDictationResult {
  const [phase, setPhase] = useState<DictationPhase>('idle');
  const [seconds, setSeconds] = useState(0);
  const [level, setLevel] = useState(0);
  const [readySections, setReadySections] = useState(0);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [canRetry, setCanRetry] = useState(false);

  const aliveRef = useRef(true);
  const runIdRef = useRef(0);
  const sessionIdRef = useRef('');
  const sectionsRef = useRef<DictationSection[]>([]);
  const processingIdxRef = useRef(0);
  const pumpingRef = useRef<{ id: number; promise: Promise<void> } | null>(null);
  const failureRef = useRef(false);
  const stoppingRef = useRef(false);
  const micRef = useRef<CaptureHandle | undefined>(undefined);
  const stoppingMicRef = useRef<CaptureHandle | undefined>(undefined);
  const stoppedPromiseRef = useRef<Promise<CaptureStopResult>>(Promise.resolve(EMPTY_STOP));
  const abortRef = useRef<AbortController | undefined>(undefined);
  const persistNoticeRef = useRef(false);
  const levelRafRef = useRef<number | null>(null);
  const pendingLevelRef = useRef(0);

  const onTextRef = useRef(onText);
  onTextRef.current = onText;

  const isStale = (id: number) => !aliveRef.current || runIdRef.current !== id;

  const stopCapture = useCallback((flushAudio = true) => {
    const mic = micRef.current;
    micRef.current = undefined;
    if (mic) {
      stoppingMicRef.current = mic;
      stoppedPromiseRef.current = mic.stop(flushAudio).finally(() => {
        if (stoppingMicRef.current === mic) stoppingMicRef.current = undefined;
      });
    } else if (!flushAudio && stoppingMicRef.current) {
      void stoppingMicRef.current.stop(false);
    }
    return stoppedPromiseRef.current;
  }, []);

  const reportError = useCallback((err: unknown, shouldStopMic = true) => {
    failureRef.current = true;
    if (shouldStopMic) void stopCapture(false);
    if (!aliveRef.current) return;
    const message = err instanceof Error && err.message
      ? err.message
      : 'Dictation was interrupted. Tap retry to try again.';
    setError(message);
    setCanRetry(sectionsRef.current.some(s => Boolean(s.audio)));
    if (shouldStopMic || !micRef.current) {
      setPhase('error');
      setLevel(0);
    }
  }, [stopCapture]);

  const pump = useCallback((id: number): Promise<void> => {
    if (pumpingRef.current?.id === id) return pumpingRef.current.promise;
    if (failureRef.current || processingIdxRef.current >= sectionsRef.current.length || isStale(id)) {
      return Promise.resolve();
    }
    // Assign entry BEFORE running the async IIFE so a zero-await call never leaks a stale promise.
    const entry: { id: number; promise: Promise<void> } = { id, promise: Promise.resolve() };
    pumpingRef.current = entry;
    entry.promise = (async () => {
      try {
        while (processingIdxRef.current < sectionsRef.current.length && !failureRef.current && !isStale(id)) {
          const section = sectionsRef.current[processingIdxRef.current];
          if (!section) break;
          if (section.text === undefined || (!section.text.trim() && section.audio)) {
            if (!section.audio) throw new Error('Recording section missing audio.');
            const controller = new AbortController();
            abortRef.current = controller;
            const result = await transcribeDictationChunk(
              `${section.sessionId}:${section.index}`,
              section.audio,
              controller.signal
            );
            if (isStale(id)) return;
            const kept = result.text.trim();
            section.text = kept;
            // Free blob once we have non-empty text; keep blob on empty transcript so Retry works.
            if (kept) section.audio = undefined;
            if (result.warning) setNotice(result.warning);
          }
          processingIdxRef.current += 1;
          if (!isStale(id)) setReadySections(processingIdxRef.current);
        }
      } catch (err) {
        if (!isStale(id)) reportError(err, false);
      } finally {
        if (pumpingRef.current === entry) pumpingRef.current = null;
      }
    })();
    return entry.promise;
  }, [reportError]);

  const finish = useCallback(async (interrupted = false) => {
    if (stoppingRef.current) return;
    const id = runIdRef.current;
    stoppingRef.current = true;
    setPhase('transcribing');
    setLevel(0);
    try {
      const captureResult = await stopCapture(true);
      if (isStale(id)) return;

      if (sectionsRef.current.length === 0 && captureResult.quietAudio) {
        sectionsRef.current.push({
          sessionId: sessionIdRef.current,
          index: 0,
          audio: captureResult.quietAudio,
        });
        reportError(
          new Error('Recording sounded very quiet. Tap retry to transcribe anyway, or discard.'),
          false
        );
        return;
      }

      if (!interrupted) {
        failureRef.current = false;
        setError('');
      }

      await pump(id);
      if (isStale(id)) return;
      await pump(id);
      if (isStale(id)) return;

      if (failureRef.current) {
        setCanRetry(sectionsRef.current.some(s => Boolean(s.audio)));
        setPhase('error');
        return;
      }

      const texts: string[] = [];
      let missingIdx = -1;
      for (let i = 0; i < sectionsRef.current.length; i++) {
        const part = sectionsRef.current[i];
        if (part.text === undefined) {
          throw new Error('Part of your recording is unfinished. Tap retry to transcribe it.');
        }
        if (part.text.trim()) {
          texts.push(part.text.trim());
        } else if (part.audio && missingIdx === -1) {
          missingIdx = i;
        }
      }

      if (missingIdx >= 0) {
        processingIdxRef.current = missingIdx;
        setReadySections(missingIdx);
        reportError(
          new Error(
            texts.length > 0
              ? 'Part of your recording could not be transcribed. Tap retry or discard.'
              : 'Could not hear any words in that recording. Tap retry or discard.'
          ),
          false
        );
        return;
      }

      const finalText = texts.join('\n\n');
      sectionsRef.current = [];
      processingIdxRef.current = 0;
      setReadySections(0);
      setCanRetry(false);

      if (finalText) {
        persistNoticeRef.current = false;
        setNotice('');
        onTextRef.current(finalText);
      } else {
        persistNoticeRef.current = true;
        if (!interrupted) {
          setNotice(
            captureResult.hadSignal
              ? 'No speech heard. Try speaking a bit closer to the mic.'
              : 'No audio came from your microphone. Check that it is not muted.'
          );
        }
      }
      setPhase('idle');
    } catch (err) {
      if (!isStale(id)) reportError(err, false);
    } finally {
      if (runIdRef.current === id) stoppingRef.current = false;
    }
  }, [pump, reportError, stopCapture]);

  const start = useCallback(async () => {
    const id = ++runIdRef.current;
    abortRef.current?.abort();
    abortRef.current = undefined;
    sessionIdRef.current = crypto.randomUUID();
    sectionsRef.current = [];
    processingIdxRef.current = 0;
    failureRef.current = false;
    stoppingRef.current = false;
    stoppedPromiseRef.current = Promise.resolve(EMPTY_STOP);
    persistNoticeRef.current = false;

    setPhase('starting');
    setError('');
    setNotice('');
    setSeconds(0);
    setLevel(0);
    setReadySections(0);
    setCanRetry(false);

    const scheduleLevel = (nextLevel: number) => {
      pendingLevelRef.current = nextLevel;
      if (levelRafRef.current !== null) return;
      levelRafRef.current = window.requestAnimationFrame(() => {
        levelRafRef.current = null;
        if (!isStale(id)) {
          setLevel(prev => prev * 0.45 + pendingLevelRef.current * 0.55);
        }
      });
    };

    try {
      const mic = await startMicCapture(
        audio => {
          if (isStale(id)) return;
          sectionsRef.current.push({
            sessionId: sessionIdRef.current,
            index: sectionsRef.current.length,
            audio,
          });
          void pump(id);
        },
        () => {
          if (isStale(id)) return;
          persistNoticeRef.current = true;
          setNotice('Microphone paused or disconnected. Keeping what you said.');
          void finish(true);
        },
        scheduleLevel
      );

      if (isStale(id) || failureRef.current || stoppingRef.current) {
        void mic.stop(false);
        return;
      }
      micRef.current = mic;
      setPhase('recording');
    } catch (err) {
      if (isStale(id)) return;
      void stopCapture(false);
      reportError(err, true);
    }
  }, [finish, pump, reportError, stopCapture]);

  const stop = useCallback(async () => {
    await finish(false);
  }, [finish]);

  const retry = useCallback(async () => {
    const id = runIdRef.current;
    if (!sectionsRef.current.some(s => Boolean(s.audio))) {
      await start();
      return;
    }
    failureRef.current = false;
    setError('');
    if (micRef.current) {
      await pump(id);
    } else {
      await finish(false);
    }
  }, [finish, pump, start]);

  const cancel = useCallback(() => {
    runIdRef.current += 1;
    abortRef.current?.abort();
    abortRef.current = undefined;
    sectionsRef.current = [];
    processingIdxRef.current = 0;
    failureRef.current = false;
    stoppingRef.current = false;
    persistNoticeRef.current = false;
    if (levelRafRef.current !== null) {
      window.cancelAnimationFrame(levelRafRef.current);
      levelRafRef.current = null;
    }
    setPhase('idle');
    setSeconds(0);
    setLevel(0);
    setReadySections(0);
    setError('');
    setNotice('');
    setCanRetry(false);
    void stopCapture(false);
  }, [stopCapture]);

  const dismissNotice = useCallback(() => {
    persistNoticeRef.current = false;
    setNotice('');
  }, []);

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
      runIdRef.current += 1;
      abortRef.current?.abort();
      if (levelRafRef.current !== null) {
        window.cancelAnimationFrame(levelRafRef.current);
      }
      void stopCapture(false);
    };
  }, [stopCapture]);

  useEffect(() => {
    if (phase !== 'recording') return;
    const timer = window.setInterval(() => setSeconds(s => s + 1), 1000);
    return () => window.clearInterval(timer);
  }, [phase]);

  useEffect(() => {
    if (phase !== 'idle' || !notice || persistNoticeRef.current) return;
    const timer = window.setTimeout(() => setNotice(''), 5000);
    return () => window.clearTimeout(timer);
  }, [phase, notice]);

  const cancelRef = useRef(cancel);
  cancelRef.current = cancel;
  const isLive = phase === 'starting' || phase === 'recording' || phase === 'transcribing';

  useEffect(() => {
    if (!isLive) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.isComposing || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
      if (document.querySelector('[aria-modal="true"], dialog:modal')) return;
      e.preventDefault();
      e.stopPropagation();
      cancelRef.current();
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [isLive]);

  return {
    phase,
    seconds,
    level,
    readySections,
    error,
    notice,
    canRetry,
    start,
    stop,
    retry,
    cancel,
    dismissNotice,
  };
}
