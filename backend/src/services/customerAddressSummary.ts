import prisma from '../config/prisma.js';

type AddressFields = {
  governorate?: string;
  governorateNameSnapshot?: string;
  city?: string;
  cityNameSnapshot?: string;
  area?: string;
  createdAt?: Date | string;
};

export function summarizeCustomerAddress(address?: AddressFields) {
  if (!address) return null;
  const governorate = address.governorateNameSnapshot || address.governorate || '';
  const city = address.cityNameSnapshot || address.city || '';
  const area = address.area || '';
  return governorate || city || area ? { governorate, city, area } : null;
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
    select: { customerId: true, governorateNameSnapshot: true, cityNameSnapshot: true, area: true },
  });
  return new Map(addresses.map(address => [address.customerId!, summarizeCustomerAddress(address)]));
}
