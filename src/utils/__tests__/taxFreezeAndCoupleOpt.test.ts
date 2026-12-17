import { describe, it, expect } from 'vitest';
import {
  getTaxBandInflationMultiplier,
  computeDecumulationMarriageAllowanceCredit,
} from '../ukTaxEngine';
import { generateProjections } from '../projectionEngine';
import { DEFAULT_PROFILE, DEFAULT_POTS, ZERO_POTS } from '../defaultData';
import { UserProfile, InvestmentPots } from '../../types';

describe('Tax-Band Freeze (Current Law 2031) & Couple Tax-Band Optimisation', () => {
  it('getTaxBandInflationMultiplier stays 1.0 until 2031 and compounds only from 2031 onward', () => {
    const baseYear = 2026;
    const profile: Pick<UserProfile, 'indexTaxBands' | 'taxBandFreezeMode' | 'taxBandUnfreezeYear' | 'expectedInflationRate'> = {
      indexTaxBands: true,
      taxBandFreezeMode: 'until_year',
      taxBandUnfreezeYear: 2031,
      expectedInflationRate: 2.5,
    };

    const cum2026 = 1;
    const cum2030 = Math.pow(1.025, 4);
    const cum2031 = Math.pow(1.025, 5);
    const cum2035 = Math.pow(1.025, 9);

    expect(getTaxBandInflationMultiplier(profile, 2026, cum2026, baseYear)).toBe(1);
    expect(getTaxBandInflationMultiplier(profile, 2030, cum2030, baseYear)).toBe(1);
    expect(getTaxBandInflationMultiplier(profile, 2031, cum2031, baseYear)).toBeCloseTo(1, 6);
    expect(getTaxBandInflationMultiplier(profile, 2035, cum2035, baseYear)).toBeCloseTo(Math.pow(1.025, 4), 6);

    expect(getTaxBandInflationMultiplier({ ...profile, taxBandFreezeMode: 'indexed' }, 2030, cum2030, baseYear)).toBeCloseTo(cum2030, 6);
    expect(getTaxBandInflationMultiplier({ ...profile, taxBandFreezeMode: 'frozen' }, 2035, cum2035, baseYear)).toBe(1);
  });

  it('computeDecumulationMarriageAllowanceCredit awards scaled £252 when one partner is below PA and other is Basic Rate', () => {
    const res1 = computeDecumulationMarriageAllowanceCredit(10000, 35000, 1);
    expect(res1).toEqual({ primaryCredit: 0, partnerCredit: 252 });

    const res2 = computeDecumulationMarriageAllowanceCredit(35000, 8000, 1.1);
    expect(res2).toEqual({ primaryCredit: 277, partnerCredit: 0 });

    // Higher-rate taxpayer disqualifies Marriage Allowance
    const res3 = computeDecumulationMarriageAllowanceCredit(10000, 65000, 1);
    expect(res3).toEqual({ primaryCredit: 0, partnerCredit: 0 });
  });

  it('2031 freeze produces lifetime tax strictly between fully-indexed and permanently-frozen', () => {
    const baseProfile: UserProfile = {
      ...DEFAULT_PROFILE,
      currentAge: 60,
      targetRetirementAge: 60,
      grossAnnualSalary: 0,
      expectedInflationRate: 2.5,
      targetRetirementIncomeAnnual: 45000,
      drawdownStrategy: 'pension_first',
      crystallisationMode: 'ufpls',
      statePensionAge: 67,
    };
    const pots: InvestmentPots = {
      ...ZERO_POTS,
      workplacePensionBalance: 700000,
      stocksAndSharesIsaBalance: 150000,
    };

    const indexedTax = generateProjections({ ...baseProfile, taxBandFreezeMode: 'indexed', indexTaxBands: true }, pots)
      .reduce((s, r) => s + (r.totalTaxPaid || 0), 0);
    const freeze2031Tax = generateProjections({ ...baseProfile, taxBandFreezeMode: 'until_year', taxBandUnfreezeYear: 2031, indexTaxBands: true }, pots)
      .reduce((s, r) => s + (r.totalTaxPaid || 0), 0);
    const frozenTax = generateProjections({ ...baseProfile, taxBandFreezeMode: 'frozen', indexTaxBands: false }, pots)
      .reduce((s, r) => s + (r.totalTaxPaid || 0), 0);

    expect(freeze2031Tax).toBeGreaterThan(indexedTax);
    expect(frozenTax).toBeGreaterThan(freeze2031Tax);
  });

  it('coupleTaxBandOptimisation reduces lifetime tax for asymmetric couples compared to pro-rata drawdown', () => {
    const coupleProfile: UserProfile = {
      ...DEFAULT_PROFILE,
      isCouplePlanning: true,
      currentAge: 60,
      targetRetirementAge: 60,
      partnerCurrentAge: 60,
      partnerTargetRetirementAge: 60,
      grossAnnualSalary: 0,
      partnerGrossAnnualSalary: 0,
      targetRetirementIncomeAnnual: 55000,
      drawdownStrategy: 'pension_first',
      crystallisationMode: 'ufpls',
      dbPensions: [
        {
          id: 'db1',
          name: 'Primary DB',
          owner: 'primary',
          annualIncome: 38000,
          taxFreeLumpSum: 0,
          startAge: 60,
          inflationLinked: true,
          enabled: true,
        },
      ],
      partnerPots: {
        ...ZERO_POTS,
        sippBalance: 350000,
        stocksAndSharesIsaBalance: 50000,
      },
    };
    const priPots: InvestmentPots = {
      ...ZERO_POTS,
      sippBalance: 500000,
      stocksAndSharesIsaBalance: 50000,
    };

    const proRataTax = generateProjections({ ...coupleProfile, coupleTaxBandOptimisation: false }, priPots)
      .reduce((s, r) => s + (r.totalTaxPaid || 0), 0);
    const optimisedTax = generateProjections({ ...coupleProfile, coupleTaxBandOptimisation: true }, priPots)
      .reduce((s, r) => s + (r.totalTaxPaid || 0), 0);

    expect(optimisedTax).toBeLessThan(proRataTax);
  });
});
