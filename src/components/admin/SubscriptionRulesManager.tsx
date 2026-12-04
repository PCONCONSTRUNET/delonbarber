import { useEffect, useState } from 'react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Label } from '@/components/ui/label';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Progress } from '@/components/ui/progress';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { AlertTriangle, CheckCircle2, Crown, Loader2, Save, Users, CalendarOff } from 'lucide-react';
import { useSubscriptionRules } from '@/hooks/useSubscriptionRules';

interface SubscriptionRulesManagerProps {
  onSaved?: () => void;
}

export function SubscriptionRulesManager({ onSaved }: SubscriptionRulesManagerProps) {
  const { availability, loading, saveRules } = useSubscriptionRules();
  const [limitEnabled, setLimitEnabled] = useState(false);
  const [maxActiveInput, setMaxActiveInput] = useState('12');
  const [fullMessage, setFullMessage] = useState('Sem vagas no momento');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!loading) {
      setLimitEnabled(availability.limitEnabled);
      setMaxActiveInput(
        availability.maxActiveSubscriptions !== null && availability.maxActiveSubscriptions !== undefined
          ? String(availability.maxActiveSubscriptions)
          : '12'
      );
      setFullMessage(availability.fullMessage || 'Sem vagas no momento');
    }
  }, [
    loading,
    availability.limitEnabled,
    availability.maxActiveSubscriptions,
    availability.fullMessage,
  ]);

  const parsedLimit = Number(maxActiveInput);
  const effectiveMax = Number.isFinite(parsedLimit) && parsedLimit >= 1 ? Math.floor(parsedLimit) : null;
  const occupancyPercent =
    limitEnabled && effectiveMax
      ? Math.min(100, Math.round((availability.activeCount / effectiveMax) * 100))
      : 0;

  const isDirty =
    limitEnabled !== availability.limitEnabled ||
    effectiveMax !== availability.maxActiveSubscriptions ||
    (fullMessage.trim() || 'Sem vagas no momento') !== availability.fullMessage;

  const handleSave = async () => {
    setSaving(true);
    const ok = await saveRules({
      limitEnabled,
      maxActiveSubscriptions: effectiveMax,
      fullMessage,
    });
    setSaving(false);
    if (ok) {
      onSaved?.();
    }
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center py-12">
        <Loader2 className="h-6 w-6 animate-spin text-primary" />
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {!availability.backendConfigured && (
        <Alert className="border-amber-500/40 bg-amber-500/10 text-amber-200">
          <AlertTriangle className="h-4 w-4 text-amber-400" />
          <AlertTitle className="text-sm font-semibold text-amber-300">
            Migração SQL pendente no Supabase
          </AlertTitle>
          <AlertDescription className="text-xs text-amber-200/90">
            Execute o arquivo{' '}
            <code className="px-1 py-0.5 rounded bg-black/30">
              supabase/migrations/20261204010000_subscription_limit_rules.sql
            </code>{' '}
            no SQL Editor do Supabase para ativar o limite geral de assinaturas e a contagem global segura.
          </AlertDescription>
        </Alert>
      )}

      {/* Ocupação atual */}
      <Card className="glass-effect border-border/60">
        <CardHeader className="pb-3">
          <div className="flex items-center justify-between gap-3 flex-wrap">
            <div className="flex items-center gap-2">
              <Users className="h-5 w-5 text-primary" />
              <CardTitle className="text-base sm:text-lg">Ocupação Atual de Assinaturas</CardTitle>
            </div>
            {limitEnabled && effectiveMax ? (
              availability.activeCount >= effectiveMax ? (
                <Badge variant="destructive" className="text-xs">
                  {fullMessage.trim() || 'Sem vagas no momento'}
                </Badge>
              ) : (
                <Badge className="bg-emerald-500/20 text-emerald-400 border-emerald-500/30 text-xs">
                  {Math.max(0, effectiveMax - availability.activeCount)} vaga(s) disponível(is)
                </Badge>
              )
            ) : (
              <Badge variant="secondary" className="text-xs">
                Sem limite ativo
              </Badge>
            )}
          </div>
          <CardDescription className="text-xs sm:text-sm">
            Considera todas as assinaturas com status ativo e dentro da validade em todos os pacotes.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="flex items-baseline justify-between">
            <div>
              <span className="text-2xl sm:text-3xl font-bold text-foreground">
                {availability.activeCount}
              </span>
              {limitEnabled && effectiveMax ? (
                <span className="text-sm text-muted-foreground ml-1.5">
                  de {effectiveMax} vagas preenchidas ({occupancyPercent}%)
                </span>
              ) : (
                <span className="text-sm text-muted-foreground ml-1.5">
                  assinatura(s) ativa(s) no momento
                </span>
              )}
            </div>
          </div>

          {limitEnabled && effectiveMax && (
            <Progress value={occupancyPercent} className="h-2.5" />
          )}
        </CardContent>
      </Card>

      {/* Configuração do Limite Geral */}
      <Card className="glass-effect border-border/60">
        <CardHeader>
          <div className="flex items-center gap-2">
            <Crown className="h-5 w-5 text-primary" />
            <CardTitle className="text-base sm:text-lg">Limite Geral de Assinaturas Ativas</CardTitle>
          </div>
          <CardDescription className="text-xs sm:text-sm">
            Quando o limite for atingido, novos clientes verão a mensagem de vagas esgotadas e não conseguirão assinar nenhum pacote até liberar uma vaga.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-5">
          <div className="flex items-center justify-between gap-4 p-3.5 rounded-xl bg-muted/40 border border-border/50">
            <div className="space-y-0.5">
              <Label htmlFor="subscription-limit-switch" className="text-sm font-medium cursor-pointer">
                Ativar limite de assinaturas ativas
              </Label>
              <p className="text-xs text-muted-foreground">
                Bloqueia novas assinaturas quando a quantidade ativa atingir o máximo configurado.
              </p>
            </div>
            <Switch
              id="subscription-limit-switch"
              checked={limitEnabled}
              onCheckedChange={setLimitEnabled}
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="space-y-2">
              <Label htmlFor="max-active-subscriptions">Máximo de assinaturas ativas</Label>
              <Input
                id="max-active-subscriptions"
                type="number"
                min={1}
                step={1}
                value={maxActiveInput}
                onChange={(e) => setMaxActiveInput(e.target.value)}
                placeholder="Ex: 12"
                disabled={!limitEnabled}
              />
              <p className="text-xs text-muted-foreground">
                Exemplo: com limite <strong>12</strong>, o 13º cliente verá a mensagem de sem vagas.
              </p>
            </div>

            <div className="space-y-2">
              <Label htmlFor="full-subscription-message">Mensagem quando não houver vagas</Label>
              <Input
                id="full-subscription-message"
                type="text"
                value={fullMessage}
                onChange={(e) => setFullMessage(e.target.value)}
                placeholder="Sem vagas no momento"
                maxLength={120}
                disabled={!limitEnabled}
              />
              <p className="text-xs text-muted-foreground">
                Exibida na página de pacotes VIP quando todas as vagas estiverem preenchidas.
              </p>
            </div>
          </div>

          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-2 border-t border-border/50">
            <div className="flex items-center gap-2 text-xs text-muted-foreground">
              <CheckCircle2 className="h-4 w-4 text-primary shrink-0" />
              <span>
                Regra também protegida no banco de dados contra compras simultâneas da última vaga.
              </span>
            </div>
            <Button
              onClick={handleSave}
              disabled={saving || (limitEnabled && (!effectiveMax || effectiveMax < 1))}
              className="w-full sm:w-auto"
            >
              {saving ? (
                <>
                  <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                  Salvando...
                </>
              ) : (
                <>
                  <Save className="h-4 w-4 mr-2" />
                  {isDirty ? 'Salvar Regras' : 'Salvar'}
                </>
              )}
            </Button>
          </div>
        </CardContent>
      </Card>

      {/* Resumo de regras vigentes para assinantes */}
      <Card className="glass-effect border-border/60">
        <CardHeader className="pb-2">
          <div className="flex items-center gap-2">
            <CalendarOff className="h-4 w-4 text-primary" />
            <CardTitle className="text-sm font-semibold">Regras de Agendamento para Assinantes VIP</CardTitle>
          </div>
        </CardHeader>
        <CardContent className="text-xs text-muted-foreground space-y-1.5">
          <p>
            • Sábados e domingos ficam bloqueados automaticamente para assinantes VIP (respeitando a configuração de segunda a sexta ou terça a sexta em Horários).
          </p>
          <p>
            • Feriados nacionais e personalizados também bloqueiam agendamentos automaticamente.
          </p>
          <p>
            • Você também pode bloquear assinantes manualmente em datas específicas ou liberar exceções na aba <strong>Agenda &gt; Bloq. VIP</strong>.
          </p>
        </CardContent>
      </Card>
    </div>
  );
}
