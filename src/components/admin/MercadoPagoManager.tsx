import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { format } from 'date-fns';
import { CheckCircle2, Copy, CreditCard, Loader2, Unplug } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { MercadoPagoIcon } from '@/components/icons/MercadoPagoIcon';
import { PixIcon } from '@/components/icons/PixIcon';
import { cn } from '@/lib/utils';
import {
  callMercadoPago,
  fetchRecentOnlinePayments,
  formatBRL,
  MERCADO_PAGO_SETTINGS_KEY,
  MercadoPagoSettings,
  saveMercadoPagoSettings,
  useMercadoPagoSettings,
} from '@/lib/mercadoPago';

const CONNECTION_MESSAGES: Record<string, string> = {
  cancelada: 'Conexão cancelada',
  expirada: 'A conexão demorou demais. Tente de novo.',
  erro: 'O Mercado Pago recusou a conexão. Confira o Client ID, o Client Secret e a URL de redirecionamento.',
};

const REDIRECT_URL = `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/mercadopago`;

const PAYMENT_STATUS: Record<string, { label: string; className: string }> = {
  approved: { label: 'Pago', className: 'bg-green-500/15 text-green-500' },
  pending: { label: 'Aguardando', className: 'bg-yellow-500/15 text-yellow-500' },
  attention: { label: 'Precisa de atenção', className: 'bg-orange-500/20 text-orange-500' },
};

export function MercadoPagoManager() {
  const queryClient = useQueryClient();
  const [params, setParams] = useSearchParams();
  const { settings, loading } = useMercadoPagoSettings();
  const [busy, setBusy] = useState(false);
  const [editingKeys, setEditingKeys] = useState(false);
  const [confirmDisconnect, setConfirmDisconnect] = useState(false);
  const { data: payments = [] } = useQuery({
    queryKey: ['mercadopago', 'recent'],
    queryFn: fetchRecentOnlinePayments,
    enabled: Boolean(settings),
    refetchInterval: 30_000,
  });

  const result = params.get('conexao');
  useEffect(() => {
    if (!result) return;
    if (result === 'ok') toast.success('Mercado Pago conectado!');
    else toast.error(CONNECTION_MESSAGES[result] ?? 'Não foi possível conectar');
    setParams({}, { replace: true });
  }, [result, setParams]);

  const reload = () => queryClient.invalidateQueries({ queryKey: MERCADO_PAGO_SETTINGS_KEY });

  const update = async (patch: Partial<MercadoPagoSettings>, success = 'Salvo!') => {
    setBusy(true);
    const error = await saveMercadoPagoSettings(patch);
    await reload();
    setBusy(false);
    if (error) toast.error(error);
    else toast.success(success);
  };

  const connect = async () => {
    setBusy(true);
    try {
      const { url } = await callMercadoPago<{ url: string }>({ action: 'connect' });
      window.location.href = url;
    } catch (e) {
      toast.error((e as Error).message, { duration: 8000 });
      setBusy(false);
    }
  };

  const disconnect = async () => {
    setBusy(true);
    try {
      await callMercadoPago({ action: 'disconnect' });
      toast.success('Conta desconectada');
    } catch (e) {
      toast.error((e as Error).message, { duration: 8000 });
    }
    await reload();
    setBusy(false);
  };

  if (loading) return <Loader2 className="mx-auto my-12 h-8 w-8 animate-spin text-primary" />;
  if (!settings) {
    return (
      <p className="rounded-2xl border border-orange-500/50 bg-orange-500/10 p-4 text-sm">
        Falta rodar a SQL do Mercado Pago no banco de dados. Depois, recarregue esta página.
      </p>
    );
  }

  const { connected, enabled, app_configured: hasKeys } = settings;

  return (
    <div className="max-w-2xl space-y-4">
      <section className="glass-effect space-y-4 rounded-2xl p-5">
        <div className="flex items-center gap-4">
          <div className="flex h-14 w-20 flex-shrink-0 items-center justify-center rounded-xl bg-white">
            <MercadoPagoIcon className="h-12 w-12 text-[#009EE3]" />
          </div>
          <div className="min-w-0 flex-1">
            <h2 className="font-body text-lg font-bold">Mercado Pago</h2>
            {connected ? (
              <p className="flex items-center gap-1.5 text-sm text-green-500">
                <CheckCircle2 className="h-4 w-4" />
                Conta conectada{settings.live_mode === false && ' (modo de teste)'}
              </p>
            ) : (
              <p className="text-sm text-muted-foreground">Nenhuma conta conectada</p>
            )}
          </div>
        </div>

        {connected ? (
          <Button variant="outline" size="sm" disabled={busy} onClick={() => setConfirmDisconnect(true)}>
            <Unplug className="h-4 w-4" />
            Desconectar conta
          </Button>
        ) : !hasKeys || editingKeys ? (
          <AppKeysForm
            onSaved={async () => {
              await reload();
              setEditingKeys(false);
            }}
            onCancel={hasKeys ? () => setEditingKeys(false) : undefined}
          />
        ) : (
          <Button
            disabled={busy}
            onClick={connect}
            className="h-12 w-full bg-[#009EE3] text-white shadow-none hover:bg-[#008ACB]"
          >
            {busy && <Loader2 className="h-4 w-4 animate-spin" />}
            Conectar com o Mercado Pago
          </Button>
        )}
        {!connected && hasKeys && !editingKeys && (
          <button type="button" className="text-sm text-muted-foreground underline" onClick={() => setEditingKeys(true)}>
            Trocar as chaves
          </button>
        )}
      </section>

      <section className={cn('glass-effect rounded-2xl p-5', enabled && 'border-green-500/40')}>
        <div className="flex items-center justify-between gap-4">
          <div>
            <Label htmlFor="mp-enabled" className="text-base font-semibold">Pagamento automático</Label>
            <p className="mt-1 text-sm text-muted-foreground">
              {!connected
                ? 'Conecte a conta para poder ativar.'
                : enabled
                  ? 'Ativado: o cliente paga pelo app, e o horário ou plano é liberado sozinho.'
                  : 'Desativado: tudo segue manual, com envio de comprovante.'}
            </p>
          </div>
          <Switch
            id="mp-enabled"
            checked={enabled}
            disabled={busy || !connected}
            onCheckedChange={(v) => update({ enabled: v }, v ? 'Pagamento automático ativado' : 'Voltou para o modo manual')}
          />
        </div>
      </section>

      <section className="glass-effect space-y-5 rounded-2xl p-5">
        <h2 className="font-body text-base font-semibold">Formas de pagamento</h2>
        <div className="flex items-center justify-between gap-4">
          <Label htmlFor="mp-pix" className="flex items-center gap-3 text-sm">
            <PixIcon size={22} />
            PIX
          </Label>
          <Switch id="mp-pix" checked={settings.pix_enabled} disabled={busy} onCheckedChange={(v) => update({ pix_enabled: v })} />
        </div>
        <div className="flex items-center justify-between gap-4">
          <Label htmlFor="mp-card" className="flex items-center gap-3 text-sm">
            <CreditCard className="h-5 w-5 text-blue-500" />
            Cartão
          </Label>
          <Switch id="mp-card" checked={settings.card_enabled} disabled={busy} onCheckedChange={(v) => update({ card_enabled: v })} />
        </div>
        <div className="flex items-center justify-between gap-4">
          <Label htmlFor="mp-installments" className="text-sm">Parcelar em até</Label>
          <Select
            value={String(settings.max_installments)}
            disabled={busy || !settings.card_enabled}
            onValueChange={(v) => update({ max_installments: Number(v) })}
          >
            <SelectTrigger id="mp-installments" className="w-32"><SelectValue /></SelectTrigger>
            <SelectContent>
              {Array.from({ length: 12 }, (_, i) => i + 1).map((n) => (
                <SelectItem key={n} value={String(n)}>{n === 1 ? 'À vista' : `${n}x`}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="flex items-center justify-between gap-4">
          <Label htmlFor="mp-hold" className="text-sm">Tempo para o cliente pagar</Label>
          <Select value={String(settings.hold_minutes)} disabled={busy} onValueChange={(v) => update({ hold_minutes: Number(v) })}>
            <SelectTrigger id="mp-hold" className="w-32"><SelectValue /></SelectTrigger>
            <SelectContent>
              {[5, 10, 15, 20, 30].map((n) => <SelectItem key={n} value={String(n)}>{n} minutos</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
      </section>

      <section className="glass-effect rounded-2xl p-5">
        <h2 className="mb-3 font-body text-base font-semibold">Últimos pagamentos</h2>
        {payments.length === 0 ? (
          <p className="text-sm text-muted-foreground">Os pagamentos feitos pelo app aparecem aqui.</p>
        ) : (
          <ul className="divide-y divide-border">
            {payments.map((p) => (
              <li key={p.id} className="flex items-center justify-between gap-3 py-3">
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium">{p.client_name}</p>
                  <p className="truncate text-xs text-muted-foreground">
                    {p.description} · {p.method === 'pix' ? 'PIX' : 'Cartão'} · {format(new Date(p.created_at), 'dd/MM HH:mm')}
                  </p>
                </div>
                <div className="flex-shrink-0 text-right">
                  <p className="text-sm font-semibold tabular-nums">{formatBRL(p.amount)}</p>
                  <Badge className={cn('border-0', PAYMENT_STATUS[p.status]?.className)}>{PAYMENT_STATUS[p.status]?.label}</Badge>
                </div>
              </li>
            ))}
          </ul>
        )}
        <p className="mt-3 text-xs text-muted-foreground">
          Devoluções são feitas direto no aplicativo do Mercado Pago.
        </p>
      </section>

      <AlertDialog open={confirmDisconnect} onOpenChange={setConfirmDisconnect}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Desconectar o Mercado Pago?</AlertDialogTitle>
            <AlertDialogDescription>O pagamento automático será desligado e o app volta para o modo manual.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Voltar</AlertDialogCancel>
            <AlertDialogAction onClick={disconnect}>Desconectar</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

/** As chaves vão direto para o servidor e nunca voltam para o navegador. */
function AppKeysForm({ onSaved, onCancel }: { onSaved: () => Promise<void>; onCancel?: () => void }) {
  const [clientId, setClientId] = useState('');
  const [clientSecret, setClientSecret] = useState('');
  const [saving, setSaving] = useState(false);

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await callMercadoPago({ action: 'save_app', client_id: clientId, client_secret: clientSecret });
      toast.success('Chaves salvas! Agora toque em Conectar.');
      await onSaved();
    } catch (err) {
      toast.error((err as Error).message, { duration: 8000 });
      setSaving(false);
    }
  };

  const copyUrl = async () => {
    try {
      await navigator.clipboard.writeText(REDIRECT_URL);
      toast.success('URL copiada!');
    } catch {
      toast.error('Não foi possível copiar');
    }
  };

  return (
    <form onSubmit={save} autoComplete="off" className="space-y-4">
      <div className="space-y-1.5">
        <p className="text-sm font-medium">1. Cole esta URL de redirecionamento no Mercado Pago</p>
        <div className="flex gap-2">
          <code className="min-w-0 flex-1 select-all break-all rounded-lg bg-muted p-2 text-xs">{REDIRECT_URL}</code>
          <Button type="button" variant="outline" size="icon" aria-label="Copiar URL" onClick={copyUrl}>
            <Copy className="h-4 w-4" />
          </Button>
        </div>
      </div>
      <p className="text-sm font-medium">2. Cole aqui as credenciais de produção</p>
      <div className="space-y-1.5">
        <Label htmlFor="mp-client-id">Client ID</Label>
        <Input
          id="mp-client-id"
          inputMode="numeric"
          autoComplete="off"
          value={clientId}
          onChange={(e) => setClientId(e.target.value)}
          required
        />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="mp-client-secret">Client Secret</Label>
        <Input
          id="mp-client-secret"
          type="password"
          autoComplete="new-password"
          value={clientSecret}
          onChange={(e) => setClientSecret(e.target.value)}
          required
        />
      </div>
      <div className="flex gap-2">
        <Button type="submit" disabled={saving} className="h-11 flex-1">
          {saving && <Loader2 className="h-4 w-4 animate-spin" />}
          Salvar chaves
        </Button>
        {onCancel && <Button type="button" variant="outline" className="h-11" onClick={onCancel}>Voltar</Button>}
      </div>
    </form>
  );
}
