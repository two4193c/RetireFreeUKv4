// @vitest-environment jsdom
import React from 'react';
import { render, screen } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { MaximizedSpendSolverModal } from '../../components/MaximizedSpendSolverModal';
import { solveTaxOptimalAnnualDrawdown, PotState, TaxOptimizerAnnualInput } from '../taxOptimizerSolver';
import { calculateGiltLadder, estimateGiltPrice, getGiltForYear } from '../giltLadderEngine';
import { computeMortgageSchedule } from '../mortgageEngine';
import {
  solveMaximizedSpend,
  createCandidateProfile,
  getScopeEvaluationInputs,
} from '../maximizedSpendSolver';
import { DEFAULT_PROFILE, DEFAULT_POTS, DEFAULT_PARTNER_POTS } from '../defaultData';
import { UserProfile, InvestmentPots, GiltLadderConfig } from '../../types';

// ---------------------------------------------------------------------------
// CRIT-01: MaximizedSpendSolverModal Rules of Hooks
// ---------------------------------------------------------------------------
describe('CRIT-01: MaximizedSpendSolverModal hooks ordering', () => {
  let originalWorker: typeof Worker;

  beforeEach(() => {
    originalWorker = global.Worker;
    class MockWorker {
      onmessage: ((e: MessageEvent) => void) | null = null;
      postMessage() {}
      terminate() {}
    }
    global.Worker = MockWorker as unknown as typeof Worker;
  });

  afterEach(() => {
    global.Worker = originalWorker;
  });

  it('toggles isOpen from false -> true -> false -> true without throwing Rules of Hooks error', () => {
    const profile: UserProfile = {
      ...DEFAULT_PROFILE,
      currentAge: 55,
      targetRetirementAge: 60,
      lifeExpectancyAge: 90,
      targetRetirementIncomeAnnual: 25000,
    };
    const pots: InvestmentPots = {
      ...DEFAULT_POTS,
      workplacePensionBalance: 300000,
    };
    const onClose = vi.fn();
    const onApply = vi.fn();

    const { container, rerender } = render(
      React.createElement(MaximizedSpendSolverModal, {
        isOpen: false,
        onClose,
        profile,
        pots,
        onApplyMaximizedSpend: onApply,
      })
    );
    expect(container.firstChild).toBeNull();

    // Open modal (previously threw "Rendered more hooks than during the previous render")
    rerender(
      React.createElement(MaximizedSpendSolverModal, {
        isOpen: true,
        onClose,
        profile,
        pots,
        onApplyMaximizedSpend: onApply,
      })
    );
    expect(screen.getByText('Maximized Spend Solver')).toBeInTheDocument();

    // Close modal
    rerender(
      React.createElement(MaximizedSpendSolverModal, {
        isOpen: false,
        onClose,
        profile,
        pots,
        onApplyMaximizedSpend: onApply,
      })
    );
    expect(container.firstChild).toBeNull();

    // Re-open modal
    rerender(
      React.createElement(MaximizedSpendSolverModal, {
        isOpen: true,
        onClose,
        profile,
        pots,
        onApplyMaximizedSpend: onApply,
      })
    );
    expect(screen.getByText('Maximized Spend Solver')).toBeInTheDocument();
  });
});

// ---------------------------------------------------------------------------
// CRIT-03: taxOptimizerSolver couple higher-rate & pre-60 LISA fixes
// ---------------------------------------------------------------------------
describe('CRIT-03: taxOptimizerSolver couple pot capping & pre-60 LISA exclusion', () => {
  const ZERO_POTS: PotState = {
    primaryUncrystallisedPot: 0,
    primaryCrystallisedPot: 0,
    partnerUncrystallisedPot: 0,
    partnerCrystallisedPot: 0,
    primarySsIsaPot: 0,
    primaryCashIsaPot: 0,
    primaryLisaPot: 0,
    partnerSsIsaPot: 0,
    partnerCashIsaPot: 0,
    partnerLisaPot: 0,
    primaryCashGiaPot: 0,
    partnerCashGiaPot: 0,
  };

  const makeInput = (overrides: Partial<TaxOptimizerAnnualInput>): TaxOptimizerAnnualInput => ({
    age: 62,
    partnerAge: 62,
    pensionAccessAge: 57,
    partnerPensionAccessAge: 57,
    netIncomeNeeded: 75000,
    primaryTaxableGuaranteed: 0,
    partnerTaxableGuaranteed: 0,
    primaryTaxFreeGuaranteed: 0,
    partnerTaxFreeGuaranteed: 0,
    primaryMaxLsa: 268275,
    partnerMaxLsa: 268275,
    primaryCumulativeTaxFreeDrawn: 0,
    partnerCumulativeTaxFreeDrawn: 0,
    pots: { ...ZERO_POTS },
    inflationFactor: 1,
    isScottishTax: false,
    isPartnerScottishTax: false,
    indexTaxBands: false,
    isCouple: true,
    remainingRetirementYears: 25,
    ...overrides,
  });

  it('does NOT liquidate 100% of Primary £500k pension when Partner has £0 pension and spend exceeds BR', () => {
    const res = solveTaxOptimalAnnualDrawdown(
      makeInput({
        netIncomeNeeded: 75000,
        pots: {
          ...ZERO_POTS,
          primaryUncrystallisedPot: 500000,
          partnerUncrystallisedPot: 0,
        },
      })
    );

    expect(res.partnerGrossPensionDraw).toBe(0);
    // Should draw roughly ~£95k-£115k gross to deliver £75k net, NOT £500,000!
    expect(res.primaryGrossPensionDraw).toBeGreaterThan(75000);
    expect(res.primaryGrossPensionDraw).toBeLessThan(130000);
    expect(res.totalNetIncomeAchieved).toBeCloseTo(75000, 0);
  });

  it('caps Partner draw at Partner small remaining pot and spills cleanly to Primary', () => {
    const res = solveTaxOptimalAnnualDrawdown(
      makeInput({
        netIncomeNeeded: 80000,
        pots: {
          ...ZERO_POTS,
          primaryUncrystallisedPot: 500000,
          partnerUncrystallisedPot: 20000,
        },
      })
    );

    expect(res.partnerGrossPensionDraw).toBeLessThanOrEqual(20000);
    expect(res.primaryGrossPensionDraw).toBeLessThan(150000);
    expect(res.totalNetIncomeAchieved).toBeCloseTo(80000, 0);
  });

  it('only exhausts remaining pots when total available pension genuinely cannot meet shortfall', () => {
    const res = solveTaxOptimalAnnualDrawdown(
      makeInput({
        netIncomeNeeded: 90000,
        pots: {
          ...ZERO_POTS,
          primaryUncrystallisedPot: 60000,
          partnerUncrystallisedPot: 0,
        },
      })
    );

    expect(res.primaryGrossPensionDraw).toBeCloseTo(60000, 1);
    expect(res.partnerGrossPensionDraw).toBe(0);
    expect(res.totalNetIncomeAchieved).toBeLessThan(90000);
  });

  it('excludes LISA from penalty-free ISA liquidity before age 60 and includes it at age 60+', () => {
    const pre60 = solveTaxOptimalAnnualDrawdown(
      makeInput({
        isCouple: false,
        age: 55,
        pensionAccessAge: 57,
        netIncomeNeeded: 20000,
        pots: {
          ...ZERO_POTS,
          primaryLisaPot: 50000,
          primarySsIsaPot: 0,
          primaryCashGiaPot: 0,
        },
      })
    );
    expect(pre60.isaDrawdown).toBe(0);
    expect(pre60.totalNetIncomeAchieved).toBe(0);

    const at60 = solveTaxOptimalAnnualDrawdown(
      makeInput({
        isCouple: false,
        age: 60,
        pensionAccessAge: 57,
        netIncomeNeeded: 20000,
        pots: {
          ...ZERO_POTS,
          primaryLisaPot: 50000,
          primarySsIsaPot: 0,
          primaryCashGiaPot: 0,
        },
      })
    );
    expect(at60.isaDrawdown).toBeCloseTo(20000, 1);
    expect(at60.totalNetIncomeAchieved).toBeCloseTo(20000, 1);
  });
});

// ---------------------------------------------------------------------------
// CRIT-07: giltLadderEngine schema, future pricing, partner pots & clamping
// ---------------------------------------------------------------------------
describe('CRIT-07: giltLadderEngine fixes', () => {
  const baseProfile: UserProfile = {
    ...DEFAULT_PROFILE,
    currentAge: 35,
    targetRetirementAge: 60,
    expectedInflationRate: 2.5,
    dateOfBirth: undefined,
  };

  it('maps strategyMode fallback when giltType is unset and honours inflationAdjusted', () => {
    const lowCouponCfg: GiltLadderConfig = {
      enabled: true,
      purchaseAge: 60,
      durationYears: 4,
      targetAnnualIncome: 20000,
      fundingSource: 'gia',
      strategyMode: 'low_coupon_cgt',
      inflationAdjusted: false,
    };
    const benchmarkCfg: GiltLadderConfig = {
      ...lowCouponCfg,
      strategyMode: 'benchmark_yield',
    };
    const customYieldCfg: GiltLadderConfig = {
      ...lowCouponCfg,
      strategyMode: 'custom_yield',
      customYieldPercent: 6.5,
    };
    const inflatedCfg: GiltLadderConfig = {
      ...lowCouponCfg,
      inflationAdjusted: true,
    };

    const lowRes = calculateGiltLadder(lowCouponCfg, baseProfile, DEFAULT_POTS);
    const benchRes = calculateGiltLadder(benchmarkCfg, baseProfile, DEFAULT_POTS);
    const customRes = calculateGiltLadder(customYieldCfg, baseProfile, DEFAULT_POTS);
    const inflatedRes = calculateGiltLadder(inflatedCfg, baseProfile, DEFAULT_POTS);

    expect(benchRes.rungs[0].couponPercent).toBeGreaterThan(lowRes.rungs[0].couponPercent);
    expect(customRes.totalUpfrontCost).toBeLessThan(lowRes.totalUpfrontCost);
    expect(inflatedRes.rungs[1].totalNetPayout).toBeGreaterThan(inflatedRes.rungs[0].totalNetPayout);
    expect(inflatedRes.rungs[3].totalNetPayout).toBeGreaterThan(inflatedRes.rungs[1].totalNetPayout);
  });

  it('prices future ladders from purchaseYear (not currentYear) so 1-year rung is ~£96.55 not ~£46', () => {
    const cfg: GiltLadderConfig = {
      enabled: true,
      purchaseAge: 60,
      durationYears: 5,
      targetAnnualIncome: 20000,
      fundingSource: 'gia',
      giltType: 'low_coupon',
      customYieldPercent: 4.35,
      inflationLinked: false,
    };

    const res = calculateGiltLadder(cfg, baseProfile, DEFAULT_POTS);
    // Age 35 buying at age 60 -> 1-year bond maturing at age 61 should be priced ~£96.55
    expect(res.rungs[0].cleanPrice).toBeGreaterThan(94);
    expect(res.rungs[0].cleanPrice).toBeLessThan(99);
    // 5-year ladder paying £100k total should cost ~£85k-£92k, NOT ~£45k
    expect(res.totalUpfrontCost).toBeGreaterThan(80000);
    expect(res.totalUpfrontCost).toBeLessThan(98000);
  });

  it('prices custom giltType in getGiltForYear using customYieldPercent instead of static benchmarkPrice', () => {
    const customLowYield = getGiltForYear(2026, 2028, 'custom', 2.0);
    const customHighYield = getGiltForYear(2026, 2028, 'custom', 8.0);
    expect(customHighYield.cleanPrice).toBeLessThan(customLowYield.cleanPrice);
    expect(customHighYield.cleanPrice).toBeCloseTo(
      estimateGiltPrice(2026, 2028, customHighYield.couponPercent, 8.0),
      2
    );
  });

  it('checks partner funding sufficiency against profile.partnerPots instead of primary pots', () => {
    const coupleProfile: UserProfile = {
      ...DEFAULT_PROFILE,
      isCouplePlanning: true,
      currentAge: 55,
      partnerCurrentAge: 55,
      partnerTargetRetirementAge: 60,
      partnerPots: {
        ...DEFAULT_PARTNER_POTS,
        giaBalance: 5000,
        cashSavingsBalance: 0,
      },
    };
    const primaryRichPots: InvestmentPots = {
      ...DEFAULT_POTS,
      giaBalance: 500000,
      cashSavingsBalance: 100000,
    };
    const partnerCfg: GiltLadderConfig = {
      enabled: true,
      owner: 'partner',
      purchaseAge: 60,
      durationYears: 5,
      targetAnnualIncome: 20000,
      fundingSource: 'gia',
    };

    const insufficientRes = calculateGiltLadder(partnerCfg, coupleProfile, primaryRichPots);
    expect(insufficientRes.isFundingSufficient).toBe(false);

    const partnerRichProfile: UserProfile = {
      ...coupleProfile,
      partnerPots: {
        ...DEFAULT_PARTNER_POTS,
        giaBalance: 250000,
      },
    };
    const sufficientRes = calculateGiltLadder(partnerCfg, partnerRichProfile, {
      ...DEFAULT_POTS,
      giaBalance: 0,
      cashSavingsBalance: 0,
    });
    expect(sufficientRes.isFundingSufficient).toBe(true);
  });

  it('clamps extreme negative yields to avoid Infinity/NaN', () => {
    const price = estimateGiltPrice(2026, 2030, 1.0, -100);
    expect(Number.isFinite(price)).toBe(true);

    const res = calculateGiltLadder(
      {
        enabled: true,
        purchaseAge: 60,
        durationYears: 3,
        targetAnnualIncome: 15000,
        fundingSource: 'gia',
        giltType: 'custom',
        customYieldPercent: -100,
      },
      baseProfile,
      DEFAULT_POTS
    );
    expect(Number.isFinite(res.totalUpfrontCost)).toBe(true);
    expect(Number.isFinite(res.taxSavedVsCash)).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// CRIT-08: mortgageEngine interest-only & negative-amortization fixes
// ---------------------------------------------------------------------------
describe('CRIT-08: mortgageEngine interest-only & underpaid repayment fixes', () => {
  it('keeps regularPrincipal === 0 on interest-only mortgages after lump sum overpayment and settles balloon at maturity', () => {
    const profile: UserProfile = {
      ...DEFAULT_PROFILE,
      currentAge: 40,
      targetRetirementAge: 65,
      mortgage: {
        enabled: true,
        propertyName: 'Primary Residence',
        propertyValue: 450000,
        deductFromRetirementIncome: true,
        currentBalance: 200000,
        interestRatePercent: 5.0,
        remainingTermYears: 10,
        remainingTermMonths: 0,
        repaymentType: 'interest_only',
        regularMonthlyOverpayment: 0,
        payoffAtRetirement: false,
        payoffSourcePot: 'cash_savings',
        ercEnabled: false,
        ercPercent: 0,
        ercThresholdPercent: 10,
        lumpSumOverpayments: [
          {
            id: 'ls-1',
            name: 'Lump Sum 1',
            age: 41,
            amount: 50000,
            source: 'cash_savings',
            enabled: true,
          },
        ],
      },
    };

    const schedule = computeMortgageSchedule(profile, 60);

    // Year 0 (age 40): £200k balance stays £200k, interest = £10,000
    expect(schedule.get(40)?.closingBalance).toBe(200000);
    expect(schedule.get(40)?.annualPaymentOutflow).toBe(10000);

    // Year 1 (age 41): £50k lump sum drops balance to £150k, monthly payment is interest-only (£7,500)
    expect(schedule.get(41)?.scheduledLumpSumPaid).toBe(50000);
    expect(schedule.get(41)?.closingBalance).toBe(150000);
    expect(schedule.get(41)?.annualPaymentOutflow).toBe(7500);

    // Subsequent years (age 42..48): balance remains £150k (NOT converted to capital repayment)
    for (let age = 42; age <= 48; age++) {
      expect(schedule.get(age)?.closingBalance).toBe(150000);
      expect(schedule.get(age)?.annualPaymentOutflow).toBe(7500);
    }

    // Final year (age 49, month 120): balloon settles £150,000 + interest to £0
    expect(schedule.get(49)?.closingBalance).toBe(0);
    expect(schedule.get(49)?.annualPaymentOutflow).toBe(157500);
  });

  it('capitalizes unpaid interest when repayment customMonthlyPayment < interest and settles balloon at term end', () => {
    const profile: UserProfile = {
      ...DEFAULT_PROFILE,
      currentAge: 40,
      targetRetirementAge: 65,
      mortgage: {
        enabled: true,
        propertyName: 'Primary Residence',
        propertyValue: 450000,
        deductFromRetirementIncome: true,
        currentBalance: 200000,
        interestRatePercent: 6.0, // £1,000/mo initial interest
        remainingTermYears: 5,
        remainingTermMonths: 0,
        repaymentType: 'repayment',
        customMonthlyPayment: 500, // Less than £1,000/mo interest -> negative amortization
        regularMonthlyOverpayment: 0,
        payoffAtRetirement: false,
        payoffSourcePot: 'cash_savings',
        ercEnabled: false,
        ercPercent: 0,
        ercThresholdPercent: 10,
        lumpSumOverpayments: [],
      },
    };

    const schedule = computeMortgageSchedule(profile, 60);

    // Year 0 (age 40): unpaid interest capitalized -> closingBalance > openingBalance
    const yr0 = schedule.get(40)!;
    expect(yr0.closingBalance).toBeGreaterThan(200000);
    expect(yr0.annualPaymentOutflow).toBe(6000); // 12 * £500

    // Year 3 (age 43): still growing
    expect(schedule.get(43)!.closingBalance).toBeGreaterThan(yr0.closingBalance);

    // Final year (age 44, month 60): remaining balance + interest settled as balloon, closingBalance === 0
    const finalYr = schedule.get(44)!;
    expect(finalYr.closingBalance).toBe(0);
    expect(finalYr.annualPaymentOutflow).toBeGreaterThan(200000);
    expect(schedule.get(45)).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// H7: maximizedSpendSolver partner scope & target_floor annuity sizing
// ---------------------------------------------------------------------------
describe('H7: maximizedSpendSolver partner scope & target_floor annuity fixes', () => {
  it('preserves partnerCrystallisationTranches without explicit owner and excludes outgoing cross-spouse potTransfers', () => {
    const coupleProfile: UserProfile = {
      ...DEFAULT_PROFILE,
      isCouplePlanning: true,
      currentAge: 55,
      targetRetirementAge: 65,
      partnerCurrentAge: 52,
      partnerTargetRetirementAge: 58,
      partnerCrystallisationTranches: [
        {
          id: 'pt-1',
          age: 58,
          amount: 50000,
          targetPot: 'stocks_and_shares_isa',
          enabled: true,
        } as any,
      ],
      potTransfers: [
        {
          id: 'transfer-cross',
          name: 'Cross-spouse transfer',
          transferAge: 55,
          amount: 10000,
          sourcePot: 'gia',
          destinationPot: 'stocks_and_shares_isa',
          owner: 'partner',
          destinationOwner: 'primary',
          enabled: true,
        },
        {
          id: 'transfer-self',
          name: 'Partner self transfer',
          transferAge: 56,
          amount: 5000,
          sourcePot: 'gia',
          destinationPot: 'stocks_and_shares_isa',
          owner: 'partner',
          destinationOwner: 'partner',
          enabled: true,
        },
      ],
    };

    const { evalProfile } = getScopeEvaluationInputs(coupleProfile, DEFAULT_POTS, 'partner');

    expect(evalProfile.targetRetirementAge).toBe(58);
    expect(evalProfile.crystallisationTranches).toHaveLength(1);
    expect(evalProfile.crystallisationTranches![0].id).toBe('pt-1');
    expect(evalProfile.crystallisationTranches![0].owner).toBe('primary');

    // Cross-spouse transfer to primary must be excluded; partner-to-partner transfer retained
    expect(evalProfile.potTransfers).toHaveLength(1);
    expect(evalProfile.potTransfers![0].id).toBe('transfer-self');
  });

  it('uses partner retAge and partner baseline projections for coupleScope: partner', () => {
    const coupleProfile: UserProfile = {
      ...DEFAULT_PROFILE,
      isCouplePlanning: true,
      currentAge: 58,
      targetRetirementAge: 67,
      partnerCurrentAge: 55,
      partnerTargetRetirementAge: 60,
      lifeExpectancyAge: 90,
      partnerLifeExpectancyAge: 90,
      targetRetirementIncomeAnnual: 20000,
      partnerPots: {
        ...DEFAULT_PARTNER_POTS,
        workplacePensionBalance: 400000,
        stocksAndSharesIsaBalance: 100000,
      },
    };
    const pots: InvestmentPots = {
      ...DEFAULT_POTS,
      workplacePensionBalance: 800000,
      stocksAndSharesIsaBalance: 200000,
    };

    const partnerRes = solveMaximizedSpend({
      profile: coupleProfile,
      pots,
      coupleScope: 'partner',
      targetEndAge: 90,
      targetLegacyBuffer: 0,
      spendingPattern: 'uniform',
    });

    expect(partnerRes.maxAnnualIncome).toBeGreaterThan(20000);
    // Partner's isolated extraLifetimeSpend should be positive when Partner's max spend exceeds £20k baseline
    expect(partnerRes.extraLifetimeSpend).toBeGreaterThan(0);
    // Ensure projections start from partnerCurrentAge (55), not primary's age (58)
    expect(partnerRes.projectionsWithMaxSpend[0].age).toBe(55);
  });

  it('sizes target_floor annuity allocPercent against projected pension pot at purchaseAge instead of today balance', () => {
    const youngProfile: UserProfile = {
      ...DEFAULT_PROFILE,
      currentAge: 40,
      targetRetirementAge: 65,
      expectedInvestmentReturn: 6.0,
      grossAnnualSalary: 60000,
    };
    const pots: InvestmentPots = {
      ...DEFAULT_POTS,
      workplacePensionBalance: 100000,
      sippBalance: 0,
      workplacePensionMonthlyEmployee: 5,
      workplacePensionMonthlyEmployeeType: 'percent',
      employerMatchPercentage: 5,
    };

    // Target £12,000/yr at 6% rate => £200,000 capital needed.
    // Against today's £100k pot, old code produced 100%; against projected age-65 pot (>£500k), allocPercent should be < 50%.
    const candidate = createCandidateProfile(
      youngProfile,
      30000,
      'uniform',
      pots,
      {
        annuityFloorMode: 'target_floor',
        annuityFloorIncomeTarget: 12000,
        annuityFloorAge: 65,
        annuityRatePercent: 6.0,
      }
    );

    expect(candidate.annuityAllocationPercent).toBeDefined();
    expect(candidate.annuityAllocationPercent!).toBeLessThan(50);
    expect(candidate.annuityAllocationPercent!).toBeGreaterThan(5);
  });
});
