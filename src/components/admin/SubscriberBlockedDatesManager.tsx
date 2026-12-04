import { useEffect, useState } from 'react';
import { format } from 'date-fns';
import { ptBR } from 'date-fns/locale';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Label } from '@/components/ui/label';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { AlertTriangle, Crown, Loader2, Save, Scissors, ShieldCheck, ShieldOff, Trash2 } from 'lucide-react';
import { useBarbers } from '@/hooks/useBarbers';
import { useSpecialScheduleRules } from '@/hooks/useSpecialScheduleRules';

interface SubscriberBlockedDatesManagerProps {
  fixedBarberId?: string;
  defaultBarberId?: string | null;
}

const GLOBAL_SCOPE = '__global__';

export function SubscriberBlockedDatesManager({
  fixedBarberId,
  defaultBarberId,
}: SubscriberBlockedDatesManagerProps) {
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
    blockedDates,
    backendConfigured,
    loading,
    upsertSubscriberBlockedDate,
    deleteSubscriberBlockedDate,
  } = useSpecialScheduleRules(activeBarberId);

  const [blockedDate, setBlockedDate] = useState(format(new Date(), 'yyyy-MM-dd'));
  const [actionMode, setActionMode] = useState<'block' | 'allow'>('block');
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);

  const selectedDateObj = blockedDate ? new Date(`${blockedDate}T12:00:00`) : null;
  const isWeekend =
    selectedDateObj && !Number.isNaN(selectedDateObj.getTime())
      ? selectedDateObj.getDay() === 0 || selectedDateObj.getDay() === 6
      : false;

  const scopedList = blockedDates.filter((item) =>
    fixedBarberId
      ? item.barber_id === fixedBarberId
      : activeBarberId
        ? item.barber_id === activeBarberId || item.barber_id === null
        : true
  );

  const handleSave = async () => {
    if (!blockedDate) return;
    setSaving(true);
    const ok = await upsertSubscriberBlockedDate({
      barberId: activeBarberId,
      blockedDate,
      isBlocked: actionMode === 'block',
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
            no SQL Editor do Supabase para ativar o bloqueio manual de assinantes em dias específicos.
          </AlertDescription>
        </Alert>
      )}

      <Alert className="border-primary/30 bg-primary/10">
        <Crown className="h-4 w-4 text-primary" />
        <AlertTitle className="text-xs sm:text-sm font-semibold">
          Bloqueio automático de Sábados e Domingos já está ativo
        </AlertTitle>
        <AlertDescription className="text-xs text-muted-foreground">
          Assinantes VIP já ficam impedidos de agendar aos sábados e domingos automaticamente. Use esta aba para bloquear assinantes manualmente em <strong>outros dias específicos</strong> (ex: sexta-feira movimentada) sem impedir clientes avulsos, ou para liberar pontualmente um sábado específico se precisar.
        </AlertDescription>
      </Alert>

      <Card className="glass-effect border-border/60">
        <CardHeader>
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <div className="flex items-center gap-2">
                <ShieldOff className="h-5 w-5 text-primary" />
                <CardTitle className="text-base sm:text-lg">
                  Bloquear ou Liberar Assinantes em Dia Específico
                </CardTitle>
              </div>
              <CardDescription className="text-xs sm:text-sm mt-1">
                Clientes sem pacote continuam podendo agendar normalmente nas datas bloqueadas apenas para assinantes.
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
              <Label htmlFor="vip-block-date">Data específica</Label>
              <Input
                id="vip-block-date"
                type="date"
                value={blockedDate}
                onChange={(e) => setBlockedDate(e.target.value)}
              />
              {selectedDateObj && !Number.isNaN(selectedDateObj.getTime()) && (
                <p className="text-xs text-muted-foreground capitalize">
                  {format(selectedDateObj, "EEEE, dd 'de' MMMM", { locale: ptBR })}
                  {isWeekend && (
                    <span className="normal-case text-amber-400">
                      {' '}
                      • Já bloqueado automaticamente por ser fim de semana
                    </span>
                  )}
                </p>
              )}
            </div>

            <div className="space-y-2">
              <Label>Regra para assinantes VIP</Label>
              <Select value={actionMode} onValueChange={(v) => setActionMode(v as 'block' | 'allow')}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="block">Bloquear assinantes nesta data</SelectItem>
                  <SelectItem value="allow">Liberar assinantes nesta data (exceção)</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>

          <div className="space-y-2">
            <Label htmlFor="vip-block-reason">Motivo / Observação (opcional)</Label>
            <Input
              id="vip-block-reason"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="Ex: Véspera de feriado, agenda só para avulsos..."
              maxLength={120}
            />
          </div>

          <div className="flex justify-end">
            <Button onClick={handleSave} disabled={saving || !blockedDate}>
              {saving ? (
                <>
                  <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                  Salvando...
                </>
              ) : (
                <>
                  <Save className="h-4 w-4 mr-2" />
                  {actionMode === 'block' ? 'Bloquear Assinantes na Data' : 'Liberar Assinantes na Data'}
                </>
              )}
            </Button>
          </div>
        </CardContent>
      </Card>

      <Card className="glass-effect border-border/60">
        <CardHeader className="pb-3">
          <CardTitle className="text-sm sm:text-base">
            Datas Configuradas Manualmente ({scopedList.length})
          </CardTitle>
        </CardHeader>
        <CardContent>
          {loading ? (
            <div className="flex justify-center py-6">
              <Loader2 className="h-5 w-5 animate-spin text-primary" />
            </div>
          ) : scopedList.length === 0 ? (
            <p className="text-xs sm:text-sm text-muted-foreground text-center py-6">
              Nenhuma data avulsa configurada para assinantes. Apenas o bloqueio automático de sábados e domingos está em vigor.
            </p>
          ) : (
            <div className="space-y-2.5">
              {scopedList.map((item) => {
                const dateObj = new Date(`${item.blocked_date}T12:00:00`);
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
                        {item.is_blocked ? (
                          <Badge variant="destructive" className="text-[11px] gap-1">
                            <ShieldOff className="h-3 w-3" />
                            Bloqueado p/ Assinantes
                          </Badge>
                        ) : (
                          <Badge className="bg-emerald-500/20 text-emerald-400 border-emerald-500/30 text-[11px] gap-1">
                            <ShieldCheck className="h-3 w-3" />
                            Liberado p/ Assinantes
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

                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-8 w-8 text-destructive hover:text-destructive self-end sm:self-center"
                      onClick={() => deleteSubscriberBlockedDate(item.id)}
                      title="Remover regra manual"
                    >
                      <Trash2 className="h-4 w-4" />
                    </Button>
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
