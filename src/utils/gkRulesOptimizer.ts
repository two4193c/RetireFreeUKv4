import { DynamicSpendingRules, InvestmentPots, TaxCalculationResult, UserProfile } from '../types';
import { runMonteCarloSimulation, DynamicSpendingSummary } from './monteCarloEngine';
import { getProjectionEndAge } from './projectionEngine';

export interface GkOptimizerCandidate {
  id: string;
  label: string;
  description: string;
  rules: DynamicSpendingRules;
}

export interface GkCandidateEvaluation {
  candidate: GkOptimizerCandidate;
  standardSuccessRate: number;
  earlyCrashSuccessRate: number;
  summary: DynamicSpendingSummary;
  compositeScore: number;
  runsUsed: number;
}

export interface GkOptimizationResult {
  bestBalanced: GkCandidateEvaluation;
  maxRealSpend: GkCandidateEvaluation;
  smoothestIncome: GkCandidateEvaluation;
  allEvaluated: GkCandidateEvaluation[];
  screeningRuns: number;
  verificationRuns: number;
}

export interface GkOptimizerOptions {
  screeningRuns?: number;
  verificationRuns?: number;
  minTargetSuccessRate?: number;
}

export function buildGkCandidateGrid(baseRules?: DynamicSpendingRules): GkOptimizerCandidate[] {
  const targetSwr = baseRules?.targetStartingWithdrawalRate;
  const make = (
    id: string,
    label: string,
    description: string,
    presThresh: number,
    presCut: number,
    prospThresh: number,
    prospInc: number,
    skipCpi: boolean,
    phaseAware: boolean,
    suspendLate: boolean
  ): GkOptimizerCandidate => ({
    id,
    label,
    description,
    rules: {
      enabled: true,
      capitalPreservationThresholdPercent: presThresh,
      capitalPreservationCutPercent: presCut,
      prosperityThresholdPercent: prospThresh,
      prosperityIncreasePercent: prospInc,
      skipInflationOnNegativeReturn: skipCpi,
      phaseAwareGuardrails: phaseAware,
      suspendCutsInLateRetirement: suspendLate,
      ...(targetSwr !== undefined ? { targetStartingWithdrawalRate: targetSwr } : {}),
    },
  });

  return [
    make('classic_20_10_skip', 'Classic GK (±20%, 10% step, Skip CPI)', 'Standard Guyton-Klinger guardrails with phase-aware re-anchoring & late-life cut suspension.', 20, 10, 20, 10, true, true, true),
    make('classic_20_10_noskip', 'Smooth GK (±20%, 10% step, Keep CPI)', 'Keeps inflation indexing even in negative years; only trims when upper guardrail breaks.', 20, 10, 20, 10, false, true, true),
    make('gentle_20_5_skip', 'Gentle Step (±20%, 5% step, Skip CPI)', 'Smaller 5% cuts/raises for smoother year-to-year income transitions.', 20, 5, 20, 5, true, true, true),
    make('gentle_20_5_noskip', 'Ultra-Smooth (±20%, 5% step, Keep CPI)', 'Minimal income shocks: 5% adjustments and full CPI indexing.', 20, 5, 20, 5, false, true, true),
    make('wide_25_10_skip', 'Wide Corridor (±25%, 10% step, Skip CPI)', 'Wider ±25% tolerance band triggers far fewer cuts while retaining inflation-skip protection.', 25, 10, 25, 10, true, true, true),
    make('wide_25_10_noskip', 'Wide & Steady (±25%, 10% step, Keep CPI)', 'Very rare guardrail triggers; preserves lifestyle stability across normal volatility.', 25, 10, 25, 10, false, true, true),
    make('tight_15_10_skip', 'Tight Defensive (±15%, 10% step, Skip CPI)', 'Early ±15% intervention defends capital aggressively in severe early crashes.', 15, 10, 15, 10, true, true, true),
    make('tight_15_5_skip', 'Tight Gentle (±15%, 5% step, Skip CPI)', 'Early ±15% nudges with small 5% adjustments to prevent large late cuts.', 15, 5, 15, 5, true, true, true),
    make('asym_prosperity_skip', 'Prosperity Tilt (+25% / -15%, 10%, Skip CPI)', 'Resists cuts (+25% upper band) while capturing raises early (-15% lower band).', 25, 10, 15, 10, true, true, true),
    make('asym_prosperity_noskip', 'Prosperity Tilt (+25% / -15%, 10%, Keep CPI)', 'Resists cuts (+25% upper band), captures raises early (-15%), and keeps full CPI.', 25, 10, 15, 10, false, true, true),
    make('asym_defensive_skip', 'Crash Shield (+15% / -25%, 10%, Skip CPI)', 'Fast cut response (+15% upper) with conservative raises (-25% lower) to maximise survival.', 15, 10, 25, 10, true, true, true),
    make('bold_20_15_skip', 'High-Flex (±20%, 15% step, Skip CPI)', 'Larger 15% step size quickly adapts spending in both crashes and bull markets.', 20, 15, 20, 15, true, true, true),
    make('classic_nophase_skip', 'Fixed-Anchor GK (±20%, 10%, No Phase Re-anchor)', 'Anchors initial withdrawal rate at retirement start without resetting across spending phases.', 20, 10, 20, 10, true, false, true),
    make('classic_nosuspend_skip', 'Full-Horizon GK (±20%, 10%, Cuts Active 80+)', 'Keeps capital preservation cuts active even in late retirement (Age 80+).', 20, 10, 20, 10, true, true, false),
    make('classic_fixed_full', 'Strict Classic GK (±20%, 10%, Fixed Anchor + Full Horizon)', 'Classic Guyton-Klinger: anchors SWR at retirement start and keeps cuts active across the full horizon — strongest for plans with large capital events or step-ups.', 20, 10, 20, 10, true, false, false),
    make('gentle_fixed_full', 'Smooth Fixed-Anchor GK (±20%, 5%, Fixed Anchor + Full Horizon)', 'Fixed-anchor full-horizon protection with gentler 5% spending adjustments.', 20, 5, 20, 5, true, false, false),
  ];
}

function scoreEvaluation(
  stdSuccess: number,
  crashSuccess: number,
  summary: DynamicSpendingSummary,
  minTargetSuccessRate: number
): number {
  const baseSpend = Math.max(1, summary.avgBaselineRealSpending || 1);
  // 1. Survival score (heavy penalty below target survival rate)
  const survivalPenalty = stdSuccess < minTargetSuccessRate ? (minTargetSuccessRate - stdSuccess) * 4.5 : 0;
  const survivalScore = stdSuccess * 0.6 + crashSuccess * 0.4 - survivalPenalty;

  // 2. Real spending delivery (P50 median + P25 downside floor relative to baseline)
  const p50Ratio = (summary.avgLifetimeRealSpendingP50 / baseSpend) * 100;
  const p25Ratio = (summary.avgLifetimeRealSpendingP25 / baseSpend) * 100;
  const spendScore = p50Ratio * 0.55 + p25Ratio * 0.45;

  // 3. Smoothness (penalise frequent cuts and essential-floor hits)
  const smoothnessPenalty =
    summary.pctRunsWithAnyCut * 0.22 +
    summary.avgCutsPerRun * 6.5 +
    summary.pctRunsWithFloorHit * 0.5;

  return Number((survivalScore * 0.9 + spendScore * 0.65 - smoothnessPenalty).toFixed(2));
}

function evaluateCandidate(
  profile: UserProfile,
  pots: InvestmentPots,
  taxResult: TaxCalculationResult,
  candidate: GkOptimizerCandidate,
  numRuns: number,
  minTargetSuccessRate: number,
  includeEarlyCrash: boolean
): GkCandidateEvaluation {
  const maxAge = getProjectionEndAge(profile);
  const testProfile: UserProfile = {
    ...profile,
    dynamicSpendingRules: candidate.rules,
  };
  const baseMcParams = {
    accumulationVolatility: profile.monteCarloParams?.accumulationVolatility ?? 12.0,
    decumulationVolatility: profile.monteCarloParams?.decumulationVolatility ?? 8.0,
    maxAge,
    stressedReturnDropPercent: profile.monteCarloParams?.stressedReturnDropPercent ?? 2.0,
    crashStartAge: profile.monteCarloParams?.crashStartAge ?? profile.targetRetirementAge,
    crashDurationYears: profile.monteCarloParams?.crashDurationYears ?? 2,
    crashYearDropsPercent: profile.monteCarloParams?.crashYearDropsPercent ?? [30, 15],
    useCashBuffer: profile.monteCarloParams?.useCashBuffer ?? false,
    cashBufferYears: profile.monteCarloParams?.cashBufferYears ?? 2,
    numSimulations: numRuns,
    iterationSeed: 0,
  };

  const stdRes = runMonteCarloSimulation(testProfile, pots, taxResult, {
    ...baseMcParams,
    marketScenario: 'standard',
  });
  const crashRes = includeEarlyCrash
    ? runMonteCarloSimulation(testProfile, pots, taxResult, {
        ...baseMcParams,
        marketScenario: 'early_crash',
      })
    : null;

  const summary: DynamicSpendingSummary = stdRes.dynamicSpendingSummary || {
    avgLifetimeRealSpendingP25: 0,
    avgLifetimeRealSpendingP50: 0,
    avgLifetimeRealSpendingP75: 0,
    avgBaselineRealSpending: profile.targetRetirementIncomeAnnual || 30000,
    pctRunsWithAnyCut: 0,
    pctRunsWithAnyRaise: 0,
    pctRunsWithFloorHit: 0,
    avgCutsPerRun: 0,
    avgRaisesPerRun: 0,
    peakCutAge: profile.targetRetirementAge || 60,
    peakCutRate: 0,
    peakRaiseAge: profile.targetRetirementAge || 60,
    peakRaiseRate: 0,
  };

  const stdRate = stdRes.successRate ?? stdRes.successRateTargetAge ?? 0;
  const crashRate = crashRes ? (crashRes.successRate ?? crashRes.successRateTargetAge ?? 0) : stdRate;
  const compositeScore = scoreEvaluation(stdRate, crashRate, summary, minTargetSuccessRate);

  return {
    candidate,
    standardSuccessRate: Number(stdRate.toFixed(1)),
    earlyCrashSuccessRate: Number(crashRate.toFixed(1)),
    summary,
    compositeScore,
    runsUsed: numRuns,
  };
}

/**
 * Two-stage Guyton-Klinger (GK) Rules Optimiser:
 *  - Stage 1: Screens 14 curated GK rule profiles using Common Random Numbers (`screeningRuns`, default 1,000).
 *  - Stage 2: Re-verifies the Top 3 distinct winners (Best Balanced, Max Real Spend, Smoothest Income)
 *             at high precision (`verificationRuns`, default 5,000) across both Standard and Early Crash markets.
 */
export function optimizeGuytonKlingerRules(
  profile: UserProfile,
  pots: InvestmentPots,
  taxResult: TaxCalculationResult,
  options?: GkOptimizerOptions
): GkOptimizationResult {
  const screeningRuns = Math.max(50, Math.min(10000, options?.screeningRuns ?? 1000));
  const verificationRuns = Math.max(screeningRuns, Math.min(10000, options?.verificationRuns ?? 5000));
  const minTargetSuccessRate = options?.minTargetSuccessRate ?? 95;

  const grid = buildGkCandidateGrid(profile.dynamicSpendingRules);

  // Stage 1: Fast Common-Random-Number screening across all 14 candidates
  const screened = grid.map((cand) =>
    evaluateCandidate(profile, pots, taxResult, cand, screeningRuns, minTargetSuccessRate, true)
  );

  const qualifying = screened.filter((e) => e.standardSuccessRate >= minTargetSuccessRate);
  const pool = qualifying.length > 0 ? qualifying : screened;

  const pickBestBalanced = [...pool].sort((a, b) => b.compositeScore - a.compositeScore)[0];
  const pickMaxSpend = [...pool].sort(
    (a, b) =>
      b.summary.avgLifetimeRealSpendingP50 - a.summary.avgLifetimeRealSpendingP50 ||
      b.standardSuccessRate - a.standardSuccessRate
  )[0];
  const pickSmoothest = [...pool].sort(
    (a, b) =>
      a.summary.pctRunsWithAnyCut - b.summary.pctRunsWithAnyCut ||
      a.summary.avgCutsPerRun - b.summary.avgCutsPerRun ||
      b.summary.avgLifetimeRealSpendingP25 - a.summary.avgLifetimeRealSpendingP25
  )[0];

  // Stage 2: High-precision verification on unique finalists
  const finalistIds = Array.from(
    new Set([pickBestBalanced.candidate.id, pickMaxSpend.candidate.id, pickSmoothest.candidate.id])
  );
  const verifiedMap = new Map<string, GkCandidateEvaluation>();

  for (const id of finalistIds) {
    const cand = grid.find((c) => c.id === id)!;
    if (verificationRuns > screeningRuns) {
      verifiedMap.set(
        id,
        evaluateCandidate(profile, pots, taxResult, cand, verificationRuns, minTargetSuccessRate, true)
      );
    } else {
      verifiedMap.set(id, screened.find((e) => e.candidate.id === id)!);
    }
  }

  const allEvaluated = screened
    .map((e) => verifiedMap.get(e.candidate.id) ?? e)
    .sort((a, b) => b.compositeScore - a.compositeScore);

  return {
    bestBalanced: verifiedMap.get(pickBestBalanced.candidate.id)!,
    maxRealSpend: verifiedMap.get(pickMaxSpend.candidate.id)!,
    smoothestIncome: verifiedMap.get(pickSmoothest.candidate.id)!,
    allEvaluated,
    screeningRuns,
    verificationRuns,
  };
}
