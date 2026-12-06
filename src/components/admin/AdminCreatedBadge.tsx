import { ShieldCheck } from 'lucide-react';

export function AdminCreatedBadge({ createdVia, kind = 'booking' }: {
  createdVia?: 'admin' | 'customer' | null;
  kind?: 'booking' | 'customer';
}) {
  if (createdVia !== 'admin') return null;

  return (
    <span className="inline-flex w-fit shrink-0 items-center gap-1 whitespace-nowrap rounded-full bg-violet-100 px-2 py-0.5 text-[11px] font-bold text-violet-800 dark:bg-violet-500/15 dark:text-violet-300">
      <ShieldCheck className="size-3.5" aria-hidden="true" />
      {kind === 'customer' ? 'أضافته الإدارة' : 'حجز من الإدارة'}
    </span>
  );
}
