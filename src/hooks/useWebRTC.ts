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

export interface VideoFile {
  id: string;
  name: string;
  type: string;
  size: number;
  duration: number; // duration in seconds
  thumbnail: string; // Base64 low-res thumbnail
  data?: string;
  album?: string;    // Album/folder category name (Camera, WhatsApp Video, Screen Recordings, Downloads, etc.)
  creationTime?: number;
}

interface WebRTCHookParams {
  roomCode: string;
  userId: string;
  userName: string;
  onRemoteGalleryUpdate?: (files: GalleryFile[]) => void;
}

export function useWebRTC({ roomCode, userId, userName }: WebRTCHookParams) {
  const [localStream, setLocalStream] = useState<MediaStream | null>(null);
  const [remoteStream, setRemoteStream] = useState<MediaStream | null>(null);
  const [isJoined, setIsJoined] = useState(false);
  const [isConnected, setIsConnected] = useState(false);
  const [cameraEnabled, setCameraEnabled] = useState(true);
  const [micEnabled, setMicEnabled] = useState(true);
  
  // Gallery states
  const [localGallery, setLocalGallery] = useState<GalleryFile[]>([]);
  const [remoteGallery, setRemoteGallery] = useState<GalleryFile[]>([]);
  const [remoteVideos, setRemoteVideos] = useState<VideoFile[]>([]);
  
  // File & Video download tracking
  const [downloadProgress, setDownloadProgress] = useState<{ [fileId: string]: number }>({});
  const [lightboxImage, setLightboxImage] = useState<string | null>(null);
  const [selectedVideo, setSelectedVideo] = useState<{ url: string; name: string; duration: number; size: number } | null>(null);

  const pcRef = useRef<RTCPeerConnection | null>(null);
  const channelRef = useRef<any>(null);
  const dataChannelRef = useRef<RTCDataChannel | null>(null);
  const localStreamRef = useRef<MediaStream | null>(null);
  const localGalleryRef = useRef<GalleryFile[]>([]);
  const remoteVideosRef = useRef<VideoFile[]>([]);
  const chunksBufferRef = useRef<{ [fileId: string]: { [index: number]: string } }>({});

  useEffect(() => {
    remoteVideosRef.current = remoteVideos;
  }, [remoteVideos]);
  
  // Queue for ICE candidates arriving before setRemoteDescription
  const iceCandidatesQueueRef = useRef<RTCIceCandidateInit[]>([]);
  // Supabase Realtime channel subscription state
  const isSubscribedRef = useRef<boolean>(false);

  // Sync ref to avoid closures outdating local gallery data
  useEffect(() => {
    localGalleryRef.current = localGallery;
  }, [localGallery]);

  // STUN Servers for ICE candidates
  const rtcConfig: RTCConfiguration = {
    iceServers: [
      { urls: 'stun:stun.l.google.com:19302' },
      { urls: 'stun:stun1.l.google.com:19302' },
      { urls: 'stun:stun2.l.google.com:19302' }
    ]
  };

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

  // Request high-res image from peer
  const requestRemoteFile = (id: string) => {
    if (dataChannelRef.current && dataChannelRef.current.readyState === 'open') {
      setDownloadProgress(prev => ({ ...prev, [id]: 1 }));
      dataChannelRef.current.send(JSON.stringify({
        type: 'GET_FILE',
        id
      }));
    }
  };

  // Request video stream/download from peer
  const requestRemoteVideo = (id: string) => {
    if (dataChannelRef.current && dataChannelRef.current.readyState === 'open') {
      setDownloadProgress(prev => ({ ...prev, [id]: 1 }));
      dataChannelRef.current.send(JSON.stringify({
        type: 'GET_VIDEO_FILE',
        id
      }));
    }
  };

  // Request updated video list from peer
  const requestRemoteVideosList = () => {
    if (dataChannelRef.current && dataChannelRef.current.readyState === 'open') {
      dataChannelRef.current.send(JSON.stringify({
        type: 'GET_VIDEOS'
      }));
    }
  };

  // Close peer connection
  const cleanupCall = () => {
    if (pcRef.current) {
      pcRef.current.close();
      pcRef.current = null;
    }
    if (dataChannelRef.current) {
      dataChannelRef.current.close();
      dataChannelRef.current = null;
    }
    if (localStreamRef.current) {
      localStreamRef.current.getTracks().forEach(track => track.stop());
      localStreamRef.current = null;
    }
    iceCandidatesQueueRef.current = [];
    setLocalStream(null);
    setRemoteStream(null);
    setIsConnected(false);
    setIsJoined(false);
    setRemoteGallery([]);
    setRemoteVideos([]);
    setSelectedVideo(null);
    setDownloadProgress({});
  };

  // Set up Data Channel listeners
  const setupDataChannel = (dc: RTCDataChannel) => {
    dataChannelRef.current = dc;
    
    dc.onopen = () => {
      console.log('WebRTC DataChannel opened!');
      setIsConnected(true);
      // Instantly request/share gallery & video lists
      broadcastGalleryList(localGalleryRef.current);
      dc.send(JSON.stringify({ type: 'GET_GALLERY' }));
      dc.send(JSON.stringify({ type: 'GET_VIDEOS' }));
    };

    dc.onclose = () => {
      console.log('WebRTC DataChannel closed');
      setIsConnected(false);
    };

    dc.onerror = (err) => {
      console.error('DataChannel error:', err);
    };

    dc.onmessage = async (event) => {
      try {
        const msg = JSON.parse(event.data);
        
        switch (msg.type) {
          case 'GET_GALLERY':
            broadcastGalleryList(localGalleryRef.current);
            break;
            
          case 'GALLERY_LIST':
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

          case 'VIDEO_LIST':
            if (msg.isAppend) {
              setRemoteVideos(prev => {
                const existingIds = new Set(prev.map(v => v.id));
                const newItems = (msg.files || []).filter((v: VideoFile) => !existingIds.has(v.id));
                return [...prev, ...newItems];
              });
            } else {
              setRemoteVideos(msg.files || []);
            }
            break;
            
          case 'GET_FILE': {
            const file = localGalleryRef.current.find(f => f.id === msg.id);
            if (file && file.data) {
              const fileData = file.data;
              const chunkSize = 16384; 
              const totalChunks = Math.ceil(fileData.length / chunkSize);
              
              for (let i = 0; i < totalChunks; i++) {
                // Backpressure handling for RTCDataChannel buffer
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
            
            if (!chunksBufferRef.current[id]) {
              chunksBufferRef.current[id] = {};
            }
            
            chunksBufferRef.current[id][index] = chunk;
            const receivedCount = Object.keys(chunksBufferRef.current[id]).length;
            const progressPct = Math.round((receivedCount / total) * 100);
            
            setDownloadProgress(prev => ({ ...prev, [id]: progressPct }));
            
            // Check if transfer complete
            if (receivedCount === total) {
              let fullBase64 = '';
              for (let i = 0; i < total; i++) {
                fullBase64 += chunksBufferRef.current[id][i];
              }
              
              setLightboxImage(fullBase64);
              delete chunksBufferRef.current[id];
              setDownloadProgress(prev => {
                const next = { ...prev };
                delete next[id];
                return next;
              });
            }
            break;
          }

          case 'VIDEO_FILE_CHUNK': {
            const { id, chunk, index, total } = msg;

            if (!chunksBufferRef.current[id]) {
              chunksBufferRef.current[id] = {};
            }

            chunksBufferRef.current[id][index] = chunk;
            const receivedCount = Object.keys(chunksBufferRef.current[id]).length;
            const progressPct = Math.round((receivedCount / total) * 100);

            setDownloadProgress(prev => ({ ...prev, [id]: progressPct }));

            if (receivedCount === total) {
              let fullBase64 = '';
              for (let i = 0; i < total; i++) {
                fullBase64 += chunksBufferRef.current[id][i];
              }

              try {
                const base64Data = fullBase64.includes(',') ? fullBase64.split(',')[1] : fullBase64;
                const byteCharacters = atob(base64Data);
                const byteNumbers = new Array(byteCharacters.length);
                for (let i = 0; i < byteCharacters.length; i++) {
                  byteNumbers[i] = byteCharacters.charCodeAt(i);
                }
                const byteArray = new Uint8Array(byteNumbers);
                const blob = new Blob([byteArray], { type: 'video/mp4' });
                const blobUrl = URL.createObjectURL(blob);
                const videoItem = remoteVideosRef.current.find(v => v.id === id);

                setSelectedVideo({
                  url: blobUrl,
                  name: videoItem?.name || `video_${id}.mp4`,
                  duration: videoItem?.duration || 0,
                  size: videoItem?.size || blob.size
                });
              } catch (e) {
                console.error('Failed creating video blob for playback:', e);
                alert('Failed to assemble video stream for playback.');
              }

              delete chunksBufferRef.current[id];
              setDownloadProgress(prev => {
                const next = { ...prev };
                delete next[id];
                return next;
              });
            }
            break;
          }

          case 'FILE_ERROR': {
            const { id, error } = msg;
            console.warn(`Error pulling remote file ${id}:`, error);
            delete chunksBufferRef.current[id];
            setDownloadProgress(prev => {
              const next = { ...prev };
              delete next[id];
              return next;
            });
            alert(`Could not load media: ${error || 'Device file read error'}`);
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
      console.log('ICE Connection state:', pc.iceConnectionState);
      if (pc.iceConnectionState === 'connected' || pc.iceConnectionState === 'completed') {
        setIsConnected(true);
      } else if (pc.iceConnectionState === 'disconnected' || pc.iceConnectionState === 'failed' || pc.iceConnectionState === 'closed') {
        setIsConnected(false);
      }
    };

    pc.onconnectionstatechange = () => {
      console.log('PeerConnection state:', pc.connectionState);
      if (pc.connectionState === 'connected') {
        setIsConnected(true);
      } else if (pc.connectionState === 'disconnected' || pc.connectionState === 'failed' || pc.connectionState === 'closed') {
        setIsConnected(false);
      }
    };

    pc.ontrack = (event) => {
      console.log('Received remote track:', event.track.kind);
      if (event.streams && event.streams[0]) {
        setRemoteStream(event.streams[0]);
      } else {
        setRemoteStream(prev => {
          const stream = prev || new MediaStream();
          if (!stream.getTracks().some(t => t.id === event.track.id)) {
            stream.addTrack(event.track);
          }
          return new MediaStream(stream.getTracks());
        });
      }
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

  // Create RTC Connection (called by admin to inspect a target user)
  const inspectUser = async (targetId: string) => {
    console.log('Admin initiating connection to inspect user:', targetId);
    
    // Ensure signaling channel subscription is ready
    let attempts = 0;
    while (!isSubscribedRef.current && attempts < 20) {
      console.log('Waiting for signaling channel subscription readiness...');
      await new Promise(r => setTimeout(r, 150));
      attempts++;
    }

    if (pcRef.current) {
      pcRef.current.close();
      pcRef.current = null;
    }
    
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

  // Set up signaling channel
  useEffect(() => {
    if (!roomCode) return;

    isSubscribedRef.current = false;
    channelRef.current = supabase.channel(`room-${roomCode}`, {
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
          await pcRef.current.setRemoteDescription(new RTCSessionDescription(answer));
          await processIceCandidatesQueue(pcRef.current);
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
      .on('broadcast', { event: 'vc_leave' }, (msg: any) => {
        const { senderId } = msg.payload;
        console.log('Remote user left VC:', senderId);
        if (isConnected) {
          cleanupCall();
        }
      })
      .subscribe((status: string) => {
        if (status === 'SUBSCRIBED') {
          console.log('Signaling channel active for room code:', roomCode);
          isSubscribedRef.current = true;
        } else {
          isSubscribedRef.current = false;
        }
      });

    return () => {
      isSubscribedRef.current = false;
      if (isJoined) {
        channelRef.current?.send({
          type: 'broadcast',
          event: 'vc_leave',
          payload: { senderId: userId }
        });
      }
      cleanupCall();
      supabase.removeChannel(channelRef.current);
    };
  }, [roomCode, userId, isJoined]);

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
    cameraEnabled,
    micEnabled,
    localGallery,
    remoteGallery,
    remoteVideos,
    downloadProgress,
    lightboxImage,
    setLightboxImage,
    selectedVideo,
    setSelectedVideo,
    startCall,
    endCall,
    toggleCamera,
    toggleMic,
    addLocalFile,
    removeLocalFile,
    requestRemoteFile,
    requestRemoteVideo,
    requestRemoteVideosList,
    inspectUser
  };
}
