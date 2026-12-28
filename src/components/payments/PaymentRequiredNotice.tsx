import { AlertTriangle } from 'lucide-react';

/** Aviso exibido enquanto a cobrança online está ligada */
export function PaymentRequiredNotice({ children }: { children: React.ReactNode }) {
  return (
    <div role="alert" className="flex items-start gap-3 rounded-2xl border border-orange-500/50 bg-orange-500/10 p-3 text-left">
      <AlertTriangle className="mt-0.5 h-5 w-5 flex-shrink-0 text-orange-500" />
      <p className="text-sm text-orange-200">{children}</p>
    </div>
  );
}
