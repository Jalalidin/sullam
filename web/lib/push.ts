// Notifications on the owner's phone (server/push). They can only be asked for from a tap, and on an
// iPhone only from Sullam added to the Home Screen, not from a Safari tab.
import { api } from './api.ts';
import { inApp } from './phone.ts';

export type PushState = 'unsupported' | 'install-first' | 'denied' | 'off' | 'on';

const supported = () => typeof window !== 'undefined' && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
const isIOS = () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const registration = () => navigator.serviceWorker.getRegistration('/').then((r) => r || navigator.serviceWorker.register('/sw.js'));

export async function pushState(): Promise<PushState> {
  if (!supported()) return isIOS() && !inApp() ? 'install-first' : 'unsupported';
  if (isIOS() && !inApp()) return 'install-first';
  if (Notification.permission === 'denied') return 'denied';
  const reg = await navigator.serviceWorker.getRegistration('/');
  const sub = await reg?.pushManager.getSubscription();
  if (!sub) return 'off';
  const s = await api<{ subscribed: boolean }>('push').catch(() => ({ subscribed: false }));
  return s.subscribed ? 'on' : 'off';
}

async function subscribe(): Promise<void> {
  const { publicKey } = await api<{ publicKey: string }>('push');
  const reg = await registration();
  await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  sub ??= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: publicKey });
  await api('push/subscribe', { body: sub.toJSON() });
}

/** Call from a tap: asks the phone for permission, then tells the Mac where to send. */
export async function turnOn(): Promise<PushState> {
  if (!supported()) return pushState();
  const p = await Notification.requestPermission();
  if (p !== 'granted') return p === 'denied' ? 'denied' : 'off';
  await subscribe();
  return 'on';
}

export async function turnOff(): Promise<PushState> {
  const reg = await navigator.serviceWorker.getRegistration('/');
  const sub = await reg?.pushManager.getSubscription();
  await api('push/unsubscribe', { body: sub ? { endpoint: sub.endpoint } : {} }).catch(() => {});
  await sub?.unsubscribe().catch(() => false);
  return 'off';
}

/** On opening the app: a phone that allowed notifications makes sure the Mac still has its subscription. */
export async function keepSubscribed() {
  if (!supported() || Notification.permission !== 'granted' || (isIOS() && !inApp())) return;
  const s = await api<{ subscribed: boolean; available: boolean }>('push').catch(() => null);
  if (s?.available && !s.subscribed) await subscribe().catch(() => {});
}

export const sendTest = () => api('push/test', { body: {} });

/** Takes away a notification still showing on this phone once it is read or answered elsewhere. */
export async function closeShown(id: string | null) {
  if (!supported()) return;
  const reg = await navigator.serviceWorker.getRegistration('/');
  const shown = (await reg?.getNotifications(id ? { tag: id } : undefined)) || [];
  for (const n of shown) n.close();
}
