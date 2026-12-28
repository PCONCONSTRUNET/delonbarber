import React, { createContext, useContext, useEffect, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { adminSupabase, getAuthScope } from '@/integrations/supabase/client';
import { playNotificationSound, showBrowserNotification, requestNotificationPermission } from '@/lib/notifications';
import { toast } from 'sonner';

interface AdminNotificationContextValue {
  pendingCount: number;
  isAdmin: boolean;
}

const AdminNotificationContext = createContext<AdminNotificationContextValue | null>(null);

export function useGlobalAdminNotifications() {
  const context = useContext(AdminNotificationContext);
  if (!context) {
    throw new Error('useGlobalAdminNotifications must be used within AdminNotificationProvider');
  }
  return context;
}

export function AdminNotificationProvider({ children }: { children: React.ReactNode }) {
  const { pathname } = useLocation();
  const isAdminRoute = getAuthScope(pathname) === 'admin';
  const [isAdmin, setIsAdmin] = useState(false);
  const [pendingCount, setPendingCount] = useState(0);
  const [initialLoadComplete, setInitialLoadComplete] = useState(false);

  // Check if user is admin (somente dentro de /admin*)
  useEffect(() => {
    if (!isAdminRoute) {
      setIsAdmin(false);
      return;
    }

    async function checkAdmin(userId?: string | null) {
      if (!userId) {
        setIsAdmin(false);
        return;
      }

      const { data: roles } = await adminSupabase
        .from('user_roles')
        .select('role')
        .eq('user_id', userId)
        .eq('role', 'admin');

      const hasAdminRole = roles && roles.length > 0;
      setIsAdmin(hasAdminRole);

      if (hasAdminRole) {
        // Request browser notification permission for foreground alerts
        await requestNotificationPermission();
      }
    }

    adminSupabase.auth.getSession().then(({ data: { session } }) => {
      void checkAdmin(session?.user?.id ?? null);
    });

    const { data: { subscription } } = adminSupabase.auth.onAuthStateChange((_event, session) => {
      setTimeout(() => {
        void checkAdmin(session?.user?.id ?? null);
      }, 0);
    });

    return () => subscription.unsubscribe();
  }, [isAdminRoute]);

  // Subscribe to new appointments for admins
  useEffect(() => {
    if (!isAdminRoute || !isAdmin) return;

    // Fetch initial pending count
    async function fetchPendingCount() {
      const { count } = await adminSupabase
        .from('appointments')
        .select('*', { count: 'exact', head: true })
        .eq('status', 'pending');

      setPendingCount(count || 0);
      
      // Mark initial load complete after a short delay
      setTimeout(() => setInitialLoadComplete(true), 2000);
    }

    fetchPendingCount();

    // Subscribe to realtime changes
    const channel = adminSupabase
      .channel('global-admin-notifications')
      .on(
        'postgres_changes',
        {
          event: 'INSERT',
          schema: 'public',
          table: 'appointments'
        },
        async (payload) => {
          // Skip during initial load
          if (!initialLoadComplete) return;

          const newAppointment = payload.new as any;

          // Reserva aguardando pagamento online: só avisa quando for paga (sino e push)
          if (newAppointment.payment_expires_at) return;
          
          // Skip if this appointment was just created by this client window
          if ((window as any).__lastCreatedAppointmentId === newAppointment.id) {
            // Update pending count anyway
            if (newAppointment.status === 'pending' || newAppointment.status === 'confirmed') {
              setPendingCount(prev => prev + 1);
            }
            return;
          }

          // Get client info
          let clientName = 'Novo cliente';
          
          if (newAppointment.guest_name) {
            clientName = newAppointment.guest_name;
          } else if (newAppointment.user_id) {
            const { data: profile } = await adminSupabase
              .from('profiles')
              .select('name')
              .eq('user_id', newAppointment.user_id)
              .maybeSingle();
            
            if (profile?.name) {
              clientName = profile.name;
            }
          }

          const time = newAppointment.appointment_time?.slice(0, 5) || '';
          const date = newAppointment.appointment_date || '';

          // Play notification sound
          playNotificationSound();

          // Show toast notification
          toast.success(`🗓️ Novo agendamento!`, {
            description: `${clientName} agendou para ${date} às ${time}`,
            duration: 10000,
          });

          // Show browser notification (works even when tab is not focused)
          showBrowserNotification(
            '🗓️ Novo Agendamento!',
            `${clientName} agendou para ${date} às ${time}`,
            () => {
              window.focus();
              window.location.href = '/admin/agenda';
            }
          );

          // Update pending count
          if (newAppointment.status === 'pending' || newAppointment.status === 'confirmed') {
            setPendingCount(prev => prev + 1);
          }
        }
      )
      .on(
        'postgres_changes',
        {
          event: 'UPDATE',
          schema: 'public',
          table: 'appointments'
        },
        (payload) => {
          const updated = payload.new as any;
          const old = payload.old as any;

          // Update pending count based on status change
          if (updated.status !== old.status) {
            if (['pending', 'confirmed'].includes(old.status) && !['pending', 'confirmed'].includes(updated.status)) {
              setPendingCount(prev => Math.max(0, prev - 1));
            } else if (!['pending', 'confirmed'].includes(old.status) && ['pending', 'confirmed'].includes(updated.status)) {
              setPendingCount(prev => prev + 1);
            }
          }
        }
      )
      .subscribe();

    return () => {
      adminSupabase.removeChannel(channel);
    };
  }, [isAdminRoute, isAdmin, initialLoadComplete]);

  return (
    <AdminNotificationContext.Provider value={{ pendingCount, isAdmin }}>
      {children}
    </AdminNotificationContext.Provider>
  );
}
