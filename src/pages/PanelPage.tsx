import {
  AdminAgenda,
  AdminAvaliacoes,
  AdminBarbeiros,
  AdminClientes,
  AdminDashboard,
  AdminFidelidade,
  AdminFinanceiro,
  AdminHorarios,
  AdminManualBooking,
  AdminMercadoPago,
  AdminNotificacoes,
  AdminPacotes,
  AdminServicos,
} from './Admin';
import {
  BarberAgenda,
  BarberClientes,
  BarberDashboard,
  BarberFinanceiro,
  BarberHorarios,
  BarberManualBooking,
} from './BarberPanel';

const pages = {
  AdminAgenda,
  AdminAvaliacoes,
  AdminBarbeiros,
  AdminClientes,
  AdminDashboard,
  AdminFidelidade,
  AdminFinanceiro,
  AdminHorarios,
  AdminManualBooking,
  AdminMercadoPago,
  AdminNotificacoes,
  AdminPacotes,
  AdminServicos,
  BarberAgenda,
  BarberClientes,
  BarberDashboard,
  BarberFinanceiro,
  BarberHorarios,
  BarberManualBooking,
};

export type PanelPageName = keyof typeof pages;

export default function PanelPage({ page }: { page: PanelPageName }) {
  const Page = pages[page];
  return <Page />;
}
