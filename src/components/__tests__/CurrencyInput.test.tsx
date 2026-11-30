import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import { CurrencyInput } from '../CurrencyInput';

describe('CurrencyInput', () => {
  it('formats numbers with en-GB commas when unfocused and strips formatting on focus', () => {
    const onChange = vi.fn();
    render(<CurrencyInput value={125000} onChange={onChange} ariaLabel="Pot Balance" />);

    const input = screen.getByLabelText('Pot Balance') as HTMLInputElement;
    expect(input.value).toBe('125,000');

    fireEvent.focus(input);
    expect(input.value).toBe('125000');

    fireEvent.blur(input);
    expect(input.value).toBe('125,000');
  });

  it('clears zero value on focus and falls back to clamped 0 on empty blur', () => {
    const onChange = vi.fn();
    render(<CurrencyInput value={0} onChange={onChange} min={100} ariaLabel="Min Input" />);

    const input = screen.getByLabelText('Min Input') as HTMLInputElement;
    fireEvent.focus(input);
    expect(input.value).toBe('');

    fireEvent.blur(input);
    expect(onChange).toHaveBeenCalledWith(100);
  });

  it('parses comma-formatted input, clamps to min/max, and ignores non-numeric text on blur', () => {
    const onChange = vi.fn();
    render(<CurrencyInput value={500} onChange={onChange} min={0} max={10000} ariaLabel="Amount" />);

    const input = screen.getByLabelText('Amount') as HTMLInputElement;
    fireEvent.focus(input);

    fireEvent.change(input, { target: { value: '25,000' } });
    expect(onChange).toHaveBeenLastCalledWith(10000);

    fireEvent.change(input, { target: { value: '' } });
    expect(onChange).toHaveBeenLastCalledWith(0);

    fireEvent.change(input, { target: { value: 'abc' } });
    fireEvent.blur(input);
    expect(input.value).toBe('500');
  });

  it('supports ArrowUp / ArrowDown stepping with clamping and ignores when disabled or no step', () => {
    const onChange = vi.fn();
    const { rerender } = render(
      <CurrencyInput value={1000} onChange={onChange} step={250} min={500} max={1200} ariaLabel="Stepped" />
    );

    const input = screen.getByLabelText('Stepped') as HTMLInputElement;
    fireEvent.keyDown(input, { key: 'ArrowUp' });
    expect(onChange).toHaveBeenLastCalledWith(1200);

    fireEvent.keyDown(input, { key: 'ArrowDown' });
    expect(onChange).toHaveBeenLastCalledWith(750);

    onChange.mockClear();
    rerender(<CurrencyInput value={1000} onChange={onChange} step={250} disabled ariaLabel="Stepped" />);
    fireEvent.keyDown(input, { key: 'ArrowUp' });
    expect(onChange).not.toHaveBeenCalled();

    rerender(<CurrencyInput value={1000} onChange={onChange} ariaLabel="Stepped" />);
    fireEvent.keyDown(input, { key: 'ArrowUp' });
    expect(onChange).not.toHaveBeenCalled();
  });

  it('blurs input on mouse wheel to prevent accidental scroll edits', () => {
    const onChange = vi.fn();
    render(<CurrencyInput value={1000} onChange={onChange} ariaLabel="Wheel Input" />);
    const input = screen.getByLabelText('Wheel Input') as HTMLInputElement;
    const blurSpy = vi.spyOn(input, 'blur');
    fireEvent.wheel(input);
    expect(blurSpy).toHaveBeenCalledTimes(1);
  });
});
