'use client';

import { cn } from '@/lib/utils';

interface TimePicker12Props {
  label: string;
  value: string;
  onChange: (value: string) => void;
  className?: string;
  required?: boolean;
  midnightAtEnd?: boolean;
  disabled?: boolean;
}

const hours = Array.from({ length: 12 }, (_, index) => index + 1);
const minutes = Array.from({ length: 60 }, (_, index) => String(index).padStart(2, '0'));

export function TimePicker12({ label, value, onChange, className, required, disabled, midnightAtEnd }: TimePicker12Props) {
  const endOfDay = midnightAtEnd && value === '24:00';
  const valid = endOfDay || /^(?:[01][0-9]|2[0-3]):[0-5][0-9]$/.test(value);
  const [hour24, minute] = valid && !endOfDay ? value.split(':') : ['00', '00'];
  const hour = Number(hour24) % 12 || 12;
  const period = Number(hour24) >= 12 ? 'pm' : 'am';
  const selectClass = cn('min-h-11 min-w-0 w-full', className);

  function change(nextHour: number, nextMinute: string, nextPeriod: string) {
    const converted = nextHour % 12 + (nextPeriod === 'pm' ? 12 : 0);
    const canonicalHour = midnightAtEnd && converted === 0 && nextMinute === '00' ? 24 : converted;
    onChange(`${String(canonicalHour).padStart(2, '0')}:${nextMinute}`);
  }

  return (
    <div role="group" aria-label={label} dir="ltr" className="grid grid-cols-3 gap-1">
      <select aria-label={`${label} - الساعة`} className={selectClass} required={required} disabled={disabled}
        value={valid ? hour : ''} onChange={event => event.target.value ? change(Number(event.target.value), minute, period) : onChange('')}>
        <option value="">--</option>
        {hours.map(number => <option key={number} value={number}>{number}</option>)}
      </select>
      <select aria-label={`${label} - الدقيقة`} className={selectClass} disabled={disabled}
        value={minute} onChange={event => change(valid ? hour : 1, event.target.value, period)}>
        {minutes.map(number => <option key={number} value={number}>{number}</option>)}
      </select>
      <select aria-label={`${label} - صباحاً أو مساءً`} className={selectClass} disabled={disabled}
        value={period} onChange={event => change(valid ? hour : 1, minute, event.target.value)}>
        <option value="am">ص</option>
        <option value="pm">م</option>
      </select>
    </div>
  );
}
