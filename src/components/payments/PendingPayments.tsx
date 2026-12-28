import { useState } from 'react';
import { CreditCard } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { PixIcon } from '@/components/icons/PixIcon';
import { OnlineTarget, usePendingOnlinePayments } from '@/lib/mercadoPago';
import { OnlinePaymentDialog } from './OnlinePaymentDialog';
import { PaymentCountdown } from './PaymentCountdown';

interface PendingPaymentsProps {
  userId: string | null | undefined;
  onPaid?: () => void;
  className?: string;
}

/** Pagamentos em aberto: permite reabrir o mesmo PIX depois de fechar o app */
export function PendingPayments({ userId, onPaid, className }: PendingPaymentsProps) {
  const { targets, refetch } = usePendingOnlinePayments(userId);
  const [selected, setSelected] = useState<OnlineTarget | null>(null);

  return (
    <>
      {targets.length > 0 && (
        <div className={className}>
          <div className="space-y-2">
            {targets.map((t) => (
              <div key={t.id} className="rounded-2xl border border-orange-500/50 bg-orange-500/10 p-4">
                <p className="text-sm font-semibold">{t.title}</p>
                <p className="mt-0.5 text-sm text-orange-200">
                  Aguardando pagamento · expira em <PaymentCountdown expiresAt={t.expiresAt} />
                </p>
                <Button className="mt-3 h-11 w-full" onClick={() => setSelected(t)}>
                  {t.method === 'card' ? <CreditCard className="h-4 w-4" /> : <PixIcon size={18} />}
                  {t.method === 'pix' ? 'Abrir PIX' : 'Pagar agora'}
                </Button>
              </div>
            ))}
          </div>
        </div>
      )}
      <OnlinePaymentDialog
        target={selected}
        onClose={(paid) => {
          setSelected(null);
          refetch();
          if (paid) onPaid?.();
        }}
      />
    </>
  );
}
