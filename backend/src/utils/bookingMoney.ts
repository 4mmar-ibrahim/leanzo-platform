export const toCents = (value: number) => Math.round(value * 100);

export function isMoney(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 &&
    value <= 1_000_000 && Math.abs(value * 100 - toCents(value)) < 0.000001;
}

export function readInvoiceAdjustment(metadata: unknown) {
  const adjustment = (metadata as { invoiceAdjustment?: { addition?: unknown; discount?: unknown } } | null)?.invoiceAdjustment;
  return {
    addition: isMoney(adjustment?.addition) ? adjustment.addition : 0,
    discount: isMoney(adjustment?.discount) ? adjustment.discount : 0,
  };
}
