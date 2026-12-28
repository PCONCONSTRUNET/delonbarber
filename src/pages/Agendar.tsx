import { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { motion, AnimatePresence } from 'framer-motion';
import { ChevronRight, ChevronLeft, History, ArrowLeft, LogOut, User as UserIcon, Shield } from 'lucide-react';
import { cn } from '@/lib/utils';
import { Footer } from '@/components/layout/Footer';
import { Button } from '@/components/ui/button';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { ServiceSelection } from '@/components/agendar/ServiceSelection';
import { BarberSelection } from '@/components/agendar/BarberSelection';
import { DateTimeSelection } from '@/components/agendar/DateTimeSelection';
import { AppointmentSummary } from '@/components/agendar/AppointmentSummary';
import { AppointmentHistory } from '@/components/agendar/AppointmentHistory';
import { MyPackagesBenefits } from '@/components/client/MyPackagesBenefits';
import { PaymentConfirmationDialog } from '@/components/payments/PaymentConfirmationDialog';
import { PendingRatings } from '@/components/ratings/PendingRatings';
import { 
  useServices, 
  useBusinessHours, 
  useAppointments, 
  useBookedSlots,
  Service 
} from '@/hooks/useAppointments';
import { useBarbers, useMyBarber, Barber } from '@/hooks/useBarbers';
import { useMyPackages } from '@/hooks/useMyPackages';
import { supabase } from '@/integrations/supabase/client';
import { User } from '@supabase/supabase-js';
import { useIsAdmin } from '@/hooks/useAdmin';
import { toast } from '@/hooks/use-toast';
import { OnlinePaymentDialog } from '@/components/payments/OnlinePaymentDialog';
import { PendingPayments } from '@/components/payments/PendingPayments';
import type { OnlineTarget } from '@/lib/mercadoPago';
import { format } from 'date-fns';
import scissorsImg from '@/assets/scissors.webp';

const steps = [
  { id: 1, title: 'Barbeiro' },
  { id: 2, title: 'Serviços' },
  { id: 3, title: 'Data e Hora' },
  { id: 4, title: 'Confirmar' },
];

const Agendar = () => {
  const navigate = useNavigate();
  const [user, setUser] = useState<User | null>(null);
  const [currentStep, setCurrentStep] = useState(1);
  const [selectedBarber, setSelectedBarber] = useState<Barber | null>(null);
  const [selectedServices, setSelectedServices] = useState<Service[]>([]);
  const [selectedDate, setSelectedDate] = useState<Date | undefined>();
  const [selectedTime, setSelectedTime] = useState<string | undefined>();
  const [notes, setNotes] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [activeTab, setActiveTab] = useState('agendar');
  const [paymentDialog, setPaymentDialog] = useState<{
    open: boolean;
    appointmentId: string;
    amount: number;
    date: Date;
    time: string;
    services: string[];
  } | null>(null);

  const [onlineTarget, setOnlineTarget] = useState<OnlineTarget | null>(null);

  const { barbers, loading: barbersLoading } = useBarbers();
  const { packages: myPackages } = useMyPackages();
  const { services, loading: servicesLoading } = useServices();
  const { businessHours, loading: hoursLoading, refreshBusinessHours } = useBusinessHours(selectedBarber?.id);
  const { appointments, loading: appointmentsLoading, createAppointment, cancelAppointment, refetch: refetchAppointments } = useAppointments();
  const { bookedSlots, isRefreshing, refresh: refreshSlots } = useBookedSlots(selectedDate, selectedBarber?.id);
  const { isAdmin } = useIsAdmin();
  const { isBarber } = useMyBarber();

  // Se existir apenas 1 barbeiro ativo, pré-seleciona automaticamente
  useEffect(() => {
    if (!barbersLoading && barbers.length === 1 && !selectedBarber) {
      setSelectedBarber(barbers[0]);
    }
  }, [barbersLoading, barbers, selectedBarber]);
  useEffect(() => {
    supabase.auth.getSession().then(({ data: { session } }) => {
      setUser(session?.user ?? null);
    });

    const { data: { subscription } } = supabase.auth.onAuthStateChange((_event, session) => {
      setUser(session?.user ?? null);
    });

    return () => subscription.unsubscribe();
  }, []);

  const handleSelectBarber = (barber: Barber) => {
    if (selectedBarber?.id !== barber.id) {
      setSelectedBarber(barber);
      setSelectedServices([]);
      setSelectedTime(undefined);
    }
  };

  const toggleService = (service: Service) => {
    setSelectedServices(prev => {
      const exists = prev.some(s => s.id === service.id);
      if (exists) {
        return prev.filter(s => s.id !== service.id);
      }
      return [...prev, service];
    });
    setSelectedTime(undefined);
  };

  const handleDateSelect = (date: Date | undefined) => {
    setSelectedDate(date);
    setSelectedTime(undefined);
  };

  // Whenever user reaches step 3 (Data e Hora), force-refresh slots and business hours so they see live data
  useEffect(() => {
    if (currentStep === 3) {
      refreshSlots();
      refreshBusinessHours();
    }
  }, [currentStep, selectedBarber?.id]);

  const canProceed = () => {
    switch (currentStep) {
      case 1: return !!selectedBarber;
      case 2: return selectedServices.length > 0;
      case 3: return !!(selectedDate && selectedTime);
      case 4: return true;
      default: return false;
    }
  };

  const handleConfirm = async (paymentMethod: 'pix' | 'cash' | 'card' | 'subscriber') => {
    if (!user) {
      navigate('/login');
      return;
    }

    if (!selectedDate || !selectedTime || !selectedBarber) return;

    setIsSubmitting(true);
    let result = null;
    try {
      result = await createAppointment(
        selectedServices,
        selectedDate,
        selectedTime,
        notes,
        paymentMethod,
        selectedBarber.id
      );
    } catch (err: any) {
      console.error('Unexpected error in createAppointment:', err);
      toast({
        title: "Erro Inesperado",
        description: `Ocorreu um erro ao processar: ${err.message || String(err)}`,
        variant: "destructive"
      });
    } finally {
      setIsSubmitting(false);
    }

    if (!result) {
      // Booking failed (conflict or error) — refresh slots so the UI reflects the real state
      refreshSlots();
      setSelectedTime(undefined); // clear selected time so user must pick again
      setCurrentStep(3);           // send back to Date/Time step
      return;
    }

    if (result) {
      const holdUntil = (result as { payment_expires_at?: string | null }).payment_expires_at;
      if (holdUntil) {
        setOnlineTarget({
          kind: 'appointment',
          id: result.id,
          title: `Agendamento ${format(selectedDate, 'dd/MM')} às ${selectedTime.slice(0, 5)}`,
          expiresAt: holdUntil,
          method: paymentMethod === 'card' ? 'card' : 'pix',
        });
      } else if (paymentMethod === 'pix' && Number(result.total_price) > 0) {
        setPaymentDialog({
          open: true,
          appointmentId: result.id,
          amount: Number(result.total_price),
          date: selectedDate,
          time: selectedTime,
          services: selectedServices.map(s => s.name),
        });
      } else {
        // For cash/card/subscriber, just go to history
        setActiveTab('historico');
      }

      // Reset form
      setSelectedServices([]);
      setSelectedDate(undefined);
      setSelectedTime(undefined);
      setNotes('');
      setCurrentStep(1);
    }
  };

  const handlePaymentDialogClose = (open: boolean) => {
    if (!open) {
      setPaymentDialog(null);
      setActiveTab('historico');
    }
  };


  const totalPrice = selectedServices.reduce((sum, s) => sum + Number(s.price), 0);
  const totalDuration = selectedServices.reduce((sum, s) => sum + s.duration_minutes, 0);

  return (
    <div className="min-h-screen page-glow pb-24 overflow-x-hidden relative">
      
      <main className="relative z-10 pt-4 sm:pt-6 pb-20 px-3 sm:px-4 max-w-lg mx-auto page-top">
        {/* Header com botão voltar */}
        <motion.div
          initial={{ opacity: 0, y: -10 }}
          animate={{ opacity: 1, y: 0 }}
          className="flex items-center justify-between mb-4 sm:mb-6"
        >
          <Button
            variant="ghost"
            size="icon"
            onClick={() => navigate('/cliente')}
            className="rounded-full h-9 w-9 sm:h-10 sm:w-10"
          >
            <ArrowLeft className="h-4 w-4 sm:h-5 sm:w-5" />
          </Button>
          
          <h1 className="font-display text-xl sm:text-2xl font-bold text-foreground">
            ✂️ Agendar
          </h1>
          
          <div className="flex gap-1">
            {user && (
              <>
                {isAdmin && (
                  <Button
                    variant="ghost"
                    size="icon"
                    onClick={() => navigate('/admin')}
                    className="rounded-full text-primary"
                  >
                    <Shield className="h-5 w-5" />
                  </Button>
                )}
                {!isAdmin && isBarber && (
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => navigate('/barber')}
                    className="rounded-full text-primary text-xs px-2"
                  >
                    Barbeiro
                  </Button>
                )}
                <Button
                  variant="ghost"
                  size="icon"
                  onClick={() => navigate('/perfil')}
                  className="rounded-full"
                >
                  <UserIcon className="h-5 w-5" />
                </Button>
                <Button
                  variant="ghost"
                  size="icon"
                  onClick={async () => {
                    await supabase.auth.signOut();
                    navigate('/');
                  }}
                  className="rounded-full text-muted-foreground"
                >
                  <LogOut className="h-5 w-5" />
                </Button>
              </>
            )}
          </div>
        </motion.div>

        {/* Tabs */}
        <Tabs value={activeTab} onValueChange={setActiveTab} className="w-full">
          <TabsList className="grid w-full grid-cols-2 mb-4 sm:mb-6 h-11 sm:h-12 rounded-2xl p-1">
            <TabsTrigger value="agendar" className="rounded-xl text-xs sm:text-sm">
              📅 Agendar
            </TabsTrigger>
            <TabsTrigger value="historico" className="rounded-xl text-xs sm:text-sm">
              📋 Histórico
            </TabsTrigger>
          </TabsList>

          <TabsContent value="agendar" className="mt-0">
            {/* My Package Benefits - compact view */}
            {user && <MyPackagesBenefits compact />}

            {/* Progress Steps - compacto */}
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              className="flex flex-col items-center mb-4 sm:mb-6"
            >
              <div className="flex items-center gap-1">
                {steps.map((step, index) => {
                  const isActive = currentStep === step.id;
                  const isCompleted = currentStep > step.id;

                  return (
                    <div key={step.id} className="flex items-center">
                      <div
                        className={cn(
                          "w-7 h-7 sm:w-8 sm:h-8 rounded-full flex items-center justify-center text-xs sm:text-sm font-bold transition-all",
                          isActive || isCompleted
                            ? "bg-primary text-primary-foreground"
                            : "bg-muted text-muted-foreground"
                        )}
                      >
                        {step.id}
                      </div>
                      
                      {index < steps.length - 1 && (
                        <div className={cn(
                          "w-6 sm:w-8 h-0.5 mx-0.5 sm:mx-1",
                          isCompleted ? "bg-primary" : "bg-muted"
                        )} />
                      )}
                    </div>
                  );
                })}
              </div>
              <p className="mt-2 text-xs text-muted-foreground">
                Etapa {currentStep} de {steps.length} ·{' '}
                <span className="font-semibold text-foreground">{steps[currentStep - 1]?.title}</span>
              </p>
            </motion.div>

            {/* Selected barber & services summary - fixo no topo quando tem seleção */}
            {(selectedBarber || selectedServices.length > 0) && (
              <motion.div
                initial={{ opacity: 0, y: -10 }}
                animate={{ opacity: 1, y: 0 }}
                className="bg-primary/10 rounded-xl sm:rounded-2xl p-2.5 sm:p-3 mb-3 sm:mb-4 flex items-center justify-between gap-2"
              >
                <div className="flex items-center gap-2 text-xs sm:text-sm min-w-0">
                  {selectedBarber && (
                    <span className="font-semibold text-foreground truncate">
                      💈 {selectedBarber.name}
                    </span>
                  )}
                  {selectedBarber && selectedServices.length > 0 && (
                    <span className="text-muted-foreground">•</span>
                  )}
                  {selectedServices.length > 0 && (
                    <>
                      <span className="font-semibold text-foreground">
                        {selectedServices.length}x
                      </span>
                      <span className="text-muted-foreground">
                        {totalDuration}min
                      </span>
                    </>
                  )}
                </div>
                {selectedServices.length > 0 && (
                  <span className="text-base sm:text-lg font-bold text-primary shrink-0">
                    R$ {totalPrice.toFixed(0)}
                  </span>
                )}
              </motion.div>
            )}

            {/* Step Content */}
            <AnimatePresence mode="wait">
              {currentStep === 1 && (
                <motion.div
                  key="step1"
                  initial={{ opacity: 0, x: 10 }}
                  animate={{ opacity: 1, x: 0 }}
                  exit={{ opacity: 0, x: -10 }}
                >
                  {barbersLoading ? (
                    <div className="flex justify-center py-12">
                      <motion.img
                        src={scissorsImg}
                        alt="Carregando"
                        animate={{ rotate: 360 }}
                        transition={{ repeat: Infinity, duration: 1, ease: "linear" }}
                        className="w-12 h-12 object-contain"
                      />
                    </div>
                  ) : (
                    <BarberSelection
                      barbers={barbers}
                      selectedBarber={selectedBarber}
                      onSelectBarber={handleSelectBarber}
                      activePackages={myPackages}
                    />
                  )}
                </motion.div>
              )}

              {currentStep === 2 && (
                <motion.div
                  key="step2"
                  initial={{ opacity: 0, x: 10 }}
                  animate={{ opacity: 1, x: 0 }}
                  exit={{ opacity: 0, x: -10 }}
                >
                  {servicesLoading ? (
                    <div className="flex justify-center py-12">
                      <motion.img
                        src={scissorsImg}
                        alt="Carregando"
                        animate={{ rotate: 360 }}
                        transition={{ repeat: Infinity, duration: 1, ease: "linear" }}
                        className="w-12 h-12 object-contain"
                      />
                    </div>
                  ) : (
                    <ServiceSelection
                      services={services}
                      selectedServices={selectedServices}
                      onToggleService={toggleService}
                      selectedBarber={selectedBarber}
                    />
                  )}
                </motion.div>
              )}

              {currentStep === 3 && (
                <motion.div
                  key="step3"
                  initial={{ opacity: 0, x: 10 }}
                  animate={{ opacity: 1, x: 0 }}
                  exit={{ opacity: 0, x: -10 }}
                >
                  {hoursLoading ? (
                    <div className="flex justify-center py-12">
                      <motion.img
                        src={scissorsImg}
                        alt="Carregando"
                        animate={{ rotate: 360 }}
                        transition={{ repeat: Infinity, duration: 1, ease: "linear" }}
                        className="w-12 h-12 object-contain"
                      />
                    </div>
                  ) : (
                    <DateTimeSelection
                      businessHours={businessHours}
                      bookedSlots={bookedSlots}
                      selectedDate={selectedDate}
                      selectedTime={selectedTime}
                      onSelectDate={handleDateSelect}
                      onSelectTime={setSelectedTime}
                      selectedServices={selectedServices}
                      isRefreshing={isRefreshing}
                      selectedBarberId={selectedBarber?.id}
                    />
                  )}
                </motion.div>
              )}

              {currentStep === 4 && (
                <motion.div
                  key="step4"
                  initial={{ opacity: 0, x: 10 }}
                  animate={{ opacity: 1, x: 0 }}
                  exit={{ opacity: 0, x: -10 }}
                >
                  <AppointmentSummary
                    selectedBarber={selectedBarber}
                    selectedServices={selectedServices}
                    selectedDate={selectedDate}
                    selectedTime={selectedTime}
                    notes={notes}
                    onNotesChange={setNotes}
                    onConfirm={handleConfirm}
                    isSubmitting={isSubmitting}
                  />
                </motion.div>
              )}
            </AnimatePresence>

          </TabsContent>

          <TabsContent value="historico" className="mt-0">
            {!user ? (
              <motion.div
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                className="text-center py-16"
              >
                <div className="w-20 h-20 mx-auto mb-4 rounded-full bg-muted/50 flex items-center justify-center">
                  <History className="w-10 h-10 text-muted-foreground" />
                </div>
                <h3 className="text-lg font-semibold text-foreground mb-2">
                  Faça login
                </h3>
                <p className="text-muted-foreground text-sm mb-6">
                  Para ver seus agendamentos
                </p>
                <Button onClick={() => navigate('/login')} className="rounded-2xl">
                  Entrar
                </Button>
              </motion.div>
            ) : appointmentsLoading ? (
              <div className="flex justify-center py-12">
                <motion.span
                  animate={{ rotate: 360 }}
                  transition={{ repeat: Infinity, duration: 1, ease: "linear" }}
                  className="text-3xl"
                >
                  ✂️
                </motion.span>
              </div>
            ) : (
              <>
                <PendingPayments userId={user.id} onPaid={refetchAppointments} className="mb-4" />
                <PendingRatings />
                <AppointmentHistory
                  appointments={appointments}
                  onCancel={cancelAppointment}
                />
              </>
            )}
          </TabsContent>
        </Tabs>
      </main>

      {/* Navigation Buttons - fixos no bottom, fora do TabsContent */}
      {activeTab === 'agendar' && (
        <motion.div
          initial={{ opacity: 0, y: 20 }}
          animate={{ opacity: 1, y: 0 }}
          className="fixed bottom-0 left-0 right-0 z-50 p-3 sm:p-4 bg-background/90 backdrop-blur-lg border-t border-border safe-area-bottom"
        >
          <div className="max-w-lg mx-auto flex gap-2 sm:gap-3">
            <Button
              variant="outline"
              onClick={() => {
                if (currentStep === 1) {
                  navigate('/cliente');
                } else {
                  setCurrentStep(prev => prev - 1);
                }
              }}
              className="flex-1 h-11 sm:h-12 rounded-xl sm:rounded-2xl text-sm"
            >
              <ChevronLeft className="w-4 h-4 mr-1" />
              Voltar
            </Button>

            {currentStep < 4 && (
              <Button
                onClick={() => setCurrentStep(prev => prev + 1)}
                disabled={!canProceed()}
                className="flex-1 h-11 sm:h-12 rounded-xl sm:rounded-2xl text-sm"
              >
                Próximo
                <ChevronRight className="w-4 h-4 ml-1" />
              </Button>
            )}
          </div>
        </motion.div>
      )}

      <OnlinePaymentDialog
        target={onlineTarget}
        onClose={() => {
          setOnlineTarget(null);
          setActiveTab('historico');
          refetchAppointments();
        }}
      />

      {/* Payment Confirmation Dialog */}
      {paymentDialog && (
        <PaymentConfirmationDialog
          open={paymentDialog.open}
          onOpenChange={handlePaymentDialogClose}
          appointmentId={paymentDialog.appointmentId}
          amount={paymentDialog.amount}
          date={paymentDialog.date}
          time={paymentDialog.time}
          services={paymentDialog.services}
        />
      )}
    </div>
  );
};

export default Agendar;
