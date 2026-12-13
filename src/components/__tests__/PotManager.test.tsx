import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import { PotManager } from '../PotManager';
import { DEFAULT_PROFILE, DEFAULT_POTS, DEFAULT_PARTNER_POTS, sanitizePots } from '../../utils/defaultData';
import { UserProfile, InvestmentPots } from '../../types';

describe('PotManager', () => {
  it('renders single user mode with portfolio totals and pension tab active', () => {
    const onChange = vi.fn();
    const profile: UserProfile = {
      ...DEFAULT_PROFILE,
      isCouplePlanning: false,
    };
    const pots: InvestmentPots = {
      ...DEFAULT_POTS,
      workplacePensionBalance: 60000,
      sippBalance: 40000,
      stocksAndSharesIsaBalance: 25000,
      cashIsaBalance: 5000,
      lisaBalance: 0,
      giaBalance: 10000,
      cashSavingsBalance: 10000,
    };

    render(
      <PotManager
        profile={profile}
        pots={pots}
        onChange={onChange}
      />
    );

    // Header & description
    expect(screen.getByRole('heading', { name: /Investment Pots Balance/i })).toBeInTheDocument();
    expect(screen.getByText(/Enter current starting balances for your UK pension/i)).toBeInTheDocument();

    // Summary tiles
    expect(screen.getByText('Total Portfolio Balance')).toBeInTheDocument();
    expect(screen.getByText('£150,000')).toBeInTheDocument();
    expect(screen.getByText('Pension Pots Total')).toBeInTheDocument();
    expect(screen.getAllByText('£100,000').length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText('ISA & Cash Total')).toBeInTheDocument();
    expect(screen.getAllByText('£50,000').length).toBeGreaterThanOrEqual(1);

    // Pension tab inputs
    expect(screen.getByText('Workplace Pension Starting Balance')).toBeInTheDocument();
    expect(screen.getByText('SIPP / Personal Pension Starting Balance')).toBeInTheDocument();

    // Change workplacePensionBalance
    const workplaceInput = screen.getAllByRole('spinbutton')[0];
    fireEvent.change(workplaceInput, { target: { value: '70000' } });

    expect(onChange).toHaveBeenCalledWith(
      expect.objectContaining({
        workplacePensionBalance: 70000,
      })
    );
  });

  it('switches between tabs and updates ISA and Cash/GIA balances', () => {
    const onChange = vi.fn();
    const profile: UserProfile = {
      ...DEFAULT_PROFILE,
      isCouplePlanning: false,
    };
    const pots: InvestmentPots = {
      ...DEFAULT_POTS,
      stocksAndSharesIsaBalance: 30000,
      cashIsaBalance: 10000,
      lisaBalance: 5000,
      giaBalance: 20000,
      cashSavingsBalance: 15000,
    };

    render(
      <PotManager
        profile={profile}
        pots={pots}
        onChange={onChange}
      />
    );

    // Switch to ISA tab
    const isaTabBtn = screen.getByRole('button', { name: /Tax-Free ISA Balances/i });
    fireEvent.click(isaTabBtn);

    expect(screen.getByText('Stocks & Shares ISA Starting Balance')).toBeInTheDocument();
    expect(screen.getByText('Cash ISA Starting Balance')).toBeInTheDocument();
    expect(screen.getByText('Lifetime ISA (LISA) Starting Balance')).toBeInTheDocument();

    const isaInput = screen.getAllByRole('spinbutton')[0];
    fireEvent.change(isaInput, { target: { value: '35000' } });
    expect(onChange).toHaveBeenCalledWith(
      expect.objectContaining({
        stocksAndSharesIsaBalance: 35000,
      })
    );

    // Switch to Cash & GIA tab
    const cashGiaTabBtn = screen.getByRole('button', { name: /Cash, Premium Bonds & GIA/i });
    fireEvent.click(cashGiaTabBtn);

    expect(screen.getByText('General Investment Account (GIA) Starting Balance')).toBeInTheDocument();
    expect(screen.getByText('Cash Savings Starting Balance')).toBeInTheDocument();

    const giaInput = screen.getAllByRole('spinbutton')[0];
    fireEvent.change(giaInput, { target: { value: '25000' } });
    expect(onChange).toHaveBeenCalledWith(
      expect.objectContaining({
        giaBalance: 25000,
      })
    );
  });

  it('renders couple mode with Household, Primary, and Partner summary cards', () => {
    const onChange = vi.fn();
    const onPartnerPotsChange = vi.fn();

    const profile: UserProfile = {
      ...DEFAULT_PROFILE,
      name: 'Emma',
      partnerName: 'Liam',
      isCouplePlanning: true,
    };

    const primaryPots: InvestmentPots = {
      ...DEFAULT_POTS,
      workplacePensionBalance: 100000,
      sippBalance: 50000,
      stocksAndSharesIsaBalance: 30000,
      cashIsaBalance: 0,
      lisaBalance: 0,
      giaBalance: 0,
      cashSavingsBalance: 20000,
    };

    const partnerPots: InvestmentPots = {
      ...DEFAULT_PARTNER_POTS,
      workplacePensionBalance: 80000,
      sippBalance: 20000,
      stocksAndSharesIsaBalance: 20000,
      cashIsaBalance: 0,
      lisaBalance: 0,
      giaBalance: 0,
      cashSavingsBalance: 10000,
    };

    render(
      <PotManager
        profile={profile}
        pots={primaryPots}
        partnerPots={partnerPots}
        onChange={onChange}
        onPartnerPotsChange={onPartnerPotsChange}
      />
    );

    expect(screen.getByText('Household Starting Balance')).toBeInTheDocument();
    expect(screen.getAllByText('Emma').length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText('Liam').length).toBeGreaterThanOrEqual(1);

    // Switch to editing Partner
    const partnerButton = screen.getByRole('button', { name: /Liam/i });
    fireEvent.click(partnerButton);

    // Edit partner workplace pension
    const partnerWorkplaceInput = screen.getAllByRole('spinbutton')[0];
    fireEvent.change(partnerWorkplaceInput, { target: { value: '95000' } });

    expect(onPartnerPotsChange).toHaveBeenCalledWith(
      expect.objectContaining({
        workplacePensionBalance: 95000,
      })
    );
  });

  it('updates profile when onPartnerPotsChange is omitted but onProfileChange is provided', () => {
    const onProfileChange = vi.fn();
    const profile: UserProfile = {
      ...DEFAULT_PROFILE,
      name: 'Emma',
      partnerName: 'Liam',
      isCouplePlanning: true,
    };

    render(
      <PotManager
        profile={profile}
        pots={DEFAULT_POTS}
        partnerPots={DEFAULT_PARTNER_POTS}
        onChange={vi.fn()}
        onProfileChange={onProfileChange}
      />
    );

    // Switch to Partner
    const partnerBtn = screen.getByRole('button', { name: /Liam/i });
    fireEvent.click(partnerBtn);

    const partnerSippInput = screen.getAllByRole('spinbutton')[1];
    fireEvent.change(partnerSippInput, { target: { value: '15000' } });

    expect(onProfileChange).toHaveBeenCalledWith(
      expect.objectContaining({
        partnerSippBalance: 15000,
      })
    );
  });

  it('renders correctly in studio mode without tab wrappers', () => {
    const profile: UserProfile = {
      ...DEFAULT_PROFILE,
      isCouplePlanning: true,
    };

    render(
      <PotManager
        isStudioMode={true}
        profile={profile}
        pots={DEFAULT_POTS}
        partnerPots={DEFAULT_PARTNER_POTS}
        onChange={vi.fn()}
      />
    );

    // Studio mode uses short labels P1 and P2
    expect(screen.getByText('P1')).toBeInTheDocument();
    expect(screen.getByText('P2')).toBeInTheDocument();

    // All categories should be rendered simultaneously in studio mode
    expect(screen.getByText('Workplace Pension Starting Balance')).toBeInTheDocument();
    expect(screen.getByText('Stocks & Shares ISA Starting Balance')).toBeInTheDocument();
    expect(screen.getByText('General Investment Account (GIA) Starting Balance')).toBeInTheDocument();
  });

  it('allows switching active person by clicking portfolio cards and covers onFocus and empty value', () => {
    const onChange = vi.fn();
    const onPartnerPotsChange = vi.fn();
    const profile: UserProfile = {
      ...DEFAULT_PROFILE,
      name: 'Emma',
      partnerName: 'Liam',
      isCouplePlanning: true,
    };

    render(
      <PotManager
        profile={profile}
        pots={DEFAULT_POTS}
        partnerPots={DEFAULT_PARTNER_POTS}
        onChange={onChange}
        onPartnerPotsChange={onPartnerPotsChange}
      />
    );

    // Click partner card (second occurrence of Liam, which is inside the summary card)
    const liamElements = screen.getAllByText('Liam');
    fireEvent.click(liamElements[1]);

    // Click primary card (second occurrence of Emma, inside the primary card)
    const emmaElements = screen.getAllByText('Emma');
    fireEvent.click(emmaElements[1]);

    // Test onFocus when value is 0
    const inputs = screen.getAllByRole('spinbutton');
    const firstInput = inputs[0];
    fireEvent.focus(firstInput);

    // Test entering empty string which resets to 0
    fireEvent.change(firstInput, { target: { value: '' } });
    expect(onChange).toHaveBeenCalledWith(
      expect.objectContaining({
        workplacePensionBalance: 0,
      })
    );
  });

  it('updates cashIsa, lisa, and cashSavings inputs', () => {
    const onChange = vi.fn();
    render(
      <PotManager
        profile={{ ...DEFAULT_PROFILE, isCouplePlanning: false }}
        pots={DEFAULT_POTS}
        onChange={onChange}
      />
    );

    // ISA Tab
    fireEvent.click(screen.getByRole('button', { name: /Tax-Free ISA Balances/i }));
    
    const cashIsaContainer = screen.getByText('Cash ISA Starting Balance').parentElement!;
    const cashIsaInput = cashIsaContainer.querySelector('input')!;
    fireEvent.change(cashIsaInput, { target: { value: '9500' } });
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ cashIsaBalance: 9500 }));

    const lisaContainer = screen.getByText('Lifetime ISA (LISA) Starting Balance').closest('div')!.parentElement!;
    const lisaInput = lisaContainer.querySelector('input')!;
    fireEvent.change(lisaInput, { target: { value: '6000' } });
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ lisaBalance: 6000 }));

    // Cash & GIA Tab
    fireEvent.click(screen.getByRole('button', { name: /Cash, Premium Bonds & GIA/i }));

    const cashSavingsContainer = screen.getByText('Cash Savings Starting Balance').parentElement!;
    const cashSavingsInput = cashSavingsContainer.querySelector('input')!;
    fireEvent.change(cashSavingsInput, { target: { value: '15000' } });
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ cashSavingsBalance: 15000 }));

    const pbInput = screen.getByLabelText(/Starting Balance \(£, max £50,000\/person\)/i);
    fireEvent.change(pbInput, { target: { value: '42000' } });
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ premiumBondsBalance: 42000 }));
  });

  it('supports adding, naming, updating, removing, and merging multiple sub-accounts per pot type', () => {
    const Wrapper: React.FC = () => {
      const [pots, setPots] = React.useState<InvestmentPots>({
        ...DEFAULT_POTS,
        workplacePensionBalance: 120000,
        sippBalance: 50000,
        giaBalance: 10000,
        cashSavingsBalance: 20000,
      });
      return (
        <PotManager
          profile={{ ...DEFAULT_PROFILE, isCouplePlanning: false }}
          pots={pots}
          onChange={setPots}
        />
      );
    };

    render(<Wrapper />);

    // Split Workplace Pension into 2 DC pots
    fireEvent.click(screen.getByRole('button', { name: /Add Additional DC Pot/i }));

    const dc1Name = screen.getByLabelText('Workplace DC Pot 1 name') as HTMLInputElement;
    const dc1Bal = screen.getByLabelText('Workplace DC Pot 1 balance') as HTMLInputElement;
    const dc2Name = screen.getByLabelText('Workplace DC Pot 2 name') as HTMLInputElement;
    const dc2Bal = screen.getByLabelText('Workplace DC Pot 2 balance') as HTMLInputElement;

    expect(dc1Bal.value).toBe('120000');
    expect(dc2Bal.value).toBe('0');

    fireEvent.change(dc1Name, { target: { value: 'Aviva Employer DC' } });
    fireEvent.change(dc2Name, { target: { value: 'Scottish Widows Old DC' } });
    fireEvent.change(dc2Bal, { target: { value: '45000' } });

    // Add a 3rd DC pot
    fireEvent.click(screen.getByRole('button', { name: /Add Additional DC Pot/i }));
    const dc3Bal = screen.getByLabelText('Workplace DC Pot 3 balance');
    fireEvent.change(dc3Bal, { target: { value: '35000' } });

    // Combined Workplace DC = 120k + 45k + 35k = £200,000; Total Pension = £200k + £50k SIPP = £250,000
    expect(screen.getAllByText('£250,000').length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText(/Combined \(3 accounts\):/i)).toBeInTheDocument();

    // Remove the 3rd DC pot -> back to £165k Workplace + £50k SIPP = £215,000
    fireEvent.click(screen.getByRole('button', { name: /Remove Workplace DC Pot 3/i }));
    expect(screen.getAllByText('£215,000').length).toBeGreaterThanOrEqual(1);

    // Merge DC sub-accounts back into a single combined balance (£165,000)
    fireEvent.click(screen.getByRole('button', { name: /Merge/i }));
    const mergedWpInput = document.getElementById('pot-workplace-pension-balance') as HTMLInputElement;
    expect(mergedWpInput).not.toBeNull();
    expect(mergedWpInput.value).toBe('165000');

    // Also test adding multiple Cash Savings & GIA accounts
    fireEvent.click(screen.getByRole('button', { name: /Cash, Premium Bonds & GIA/i }));
    fireEvent.click(screen.getByRole('button', { name: /Add Additional Savings Account/i }));
    const sav2Bal = screen.getByLabelText('Savings Account 2 balance');
    fireEvent.change(sav2Bal, { target: { value: '15000' } });
    expect(screen.getByText(/Combined \(2 accounts\):/i)).toBeInTheDocument();
  });

  it('sanitizes subAccounts and enforces aggregate sums and £50k Premium Bonds cap', () => {
    const sanitized = sanitizePots({
      ...DEFAULT_POTS,
      sippBalance: 0,
      cashSavingsBalance: 0,
      premiumBondsBalance: 0,
      subAccounts: [
        { id: 's1', potType: 'sipp', name: 'Vanguard SIPP', balance: 80000 },
        { id: 's2', potType: 'sipp', name: 'AJ Bell SIPP', balance: 45000 },
        { id: 'c1', potType: 'cash_savings', name: 'HSBC Bonus', balance: 18000 },
        { id: 'c2', potType: 'cash_savings', name: 'Chase Easy Access', balance: 12000 },
        { id: 'p1', potType: 'premium_bonds', name: 'NS&I 1', balance: 35000 },
        { id: 'p2', potType: 'premium_bonds', name: 'NS&I 2', balance: 25000 },
      ],
    });

    expect(sanitized.sippBalance).toBe(125000);
    expect(sanitized.cashSavingsBalance).toBe(30000);
    expect(sanitized.premiumBondsBalance).toBe(50000);
    expect(sanitized.subAccounts?.length).toBe(6);
  });
});
