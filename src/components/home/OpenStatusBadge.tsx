import { useEffect, useState } from 'react';
import { useBusinessHours } from '@/hooks/useAppointments';
import { useHolidays } from '@/hooks/useHolidays';
import { useSpecialScheduleRules } from '@/hooks/useSpecialScheduleRules';
import { cn } from '@/lib/utils';

/** Data e hora atuais em Brasília: ['YYYY-MM-DD', 'HH:mm'] */
function brazilNow(): [string, string] {
  const now = new Date();
  const timeZone = 'America/Sao_Paulo';
  return [
    now.toLocaleDateString('en-CA', { timeZone }),
    now.toLocaleTimeString('en-GB', { timeZone, hour: '2-digit', minute: '2-digit' }),
  ];
}

/** Situação real da barbearia, conforme horários, dias especiais e feriados do painel. */
export function OpenStatusBadge({ className }: { className?: string }) {
  const { businessHours, loading } = useBusinessHours();
  const { getBlockedHoliday, loading: holidaysLoading } = useHolidays();
  const { getEffectiveDayHours, loading: rulesLoading } = useSpecialScheduleRules();
  const [[today, time], setNow] = useState(brazilNow);

  useEffect(() => {
    const id = setInterval(() => setNow(brazilNow()), 60_000);
    return () => clearInterval(id);
  }, []);

  // Reserva o espaço para a tela não pular quando os horários chegam
  if (loading || holidaysLoading || rulesLoading || businessHours.length === 0) {
    return <div className={cn('h-5', className)} />;
  }

  const hours = getEffectiveDayHours(today, businessHours);
  const at = (value: string | null | undefined) => (value ?? '').slice(0, 5);
  const worksToday = Boolean(hours?.is_open) && !getBlockedHoliday(today);

  let label = 'Fechado hoje';
  let open = false;
  if (worksToday && hours) {
    const lunchEnd = at(hours.lunch_end);
    if (time < at(hours.open_time)) label = `Abre hoje às ${at(hours.open_time)}`;
    else if (time >= at(hours.close_time)) label = 'Fechado agora';
    else if (hours.lunch_start && lunchEnd && time >= at(hours.lunch_start) && time < lunchEnd)
      label = `Em intervalo · volta às ${lunchEnd}`;
    else {
      open = true;
      label = `Aberto até ${at(hours.close_time)}`;
    }
  }

  return (
    <div className={cn('flex h-5 items-center gap-2', className)}>
      <span className="relative flex h-2 w-2">
        {open && (
          <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-green-500 opacity-75" />
        )}
        <span
          className={cn('relative inline-flex h-2 w-2 rounded-full', open ? 'bg-green-500' : 'bg-muted-foreground')}
        />
      </span>
      <span className={cn('text-xs font-medium xs:text-sm', open ? 'text-green-500' : 'text-muted-foreground')}>
        {label}
      </span>
    </div>
  );
}
