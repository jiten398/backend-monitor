/**
 * useDeviceMonitor.ts
 * 
 * Dashboard hook that subscribes to the global `device-presence` Supabase channel
 * and provides a deduplicated list of connected devices.
 * 
 * Key behavior:
 * - One record per physical device (keyed by deviceId)
 * - Devices appear when the main WatchSync app opens
 * - Devices disappear when internet is lost
 * - Shows device name, platform, display name, current room, online status
 */

import { useEffect, useRef, useState } from 'react';
import { supabase } from '../lib/supabase';

const PRESENCE_CHANNEL = 'device-presence';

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
  const [devices, setDevices] = useState<ConnectedDevice[]>([]);
  const [isMonitoring, setIsMonitoring] = useState(false);
  const channelRef = useRef<any>(null);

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
        const deviceMap = new Map<string, ConnectedDevice>();

        // Iterate all presence entries and deduplicate by deviceId
        Object.entries(state).forEach(([key, entries]: [string, any]) => {
          if (key === 'dashboard_monitor') return; // Skip our own presence

          const arr = Array.isArray(entries) ? entries : [entries];
          arr.forEach((entry: any) => {
            const deviceId = entry.deviceId || key;
            
            // If we already have this device, keep the latest entry
            const existing = deviceMap.get(deviceId);
            if (!existing || (entry.lastSeen && entry.lastSeen > existing.lastSeen)) {
              deviceMap.set(deviceId, {
                deviceId,
                displayName: entry.displayName || 'Unknown',
                platform: entry.platform || 'unknown',
                deviceModel: entry.deviceModel || 'Unknown Device',
                isOnline: true,
                lastSeen: entry.lastSeen || Date.now(),
                currentRoomCode: entry.currentRoomCode || null,
              });
            }
          });
        });

        const deviceList = Array.from(deviceMap.values()).sort(
          (a, b) => b.lastSeen - a.lastSeen
        );

        console.log(`[DeviceMonitor] Presence sync: ${deviceList.length} devices online`);
        setDevices(deviceList);
      })
      .on('presence', { event: 'join' }, ({ key, newPresences }: any) => {
        if (key === 'dashboard_monitor') return;
        console.log('[DeviceMonitor] Device joined:', key, newPresences);
      })
      .on('presence', { event: 'leave' }, ({ key, leftPresences }: any) => {
        if (key === 'dashboard_monitor') return;
        console.log('[DeviceMonitor] Device left:', key, leftPresences);
      })
      .subscribe((status: string) => {
        if (status === 'SUBSCRIBED') {
          console.log('[DeviceMonitor] Monitoring active');
          setIsMonitoring(true);
          
          // Track our own presence as dashboard_monitor so we don't appear as a device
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
