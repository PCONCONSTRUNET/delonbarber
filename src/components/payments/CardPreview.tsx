import { cn } from '@/lib/utils';

interface CardPreviewProps {
  bin: string;
  name: string;
  brand?: string;
  thumbnail?: string;
  flipped: boolean;
}

/** Cartão ilustrativo. Só mostra os primeiros dígitos, os únicos que o Mercado Pago informa ao app. */
export function CardPreview({ bin, name, brand, thumbnail, flipped }: CardPreviewProps) {
  const digits = bin.slice(0, 8).padEnd(16, '•').replace(/(.{4})(?=.)/g, '$1 ');
  const face = 'absolute inset-0 rounded-2xl bg-gradient-to-br from-[#3a0d0a] via-[#1a1414] to-[#0c0c0c] border border-white/10 [backface-visibility:hidden]';

  return (
    <div aria-hidden="true" className="mx-auto aspect-[1.7] w-full max-w-[300px] [perspective:1000px]">
      <div
        className={cn(
          'relative h-full w-full transition-transform duration-500 [transform-style:preserve-3d] motion-reduce:transition-none',
          flipped && '[transform:rotateY(180deg)]'
        )}
      >
        <div className={cn(face, 'flex flex-col justify-between p-4')}>
          <div className="flex items-start justify-between">
            <div className="h-7 w-10 rounded-md bg-gradient-to-br from-amber-200 to-amber-500" />
            {thumbnail ? (
              <img src={thumbnail} alt="" className="h-6 rounded bg-white px-1.5 py-0.5" />
            ) : (
              <span className="text-xs font-semibold uppercase text-white/60">{brand ?? 'Crédito'}</span>
            )}
          </div>
          <p className="whitespace-nowrap font-mono text-[17px] text-white">{digits}</p>
          <div className="flex items-end justify-between gap-3 text-white">
            <p className="min-w-0 truncate text-sm uppercase">{name.trim() || 'Nome no cartão'}</p>
            <p className="font-mono text-sm">••/••</p>
          </div>
        </div>
        <div className={cn(face, 'flex flex-col justify-center gap-4 [transform:rotateY(180deg)]')}>
          <div className="h-9 w-full bg-black" />
          <div className="mx-4 flex h-8 items-center justify-end rounded bg-white/90 px-3 font-mono text-sm text-black">CVV •••</div>
        </div>
      </div>
    </div>
  );
}
