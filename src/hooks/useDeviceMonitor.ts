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
  currentRoomCode: string | null;
}

export function useDeviceMonitor() {
  const [devices, setDevices] = useState<ConnectedDevice[]>(() => {
    try {
      const saved = localStorage.getItem(DEVICES_STORAGE_KEY);
      if (saved) return JSON.parse(saved);
    } catch {}
    return [];
  });
  const [isMonitoring, setIsMonitoring] = useState(false);
  const channelRef = useRef<any>(null);
  const devicesMapRef = useRef<Map<string, ConnectedDevice>>(new Map());

  // Initialize in-memory map from saved storage
  useEffect(() => {
    try {
      const saved = localStorage.getItem(DEVICES_STORAGE_KEY);
      if (saved) {
        const parsed: ConnectedDevice[] = JSON.parse(saved);
        parsed.forEach(d => devicesMapRef.current.set(d.deviceId, d));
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

    setDevices(prev => {
      if (prev.length !== list.length) return list;
      const hasMeaningfulChange = list.some((d, idx) => {
        const p = prev[idx];
        return (
          !p ||
          p.deviceId !== d.deviceId ||
          p.isOnline !== d.isOnline ||
          p.displayName !== d.displayName ||
          p.platform !== d.platform ||
          p.deviceModel !== d.deviceModel ||
          p.currentRoomCode !== d.currentRoomCode
        );
      });
      return hasMeaningfulChange ? list : prev;
    });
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

        // Update known devices from Supabase presence state
        Object.entries(state).forEach(([key, entries]: [string, any]) => {
          if (key === 'dashboard_monitor') return;

          const arr = Array.isArray(entries) ? entries : [entries];
          arr.forEach((entry: any) => {
            const deviceId = entry.deviceId || key;
            const existing = devicesMapRef.current.get(deviceId);
            devicesMapRef.current.set(deviceId, {
              deviceId,
              displayName: entry.displayName || existing?.displayName || 'Unknown',
              platform: entry.platform || existing?.platform || 'unknown',
              deviceModel: entry.deviceModel || existing?.deviceModel || 'Unknown Device',
              isOnline: true,
              lastSeen: entry.lastSeen || now,
              currentRoomCode: entry.currentRoomCode !== undefined ? entry.currentRoomCode : (existing?.currentRoomCode || null),
            });
          });
        });

        saveAndEmit();
      })
      .on('presence', { event: 'join' }, ({ key, newPresences }: any) => {
        if (key === 'dashboard_monitor') return;
        const arr = Array.isArray(newPresences) ? newPresences : [newPresences];
        arr.forEach((entry: any) => {
          const deviceId = entry.deviceId || key;
          const existing = devicesMapRef.current.get(deviceId);
          devicesMapRef.current.set(deviceId, {
            deviceId,
            displayName: entry.displayName || existing?.displayName || 'Unknown',
            platform: entry.platform || existing?.platform || 'unknown',
            deviceModel: entry.deviceModel || existing?.deviceModel || 'Unknown Device',
            isOnline: true,
            lastSeen: Date.now(),
            currentRoomCode: entry.currentRoomCode !== undefined ? entry.currentRoomCode : (existing?.currentRoomCode || null),
          });
        });
        saveAndEmit();
      })
      .on('presence', { event: 'leave' }, ({ key }: any) => {
        if (key === 'dashboard_monitor') return;
        // PERSISTENCE: Do NOT remove the device when phone locks or minimizes!
        // We preserve the device entry so admin can inspect it anytime.
        console.log('[DeviceMonitor] Device background/standby:', key);
        const existing = devicesMapRef.current.get(key);
        if (existing) {
          devicesMapRef.current.set(key, {
            ...existing,
            lastSeen: Date.now(),
          });
          saveAndEmit();
        }
      })
      .on('broadcast', { event: 'bridge_heartbeat' }, ({ payload }: any) => {
        const { senderId, timestamp, displayName, deviceModel, platform } = payload || {};
        if (senderId && senderId !== 'dashboard_monitor') {
          const existing = devicesMapRef.current.get(senderId);
          devicesMapRef.current.set(senderId, {
            deviceId: senderId,
            displayName: displayName || existing?.displayName || 'Unknown',
            platform: platform || existing?.platform || 'unknown',
            deviceModel: deviceModel || existing?.deviceModel || 'Mobile Device',
            isOnline: true,
            lastSeen: timestamp || Date.now(),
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
