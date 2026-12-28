// Carrega o MercadoPago.js oficial só quando o cliente escolhe cartão.
// Precisa vir do endereço do Mercado Pago: é o que mantém os dados do cartão fora do nosso site.
const SDK_URL = 'https://sdk.mercadopago.com/js/v2';

export type SecureFieldName = 'cardNumber' | 'expirationDate' | 'securityCode';

interface FieldEvent {
  bin?: string;
  errorMessages?: { message: string }[];
}

export interface SecureField {
  mount: (containerId: string) => void;
  unmount: () => void;
  on: (event: 'ready' | 'focus' | 'blur' | 'binChange' | 'validityChange', callback: (event: FieldEvent) => void) => void;
}

export interface MercadoPagoInstance {
  fields: {
    create: (name: SecureFieldName, options: { placeholder: string; style: Record<string, string> }) => SecureField;
    createCardToken: (params: {
      cardholderName: string;
      identificationType: string;
      identificationNumber: string;
    }) => Promise<{ id: string }>;
  };
  getPaymentMethods: (params: { bin: string }) => Promise<{
    results: { id: string; name: string; payment_type_id: string; secure_thumbnail?: string }[];
  }>;
  getInstallments: (params: { amount: string; bin: string; paymentTypeId: string }) => Promise<
    {
      payment_method_id: string;
      issuer?: { id: number | string };
      payer_costs: { installments: number; installment_amount: number; total_amount: number }[];
    }[]
  >;
}

type MercadoPagoConstructor = new (publicKey: string, options: { locale: string }) => MercadoPagoInstance;
type SdkWindow = Window & { MercadoPago?: MercadoPagoConstructor };

let loading: Promise<MercadoPagoConstructor> | null = null;

export function loadMercadoPagoSdk(): Promise<MercadoPagoConstructor> {
  const available = (window as SdkWindow).MercadoPago;
  if (available) return Promise.resolve(available);
  loading ??= new Promise<MercadoPagoConstructor>((resolve, reject) => {
    const script = document.createElement('script');
    const fail = () => {
      loading = null; // permite tentar de novo
      script.remove();
      reject(new Error('MercadoPago.js indisponível'));
    };
    script.src = SDK_URL;
    script.async = true;
    script.onload = () => {
      const sdk = (window as SdkWindow).MercadoPago;
      if (sdk) resolve(sdk);
      else fail();
    };
    script.onerror = fail;
    document.head.appendChild(script);
  });
  return loading;
}
