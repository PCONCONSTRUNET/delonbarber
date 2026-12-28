import { useCallback, useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Check, CheckCircle2, Copy, CreditCard, Loader2, XCircle } from 'lucide-react';
import { toast } from 'sonner';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { PixIcon } from '@/components/icons/PixIcon';
import { invalidateMyPackagesCache } from '@/hooks/useMyPackages';
import { cn } from '@/lib/utils';
import {
  callMercadoPago,
  fetchOnlinePayment,
  formatBRL,
  OnlineMethod,
  OnlinePayment,
  OnlineTarget,
  PENDING_PAYMENTS_KEY,
  useMercadoPagoSettings,
} from '@/lib/mercadoPago';
import { CreditCardForm } from './CreditCardForm';
import { PaymentCountdown } from './PaymentCountdown';
import { PaymentRequiredNotice } from './PaymentRequiredNotice';

const POLL_MS = 4_000;

interface OnlinePaymentDialogProps {
  target: OnlineTarget | null;
  /** paid = true quando o pagamento foi confirmado */
  onClose: (paid: boolean) => void;
}

export function OnlinePaymentDialog({ target, onClose }: OnlinePaymentDialogProps) {
  const queryClient = useQueryClient();
  const { settings } = useMercadoPagoSettings();
  const [method, setMethod] = useState<OnlineMethod | null>(null);
  const [payment, setPayment] = useState<OnlinePayment | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [charging, setCharging] = useState(false);
  const requestRef = useRef(0);

  const generate = useCallback(async (t: OnlineTarget, m: OnlineMethod) => {
    // Só a resposta do último pedido vale (o cliente pode trocar de forma rapidamente)
    const request = ++requestRef.current;
    setMethod(m);
    setPayment(null);
    setError(null);
    try {
      const { payment: created } = await callMercadoPago<{ payment: OnlinePayment }>({
        action: 'create',
        kind: t.kind,
        target_id: t.id,
        method: m,
      });
      if (request === requestRef.current) setPayment(created);
    } catch (e) {
      if (request === requestRef.current) setError(e instanceof Error ? e.message : 'Erro ao gerar pagamento');
    }
  }, []);

  const targetId = target?.id;
  const ready = Boolean(settings);
  useEffect(() => {
    if (!target || !settings) return;
    const preferred = target.method ?? 'pix';
    const allowed = preferred === 'pix' ? settings.pix_enabled : settings.card_enabled;
    void generate(target, allowed ? preferred : preferred === 'pix' ? 'card' : 'pix');
    return () => {
      requestRef.current++;
    };
    // Gera uma vez por reserva; recarregar as configurações não deve criar outra cobrança
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [targetId, ready, generate]);

  // Aguarda o pagamento
  const paymentId = payment?.id;
  const waiting = payment?.status === 'pending';
  useEffect(() => {
    if (!paymentId || !waiting) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      const latest = await fetchOnlinePayment(paymentId);
      if (!active) return;
      if (latest && latest.status !== 'pending') setPayment(latest);
      else timer = setTimeout(poll, POLL_MS);
    };
    // Ao voltar do app do banco, confere na hora
    const onVisible = () => {
      if (document.visibilityState !== 'visible') return;
      clearTimeout(timer);
      void poll();
    };
    timer = setTimeout(poll, POLL_MS);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      active = false;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [paymentId, waiting]);

  const paid = payment?.status === 'approved';
  useEffect(() => {
    if (paid) invalidateMyPackagesCache();
  }, [paid]);

  const close = () => {
    if (charging) return; // cobrança em andamento: espera a resposta
    queryClient.invalidateQueries({ queryKey: PENDING_PAYMENTS_KEY });
    onClose(paid);
  };

  const copyPix = async () => {
    try {
      await navigator.clipboard.writeText(payment!.qr_code!);
      setCopied(true);
      toast.success('Código PIX copiado!');
      setTimeout(() => setCopied(false), 3000);
    } catch {
      toast.error('Não foi possível copiar. Selecione o código e copie.');
    }
  };

  if (!target) return null;
  const isSubscription = target.kind === 'subscription';
  const showTabs = Boolean(settings?.pix_enabled && settings.card_enabled) && (!payment || waiting);

  return (
    <Dialog open onOpenChange={(open) => !open && close()}>
      <DialogContent className="max-w-[360px] max-h-[92dvh] overflow-y-auto rounded-3xl p-5">
        <DialogHeader>
          <DialogTitle className="text-center text-lg">{paid ? 'Tudo certo!' : 'Pagamento'}</DialogTitle>
          <DialogDescription className="text-center">
            {target.title}
            {payment && !payment.free && <> · <strong className="text-foreground">{formatBRL(payment.amount)}</strong></>}
          </DialogDescription>
        </DialogHeader>

        {paid ? (
          <Result
            icon={<CheckCircle2 className="h-14 w-14 text-green-500" />}
            text={isSubscription ? 'Pagamento confirmado. Sua assinatura está ativa!' : 'Pagamento confirmado. Seu horário está garantido!'}
            action="Concluir"
            onAction={close}
          />
        ) : payment?.status === 'attention' ? (
          <Result
            icon={<CheckCircle2 className="h-14 w-14 text-orange-500" />}
            text="Recebemos seu pagamento, mas o prazo da reserva já tinha acabado. A barbearia foi avisada e vai falar com você."
            action="Entendi"
            onAction={close}
          />
        ) : payment && !waiting ? (
          <Result
            icon={<XCircle className="h-14 w-14 text-destructive" />}
            text="O prazo para pagamento terminou e a reserva foi liberada. Se quiser, faça um novo pedido."
            action="Fechar"
            onAction={close}
          />
        ) : (
          <div className="space-y-4">
            <PaymentRequiredNotice>
              {isSubscription ? 'Sua assinatura só será ativada' : 'Seu horário só será confirmado'}{' '}
              <strong>após o pagamento</strong>. Tempo restante:{' '}
              <PaymentCountdown expiresAt={target.expiresAt} />
            </PaymentRequiredNotice>

            {showTabs && (
              <div className="grid grid-cols-2 gap-1 rounded-xl bg-muted p-1">
                {(['pix', 'card'] as const).map((m) => (
                  <button
                    key={m}
                    type="button"
                    disabled={charging || (!payment && !error)}
                    aria-pressed={method === m}
                    onClick={() => method !== m && generate(target, m)}
                    className={cn(
                      'flex h-9 items-center justify-center gap-2 rounded-lg text-sm font-medium transition-colors',
                      method === m ? 'bg-background text-foreground' : 'text-muted-foreground'
                    )}
                  >
                    {m === 'pix' ? <PixIcon size={16} /> : <CreditCard className="h-4 w-4" />}
                    {m === 'pix' ? 'PIX' : 'Cartão'}
                  </button>
                ))}
              </div>
            )}

            {error ? (
              <div className="space-y-3 py-4 text-center">
                <p className="text-sm text-muted-foreground">{error}</p>
                <Button variant="outline" onClick={() => method && generate(target, method)}>Tentar novamente</Button>
              </div>
            ) : !payment ? (
              <div className="flex flex-col items-center gap-3 py-12 text-sm text-muted-foreground">
                <Loader2 className="h-8 w-8 animate-spin text-primary" />
                Gerando pagamento...
              </div>
            ) : payment.method === 'pix' ? (
              <div className="space-y-3">
                {payment.qr_code_base64 && (
                  <img
                    src={`data:image/png;base64,${payment.qr_code_base64}`}
                    alt="QR Code PIX"
                    className="mx-auto h-52 w-52 rounded-xl bg-white p-2"
                  />
                )}
                <p className="max-h-14 select-all overflow-y-auto break-all rounded-xl bg-muted/60 p-2 font-mono text-[11px] text-muted-foreground">
                  {payment.qr_code}
                </p>
                <Button onClick={copyPix} className="h-12 w-full">
                  {copied ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
                  {copied ? 'Copiado!' : 'Copiar código PIX'}
                </Button>
                <Waiting />
              </div>
            ) : !payment.checkout_url && settings?.public_key ? (
              <CreditCardForm
                payment={payment}
                publicKey={settings.public_key}
                maxInstallments={settings.max_installments}
                onProcessing={setCharging}
                onResult={setPayment}
              />
            ) : (
              <div className="space-y-3">
                <p className="text-center text-sm text-muted-foreground">
                  Você vai para a página segura do Mercado Pago e volta para cá depois de pagar.
                  {(settings?.max_installments ?? 1) > 1 && ` Parcele em até ${settings!.max_installments}x.`}
                </p>
                <Button
                  className="h-12 w-full"
                  onClick={() => {
                    if (payment.checkout_url) window.location.href = payment.checkout_url;
                  }}
                >
                  <CreditCard className="h-4 w-4" />
                  Pagar com cartão
                </Button>
                <Waiting />
              </div>
            )}

            <p className="text-center text-xs text-muted-foreground">
              Pode fechar esta janela: o pagamento fica no seu histórico até o prazo acabar.
            </p>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

function Waiting() {
  return (
    <p className="flex items-center justify-center gap-2 text-sm text-muted-foreground" aria-live="polite">
      <Loader2 className="h-4 w-4 animate-spin" />
      Aguardando pagamento...
    </p>
  );
}

function Result(props: { icon: React.ReactNode; text: string; action: string; onAction: () => void }) {
  return (
    <div className="flex flex-col items-center gap-4 py-4 text-center">
      {props.icon}
      <p className="text-sm text-muted-foreground">{props.text}</p>
      <Button className="h-11 w-full" onClick={props.onAction}>{props.action}</Button>
    </div>
  );
}
