import { useEffect, useState, useCallback, useRef } from 'react';
import OneSignal from 'react-onesignal';
import { supabase } from '@/integrations/supabase/client';

type Role = 'admin' | 'cliente' | 'barber';

interface UsePushOptions {
  role: Role;
  userId?: string | null;
  autoInit?: boolean;
}

let oneSignalInitPromise: Promise<void> | null = null;

interface SharedPushState {
  supported: boolean;
  subscribed: boolean;
  permission: NotificationPermission | 'default';
  playerId: string | null;
  initialized: boolean;
}

const sharedPushState: SharedPushState = {
  supported: false,
  subscribed: false,
  permission:
    typeof window !== 'undefined' && 'Notification' in window
      ? Notification.permission
      : 'default',
  playerId: null,
  initialized: false,
};

const stateListeners = new Set<(state: SharedPushState) => void>();
let globalListenersAttached = false;

function updateSharedPushState(patch: Partial<SharedPushState>) {
  Object.assign(sharedPushState, patch);
  const snapshot = { ...sharedPushState };
  stateListeners.forEach((listener) => listener(snapshot));
}

function isInPreviewIframe(): boolean {
  try {
    const inIframe = window.self !== window.top;
    const host = window.location.hostname;
    const isPreviewHost =
      host.includes('id-preview--') || host.includes('lovableproject.com');
    return inIframe || isPreviewHost;
  } catch {
    return true;
  }
}

async function initOneSignal(appId: string): Promise<void> {
  if (oneSignalInitPromise) return oneSignalInitPromise;

  oneSignalInitPromise = (async () => {
    console.log('[push] OneSignal.init com appId =', appId);
    await OneSignal.init({
      appId,
      allowLocalhostAsSecureOrigin: true,
      serviceWorkerPath: 'push/onesignal/OneSignalSDKWorker.js',
      serviceWorkerParam: { scope: '/push/onesignal/' },
      autoRegister: false,
      autoResubscribe: true,
      welcomeNotification: { disable: true, message: '' },
      notifyButton: { enable: false },
      promptOptions: { slidedown: { prompts: [] } },
    } as unknown as Parameters<typeof OneSignal.init>[0]);
    console.log('[push] OneSignal.init RESOLVIDO');
  })();

  return oneSignalInitPromise;
}

/**
 * Aguarda o OneSignal devolver um player_id após optIn.
 * Combina polling com event listener para máxima confiabilidade.
 */
function waitForPlayerId(timeoutMs = 12000): Promise<string | null> {
  // Resolve imediatamente se já existe
  const existing = OneSignal.User?.PushSubscription?.id ?? null;
  if (existing) return Promise.resolve(existing);

  return new Promise((resolve) => {
    let resolved = false;
    const finish = (id: string | null) => {
      if (resolved) return;
      resolved = true;
      resolve(id);
    };

    // 1) Listener de eventos — dispara assim que o token APNs chega
    const listener = (event: { current: { id: string | null; optedIn: boolean } }) => {
      if (event.current.id) finish(event.current.id);
    };
    try {
      OneSignal.User?.PushSubscription?.addEventListener('change', listener);
    } catch {/* noop */}

    // 2) Polling rápido — 100ms (resolve em <500ms na maioria dos casos)
    const start = Date.now();
    const poll = () => {
      if (resolved) return;
      const id = OneSignal.User?.PushSubscription?.id ?? null;
      if (id) {
        console.log(`[push] player_id em ${Date.now() - start}ms`);
        finish(id);
        return;
      }
      if (Date.now() - start > timeoutMs) {
        finish(null);
        return;
      }
      setTimeout(poll, 100);
    };
    poll();
  });
}

export function usePushNotifications({ role, userId, autoInit = true }: UsePushOptions) {
  const [supported, setSupported] = useState(sharedPushState.supported);
  const [subscribed, setSubscribed] = useState(sharedPushState.subscribed);
  const [permission, setPermission] = useState<NotificationPermission | 'default'>(
    sharedPushState.permission
  );
  const [loading, setLoading] = useState(!sharedPushState.initialized);
  const [playerId, setPlayerId] = useState<string | null>(sharedPushState.playerId);
  const [initialized, setInitialized] = useState(sharedPushState.initialized);
  const initStartedRef = useRef(false);

  useEffect(() => {
    const sync = (next: SharedPushState) => {
      setSupported(next.supported);
      setSubscribed(next.subscribed);
      setPermission(next.permission);
      setPlayerId(next.playerId);
      setInitialized(next.initialized);
    };
    stateListeners.add(sync);
    sync({ ...sharedPushState });
    return () => {
      stateListeners.delete(sync);
    };
  }, []);

  useEffect(() => {
    if (!autoInit) {
      setLoading(false);
      return;
    }
    if (sharedPushState.initialized) {
      setLoading(false);
      return;
    }
    if (initStartedRef.current) return;
    initStartedRef.current = true;

    const setup = async () => {
      try {
        if (isInPreviewIframe()) {
          updateSharedPushState({ supported: false });
          setLoading(false);
          return;
        }

        const hasNotificationAPI = 'Notification' in window;
        const hasServiceWorker = 'serviceWorker' in navigator;
        if (!hasNotificationAPI || !hasServiceWorker) {
          updateSharedPushState({ supported: false });
          setLoading(false);
          return;
        }

        updateSharedPushState({
          supported: true,
          permission: Notification.permission,
        });

        // Sincroniza em tempo real se o usuário desbloquear notificações nas configurações do navegador (PC/Celular)
        if (
          !globalListenersAttached &&
          'permissions' in navigator &&
          typeof navigator.permissions.query === 'function'
        ) {
          navigator.permissions
            .query({ name: 'notifications' as PermissionName })
            .then((permStatus) => {
              permStatus.onchange = () => {
                if ('Notification' in window) {
                  updateSharedPushState({ permission: Notification.permission });
                }
              };
            })
            .catch(() => {
              /* noop */
            });
        }

        const { data, error } = await supabase.functions.invoke('onesignal-config');
        if (error || !data?.appId) {
          console.error('[push] config error', error);
          setLoading(false);
          return;
        }

        await initOneSignal(data.appId);

        const isOptedIn = OneSignal.User?.PushSubscription?.optedIn ?? false;
        const id = OneSignal.User?.PushSubscription?.id ?? null;
        updateSharedPushState({
          initialized: true,
          subscribed: isOptedIn,
          playerId: id,
          permission: 'Notification' in window ? Notification.permission : 'default',
        });

        if (!globalListenersAttached) {
          globalListenersAttached = true;
          OneSignal.User?.PushSubscription?.addEventListener(
            'change',
            (event: { current: { optedIn: boolean; id: string | null } }) => {
              console.log('[push] global change event:', event.current);
              updateSharedPushState({
                subscribed: event.current.optedIn,
                playerId: event.current.id,
                permission: 'Notification' in window ? Notification.permission : 'default',
              });
            }
          );
        }
      } catch (err) {
        console.error('[push] setup error:', err);
      } finally {
        setLoading(false);
      }
    };

    setup();
  }, [autoInit]);

  const saveSubscription = useCallback(
    async (pid: string) => {
      try {
        const deviceInfo = {
          userAgent: navigator.userAgent,
          platform: navigator.platform,
          language: navigator.language,
        };

        const { error } = await supabase
          .from('push_subscriptions')
          .upsert(
            {
              player_id: pid,
              role,
              user_id: userId ?? null,
              device_info: deviceInfo,
              ativo: true,
              updated_at: new Date().toISOString(),
            },
            { onConflict: 'player_id' }
          );

        if (error) console.error('[push] save error:', error);
        else console.log('[push] subscription salva no banco:', pid);
      } catch (err) {
        console.error('[push] saveSubscription threw:', err);
      }
    },
    [role, userId]
  );

  useEffect(() => {
    if (!playerId || !initialized || !subscribed) return;
    if (role === 'barber' && !userId) return;
    saveSubscription(playerId);
  }, [playerId, userId, initialized, subscribed, role, saveSubscription]);

  const enable = useCallback(async (): Promise<boolean> => {
    setLoading(true);
    console.log('[push] enable() iniciado');
    try {
      if (!sharedPushState.initialized) {
        const { data, error: cfgErr } = await supabase.functions.invoke('onesignal-config');
        if (!data?.appId) {
          console.error('[push] appId vazio', cfgErr);
          return false;
        }
        await initOneSignal(data.appId);
        updateSharedPushState({ initialized: true });
      }

      if ('Notification' in window) {
        const livePerm = Notification.permission;
        updateSharedPushState({ permission: livePerm });
        if (livePerm === 'denied') {
          return false;
        }
      }

      // PASSO 1: Pedir permissão via OneSignal e garantir fallback nativo para navegadores Desktop
      if ('Notification' in window && Notification.permission === 'default') {
        try {
          await OneSignal.Notifications.requestPermission();
        } catch {
          /* noop */
        }

        if (Notification.permission === 'default') {
          try {
            await Notification.requestPermission();
          } catch {
            /* noop */
          }
        }
      }

      // PASSO 2: Aguardar permissão (poll rápido — 50ms, até 20s caso o usuário demore para responder no PC)
      const waitForPermission = async (): Promise<NotificationPermission> => {
        const start = Date.now();
        while (Date.now() - start < 20000) {
          const p = 'Notification' in window ? Notification.permission : 'default';
          if (p !== 'default') return p;
          await new Promise((r) => setTimeout(r, 50));
        }
        return 'Notification' in window ? Notification.permission : 'default';
      };
      const perm = await waitForPermission();
      updateSharedPushState({ permission: perm });

      if (perm !== 'granted') {
        console.warn('[push] permissão não concedida:', perm);
        return false;
      }

      // PASSO 3: Opt-in IMEDIATO (sem delay fixo).
      // O waitForPlayerId já espera o token APNs chegar via event listener,
      // então não precisa de delay artificial.
      OneSignal.User.PushSubscription.optIn().catch(() => {/* noop */});

      // PASSO 4: Aguardar o player_id (resolve assim que o token APNs chegar)
      const pid = await waitForPlayerId(12000);

      if (pid) {
        updateSharedPushState({ playerId: pid, subscribed: true });
        // Não esperar o save — UI já pode liberar
        saveSubscription(pid);
        console.log('[push] ✅ inscrição completa');

        // Welcome push 100% fire-and-forget
        setTimeout(() => {
          supabase.functions
            .invoke('send-push', {
              body: {
                role,
                user_id: userId ?? undefined,
                title: '🔔 Notificações ativadas!',
                message: 'Você receberá avisos de novos agendamentos aqui.',
                url: role === 'admin' ? '/admin' : role === 'barber' ? '/barber' : '/',
              },
            })
            .catch((e) => console.warn('[push] welcome push falhou:', e));
        }, 1500);

        return true;
      }

      const token = OneSignal.User?.PushSubscription?.token;
      console.error('[push] ❌ player_id não chegou', {
        optedIn: OneSignal.User?.PushSubscription?.optedIn,
        hasToken: !!token,
      });
      return false;
    } catch (err) {
      console.error('[push] enable error:', err);
      return false;
    } finally {
      setLoading(false);
    }
  }, [role, userId, saveSubscription]);

  const disable = useCallback(async (): Promise<boolean> => {
    if (!sharedPushState.initialized) return false;
    try {
      setLoading(true);
      await OneSignal.User.PushSubscription.optOut();
      if (playerId) {
        await supabase
          .from('push_subscriptions')
          .update({ ativo: false, updated_at: new Date().toISOString() })
          .eq('player_id', playerId);
      }
      updateSharedPushState({ subscribed: false });
      return true;
    } catch (err) {
      console.error('[push] disable error:', err);
      return false;
    } finally {
      setLoading(false);
    }
  }, [playerId]);

  // Atualiza estado de permissão quando a janela recupera foco (ex.: usuário mudou permissão nas configurações do Chrome)
  useEffect(() => {
    if (!supported) return;
    const syncPermission = () => {
      if ('Notification' in window) {
        updateSharedPushState({ permission: Notification.permission });
      }
    };
    window.addEventListener('focus', syncPermission);
    return () => window.removeEventListener('focus', syncPermission);
  }, [supported]);

  return { supported, subscribed, permission, loading, playerId, enable, disable };
}
