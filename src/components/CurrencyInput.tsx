import React, { useState } from 'react';

export interface CurrencyInputProps {
  id?: string;
  value: number;
  onChange: (val: number) => void;
  min?: number;
  max?: number;
  step?: number;
  placeholder?: string;
  className?: string;
  ariaLabel?: string;
  disabled?: boolean;
}

const formatDisplayValue = (val: number): string => {
  if (!Number.isFinite(val)) return '';
  return val.toLocaleString('en-GB', { maximumFractionDigits: 2 });
};

const clampValue = (val: number, min?: number, max?: number): number => {
  let result = val;
  if (min !== undefined && result < min) result = min;
  if (max !== undefined && result > max) result = max;
  return result;
};

export const CurrencyInput: React.FC<CurrencyInputProps> = ({
  id,
  value,
  onChange,
  min,
  max,
  step,
  placeholder = '0',
  className = '',
  ariaLabel,
  disabled = false,
}) => {
  const [isFocused, setIsFocused] = useState(false);
  const [draft, setDraft] = useState<string>(Number.isFinite(value) ? String(value) : '');

  const handleFocus = () => {
    setIsFocused(true);
    setDraft(value === 0 || !Number.isFinite(value) ? '' : String(value));
  };

  const handleBlur = () => {
    setIsFocused(false);
    const cleaned = draft.replace(/,/g, '').trim();
    if (cleaned === '') {
      const fallback = clampValue(0, min, max);
      if (fallback !== value) {
        onChange(fallback);
      }
      setDraft(String(fallback));
      return;
    }
    const parsed = Number(cleaned);
    if (Number.isFinite(parsed)) {
      const clamped = clampValue(parsed, min, max);
      if (clamped !== value) {
        onChange(clamped);
      }
      setDraft(String(clamped));
    } else {
      setDraft(Number.isFinite(value) ? String(value) : '');
    }
  };

  const handleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const raw = e.target.value;
    setDraft(raw);

    const cleaned = raw.replace(/,/g, '').trim();
    if (cleaned === '') {
      onChange(clampValue(0, min, max));
      return;
    }

    const parsed = Number(cleaned);
    if (Number.isFinite(parsed)) {
      onChange(clampValue(parsed, min, max));
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (step === undefined || disabled) return;
    if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      e.preventDefault();
      const current = Number.isFinite(value) ? value : 0;
      const next = clampValue(current + (e.key === 'ArrowUp' ? step : -step), min, max);
      setDraft(String(next));
      onChange(next);
    }
  };

  const displayValue = isFocused ? draft : formatDisplayValue(value);

  return (
    <input
      id={id}
      type="text"
      inputMode="decimal"
      value={displayValue}
      onFocus={handleFocus}
      onBlur={handleBlur}
      onChange={handleChange}
      onKeyDown={handleKeyDown}
      onWheel={(e) => (e.currentTarget as HTMLInputElement).blur()}
      placeholder={placeholder}
      className={className}
      aria-label={ariaLabel}
      disabled={disabled}
    />
  );
};
