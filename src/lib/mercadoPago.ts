import { useQuery } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';

export type OnlineMethod = 'pix' | 'card';
export type OnlineTargetKind = 'appointment' | 'subscription';

export interface MercadoPagoSettings {
  enabled: boolean;
  pix_enabled: boolean;
  card_enabled: boolean;
  max_installments: number;
  hold_minutes: number;
  connected: boolean;
  live_mode: boolean | null;
  connected_at: string | null;
  /** Chave pública: usada só para os campos seguros do cartão */
  public_key?: string | null;
}

export interface OnlinePayment {
  id: string;
  kind: OnlineTargetKind;
  description: string;
  method: OnlineMethod;
  amount: number;
  status: 'pending' | 'approved' | 'expired' | 'cancelled' | 'failed' | 'attention';
  qr_code: string | null;
  qr_code_base64: string | null;
  checkout_url: string | null;
  expires_at: string;
  free?: boolean;
}

/** Reserva (horário ou plano) aguardando pagamento */
export interface OnlineTarget {
  kind: OnlineTargetKind;
  id: string;
  title: string;
  expiresAt: string;
  method?: OnlineMethod;
}

export const MERCADO_PAGO_SETTINGS_KEY = ['mercadopago', 'settings'] as const;
export const PENDING_PAYMENTS_KEY = ['mercadopago', 'pending'] as const;

// As tabelas novas ainda não estão nos tipos gerados do Supabase
const db = supabase as any;

/** Sem a SQL do Mercado Pago instalada, devolve null e o app segue no fluxo manual. */
export function useMercadoPagoSettings() {
  const { data: settings = null, isLoading: loading, refetch } = useQuery({
    queryKey: MERCADO_PAGO_SETTINGS_KEY,
    queryFn: async (): Promise<MercadoPagoSettings | null> => {
      const { data, error } = await db.from('mercadopago_settings').select('*').maybeSingle();
      if (error) return null;
      return data;
    },
    staleTime: 30_000,
  });
  return { settings, loading, refetch, onlineActive: Boolean(settings?.enabled && settings.connected) };
}

export async function saveMercadoPagoSettings(patch: Partial<MercadoPagoSettings>): Promise<string | null> {
  const { data, error } = await db
    .from('mercadopago_settings')
    .update(patch)
    .eq('singleton_key', 'default')
    .select('singleton_key');
  if (error) return error.message.includes('NO_METHOD') ? 'Deixe PIX ou cartão ativado' : 'Não foi possível salvar';
  return data?.length ? null : 'Sem permissão para alterar';
}

export async function callMercadoPago<T>(body: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase.functions.invoke('mercadopago', { body });
  if (!error) return data as T;
  let message = 'Não foi possível falar com o Mercado Pago. Tente novamente.';
  try {
    const detail = await (error as { context?: Response }).context?.json();
    if (detail?.error) message = detail.error;
  } catch {
    /* resposta sem corpo */
  }
  throw new Error(message);
}

/** Reservas do cliente logado que ainda podem ser pagas */
export function usePendingOnlinePayments(userId: string | null | undefined) {
  const { data: targets = [], refetch } = useQuery({
    queryKey: [...PENDING_PAYMENTS_KEY, userId],
    enabled: Boolean(userId),
    staleTime: 0,
    refetchInterval: 20_000,
    queryFn: async (): Promise<OnlineTarget[]> => {
      const now = new Date().toISOString();
      const [apts, pkgs] = await Promise.all([
        db
          .from('appointments')
          .select('id, appointment_date, appointment_time, payment_expires_at')
          .eq('user_id', userId)
          .eq('status', 'pending')
          .gt('payment_expires_at', now),
        db
          .from('client_packages')
          .select('id, payment_expires_at, packages(name)')
          .eq('user_id', userId)
          .eq('status', 'pending')
          .gt('payment_expires_at', now),
      ]);
      const found: OnlineTarget[] = [
        ...(apts.data ?? []).map((a: any) => ({
          kind: 'appointment' as const,
          id: a.id,
          title: `Agendamento ${a.appointment_date.slice(8, 10)}/${a.appointment_date.slice(5, 7)} às ${a.appointment_time.slice(0, 5)}`,
          expiresAt: a.payment_expires_at,
        })),
        ...(pkgs.data ?? []).map((p: any) => ({
          kind: 'subscription' as const,
          id: p.id,
          title: `Assinatura ${p.packages?.name ?? 'VIP'}`,
          expiresAt: p.payment_expires_at,
        })),
      ];
      if (found.length === 0) return found;

      const { data: open } = await db
        .from('online_payments')
        .select('appointment_id, client_package_id, method')
        .eq('user_id', userId)
        .eq('status', 'pending')
        .order('created_at', { ascending: false });
      return found.map((t) => ({
        ...t,
        method: (open ?? []).find((o: any) => o.appointment_id === t.id || o.client_package_id === t.id)?.method,
      }));
    },
  });
  return { targets, refetch };
}

export async function fetchOnlinePayment(id: string): Promise<OnlinePayment | null> {
  try {
    const { payment } = await callMercadoPago<{ payment: OnlinePayment }>({ action: 'status', payment_id: id });
    return payment;
  } catch {
    return null;
  }
}

export interface AdminOnlinePayment extends OnlinePayment {
  user_id: string;
  created_at: string;
  client_name: string;
}

export async function fetchRecentOnlinePayments(): Promise<AdminOnlinePayment[]> {
  const { data, error } = await db
    .from('online_payments')
    .select('id, user_id, kind, description, method, amount, status, expires_at, created_at')
    .in('status', ['approved', 'attention', 'pending'])
    .order('created_at', { ascending: false })
    .limit(20);
  if (error || !data?.length) return [];
  const { data: profiles } = await supabase
    .from('profiles')
    .select('user_id, name')
    .in('user_id', [...new Set<string>(data.map((p: any) => p.user_id))]);
  const names = new Map((profiles ?? []).map((p) => [p.user_id, p.name]));
  return data.map((p: any) => ({ ...p, amount: Number(p.amount), client_name: names.get(p.user_id) || 'Cliente' }));
}

export const formatBRL = (value: number) =>
  Number(value).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
