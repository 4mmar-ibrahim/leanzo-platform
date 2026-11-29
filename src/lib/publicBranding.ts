import { cache } from 'react';
import type { SystemSettings } from '@/types';

export type PublicBranding = {
  branding: Partial<SystemSettings['branding']>;
  version: number;
};

export const getPublicBranding = cache(async (): Promise<PublicBranding | null> => {
  try {
    const backend = (process.env.NEXT_PUBLIC_BACKEND_URL || 'http://localhost:5000').replace(/\/+$/, '');
    const response = await fetch(`${backend}/api/settings/public`, {
      cache: 'no-store',
      signal: AbortSignal.timeout(2000),
    });
    if (!response.ok) return null;
    const { data } = await response.json();
    if (!data?.branding || !Number.isFinite(data.version)) return null;
    return { branding: data.branding, version: data.version };
  } catch {
    return null;
  }
});
