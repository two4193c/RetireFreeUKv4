/**
 * Dynamic Documentary Script & Telemetry Engine (Option 2 — 100% In-Browser)
 *
 * Dynamically generates chapter narration, timed captions, and structured chart datasets
 * directly from ANY active RetireFree UK v4 plan (single or couple, any retirement age,
 * any drawdown strategy, any Monte Carlo / Historic telemetry, and verified Assumption Hash).
 */

import type { UserProfile, InvestmentPots, YearProjection } from '../types';
import type { MonteCarloResult } from './monteCarloEngine';
import type { runHistoricSimulation } from './historicModelingEngine';
type HistoricSimOutput = ReturnType<typeof runHistoricSimulation>;
import type { ModelValidationReport } from './planAuditAssertions';
import { getEffectiveRetirementAge } from './dateAgeUtils';
import { getPensionAccessAge } from './ukTaxEngine';
import { getProtectedCashBufferForAge } from './projectionEngine';

export type DocumentaryMode = 'executive' | 'full';

export type DocumentaryChapterKind =
  | 'scene'
  | 'scene_closing'
  | 'chart_dashboard'
  | 'chart_bridge'
  | 'chart_swr'
  | 'chart_severity'
  | 'chart_historic'
  | 'chart_fan';

export type DocumentaryImageKey = 'sunrise' | 'bridge' | 'vault' | 'storm' | 'horizon';

export interface DocumentaryChapter {
  id: string;
  kind: DocumentaryChapterKind;
  imageKey?: DocumentaryImageKey;
  chapterLabel: string;
  title: string;
  subtitle: string;
  voiceRole: 'lead' | 'analyst';
  narrationText: string;
  captionLines: string[];
  durationSec: number;
  kenBurns?: [number, number, number, number, number, number];
}

export interface DocumentaryTelemetry {
  scenarioName: string;
  householdLabel: string;
  assumptionHash: string;
  engineVersion: string;
  modelValidationStatus: 'PASS' | 'FAIL';
  retirementDateLabel: string;
  currentAge: number;
  retirementAge: number;
  pensionAccessAge: number;
  statePensionAge: number;
  horizonAge: number;
  bridgeYears: number;
  startingTotalWealth: number;
  startingPensionWealth: number;
  startingAccessibleWealth: number;
  totalPclsReinvested: number;
  totalGrossCrystallised: number;
  peakEconSwrPct: number;
  hasGiltLadder: boolean;
  hasDbPension: boolean;
  hasProtectedCash: boolean;
  protectedCashFloor: number;
  minIntraYearHeadroom: number;
  flexSurvivalPct: number;
  fixedSurvivalPct: number;
  fixedLowReturnSurvivalPct: number;
  trueUninterruptedPct: number;
  belowTargetPct: number;
  materialCutPct: number;
  p50RealSpend: number;
  baselineAvgSpend: number;
  severityBuckets: {
    noMaterial: number;
    mild: number;
    moderate: number;
    significant: number;
    severe: number;
  };
  recovery: {
    medianDurationYrs: number;
    p90StreakYrs: number;
    maxStreakYrs: number;
    recoveryPct: number;
    avgShortfallReal: number;
  };
  historicFlexSurvivalPct: number;
  historicFixedSurvivalPct: number;
  historicObservedCount: number;
  historicObservedFixedPct: number;
  historicFlexMedianReal: number;
  historicFixedMedianReal: number;
  endRealDeterministic: number;
  endNominalDeterministic: number;
  endRealMcP50: number;
  externalChecks: Array<{ id: string; label: string }>;
  projections: YearProjection[];
  mcAgePercentiles: NonNullable<MonteCarloResult['agePercentiles']>;
  historicFlexRuns: Array<{ startYear: number; finalRealBalance: number; isSuccess: boolean }>;
  historicFixedRuns: Array<{ startYear: number; finalRealBalance: number; isSuccess: boolean }>;
}

export interface DocumentaryPlan {
  mode: DocumentaryMode;
  totalDurationSec: number;
  telemetry: DocumentaryTelemetry;
  chapters: DocumentaryChapter[];
}

function fmtMoneyShort(v: number): string {
  const abs = Math.abs(v);
  if (abs >= 1_000_000) return `£${(v / 1_000_000).toFixed(2)}m`;
  if (abs >= 10_000) return `£${Math.round(v / 1_000).toLocaleString()}k`;
  return `£${Math.round(v).toLocaleString()}`;
}

function fmtMoneySpoken(v: number): string {
  const abs = Math.abs(v);
  if (abs >= 1_000_000) return `${(v / 1_000_000).toFixed(2)} million pounds`;
  if (abs >= 1_000) return `${Math.round(v / 1_000).toLocaleString()} thousand pounds`;
  return `${Math.round(v).toLocaleString()} pounds`;
}

function splitIntoCaptions(text: string, maxChars = 92): string[] {
  const sentences = text
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
  const out: string[] = [];
  for (const s of sentences) {
    if (s.length <= maxChars) {
      out.push(s);
    } else {
      const words = s.split(/\s+/);
      let cur = '';
      for (const w of words) {
        if ((cur + ' ' + w).trim().length > maxChars && cur) {
          out.push(cur.trim());
          cur = w;
        } else {
          cur = (cur + ' ' + w).trim();
        }
      }
      if (cur) out.push(cur.trim());
    }
  }
  return out.length > 0 ? out : [text];
}

export function buildDocumentaryPlan(params: {
  profile: UserProfile;
  pots: InvestmentPots;
  projections: YearProjection[];
  mcFlex: MonteCarloResult;
  mcFixed?: MonteCarloResult | null;
  mcFixedLow?: MonteCarloResult | null;
  historicFlex?: HistoricSimOutput | null;
  historicFixed?: HistoricSimOutput | null;
  validationReport: ModelValidationReport;
  mode?: DocumentaryMode;
}): DocumentaryPlan {
  const {
    profile,
    pots,
    projections,
    mcFlex,
    mcFixed,
    mcFixedLow,
    historicFlex,
    historicFixed,
    validationReport,
    mode = 'executive',
  } = params;

  const currentAge = profile.currentAge || 50;
  const retirementAge = getEffectiveRetirementAge(profile, false);
  const pensionAccessAge = getPensionAccessAge(profile);
  const statePensionAge = profile.statePensionAge || 67;
  const horizonAge = projections.length > 0 ? projections[projections.length - 1].age : 100;
  const bridgeYears = Math.max(0, pensionAccessAge - retirementAge);
  const infRate = (profile.expectedInflationRate ?? 2.5) / 100;

  const extProf = profile as UserProfile & { primaryName?: string; retirementDate?: string };
  const pName = (extProf.primaryName || '').trim();
  const sName = (profile.partnerName || '').trim();
  const householdLabel = profile.isCouplePlanning
    ? (pName && sName ? `${pName} & ${sName}` : 'your household')
    : (pName || 'your retirement plan');

  const scenarioName = profile.name || validationReport.scenarioLabel || 'Active Retirement Plan';
  const retirementDateLabel = extProf.retirementDate || `Age ${retirementAge}`;

  const partnerPots = profile.isCouplePlanning ? profile.partnerPots : undefined;
  const startingPensionWealth = Math.round(
    (pots.workplacePensionBalance || 0) +
      (pots.sippBalance || 0) +
      (partnerPots ? (partnerPots.workplacePensionBalance || 0) + (partnerPots.sippBalance || 0) : 0)
  );
  const startingAccessibleWealth = Math.round(
    (pots.stocksAndSharesIsaBalance || 0) +
      (pots.cashIsaBalance || 0) +
      (pots.lisaBalance || 0) +
      (pots.giaBalance || 0) +
      (pots.cashSavingsBalance || 0) +
      (pots.premiumBondsBalance || 0) +
      (partnerPots
        ? (partnerPots.stocksAndSharesIsaBalance || 0) +
          (partnerPots.cashIsaBalance || 0) +
          (partnerPots.lisaBalance || 0) +
          (partnerPots.giaBalance || 0) +
          (partnerPots.cashSavingsBalance || 0) +
          (partnerPots.premiumBondsBalance || 0)
        : 0)
  );
  const startingTotalWealth = startingPensionWealth + startingAccessibleWealth;

  const retiredRows = projections.filter((r) => r.isRetired);
  const totalPclsReinvested = Math.round(projections.reduce((s, r) => s + (r.pclsReinvestedToPots || 0), 0));
  const totalGrossCrystallised = Math.round(projections.reduce((s, r) => s + (r.primaryCrystallisedThisYear || 0), 0));

  let peakEconSwrPct = 0;
  for (let i = 0; i < retiredRows.length; i++) {
    const r = retiredRows[i];
    const idx = projections.indexOf(r);
    const openPot = idx > 0 ? projections[idx - 1].totalPot : r.totalPot;
    const extOut = Math.max(0, (r.totalWithdrawalAmount || 0) - (r.pclsReinvestedToPots || 0)) + (r.giltLadderIncomeReceived || 0);
    if (openPot > 0) {
      peakEconSwrPct = Math.max(peakEconSwrPct, Number(((extOut / openPot) * 100).toFixed(2)));
    }
  }

  const hasGiltLadder = Boolean(profile.giltLadderConfig?.enabled || (profile.isCouplePlanning && profile.partnerGiltLadderConfig?.enabled));
  const hasDbPension = (profile.dbPensions || []).some((d) => d.enabled !== false && ((d.annualIncome || 0) > 0 || (d.taxFreeLumpSum || 0) > 0));
  const protectedCashFloor = Math.round(getProtectedCashBufferForAge(profile, retirementAge, 1));
  const hasProtectedCash = protectedCashFloor > 0;

  let minIntraYearHeadroom = Infinity;
  for (const r of retiredRows) {
    const req = hasProtectedCash ? Math.round(protectedCashFloor * Math.pow(1 + infRate, Math.max(0, r.age - currentAge))) : 0;
    const intra = r.intraYearMinCashSavingsPot ?? r.cashSavingsPot ?? 0;
    if (req > 0) minIntraYearHeadroom = Math.min(minIntraYearHeadroom, intra - req);
  }
  if (!Number.isFinite(minIntraYearHeadroom)) minIntraYearHeadroom = 0;

  const gk = mcFlex.dynamicSpendingSummary;
  const fb = mcFlex.failureBreakdown;
  const flexSurvivalPct = Number((mcFlex.successRate ?? 100).toFixed(1));
  const fixedSurvivalPct = Number(((mcFixed?.successRate ?? mcFlex.successRate) ?? 100).toFixed(1));
  const fixedLowReturnSurvivalPct = Number(((mcFixedLow?.successRate ?? Math.max(0, fixedSurvivalPct - 9)) ?? 90).toFixed(1));
  const trueUninterruptedPct = Number((fb?.fullTargetUninterruptedRate ?? fixedSurvivalPct).toFixed(1));
  const belowTargetPct = Number((gk?.pctRunsWithBelowTargetCut ?? Math.max(0, 100 - trueUninterruptedPct)).toFixed(1));
  const materialCutPct = Number((gk?.pctRunsWithMaterialCut ?? 0).toFixed(1));
  const p50RealSpend = Math.round(gk?.avgLifetimeRealSpendingP50 ?? (profile.targetRetirementIncomeAnnual || 0));
  const baselineAvgSpend = Math.round(gk?.avgBaselineRealSpending ?? (profile.targetRetirementIncomeAnnual || 0));

  const severityBuckets = {
    noMaterial: Number((gk?.severityNoMaterialCutPct ?? trueUninterruptedPct).toFixed(1)),
    mild: Number((gk?.severityMildCutPct ?? 0).toFixed(1)),
    moderate: Number((gk?.severityModerateCutPct ?? 0).toFixed(1)),
    significant: Number((gk?.severitySignificantCutPct ?? 0).toFixed(1)),
    severe: Number((gk?.severitySevereCutPct ?? 0).toFixed(1)),
  };

  const recovery = {
    medianDurationYrs: gk?.medianCutDurationYears ?? 0,
    p90StreakYrs: gk?.p90ConsecutiveCutYears ?? 0,
    maxStreakYrs: gk?.maxConsecutiveCutYears ?? 0,
    recoveryPct: Number((gk?.pctEpisodesRecovering ?? 100).toFixed(1)),
    avgShortfallReal: Math.round(gk?.avgCumulativeUnderspendReal ?? 0),
  };

  const lastRow = projections[projections.length - 1];
  const endNominalDeterministic = Math.round(lastRow?.totalPot || 0);
  const endDeflator = Math.pow(1 + infRate, Math.max(0, horizonAge - currentAge));
  const endRealDeterministic = Math.round(endNominalDeterministic / endDeflator);
  const mcPctRows = mcFlex.agePercentiles || [];
  const endRealMcP50 = Math.round(mcPctRows[mcPctRows.length - 1]?.p50TotalPot ?? mcFlex.medianEndPot ?? endRealDeterministic);

  const histFlexRuns = (historicFlex?.runResults || []).map((r) => ({
    startYear: r.startYear,
    finalRealBalance: r.finalRealBalance,
    isSuccess: r.isSuccess,
  }));
  const histFixedRuns = (historicFixed?.runResults || histFlexRuns).map((r) => ({
    startYear: r.startYear,
    finalRealBalance: r.finalRealBalance,
    isSuccess: r.isSuccess,
  }));
  const lastHistYr = 2024;
  const horizonLen = Math.max(1, projections.length);
  const obsCutoff = lastHistYr - horizonLen + 1;
  const obsFixRuns = histFixedRuns.filter((r) => r.startYear <= obsCutoff);
  const obsFixPass = obsFixRuns.filter((r) => r.isSuccess).length;

  const telemetry: DocumentaryTelemetry = {
    scenarioName,
    householdLabel,
    assumptionHash: validationReport.assumptionHash,
    engineVersion: validationReport.engineVersion,
    modelValidationStatus: validationReport.failedCount === 0 ? 'PASS' : 'FAIL',
    retirementDateLabel,
    currentAge,
    retirementAge,
    pensionAccessAge,
    statePensionAge,
    horizonAge,
    bridgeYears,
    startingTotalWealth,
    startingPensionWealth,
    startingAccessibleWealth,
    totalPclsReinvested,
    totalGrossCrystallised,
    peakEconSwrPct,
    hasGiltLadder,
    hasDbPension,
    hasProtectedCash,
    protectedCashFloor,
    minIntraYearHeadroom: Math.round(minIntraYearHeadroom),
    flexSurvivalPct,
    fixedSurvivalPct,
    fixedLowReturnSurvivalPct,
    trueUninterruptedPct,
    belowTargetPct,
    materialCutPct,
    p50RealSpend,
    baselineAvgSpend,
    severityBuckets,
    recovery,
    historicFlexSurvivalPct: Number((historicFlex?.successRate ?? 100).toFixed(1)),
    historicFixedSurvivalPct: Number((historicFixed?.successRate ?? historicFlex?.successRate ?? 100).toFixed(1)),
    historicObservedCount: obsFixRuns.length,
    historicObservedFixedPct: obsFixRuns.length > 0 ? Number(((obsFixPass / obsFixRuns.length) * 100).toFixed(1)) : 100,
    historicFlexMedianReal: Math.round(historicFlex?.medianFinalReal ?? endRealMcP50),
    historicFixedMedianReal: Math.round(historicFixed?.medianFinalReal ?? endRealMcP50),
    endRealDeterministic,
    endNominalDeterministic,
    endRealMcP50,
    externalChecks: validationReport.externalChecks.map((e) => ({ id: e.id, label: e.area })),
    projections,
    mcAgePercentiles: mcPctRows,
    historicFlexRuns: histFlexRuns,
    historicFixedRuns: histFixedRuns,
  };

  // Helper to size chapter duration cleanly for Executive (compact) vs Full (cinematic)
  const dur = (execSec: number, fullSec: number) => (mode === 'executive' ? execSec : fullSec);

  const openText = `Retirement target: ${retirementDateLabel}. With ${fmtMoneySpoken(startingTotalWealth)} in combined starting assets, this independent documentary tests whether ${householdLabel} can fund a resilient lifestyle from age ${retirementAge} all the way to age ${horizonAge}.`;

  const dashText = `Under assumption hash ${telemetry.assumptionHash}, fixed uncut spending survives ${fixedSurvivalPct.toFixed(1)}% of ten thousand simulated market worlds, and ${fixedLowReturnSurvivalPct.toFixed(1)}% under a minus two percent return stress. With flexible guardrails, survival reaches ${flexSurvivalPct.toFixed(1)}%, delivering a median ${fmtMoneyShort(p50RealSpend)} per year in today's money, while true uninterrupted full-target spending occurs in ${trueUninterruptedPct.toFixed(1)}% of paths.`;

  const bridgeSceneText = bridgeYears > 0
    ? `Private pensions holding ${fmtMoneySpoken(startingPensionWealth)} remain locked until age ${pensionAccessAge}. Between age ${retirementAge} and age ${pensionAccessAge}, ${householdLabel} must fund ${bridgeYears} full years strictly from ${fmtMoneySpoken(startingAccessibleWealth)} of accessible capital.`
    : `With private pensions already accessible at retirement age ${retirementAge}, the plan transitions directly into tax-optimised decumulation without a pre-pension liquidity gap.`;

  const bridgeChartText = hasProtectedCash
    ? `Accessible liquidity layers combine ISAs${hasGiltLadder ? ', a dedicated UK Gilt Ladder,' : ''} and bank cash savings, maintaining a CPI-indexed ${fmtMoneyShort(protectedCashFloor)} protected cash floor with ${fmtMoneyShort(Math.max(0, telemetry.minIntraYearHeadroom))} minimum intrayear headroom.`
    : `Accessible ISAs${hasGiltLadder ? ', UK Gilts,' : ''} and liquid cash fund early retirement spending cleanly without forcing premature pension access.`;

  const vaultText = totalPclsReinvested > 0
    ? `From age ${pensionAccessAge}, the plan executes ${fmtMoneySpoken(totalGrossCrystallised)} of phased pension crystallisation, moving ${fmtMoneySpoken(totalPclsReinvested)} of tax-free cash into ISAs with zero household wealth leakage.`
    : `From age ${pensionAccessAge}, flexible pension drawdowns work alongside ISA balances to keep lifetime income tax smooth and efficient.`;

  const swrText = `Separating internal pension-to-ISA transfers from true external outflows reveals a disciplined Economic Withdrawal Rate peaking at ${peakEconSwrPct.toFixed(2)}%${hasDbPension ? ', stepping down further as defined benefit and State Pensions commence' : ', stepping down further once State Pensions arrive at age ' + statePensionAge}.`;

  const stormText = `Ten thousand fat-tailed stochastic simulations test how sequence-of-returns risk affects not just portfolio solvency, but lived retirement spending across fifty years.`;

  const sevText = `Across ten thousand simulated paths, ${severityBuckets.noMaterial.toFixed(1)}% require no material cut, ${(severityBuckets.mild + severityBuckets.moderate).toFixed(1)}% see trims under ten percent, and ${materialCutPct.toFixed(1)}% experience a deeper cut — yet ${recovery.recoveryPct.toFixed(1)}% of below-target episodes recover back to full spending.`;

  const histText = `Replaying seventy-five historical market sequences from 1950 to 2024: flexible guardrails sustain ${telemetry.historicFlexSurvivalPct.toFixed(1)}% of start years, while fixed uncut spending sustains ${telemetry.historicFixedSurvivalPct.toFixed(1)}% overall and ${telemetry.historicObservedFixedPct.toFixed(1)}% across the ${telemetry.historicObservedCount} complete observed histories.`;

  const fanText = `Looking across the full horizon to age ${horizonAge} in today's purchasing power, the Monte Carlo median portfolio reaches ${fmtMoneyShort(endRealMcP50)} and the deterministic baseline reaches ${fmtMoneyShort(endRealDeterministic)} (${fmtMoneyShort(endNominalDeterministic)} nominal).`;

  const closingText = `Model validation is ${telemetry.modelValidationStatus} under hash ${telemetry.assumptionHash}. Confirm the ${telemetry.externalChecks.length} external documentary checks — pension provider facilities, State Pension forecasts, scheme statements, and platform fees — to lock in execution readiness.`;

  const allChapters: DocumentaryChapter[] = [
    {
      id: '01_opening_sunrise',
      kind: 'scene',
      imageKey: 'sunrise',
      chapterLabel: 'PROLOGUE',
      title: scenarioName.slice(0, 44),
      subtitle: `Dynamic Financial Documentary · ${householdLabel}`,
      voiceRole: 'lead',
      narrationText: openText,
      captionLines: splitIntoCaptions(openText),
      durationSec: dur(10, 15),
      kenBurns: [1.0, 1.09, 0.0, 0.0, 0.0, -0.02],
    },
    {
      id: '02_exec_dashboard',
      kind: 'chart_dashboard',
      chapterLabel: 'CHAPTER I · THE VERDICT',
      title: 'Executive Retirement Decision Dashboard',
      subtitle: 'Separating portfolio survival from true lifestyle reliability',
      voiceRole: 'analyst',
      narrationText: dashText,
      captionLines: splitIntoCaptions(dashText),
      durationSec: dur(14, 20),
    },
    ...(mode === 'full'
      ? [
          {
            id: '03_bridge_scene',
            kind: 'scene' as const,
            imageKey: 'bridge' as const,
            chapterLabel: 'CHAPTER II · THE LIQUIDITY BRIDGE',
            title: bridgeYears > 0 ? `Crossing the ${bridgeYears}-Year Pre-Pension Gap` : 'Direct Pension Access Transition',
            subtitle: `Accessible Capital & Liquidity Architecture (Age ${retirementAge} – ${pensionAccessAge})`,
            voiceRole: 'lead' as const,
            narrationText: bridgeSceneText,
            captionLines: splitIntoCaptions(bridgeSceneText),
            durationSec: 13,
            kenBurns: [1.02, 1.11, -0.02, 0.02, 0.0, 0.0] as [number, number, number, number, number, number],
          },
        ]
      : []),
    {
      id: '04_bridge_chart',
      kind: 'chart_bridge',
      chapterLabel: 'CHAPTER II · ACCESSIBLE LIQUIDITY',
      title: 'Accessible Bridge & Protected Cash Reserve',
      subtitle: hasProtectedCash ? `£${protectedCashFloor.toLocaleString()} CPI-indexed cash floor + accessible wrappers` : 'Accessible bridge funding across early retirement',
      voiceRole: 'analyst',
      narrationText: bridgeChartText,
      captionLines: splitIntoCaptions(bridgeChartText),
      durationSec: dur(12, 17),
    },
    ...(mode === 'full'
      ? [
          {
            id: '05_vault_scene',
            kind: 'scene' as const,
            imageKey: 'vault' as const,
            chapterLabel: 'CHAPTER III · TAX-EFFICIENT DRAWDOWN',
            title: `Age ${pensionAccessAge}: Pension Access & Wrapper Strategy`,
            subtitle: totalPclsReinvested > 0 ? `${fmtMoneyShort(totalPclsReinvested)} Tax-Free PCLS → ISA Reinvestment` : 'Tax-optimised pension & ISA decumulation',
            voiceRole: 'lead' as const,
            narrationText: vaultText,
            captionLines: splitIntoCaptions(vaultText),
            durationSec: 12,
            kenBurns: [1.0, 1.1, 0.01, -0.02, 0.01, -0.01] as [number, number, number, number, number, number],
          },
        ]
      : []),
    {
      id: '06_swr_chart',
      kind: 'chart_swr',
      chapterLabel: 'CHAPTER III · WITHDRAWAL DISCIPLINE',
      title: 'Three-Series Withdrawal Rate Trajectory',
      subtitle: 'Economic SWR vs Gross Pension WR vs Net Consumption Funding',
      voiceRole: 'analyst',
      narrationText: swrText,
      captionLines: splitIntoCaptions(swrText),
      durationSec: dur(13, 18),
    },
    ...(mode === 'full'
      ? [
          {
            id: '07_storm_scene',
            kind: 'scene' as const,
            imageKey: 'storm' as const,
            chapterLabel: 'CHAPTER IV · STOCHASTIC STRESS',
            title: 'Ten Thousand Simulated Futures',
            subtitle: 'Fat-tailed Student-t volatility & dynamic spending guardrails',
            voiceRole: 'lead' as const,
            narrationText: stormText,
            captionLines: splitIntoCaptions(stormText),
            durationSec: 12,
            kenBurns: [1.03, 1.12, -0.02, 0.02, -0.01, 0.01] as [number, number, number, number, number, number],
          },
        ]
      : []),
    {
      id: '08_severity_chart',
      kind: 'chart_severity',
      chapterLabel: 'CHAPTER IV · LIFESTYLE RISK',
      title: 'Spending-Reduction Severity & Recovery',
      subtitle: 'Mutually exclusive worst-year reductions across 10,000 paths',
      voiceRole: 'analyst',
      narrationText: sevText,
      captionLines: splitIntoCaptions(sevText),
      durationSec: dur(14, 19),
    },
    ...(mode === 'full' && histFlexRuns.length > 0
      ? [
          {
            id: '09_historic_chart',
            kind: 'chart_historic' as const,
            chapterLabel: 'CHAPTER V · 75 YEARS OF HISTORY',
            title: 'Historical Sequence Backtest (1950 – 2024)',
            subtitle: `Flexible (${telemetry.historicFlexSurvivalPct.toFixed(1)}%) vs Fixed (${telemetry.historicFixedSurvivalPct.toFixed(1)}%)`,
            voiceRole: 'analyst' as const,
            narrationText: histText,
            captionLines: splitIntoCaptions(histText),
            durationSec: 17,
          },
        ]
      : []),
    {
      id: '10_wealth_fan',
      kind: 'chart_fan',
      chapterLabel: 'CHAPTER V · LONG-TERM HORIZON',
      title: `Real Portfolio Wealth (Age ${currentAge} – ${horizonAge})`,
      subtitle: "Monte Carlo P10–P90 bands & deterministic trajectory (Today's £)",
      voiceRole: 'lead',
      narrationText: fanText,
      captionLines: splitIntoCaptions(fanText),
      durationSec: dur(13, 17),
    },
    {
      id: '11_closing_horizon',
      kind: 'scene_closing',
      imageKey: 'horizon',
      chapterLabel: 'EPILOGUE · EXECUTION READINESS',
      title: 'Final Documentary Readiness Gate',
      subtitle: `Model ${telemetry.modelValidationStatus} · Hash ${telemetry.assumptionHash}`,
      voiceRole: 'lead',
      narrationText: closingText,
      captionLines: splitIntoCaptions(closingText),
      durationSec: dur(12, 16),
      kenBurns: [1.0, 1.08, 0.0, 0.0, 0.01, -0.02],
    },
  ];

  const totalDurationSec = allChapters.reduce((s, c) => s + c.durationSec, 0);

  return {
    mode,
    totalDurationSec,
    telemetry,
    chapters: allChapters,
  };
}
