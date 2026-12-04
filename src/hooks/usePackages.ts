import { useState, useEffect } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { useToast } from '@/hooks/use-toast';
import { addDays, format } from 'date-fns';

export interface Package {
  id: string;
  name: string;
  description: string | null;
  price: number;
  duration_days: number;
  discount_percent: number;
  benefits: string[] | null;
  is_active: boolean;
  created_at: string;
  type: 'flexible' | 'sequential';
}

export interface PackageBenefit {
  id: string;
  package_id: string;
  service_id: string;
  quantity: number;
  weekly_limit: number | null;
  service?: {
    id: string;
    name: string;
    price: number;
  };
}

export interface PackageCycle {
  id: string;
  package_id: string;
  sequence_order: number;
  service_id: string;
  service?: {
    id: string;
    name: string;
    price: number;
    duration_minutes: number;
  };
}

export interface ClientPackageUsage {
  id: string;
  client_package_id: string;
  service_id: string;
  used_at: string;
}

export interface ClientPackage {
  id: string;
  user_id: string;
  package_id: string;
  barber_id?: string | null;
  barber?: {
    id: string;
    name: string;
    avatar_url: string | null;
  } | null;
  price_at_purchase?: number | null;
  start_date: string;
  end_date: string;
  status: 'active' | 'expired' | 'cancelled' | 'pending';
  created_at: string;
  profile?: {
    name: string | null;
    phone: string | null;
  };
  package?: {
    name: string;
    price: number;
    discount_percent: number;
    type?: 'flexible' | 'sequential';
  };
  benefits?: PackageBenefit[];
  cycles?: PackageCycle[];
  usage?: ClientPackageUsage[];
}

export function useAdminPackages() {
  const [packages, setPackages] = useState<Package[]>([]);
  const [loading, setLoading] = useState(true);
  const { toast } = useToast();

  async function fetchPackages() {
    setLoading(true);
    const { data, error } = await supabase
      .from('packages')
      .select('*')
      .order('created_at', { ascending: false });

    if (error) {
      console.error('Error fetching packages:', error);
      toast({ title: 'Erro', description: 'Não foi possível carregar pacotes.', variant: 'destructive' });
    } else {
      const normalized: Package[] = (data || []).map((p) => ({
        ...p,
        is_active: p.is_active ?? true,
        created_at: p.created_at ?? '',
        type: (p.type === 'sequential' ? 'sequential' : 'flexible') as 'flexible' | 'sequential',
      }));
      setPackages(normalized);
    }
    setLoading(false);
  }

  useEffect(() => {
    fetchPackages();
  }, []);

  async function createPackage(pkg: Omit<Package, 'id' | 'created_at'>) {
    const { data, error } = await supabase.from('packages').insert(pkg).select().single();

    if (error) {
      toast({ title: 'Erro', description: 'Não foi possível criar pacote.', variant: 'destructive' });
      return null;
    }

    toast({ title: 'Pacote criado!' });
    fetchPackages();
    return data;
  }

  async function updatePackage(id: string, pkg: Partial<Package>) {
    const { error } = await supabase.from('packages').update(pkg).eq('id', id);

    if (error) {
      toast({ title: 'Erro', description: 'Não foi possível atualizar.', variant: 'destructive' });
      return false;
    }

    toast({ title: 'Pacote atualizado!' });
    fetchPackages();
    return true;
  }

  async function deletePackage(id: string) {
    const { error } = await supabase.from('packages').update({ is_active: false }).eq('id', id);

    if (error) {
      toast({ title: 'Erro', description: 'Não foi possível remover.', variant: 'destructive' });
      return false;
    }

    toast({ title: 'Pacote removido!' });
    fetchPackages();
    return true;
  }

  return { packages, loading, fetchPackages, createPackage, updatePackage, deletePackage };
}

export function usePackageBenefits(packageId: string | null) {
  const [benefits, setBenefits] = useState<PackageBenefit[]>([]);
  const [loading, setLoading] = useState(false);
  const { toast } = useToast();

  async function fetchBenefits() {
    if (!packageId) return;
    setLoading(true);

    const { data, error } = await supabase
      .from('package_benefits')
      .select('*, services(id, name, price)')
      .eq('package_id', packageId);

    if (error) {
      console.error('Error fetching benefits:', error);
    } else {
      const formattedBenefits = (data || []).map((b: any) => ({
        id: b.id,
        package_id: b.package_id,
        service_id: b.service_id,
        quantity: b.quantity,
        weekly_limit: b.weekly_limit,
        service: b.services,
      }));
      setBenefits(formattedBenefits);
    }
    setLoading(false);
  }

  useEffect(() => {
    fetchBenefits();
  }, [packageId]);

  async function saveBenefits(newBenefits: { service_id: string; quantity: number; weekly_limit: number | null }[]) {
    if (!packageId) return false;

    // Delete existing benefits
    await supabase.from('package_benefits').delete().eq('package_id', packageId);

    // Insert new benefits
    if (newBenefits.length > 0) {
      const { error } = await supabase.from('package_benefits').insert(
        newBenefits.map((b) => ({
          package_id: packageId,
          service_id: b.service_id,
          quantity: b.quantity,
          weekly_limit: b.weekly_limit,
        }))
      );

      if (error) {
        toast({ title: 'Erro', description: 'Não foi possível salvar benefícios.', variant: 'destructive' });
        return false;
      }
    }

    toast({ title: 'Benefícios salvos!' });
    fetchBenefits();
    return true;
  }

  return { benefits, loading, fetchBenefits, saveBenefits };
}

export function usePackageCycles(packageId: string | null) {
  const [cycles, setCycles] = useState<PackageCycle[]>([]);
  const [loading, setLoading] = useState(false);
  const { toast } = useToast();

  async function fetchCycles() {
    if (!packageId) return;
    setLoading(true);

    const { data, error } = await supabase
      .from('package_cycles')
      .select('*, services(id, name, price, duration_minutes)')
      .eq('package_id', packageId)
      .order('sequence_order', { ascending: true });

    if (error) {
      console.error('Error fetching cycles:', error);
    } else {
      const formattedCycles = (data || []).map((c: any) => ({
        id: c.id,
        package_id: c.package_id,
        sequence_order: c.sequence_order,
        service_id: c.service_id,
        service: c.services,
      }));
      setCycles(formattedCycles);
    }
    setLoading(false);
  }

  useEffect(() => {
    fetchCycles();
  }, [packageId]);

  async function saveCycles(newCycles: { sequence_order: number; service_id: string }[]) {
    if (!packageId) return false;

    // Delete existing cycles
    await supabase.from('package_cycles').delete().eq('package_id', packageId);

    // Insert new cycles
    if (newCycles.length > 0) {
      const { error } = await supabase.from('package_cycles').insert(
        newCycles.map((c) => ({
          package_id: packageId,
          sequence_order: c.sequence_order,
          service_id: c.service_id,
        }))
      );

      if (error) {
        toast({ title: 'Erro', description: 'Não foi possível salvar os ciclos.', variant: 'destructive' });
        return false;
      }
    }

    toast({ title: 'Ciclos salvos com sucesso!' });
    fetchCycles();
    return true;
  }

  return { cycles, loading, fetchCycles, saveCycles };
}

export function useClientPackages() {
  const [subscriptions, setSubscriptions] = useState<ClientPackage[]>([]);
  const [loading, setLoading] = useState(true);
  const { toast } = useToast();
  const queryClient = useQueryClient();

  function invalidateAvailability() {
    queryClient.invalidateQueries({ queryKey: ['subscription', 'availability'] });
  }

  async function fetchSubscriptions() {
    setLoading(true);

    // Fetch client_packages with packages and barber join
    const { data, error } = await supabase
      .from('client_packages')
      .select(`
        *,
        packages(name, price, discount_percent, type),
        barbers:barber_id(id, name, avatar_url)
      `)
      .order('created_at', { ascending: false });

    if (error) {
      console.error('Error fetching subscriptions:', error);
      setLoading(false);
      return;
    }

    if (!data || data.length === 0) {
      setSubscriptions([]);
      setLoading(false);
      return;
    }

    // Get unique IDs for batch queries
    const userIds = [...new Set(data.map(sub => sub.user_id))];
    const packageIds = [...new Set(data.map(sub => sub.package_id))];
    const subscriptionIds = data.map(sub => sub.id);

    // Fetch profiles, benefits, cycles, and usage in parallel
    const [profilesResult, benefitsResult, cyclesResult, usageResult] = await Promise.all([
      supabase
        .from('profiles')
        .select('user_id, name, phone')
        .in('user_id', userIds),
      supabase
        .from('package_benefits')
        .select('*, services(id, name, price)')
        .in('package_id', packageIds),
      supabase
        .from('package_cycles')
        .select('*, services(id, name, price, duration_minutes)')
        .in('package_id', packageIds)
        .order('sequence_order', { ascending: true }),
      supabase
        .from('client_package_usage')
        .select('*')
        .in('client_package_id', subscriptionIds)
    ]);

    // Create lookup maps for O(1) access
    const profilesByUserId: Record<string, { name: string | null; phone: string | null }> = {};
    (profilesResult.data || []).forEach((p: any) => {
      profilesByUserId[p.user_id] = { name: p.name, phone: p.phone };
    });

    const benefitsByPackage: Record<string, PackageBenefit[]> = {};
    (benefitsResult.data || []).forEach((b: any) => {
      const formatted = {
        id: b.id,
        package_id: b.package_id,
        service_id: b.service_id,
        quantity: b.quantity,
        weekly_limit: b.weekly_limit,
        service: b.services,
      };
      if (!benefitsByPackage[b.package_id]) {
        benefitsByPackage[b.package_id] = [];
      }
      benefitsByPackage[b.package_id].push(formatted);
    });

    const cyclesByPackage: Record<string, PackageCycle[]> = {};
    (cyclesResult.data || []).forEach((c: any) => {
      const formatted = {
        id: c.id,
        package_id: c.package_id,
        sequence_order: c.sequence_order,
        service_id: c.service_id,
        service: c.services,
      };
      if (!cyclesByPackage[c.package_id]) {
        cyclesByPackage[c.package_id] = [];
      }
      cyclesByPackage[c.package_id].push(formatted);
    });

    const usageBySubscription: Record<string, ClientPackageUsage[]> = {};
    (usageResult.data || []).forEach((u: any) => {
      if (!usageBySubscription[u.client_package_id]) {
        usageBySubscription[u.client_package_id] = [];
      }
      usageBySubscription[u.client_package_id].push(u);
    });

    // Map subscriptions with all data
    const subscriptionsWithDetails: ClientPackage[] = data.map((sub: any) => ({
      ...sub,
      status: sub.status as 'active' | 'expired' | 'cancelled' | 'pending',
      barber: sub.barbers || null,
      profile: profilesByUserId[sub.user_id] || { name: null, phone: null },
      package: sub.packages || { name: 'Pacote', price: 0, discount_percent: 0, type: 'flexible' },
      benefits: benefitsByPackage[sub.package_id] || [],
      cycles: cyclesByPackage[sub.package_id] || [],
      usage: usageBySubscription[sub.id] || [],
    }));

    setSubscriptions(subscriptionsWithDetails);
    setLoading(false);
  }

  useEffect(() => {
    fetchSubscriptions();
  }, []);

  async function addSubscription(userId: string, packageId: string, startDate: string, barberId?: string | null) {
    const { data: pkg } = await supabase
      .from('packages')
      .select('duration_days, price')
      .eq('id', packageId)
      .single();

    if (!pkg) {
      toast({ title: 'Erro', description: 'Pacote não encontrado.', variant: 'destructive' });
      return false;
    }

    const endDate = format(addDays(new Date(startDate + 'T00:00:00'), pkg.duration_days), 'yyyy-MM-dd');

    const { error } = await supabase.from('client_packages').insert({
      user_id: userId,
      package_id: packageId,
      barber_id: barberId || null,
      price_at_purchase: pkg.price,
      start_date: startDate,
      end_date: endDate,
      status: 'active',
    });

    if (error) {
      const msg = error.message || '';
      if (msg.includes('SUBSCRIPTION_LIMIT_REACHED')) {
        toast({
          title: 'Limite atingido',
          description: 'O limite geral de assinaturas ativas já foi atingido. Aumente o limite na aba Regras para adicionar.',
          variant: 'destructive',
        });
      } else {
        toast({ title: 'Erro', description: 'Não foi possível adicionar assinatura.', variant: 'destructive' });
      }
      return false;
    }

    toast({ title: 'Assinatura adicionada!' });
    invalidateAvailability();
    fetchSubscriptions();
    return true;
  }

  async function cancelSubscription(id: string) {
    const { error } = await supabase
      .from('client_packages')
      .update({ status: 'cancelled' })
      .eq('id', id);

    if (error) {
      toast({ title: 'Erro', description: 'Não foi possível cancelar.', variant: 'destructive' });
      return false;
    }

    toast({ title: 'Assinatura cancelada!' });
    invalidateAvailability();
    fetchSubscriptions();
    return true;
  }

  async function confirmSubscription(id: string) {
    const { error } = await supabase
      .from('client_packages')
      .update({ status: 'active' })
      .eq('id', id);

    if (error) {
      const msg = error.message || '';
      if (msg.includes('SUBSCRIPTION_LIMIT_REACHED')) {
        toast({
          title: 'Limite atingido',
          description: 'O limite geral de assinaturas ativas já foi atingido. Libere uma vaga ou aumente o limite na aba Regras.',
          variant: 'destructive',
        });
      } else {
        toast({ title: 'Erro', description: 'Não foi possível confirmar.', variant: 'destructive' });
      }
      return false;
    }

    toast({ title: 'Assinatura confirmada!' });
    invalidateAvailability();
    fetchSubscriptions();
    return true;
  }

  async function deleteSubscription(id: string) {
    // First delete usage records
    await supabase
      .from('client_package_usage')
      .delete()
      .eq('client_package_id', id);

    // Then delete the subscription
    const { error } = await supabase
      .from('client_packages')
      .delete()
      .eq('id', id);

    if (error) {
      toast({ title: 'Erro', description: 'Não foi possível excluir.', variant: 'destructive' });
      return false;
    }

    toast({ title: 'Assinatura excluída!' });
    invalidateAvailability();
    fetchSubscriptions();
    return true;
  }

  async function registerUsage(clientPackageId: string, serviceId: string, appointmentId?: string) {
    const { error } = await supabase.from('client_package_usage').insert({
      client_package_id: clientPackageId,
      service_id: serviceId,
      appointment_id: appointmentId || null,
    });

    if (error) {
      toast({ title: 'Erro', description: 'Não foi possível registrar uso.', variant: 'destructive' });
      return false;
    }

    fetchSubscriptions();
    return true;
  }

  return { subscriptions, loading, fetchSubscriptions, addSubscription, confirmSubscription, cancelSubscription, deleteSubscription, registerUsage };
}