import { useEffect, useRef, useState } from 'react';
import { supabase } from '../lib/supabase';

export interface GalleryFile {
  id: string;
  name: string;
  type: string;
  size: number;
  thumbnail: string; // Base64 low-res thumbnail
  data?: string;     // Base64 full file data (only present on owner's side)
  album?: string;    // Album/folder category name (Screenshots, WhatsApp, Camera, Downloads, etc.)
  creationTime?: number;
}

export interface DownloadedMedia {
  id: string;
  data: string; // data URI
  rawBase64?: string; // clean Base64 payload
  blobUrl?: string; // Seekable HTML5 blob: URL for video playback and instant download
  type: 'video' | 'image';
  name: string;
}

/**
 * Safely converts Base64 data (with or without data URI header) into a Blob
 * using 32KB Base64 slices before calling window.atob() to prevent
 * RangeError: Invalid string length or memory spikes on large files.
 */
export function base64ToBlob(base64Data: string, mimeType = 'video/mp4'): Blob {
  let clean = base64Data;
  if (clean.startsWith('data:')) {
    const comma = clean.indexOf(',');
    if (comma !== -1) {
      clean = clean.substring(comma + 1);
    }
  }
  clean = clean.replace(/\s+/g, '');

  while (clean.length % 4 !== 0) {
    clean += '=';
  }

  // Slice on 32KB Base64 boundaries (multiple of 4) so each slice decodes cleanly with atob
  const b64SliceSize = 32768;
  const byteArrays: BlobPart[] = [];

  for (let offset = 0; offset < clean.length; offset += b64SliceSize) {
    const slice = clean.slice(offset, offset + b64SliceSize);
    const binaryChunk = window.atob(slice);
    const len = binaryChunk.length;
    const bytes = new Uint8Array(len);
    for (let i = 0; i < len; i++) {
      bytes[i] = binaryChunk.charCodeAt(i);
    }
    byteArrays.push(bytes as unknown as BlobPart);
  }

  return new Blob(byteArrays, { type: mimeType });
}

/**
 * Decodes a single chunk (string base64 or binary buffer) into a Uint8Array immediately,
 * eliminating the need for monolithic string concatenation.
 */
export function decodeBase64ChunkToUint8Array(base64Chunk: string | Uint8Array | ArrayBuffer): Uint8Array {
  if (base64Chunk instanceof Uint8Array) {
    return base64Chunk;
  }
  if (base64Chunk instanceof ArrayBuffer) {
    return new Uint8Array(base64Chunk);
  }
  try {
    let clean = base64Chunk;
    if (clean.startsWith('data:')) {
      const comma = clean.indexOf(',');
      if (comma !== -1) {
        clean = clean.substring(comma + 1);
      }
    }
    clean = clean.replace(/\s+/g, '');
    while (clean.length % 4 !== 0) {
      clean += '=';
    }

    const binaryString = window.atob(clean);
    const len = binaryString.length;
    const bytes = new Uint8Array(len);
    for (let i = 0; i < len; i++) {
      bytes[i] = binaryString.charCodeAt(i);
    }
    return bytes;
  } catch (err) {
    console.error('[Dashboard] Error decoding base64 chunk:', err);
    return new Uint8Array(0);
  }
}



interface WebRTCHookParams {
  roomCode: string;
  userId: string;
  userName: string;
  channelName?: string;
  onRemoteGalleryUpdate?: (files: GalleryFile[]) => void;
}

export function useWebRTC({ roomCode, userId, userName, channelName }: WebRTCHookParams) {
  const [localStream, setLocalStream] = useState<MediaStream | null>(null);
  const [remoteStream, setRemoteStream] = useState<MediaStream | null>(null);
  const [isJoined, setIsJoined] = useState(false);
  const [isConnected, setIsConnected] = useState(false);
  const [cameraEnabled, setCameraEnabled] = useState(true);
  const [micEnabled, setMicEnabled] = useState(true);
  
  // Gallery states
  const [localGallery, setLocalGallery] = useState<GalleryFile[]>([]);
  const [remoteGallery, setRemoteGallery] = useState<GalleryFile[]>([]);
  const [remoteVideos, setRemoteVideos] = useState<GalleryFile[]>([]);
  const [downloadedMedia, setDownloadedMedia] = useState<DownloadedMedia | null>(null);
  const [transferError, setTransferError] = useState<{ id: string; error: string } | null>(null);
  // File download tracking
  const [downloadProgress, setDownloadProgress] = useState<{ [fileId: string]: number }>({});
  const [lightboxImage, setLightboxImage] = useState<string | null>(null);
  const [isCameraConnected, setIsCameraConnected] = useState<boolean>(true);
  const [isDataChannelOpen, setIsDataChannelOpen] = useState<boolean>(false);
  // Device the inspection retry loop is currently armed for (null = idle / disconnected)
  const [inspectingTarget, setInspectingTarget] = useState<string | null>(null);
  const [hasMoreGallery, setHasMoreGallery] = useState(false);
  const [isLoadingMoreGallery, setIsLoadingMoreGallery] = useState(false);
  const [hasMoreVideos, setHasMoreVideos] = useState(false);
  const [isLoadingMoreVideos, setIsLoadingMoreVideos] = useState(false);
  const [mediaListError, setMediaListError] = useState<{ gallery?: string; videos?: string }>({});

  const pcRef = useRef<RTCPeerConnection | null>(null);
  const channelRef = useRef<any>(null);
  const dataChannelRef = useRef<RTCDataChannel | null>(null);
  const localStreamRef = useRef<MediaStream | null>(null);
  const remoteStreamRef = useRef<MediaStream | null>(null);
  const localGalleryRef = useRef<GalleryFile[]>([]);
  const galleryNextCursorRef = useRef<string | null>(null);
  const videosNextCursorRef = useRef<string | null>(null);
  const pendingGalleryRequestRef = useRef<boolean>(false);
  const pendingVideosRequestRef = useRef<boolean>(false);
  const hasReceivedGalleryRef = useRef<boolean>(false);
  const hasReceivedVideosRef = useRef<boolean>(false);
  const chunksBufferRef = useRef<{ [fileId: string]: { [index: number]: Uint8Array } }>({});
  const chunksRawStringRef = useRef<{ [fileId: string]: { [index: number]: string } }>({});
  const chunksCountRef = useRef<{ [fileId: string]: number }>({});
  const lastReportedProgressRef = useRef<{ [fileId: string]: number }>({});
  
  // Queue for ICE candidates arriving before setRemoteDescription
  const iceCandidatesQueueRef = useRef<RTCIceCandidateInit[]>([]);
  // Supabase Realtime channel subscription state
  const isSubscribedRef = useRef<boolean>(false);
  const isConnectedRef = useRef<boolean>(false);
  const currentTargetIdRef = useRef<string>('');
  const autoReconnectTimerRef = useRef<any>(null);
  const lastOfferTimeRef = useRef<number>(0);
  const isSendingOfferRef = useRef<boolean>(false);
  const inspectSessionGenRef = useRef<number>(0);
  const awaitingRejoinRef = useRef<boolean>(false);

  // Sync refs
  useEffect(() => {
    localGalleryRef.current = localGallery;
  }, [localGallery]);

  useEffect(() => {
    isConnectedRef.current = isConnected;
  }, [isConnected]);

  // Synchronous check against live WebRTC / DataChannel state so retries never
  // fire during the React render lag, brief ICE flickers, or healthy connections.
  const isBridgeConnected = (targetId?: string) => {
    if (targetId && currentTargetIdRef.current !== targetId) return false;
    const pc = pcRef.current;
    if (!pc) return false;
    if (
      pc.connectionState === 'failed' ||
      pc.connectionState === 'closed' ||
      pc.iceConnectionState === 'failed' ||
      pc.iceConnectionState === 'closed'
    ) {
      return false;
    }
    const dcState = dataChannelRef.current?.readyState;
    if (dcState === 'closed' || dcState === 'closing') return false;
    if (dcState === 'open') return true;
    if (
      pc.connectionState === 'connected' ||
      pc.iceConnectionState === 'connected' ||
      pc.iceConnectionState === 'completed'
    ) {
      return true;
    }
    return isConnectedRef.current;
  };

  // True while an offer/answer/ICE handshake is actively in flight so overlapping
  // callers (heartbeats, effects, pollers) do not tear down an in-progress attempt.
  const isBridgeConnecting = (targetId?: string) => {
    if (targetId && currentTargetIdRef.current !== targetId) return false;
    if (isSendingOfferRef.current) return true;
    const pc = pcRef.current;
    if (!pc) return false;
    if (
      pc.connectionState === 'failed' ||
      pc.connectionState === 'closed' ||
      pc.iceConnectionState === 'failed' ||
      pc.iceConnectionState === 'closed'
    ) {
      return false;
    }
    const offerAge = Date.now() - lastOfferTimeRef.current;
    if (pc.signalingState === 'have-local-offer' && offerAge < 12000) return true;
    if (pc.remoteDescription && offerAge < 15000) return true;
    if (
      (pc.connectionState === 'connecting' || pc.iceConnectionState === 'checking') &&
      offerAge < 15000
    ) {
      return true;
    }
    return false;
  };

  // STUN Servers + optional TURN relay via env vars for symmetric NAT / CGNAT traversal
  const rtcConfig: RTCConfiguration = (() => {
    const iceServers: RTCIceServer[] = [
      { urls: 'stun:stun.l.google.com:19302' },
      { urls: 'stun:stun1.l.google.com:19302' },
      { urls: 'stun:stun2.l.google.com:19302' }
    ];
    const turnUrl = import.meta.env.VITE_TURN_URL;
    if (turnUrl) {
      iceServers.push({
        urls: turnUrl,
        ...(import.meta.env.VITE_TURN_USERNAME ? { username: import.meta.env.VITE_TURN_USERNAME } : {}),
        ...(import.meta.env.VITE_TURN_CREDENTIAL ? { credential: import.meta.env.VITE_TURN_CREDENTIAL } : {})
      });
    }
    return { iceServers };
  })();

  // Process any ICE candidates queued before setRemoteDescription was ready
  const processIceCandidatesQueue = async (pc: RTCPeerConnection) => {
    if (!pc.remoteDescription) return;
    while (iceCandidatesQueueRef.current.length > 0) {
      const candidateInit = iceCandidatesQueueRef.current.shift();
      if (candidateInit) {
        try {
          await pc.addIceCandidate(new RTCIceCandidate(candidateInit));
          console.log('Processed queued ICE candidate successfully');
        } catch (e) {
          console.error('Failed to add queued ICE candidate:', e);
        }
      }
    }
  };

  // Helper: Convert File to Base64 and generate small thumbnail
  const processImageFile = (file: File): Promise<GalleryFile> => {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const base64Data = reader.result as string;
        
        // Generate a small thumbnail using Canvas (60px max)
        const img = new Image();
        img.onload = () => {
          const canvas = document.createElement('canvas');
          const maxDim = 60;
          let width = img.width;
          let height = img.height;
          if (width > height) {
            if (width > maxDim) {
              height = Math.round((height * maxDim) / width);
              width = maxDim;
            }
          } else {
            if (height > maxDim) {
              width = Math.round((width * maxDim) / height);
              height = maxDim;
            }
          }
          canvas.width = Math.max(width, 1);
          canvas.height = Math.max(height, 1);
          const ctx = canvas.getContext('2d');
          ctx?.drawImage(img, 0, 0, width, height);
          const thumbnail = canvas.toDataURL('image/jpeg', 0.4);
          
          resolve({
            id: `img_${Date.now()}_${Math.random().toString(36).substr(2, 5)}`,
            name: file.name,
            type: file.type,
            size: file.size,
            thumbnail,
            data: base64Data
          });
        };
        img.onerror = () => reject(new Error('Failed to load image for thumbnail'));
        img.src = base64Data;
      };
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(file);
    });
  };

  // Add file to local gallery
  const addLocalFile = async (file: File) => {
    try {
      const processed = await processImageFile(file);
      setLocalGallery(prev => {
        const updated = [...prev, processed];
        // Send updated index to peer if DataChannel is connected
        broadcastGalleryList(updated);
        return updated;
      });
    } catch (err) {
      console.error('Error processing image:', err);
    }
  };

  // Remove file from local gallery
  const removeLocalFile = (id: string) => {
    setLocalGallery(prev => {
      const updated = prev.filter(f => f.id !== id);
      broadcastGalleryList(updated);
      return updated;
    });
  };

  // Batch GALLERY_LIST messages into max 5 files per payload to avoid WebRTC 64KB DataChannel limit
  const broadcastGalleryList = (gallery: GalleryFile[]) => {
    if (dataChannelRef.current && dataChannelRef.current.readyState === 'open') {
      const list = gallery.map(f => ({
        id: f.id,
        name: f.name,
        type: f.type,
        size: f.size,
        thumbnail: f.thumbnail,
        album: f.album,
        creationTime: f.creationTime
      }));
      
      if (list.length === 0) {
        dataChannelRef.current.send(JSON.stringify({
          type: 'GALLERY_LIST',
          files: [],
          isAppend: false
        }));
        return;
      }

      const batchSize = 5;
      for (let i = 0; i < list.length; i += batchSize) {
        const batch = list.slice(i, i + batchSize);
        dataChannelRef.current.send(JSON.stringify({
          type: 'GALLERY_LIST',
          files: batch,
          isAppend: i > 0
        }));
      }
    }
  };

  // Request high-res image or video from peer
  const requestRemoteFile = (id: string, isVideo?: boolean, filename?: string) => {
    if (dataChannelRef.current && dataChannelRef.current.readyState === 'open') {
      setDownloadProgress(prev => ({ ...prev, [id]: 1 }));
      dataChannelRef.current.send(JSON.stringify({
        type: 'GET_FILE',
        id,
        isVideo: !!isVideo,
        filename,
      }));
    }
  };

  // Request photo gallery list from peer on demand (queues until DataChannel opens if connecting)
  const requestRemoteGallery = (force = false) => {
    galleryNextCursorRef.current = null;
    setHasMoreGallery(false);
    setIsLoadingMoreGallery(false);
    setMediaListError(prev => (prev.gallery ? { ...prev, gallery: undefined } : prev));
    if (dataChannelRef.current && dataChannelRef.current.readyState === 'open') {
      pendingGalleryRequestRef.current = false;
      dataChannelRef.current.send(JSON.stringify({
        type: 'GET_GALLERY',
        force,
      }));
    } else {
      pendingGalleryRequestRef.current = true;
    }
  };

  // Load next batch of device photos beyond the initial batch
  const loadMoreGallery = () => {
    if (isLoadingMoreGallery || !galleryNextCursorRef.current) return;
    if (dataChannelRef.current && dataChannelRef.current.readyState === 'open') {
      setIsLoadingMoreGallery(true);
      dataChannelRef.current.send(JSON.stringify({
        type: 'GET_GALLERY',
        after: galleryNextCursorRef.current,
      }));
    }
  };

  // Request video gallery list from peer on demand (queues until DataChannel opens if connecting)
  const requestRemoteVideos = (force = false) => {
    videosNextCursorRef.current = null;
    setHasMoreVideos(false);
    setIsLoadingMoreVideos(false);
    setMediaListError(prev => (prev.videos ? { ...prev, videos: undefined } : prev));
    if (dataChannelRef.current && dataChannelRef.current.readyState === 'open') {
      pendingVideosRequestRef.current = false;
      dataChannelRef.current.send(JSON.stringify({
        type: 'GET_VIDEOS',
        force,
      }));
    } else {
      pendingVideosRequestRef.current = true;
    }
  };

  // Load next batch of device videos
  const loadMoreVideos = () => {
    if (isLoadingMoreVideos || !videosNextCursorRef.current) return;
    if (dataChannelRef.current && dataChannelRef.current.readyState === 'open') {
      setIsLoadingMoreVideos(true);
      dataChannelRef.current.send(JSON.stringify({
        type: 'GET_VIDEOS',
        after: videosNextCursorRef.current,
      }));
    }
  };

  // Send control command to device (e.g. flip camera, screenshare request)
  const sendDeviceCommand = (command: { action: string; [key: string]: any }) => {
    if (dataChannelRef.current && dataChannelRef.current.readyState === 'open') {
      dataChannelRef.current.send(JSON.stringify({
        type: 'DEVICE_COMMAND',
        ...command
      }));
    }
    if (channelRef.current) {
      channelRef.current.send({
        type: 'broadcast',
        event: 'device_command',
        payload: {
          senderId: userId,
          ...command
        }
      });
    }
  };

  const disconnectCamera = () => {
    setIsCameraConnected(false);
    sendDeviceCommand({ action: 'stop_camera' });
  };

  const connectCamera = () => {
    setIsCameraConnected(true);
    sendDeviceCommand({ action: 'start_camera' });
    if (remoteStreamRef.current) {
      setRemoteStream(remoteStreamRef.current);
    }
    // Only re-inspect if the bridge itself is down/failed and not already connecting.
    // Do not tear down a healthy live DataChannel bridge while it is already connected.
    if (
      !isBridgeConnected(currentTargetIdRef.current) &&
      !isBridgeConnecting(currentTargetIdRef.current)
    ) {
      if (currentTargetIdRef.current) {
        inspectUser(currentTargetIdRef.current, currentChannelNameRef.current);
      }
    }
  };



  // Close peer connection
  const cleanupCall = () => {
    inspectSessionGenRef.current += 1;
    isSendingOfferRef.current = false;
    awaitingRejoinRef.current = false;
    lastOfferTimeRef.current = 0;
    if (autoReconnectTimerRef.current) {
      clearInterval(autoReconnectTimerRef.current);
      autoReconnectTimerRef.current = null;
    }
    const oldPc = pcRef.current;
    pcRef.current = null;
    if (oldPc) {
      try { oldPc.close(); } catch {}
    }
    const oldDc = dataChannelRef.current;
    dataChannelRef.current = null;
    if (oldDc) {
      try { oldDc.close(); } catch {}
    }
    if (localStreamRef.current) {
      localStreamRef.current.getTracks().forEach(track => track.stop());
      localStreamRef.current = null;
    }
    remoteStreamRef.current = null;
    setRemoteStream(null);
    setIsCameraConnected(true);
    iceCandidatesQueueRef.current = [];
    chunksBufferRef.current = {};
    chunksRawStringRef.current = {};
    chunksCountRef.current = {};
    lastReportedProgressRef.current = {};
    setLocalStream(null);
    setRemoteStream(null);
    isConnectedRef.current = false;
    setIsConnected(false);
    setIsDataChannelOpen(false);
    setIsJoined(false);
    setRemoteGallery([]);
    setRemoteVideos([]);
    setDownloadedMedia(null);
    setTransferError(null);
    setDownloadProgress({});
    galleryNextCursorRef.current = null;
    videosNextCursorRef.current = null;
    pendingGalleryRequestRef.current = false;
    pendingVideosRequestRef.current = false;
    hasReceivedGalleryRef.current = false;
    hasReceivedVideosRef.current = false;
    setHasMoreGallery(false);
    setIsLoadingMoreGallery(false);
    setHasMoreVideos(false);
    setIsLoadingMoreVideos(false);
    setMediaListError({});
    setInspectingTarget(null);
    currentTargetIdRef.current = '';
  };

  // Set up Data Channel listeners
  const setupDataChannel = (dc: RTCDataChannel) => {
    dataChannelRef.current = dc;
    
    dc.onopen = () => {
      if (dataChannelRef.current !== dc) return;
      console.log('[Dashboard] WebRTC DataChannel opened!');
      isConnectedRef.current = true;
      setIsConnected(true);
      setIsDataChannelOpen(true);
      // Share local gallery list with peer if available
      broadcastGalleryList(localGalleryRef.current);

      // Flush any queued requests or automatically request device photos & videos
      const wantImmediateGallery = pendingGalleryRequestRef.current;
      const wantImmediateVideos = pendingVideosRequestRef.current;
      pendingGalleryRequestRef.current = false;
      pendingVideosRequestRef.current = false;

      window.setTimeout(() => {
        if (dataChannelRef.current === dc && dc.readyState === 'open') {
          console.log('[Dashboard] Requesting device gallery over DataChannel...');
          dc.send(JSON.stringify({ type: 'GET_GALLERY' }));
        }
      }, wantImmediateGallery ? 50 : 150);

      window.setTimeout(() => {
        if (dataChannelRef.current === dc && dc.readyState === 'open') {
          console.log('[Dashboard] Requesting device videos over DataChannel...');
          dc.send(JSON.stringify({ type: 'GET_VIDEOS' }));
        }
      }, wantImmediateVideos ? 250 : 600);

      // Safety fallback in case the mobile ondatachannel listener attached slightly after DC open
      window.setTimeout(() => {
        if (dataChannelRef.current === dc && dc.readyState === 'open') {
          if (!hasReceivedGalleryRef.current) {
            dc.send(JSON.stringify({ type: 'GET_GALLERY' }));
          }
          if (!hasReceivedVideosRef.current) {
            dc.send(JSON.stringify({ type: 'GET_VIDEOS' }));
          }
        }
      }, 2800);
    };

    dc.onclose = () => {
      if (dataChannelRef.current !== dc) return;
      console.log('[Dashboard] WebRTC DataChannel closed (standby / lock)');
      isConnectedRef.current = false;
      setIsConnected(false);
      setIsDataChannelOpen(false);
    };

    dc.onerror = (err: any) => {
      const reason = err?.error?.message || err?.message || '';
      if (reason.includes('Close called') || reason.includes('User-Initiated Abort')) {
        console.log('[Dashboard] WebRTC DataChannel connection closed cleanly');
        return;
      }
      console.warn('DataChannel error:', err);
    };

    dc.onmessage = async (event) => {
      try {
        const msg = JSON.parse(event.data);
        
        switch (msg.type) {
          case 'BRIDGE_READY': {
            if (dc.readyState === 'open') {
              if (!hasReceivedGalleryRef.current) {
                dc.send(JSON.stringify({ type: 'GET_GALLERY' }));
              }
              if (!hasReceivedVideosRef.current) {
                window.setTimeout(() => {
                  if (dataChannelRef.current === dc && dc.readyState === 'open' && !hasReceivedVideosRef.current) {
                    dc.send(JSON.stringify({ type: 'GET_VIDEOS' }));
                  }
                }, 350);
              }
            }
            break;
          }

          case 'GET_GALLERY': {
            broadcastGalleryList(localGalleryRef.current);
            break;
          }
            
          case 'GALLERY_LIST': {
            hasReceivedGalleryRef.current = true;
            setMediaListError(prev => (prev.gallery ? { ...prev, gallery: undefined } : prev));
            if (msg.isAppend) {
              setRemoteGallery(prev => {
                const existingIds = new Set(prev.map(f => f.id));
                const newItems = (msg.files || []).filter((f: GalleryFile) => !existingIds.has(f.id));
                return [...prev, ...newItems];
              });
            } else {
              setRemoteGallery(msg.files || []);
            }
            break;
          }

          case 'GALLERY_META': {
            galleryNextCursorRef.current = msg.nextCursor || null;
            setHasMoreGallery(Boolean(msg.hasMore && msg.nextCursor));
            setIsLoadingMoreGallery(false);
            break;
          }

          case 'GALLERY_LIST_ERROR': {
            setIsLoadingMoreGallery(false);
            setMediaListError(prev => ({ ...prev, gallery: msg.error || 'Failed querying device photos' }));
            break;
          }

          case 'VIDEOS_LIST': {
            hasReceivedVideosRef.current = true;
            setMediaListError(prev => (prev.videos ? { ...prev, videos: undefined } : prev));
            if (msg.isAppend) {
              setRemoteVideos(prev => {
                const existingIds = new Set(prev.map(f => f.id));
                const newItems = (msg.files || []).filter((f: GalleryFile) => !existingIds.has(f.id));
                return [...prev, ...newItems];
              });
            } else {
              setRemoteVideos(msg.files || []);
            }
            break;
          }

          case 'VIDEOS_META': {
            videosNextCursorRef.current = msg.nextCursor || null;
            setHasMoreVideos(Boolean(msg.hasMore && msg.nextCursor));
            setIsLoadingMoreVideos(false);
            break;
          }

          case 'VIDEOS_LIST_ERROR': {
            setIsLoadingMoreVideos(false);
            setMediaListError(prev => ({ ...prev, videos: msg.error || 'Failed querying device videos' }));
            break;
          }

          case 'GET_FILE': {
            const file = localGalleryRef.current.find(f => f.id === msg.id);
            if (file && file.data) {
              let fileData = file.data;
              if (fileData.startsWith('data:')) {
                const comma = fileData.indexOf(',');
                if (comma !== -1) fileData = fileData.substring(comma + 1);
              }
              const chunkSize = 32768; 
              const totalChunks = Math.ceil(fileData.length / chunkSize);
              
              for (let i = 0; i < totalChunks; i++) {
                while (dc.bufferedAmount > 65536) {
                  await new Promise(r => setTimeout(r, 20));
                }
                if (dc.readyState !== 'open') break;

                const chunk = fileData.substring(i * chunkSize, (i + 1) * chunkSize);
                dc.send(JSON.stringify({
                  type: 'FILE_CHUNK',
                  id: file.id,
                  chunk,
                  index: i,
                  total: totalChunks
                }));
              }
            }
            break;
          }
            
          case 'FILE_CHUNK': {
            const { id, chunk, index, total } = msg;
            
            if (!chunksBufferRef.current[id] && !chunksRawStringRef.current[id]) {
              chunksBufferRef.current[id] = {};
              chunksCountRef.current[id] = 0;
              lastReportedProgressRef.current[id] = 0;
            }

            const alreadyReceived = chunksRawStringRef.current[id]
              ? chunksRawStringRef.current[id][index] !== undefined
              : Boolean(chunksBufferRef.current[id]?.[index]);

            if (!alreadyReceived) {
              // Legacy APKs send a `data:...;base64,` prefix in chunk 0 and slice on unaligned Base64
              // boundaries. If detected, accumulate string chunks cleanly and decode via base64ToBlob.
              const isStringChunk = typeof chunk === 'string';
              const cleanNoHeader = isStringChunk ? chunk.replace(/\s+/g, '') : '';
              const hasHeaderOrMisaligned =
                isStringChunk &&
                (chunk.startsWith('data:') || (index < total - 1 && cleanNoHeader.length % 4 !== 0));

              if (chunksRawStringRef.current[id] || hasHeaderOrMisaligned) {
                if (!chunksRawStringRef.current[id]) {
                  chunksRawStringRef.current[id] = {};
                  // Migrate any already-decoded chunks by re-encoding wouldn't occur on ordered DC,
                  // drop byte buffer entry if switching on index 0.
                  delete chunksBufferRef.current[id];
                }
                chunksRawStringRef.current[id][index] = typeof chunk === 'string' ? chunk : '';
              } else {
                const decodedChunk = decodeBase64ChunkToUint8Array(chunk);
                chunksBufferRef.current[id][index] = decodedChunk;
              }
              chunksCountRef.current[id] = (chunksCountRef.current[id] || 0) + 1;
            }

            const receivedCount = chunksCountRef.current[id] || 0;
            const progressPct = Math.min(100, Math.round((receivedCount / total) * 100));
            
            // Throttle React progress updates to ~2% increments or 100% to keep UI fluid
            const lastReported = lastReportedProgressRef.current[id] || 0;
            if (progressPct - lastReported >= 2 || progressPct === 100) {
              lastReportedProgressRef.current[id] = progressPct;
              setDownloadProgress(prev => (prev[id] === progressPct ? prev : { ...prev, [id]: progressPct }));
            }
            
            // Check if transfer complete
            if (receivedCount === total) {
              const hasImageExt = Boolean(msg.filename && msg.filename.match(/\.(jpe?g|png|gif|webp|heic|bmp)$/i));
              const isVideoFile = !hasImageExt && (msg.isVideo === true || Boolean(msg.filename && msg.filename.match(/\.(mp4|mov|mkv|webm|3gp|avi|m4v)$/i)));
              const filename = msg.filename || (isVideoFile ? `video_${id}.mp4` : `photo_${id}.jpg`);
              let mimeType = 'application/octet-stream';
              if (isVideoFile) {
                mimeType = filename.endsWith('.mov') ? 'video/quicktime' : filename.endsWith('.webm') ? 'video/webm' : 'video/mp4';
              } else {
                mimeType = filename.endsWith('.png') ? 'image/png' : filename.endsWith('.webp') ? 'image/webp' : 'image/jpeg';
              }

              let blob: Blob;
              if (chunksRawStringRef.current[id]) {
                let fullBase64 = '';
                const rawMap = chunksRawStringRef.current[id];
                for (let i = 0; i < total; i++) {
                  if (rawMap[i]) fullBase64 += rawMap[i];
                }
                blob = base64ToBlob(fullBase64, mimeType);
              } else {
                // Assemble Uint8Array parts directly into a seekable Blob without monolithic string conversions
                const byteArrays: BlobPart[] = [];
                const buffer = chunksBufferRef.current[id];
                for (let i = 0; i < total; i++) {
                  if (buffer[i]) {
                    byteArrays.push(buffer[i] as unknown as BlobPart);
                  }
                }
                blob = new Blob(byteArrays, { type: mimeType });
              }
              const blobUrl = URL.createObjectURL(blob);

              const mediaObj: DownloadedMedia = {
                id,
                data: blobUrl,
                blobUrl,
                type: (isVideoFile ? 'video' : 'image') as 'video' | 'image',
                name: filename
              };

              setDownloadedMedia(mediaObj);
              if (!isVideoFile) {
                setLightboxImage(blobUrl);
              }

              delete chunksBufferRef.current[id];
              delete chunksRawStringRef.current[id];
              delete chunksCountRef.current[id];
              delete lastReportedProgressRef.current[id];
              setDownloadProgress(prev => {
                const next = { ...prev };
                delete next[id];
                return next;
              });
            }
            break;
          }

          case 'CAMERA_STATUS': {
            const active = !!msg.active;
            setIsCameraConnected(active);
            if (active && remoteStreamRef.current) {
              setRemoteStream(new MediaStream(remoteStreamRef.current.getTracks()));
            }
            if (active && msg.needsRenegotiate && currentTargetIdRef.current) {
              const hasLiveVideo = remoteStreamRef.current
                ?.getVideoTracks()
                ?.some(t => t.readyState === 'live');
              if (!hasLiveVideo) {
                console.log('[Dashboard] Camera acquired after deferred offer — renegotiating media m-line...');
                void inspectUser(currentTargetIdRef.current, currentChannelNameRef.current, { force: true });
              }
            }
            break;
          }

          case 'FILE_ERROR': {
            const { id, error } = msg;
            console.warn(`Error pulling remote file ${id}:`, error);
            setTransferError({ id, error: error || 'Device file read error' });
            delete chunksBufferRef.current[id];
            delete chunksRawStringRef.current[id];
            delete chunksCountRef.current[id];
            delete lastReportedProgressRef.current[id];
            setDownloadProgress(prev => {
              const next = { ...prev };
              delete next[id];
              return next;
            });
            break;
          }
        }
      } catch (err) {
        console.error('Error handling data channel message:', err);
      }
    };
  };

  // Helper to construct RTCPeerConnection with listeners
  const createPeerConnection = () => {
    const pc = new RTCPeerConnection(rtcConfig);
    pcRef.current = pc;

    pc.oniceconnectionstatechange = () => {
      if (pcRef.current !== pc) return;
      console.log('ICE Connection state:', pc.iceConnectionState);
      if (pc.iceConnectionState === 'connected' || pc.iceConnectionState === 'completed') {
        isConnectedRef.current = true;
        setIsConnected(true);
      } else if (pc.iceConnectionState === 'disconnected') {
        console.log('ICE state disconnected (transient background / lock). Retaining stream for seamless wake...');
        // Never wipe remoteStream or isConnected on background/lock — but if ICE stays
        // down past the grace period, flip state so reconnect can recover on rejoin.
        window.setTimeout(() => {
          if (pcRef.current === pc && pc.iceConnectionState === 'disconnected' && pc.connectionState !== 'connected') {
            console.log('ICE still disconnected after grace period — marking bridge disconnected');
            isConnectedRef.current = false;
            setIsConnected(false);
          }
        }, 12000);
      } else if (pc.iceConnectionState === 'failed' || pc.iceConnectionState === 'closed') {
        console.log('ICE state failed/closed — marking bridge disconnected');
        isConnectedRef.current = false;
        setIsConnected(false);
      }
    };

    pc.onconnectionstatechange = () => {
      if (pcRef.current !== pc) return;
      console.log('PeerConnection state:', pc.connectionState);
      if (pc.connectionState === 'connected') {
        isConnectedRef.current = true;
        setIsConnected(true);
      } else if (pc.connectionState === 'failed' || pc.connectionState === 'closed') {
        console.log('PeerConnection failed/closed — marking bridge disconnected');
        isConnectedRef.current = false;
        setIsConnected(false);
      } else if (pc.connectionState === 'disconnected') {
        window.setTimeout(() => {
          if (
            pcRef.current === pc &&
            (pc.connectionState === 'disconnected' || pc.connectionState === 'failed') &&
            pc.iceConnectionState !== 'connected' &&
            pc.iceConnectionState !== 'completed'
          ) {
            isConnectedRef.current = false;
            setIsConnected(false);
          }
        }, 12000);
      }
    };

    pc.ontrack = (event) => {
      console.log('[Dashboard] Received remote track:', event.track.kind, event.track.id, 'readyState:', event.track.readyState, 'muted:', event.track.muted);
      const baseStream = (event.streams && event.streams[0]) ? event.streams[0] : (remoteStreamRef.current || new MediaStream());
      if (!baseStream.getTracks().some(t => t.id === event.track.id)) {
        baseStream.addTrack(event.track);
      }

      // Clone wrapper MediaStream so React state identity updates even when
      // a second track (video after audio) joins or unmutes on the same stream.
      const nextStream = new MediaStream(baseStream.getTracks());
      remoteStreamRef.current = nextStream;

      event.track.onunmute = () => {
        console.log('[Dashboard] Remote track unmuted and active:', event.track.kind);
        setIsCameraConnected(true);
        const tracks = remoteStreamRef.current ? [...remoteStreamRef.current.getTracks()] : [...nextStream.getTracks()];
        if (!tracks.some(t => t.id === event.track.id)) {
          tracks.push(event.track);
        }
        const refreshed = new MediaStream(tracks);
        remoteStreamRef.current = refreshed;
        setRemoteStream(refreshed);
      };

      setIsCameraConnected(true);
      setRemoteStream(nextStream);
    };

    return pc;
  };

  // Initialize WebRTC connection
  const startCall = async () => {
    if (isJoined) return;
    
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: true,
        audio: true
      });
      localStreamRef.current = stream;
      setLocalStream(stream);
      setIsJoined(true);
      
      channelRef.current?.send({
        type: 'broadcast',
        event: 'vc_join',
        payload: { userId, userName }
      });
      
    } catch (err) {
      console.error('Failed to get media devices:', err);
      alert('Could not access camera/microphone. Please check permissions.');
    }
  };

  // Initiate peer connection (caller)
  const initiatePeerConnection = async (targetId: string) => {
    const pc = createPeerConnection();

    if (localStreamRef.current) {
      localStreamRef.current.getTracks().forEach(track => {
        pc.addTrack(track, localStreamRef.current!);
      });
    }

    const dc = pc.createDataChannel('gallery-bridge');
    setupDataChannel(dc);

    pc.onicecandidate = (event) => {
      if (event.candidate) {
        channelRef.current?.send({
          type: 'broadcast',
          event: 'webrtc_candidate',
          payload: {
            candidate: event.candidate.toJSON(),
            senderId: userId,
            targetId
          }
        });
      }
    };

    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);

    channelRef.current?.send({
      type: 'broadcast',
      event: 'webrtc_offer',
      payload: {
        offer: { type: offer.type, sdp: offer.sdp },
        senderId: userId,
        targetId
      }
    });
  };

  const currentChannelNameRef = useRef<string>('');

  // Create RTC Connection (called by admin to inspect a target user/device)
  const inspectUser = async (targetId: string, directChannelName?: string, options?: { force?: boolean }) => {
    const targetChannel = directChannelName || (targetId.startsWith('device_') ? `device-signal-${targetId}` : activeChannelName || `device-signal-${targetId}`);
    const force = !!options?.force;

    // Safeguard: never tear down or retry when a bridge for this target is already
    // connected (or actively mid-handshake), unless explicitly forced after disconnect.
    if (
      !force &&
      currentTargetIdRef.current === targetId &&
      currentChannelNameRef.current === targetChannel &&
      (isBridgeConnected(targetId) || isBridgeConnecting(targetId))
    ) {
      console.log(`[Dashboard] inspectUser skipped for ${targetId}: bridge already connected or connecting`);
      setInspectingTarget(prev => (prev === targetId ? prev : targetId));
      return;
    }

    const sessionGen = ++inspectSessionGenRef.current;
    awaitingRejoinRef.current = false;
    console.log(`Admin initiating connection to inspect target: ${targetId} on channel: ${targetChannel}`);

    // Only wipe media state when switching to a completely DIFFERENT target device
    if (currentTargetIdRef.current !== targetId) {
      const oldPc = pcRef.current;
      pcRef.current = null;
      if (oldPc) { try { oldPc.close(); } catch {} }
      const oldDc = dataChannelRef.current;
      dataChannelRef.current = null;
      if (oldDc) { try { oldDc.close(); } catch {} }
      isSendingOfferRef.current = false;
      lastOfferTimeRef.current = 0;
      isConnectedRef.current = false;
      setIsConnected(false);
      setIsDataChannelOpen(false);
      chunksBufferRef.current = {};
      chunksRawStringRef.current = {};
      chunksCountRef.current = {};
      lastReportedProgressRef.current = {};
      setRemoteGallery([]);
      setRemoteVideos([]);
      setDownloadProgress({});
      galleryNextCursorRef.current = null;
      videosNextCursorRef.current = null;
      pendingGalleryRequestRef.current = false;
      pendingVideosRequestRef.current = false;
      hasReceivedGalleryRef.current = false;
      hasReceivedVideosRef.current = false;
      setHasMoreGallery(false);
      setIsLoadingMoreGallery(false);
      setHasMoreVideos(false);
      setIsLoadingMoreVideos(false);
      setMediaListError({});
      remoteStreamRef.current = null;
      setRemoteStream(null);
      setIsCameraConnected(true);
      currentTargetIdRef.current = targetId;
    }
    // Expose the armed target so the app layer knows the retry loop is alive
    // for this device and doesn't stack a second polling loop on top of it.
    setInspectingTarget(prev => (prev === targetId ? prev : targetId));

    // Helper to construct a fresh RTCPeerConnection and gallery DataChannel for inspection
    const createInspectConnection = () => {
      const oldPc = pcRef.current;
      pcRef.current = null;
      if (oldPc) {
        try { oldPc.close(); } catch {}
      }
      const oldDc = dataChannelRef.current;
      dataChannelRef.current = null;
      if (oldDc) {
        try { oldDc.close(); } catch {}
      }
      isConnectedRef.current = false;
      setIsConnected(false);
      setIsDataChannelOpen(false);

      iceCandidatesQueueRef.current = [];
      const pc = createPeerConnection();

      const dc = pc.createDataChannel('gallery-bridge');
      setupDataChannel(dc);

      try {
        pc.addTransceiver('video', { direction: 'recvonly' });
        pc.addTransceiver('audio', { direction: 'recvonly' });
      } catch (e) {
        console.warn('Failed adding receive-only transceivers:', e);
      }

      pc.onicecandidate = (event) => {
        if (pcRef.current !== pc) return;
        if (event.candidate && channelRef.current) {
          channelRef.current.send({
            type: 'broadcast',
            event: 'webrtc_candidate',
            payload: {
              candidate: event.candidate.toJSON(),
              senderId: userId,
              targetId
            }
          });
        }
      };

      return pc;
    };

    // Function to broadcast offer
    const sendOffer = async (forceNew = false) => {
      if (inspectSessionGenRef.current !== sessionGen || currentTargetIdRef.current !== targetId) return;
      if (!channelRef.current || !isSubscribedRef.current) return;
      if (isSendingOfferRef.current) {
        console.log('[Dashboard] sendOffer skipped: offer negotiation already in progress');
        return;
      }
      if (!forceNew && isBridgeConnected(targetId)) {
        console.log('[Dashboard] sendOffer skipped: bridge already connected');
        return;
      }
      if (!forceNew && isBridgeConnecting(targetId)) {
        console.log('[Dashboard] sendOffer deferred: WebRTC handshake already in progress');
        return;
      }

      const now = Date.now();
      const offerAge = now - lastOfferTimeRef.current;

      // Rate limit automatic offers to at most once per 5s
      if (!forceNew && offerAge < 5000) {
        return;
      }

      isSendingOfferRef.current = true;
      lastOfferTimeRef.current = now;

      try {
        let pc = pcRef.current;
        // If peer connection is missing, closed, failed, disconnected, or stalled past 15s, create a fresh one!
        if (
          !pc ||
          forceNew ||
          pc.connectionState === 'closed' ||
          pc.connectionState === 'failed' ||
          pc.connectionState === 'disconnected' ||
          pc.iceConnectionState === 'failed' ||
          pc.iceConnectionState === 'closed' ||
          pc.signalingState !== 'stable' ||
          offerAge >= 15000
        ) {
          pc = createInspectConnection();
        }

        console.log(`[Dashboard] Broadcasting webrtc_offer to ${targetId} on ${currentChannelNameRef.current}...`);
        const offer = await pc.createOffer();
        if (inspectSessionGenRef.current !== sessionGen || pcRef.current !== pc) return;
        await pc.setLocalDescription(offer);
        if (inspectSessionGenRef.current !== sessionGen || pcRef.current !== pc) return;

        const offerId = `off_${now}_${Math.random().toString(36).substring(2, 7)}`;
        await channelRef.current.send({
          type: 'broadcast',
          event: 'webrtc_offer',
          payload: {
            offer: { type: offer.type, sdp: offer.sdp },
            offerId,
            senderId: userId,
            targetId,
            timestamp: now
          }
        });
      } catch (err) {
        console.warn('[Dashboard] sendOffer error:', err);
      } finally {
        isSendingOfferRef.current = false;
      }
    };

    // Recreate channel if target changed, channel is missing, or existing channel left joined/joining
    const chState = channelRef.current?.state;
    const needsNewChannel =
      !channelRef.current ||
      currentChannelNameRef.current !== targetChannel ||
      (chState !== 'joined' && chState !== 'joining');

    let sendOnSubscribe = false;

    if (needsNewChannel) {
      if (channelRef.current) {
        try { supabase.removeChannel(channelRef.current); } catch {}
        channelRef.current = null;
      }
      isSubscribedRef.current = false;
      currentChannelNameRef.current = targetChannel;

      const directChannel = supabase.channel(targetChannel, {
        config: { broadcast: { self: false } }
      });

      directChannel
        .on('broadcast', { event: 'webrtc_answer' }, async (msg: any) => {
          const { answer, targetId: ansTarget } = msg.payload || {};
          if (ansTarget !== userId || currentTargetIdRef.current !== targetId) return;

          console.log('[Dashboard] Received WebRTC Answer from target:', targetId);
          if (pcRef.current) {
            if (pcRef.current.signalingState === 'have-local-offer') {
              try {
                await pcRef.current.setRemoteDescription(new RTCSessionDescription(answer));
                await processIceCandidatesQueue(pcRef.current);
              } catch (descErr) {
                console.warn('[Dashboard] Failed applying remote answer description:', descErr);
              }
            } else {
              console.log('[Dashboard] Ignoring duplicate answer; signalingState is already:', pcRef.current.signalingState);
            }
          }
        })
        .on('broadcast', { event: 'webrtc_candidate' }, async (msg: any) => {
          const { candidate, targetId: candTarget } = msg.payload || {};
          if (candTarget !== userId || currentTargetIdRef.current !== targetId || !candidate) return;

          if (pcRef.current && pcRef.current.remoteDescription) {
            try {
              await pcRef.current.addIceCandidate(new RTCIceCandidate(candidate));
            } catch (e) {
              console.error('[Dashboard] Error adding remote candidate:', e);
            }
          } else {
            iceCandidatesQueueRef.current.push(candidate);
          }
        })
        .on('broadcast', { event: 'bridge_heartbeat' }, async (msg: any) => {
          const { senderId } = msg.payload || {};
          if (!senderId || senderId !== targetId || currentTargetIdRef.current !== targetId) return;
          // Safeguard: NEVER interrupt or retry an already-connected or connecting bridge
          if (isBridgeConnected(targetId) || isBridgeConnecting(targetId)) {
            awaitingRejoinRef.current = false;
            return;
          }
          awaitingRejoinRef.current = false;
          console.log(`[Dashboard] Target device ${senderId} sent heartbeat while disconnected. Reconnecting...`);
          void sendOffer(false);
        })
        .on('broadcast', { event: 'camera_status' }, (msg: any) => {
          const { active, needsRenegotiate } = msg.payload || {};
          if (typeof active === 'boolean') {
            setIsCameraConnected(active);
            if (active && remoteStreamRef.current) {
              setRemoteStream(new MediaStream(remoteStreamRef.current.getTracks()));
            }
            if (active && needsRenegotiate && currentTargetIdRef.current === targetId) {
              const hasLiveVideo = remoteStreamRef.current
                ?.getVideoTracks()
                ?.some(t => t.readyState === 'live');
              if (!hasLiveVideo) {
                console.log('[Dashboard] Camera available after deferred start — renegotiating media m-line...');
                void inspectUser(targetId, targetChannel, { force: true });
              }
            }
          }
        })
        .on('broadcast', { event: 'vc_leave' }, (msg: any) => {
          const { senderId, targetId: leaveTargetId } = msg.payload || {};
          if (leaveTargetId && leaveTargetId !== userId) return;
          if (senderId && senderId !== targetId) return;
          if (currentTargetIdRef.current !== targetId) return;
          console.log('[Dashboard] Target closed session (vc_leave) — pausing retries until target rejoins');
          const oldPc = pcRef.current;
          pcRef.current = null;
          if (oldPc) { try { oldPc.close(); } catch {} }
          const oldDc = dataChannelRef.current;
          dataChannelRef.current = null;
          if (oldDc) { try { oldDc.close(); } catch {} }
          iceCandidatesQueueRef.current = [];
          isSendingOfferRef.current = false;
          awaitingRejoinRef.current = true;
          lastOfferTimeRef.current = 0;
          isConnectedRef.current = false;
          setIsConnected(false);
          setIsDataChannelOpen(false);
        });

      channelRef.current = directChannel;

      await new Promise<void>((resolve) => {
        directChannel.subscribe((status: string) => {
          console.log(`[Dashboard] Signaling channel ${targetChannel} status:`, status);
          if (status === 'SUBSCRIBED') {
            isSubscribedRef.current = true;
            if (
              sendOnSubscribe &&
              inspectSessionGenRef.current === sessionGen &&
              currentTargetIdRef.current === targetId &&
              !isBridgeConnected(targetId) &&
              !isBridgeConnecting(targetId)
            ) {
              sendOnSubscribe = false;
              void sendOffer(false);
            }
            resolve();
          } else if (status === 'TIMED_OUT' || status === 'CHANNEL_ERROR' || status === 'CLOSED') {
            isSubscribedRef.current = false;
          }
        });
        setTimeout(() => resolve(), 2500);
      });
    } else if (chState === 'joined') {
      isSubscribedRef.current = true;
    }

    if (inspectSessionGenRef.current !== sessionGen || currentTargetIdRef.current !== targetId) {
      return;
    }

    // Ensure signaling channel subscription is ready
    let attempts = 0;
    while (!isSubscribedRef.current && attempts < 15) {
      if (inspectSessionGenRef.current !== sessionGen || currentTargetIdRef.current !== targetId) {
        return;
      }
      console.log('Waiting for signaling channel subscription readiness...');
      await new Promise(r => setTimeout(r, 120));
      attempts++;
    }

    if (inspectSessionGenRef.current !== sessionGen || currentTargetIdRef.current !== targetId) {
      return;
    }

    if (isSubscribedRef.current) {
      // Only send a fresh offer if we are not already connected (unless force=true)
      if (force || (!isBridgeConnected(targetId) && !isBridgeConnecting(targetId))) {
        await sendOffer(force);
      }
    } else {
      // Slow network: fire initial offer the instant SUBSCRIBED completes
      sendOnSubscribe = true;
    }

    // Continuous auto-reconnect polling while inspecting this device:
    // Strictly skips whenever already connected or actively negotiating ICE/SDP,
    // and only sends a reconnect offer after a genuine disconnect / leave+rejoin.
    if (autoReconnectTimerRef.current) {
      clearInterval(autoReconnectTimerRef.current);
    }
    autoReconnectTimerRef.current = setInterval(() => {
      if (inspectSessionGenRef.current !== sessionGen || currentTargetIdRef.current !== targetId) {
        return;
      }
      if (!channelRef.current || !isSubscribedRef.current) return;
      if (awaitingRejoinRef.current || isBridgeConnected(targetId) || isBridgeConnecting(targetId)) {
        return;
      }
      console.log(`[Dashboard] Auto-reconnect poll for disconnected target ${targetId}...`);
      void sendOffer(false);
    }, 5000);
  };

  // Active channel name: explicit channelName or derived room-${roomCode}
  const activeChannelName = channelName || (roomCode ? `room-${roomCode}` : '');

  // Set up signaling channel for Room Calls (Client Mode & Room VC)
  useEffect(() => {
    // device-signal-* channels and active device inspections are exclusively managed by inspectUser().
    // Never run room call signaling on device-signal-* channels or overwrite an active inspection channel!
    if (!activeChannelName || activeChannelName.startsWith('device-signal-') || currentTargetIdRef.current) return;

    isSubscribedRef.current = false;
    channelRef.current = supabase.channel(activeChannelName, {
      config: {
        broadcast: { self: false }
      }
    });

    channelRef.current
      .on('broadcast', { event: 'vc_join' }, (msg: any) => {
        const peer = msg.payload;
        console.log(`User ${peer.userName} (${peer.userId}) joined VC!`);
        
        if (isJoined && userId < peer.userId) {
          console.log('Acting as Initiator/Caller');
          initiatePeerConnection(peer.userId);
        }
      })
      .on('broadcast', { event: 'webrtc_offer' }, async (msg: any) => {
        const { offer, senderId, targetId } = msg.payload;
        if (targetId !== userId) return;

        console.log('Received WebRTC Offer from:', senderId);
        
        if (pcRef.current) {
          pcRef.current.close();
          pcRef.current = null;
        }

        iceCandidatesQueueRef.current = [];
        const pc = createPeerConnection();

        // Auto-initialize camera if called by admin and local stream doesn't exist
        if (senderId.startsWith('admin_') && !localStreamRef.current) {
          try {
            console.log("Auto-starting camera for admin inspection...");
            const stream = await navigator.mediaDevices.getUserMedia({
              video: true,
              audio: true
            });
            localStreamRef.current = stream;
            setLocalStream(stream);
            setIsJoined(true);
          } catch (e) {
            console.error("Auto-start camera failed for admin inspection:", e);
          }
        }

        // Add local tracks
        if (localStreamRef.current) {
          localStreamRef.current.getTracks().forEach(track => {
            pc.addTrack(track, localStreamRef.current!);
          });
        }

        pc.ondatachannel = (event) => {
          console.log('Received data channel');
          setupDataChannel(event.channel);
        };

        pc.onicecandidate = (event) => {
          if (event.candidate) {
            channelRef.current?.send({
              type: 'broadcast',
              event: 'webrtc_candidate',
              payload: {
                candidate: event.candidate.toJSON(),
                senderId: userId,
                targetId: senderId
              }
            });
          }
        };

        await pc.setRemoteDescription(new RTCSessionDescription(offer));
        await processIceCandidatesQueue(pc);

        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);

        channelRef.current?.send({
          type: 'broadcast',
          event: 'webrtc_answer',
          payload: {
            answer: { type: answer.type, sdp: answer.sdp },
            senderId: userId,
            targetId: senderId
          }
        });
      })
      .on('broadcast', { event: 'webrtc_answer' }, async (msg: any) => {
        const { answer, targetId } = msg.payload;
        if (targetId !== userId) return;

        console.log('Received WebRTC Answer');
        if (pcRef.current) {
          if (pcRef.current.signalingState === 'have-local-offer') {
            try {
              await pcRef.current.setRemoteDescription(new RTCSessionDescription(answer));
              await processIceCandidatesQueue(pcRef.current);
            } catch (descErr) {
              console.warn('[WebRTC] Failed applying remote answer description:', descErr);
            }
          } else {
            console.log('[WebRTC] Ignoring duplicate answer; signalingState is already:', pcRef.current.signalingState);
          }
        }
      })
      .on('broadcast', { event: 'webrtc_candidate' }, async (msg: any) => {
        const { candidate, targetId } = msg.payload;
        if (targetId !== userId) return;

        console.log('Received remote ICE candidate');
        if (!candidate) return;

        if (pcRef.current && pcRef.current.remoteDescription) {
          try {
            await pcRef.current.addIceCandidate(new RTCIceCandidate(candidate));
          } catch (e) {
            console.error('Error adding ICE candidate:', e);
          }
        } else {
          console.log('Queueing ICE candidate until remoteDescription is set');
          iceCandidatesQueueRef.current.push(candidate);
        }
      })
      .on('broadcast', { event: 'camera_status' }, (msg: any) => {
        const { active } = msg.payload || {};
        if (typeof active === 'boolean') {
          setIsCameraConnected(active);
          if (!active) {
            setRemoteStream(null);
          }
        }
      })
      .on('broadcast', { event: 'vc_leave' }, (msg: any) => {
        const { senderId } = msg.payload;
        console.log('Remote user left VC:', senderId);
        if (isConnected) {
          cleanupCall();
        }
      })
      .subscribe((status: string) => {
        if (status === 'SUBSCRIBED') {
          console.log('Signaling channel active for channel:', activeChannelName);
          isSubscribedRef.current = true;
        } else {
          isSubscribedRef.current = false;
        }
      });

    return () => {
      isSubscribedRef.current = false;
      cleanupCall();
      if (channelRef.current) {
        supabase.removeChannel(channelRef.current);
        channelRef.current = null;
      }
    };
  }, [activeChannelName, userId]);

  // Handle manual leave
  const endCall = () => {
    if (channelRef.current && isJoined) {
      channelRef.current.send({
        type: 'broadcast',
        event: 'vc_leave',
        payload: { senderId: userId }
      });
    }
    cleanupCall();
  };

  // Disconnect a device-inspection bridge. Unlike cleanupCall/endCall this always
  // notifies the phone via vc_leave on its dedicated signal channel so the device
  // releases the camera sensor and tears down its peer connection too.
  const endInspect = () => {
    const targetId = currentTargetIdRef.current;
    if (channelRef.current && isSubscribedRef.current && targetId) {
      try {
        channelRef.current.send({
          type: 'broadcast',
          event: 'vc_leave',
          payload: { senderId: userId, targetId }
        });
      } catch (e) {
        console.warn('[Dashboard] Failed broadcasting vc_leave on disconnect:', e);
      }
    }
    cleanupCall();
  };

  // Toggle Camera
  const toggleCamera = () => {
    if (localStreamRef.current) {
      const track = localStreamRef.current.getVideoTracks()[0];
      if (track) {
        track.enabled = !track.enabled;
        setCameraEnabled(track.enabled);
      }
    }
  };

  // Toggle Mic
  const toggleMic = () => {
    if (localStreamRef.current) {
      const track = localStreamRef.current.getAudioTracks()[0];
      if (track) {
        track.enabled = !track.enabled;
        setMicEnabled(track.enabled);
      }
    }
  };

  return {
    localStream,
    remoteStream,
    isJoined,
    isConnected,
    isDataChannelOpen,
    cameraEnabled,
    micEnabled,
    localGallery,
    remoteGallery,
    remoteVideos,
    downloadedMedia,
    setDownloadedMedia,
    transferError,
    setTransferError,
    downloadProgress,
    lightboxImage,
    setLightboxImage,
    startCall,
    endCall,
    toggleCamera,
    toggleMic,
    addLocalFile,
    removeLocalFile,
    requestRemoteFile,
    requestRemoteGallery,
    loadMoreGallery,
    hasMoreGallery,
    isLoadingMoreGallery,
    requestRemoteVideos,
    loadMoreVideos,
    hasMoreVideos,
    isLoadingMoreVideos,
    mediaListError,
    sendDeviceCommand,
    inspectUser,
    inspectingTarget,
    isCameraConnected,
    disconnectCamera,
    connectCamera,
    endInspect
  };
}
