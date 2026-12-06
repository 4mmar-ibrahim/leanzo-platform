'use client';

import { ChevronDown } from 'lucide-react';
import { cn } from '@/lib/utils';

interface TimePicker12Props {
  label: string;
  value: string;
  onChange: (value: string) => void;
  required?: boolean;
  midnightAtEnd?: boolean;
  disabled?: boolean;
}

const hours = Array.from({ length: 12 }, (_, index) => index + 1);
const minutes = Array.from({ length: 60 }, (_, index) => String(index).padStart(2, '0'));

export function TimePicker12({ label, value, onChange, required, disabled, midnightAtEnd }: TimePicker12Props) {
  const endOfDay = midnightAtEnd && value === '24:00';
  const valid = endOfDay || /^(?:[01][0-9]|2[0-3]):[0-5][0-9]$/.test(value);
  const [hour24, minute] = valid && !endOfDay ? value.split(':') : ['00', '00'];
  const hour = Number(hour24) % 12 || 12;
  const period = Number(hour24) >= 12 ? 'pm' : 'am';
  const selectClass = 'h-11 w-full appearance-none rounded-lg border border-slate-200 bg-slate-50 pl-2 pr-7 text-sm font-semibold tabular-nums text-slate-900 focus-visible:outline-2 focus-visible:outline-sky-500 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100';
  const chevronClass = 'pointer-events-none absolute right-2 top-1/2 size-4 -translate-y-1/2 text-slate-500 dark:text-slate-400';

  function change(nextHour: number, nextMinute: string, nextPeriod: string) {
    const converted = nextHour % 12 + (nextPeriod === 'pm' ? 12 : 0);
    const canonicalHour = midnightAtEnd && converted === 0 && nextMinute === '00' ? 24 : converted;
    onChange(`${String(canonicalHour).padStart(2, '0')}:${nextMinute}`);
  }

  return (
    <fieldset aria-label={label} disabled={disabled}
      className="min-w-0 space-y-2 rounded-xl border border-slate-200 bg-white p-2.5 disabled:opacity-60 dark:border-slate-700 dark:bg-slate-900">
      <div dir="ltr" className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-end gap-2">
        <label className="min-w-0 space-y-1">
          <span dir="rtl" className="block text-center text-xs font-medium text-slate-600 dark:text-slate-300">الساعة</span>
          <span className="relative block">
            <select aria-label={`${label} - الساعة`} className={selectClass} required={required}
              value={valid ? hour : ''} onChange={event => event.target.value ? change(Number(event.target.value), minute, period) : onChange('')}>
              <option value="">—</option>
              {hours.map(number => <option key={number} value={number}>{number}</option>)}
            </select>
            <ChevronDown aria-hidden="true" className={chevronClass} />
          </span>
        </label>
        <span aria-hidden="true" className="grid h-11 place-items-center font-bold text-slate-400">:</span>
        <label className="min-w-0 space-y-1">
          <span dir="rtl" className="block text-center text-xs font-medium text-slate-600 dark:text-slate-300">الدقيقة</span>
          <span className="relative block">
            <select aria-label={`${label} - الدقيقة`} className={selectClass}
              value={minute} onChange={event => change(valid ? hour : 1, event.target.value, period)}>
              {minutes.map(number => <option key={number} value={number}>{number}</option>)}
            </select>
            <ChevronDown aria-hidden="true" className={chevronClass} />
          </span>
        </label>
      </div>

      <div role="group" aria-label={`${label} - صباحاً أو مساءً`} dir="rtl"
        className="grid grid-cols-2 gap-1 rounded-lg bg-slate-100 p-1 dark:bg-slate-950">
        {(['am', 'pm'] as const).map(option => (
          <button key={option} type="button" aria-pressed={period === option}
            onClick={() => change(valid ? hour : 1, minute, option)}
            className={cn(
              'min-h-11 rounded-md px-1.5 text-xs font-bold transition-colors focus-visible:outline-2 focus-visible:outline-sky-500',
              period === option
                ? 'bg-[#0866C6] text-white shadow-sm'
                : 'text-slate-600 hover:bg-white dark:text-slate-300 dark:hover:bg-slate-800'
            )}>
            {option === 'am' ? 'صباحًا' : 'مساءً'}
          </button>
        ))}
      </div>
    </fieldset>
  );
}
