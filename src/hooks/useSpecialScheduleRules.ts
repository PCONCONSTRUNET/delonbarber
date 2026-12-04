import { useCallback, useMemo } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { format } from 'date-fns';
import { supabase } from '@/integrations/supabase/client';
import { Database } from '@/integrations/supabase/types';
import { BusinessHourRow } from '@/lib/businessHours';
import { toast } from 'sonner';

export type CustomDayScheduleRow = Database['public']['Tables']['custom_day_schedules']['Row'];
export type SubscriberBlockedDateRow = Database['public']['Tables']['subscriber_blocked_dates']['Row'];

export interface EffectiveDayHours {
  is_open: boolean;
  open_time: string;
  close_time: string;
  lunch_start: string | null;
  lunch_end: string | null;
  isCustom: boolean;
  customReason: string | null;
  scope: 'barber' | 'global' | null;
}

export interface SubscriberDateStatus {
  blocked: boolean;
  explicitOverride: boolean | null;
  reason: string | null;
  source: 'date_rule' | 'saturday' | 'sunday' | 'loading' | null;
}

const QUERY_KEY = ['special-schedule-rules'] as const;

function isMissingTableError(error: { code?: string; message?: string } | null | undefined): boolean {
  if (!error) return false;
  const code = String(error.code || '');
  const msg = String(error.message || '').toLowerCase();
  return (
    code === '42P01' ||
    code === 'PGRST205' ||
    msg.includes('does not exist') ||
    msg.includes('could not find')
  );
}

export function toDateKey(date: Date | string): string {
  if (typeof date === 'string') return date.slice(0, 10);
  return format(date, 'yyyy-MM-dd');
}

export function resolveEffectiveDayHours(params: {
  date: Date | string;
  weeklyHours: BusinessHourRow[];
  customSchedules: CustomDayScheduleRow[];
  barberId?: string | null;
}): EffectiveDayHours | null {
  const dateStr = toDateKey(params.date);
  const parsed = new Date(`${dateStr}T12:00:00`);
  if (Number.isNaN(parsed.getTime())) return null;
  const dow = parsed.getDay();

  // 1) Primeiro atendimento personalizado do barbeiro para a data, depois global (barber_id === null)
  const custom =
    (params.barberId
      ? params.customSchedules.find(
          (c) => c.schedule_date === dateStr && c.barber_id === params.barberId
        )
      : undefined) ||
    params.customSchedules.find((c) => c.schedule_date === dateStr && c.barber_id === null);

  if (custom) {
    return {
      is_open: Boolean(custom.is_open),
      open_time: custom.open_time,
      close_time: custom.close_time,
      lunch_start: custom.lunch_start,
      lunch_end: custom.lunch_end,
      isCustom: true,
      customReason: custom.reason,
      scope: custom.barber_id ? 'barber' : 'global',
    };
  }

  // 2) Fallback para grade semanal padrão
  const weekly =
    (params.barberId
      ? params.weeklyHours.find((bh) => bh.day_of_week === dow && bh.barber_id === params.barberId)
      : undefined) ||
    params.weeklyHours.find((bh) => bh.day_of_week === dow && bh.barber_id === null) ||
    params.weeklyHours.find((bh) => bh.day_of_week === dow);

  if (!weekly) return null;

  return {
    is_open: Boolean(weekly.is_open),
    open_time: weekly.open_time,
    close_time: weekly.close_time,
    lunch_start: weekly.lunch_start ?? null,
    lunch_end: weekly.lunch_end ?? null,
    isCustom: false,
    customReason: null,
    scope: weekly.barber_id ? 'barber' : 'global',
  };
}

export function resolveSubscriberDateRule(params: {
  date: Date | string;
  blockedDates: SubscriberBlockedDateRow[];
  barberId?: string | null;
}): SubscriberBlockedDateRow | null {
  const dateStr = toDateKey(params.date);
  return (
    (params.barberId
      ? params.blockedDates.find(
          (b) => b.blocked_date === dateStr && b.barber_id === params.barberId
        )
      : undefined) ||
    params.blockedDates.find((b) => b.blocked_date === dateStr && b.barber_id === null) ||
    null
  );
}

export function isDateBlockedForSubscriber(params: {
  date: Date | string;
  blockedDates: SubscriberBlockedDateRow[];
  barberId?: string | null;
  isVipSubscriber: boolean;
  isExclusiveClient?: boolean;
  isVipAccessLoading?: boolean;
}): SubscriberDateStatus {
  const dateStr = toDateKey(params.date);
  const parsed = new Date(`${dateStr}T12:00:00`);
  if (Number.isNaN(parsed.getTime())) {
    return { blocked: false, explicitOverride: null, reason: null, source: null };
  }
  const dow = parsed.getDay();

  const rule = resolveSubscriberDateRule({
    date: dateStr,
    blockedDates: params.blockedDates,
    barberId: params.barberId,
  });

  const isSubscriber = Boolean(params.isVipSubscriber);
  const isExclusive = Boolean(params.isExclusiveClient);
  const isLoading = Boolean(params.isVipAccessLoading);

  if (rule) {
    if (rule.is_blocked) {
      if (isSubscriber || isExclusive || isLoading) {
        return {
          blocked: true,
          explicitOverride: true,
          reason: rule.reason?.trim() || 'Dia bloqueado para assinantes',
          source: isLoading && !isSubscriber && !isExclusive ? 'loading' : 'date_rule',
        };
      }
      return { blocked: false, explicitOverride: true, reason: rule.reason, source: null };
    }
    // Regra explícita is_blocked === false: libera o dia mesmo se for sábado/domingo
    return { blocked: false, explicitOverride: false, reason: rule.reason, source: null };
  }

  // Sem regra explícita: preserva bloqueio automático de sábado (VIP + exclusivos) e domingo (VIP)
  if (dow === 6 && (isSubscriber || isExclusive || isLoading)) {
    return {
      blocked: true,
      explicitOverride: null,
      reason: 'Sábado indisponível para assinantes VIP',
      source: isLoading && !isSubscriber && !isExclusive ? 'loading' : 'saturday',
    };
  }

  if (dow === 0 && (isSubscriber || isLoading)) {
    return {
      blocked: true,
      explicitOverride: null,
      reason: 'Domingo indisponível para assinantes VIP',
      source: isLoading && !isSubscriber ? 'loading' : 'sunday',
    };
  }

  return { blocked: false, explicitOverride: null, reason: null, source: null };
}

interface FetchResult {
  customSchedules: CustomDayScheduleRow[];
  blockedDates: SubscriberBlockedDateRow[];
  backendConfigured: boolean;
}

async function fetchSpecialScheduleRules(): Promise<FetchResult> {
  const [customRes, blockedRes] = await Promise.all([
    supabase
      .from('custom_day_schedules')
      .select('*')
      .order('schedule_date', { ascending: true }),
    supabase
      .from('subscriber_blocked_dates')
      .select('*')
      .order('blocked_date', { ascending: true }),
  ]);

  const missingCustom = isMissingTableError(customRes.error);
  const missingBlocked = isMissingTableError(blockedRes.error);

  if (customRes.error && !missingCustom) {
    console.error('Error fetching custom day schedules:', customRes.error);
  }
  if (blockedRes.error && !missingBlocked) {
    console.error('Error fetching subscriber blocked dates:', blockedRes.error);
  }

  return {
    customSchedules: missingCustom ? [] : customRes.data || [],
    blockedDates: missingBlocked ? [] : blockedRes.data || [],
    backendConfigured: !missingCustom && !missingBlocked,
  };
}

export async function fetchSubscriberBlockedDatesSafe(): Promise<SubscriberBlockedDateRow[]> {
  const { data, error } = await supabase
    .from('subscriber_blocked_dates')
    .select('*')
    .order('blocked_date', { ascending: true });

  if (error) {
    if (!isMissingTableError(error)) {
      console.error('Error fetching subscriber blocked dates:', error);
    }
    return [];
  }

  return data || [];
}

const EMPTY_CUSTOM_SCHEDULES: CustomDayScheduleRow[] = [];
const EMPTY_BLOCKED_DATES: SubscriberBlockedDateRow[] = [];

export function useSpecialScheduleRules(targetBarberId?: string | null) {
  const queryClient = useQueryClient();

  const { data, isLoading: loading, refetch } = useQuery({
    queryKey: QUERY_KEY,
    queryFn: fetchSpecialScheduleRules,
    staleTime: 20_000,
  });

  const customSchedules = data?.customSchedules ?? EMPTY_CUSTOM_SCHEDULES;
  const blockedDates = data?.blockedDates ?? EMPTY_BLOCKED_DATES;
  const backendConfigured = data?.backendConfigured ?? true;

  const invalidate = () => {
    queryClient.invalidateQueries({ queryKey: QUERY_KEY });
  };

  // Filtra apenas regras aplicáveis ao escopo atual (barbeiro específico + globais)
  const relevantCustomSchedules = useMemo(() => {
    if (!targetBarberId) {
      return customSchedules.filter((c) => c.barber_id === null);
    }
    return customSchedules.filter((c) => c.barber_id === targetBarberId || c.barber_id === null);
  }, [customSchedules, targetBarberId]);

  const relevantBlockedDates = useMemo(() => {
    if (!targetBarberId) {
      return blockedDates.filter((b) => b.barber_id === null);
    }
    return blockedDates.filter((b) => b.barber_id === targetBarberId || b.barber_id === null);
  }, [blockedDates, targetBarberId]);

  const getEffectiveDayHours = useCallback(
    (date: Date | string, weeklyHours: BusinessHourRow[]) =>
      resolveEffectiveDayHours({
        date,
        weeklyHours,
        customSchedules,
        barberId: targetBarberId,
      }),
    [customSchedules, targetBarberId]
  );

  const getSubscriberDateStatus = useCallback(
    (params: {
      date: Date | string;
      isVipSubscriber: boolean;
      isExclusiveClient?: boolean;
      isVipAccessLoading?: boolean;
    }) =>
      isDateBlockedForSubscriber({
        date: params.date,
        blockedDates,
        barberId: targetBarberId,
        isVipSubscriber: params.isVipSubscriber,
        isExclusiveClient: params.isExclusiveClient,
        isVipAccessLoading: params.isVipAccessLoading,
      }),
    [blockedDates, targetBarberId]
  );

  async function upsertCustomSchedule(params: {
    barberId: string | null;
    scheduleDate: string;
    isOpen: boolean;
    openTime: string;
    closeTime: string;
    lunchStart: string | null;
    lunchEnd: string | null;
    reason?: string | null;
  }): Promise<boolean> {
    if (!backendConfigured) {
      toast.error('Execute a SQL de dias personalizados no Supabase antes de salvar.');
      return false;
    }

    if (params.isOpen && params.openTime >= params.closeTime) {
      toast.error('O horário de abertura deve ser menor que o de fechamento.');
      return false;
    }

    if (params.isOpen && params.lunchStart && params.lunchEnd) {
      if (params.lunchStart >= params.lunchEnd) {
        toast.error('O início do intervalo deve ser menor que o fim.');
        return false;
      }
      if (params.lunchStart < params.openTime || params.lunchEnd > params.closeTime) {
        toast.error('O intervalo de almoço deve ficar dentro do expediente configurado.');
        return false;
      }
    }

    const scopeQuery = supabase
      .from('custom_day_schedules')
      .select('id')
      .eq('schedule_date', params.scheduleDate);

    const { data: existing } = await (params.barberId
      ? scopeQuery.eq('barber_id', params.barberId)
      : scopeQuery.is('barber_id', null)
    ).maybeSingle();

    const payload = {
      barber_id: params.barberId,
      schedule_date: params.scheduleDate,
      is_open: params.isOpen,
      open_time: params.openTime,
      close_time: params.closeTime,
      lunch_start: params.isOpen && params.lunchStart ? params.lunchStart : null,
      lunch_end: params.isOpen && params.lunchEnd ? params.lunchEnd : null,
      reason: params.reason?.trim() || null,
    };

    const { error } = existing
      ? await supabase.from('custom_day_schedules').update(payload).eq('id', existing.id)
      : await supabase.from('custom_day_schedules').insert(payload);

    if (error) {
      console.error('Error saving custom day schedule:', error);
      toast.error('Não foi possível salvar o atendimento personalizado.');
      return false;
    }

    invalidate();
    toast.success('Atendimento personalizado salvo!');
    return true;
  }

  async function deleteCustomSchedule(id: string): Promise<boolean> {
    const { error } = await supabase.from('custom_day_schedules').delete().eq('id', id);
    if (error) {
      console.error('Error deleting custom day schedule:', error);
      toast.error('Não foi possível remover o atendimento personalizado.');
      return false;
    }
    invalidate();
    toast.success('Dia personalizado removido (voltou para a grade semanal).');
    return true;
  }

  async function upsertSubscriberBlockedDate(params: {
    barberId: string | null;
    blockedDate: string;
    isBlocked: boolean;
    reason?: string | null;
  }): Promise<boolean> {
    if (!backendConfigured) {
      toast.error('Execute a SQL de bloqueio de assinantes no Supabase antes de salvar.');
      return false;
    }

    const scopeQuery = supabase
      .from('subscriber_blocked_dates')
      .select('id')
      .eq('blocked_date', params.blockedDate);

    const { data: existing } = await (params.barberId
      ? scopeQuery.eq('barber_id', params.barberId)
      : scopeQuery.is('barber_id', null)
    ).maybeSingle();

    const payload = {
      barber_id: params.barberId,
      blocked_date: params.blockedDate,
      is_blocked: params.isBlocked,
      reason: params.reason?.trim() || null,
    };

    const { error } = existing
      ? await supabase.from('subscriber_blocked_dates').update(payload).eq('id', existing.id)
      : await supabase.from('subscriber_blocked_dates').insert(payload);

    if (error) {
      console.error('Error saving subscriber blocked date:', error);
      toast.error('Não foi possível salvar a regra para assinantes.');
      return false;
    }

    invalidate();
    toast.success(
      params.isBlocked
        ? 'Assinantes VIP bloqueados nesta data!'
        : 'Exceção salva: assinantes liberados nesta data!'
    );
    return true;
  }

  async function deleteSubscriberBlockedDate(id: string): Promise<boolean> {
    const { error } = await supabase.from('subscriber_blocked_dates').delete().eq('id', id);
    if (error) {
      console.error('Error deleting subscriber blocked date:', error);
      toast.error('Não foi possível remover a regra de assinantes.');
      return false;
    }
    invalidate();
    toast.success('Regra manual de assinantes removida!');
    return true;
  }

  return {
    customSchedules,
    blockedDates,
    relevantCustomSchedules,
    relevantBlockedDates,
    backendConfigured,
    loading,
    refetch,
    invalidate,
    getEffectiveDayHours,
    getSubscriberDateStatus,
    upsertCustomSchedule,
    deleteCustomSchedule,
    upsertSubscriberBlockedDate,
    deleteSubscriberBlockedDate,
  };
}
