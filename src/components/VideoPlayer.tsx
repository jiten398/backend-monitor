import { useEffect, useRef, useState } from 'react';
import { AlertCircle } from 'lucide-react';

declare global {
  interface Window {
    YT: any;
    onYouTubeIframeAPIReady: (() => void) | undefined;
  }
}

interface VideoPlayerProps {
  videoUrl: string;
  videoType: 'youtube' | 'mp4' | 'movie' | 'music' | 'unsupported';
  isHost: boolean;
  targetTs: number;
  isPlaying: boolean;
  onPlayPause: (playing: boolean) => void;
  onTimeUpdate: (ts: number) => void;
}

function resolveCinemaOsWebUrl(rawUrl: string): string {
  if (!rawUrl) return rawUrl;
  const lower = rawUrl.toLowerCase();

  let target = rawUrl.split('#')[0];
  if (!lower.includes('cinemaos.tech')) {
    const tvStreamo =
      target.match(/\/series\/(\d+)[^?#]*[?&]season=(\d+)[^#]*?[?&]episode=(\d+)/i) ||
      target.match(/\/series\/(\d+)[^?#]*[?&]episode=(\d+)[^#]*?[?&]season=(\d+)/i);
    if (tvStreamo) {
      const reversed = target.includes('episode=') && target.indexOf('episode=') < target.indexOf('season=');
      const season = reversed ? tvStreamo[3] : tvStreamo[2];
      const ep = reversed ? tvStreamo[2] : tvStreamo[3];
      target = `https://cinemaos.tech/player/${tvStreamo[1]}/${season}/${ep}`;
    } else {
      const tvPath = target.match(/\/tv\/(\d+)\/(\d+)\/(\d+)/i);
      if (tvPath) {
        target = `https://cinemaos.tech/player/${tvPath[1]}/${tvPath[2]}/${tvPath[3]}`;
      } else {
        const movieMatch = target.match(/\/movies?\/(\d+)/i);
        if (movieMatch) {
          target = `https://cinemaos.tech/player/${movieMatch[1]}`;
        }
      }
    }
  }

  if (target.toLowerCase().includes('cinemaos.tech/player/')) {
    try {
      const parsed = new URL(target);
      if (!parsed.searchParams.has('theme')) parsed.searchParams.set('theme', '7c3aed');
      if (!parsed.searchParams.has('title')) parsed.searchParams.set('title', 'false');
      if (!parsed.searchParams.has('poster')) parsed.searchParams.set('poster', 'false');
      if (!parsed.searchParams.has('nextButton')) parsed.searchParams.set('nextButton', 'false');
      if (!parsed.searchParams.has('autoNext')) parsed.searchParams.set('autoNext', 'false');
      return parsed.toString();
    } catch {
      return target;
    }
  }

  return target;
}

export function VideoPlayer({
  videoUrl,
  videoType,
  isHost,
  targetTs,
  isPlaying,
  onPlayPause,
  onTimeUpdate
}: VideoPlayerProps) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const cinemaIframeRef = useRef<HTMLIFrameElement>(null);
  const cinemaCurrentTsRef = useRef<number>(0);
  const lastCinemaBroadcastRef = useRef<number>(-1);
  const lastCinemaPlaySentRef = useRef<boolean | null>(null);
  const ytPlayerContainerId = 'youtube-iframe-player';
  const ytPlayerRef = useRef<any>(null);
  const [ytReady, setYtReady] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const cinemaEmbedUrl = videoType === 'movie' ? resolveCinemaOsWebUrl(videoUrl) : '';
  const isCinemaOsAny = videoType === 'movie' && cinemaEmbedUrl.toLowerCase().includes('cinemaos.tech');
  const isCinemaOsPlayer = videoType === 'movie' && cinemaEmbedUrl.toLowerCase().includes('cinemaos.tech/player/');

  // Parse YouTube video ID
  const getYouTubeId = (url: string) => {
    try {
      const parsed = new URL(url);
      if (parsed.hostname.includes('youtu.be')) {
        return parsed.pathname.substring(1);
      }
      if (url.includes('/shorts/')) {
        return url.split('/shorts/')[1].split('?')[0];
      }
      return parsed.searchParams.get('v') || url.split('/embed/')[1]?.split('?')[0];
    } catch {
      return null;
    }
  };

  const youtubeId = videoType === 'youtube' ? getYouTubeId(videoUrl) : null;

  // Initialize YouTube API if needed
  useEffect(() => {
    if (videoType !== 'youtube' || !youtubeId) return;

    if (!window.YT) {
      // Load YouTube API
      const tag = document.createElement('script');
      tag.src = 'https://www.youtube.com/iframe_api';
      const firstScriptTag = document.getElementsByTagName('script')[0];
      firstScriptTag.parentNode?.insertBefore(tag, firstScriptTag);

      window.onYouTubeIframeAPIReady = () => {
        setYtReady(true);
      };
    } else {
      setYtReady(true);
    }
  }, [videoType, youtubeId]);

  // Create YouTube Player
  useEffect(() => {
    if (!ytReady || !youtubeId) return;

    if (ytPlayerRef.current) {
      // If player already exists, load the new video ID
      try {
        ytPlayerRef.current.loadVideoById(youtubeId);
        return;
      } catch (err) {
        console.warn('Failed reloading YT player, re-creating...', err);
      }
    }

    // Initialize player
    try {
      ytPlayerRef.current = new window.YT.Player(ytPlayerContainerId, {
        videoId: youtubeId,
        playerVars: {
          autoplay: isPlaying ? 1 : 0,
          controls: isHost ? 1 : 0, // only host has native controls
          disablekb: isHost ? 0 : 1,
          rel: 0
        },
        events: {
          onReady: () => {
            console.log('YouTube player ready');
            // Initial sync
            if (!isHost) {
              ytPlayerRef.current.seekTo(targetTs, true);
              if (isPlaying) {
                ytPlayerRef.current.playVideo();
              } else {
                ytPlayerRef.current.pauseVideo();
              }
            }
          },
          onStateChange: (event: any) => {
            if (!isHost) return;
            // 1: Playing, 2: Paused
            if (event.data === 1) {
              onPlayPause(true);
            } else if (event.data === 2) {
              onPlayPause(false);
            }
          }
        }
      });
    } catch (err) {
      setErrorMsg('Failed to initialize YouTube IFrame Player');
      console.error(err);
    }

    return () => {
      // Clean up YT player on unmount
      if (ytPlayerRef.current) {
        try {
          ytPlayerRef.current.destroy();
          ytPlayerRef.current = null;
        } catch {}
      }
    };
  }, [ytReady, youtubeId, isHost]);

  // Sync YouTube player states (for participant)
  useEffect(() => {
    if (isHost || videoType !== 'youtube' || !ytPlayerRef.current || typeof ytPlayerRef.current.getPlayerState !== 'function') return;

    // Check if player states match
    const playerState = ytPlayerRef.current.getPlayerState();
    if (isPlaying && playerState !== 1) {
      ytPlayerRef.current.playVideo();
    } else if (!isPlaying && playerState === 1) {
      ytPlayerRef.current.pauseVideo();
    }

    // Drift correction
    const currentTs = ytPlayerRef.current.getCurrentTime();
    const drift = Math.abs(currentTs - targetTs);
    if (drift > 1.8) {
      console.log(`[YouTube Sync] Drift of ${drift.toFixed(2)}s detected, correcting to target ${targetTs}s`);
      ytPlayerRef.current.seekTo(targetTs, true);
    }
  }, [isPlaying, targetTs, isHost, videoType]);

  // YouTube time broadcaster (for host)
  useEffect(() => {
    if (!isHost || videoType !== 'youtube') return;

    const interval = setInterval(() => {
      if (ytPlayerRef.current && typeof ytPlayerRef.current.getCurrentTime === 'function') {
        const state = ytPlayerRef.current.getPlayerState();
        const playing = state === 1;
        onTimeUpdate(ytPlayerRef.current.getCurrentTime());
        // Periodically verify playing state to keep in sync
        onPlayPause(playing);
      }
    }, 1000);

    return () => clearInterval(interval);
  }, [isHost, videoType]);


  // ==================== CINEMAOS EMBED PLAYER SYNC ====================

  useEffect(() => {
    cinemaCurrentTsRef.current = 0;
    lastCinemaBroadcastRef.current = -1;
    lastCinemaPlaySentRef.current = null;
  }, [cinemaEmbedUrl]);

  useEffect(() => {
    if (videoType !== 'movie' || !isCinemaOsPlayer) return;

    const handleCinemaMessage = ({ origin, data }: MessageEvent) => {
      if (origin !== 'https://cinemaos.tech' || !data) return;
      if (data.type === 'PLAYER_EVENT' && data.data) {
        const { event, currentTime } = data.data;
        if (typeof currentTime === 'number' && !Number.isNaN(currentTime)) {
          cinemaCurrentTsRef.current = currentTime;
          if (isHost && Math.abs(currentTime - lastCinemaBroadcastRef.current) >= 1) {
            lastCinemaBroadcastRef.current = currentTime;
            onTimeUpdate(currentTime);
          }
        }
        if (isHost) {
          if (event === 'play') onPlayPause(true);
          else if (event === 'pause') onPlayPause(false);
        }
      }
    };

    window.addEventListener('message', handleCinemaMessage);
    return () => window.removeEventListener('message', handleCinemaMessage);
  }, [videoType, isCinemaOsPlayer, isHost, onPlayPause, onTimeUpdate]);

  useEffect(() => {
    if (isHost || videoType !== 'movie' || !isCinemaOsPlayer) return;
    const win = cinemaIframeRef.current?.contentWindow;
    if (!win) return;

    if (lastCinemaPlaySentRef.current !== isPlaying) {
      lastCinemaPlaySentRef.current = isPlaying;
      win.postMessage({ command: isPlaying ? 'play' : 'pause' }, '*');
    }

    const drift = Math.abs(cinemaCurrentTsRef.current - targetTs);
    if (targetTs >= 0 && drift > 5) {
      win.postMessage({ command: 'seek', time: targetTs }, '*');
    }
  }, [isPlaying, targetTs, isHost, videoType, isCinemaOsPlayer]);

  // ==================== HTML5 RAW MP4 PLAYER SYNC ====================

  // Sync HTML5 raw video player states (for participant)
  useEffect(() => {
    if (isHost || videoType !== 'mp4' || !videoRef.current) return;

    const video = videoRef.current;
    
    // Sync playing status
    if (isPlaying && video.paused) {
      video.play().catch(() => {});
    } else if (!isPlaying && !video.paused) {
      video.pause();
    }

    // Drift correction
    const drift = Math.abs(video.currentTime - targetTs);
    if (drift > 1.5) {
      console.log(`[MP4 Sync] Drift of ${drift.toFixed(2)}s detected, correcting to target ${targetTs}s`);
      video.currentTime = targetTs;
    }
  }, [isPlaying, targetTs, isHost, videoType]);

  // Broadcaster for HTML5 Raw Video (for host)
  const handleHtml5TimeUpdate = () => {
    if (!isHost || !videoRef.current) return;
    onTimeUpdate(videoRef.current.currentTime);
  };

  const handleHtml5Play = () => {
    if (!isHost) return;
    onPlayPause(true);
  };

  const handleHtml5Pause = () => {
    if (!isHost) return;
    onPlayPause(false);
  };

  // Render player according to URL file type
  return (
    <div className="player-container">
      {errorMsg ? (
        <div className="empty-state">
          <AlertCircle size={36} color="var(--color-error)" />
          <h3>Error Loading Player</h3>
          <p>{errorMsg}</p>
        </div>
      ) : videoType === 'youtube' ? (
        <div 
          id={ytPlayerContainerId} 
          style={{ width: '100%', height: '100%', aspectRatio: '16/9' }}
        />
      ) : videoType === 'mp4' ? (
        <video
          ref={videoRef}
          src={videoUrl}
          controls={isHost} // only host controls
          className="video-element"
          onTimeUpdate={handleHtml5TimeUpdate}
          onPlay={handleHtml5Play}
          onPause={handleHtml5Pause}
          autoPlay={isPlaying}
          playsInline
        />
      ) : videoType === 'movie' && isCinemaOsAny ? (
        <iframe
          ref={cinemaIframeRef}
          src={cinemaEmbedUrl}
          className="video-element"
          style={{ width: '100%', height: '100%', border: 'none', aspectRatio: '16/9' }}
          allowFullScreen
          allow="autoplay; encrypted-media"
          title="CinemaOS Player"
        />
      ) : (
        <div className="empty-state">
          <AlertCircle size={36} color="var(--text-muted)" />
          <h3>No Synchronized Player Available</h3>
          <p style={{ maxWidth: '400px', marginTop: '0.5rem' }}>
            Please load a YouTube URL, CinemaOS player link, or raw MP4 link.
          </p>
          <div style={{ marginTop: '1rem', color: 'var(--color-accent)', fontSize: '0.85rem' }}>
            URL Loaded: <code style={{ color: 'var(--text-secondary)' }}>{videoUrl}</code>
          </div>
        </div>
      )}
    </div>
  );
}
