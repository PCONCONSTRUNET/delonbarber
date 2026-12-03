import { useCallback, useMemo } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { useBarbers } from '@/hooks/useBarbers';
import { toast } from 'sonner';
import {
  getBlockedHolidayForDate,
  getHolidaysForMonth,
  getHolidaysForYear,
  HolidayRecord,
  ResolvedHoliday,
  resolveHolidayStatus,
} from '@/lib/holidays';

const HOLIDAYS_QUERY_KEY = ['holidays'] as const;

interface HolidaysFetchResult {
  records: HolidayRecord[];
  tableAvailable: boolean;
}

export function isMissingHolidaysTableError(error: { code?: string; message?: string } | null | undefined): boolean {
  if (!error) return false;
  const code = String(error.code || '');
  const msg = String(error.message || '').toLowerCase();
  return (
    code === '42P01' ||
    code === 'PGRST205' ||
    msg.includes('does not exist') ||
    msg.includes('could not find the table') ||
    msg.includes('holidays')
  );
}

export async function fetchHolidayRecordsSafe(): Promise<HolidaysFetchResult> {
  const { data, error } = await supabase
    .from('holidays')
    .select('id, barber_id, holiday_date, name, is_recurring, is_blocked, source')
    .order('holiday_date', { ascending: true });

  if (error) {
    if (isMissingHolidaysTableError(error)) {
      return { records: [], tableAvailable: false };
    }
    console.error('Error fetching holidays:', error);
    return { records: [], tableAvailable: true };
  }

  return {
    records: (data || []).map((row) => ({
      id: row.id,
      barber_id: row.barber_id ?? null,
      holiday_date: String(row.holiday_date).slice(0, 10),
      name: row.name,
      is_recurring: Boolean(row.is_recurring),
      is_blocked: Boolean(row.is_blocked),
      source: row.source === 'national' ? 'national' : 'custom',
    })),
    tableAvailable: true,
  };
}

export function useHolidays(barberId?: string | null) {
  const queryClient = useQueryClient();
  const { barbers } = useBarbers();

  const { data, isLoading: loading, refetch } = useQuery({
    queryKey: HOLIDAYS_QUERY_KEY,
    queryFn: fetchHolidayRecordsSafe,
    staleTime: 60_000,
  });

  const holidayRecords = useMemo(() => data?.records ?? [], [data?.records]);
  const tableAvailable = data?.tableAvailable ?? true;

  // Se barberId for passado, usa o flag daquela cadeira;
  // caso contrário (visão geral), considera ativo se pelo menos o barbeiro padrão/algum ativo tiver ligado.
  const autoBlockNational = useMemo(() => {
    if (barberId) {
      const target = barbers.find((b) => b.id === barberId);
      return target?.auto_block_holidays !== false;
    }
    if (barbers.length === 0) return true;
    const owner = barbers.find((b) => b.is_owner) || barbers[0];
    return owner?.auto_block_holidays !== false;
  }, [barbers, barberId]);

  const getBlockedHoliday = useCallback(
    (dateOrStr: Date | string): ResolvedHoliday | null =>
      getBlockedHolidayForDate(dateOrStr, {
        barberId: barberId ?? null,
        autoBlockNational,
        holidayRecords,
      }),
    [barberId, autoBlockNational, holidayRecords]
  );

  const resolveHoliday = useCallback(
    (dateOrStr: Date | string): ResolvedHoliday | null =>
      resolveHolidayStatus(dateOrStr, {
        barberId: barberId ?? null,
        autoBlockNational,
        holidayRecords,
      }),
    [barberId, autoBlockNational, holidayRecords]
  );

  const getMonthHolidays = useCallback(
    (year: number, monthIndex0: number): ResolvedHoliday[] =>
      getHolidaysForMonth(year, monthIndex0, {
        barberId: barberId ?? null,
        autoBlockNational,
        holidayRecords,
      }),
    [barberId, autoBlockNational, holidayRecords]
  );

  const getYearHolidays = useCallback(
    (year: number): ResolvedHoliday[] =>
      getHolidaysForYear(year, {
        barberId: barberId ?? null,
        autoBlockNational,
        holidayRecords,
      }),
    [barberId, autoBlockNational, holidayRecords]
  );

  const invalidate = useCallback(() => {
    queryClient.invalidateQueries({ queryKey: HOLIDAYS_QUERY_KEY });
  }, [queryClient]);

  async function toggleAutoBlockForBarber(
    targetBarberId: string | null,
    enabled: boolean
  ): Promise<boolean> {
    if (targetBarberId) {
      const { error } = await supabase
        .from('barbers')
        .update({ auto_block_holidays: enabled })
        .eq('id', targetBarberId);

      if (error) {
        console.error('Error updating auto_block_holidays:', error);
        toast.error('Execute a migration de feriados no Supabase para salvar esta preferência.');
        return false;
      }
    } else {
      const { error } = await supabase
        .from('barbers')
        .update({ auto_block_holidays: enabled })
        .eq('is_active', true);

      if (error) {
        console.error('Error updating global auto_block_holidays:', error);
        toast.error('Execute a migration de feriados no Supabase para salvar esta preferência.');
        return false;
      }
    }

    queryClient.invalidateQueries({ queryKey: ['barbers'] });
    toast.success(
      enabled
        ? 'Bloqueio automático de feriados ativado!'
        : 'Bloqueio automático de feriados desativado.'
    );
    return true;
  }

  async function setHolidayBlockedState(params: {
    dateStr: string;
    name: string;
    shouldBlock: boolean;
    source: 'national' | 'custom';
    targetBarberId?: string | null;
    isRecurring?: boolean;
  }): Promise<boolean> {
    const scopeBarberId = params.targetBarberId ?? null;
    const existing = holidayRecords.find(
      (r) =>
        r.holiday_date.slice(0, 10) === params.dateStr &&
        (scopeBarberId === null ? r.barber_id === null : r.barber_id === scopeBarberId)
    );

    if (params.source === 'national' && params.shouldBlock && existing && !existing.is_blocked) {
      // Remove exceção para voltar ao comportamento padrão (bloqueado automaticamente)
      const { error } = await supabase.from('holidays').delete().eq('id', existing.id);
      if (error) {
        toast.error('Erro ao reativar bloqueio do feriado');
        return false;
      }
      invalidate();
      toast.success(`Feriado "${params.name}" bloqueado novamente.`);
      return true;
    }

    if (existing) {
      const { error } = await supabase
        .from('holidays')
        .update({ is_blocked: params.shouldBlock, name: params.name })
        .eq('id', existing.id);
      if (error) {
        toast.error('Erro ao atualizar feriado');
        return false;
      }
    } else {
      const { data: authData } = await supabase.auth.getUser();
      const { error } = await supabase.from('holidays').insert({
        barber_id: scopeBarberId,
        holiday_date: params.dateStr,
        name: params.name,
        is_recurring: Boolean(params.isRecurring),
        is_blocked: params.shouldBlock,
        source: params.source,
        created_by: authData.user?.id ?? null,
      });
      if (error) {
        console.error('Error saving holiday:', error);
        toast.error('Execute a migration de feriados no Supabase para personalizar feriados.');
        return false;
      }
    }

    invalidate();
    toast.success(
      params.shouldBlock
        ? `Feriado "${params.name}" bloqueado!`
        : `Atendimento liberado em "${params.name}".`
    );
    return true;
  }

  async function addCustomHoliday(params: {
    dateStr: string;
    name: string;
    isRecurring: boolean;
    targetBarberId?: string | null;
  }): Promise<boolean> {
    const cleanName = params.name.trim();
    if (!cleanName || !params.dateStr) {
      toast.error('Informe a data e o nome do feriado.');
      return false;
    }

    return setHolidayBlockedState({
      dateStr: params.dateStr,
      name: cleanName,
      shouldBlock: true,
      source: 'custom',
      targetBarberId: params.targetBarberId ?? null,
      isRecurring: params.isRecurring,
    });
  }

  async function deleteHolidayRecord(id: string): Promise<boolean> {
    const { error } = await supabase.from('holidays').delete().eq('id', id);
    if (error) {
      toast.error('Erro ao remover feriado');
      return false;
    }
    invalidate();
    toast.success('Feriado removido.');
    return true;
  }

  return {
    holidayRecords,
    tableAvailable,
    autoBlockNational,
    loading,
    refetch,
    getBlockedHoliday,
    resolveHoliday,
    getMonthHolidays,
    getYearHolidays,
    toggleAutoBlockForBarber,
    setHolidayBlockedState,
    addCustomHoliday,
    deleteHolidayRecord,
  };
}
