import { useQuery, useQueryClient } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { Database } from '@/integrations/supabase/types';
import { invalidatePushSettingsCache, sendPush } from '@/lib/push-notify';
import { toast } from 'sonner';

export type PushNotificationSettingsRow =
  Database['public']['Tables']['push_notification_settings']['Row'];
export type PushBroadcastLogRow =
  Database['public']['Tables']['push_broadcast_logs']['Row'];

export interface PushSubscriptionCounts {
  admin: number;
  barber: number;
  client: number;
}

export interface PushSettingsFormState {
  admin_enabled: boolean;
  admin_new_appointment: boolean;
  admin_cancelled_appointment: boolean;
  admin_payment_confirmed: boolean;
  client_enabled: boolean;
  client_reminder_1h: boolean;
  reminder_minutes_before: number;
  reminder_title: string;
  reminder_message_template: string;
  client_appointment_confirmed: boolean;
  client_appointment_cancelled: boolean;
  client_payment_confirmed: boolean;
}

export const DEFAULT_PUSH_SETTINGS_FORM: PushSettingsFormState = {
  admin_enabled: true,
  admin_new_appointment: true,
  admin_cancelled_appointment: true,
  admin_payment_confirmed: true,
  client_enabled: true,
  client_reminder_1h: true,
  reminder_minutes_before: 60,
  reminder_title: '⏰ Lembrete de Agendamento',
  reminder_message_template:
    'Você tem um agendamento na barbearia hoje às {horario}{barbeiro_em}.',
  client_appointment_confirmed: true,
  client_appointment_cancelled: true,
  client_payment_confirmed: true,
};

const QUERY_KEY = ['admin', 'push-notification-settings'] as const;
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isMissingBackendError(error: { code?: string; message?: string } | null | undefined): boolean {
  if (!error) return false;
  const code = String(error.code || '');
  const msg = String(error.message || '').toLowerCase();
  return (
    code === '42P01' ||
    code === '42883' ||
    code === 'PGRST202' ||
    code === 'PGRST205' ||
    msg.includes('does not exist') ||
    msg.includes('could not find')
  );
}

async function fetchCountsFallback(): Promise<PushSubscriptionCounts> {
  const { data: rpcData, error: rpcErr } = await supabase.rpc('get_push_subscription_counts');
  if (!rpcErr && Array.isArray(rpcData) && rpcData.length > 0) {
    const row = rpcData[0];
    return {
      admin: Number(row.admin_count ?? 0),
      barber: Number(row.barber_count ?? 0),
      client: Number(row.client_count ?? 0),
    };
  }

  // Fallback direto na tabela push_subscriptions
  const { data: subs } = await supabase
    .from('push_subscriptions')
    .select('role, player_id')
    .eq('ativo', true);

  const adminSet = new Set<string>();
  const barberSet = new Set<string>();
  const clientSet = new Set<string>();
  (subs || []).forEach((s) => {
    if (!s.player_id || !UUID_REGEX.test(s.player_id)) return;
    if (s.role === 'admin') adminSet.add(s.player_id);
    else if (s.role === 'barber') barberSet.add(s.player_id);
    else if (s.role === 'cliente') clientSet.add(s.player_id);
  });

  return {
    admin: adminSet.size,
    barber: barberSet.size,
    client: clientSet.size,
  };
}

interface FetchBundle {
  settings: PushSettingsFormState;
  logs: PushBroadcastLogRow[];
  counts: PushSubscriptionCounts;
  backendConfigured: boolean;
}

async function fetchPushAdminData(): Promise<FetchBundle> {
  const [settingsRes, logsRes, counts] = await Promise.all([
    supabase
      .from('push_notification_settings')
      .select('*')
      .eq('singleton_key', 'default')
      .maybeSingle(),
    supabase
      .from('push_broadcast_logs')
      .select('*')
      .order('created_at', { ascending: false })
      .limit(15),
    fetchCountsFallback(),
  ]);

  const missingSettings = isMissingBackendError(settingsRes.error);
  const missingLogs = isMissingBackendError(logsRes.error);

  if (settingsRes.error && !missingSettings) {
    console.error('Error loading push_notification_settings:', settingsRes.error);
  }
  if (logsRes.error && !missingLogs) {
    console.error('Error loading push_broadcast_logs:', logsRes.error);
  }

  const row = settingsRes.data;
  const settings: PushSettingsFormState = row
    ? {
        admin_enabled: Boolean(row.admin_enabled),
        admin_new_appointment: Boolean(row.admin_new_appointment),
        admin_cancelled_appointment: Boolean(row.admin_cancelled_appointment),
        admin_payment_confirmed: Boolean(row.admin_payment_confirmed),
        client_enabled: Boolean(row.client_enabled),
        client_reminder_1h: Boolean(row.client_reminder_1h),
        reminder_minutes_before: Number(row.reminder_minutes_before ?? 60),
        reminder_title: row.reminder_title || DEFAULT_PUSH_SETTINGS_FORM.reminder_title,
        reminder_message_template:
          row.reminder_message_template || DEFAULT_PUSH_SETTINGS_FORM.reminder_message_template,
        client_appointment_confirmed: Boolean(row.client_appointment_confirmed ?? true),
        client_appointment_cancelled: Boolean(row.client_appointment_cancelled),
        client_payment_confirmed: Boolean(row.client_payment_confirmed),
      }
    : DEFAULT_PUSH_SETTINGS_FORM;

  return {
    settings,
    logs: missingLogs ? [] : logsRes.data || [],
    counts,
    backendConfigured: !missingSettings && !missingLogs,
  };
}

export function usePushNotificationSettings() {
  const queryClient = useQueryClient();

  const { data, isLoading: loading, refetch } = useQuery({
    queryKey: QUERY_KEY,
    queryFn: fetchPushAdminData,
    staleTime: 15_000,
  });

  const invalidate = () => {
    invalidatePushSettingsCache();
    queryClient.invalidateQueries({ queryKey: QUERY_KEY });
  };

  async function saveSettings(next: PushSettingsFormState): Promise<boolean> {
    const cleanMinutes = Math.max(
      10,
      Math.min(180, Math.floor(Number(next.reminder_minutes_before) || 60))
    );

    const { error } = await supabase
      .from('push_notification_settings')
      .upsert(
        {
          singleton_key: 'default',
          admin_enabled: next.admin_enabled,
          admin_new_appointment: next.admin_new_appointment,
          admin_cancelled_appointment: next.admin_cancelled_appointment,
          admin_payment_confirmed: next.admin_payment_confirmed,
          client_enabled: next.client_enabled,
          client_reminder_1h: next.client_reminder_1h,
          reminder_minutes_before: cleanMinutes,
          reminder_title:
            next.reminder_title.trim() || DEFAULT_PUSH_SETTINGS_FORM.reminder_title,
          reminder_message_template:
            next.reminder_message_template.trim() ||
            DEFAULT_PUSH_SETTINGS_FORM.reminder_message_template,
          client_appointment_confirmed: next.client_appointment_confirmed,
          client_appointment_cancelled: next.client_appointment_cancelled,
          client_payment_confirmed: next.client_payment_confirmed,
        },
        { onConflict: 'singleton_key' }
      );

    if (error) {
      console.error('Error saving push settings:', error);
      if (isMissingBackendError(error)) {
        toast.error('Execute a SQL de notificações push no Supabase antes de salvar.');
      } else {
        toast.error('Não foi possível salvar as configurações de notificações.');
      }
      return false;
    }

    invalidate();
    toast.success('Configurações de notificações push salvas!');
    return true;
  }

  async function sendClientBroadcast(params: {
    title: string;
    message: string;
    url: string;
  }): Promise<boolean> {
    const cleanTitle = params.title.trim();
    const cleanMessage = params.message.trim();
    const cleanUrl = params.url || '/agendar';

    if (!cleanTitle || !cleanMessage) {
      toast.error('Preencha o título e a mensagem da notificação.');
      return false;
    }

    // Limpa automaticamente player_ids sintéticos inválidos (ex: "local-...") antes de chamar o OneSignal
    const { data: activeClientSubs } = await supabase
      .from('push_subscriptions')
      .select('id, player_id')
      .eq('role', 'cliente')
      .eq('ativo', true);

    const malformedIds = (activeClientSubs || [])
      .filter((s) => !s.player_id || !UUID_REGEX.test(s.player_id))
      .map((s) => s.id);

    if (malformedIds.length > 0) {
      await supabase
        .from('push_subscriptions')
        .update({ ativo: false, updated_at: new Date().toISOString() })
        .in('id', malformedIds);
    }

    let result = await sendPush({
      role: 'cliente',
      title: cleanTitle,
      message: cleanMessage,
      url: cleanUrl,
      data: { type: 'broadcast' },
      eventKey: 'manual_broadcast',
    });

    // Se o OneSignal apontou IDs inválidos (e desativou-os na primeira tentativa), tenta reenviar 1 vez para os válidos
    if (!result.ok && result.invalidIds && result.invalidIds.length > 0) {
      await supabase
        .from('push_subscriptions')
        .update({ ativo: false, updated_at: new Date().toISOString() })
        .in('player_id', result.invalidIds);

      result = await sendPush({
        role: 'cliente',
        title: cleanTitle,
        message: cleanMessage,
        url: cleanUrl,
        data: { type: 'broadcast' },
        eventKey: 'manual_broadcast',
      });
    }

    if (!result.ok) {
      toast.error(
        result.error
          ? `Falha ao enviar notificação: ${result.error}`
          : 'Não foi possível enviar a notificação aos clientes.'
      );
      return false;
    }

    const { data: authData } = await supabase.auth.getUser();
    if (data?.backendConfigured) {
      await supabase.from('push_broadcast_logs').insert({
        title: cleanTitle,
        message: cleanMessage,
        target_url: cleanUrl,
        sent_count: result.sent,
        created_by: authData.user?.id ?? null,
      });
    }

    invalidate();

    if (result.sent > 0) {
      toast.success(`Notificação enviada para ${result.sent} dispositivo(s) de clientes!`);
    } else {
      toast.warning(
        `Nenhum dispositivo de cliente ativo recebeu (${result.reason || 'sem dispositivos inscritos'}).`
      );
    }

    return true;
  }

  return {
    settings: data?.settings ?? DEFAULT_PUSH_SETTINGS_FORM,
    logs: data?.logs ?? [],
    counts: data?.counts ?? { admin: 0, barber: 0, client: 0 },
    backendConfigured: data?.backendConfigured ?? true,
    loading,
    refetch,
    saveSettings,
    sendClientBroadcast,
  };
}
