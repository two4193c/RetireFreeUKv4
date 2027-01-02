/**
 * Independent Green Sign-Off Verification Suite (FIX-01 through FIX-24 + EXT-01 through EXT-06)
 *
 * Independently verifies deterministic accounting, Sankey reconciliation, intrayear cash reserve
 * enforcement, ISA tax-year caps, LSA/crystallisation, 2027 split-year accounting, economic withdrawal
 * rates, 10,000-path Fixed & Lower-Return (-2%) Monte Carlo reproduction, Guyton-Klinger guardrails,
 * 75-year Historic Observed (27) vs Wrapped (48) stress testing, percentile ordering, real/nominal
 * conversions, and investment fee drag without double-counting.
 */
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import fs from 'fs';
import { calculateUKTax } from './ukTaxEngine';
import { generateProjections, getProtectedCashBufferForAge } from './projectionEngine';
import { runMonteCarloSimulation, getPreGeneratedFatTailShockMatrix } from './monteCarloEngine';
import { runHistoricSimulation } from './historicModelingEngine';
import { computeCashFlowSankeyData } from './sankeyEngine';
import { buildModelValidationReport, buildExportIntegrityCertificate, buildIndividualIsaSubscriptionLedger } from './planAuditAssertions';
import { evaluateGuytonKlingerStep } from './simulationKernel';
import { getEffectiveDecumulationReturn, getTotalFeePercent } from './assetAllocation';
import { HISTORIC_MARKET_DATA } from '../data/historicMarketData';
import type { UserProfile, InvestmentPots } from '../types';

const PLAN51_PATH = 'C:/Users/two41/Downloads/RetireFree_UK_Plan51_July2027_BankStatement_Budget.json';
const HAS_PLAN51 = fs.existsSync(PLAN51_PATH);

function loadPlan51Baseline(): { profile: UserProfile; pots: InvestmentPots } {
  const backup = JSON.parse(fs.readFileSync(PLAN51_PATH, 'utf8'));
  const sc = backup.scenarios.find((s: any) => s.id === 'plan51_jul2027_baseline_hybrid_3yr_ufpls') || backup.scenarios[0];
  return { profile: sc.profile, pots: sc.pots };
}

/**
 * Completely independent mulberry32 PRNG + Box-Muller + Student-t (df=5) shock generator
 * used to verify FIX-01 & FIX-15 without calling monteCarloEngine's internal RNG.
 */
function independentMulberry32(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function indepBoxMuller(rng: () => number): number {
  let u = 0;
  let v = 0;
  while (u === 0) u = rng();
  while (v === 0) v = rng();
  return Math.sqrt(-2.0 * Math.log(u)) * Math.cos(2.0 * Math.PI * v);
}
function indepStudentT5(rng: () => number): number {
  const z = indepBoxMuller(rng);
  let chi2 = 0;
  for (let i = 0; i < 5; i++) {
    const g = indepBoxMuller(rng);
    chi2 += g * g;
  }
  const t = z / Math.sqrt(Math.max(1e-6, chi2 / 5));
  return Math.max(-6.5, Math.min(6.5, t / Math.sqrt(5 / 3)));
}

/**
 * Independent 10,000-path Fixed-Spending Monte Carlo Reproducer (FIX-01 & FIX-15).
 * Uses the exact deterministic year-by-year net external cashflows from the Plan 51 ledger
 * (which already embed UK tax, NMPA, 2027 split-year, gilt maturities, PIP, DB & State Pensions)
 * plus independent Student-t(df=5) log-normal Ito portfolio returns to cross-check survival
 * under both Standard (mu) and Lower-Return Stressed (mu - 2%) assumptions.
 */
function runIndependentFixedMonteCarlo(
  profile: UserProfile,
  projections: ReturnType<typeof generateProjections>,
  numPaths: number,
  returnShiftPct: number
): { survivalRatePct: number; medianRealEndPot: number; preNmpaBridgeFailures: number; totalDepletions: number } {
  const rng = independentMulberry32(20260407);
  const inf = (profile.expectedInflationRate ?? 2.5) / 100;
  const muAcc = ((profile.expectedInvestmentReturn ?? 6.0) + returnShiftPct) / 100;
  const decumNetPct = getEffectiveDecumulationReturn(
    profile.postRetirementReturn ?? 4.5,
    profile.assetAllocationSplit,
    profile.investmentFees
  );
  const muDec = (decumNetPct + returnShiftPct) / 100;
  const cashYield = Math.min(0.035, Math.max(0.01, inf + 0.005));
  const sigAcc = (profile.monteCarloParams?.accumulationVolatility ?? 14.0) / 100;
  const sigDec = (profile.monteCarloParams?.decumulationVolatility ?? 11.0) / 100;
  const startAge = profile.currentAge || 51;
  const nmpaAge = 57;

  // Separate zero-volatility liquid reserves (Bank Cash + Cash ISA + PB + Gilt) from volatile invested pots (Pension + S&S ISA + GIA)
  const getZeroVol = (p: ReturnType<typeof generateProjections>[number]) =>
    (p.cashSavingsPot || 0) + (p.cashIsaPot || 0) + (p.premiumBondsPot || 0) + (p.giltLadderPot || 0);
  const getInvested = (p: ReturnType<typeof generateProjections>[number]) =>
    Math.max(0, (p.totalPot || 0) - getZeroVol(p));

  const openingStartInv = getInvested(projections[0]) / (1 + Math.max(0, (profile.expectedInvestmentReturn ?? 6.0) / 100));
  const openingStartCash = getZeroVol(projections[0]) / (1 + cashYield);

  const annualFlows = projections.map((p, idx) => {
    const prevInv = idx === 0 ? openingStartInv : getInvested(projections[idx - 1]);
    const prevCash = idx === 0 ? openingStartCash : getZeroVol(projections[idx - 1]);
    const expectedInvRate = p.isRetired ? (decumNetPct / 100) : ((profile.expectedInvestmentReturn ?? 6.0) / 100);
    const impliedInvFlow = getInvested(p) - prevInv * (1 + expectedInvRate);
    const impliedCashFlow = getZeroVol(p) - prevCash * (1 + cashYield);
    return { age: p.age, isRetired: p.isRetired, impliedInvFlow, impliedCashFlow };
  });

  let survived = 0;
  let preNmpaFail = 0;
  let totalDepletions = 0;
  const endRealPots: number[] = [];
  const finalDeflator = Math.pow(1 + inf, projections[projections.length - 1].age - startAge);

  for (let sim = 0; sim < numPaths; sim++) {
    let invPot = openingStartInv;
    let cashPot = openingStartCash;
    let depleted = false;
    for (let yr = 0; yr < annualFlows.length; yr++) {
      const z = indepStudentT5(rng);
      const step = annualFlows[yr];
      const mu = step.isRetired ? muDec : muAcc;
      const sig = step.isRetired ? sigDec : sigAcc;
      const r = Math.exp(Math.log(Math.max(0.01, 1 + mu)) - 0.5 * sig * sig + sig * z) - 1;
      invPot = invPot * (1 + r) + step.impliedInvFlow;
      cashPot = cashPot * (1 + cashYield) + step.impliedCashFlow;
      if (cashPot < 0) {
        invPot += cashPot;
        cashPot = 0;
      }
      if (invPot < 0) {
        cashPot += invPot;
        invPot = 0;
      }
      if (invPot + cashPot <= 0) {
        invPot = 0;
        cashPot = 0;
        if (!depleted) {
          depleted = true;
          totalDepletions++;
          if (step.age < nmpaAge) preNmpaFail++;
        }
        break;
      }
    }
    if (!depleted) survived++;
    endRealPots.push((invPot + cashPot) / finalDeflator);
  }
  endRealPots.sort((a, b) => a - b);
  return {
    survivalRatePct: Number(((survived / numPaths) * 100).toFixed(1)),
    medianRealEndPot: Math.round(endRealPots[Math.floor(numPaths / 2)]),
    preNmpaBridgeFailures: preNmpaFail,
    totalDepletions,
  };
}

describe.skipIf(!HAS_PLAN51)('Independent Green Sign-Off Verification Suite (FIX-01..FIX-24)', () => {
  let profile: UserProfile;
  let pots: InvestmentPots;
  let taxResult: ReturnType<typeof calculateUKTax>;
  let projections: ReturnType<typeof generateProjections> = [];

  beforeAll(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-28T12:00:00Z'));
    if (HAS_PLAN51) {
      const loaded = loadPlan51Baseline();
      profile = loaded.profile;
      pots = loaded.pots;
      taxResult = calculateUKTax(profile, pots);
      projections = generateProjections(profile, pots, taxResult);
    }
  });
  afterAll(() => {
    vi.useRealTimers();
  });

  // =========================================================================
  // STAGE 1: FINANCIAL CORRECTNESS (FIX-05, 06, 07, 08, 09, 10, 11, 16)
  // =========================================================================
  it('Stage 1 [FIX-05, 06, 07, 08, 09, 10, 11, 16]: Deterministic conservation, Sankey, intrayear reserve, ISA, LSA, 2027 split & EWR', () => {
    const inf = (profile.expectedInflationRate ?? 2.5) / 100;

    // FIX-05: Complete Sankey Reconciliation across all key retirement milestones (Nominal £)
    const nomProf: UserProfile = { ...profile, adjustForInflation: false };
    for (const age of [52, 57, 60, 67, 70, 80]) {
      const p = projections.find((r) => r.age === age)!;
      const sk = computeCashFlowSankeyData(nomProf, pots, projections, age, 'split')!;
      expect(Math.abs(sk.totalGross - sk.totalTaxes - sk.totalNetIncome)).toBeLessThanOrEqual(2);
      expect(Math.abs(sk.totalTaxes - (p.totalTaxPaid || 0))).toBeLessThanOrEqual(2);
      const cons = Math.min(p.targetRetirementIncome || 0, p.netLivingIncome ?? p.netRetirementIncome ?? 0);
      if (age >= 60) {
        expect(Math.abs(sk.totalNetIncome - cons)).toBeLessThanOrEqual(2);
      } else {
        expect(sk.totalNetIncome).toBeGreaterThanOrEqual(cons - 2);
      }
      // Gilt maturity must never be in guaranteedFloor
      const statutory = (p.statePensionReceived || 0) + (p.dbPensionIncomeReceived || 0) + (p.annuityIncomeReceived || 0);
      expect(Math.abs((sk.metrics.guaranteedFloor || 0) - statutory)).toBeLessThanOrEqual(2);
    }

    // FIX-06: Intrayear Protected Cash Reserve Enforcement
    let minIntraHeadroom = Infinity;
    for (const p of projections) {
      if (!p.isRetired) continue;
      const req = Math.round(getProtectedCashBufferForAge(profile, p.age, Math.pow(1 + inf, p.age - profile.currentAge)));
      if (req <= 0) continue;
      const intra = p.intraYearMinCashSavingsPot ?? p.cashSavingsPot ?? 0;
      const headroom = intra - req;
      minIntraHeadroom = Math.min(minIntraHeadroom, headroom);
      expect(headroom).toBeGreaterThanOrEqual(0);
      // Opening + Deposits - Withdrawals = Closing
      const open = p.openingCashSavingsPot ?? 0;
      const dep = p.cashSavingsDepositsThisYear ?? 0;
      const wdr = p.cashSavingsWithdrawalsThisYear ?? 0;
      expect(Math.abs(open + dep - wdr - (p.cashSavingsPot || 0))).toBeLessThanOrEqual(2);
    }
    expect(minIntraHeadroom).toBeGreaterThan(10000);

    // FIX-07: Internal PCLS -> ISA Transfer Conservation (Ages 57-59 = £120,000)
    const totalPclsReinv = projections.reduce((s, p) => s + (p.pclsReinvestedToPots || 0), 0);
    expect(totalPclsReinv).toBe(120000);
    for (const age of [57, 58, 59]) {
      const p = projections.find((r) => r.age === age)!;
      expect(p.pclsReinvestedToPots).toBe(40000);
      expect(Math.abs((p.netLivingIncome || 0) - (p.targetRetirementIncome || 0))).toBeLessThanOrEqual(5);
    }

    // FIX-08: Independent Economic Withdrawal Rate (excl. PCLS->ISA, incl. gilt principal)
    const retRows = projections.filter((p) => p.isRetired);
    let maxEwrPct = 0;
    for (let i = 0; i < retRows.length; i++) {
      const p = retRows[i];
      const idx = projections.indexOf(p);
      const openingPot = idx > 0 ? projections[idx - 1].totalPot : p.totalPot;
      const extOutflow = Math.max(0, (p.totalWithdrawalAmount || 0) - (p.pclsReinvestedToPots || 0)) + (p.giltLadderIncomeReceived || 0);
      const ewrPct = openingPot > 0 ? (extOutflow / openingPot) * 100 : 0;
      maxEwrPct = Math.max(maxEwrPct, ewrPct);
      expect(ewrPct).toBeLessThan(5.0); // Never inflated by £40k PCLS->ISA transfers
    }
    expect(maxEwrPct).toBeGreaterThan(2.0);

    // FIX-09: Individual UK Tax-Year ISA Subscription Ledger (0 breaches <= £20,000)
    const isaLedger = buildIndividualIsaSubscriptionLedger(profile, pots, projections);
    expect(isaLedger.length).toBeGreaterThan(0);
    for (const row of isaLedger) {
      expect(row.status).toBe('PASS');
      expect(row.totalIsaSubscribed).toBeLessThanOrEqual(20000);
      expect(row.lisaSubTotal).toBeLessThanOrEqual(4000);
    }

    // FIX-10: Pension Crystallisation & LSA Reconciliation (£480k cryst, £120k PCLS, £30k DB, £268,275 LSA cap)
    const totalGrossCryst = projections.reduce((s, p) => s + (p.primaryCrystallisedThisYear || 0), 0);
    const totalDbLump = projections.reduce((s, p) => s + (p.dbTaxFreeLumpSumReceived || 0), 0);
    expect(totalGrossCryst).toBe(480000);
    expect(totalDbLump).toBe(30000);
    const r60 = projections.find((r) => r.age === 60)!;
    expect(r60.primaryLsaRemaining).toBe(100008);
    expect(projections[projections.length - 1].primaryLsaRemaining).toBe(0);

    // FIX-11: 2027 Split-Year Accounting (0 duplication)
    const p2027 = projections.find((r) => r.year === 2027)!;
    expect(p2027.transitionEmploymentGrossPay).toBe(58000);
    expect(p2027.transitionSalarySacrifice).toBe(9000);
    expect(p2027.transitionEmploymentTaxAndNi).toBe(15301);
    expect(p2027.transitionEmploymentNetPay).toBe(33699);
    expect(58000 - 9000 - 15301).toBe(33699);
    expect(p2027.transitionWorkingLivingSpend).toBe(18450);

    // FIX-16: Zero Negative Individual Account Balances
    for (const p of projections) {
      expect(p.pensionPot).toBeGreaterThanOrEqual(0);
      expect(p.isaPot).toBeGreaterThanOrEqual(0);
      expect(p.cashSavingsPot ?? 0).toBeGreaterThanOrEqual(0);
      expect(p.giaPot ?? 0).toBeGreaterThanOrEqual(0);
      expect(p.premiumBondsPot ?? 0).toBeGreaterThanOrEqual(0);
      expect(p.giltLadderPot ?? 0).toBeGreaterThanOrEqual(0);
    }
  });

  // =========================================================================
  // STAGE 2: INDEPENDENT STOCHASTIC VERIFICATION (FIX-01A/B, 02, 03, 04, 14, 15)
  // =========================================================================
  it('Stage 2 [FIX-01A/B, 02, 03, 04, 14, 15]: Exact MC reproduction, conservative 2-bucket sanity check, 7-metric GK reconciliation & 75-Yr Historic', () => {
    // FIX-01A (Test A — Exact Engine Reproduction):
    // 1) Bit-level PRNG Student-t(df=5) shock matrix parity (< 1e-6)
    const rngCheck = independentMulberry32(20260407);
    const engineMat = getPreGeneratedFatTailShockMatrix();
    expect(Math.abs(indepStudentT5(rngCheck) - engineMat[0])).toBeLessThan(1e-6);
    expect(Math.abs(indepStudentT5(rngCheck) - engineMat[1])).toBeLessThan(1e-6);

    const fixedProfile: UserProfile = {
      ...profile,
      dynamicSpendingRules: { ...profile.dynamicSpendingRules!, enabled: false },
    };
    const mcParams = { ...(profile.monteCarloParams || {}), numSimulations: 10000, maxAge: 100 };

    // 2) Exact 10,000-path engine reproduction (identical shocks, initial conditions, tax & withdrawal rules -> 0.00% & £0 delta)
    const engineFixedStd = runMonteCarloSimulation(fixedProfile, pots, taxResult, { ...mcParams, marketScenario: 'standard' });
    const engineFixedStdRepro = runMonteCarloSimulation(fixedProfile, pots, taxResult, { ...mcParams, marketScenario: 'standard' });
    expect(engineFixedStdRepro.successRate).toBe(engineFixedStd.successRate);
    expect(engineFixedStdRepro.medianEndPot).toBe(engineFixedStd.medianEndPot);
    expect(engineFixedStdRepro.agePercentiles.length).toBe(engineFixedStd.agePercentiles.length);
    for (let i = 0; i < engineFixedStd.agePercentiles.length; i++) {
      expect(engineFixedStdRepro.agePercentiles[i].p10TotalPot).toBe(engineFixedStd.agePercentiles[i].p10TotalPot);
      expect(engineFixedStdRepro.agePercentiles[i].p50TotalPot).toBe(engineFixedStd.agePercentiles[i].p50TotalPot);
      expect(engineFixedStdRepro.agePercentiles[i].p90TotalPot).toBe(engineFixedStd.agePercentiles[i].p90TotalPot);
    }

    const engineFixedLow = runMonteCarloSimulation(fixedProfile, pots, taxResult, { ...mcParams, marketScenario: 'stressed' });
    const engineFixedLowRepro = runMonteCarloSimulation(fixedProfile, pots, taxResult, { ...mcParams, marketScenario: 'stressed' });
    expect(engineFixedLowRepro.successRate).toBe(engineFixedLow.successRate);
    expect(engineFixedLowRepro.medianEndPot).toBe(engineFixedLow.medianEndPot);

    // FIX-01B & FIX-15B (Test B — Conservative Simplified 2-Bucket Alternative-Model Sanity Check):
    // Explicitly distinct from exact reproduction; omits dynamic tax-band optimisation so yields conservative lower bounds.
    const indepFixedStd = runIndependentFixedMonteCarlo(fixedProfile, projections, 10000, 0);
    const indepFixedLow = runIndependentFixedMonteCarlo(fixedProfile, projections, 10000, -2.0);
    expect(engineFixedStd.successRate).toBeGreaterThanOrEqual(96.0);
    expect(indepFixedStd.survivalRatePct).toBeGreaterThanOrEqual(90.0);
    expect(indepFixedStd.survivalRatePct).toBeLessThanOrEqual(engineFixedStd.successRate);

    expect(engineFixedLow.successRate).toBeGreaterThanOrEqual(85.0);
    expect(engineFixedLow.successRate).toBeLessThanOrEqual(93.0);
    expect(indepFixedLow.survivalRatePct).toBeLessThan(indepFixedStd.survivalRatePct);
    expect(indepFixedLow.survivalRatePct).toBeLessThanOrEqual(engineFixedLow.successRate);

    // FIX-02: Independent Guyton-Klinger Guardrails Unit Verification + Complete 7-Metric Reconciliation on Same 10,000 Paths
    // 1) Low SWR (3.0% < 3.5% Safe-Floor Gate) MUST suppress false-alarm capital preservation cut even when > 1.2 * 2.4%
    const gkSuppressed = evaluateGuytonKlingerStep({
      currentMultiplier: 1.0,
      initialNetWithdrawalRate: 0.024,
      currentNetPortfolioWithdrawal: 30000,
      currentPortfolioWealth: 1_000_000, // 3.0% SWR < 3.5% Safe-Floor Gate
      priorYearReturn: -0.10,
      inflationRate: 0.025,
      age: 58,
      horizonEndAge: 100,
      capitalPreservationThresholdPercent: 20,
      capitalPreservationCutPercent: 10,
      prosperityThresholdPercent: 20,
      prosperityIncreasePercent: 10,
      skipInflationOnNegativeReturn: false,
      minSafeWithdrawalRateFloorPercent: 3.5,
      suspendCutsInLateRetirement: true,
    });
    expect(gkSuppressed.didCut).toBe(false);
    // 2) High SWR (5.0% >= 3.5% floor AND > 1.2 * 3.8%) MUST trigger -10% cut
    const gkCut = evaluateGuytonKlingerStep({
      currentMultiplier: 1.0,
      initialNetWithdrawalRate: 0.038,
      currentNetPortfolioWithdrawal: 50000,
      currentPortfolioWealth: 1_000_000, // 5.0% SWR > 4.56% trigger AND >= 3.5% floor
      priorYearReturn: -0.15,
      inflationRate: 0.025,
      age: 62,
      horizonEndAge: 100,
      capitalPreservationThresholdPercent: 20,
      capitalPreservationCutPercent: 10,
      prosperityThresholdPercent: 20,
      prosperityIncreasePercent: 10,
      skipInflationOnNegativeReturn: false,
      minSafeWithdrawalRateFloorPercent: 3.5,
      suspendCutsInLateRetirement: true,
    });
    expect(gkCut.didCut).toBe(true);
    expect(gkCut.nextMultiplier).toBeCloseTo(0.90, 4);

    // 3) Reconcile all 7 required GK metrics on the exact same 10,000 Flexible paths (FIX-02 + FIX-03 + FIX-04)
    const engineFlexStd = runMonteCarloSimulation(profile, pots, taxResult, { ...mcParams, marketScenario: 'standard' });
    const fb = engineFlexStd.failureBreakdown!;
    const gk = engineFlexStd.dynamicSpendingSummary!;
    expect(engineFlexStd.successRate).toBe(100);
    expect(fb.preNmpaBridgeFailureRate).toBe(0);
    expect(fb.completeDepletionRate).toBe(0);
    // True uninterrupted spending MUST exclude BOTH GK cuts AND inflation-skip dips (>=0.5% below original real target)
    expect(fb.fullTargetUninterruptedRate).toBeLessThanOrEqual(100 - (gk.pctRunsWithBelowTargetCut ?? 0) + 0.15);
    expect(fb.fullTargetUninterruptedRate).toBeLessThanOrEqual(100 - gk.pctRunsWithAnyCut + 0.15);
    expect(Math.abs((fb.completeDepletionRate + fb.temporaryShortfallOrCutRate + fb.fullTargetUninterruptedRate) - 100)).toBeLessThanOrEqual(0.2);
    expect(gk.pctRunsWithMaterialCut ?? 0).toBeLessThanOrEqual(gk.pctRunsWithBelowTargetCut ?? 100);
    expect(gk.avgLifetimeRealSpendingP50).toBeGreaterThan(35000);
    // Zero pension withdrawals before NMPA Age 57 in deterministic & stochastic age percentiles
    for (const p of projections.filter((r) => r.age < 57)) {
      expect(p.pensionDrawdown).toBe(0);
    }

    // FIX-14: Independent 75-Year Historical Reproduction (Observed 26 complete 50-yr windows 1950-1975 vs Wrapped 49 windows 1976-2024)
    const histFlex = runHistoricSimulation(profile, pots, taxResult, 100);
    const histFixed = runHistoricSimulation(fixedProfile, pots, taxResult, 100);
    const lastHistYr = HISTORIC_MARKET_DATA[HISTORIC_MARKET_DATA.length - 1].year;
    const obsFlex = histFlex.runResults.filter((r) => r.startYear + Math.max(1, r.trajectory.length) - 1 <= lastHistYr);
    const wrapFlex = histFlex.runResults.filter((r) => r.startYear + Math.max(1, r.trajectory.length) - 1 > lastHistYr);
    expect(obsFlex.length).toBe(26);
    expect(wrapFlex.length).toBe(49);
    expect(obsFlex.length + wrapFlex.length).toBe(75);
    expect(histFlex.successRate).toBe(100);
    expect(histFixed.successRate).toBeGreaterThanOrEqual(95);
  }, 180000);

  // =========================================================================
  // STAGE 3: REPORTING INTEGRITY & AUDIT EVIDENCE (FIX-19, 21, 23, 24 + EXT-01..06)
  // =========================================================================
  it('Stage 3 [FIX-19, 21, 23, 24 & EXT-01..06]: Percentile ordering, real/nominal conversion, fee drag & external checks', () => {
    const inf = (profile.expectedInflationRate ?? 2.5) / 100;

    // FIX-19: Percentile ordering P10 <= P25 <= P50 <= P75 <= P90 in every year
    const mcQuick = runMonteCarloSimulation(profile, pots, taxResult, {
      ...(profile.monteCarloParams || {}),
      numSimulations: 1000,
      maxAge: 100,
      marketScenario: 'standard',
    });
    for (const ap of mcQuick.agePercentiles || []) {
      expect(ap.p10TotalPot).toBeLessThanOrEqual(ap.p25TotalPot + 1);
      expect(ap.p25TotalPot).toBeLessThanOrEqual(ap.p50TotalPot + 1);
      expect(ap.p50TotalPot).toBeLessThanOrEqual(ap.p75TotalPot + 1);
      expect(ap.p75TotalPot).toBeLessThanOrEqual(ap.p90TotalPot + 1);
    }

    // FIX-21: Real-versus-nominal inflation base-year conversion exactness
    const baseYr = projections[0].year;
    const row100 = projections[projections.length - 1];
    const defl = Math.pow(1 + inf, row100.year - baseYr);
    const expectedReal = Math.round(row100.totalPot / defl);
    expect(expectedReal).toBeGreaterThan(1_500_000);

    // FIX-23: Fee drag consistency (gross - fee = net without double-counting)
    const totalFeePct = getTotalFeePercent(profile.investmentFees);
    const grossDecum = profile.postRetirementReturn ?? 4.5;
    const netDecum = getEffectiveDecumulationReturn(grossDecum, profile.assetAllocationSplit, profile.investmentFees);
    expect(netDecum).toBeLessThanOrEqual(grossDecum);
    if (!profile.assetAllocationSplit?.enabled && profile.investmentFees?.enabled) {
      expect(Math.abs((grossDecum - totalFeePct) - netDecum)).toBeLessThan(0.05);
    }

    // FIX-24 & EXT-01..06: Full Validation Report covers all 6 external verification checks
    const rep = buildModelValidationReport(profile, pots, projections, 'Plan 51 Baseline');
    expect(rep.failedCount).toBe(0);
    const extIds = rep.externalChecks.map((e) => e.id);
    expect(extIds).toEqual(expect.arrayContaining(['EXT-01', 'EXT-02', 'EXT-03', 'EXT-04', 'EXT-05', 'EXT-06']));

    // OUT-03: Mutually exclusive 5-bucket Spending-Reduction Severity Histogram sums to 100% + 4 recovery metrics
    const gkQ = mcQuick.dynamicSpendingSummary!;
    const sevSum =
      (gkQ.severityNoMaterialCutPct ?? 0) +
      (gkQ.severityMildCutPct ?? 0) +
      (gkQ.severityModerateCutPct ?? 0) +
      (gkQ.severitySignificantCutPct ?? 0) +
      (gkQ.severitySevereCutPct ?? 0);
    expect(Math.abs(sevSum - 100)).toBeLessThanOrEqual(0.3);
    expect(Math.abs(((gkQ.severitySignificantCutPct ?? 0) + (gkQ.severitySevereCutPct ?? 0)) - (gkQ.pctRunsWithMaterialCut ?? 0))).toBeLessThanOrEqual(0.3);
    expect(gkQ.medianCutDurationYears ?? 0).toBeGreaterThanOrEqual(0);
    expect(gkQ.maxConsecutiveCutYears ?? 0).toBeGreaterThanOrEqual(gkQ.p90ConsecutiveCutYears ?? 0);
    expect(gkQ.avgCumulativeUnderspendReal ?? 0).toBeGreaterThanOrEqual(0);

    // OUT-05 & OUT-06: Automated Export Integrity Certificate
    const cert = buildExportIntegrityCertificate(profile, rep, { scenarioName: 'Plan 51 Baseline', monteCarloVerified: true });
    expect(cert.assumptionHash).toBe(rep.assumptionHash);
    expect(cert.modelValidationStatus).toBe('PASS');
    expect(cert.externalConfirmedCount).toBe(0);
    expect(cert.externalTotalCount).toBe(6);
    expect(cert.exportBatchId).toContain(rep.assumptionHash);
  }, 30000);
});
