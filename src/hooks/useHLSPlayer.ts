/**
 * useHLSPlayer.ts
 * 
 * Dashboard hook that manages HLS stream playback for camera feeds,
 * video gallery streams, and screen share feeds.
 * 
 * Uses hls.js library for cross-browser HLS playback.
 * Falls back to native <video> HLS support on Safari.
 * 
 * Streams are served from Supabase Storage or any HTTP endpoint
 * as .m3u8 playlists with .ts segments.
 */

import { useEffect, useRef, useState, useCallback } from 'react';

// Types for HLS stream sources
export interface HLSStreamSource {
  type: 'camera' | 'screenshare' | 'video';
  deviceId: string;
  url: string; // HLS .m3u8 playlist URL
  label: string;
}

interface HLSPlayerState {
  isPlaying: boolean;
  isBuffering: boolean;
  error: string | null;
  currentSource: HLSStreamSource | null;
}

/**
 * Dynamically load hls.js from CDN if not already loaded.
 * This avoids adding it as a build dependency.
 */
async function loadHlsJs(): Promise<any> {
  // Check if already loaded
  if ((window as any).Hls) {
    return (window as any).Hls;
  }

  return new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = 'https://cdn.jsdelivr.net/npm/hls.js@1.5.17/dist/hls.min.js';
    script.crossOrigin = 'anonymous';
    script.async = true;
    script.onload = () => {
      if ((window as any).Hls) {
        resolve((window as any).Hls);
      } else {
        reject(new Error('hls.js failed to load'));
      }
    };
    script.onerror = () => reject(new Error('Failed to load hls.js from CDN'));
    document.head.appendChild(script);
  });
}

export function useHLSPlayer() {
  const [state, setState] = useState<HLSPlayerState>({
    isPlaying: false,
    isBuffering: false,
    error: null,
    currentSource: null,
  });

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const hlsInstanceRef = useRef<any>(null);
  const HlsRef = useRef<any>(null);

  // Initialize hls.js library on mount
  useEffect(() => {
    loadHlsJs()
      .then((Hls) => {
        HlsRef.current = Hls;
        console.log('[HLSPlayer] hls.js loaded successfully');
      })
      .catch((err) => {
        console.warn('[HLSPlayer] hls.js failed to load, using native HLS support:', err);
      });

    return () => {
      destroyHls();
    };
  }, []);

  const destroyHls = useCallback(() => {
    if (hlsInstanceRef.current) {
      hlsInstanceRef.current.destroy();
      hlsInstanceRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.pause();
      videoRef.current.removeAttribute('src');
      videoRef.current.load();
    }
    setState(prev => ({
      ...prev,
      isPlaying: false,
      isBuffering: false,
      error: null,
      currentSource: null,
    }));
  }, []);

  /**
   * Attach the HLS player to a video element and start playing a source.
   */
  const playStream = useCallback((videoEl: HTMLVideoElement, source: HLSStreamSource) => {
    // Destroy any existing HLS instance
    destroyHls();
    
    videoRef.current = videoEl;

    setState(prev => ({
      ...prev,
      currentSource: source,
      isBuffering: true,
      error: null,
    }));

    const Hls = HlsRef.current;

    if (Hls && Hls.isSupported()) {
      // Use hls.js for browsers that don't support HLS natively
      const hls = new Hls({
        enableWorker: true,
        lowLatencyMode: true,
        maxBufferLength: 10,
        maxMaxBufferLength: 30,
        liveSyncDurationCount: 3,
        liveMaxLatencyDurationCount: 6,
      });

      hlsInstanceRef.current = hls;

      hls.on(Hls.Events.MANIFEST_PARSED, () => {
        console.log('[HLSPlayer] Manifest parsed, starting playback');
        videoEl.play().catch((e: any) => console.warn('Autoplay blocked:', e));
        setState(prev => ({ ...prev, isPlaying: true, isBuffering: false }));
      });

      hls.on(Hls.Events.ERROR, (_event: any, data: any) => {
        console.error('[HLSPlayer] Error:', data);
        if (data.fatal) {
          switch (data.type) {
            case Hls.ErrorTypes.NETWORK_ERROR:
              console.warn('[HLSPlayer] Fatal network error, attempting recovery...');
              hls.startLoad();
              break;
            case Hls.ErrorTypes.MEDIA_ERROR:
              console.warn('[HLSPlayer] Fatal media error, attempting recovery...');
              hls.recoverMediaError();
              break;
            default:
              setState(prev => ({ ...prev, error: 'Stream playback failed', isPlaying: false }));
              hls.destroy();
              break;
          }
        }
      });

      hls.on(Hls.Events.FRAG_BUFFERED, () => {
        setState(prev => ({ ...prev, isBuffering: false }));
      });

      hls.loadSource(source.url);
      hls.attachMedia(videoEl);

    } else if (videoEl.canPlayType('application/vnd.apple.mpegurl')) {
      // Safari has native HLS support
      videoEl.src = source.url;
      videoEl.addEventListener('loadedmetadata', () => {
        videoEl.play().catch((e) => console.warn('Autoplay blocked:', e));
        setState(prev => ({ ...prev, isPlaying: true, isBuffering: false }));
      });
      videoEl.addEventListener('error', () => {
        setState(prev => ({ ...prev, error: 'Stream playback failed', isPlaying: false }));
      });

    } else {
      setState(prev => ({
        ...prev,
        error: 'HLS playback is not supported in this browser',
        isBuffering: false,
      }));
    }
  }, [destroyHls]);

  /**
   * Stop the current stream.
   */
  const stopStream = useCallback(() => {
    destroyHls();
  }, [destroyHls]);

  /**
   * Set the video element reference (for binding in JSX).
   */
  const setVideoElement = useCallback((el: HTMLVideoElement | null) => {
    videoRef.current = el;
  }, []);

  return {
    ...state,
    playStream,
    stopStream,
    setVideoElement,
  };
}
