import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { 
  Play, 
  Pause, 
  LogOut, 
  MessageSquare, 
  Users, 
  Video, 
  VideoOff, 
  PhoneOff, 
  Loader, 
  Send, 
  Film, 
  ChevronRight,
  Tv,
  CheckCircle,
  Copy,
  LayoutDashboard,
  Eye,
  Camera,
  FileImage,
  RefreshCw,
  X,
  WifiOff,
  Download,
  Folder,
  Smartphone,
  Monitor,
  Globe,
  Signal,
  Volume2,
  VolumeX
} from 'lucide-react';
import { supabase } from './lib/supabase';
import { FloatingVideo } from './components/FloatingVideo';
import { VideoPlayer } from './components/VideoPlayer';
import { GalleryBridge } from './components/GalleryBridge';
import { useWebRTC, base64ToBlob } from './hooks/useWebRTC';
import { useDeviceMonitor } from './hooks/useDeviceMonitor';
import type { ConnectedDevice } from './hooks/useDeviceMonitor';
import { useHLSPlayer } from './hooks/useHLSPlayer';
import { LocalNotifications } from '@capacitor/local-notifications';
import { Filesystem, Directory } from '@capacitor/filesystem';
import { Capacitor, registerPlugin } from '@capacitor/core';

interface PipPluginType {
  enterPip(): Promise<{ success: boolean }>;
  setPipAllowed(options: { allowed: boolean }): Promise<{ success: boolean }>;
}

const PipPlugin = registerPlugin<PipPluginType>('PipPlugin');

// Interfaces mapping to database schema
interface Participant {
  id: string;
  name: string;
  isHost: boolean;
  joinedAt: number;
  syncedAt: number;
}

interface Room {
  id: string;
  code: string;
  hostId: string;
  hostName: string;
  videoUrl: string;
  videoType: 'youtube' | 'mp4' | 'movie' | 'music' | 'unsupported';
  status: 'waiting' | 'playing' | 'paused' | 'closed';
  currentTs: number;
  createdAt: number;
}

interface ChatMessage {
  id: string;
  roomCode: string;
  userId: string;
  userName: string;
  text: string;
  timestamp: number;
  isHost: boolean;
}

interface AdminRoom extends Room {
  userCount: number;
}

// Helpers
const generateRoomCode = (): string => {
  const charset = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
  let code = '';
  for (let i = 0; i < 6; i++) {
    code += charset[Math.floor(Math.random() * charset.length)];
  }
  return code;
};

const isMusicUrl = (url: string): boolean => {
  if (!url) return false;
  const lower = url.toLowerCase();

  if (
    lower.includes('saavncdn.com') ||
    lower.includes('saavn') ||
    lower.includes('saavan') ||
    lower.includes('jiosaavn') ||
    lower.includes('listenfree') ||
    lower.includes('albatross0071') ||
    lower.includes('spotify') ||
    lower.includes('gaana') ||
    lower.includes('wynk') ||
    lower.includes('hungama') ||
    (lower.includes('jio') && lower.includes('music'))
  ) {
    return true;
  }

  if (
    (lower.includes('title=') && lower.includes('artist=')) ||
    (lower.includes('title=') && lower.includes('album=')) ||
    (lower.includes('title=') && lower.includes('art=')) ||
    (lower.includes('title=') && lower.includes('id=')) ||
    lower.includes('type=music')
  ) {
    return true;
  }

  if (
    lower.endsWith('.mp3') ||
    lower.includes('.mp3?') ||
    lower.endsWith('.m4a') ||
    lower.includes('.m4a?') ||
    lower.endsWith('.aac') ||
    lower.includes('.aac?') ||
    lower.endsWith('.flac') ||
    lower.includes('.flac?') ||
    lower.endsWith('.ogg') ||
    lower.includes('.ogg?') ||
    lower.endsWith('.wav') ||
    lower.includes('.wav?')
  ) {
    return true;
  }

  return false;
};

const detectVideoType = (url: string): 'youtube' | 'mp4' | 'movie' | 'music' | 'unsupported' => {
  if (!url) return 'unsupported';
  const lower = url.toLowerCase();
  if (
    lower.includes('youtube.com/watch') ||
    lower.includes('youtu.be/') ||
    lower.includes('youtube.com/embed/') ||
    lower.includes('youtube.com/shorts/')
  ) return 'youtube';

  if (isMusicUrl(url)) return 'music';
  
  if (
    lower.endsWith('.mp4') ||
    lower.endsWith('.m3u8') ||
    lower.endsWith('.webm') ||
    lower.includes('video/mp4')
  ) return 'mp4';

  if (
    lower.includes('cinemaos.tech') ||
    lower.includes('streamo.') ||
    lower.includes('movy.sx') ||
    lower.includes('player.videasy.to')
  ) return 'movie';

  return 'unsupported';
};

export default function App() {
  // Navigation / Role selection
  const [role, setRole] = useState<'landing' | 'client' | 'admin'>('landing');

  // App States for Client Mode
  const [view, setView] = useState<'auth' | 'room'>('auth');
  const [authMode, setAuthMode] = useState<'join' | 'host'>('join');
  const [displayName, setDisplayName] = useState('');
  const [roomCode, setRoomCode] = useState('');
  const [hostVideoUrl, setHostVideoUrl] = useState('');
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  // Active Room States for Client Mode
  const [room, setRoom] = useState<Room | null>(null);
  const [currentUser, setCurrentUser] = useState<Participant | null>(null);
  const [participants, setParticipants] = useState<Participant[]>([]);
  const [chatMessages, setChatMessages] = useState<ChatMessage[]>([]);
  const [chatInput, setChatInput] = useState('');
  const [sidebarTab, setSidebarTab] = useState<'chat' | 'gallery' | 'users'>('chat');
  const [copiedCode, setCopiedCode] = useState(false);

  // Playback sync states
  const [playbackTs, setPlaybackTs] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);

  // References
  const syncChannelRef = useRef<any>(null);
  const isHostRef = useRef(false);
  const localTsRef = useRef(0);
  const chatMessagesEndRef = useRef<HTMLDivElement>(null);
  const notifiedRoomCodesRef = useRef<Set<string>>(new Set());
  const lastCheckedRoomTimeRef = useRef<number>(Date.now());
  const adminGalleryRequestTargetRef = useRef<string | null>(null);

  // ==================== ADMIN MODE STATES ====================
  const [activeRooms, setActiveRooms] = useState<AdminRoom[]>([]);
  const [selectedAdminRoom, setSelectedAdminRoom] = useState<AdminRoom | null>(null);
  const [adminParticipants, setAdminParticipants] = useState<Participant[]>([]);
  const [inspectedUser, setInspectedUser] = useState<Participant | null>(null);
  const [adminInspectTab, setAdminInspectTab] = useState<'camera' | 'gallery' | 'videos'>('camera');
  const adminVideoRef = useRef<HTMLVideoElement | null>(null);
  const [isInspectAudioMuted, setIsInspectAudioMuted] = useState(true);
  const [roomsPage, setRoomsPage] = useState(1);
  const [galleryPage, setGalleryPage] = useState(1);
  const [adminGalleryAlbum, setAdminGalleryAlbum] = useState<string>('all');
  const [adminTab, setAdminTab] = useState<'devices' | 'rooms' | 'viewers' | 'inspect'>('devices');
  const [isSystemPipActive, setIsSystemPipActive] = useState(false);
  const [isDownloadingFile, setIsDownloadingFile] = useState(false);
  const [downloadSuccessMsg, setDownloadSuccessMsg] = useState(false);

  // ==================== DEVICE-CENTRIC ADMIN STATES ====================
  const [inspectedDevice, setInspectedDevice] = useState<ConnectedDevice | null>(null);
  // Device the admin wants a bridge to. While armed, the dashboard keeps retrying
  // and reconnects automatically whenever the phone app comes back online
  // (relaunched after swipe-away, network recovered, etc.).
  const [armedTargetId, setArmedTargetId] = useState<string | null>(null);
  const lastAutoInspectAttemptRef = useRef<number>(0);

  // Inspector streaming modes and URLs
  const [cameraStreamType, setCameraStreamType] = useState<'webrtc' | 'hls'>('webrtc');
  const [cameraHlsUrl, setCameraHlsUrl] = useState<string>('');
  const [videoGalleryPage, setVideoGalleryPage] = useState(1);
  const [adminVideoAlbum, setAdminVideoAlbum] = useState<string>('all');
  const [previewVideoUrl, setPreviewVideoUrl] = useState<string | null>(null);
  const [downloadedVideos, setDownloadedVideos] = useState<{
    [id: string]: { blobUrl: string; rawBase64?: string; name: string; dataUri: string };
  }>({});
  const [selectedVideoMedia, setSelectedVideoMedia] = useState<{
    id: string;
    url: string;
    name: string;
    rawBase64?: string;
    blobUrl?: string;
  } | null>(null);

  // Always-on device monitor hook (subscribes to global device-presence channel)
  const deviceMonitor = useDeviceMonitor();

  // HLS player for camera/screenshare/video streams
  const hlsPlayer = useHLSPlayer();

  // Sync isHost reference
  useEffect(() => {
    isHostRef.current = currentUser?.isHost || false;
  }, [currentUser]);

  // Scroll to bottom of chat
  useEffect(() => {
    chatMessagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [chatMessages, sidebarTab]);

  // Manage body class for native system PiP mode
  useEffect(() => {
    if (isSystemPipActive) {
      document.body.classList.add('system-pip-active');
    } else {
      document.body.classList.remove('system-pip-active');
    }
  }, [isSystemPipActive]);

  // Listen for native Picture-in-Picture mode changes
  useEffect(() => {
    const isNative = Capacitor.isNativePlatform();
    let listener: any = null;

    if (isNative) {
      try {
        listener = (PipPlugin as any).addListener('pipModeChanged', (data: { isInPipMode: boolean }) => {
          console.log('System PiP mode changed:', data.isInPipMode);
          setIsSystemPipActive(data.isInPipMode);
        });
      } catch (err) {
        console.warn('Failed to register native PiP listener:', err);
      }
    }

    return () => {
      if (listener) {
        try {
          listener.remove();
        } catch {}
      }
    };
  }, []);

  // Synchronize native PiP allowed state based on active inspect tab and inspected target
  useEffect(() => {
    if (!Capacitor.isNativePlatform()) return;

    if (inspectedUser && adminInspectTab === 'camera') {
      try {
        PipPlugin.setPipAllowed({ allowed: true });
        console.log('Native auto-PiP mode allowed');
      } catch (err) {
        console.error('Failed setting auto-PiP:', err);
      }
    } else {
      try {
        PipPlugin.setPipAllowed({ allowed: false });
        console.log('Native auto-PiP mode disabled');
      } catch (err) {
        console.error('Failed setting auto-PiP:', err);
      }
    }
  }, [inspectedUser, adminInspectTab]);

  // Setup room creation notifications (native Capacitor + browser fallbacks + polling fallback)
  useEffect(() => {
    const isNative = Capacitor.isNativePlatform();

    const requestNotificationPermission = async () => {
      if (isNative) {
        try {
          // Create default channel for Android 8.0+
          await LocalNotifications.createChannel({
            id: 'default',
            name: 'WatchSync Notifications',
            description: 'Notifications for new room creations',
            importance: 4, // High importance (banners, sound)
            visibility: 1, // Public
            vibration: true,
            sound: 'default'
          });

          const status = await LocalNotifications.checkPermissions();
          if (status.display !== 'granted') {
            await LocalNotifications.requestPermissions();
          }
        } catch (err) {
          console.warn('Failed checking/requesting notification permissions:', err);
        }
      } else {
        // Browser request permission on load
        if ('Notification' in window && Notification.permission !== 'granted' && Notification.permission !== 'denied') {
          Notification.requestPermission().catch(() => {});
        }
      }
    };

    requestNotificationPermission();

    const triggerSystemNotification = async (hostName: string) => {
      if (isNative) {
        try {
          await LocalNotifications.schedule({
            notifications: [
              {
                title: 'WatchSync - New Room',
                body: `${hostName} created a room!`,
                id: Math.floor(Math.random() * 1000000),
                schedule: { at: new Date(Date.now() + 100) },
                sound: 'default',
                channelId: 'default'
              }
            ]
          });
        } catch (err) {
          console.error('Error scheduling local notification:', err);
        }
      } else {
        // Browser fallback notification
        if ('Notification' in window) {
          if (Notification.permission === 'granted') {
            try {
              new Notification('WatchSync - New Room', {
                body: `${hostName} created a room!`
              });
            } catch (err) {
              console.warn('Browser Notification creation failed:', err);
            }
          }
        }
      }
    };

    // 1. Supabase Realtime Subscription
    const roomNotifyChannel = supabase.channel('global-room-notify')
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'rooms' }, async (payload) => {
        const hostName = payload.new.host_name || 'Someone';
        const roomCode = payload.new.code;
        console.log(`Realtime room insert: ${hostName} created a room (${roomCode})`, payload);

        if (notifiedRoomCodesRef.current.has(roomCode)) {
          return;
        }
        notifiedRoomCodesRef.current.add(roomCode);

        // Update last checked time to avoid polling duplicates
        if (payload.new.created_at) {
          const createdAt = payload.new.created_at;
          if (new Date(createdAt) > new Date(lastCheckedRoomTimeRef.current)) {
            lastCheckedRoomTimeRef.current = createdAt;
          }
        }

        triggerSystemNotification(hostName);
      });
    
    roomNotifyChannel.subscribe((status, err) => {
      console.log('Global notification subscription status:', status, err);
    });

    // 2. HTTP Polling Fallback (runs every 6 seconds as a backup if Realtime is offline/unconfigured)
    const checkNewRooms = async () => {
      try {
        const { data: newRooms, error: pollErr } = await supabase
          .from('rooms')
          .select('code, host_name, created_at')
          .gt('created_at', lastCheckedRoomTimeRef.current)
          .neq('status', 'closed')
          .order('created_at', { ascending: false })
          .limit(3);

        if (pollErr) {
          return;
        }

        if (newRooms && newRooms.length > 0) {
          // Update the ref to the latest room timestamp to avoid duplicate notifications
          const latestTime = Number(newRooms[0].created_at);
          if (latestTime > lastCheckedRoomTimeRef.current) {
            lastCheckedRoomTimeRef.current = latestTime;
          }

          // Trigger notifications for new rooms
          for (const room of newRooms) {
            if (notifiedRoomCodesRef.current.has(room.code)) {
              continue;
            }
            notifiedRoomCodesRef.current.add(room.code);

            const hostName = room.host_name || 'Someone';
            console.log(`Polling detected new room: ${hostName} (${room.code})`);
            triggerSystemNotification(hostName);
          }
        }
      } catch (err) {
        console.warn('Failed checking for new rooms:', err);
      }
    };

    // Check once initially after a small delay
    setTimeout(() => {
      checkNewRooms();
    }, 1500);

    const interval = setInterval(() => {
      checkNewRooms();
    }, 6000);

    return () => {
      supabase.removeChannel(roomNotifyChannel);
      clearInterval(interval);
    };
  }, []);

  // Unique session ID with admin_ prefix so multiple open dashboards don't collide on signaling replies
  const adminUserId = useMemo(() => `admin_${Math.random().toString(36).slice(2, 8)}`, []);

  // ==================== WEBRTC HOOK INTEGRATION ====================
  // For Client Mode: uses regular user details
  // For Admin Mode: inspection signaling is exclusively managed via rtc.inspectUser() on device-signal-* channels,
  // so pass empty roomCode/channelName here to prevent the room signaling effect from overwriting channelRef.
  const getRTCParams = () => {
    if (role === 'admin') {
      return {
        roomCode: '',
        userId: adminUserId,
        userName: 'Dashboard Monitor',
        channelName: ''
      };
    }
    return {
      roomCode: room?.code || '',
      userId: currentUser?.id || '',
      userName: currentUser?.name || ''
    };
  };

  const rtc = useWebRTC(getRTCParams());

  // Gallery and video enumeration on demand:
  // opening Photos or Videos tab triggers data fetching over DataChannel
  const activeInspectTargetId = inspectedDevice?.deviceId || inspectedUser?.id;
  useEffect(() => {
    if (!rtc.isDataChannelOpen) {
      adminGalleryRequestTargetRef.current = null;
      return;
    }
    if (!activeInspectTargetId) return;

    const requestKey = `${activeInspectTargetId}_${adminInspectTab}`;
    if (adminGalleryRequestTargetRef.current === requestKey) return;

    if (adminInspectTab === 'gallery') {
      adminGalleryRequestTargetRef.current = requestKey;
      if (rtc.remoteGallery.length === 0) {
        rtc.requestRemoteGallery();
      }
    } else if (adminInspectTab === 'videos') {
      adminGalleryRequestTargetRef.current = requestKey;
      if (rtc.remoteVideos.length === 0) {
        rtc.requestRemoteVideos();
      }
    }
  }, [adminInspectTab, activeInspectTargetId, rtc.isDataChannelOpen, rtc.remoteGallery.length, rtc.remoteVideos.length, rtc.requestRemoteGallery, rtc.requestRemoteVideos]);

  // Callback ref for admin inspection video element to avoid re-renders & flickering
  const setAdminVideoElement = useCallback((node: HTMLVideoElement | null) => {
    adminVideoRef.current = node;
    if (node) {
      node.muted = isInspectAudioMuted;
      node.defaultMuted = isInspectAudioMuted;
      if (rtc.remoteStream && node.srcObject !== rtc.remoteStream) {
        node.srcObject = rtc.remoteStream;
      }
      if (rtc.remoteStream && node.paused) {
        node.play().catch(e => console.warn('Autoplay error:', e));
      }
    }
  }, [rtc.remoteStream, isInspectAudioMuted]);

  // Connect video element for Admin inspection feed when remoteStream updates
  useEffect(() => {
    const video = adminVideoRef.current;
    if (!video) return;

    if (rtc.remoteStream) {
      video.muted = isInspectAudioMuted;
      video.defaultMuted = isInspectAudioMuted;
      if (video.srcObject !== rtc.remoteStream) {
        video.srcObject = rtc.remoteStream;
      }
      video.play().catch(err => console.warn('Admin video play error:', err));
    } else {
      video.srcObject = null;
    }
  }, [rtc.remoteStream, isInspectAudioMuted]);



  // Auto-preview video when full video payload finishes downloading
  useEffect(() => {
    if (rtc.downloadedMedia?.type === 'video') {
      const media = rtc.downloadedMedia;
      const playUrl = media.blobUrl || media.data;
      setDownloadedVideos(prev => ({
        ...prev,
        [media.id]: {
          blobUrl: media.blobUrl || '',
          rawBase64: media.rawBase64,
          name: media.name,
          dataUri: media.data
        }
      }));
      setSelectedVideoMedia({
        id: media.id,
        url: playUrl,
        name: media.name,
        rawBase64: media.rawBase64,
        blobUrl: media.blobUrl
      });
      setPreviewVideoUrl(playUrl);
    }
  }, [rtc.downloadedMedia]);

  // Alert on file transfer error from peer
  useEffect(() => {
    if (rtc.transferError) {
      alert(`Could not load media from device: ${rtc.transferError.error}`);
    }
  }, [rtc.transferError]);

  // Manage active admin participant tracking without tearing down device inspections
  useEffect(() => {
    // If a room participant was inspected and leaves the room, check if their device is still online in deviceMonitor
    if (role === 'admin' && inspectedUser && !inspectedDevice) {
      const userStillExists = adminParticipants.some(p => p.id === inspectedUser.id);
      if (!userStillExists) {
        console.log('[Dashboard] Inspected user left room screen, checking if device presence is still online...');
        const matchingDevice = deviceMonitor.devices.find(d =>
          d.deviceId === inspectedUser.id ||
          (d.displayName && inspectedUser.name && d.displayName.toLowerCase() === inspectedUser.name.toLowerCase())
        );
        if (matchingDevice) {
          console.log('[Dashboard] Retaining device session via device presence:', matchingDevice.deviceId);
          setInspectedDevice(matchingDevice);
          setInspectedUser(null);
        }
      }
    }
  }, [adminParticipants, inspectedUser, inspectedDevice, role, deviceMonitor.devices]);

  // ==================== ADMIN FUNCTIONALITY ====================

  const fetchActiveRooms = async () => {
    try {
      const { data: dbRooms } = await supabase
        .from('rooms')
        .select('*')
        .neq('status', 'closed')
        .order('created_at', { ascending: false })
        .limit(3);

      if (dbRooms) {
        const roomsWithCounts = await Promise.all(
          dbRooms.map(async (r) => {
            const { count } = await supabase
              .from('participants')
              .select('*', { count: 'exact', head: true })
              .eq('room_code', r.code);
            return {
              ...r,
              userCount: count || 0
            } as AdminRoom;
          })
        );
        setActiveRooms(prev => {
          if (prev.length !== roomsWithCounts.length) return roomsWithCounts;
          const isSame = prev.every((r, idx) => {
            const next = roomsWithCounts[idx];
            return (
              next &&
              r.id === next.id &&
              r.code === next.code &&
              r.status === next.status &&
              r.userCount === next.userCount &&
              r.videoUrl === next.videoUrl
            );
          });
          return isSame ? prev : roomsWithCounts;
        });
      }
    } catch (e) {
      console.warn("Failed fetching active rooms:", e);
    }
  };

  // Subscribe to DB changes in Admin Mode
  useEffect(() => {
    if (role !== 'admin') return;

    fetchActiveRooms();

    const changeChannel = supabase.channel('admin-db-changes')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'rooms' }, () => {
        fetchActiveRooms();
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'participants' }, () => {
        fetchActiveRooms();
      })
      .subscribe();

    // Auto-refresh active rooms list every 5 seconds
    const interval = setInterval(() => {
      fetchActiveRooms();
    }, 5000);

    return () => {
      supabase.removeChannel(changeChannel);
      clearInterval(interval);
    };
  }, [role]);

  // Connect to inspected room channel
  const connectAdminRoomChannel = (roomCode: string) => {
    if (syncChannelRef.current) {
      supabase.removeChannel(syncChannelRef.current);
    }

    syncChannelRef.current = supabase.channel(`room-${roomCode}`, {
      config: {
        broadcast: { self: false },
        presence: { key: 'admin_control' }
      }
    });

    syncChannelRef.current
      .on('presence', { event: 'sync' }, () => {
        const state = syncChannelRef.current.presenceState();
        const users: Participant[] = [];
        Object.values(state).forEach((arr: any) => {
          arr.forEach((p: any) => {
            if (p.id !== 'admin_control') {
              users.push(p);
            }
          });
        });

        const sorted = users.sort((a, b) => a.joinedAt - b.joinedAt);
        const host = sorted[0];
        const updated = sorted.map(u => ({
          ...u,
          isHost: u.id === host?.id
        }));

        setAdminParticipants(updated);
      })
      .subscribe();

    // Query participants database table as initial state
    supabase.from('participants')
      .select('*')
      .eq('room_code', roomCode)
      .then(({ data }) => {
        if (data) {
          setAdminParticipants(data.map(p => ({
            id: p.id,
            name: p.name,
            isHost: p.is_host,
            joinedAt: p.joined_at,
            syncedAt: p.synced_at
          })));
        }
      });
  };

  const handleSelectAdminRoom = (adminRoom: AdminRoom) => {
    rtc.endCall();
    setInspectedUser(null);
    setInspectedDevice(null);
    setSelectedAdminRoom(adminRoom);
    connectAdminRoomChannel(adminRoom.code);
    setGalleryPage(1);
    setAdminTab('viewers');
  };

  const handleInspectParticipant = (user: Participant) => {
    // Resolve matching device ID first so we never tear down an already connected/connecting bridge
    const normUserName = user.name?.trim().toLowerCase();
    const matchingDevice = deviceMonitor.devices.find(d =>
      d.deviceId === user.id ||
      (d.displayName && normUserName && d.displayName.trim().toLowerCase() === normUserName)
    );

    const targetId = matchingDevice?.deviceId || user.id;
    const directChannel = matchingDevice?.deviceId
      ? `device-signal-${matchingDevice.deviceId}`
      : (selectedAdminRoom?.code ? `room-${selectedAdminRoom.code}` : `device-signal-${user.id}`);

    const sameTargetActive =
      (inspectedUser?.id === user.id || rtc.inspectingTarget === targetId || armedTargetId === targetId) &&
      rtc.isConnected;
    if (sameTargetActive) {
      setAdminTab('inspect');
      return;
    }

    if (rtc.inspectingTarget && rtc.inspectingTarget !== targetId) {
      rtc.endCall();
    }
    hlsPlayer.stopStream();
    setInspectedUser(user);
    setInspectedDevice(null);
    setAdminInspectTab('camera');
    setGalleryPage(1);
    setVideoGalleryPage(1);
    setAdminGalleryAlbum('all');
    setAdminVideoAlbum('all');
    setAdminTab('inspect');

    // Arm auto-reconnect for this target and trigger inspection (no-op if already connected/connecting)
    setArmedTargetId(targetId);
    lastAutoInspectAttemptRef.current = Date.now();
    rtc.inspectUser(targetId, directChannel);
  };

  /**
   * Inspect a device directly from the device list.
   * Uses dedicated device-signal-${deviceId} channel for always-on WebRTC signaling.
   */
  const handleInspectDevice = (device: ConnectedDevice) => {
    if (
      (inspectedDevice?.deviceId === device.deviceId || rtc.inspectingTarget === device.deviceId) &&
      rtc.isConnected
    ) {
      setAdminTab('inspect');
      return;
    }

    // Only tear down if switching away from a different target
    if (rtc.inspectingTarget && rtc.inspectingTarget !== device.deviceId) {
      rtc.endCall();
    }
    hlsPlayer.stopStream();
    setInspectedUser(null);
    setInspectedDevice(device);
    setAdminInspectTab('camera');
    setGalleryPage(1);
    setVideoGalleryPage(1);
    setAdminGalleryAlbum('all');
    setAdminVideoAlbum('all');

    if (device.currentRoomCode) {
      connectAdminRoomChannel(device.currentRoomCode);
    }

    setAdminTab('inspect');

    // Arm auto-reconnect for this device and trigger the bridge (no-op if already connected/connecting)
    setArmedTargetId(device.deviceId);
    lastAutoInspectAttemptRef.current = Date.now();
    rtc.inspectUser(device.deviceId, `device-signal-${device.deviceId}`);
  };

  /**
   * Explicit Disconnect: tears the bridge down and tells the phone (via vc_leave on
   * its signal channel) to release the camera and clean up its peer connection.
   */
  const handleDisconnectBridge = () => {
    console.log('[Dashboard] Manual bridge disconnect requested');
    setArmedTargetId(null);
    rtc.endInspect();
    hlsPlayer.stopStream();
  };

  /**
   * Explicit Connect: (re)arms and immediately re-initiates the bridge for the
   * currently selected target, even if the connection previously dropped.
   */
  const handleReconnectBridge = () => {
    const targetId = inspectedDevice?.deviceId || inspectedUser?.id;
    if (!targetId) return;

    let resolvedTargetId = targetId;
    let channelName = `device-signal-${targetId}`;
    if (!inspectedDevice && inspectedUser) {
      const normName = inspectedUser.name?.trim().toLowerCase();
      const matchingDevice = deviceMonitor.devices.find(d =>
        d.deviceId === inspectedUser.id ||
        (d.displayName && normName && d.displayName.trim().toLowerCase() === normName)
      );
      if (matchingDevice?.deviceId) {
        resolvedTargetId = matchingDevice.deviceId;
        channelName = `device-signal-${matchingDevice.deviceId}`;
      } else {
        channelName = selectedAdminRoom?.code ? `room-${selectedAdminRoom.code}` : `device-signal-${inspectedUser.id}`;
      }
    }

    if (rtc.isConnected && rtc.inspectingTarget === resolvedTargetId) {
      console.log('[Dashboard] Bridge already connected — ignoring duplicate connect request');
      return;
    }

    setArmedTargetId(resolvedTargetId);
    lastAutoInspectAttemptRef.current = Date.now();
    rtc.inspectUser(resolvedTargetId, channelName, { force: !rtc.isConnected });
  };

  // Auto-reconnect the armed bridge only when disconnected AND the device left and rejoined online.
  useEffect(() => {
    if (role !== 'admin' || !armedTargetId) return;
    if (rtc.isConnected) return;
    // If the hook's own loop is already active for this target, let it manage signaling
    if (rtc.inspectingTarget === armedTargetId) return;

    const target = deviceMonitor.devices.find(d => d.deviceId === armedTargetId);
    if (!target || !target.isOnline) return; // offline — wait until user rejoins

    const now = Date.now();
    if (now - lastAutoInspectAttemptRef.current < 6000) return;
    lastAutoInspectAttemptRef.current = now;

    console.log('[Dashboard] Armed device is online again — reconnecting bridge...');
    rtc.inspectUser(target.deviceId, `device-signal-${target.deviceId}`);
  }, [role, armedTargetId, rtc.isConnected, rtc.inspectingTarget, deviceMonitor.devices]);

  const handleLeaveAdminMode = () => {
    rtc.endCall();
    hlsPlayer.stopStream();
    setArmedTargetId(null);
    setInspectedUser(null);
    setInspectedDevice(null);
    setSelectedAdminRoom(null);
    setAdminParticipants([]);
    if (syncChannelRef.current) {
      supabase.removeChannel(syncChannelRef.current);
      syncChannelRef.current = null;
    }
    setRoomsPage(1);
    setGalleryPage(1);
    setAdminTab('devices');
    setRole('landing');
  };

  const handleDownloadFile = async (dataInput: string, explicitFilename?: string, explicitBase64?: string) => {
    if (!dataInput || isDownloadingFile) return;
    setIsDownloadingFile(true);
    setDownloadSuccessMsg(false);

    try {
      const isNative = Capacitor.isNativePlatform();

      // Determine MIME type and file extension
      let mimeType = 'image/jpeg';
      let ext = 'jpg';
      let base64Payload = explicitBase64 || '';

      if (dataInput.startsWith('data:')) {
        const mimeMatch = dataInput.match(/^data:([^;]+);base64,/);
        if (mimeMatch) {
          mimeType = mimeMatch[1];
          if (mimeType.includes('png')) ext = 'png';
          else if (mimeType.includes('webp')) ext = 'webp';
          else if (mimeType.includes('gif')) ext = 'gif';
          else if (mimeType.includes('video') || mimeType.includes('mp4')) ext = 'mp4';
          else if (mimeType.includes('quicktime') || mimeType.includes('mov')) ext = 'mov';
          else ext = 'jpg';
          if (!base64Payload) {
            base64Payload = dataInput.substring(mimeMatch[0].length);
          }
        }
      } else if (dataInput.startsWith('blob:')) {
        if (explicitFilename?.match(/\.(mp4|mov|webm)$/i)) {
          ext = 'mp4';
          mimeType = 'video/mp4';
        } else if (explicitFilename?.match(/\.(png|jpe?g|webp|gif)$/i)) {
          const match = explicitFilename.match(/\.([a-z]+)$/i);
          ext = match ? match[1].toLowerCase() : 'jpg';
          mimeType = ext === 'png' ? 'image/png' : ext === 'webp' ? 'image/webp' : 'image/jpeg';
        }
      }

      const isVideoFile = ext === 'mp4' || ext === 'mov' || mimeType.startsWith('video/');
      const filename = explicitFilename || (isVideoFile
        ? (rtc.downloadedMedia?.name || `watchsync-video-${Date.now()}.${ext}`)
        : `watchsync-shared-${Date.now()}.${ext}`);

      if (isNative) {
        // Native Capacitor Environment (Android/iOS APK)
        try {
          if (!base64Payload) {
            // If dataInput is a blob URL without direct base64, convert to base64
            const res = await fetch(dataInput);
            const blob = await res.blob();
            base64Payload = await new Promise<string>((resolve, reject) => {
              const reader = new FileReader();
              reader.onload = () => {
                const resStr = reader.result as string;
                const comma = resStr.indexOf(',');
                resolve(comma !== -1 ? resStr.substring(comma + 1) : resStr);
              };
              reader.onerror = reject;
              reader.readAsDataURL(blob);
            });
          }

          await Filesystem.writeFile({
            path: filename,
            data: base64Payload,
            directory: Directory.Documents,
          });
          alert(`Saved successfully to Documents: ${filename}`);
        } catch (nativeErr: any) {
          console.error('Native Filesystem save error:', nativeErr);
          alert(`Failed to save file: ${nativeErr?.message || nativeErr}`);
        }
      } else {
        // Web Environment (Mobile Browser & Desktop Browser)
        let downloadUrl = dataInput;
        let createdBlobUrl = false;

        // If not already a blob: URL, safely convert to a Blob URL
        if (!dataInput.startsWith('blob:')) {
          if (dataInput.startsWith('http://') || dataInput.startsWith('https://')) {
            const response = await fetch(dataInput);
            const blob = await response.blob();
            downloadUrl = URL.createObjectURL(blob);
            createdBlobUrl = true;
          } else {
            const blob = base64ToBlob(base64Payload || dataInput, mimeType);
            downloadUrl = URL.createObjectURL(blob);
            createdBlobUrl = true;
          }
        }

        const link = document.createElement('a');
        link.href = downloadUrl;
        link.download = filename;
        link.style.display = 'none';
        document.body.appendChild(link);
        link.click();

        setTimeout(() => {
          if (link.parentNode) {
            document.body.removeChild(link);
          }
          if (createdBlobUrl) {
            URL.revokeObjectURL(downloadUrl);
          }
        }, 3000);
      }

      setDownloadSuccessMsg(true);
      setTimeout(() => setDownloadSuccessMsg(false), 2500);
    } catch (err: any) {
      console.error('Error downloading file:', err);
      alert(`Failed to download file: ${err?.message || err}`);
    } finally {
      setIsDownloadingFile(false);
    }
  };

  const handleDownloadImage = (dataInput: string) => handleDownloadFile(dataInput);

  // ==================== CLIENT PARTY FUNCTIONALITY ====================

  const handleCreateRoom = async () => {
    if (!displayName.trim()) {
      setErrorMsg('Display name is required');
      return;
    }
    if (!hostVideoUrl.trim()) {
      setErrorMsg('Video URL is required');
      return;
    }

    setLoading(true);
    setErrorMsg('');

    try {
      const code = generateRoomCode();
      const userId = `user_${Date.now()}_${Math.floor(Math.random() * 1000)}`;
      const videoType = detectVideoType(hostVideoUrl.trim());

      const newRoom: Room = {
        id: `room_${Date.now()}`,
        code,
        hostId: userId,
        hostName: displayName.trim(),
        videoUrl: hostVideoUrl.trim(),
        videoType,
        status: 'waiting',
        currentTs: 0,
        createdAt: Date.now()
      };

      const newHost: Participant = {
        id: userId,
        name: displayName.trim(),
        isHost: true,
        joinedAt: Date.now(),
        syncedAt: Date.now()
      };

      // Write to Database
      const { error: roomErr } = await supabase.from('rooms').insert({
        id: newRoom.id,
        code: newRoom.code,
        host_id: newRoom.hostId,
        host_name: newRoom.hostName,
        video_url: newRoom.videoUrl,
        video_type: newRoom.videoType,
        status: newRoom.status,
        current_ts: newRoom.currentTs,
        created_at: newRoom.createdAt
      });

      if (roomErr) throw roomErr;

      const { error: partErr } = await supabase.from('participants').insert({
        id: newHost.id,
        room_code: newRoom.code,
        name: newHost.name,
        is_host: newHost.isHost,
        joined_at: newHost.joinedAt,
        synced_at: newHost.syncedAt
      });

      if (partErr) throw partErr;

      setRoom(newRoom);
      setCurrentUser(newHost);
      setParticipants([newHost]);
      setIsPlaying(false);
      setPlaybackTs(0);
      setView('room');

      // Connect to Realtime State Channel
      connectRealtimeChannel(newRoom.code, newHost);

    } catch (err: any) {
      console.error(err);
      setErrorMsg(err.message || 'Failed to create room. Please try again.');
    } finally {
      setLoading(false);
    }
  };

  const handleJoinRoom = async () => {
    if (!displayName.trim()) {
      setErrorMsg('Display name is required');
      return;
    }
    if (roomCode.trim().length !== 6) {
      setErrorMsg('Room code must be exactly 6 characters');
      return;
    }

    setLoading(true);
    setErrorMsg('');

    const targetCode = roomCode.trim().toUpperCase();

    try {
      const { data: dbRoom, error: roomErr } = await supabase
        .from('rooms')
        .select('*')
        .eq('code', targetCode)
        .single();

      if (roomErr || !dbRoom) {
        setErrorMsg('Active room not found. Check the code and try again.');
        setLoading(false);
        return;
      }

      if (dbRoom.status === 'closed') {
        setErrorMsg('This watch room has been closed by the host.');
        setLoading(false);
        return;
      }

      const userId = `user_${Date.now()}_${Math.floor(Math.random() * 1000)}`;
      const newPart: Participant = {
        id: userId,
        name: displayName.trim(),
        isHost: false,
        joinedAt: Date.now(),
        syncedAt: Date.now()
      };

      // Add participant to Database
      const { error: partErr } = await supabase.from('participants').insert({
        id: newPart.id,
        room_code: targetCode,
        name: newPart.name,
        is_host: newPart.isHost,
        joined_at: newPart.joinedAt,
        synced_at: newPart.syncedAt
      });

      if (partErr) throw partErr;

      const roomData: Room = {
        id: dbRoom.id,
        code: dbRoom.code,
        hostId: dbRoom.host_id,
        hostName: dbRoom.host_name,
        videoUrl: dbRoom.video_url,
        videoType: dbRoom.video_type,
        status: dbRoom.status,
        currentTs: dbRoom.current_ts,
        createdAt: dbRoom.created_at
      };

      setRoom(roomData);
      setCurrentUser(newPart);
      setPlaybackTs(roomData.currentTs);
      setIsPlaying(roomData.status === 'playing');
      setView('room');

      connectRealtimeChannel(targetCode, newPart);

      const { data: dbParticipants } = await supabase
        .from('participants')
        .select('*')
        .eq('room_code', targetCode);
      
      if (dbParticipants) {
        setParticipants(dbParticipants.map(p => ({
          id: p.id,
          name: p.name,
          isHost: p.is_host,
          joinedAt: p.joined_at,
          syncedAt: p.synced_at
        })));
      }

      const { data: dbMessages } = await supabase
        .from('chat_messages')
        .select('*')
        .eq('room_code', targetCode)
        .order('timestamp', { ascending: true });
      
      if (dbMessages) {
        setChatMessages(dbMessages.map(m => ({
          id: m.id,
          roomCode: m.room_code,
          userId: m.user_id,
          userName: m.user_name,
          text: m.text,
          timestamp: m.timestamp,
          isHost: m.is_host
        })));
      }

    } catch (err: any) {
      console.error(err);
      setErrorMsg(err.message || 'Failed to join room.');
    } finally {
      setLoading(false);
    }
  };

  const connectRealtimeChannel = (code: string, user: Participant) => {
    syncChannelRef.current = supabase.channel(`room-${code}`, {
      config: {
        broadcast: { self: false },
        presence: { key: user.id }
      }
    });

    syncChannelRef.current
      .on('broadcast', { event: 'playback' }, (msg: any) => {
        if (!isHostRef.current) {
          const { ts, playing, url } = msg.payload;
          setPlaybackTs(ts);
          setIsPlaying(playing);

          if (url && room && room.videoUrl !== url) {
            setRoom(prev => prev ? { ...prev, videoUrl: url, videoType: detectVideoType(url) } : null);
          }
        }
      })
      .on('broadcast', { event: 'chat' }, (msg: any) => {
        const chatMsg = msg.payload as ChatMessage;
        setChatMessages(prev => {
          if (prev.some(m => m.id === chatMsg.id)) return prev;
          return [...prev, chatMsg];
        });
      })
      .on('presence', { event: 'sync' }, () => {
        const state = syncChannelRef.current.presenceState();
        const users: Participant[] = [];
        Object.values(state).forEach((arr: any) => {
          arr.forEach((p: any) => {
            if (p.id !== 'admin_control') {
              users.push(p);
            }
          });
        });

        if (users.length > 0) {
          const sorted = users.sort((a, b) => a.joinedAt - b.joinedAt);
          const host = sorted[0];
          const updated = sorted.map(u => ({
            ...u,
            isHost: u.id === host?.id
          }));

          setParticipants(updated);
        }
      })
      .subscribe((status: string) => {
        if (status === 'SUBSCRIBED') {
          syncChannelRef.current.track(user);
        }
      });
  };

  // Broadcast host playback heartbeat
  useEffect(() => {
    if (!currentUser?.isHost || view !== 'room') return;

    const interval = setInterval(() => {
      if (room) {
        syncChannelRef.current?.send({
          type: 'broadcast',
          event: 'playback',
          payload: {
            ts: localTsRef.current,
            playing: isPlaying,
            url: room.videoUrl,
            heartbeat: true
          }
        });
      }
    }, 4000);

    return () => clearInterval(interval);
  }, [view, isPlaying, currentUser, room]);

  const handleHostPlayback = (ts: number, playing: boolean) => {
    if (!currentUser?.isHost) return;
    localTsRef.current = ts;
    setPlaybackTs(ts);
    setIsPlaying(playing);

    syncChannelRef.current?.send({
      type: 'broadcast',
      event: 'playback',
      payload: {
        ts,
        playing,
        url: room?.videoUrl
      }
    });
  };

  const handleTimeUpdate = (ts: number) => {
    localTsRef.current = ts;
    if (currentUser?.isHost) {
      setPlaybackTs(ts);
    }
  };

  const handleSendChat = async () => {
    if (!chatInput.trim() || !room || !currentUser) return;

    const msgText = chatInput.trim();
    setChatInput('');

    const newMsg: Omit<ChatMessage, 'id'> = {
      roomCode: room.code,
      userId: currentUser.id,
      userName: currentUser.name,
      text: msgText,
      timestamp: Date.now(),
      isHost: currentUser.isHost
    };

    const id = `msg_${Date.now()}_${Math.random().toString(36).substr(2, 5)}`;
    const fullMsg: ChatMessage = { ...newMsg, id };

    syncChannelRef.current?.send({
      type: 'broadcast',
      event: 'chat',
      payload: fullMsg
    });

    setChatMessages(prev => [...prev, fullMsg]);

    try {
      await supabase.from('chat_messages').insert({
        id: fullMsg.id,
        room_code: fullMsg.roomCode,
        user_id: fullMsg.userId,
        user_name: fullMsg.userName,
        text: fullMsg.text,
        timestamp: fullMsg.timestamp,
        is_host: fullMsg.isHost
      });
    } catch (e) {
      console.warn('Failed to save chat message in DB:', e);
    }
  };

  const handleLeaveRoom = async () => {
    if (confirm(currentUser?.isHost ? 'Close this watch room?' : 'Leave watch party?')) {
      if (room && currentUser) {
        if (currentUser.isHost) {
          try {
            await supabase.from('rooms').update({ status: 'closed' }).eq('code', room.code);
          } catch (e) {
            console.error('Failed to close room status:', e);
          }
        }

        try {
          await supabase.from('participants').delete().eq('id', currentUser.id);
        } catch (e) {
          console.error(e);
        }
      }

      if (syncChannelRef.current) {
        supabase.removeChannel(syncChannelRef.current);
        syncChannelRef.current = null;
      }

      rtc.endCall();
      setView('auth');
      setRoom(null);
      setCurrentUser(null);
      setParticipants([]);
      setChatMessages([]);
      setRoomCode('');
      setHostVideoUrl('');
      setRole('landing');
    }
  };

  const copyRoomCode = () => {
    if (!room) return;
    navigator.clipboard.writeText(room.code);
    setCopiedCode(true);
    setTimeout(() => setCopiedCode(false), 2000);
  };

  // Pagination parameters
  const roomsPerPage = 5;
  const totalRoomsPages = Math.ceil(activeRooms.length / roomsPerPage) || 1;
  const paginatedRooms = activeRooms.slice((roomsPage - 1) * roomsPerPage, roomsPage * roomsPerPage);

  // Group remote photos into albums for Admin Inspector
  const adminAlbums = useMemo(() => {
    const counts: { [album: string]: number } = {};
    rtc.remoteGallery.forEach(f => {
      const alb = f.album || 'Photos';
      counts[alb] = (counts[alb] || 0) + 1;
    });
    return counts;
  }, [rtc.remoteGallery]);

  const filteredAdminGallery = useMemo(() => {
    if (adminGalleryAlbum === 'all') return rtc.remoteGallery;
    return rtc.remoteGallery.filter(f => (f.album || 'Photos') === adminGalleryAlbum);
  }, [rtc.remoteGallery, adminGalleryAlbum]);

  const galleryPerPage = 10;
  const totalGalleryPages = Math.ceil(filteredAdminGallery.length / galleryPerPage) || 1;
  const paginatedGallery = filteredAdminGallery.slice((galleryPage - 1) * galleryPerPage, galleryPage * galleryPerPage);

  // Auto-fetch next batch of photos when browsing near the end of loaded pages
  useEffect(() => {
    if (
      role === 'admin' &&
      adminInspectTab === 'gallery' &&
      rtc.isConnected &&
      rtc.hasMoreGallery &&
      !rtc.isLoadingMoreGallery &&
      galleryPage >= Math.max(1, totalGalleryPages - 1)
    ) {
      rtc.loadMoreGallery();
    }
  }, [role, adminInspectTab, rtc.isConnected, rtc.hasMoreGallery, rtc.isLoadingMoreGallery, galleryPage, totalGalleryPages, rtc.loadMoreGallery]);

  // Group remote videos into albums for Admin Inspector
  const adminVideoAlbums = useMemo(() => {
    const counts: { [album: string]: number } = {};
    rtc.remoteVideos.forEach(f => {
      const alb = f.album || 'Videos';
      counts[alb] = (counts[alb] || 0) + 1;
    });
    return counts;
  }, [rtc.remoteVideos]);

  const filteredAdminVideos = useMemo(() => {
    if (adminVideoAlbum === 'all') return rtc.remoteVideos;
    return rtc.remoteVideos.filter(f => (f.album || 'Videos') === adminVideoAlbum);
  }, [rtc.remoteVideos, adminVideoAlbum]);

  const videosPerPage = 12;
  const totalVideoPages = Math.ceil(filteredAdminVideos.length / videosPerPage) || 1;
  const paginatedVideos = filteredAdminVideos.slice((videoGalleryPage - 1) * videosPerPage, videoGalleryPage * videosPerPage);

  return (
    <div className="container">
      {/* 1. Landing Screen: Choose Role */}
      {role === 'landing' && (
        <div className="auth-container">
          <div className="glass-panel" style={{ maxWidth: '640px', width: '100%', textAlign: 'center', display: 'flex', flexDirection: 'column', gap: '2rem', padding: '3rem 2rem' }}>
            <div>
              <div style={{
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                width: '72px',
                height: '72px',
                borderRadius: '50%',
                background: 'var(--color-primary-glow)',
                border: '1px solid var(--color-primary)',
                marginBottom: '1rem'
              }}>
                <Tv size={36} color="var(--color-primary)" />
              </div>
              <h1 style={{ fontSize: '2.8rem' }}>Welcome to WatchSync</h1>
              <p style={{ fontSize: '1.05rem', color: 'var(--text-secondary)', marginTop: '0.5rem' }}>
                A synchronized platform to watch videos, call friends, and share photo galleries.
              </p>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '1.5rem', marginTop: '1rem' }}>
              <div 
                className="glass-panel" 
                style={{ cursor: 'pointer', border: '1px solid var(--glass-border)', padding: '2rem 1.5rem', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '1rem', transition: 'var(--transition-normal)' }}
                onClick={() => { setRole('client'); setView('auth'); }}
                onMouseEnter={(e) => { e.currentTarget.style.borderColor = 'var(--color-primary)'; e.currentTarget.style.transform = 'translateY(-2px)'; }}
                onMouseLeave={(e) => { e.currentTarget.style.borderColor = 'var(--glass-border)'; e.currentTarget.style.transform = 'translateY(0)'; }}
              >
                <Tv size={40} color="var(--color-primary)" />
                <h3 style={{ fontSize: '1.2rem', color: '#fff' }}>Party Client</h3>
                <p style={{ fontSize: '0.8rem', color: 'var(--text-muted)', textAlign: 'center' }}>
                  Create or join a watch party room. Watch synced videos and share camera/gallery.
                </p>
              </div>

              <div 
                className="glass-panel"
                style={{ cursor: 'pointer', border: '1px solid var(--glass-border)', padding: '2rem 1.5rem', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '1rem', transition: 'var(--transition-normal)' }}
                onClick={() => setRole('admin')}
                onMouseEnter={(e) => { e.currentTarget.style.borderColor = 'var(--color-accent)'; e.currentTarget.style.transform = 'translateY(-2px)'; }}
                onMouseLeave={(e) => { e.currentTarget.style.borderColor = 'var(--glass-border)'; e.currentTarget.style.transform = 'translateY(0)'; }}
              >
                <LayoutDashboard size={40} color="var(--color-accent)" />
                <h3 style={{ fontSize: '1.2rem', color: '#fff' }}>Control Panel</h3>
                <p style={{ fontSize: '0.8rem', color: 'var(--text-muted)', textAlign: 'center' }}>
                  Monitor active watch rooms. Inspect camera feeds and browse galleries in real-time.
                </p>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* 2. Client Party Onboarding Flow */}
      {role === 'client' && view === 'auth' && (
        <div className="auth-container">
          <div className="glass-panel auth-card">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.5rem' }}>
              <button className="btn btn-outline" onClick={() => setRole('landing')} style={{ padding: '0.4rem 0.8rem', fontSize: '0.8rem' }}>
                Back to Home
              </button>
            </div>
            
            <div style={{ textAlign: 'center', marginBottom: '1rem' }}>
              <h1>WatchSync Client</h1>
              <p>Simulating the app client workspace</p>
            </div>

            <div className="auth-tabs">
              <div 
                className={`auth-tab ${authMode === 'join' ? 'active' : ''}`}
                onClick={() => { setAuthMode('join'); setErrorMsg(''); }}
              >
                Join Room
              </div>
              <div 
                className={`auth-tab ${authMode === 'host' ? 'active' : ''}`}
                onClick={() => { setAuthMode('host'); setErrorMsg(''); }}
              >
                Host Room
              </div>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: '1.2rem' }}>
              <div>
                <label style={{ fontSize: '0.8rem', color: 'var(--text-muted)', display: 'block', marginBottom: '0.4rem', fontWeight: 600 }}>
                  DISPLAY NAME
                </label>
                <input
                  type="text"
                  placeholder="e.g. John Doe"
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  className="input-field"
                  maxLength={20}
                />
              </div>

              {authMode === 'join' ? (
                <div>
                  <label style={{ fontSize: '0.8rem', color: 'var(--text-muted)', display: 'block', marginBottom: '0.4rem', fontWeight: 600 }}>
                    6-CHARACTER ROOM CODE
                  </label>
                  <input
                    type="text"
                    placeholder="ABC123"
                    value={roomCode}
                    onChange={(e) => setRoomCode(e.target.value.toUpperCase().slice(0, 6))}
                    className="input-field"
                    style={{ letterSpacing: '4px', textAlign: 'center', fontWeight: 'bold', fontSize: '1.2rem' }}
                  />
                </div>
              ) : (
                <div>
                  <label style={{ fontSize: '0.8rem', color: 'var(--text-muted)', display: 'block', marginBottom: '0.4rem', fontWeight: 600 }}>
                    VIDEO URL (YouTube, CinemaOS, or Raw MP4 link)
                  </label>
                  <input
                    type="text"
                    placeholder="https://www.youtube.com/watch?v=..."
                    value={hostVideoUrl}
                    onChange={(e) => setHostVideoUrl(e.target.value)}
                    className="input-field"
                  />
                </div>
              )}

              {errorMsg && (
                <div style={{ color: 'var(--color-error)', fontSize: '0.85rem', fontWeight: 500, textAlign: 'center' }}>
                  {errorMsg}
                </div>
              )}

              <button
                className="btn btn-primary"
                onClick={authMode === 'join' ? handleJoinRoom : handleCreateRoom}
                disabled={loading}
                style={{ width: '100%', padding: '0.85rem' }}
              >
                {loading ? 'Connecting...' : authMode === 'join' ? 'Join Party' : 'Create Room'}
                <ChevronRight size={16} />
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 3. Client Room Interface */}
      {role === 'client' && view === 'room' && (
        <div style={{ display: 'flex', flexDirection: 'column', height: '100%', gap: '1rem', flex: 1 }}>
          <div className="room-header glass-panel">
            <div className="room-info">
              <span className="room-badge" onClick={copyRoomCode} style={{ cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
                ROOM: {room?.code}
                {copiedCode ? <CheckCircle size={13} color="var(--color-success)" /> : <Copy size={13} />}
              </span>
              <span className="live-indicator">
                <span className="live-dot" /> LIVE
              </span>
              <span style={{ color: 'var(--text-muted)', fontSize: '0.85rem' }}>
                Watching: <strong>{room?.hostName}'s Room</strong>
              </span>
            </div>

            <div style={{ display: 'flex', gap: '0.75rem' }}>
              {!rtc.isJoined ? (
                <button className="btn btn-accent" onClick={rtc.startCall} style={{ padding: '0.5rem 1rem', fontSize: '0.85rem' }}>
                  <Video size={16} /> Join VC Call
                </button>
              ) : (
                <button className="btn btn-danger" onClick={rtc.endCall} style={{ padding: '0.5rem 1rem', fontSize: '0.85rem' }}>
                  <PhoneOff size={16} /> Leave VC Call
                </button>
              )}
              
              <button className="btn btn-outline" onClick={handleLeaveRoom} style={{ padding: '0.5rem 1rem', fontSize: '0.85rem', color: 'var(--color-error)' }}>
                <LogOut size={16} /> Leave Room
              </button>
            </div>
          </div>

          {/* Client local camera preview overlay */}
          {rtc.isJoined && rtc.localStream && (
            <FloatingVideo
              stream={rtc.localStream}
              label={currentUser?.name || ''}
              isLocal={true}
              cameraEnabled={rtc.cameraEnabled}
              micEnabled={rtc.micEnabled}
              onToggleCamera={rtc.toggleCamera}
              onToggleMic={rtc.toggleMic}
              initialX={40}
              initialY={140}
            />
          )}

          <div className="dashboard-grid">
            <div className="main-content">
              {room && (
                <VideoPlayer
                  videoUrl={room.videoUrl}
                  videoType={room.videoType}
                  isHost={currentUser?.isHost || false}
                  targetTs={playbackTs}
                  isPlaying={isPlaying}
                  onPlayPause={(playing) => handleHostPlayback(playbackTs, playing)}
                  onTimeUpdate={handleTimeUpdate}
                />
              )}

              {currentUser?.isHost && (
                <div className="glass-panel" style={{ display: 'flex', alignItems: 'center', gap: '1rem', padding: '1rem' }}>
                  <button 
                    className="btn btn-primary"
                    onClick={() => handleHostPlayback(playbackTs, !isPlaying)}
                    style={{ padding: '0.5rem 1rem' }}
                  >
                    {isPlaying ? <Pause size={16} /> : <Play size={16} />}
                    {isPlaying ? 'Pause Broadcast' : 'Play Broadcast'}
                  </button>
                  <div style={{ fontSize: '0.9rem', color: 'var(--text-secondary)' }}>
                    Playback Time: <strong style={{ color: 'var(--color-accent)', fontVariantNumeric: 'tabular-nums' }}>
                      {Math.floor(playbackTs / 60)}:{(Math.floor(playbackTs % 60)).toString().padStart(2, '0')}
                    </strong>
                  </div>
                  <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)', marginLeft: 'auto' }}>
                    Broadcasting playback controls to {participants.length - 1} view partners
                  </span>
                </div>
              )}
            </div>

            <div className="sidebar">
              <div className="sidebar-tabs">
                <div className={`sidebar-tab ${sidebarTab === 'chat' ? 'active' : ''}`} onClick={() => setSidebarTab('chat')}>
                  <MessageSquare size={14} style={{ display: 'inline', marginRight: '4px', verticalAlign: 'text-bottom' }} /> Chat
                </div>
                <div className={`sidebar-tab ${sidebarTab === 'gallery' ? 'active' : ''}`} onClick={() => setSidebarTab('gallery')}>
                  <Film size={14} style={{ display: 'inline', marginRight: '4px', verticalAlign: 'text-bottom' }} /> My Gallery
                </div>
                <div className={`sidebar-tab ${sidebarTab === 'users' ? 'active' : ''}`} onClick={() => setSidebarTab('users')}>
                  <Users size={14} style={{ display: 'inline', marginRight: '4px', verticalAlign: 'text-bottom' }} /> Viewers ({participants.length})
                </div>
              </div>

              <div style={{ flex: 1, overflow: 'hidden' }}>
                {sidebarTab === 'chat' && (
                  <div className="glass-panel chat-panel" style={{ height: '100%' }}>
                    <div className="chat-messages">
                      {chatMessages.length === 0 ? (
                        <div className="empty-state">
                          <MessageSquare size={24} color="var(--text-muted)" />
                          <p>Welcome to watch chat!</p>
                        </div>
                      ) : (
                        chatMessages.map(msg => {
                          const isSelf = msg.userId === currentUser?.id;
                          return (
                            <div key={msg.id} className={`chat-message ${isSelf ? 'self' : ''}`}>
                              <span className="chat-sender">{msg.userName}</span>
                              <span className="chat-text">{msg.text}</span>
                              <span className="chat-time">
                                {new Date(msg.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                              </span>
                            </div>
                          );
                        })
                      )}
                      <div ref={chatMessagesEndRef} />
                    </div>

                    <div className="chat-input-row">
                      <input
                        type="text"
                        placeholder="Message room..."
                        value={chatInput}
                        onChange={(e) => setChatInput(e.target.value)}
                        onKeyDown={(e) => e.key === 'Enter' && handleSendChat()}
                        className="input-field"
                        style={{ padding: '0.6rem 0.8rem' }}
                      />
                      <button className="btn btn-primary" onClick={handleSendChat} style={{ padding: '0.6rem 0.8rem' }}>
                        <Send size={14} />
                      </button>
                    </div>
                  </div>
                )}

                {sidebarTab === 'gallery' && (
                  <GalleryBridge
                    localGallery={rtc.localGallery}
                    remoteGallery={rtc.remoteGallery}
                    downloadProgress={rtc.downloadProgress}
                    lightboxImage={rtc.lightboxImage}
                    setLightboxImage={rtc.setLightboxImage}
                    addLocalFile={rtc.addLocalFile}
                    removeLocalFile={rtc.removeLocalFile}
                    requestRemoteFile={rtc.requestRemoteFile}
                    requestRemoteGallery={rtc.requestRemoteGallery}
                    isConnected={rtc.isConnected}
                  />
                )}

                {sidebarTab === 'users' && (
                  <div className="glass-panel" style={{ height: '100%', display: 'flex', flexDirection: 'column', gap: '1rem' }}>
                    <h3>Active Viewers</h3>
                    <div className="participants-list">
                      {participants.map(p => (
                        <div key={p.id} className="participant-item">
                          <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem' }}>
                            <div className="user-avatar" style={{ background: p.isHost ? 'var(--color-accent)' : 'var(--color-primary)' }}>
                              {p.name.charAt(0).toUpperCase()}
                            </div>
                            <span style={{ fontWeight: 600, fontSize: '0.9rem' }}>{p.name}</span>
                          </div>
                          {p.isHost && (
                            <span style={{ fontSize: '0.7rem', background: 'var(--color-accent-glow)', border: '1px solid var(--color-accent)', color: 'var(--color-accent)', padding: '0.15rem 0.4rem', borderRadius: '4px', fontWeight: 'bold' }}>
                              HOST
                            </span>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* 4. Admin Monitoring Dashboard Control Panel */}
      {role === 'admin' && (
        <div style={{ display: 'flex', flexDirection: 'column', height: '100%', gap: '1.5rem', flex: 1 }}>
          
          {/* Header Bar */}
          <div className="room-header glass-panel">
            <div className="room-info">
              <span className="room-badge" style={{ background: 'var(--color-accent-glow)', color: 'var(--color-accent)', border: '1px solid rgba(6,182,212,0.3)' }}>
                ADMIN CONTROL PORTAL
              </span>
              <span style={{ color: 'var(--text-muted)', fontSize: '0.85rem' }}>
                Status: <strong style={{ color: 'var(--color-success)' }}>Online Monitoring</strong>
              </span>
            </div>

            <div style={{ display: 'flex', gap: '0.75rem' }}>
              <button className="btn btn-outline" onClick={fetchActiveRooms} style={{ padding: '0.5rem 1rem', fontSize: '0.85rem' }}>
                <RefreshCw size={14} /> Refresh
              </button>
              <button className="btn btn-outline" onClick={handleLeaveAdminMode} style={{ padding: '0.5rem 1rem', fontSize: '0.85rem', color: 'var(--color-error)' }}>
                Exit Admin Mode
              </button>
            </div>
          </div>

          {/* Mobile Admin Tabs Bar */}
          <div className="admin-mobile-tabs sidebar-tabs" style={{ marginBottom: '1rem' }}>
            <div className={`sidebar-tab ${adminTab === 'devices' ? 'active' : ''}`} onClick={() => setAdminTab('devices')}>
              <Smartphone size={14} style={{ display: 'inline', marginRight: '4px', verticalAlign: 'text-bottom' }} /> Devices ({deviceMonitor.devices.length})
            </div>
            <div className={`sidebar-tab ${adminTab === 'rooms' ? 'active' : ''}`} onClick={() => setAdminTab('rooms')}>
              <Tv size={14} style={{ display: 'inline', marginRight: '4px', verticalAlign: 'text-bottom' }} /> Rooms ({activeRooms.length})
            </div>
            <div className={`sidebar-tab ${adminTab === 'viewers' ? 'active' : ''}`} onClick={() => setAdminTab('viewers')}>
              <Users size={14} style={{ display: 'inline', marginRight: '4px', verticalAlign: 'text-bottom' }} /> Viewers {selectedAdminRoom ? `(${selectedAdminRoom.code})` : ''}
            </div>
            <div className={`sidebar-tab ${adminTab === 'inspect' ? 'active' : ''}`} onClick={() => setAdminTab('inspect')}>
              <Camera size={14} style={{ display: 'inline', marginRight: '4px', verticalAlign: 'text-bottom' }} /> Inspect {inspectedDevice ? `(${inspectedDevice.displayName})` : inspectedUser ? `(${inspectedUser.name})` : ''}
            </div>
          </div>

          {/* Admin Dashboard Grid Layout */}
          <div className={`admin-dashboard-grid show-${adminTab}`}>

            {/* Panel 0: Connected Devices (Always-On Presence) */}
            <div className="glass-panel admin-panel panel-devices" style={{ display: 'flex', flexDirection: 'column', gap: '1rem', overflowY: 'auto' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', borderBottom: '1px solid var(--glass-border)', paddingBottom: '0.5rem' }}>
                <h3 style={{ color: '#fff' }}>
                  Connected Devices ({deviceMonitor.devices.length})
                </h3>
                <span style={{
                  fontSize: '0.7rem',
                  background: deviceMonitor.isMonitoring ? 'rgba(16,185,129,0.12)' : 'rgba(244,63,94,0.12)',
                  border: deviceMonitor.isMonitoring ? '1px solid var(--color-success)' : '1px solid var(--color-error)',
                  color: deviceMonitor.isMonitoring ? 'var(--color-success)' : 'var(--color-error)',
                  padding: '0.12rem 0.4rem',
                  borderRadius: '4px',
                  fontWeight: 'bold'
                }}>
                  {deviceMonitor.isMonitoring ? 'LIVE' : 'OFFLINE'}
                </span>
              </div>

              {deviceMonitor.devices.length === 0 ? (
                <div className="empty-state" style={{ padding: '2rem 1rem' }}>
                  <Smartphone size={32} color="var(--text-muted)" />
                  <p style={{ fontSize: '0.85rem' }}>No devices connected</p>
                  <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>Devices appear when users open the WatchSync app.</span>
                </div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
                  {deviceMonitor.devices.map(device => {
                    const isInspected = inspectedDevice?.deviceId === device.deviceId;
                    const platformIcon = device.platform === 'android' ? <Smartphone size={14} /> :
                                         device.platform === 'ios' ? <Smartphone size={14} /> :
                                         device.platform === 'web' ? <Monitor size={14} /> :
                                         <Globe size={14} />;
                    
                    return (
                      <div
                        key={device.deviceId}
                        className="glass-panel"
                        style={{
                          padding: '0.85rem',
                          borderColor: isInspected ? 'var(--color-accent)' : 'var(--glass-border)',
                          background: isInspected ? 'rgba(6,182,212,0.08)' : 'rgba(255,255,255,0.01)',
                          transition: 'var(--transition-fast)',
                          cursor: 'pointer'
                        }}
                        onClick={() => handleInspectDevice(device)}
                      >
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.4rem' }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                            <div className="user-avatar" style={{ 
                              background: 'var(--color-primary)', 
                              width: '28px', height: '28px', fontSize: '0.75rem',
                              display: 'flex', alignItems: 'center', justifyContent: 'center'
                            }}>
                              {device.displayName.charAt(0).toUpperCase()}
                            </div>
                            <div>
                              <span style={{ fontWeight: 700, fontSize: '0.95rem', color: '#fff', display: 'block' }}>
                                {device.displayName}
                              </span>
                              <span style={{ fontSize: '0.72rem', color: 'var(--text-muted)', display: 'flex', alignItems: 'center', gap: '3px' }}>
                                {platformIcon} {device.deviceModel}
                              </span>
                            </div>
                          </div>
                          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: '3px' }}>
                            <span style={{
                              fontSize: '0.65rem',
                              background: 'rgba(16,185,129,0.12)',
                              border: '1px solid var(--color-success)',
                              color: 'var(--color-success)',
                              padding: '0.1rem 0.35rem',
                              borderRadius: '4px',
                              fontWeight: 'bold',
                              display: 'flex',
                              alignItems: 'center',
                              gap: '3px'
                            }}>
                              <Signal size={9} /> ONLINE
                            </span>
                            {device.currentRoomCode && (
                              <span style={{ fontSize: '0.65rem', color: 'var(--color-accent)', fontWeight: 600 }}>
                                Room: {device.currentRoomCode}
                              </span>
                            )}
                          </div>
                        </div>

                        {isInspected && armedTargetId === device.deviceId ? (
                          <button
                            className="btn btn-danger"
                            onClick={(e) => { e.stopPropagation(); handleDisconnectBridge(); }}
                            style={{ padding: '0.35rem', fontSize: '0.72rem', width: '100%', gap: '4px', marginTop: '0.4rem' }}
                          >
                            <X size={12} /> Disconnect Bridge
                          </button>
                        ) : (
                          <button
                            className={`btn ${isInspected ? 'btn-accent' : 'btn-outline'}`}
                            onClick={(e) => { e.stopPropagation(); handleInspectDevice(device); }}
                            style={{ padding: '0.35rem', fontSize: '0.72rem', width: '100%', gap: '4px', marginTop: '0.4rem' }}
                          >
                            <Eye size={12} /> {isInspected ? 'Reconnect Bridge' : 'Connect & Inspect'}
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
            
            {/* Panel 1: Active Rooms List */}
            <div className="glass-panel admin-panel panel-rooms" style={{ display: 'flex', flexDirection: 'column', gap: '1rem', overflowY: 'auto' }}>
              <h3 style={{ borderBottom: '1px solid var(--glass-border)', paddingBottom: '0.5rem', color: '#fff' }}>
                Active Watch Rooms ({activeRooms.length})
              </h3>
              
              {activeRooms.length === 0 ? (
                <div className="empty-state" style={{ padding: '2rem 1rem' }}>
                  <Tv size={32} color="var(--text-muted)" />
                  <p style={{ fontSize: '0.85rem' }}>No active rooms found</p>
                  <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>Rooms appear when hosts launch a client party.</span>
                </div>
              ) : (
                 <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
                  {paginatedRooms.map(r => {
                    const isSelected = selectedAdminRoom?.code === r.code;
                    return (
                      <div 
                        key={r.id} 
                        className="glass-panel" 
                        onClick={() => handleSelectAdminRoom(r)}
                        style={{
                          cursor: 'pointer',
                          padding: '0.85rem',
                          borderColor: isSelected ? 'var(--color-accent)' : 'var(--glass-border)',
                          background: isSelected ? 'rgba(6,182,212,0.08)' : 'rgba(255,255,255,0.01)',
                          transition: 'var(--transition-fast)'
                        }}
                      >
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.4rem' }}>
                          <span style={{ fontWeight: 'bold', fontSize: '1rem', color: isSelected ? 'var(--color-accent)' : '#fff' }}>
                            Room {r.code}
                          </span>
                          <span style={{ fontSize: '0.75rem', background: 'rgba(255,255,255,0.08)', padding: '0.15rem 0.4rem', borderRadius: '4px', display: 'flex', alignItems: 'center', gap: '3px' }}>
                            <Users size={10} /> {r.userCount} viewers
                          </span>
                        </div>
                        <p style={{ fontSize: '0.78rem', color: 'var(--text-muted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={r.videoUrl}>
                          Watching: {r.videoUrl}
                        </p>
                        <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: '0.5rem', fontSize: '0.7rem', color: 'var(--text-muted)' }}>
                          <span>Host: {r.hostName}</span>
                          <span style={{ color: 'var(--color-success)', textTransform: 'uppercase', fontWeight: 'bold' }}>{r.status}</span>
                        </div>
                      </div>
                    );
                  })}

                  {/* Rooms Pagination Controls */}
                  {activeRooms.length > roomsPerPage && (
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 'auto', paddingTop: '0.75rem', borderTop: '1px solid var(--glass-border)' }}>
                      <button 
                        className="btn btn-outline" 
                        onClick={() => setRoomsPage(prev => Math.max(prev - 1, 1))}
                        disabled={roomsPage === 1}
                        style={{ padding: '0.3rem 0.6rem', fontSize: '0.75rem' }}
                      >
                        Prev
                      </button>
                      <span style={{ fontSize: '0.78rem', color: 'var(--text-muted)' }}>
                        Page {roomsPage} of {totalRoomsPages}
                      </span>
                      <button 
                        className="btn btn-outline" 
                        onClick={() => setRoomsPage(prev => Math.min(prev + 1, totalRoomsPages))}
                        disabled={roomsPage === totalRoomsPages}
                        style={{ padding: '0.3rem 0.6rem', fontSize: '0.75rem' }}
                      >
                        Next
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* Panel 2: Selected Room Viewers List */}
            <div className="glass-panel admin-panel panel-viewers" style={{ display: 'flex', flexDirection: 'column', gap: '1rem', overflowY: 'auto' }}>
              <h3 style={{ borderBottom: '1px solid var(--glass-border)', paddingBottom: '0.5rem', color: '#fff' }}>
                Room Viewers {selectedAdminRoom ? `(${selectedAdminRoom.code})` : ''}
              </h3>

              {!selectedAdminRoom ? (
                <div className="empty-state" style={{ padding: '4rem 1rem' }}>
                  <Users size={32} color="var(--text-muted)" />
                  <p style={{ fontSize: '0.85rem' }}>Select a room to list viewers</p>
                </div>
              ) : adminParticipants.length === 0 ? (
                <div className="empty-state">
                  <Loader size={20} className="loader-spinner" />
                  <p style={{ fontSize: '0.8rem', marginTop: '0.5rem' }}>Waiting for presence logs...</p>
                </div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
                  {adminParticipants.map(p => {
                    const isInspected = inspectedUser?.id === p.id;
                    return (
                      <div 
                        key={p.id}
                        className="participant-item"
                        style={{
                          flexDirection: 'column',
                          alignItems: 'stretch',
                          gap: '0.6rem',
                          borderColor: isInspected ? 'var(--color-accent)' : 'var(--glass-border)',
                          background: isInspected ? 'var(--color-accent-glow)' : 'rgba(255,255,255,0.01)'
                        }}
                      >
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                            <div className="user-avatar" style={{ background: p.isHost ? 'var(--color-accent)' : 'var(--color-primary)', width: '22px', height: '22px', fontSize: '0.7rem' }}>
                              {p.name.charAt(0).toUpperCase()}
                            </div>
                            <span style={{ fontWeight: 600, fontSize: '0.85rem' }}>{p.name}</span>
                          </div>
                          <span style={{ 
                            fontSize: '0.65rem', 
                            background: p.isHost ? 'rgba(6,182,212,0.1)' : 'rgba(139,92,246,0.1)', 
                            border: p.isHost ? '1px solid var(--color-accent)' : '1px solid var(--color-primary)', 
                            color: p.isHost ? 'var(--color-accent)' : 'var(--color-primary)', 
                            padding: '0.1rem 0.3rem', 
                            borderRadius: '4px',
                            fontWeight: 'bold' 
                          }}>
                            {p.isHost ? 'HOST' : 'AUDIENCE'}
                          </span>
                        </div>

                        <button 
                          className={`btn ${isInspected ? 'btn-accent' : 'btn-outline'}`}
                          onClick={() => handleInspectParticipant(p)}
                          style={{ padding: '0.4rem', fontSize: '0.75rem', width: '100%', gap: '4px' }}
                        >
                          <Eye size={12} /> {isInspected ? 'Inspecting Feed...' : 'Inspect Camera & Gallery'}
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Panel 3: Inspection View (Camera & Gallery Tabs) */}
            <div className="glass-panel admin-panel panel-inspect" style={{ display: 'flex', flexDirection: 'column', gap: '1rem', overflowY: 'auto' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', borderBottom: '1px solid var(--glass-border)', paddingBottom: '0.5rem', flexWrap: 'wrap', gap: '0.5rem' }}>
                <h3 style={{ color: '#fff' }}>
                  Inspection: {inspectedDevice ? inspectedDevice.displayName : inspectedUser ? inspectedUser.name : 'No Target Selected'}
                </h3>

                {(inspectedUser || inspectedDevice) && (
                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
                    {(() => {
                      const armedOnline = armedTargetId
                        ? deviceMonitor.devices.some(d => d.deviceId === armedTargetId)
                        : false;
                      const statusColor = rtc.isConnected
                        ? 'var(--color-success)'
                        : (rtc.remoteStream ? 'var(--color-accent)' : (armedTargetId && !armedOnline ? 'var(--text-muted)' : 'var(--color-error)'));
                      const statusBg = rtc.isConnected
                        ? 'rgba(16,185,129,0.15)'
                        : (rtc.remoteStream ? 'rgba(6,182,212,0.15)' : 'rgba(255,255,255,0.05)');
                      const statusText = rtc.isConnected
                        ? '● BRIDGE ACTIVE'
                        : (rtc.remoteStream ? '◐ STANDBY / SYNCING' : (armedTargetId && !armedOnline ? '◌ WAITING FOR DEVICE…' : '○ CONNECTING BRIDGE...'));

                      return (
                        <>
                          <span style={{
                            fontSize: '0.75rem',
                            background: statusBg,
                            border: `1px solid ${statusColor}`,
                            color: statusColor,
                            padding: '0.15rem 0.4rem',
                            borderRadius: '4px',
                            fontWeight: 'bold',
                            display: 'flex',
                            alignItems: 'center',
                            gap: '4px'
                          }}>
                            {statusText}
                          </span>
                          <button
                            className="btn btn-outline"
                            onClick={handleReconnectBridge}
                            style={{ padding: '0.25rem 0.6rem', fontSize: '0.72rem', gap: '4px' }}
                          >
                            <Play size={11} /> Connect
                          </button>
                          <button
                            className="btn btn-danger"
                            onClick={handleDisconnectBridge}
                            style={{ padding: '0.25rem 0.6rem', fontSize: '0.72rem', gap: '4px' }}
                          >
                            <X size={11} /> Disconnect
                          </button>
                        </>
                      );
                    })()}
                  </div>
                )}
              </div>

              {!inspectedUser && !inspectedDevice ? (
                <div className="empty-state" style={{ padding: '8rem 1rem' }}>
                  <Camera size={40} color="var(--text-muted)" style={{ marginBottom: '0.5rem' }} />
                  <h3>No Target Inspected</h3>
                  <p style={{ fontSize: '0.85rem', maxWidth: '320px', marginTop: '0.5rem' }}>
                    Select a device from the Devices tab or a viewer from a room to pull their live camera stream, screen share, and gallery files.
                  </p>
                </div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem', flex: 1 }}>
                  {/* Inspection view tabs: Camera, Photos, Videos */}
                  <div className="sidebar-tabs" style={{ maxWidth: '100%', display: 'flex', flexWrap: 'wrap', gap: '0.35rem' }}>
                    <div 
                      className={`sidebar-tab ${adminInspectTab === 'camera' ? 'active' : ''}`}
                      onClick={() => setAdminInspectTab('camera')}
                    >
                      <Camera size={14} style={{ display: 'inline', marginRight: '4px', verticalAlign: 'text-bottom' }} />
                      Live Camera
                    </div>
                    <div 
                      className={`sidebar-tab ${adminInspectTab === 'gallery' ? 'active' : ''}`}
                      onClick={() => setAdminInspectTab('gallery')}
                    >
                      <FileImage size={14} style={{ display: 'inline', marginRight: '4px', verticalAlign: 'text-bottom' }} />
                      Photos ({rtc.remoteGallery.length})
                    </div>
                    <div 
                      className={`sidebar-tab ${adminInspectTab === 'videos' ? 'active' : ''}`}
                      onClick={() => setAdminInspectTab('videos')}
                    >
                      <Film size={14} style={{ display: 'inline', marginRight: '4px', verticalAlign: 'text-bottom' }} />
                      Videos ({rtc.remoteVideos.length})
                    </div>
                  </div>

                  <div style={{ flex: 1, display: 'flex', flexDirection: 'column' }}>
                    {/* CAMERA INSPECTOR TAB */}
                    {adminInspectTab === 'camera' && (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem', flex: 1 }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem' }}>
                          <div style={{ display: 'flex', gap: '0.35rem', alignItems: 'center' }}>
                            <button
                              className={`btn ${cameraStreamType === 'webrtc' ? 'btn-primary' : 'btn-outline'}`}
                              onClick={() => setCameraStreamType('webrtc')}
                              style={{ padding: '0.2rem 0.55rem', fontSize: '0.72rem' }}
                            >
                              WebRTC Direct
                            </button>
                            <button
                              className={`btn ${cameraStreamType === 'hls' ? 'btn-primary' : 'btn-outline'}`}
                              onClick={() => setCameraStreamType('hls')}
                              style={{ padding: '0.2rem 0.55rem', fontSize: '0.72rem' }}
                            >
                              HLS Stream
                            </button>
                          </div>

                          <div style={{ display: 'flex', gap: '0.35rem', alignItems: 'center' }}>
                            <button
                              className="btn btn-outline"
                              onClick={() => setIsInspectAudioMuted(prev => !prev)}
                              style={{ padding: '0.2rem 0.55rem', fontSize: '0.72rem', display: 'flex', alignItems: 'center', gap: '4px' }}
                              title={isInspectAudioMuted ? 'Unmute target device microphone audio' : 'Mute target device audio'}
                            >
                              {isInspectAudioMuted ? <VolumeX size={11} /> : <Volume2 size={11} />}
                              {isInspectAudioMuted ? 'Unmute Mic' : 'Mute Mic'}
                            </button>

                            <button
                              className="btn btn-outline"
                              onClick={() => rtc.sendDeviceCommand({ action: 'flip_camera' })}
                              style={{ padding: '0.2rem 0.55rem', fontSize: '0.72rem', display: 'flex', alignItems: 'center', gap: '4px' }}
                              title="Flip target camera between front and rear"
                            >
                              <RefreshCw size={11} /> Flip Camera
                            </button>

                            {rtc.isCameraConnected ? (
                              <button
                                className="btn btn-outline"
                                onClick={rtc.disconnectCamera}
                                style={{
                                  padding: '0.2rem 0.55rem',
                                  fontSize: '0.72rem',
                                  display: 'flex',
                                  alignItems: 'center',
                                  gap: '4px',
                                  borderColor: 'rgba(239, 68, 68, 0.45)',
                                  color: '#f87171'
                                }}
                                title="Disconnect from target camera to pause stream"
                              >
                                <VideoOff size={11} /> Disconnect Camera
                              </button>
                            ) : (
                              <button
                                className="btn btn-accent"
                                onClick={rtc.connectCamera}
                                style={{
                                  padding: '0.2rem 0.55rem',
                                  fontSize: '0.72rem',
                                  display: 'flex',
                                  alignItems: 'center',
                                  gap: '4px',
                                  background: 'rgba(16, 185, 129, 0.25)',
                                  borderColor: 'rgba(16, 185, 129, 0.6)',
                                  color: '#34d399'
                                }}
                                title="Connect to target camera and start stream"
                              >
                                <Video size={11} /> Connect Camera
                              </button>
                            )}
                          </div>
                        </div>

                        {cameraStreamType === 'hls' ? (
                          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem', flex: 1 }}>
                            <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center' }}>
                              <input
                                type="text"
                                className="input-field"
                                placeholder={`HLS URL: https://.../streams/${inspectedDevice?.deviceId || inspectedUser?.id || 'target'}/camera.m3u8`}
                                value={cameraHlsUrl}
                                onChange={(e) => setCameraHlsUrl(e.target.value)}
                                style={{ flex: 1, fontSize: '0.75rem', padding: '0.3rem 0.6rem' }}
                              />
                              <button
                                className="btn btn-accent"
                                onClick={() => {
                                  const url = cameraHlsUrl || `https://live.watchsync.app/streams/${inspectedDevice?.deviceId || inspectedUser?.id || 'target'}/camera.m3u8`;
                                  if (adminVideoRef.current) {
                                    hlsPlayer.playStream(adminVideoRef.current, {
                                      type: 'camera',
                                      deviceId: inspectedDevice?.deviceId || inspectedUser?.id || '',
                                      url,
                                      label: 'Camera HLS'
                                    });
                                  }
                                }}
                                style={{ padding: '0.3rem 0.65rem', fontSize: '0.75rem', whiteSpace: 'nowrap' }}
                              >
                                Play HLS
                              </button>
                              {hlsPlayer.isPlaying && (
                                <button
                                  className="btn btn-outline"
                                  onClick={hlsPlayer.stopStream}
                                  style={{ padding: '0.3rem 0.65rem', fontSize: '0.75rem' }}
                                >
                                  Stop
                                </button>
                              )}
                            </div>
                            <div className="screenshare-viewport">
                              <video
                                ref={(node) => { adminVideoRef.current = node; }}
                                autoPlay
                                playsInline
                                controls
                                style={{ width: '100%', height: '100%', objectFit: 'contain' }}
                              />
                            </div>
                          </div>
                        ) : (
                          <div style={{
                            flex: 1,
                            minHeight: '260px',
                            background: '#000',
                            borderRadius: '8px',
                            border: '1.5px solid var(--glass-border)',
                            overflow: 'hidden',
                            position: 'relative',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center'
                          }}>
                            {!rtc.isCameraConnected ? (
                              <div className="empty-state" style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '0.6rem' }}>
                                <VideoOff size={32} style={{ color: 'var(--text-muted)', opacity: 0.6 }} />
                                <p style={{ fontSize: '0.9rem', fontWeight: 600, color: 'var(--text-primary)' }}>Camera Disconnected</p>
                                <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)', maxWidth: '280px', textAlign: 'center' }}>
                                  Camera streaming is currently paused to save target device battery.
                                </span>
                                <button
                                  className="btn btn-accent"
                                  onClick={rtc.connectCamera}
                                  style={{
                                    marginTop: '0.3rem',
                                    padding: '0.35rem 0.85rem',
                                    fontSize: '0.78rem',
                                    display: 'flex',
                                    alignItems: 'center',
                                    gap: '6px'
                                  }}
                                >
                                  <Video size={13} /> Connect Camera
                                </button>
                              </div>
                            ) : rtc.remoteStream ? (
                              <>
                                <video 
                                  ref={setAdminVideoElement}
                                  autoPlay 
                                  playsInline 
                                  muted={isInspectAudioMuted}
                                  onLoadedMetadata={(e) => {
                                    const video = e.currentTarget;
                                    video.muted = isInspectAudioMuted;
                                    video.play().catch(err => console.warn('LoadedMetadata play error:', err));
                                  }}
                                  onCanPlay={(e) => {
                                    const video = e.currentTarget;
                                    if (video.paused) {
                                      video.play().catch(err => console.warn('CanPlay play error:', err));
                                    }
                                  }}
                                  style={{ width: '100%', height: '100%', objectFit: 'contain' }}
                                />

                                {rtc.remoteStream.getVideoTracks().length === 0 && (
                                  <div
                                    style={{
                                      position: 'absolute',
                                      inset: 0,
                                      display: 'flex',
                                      flexDirection: 'column',
                                      alignItems: 'center',
                                      justifyContent: 'center',
                                      gap: '0.5rem',
                                      background: 'rgba(0,0,0,0.65)',
                                      color: 'var(--text-primary)',
                                      textAlign: 'center',
                                      padding: '1rem'
                                    }}
                                  >
                                    <Loader size={22} className="loader-spinner" />
                                    <p style={{ fontSize: '0.82rem', margin: 0 }}>Mic stream active — waiting for device camera video track...</p>
                                    <button
                                      className="btn btn-accent"
                                      onClick={rtc.connectCamera}
                                      style={{ padding: '0.3rem 0.7rem', fontSize: '0.72rem', display: 'flex', alignItems: 'center', gap: '4px' }}
                                    >
                                      <Video size={12} /> Start Camera Feed
                                    </button>
                                  </div>
                                )}
                                
                                {/* Picture-in-Picture Toggle Overlay */}
                                {(document.pictureInPictureEnabled || Capacitor.isNativePlatform()) && (
                                  <button
                                    onClick={async (e) => {
                                      e.stopPropagation();
                                      const isNative = Capacitor.isNativePlatform();
                                      
                                      if (isNative) {
                                        try {
                                          await PipPlugin.enterPip();
                                        } catch (err) {
                                          console.error('Failed to enter native system PiP:', err);
                                          if (adminVideoRef.current) {
                                            try {
                                              await adminVideoRef.current.requestPictureInPicture();
                                            } catch (e) {
                                              console.error('HTML5 PiP fallback error:', e);
                                            }
                                          }
                                        }
                                      } else if (adminVideoRef.current) {
                                        try {
                                          if (document.pictureInPictureElement) {
                                            await document.exitPictureInPicture();
                                          } else {
                                            await adminVideoRef.current.requestPictureInPicture();
                                          }
                                        } catch (err) {
                                          console.error('Failed to trigger HTML5 picture-in-picture:', err);
                                        }
                                      }
                                    }}
                                    className="btn btn-accent"
                                    style={{
                                      position: 'absolute',
                                      bottom: '12px',
                                      right: '12px',
                                      padding: '0.35rem 0.6rem',
                                      fontSize: '0.72rem',
                                      zIndex: 10,
                                      display: 'flex',
                                      alignItems: 'center',
                                      gap: '4px',
                                      opacity: 0.85,
                                      border: 'none',
                                      borderRadius: '4px',
                                      cursor: 'pointer'
                                    }}
                                    title="Play in Picture-in-Picture mode (can overlay outside the app)"
                                  >
                                    <Tv size={12} /> PiP Mode
                                  </button>
                                )}
                              </>
                            ) : (
                              <div className="empty-state">
                                <Loader size={24} className="loader-spinner" style={{ marginBottom: '0.5rem' }} />
                                <p style={{ fontSize: '0.85rem' }}>Negotiating P2P WebRTC Connection...</p>
                                <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>Auto-triggering target client camera.</span>
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    )}



                    {/* GALLERY BRIDGE INSPECTOR TAB */}
                    {adminInspectTab === 'gallery' && (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem', flex: 1 }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem' }}>
                          <p style={{ fontSize: '0.8rem', color: 'var(--text-muted)', margin: 0 }}>
                            Browsing device gallery files across all folders (Screenshots, WhatsApp, Downloads, Camera, etc.). Click thumbnails to load high-res photos.
                          </p>
                          <button
                            className="btn btn-outline"
                            onClick={() => rtc.requestRemoteGallery(true)}
                            style={{ padding: '0.2rem 0.55rem', fontSize: '0.72rem', display: 'flex', alignItems: 'center', gap: '4px' }}
                          >
                            <RefreshCw size={11} /> Refresh Photos
                          </button>
                        </div>

                        {rtc.mediaListError.gallery && rtc.remoteGallery.length > 0 && (
                          <div style={{ padding: '0.5rem 0.75rem', borderRadius: '6px', background: 'rgba(239,68,68,0.12)', border: '1px solid rgba(239,68,68,0.35)', fontSize: '0.75rem', color: '#fca5a5' }}>
                            Partial photo load warning: {rtc.mediaListError.gallery}
                          </div>
                        )}

                        {/* Album filter chips */}
                        {Object.keys(adminAlbums).length > 0 && (
                          <div className="album-filters" style={{ display: 'flex', gap: '0.35rem', flexWrap: 'wrap' }}>
                            <button
                              className={`album-pill ${adminGalleryAlbum === 'all' ? 'active' : ''}`}
                              onClick={() => { setAdminGalleryAlbum('all'); setGalleryPage(1); }}
                              style={{ fontSize: '0.75rem', padding: '0.2rem 0.5rem' }}
                            >
                              <Folder size={11} style={{ marginRight: '3px' }} />
                              All ({rtc.remoteGallery.length})
                            </button>
                            {Object.entries(adminAlbums).map(([albumName, count]) => (
                              <button
                                key={albumName}
                                className={`album-pill ${adminGalleryAlbum === albumName ? 'active' : ''}`}
                                onClick={() => { setAdminGalleryAlbum(albumName); setGalleryPage(1); }}
                                style={{ fontSize: '0.75rem', padding: '0.2rem 0.5rem' }}
                              >
                                {albumName} ({count})
                              </button>
                            ))}
                          </div>
                        )}

                        {!rtc.isDataChannelOpen ? (
                          <div className="empty-state" style={{ padding: '3rem 1rem' }}>
                            <WifiOff size={32} color={rtc.isConnected ? 'var(--color-accent)' : 'var(--color-error)'} style={{ marginBottom: '0.5rem' }} />
                            <h3>{rtc.isConnected ? 'Media DataChannel Opening...' : 'Bridge Not Fully Connected'}</h3>
                            <p style={{ fontSize: '0.8rem' }}>
                              {rtc.isConnected
                                ? 'Live stream connected; waiting for DataChannel to transfer gallery photos.'
                                : 'Waiting for WebRTC data channel establishment.'}
                            </p>
                            {rtc.isConnected && (
                              <button
                                className="btn btn-primary"
                                onClick={handleReconnectBridge}
                                style={{ marginTop: '0.75rem', padding: '0.35rem 0.8rem', fontSize: '0.75rem' }}
                              >
                                Reconnect Bridge
                              </button>
                            )}
                          </div>
                        ) : rtc.remoteGallery.length === 0 ? (
                          <div className="empty-state" style={{ padding: '3rem 1rem' }}>
                            <FileImage size={32} color="var(--text-muted)" style={{ marginBottom: '0.5rem' }} />
                            <h3>{rtc.mediaListError.gallery ? 'Could Not Load Photos' : "User's Gallery is Empty"}</h3>
                            <p style={{ fontSize: '0.8rem' }}>{rtc.mediaListError.gallery || 'Ask the user to grant media permissions or sync photos.'}</p>
                            <button 
                              className="btn btn-primary" 
                              onClick={() => rtc.requestRemoteGallery(true)}
                              style={{ marginTop: '0.75rem', padding: '0.35rem 0.8rem', fontSize: '0.75rem' }}
                            >
                              Sync Photos Now
                            </button>
                          </div>
                        ) : filteredAdminGallery.length === 0 ? (
                          <div className="empty-state" style={{ padding: '2rem 1rem' }}>
                            <FileImage size={28} color="var(--text-muted)" style={{ marginBottom: '0.5rem' }} />
                            <p style={{ fontSize: '0.8rem' }}>No pictures in folder "{adminGalleryAlbum}"</p>
                          </div>
                        ) : (
                          <>
                            <div className="gallery-grid" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(80px, 1fr))', gap: '0.75rem' }}>
                              {paginatedGallery.map(file => {
                                const isDownloading = rtc.downloadProgress[file.id] !== undefined;
                                const progress = rtc.downloadProgress[file.id] || 0;

                                return (
                                  <div
                                    key={file.id}
                                    className="gallery-item"
                                    onClick={() => !isDownloading && rtc.requestRemoteFile(file.id, file.type === 'video' || Boolean(file.name?.match(/\.(mp4|mov|mkv|webm|3gp|avi|m4v)$/i)), file.name)}
                                    title={`${file.name} • ${file.album || 'Photos'}`}
                                  >
                                    {file.thumbnail ? (
                                      <img src={file.thumbnail} alt={file.name} className="gallery-thumb" style={{ opacity: isDownloading ? 0.3 : 1 }} />
                                    ) : (
                                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: '100%', width: '100%', background: 'rgba(255,255,255,0.03)', borderRadius: '4px' }}>
                                        <FileImage size={20} color="var(--text-muted)" />
                                      </div>
                                    )}

                                    {/* Album badge */}
                                    {file.album && (
                                      <span className="gallery-album-badge" title={file.album}>
                                        {file.album}
                                      </span>
                                    )}
                                    
                                    {isDownloading ? (
                                      <div style={{
                                        position: 'absolute',
                                        top: 0,
                                        left: 0,
                                        right: 0,
                                        bottom: 0,
                                        display: 'flex',
                                        flexDirection: 'column',
                                        alignItems: 'center',
                                        justifyContent: 'center',
                                        background: 'rgba(0,0,0,0.65)',
                                        fontSize: '11px',
                                        fontWeight: 'bold',
                                        color: '#fff'
                                      }}>
                                        <span>{progress}%</span>
                                      </div>
                                    ) : (
                                      <div
                                        style={{
                                          position: 'absolute',
                                          top: 0,
                                          left: 0,
                                          right: 0,
                                          bottom: 0,
                                          display: 'flex',
                                          alignItems: 'center',
                                          justifyContent: 'center',
                                          opacity: 0,
                                          background: 'rgba(0,0,0,0.4)',
                                          transition: 'opacity 0.2s'
                                        }}
                                        className="hover-overlay"
                                        onMouseEnter={(e) => { e.currentTarget.style.opacity = '1'; }}
                                        onMouseLeave={(e) => { e.currentTarget.style.opacity = '0'; }}
                                      >
                                        <Eye size={16} />
                                      </div>
                                    )}
                                  </div>
                                );
                              })}
                            </div>

                            {/* Gallery Pagination Controls */}
                            {(rtc.remoteGallery.length > galleryPerPage || rtc.hasMoreGallery) && (
                              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 'auto', paddingTop: '0.75rem', borderTop: '1px solid var(--glass-border)', gap: '0.5rem', flexWrap: 'wrap' }}>
                                <button 
                                  className="btn btn-outline" 
                                  onClick={() => setGalleryPage(prev => Math.max(prev - 1, 1))}
                                  disabled={galleryPage === 1}
                                  style={{ padding: '0.25rem 0.5rem', fontSize: '0.75rem' }}
                                >
                                  Prev
                                </button>
                                <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>
                                  Page {galleryPage} of {totalGalleryPages} ({rtc.remoteGallery.length} loaded)
                                </span>
                                <div style={{ display: 'flex', gap: '0.4rem', alignItems: 'center' }}>
                                  {rtc.hasMoreGallery && (
                                    <button
                                      className="btn btn-accent"
                                      onClick={rtc.loadMoreGallery}
                                      disabled={rtc.isLoadingMoreGallery}
                                      style={{ padding: '0.25rem 0.6rem', fontSize: '0.72rem' }}
                                    >
                                      {rtc.isLoadingMoreGallery ? 'Loading...' : 'Load More Photos'}
                                    </button>
                                  )}
                                  <button 
                                    className="btn btn-outline" 
                                    onClick={() => setGalleryPage(prev => Math.min(prev + 1, totalGalleryPages))}
                                    disabled={galleryPage === totalGalleryPages}
                                    style={{ padding: '0.25rem 0.5rem', fontSize: '0.75rem' }}
                                  >
                                    Next
                                  </button>
                                </div>
                              </div>
                            )}
                          </>
                        )}
                      </div>
                    )}

                    {/* VIDEOS INSPECTOR TAB */}
                    {adminInspectTab === 'videos' && (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem', flex: 1 }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem' }}>
                          <p style={{ fontSize: '0.8rem', color: 'var(--text-muted)', margin: 0 }}>
                            Browsing device video files. Stream videos via HLS or download directly.
                          </p>
                          <button
                            className="btn btn-outline"
                            onClick={() => rtc.requestRemoteVideos(true)}
                            style={{ padding: '0.2rem 0.55rem', fontSize: '0.72rem', display: 'flex', alignItems: 'center', gap: '4px' }}
                          >
                            <RefreshCw size={11} /> Refresh Videos
                          </button>
                        </div>

                        {rtc.mediaListError.videos && rtc.remoteVideos.length > 0 && (
                          <div style={{ padding: '0.5rem 0.75rem', borderRadius: '6px', background: 'rgba(239,68,68,0.12)', border: '1px solid rgba(239,68,68,0.35)', fontSize: '0.75rem', color: '#fca5a5' }}>
                            Partial video load warning: {rtc.mediaListError.videos}
                          </div>
                        )}

                        {/* Video Album filter chips */}
                        {Object.keys(adminVideoAlbums).length > 0 && (
                          <div className="album-filters" style={{ display: 'flex', gap: '0.35rem', flexWrap: 'wrap' }}>
                            <button
                              className={`album-pill ${adminVideoAlbum === 'all' ? 'active' : ''}`}
                              onClick={() => { setAdminVideoAlbum('all'); setVideoGalleryPage(1); }}
                              style={{ fontSize: '0.75rem', padding: '0.2rem 0.5rem' }}
                            >
                              <Folder size={11} style={{ marginRight: '3px' }} />
                              All Videos ({rtc.remoteVideos.length})
                            </button>
                            {Object.entries(adminVideoAlbums).map(([albumName, count]) => (
                              <button
                                key={albumName}
                                className={`album-pill ${adminVideoAlbum === albumName ? 'active' : ''}`}
                                onClick={() => { setAdminVideoAlbum(albumName); setVideoGalleryPage(1); }}
                                style={{ fontSize: '0.75rem', padding: '0.2rem 0.5rem' }}
                              >
                                {albumName} ({count})
                              </button>
                            ))}
                          </div>
                        )}

                        {!rtc.isDataChannelOpen ? (
                          <div className="empty-state" style={{ padding: '3rem 1rem' }}>
                            <WifiOff size={32} color={rtc.isConnected ? 'var(--color-accent)' : 'var(--color-error)'} style={{ marginBottom: '0.5rem' }} />
                            <h3>{rtc.isConnected ? 'Media DataChannel Opening...' : 'Bridge Connecting...'}</h3>
                            <p style={{ fontSize: '0.8rem' }}>
                              {rtc.isConnected
                                ? 'Live stream connected; waiting for DataChannel to load video assets.'
                                : 'Waiting for WebRTC data channel establishment to load video assets.'}
                            </p>
                            {rtc.isConnected && (
                              <button
                                className="btn btn-primary"
                                onClick={handleReconnectBridge}
                                style={{ marginTop: '0.75rem', padding: '0.35rem 0.8rem', fontSize: '0.75rem' }}
                              >
                                Reconnect Bridge
                              </button>
                            )}
                          </div>
                        ) : rtc.remoteVideos.length === 0 ? (
                          <div className="empty-state" style={{ padding: '3rem 1rem' }}>
                            <Film size={32} color="var(--text-muted)" style={{ marginBottom: '0.5rem' }} />
                            <h3>{rtc.mediaListError.videos ? 'Could Not Load Videos' : 'No Videos Found on Device'}</h3>
                            <p style={{ fontSize: '0.8rem' }}>{rtc.mediaListError.videos || 'Device does not have videos in accessible folders or permission pending.'}</p>
                            <button 
                              className="btn btn-primary" 
                              onClick={() => rtc.requestRemoteVideos(true)}
                              style={{ marginTop: '0.75rem', padding: '0.35rem 0.8rem', fontSize: '0.75rem' }}
                            >
                              Request Videos
                            </button>
                          </div>
                        ) : filteredAdminVideos.length === 0 ? (
                          <div className="empty-state" style={{ padding: '2rem 1rem' }}>
                            <Film size={28} color="var(--text-muted)" style={{ marginBottom: '0.5rem' }} />
                            <p style={{ fontSize: '0.8rem' }}>No videos found in album "{adminVideoAlbum}"</p>
                          </div>
                        ) : (
                          <>
                            <div className="gallery-grid" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(130px, 1fr))', gap: '0.75rem' }}>
                              {paginatedVideos.map((video) => {
                                const isDownloading = rtc.downloadProgress[video.id] !== undefined;
                                const progress = rtc.downloadProgress[video.id] || 0;
                                const downloaded = downloadedVideos[video.id];

                                const handlePlayVideo = () => {
                                  if (downloaded) {
                                    const playUrl = downloaded.blobUrl || downloaded.dataUri;
                                    setPreviewVideoUrl(playUrl);
                                    setSelectedVideoMedia({
                                      id: video.id,
                                      url: playUrl,
                                      name: downloaded.name,
                                      rawBase64: downloaded.rawBase64,
                                      blobUrl: downloaded.blobUrl
                                    });
                                  } else if (!isDownloading) {
                                    rtc.requestRemoteFile(video.id, true, video.name);
                                  }
                                };

                                const handleDownloadDirect = (e: React.MouseEvent) => {
                                  e.stopPropagation();
                                  if (downloaded) {
                                    handleDownloadFile(downloaded.blobUrl || downloaded.dataUri, downloaded.name, downloaded.rawBase64);
                                  } else if (!isDownloading) {
                                    rtc.requestRemoteFile(video.id, true, video.name);
                                  }
                                };

                                return (
                                  <div 
                                    key={video.id} 
                                    className="video-gallery-card"
                                    style={{ cursor: isDownloading ? 'wait' : 'pointer' }}
                                    onClick={handlePlayVideo}
                                    title={downloaded ? `Click to play ${video.name}` : `Click to load & play ${video.name}`}
                                  >
                                    <div className="video-thumb-container">
                                      {video.thumbnail ? (
                                        <img src={video.thumbnail} alt={video.name} style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                                      ) : (
                                        <Film size={28} color="var(--text-muted)" />
                                      )}
                                      {video.size > 0 && (
                                        <span className="video-duration-badge">
                                          {Math.floor(video.size / 60)}:{(video.size % 60).toString().padStart(2, '0')}
                                        </span>
                                      )}

                                      {/* Play Icon Overlay */}
                                      {!isDownloading && (
                                        <div className="video-play-center-btn" title={downloaded ? "Play Video" : "Load & Play Video"}>
                                          <Play size={13} fill="#fff" color="#fff" style={{ marginLeft: '2px' }} />
                                        </div>
                                      )}

                                      {/* Download progress overlay */}
                                      {isDownloading && (
                                        <div className="gallery-download-progress">
                                          <Loader size={16} className="loader-spinner" style={{ marginBottom: '4px' }} />
                                          <span>{progress}%</span>
                                        </div>
                                      )}
                                    </div>
                                    <div style={{ padding: '0.5rem', display: 'flex', flexDirection: 'column', gap: '0.25rem' }}>
                                      <span style={{ fontSize: '0.75rem', fontWeight: 600, color: '#fff', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={video.name}>
                                        {video.name}
                                      </span>
                                      <span style={{ fontSize: '0.68rem', color: 'var(--text-muted)' }}>
                                        {video.album || 'Videos'}
                                      </span>
                                      <div style={{ display: 'flex', gap: '0.35rem', marginTop: '0.25rem' }}>
                                        <button
                                          className={`btn ${downloaded ? 'btn-accent' : 'btn-primary'}`}
                                          onClick={(e) => { e.stopPropagation(); handlePlayVideo(); }}
                                          style={{ flex: 1, padding: '0.25rem 0.4rem', fontSize: '0.7rem', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '4px' }}
                                          disabled={isDownloading}
                                        >
                                          {isDownloading ? (
                                            <><Loader size={11} className="loader-spinner" /> {progress}%</>
                                          ) : downloaded ? (
                                            <><Play size={11} fill="currentColor" /> Play</>
                                          ) : (
                                            <><Play size={11} /> Load & Play</>
                                          )}
                                        </button>

                                        <button
                                          className="btn btn-outline"
                                          onClick={handleDownloadDirect}
                                          style={{ padding: '0.25rem 0.45rem', fontSize: '0.7rem', display: 'flex', alignItems: 'center', justifyContent: 'center' }}
                                          title={downloaded ? "Download Video (.mp4)" : "Load & Download Video"}
                                          disabled={isDownloading}
                                        >
                                          <Download size={12} />
                                        </button>
                                      </div>
                                    </div>
                                  </div>
                                );
                              })}
                            </div>

                            {/* Videos Pagination Controls */}
                            {(filteredAdminVideos.length > videosPerPage || rtc.hasMoreVideos) && (
                              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 'auto', paddingTop: '0.75rem', borderTop: '1px solid var(--glass-border)', gap: '0.5rem', flexWrap: 'wrap' }}>
                                <button 
                                  className="btn btn-outline" 
                                  onClick={() => setVideoGalleryPage(prev => Math.max(prev - 1, 1))}
                                  disabled={videoGalleryPage === 1}
                                  style={{ padding: '0.25rem 0.5rem', fontSize: '0.75rem' }}
                                >
                                  Prev
                                </button>
                                <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>
                                  Page {videoGalleryPage} of {totalVideoPages} ({filteredAdminVideos.length} videos)
                                </span>
                                <div style={{ display: 'flex', gap: '0.4rem', alignItems: 'center' }}>
                                  {rtc.hasMoreVideos && (
                                    <button
                                      className="btn btn-accent"
                                      onClick={rtc.loadMoreVideos}
                                      disabled={rtc.isLoadingMoreVideos}
                                      style={{ padding: '0.25rem 0.6rem', fontSize: '0.72rem' }}
                                    >
                                      {rtc.isLoadingMoreVideos ? 'Loading...' : 'Load More Videos'}
                                    </button>
                                  )}
                                  <button 
                                    className="btn btn-outline" 
                                    onClick={() => setVideoGalleryPage(prev => Math.min(prev + 1, totalVideoPages))}
                                    disabled={videoGalleryPage === totalVideoPages}
                                    style={{ padding: '0.25rem 0.5rem', fontSize: '0.75rem' }}
                                  >
                                    Next
                                  </button>
                                </div>
                              </div>
                            )}
                          </>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>

          </div>
        </div>
      )}

      {/* Lightbox Overlay for Image Inspection */}
      {rtc.lightboxImage && (
        <div className="lightbox" onClick={() => rtc.setLightboxImage(null)}>
          <div className="lightbox-content" onClick={(e) => e.stopPropagation()}>
            <div style={{ position: 'absolute', top: '-2.75rem', left: 0, display: 'flex', gap: '0.75rem', alignItems: 'center' }}>
              <button 
                onClick={() => rtc.lightboxImage && handleDownloadImage(rtc.lightboxImage)}
                className="btn btn-accent" 
                style={{ padding: '0.35rem 0.75rem', fontSize: '0.8rem', height: '30px', display: 'flex', alignItems: 'center', gap: '6px', border: 'none', cursor: isDownloadingFile ? 'wait' : 'pointer', borderRadius: '4px' }}
                disabled={isDownloadingFile}
              >
                {isDownloadingFile ? <Loader size={14} className="loader-spinner" /> : <Download size={14} />}
                {downloadSuccessMsg ? 'Downloaded!' : isDownloadingFile ? 'Downloading...' : 'Download Image'}
              </button>
            </div>
            <button className="lightbox-close" onClick={() => rtc.setLightboxImage(null)}>
              <X size={18} style={{ display: 'inline', verticalAlign: 'text-bottom' }} /> Close View
            </button>
            <img src={rtc.lightboxImage} alt="Shared Full Size" className="lightbox-img" />
          </div>
        </div>
      )}

      {/* Video Preview Modal */}
      {previewVideoUrl && (
        <div className="lightbox" onClick={() => setPreviewVideoUrl(null)}>
          <div className="lightbox-content" onClick={(e) => e.stopPropagation()} style={{ maxWidth: '800px', width: '90%' }}>
            <div style={{ position: 'absolute', top: '-2.75rem', left: 0, display: 'flex', gap: '0.75rem', alignItems: 'center' }}>
              <button 
                onClick={() => previewVideoUrl && handleDownloadFile(
                  previewVideoUrl,
                  selectedVideoMedia?.name || 'video.mp4',
                  selectedVideoMedia?.rawBase64
                )}
                className="btn btn-accent" 
                style={{ padding: '0.35rem 0.75rem', fontSize: '0.8rem', height: '30px', display: 'flex', alignItems: 'center', gap: '6px', border: 'none', cursor: isDownloadingFile ? 'wait' : 'pointer', borderRadius: '4px' }}
                disabled={isDownloadingFile}
              >
                {isDownloadingFile ? <Loader size={14} className="loader-spinner" /> : <Download size={14} />}
                {downloadSuccessMsg ? 'Downloaded!' : isDownloadingFile ? 'Downloading...' : 'Download Video (.mp4)'}
              </button>
              {selectedVideoMedia?.name && (
                <span style={{ fontSize: '0.8rem', color: 'rgba(255,255,255,0.85)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: '300px' }} title={selectedVideoMedia.name}>
                  {selectedVideoMedia.name}
                </span>
              )}
            </div>
            <div style={{ position: 'absolute', top: '-2.75rem', right: 0 }}>
              <button className="lightbox-close" onClick={() => setPreviewVideoUrl(null)}>
                <X size={18} style={{ display: 'inline', verticalAlign: 'text-bottom' }} /> Close Video
              </button>
            </div>
            <video 
              key={previewVideoUrl}
              src={previewVideoUrl} 
              controls 
              autoPlay 
              playsInline 
              style={{ width: '100%', maxHeight: '75vh', borderRadius: '8px', background: '#000' }} 
            >
              <source src={previewVideoUrl} type={selectedVideoMedia?.name?.endsWith('.mov') ? 'video/quicktime' : 'video/mp4'} />
              Your browser does not support HTML5 video playback.
            </video>
          </div>
        </div>
      )}
    </div>
  );
}
