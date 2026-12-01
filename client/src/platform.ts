import { Capacitor } from '@capacitor/core';

export const isNative = Capacitor.isNativePlatform();
export const nativePlatform = Capacitor.getPlatform(); // 'android' | 'ios' | 'web'
export const isElectron = location.protocol === 'file:' || navigator.userAgent.includes('Electron');
/** Served by the Zelvo server itself (so the API is same-origin). */
export const isWebHosted = !isNative && !isElectron && location.protocol.startsWith('http') && !import.meta.env.DEV;
