import { useEffect, useId, useRef, useState } from 'react';
import { Loader2, Lock } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { cn } from '@/lib/utils';
import { formatCpf, isValidCpf } from '@/lib/cpf';
import { loadMercadoPagoSdk, MercadoPagoInstance, SecureField, SecureFieldName } from '@/lib/mercadoPagoSdk';
import { callMercadoPago, formatBRL, OnlinePayment } from '@/lib/mercadoPago';
import { CardPreview } from './CardPreview';

interface CreditCardFormProps {
  payment: OnlinePayment;
  publicKey: string;
  maxInstallments: number;
  onProcessing: (processing: boolean) => void;
  onResult: (payment: OnlinePayment) => void;
}

interface CardInfo {
  methodId: string;
  brand: string;
  thumbnail?: string;
  issuerId?: string;
}

interface InstallmentOption {
  installments: number;
  total: number;
  label: string;
}

const FIELD_LABELS: Record<SecureFieldName, string> = {
  cardNumber: 'Número do cartão',
  expirationDate: 'Validade',
  securityCode: 'CVV',
};

const FIELD_BOX = 'h-12 w-full rounded-xl border bg-background px-3 transition-colors';

/** Número, validade e CVV são campos do Mercado Pago (iframes): o app nunca lê esses dados. */
export function CreditCardForm({ payment, publicKey, maxInstallments, onProcessing, onResult }: CreditCardFormProps) {
  const prefix = `mp${useId().replace(/\W/g, '')}`;
  const mpRef = useRef<MercadoPagoInstance | null>(null);
  const binRef = useRef('');
  const [ready, setReady] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [focused, setFocused] = useState<SecureFieldName | null>(null);
  const [invalid, setInvalid] = useState<Partial<Record<SecureFieldName, boolean>>>({});
  const [bin, setBin] = useState('');
  const [card, setCard] = useState<CardInfo | null>(null);
  const [options, setOptions] = useState<InstallmentOption[]>([]);
  const [installments, setInstallments] = useState('1');
  const [name, setName] = useState('');
  const [cpf, setCpf] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [processing, setProcessing] = useState(false);

  useEffect(() => {
    let active = true;
    const fields: SecureField[] = [];

    const lookupCard = async (mp: MercadoPagoInstance, value: string) => {
      binRef.current = value;
      setBin(value);
      setCard(null);
      setOptions([]);
      setInstallments('1');
      setError(null);
      if (value.length < 6) return;
      try {
        const { results } = await mp.getPaymentMethods({ bin: value });
        // Ignora respostas de um número que o cliente já trocou
        if (!active || binRef.current !== value) return;
        const found = results.find((r) => r.payment_type_id === 'credit_card');
        if (!found) {
          setError('Use um cartão de crédito. Para débito, pague com PIX.');
          return;
        }
        const plans = await mp.getInstallments({ amount: String(payment.amount), bin: value, paymentTypeId: 'credit_card' });
        if (!active || binRef.current !== value) return;
        const plan = plans.find((p) => p.payment_method_id === found.id) ?? plans[0];
        setCard({
          methodId: found.id,
          brand: found.name,
          thumbnail: found.secure_thumbnail,
          issuerId: plan?.issuer?.id != null ? String(plan.issuer.id) : undefined,
        });
        setOptions(
          (plan?.payer_costs ?? [])
            .filter((c) => c.installments <= maxInstallments)
            .map((c) => ({
              installments: c.installments,
              total: c.total_amount,
              label:
                c.installments === 1
                  ? `À vista · ${formatBRL(c.total_amount)}`
                  : `${c.installments}x de ${formatBRL(c.installment_amount)}` +
                    (c.total_amount > payment.amount + 0.01 ? ` (total ${formatBRL(c.total_amount)})` : ' sem juros'),
            }))
        );
      } catch {
        if (active && binRef.current === value) setError('Não reconhecemos este cartão. Confira o número.');
      }
    };

    loadMercadoPagoSdk()
      .then((MercadoPago) => {
        if (!active) return;
        const mp = new MercadoPago(publicKey, { locale: 'pt-BR' });
        mpRef.current = mp;
        const style = { color: '#f2f2f2', placeholderColor: '#7a7a7a', fontSize: '16px', height: '46px' };
        const placeholders: Record<SecureFieldName, string> = {
          cardNumber: '0000 0000 0000 0000',
          expirationDate: 'MM/AA',
          securityCode: '123',
        };
        (Object.keys(placeholders) as SecureFieldName[]).forEach((field) => {
          const secure = mp.fields.create(field, { placeholder: placeholders[field], style });
          secure.on('focus', () => active && setFocused(field));
          secure.on('blur', () => active && setFocused((f) => (f === field ? null : f)));
          secure.on('validityChange', (e) => active && setInvalid((v) => ({ ...v, [field]: Boolean(e.errorMessages?.length) })));
          if (field === 'cardNumber') {
            secure.on('ready', () => active && setReady(true));
            secure.on('binChange', (e) => active && void lookupCard(mp, e.bin ?? ''));
          }
          secure.mount(`${prefix}-${field}`);
          fields.push(secure);
        });
      })
      .catch(() => active && setLoadError(true));

    return () => {
      active = false;
      fields.forEach((f) => {
        try {
          f.unmount();
        } catch {
          /* já removido */
        }
      });
    };
  }, [publicKey, prefix, payment.id, payment.amount, maxInstallments]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (processing || !mpRef.current) return;
    if (!card) return setError('Digite o número do cartão');
    if (name.trim().length < 3) return setError('Digite o nome como está no cartão');
    if (!isValidCpf(cpf)) return setError('CPF inválido');

    setError(null);
    setProcessing(true);
    onProcessing(true);
    try {
      let token: string;
      try {
        const created = await mpRef.current.fields.createCardToken({
          cardholderName: name.trim(),
          identificationType: 'CPF',
          identificationNumber: cpf.replace(/\D/g, ''),
        });
        token = created.id;
      } catch {
        throw new Error('Confira o número, a validade e o CVV do cartão');
      }
      const { payment: result } = await callMercadoPago<{ payment: OnlinePayment }>({
        action: 'pay_card',
        payment_id: payment.id,
        token,
        payment_method_id: card.methodId,
        issuer_id: card.issuerId,
        installments: Number(installments),
        cpf,
      });
      onResult(result);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setProcessing(false);
      onProcessing(false);
    }
  };

  if (loadError) {
    return (
      <p className="py-6 text-center text-sm text-muted-foreground">
        Não foi possível carregar o pagamento com cartão. Confira sua internet ou pague com PIX.
      </p>
    );
  }

  const total = options.find((o) => String(o.installments) === installments)?.total ?? payment.amount;

  const secureField = (field: SecureFieldName) => (
    <div className="space-y-1.5">
      <Label className="text-xs text-muted-foreground">{FIELD_LABELS[field]}</Label>
      <div
        id={`${prefix}-${field}`}
        className={cn(FIELD_BOX, 'overflow-hidden', focused === field ? 'border-primary' : invalid[field] ? 'border-destructive' : 'border-input')}
      />
    </div>
  );

  return (
    <form onSubmit={submit} className="space-y-4">
      <CardPreview bin={bin} name={name} brand={card?.brand} thumbnail={card?.thumbnail} flipped={focused === 'securityCode'} />

      <fieldset disabled={processing} className="space-y-3">
        {secureField('cardNumber')}
        <div className="grid grid-cols-2 gap-3">
          {secureField('expirationDate')}
          {secureField('securityCode')}
        </div>
        <div className="space-y-1.5">
          <Label htmlFor={`${prefix}-name`} className="text-xs text-muted-foreground">Nome como está no cartão</Label>
          <Input
            id={`${prefix}-name`}
            className="h-12 uppercase"
            autoComplete="cc-name"
            maxLength={60}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor={`${prefix}-cpf`} className="text-xs text-muted-foreground">CPF do titular</Label>
          <Input
            id={`${prefix}-cpf`}
            className="h-12"
            inputMode="numeric"
            placeholder="000.000.000-00"
            value={cpf}
            onChange={(e) => setCpf(formatCpf(e.target.value))}
          />
        </div>
        {maxInstallments > 1 && options.length > 1 && (
          <div className="space-y-1.5">
            <Label htmlFor={`${prefix}-installments`} className="text-xs text-muted-foreground">Parcelas</Label>
            <Select value={installments} onValueChange={setInstallments} disabled={processing}>
              <SelectTrigger id={`${prefix}-installments`} className="h-12"><SelectValue /></SelectTrigger>
              <SelectContent>
                {options.map((o) => <SelectItem key={o.installments} value={String(o.installments)}>{o.label}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
        )}
      </fieldset>

      {error && <p role="alert" className="rounded-xl bg-destructive/15 p-3 text-sm text-red-300">{error}</p>}

      <Button type="submit" className="h-12 w-full" disabled={!ready || processing}>
        {processing || !ready ? <Loader2 className="h-4 w-4 animate-spin" /> : <Lock className="h-4 w-4" />}
        {processing ? 'Processando...' : `Pagar ${formatBRL(total)}`}
      </Button>
      <p className="text-center text-xs text-muted-foreground">
        Dados protegidos pelo Mercado Pago. A barbearia não vê nem guarda seu cartão.
      </p>
    </form>
  );
}
