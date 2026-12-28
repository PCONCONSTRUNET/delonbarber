import { Link } from "react-router-dom";
import { Clock, Scissors } from "lucide-react";
import { Footer } from "@/components/layout/Footer";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useServices } from "@/hooks/useAppointments";

const formatPrice = (value: number) =>
  Number(value).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });

const Servicos = () => {
  // Mesmos serviços e preços cadastrados no painel
  const { services, loading } = useServices();
  const publicServices = services.filter((s) => !s.subscribers_only);

  return (
    <div className="min-h-screen page-glow">
      <main className="pt-12 sm:pt-24 pb-16">
        <div className="container mx-auto px-4">
          <div className="text-center max-w-2xl mx-auto mb-8 sm:mb-12">
            <h1 className="font-display text-4xl md:text-6xl font-bold mb-3">
              Nossos <span className="text-gradient">Serviços</span>
            </h1>
            <p className="text-base sm:text-lg text-muted-foreground">
              Escolha o serviço e agende seu horário
            </p>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3 sm:gap-4 max-w-6xl mx-auto">
            {loading && [0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-28 rounded-2xl" />)}

            {publicServices.map((service) => (
              <div key={service.id} className="flex items-center gap-4 p-4 rounded-2xl glass-effect">
                <div className="p-3 rounded-xl bg-primary/10">
                  <Scissors className="h-6 w-6 text-primary" />
                </div>
                <div className="flex-1 min-w-0">
                  <h2 className="font-display text-lg font-semibold leading-tight">{service.name}</h2>
                  {service.description && (
                    <p className="text-sm text-muted-foreground line-clamp-2">{service.description}</p>
                  )}
                  <p className="mt-1 flex items-center gap-1.5 text-xs text-muted-foreground">
                    <Clock className="h-3.5 w-3.5" />
                    {service.duration_minutes} min
                  </p>
                </div>
                <span className="font-bold tabular-nums whitespace-nowrap">{formatPrice(service.price)}</span>
              </div>
            ))}
          </div>

          {!loading && publicServices.length === 0 && (
            <p className="text-center text-muted-foreground">Nenhum serviço disponível no momento.</p>
          )}

          <div className="text-center mt-10">
            <Button asChild size="lg" className="w-full max-w-xs h-12">
              <Link to="/agendar">Agendar Horário</Link>
            </Button>
          </div>
        </div>
      </main>

      <Footer />
    </div>
  );
};

export default Servicos;
