export type HolidaySource = 'national' | 'custom';

export interface NationalHoliday {
  date: string; // YYYY-MM-DD
  name: string;
  isMovable: boolean;
}

export interface HolidayRecord {
  id: string;
  barber_id: string | null;
  holiday_date: string; // YYYY-MM-DD
  name: string;
  is_recurring: boolean;
  is_blocked: boolean;
  source: HolidaySource;
}

export interface ResolvedHoliday {
  date: string;
  name: string;
  source: HolidaySource;
  isBlocked: boolean;
  isOverride?: boolean;
  record?: HolidayRecord;
}

const nationalHolidaysCache = new Map<number, NationalHoliday[]>();

export function formatLocalDateStr(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/**
 * Calcula o Domingo de Páscoa gregoriano para qualquer ano (algoritmo de Meeus/Jones/Butcher).
 */
export function getEasterSunday(year: number): Date {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31); // 3 = março, 4 = abril
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return new Date(year, month - 1, day);
}

function addDaysToDateStr(baseDate: Date, offsetDays: number): string {
  const copy = new Date(
    baseDate.getFullYear(),
    baseDate.getMonth(),
    baseDate.getDate() + offsetDays
  );
  return formatLocalDateStr(copy);
}

/**
 * Retorna todos os feriados nacionais brasileiros (fixos e móveis) para o ano informado.
 * Inclui Carnaval, Sexta-feira Santa, Páscoa, Corpus Christi e todos os feriados nacionais oficiais
 * (incluindo 20/11 — Consciência Negra, Lei 14.759/2023).
 */
export function getBrazilianNationalHolidays(year: number): NationalHoliday[] {
  const cached = nationalHolidaysCache.get(year);
  if (cached) return cached;

  const easter = getEasterSunday(year);

  const list: NationalHoliday[] = [
    { date: `${year}-01-01`, name: 'Confraternização Universal', isMovable: false },
    { date: addDaysToDateStr(easter, -47), name: 'Carnaval', isMovable: true },
    { date: addDaysToDateStr(easter, -2), name: 'Sexta-feira Santa', isMovable: true },
    { date: formatLocalDateStr(easter), name: 'Páscoa', isMovable: true },
    { date: `${year}-04-21`, name: 'Tiradentes', isMovable: false },
    { date: `${year}-05-01`, name: 'Dia do Trabalho', isMovable: false },
    { date: addDaysToDateStr(easter, 60), name: 'Corpus Christi', isMovable: true },
    { date: `${year}-09-07`, name: 'Independência do Brasil', isMovable: false },
    { date: `${year}-10-12`, name: 'Nossa Senhora Aparecida', isMovable: false },
    { date: `${year}-11-02`, name: 'Finados', isMovable: false },
    { date: `${year}-11-15`, name: 'Proclamação da República', isMovable: false },
    { date: `${year}-11-20`, name: 'Dia da Consciência Negra', isMovable: false },
    { date: `${year}-12-25`, name: 'Natal', isMovable: false },
  ].sort((a, b) => a.date.localeCompare(b.date));

  nationalHolidaysCache.set(year, list);
  return list;
}

export function getBrazilianNationalHoliday(dateOrStr: Date | string): NationalHoliday | null {
  const dateStr = typeof dateOrStr === 'string' ? dateOrStr.slice(0, 10) : formatLocalDateStr(dateOrStr);
  const year = Number(dateStr.slice(0, 4));
  if (!Number.isFinite(year) || year < 1900 || year > 2200) return null;
  return getBrazilianNationalHolidays(year).find((h) => h.date === dateStr) ?? null;
}

function findMatchingRecord(
  records: HolidayRecord[],
  dateStr: string,
  barberId: string | null
): HolidayRecord | null {
  const mmdd = dateStr.slice(5, 10);
  const scoped = records.filter((r) =>
    barberId === null ? r.barber_id === null : r.barber_id === barberId
  );

  // Prioridade 1: data exata (YYYY-MM-DD)
  const exact = scoped.find((r) => r.holiday_date.slice(0, 10) === dateStr);
  if (exact) return exact;

  // Prioridade 2: feriado recorrente anual (MM-DD)
  const recurring = scoped.find(
    (r) => r.is_recurring && r.holiday_date.slice(5, 10) === mmdd
  );
  return recurring ?? null;
}

/**
 * Resolve se uma data é feriado (e se está bloqueada) considerando:
 * 1) Exceções/feriados específicos da cadeira (barberId)
 * 2) Exceções/feriados globais (barber_id IS NULL)
 * 3) Feriados nacionais brasileiros automáticos (quando autoBlockNational !== false)
 */
export function resolveHolidayStatus(
  dateOrStr: Date | string,
  options?: {
    barberId?: string | null;
    autoBlockNational?: boolean;
    holidayRecords?: HolidayRecord[];
  }
): ResolvedHoliday | null {
  const dateStr = typeof dateOrStr === 'string' ? dateOrStr.slice(0, 10) : formatLocalDateStr(dateOrStr);
  const barberId = options?.barberId ?? null;
  const autoBlockNational = options?.autoBlockNational !== false;
  const records = options?.holidayRecords ?? [];

  if (barberId) {
    const barberMatch = findMatchingRecord(records, dateStr, barberId);
    if (barberMatch) {
      return {
        date: dateStr,
        name: barberMatch.name,
        source: barberMatch.source,
        isBlocked: barberMatch.is_blocked,
        isOverride: barberMatch.source === 'national' && !barberMatch.is_blocked,
        record: barberMatch,
      };
    }
  }

  const globalMatch = findMatchingRecord(records, dateStr, null);
  if (globalMatch) {
    return {
      date: dateStr,
      name: globalMatch.name,
      source: globalMatch.source,
      isBlocked: globalMatch.is_blocked,
      isOverride: globalMatch.source === 'national' && !globalMatch.is_blocked,
      record: globalMatch,
    };
  }

  if (autoBlockNational) {
    const national = getBrazilianNationalHoliday(dateStr);
    if (national) {
      return {
        date: dateStr,
        name: national.name,
        source: 'national',
        isBlocked: true,
      };
    }
  }

  return null;
}

/**
 * Retorna apenas se a data está bloqueada por algum feriado; caso contrário retorna null.
 */
export function getBlockedHolidayForDate(
  dateOrStr: Date | string,
  options?: {
    barberId?: string | null;
    autoBlockNational?: boolean;
    holidayRecords?: HolidayRecord[];
  }
): ResolvedHoliday | null {
  const status = resolveHolidayStatus(dateOrStr, options);
  return status && status.isBlocked ? status : null;
}

/**
 * Lista todos os feriados de um mês específico (para exibição no calendário e no painel).
 */
export function getHolidaysForMonth(
  year: number,
  monthIndex0: number,
  options?: {
    barberId?: string | null;
    autoBlockNational?: boolean;
    holidayRecords?: HolidayRecord[];
  }
): ResolvedHoliday[] {
  const daysInMonth = new Date(year, monthIndex0 + 1, 0).getDate();
  const list: ResolvedHoliday[] = [];

  for (let day = 1; day <= daysInMonth; day++) {
    const dateStr = `${year}-${String(monthIndex0 + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    const resolved = resolveHolidayStatus(dateStr, options);
    if (resolved) {
      list.push(resolved);
    }
  }

  return list;
}

/**
 * Lista todos os feriados de um ano específico (nacionais + personalizados),
 * já com o status efetivo (bloqueado ou liberado) para o barbeiro/padrão geral.
 */
export function getHolidaysForYear(
  year: number,
  options?: {
    barberId?: string | null;
    autoBlockNational?: boolean;
    holidayRecords?: HolidayRecord[];
  }
): ResolvedHoliday[] {
  const records = options?.holidayRecords ?? [];
  const nationalDates = getBrazilianNationalHolidays(year).map((h) => h.date);
  const customDates = records
    .filter((r) => !options?.barberId || r.barber_id === null || r.barber_id === options.barberId)
    .map((r) => (r.is_recurring ? `${year}-${r.holiday_date.slice(5, 10)}` : r.holiday_date.slice(0, 10)))
    .filter((d) => d.startsWith(`${year}-`));

  const allDates = Array.from(new Set([...nationalDates, ...customDates])).sort();
  const result: ResolvedHoliday[] = [];

  for (const dateStr of allDates) {
    const status = resolveHolidayStatus(dateStr, {
      ...options,
      // No painel queremos listar os nacionais mesmo quando autoBlockNational=false para mostrar que estão desativados
      autoBlockNational: true,
    });
    if (status) {
      const effectiveBlocked =
        status.source === 'national' && !status.record && options?.autoBlockNational === false
          ? false
          : status.isBlocked;
      result.push({
        ...status,
        isBlocked: effectiveBlocked,
      });
    }
  }

  return result;
}
