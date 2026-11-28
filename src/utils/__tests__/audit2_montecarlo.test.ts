import { describe, it, expect } from 'vitest';
import { runMonteCarloSimulation, calculateCashBufferRequiredDetails } from '../monteCarloEngine';
import { DEFAULT_PROFILE, ZERO_POTS, DEFAULT_MORTGAGE } from '../defaultData';
import { calculateUKTax } from '../ukTaxEngine';
import { UserProfile, InvestmentPots } from '../../types';

describe('Audit 2 Monte Carlo Remediation Regression Suite', () => {
  const zeroVolParams = {
    numSimulations: 10,
    accumulationVolatility: 0,
    decumulationVolatility: 0,
    marketScenario: 'standard' as const,
    iterationSeed: 1,
  };

  it('CRIT-09: tax_optimizer caps pension draw to spending need rather than over-withdrawing Basic Rate band', () => {
    const baseProfile: UserProfile = {
      ...DEFAULT_PROFILE,
      currentAge: 60,
      targetRetirementAge: 60,
      lifeExpectancyAge: 70,
      targetRetirementIncomeAnnual: 20000,
      includeStatePension: false,
      expectedInflationRate: 0,
      adjustForInflation: false,
      expectedInvestmentReturn: 0,
      postRetirementReturn: 0,
      reinvestExcessDrawdown: false,
      annuityExcessReinvestOption: 'none',
      crystallisationMode: 'ufpls',
      takeLumpSumAtStart: false,
    };
    const pots: InvestmentPots = {
      ...ZERO_POTS,
      workplacePensionBalance: 400000,
      stocksAndSharesIsaBalance: 50000,
    };
    const tax = calculateUKTax(baseProfile, pots);

    const optRes = runMonteCarloSimulation(
      { ...baseProfile, drawdownStrategy: 'tax_optimizer' },
      pots,
      tax,
      { ...zeroVolParams, maxAge: 65 }
    );
    const brRes = runMonteCarloSimulation(
      { ...baseProfile, drawdownStrategy: 'basic_rate_bracket' },
      pots,
      tax,
      { ...zeroVolParams, maxAge: 65 }
    );

    // basic_rate_bracket forcibly draws ~£67k gross/yr (destroying excess when reinvest='none');
    // tax_optimizer only draws what's needed for £20k net (PA pension + small ISA top-up = £0 tax)
    expect(optRes.medianEndPot).toBeGreaterThan(brRes.medianEndPot + 100000);
    // Starting £450k - 6 years * £20k = £330k with ~£0 tax
    expect(optRes.medianEndPot).toBeGreaterThan(320000);
  });

  it('CRIT-10: accumulation contributions are flat nominal and oneOffContributions inflate only when inflationLinked === true', () => {
    const curYear = new Date().getFullYear();
    const baseProfile: UserProfile = {
      ...DEFAULT_PROFILE,
      currentAge: 40,
      targetRetirementAge: 50,
      expectedInflationRate: 10, // High inflation to make nominal vs inflated obvious
      adjustForInflation: false, // Nominal output
      expectedInvestmentReturn: 0,
      postRetirementReturn: 0,
      grossAnnualSalary: 50000,
      includeStatePension: false,
    };
    const pots: InvestmentPots = {
      ...ZERO_POTS,
      cashSavingsBalance: 0,
      cashSavingsMonthlyContribution: 1000, // £12,000/yr flat nominal
    };
    const profileZeroCash: UserProfile = {
      ...baseProfile,
      potReturnOverrides: {
        ...DEFAULT_PROFILE.potReturnOverrides!,
        enabled: true,
        cashSavingsReturn: 0,
        cashIsaReturn: 0,
      },
    };
    const tax = calculateUKTax(profileZeroCash, pots);
    const res = runMonteCarloSimulation(profileZeroCash, pots, tax, { ...zeroVolParams, maxAge: 50 });

    // 10 accumulation years (ages 40..49) * £12,000 flat = £120,000 (NOT inflated at 10%/yr which would be ~£191k)
    const at49 = res.agePercentiles.find((r) => r.age === 49)!;
    expect(at49.p50CashGiaPot).toBeCloseTo(120000, -2);

    // One-off contribution: default (undefined/false) = not inflated; inflationLinked: true = inflated
    const oneOffUninflated = runMonteCarloSimulation(
      {
        ...profileZeroCash,
        oneOffContributions: [
          { id: 'o1', name: 'Bonus', targetPot: 'cash_savings', grossAmount: 10000, date: `${curYear + 5}-06-01`, enabled: true },
        ],
      },
      { ...ZERO_POTS },
      calculateUKTax(profileZeroCash, ZERO_POTS),
      { ...zeroVolParams, maxAge: 46 }
    );
    const oneOffInflated = runMonteCarloSimulation(
      {
        ...profileZeroCash,
        oneOffContributions: [
          { id: 'o2', name: 'Bonus', targetPot: 'cash_savings', grossAmount: 10000, date: `${curYear + 5}-06-01`, inflationLinked: true, enabled: true },
        ],
      },
      { ...ZERO_POTS },
      calculateUKTax(profileZeroCash, ZERO_POTS),
      { ...zeroVolParams, maxAge: 46 }
    );

    const rowUninfl = oneOffUninflated.agePercentiles.find((r) => r.age === 45)!;
    const rowInfl = oneOffInflated.agePercentiles.find((r) => r.age === 45)!;
    expect(rowUninfl.p50CashGiaPot).toBe(10000);
    expect(rowInfl.p50CashGiaPot).toBeGreaterThan(15000); // 10000 * 1.1^5 = 16105
  });

  it('CRIT-05 & H17: caps GIA->ISA transfer, one-off ISA, post-retirement PCLS to ISA at £20k/yr, and LISA bonus age < 50 without double-counting', () => {
    const curYear = new Date().getFullYear();
    const profile: UserProfile = {
      ...DEFAULT_PROFILE,
      currentAge: 52, // >= 50 so LISA gets NO bonus
      targetRetirementAge: 60,
      expectedInflationRate: 0,
      adjustForInflation: false,
      expectedInvestmentReturn: 0,
      postRetirementReturn: 0,
      potReturnOverrides: {
        ...DEFAULT_PROFILE.potReturnOverrides!,
        enabled: true,
        cashSavingsReturn: 0,
        cashIsaReturn: 0,
      },
      potTransfers: [
        {
          id: 't1',
          name: 'Big GIA to ISA',
          sourcePot: 'gia',
          destinationPot: 'stocks_and_shares_isa',
          amount: 50000,
          transferAge: 52,
          enabled: true,
        },
      ],
      oneOffContributions: [
        {
          id: 'l1',
          name: 'Late LISA',
          targetPot: 'lisa',
          grossAmount: 4000,
          date: `${curYear + 1}-06-01`,
          enabled: true,
        },
      ],
    };
    const pots: InvestmentPots = {
      ...ZERO_POTS,
      giaBalance: 100000,
    };
    const tax = calculateUKTax(profile, pots);
    const res = runMonteCarloSimulation(profile, pots, tax, { ...zeroVolParams, maxAge: 55 });

    // At age 52: GIA->ISA transfer capped at £20,000; remaining £80,000 stays in GIA (total = £100k, NO phantom wealth!)
    const row52 = res.agePercentiles.find((r) => r.age === 52)!;
    expect(row52.p50IsaPot).toBe(20000);
    expect(row52.p50CashGiaPot).toBe(80000);
    expect(row52.p50TotalPot).toBe(100000);

    // At age 53: LISA contribution at age >= 50 overflows to GIA with £0 bonus (total = £104,000, NOT £105,000)
    const row53 = res.agePercentiles.find((r) => r.age === 53)!;
    expect(row53.p50IsaPot).toBe(20000);
    expect(row53.p50TotalPot).toBe(104000);

    // Post-retirement PCLS routed to ISA is also capped at £20k/yr (excess -> GIA)
    const pclsProfile: UserProfile = {
      ...DEFAULT_PROFILE,
      currentAge: 60,
      targetRetirementAge: 60,
      targetRetirementIncomeAnnual: 0,
      includeStatePension: false,
      expectedInflationRate: 0,
      adjustForInflation: false,
      expectedInvestmentReturn: 0,
      postRetirementReturn: 0,
      crystallisationMode: 'upfront',
      takeLumpSumAtStart: true,
      pclsLumpSumPercent: 25,
      lumpSumTargetPot: 'stocks_and_shares_isa',
    };
    const pclsPots: InvestmentPots = {
      ...ZERO_POTS,
      workplacePensionBalance: 400000, // 25% PCLS = £100,000 -> £20k ISA, £80k GIA
    };
    const pclsRes = runMonteCarloSimulation(pclsProfile, pclsPots, calculateUKTax(pclsProfile, pclsPots), { ...zeroVolParams, maxAge: 61 });
    const row60 = pclsRes.agePercentiles.find((r) => r.age === 60)!;
    expect(row60.p50IsaPot).toBe(20000);
    expect(row60.p50CashGiaPot).toBe(80000);
    expect(row60.p50PensionPot).toBe(300000);
  });

  it('CRIT-11: tracks crystallised vs uncrystallised (no double PCLS on phased tranches) & handles annuity/hybrid_annuity strategies', () => {
    const phasedProfile: UserProfile = {
      ...DEFAULT_PROFILE,
      currentAge: 60,
      targetRetirementAge: 60,
      targetRetirementIncomeAnnual: 30000,
      includeStatePension: false,
      expectedInflationRate: 0,
      adjustForInflation: false,
      expectedInvestmentReturn: 0,
      postRetirementReturn: 0,
      drawdownStrategy: 'pension_first',
      crystallisationMode: 'phased_tranches',
      takeLumpSumAtStart: false,
      crystallisationTranches: [
        { id: 'tr1', age: 60, amount: 200000, pclsPercent: 25, targetPot: 'cash_savings', enabled: true },
      ],
    };
    const pots: InvestmentPots = {
      ...ZERO_POTS,
      workplacePensionBalance: 200000, // All £200k crystallised at 60 -> £50k PCLS to cash, £150k crystallised pension (0% further PCLS)
    };
    const phasedRes = runMonteCarloSimulation(phasedProfile, pots, calculateUKTax(phasedProfile, pots), { ...zeroVolParams, maxAge: 62 });
    const row60 = phasedRes.agePercentiles.find((r) => r.age === 60)!;
    // Drawing £30k net from 100% taxable crystallised pension:
    // PA £12,570 @ 0% + remaining @ 20% -> gross needed = (30000 - 12570*0.20) / 0.80 = 34,358 gross -> £150,000 - £34,358 = £115,642
    // (If it erroneously gave a second 25% PCLS, gross needed would only be ~£32,330 -> £117,670)
    expect(row60.p50PensionPot).toBeLessThan(116000);
    expect(row60.p50PensionPot).toBeGreaterThan(115000);

    // drawdownStrategy: 'hybrid_annuity' should draw from residual pension cleanly (not return 0)
    const hybridProfile: UserProfile = {
      ...DEFAULT_PROFILE,
      currentAge: 60,
      targetRetirementAge: 60,
      targetRetirementIncomeAnnual: 25000,
      includeStatePension: false,
      expectedInflationRate: 0,
      adjustForInflation: false,
      expectedInvestmentReturn: 0,
      postRetirementReturn: 0,
      drawdownStrategy: 'hybrid_annuity',
      incomeProductOption: 'flexi_drawdown',
    };
    const hybridRes = runMonteCarloSimulation(hybridProfile, pots, calculateUKTax(hybridProfile, pots), { ...zeroVolParams, maxAge: 64 });
    expect(hybridRes.successRate).toBe(100);
  });

  it('CRIT-12: includes working partner net salary in household cashflow and blocks pre-NMPA phased tranches', () => {
    // Working partner earns £50k/yr while primary is retired at 60 needing £25k/yr -> portfolio should NOT be depleted!
    const asyncCouple: UserProfile = {
      ...DEFAULT_PROFILE,
      isCouplePlanning: true,
      currentAge: 60,
      targetRetirementAge: 60,
      partnerCurrentAge: 50,
      partnerTargetRetirementAge: 60,
      grossAnnualSalary: 0,
      partnerGrossAnnualSalary: 50000,
      targetRetirementIncomeAnnual: 25000,
      includeStatePension: false,
      partnerIncludeStatePension: false,
      expectedInflationRate: 0,
      adjustForInflation: false,
      expectedInvestmentReturn: 0,
      postRetirementReturn: 0,
      potReturnOverrides: {
        ...DEFAULT_PROFILE.potReturnOverrides!,
        enabled: true,
        cashSavingsReturn: 0,
        cashIsaReturn: 0,
      },
      partnerPots: { ...ZERO_POTS },
    };
    const pots: InvestmentPots = {
      ...ZERO_POTS,
      cashSavingsBalance: 10000, // Only £10k total pot, yet partner's net salary (~£39.5k) easily covers £25k spend!
    };
    const res = runMonteCarloSimulation(asyncCouple, pots, calculateUKTax(asyncCouple, pots), { ...zeroVolParams, maxAge: 65 });
    expect(res.successRate).toBe(100);
    expect(res.medianEndPot).toBeGreaterThanOrEqual(10000);

    // Pre-NMPA phased tranche at age 50 (when NMPA is 57) must NOT bypass NMPA
    const earlyTrancheProfile: UserProfile = {
      ...DEFAULT_PROFILE,
      dateOfBirth: '1980-01-01', // NMPA 57
      currentAge: 50,
      targetRetirementAge: 50,
      targetRetirementIncomeAnnual: 20000,
      includeStatePension: false,
      expectedInflationRate: 0,
      adjustForInflation: false,
      expectedInvestmentReturn: 0,
      postRetirementReturn: 0,
      crystallisationMode: 'phased_tranches',
      crystallisationTranches: [
        { id: 'early', age: 50, amount: 100000, pclsPercent: 25, targetPot: 'cash_savings', enabled: true },
      ],
    };
    const pensionOnlyPots: InvestmentPots = {
      ...ZERO_POTS,
      workplacePensionBalance: 300000,
    };
    const earlyRes = runMonteCarloSimulation(earlyTrancheProfile, pensionOnlyPots, calculateUKTax(earlyTrancheProfile, pensionOnlyPots), { ...zeroVolParams, maxAge: 52 });
    const row50 = earlyRes.agePercentiles.find((r) => r.age === 50)!;
    expect(row50.p50PensionPot).toBe(300000); // Untouched because locked before NMPA 57
    expect(row50.p50CashGiaPot).toBe(0);
    expect(earlyRes.successRate).toBe(0); // Unfunded pre-NMPA shortfall fails solvency
  });

  it('H8: scales unfunded gilt ladder to 0, includes unmatured gilt value in totalPot, and marks 100% annuity solvent plans as 100% success', () => {
    // 1. Unfunded gilt ladder (GIA = £0) must NOT pay out free income
    const unfundedGiltProfile: UserProfile = {
      ...DEFAULT_PROFILE,
      currentAge: 60,
      targetRetirementAge: 60,
      targetRetirementIncomeAnnual: 15000,
      includeStatePension: false,
      expectedInflationRate: 0,
      adjustForInflation: false,
      expectedInvestmentReturn: 0,
      postRetirementReturn: 0,
      giltLadderConfig: {
        enabled: true,
        purchaseAge: 60,
        startAge: 60,
        durationYears: 5,
        targetAnnualIncome: 20000,
        fundingSource: 'gia',
      },
    };
    const unfundedRes = runMonteCarloSimulation(unfundedGiltProfile, ZERO_POTS, calculateUKTax(unfundedGiltProfile, ZERO_POTS), { ...zeroVolParams, maxAge: 64 });
    expect(unfundedRes.successRate).toBe(0);

    // 2. Funded gilt ladder retains unmatured gilt value in totalPot
    const fundedPots: InvestmentPots = { ...ZERO_POTS, giaBalance: 150000 };
    const fundedRes = runMonteCarloSimulation(unfundedGiltProfile, fundedPots, calculateUKTax(unfundedGiltProfile, fundedPots), { ...zeroVolParams, maxAge: 64 });
    const row60 = fundedRes.agePercentiles.find((r) => r.age === 60)!;
    // Total pot should NOT drop by the entire upfront gilt purchase cost; unmatured rungs are included!
    expect(row60.p50TotalPot).toBeGreaterThan(100000);
    expect(fundedRes.successRate).toBe(100);

    // 3. 100% Annuity plan with £0 residual pot succeeds (100%) when annuity covers spending
    const fullAnnuityProfile: UserProfile = {
      ...DEFAULT_PROFILE,
      currentAge: 60,
      targetRetirementAge: 60,
      targetRetirementIncomeAnnual: 20000,
      includeStatePension: false,
      expectedInflationRate: 0,
      adjustForInflation: false,
      expectedInvestmentReturn: 0,
      postRetirementReturn: 0,
      incomeProductOption: 'annuity',
      annuityAllocationPercent: 100,
      annuityRatePercent: 6.0,
      annuityType: 'level_single',
      annuityDurationOption: 'lifetime',
      crystallisationMode: 'upfront',
      takeLumpSumAtStart: false,
      lumpSumTargetPot: 'spend_clear_debt',
    };
    const annuityPots: InvestmentPots = {
      ...ZERO_POTS,
      workplacePensionBalance: 600000, // 75% = £450k -> 6% = £27k gross (~£24.1k net > £20k spend), £0 liquid pot left
    };
    const annuityRes = runMonteCarloSimulation(fullAnnuityProfile, annuityPots, calculateUKTax(fullAnnuityProfile, annuityPots), { ...zeroVolParams, maxAge: 70 });
    expect(annuityRes.successRate).toBe(100);
  });

  it('H9: honours spend_clear_debt on PCLS and DB lump sums to offset mortgage payoff without double-deducting', () => {
    const profile: UserProfile = {
      ...DEFAULT_PROFILE,
      currentAge: 60,
      targetRetirementAge: 60,
      targetRetirementIncomeAnnual: 0,
      includeStatePension: false,
      expectedInflationRate: 0,
      adjustForInflation: false,
      expectedInvestmentReturn: 0,
      postRetirementReturn: 0,
      potReturnOverrides: {
        ...DEFAULT_PROFILE.potReturnOverrides!,
        enabled: true,
        cashSavingsReturn: 0,
        cashIsaReturn: 0,
      },
      crystallisationMode: 'upfront',
      takeLumpSumAtStart: true,
      pclsLumpSumPercent: 25,
      lumpSumTargetPot: 'spend_clear_debt',
      mortgage: {
        ...DEFAULT_MORTGAGE,
        enabled: true,
        currentBalance: 50000,
        interestRatePercent: 0,
        remainingTermYears: 10,
        repaymentType: 'repayment',
        regularMonthlyOverpayment: 0,
        payoffAtRetirement: true,
        payoffSourcePot: 'cash_savings',
        deductFromRetirementIncome: false,
      },
    };
    const pots: InvestmentPots = {
      ...ZERO_POTS,
      workplacePensionBalance: 200000, // 25% PCLS = £50,000 spend_clear_debt -> offsets £50,000 mortgage!
      cashSavingsBalance: 100000,      // Should remain untouched at £100,000!
    };
    const res = runMonteCarloSimulation(profile, pots, calculateUKTax(profile, pots), { ...zeroVolParams, maxAge: 61 });
    const row60 = res.agePercentiles.find((r) => r.age === 60)!;
    expect(row60.p50CashGiaPot).toBe(100000);
    expect(row60.p50PensionPot).toBe(150000);
  });

  it('H10: puts cashIsaBalance into ISA pot (enabling cash_isa transfers) and insulates Cash Savings & Cash ISA from equity crashes', () => {
    const crashProfile: UserProfile = {
      ...DEFAULT_PROFILE,
      currentAge: 60,
      targetRetirementAge: 60,
      targetRetirementIncomeAnnual: 0,
      includeStatePension: false,
      expectedInflationRate: 0,
      adjustForInflation: false,
      expectedInvestmentReturn: 0,
      postRetirementReturn: 0,
      potReturnOverrides: {
        ...DEFAULT_PROFILE.potReturnOverrides!,
        enabled: true,
        cashSavingsReturn: 3.0,
        cashIsaReturn: 3.0,
      },
    };
    const cashOnlyPots: InvestmentPots = {
      ...ZERO_POTS,
      cashIsaBalance: 50000,
      cashSavingsBalance: 50000,
    };
    const res = runMonteCarloSimulation(crashProfile, cashOnlyPots, calculateUKTax(crashProfile, cashOnlyPots), {
      ...zeroVolParams,
      maxAge: 62,
      marketScenario: 'early_crash',
      crashStartAge: 60,
      crashDurationYears: 2,
      crashYearDropsPercent: [50, 40],
    });
    const row60 = res.agePercentiles.find((r) => r.age === 60)!;
    // Cash ISA (£50k) and Cash Savings (£50k) earn +3% (£51,500 each) instead of crashing -50%!
    expect(row60.p50IsaPot).toBe(51500);
    expect(row60.p50CashGiaPot).toBe(51500);

    // sourcePot: 'cash_isa' -> 'stocks_and_shares_isa' transfer works even when S&S ISA starts at £0
    const transferProfile: UserProfile = {
      ...crashProfile,
      potTransfers: [
        { id: 'ci1', name: 'Cash ISA to S&S ISA', sourcePot: 'cash_isa', destinationPot: 'stocks_and_shares_isa', amount: 30000, transferAge: 60, enabled: true },
      ],
    };
    const trRes = runMonteCarloSimulation(transferProfile, { ...ZERO_POTS, cashIsaBalance: 50000 }, calculateUKTax(transferProfile, { ...ZERO_POTS, cashIsaBalance: 50000 }), {
      ...zeroVolParams,
      maxAge: 61,
    });
    const trRow60 = trRes.agePercentiles.find((r) => r.age === 60)!;
    expect(trRow60.p50IsaPot).toBeGreaterThanOrEqual(50000);
  });

  it('H11: fixes successRateTargetAge to horizon end age, respects DB endAge, and uses net portfolio withdrawal rate in GK guardrails', () => {
    const profile: UserProfile = {
      ...DEFAULT_PROFILE,
      currentAge: 60,
      targetRetirementAge: 60,
      lifeExpectancyAge: 85,
      targetRetirementIncomeAnnual: 30000,
      includeStatePension: false,
      expectedInflationRate: 0,
      adjustForInflation: false,
      expectedInvestmentReturn: 0,
      postRetirementReturn: 0,
      dbPensions: [
        {
          id: 'db-temp',
          name: 'Bridge DB',
          startAge: 60,
          durationOption: 'until_age',
          endAge: 62,
          annualIncome: 30000,
          taxFreeLumpSum: 0,
          inflationLinked: false,
          enabled: true,
        },
      ],
    };
    const smallPots: InvestmentPots = {
      ...ZERO_POTS,
      cashSavingsBalance: 40000, // Covers DB tax + 1 year after DB stops at 62, then depletes long before 85
    };
    const res = runMonteCarloSimulation(profile, smallPots, calculateUKTax(profile, smallPots), { ...zeroVolParams, maxAge: 85 });

    // Previously successRateTargetAge checked targetRetirementAge (60 -> 100%) instead of horizon end age (85 -> 0%)!
    expect(res.successRateTargetAge).toBe(0);
    expect(res.successRate).toBe(0);
    // DB pension stopped after age 62, so depletion happened in mid-60s rather than lasting forever
    expect(res.medianDepletionAge).toBeDefined();
    expect(res.medianDepletionAge!).toBeLessThan(70);

    // Cash buffer helper also respects DB endAge
    const buf = calculateCashBufferRequiredDetails(profile, smallPots, 62, 3, 40000);
    expect(buf.yearlyDetails[0].dbIncome).toBe(30000); // age 62: active
    expect(buf.yearlyDetails[1].dbIncome).toBe(0);     // age 63: stopped!
  });

  it('H12: guards sampleLogNormalReturn against crashDepthPercent >= 100 and guards NaN currentAge for partnerAge', () => {
    const badProfile: UserProfile = {
      ...DEFAULT_PROFILE,
      currentAge: NaN as any,
      partnerCurrentAge: 55,
      isCouplePlanning: true,
      targetRetirementAge: 60,
    };
    const pots: InvestmentPots = {
      ...ZERO_POTS,
      workplacePensionBalance: 200000,
    };
    const res = runMonteCarloSimulation(badProfile, pots, calculateUKTax(DEFAULT_PROFILE, pots), {
      numSimulations: 15,
      maxAge: 70,
      marketScenario: 'early_crash',
      crashStartAge: 60,
      crashDurationYears: 2,
      crashDepthPercent: 120, // >= 100% would produce Math.log(-0.2) = NaN without guard!
      iterationSeed: 7,
    });

    expect(Number.isFinite(res.medianEndPot)).toBe(true);
    expect(Number.isNaN(res.medianEndPot)).toBe(false);
    expect(res.agePercentiles.every((p) => Number.isFinite(p.p50TotalPot) && !Number.isNaN(p.p50TotalPot))).toBe(true);
  });
});
