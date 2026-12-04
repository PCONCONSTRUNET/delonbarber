import { supabase } from '@/integrations/supabase/client';

export type PushEventKey =
  | 'admin_new_appointment'
  | 'admin_cancelled_appointment'
  | 'admin_payment_confirmed'
  | 'client_appointment_confirmed'
  | 'client_appointment_cancelled'
  | 'client_payment_confirmed'
  | 'manual_broadcast'
  | 'test';

export interface PushNotificationSettingsSnapshot {
  admin_enabled: boolean;
  admin_new_appointment: boolean;
  admin_cancelled_appointment: boolean;
  admin_payment_confirmed: boolean;
  client_enabled: boolean;
  client_reminder_1h: boolean;
  client_appointment_confirmed: boolean;
  client_appointment_cancelled: boolean;
  client_payment_confirmed: boolean;
}

export interface SendPushArgs {
  role: 'admin' | 'cliente' | 'barber';
  title: string;
  message: string;
  user_id?: string;
  url?: string;
  data?: Record<string, unknown>;
  eventKey?: PushEventKey;
}

export interface SendPushResult {
  ok: boolean;
  sent: number;
  skipped?: boolean;
  reason?: string;
  error?: string;
  invalidIds?: string[];
}

const DEFAULT_SETTINGS: PushNotificationSettingsSnapshot = {
  admin_enabled: true,
  admin_new_appointment: true,
  admin_cancelled_appointment: true,
  admin_payment_confirmed: true,
  client_enabled: true,
  client_reminder_1h: true,
  client_appointment_confirmed: true,
  client_appointment_cancelled: true,
  client_payment_confirmed: true,
};

let settingsCache: { value: PushNotificationSettingsSnapshot; expiresAt: number } | null = null;

export function invalidatePushSettingsCache(): void {
  settingsCache = null;
}

async function getSettingsCached(): Promise<PushNotificationSettingsSnapshot> {
  if (settingsCache && Date.now() < settingsCache.expiresAt) {
    return settingsCache.value;
  }

  try {
    const { data, error } = await supabase
      .from('push_notification_settings')
      .select(
        'admin_enabled, admin_new_appointment, admin_cancelled_appointment, admin_payment_confirmed, client_enabled, client_reminder_1h, client_appointment_confirmed, client_appointment_cancelled, client_payment_confirmed'
      )
      .eq('singleton_key', 'default')
      .maybeSingle();

    if (error || !data) {
      return DEFAULT_SETTINGS;
    }

    const value: PushNotificationSettingsSnapshot = {
      admin_enabled: Boolean(data.admin_enabled),
      admin_new_appointment: Boolean(data.admin_new_appointment),
      admin_cancelled_appointment: Boolean(data.admin_cancelled_appointment),
      admin_payment_confirmed: Boolean(data.admin_payment_confirmed),
      client_enabled: Boolean(data.client_enabled),
      client_reminder_1h: Boolean(data.client_reminder_1h),
      client_appointment_confirmed: Boolean(data.client_appointment_confirmed ?? true),
      client_appointment_cancelled: Boolean(data.client_appointment_cancelled),
      client_payment_confirmed: Boolean(data.client_payment_confirmed),
    };
    settingsCache = { value, expiresAt: Date.now() + 15_000 };
    return value;
  } catch {
    return DEFAULT_SETTINGS;
  }
}

function isEventAllowed(
  settings: PushNotificationSettingsSnapshot,
  role: 'admin' | 'cliente' | 'barber',
  eventKey?: PushEventKey
): boolean {
  if (eventKey === 'test' || eventKey === 'manual_broadcast') {
    return true;
  }

  if (role === 'admin' || role === 'barber') {
    if (!settings.admin_enabled) return false;
    if (eventKey === 'admin_new_appointment') return settings.admin_new_appointment;
    if (eventKey === 'admin_cancelled_appointment') return settings.admin_cancelled_appointment;
    if (eventKey === 'admin_payment_confirmed') return settings.admin_payment_confirmed;
    return true;
  }

  if (role === 'cliente') {
    if (!settings.client_enabled) return false;
    if (eventKey === 'client_appointment_confirmed') return settings.client_appointment_confirmed;
    if (eventKey === 'client_appointment_cancelled') return settings.client_appointment_cancelled;
    if (eventKey === 'client_payment_confirmed') return settings.client_payment_confirmed;
    return true;
  }

  return true;
}

/**
 * Dispara push via edge function send-push (OneSignal), respeitando as regras configuradas no Admin.
 */
export async function sendPush(args: SendPushArgs): Promise<SendPushResult> {
  try {
    const settings = await getSettingsCached();
    if (!isEventAllowed(settings, args.role, args.eventKey)) {
      return { ok: true, sent: 0, skipped: true, reason: 'Desativado nas configurações de push' };
    }

    const { eventKey: _ignoredEventKey, ...rawPayload } = args;
    const normalizedUrl =
      rawPayload.url && rawPayload.url.startsWith('/') && typeof window !== 'undefined'
        ? `${window.location.origin}${rawPayload.url}`
        : rawPayload.url;

    const payload = {
      ...rawPayload,
      ...(normalizedUrl ? { url: normalizedUrl } : {}),
    };

    const { data, error } = await supabase.functions.invoke('send-push', { body: payload });
    if (error) {
      let detail = error.message;
      let invalidIds: string[] = [];
      try {
        const ctx = (error as { context?: Response }).context;
        if (ctx && typeof ctx.json === 'function') {
          const errBody = (await ctx.json()) as {
            error?: string;
            result?: {
              errors?:
                | string[]
                | { invalid_player_ids?: string[]; invalid_subscription_ids?: string[] };
            };
          };
          const errs = errBody?.result?.errors;
          if (Array.isArray(errs) && errs.length > 0) {
            detail = errs.join('; ');
          } else if (errs && !Array.isArray(errs)) {
            invalidIds = [
              ...(errs.invalid_player_ids ?? []),
              ...(errs.invalid_subscription_ids ?? []),
            ];
            if (invalidIds.length > 0) {
              detail = `IDs inválidos encontrados (${invalidIds.length})`;
            }
          } else if (errBody?.error) {
            detail = errBody.error;
          }
        }
      } catch {
        /* noop */
      }
      console.error('[sendPush] error:', detail, error);
      return { ok: false, sent: 0, error: detail, invalidIds };
    }

    return {
      ok: Boolean((data as { ok?: boolean } | null)?.ok ?? true),
      sent: Number((data as { sent?: number } | null)?.sent ?? 0),
      reason: (data as { reason?: string } | null)?.reason,
    };
  } catch (err) {
    console.error('[sendPush] threw:', err);
    return { ok: false, sent: 0, error: err instanceof Error ? err.message : String(err) };
  }
}
