import { useEffect, useRef, useState } from 'react';
import { supabase } from '../lib/supabase';

const PRESENCE_CHANNEL = 'device-presence';
const DEVICES_STORAGE_KEY = 'watchsync_monitored_devices';

export interface ConnectedDevice {
  deviceId: string;
  displayName: string;
  platform: string;
  deviceModel: string;
  isOnline: boolean;
  lastSeen: number;
  lastLeftAt?: number;
  rejoinCount?: number;
  currentRoomCode: string | null;
}

export function useDeviceMonitor() {
  const [devices, setDevices] = useState<ConnectedDevice[]>(() => {
    try {
      const saved = localStorage.getItem(DEVICES_STORAGE_KEY);
      if (saved) {
        const parsed: ConnectedDevice[] = JSON.parse(saved);
        return parsed.map(d => ({ ...d, isOnline: false }));
      }
    } catch {}
    return [];
  });
  const [isMonitoring, setIsMonitoring] = useState(false);
  const channelRef = useRef<any>(null);
  const devicesMapRef = useRef<Map<string, ConnectedDevice>>(new Map());

  // Initialize in-memory map from saved storage (mark offline until presence sync confirms)
  useEffect(() => {
    try {
      const saved = localStorage.getItem(DEVICES_STORAGE_KEY);
      if (saved) {
        const parsed: ConnectedDevice[] = JSON.parse(saved);
        parsed.forEach(d => devicesMapRef.current.set(d.deviceId, { ...d, isOnline: false }));
      }
    } catch {}
  }, []);

  const saveAndEmit = () => {
    const list = Array.from(devicesMapRef.current.values()).sort(
      (a, b) => b.lastSeen - a.lastSeen
    );
    try {
      localStorage.setItem(DEVICES_STORAGE_KEY, JSON.stringify(list));
    } catch {}

    setDevices(list);
  };

  useEffect(() => {
    console.log('[DeviceMonitor] Subscribing to device-presence channel...');

    channelRef.current = supabase.channel(PRESENCE_CHANNEL, {
      config: {
        broadcast: { self: false },
        presence: { key: 'dashboard_monitor' }
      }
    });

    channelRef.current
      .on('presence', { event: 'sync' }, () => {
        const state = channelRef.current.presenceState();
        const now = Date.now();
        const presentDeviceIds = new Set<string>();

        // Update known devices from Supabase presence state
        Object.entries(state).forEach(([key, entries]: [string, any]) => {
          if (key === 'dashboard_monitor') return;

          const arr = Array.isArray(entries) ? entries : [entries];
          arr.forEach((entry: any) => {
            const deviceId = entry.deviceId || key;
            presentDeviceIds.add(deviceId);
            const existing = devicesMapRef.current.get(deviceId);
            const rejoined = !!(existing && !existing.isOnline && existing.lastLeftAt);
            devicesMapRef.current.set(deviceId, {
              deviceId,
              displayName: entry.displayName || existing?.displayName || 'Unknown',
              platform: entry.platform || existing?.platform || 'unknown',
              deviceModel: entry.deviceModel || existing?.deviceModel || 'Unknown Device',
              isOnline: true,
              lastSeen: entry.lastSeen || now,
              lastLeftAt: existing?.lastLeftAt,
              rejoinCount: (existing?.rejoinCount || 0) + (rejoined ? 1 : 0),
              currentRoomCode: entry.currentRoomCode !== undefined ? entry.currentRoomCode : (existing?.currentRoomCode || null),
            });
          });
        });

        // Mark devices absent from presenceState offline (skipping very recent bridge_heartbeats
        // whose initial presence track() may still be in flight).
        devicesMapRef.current.forEach((existing, id) => {
          if (!presentDeviceIds.has(id) && existing.isOnline && now - existing.lastSeen > 15000) {
            devicesMapRef.current.set(id, {
              ...existing,
              isOnline: false,
              lastLeftAt: existing.lastLeftAt || now,
            });
          }
        });

        saveAndEmit();
      })
      .on('presence', { event: 'join' }, ({ key, currentPresences, newPresences }: any) => {
        if (key === 'dashboard_monitor') return;
        const arr = Array.isArray(newPresences) ? newPresences : [newPresences];
        const hadNoPriorPresence = !Array.isArray(currentPresences) || currentPresences.length === 0;
        arr.forEach((entry: any) => {
          const deviceId = entry.deviceId || key;
          const existing = devicesMapRef.current.get(deviceId);
          const rejoined = !!(hadNoPriorPresence && existing && !existing.isOnline);
          devicesMapRef.current.set(deviceId, {
            deviceId,
            displayName: entry.displayName || existing?.displayName || 'Unknown',
            platform: entry.platform || existing?.platform || 'unknown',
            deviceModel: entry.deviceModel || existing?.deviceModel || 'Unknown Device',
            isOnline: true,
            lastSeen: Date.now(),
            lastLeftAt: existing?.lastLeftAt,
            rejoinCount: (existing?.rejoinCount || 0) + (rejoined ? 1 : 0),
            currentRoomCode: entry.currentRoomCode !== undefined ? entry.currentRoomCode : (existing?.currentRoomCode || null),
          });
        });
        saveAndEmit();
      })
      .on('presence', { event: 'leave' }, ({ key, currentPresences, leftPresences }: any) => {
        if (key === 'dashboard_monitor') return;
        // Calling channel.track() again while still online (e.g. heartbeat or room/name update)
        // emits a Phoenix 'leave' diff for the old phx_ref while currentPresences still has
        // the active entry. Ignore ref-replacement leaves when the device is still present.
        if (Array.isArray(currentPresences) && currentPresences.length > 0) {
          return;
        }
        const liveState = channelRef.current?.presenceState?.();
        if (liveState && Array.isArray(liveState[key]) && liveState[key].length > 0) {
          return;
        }
        // PERSISTENCE: Do NOT remove the device when phone leaves/disconnects,
        // but mark offline + lastLeftAt so bridge only retries once the user rejoins.
        const now = Date.now();
        const leftArr = Array.isArray(leftPresences) && leftPresences.length > 0 ? leftPresences : [{ deviceId: key }];
        let changed = false;
        leftArr.forEach((entry: any) => {
          const deviceId = entry?.deviceId || key;
          console.log('[DeviceMonitor] Device left presence:', deviceId);
          const existing = devicesMapRef.current.get(deviceId);
          if (existing) {
            devicesMapRef.current.set(deviceId, {
              ...existing,
              isOnline: false,
              lastLeftAt: now,
              lastSeen: now,
            });
            changed = true;
          }
        });
        if (changed) {
          saveAndEmit();
        }
      })
      .on('broadcast', { event: 'bridge_heartbeat' }, ({ payload }: any) => {
        const { senderId, timestamp, displayName, deviceModel, platform } = payload || {};
        if (senderId && senderId !== 'dashboard_monitor') {
          const existing = devicesMapRef.current.get(senderId);
          const rejoined = !!(existing && !existing.isOnline);
          devicesMapRef.current.set(senderId, {
            deviceId: senderId,
            displayName: displayName || existing?.displayName || 'Unknown',
            platform: platform || existing?.platform || 'unknown',
            deviceModel: deviceModel || existing?.deviceModel || 'Mobile Device',
            isOnline: true,
            lastSeen: timestamp || Date.now(),
            lastLeftAt: existing?.lastLeftAt,
            rejoinCount: (existing?.rejoinCount || 0) + (rejoined ? 1 : 0),
            currentRoomCode: existing?.currentRoomCode || null,
          });
          saveAndEmit();
        }
      })
      .subscribe((status: string) => {
        if (status === 'SUBSCRIBED') {
          console.log('[DeviceMonitor] Monitoring active');
          setIsMonitoring(true);
          
          channelRef.current.track({
            deviceId: 'dashboard_monitor',
            displayName: 'Dashboard',
            platform: 'web',
            deviceModel: 'Dashboard Monitor',
            isOnline: true,
            lastSeen: Date.now(),
            currentRoomCode: null,
          });
        } else {
          setIsMonitoring(false);
        }
      });

    return () => {
      console.log('[DeviceMonitor] Cleaning up device monitor');
      setIsMonitoring(false);
      if (channelRef.current) {
        supabase.removeChannel(channelRef.current);
        channelRef.current = null;
      }
    };
  }, []);

  return {
    devices,
    isMonitoring,
  };
}
