import workletUrl from './pcm-worklet.js?url';

export function encodeWav(pcm: Int16Array, rate: number): Blob {
  const bytes = new ArrayBuffer(44 + pcm.length * 2);
  const view = new DataView(bytes);
  const writeTag = (at: number, value: string) => {
    for (let i = 0; i < value.length; i++) view.setUint8(at + i, value.charCodeAt(i));
  };
  writeTag(0, 'RIFF');
  view.setUint32(4, 36 + pcm.length * 2, true);
  writeTag(8, 'WAVE');
  writeTag(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, rate, true);
  view.setUint32(28, rate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeTag(36, 'data');
  view.setUint32(40, pcm.length * 2, true);
  for (let i = 0; i < pcm.length; i++) view.setInt16(44 + i * 2, pcm[i], true);
  return new Blob([bytes], { type: 'audio/wav' });
}

const INTERRUPT_GRACE_MS = 5000;
const RESUME_RETRY_MS = 350;
// Sustained ~20ms speech frames gate out dead mics, room floor, and single clicks
// without dropping short words or quiet microphones.
const QUIET = 120;
const FRAME = 320;
const MIN_SPEECH_FRAMES = 5;
const TAIL_PAD_FRAMES = 10;

export interface CaptureStopResult {
  hadSignal: boolean;
  quietAudio?: Blob;
}

export interface CaptureHandle {
  stop: (flushAudio?: boolean) => Promise<CaptureStopResult>;
}

function normalizeWav(samples: Int16Array, end: number, peak: number, maxGain: number): Blob {
  const out = samples.slice(0, end);
  if (peak > 0 && peak < 8000) {
    const gain = Math.min(maxGain, 16000 / peak);
    for (let i = 0; i < out.length; i++) {
      out[i] = Math.max(-32768, Math.min(32767, Math.round(out[i] * gain)));
    }
  }
  return encodeWav(out, 16000);
}

function prepareSection(
  samples: Int16Array,
  length: number,
  preserveQuiet = false,
  hasPriorSection = false
): { blob?: Blob; quietAudio?: Blob; hadSignal: boolean } {
  let peak = 0;
  for (let i = 0; i < length; i++) {
    const a = Math.abs(samples[i]);
    if (a > peak) peak = a;
  }
  const hadSignal = peak > 0;
  let end = Math.floor(length / FRAME) * FRAME;
  const above = (from: number) => {
    for (let i = from; i < from + FRAME; i++) {
      if (Math.abs(samples[i]) >= QUIET) return true;
    }
    return false;
  };
  while (end >= FRAME && !above(end - FRAME)) end -= FRAME;
  let speech = 0;
  for (let i = 0; i < end; i += FRAME) {
    if (above(i)) speech++;
  }
  // After an earlier 35s split, allow shorter trailing words (>=2 active frames ~40ms) so soft
  // endings are never dropped, while still filtering pure room tone on stop.
  const minFrames = preserveQuiet && hasPriorSection ? 2 : MIN_SPEECH_FRAMES;
  if (speech < minFrames) {
    if (preserveQuiet && !hasPriorSection && hadSignal && length >= FRAME) {
      return { hadSignal, quietAudio: normalizeWav(samples, length, peak, 32) };
    }
    return { hadSignal };
  }
  return {
    blob: normalizeWav(samples, Math.min(length, end + TAIL_PAD_FRAMES * FRAME), peak, 12),
    hadSignal,
  };
}

function formatMicError(err: unknown): Error {
  const name = err && typeof err === 'object' && 'name' in err ? String((err as { name: unknown }).name) : '';
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError' || name === 'SecurityError') {
    return new Error('Microphone permission was denied. Allow mic access in your browser settings, then tap the mic again.');
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
    return new Error('No microphone was found on this device. Connect a mic and try again.');
  }
  if (name === 'NotReadableError' || name === 'TrackStartError') {
    return new Error('Your microphone is busy in another app. Close it there and try again.');
  }
  if (err instanceof Error && err.message) {
    return err;
  }
  return new Error('Could not access the microphone. Check your browser settings and try again.');
}

function measureBatchLevel(pcm: Int16Array): number {
  if (!pcm.length) return 0;
  let sumSq = 0;
  for (let i = 0; i < pcm.length; i++) {
    const n = pcm[i] / 32768;
    sumSq += n * n;
  }
  const rms = Math.sqrt(sumSq / pcm.length);
  return Math.min(1, Math.pow(rms * 8.5, 0.65));
}

export async function startMicCapture(
  onSection: (audio: Blob) => void,
  onInterrupted: () => void,
  onLevel?: (level: number) => void
): Promise<CaptureHandle> {
  const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia || !AudioCtx) {
    throw new Error('Microphone access needs HTTPS. Open Nota over HTTPS to dictate.');
  }

  // Start AudioContext synchronously inside the user gesture for iOS Safari / Android.
  const context = new AudioCtx();
  void context.resume().catch(() => {});

  let stream: MediaStream | undefined;
  let source: MediaStreamAudioSourceNode | undefined;
  let sink: GainNode | undefined;
  let node: AudioWorkletNode | undefined;
  let stopping = false;
  let interrupted = false;
  let interruptTimer: ReturnType<typeof setTimeout> | undefined;
  let retryTimer: ReturnType<typeof setInterval> | undefined;

  const clearRecovery = () => {
    if (interruptTimer) {
      clearTimeout(interruptTimer);
      interruptTimer = undefined;
    }
    if (retryTimer) {
      clearInterval(retryTimer);
      retryTimer = undefined;
    }
  };

  const healthy = () =>
    context.state === 'running'
    && Boolean(stream?.getAudioTracks().some(t => t.readyState === 'live' && !t.muted));

  const failInterrupted = () => {
    if (stopping || interrupted) return;
    interrupted = true;
    clearRecovery();
    onInterrupted();
  };

  const tryResume = () => {
    if (stopping || interrupted || context.state === 'closed') return;
    if (!stream?.getAudioTracks().some(t => t.readyState === 'live')) {
      failInterrupted();
      return;
    }
    if (context.state !== 'running') {
      void context.resume().catch(() => {});
    }
  };

  const onVisibility = () => {
    if (document.visibilityState === 'visible') tryResume();
  };

  const watchState = () => {
    if (stopping || interrupted) return;
    if (healthy()) {
      clearRecovery();
      return;
    }
    if (context.state === 'closed') {
      failInterrupted();
      return;
    }
    tryResume();
    if (stopping || interrupted) return;
    if (!retryTimer) {
      retryTimer = setInterval(() => {
        if (stopping || interrupted || healthy()) {
          clearRecovery();
          return;
        }
        tryResume();
      }, RESUME_RETRY_MS);
    }
    if (!interruptTimer) {
      interruptTimer = setTimeout(() => {
        interruptTimer = undefined;
        if (!stopping && !interrupted && !healthy()) failInterrupted();
      }, INTERRUPT_GRACE_MS);
    }
  };

  const cleanup = () => {
    clearRecovery();
    document.removeEventListener('visibilitychange', onVisibility);
    context.onstatechange = null;
    stream?.getTracks().forEach(t => {
      t.onended = null;
      t.onmute = null;
      t.onunmute = null;
      t.stop();
    });
    for (const n of [source, node, sink]) {
      try {
        n?.disconnect();
      } catch {}
    }
  };

  try {
    // Disable AEC on one-way dictation to avoid mobile Bluetooth SCO / VoIP audio resets.
    stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        channelCount: 1,
        echoCancellation: false,
        noiseSuppression: true,
        autoGainControl: true,
      },
    });
    await context.audioWorklet.addModule(workletUrl);
    node = new AudioWorkletNode(context, 'dictation-pcm');

    const samples = new Int16Array(16000 * 60);
    let length = 0;
    let quiet = 0;
    let hadSignal = false;
    let emittedAny = false;
    let quietAudio: Blob | undefined;

    const flush = (final = false) => {
      const res = prepareSection(samples, length, final, emittedAny);
      if (res.hadSignal) hadSignal = true;
      if (res.blob) {
        emittedAny = true;
        onSection(res.blob);
      } else if (res.quietAudio) {
        quietAudio = res.quietAudio;
      }
      length = 0;
      quiet = 0;
    };

    let notifyStopped = () => {};
    let discarded = false;
    let stopPromise: Promise<CaptureStopResult> | undefined;

    node.port.onmessage = ({ data }: MessageEvent<{ pcm?: Int16Array; interrupted?: boolean; stopped?: boolean }>) => {
      if (data.pcm) {
        if (onLevel) onLevel(measureBatchLevel(data.pcm));
        for (const sample of data.pcm) {
          samples[length++] = sample;
          quiet = Math.abs(sample) < QUIET ? quiet + 1 : 0;
          if (length === samples.length || (length >= 16000 * 35 && quiet > 16000 * 0.4)) {
            flush();
          }
        }
        node!.port.postMessage('ack');
      }
      if (data.interrupted && !stopping) failInterrupted();
      if (data.stopped) notifyStopped();
    };

    source = context.createMediaStreamSource(stream);
    sink = context.createGain();
    sink.gain.value = 0;
    source.connect(node);
    node.connect(sink);
    sink.connect(context.destination);

    if (context.state !== 'running') {
      await new Promise<void>((resolve, reject) => {
        const done = (err?: Error) => {
          clearTimeout(deadline);
          clearInterval(retry);
          context.onstatechange = null;
          document.removeEventListener('visibilitychange', onStartVis);
          if (err) reject(err);
          else resolve();
        };
        const check = () => {
          if (context.state === 'running') {
            done();
            return;
          }
          if (context.state === 'closed' || !stream!.getAudioTracks().some(t => t.readyState === 'live')) {
            done(new Error('Microphone paused or disconnected. Tap the mic to try again.'));
            return;
          }
          void context.resume().catch(() => {});
        };
        const onStartVis = () => {
          if (document.visibilityState === 'visible') check();
        };
        context.onstatechange = check;
        document.addEventListener('visibilitychange', onStartVis);
        const retry = setInterval(check, RESUME_RETRY_MS);
        const deadline = setTimeout(
          () => done(new Error('Microphone could not start. Tap the mic to try again.')),
          INTERRUPT_GRACE_MS
        );
        check();
      });
    }

    stream.getAudioTracks().forEach(track => {
      track.onended = () => {
        if (!stopping && stream!.getAudioTracks().every(t => t.readyState === 'ended')) {
          failInterrupted();
        }
      };
      track.onmute = watchState;
      track.onunmute = () => {
        tryResume();
        watchState();
      };
    });
    context.onstatechange = watchState;
    document.addEventListener('visibilitychange', onVisibility);
    if (!healthy()) watchState();

    return {
      stop: (flushAudio = true) => {
        if (!flushAudio) {
          discarded = true;
          notifyStopped();
        }
        if (stopPromise) return stopPromise;
        stopping = true;
        clearRecovery();
        document.removeEventListener('visibilitychange', onVisibility);
        context.onstatechange = null;
        stopPromise = (async () => {
          if (flushAudio) {
            if (context.state !== 'running' && context.state !== 'closed') {
              void context.resume().catch(() => {});
            }
            await new Promise<void>(resolve => {
              const timeout = setTimeout(resolve, 1500);
              notifyStopped = () => {
                clearTimeout(timeout);
                resolve();
              };
              try {
                node!.port.postMessage('stop');
              } catch {
                clearTimeout(timeout);
                resolve();
              }
            });
            if (!discarded) flush(true);
          } else {
            try {
              node!.port.postMessage('stop');
            } catch {}
          }
          try {
            node!.port.close();
          } catch {}
          cleanup();
          if (context.state !== 'closed') {
            void context.close().catch(() => {});
          }
          return { hadSignal, ...(quietAudio ? { quietAudio } : {}) };
        })();
        return stopPromise;
      },
    };
  } catch (err) {
    stopping = true;
    cleanup();
    try {
      node?.port.close();
    } catch {}
    if (context.state !== 'closed') {
      await context.close().catch(() => {});
    }
    throw formatMicError(err);
  }
}
