import prisma from '../config/prisma.js';

type AddressFields = {
  governorate?: string;
  governorateNameSnapshot?: string;
  city?: string;
  cityNameSnapshot?: string;
  area?: string;
  building?: string | null;
  floor?: string | null;
  apartment?: string | null;
  createdAt?: Date | string;
};

export function summarizeCustomerAddress(address?: AddressFields) {
  if (!address) return null;
  const governorate = address.governorateNameSnapshot || address.governorate || '';
  const city = address.cityNameSnapshot || address.city || '';
  const area = address.area || '';
  return governorate || city || area ? {
    governorate, city, area,
    building: address.building || '',
    floor: address.floor || '',
    apartment: address.apartment || '',
  } : null;
}

export function latestLegacyAddress(addresses?: AddressFields[]) {
  if (!Array.isArray(addresses)) return null;
  const dated = addresses.filter(address => address?.createdAt && Number.isFinite(Date.parse(String(address.createdAt))));
  dated.sort((a, b) => Date.parse(String(b.createdAt)) - Date.parse(String(a.createdAt)));
  return summarizeCustomerAddress(dated[0] || addresses.at(-1));
}

export async function getLatestSavedAddresses(customerIds: string[]) {
  if (!customerIds.length) return new Map<string, ReturnType<typeof summarizeCustomerAddress>>();
  const addresses = await prisma.customerAddress.findMany({
    where: { customerId: { in: customerIds } },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    distinct: ['customerId'],
    select: { customerId: true, governorateNameSnapshot: true, cityNameSnapshot: true, area: true,
      building: true, floor: true, apartment: true },
  });
  return new Map(addresses.map(address => [address.customerId!, summarizeCustomerAddress(address)]));
}

export async function getLatestLinkedBookingAddresses(customerIds: string[]) {
  if (!customerIds.length) return new Map<string, ReturnType<typeof summarizeCustomerAddress>>();
  const bookings = await prisma.booking.findMany({
    where: { customerId: { in: customerIds }, NOT: { address: { equals: {} } } },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    distinct: ['customerId'],
    select: { customerId: true, address: true },
  });
  return new Map(bookings.map(booking => [
    booking.customerId!, summarizeCustomerAddress(booking.address as AddressFields),
  ]));
}
