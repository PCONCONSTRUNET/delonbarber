import { useState } from 'react';
import { CalendarOff, ChevronLeft, ChevronRight, Plus, Trash2, Info } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Badge } from '@/components/ui/badge';
import { useHolidays } from '@/hooks/useHolidays';
import { cn } from '@/lib/utils';
import { format, parseISO } from 'date-fns';
import { ptBR } from 'date-fns/locale';

interface HolidaysManagerProps {
  targetBarberId?: string | null;
}

export function HolidaysManager({ targetBarberId = null }: HolidaysManagerProps) {
  const {
    tableAvailable,
    autoBlockNational,
    getYearHolidays,
    toggleAutoBlockForBarber,
    setHolidayBlockedState,
    addCustomHoliday,
    deleteHolidayRecord,
  } = useHolidays(targetBarberId);

  const [year, setYear] = useState<number>(() => new Date().getFullYear());
  const [showAddForm, setShowAddForm] = useState(false);
  const [newDate, setNewDate] = useState('');
  const [newName, setNewName] = useState('');
  const [isRecurring, setIsRecurring] = useState(true);
  const [submitting, setSubmitting] = useState(false);

  const yearHolidays = getYearHolidays(year);

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newDate || !newName.trim()) return;
    setSubmitting(true);
    const ok = await addCustomHoliday({
      dateStr: newDate,
      name: newName,
      isRecurring,
      targetBarberId,
    });
    if (ok) {
      setNewDate('');
      setNewName('');
      setShowAddForm(false);
    }
    setSubmitting(false);
  };

  return (
    <div className="rounded-xl border border-border bg-card p-3 sm:p-4 space-y-3 mt-4">
      {/* Header + Master Toggle */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-start gap-2.5">
          <div className="w-8 h-8 rounded-lg bg-orange-500/15 flex items-center justify-center shrink-0">
            <CalendarOff className="h-4 w-4 text-orange-500" />
          </div>
          <div>
            <h3 className="font-semibold text-sm">Feriados Automáticos</h3>
            <p className="text-[11px] text-muted-foreground">
              Bloqueia automaticamente feriados nacionais (fixos e móveis) e feriados locais.
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 self-end sm:self-center">
          <Label htmlFor="auto-block-holidays" className="text-xs text-muted-foreground cursor-pointer">
            {autoBlockNational ? 'Ativo' : 'Desativado'}
          </Label>
          <Switch
            id="auto-block-holidays"
            checked={autoBlockNational}
            disabled={!tableAvailable}
            onCheckedChange={(checked) => toggleAutoBlockForBarber(targetBarberId ?? null, checked)}
          />
        </div>
      </div>

      {!tableAvailable && (
        <div className="flex items-start gap-2 rounded-lg bg-orange-500/10 border border-orange-500/30 p-2.5 text-xs text-muted-foreground">
          <Info className="h-4 w-4 text-orange-500 shrink-0 mt-0.5" />
          <span>
            Os feriados nacionais já estão bloqueados automaticamente no agendamento. Para liberar exceções ou cadastrar feriados municipais, execute a SQL de feriados no Supabase.
          </span>
        </div>
      )}

      {/* Year navigation + Add custom holiday button */}
      <div className="flex items-center justify-between gap-2 pt-1 border-t border-border/50">
        <div className="flex items-center gap-1">
          <Button
            type="button"
            variant="outline"
            size="icon"
            className="h-7 w-7"
            onClick={() => setYear((y) => y - 1)}
          >
            <ChevronLeft className="h-3.5 w-3.5" />
          </Button>
          <span className="text-xs font-semibold px-2 tabular-nums">{year}</span>
          <Button
            type="button"
            variant="outline"
            size="icon"
            className="h-7 w-7"
            onClick={() => setYear((y) => y + 1)}
          >
            <ChevronRight className="h-3.5 w-3.5" />
          </Button>
        </div>

        <Button
          type="button"
          variant="outline"
          size="sm"
          className="h-8 text-xs gap-1"
          disabled={!tableAvailable}
          onClick={() => setShowAddForm((v) => !v)}
        >
          <Plus className="h-3.5 w-3.5" />
          Feriado Municipal / Extra
        </Button>
      </div>

      {/* Add Custom Holiday Form */}
      {showAddForm && (
        <form onSubmit={handleAdd} className="rounded-lg border border-border/60 bg-muted/30 p-3 space-y-3">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <div className="space-y-1">
              <Label htmlFor="holiday-date" className="text-xs">Data</Label>
              <Input
                id="holiday-date"
                type="date"
                value={newDate}
                onChange={(e) => setNewDate(e.target.value)}
                required
                className="h-9 text-xs"
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="holiday-name" className="text-xs">Nome do Feriado</Label>
              <Input
                id="holiday-name"
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                placeholder="Ex: Aniversário da Cidade"
                required
                className="h-9 text-xs"
              />
            </div>
          </div>

          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Switch
                id="holiday-recurring"
                checked={isRecurring}
                onCheckedChange={setIsRecurring}
              />
              <Label htmlFor="holiday-recurring" className="text-xs text-muted-foreground cursor-pointer">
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
                {submitting ? 'Salvando...' : 'Adicionar'}
              </Button>
            </div>
          </div>
        </form>
      )}

      {/* Holidays List */}
      <div className="space-y-1.5 max-h-[280px] overflow-y-auto pr-1">
        {yearHolidays.map((h) => {
          const parsed = parseISO(h.date);
          const dateLabel = format(parsed, "dd/MM (EEE)", { locale: ptBR });
          const isCustom = h.source === 'custom';

          return (
            <div
              key={`${h.date}-${h.name}`}
              className={cn(
                'flex items-center justify-between gap-2 rounded-lg border px-2.5 py-2 text-xs transition-colors',
                h.isBlocked
                  ? 'bg-orange-500/5 border-orange-500/20'
                  : 'bg-muted/20 border-border/50 opacity-75'
              )}
            >
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5 flex-wrap">
                  <span className="font-mono font-semibold text-foreground">{dateLabel}</span>
                  <span className="font-medium truncate">{h.name}</span>
                  {isCustom && (
                    <Badge variant="outline" className="text-[10px] px-1.5 py-0 h-4">
                      {h.record?.is_recurring ? 'Anual' : 'Local'}
                    </Badge>
                  )}
                </div>
                <p className="text-[10px] text-muted-foreground">
                  {h.isBlocked ? 'Atendimento bloqueado' : 'Atendimento liberado (exceção)'}
                </p>
              </div>

              <div className="flex items-center gap-1.5 shrink-0">
                {isCustom && h.record && tableAvailable && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="h-7 w-7 text-muted-foreground hover:text-destructive"
                    title="Remover feriado personalizado"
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
                      targetBarberId,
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
  );
}
