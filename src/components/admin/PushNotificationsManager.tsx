import { useEffect, useState } from 'react';
import { format } from 'date-fns';
import { ptBR } from 'date-fns/locale';
import {
  AlertTriangle,
  BellRing,
  Clock,
  Loader2,
  Megaphone,
  Save,
  Send,
  ShieldCheck,
  Smartphone,
  Users,
} from 'lucide-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Label } from '@/components/ui/label';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Switch } from '@/components/ui/switch';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { PushToggle } from '@/components/push/PushToggle';
import {
  DEFAULT_PUSH_SETTINGS_FORM,
  PushSettingsFormState,
  usePushNotificationSettings,
} from '@/hooks/usePushNotificationSettings';

const TARGET_URL_OPTIONS = [
  { value: '/agendar', label: 'Tela de Agendamento (/agendar)' },
  { value: '/pacotes', label: 'Pacotes VIP (/pacotes)' },
  { value: '/servicos', label: 'Lista de Serviços (/servicos)' },
  { value: '/cliente', label: 'Área do Cliente (/cliente)' },
];

export function PushNotificationsManager() {
  const {
    settings,
    logs,
    counts,
    backendConfigured,
    loading,
    saveSettings,
    sendClientBroadcast,
  } = usePushNotificationSettings();

  const [form, setForm] = useState<PushSettingsFormState>(DEFAULT_PUSH_SETTINGS_FORM);
  const [savingSettings, setSavingSettings] = useState(false);

  const [broadcastTitle, setBroadcastTitle] = useState('');
  const [broadcastMessage, setBroadcastMessage] = useState('');
  const [broadcastUrl, setBroadcastUrl] = useState('/agendar');
  const [sendingBroadcast, setSendingBroadcast] = useState(false);

  useEffect(() => {
    if (!loading) {
      setForm(settings);
    }
  }, [loading, settings]);

  const handleSaveSettings = async () => {
    setSavingSettings(true);
    await saveSettings(form);
    setSavingSettings(false);
  };

  const handleSendBroadcast = async (e: React.FormEvent) => {
    e.preventDefault();
    setSendingBroadcast(true);
    const ok = await sendClientBroadcast({
      title: broadcastTitle,
      message: broadcastMessage,
      url: broadcastUrl,
    });
    if (ok) {
      setBroadcastTitle('');
      setBroadcastMessage('');
    }
    setSendingBroadcast(false);
  };

  const reminderPreview = (form.reminder_message_template || DEFAULT_PUSH_SETTINGS_FORM.reminder_message_template)
    .replace('{horario}', '15:00')
    .replace('{barbeiro_em}', ' com o barbeiro')
    .replace('{barbeiro}', 'o barbeiro')
    .replace('{cliente}', 'João');

  if (loading) {
    return (
      <div className="flex items-center justify-center py-12">
        <Loader2 className="h-6 w-6 animate-spin text-primary" />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="font-display text-2xl md:text-3xl font-bold">Notificações Push</h1>
        <p className="text-xs sm:text-sm text-muted-foreground mt-1">
          Controle quais avisos automáticos o OneSignal envia para Admin e Clientes, ative o lembrete 1 hora antes e envie promoções para todos os clientes.
        </p>
      </div>

      {!backendConfigured && (
        <Alert className="border-amber-500/40 bg-amber-500/10 text-amber-200">
          <AlertTriangle className="h-4 w-4 text-amber-400" />
          <AlertTitle className="text-sm font-semibold text-amber-300">
            Migração SQL pendente no Supabase
          </AlertTitle>
          <AlertDescription className="text-xs text-amber-200/90">
            Execute o arquivo{' '}
            <code className="px-1 py-0.5 rounded bg-black/30">
              supabase/migrations/20261204030000_push_notifications_settings_and_reminder.sql
            </code>{' '}
            no SQL Editor do Supabase para salvar as regras e ativar o lembrete automático 1h antes via cron.
          </AlertDescription>
        </Alert>
      )}

      {/* Resumo de Dispositivos Inscritos + Push neste aparelho */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <Card className="glass-effect border-border/60">
          <CardContent className="pt-5 flex items-center justify-between">
            <div>
              <p className="text-xs text-muted-foreground">Clientes inscritos</p>
              <p className="text-2xl font-bold mt-1">{counts.client}</p>
              <p className="text-[11px] text-muted-foreground mt-0.5">dispositivo(s) ativos</p>
            </div>
            <div className="w-10 h-10 rounded-xl bg-primary/15 flex items-center justify-center">
              <Users className="h-5 w-5 text-primary" />
            </div>
          </CardContent>
        </Card>

        <Card className="glass-effect border-border/60">
          <CardContent className="pt-5 flex items-center justify-between">
            <div>
              <p className="text-xs text-muted-foreground">Admin / Barbeiros</p>
              <p className="text-2xl font-bold mt-1">{counts.admin + counts.barber}</p>
              <p className="text-[11px] text-muted-foreground mt-0.5">
                {counts.admin} admin · {counts.barber} barbeiro(s)
              </p>
            </div>
            <div className="w-10 h-10 rounded-xl bg-emerald-500/15 flex items-center justify-center">
              <Smartphone className="h-5 w-5 text-emerald-400" />
            </div>
          </CardContent>
        </Card>

        <Card className="glass-effect border-border/60">
          <CardContent className="pt-5 space-y-2">
            <p className="text-xs text-muted-foreground">Este aparelho (Admin)</p>
            <PushToggle role="admin" variant="compact" />
          </CardContent>
        </Card>
      </div>

      {/* Envio Personalizado Somente para Todos os Clientes */}
      <Card className="glass-effect border-primary/30">
        <CardHeader>
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Megaphone className="h-5 w-5 text-primary" />
              <CardTitle className="text-base sm:text-lg">
                Enviar Notificação Personalizada para Clientes
              </CardTitle>
            </div>
            <Badge variant="outline" className="w-fit text-xs">
              Somente Clientes ({counts.client} ativo{counts.client === 1 ? '' : 's'})
            </Badge>
          </div>
          <CardDescription className="text-xs sm:text-sm">
            Ideal para avisar promoções do dia, horários vagos ou recados importantes para todos os celulares/navegadores de clientes inscritos. Não envia para o painel admin.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <form onSubmit={handleSendBroadcast} className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-2">
                <Label htmlFor="broadcast-title">Título da notificação</Label>
                <Input
                  id="broadcast-title"
                  value={broadcastTitle}
                  onChange={(e) => setBroadcastTitle(e.target.value)}
                  placeholder="Ex: 🔥 Promoção hoje na barbearia!"
                  maxLength={80}
                  required
                />
              </div>

              <div className="space-y-2">
                <Label>Ao clicar na notificação, abrir</Label>
                <Select value={broadcastUrl} onValueChange={setBroadcastUrl}>
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {TARGET_URL_OPTIONS.map((opt) => (
                      <SelectItem key={opt.value} value={opt.value}>
                        {opt.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>

            <div className="space-y-2">
              <Label htmlFor="broadcast-message">Mensagem para os clientes</Label>
              <Textarea
                id="broadcast-message"
                value={broadcastMessage}
                onChange={(e) => setBroadcastMessage(e.target.value)}
                placeholder="Ex: Hoje temos promoções especiais em corte e barba! Aproveite e garanta seu horário pelo app."
                rows={3}
                maxLength={240}
                required
              />
            </div>

            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="text-xs w-fit"
                onClick={() => {
                  setBroadcastTitle('🔥 Promoção hoje na barbearia!');
                  setBroadcastMessage('Hoje temos promoções especiais na barbearia. Garanta já o seu horário!');
                }}
              >
                Usar modelo de promoção
              </Button>

              <Button
                type="submit"
                disabled={sendingBroadcast || !broadcastTitle.trim() || !broadcastMessage.trim()}
              >
                {sendingBroadcast ? (
                  <>
                    <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                    Enviando...
                  </>
                ) : (
                  <>
                    <Send className="h-4 w-4 mr-2" />
                    Enviar para Todos os Clientes
                  </>
                )}
              </Button>
            </div>
          </form>

          {logs.length > 0 && (
            <div className="pt-4 border-t border-border/50 space-y-2">
              <p className="text-xs font-semibold text-muted-foreground">Últimos envios para clientes</p>
              <div className="space-y-2 max-h-48 overflow-y-auto pr-1">
                {logs.map((log) => (
                  <div
                    key={log.id}
                    className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 p-2.5 rounded-xl bg-muted/35 border border-border/50 text-xs"
                  >
                    <div className="min-w-0">
                      <p className="font-semibold text-foreground truncate">{log.title}</p>
                      <p className="text-muted-foreground truncate">{log.message}</p>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <Badge variant="secondary" className="text-[11px]">
                        {log.sent_count} disp.
                      </Badge>
                      <span className="text-[11px] text-muted-foreground">
                        {format(new Date(log.created_at), 'dd/MM HH:mm', { locale: ptBR })}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Configurações Automáticas (Admin vs Clientes) */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {/* Bloco Admin / Barbearia */}
        <Card className="glass-effect border-border/60">
          <CardHeader>
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <ShieldCheck className="h-5 w-5 text-primary" />
                <CardTitle className="text-base sm:text-lg">Notificações para Admin</CardTitle>
              </div>
              <Switch
                checked={form.admin_enabled}
                onCheckedChange={(checked) => setForm((prev) => ({ ...prev, admin_enabled: checked }))}
                aria-label="Ativar notificações para Admin"
              />
            </div>
            <CardDescription className="text-xs">
              Controla os alertas enviados aos dispositivos do administrador e barbeiros.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="flex items-center justify-between gap-3 p-3 rounded-xl bg-muted/35 border border-border/50">
              <div>
                <Label htmlFor="admin-new-apt" className="text-sm font-medium cursor-pointer">
                  Novo agendamento criado
                </Label>
                <p className="text-xs text-muted-foreground">
                  Avisa quando um cliente marcar um horário.
                </p>
              </div>
              <Switch
                id="admin-new-apt"
                disabled={!form.admin_enabled}
                checked={form.admin_new_appointment}
                onCheckedChange={(checked) =>
                  setForm((prev) => ({ ...prev, admin_new_appointment: checked }))
                }
              />
            </div>

            <div className="flex items-center justify-between gap-3 p-3 rounded-xl bg-muted/35 border border-border/50">
              <div>
                <Label htmlFor="admin-cancel-apt" className="text-sm font-medium cursor-pointer">
                  Agendamento cancelado
                </Label>
                <p className="text-xs text-muted-foreground">
                  Avisa quando um horário for cancelado pelo cliente ou no painel.
                </p>
              </div>
              <Switch
                id="admin-cancel-apt"
                disabled={!form.admin_enabled}
                checked={form.admin_cancelled_appointment}
                onCheckedChange={(checked) =>
                  setForm((prev) => ({ ...prev, admin_cancelled_appointment: checked }))
                }
              />
            </div>

            <div className="flex items-center justify-between gap-3 p-3 rounded-xl bg-muted/35 border border-border/50">
              <div>
                <Label htmlFor="admin-payment" className="text-sm font-medium cursor-pointer">
                  Pagamento confirmado
                </Label>
                <p className="text-xs text-muted-foreground">
                  Avisa ao registrar um pagamento como pago.
                </p>
              </div>
              <Switch
                id="admin-payment"
                disabled={!form.admin_enabled}
                checked={form.admin_payment_confirmed}
                onCheckedChange={(checked) =>
                  setForm((prev) => ({ ...prev, admin_payment_confirmed: checked }))
                }
              />
            </div>
          </CardContent>
        </Card>

        {/* Bloco Clientes + Lembrete 1h antes */}
        <Card className="glass-effect border-border/60">
          <CardHeader>
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <BellRing className="h-5 w-5 text-primary" />
                <CardTitle className="text-base sm:text-lg">Notificações para Clientes</CardTitle>
              </div>
              <Switch
                checked={form.client_enabled}
                onCheckedChange={(checked) => setForm((prev) => ({ ...prev, client_enabled: checked }))}
                aria-label="Ativar notificações para Clientes"
              />
            </div>
            <CardDescription className="text-xs">
              Controla lembretes e avisos automáticos enviados ao celular/navegador do cliente.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            {/* Lembrete automático 1 hora antes */}
            <div className="p-3.5 rounded-xl bg-primary/10 border border-primary/30 space-y-3">
              <div className="flex items-center justify-between gap-3">
                <div className="flex items-start gap-2">
                  <Clock className="h-4 w-4 text-primary mt-0.5 shrink-0" />
                  <div>
                    <Label htmlFor="client-reminder-1h" className="text-sm font-semibold cursor-pointer">
                      Lembrete automático antes do horário
                    </Label>
                    <p className="text-xs text-muted-foreground">
                      Padrão: <strong>1 hora antes</strong> (ex.: agendou às 15:00, recebe push às 14:00).
                    </p>
                  </div>
                </div>
                <Switch
                  id="client-reminder-1h"
                  disabled={!form.client_enabled}
                  checked={form.client_reminder_1h}
                  onCheckedChange={(checked) =>
                    setForm((prev) => ({ ...prev, client_reminder_1h: checked }))
                  }
                />
              </div>

              {form.client_reminder_1h && (
                <div className="space-y-3 pt-2 border-t border-primary/20">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    <div className="space-y-1">
                      <Label htmlFor="reminder-minutes" className="text-xs">
                        Antecedência (minutos)
                      </Label>
                      <Input
                        id="reminder-minutes"
                        type="number"
                        min={10}
                        max={180}
                        step={5}
                        disabled={!form.client_enabled}
                        value={form.reminder_minutes_before}
                        onChange={(e) =>
                          setForm((prev) => ({
                            ...prev,
                            reminder_minutes_before: Number(e.target.value) || 60,
                          }))
                        }
                      />
                    </div>
                    <div className="space-y-1">
                      <Label htmlFor="reminder-title" className="text-xs">
                        Título do lembrete
                      </Label>
                      <Input
                        id="reminder-title"
                        disabled={!form.client_enabled}
                        value={form.reminder_title}
                        onChange={(e) =>
                          setForm((prev) => ({ ...prev, reminder_title: e.target.value }))
                        }
                      />
                    </div>
                  </div>

                  <div className="space-y-1">
                    <Label htmlFor="reminder-template" className="text-xs">
                      Mensagem automática
                    </Label>
                    <Input
                      id="reminder-template"
                      disabled={!form.client_enabled}
                      value={form.reminder_message_template}
                      onChange={(e) =>
                        setForm((prev) => ({
                          ...prev,
                          reminder_message_template: e.target.value,
                        }))
                      }
                    />
                    <p className="text-[11px] text-muted-foreground">
                      Tags disponíveis: <code>{'{horario}'}</code>, <code>{'{barbeiro_em}'}</code>,{' '}
                      <code>{'{cliente}'}</code> · Prévia: <em>"{reminderPreview}"</em>
                    </p>
                  </div>
                </div>
              )}
            </div>

            <div className="flex items-center justify-between gap-3 p-3 rounded-xl bg-muted/35 border border-border/50">
              <div>
                <Label htmlFor="client-confirmed" className="text-sm font-medium cursor-pointer">
                  Agendamento confirmado
                </Label>
                <p className="text-xs text-muted-foreground">
                  Avisa o cliente com confirmação assim que o horário é agendado ou confirmado.
                </p>
              </div>
              <Switch
                id="client-confirmed"
                disabled={!form.client_enabled}
                checked={form.client_appointment_confirmed}
                onCheckedChange={(checked) =>
                  setForm((prev) => ({ ...prev, client_appointment_confirmed: checked }))
                }
              />
            </div>

            <div className="flex items-center justify-between gap-3 p-3 rounded-xl bg-muted/35 border border-border/50">
              <div>
                <Label htmlFor="client-cancel" className="text-sm font-medium cursor-pointer">
                  Agendamento cancelado
                </Label>
                <p className="text-xs text-muted-foreground">
                  Avisa o cliente se o horário for cancelado pelo painel.
                </p>
              </div>
              <Switch
                id="client-cancel"
                disabled={!form.client_enabled}
                checked={form.client_appointment_cancelled}
                onCheckedChange={(checked) =>
                  setForm((prev) => ({ ...prev, client_appointment_cancelled: checked }))
                }
              />
            </div>

            <div className="flex items-center justify-between gap-3 p-3 rounded-xl bg-muted/35 border border-border/50">
              <div>
                <Label htmlFor="client-payment" className="text-sm font-medium cursor-pointer">
                  Pagamento confirmado
                </Label>
                <p className="text-xs text-muted-foreground">
                  Envia confirmação quando o pagamento for marcado como pago.
                </p>
              </div>
              <Switch
                id="client-payment"
                disabled={!form.client_enabled}
                checked={form.client_payment_confirmed}
                onCheckedChange={(checked) =>
                  setForm((prev) => ({ ...prev, client_payment_confirmed: checked }))
                }
              />
            </div>
          </CardContent>
        </Card>
      </div>

      <div className="flex justify-end">
        <Button onClick={handleSaveSettings} disabled={savingSettings} size="lg">
          {savingSettings ? (
            <>
              <Loader2 className="h-4 w-4 mr-2 animate-spin" />
              Salvando...
            </>
          ) : (
            <>
              <Save className="h-4 w-4 mr-2" />
              Salvar Configurações de Notificações
            </>
          )}
        </Button>
      </div>
    </div>
  );
}
