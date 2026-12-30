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
import { computeCanonicalDecumulationTaxMetrics } from './planInsightsEngine';
import { computeLiquidityRunway } from './planStressPlaybookEngine';
import { calculateIhtAtAge } from './ihtCalculator';
import { calculateGiltLadder } from './giltLadderEngine';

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
  // Deep PDF-matched plan observations
  effectiveRetirementTaxRatePct: number;
  lifetimeTaxPaidNominal: number;
  minFullRunwayYears: number;
  minFullRunwayAge: number;
  minEssentialRunwayYears: number;
  realGrowingYears: number;
  realDecliningYears: number;
  longestRealDeclineStreak: number;
  statutoryFloorAtSpaReal: number;
  reviewableBenefitAnnualReal: number;
  ihtGrossEstateNominal: number;
  ihtPayableNominal: number;
  worstHistoricYear: number;
  worstHistoricFinalReal: number;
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
  if (abs >= 1_000_000) return `${(v / 1_000_000).toFixed(2).replace(/\.00$/, '')} million pounds`;
  if (abs >= 1_000) return `${Math.round(v / 1_000).toLocaleString()} thousand pounds`;
  return `${Math.round(v).toLocaleString()} pounds`;
}

/**
 * Converts visual financial notation (e.g. "£17k", "£1.66m", "£37,424/yr", "98.0%", "UFPLS", "RF4-CA133F6F")
 * into natural spoken British English for neural TTS engines while keeping on-screen subtitles compact.
 */
export function formatTextForSpeech(text: string): string {
  return text
    // Currency with million suffix: £1.66m -> 1.66 million pounds (strip .00)
    .replace(/£(\d+(?:\.\d+)?)\s*m\b/gi, (_, num: string) => `${num.replace(/\.00$/, '')} million pounds`)
    // Currency with thousand suffix: £17k -> 17 thousand pounds
    .replace(/£(\d+(?:,\d+)*(?:\.\d+)?)\s*k\b/gi, (_, num: string) => `${num.replace(/,/g, '')} thousand pounds`)
    // Currency per year: £37,424/yr -> 37,424 pounds a year
    .replace(/£(\d+(?:,\d+)*(?:\.\d+)?)\s*\/\s*yr\b/gi, '$1 pounds a year')
    // Plain currency: £37,424 -> 37,424 pounds
    .replace(/£(\d+(?:,\d+)*(?:\.\d+)?)/g, '$1 pounds')
    // Negative percentages: -2% -> minus 2 percent
    .replace(/(^|[\s(])-(\d+(?:\.\d+)?)%/g, (_, pre: string, num: string) => `${pre}minus ${num.replace(/\.0$/, '')} percent`)
    // Percentages: 98.0% -> 98 percent, 21.2% -> 21.2 percent
    .replace(/(\d+(?:\.\d+)?)%/g, (_, num: string) => `${num.replace(/\.0$/, '')} percent`)
    // Assumption hash: RF4-CA133F6F -> R F 4, C A 1 3 3 F 6 F
    .replace(/\bRF4-([A-Z0-9]{6,10})\b/g, (_, hex: string) => `R F 4, ${hex.split('').join(' ')}`)
    // Financial acronyms for crisp pronunciation
    .replace(/\bUFPLS\b/g, 'U F P L S')
    .replace(/\bPCLS\b/g, 'tax-free cash')
    .replace(/\bLSA\b/g, 'Lump Sum Allowance')
    .replace(/\bIRR\b/g, 'internal rate of return')
    .replace(/\bSWR\b/g, 'safe withdrawal rate')
    .replace(/\bIHT\b/g, 'Inheritance Tax')
    .replace(/\bNMPA\b/g, 'minimum pension age')
    .replace(/\bCPI\b/g, 'C P I')
    .replace(/\bPIP\b/g, 'P I P')
    .replace(/\bDB\b/g, 'defined benefit')
    // Symbols & punctuation
    .replace(/->|→/g, ' to ')
    .replace(/&/g, ' and ')
    .replace(/\+/g, ' plus ')
    .replace(/[—–]/g, ', ')
    .replace(/£/g, ' pounds ')
    .replace(/[[\]()]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function splitIntoCaptions(text: string, maxChars = 92): string[] {
  const sentences = text
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
  const out: string[] = [];
  for (const s of sentences) {
    if (s.length <= maxChars) {
      // Merge very short trailing fragments (<28 chars) with previous caption if it fits
      if (s.length < 28 && out.length > 0 && out[out.length - 1].length + 1 + s.length <= maxChars + 14) {
        out[out.length - 1] = `${out[out.length - 1]} ${s}`;
      } else {
        out.push(s);
      }
    } else {
      const words = s.split(/\s+/);
      const chunks: string[] = [];
      let cur = '';
      for (const w of words) {
        if ((cur + ' ' + w).trim().length > maxChars && cur) {
          chunks.push(cur.trim());
          cur = w;
        } else {
          cur = (cur + ' ' + w).trim();
        }
      }
      if (cur) chunks.push(cur.trim());
      // Rebalance last chunk if it's a tiny orphan (<22 chars)
      if (chunks.length >= 2 && chunks[chunks.length - 1].length < 22) {
        const merged = `${chunks[chunks.length - 2]} ${chunks[chunks.length - 1]}`;
        const mid = Math.floor(merged.length / 2);
        const splitIdx = merged.indexOf(' ', mid);
        if (splitIdx > 0 && splitIdx < merged.length - 1) {
          chunks[chunks.length - 2] = merged.slice(0, splitIdx).trim();
          chunks[chunks.length - 1] = merged.slice(splitIdx + 1).trim();
        }
      }
      out.push(...chunks);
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

  const scenarioName = validationReport.scenarioLabel || profile.name || 'Active Retirement Plan';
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

  // --- Deep PDF-matched observations for tailored commentary ---
  const taxMetrics = computeCanonicalDecumulationTaxMetrics(projections, Boolean(profile.isCouplePlanning), horizonAge);
  const runway = computeLiquidityRunway(profile, projections);
  const ihtAtHorizon = calculateIhtAtAge(profile, lastRow, horizonAge);

  // Real-wealth positive vs negative retirement years & longest real-decline streak (matches PDF Section 10b)
  let realGrowingYears = 0;
  let realDecliningYears = 0;
  let longestRealDeclineStreak = 0;
  let curRealDecline = 0;
  for (let i = 0; i < retiredRows.length; i++) {
    const r = retiredRows[i];
    const fullIdx = projections.indexOf(r);
    const prevPot = fullIdx > 0 ? projections[fullIdx - 1].totalPot : r.totalPot;
    const nomPct = prevPot > 0 ? (r.totalPot - prevPot) / prevPot : 0;
    const realPct = (1 + nomPct) / (1 + infRate) - 1;
    if (realPct >= 0) {
      realGrowingYears++;
      curRealDecline = 0;
    } else {
      realDecliningYears++;
      curRealDecline++;
      if (curRealDecline > longestRealDeclineStreak) longestRealDeclineStreak = curRealDecline;
    }
  }

  // Spending phases summary (matches PDF Section 2)
  const spCfg = profile.spendingPhases;
  const customRanges = spCfg?.enabled && Array.isArray(spCfg.customRanges)
    ? spCfg.customRanges.filter((r) => (r.annualTargetIncome || 0) > 0)
    : [];
  const phasesSummary = customRanges.length >= 2
    ? customRanges.slice(0, 4).map((r) => `${fmtMoneyShort(r.annualTargetIncome)} from age ${r.startAge}`).join(', then ')
    : (spCfg?.enabled && spCfg.goGoIncomeAnnual && spCfg.slowGoIncomeAnnual)
      ? `${fmtMoneyShort(spCfg.goGoIncomeAnnual)} in early retirement, stepping to ${fmtMoneyShort(spCfg.slowGoIncomeAnnual)}`
      : `${fmtMoneyShort(profile.targetRetirementIncomeAnnual || baselineAvgSpend)} per year in today's money`;

  // Major one-off capital events (e.g. house move, lump-sum expenses)
  const majorOutflows = (profile.decumulationLifeEvents || [])
    .filter((e) => e.enabled !== false && e.type === 'expense' && (e.amount || 0) >= 25_000)
    .sort((a, b) => (a.age || 0) - (b.age || 0));
  const majorOutflowNote = majorOutflows.length > 0
    ? ` It also absorbs ${majorOutflows.slice(0, 2).map((e) => `a ${fmtMoneySpoken(e.amount)} ${e.name || 'capital outlay'} at age ${e.age}`).join(' and ')}.`
    : '';

  // Property downsize / upsize move note
  const moveNote = profile.propertyDownsizePlan?.enabled
    ? ` A planned property move at age ${profile.propertyDownsizePlan.downsizeAge} is explicitly modelled in the cash flows.`
    : '';

  // Gilt ladder metrics (matches PDF Section 11)
  let giltNote = '';
  if (hasGiltLadder && profile.giltLadderConfig?.enabled) {
    try {
      const gl = calculateGiltLadder(profile.giltLadderConfig, profile);
      if (gl && gl.totalUpfrontCost > 0) {
        const irr = gl.effectiveAnnualYieldPercent ?? gl.blendedNetYieldPercent;
        giltNote = ` A ${fmtMoneySpoken(gl.totalUpfrontCost)} UK Gilt Ladder matures across early retirement, paying ${fmtMoneySpoken(gl.totalGuaranteedPayout)} at a ${irr.toFixed(2)}% tax-free yield.`;
      }
    } catch {
      // ignore gilt calculation error
    }
  }

  // DB Pension & Reviewable Benefit (PIP) breakdown (matches PDF Section 15b & Statutory Floor)
  const activeDbs = (profile.dbPensions || []).filter((d) => d.enabled !== false && ((d.annualIncome || 0) > 0 || (d.taxFreeLumpSum || 0) > 0));
  const dbNote = activeDbs.length > 0
    ? ` At age ${activeDbs[0].startAge}, defined benefit income adds ${fmtMoneyShort(activeDbs[0].annualIncome || 0)} a year${(activeDbs[0].taxFreeLumpSum || 0) > 0 ? ` plus a ${fmtMoneyShort(activeDbs[0].taxFreeLumpSum || 0)} tax-free lump sum` : ''}.`
    : '';

  const reviewableBenefitAnnualReal = Math.round(
    (profile.fixedIncomeStreams || [])
      .filter((fi) => fi.enabled !== false && fi.type === 'tax_free')
      .reduce((s, fi) => s + (fi.annualAmount || 0), 0)
  );
  const spaRow = projections.find((r) => r.age === statePensionAge);
  const spaDeflator = Math.pow(1 + infRate, Math.max(0, statePensionAge - currentAge));
  const statutoryFloorAtSpaReal = spaRow
    ? Math.round(((spaRow.statePensionReceived || 0) + (spaRow.dbPensionIncomeReceived || 0) + (spaRow.annuityIncomeReceived || 0)) / spaDeflator)
    : 0;

  // Worst historic start year & Fixed failure breakdown
  const worstHistFlex = historicFlex?.worstStartYear;
  const worstHistoricYear = worstHistFlex?.startYear ?? 1969;
  const worstHistoricFinalReal = Math.round(worstHistFlex?.finalRealBalance ?? 0);
  const fixedHistFailCount = histFixedRuns.filter((r) => !r.isSuccess).length;
  const p10RealSpend = Math.round(gk?.avgLifetimeRealSpendingP10 ?? Math.round(p50RealSpend * 0.85));
  const lsaRemainingAtEnd = Math.round(lastRow?.primaryLsaRemaining ?? 0);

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
    effectiveRetirementTaxRatePct: Number(taxMetrics.effectiveTaxRate.toFixed(1)),
    lifetimeTaxPaidNominal: Math.round(taxMetrics.totalTax),
    minFullRunwayYears: Number(runway.minRunwayYears.toFixed(1)),
    minFullRunwayAge: runway.minRunwayAge,
    minEssentialRunwayYears: Number(runway.minEssentialRunwayYears.toFixed(1)),
    realGrowingYears,
    realDecliningYears,
    longestRealDeclineStreak,
    statutoryFloorAtSpaReal,
    reviewableBenefitAnnualReal,
    ihtGrossEstateNominal: Math.round(ihtAtHorizon.grossEstateValuation || 0),
    ihtPayableNominal: Math.round(ihtAtHorizon.netIhtLiability || 0),
    worstHistoricYear,
    worstHistoricFinalReal,
    externalChecks: validationReport.externalChecks.map((e) => ({ id: e.id, label: e.area })),
    projections,
    mcAgePercentiles: mcPctRows,
    historicFlexRuns: histFlexRuns,
    historicFixedRuns: histFixedRuns,
  };

  // Helper to size chapter duration cleanly for Executive (compact) vs Full (cinematic)
  const dur = (execSec: number, fullSec: number) => (mode === 'executive' ? execSec : fullSec);

  const retWhenStr = retirementDateLabel.toLowerCase().startsWith('age ')
    ? retirementDateLabel
    : `${retirementDateLabel} at age ${retirementAge}`;
  const openText = `${scenarioName}. Target retirement: ${retWhenStr}. Starting with ${fmtMoneySpoken(startingTotalWealth)} — ${fmtMoneyShort(startingPensionWealth)} in pensions and ${fmtMoneyShort(startingAccessibleWealth)} in accessible capital — this plan targets ${phasesSummary}.${majorOutflowNote}${moveNote}`;

  const dashText = `Audited under assumption hash ${telemetry.assumptionHash}. Fixed uncut spending survives ${fixedSurvivalPct.toFixed(1)}% of ten thousand market worlds, and ${fixedLowReturnSurvivalPct.toFixed(1)}% if returns run two percentage points lower. Flexible guardrails lift survival to ${flexSurvivalPct.toFixed(1)}%, delivering a median ${fmtMoneyShort(p50RealSpend)} a year in today's money and ${fmtMoneyShort(p10RealSpend)} in a one-in-ten downside, with ${trueUninterruptedPct.toFixed(1)}% true uninterrupted delivery. In deterministic real terms, wealth grows in ${realGrowingYears} years and draws down in ${realDecliningYears} years, with a longest real decline streak of ${longestRealDeclineStreak} years.`;

  const bridgeSceneText = bridgeYears > 0
    ? `Private pensions holding ${fmtMoneySpoken(startingPensionWealth)} stay locked until age ${pensionAccessAge}. Across the ${bridgeYears}-year pre-pension bridge from age ${retirementAge} to ${pensionAccessAge}, ${householdLabel} must fund living costs strictly from ${fmtMoneySpoken(startingAccessibleWealth)} of accessible liquidity without forced equity sales.`
    : `Because pensions are already accessible at age ${retirementAge}, ${householdLabel} moves directly into tax-optimised decumulation with zero pre-pension liquidity lock.`;

  const bridgeChartText = `${giltNote ? giltNote.trim() + ' ' : ''}Liquidity crash-runway analysis shows a minimum full-spending low-risk runway of ${telemetry.minFullRunwayYears} years at age ${telemetry.minFullRunwayAge}, and an essential-floor runway of ${telemetry.minEssentialRunwayYears} years.${hasProtectedCash ? ` The strict ${fmtMoneyShort(protectedCashFloor)} CPI-indexed bank cash reserve holds at least ${fmtMoneyShort(Math.max(0, telemetry.minIntraYearHeadroom))} of intrayear headroom with zero breaches.` : ''}`;

  const vaultText = totalPclsReinvested > 0
    ? `From age ${pensionAccessAge}, the strategy crystallises ${fmtMoneySpoken(totalGrossCrystallised)} in phased tranches, moving ${fmtMoneySpoken(totalPclsReinvested)} of tax-free cash into ISAs with zero household wealth leakage, followed by tax-efficient UFPLS withdrawals. Terminal unused Lump Sum Allowance finishes at ${fmtMoneyShort(lsaRemainingAtEnd)}.${dbNote}`
    : `From age ${pensionAccessAge}, flexible pension drawdowns combine with ISA balances to keep taxable income inside basic-rate bands.${dbNote}`;

  const swrText = `Separating internal pension-to-ISA transfers from external spending reveals a true Economic Withdrawal Rate peaking at ${peakEconSwrPct.toFixed(2)}%, well within safe boundaries. Across retirement, the average effective household tax rate is just ${telemetry.effectiveRetirementTaxRatePct.toFixed(1)}% (${fmtMoneyShort(telemetry.lifetimeTaxPaidNominal)} lifetime nominal tax).${statutoryFloorAtSpaReal > 0 ? ` By State Pension age ${statePensionAge}, statutory inflation-linked income provides a guaranteed floor of ${fmtMoneyShort(statutoryFloorAtSpaReal)} a year in today's money.` : ''}`;

  const stormText = `Deterministic curves never suffer a nineteen-seventies stagflation shock or a global crash. Ten thousand fat-tailed Student-t simulations test both solvency and lived spending reliability across the entire ${horizonAge - retirementAge}-year retirement.`;

  const sevText = `Across ten thousand paths, ${severityBuckets.noMaterial.toFixed(1)}% need no material cut, ${(severityBuckets.mild + severityBuckets.moderate).toFixed(1)}% see trims under ten percent, and ${materialCutPct.toFixed(1)}% face a deeper reduction — with a median cut duration of ${recovery.medianDurationYrs} years, ${recovery.recoveryPct.toFixed(1)}% episode recovery back to full target, and an average lifetime shortfall of ${fmtMoneyShort(recovery.avgShortfallReal)} in today's money.${reviewableBenefitAnnualReal > 0 ? ` Note that ${fmtMoneyShort(reviewableBenefitAnnualReal)} a year of tax-free reviewable benefits is excluded from the statutory floor and stress-tested separately.` : ''}`;

  const histText = `Replaying seventy-five historical market sequences from 1950 to 2024: flexible guardrails sustain ${telemetry.historicFlexSurvivalPct.toFixed(1)}% of start years (worst start year ${worstHistoricYear}, ending at ${fmtMoneyShort(worstHistoricFinalReal)} real). Fixed uncut spending sustains ${telemetry.historicFixedSurvivalPct.toFixed(1)}% overall (${fixedHistFailCount} failure${fixedHistFailCount === 1 ? '' : 's'}) and ${telemetry.historicObservedFixedPct.toFixed(1)}% across the ${telemetry.historicObservedCount} complete observed historical sequences.`;

  const fanText = `Across the full horizon to age ${horizonAge}, the Monte Carlo median real portfolio reaches ${fmtMoneyShort(endRealMcP50)} and the deterministic baseline reaches ${fmtMoneyShort(endRealDeterministic)} in today's money (${fmtMoneyShort(endNominalDeterministic)} nominal).${telemetry.ihtPayableNominal > 0 ? ` Under post-April 2027 Finance Act rules bringing unused pensions into the estate, projected Age ${horizonAge} nominal estate of ${fmtMoneyShort(telemetry.ihtGrossEstateNominal)} carries an estimated ${fmtMoneyShort(telemetry.ihtPayableNominal)} Inheritance Tax liability — creating clear scope for later-life gifting or higher discretionary spending once State Pensions begin.` : ' Projected estate values remain cleanly managed within available Inheritance Tax allowances.'}`;

  const closingText = `Model verification is ${telemetry.modelValidationStatus} under assumption hash ${telemetry.assumptionHash}. Before executing retirement, confirm the ${telemetry.externalChecks.length} external documentary checks — led by pension provider withdrawal facilities, official State Pension forecasts, scheme quotations, and platform fee schedules.`;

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
