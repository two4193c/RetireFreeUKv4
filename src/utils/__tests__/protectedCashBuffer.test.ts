import { describe, it, expect } from 'vitest';
import { generateProjections, getProtectedCashBufferForAge } from '../projectionEngine';
import { calculateUKTax } from '../ukTaxEngine';
import { DEFAULT_PROFILE, DEFAULT_POTS } from '../defaultData';
import type { UserProfile, InvestmentPots } from '../../types';

describe('Protected Cash Buffer (Age Ranges)', () => {
  it('resolves buffer amounts by age range with optional CPI scaling and returns 0 outside ranges', () => {
    const profile: UserProfile = {
      ...DEFAULT_PROFILE,
      protectedCashBuffer: {
        enabled: true,
        ranges: [
          { id: 'r1', name: 'Post-House Reserve', startAge: 60, endAge: 74, amount: 30000, inflationLinked: false },
          { id: 'r2', name: 'Late Reserve', startAge: 75, endAge: undefined, amount: 50000, inflationLinked: true },
        ],
      },
    };

    expect(getProtectedCashBufferForAge(profile, 59, 1.2)).toBe(0);
    expect(getProtectedCashBufferForAge(profile, 60, 1.2)).toBe(30000);
    expect(getProtectedCashBufferForAge(profile, 74, 1.5)).toBe(30000);
    expect(getProtectedCashBufferForAge(profile, 75, 1.5)).toBe(75000);
    expect(getProtectedCashBufferForAge({ ...profile, protectedCashBuffer: { ...profile.protectedCashBuffer!, enabled: false } }, 65, 1.2)).toBe(0);
  });

  it('protects Cash Savings reserve during decumulation (cash_first draws ISA before protected Cash Savings)', () => {
    const profile: UserProfile = {
      ...DEFAULT_PROFILE,
      currentAge: 60,
      targetRetirementAge: 60,
      lifeExpectancyAge: 65,
      includeStatePension: false,
      expectedInvestmentReturn: 0,
      postRetirementReturn: 0,
      expectedInflationRate: 0,
      adjustForInflation: false,
      drawdownStrategy: 'cash_first',
      targetRetirementIncomeAnnual: 20000,
      essentialRetirementIncomeAnnual: 20000,
      isCouplePlanning: false,
      investmentFees: { enabled: false, platformFeePercent: 0, fundFeePercent: 0, advisorFeePercent: 0 },
      protectedCashBuffer: {
        enabled: true,
        ranges: [
          { id: 'r1', name: 'Protected Reserve', startAge: 60, endAge: undefined, amount: 30000, inflationLinked: false },
        ],
      },
    };
    const pots: InvestmentPots = {
      ...DEFAULT_POTS,
      workplacePensionBalance: 0,
      sippBalance: 0,
      stocksAndSharesIsaBalance: 100000,
      cashIsaBalance: 0,
      lisaBalance: 0,
      giaBalance: 0,
      cashSavingsBalance: 45000,
      workplacePensionMonthlyEmployee: 0,
      employerMatchPercentage: 0,
      sippMonthlyContribution: 0,
      stocksAndSharesIsaMonthlyContribution: 0,
      cashIsaMonthlyContribution: 0,
      lisaMonthlyContribution: 0,
      giaMonthlyContribution: 0,
      cashSavingsMonthlyContribution: 0,
    };

    const tax = calculateUKTax(profile, pots);
    const projs = generateProjections(profile, pots, tax, 62);
    const age60 = projs.find((p) => p.age === 60)!;
    const age61 = projs.find((p) => p.age === 61)!;

    // Year 60 needs £20k: draws £15k excess Cash Savings (45k -> 30k) + £5k ISA (100k -> 95k)
    expect(Math.round(age60.cashSavingsPot)).toBe(30000);
    expect(Math.round(age60.isaPot)).toBe(95000);
    expect(age60.incomeShortfall).toBe(0);

    // Year 61 needs £20k: Cash Savings remains protected at £30k, draws £20k from ISA (95k -> 75k)
    expect(Math.round(age61.cashSavingsPot)).toBe(30000);
    expect(Math.round(age61.isaPot)).toBe(75000);
    expect(age61.incomeShortfall).toBe(0);
  });

  it('protects Cash Savings reserve during life-event waterfall and only dips as last resort', () => {
    const profile: UserProfile = {
      ...DEFAULT_PROFILE,
      currentAge: 60,
      targetRetirementAge: 60,
      lifeExpectancyAge: 62,
      includeStatePension: false,
      expectedInvestmentReturn: 0,
      postRetirementReturn: 0,
      expectedInflationRate: 0,
      adjustForInflation: false,
      drawdownStrategy: 'isa_first',
      targetRetirementIncomeAnnual: 0,
      essentialRetirementIncomeAnnual: 0,
      isCouplePlanning: false,
      investmentFees: { enabled: false, platformFeePercent: 0, fundFeePercent: 0, advisorFeePercent: 0 },
      decumulationLifeEvents: [
        {
          id: 'evt_house',
          name: 'House Purchase',
          type: 'expense',
          age: 60,
          amount: 100000,
          targetPot: 'cash_savings',
          allowWaterfall: true,
          inflationLinked: false,
          enabled: true,
        },
      ],
      protectedCashBuffer: {
        enabled: true,
        ranges: [
          { id: 'r1', name: 'Post-House Buffer', startAge: 60, endAge: undefined, amount: 30000, inflationLinked: false },
        ],
      },
    };
    const pots: InvestmentPots = {
      ...DEFAULT_POTS,
      workplacePensionBalance: 0,
      sippBalance: 0,
      stocksAndSharesIsaBalance: 80000,
      cashIsaBalance: 0,
      lisaBalance: 0,
      giaBalance: 0,
      cashSavingsBalance: 60000,
      workplacePensionMonthlyEmployee: 0,
      employerMatchPercentage: 0,
      sippMonthlyContribution: 0,
      stocksAndSharesIsaMonthlyContribution: 0,
      cashIsaMonthlyContribution: 0,
      lisaMonthlyContribution: 0,
      giaMonthlyContribution: 0,
      cashSavingsMonthlyContribution: 0,
    };

    const tax = calculateUKTax(profile, pots);
    const projs = generateProjections(profile, pots, tax, 61);
    const age60 = projs.find((p) => p.age === 60)!;

    // £100k house purchase takes £30k excess Cash Savings (60k -> 30k) + £70k from S&S ISA (80k -> 10k)
    expect(Math.round(age60.cashSavingsPot)).toBe(30000);
    expect(Math.round(age60.isaPot)).toBe(10000);
  });
});
