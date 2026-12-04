import { useEffect, useState } from 'react';
import { format } from 'date-fns';
import { ptBR } from 'date-fns/locale';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Label } from '@/components/ui/label';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { AlertTriangle, CalendarClock, Coffee, Loader2, Pencil, Save, Scissors, Trash2 } from 'lucide-react';
import { useBarbers } from '@/hooks/useBarbers';
import { useBusinessHours } from '@/hooks/useAppointments';
import { useHolidays } from '@/hooks/useHolidays';
import { CustomDayScheduleRow, useSpecialScheduleRules } from '@/hooks/useSpecialScheduleRules';

interface SpecialScheduleManagerProps {
  fixedBarberId?: string;
  defaultBarberId?: string | null;
}

const GLOBAL_SCOPE = '__global__';

export function SpecialScheduleManager({
  fixedBarberId,
  defaultBarberId,
}: SpecialScheduleManagerProps) {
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
    customSchedules,
    backendConfigured,
    loading,
    upsertCustomSchedule,
    deleteCustomSchedule,
  } = useSpecialScheduleRules(activeBarberId);
  const { businessHours: weeklyHours } = useBusinessHours(activeBarberId);
  const { getBlockedHoliday } = useHolidays(activeBarberId);

  const [scheduleDate, setScheduleDate] = useState(format(new Date(), 'yyyy-MM-dd'));
  const [isOpen, setIsOpen] = useState(true);
  const [openTime, setOpenTime] = useState('09:00');
  const [closeTime, setCloseTime] = useState('18:00');
  const [hasLunch, setHasLunch] = useState(false);
  const [lunchStart, setLunchStart] = useState('12:00');
  const [lunchEnd, setLunchEnd] = useState('13:00');
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);

  const selectedDateObj = scheduleDate ? new Date(`${scheduleDate}T12:00:00`) : null;
  const blockedHoliday = selectedDateObj && !Number.isNaN(selectedDateObj.getTime())
    ? getBlockedHoliday(selectedDateObj)
    : null;

  const weeklyDefaultForDate = selectedDateObj && !Number.isNaN(selectedDateObj.getTime())
    ? weeklyHours.find((bh) => bh.day_of_week === selectedDateObj.getDay())
    : undefined;

  const scopedList = customSchedules.filter((item) =>
    fixedBarberId
      ? item.barber_id === fixedBarberId
      : activeBarberId
        ? item.barber_id === activeBarberId || item.barber_id === null
        : true
  );

  const handleLoadIntoForm = (item: CustomDayScheduleRow) => {
    setScheduleDate(item.schedule_date);
    setIsOpen(item.is_open);
    setOpenTime(item.open_time.slice(0, 5));
    setCloseTime(item.close_time.slice(0, 5));
    const lunch = Boolean(item.lunch_start && item.lunch_end);
    setHasLunch(lunch);
    if (item.lunch_start && item.lunch_end) {
      setLunchStart(item.lunch_start.slice(0, 5));
      setLunchEnd(item.lunch_end.slice(0, 5));
    }
    setReason(item.reason || '');
    if (!fixedBarberId) {
      setSelectedScope(item.barber_id || GLOBAL_SCOPE);
    }
  };

  const handleSave = async () => {
    if (!scheduleDate) return;
    setSaving(true);
    const ok = await upsertCustomSchedule({
      barberId: activeBarberId,
      scheduleDate,
      isOpen,
      openTime,
      closeTime,
      lunchStart: hasLunch ? lunchStart : null,
      lunchEnd: hasLunch ? lunchEnd : null,
      reason,
    });
    setSaving(false);
    if (ok) {
      setReason('');
    }
  };

  const getBarberName = (barberId: string | null) => {
    if (!barberId) return 'Geral (toda barbearia)';
    return barbers.find((b) => b.id === barberId)?.name || 'Barbeiro';
  };

  return (
    <div className="space-y-4">
      {!backendConfigured && (
        <Alert className="border-amber-500/40 bg-amber-500/10 text-amber-200">
          <AlertTriangle className="h-4 w-4 text-amber-400" />
          <AlertTitle className="text-sm font-semibold text-amber-300">
            Migração SQL pendente no Supabase
          </AlertTitle>
          <AlertDescription className="text-xs text-amber-200/90">
            Execute o arquivo{' '}
            <code className="px-1 py-0.5 rounded bg-black/30">
              supabase/migrations/20261204020000_special_days_and_subscriber_blocks.sql
            </code>{' '}
            no SQL Editor do Supabase para ativar o atendimento personalizado por data específica.
          </AlertDescription>
        </Alert>
      )}

      <Card className="glass-effect border-border/60">
        <CardHeader>
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <div className="flex items-center gap-2">
                <CalendarClock className="h-5 w-5 text-primary" />
                <CardTitle className="text-base sm:text-lg">Atendimento Personalizado por Data</CardTitle>
              </div>
              <CardDescription className="text-xs sm:text-sm mt-1">
                Defina horários especiais para uma data específica (ex: abrir em uma segunda-feira, atender até mais tarde ou fazer meio período). Vale apenas para o dia escolhido sem alterar a grade fixa da semana.
              </CardDescription>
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

        <CardContent className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="space-y-2">
              <Label htmlFor="custom-schedule-date">Data específica</Label>
              <Input
                id="custom-schedule-date"
                type="date"
                value={scheduleDate}
                onChange={(e) => setScheduleDate(e.target.value)}
              />
              {selectedDateObj && !Number.isNaN(selectedDateObj.getTime()) && (
                <p className="text-xs text-muted-foreground capitalize">
                  {format(selectedDateObj, "EEEE, dd 'de' MMMM", { locale: ptBR })}
                  {weeklyDefaultForDate && (
                    <span className="normal-case">
                      {' '}
                      • Padrão semanal:{' '}
                      {weeklyDefaultForDate.is_open
                        ? `${weeklyDefaultForDate.open_time.slice(0, 5)} às ${weeklyDefaultForDate.close_time.slice(0, 5)}`
                        : 'Fechado'}
                    </span>
                  )}
                </p>
              )}
            </div>

            <div className="space-y-2">
              <Label htmlFor="custom-schedule-reason">Descrição / Motivo (opcional)</Label>
              <Input
                id="custom-schedule-reason"
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                placeholder="Ex: Horário especial, abertura extra, véspera..."
                maxLength={100}
              />
            </div>
          </div>

          {blockedHoliday && isOpen && (
            <Alert className="border-amber-500/40 bg-amber-500/10">
              <AlertTriangle className="h-4 w-4 text-amber-400" />
              <AlertDescription className="text-xs text-amber-200">
                Esta data está marcada como feriado bloqueado (<strong>{blockedHoliday.name}</strong>). Se desejar atender nesse feriado, libere-o também na aba <strong>Horários &gt; Feriados</strong>.
              </AlertDescription>
            </Alert>
          )}

          <div className="flex items-center justify-between gap-4 p-3.5 rounded-xl bg-muted/40 border border-border/50">
            <div>
              <Label htmlFor="custom-day-open-switch" className="text-sm font-medium cursor-pointer">
                Haverá atendimento nesta data
              </Label>
              <p className="text-xs text-muted-foreground">
                Ative para definir horário especial ou desative para fechar excepcionalmente neste dia.
              </p>
            </div>
            <Switch
              id="custom-day-open-switch"
              checked={isOpen}
              onCheckedChange={setIsOpen}
            />
          </div>

          {isOpen && (
            <div className="space-y-4 p-4 rounded-xl bg-muted/25 border border-border/50">
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <Label htmlFor="custom-open-time" className="text-xs">Abre às</Label>
                  <Input
                    id="custom-open-time"
                    type="time"
                    value={openTime}
                    onChange={(e) => setOpenTime(e.target.value)}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="custom-close-time" className="text-xs">Fecha às</Label>
                  <Input
                    id="custom-close-time"
                    type="time"
                    value={closeTime}
                    onChange={(e) => setCloseTime(e.target.value)}
                  />
                </div>
              </div>

              <div className="flex items-center justify-between gap-3 pt-2 border-t border-border/40">
                <div className="flex items-center gap-2">
                  <Coffee className="h-4 w-4 text-muted-foreground" />
                  <Label htmlFor="custom-lunch-switch" className="text-xs sm:text-sm cursor-pointer">
                    Terá intervalo de almoço neste dia
                  </Label>
                </div>
                <Switch
                  id="custom-lunch-switch"
                  checked={hasLunch}
                  onCheckedChange={setHasLunch}
                />
              </div>

              {hasLunch && (
                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-1.5">
                    <Label htmlFor="custom-lunch-start" className="text-xs">Início do intervalo</Label>
                    <Input
                      id="custom-lunch-start"
                      type="time"
                      value={lunchStart}
                      onChange={(e) => setLunchStart(e.target.value)}
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="custom-lunch-end" className="text-xs">Fim do intervalo</Label>
                    <Input
                      id="custom-lunch-end"
                      type="time"
                      value={lunchEnd}
                      onChange={(e) => setLunchEnd(e.target.value)}
                    />
                  </div>
                </div>
              )}
            </div>
          )}

          <div className="flex justify-end">
            <Button onClick={handleSave} disabled={saving || !scheduleDate}>
              {saving ? (
                <>
                  <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                  Salvando...
                </>
              ) : (
                <>
                  <Save className="h-4 w-4 mr-2" />
                  Salvar Atendimento Personalizado
                </>
              )}
            </Button>
          </div>
        </CardContent>
      </Card>

      {/* Lista de dias configurados */}
      <Card className="glass-effect border-border/60">
        <CardHeader className="pb-3">
          <CardTitle className="text-sm sm:text-base">
            Datas Personalizadas Configuradas ({scopedList.length})
          </CardTitle>
        </CardHeader>
        <CardContent>
          {loading ? (
            <div className="flex justify-center py-6">
              <Loader2 className="h-5 w-5 animate-spin text-primary" />
            </div>
          ) : scopedList.length === 0 ? (
            <p className="text-xs sm:text-sm text-muted-foreground text-center py-6">
              Nenhuma data com horário personalizado configurada ainda.
            </p>
          ) : (
            <div className="space-y-2.5">
              {scopedList.map((item) => {
                const dateObj = new Date(`${item.schedule_date}T12:00:00`);
                return (
                  <div
                    key={item.id}
                    className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 p-3 rounded-xl bg-muted/35 border border-border/50"
                  >
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-semibold text-sm capitalize">
                          {format(dateObj, 'dd/MM/yyyy (EEEE)', { locale: ptBR })}
                        </span>
                        {item.is_open ? (
                          <Badge className="bg-emerald-500/20 text-emerald-400 border-emerald-500/30 text-[11px]">
                            {item.open_time.slice(0, 5)} – {item.close_time.slice(0, 5)}
                          </Badge>
                        ) : (
                          <Badge variant="destructive" className="text-[11px]">
                            Fechado
                          </Badge>
                        )}
                        {item.is_open && item.lunch_start && item.lunch_end && (
                          <Badge variant="secondary" className="text-[11px]">
                            Almoço {item.lunch_start.slice(0, 5)}–{item.lunch_end.slice(0, 5)}
                          </Badge>
                        )}
                        {!fixedBarberId && (
                          <Badge variant="outline" className="text-[11px]">
                            {getBarberName(item.barber_id)}
                          </Badge>
                        )}
                      </div>
                      {item.reason && (
                        <p className="text-xs text-muted-foreground">{item.reason}</p>
                      )}
                    </div>

                    <div className="flex items-center gap-1.5 self-end sm:self-center">
                      <Button
                        variant="ghost"
                        size="sm"
                        className="h-8 px-2.5 text-xs"
                        onClick={() => handleLoadIntoForm(item)}
                      >
                        <Pencil className="h-3.5 w-3.5 mr-1" />
                        Editar
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-8 w-8 text-destructive hover:text-destructive"
                        onClick={() => deleteCustomSchedule(item.id)}
                        title="Remover dia personalizado"
                      >
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
