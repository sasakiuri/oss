// SPDX-License-Identifier: Apache-2.0
import { useCallback, useEffect } from 'react';

import shotSound from '@/assets/sounds/shot.wav';
import { useConnectionStore } from '@/renderer/presentation/stores/connectionStore';
import { usePreferencesStore } from '@/renderer/presentation/stores/preferencesStore';
import { IMMEDIATE_SHOT_FEEDBACK_DEVICE_IDS } from '@/shared/target/targetDevices';

// Share one audio context and decoded buffer across hook instances.

let sharedCtx: AudioContext | null = null;
let sharedBuffer: AudioBuffer | null = null;
let sharedActiveSource: AudioBufferSourceNode | null = null;
let initialized = false;
let cleanupFn: (() => void) | null = null;

function ensureInitialized(): void {
  if (initialized) return;

  const ctx = new AudioContext({ latencyHint: 'interactive' });
  initialized = true;
  sharedCtx = ctx;

  // Immediately resume on app startup (attempt even before user gesture)
  void ctx.resume().catch(() => {});

  /** Play a silent buffer to pre-initialize the OS audio output stream */
  const warmup = () => {
    const src = ctx.createBufferSource();
    src.buffer = ctx.createBuffer(1, 1, ctx.sampleRate);
    src.connect(ctx.destination);
    src.start();
  };

  fetch(shotSound)
    .then((res) => res.arrayBuffer())
    .then((arrayBuffer) => ctx.decodeAudioData(arrayBuffer))
    .then((decoded) => {
      // Guard against stale closure after reset
      if (sharedCtx !== ctx) return;
      sharedBuffer = decoded;

      // Keep the decoded buffer usable if the output stream cannot be warmed up.
      try {
        warmup();
      } catch {
        /* Playback can still use the decoded buffer. */
      }
    })
    .catch(() => {
      // Retry fetching or decoding when a hook next initializes audio.
      if (sharedCtx === ctx) {
        cleanupFn?.();
        cleanupFn = null;
        sharedCtx = null;
        initialized = false;
      }
    });

  // Retry resume on user input if the browser blocks automatic playback.
  let gestureResolved = false;
  const onGesture = async () => {
    if (gestureResolved) return;
    try {
      await ctx.resume();
      warmup();
      gestureResolved = true;
      window.removeEventListener('pointerdown', onGesture);
      window.removeEventListener('keydown', onGesture);
    } catch {
      /* On resume failure, retry on next gesture */
    }
  };
  window.addEventListener('pointerdown', onGesture);
  window.addEventListener('keydown', onGesture);

  // Reopen the audio output stream after suspension.
  ctx.onstatechange = () => {
    if (ctx.state === 'suspended') {
      void ctx.resume().catch(() => {});
    }
    if (ctx.state === 'running') {
      warmup();
    }
  };

  const onVisibilityChange = () => {
    if (document.visibilityState === 'visible' && ctx.state === 'running') {
      warmup();
    }
  };
  document.addEventListener('visibilitychange', onVisibilityChange);

  // Store cleanup for full teardown (test reset)
  cleanupFn = () => {
    window.removeEventListener('pointerdown', onGesture);
    window.removeEventListener('keydown', onGesture);
    ctx.onstatechange = null;
    document.removeEventListener('visibilitychange', onVisibilityChange);
    ctx.close();
  };
}

// Tests reset the shared audio state between runs.
export function _resetAudioPlaybackForTest(): void {
  cleanupFn?.();
  cleanupFn = null;
  sharedCtx = null;
  sharedBuffer = null;
  sharedActiveSource = null;
  initialized = false;
}

/**
 * Shares a cached AudioBuffer and AudioContext across hook instances.
 * A silent buffer warms the output stream after loading or resuming audio.
 * User gestures resume suspended audio; each shot stops the previous sound.
 */
export function useAudioPlayback() {
  useEffect(() => {
    ensureInitialized();
  }, []);

  /**
   * Play the cached AudioBuffer at the specified gain.
   *
   * If the AudioContext is not in 'running' state (e.g. suspended after idle,
   * or interrupted by the OS), attempts resume() before playback.
   * Uses best-effort: plays regardless of whether resume succeeds.
   */
  const playBuffer = useCallback((gain: number) => {
    const ctx = sharedCtx;
    const buffer = sharedBuffer;
    if (!ctx || !buffer) return;

    const play = () => {
      // Monophonic: stop previous playback
      if (sharedActiveSource) {
        try {
          sharedActiveSource.stop();
        } catch {
          /* already stopped */
        }
      }

      const source = ctx.createBufferSource();
      source.buffer = buffer;

      const gainNode = ctx.createGain();
      gainNode.gain.value = gain;

      source.connect(gainNode);
      gainNode.connect(ctx.destination);

      sharedActiveSource = source;
      source.onended = () => {
        if (sharedActiveSource === source) {
          sharedActiveSource = null;
        }
      };

      source.start();
    };

    if (ctx.state !== 'running') {
      void ctx.resume().then(play, play);
    } else {
      play();
    }
  }, []);

  /** Play impact sound at the store's audioVolume when a supported target is connected. */
  const playShotSound = useCallback(() => {
    const { deviceId } = useConnectionStore.getState();
    const { audioVolume } = usePreferencesStore.getState();
    if (deviceId === null || !IMMEDIATE_SHOT_FEEDBACK_DEVICE_IDS.has(deviceId)) return;
    if (audioVolume === 0) return;
    playBuffer(audioVolume / 100);
  }, [playBuffer]);

  /** Play a test sound at the specified volume (0-100). */
  const playTestSound = useCallback(
    (volume: number) => {
      if (volume === 0) return;
      playBuffer(volume / 100);
    },
    [playBuffer],
  );

  return { playShotSound, playTestSound };
}
