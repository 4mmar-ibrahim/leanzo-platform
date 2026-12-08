export const customerChannelLabels: Record<string, string> = {
  website: 'الموقع الإلكتروني',
  whatsapp: 'واتساب',
  facebook: 'فيسبوك',
  instagram: 'إنستجرام',
  telegram: 'تيليجرام',
  tiktok: 'تيك توك',
  social_media: 'سوشيال ميديا',
  other: 'أخرى',
  unknown: 'القناة غير مسجلة',
};

export const customerRegistrationLabels = {
  customer: 'تسجيل ذاتي',
  admin: 'إضافة من الإدارة',
  unknown: 'غير موثّق',
};

export function customerRegistrationKey(value: unknown) {
  return value === 'customer' || value === 'admin' ? value : 'unknown';
}

export type CustomerAcquisition = {
  total: number;
  channels: { source: string; count: number; percentage: number }[];
};
