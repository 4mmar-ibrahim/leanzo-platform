import prisma from '../config/prisma.js';

export interface BookingException {
  id: string;
  date: string;
  endDate?: string;
  scope: 'all' | 'car' | 'home';
  mode: 'closed' | 'blocked' | 'hours';
  start?: string;
  end?: string;
}

export interface TimeInterval { start: number; end: number }

export const BOOKING_EXCEPTIONS_KEY = 'booking_exceptions';

export async function readBookingExceptions(): Promise<BookingException[]> {
  const record = await prisma.systemSettings.findUnique({
    where: { key: BOOKING_EXCEPTIONS_KEY }, select: { booking: true },
  });
  const data = record?.booking as { exceptions?: BookingException[] } | null;
  return Array.isArray(data?.exceptions) ? data.exceptions : [];
}

export async function writeBookingExceptions(exceptions: BookingException[]): Promise<void> {
  const booking = { exceptions: exceptions.map(({ id, date, endDate, scope, mode, start, end }) =>
    ({ id, date, scope, mode, ...(endDate ? { endDate } : {}), ...(start && end ? { start, end } : {}) })) };
  await prisma.systemSettings.upsert({
    where: { key: BOOKING_EXCEPTIONS_KEY },
    create: { key: BOOKING_EXCEPTIONS_KEY, booking },
    update: { booking },
  });
}

function toMinutes(time: string): number {
  const [hours, minutes] = time.split(':').map(Number);
  return hours * 60 + minutes;
}

// A shorter work window blocks everything outside it. Rules can be combined.
export function exceptionIntervals(rule: BookingException): TimeInterval[] {
  if (rule.mode === 'closed') return [{ start: 0, end: 1440 }];
  const start = toMinutes(rule.start!);
  const end = toMinutes(rule.end!);
  if (rule.mode === 'blocked') return [{ start, end }];
  return [{ start: 0, end: start }, { start: end, end: 1440 }].filter(interval => interval.end > interval.start);
}

export function isBookingExceptionOnDate(rule: BookingException, date: string): boolean {
  return rule.date <= date && date <= (rule.endDate ?? rule.date);
}

export function getExceptionIntervals(
  rules: BookingException[], date: string, scope: string,
): TimeInterval[] {
  return rules.filter(rule => isBookingExceptionOnDate(rule, date) && rule.scope === scope).flatMap(exceptionIntervals);
}
