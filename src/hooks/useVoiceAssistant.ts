import { useCallback, useEffect, useRef, useState } from 'react';

const VOICE_ENABLED_KEY = 'shop_ledger_voice_enabled_v2';

interface SpeechRecognitionAlternativeLike {
  transcript: string;
  confidence: number;
}

interface SpeechRecognitionResultLike {
  readonly isFinal: boolean;
  readonly length: number;
  [index: number]: SpeechRecognitionAlternativeLike;
}

interface SpeechRecognitionResultListLike {
  readonly length: number;
  [index: number]: SpeechRecognitionResultLike;
}

interface SpeechRecognitionEventLike extends Event {
  readonly resultIndex: number;
  readonly results: SpeechRecognitionResultListLike;
}

interface SpeechRecognitionErrorEventLike extends Event {
  readonly error: string;
}

interface SpeechRecognitionLike extends EventTarget {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  maxAlternatives: number;
  start: () => void;
  stop: () => void;
  abort: () => void;
  onstart: (() => void) | null;
  onaudiostart: (() => void) | null;
  onsoundstart: (() => void) | null;
  onspeechstart: (() => void) | null;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: SpeechRecognitionErrorEventLike) => void) | null;
  onend: (() => void) | null;
}

type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

type WakeLockSentinelLike = {
  released: boolean;
  release: () => Promise<void>;
};

function getSpeechRecognitionCtor(): SpeechRecognitionCtor | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as {
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
  };
  return w.SpeechRecognition || w.webkitSpeechRecognition || null;
}

function readVoiceEnabled(): boolean {
  try {
    return localStorage.getItem(VOICE_ENABLED_KEY) !== 'false';
  } catch {
    return true;
  }
}

interface UseVoiceAssistantOptions {
  /** Called immediately on interim OR final text (used for instant "open <name>" & live dictation) */
  onLiveText?: (text: string, isFinal: boolean) => void;
  /** Called only when the browser finalizes a spoken phrase */
  onFinalText?: (text: string) => void;
  /** Temporarily pauses listening (e.g. while app closed overlay is visible) without disabling voiceEnabled */
  paused?: boolean;
}

/**
 * Always-Ready, Sleep-Proof Hands-Free Web Speech API Voice Listener for Android Chrome & PWA.
 * - Defaults to ON so the user never has to tap the mic after closing/reopening the app
 * - Survives thinking pauses ("no-speech"), Android audio-hardware release lags, and continuous-mode freezes
 * - Safely detaches event handlers before recycling stuck instances so Android never enters a permanent deaf zombie state
 * - Includes starting-hang watchdog (>2.5s), silence recycle watchdog (>10s), fast 80ms restart, Wake Lock, and smooth UI indicator
 * - Emits finalized phrases strictly before any trailing interim phrase in the same recognition tick
 */
export function useVoiceAssistant({
  onLiveText,
  onFinalText,
  paused = false,
}: UseVoiceAssistantOptions) {
  const [isSupported] = useState<boolean>(() => getSpeechRecognitionCtor() !== null);
  const [voiceEnabled, setVoiceEnabled] = useState<boolean>(() => readVoiceEnabled());
  const [isListening, setIsListening] = useState(false);
  const [statusNote, setStatusNote] = useState('');

  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const enabledRef = useRef<boolean>(voiceEnabled);
  const pausedRef = useRef<boolean>(paused);
  const blockedRef = useRef<boolean>(false);
  const restartTimerRef = useRef<number | null>(null);
  const deferredInterimTimerRef = useRef<number | null>(null);
  const listeningOffTimerRef = useRef<number | null>(null);
  const wakeLockRef = useRef<WakeLockSentinelLike | null>(null);
  const isStartingRef = useRef<boolean>(false);
  const startingSinceRef = useRef<number>(0);
  const retryDelayRef = useRef<number>(80);
  const lastActivityAtRef = useRef<number>(Date.now());
  const hasActiveInterimRef = useRef<boolean>(false);
  const onLiveTextRef = useRef(onLiveText);
  const onFinalTextRef = useRef(onFinalText);

  useEffect(() => {
    onLiveTextRef.current = onLiveText;
  }, [onLiveText]);

  useEffect(() => {
    onFinalTextRef.current = onFinalText;
  }, [onFinalText]);

  useEffect(() => {
    enabledRef.current = voiceEnabled;
  }, [voiceEnabled]);

  useEffect(() => {
    pausedRef.current = paused;
  }, [paused]);

  const clearRestartTimer = useCallback(() => {
    if (restartTimerRef.current !== null) {
      window.clearTimeout(restartTimerRef.current);
      restartTimerRef.current = null;
    }
  }, []);

  const clearListeningOffTimer = useCallback(() => {
    if (listeningOffTimerRef.current !== null) {
      window.clearTimeout(listeningOffTimerRef.current);
      listeningOffTimerRef.current = null;
    }
  }, []);

  const releaseWakeLock = useCallback(() => {
    const lock = wakeLockRef.current;
    wakeLockRef.current = null;
    if (lock && !lock.released) {
      lock.release().catch(() => {
        // Ignore release errors
      });
    }
  }, []);

  const requestWakeLock = useCallback(() => {
    if (
      typeof navigator === 'undefined' ||
      typeof document === 'undefined' ||
      document.visibilityState !== 'visible' ||
      !enabledRef.current ||
      pausedRef.current ||
      blockedRef.current
    ) {
      return;
    }
    if (!('wakeLock' in navigator) || (wakeLockRef.current && !wakeLockRef.current.released)) return;
    navigator.wakeLock
      .request('screen')
      .then((sentinel) => {
        if (!enabledRef.current || pausedRef.current || document.visibilityState !== 'visible') {
          sentinel.release().catch(() => {});
          return;
        }
        wakeLockRef.current = sentinel;
      })
      .catch(() => {
        // Wake lock unsupported or blocked by battery saver — ignore silently
      });
  }, []);

  const detachAndAbort = useCallback((rec: SpeechRecognitionLike | null) => {
    if (!rec) return;
    try {
      rec.onend = null;
      rec.onerror = null;
      rec.onresult = null;
      rec.onstart = null;
      rec.onaudiostart = null;
      rec.onsoundstart = null;
      rec.onspeechstart = null;
      rec.abort();
    } catch {
      // Ignore abort errors if already stopped
    }
  }, []);

  const stopRecognition = useCallback(() => {
    clearRestartTimer();
    clearListeningOffTimer();
    if (deferredInterimTimerRef.current !== null) {
      window.clearTimeout(deferredInterimTimerRef.current);
      deferredInterimTimerRef.current = null;
    }
    isStartingRef.current = false;
    startingSinceRef.current = 0;
    hasActiveInterimRef.current = false;
    const rec = recognitionRef.current;
    recognitionRef.current = null;
    detachAndAbort(rec);
    releaseWakeLock();
    setIsListening(false);
  }, [clearRestartTimer, clearListeningOffTimer, detachAndAbort, releaseWakeLock]);

  const scheduleListeningOffIfIdle = useCallback(() => {
    clearListeningOffTimer();
    listeningOffTimerRef.current = window.setTimeout(() => {
      listeningOffTimerRef.current = null;
      if (!recognitionRef.current && !isStartingRef.current) {
        setIsListening(false);
      }
    }, 1400);
  }, [clearListeningOffTimer]);

  const scheduleRestart = useCallback(
    (startFn: (fromUserGesture?: boolean) => void, customDelayMs?: number) => {
      if (
        !enabledRef.current ||
        pausedRef.current ||
        blockedRef.current ||
        (typeof document !== 'undefined' && document.visibilityState !== 'visible')
      ) {
        return;
      }
      clearRestartTimer();
      const delay = customDelayMs ?? retryDelayRef.current;
      restartTimerRef.current = window.setTimeout(() => {
        restartTimerRef.current = null;
        startFn(false);
      }, delay);
    },
    [clearRestartTimer]
  );

  const startRecognition = useCallback(
    (fromUserGesture = false) => {
      const Ctor = getSpeechRecognitionCtor();
      if (!Ctor) {
        setStatusNote('এই ব্রাউজারে ভয়েস সাপোর্ট নেই। Chrome ব্যবহার করুন।');
        return;
      }

      if (recognitionRef.current || isStartingRef.current) return;
      if (!fromUserGesture && (blockedRef.current || !enabledRef.current || pausedRef.current)) return;

      if (fromUserGesture) {
        blockedRef.current = false;
        retryDelayRef.current = 80;
        setStatusNote('');
      }

      try {
        const rec = new Ctor();
        rec.continuous = true;
        rec.interimResults = true;
        rec.lang = 'bn-BD';
        rec.maxAlternatives = 1;
        isStartingRef.current = true;
        startingSinceRef.current = Date.now();
        lastActivityAtRef.current = Date.now();
        hasActiveInterimRef.current = false;

        rec.onstart = () => {
          isStartingRef.current = false;
          startingSinceRef.current = 0;
          retryDelayRef.current = 80;
          lastActivityAtRef.current = Date.now();
          clearListeningOffTimer();
          setIsListening(true);
          setStatusNote('');
          requestWakeLock();
        };

        const touchActivity = () => {
          lastActivityAtRef.current = Date.now();
        };
        rec.onaudiostart = touchActivity;
        rec.onsoundstart = touchActivity;
        rec.onspeechstart = touchActivity;

        rec.onresult = (event: SpeechRecognitionEventLike) => {
          lastActivityAtRef.current = Date.now();
          let interim = '';
          let finalStr = '';

          for (let i = event.resultIndex; i < event.results.length; i++) {
            const res = event.results[i];
            const text = res[0]?.transcript?.trim() || '';
            if (!text) continue;
            if (res.isFinal) {
              finalStr += (finalStr ? ' ' : '') + text;
            } else {
              interim += (interim ? ' ' : '') + text;
            }
          }

          hasActiveInterimRef.current = Boolean(interim);

          if (finalStr && interim) {
            // Emit final FIRST, then schedule trailing interim on next tick so React never drops finalStr
            onLiveTextRef.current?.(finalStr, true);
            onFinalTextRef.current?.(finalStr);
            if (deferredInterimTimerRef.current !== null) {
              window.clearTimeout(deferredInterimTimerRef.current);
            }
            const nextInterim = interim;
            deferredInterimTimerRef.current = window.setTimeout(() => {
              deferredInterimTimerRef.current = null;
              onLiveTextRef.current?.(nextInterim, false);
            }, 0);
          } else if (finalStr) {
            onLiveTextRef.current?.(finalStr, true);
            onFinalTextRef.current?.(finalStr);
          } else if (interim) {
            onLiveTextRef.current?.(interim, false);
          }
        };

        rec.onerror = (event: SpeechRecognitionErrorEventLike) => {
          isStartingRef.current = false;
          startingSinceRef.current = 0;
          hasActiveInterimRef.current = false;
          const err = event.error;

          if (err === 'not-allowed' || err === 'service-not-allowed') {
            blockedRef.current = true;
            clearListeningOffTimer();
            setIsListening(false);
            setStatusNote('মাইক পারমিশন বন্ধ আছে — সরাসরি Chrome-এ খুলে Allow করুন।');
            recognitionRef.current = null;
            detachAndAbort(rec);
            releaseWakeLock();
            return;
          }

          // For transient Android errors ('no-speech', 'aborted', 'network', 'audio-capture'),
          // detach handlers cleanly and restart rapidly so thinking pauses never kill the mic.
          retryDelayRef.current = err === 'network' || err === 'audio-capture' ? 280 : 80;
          if (recognitionRef.current === rec) {
            recognitionRef.current = null;
            detachAndAbort(rec);
          }
          scheduleListeningOffIfIdle();
          scheduleRestart(startRecognition, retryDelayRef.current);
        };

        rec.onend = () => {
          isStartingRef.current = false;
          startingSinceRef.current = 0;
          hasActiveInterimRef.current = false;
          if (recognitionRef.current === rec) {
            recognitionRef.current = null;
          }

          if (
            enabledRef.current &&
            !pausedRef.current &&
            !blockedRef.current &&
            (typeof document === 'undefined' || document.visibilityState === 'visible')
          ) {
            // Keep mic indicator smoothly ON during fast 80ms Android Speech hardware recycle
            scheduleListeningOffIfIdle();
            scheduleRestart(startRecognition, 80);
          } else {
            clearListeningOffTimer();
            setIsListening(false);
          }
        };

        recognitionRef.current = rec;
        rec.start();
      } catch {
        isStartingRef.current = false;
        startingSinceRef.current = 0;
        recognitionRef.current = null;
        scheduleListeningOffIfIdle();
        // Never die silently on InvalidStateError — retry quickly with bounded backoff
        retryDelayRef.current = Math.min(550, retryDelayRef.current + 90);
        scheduleRestart(startRecognition, retryDelayRef.current);
      }
    },
    [
      clearListeningOffTimer,
      detachAndAbort,
      releaseWakeLock,
      requestWakeLock,
      scheduleListeningOffIfIdle,
      scheduleRestart,
    ]
  );

  // Force-recycle stuck/sleeping recognizer cleanly without waiting for Android's dropped onend callback
  const forceRecycleRecognition = useCallback(() => {
    const rec = recognitionRef.current;
    recognitionRef.current = null;
    isStartingRef.current = false;
    startingSinceRef.current = 0;
    hasActiveInterimRef.current = false;
    detachAndAbort(rec);
    scheduleRestart(startRecognition, 80);
  }, [detachAndAbort, scheduleRestart, startRecognition]);

  // Resume automatically, run a 2.5s sleep-proof watchdog, acquire wake lock, and revive on focus / gesture
  useEffect(() => {
    if (!isSupported) return;

    if (paused) {
      stopRecognition();
      return;
    }

    if (voiceEnabled && document.visibilityState === 'visible') {
      startRecognition(false);
      requestWakeLock();
    }

    const ensureAlive = () => {
      if (!enabledRef.current || pausedRef.current || blockedRef.current) return;
      if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;

      const now = Date.now();
      const rec = recognitionRef.current;

      // Case 1: No active instance — restart immediately
      if (!rec && !isStartingRef.current) {
        startRecognition(false);
        return;
      }

      // Case 2: Stuck in starting state > 2.5s — force recycle cleanly
      if (isStartingRef.current && startingSinceRef.current > 0 && now - startingSinceRef.current > 2500) {
        forceRecycleRecognition();
        return;
      }

      // Case 3: Android Chrome sat silent > 10s (thinking pause) with no active interim —
      // safely detach handlers, clear ref, abort, and restart in 80ms so it NEVER goes deaf!
      if (
        rec &&
        !isStartingRef.current &&
        !hasActiveInterimRef.current &&
        now - lastActivityAtRef.current > 10000
      ) {
        forceRecycleRecognition();
      }
    };

    const watchdogId = voiceEnabled ? window.setInterval(ensureAlive, 2500) : null;

    const onVisibility = () => {
      if (
        document.visibilityState === 'visible' &&
        enabledRef.current &&
        !pausedRef.current &&
        !blockedRef.current
      ) {
        startRecognition(false);
        requestWakeLock();
      } else if (document.visibilityState === 'hidden') {
        stopRecognition();
      }
    };

    const onFocusOrShow = () => {
      if (
        enabledRef.current &&
        !pausedRef.current &&
        !blockedRef.current &&
        document.visibilityState === 'visible'
      ) {
        requestWakeLock();
        window.setTimeout(() => {
          if (
            !recognitionRef.current &&
            !isStartingRef.current &&
            enabledRef.current &&
            !pausedRef.current
          ) {
            startRecognition(false);
          }
        }, 100);
      }
    };

    const onFirstGesture = () => {
      if (
        enabledRef.current &&
        !pausedRef.current &&
        !blockedRef.current &&
        document.visibilityState === 'visible'
      ) {
        requestWakeLock();
        if (!recognitionRef.current && !isStartingRef.current) {
          startRecognition(false);
        }
      }
    };

    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('focus', onFocusOrShow);
    window.addEventListener('pageshow', onFocusOrShow);
    window.addEventListener('pointerdown', onFirstGesture, { passive: true });
    window.addEventListener('touchstart', onFirstGesture, { passive: true });

    return () => {
      if (watchdogId !== null) window.clearInterval(watchdogId);
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('focus', onFocusOrShow);
      window.removeEventListener('pageshow', onFocusOrShow);
      window.removeEventListener('pointerdown', onFirstGesture);
      window.removeEventListener('touchstart', onFirstGesture);
      stopRecognition();
    };
  }, [
    isSupported,
    voiceEnabled,
    paused,
    startRecognition,
    stopRecognition,
    forceRecycleRecognition,
    requestWakeLock,
  ]);

  const toggleVoice = useCallback(() => {
    if (!isSupported) {
      setStatusNote('এই ব্রাউজারে ভয়েস সাপোর্ট নেই। Chrome ব্যবহার করুন।');
      return;
    }

    if (enabledRef.current && !blockedRef.current) {
      enabledRef.current = false;
      setVoiceEnabled(false);
      setStatusNote('');
      try {
        localStorage.setItem(VOICE_ENABLED_KEY, 'false');
      } catch {
        // Ignore storage error
      }
      stopRecognition();
    } else {
      enabledRef.current = true;
      setVoiceEnabled(true);
      try {
        localStorage.setItem(VOICE_ENABLED_KEY, 'true');
      } catch {
        // Ignore storage error
      }
      startRecognition(true);
    }
  }, [isSupported, startRecognition, stopRecognition]);

  return {
    isSupported,
    voiceEnabled,
    isListening,
    statusNote,
    toggleVoice,
  };
}
