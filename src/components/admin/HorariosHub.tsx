import { useState } from 'react';
import { CalendarClock, CalendarOff, Clock, ShieldOff, Ban } from 'lucide-react';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { BusinessHoursManager } from '@/components/admin/BusinessHoursManager';
import { SpecialScheduleManager } from '@/components/admin/SpecialScheduleManager';
import { HolidaysAgendaView } from '@/components/admin/HolidaysAgendaView';
import { SubscriberBlockedDatesManager } from '@/components/admin/SubscriberBlockedDatesManager';
import { BlockedSlotsManager } from '@/components/admin/BlockedSlotsManager';

interface HorariosHubProps {
  fixedBarberId?: string;
  defaultBarberId?: string | null;
  onBusinessHoursSaved?: () => void;
}

export function HorariosHub({
  fixedBarberId,
  defaultBarberId,
  onBusinessHoursSaved,
}: HorariosHubProps) {
  const [activeTab, setActiveTab] = useState('padrao');

  return (
    <div className="space-y-4 md:space-y-6">
      <div>
        <h1 className="font-display text-2xl md:text-3xl font-bold">Horários</h1>
        <p className="text-xs sm:text-sm text-muted-foreground mt-1">
          Configure em um só lugar o horário padrão da barbearia, datas personalizadas, agenda de feriados automáticos, bloqueios VIP e bloqueios pontuais de horários.
        </p>
      </div>

      <Tabs value={activeTab} onValueChange={setActiveTab} className="w-full">
        <div className="overflow-x-auto pb-1 mb-4">
          <TabsList className="inline-flex h-10 w-max gap-1">
            <TabsTrigger value="padrao" className="text-xs sm:text-sm px-3 gap-1.5 whitespace-nowrap">
              <Clock className="h-3.5 w-3.5" />
              Horário Padrão
            </TabsTrigger>
            <TabsTrigger value="personalizado" className="text-xs sm:text-sm px-3 gap-1.5 whitespace-nowrap">
              <CalendarClock className="h-3.5 w-3.5" />
              Data Personalizada
            </TabsTrigger>
            <TabsTrigger value="feriados" className="text-xs sm:text-sm px-3 gap-1.5 whitespace-nowrap">
              <CalendarOff className="h-3.5 w-3.5" />
              Feriados
            </TabsTrigger>
            <TabsTrigger value="vip" className="text-xs sm:text-sm px-3 gap-1.5 whitespace-nowrap">
              <ShieldOff className="h-3.5 w-3.5" />
              Bloq. VIP
            </TabsTrigger>
            <TabsTrigger value="bloquear" className="text-xs sm:text-sm px-3 gap-1.5 whitespace-nowrap">
              <Ban className="h-3.5 w-3.5" />
              Bloquear Horário
            </TabsTrigger>
          </TabsList>
        </div>

        <TabsContent value="padrao" className="mt-0">
          <BusinessHoursManager
            fixedBarberId={fixedBarberId}
            defaultBarberId={defaultBarberId}
            onSaved={onBusinessHoursSaved}
          />
        </TabsContent>

        <TabsContent value="personalizado" className="mt-0">
          <SpecialScheduleManager
            fixedBarberId={fixedBarberId}
            defaultBarberId={defaultBarberId}
          />
        </TabsContent>

        <TabsContent value="feriados" className="mt-0">
          <HolidaysAgendaView
            fixedBarberId={fixedBarberId}
            defaultBarberId={defaultBarberId}
          />
        </TabsContent>

        <TabsContent value="vip" className="mt-0">
          <SubscriberBlockedDatesManager
            fixedBarberId={fixedBarberId}
            defaultBarberId={defaultBarberId}
          />
        </TabsContent>

        <TabsContent value="bloquear" className="mt-0">
          <BlockedSlotsManager
            fixedBarberId={fixedBarberId}
            defaultBarberId={defaultBarberId}
          />
        </TabsContent>
      </Tabs>
    </div>
  );
}
