import { ApiError } from '@/lib/api/apiClient';
import { cleanzoApi } from '@/lib/api/cleanzoApi';

export async function createReviewedBooking(
  booking: Parameters<typeof cleanzoApi.bookings.create>[0],
  isAr: boolean,
  isAdmin = false,
) {
  try {
    return await cleanzoApi.bookings.create(booking, isAdmin);
  } catch (error) {
    if (!(error instanceof ApiError) || error.code !== 'BOOKING_PRICE_CHANGED') throw error;
    const price = error.errors?.finalPrice;
    if (typeof price !== 'number' || !Number.isFinite(price) || price < 0) throw error;
    const accepted = window.confirm(isAr
      ? `سعر الحجز اتغيّر. الإجمالي الجديد ${price} ج.م. هل تؤكد الحجز بالسعر الجديد؟`
      : `The booking price has changed. The new total is EGP ${price}. Confirm at this price?`);
    if (!accepted) return null;
    return cleanzoApi.bookings.create({ ...booking, reviewedPrice: price }, isAdmin);
  }
}
