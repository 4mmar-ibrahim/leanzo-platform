'use client';

import { useId } from 'react';
import { CheckCircle2, ChevronDown } from 'lucide-react';
import { autoTranslate } from '@/lib/i18n/autoTranslate';
import { cn } from '@/lib/utils';
import type { Service } from '@/types';

interface BookingServiceDetailsProps {
  service: Service;
  isAr: boolean;
  expanded: boolean;
  onToggle: () => void;
}

export function BookingServiceDetails({ service, isAr, expanded, onToggle }: BookingServiceDetailsProps) {
  const detailId = useId();
  const serviceTitle = isAr ? service.title : service.titleEn || autoTranslate(service.title, 'en') || service.title;
  const fullDescription = service.description?.trim();
  const shortDescription = service.shortDescription?.trim();
  const description = isAr
    ? fullDescription || shortDescription
    : service.descriptionEn?.trim() ||
      (fullDescription && autoTranslate(fullDescription, 'en')) ||
      service.shortDescriptionEn?.trim() ||
      (shortDescription && autoTranslate(shortDescription, 'en')) ||
      fullDescription || shortDescription;

  const localizedList = (ar?: string[], en?: string[]) => {
    const arabic = ar?.filter(item => item.trim()) ?? [];
    const english = en?.filter(item => item.trim()) ?? [];
    return isAr ? arabic : english.length ? english : arabic.map(item => autoTranslate(item, 'en') || item);
  };
  const features = localizedList(service.features, service.featuresEn);
  const inclusions = localizedList(service.inclusions, service.inclusionsEn);
  if (!description?.trim() && !features.length && !inclusions.length) return null;

  return (
    <div className="mx-3 border-t border-[#DDE7EC] dark:border-[#133B61]">
      <button
        type="button"
        aria-expanded={expanded}
        aria-controls={detailId}
        aria-label={isAr ? `تفاصيل خدمة ${serviceTitle}` : `Details for ${serviceTitle}`}
        onClick={onToggle}
        className="flex min-h-11 w-full items-center justify-between gap-2 rounded-xl px-1 text-start text-xs font-bold text-[#0866C6] hover:text-[#06529E] focus-visible:outline-2 focus-visible:outline-[#0866C6] dark:text-sky-300"
      >
        {expanded ? (isAr ? 'إخفاء التفاصيل' : 'Hide details') : (isAr ? 'تفاصيل الخدمة' : 'Service details')}
        <ChevronDown aria-hidden="true" className={cn('size-4 shrink-0 transition-transform', expanded && 'rotate-180')} />
      </button>
      <div id={detailId} hidden={!expanded}>
        {expanded && (
          <div className="mb-3 space-y-3 rounded-xl bg-[#EAF8FC] p-3 text-xs text-[#07345C] dark:bg-[#082845] dark:text-slate-200">
            {description?.trim() && <p className="whitespace-pre-line break-words leading-relaxed">{description}</p>}
            {[
              { label: isAr ? 'المميزات المشمولة' : 'Included features', items: features },
              { label: isAr ? 'تفاصيل الخدمة المشمولة' : 'What’s included', items: inclusions },
            ].filter(group => group.items.length > 0).map(group => (
              <div key={group.label} className="space-y-1.5">
                <h5 className="font-bold text-[#07345C] dark:text-white">{group.label}</h5>
                <ul className="space-y-1.5">
                  {group.items.map((item, index) => (
                    <li key={index} className="flex items-start gap-2 rounded-lg bg-white/75 px-2 py-1.5 dark:bg-slate-900/60">
                      <CheckCircle2 aria-hidden="true" className="mt-0.5 size-3.5 shrink-0 text-[#0866C6] dark:text-sky-300" />
                      <span className="min-w-0 break-words">{item}</span>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
