'use client';

import { createContext, useContext, type ReactNode } from 'react';
import type { PublicBranding } from '@/lib/publicBranding';
import { useSettingsStore } from '@/store/useSettingsStore';

const BrandingContext = createContext<PublicBranding | null>(null);

export function PublicBrandingProvider({ initial, children }: { initial: PublicBranding | null; children: ReactNode }) {
  return <BrandingContext.Provider value={initial}>{children}</BrandingContext.Provider>;
}

export function usePublicBranding() {
  const initial = useContext(BrandingContext);
  const branding = useSettingsStore(state => state.publicBranding);
  const version = useSettingsStore(state => state.version);
  return branding !== null && version !== null && (initial === null || version > initial.version)
    ? { branding, version }
    : { branding: initial?.branding, version: initial?.version ?? null };
}
