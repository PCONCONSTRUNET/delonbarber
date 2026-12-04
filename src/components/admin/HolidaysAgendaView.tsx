import { useEffect, useMemo, useState } from 'react';
import { format, parseISO } from 'date-fns';
import { ptBR } from 'date-fns/locale';
import {
  Calendar as CalendarIcon,
  CalendarOff,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Info,
  Plus,
  Scissors,
  Trash2,
} from 'lucide-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Calendar } from '@/components/ui/calendar';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useBarbers } from '@/hooks/useBarbers';
import { useHolidays } from '@/hooks/useHolidays';
import { ResolvedHoliday } from '@/lib/holidays';
import { cn } from '@/lib/utils';

interface HolidaysAgendaViewProps {
  fixedBarberId?: string;
  defaultBarberId?: string | null;
}

const GLOBAL_SCOPE = '__global__';

export function HolidaysAgendaView({
  fixedBarberId,
  defaultBarberId,
}: HolidaysAgendaViewProps) {
  const { barbers } = useBarbers();
  const [selectedScope, setSelectedScope] = useState<string>(
    fixedBarberId ?? (defaultBarberId || GLOBAL_SCOPE)
  );

  useEffect(() => {
    if (fixedBarberId) {
      setSelectedScope(fixedBarberId);
    } else if (defaultBarberId !== undefined) {
      setSelectedScope(defaultBarberId || GLOBAL_SCOPE);
    }
  }, [fixedBarberId, defaultBarberId]);

  const activeBarberId = fixedBarberId ?? (selectedScope === GLOBAL_SCOPE ? null : selectedScope);

  const {
    tableAvailable,
    autoBlockNational,
    getYearHolidays,
    resolveHoliday,
    toggleAutoBlockForBarber,
    setHolidayBlockedState,
    addCustomHoliday,
    deleteHolidayRecord,
  } = useHolidays(activeBarberId);

  const [year, setYear] = useState<number>(() => new Date().getFullYear());
  const [calendarMonth, setCalendarMonth] = useState<Date>(() => new Date());
  const [selectedDate, setSelectedDate] = useState<Date>(() => new Date());
  const [statusFilter, setStatusFilter] = useState<'all' | 'blocked' | 'released'>('all');
  const [showAddForm, setShowAddForm] = useState(false);
  const [newDate, setNewDate] = useState('');
  const [newName, setNewName] = useState('');
  const [isRecurring, setIsRecurring] = useState(true);
  const [submitting, setSubmitting] = useState(false);

  const yearHolidays = useMemo(() => getYearHolidays(year), [getYearHolidays, year]);

  const blockedCount = useMemo(
    () => yearHolidays.filter((h) => h.isBlocked).length,
    [yearHolidays]
  );
  const releasedCount = useMemo(
    () => yearHolidays.filter((h) => !h.isBlocked).length,
    [yearHolidays]
  );
  const customCount = useMemo(
    () => yearHolidays.filter((h) => h.source === 'custom').length,
    [yearHolidays]
  );

  const filteredHolidays = useMemo(() => {
    if (statusFilter === 'blocked') return yearHolidays.filter((h) => h.isBlocked);
    if (statusFilter === 'released') return yearHolidays.filter((h) => !h.isBlocked);
    return yearHolidays;
  }, [yearHolidays, statusFilter]);

  // Agrupa feriados por mês ("01".."12") para exibir estilo agendinha cronológica
  const holidaysByMonth = useMemo(() => {
    const groups = new Map<number, { label: string; items: ResolvedHoliday[] }>();
    for (const h of filteredHolidays) {
      const monthIndex = Number(h.date.slice(5, 7)) - 1;
      if (!groups.has(monthIndex)) {
        const monthDate = new Date(year, monthIndex, 1);
        groups.set(monthIndex, {
          label: format(monthDate, 'MMMM yyyy', { locale: ptBR }),
          items: [],
        });
      }
      groups.get(monthIndex)!.items.push(h);
    }
    return Array.from(groups.entries()).sort((a, b) => a[0] - b[0]);
  }, [filteredHolidays, year]);

  const selectedDateHoliday = useMemo(
    () => resolveHoliday(selectedDate),
    [resolveHoliday, selectedDate]
  );

  const handleYearChange = (nextYear: number) => {
    setYear(nextYear);
    setCalendarMonth(new Date(nextYear, calendarMonth.getMonth(), 1));
  };

  const handleMonthChange = (nextMonth: Date) => {
    setCalendarMonth(nextMonth);
    if (nextMonth.getFullYear() !== year) {
      setYear(nextMonth.getFullYear());
    }
  };

  const handleFocusHoliday = (holiday: ResolvedHoliday) => {
    const parsed = parseISO(holiday.date);
    setSelectedDate(parsed);
    setCalendarMonth(new Date(parsed.getFullYear(), parsed.getMonth(), 1));
  };

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newDate || !newName.trim()) return;
    setSubmitting(true);
    const ok = await addCustomHoliday({
      dateStr: newDate,
      name: newName,
      isRecurring,
      targetBarberId: activeBarberId,
    });
    if (ok) {
      const addedDate = parseISO(newDate);
      if (!Number.isNaN(addedDate.getTime())) {
        setYear(addedDate.getFullYear());
        setCalendarMonth(new Date(addedDate.getFullYear(), addedDate.getMonth(), 1));
        setSelectedDate(addedDate);
      }
      setNewDate('');
      setNewName('');
      setShowAddForm(false);
    }
    setSubmitting(false);
  };

  const activeMonthIndex = calendarMonth.getMonth();

  return (
    <div className="space-y-4">
      {/* Cabeçalho e Controles Principais */}
      <Card className="glass-effect border-border/60">
        <CardHeader className="pb-3">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-start gap-2.5">
              <div className="w-9 h-9 rounded-xl bg-orange-500/15 flex items-center justify-center shrink-0">
                <CalendarOff className="h-5 w-5 text-orange-500" />
              </div>
              <div>
                <CardTitle className="text-base sm:text-lg">Agenda de Feriados Automáticos</CardTitle>
                <CardDescription className="text-xs sm:text-sm mt-0.5">
                  Visualize no calendário e na agenda anual todos os bloqueios automáticos de feriados nacionais e cadastre feriados extras ou liberações pontuais.
                </CardDescription>
              </div>
            </div>

            {!fixedBarberId && barbers.length > 0 && (
              <Select value={selectedScope} onValueChange={setSelectedScope}>
                <SelectTrigger className="w-full sm:w-[220px]">
                  <Scissors className="h-3.5 w-3.5 mr-2 text-primary" />
                  <SelectValue placeholder="Escopo" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={GLOBAL_SCOPE}>Geral (toda barbearia)</SelectItem>
                  {barbers.map((barber) => (
                    <SelectItem key={barber.id} value={barber.id}>
                      {barber.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
          </div>
        </CardHeader>

        <CardContent className="space-y-3">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-3 rounded-xl bg-muted/40 border border-border/50">
            <div>
              <Label htmlFor="holidays-tab-autoblock" className="text-sm font-medium cursor-pointer">
                Bloqueio automático de feriados nacionais
              </Label>
              <p className="text-xs text-muted-foreground">
                Inclui todos os 13 feriados nacionais fixos e móveis (Carnaval, Sexta Santa, Páscoa, Corpus Christi, Natal, etc.).
              </p>
            </div>
            <div className="flex items-center gap-2 self-end sm:self-center">
              <span className="text-xs text-muted-foreground">
                {autoBlockNational ? 'Ativado' : 'Desativado'}
              </span>
              <Switch
                id="holidays-tab-autoblock"
                checked={autoBlockNational}
                disabled={!tableAvailable}
                onCheckedChange={(checked) => toggleAutoBlockForBarber(activeBarberId ?? null, checked)}
              />
            </div>
          </div>

          {!tableAvailable && (
            <div className="flex items-start gap-2 rounded-xl bg-orange-500/10 border border-orange-500/30 p-3 text-xs text-muted-foreground">
              <Info className="h-4 w-4 text-orange-500 shrink-0 mt-0.5" />
              <span>
                Os feriados nacionais já estão bloqueados automaticamente no agendamento. Para liberar exceções ou cadastrar feriados municipais, execute a migration{' '}
                <code className="px-1 py-0.5 rounded bg-black/30">20261203154500_auto_block_holidays.sql</code> no Supabase.
              </span>
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2">
            <Badge className="bg-orange-500/15 text-orange-400 border-orange-500/30 text-xs">
              {blockedCount} feriado(s) bloqueado(s) em {year}
            </Badge>
            {releasedCount > 0 && (
              <Badge className="bg-emerald-500/15 text-emerald-400 border-emerald-500/30 text-xs">
                {releasedCount} liberado(s) por exceção
              </Badge>
            )}
            {customCount > 0 && (
              <Badge variant="outline" className="text-xs">
                {customCount} municipal/extra
              </Badge>
            )}
          </div>
        </CardContent>
      </Card>

      {/* Agendinha Visual: Calendário + Lista Mensal */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        {/* Coluna Esquerda: Mini Agendinha / Calendário */}
        <Card className="glass-effect border-border/60 lg:col-span-5">
          <CardHeader className="pb-2">
            <CardTitle className="text-sm sm:text-base flex items-center gap-2">
              <CalendarIcon className="h-4 w-4 text-primary" />
              Calendário de Feriados
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            <Calendar
              mode="single"
              month={calendarMonth}
              onMonthChange={handleMonthChange}
              selected={selectedDate}
              onSelect={(d) => d && setSelectedDate(d)}
              locale={ptBR}
              modifiers={{
                holidayBlocked: (date) => {
                  const h = resolveHoliday(date);
                  return Boolean(h && h.isBlocked);
                },
                holidayReleased: (date) => {
                  const h = resolveHoliday(date);
                  return Boolean(h && !h.isBlocked);
                },
              }}
              modifiersClassNames={{
                holidayBlocked:
                  'bg-orange-500/20 text-orange-400 font-bold border border-orange-500/40',
                holidayReleased:
                  'bg-emerald-500/20 text-emerald-400 font-bold border border-emerald-500/40',
              }}
              className="rounded-xl border w-full flex justify-center"
            />

            <div className="flex flex-wrap items-center justify-center gap-3 text-[11px] text-muted-foreground pt-1">
              <span className="flex items-center gap-1.5">
                <span className="w-2.5 h-2.5 rounded-sm bg-orange-500/40 border border-orange-500" />
                Bloqueado
              </span>
              <span className="flex items-center gap-1.5">
                <span className="w-2.5 h-2.5 rounded-sm bg-emerald-500/40 border border-emerald-500" />
                Liberado (exceção)
              </span>
            </div>

            {/* Detalhe da data clicada no calendário */}
            <div className="rounded-xl border border-border/60 bg-muted/30 p-3 space-y-2">
              <p className="text-xs font-semibold capitalize text-foreground">
                {format(selectedDate, "EEEE, dd 'de' MMMM 'de' yyyy", { locale: ptBR })}
              </p>

              {selectedDateHoliday ? (
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-sm font-semibold">{selectedDateHoliday.name}</span>
                    <Badge variant="outline" className="text-[10px]">
                      {selectedDateHoliday.source === 'national' ? 'Nacional Automático' : 'Municipal / Extra'}
                    </Badge>
                    {selectedDateHoliday.isBlocked ? (
                      <Badge className="bg-orange-500/20 text-orange-400 border-orange-500/30 text-[10px]">
                        Bloqueado
                      </Badge>
                    ) : (
                      <Badge className="bg-emerald-500/20 text-emerald-400 border-emerald-500/30 text-[10px]">
                        Liberado
                      </Badge>
                    )}
                  </div>

                  {tableAvailable && (
                    <Button
                      type="button"
                      size="sm"
                      variant={selectedDateHoliday.isBlocked ? 'outline' : 'secondary'}
                      className="w-full h-8 text-xs"
                      onClick={() =>
                        setHolidayBlockedState({
                          dateStr: selectedDateHoliday.date,
                          name: selectedDateHoliday.name,
                          shouldBlock: !selectedDateHoliday.isBlocked,
                          source: selectedDateHoliday.source,
                          targetBarberId: activeBarberId,
                          isRecurring: selectedDateHoliday.record?.is_recurring ?? false,
                        })
                      }
                    >
                      {selectedDateHoliday.isBlocked ? (
                        <>
                          <CheckCircle2 className="h-3.5 w-3.5 mr-1.5 text-emerald-400" />
                          Liberar atendimento neste feriado
                        </>
                      ) : (
                        <>
                          <CalendarOff className="h-3.5 w-3.5 mr-1.5 text-orange-400" />
                          Bloquear este feriado novamente
                        </>
                      )}
                    </Button>
                  )}
                </div>
              ) : (
                <div className="space-y-2">
                  <p className="text-xs text-muted-foreground">
                    Nenhum feriado cadastrado nesta data.
                  </p>
                  {tableAvailable && (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="w-full h-8 text-xs"
                      onClick={() => {
                        setNewDate(format(selectedDate, 'yyyy-MM-dd'));
                        setShowAddForm(true);
                      }}
                    >
                      <Plus className="h-3.5 w-3.5 mr-1.5" />
                      Cadastrar feriado extra nesta data
                    </Button>
                  )}
                </div>
              )}
            </div>
          </CardContent>
        </Card>

        {/* Coluna Direita: Agenda Cronológica do Ano */}
        <Card className="glass-effect border-border/60 lg:col-span-7">
          <CardHeader className="pb-3">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="icon"
                  className="h-8 w-8"
                  onClick={() => handleYearChange(year - 1)}
                >
                  <ChevronLeft className="h-4 w-4" />
                </Button>
                <span className="text-sm font-bold px-2 tabular-nums">Agenda {year}</span>
                <Button
                  type="button"
                  variant="outline"
                  size="icon"
                  className="h-8 w-8"
                  onClick={() => handleYearChange(year + 1)}
                >
                  <ChevronRight className="h-4 w-4" />
                </Button>
              </div>

              <div className="flex items-center gap-2 flex-wrap">
                <Select value={statusFilter} onValueChange={(v) => setStatusFilter(v as typeof statusFilter)}>
                  <SelectTrigger className="h-8 text-xs w-[145px]">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">Todos ({yearHolidays.length})</SelectItem>
                    <SelectItem value="blocked">Bloqueados ({blockedCount})</SelectItem>
                    <SelectItem value="released">Liberados ({releasedCount})</SelectItem>
                  </SelectContent>
                </Select>

                <Button
                  type="button"
                  size="sm"
                  className="h-8 text-xs gap-1"
                  disabled={!tableAvailable}
                  onClick={() => setShowAddForm((v) => !v)}
                >
                  <Plus className="h-3.5 w-3.5" />
                  Feriado Extra
                </Button>
              </div>
            </div>
          </CardHeader>

          <CardContent className="space-y-3">
            {showAddForm && (
              <form onSubmit={handleAdd} className="rounded-xl border border-border/60 bg-muted/30 p-3 space-y-3">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <div className="space-y-1">
                    <Label htmlFor="agenda-holiday-date" className="text-xs">Data</Label>
                    <Input
                      id="agenda-holiday-date"
                      type="date"
                      value={newDate}
                      onChange={(e) => setNewDate(e.target.value)}
                      required
                      className="h-9 text-xs"
                    />
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="agenda-holiday-name" className="text-xs">Nome do Feriado</Label>
                    <Input
                      id="agenda-holiday-name"
                      value={newName}
                      onChange={(e) => setNewName(e.target.value)}
                      placeholder="Ex: Aniversário da Cidade"
                      required
                      className="h-9 text-xs"
                    />
                  </div>
                </div>

                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <div className="flex items-center gap-2">
                    <Switch
                      id="agenda-holiday-recurring"
                      checked={isRecurring}
                      onCheckedChange={setIsRecurring}
                    />
                    <Label htmlFor="agenda-holiday-recurring" className="text-xs text-muted-foreground cursor-pointer">
                      Repetir todos os anos
                    </Label>
                  </div>
                  <div className="flex gap-2">
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="h-8 text-xs"
                      onClick={() => setShowAddForm(false)}
                    >
                      Cancelar
                    </Button>
                    <Button type="submit" size="sm" className="h-8 text-xs" disabled={submitting}>
                      {submitting ? 'Salvando...' : 'Salvar Feriado'}
                    </Button>
                  </div>
                </div>
              </form>
            )}

            {holidaysByMonth.length === 0 ? (
              <p className="text-xs sm:text-sm text-muted-foreground text-center py-8">
                Nenhum feriado encontrado para o filtro selecionado em {year}.
              </p>
            ) : (
              <div className="space-y-4 max-h-[540px] overflow-y-auto pr-1">
                {holidaysByMonth.map(([monthIndex, group]) => (
                  <div key={monthIndex} className="space-y-1.5">
                    <div
                      className={cn(
                        'sticky top-0 z-10 px-2.5 py-1 rounded-md text-xs font-semibold capitalize backdrop-blur-sm border',
                        monthIndex === activeMonthIndex
                          ? 'bg-primary/15 text-primary border-primary/30'
                          : 'bg-background/90 text-muted-foreground border-border/50'
                      )}
                    >
                      {group.label}
                    </div>

                    <div className="space-y-1.5">
                      {group.items.map((h) => {
                        const parsed = parseISO(h.date);
                        const isSelected = format(selectedDate, 'yyyy-MM-dd') === h.date;
                        const isCustom = h.source === 'custom';

                        return (
                          <div
                            key={`${h.date}-${h.name}`}
                            onClick={() => handleFocusHoliday(h)}
                            className={cn(
                              'flex items-center justify-between gap-2.5 rounded-xl border px-3 py-2 text-xs transition-colors cursor-pointer',
                              isSelected
                                ? 'ring-1 ring-primary border-primary/60 bg-primary/10'
                                : h.isBlocked
                                  ? 'bg-orange-500/5 border-orange-500/20 hover:bg-orange-500/10'
                                  : 'bg-emerald-500/5 border-emerald-500/20 hover:bg-emerald-500/10'
                            )}
                          >
                            <div className="flex items-center gap-3 min-w-0 flex-1">
                              <div
                                className={cn(
                                  'w-10 h-10 rounded-lg flex flex-col items-center justify-center shrink-0 font-mono leading-tight border',
                                  h.isBlocked
                                    ? 'bg-orange-500/15 text-orange-400 border-orange-500/30'
                                    : 'bg-emerald-500/15 text-emerald-400 border-emerald-500/30'
                                )}
                              >
                                <span className="text-sm font-bold">{format(parsed, 'dd')}</span>
                                <span className="text-[10px] uppercase">{format(parsed, 'EEE', { locale: ptBR })}</span>
                              </div>

                              <div className="min-w-0 flex-1">
                                <div className="flex items-center gap-1.5 flex-wrap">
                                  <span className="font-semibold text-sm text-foreground truncate">
                                    {h.name}
                                  </span>
                                  <Badge variant="outline" className="text-[10px] px-1.5 py-0 h-4">
                                    {isCustom ? (h.record?.is_recurring ? 'Extra anual' : 'Extra') : 'Automático'}
                                  </Badge>
                                </div>
                                <p className="text-[11px] text-muted-foreground mt-0.5">
                                  {h.isBlocked
                                    ? 'Bloqueado automaticamente para clientes'
                                    : 'Liberado manualmente (exceção)'}
                                </p>
                              </div>
                            </div>

                            <div
                              className="flex items-center gap-1.5 shrink-0"
                              onClick={(e) => e.stopPropagation()}
                            >
                              {isCustom && h.record && tableAvailable && (
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="icon"
                                  className="h-7 w-7 text-muted-foreground hover:text-destructive"
                                  title="Remover feriado extra"
                                  onClick={() => deleteHolidayRecord(h.record!.id)}
                                >
                                  <Trash2 className="h-3.5 w-3.5" />
                                </Button>
                              )}
                              <Switch
                                checked={h.isBlocked}
                                disabled={!tableAvailable}
                                onCheckedChange={(checked) =>
                                  setHolidayBlockedState({
                                    dateStr: h.date,
                                    name: h.name,
                                    shouldBlock: checked,
                                    source: h.source,
                                    targetBarberId: activeBarberId,
                                    isRecurring: h.record?.is_recurring ?? false,
                                  })
                                }
                                aria-label={`Alternar bloqueio para ${h.name}`}
                              />
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
