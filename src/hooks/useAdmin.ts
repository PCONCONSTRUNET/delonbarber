import { useState, useEffect, useRef } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { format } from 'date-fns';
import { supabase, getAuthScope, getScopedSupabase, AuthScope } from '@/integrations/supabase/client';
import { useToast } from '@/hooks/use-toast';

export interface AdminAppointment {
  id: string;
  barber_id: string | null;
  barber?: {
    id: string;
    name: string;
    avatar_url: string | null;
    commission_percent?: number;
    user_id?: string | null;
  } | null;
  appointment_date: string;
  appointment_time: string;
  status: 'pending' | 'confirmed' | 'completed' | 'cancelled' | 'no_show';
  notes: string | null;
  total_price: number;
  total_duration: number;
  commission_percent_at_booking?: number | null;
  payment_status: string;
  payment_date: string | null;
  payment_method: string | null;
  created_at: string;
  user_id: string;
  guest_name: string | null;
  guest_phone: string | null;
  profile?: {
    name: string | null;
    phone: string | null;
  };
  services: {
    id: string;
    name: string;
    price: number;
  }[];
}

export interface Client {
  id: string;
  user_id: string;
  name: string | null;
  phone: string | null;
  avatar_url: string | null;
  created_at: string;
  total_appointments: number;
  total_spent: number;
  last_appointment: string | null;
  is_guest: boolean; // true if from guest_clients table
  has_active_package?: boolean;
}

export interface ClientNote {
  id: string;
  client_id: string;
  note: string;
  created_at: string;
}

// Cache da sessão por escopo em nível de módulo: mantém cada painel isolado e evita piscada ao trocar de aba.
const cachedAuthUserByScope: Record<AuthScope, string | null | undefined> = {
  admin: undefined,
  barber: undefined,
  client: undefined,
};

export function useIsAdmin() {
  const scope = getAuthScope();
  const scopedClient = getScopedSupabase(scope);
  const initialUid = cachedAuthUserByScope[scope];
  const [userId, setUserId] = useState<string | null>(initialUid ?? null);
  const [authReady, setAuthReady] = useState(initialUid !== undefined);

  useEffect(() => {
    let mounted = true;
    const cached = cachedAuthUserByScope[scope];
    setUserId(cached ?? null);
    setAuthReady(cached !== undefined);

    const {
      data: { subscription },
    } = scopedClient.auth.onAuthStateChange((_event, session) => {
      cachedAuthUserByScope[scope] = session?.user?.id ?? null;
      if (!mounted) return;
      setUserId(cachedAuthUserByScope[scope] ?? null);
    });

    scopedClient.auth.getSession().then(({ data: { session } }) => {
      cachedAuthUserByScope[scope] = session?.user?.id ?? null;
      if (!mounted) return;
      setUserId(cachedAuthUserByScope[scope] ?? null);
      setAuthReady(true);
    });

    return () => {
      mounted = false;
      subscription.unsubscribe();
    };
  }, [scope, scopedClient]);

  // Cacheado via React Query: ao trocar de aba no admin não dispara nova checagem,
  // eliminando o loader de tela cheia entre navegações.
  const { data: isAdmin = false, isLoading, isFetched } = useQuery({
    queryKey: ['admin', 'is-admin', scope, userId],
    queryFn: async () => {
      if (!userId) return false;
      const { data, error } = await scopedClient.rpc('has_role', {
        _user_id: userId,
        _role: 'admin',
      });
      if (error) {
        console.error('Error checking admin role:', error);
        return false;
      }
      return Boolean(data);
    },
    enabled: authReady && !!userId,
    staleTime: 10 * 60_000,
    gcTime: 30 * 60_000,
  });

  // Só exibe loading na PRIMEIRA verificação. Em trocas de aba o cache responde imediato.
  const loading = !authReady || (!!userId && isLoading && !isFetched);

  return { isAdmin, loading };
}

// Query key compartilhada entre componentes admin/barbeiro
const ADMIN_APPOINTMENTS_KEY = ['admin', 'appointments'] as const;

async function fetchAdminAppointmentsQuery(barberId?: string | null): Promise<AdminAppointment[]> {
  // Performance: limit query to a relevant window (last 90 days + future 180 days).
  const today = new Date();
  const past = new Date(today);
  past.setDate(past.getDate() - 90);
  const future = new Date(today);
  future.setDate(future.getDate() + 180);
  const fmt = (d: Date) =>
    `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

  let query = supabase
    .from('appointments')
    .select(`
      *,
      profiles!appointments_user_id_fkey(name, phone),
      barbers:barber_id(id, name, avatar_url, commission_percent, user_id)
    `)
    .gte('appointment_date', fmt(past))
    .lte('appointment_date', fmt(future))
    .order('appointment_date', { ascending: true })
    .order('appointment_time', { ascending: true });

  if (barberId) {
    query = query.eq('barber_id', barberId);
  }

  const { data: appointmentsData, error } = await query;

  if (error) {
    console.error('Error fetching appointments:', error);
    throw error;
  }

  if (!appointmentsData || appointmentsData.length === 0) {
    return [];
  }

  const appointmentIds = appointmentsData.map(apt => apt.id);
  const { data: servicesData } = await supabase
    .from('appointment_services')
    .select('appointment_id, service_id, price_at_booking, services(id, name)')
    .in('appointment_id', appointmentIds);

  const servicesByAppointment = new Map<string, { id: string; name: string; price: number }[]>();
  (servicesData || []).forEach((s: any) => {
    if (!servicesByAppointment.has(s.appointment_id)) {
      servicesByAppointment.set(s.appointment_id, []);
    }
    servicesByAppointment.get(s.appointment_id)!.push({
      id: s.services?.id,
      name: s.services?.name,
      price: s.price_at_booking,
    });
  });

  return appointmentsData.map((apt: any) => ({
    ...apt,
    barber_id: apt.barber_id ?? null,
    barber: apt.barbers ? { ...apt.barbers, commission_percent: Number(apt.barbers.commission_percent ?? 50) } : null,
    profile: apt.profiles || { name: null, phone: null },
    services: servicesByAppointment.get(apt.id) || [],
  })) as AdminAppointment[];
}

export function useAdminAppointments(barberId?: string | null) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const scope = getAuthScope();
  const scopedClient = getScopedSupabase(scope);

  const { data: appointments = [], isLoading: loading, refetch } = useQuery({
    queryKey: [...ADMIN_APPOINTMENTS_KEY, scope, barberId ?? 'all'],
    queryFn: () => fetchAdminAppointmentsQuery(barberId),
    staleTime: 30_000,
  });

  const fetchAppointments = async () => {
    await refetch();
  };

  // Realtime: invalida o cache compartilhado (debounced)
  const refetchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    const scheduleInvalidate = () => {
      if (refetchTimerRef.current) clearTimeout(refetchTimerRef.current);
      refetchTimerRef.current = setTimeout(() => {
        queryClient.invalidateQueries({ queryKey: ADMIN_APPOINTMENTS_KEY });
      }, 600);
    };

    const channel = scopedClient
      .channel(`admin-appointments-${scope}-${barberId ?? 'all'}`)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'appointments' },
        () => { scheduleInvalidate(); }
      )
      .subscribe();

    return () => {
      if (refetchTimerRef.current) clearTimeout(refetchTimerRef.current);
      scopedClient.removeChannel(channel);
    };
  }, [queryClient, scopedClient, scope, barberId]);

  async function updateAppointmentStatus(id: string, status: 'pending' | 'confirmed' | 'completed' | 'cancelled' | 'no_show') {
    const updateData: any = { status };

    if (status === 'no_show') {
      updateData.payment_status = 'pending';
      updateData.payment_method = null;
      updateData.payment_date = null;
    }

    const { error } = await supabase
      .from('appointments')
      .update(updateData)
      .eq('id', id);

    if (error) {
      toast({ title: "Erro", description: "Não foi possível atualizar.", variant: "destructive" });
      return false;
    }

    if (status === 'confirmed') {
      const apt = appointments.find(a => a.id === id);
      if (apt?.user_id) {
        const { sendPush } = await import('@/lib/oneSignalPush');
        sendPush({
          role: 'cliente',
          user_id: apt.user_id,
          title: '✅ Agendamento Confirmado',
          message: `Seu agendamento de ${apt.appointment_date} às ${apt.appointment_time?.slice(0, 5)} foi confirmado!`,
          url: '/historico',
          eventKey: 'client_appointment_confirmed',
        });
      }
    }

    if (status === 'cancelled') {
      const apt = appointments.find(a => a.id === id);
      if (apt) {
        const { sendPush, notifyAdmin: notifyAdm } = await import('@/lib/oneSignalPush');
        notifyAdm(
          '❌ Agendamento Cancelado',
          `Agendamento de ${apt.appointment_date} às ${apt.appointment_time?.slice(0, 5)} cancelado.`,
          '/admin/agenda',
          'admin_cancelled_appointment'
        );
        if (apt.user_id) {
          sendPush({
            role: 'cliente',
            user_id: apt.user_id,
            title: '❌ Agendamento Cancelado',
            message: `Seu agendamento de ${apt.appointment_date} às ${apt.appointment_time?.slice(0, 5)} foi cancelado.`,
            url: '/perfil',
            eventKey: 'client_appointment_cancelled',
          });
        }
      }
    }

    toast({ title: "Atualizado!", description: status === 'no_show' ? "Marcado como falta." : "Status alterado com sucesso." });
    queryClient.invalidateQueries({ queryKey: ADMIN_APPOINTMENTS_KEY });
    return true;
  }

  async function updatePaymentStatus(id: string, paymentStatus: string, paymentMethod?: string) {
    const updateData: any = {
      payment_status: paymentStatus,
      payment_date: paymentStatus === 'paid' ? new Date().toISOString() : null,
    };
    if (paymentMethod) updateData.payment_method = paymentMethod;

    const { error } = await supabase
      .from('appointments')
      .update(updateData)
      .eq('id', id);

    if (error) {
      toast({ title: "Erro", description: "Não foi possível atualizar pagamento.", variant: "destructive" });
      return false;
    }

    if (paymentStatus === 'paid') {
      const apt = appointments.find(a => a.id === id);
      if (apt?.user_id) {
        const { sendPush } = await import('@/lib/oneSignalPush');
        sendPush({
          role: 'cliente',
          user_id: apt.user_id,
          title: '💳 Pagamento Confirmado',
          message: `Recebemos seu pagamento de R$ ${Number(apt.total_price || 0).toFixed(2)}. Obrigado!`,
          url: '/perfil',
          eventKey: 'client_payment_confirmed',
        });
        sendPush({
          role: 'admin',
          title: '💰 Novo Pagamento',
          message: `Pagamento de R$ ${Number(apt.total_price || 0).toFixed(2)} confirmado.`,
          url: '/admin/financeiro',
          eventKey: 'admin_payment_confirmed',
        });
      }
    }

    toast({ title: "Atualizado!", description: "Pagamento registrado." });
    queryClient.invalidateQueries({ queryKey: ADMIN_APPOINTMENTS_KEY });
    return true;
  }

  async function deleteAppointment(id: string) {
    try {
      await supabase.from('blocked_slots').delete().eq('appointment_id', id);
      await supabase.from('client_package_usage').delete().eq('appointment_id', id);
      await supabase.from('loyalty_rewards').delete().eq('appointment_id', id);
      await supabase.from('ratings').delete().eq('appointment_id', id);
      await supabase.from('notifications').delete().eq('appointment_id', id);

      const { error: servicesError } = await supabase
        .from('appointment_services')
        .delete()
        .eq('appointment_id', id);

      if (servicesError) {
        console.error('Error deleting appointment services:', servicesError);
        toast({ title: "Erro", description: "Não foi possível excluir serviços do agendamento.", variant: "destructive" });
        return false;
      }

      const { error, data } = await supabase
        .from('appointments')
        .delete()
        .eq('id', id)
        .select();

      if (error) {
        console.error('Error deleting appointment:', error);
        toast({ title: "Erro", description: error.message || "Não foi possível excluir.", variant: "destructive" });
        return false;
      }

      if (!data || data.length === 0) {
        console.error('No appointment deleted - may not have permission');
        toast({ title: "Erro", description: "Agendamento não encontrado ou sem permissão.", variant: "destructive" });
        return false;
      }

      toast({ title: "Excluído!", description: "Agendamento removido." });
      queryClient.invalidateQueries({ queryKey: ADMIN_APPOINTMENTS_KEY });
      return true;
    } catch (err) {
      console.error('Unexpected error deleting appointment:', err);
      toast({ title: "Erro", description: "Erro inesperado ao excluir.", variant: "destructive" });
      return false;
    }
  }

  return { appointments, loading, fetchAppointments, updateAppointmentStatus, updatePaymentStatus, deleteAppointment };
}

const ADMIN_CLIENTS_KEY = ['admin', 'clients'] as const;

async function fetchAdminClientsQuery(barberId?: string | null): Promise<Client[]> {
    // Se scoped para um barbeiro específico, primeiro descobrimos os clientes dele
    let scopedAppointmentsQuery = supabase
      .from('appointments')
      .select('user_id, total_price, appointment_date, status')
      .neq('status', 'cancelled');
    let scopedGuestAppointmentsQuery = supabase
      .from('appointments')
      .select('guest_client_id, total_price, appointment_date, status')
      .not('guest_client_id', 'is', null)
      .neq('status', 'cancelled');
    const todayStr = format(new Date(), 'yyyy-MM-dd');
    let scopedPackagesQuery = supabase
      .from('client_packages')
      .select('user_id')
      .eq('status', 'active')
      .gte('end_date', todayStr);

    if (barberId) {
      scopedAppointmentsQuery = scopedAppointmentsQuery.eq('barber_id', barberId);
      scopedGuestAppointmentsQuery = scopedGuestAppointmentsQuery.eq('barber_id', barberId);
      scopedPackagesQuery = scopedPackagesQuery.eq('barber_id', barberId);
    }

    const [appointmentsResult, guestAppointmentsResult, activePackagesResult] = await Promise.all([
      scopedAppointmentsQuery,
      scopedGuestAppointmentsQuery,
      scopedPackagesQuery,
    ]);

    const appointments = appointmentsResult.data || [];
    const guestAppointments = guestAppointmentsResult.data || [];
    const activePackageUserIds = new Set((activePackagesResult.data || []).map(p => p.user_id));

    let profiles: any[] = [];
    let guestClients: any[] = [];

    if (barberId) {
      const barberUserIds = Array.from(new Set([
        ...appointments.map((a: any) => a.user_id),
        ...(activePackagesResult.data || []).map((p: any) => p.user_id),
      ].filter(Boolean)));
      const barberGuestIds = Array.from(new Set(
        guestAppointments.map((a: any) => a.guest_client_id).filter(Boolean)
      ));

      const [profilesRes, guestRes] = await Promise.all([
        barberUserIds.length > 0
          ? supabase.from('profiles').select('*').in('user_id', barberUserIds).order('created_at', { ascending: false })
          : Promise.resolve({ data: [], error: null }),
        barberGuestIds.length > 0
          ? supabase.from('guest_clients').select('*').in('id', barberGuestIds).order('created_at', { ascending: false })
          : Promise.resolve({ data: [], error: null }),
      ]);
      if (profilesRes.error) {
        console.error('Error fetching barber clients:', profilesRes.error);
        throw profilesRes.error;
      }
      profiles = profilesRes.data || [];
      guestClients = guestRes.data || [];
    } else {
      const [profilesResult, guestClientsResult] = await Promise.all([
        supabase
          .from('profiles')
          .select('*')
          .order('created_at', { ascending: false }),
        supabase
          .from('guest_clients')
          .select('*')
          .order('created_at', { ascending: false }),
      ]);
      if (profilesResult.error) {
        console.error('Error fetching clients:', profilesResult.error);
        throw profilesResult.error;
      }
      profiles = profilesResult.data || [];
      guestClients = guestClientsResult.data || [];
    }

    // Pre-compute stats by user_id using a Map for O(1) lookups
    const statsByUser = new Map<string, {
      total_appointments: number;
      total_spent: number;
      last_appointment: string | null;
    }>();

    appointments.forEach(apt => {
      const userId = apt.user_id;
      if (!statsByUser.has(userId)) {
        statsByUser.set(userId, {
          total_appointments: 0,
          total_spent: 0,
          last_appointment: null
        });
      }
      
      const stats = statsByUser.get(userId)!;
      stats.total_appointments++;
      
      if (apt.status === 'completed') {
        stats.total_spent += Number(apt.total_price || 0);
      }
      
      if (!stats.last_appointment || apt.appointment_date > stats.last_appointment) {
        stats.last_appointment = apt.appointment_date;
      }
    });

    // Pre-compute stats for guest clients
    const statsByGuestClient = new Map<string, {
      total_appointments: number;
      total_spent: number;
      last_appointment: string | null;
    }>();

    guestAppointments.forEach(apt => {
      const guestId = apt.guest_client_id;
      if (!guestId) return;
      
      if (!statsByGuestClient.has(guestId)) {
        statsByGuestClient.set(guestId, {
          total_appointments: 0,
          total_spent: 0,
          last_appointment: null
        });
      }
      
      const stats = statsByGuestClient.get(guestId)!;
      stats.total_appointments++;
      
      if (apt.status === 'completed') {
        stats.total_spent += Number(apt.total_price || 0);
      }
      
      if (!stats.last_appointment || apt.appointment_date > stats.last_appointment) {
        stats.last_appointment = apt.appointment_date;
      }
    });

    // Map profiles with pre-computed stats
    const clientsFromProfiles: Client[] = profiles.map(profile => {
      const stats = statsByUser.get(profile.user_id) || {
        total_appointments: 0,
        total_spent: 0,
        last_appointment: null
      };

      return {
        ...profile,
        total_appointments: stats.total_appointments,
        total_spent: stats.total_spent,
        last_appointment: stats.last_appointment,
        is_guest: false,
        has_active_package: activePackageUserIds.has(profile.user_id)
      };
    });

    // Map guest clients with their stats
    const clientsFromGuests: Client[] = guestClients.map(guest => {
      const stats = statsByGuestClient.get(guest.id) || {
        total_appointments: guest.total_visits || 0,
        total_spent: Number(guest.total_spent) || 0,
        last_appointment: guest.last_visit_at
      };

      return {
        id: guest.id,
        user_id: guest.id, // Use guest id as user_id for consistency
        name: guest.name,
        phone: guest.phone,
        avatar_url: null,
        created_at: guest.created_at,
        total_appointments: stats.total_appointments || guest.total_visits || 0,
        total_spent: stats.total_spent || Number(guest.total_spent) || 0,
        last_appointment: stats.last_appointment || guest.last_visit_at,
        is_guest: true,
        has_active_package: false
      };
    });

    // Combine both lists, profiles first then guests
    const allClients = [...clientsFromProfiles, ...clientsFromGuests];
    
    // Sort by created_at descending
    allClients.sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());

    return allClients;
  }

export function useAdminClients(barberId?: string | null) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const scope = getAuthScope();

  const { data: clients = [], isLoading: loading, refetch } = useQuery({
    queryKey: [...ADMIN_CLIENTS_KEY, scope, barberId ?? 'all'],
    queryFn: () => fetchAdminClientsQuery(barberId),
    staleTime: 60_000,
  });

  const fetchClients = async () => { await refetch(); };

  async function deleteClient(userId: string, isGuest: boolean = false) {
    try {
      if (isGuest) {
        // Delete guest client
        // 1. Get all appointments for this guest client
        const { data: appointments } = await supabase
          .from('appointments')
          .select('id')
          .eq('guest_client_id', userId);

        // 2. Delete appointment_services for those appointments
        if (appointments && appointments.length > 0) {
          const appointmentIds = appointments.map(a => a.id);
          await supabase
            .from('appointment_services')
            .delete()
            .in('appointment_id', appointmentIds);
          
          // 3. Delete blocked_slots for those appointments
          await supabase
            .from('blocked_slots')
            .delete()
            .in('appointment_id', appointmentIds);
        }

        // 4. Update appointments to remove guest_client_id reference
        await supabase
          .from('appointments')
          .update({ guest_client_id: null })
          .eq('guest_client_id', userId);

        // 5. Delete guest_client
        const { error } = await supabase
          .from('guest_clients')
          .delete()
          .eq('id', userId);

        if (error) {
          console.error('Error deleting guest client:', error);
          toast({ title: "Erro", description: "Não foi possível excluir cliente.", variant: "destructive" });
          return false;
        }
      } else {
        // Delete regular client (profile)
        // 1. Get all client packages for this user
        const { data: clientPackages } = await supabase
          .from('client_packages')
          .select('id')
          .eq('user_id', userId);

        // 2. Delete client_package_usage for those packages
        if (clientPackages && clientPackages.length > 0) {
          const packageIds = clientPackages.map(p => p.id);
          await supabase
            .from('client_package_usage')
            .delete()
            .in('client_package_id', packageIds);
        }

        // 3. Delete client_packages
        await supabase
          .from('client_packages')
          .delete()
          .eq('user_id', userId);

        // 4. Get profile id for client_notes
        const { data: profile } = await supabase
          .from('profiles')
          .select('id')
          .eq('user_id', userId)
          .maybeSingle();

        if (profile) {
          // 5. Delete client_notes
          await supabase
            .from('client_notes')
            .delete()
            .eq('client_id', profile.id);
        }

        // 6. Get all appointments for this user
        const { data: appointments } = await supabase
          .from('appointments')
          .select('id')
          .eq('user_id', userId);

        // 7. Delete appointment_services for those appointments
        if (appointments && appointments.length > 0) {
          const appointmentIds = appointments.map(a => a.id);
          await supabase
            .from('appointment_services')
            .delete()
            .in('appointment_id', appointmentIds);
        }

        // 8. Delete appointments
        await supabase
          .from('appointments')
          .delete()
          .eq('user_id', userId);

        // 9. Delete profile
        const { error } = await supabase
          .from('profiles')
          .delete()
          .eq('user_id', userId);

        if (error) {
          console.error('Error deleting profile:', error);
          toast({ title: "Erro", description: "Não foi possível excluir cliente.", variant: "destructive" });
          return false;
        }
      }

      toast({ title: "Cliente excluído!", description: "Todos os dados foram removidos." });
      queryClient.invalidateQueries({ queryKey: ADMIN_CLIENTS_KEY });
      queryClient.invalidateQueries({ queryKey: ADMIN_APPOINTMENTS_KEY });
      return true;
    } catch (error) {
      console.error('Error deleting client:', error);
      toast({ title: "Erro", description: "Não foi possível excluir cliente.", variant: "destructive" });
      return false;
    }
  }

  return { clients, loading, fetchClients, deleteClient };
}


export function useClientNotes(clientId: string | null) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const queryKey = ['admin', 'client-notes', clientId] as const;

  const { data: notes = [], isLoading: loading, refetch } = useQuery({
    queryKey,
    queryFn: async (): Promise<ClientNote[]> => {
      if (!clientId) return [];
      const { data, error } = await supabase
        .from('client_notes')
        .select('*')
        .eq('client_id', clientId)
        .order('created_at', { ascending: false });
      if (error) throw error;
      return data || [];
    },
    enabled: !!clientId,
    staleTime: 60_000,
  });

  const fetchNotes = async () => { await refetch(); };

  async function addNote(note: string) {
    if (!clientId) return false;

    const { data: { user } } = await supabase.auth.getUser();

    const { error } = await supabase
      .from('client_notes')
      .insert({ client_id: clientId, note, admin_id: user?.id });

    if (error) {
      toast({ title: "Erro", description: "Não foi possível adicionar nota.", variant: "destructive" });
      return false;
    }

    toast({ title: "Nota adicionada!" });
    queryClient.invalidateQueries({ queryKey });
    return true;
  }

  return { notes, loading, addNote, fetchNotes };
}

const ADMIN_SERVICES_KEY = ['admin', 'services'] as const;

export function useAdminServices() {
  const { toast } = useToast();
  const queryClient = useQueryClient();

  const { data: services = [], isLoading: loading, refetch } = useQuery({
    queryKey: ADMIN_SERVICES_KEY,
    queryFn: async (): Promise<any[]> => {
      const { data, error } = await supabase
        .from('services')
        .select('*')
        .eq('is_active', true)
        .order('category', { ascending: true })
        .order('price', { ascending: false });
      if (error) throw error;
      return data || [];
    },
    staleTime: 5 * 60_000, // serviços mudam raramente
  });

  const fetchServices = async () => { await refetch(); };
  const invalidate = () => queryClient.invalidateQueries({ queryKey: ADMIN_SERVICES_KEY });

  async function createService(service: any) {
    const { error } = await supabase.from('services').insert(service);
    if (error) {
      toast({ title: "Erro", description: "Não foi possível criar serviço.", variant: "destructive" });
      return false;
    }
    toast({ title: "Serviço criado!" });
    invalidate();
    return true;
  }

  async function updateService(id: string, service: any) {
    const { error } = await supabase.from('services').update(service).eq('id', id);
    if (error) {
      toast({ title: "Erro", description: "Não foi possível atualizar.", variant: "destructive" });
      return false;
    }
    toast({ title: "Serviço atualizado!" });
    invalidate();
    return true;
  }

  async function deleteService(id: string) {
    const { error, data } = await supabase
      .from('services')
      .update({ is_active: false })
      .eq('id', id)
      .select();

    if (error) {
      console.error('Delete service error:', error);
      toast({ title: "Erro", description: error.message || "Não foi possível remover.", variant: "destructive" });
      return false;
    }

    if (!data || data.length === 0) {
      toast({ title: "Erro", description: "Serviço não encontrado ou sem permissão.", variant: "destructive" });
      return false;
    }

    toast({ title: "Serviço removido!" });
    invalidate();
    return true;
  }

  return { services, loading, fetchServices, createService, updateService, deleteService };
}

export function useBusinessStatus() {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const queryKey = ['admin', 'business-status'] as const;

  const { data: isOpen = true, isLoading: loading } = useQuery({
    queryKey,
    queryFn: async (): Promise<boolean> => {
      const today = new Date().getDay();
      const { data } = await supabase
        .from('business_hours')
        .select('is_open')
        .eq('day_of_week', today)
        .is('barber_id', null) // horário geral; cada barbeiro pode ter linhas próprias
        .maybeSingle();
      return data?.is_open ?? false;
    },
    staleTime: 60_000,
  });

  async function toggleStatus() {
    const today = new Date().getDay();
    const { error } = await supabase
      .from('business_hours')
      .update({ is_open: !isOpen })
      .eq('day_of_week', today);

    if (error) {
      toast({ title: "Erro", description: "Não foi possível alterar status.", variant: "destructive" });
      return;
    }

    // Atualização otimista + invalidar
    queryClient.setQueryData(queryKey, !isOpen);
    queryClient.invalidateQueries({ queryKey });
    toast({ title: isOpen ? "Barbearia fechada!" : "Barbearia aberta!" });
  }

  return { isOpen, loading, toggleStatus };
}

