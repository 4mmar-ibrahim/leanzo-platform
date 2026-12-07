import type { Order } from '@/types';

export function InvoiceAdjustmentLines({ order, isAr = true }: { order: Order; isAr?: boolean }) {
  const adjustment = order.metadata?.invoiceAdjustment;
  if (!adjustment) return null;
  const currency = isAr ? 'ج.م' : 'EGP';
  return (
    <>
      {adjustment.addition > 0 && (
        <div className="flex justify-between gap-2 py-2.5 text-xs font-semibold">
          <span>{isAr ? 'إضافة على الفاتورة' : 'Invoice addition'}</span>
          <bdi dir="ltr">+{adjustment.addition} {currency}</bdi>
        </div>
      )}
      {adjustment.discount > 0 && (
        <div className="flex justify-between gap-2 py-2.5 text-xs font-semibold">
          <span>{isAr ? 'خصم من الفاتورة' : 'Invoice deduction'}</span>
          <bdi dir="ltr">−{adjustment.discount} {currency}</bdi>
        </div>
      )}
    </>
  );
}
