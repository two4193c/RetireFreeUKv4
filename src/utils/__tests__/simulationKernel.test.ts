import { describe, it, expect } from 'vitest';
import {
  clampFiniteNumber,
  computeInflationFactor,
  applyIsaSubscriptionWithCap,
  applyLisaSubscriptionWithCap,
  computePensionDrawTaxSplit,
  evaluateGuytonKlingerStep,
} from '../simulationKernel';
import {
  runMonteCarloAsync,
  runMonteCarloBundleAsync,
  runHistoricAsync,
} from '../simulationWorkerClient';
import { DEFAULT_PROFILE, DEFAULT_POTS } from '../defaultData';
import { calculateUKTax } from '../ukTaxEngine';
import { generateProjections } from '../projectionEngine';

describe('simulationKernel shared primitives', () => {
  it('clampFiniteNumber handles NaN, strings, and bounds', () => {
    expect(clampFiniteNumber('', 5, 0, 10)).toBe(0);
    expect(clampFiniteNumber(NaN, 5, 0, 10)).toBe(5);
    expect(clampFiniteNumber(25, 5, 0, 10)).toBe(10);
    expect(clampFiniteNumber(-3, 5, 0, 10)).toBe(0);
    expect(clampFiniteNumber(7.5, 5, 0, 10)).toBe(7.5);
  });

  it('computeInflationFactor compounds cleanly and guards negative offsets', () => {
    expect(computeInflationFactor(2.5, 0)).toBe(1);
    expect(computeInflationFactor(2.5, -5)).toBe(1);
    expect(computeInflationFactor(2.5, 10)).toBeCloseTo(Math.pow(1.025, 10), 6);
  });

  it('applyIsaSubscriptionWithCap enforces £20k annual cap and returns overflow', () => {
    const res = applyIsaSubscriptionWithCap(25000, 5000, 20000);
    expect(res.toIsa).toBe(15000);
    expect(res.overflow).toBe(10000);
    expect(res.newSubscribed).toBe(20000);
  });

  it('applyLisaSubscriptionWithCap enforces age < 50, £4k LISA cap, shared £20k ISA cap, and 25% bonus', () => {
    const eligible = applyLisaSubscriptionWithCap(5000, 35, 18000, 0, 20000, 4000);
    expect(eligible.toLisaPrincipal).toBe(2000); // limited by £2k remaining ISA headroom
    expect(eligible.bonus).toBe(500);
    expect(eligible.overflow).toBe(3000);
    expect(eligible.newIsaSubscribed).toBe(20000);
    expect(eligible.newLisaSubscribed).toBe(2000);

    const over50 = applyLisaSubscriptionWithCap(4000, 50, 0, 0, 20000, 4000);
    expect(over50.toLisaPrincipal).toBe(0);
    expect(over50.bonus).toBe(0);
    expect(over50.overflow).toBe(4000);
  });

  it('computePensionDrawTaxSplit draws crystallised first then uncrystallised with LSA-capped 25% PCLS', () => {
    const res = computePensionDrawTaxSplit(50000, 20000, 100000, 5000);
    expect(res.crystDrawn).toBe(20000);
    expect(res.uncrystDrawn).toBe(30000);
    // 25% of 30k = 7,500, capped by remaining LSA 5,000
    expect(res.taxFreeCash).toBe(5000);
    expect(res.taxableAmount).toBe(45000);
    expect(res.remainingCrystPot).toBe(0);
    expect(res.remainingUncrystPot).toBe(70000);
    expect(res.remainingLsaAfter).toBe(0);
  });

  it('evaluateGuytonKlingerStep triggers cuts/raises on net withdrawal rate and suspends cuts in late retirement', () => {
    const cut = evaluateGuytonKlingerStep({
      currentMultiplier: 1,
      initialNetWithdrawalRate: 0.04,
      plannedNetWithdrawalNow: 40000,
      plannedNetWithdrawalAtRet: 40000,
      currentPortfolioWealth: 700000, // 5.71% > 4.8% (+20%)
      priorYearReturn: 0.02,
      inflationRate: 0.025,
      age: 65,
      horizonEndAge: 95,
    });
    expect(cut.event).toBe('cut');
    expect(cut.nextMultiplier).toBeCloseTo(0.9, 5);

    const lateSuspended = evaluateGuytonKlingerStep({
      currentMultiplier: 1,
      initialNetWithdrawalRate: 0.04,
      plannedNetWithdrawalNow: 40000,
      plannedNetWithdrawalAtRet: 40000,
      currentPortfolioWealth: 700000,
      priorYearReturn: 0.02,
      inflationRate: 0.025,
      age: 82, // >= 80 late retirement suspension
      horizonEndAge: 95,
      suspendCutsInLateRetirement: true,
    });
    expect(lateSuspended.event).toBeUndefined();
    expect(lateSuspended.nextMultiplier).toBe(1);
    expect(lateSuspended.didCut).toBe(false);

    // Remaining years <= 12 suspension (age 78, horizon 90 -> 12 years remaining)
    const lateByHorizon = evaluateGuytonKlingerStep({
      currentMultiplier: 1,
      initialNetWithdrawalRate: 0.04,
      currentNetPortfolioWithdrawal: 40000,
      currentPortfolioWealth: 700000,
      priorYearReturn: 0.02,
      inflationRate: 0.025,
      age: 78,
      horizonEndAge: 90,
      suspendCutsInLateRetirement: true,
    });
    expect(lateByHorizon.didCut).toBe(false);
    expect(lateByHorizon.nextMultiplier).toBe(1);
  });

  it('evaluateGuytonKlingerStep enforces Inflation Rule, floor clamping, and Prosperity Raise suppression', () => {
    // Inflation Rule fires ONLY when priorYearReturn < 0 AND currentNetRate > initialNetWithdrawalRate
    const freezeTriggered = evaluateGuytonKlingerStep({
      currentMultiplier: 1,
      initialNetWithdrawalRate: 0.04,
      currentNetPortfolioWithdrawal: 44000,
      currentPortfolioWealth: 1000000, // 4.4% > 4.0%, below 4.8% cut trigger
      priorYearReturn: -0.05,
      inflationRate: 0.03,
      age: 65,
      horizonEndAge: 95,
      skipInflationOnNegativeReturn: true,
    });
    expect(freezeTriggered.didFreezeInflation).toBe(true);
    expect(freezeTriggered.didCut).toBe(false);
    expect(freezeTriggered.nextMultiplier).toBeCloseTo(1 / 1.03, 5);

    const freezeNotTriggered = evaluateGuytonKlingerStep({
      currentMultiplier: 1,
      initialNetWithdrawalRate: 0.04,
      currentNetPortfolioWithdrawal: 38000,
      currentPortfolioWealth: 1000000, // 3.8% <= 4.0%
      priorYearReturn: -0.05,
      inflationRate: 0.03,
      age: 65,
      horizonEndAge: 95,
      skipInflationOnNegativeReturn: true,
    });
    expect(freezeNotTriggered.didFreezeInflation).toBe(false);
    expect(freezeNotTriggered.nextMultiplier).toBe(1);

    // Explicit floor clamping prevents multiplier ratcheting below essential floor
    const floorClamped = evaluateGuytonKlingerStep({
      currentMultiplier: 0.7,
      initialNetWithdrawalRate: 0.04,
      currentNetPortfolioWithdrawal: 40000,
      currentPortfolioWealth: 500000, // 8% > 4.8% -> would cut to 0.63
      priorYearReturn: 0.02,
      inflationRate: 0.025,
      age: 65,
      horizonEndAge: 95,
      floorMultiplier: 0.65,
    });
    expect(floorClamped.didCut).toBe(true);
    expect(floorClamped.didHitFloor).toBe(true);
    expect(floorClamped.nextMultiplier).toBeCloseTo(0.65, 5);

    // Prosperity Raise suppressed when suppressProsperityRaise is true
    const raised = evaluateGuytonKlingerStep({
      currentMultiplier: 1,
      initialNetWithdrawalRate: 0.04,
      currentNetPortfolioWithdrawal: 10000,
      currentPortfolioWealth: 1000000, // 1.0% < 3.2% lower trigger
      priorYearReturn: 0.08,
      inflationRate: 0.025,
      age: 65,
      horizonEndAge: 95,
      suppressProsperityRaise: false,
    });
    expect(raised.didRaise).toBe(true);
    expect(raised.nextMultiplier).toBeCloseTo(1.1, 5);

    const suppressed = evaluateGuytonKlingerStep({
      currentMultiplier: 1,
      initialNetWithdrawalRate: 0.04,
      currentNetPortfolioWithdrawal: 10000,
      currentPortfolioWealth: 1000000,
      priorYearReturn: 0.08,
      inflationRate: 0.025,
      age: 65,
      horizonEndAge: 95,
      suppressProsperityRaise: true,
    });
    expect(suppressed.didRaise).toBe(false);
    expect(suppressed.nextMultiplier).toBe(1);
  });

  it('suppresses false Prosperity Raise in projectionEngine during a spend_clear_debt PCLS year', () => {
    const profile = {
      ...DEFAULT_PROFILE,
      currentAge: 65,
      targetRetirementAge: 65,
      lifeExpectancyAge: 72,
      expectedInflationRate: 0,
      postRetirementReturn: 4,
      includeStatePension: false,
      targetRetirementIncomeAnnual: 40000,
      essentialRetirementIncomeAnnual: 25000,
      takeTaxFreeLumpSum: true,
      taxFreeLumpSumTarget: 'spend_clear_debt' as const,
      taxFreeLumpSumAge: 66,
      dynamicSpendingRules: {
        enabled: true,
        capitalPreservationThresholdPercent: 20,
        capitalPreservationCutPercent: 10,
        prosperityThresholdPercent: 20,
        prosperityIncreasePercent: 10,
        skipInflationOnNegativeReturn: true,
        phaseAwareGuardrails: true,
        suspendCutsInLateRetirement: false,
      },
    };
    const pots = {
      ...DEFAULT_POTS,
      workplacePensionBalance: 1000000,
      sippBalance: 0,
      stocksAndSharesIsaBalance: 0,
      cashIsaBalance: 0,
      lisaBalance: 0,
      giaBalance: 0,
      cashSavingsBalance: 0,
    };
    const proj = generateProjections(profile, pots, undefined, 70);
    const age66Row = proj.find((r) => r.age === 66);
    expect(age66Row).toBeDefined();
    // At age 66, 25% PCLS (£250k) arrives as spend_clear_debt, dropping net portfolio draw to £0.
    // Prosperity Raise must be suppressed so targetRetirementIncome does NOT jump +10% to £44,000.
    expect(age66Row!.targetRetirementIncome).toBe(40000);
  });
});

describe('simulationWorkerClient async worker / fallback bridge', () => {
  it('runs Monte Carlo, Monte Carlo bundle, and Historic simulations asynchronously', async () => {
    const profile = { ...DEFAULT_PROFILE, currentAge: 55, targetRetirementAge: 60, lifeExpectancyAge: 75 };
    const pots = { ...DEFAULT_POTS, workplacePensionBalance: 350000 };
    const tax = calculateUKTax(profile, pots);

    const mc = await runMonteCarloAsync(profile, pots, tax, { numSimulations: 20, maxAge: 75 });
    expect(mc.agePercentiles.length).toBeGreaterThan(0);

    const bundle = await runMonteCarloBundleAsync(
      profile,
      pots,
      tax,
      { numSimulations: 20, maxAge: 75, marketScenario: 'standard' },
      { numSimulations: 20, maxAge: 75, marketScenario: 'early_crash' },
      0
    );
    expect(bundle.mcResult.medianEndPot).toBe(bundle.baseResult.medianEndPot);
    expect(bundle.stressedResult.agePercentiles.length).toBeGreaterThan(0);
    expect(bundle.crashResult.agePercentiles.length).toBeGreaterThan(0);

    const hist = await runHistoricAsync(profile, pots, tax, 75);
    expect(hist.totalRuns).toBeGreaterThan(0);
  });
});
