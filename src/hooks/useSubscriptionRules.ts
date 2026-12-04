import { useQuery, useQueryClient } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { toast } from 'sonner';

export interface SubscriptionAvailability {
  activeCount: number;
  limitEnabled: boolean;
  maxActiveSubscriptions: number | null;
  remainingSlots: number | null;
  isFull: boolean;
  fullMessage: string;
  backendConfigured: boolean;
}

const DEFAULT_FULL_MESSAGE = 'Sem vagas no momento';
const AVAILABILITY_QUERY_KEY = ['subscription', 'availability'] as const;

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

export async function fetchSubscriptionAvailabilitySafe(): Promise<SubscriptionAvailability> {
  const { data, error } = await supabase.rpc('get_subscription_availability');

  if (!error && Array.isArray(data) && data.length > 0) {
    const row = data[0];
    return {
      activeCount: Number(row.active_count ?? 0),
      limitEnabled: Boolean(row.limit_enabled),
      maxActiveSubscriptions:
        row.max_active_subscriptions !== null && row.max_active_subscriptions !== undefined
          ? Number(row.max_active_subscriptions)
          : null,
      remainingSlots:
        row.remaining_slots !== null && row.remaining_slots !== undefined
          ? Number(row.remaining_slots)
          : null,
      isFull: Boolean(row.is_full),
      fullMessage: row.full_message?.trim() || DEFAULT_FULL_MESSAGE,
      backendConfigured: true,
    };
  }

  // Fallback se a migration ainda não foi aplicada no Supabase
  if (isMissingBackendError(error)) {
    return {
      activeCount: 0,
      limitEnabled: false,
      maxActiveSubscriptions: 12,
      remainingSlots: null,
      isFull: false,
      fullMessage: DEFAULT_FULL_MESSAGE,
      backendConfigured: false,
    };
  }

  if (error) {
    console.error('Error fetching subscription availability:', error);
  }

  // Tenta ler diretamente da tabela caso apenas a RPC falhe
  const { data: ruleRow, error: ruleErr } = await supabase
    .from('subscription_rules')
    .select('limit_enabled, max_active_subscriptions, full_message')
    .eq('singleton_key', 'default')
    .maybeSingle();

  if (ruleErr && isMissingBackendError(ruleErr)) {
    return {
      activeCount: 0,
      limitEnabled: false,
      maxActiveSubscriptions: 12,
      remainingSlots: null,
      isFull: false,
      fullMessage: DEFAULT_FULL_MESSAGE,
      backendConfigured: false,
    };
  }

  return {
    activeCount: 0,
    limitEnabled: Boolean(ruleRow?.limit_enabled),
    maxActiveSubscriptions: ruleRow?.max_active_subscriptions ?? 12,
    remainingSlots: null,
    isFull: false,
    fullMessage: ruleRow?.full_message?.trim() || DEFAULT_FULL_MESSAGE,
    backendConfigured: !ruleErr,
  };
}

export function useSubscriptionRules() {
  const queryClient = useQueryClient();

  const { data: availability, isLoading: loading, refetch } = useQuery({
    queryKey: AVAILABILITY_QUERY_KEY,
    queryFn: fetchSubscriptionAvailabilitySafe,
    staleTime: 15_000,
  });

  const invalidate = () => {
    queryClient.invalidateQueries({ queryKey: AVAILABILITY_QUERY_KEY });
  };

  async function saveRules(params: {
    limitEnabled: boolean;
    maxActiveSubscriptions: number | null;
    fullMessage?: string;
  }): Promise<boolean> {
    const cleanLimit =
      params.maxActiveSubscriptions !== null && Number.isFinite(params.maxActiveSubscriptions)
        ? Math.max(1, Math.floor(params.maxActiveSubscriptions))
        : null;

    if (params.limitEnabled && (cleanLimit === null || cleanLimit < 1)) {
      toast.error('Informe um limite mínimo de 1 assinatura ativa.');
      return false;
    }

    const cleanMessage = params.fullMessage?.trim() || DEFAULT_FULL_MESSAGE;

    const { error } = await supabase
      .from('subscription_rules')
      .upsert(
        {
          singleton_key: 'default',
          limit_enabled: params.limitEnabled,
          max_active_subscriptions: cleanLimit,
          full_message: cleanMessage,
        },
        { onConflict: 'singleton_key' }
      );

    if (error) {
      console.error('Error saving subscription rules:', error);
      if (isMissingBackendError(error)) {
        toast.error('Execute a SQL de regras de assinatura no Supabase antes de salvar.');
      } else {
        toast.error('Não foi possível salvar as regras de assinatura.');
      }
      return false;
    }

    invalidate();
    toast.success('Regras de assinatura salvas!');
    return true;
  }

  return {
    availability: availability ?? {
      activeCount: 0,
      limitEnabled: false,
      maxActiveSubscriptions: 12,
      remainingSlots: null,
      isFull: false,
      fullMessage: DEFAULT_FULL_MESSAGE,
      backendConfigured: true,
    },
    loading,
    refetch,
    invalidate,
    saveRules,
  };
}
