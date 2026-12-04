import { useEffect, useState } from 'react';
import { Bell, X, Sparkles } from 'lucide-react';
import { useLocation } from 'react-router-dom';
import { toast } from 'sonner';
import { usePushNotifications } from '@/hooks/use-push-notifications';
import { clientSupabase } from '@/integrations/supabase/client';

const STORAGE_KEY_PREFIX = 'push-prompt-dismissed-v2';
const DELAY_MS = 1000;

interface Props {
  excludePaths?: string[];
}

export function PushPromptModal({
  excludePaths = ['/admin', '/barber', '/barbeiro', '/login'],
}: Props) {
  const [open, setOpen] = useState(false);
  const [closing, setClosing] = useState(false);
  const [userId, setUserId] = useState<string | null>(null);
  const [authChecked, setAuthChecked] = useState(false);
  const location = useLocation();
  const isExcludedPath = excludePaths.some((p) =>
    location.pathname.toLowerCase().startsWith(p)
  );

  const { supported, permission, subscribed, loading, enable } = usePushNotifications({
    role: 'cliente',
    userId,
    autoInit: !isExcludedPath,
  });

  useEffect(() => {
    let mounted = true;
    clientSupabase.auth.getSession().then(({ data: { session } }) => {
      if (!mounted) return;
      setUserId(session?.user?.id ?? null);
      setAuthChecked(true);
    });

    const { data: sub } = clientSupabase.auth.onAuthStateChange((_event, session) => {
      if (!mounted) return;
      setUserId(session?.user?.id ?? null);
      setAuthChecked(true);
    });

    return () => {
      mounted = false;
      sub.subscription.unsubscribe();
    };
  }, []);

  useEffect(() => {
    if (!authChecked || !userId || isExcludedPath) {
      setOpen(false);
      return;
    }
    if (loading || !supported) return;
    if (subscribed) {
      setOpen(false);
      return;
    }
    if (permission === 'denied') return;

    const storageKey = `${STORAGE_KEY_PREFIX}:${userId}`;
    if (localStorage.getItem(storageKey)) return;

    const t = setTimeout(() => setOpen(true), DELAY_MS);
    return () => clearTimeout(t);
  }, [authChecked, userId, isExcludedPath, loading, supported, subscribed, permission]);

  const dismiss = () => {
    setClosing(true);
    if (userId) {
      localStorage.setItem(`${STORAGE_KEY_PREFIX}:${userId}`, String(Date.now()));
    }
    setTimeout(() => {
      setOpen(false);
      setClosing(false);
    }, 200);
  };

  const handleEnable = async () => {
    const ok = await enable();
    if (ok) {
      if (userId) {
        localStorage.setItem(`${STORAGE_KEY_PREFIX}:${userId}`, String(Date.now()));
      }
      toast.success('Notificações ativadas com sucesso!');
      setClosing(true);
      setTimeout(() => {
        setOpen(false);
        setClosing(false);
      }, 200);
      return;
    }

    const livePerm = 'Notification' in window ? Notification.permission : permission;
    if (livePerm === 'denied') {
      toast.error(
        'Notificações bloqueadas no navegador. Libere nas configurações do aparelho/navegador ou no seu Perfil.'
      );
      dismiss();
    } else {
      toast.error('Não foi possível ativar agora. Você pode tentar novamente no seu Perfil.');
    }
  };

  if (!open) return null;

  return (
    <div
      className={`fixed inset-0 z-[100] flex items-end sm:items-center justify-center p-4 transition-opacity duration-200 ${
        closing ? 'opacity-0' : 'opacity-100'
      }`}
    >
      <div className="absolute inset-0 bg-black/60 backdrop-blur-sm" onClick={dismiss} />
      <div
        className={`relative w-full max-w-sm rounded-2xl bg-card p-5 shadow-2xl border border-border transition-transform duration-200 ${
          closing ? 'translate-y-4 sm:translate-y-0 sm:scale-95' : 'translate-y-0 scale-100'
        }`}
      >
        <button
          onClick={dismiss}
          className="absolute right-3 top-3 rounded-full p-1.5 text-muted-foreground hover:bg-muted active:scale-95 transition"
          aria-label="Fechar"
        >
          <X className="h-4 w-4" />
        </button>

        <div className="flex flex-col items-center text-center gap-3">
          <div className="relative">
            <div className="flex h-14 w-14 items-center justify-center rounded-full bg-primary/10">
              <Bell className="h-7 w-7 text-primary" />
            </div>
            <Sparkles className="absolute -right-1 -top-1 h-4 w-4 text-primary" />
          </div>

          <h2 className="text-base font-semibold text-foreground">
            Ativar notificações no aplicativo?
          </h2>
          <p className="text-xs text-muted-foreground leading-relaxed">
            Receba lembretes 1 hora antes do seu agendamento, confirmações e promoções — mesmo com o app fechado.
          </p>
        </div>

        <div className="mt-5 flex flex-col gap-2">
          <button
            onClick={handleEnable}
            disabled={loading}
            className="h-11 rounded-xl bg-primary text-primary-foreground font-semibold text-sm active:scale-[0.98] transition-transform disabled:opacity-60"
          >
            {loading ? 'Ativando...' : 'Permitir notificações'}
          </button>
          <button
            onClick={dismiss}
            disabled={loading}
            className="h-10 rounded-xl text-xs text-muted-foreground hover:bg-muted transition"
          >
            Agora não
          </button>
        </div>
      </div>
    </div>
  );
}

export default PushPromptModal;
