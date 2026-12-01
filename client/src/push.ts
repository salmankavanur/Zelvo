// Registers this device for "incoming call" pushes so the server can wake the app.
import { api, type Provisioning } from './api';
import { isElectron, isNative, nativePlatform } from './platform';

function b64ToUint8(base64: string) {
  const pad = '='.repeat((4 - (base64.length % 4)) % 4);
  const raw = atob((base64 + pad).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}

export function pushSupported(prov?: Provisioning) {
  if (isNative) return true;
  if (isElectron) return false; // desktop app stays connected while running
  return 'serviceWorker' in navigator && 'PushManager' in window && !!prov?.push.vapidPublicKey;
}

export async function enablePush(prov: Provisioning): Promise<string> {
  if (isNative) {
    const { PushNotifications } = await import('@capacitor/push-notifications');
    const perm = await PushNotifications.requestPermissions();
    if (perm.receive !== 'granted') throw new Error('Notification permission denied');
    if (nativePlatform === 'android') {
      await PushNotifications.createChannel({
        id: 'calls', name: 'Incoming calls', importance: 5, visibility: 1, vibration: true,
      });
    }
    const token = await new Promise<string>((resolve, reject) => {
      void PushNotifications.addListener('registration', (t) => resolve(t.value));
      void PushNotifications.addListener('registrationError', (e) => reject(new Error(e.error)));
      void PushNotifications.register();
    });
    await api('/me/push-tokens', { body: { platform: nativePlatform === 'ios' ? 'apns' : 'fcm', token } });
    return 'Push notifications enabled';
  }

  if (!pushSupported(prov)) throw new Error('Push is not available on this device');
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') throw new Error('Notification permission denied');
  const reg = await navigator.serviceWorker.ready;
  const sub =
    (await reg.pushManager.getSubscription()) ??
    (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToUint8(prov.push.vapidPublicKey!) }));
  await api('/me/push-tokens', { body: { platform: 'webpush', token: JSON.stringify(sub) } });
  return 'Notifications enabled for this browser';
}
