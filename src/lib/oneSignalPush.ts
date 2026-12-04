// Compat layer — código existente importa de @/lib/oneSignalPush
// Reexporta sendPush e helpers a partir de @/lib/push-notify
export { sendPush } from './push-notify';
import { PushEventKey, sendPush } from './push-notify';

export const notifyAdmin = (
  title: string,
  message: string,
  url?: string,
  eventKey?: PushEventKey
) => sendPush({ role: 'admin', title, message, url, eventKey });

export const notifyBarber = (
  user_id: string,
  title: string,
  message: string,
  url = '/barbeiro/agenda',
  eventKey?: PushEventKey
) => sendPush({ role: 'barber', user_id, title, message, url, eventKey });

export const notifyClient = (
  user_id: string,
  title: string,
  message: string,
  url?: string,
  eventKey?: PushEventKey
) => sendPush({ role: 'cliente', user_id, title, message, url, eventKey });
