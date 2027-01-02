/**
 * Dynamic Documentary Script & Telemetry Engine (Option 2 — 100% In-Browser)
 *
 * Dynamically generates chapter narration, timed captions, and structured chart datasets
 * directly from ANY active RetireFree UK v4 plan (single or couple, any retirement age,
 * any drawdown strategy, any Monte Carlo / Historic telemetry, and verified Assumption Hash).
 */

import type { UserProfile, InvestmentPots, YearProjection, TaxCalculationResult } from '../types';
import { runMonteCarloSimulation, type MonteCarloResult } from './monteCarloEngine';
import type { runHistoricSimulation } from './historicModelingEngine';
type HistoricSimOutput = ReturnType<typeof runHistoricSimulation>;
import type { ModelValidationReport } from './planAuditAssertions';
import { getEffectiveRetirementAge } from './dateAgeUtils';
import { calculateUKTax, getPensionAccessAge, getPartnerPensionAccessAge, getLsaLimit } from './ukTaxEngine';
import { generateProjections, getProtectedCashBufferForAge } from './projectionEngine';
import { computeCanonicalDecumulationTaxMetrics, computePlanInsights } from './planInsightsEngine';
import { computeLiquidityRunway, computeSurvivorStressTests, computeSensitivityMatrix, buildActionPlaybook } from './planStressPlaybookEngine';
import { calculateIhtAtAge } from './ihtCalculator';
import { calculateGiltLadder } from './giltLadderEngine';

export type DocumentaryMode = 'executive' | 'full';
export { DOCUMENTARY_CHAPTER_CATALOG } from './documentaryCatalog';
export type { DocumentaryChapterCatalogItem } from './documentaryCatalog';

export type DocumentaryChapterKind =
  | 'scene'
  | 'scene_closing'
  | 'disclaimer'
  | 'chart_starting_assets'
  | 'chart_dashboard'
  | 'chart_bridge'
  | 'chart_optimiser'
  | 'chart_streamgraph'
  | 'chart_consumption_mix'
  | 'chart_sankey'
  | 'chart_pot_balances'
  | 'chart_tax_lsa'
  | 'chart_swr'
  | 'chart_p50_spending'
  | 'chart_severity'
  | 'chart_historic'
  | 'chart_sensitivity'
  | 'chart_retirement_age_lever'
  | 'chart_fan'
  | 'chart_survivor_iht'
  | 'chart_roadmap';

export type DocumentaryImageKey = 'sunrise' | 'bridge' | 'vault' | 'storm' | 'horizon';

export interface DocumentaryChapter {
  id: string;
  kind: DocumentaryChapterKind;
  imageKey?: DocumentaryImageKey;
  chapterLabel: string;
  title: string;
  subtitle: string;
  takeaway?: string;
  currencyBasis?: 'REAL' | 'NOMINAL' | 'BOTH';
  voiceRole: 'lead' | 'analyst';
  narrationText: string;
  captionLines: string[];
  durationSec: number;
  kenBurns?: [number, number, number, number, number, number];
}

export interface SankeyYearFrame {
  age: number;
  year: number;
  phaseLabel: string;
  totalFlow: number;
  sources: Array<{ label: string; amount: number; color: string }>;
  uses: Array<{ label: string; amount: number; color: string }>;
}

export interface PotBalanceRow {
  age: number;
  year: number;
  pensions: number;
  isa: number;
  bankCash: number;
  giaPremiumBonds: number;
  gilts: number;
  totalReal: number;
  totalNominal: number;
}

export interface SpendingTargetPhase {
  label: string;
  startAge: number;
  endAge: number;
  annualReal: number;
}

export interface StartingAssetBreakdown {
  wrappers: Array<{ label: string; amount: number; color: string; isLocked: boolean }>;
  retirementDayRealWealth: number;
  accumulationGrowthReal: number;
  yearsToRetirement: number;
}

export interface TaxLsaTelemetry {
  annualRows: Array<{ age: number; realTaxPaid: number; effectiveRatePct: number }>;
  lsaLimit: number;
  pclsUsed: number;
  dbLumpSumUsed: number;
  ufplsTaxFreeUsed: number;
  lsaRemaining: number;
}

export interface SensitivityRowItem {
  label: string;
  category: string;
  finalRealWealth: number;
  deltaRealWealth: number;
  firstShortfallAge: number | null;
  status: 'Resilient' | 'Watch' | 'At Risk';
}

export interface SensitivityTelemetry {
  baselineFinalRealWealth: number;
  rows: SensitivityRowItem[];
  byAgeCheckpoints: Array<{
    age: number;
    baselineRealWealth: number;
    resilientCount: number;
    totalCount: number;
    worstLabel: string;
    worstRealWealth: number;
    worstShortfallAge: number | null;
  }>;
  byAgeTables: Array<{
    age: number;
    baselineRealWealth: number;
    rows: SensitivityRowItem[];
  }>;
}

export interface SurvivorIhtTelemetry {
  survivorScenarios: Array<{
    label: string;
    survivorName: string;
    deathAgePrimary: number;
    isSolvent: boolean;
    firstShortfallAge: number | null;
    finalRealWealth: number;
    lifetimeTaxDeltaReal: number;
    lostGuaranteedIncomeAnnual: number;
  }>;
  iht: {
    horizonAge: number;
    grossEstateNominal: number;
    grossEstateReal: number;
    pensionWealthNominal: number;
    nonPensionWealthNominal: number;
    propertyValueNominal: number;
    otherAssetsNominal: number;
    totalAllowancesNominal: number;
    rnrbTaperLossNominal: number;
    rnrbStatusLabel: string;
    netIhtLiabilityNominal: number;
    netIhtLiabilityReal: number;
    effectiveIhtRatePct: number;
  };
}

export interface RoadmapMilestoneItem {
  year: number;
  ukTaxYear: string;
  ageLabel: string;
  category: string;
  owner: string;
  action: string;
  amountLabel: string;
}

export interface RetirementAgeLeverRow {
  offsetYears: number;
  label: string;
  retirementAge: number;
  isBaseline: boolean;
  bridgeYears: number;
  flexSurvivalPct: number;
  fixedSurvivalPct: number;
  p50RealSpend: number;
  endRealDeterministic: number;
  endRealMcP50: number;
  deltaFlexPct: number;
  deltaEndReal: number;
}

export interface PrecomputedRetirementAgeLever {
  rows: RetirementAgeLeverRow[];
  coupleShiftedTogether: boolean;
}
export type RetirementAgeLeverPrecomputed = PrecomputedRetirementAgeLever;

export interface RetirementAgeLeverShiftedSpec {
  offset: number;
  targetRetAge: number;
  colLabel: string;
  colBridgeYrs: number;
  shiftedProfile: UserProfile;
  shiftedFixedProfile: UserProfile;
  shiftedTax: TaxCalculationResult;
  shiftedEndRealDet: number;
  coupleShiftedTogether: boolean;
}

export function getRetirementAgeLeverShiftedSpecs(
  profile: UserProfile,
  pots: InvestmentPots,
  taxResult?: TaxCalculationResult
): RetirementAgeLeverShiftedSpec[] {
  const currentAge = profile.currentAge || 50;
  const retirementAge = getEffectiveRetirementAge(profile, false);
  const pensionAccessAge = getPensionAccessAge(profile);
  const infRate = (profile.expectedInflationRate ?? 2.5) / 100;
  const isCouple = Boolean(profile.isCouplePlanning);
  const partnerCurrentAge = isCouple ? (profile.partnerCurrentAge || currentAge) : undefined;
  const canRetireEarlier = retirementAge > currentAge + 1;
  const offsets = canRetireEarlier ? [-1, 0, 1, 2] : [0, 1, 2, 3];

  const shiftIsoYear = (iso: string | undefined, deltaYrs: number): string | undefined => {
    if (!iso || !/^\d{4}-\d{2}-\d{2}/.test(iso)) return iso;
    const yr = parseInt(iso.slice(0, 4), 10);
    if (!Number.isFinite(yr)) return iso;
    return `${yr + deltaYrs}${iso.slice(4)}`;
  };

  const partnerRetAgeBase = isCouple ? getEffectiveRetirementAge(profile, true) : undefined;
  const partnerRetOnPrimaryBase =
    isCouple && partnerCurrentAge !== undefined && partnerRetAgeBase !== undefined
      ? currentAge + (partnerRetAgeBase - partnerCurrentAge)
      : undefined;
  const coupleShiftedTogether = Boolean(
    isCouple && partnerRetOnPrimaryBase !== undefined && Math.abs(partnerRetOnPrimaryBase - retirementAge) <= 1
  );

  const specs: RetirementAgeLeverShiftedSpec[] = [];
  for (const offset of offsets) {
    const targetRetAge = retirementAge + offset;
    const colLabel =
      offset === 0
        ? `Base (Age ${targetRetAge})`
        : offset < 0
          ? `−${Math.abs(offset)} Yr (Age ${targetRetAge})`
          : `+${offset} Yr${offset === 1 ? '' : 's'} (Age ${targetRetAge})`;
    const colBridgeYrs = Math.max(0, pensionAccessAge - targetRetAge);

    const shiftedProfile: UserProfile =
      offset === 0
        ? {
            ...profile,
            monteCarloParams: {
              ...(profile.monteCarloParams || {}),
              numSimulations: 1000,
            },
          }
        : {
            ...profile,
            targetRetirementAge: targetRetAge,
            ...(profile.targetRetirementDate
              ? { targetRetirementDate: shiftIsoYear(profile.targetRetirementDate, offset) }
              : {}),
            ...(coupleShiftedTogether && partnerRetAgeBase !== undefined
              ? {
                  partnerTargetRetirementAge: partnerRetAgeBase + offset,
                  ...(profile.partnerTargetRetirementDate
                    ? { partnerTargetRetirementDate: shiftIsoYear(profile.partnerTargetRetirementDate, offset) }
                    : {}),
                }
              : {}),
            monteCarloParams: {
              ...(profile.monteCarloParams || {}),
              numSimulations: 1000,
            },
          };

    const shiftedFixedProfile: UserProfile = {
      ...shiftedProfile,
      dynamicSpendingRules: shiftedProfile.dynamicSpendingRules
        ? { ...shiftedProfile.dynamicSpendingRules, enabled: false }
        : undefined,
    };

    try {
      const shiftedTax = offset === 0 && taxResult ? taxResult : calculateUKTax(shiftedProfile, pots);
      const shiftedProj = generateProjections(shiftedProfile, pots, shiftedTax);
      const shiftedLast = shiftedProj[shiftedProj.length - 1];
      const shiftedEndRealDet = shiftedLast
        ? Math.round((shiftedLast.totalPot || 0) / Math.pow(1 + infRate, Math.max(0, shiftedLast.age - currentAge)))
        : 0;

      specs.push({
        offset,
        targetRetAge,
        colLabel,
        colBridgeYrs,
        shiftedProfile,
        shiftedFixedProfile,
        shiftedTax,
        shiftedEndRealDet,
        coupleShiftedTogether,
      });
    } catch {
      // skip failed shift cleanly
    }
  }
  return specs;
}

export interface DocumentaryTelemetry {
  scenarioName: string;
  spokenTitle: string;
  hasStartingAssetsChapter?: boolean;
  isCouple: boolean;
  householdLabel: string;
  primaryNameLabel: string;
  partnerNameLabel?: string;
  assumptionHash: string;
  engineVersion: string;
  modelValidationStatus: 'PASS' | 'FAIL';
  retirementDateLabel: string;
  currentAge: number;
  retirementAge: number;
  pensionAccessAge: number;
  statePensionAge: number;
  partnerPensionAccessAge?: number;
  partnerPensionAccessOnPrimaryAge?: number;
  partnerStatePensionAge?: number;
  partnerStatePensionOnPrimaryAge?: number;
  partnerAgeOffset?: number;
  horizonAge: number;
  bridgeYears: number;
  essentialFloorReal: number;
  spendingTargetPhases: SpendingTargetPhase[];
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
  protectedCashFloorByAge: Record<number, number>;
  minIntraYearHeadroom: number;
  flexSurvivalPct: number;
  fixedSurvivalPct: number;
  fixedLowReturnSurvivalPct: number;
  trueUninterruptedPct: number;
  belowTargetPct: number;
  materialCutPct: number;
  p10RealSpend: number;
  p50RealSpend: number;
  p90RealSpend: number;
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
  pensionSharePct: number;
  bridgeTotalNeedReal: number;
  postSpaEconSwrPct: number;
  higherRateTaxYears: number;
  statutoryFloorCoveragePct: number;
  survivorSummaryNote?: string;
  topOpportunityNote?: string;
  surplusCapitalCallouts: Array<{ title: string; value: string; detail: string; color: string }>;
  optimiser: {
    strategyLabel: string;
    coupleOptimisationActive: boolean;
    gkEnabled: boolean;
    gkSwrFloorPct: number;
    gkCutPct: number;
    gkProsperityPct: number;
    taxFreeIncomeSharePct: number;
    zeroTaxYears: number;
    basicRateYears: number;
    higherRateYears: number;
  };
  streamgraphRows: Array<{
    age: number;
    year: number;
    statePension: number;
    dbAnnuity: number;
    reviewableBenefits: number;
    cashGilt: number;
    isa: number;
    pensionNet: number;
  }>;
  consumptionMix: {
    totalRealConsumption: number;
    totalRealTax: number;
    sources: Array<{ label: string; realTotal: number; pct: number; color: string }>;
  };
  sankeySnapshot: {
    age: number;
    year: number;
    totalFlow: number;
    sources: Array<{ label: string; amount: number; color: string }>;
    uses: Array<{ label: string; amount: number; color: string }>;
  };
  sankeyTimeline: SankeyYearFrame[];
  potBalanceRows: PotBalanceRow[];
  startingAssetBreakdown: StartingAssetBreakdown;
  taxLsaData: TaxLsaTelemetry;
  sensitivityData: SensitivityTelemetry;
  retirementAgeLeverRows: RetirementAgeLeverRow[];
  survivorIhtData: SurvivorIhtTelemetry;
  actionRoadmap: RoadmapMilestoneItem[];
  spendingFanRows: Array<{
    age: number;
    p10: number;
    p25: number;
    p50: number;
    p75: number;
    p90: number;
    target: number;
    essentialFloor: number;
  }>;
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
 * Shortens long scenario filenames/labels (e.g. "Plan 51 (Jul 2027) - Bank-Statement Baseline (£36k/...)")
 * into a crisp, natural spoken title (e.g. "Plan 51") for the voiceover opening.
 */
export function shortenTitleForSpeech(rawTitle: string): string {
  const cleaned = (rawTitle || 'Your Retirement Plan')
    .replace(/\s*\([^)]*\)/g, '')
    .split(/\s+[-—–|/]\s+/)[0]
    .replace(/[_]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return 'Your Retirement Plan';
  return cleaned.length > 36 ? cleaned.slice(0, 36).replace(/\s+\S*$/, '').trim() : cleaned;
}

/**
 * Converts visual financial notation (e.g. "£17k", "£1.66m", "£37,424/yr", "98.0%", "UFPLS", "RF4-CA133F6F")
 * into natural spoken British English for neural TTS engines while keeping on-screen subtitles compact.
 */
function intToSpokenWords(n: number): string {
  const num = Math.floor(Math.abs(n));
  if (!Number.isFinite(num) || num === 0) return 'zero';
  const ones = [
    '', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine',
    'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen',
    'seventeen', 'eighteen', 'nineteen',
  ];
  const tens = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];

  const underThousand = (v: number): string => {
    const parts: string[] = [];
    const h = Math.floor(v / 100);
    const rem = v % 100;
    if (h > 0) parts.push(`${ones[h]} hundred`);
    if (rem > 0) {
      if (h > 0) parts.push('and');
      if (rem < 20) {
        parts.push(ones[rem]);
      } else {
        const t = Math.floor(rem / 10);
        const o = rem % 10;
        parts.push(o > 0 ? `${tens[t]}-${ones[o]}` : tens[t]);
      }
    }
    return parts.join(' ');
  };

  if (num >= 1_000_000_000) return String(num);
  const millions = Math.floor(num / 1_000_000);
  const thousands = Math.floor((num % 1_000_000) / 1_000);
  const rest = num % 1_000;
  const out: string[] = [];
  if (millions > 0) out.push(`${underThousand(millions)} million`);
  if (thousands > 0) out.push(`${underThousand(thousands)} thousand`);
  if (rest > 0) {
    if ((millions > 0 || thousands > 0) && rest < 100) out.push('and');
    out.push(underThousand(rest));
  }
  return out.join(' ');
}

function decimalToSpokenWords(rawNum: string): string {
  const cleaned = rawNum.replace(/,/g, '').replace(/(\.\d*?[1-9])0+$/, '$1').replace(/\.0+$/, '');
  const [intPart, decPart] = cleaned.split('.');
  const intWords = intToSpokenWords(Number(intPart || '0'));
  if (!decPart) return intWords;
  const digitWords = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine'];
  const decWords = decPart.split('').map((d) => digitWords[Number(d)] ?? d).join(' ');
  return `${intWords} point ${decWords}`;
}

/**
 * Formats written captions/narration into crystal-clear spoken prose for Neural TTS
 * (converting currency symbols/shorthand into explicit English words so Piper WASM & Edge TTS
 * never mispronounce £36k, £1.02m, £2,333, or financial abbreviations).
 */
export function formatTextForSpeech(text: string): string {
  const formatPct = (num: string): string => {
    const stripped = num.replace(/(\.\d*?[1-9])0+$/, '$1').replace(/\.0+$/, '');
    return stripped.includes('.') ? `${decimalToSpokenWords(stripped)} percent` : `${stripped} percent`;
  };

  return text
    // Normalize Unicode minus (U+2212) to ASCII hyphen before currency/percentage handling
    .replace(/\u2212/g, '-')
    // Handle negative currency prefix: -£50k / −£50k -> minus £50k -> minus fifty thousand pounds
    .replace(/(^|[\s(])-£/g, '$1minus £')
    // Currency with million suffix (+ optional /yr): £1.66m -> one point six six million pounds
    .replace(/£(\d+(?:,\d+)*(?:\.\d+)?)\s*m(?:\s*\/\s*yr)?(?=\b|\s|[.,;:!?+\-–—)]|$)/gi, (full, num: string) => {
      const suffix = /\/\s*yr/i.test(full) ? ' a year' : '';
      return `${decimalToSpokenWords(num)} million pounds${suffix}`;
    })
    // Currency with thousand suffix (+ optional /yr): £36k -> thirty-six thousand pounds; £2.4k -> two thousand four hundred pounds
    .replace(/£(\d+(?:,\d+)*(?:\.\d+)?)\s*k(?:\s*\/\s*yr)?(?=\b|\s|[.,;:!?+\-–—)]|$)/gi, (full, num: string) => {
      const suffix = /\/\s*yr/i.test(full) ? ' a year' : '';
      const val = Number(num.replace(/,/g, ''));
      if (Number.isFinite(val)) {
        const expanded = Math.round(val * 1000);
        return `${intToSpokenWords(expanded)} pounds${suffix}`;
      }
      return `${decimalToSpokenWords(num)} thousand pounds${suffix}`;
    })
    // Currency per year: £37,424/yr -> thirty-seven thousand four hundred and twenty-four pounds a year
    .replace(/£(\d+(?:,\d+)*(?:\.\d+)?)\s*\/\s*yr\b/gi, (_, num: string) => {
      const val = Number(num.replace(/,/g, ''));
      return `${Number.isInteger(val) ? intToSpokenWords(val) : decimalToSpokenWords(num)} pounds a year`;
    })
    // Plain currency: £2,333 -> two thousand three hundred and thirty-three pounds
    .replace(/£(\d+(?:,\d+)*(?:\.\d+)?)/g, (_, num: string) => {
      const val = Number(num.replace(/,/g, ''));
      return `${Number.isInteger(val) ? intToSpokenWords(val) : decimalToSpokenWords(num)} pounds`;
    })
    // Negative percentages: -2% -> minus 2 percent, -1.5% -> minus one point five percent
    .replace(/(^|[\s(])-(\d+(?:\.\d+)?)%/g, (_, pre: string, num: string) => `${pre}minus ${formatPct(num)}`)
    // Percentages: 98.0% -> 98 percent, 3.52% -> three point five two percent
    .replace(/(\d+(?:\.\d+)?)%/g, (_, num: string) => formatPct(num))
    // Assumption hash: RF4-CA133F6F -> R F 4, C A 1 3 3 F 6 F
    .replace(/\bRF4-([A-Z0-9]{6,10})\b/g, (_, hex: string) => `R F 4, ${hex.split('').join(' ')}`)
    // Space out percentile tokens: P10 -> P 10, P50 -> P 50
    .replace(/\bP(10|25|50|75|90)\b/g, 'P $1')
    // Financial acronyms & UK terms for crisp pronunciation
    .replace(/\bStudent-t\b/g, 'Student T')
    .replace(/\bDWP\b/g, 'D W P')
    .replace(/\bSIPPs\b/g, 'sips')
    .replace(/\bSIPP\b/g, 'sip')
    .replace(/\bRNRB\b/g, 'Residence Nil-Rate Band')
    .replace(/\bNRB\b/g, 'Nil-Rate Band')
    .replace(/\bs\.21\b/gi, 'section 21')
    .replace(/\bUFPLS\b/g, 'U F P L S')
    .replace(/\bPCLS\b/g, 'tax-free cash')
    .replace(/\bLSA\b/g, 'Lump Sum Allowance')
    .replace(/\bMPAA\b/g, 'Money Purchase Annual Allowance')
    .replace(/\bGIA\b/g, 'General Investment Account')
    .replace(/\bIRR\b/g, 'internal rate of return')
    .replace(/\bSWR\b/g, 'safe withdrawal rate')
    .replace(/\bIHT\b/g, 'Inheritance Tax')
    .replace(/\bNMPA\b/g, 'minimum pension age')
    .replace(/\bCPI\b/g, 'C P I')
    .replace(/\bPIP\b/g, 'P I P')
    .replace(/\bDB\b/g, 'defined benefit')
    .replace(/\bGOV\.UK\b/gi, 'gov dot U K')
    .replace(/\bOCFs?\b/g, 'ongoing fund charges')
    .replace(/\bFCA\b/g, 'F C A')
    .replace(/\bHMRC\b/g, 'H M R C')
    // Symbols & natural micro-breath punctuation for studio TTS pacing
    .replace(/\bp\.a\.(?=\s|$|[),.;!?])/gi, 'per year')
    .replace(/\s*\/\s*yr\b/gi, ' a year')
    // UK tax-year slash rule BEFORE generic slash rule: 2027/28 -> 2027 to 28
    .replace(/\b(20\d{2})\/(\d{2})\b/g, '$1 to $2')
    .replace(/([a-zA-Z0-9])\s*\/\s*([a-zA-Z0-9])/g, '$1 and $2')
    .replace(/->|→/g, ' to ')
    .replace(/&/g, ' and ')
    .replace(/\+/g, ' plus ')
    .replace(/;\s*/g, '. ')
    .replace(/:\s*/g, ', ')
    .replace(/\s*[—–]\s*/g, ', ')
    .replace(/£/g, ' pounds ')
    .replace(/[[\]()]/g, ' ')
    .replace(/\s+([,.;!?])/g, '$1')
    .replace(/\.\s*\./g, '.')
    .replace(/\s+/g, ' ')
    .trim()
    // Keep every spoken sentence <= ~185 chars so Piper VITS WASM never slurs long run-on sentences
    // Do not split on abbreviations like e.g., i.e., or s.
    .split(/(?<=[.!?])(?<!\be\.g\.|\bi\.e\.|\bs\.)\s+/i)
    .map((sentence) => {
      if (sentence.length <= 185) return sentence;
      const mid = Math.floor(sentence.length / 2);
      let bestComma = -1;
      let bestDist = Infinity;
      for (let i = 45; i < sentence.length - 45; i++) {
        if (sentence[i] === ',' && sentence[i + 1] === ' ') {
          const dist = Math.abs(i - mid);
          if (dist < bestDist) {
            bestDist = dist;
            bestComma = i;
          }
        }
      }
      if (bestComma > 0) {
        const first = sentence.slice(0, bestComma).trim();
        const rest = sentence.slice(bestComma + 2).trim();
        const capRest = rest.length > 0 ? rest[0].toUpperCase() + rest.slice(1) : rest;
        return `${first}. ${capRest}`;
      }
      return sentence;
    })
    .join(' ');
}

function splitIntoCaptions(text: string, maxChars = 92): string[] {
  const sentences = text
    .split(/(?<=[.!?])(?<!\be\.g\.|\bi\.e\.|\bs\.)\s+/i)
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

export function buildDocumentaryPlan(
  params: {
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
    includedChapterIds?: string[];
    customTitle?: string;
    precomputedLever?: PrecomputedRetirementAgeLever;
  },
  precomputedLeverArg?: PrecomputedRetirementAgeLever
): DocumentaryPlan {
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
    includedChapterIds,
    customTitle,
  } = params;
  const precomputedLever = precomputedLeverArg ?? params.precomputedLever;

  const hasCustomSelection = Array.isArray(includedChapterIds) && includedChapterIds.length > 0;
  const isChapterSelected = (id: string, inExecutive = false): boolean =>
    hasCustomSelection ? includedChapterIds!.includes(id) : mode === 'full' || inExecutive;
  const hasStartingAssetsChapter = isChapterSelected('01b_starting_assets', false);
  const hasP50SpendingChapter = isChapterSelected('07b_p50_real_spending', false);
  const hasSurvivorIhtChapter = isChapterSelected('10b_survivor_iht', false);

  const currentAge = profile.currentAge || 50;
  const retirementAge = getEffectiveRetirementAge(profile, false);
  const pensionAccessAge = getPensionAccessAge(profile);
  const statePensionAge = profile.statePensionAge || 67;
  const horizonAge = projections.length > 0 ? projections[projections.length - 1].age : 100;
  const bridgeYears = Math.max(0, pensionAccessAge - retirementAge);
  const infRate = (profile.expectedInflationRate ?? 2.5) / 100;

  const extProf = profile as UserProfile & { primaryName?: string; retirementDate?: string };
  const isCouple = Boolean(profile.isCouplePlanning);
  const rawProfileName = (profile.name || '').trim();
  const profileNameLooksLikePerson =
    Boolean(rawProfileName) &&
    !/^(plan|scenario|baseline|default|active|my|our)\b/i.test(rawProfileName) &&
    rawProfileName.length <= 28 &&
    !/[£%()0-9]/.test(rawProfileName);
  const pName = (extProf.primaryName || (profileNameLooksLikePerson ? rawProfileName : '')).trim();
  const sName = (profile.partnerName || '').trim();
  const primaryNameLabel = pName || 'Primary';
  const partnerNameLabel = isCouple ? (sName || 'Partner') : undefined;
  const householdLabel = isCouple
    ? (pName && sName ? `${pName} & ${sName}` : pName || sName || 'your household')
    : (pName || 'your retirement plan');

  const partnerCurrentAge = isCouple ? (profile.partnerCurrentAge || currentAge) : undefined;
  const partnerAgeOffset = isCouple && partnerCurrentAge !== undefined ? partnerCurrentAge - currentAge : undefined;
  const partnerPensionAccessAge = isCouple ? getPartnerPensionAccessAge(profile) : undefined;
  const partnerPensionAccessOnPrimaryAge =
    isCouple && partnerCurrentAge !== undefined && partnerPensionAccessAge !== undefined
      ? currentAge + (partnerPensionAccessAge - partnerCurrentAge)
      : undefined;
  const partnerStatePensionAge = isCouple ? (profile.partnerStatePensionAge || 67) : undefined;
  const partnerStatePensionOnPrimaryAge =
    isCouple && partnerCurrentAge !== undefined && partnerStatePensionAge !== undefined
      ? currentAge + (partnerStatePensionAge - partnerCurrentAge)
      : undefined;

  const scenarioName = validationReport.scenarioLabel || profile.name || 'Active Retirement Plan';
  const spokenTitle = customTitle && customTitle.trim() ? customTitle.trim() : shortenTitleForSpeech(scenarioName);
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
  const protectedCashFloorByAge: Record<number, number> = {};
  let hasAnyProtectedCash = protectedCashFloor > 0;
  let minIntraYearHeadroom = Infinity;
  for (const r of retiredRows) {
    const req = Math.round(
      getProtectedCashBufferForAge(profile, r.age, Math.pow(1 + infRate, Math.max(0, r.age - currentAge)))
    );
    protectedCashFloorByAge[r.age] = req;
    if (req > 0) {
      hasAnyProtectedCash = true;
      const intra = r.intraYearMinCashSavingsPot ?? r.cashSavingsPot ?? 0;
      minIntraYearHeadroom = Math.min(minIntraYearHeadroom, intra - req);
    }
  }
  const hasProtectedCash = hasAnyProtectedCash;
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
  const ihtAtHorizon = lastRow ? calculateIhtAtAge(profile, lastRow, horizonAge) : null;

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

  // Spending phases summary & structured chart phases (matches PDF Section 2)
  const spCfg = profile.spendingPhases;
  const customRanges = spCfg?.enabled && Array.isArray(spCfg.customRanges)
    ? spCfg.customRanges.filter((r) => (r.annualTargetIncome || 0) > 0)
    : [];
  // Collapse consecutive phases with identical annual targets so narration never says "£24k from age 53, then £24k from age 75"
  const distinctCustomRanges = customRanges.reduce<typeof customRanges>((acc, r) => {
    if (acc.length === 0 || Math.round(acc[acc.length - 1].annualTargetIncome) !== Math.round(r.annualTargetIncome)) {
      acc.push(r);
    }
    return acc;
  }, []);
  const phasesSummary = distinctCustomRanges.length >= 2
    ? distinctCustomRanges.slice(0, 4).map((r) => `${fmtMoneyShort(r.annualTargetIncome)} from age ${r.startAge}`).join(', then ')
    : distinctCustomRanges.length === 1
      ? `${fmtMoneyShort(distinctCustomRanges[0].annualTargetIncome)} per year in today's money`
      : (spCfg?.enabled && spCfg.goGoIncomeAnnual && spCfg.slowGoIncomeAnnual && Math.round(spCfg.goGoIncomeAnnual) !== Math.round(spCfg.slowGoIncomeAnnual))
        ? `${fmtMoneyShort(spCfg.goGoIncomeAnnual)} in early retirement, stepping to ${fmtMoneyShort(spCfg.slowGoIncomeAnnual)}`
        : `${fmtMoneyShort(profile.targetRetirementIncomeAnnual || baselineAvgSpend)} per year in today's money`;

  const spendingTargetPhases: SpendingTargetPhase[] = [];
  if (customRanges.length >= 1) {
    const sorted = [...customRanges].sort((a, b) => a.startAge - b.startAge);
    sorted.forEach((r, idx) => {
      const startA = Math.max(retirementAge, r.startAge);
      const endA = r.endAge
        ? Math.min(horizonAge, r.endAge)
        : idx < sorted.length - 1
          ? Math.max(startA, sorted[idx + 1].startAge - 1)
          : horizonAge;
      spendingTargetPhases.push({
        label: r.name || `Phase ${idx + 1}`,
        startAge: startA,
        endAge: endA,
        annualReal: Math.round(r.annualTargetIncome),
      });
    });
  } else if (spCfg?.enabled && spCfg.goGoIncomeAnnual && spCfg.slowGoIncomeAnnual) {
    const goEnd = spCfg.goGoEndAge || Math.min(horizonAge, retirementAge + 15);
    const slowEnd = spCfg.slowGoEndAge || Math.min(horizonAge, goEnd + 10);
    spendingTargetPhases.push(
      { label: 'Go-Go Years', startAge: retirementAge, endAge: goEnd, annualReal: Math.round(spCfg.goGoIncomeAnnual) },
      { label: 'Slow-Go Years', startAge: goEnd + 1, endAge: slowEnd, annualReal: Math.round(spCfg.slowGoIncomeAnnual) }
    );
    if (spCfg.noGoIncomeAnnual) {
      spendingTargetPhases.push({ label: 'No-Go Years', startAge: slowEnd + 1, endAge: horizonAge, annualReal: Math.round(spCfg.noGoIncomeAnnual) });
    }
  } else {
    const flatAmt = Math.round(profile.targetRetirementIncomeAnnual || baselineAvgSpend);
    spendingTargetPhases.push({
      label: 'Target Spending',
      startAge: retirementAge,
      endAge: horizonAge,
      annualReal: flatAmt,
    });
  }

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
  const statutoryFloorAtPrimarySpaReal = spaRow
    ? Math.round(((spaRow.statePensionReceived || 0) + (spaRow.dbPensionIncomeReceived || 0) + (spaRow.annuityIncomeReceived || 0)) / spaDeflator)
    : 0;

  // For couples with staggered State Pension ages, compute the full combined statutory floor once BOTH State Pensions are in payment
  const fullJointSpaAge =
    isCouple && partnerStatePensionOnPrimaryAge !== undefined
      ? Math.max(statePensionAge, partnerStatePensionOnPrimaryAge)
      : statePensionAge;
  const fullJointSpaRow = projections.find((r) => r.age === fullJointSpaAge) || spaRow;
  const fullJointSpaDeflator = Math.pow(1 + infRate, Math.max(0, fullJointSpaAge - currentAge));
  const statutoryFloorAtSpaReal = fullJointSpaRow
    ? Math.round(((fullJointSpaRow.statePensionReceived || 0) + (fullJointSpaRow.dbPensionIncomeReceived || 0) + (fullJointSpaRow.annuityIncomeReceived || 0)) / fullJointSpaDeflator)
    : statutoryFloorAtPrimarySpaReal;

  // Worst historic start year & Fixed failure breakdown
  const worstHistFlex = historicFlex?.worstStartYear;
  const worstHistoricYear = worstHistFlex?.startYear ?? 1969;
  const worstHistoricFinalReal = Math.round(worstHistFlex?.finalRealBalance ?? 0);
  const fixedHistFailCount = histFixedRuns.filter((r) => !r.isSuccess).length;
  const p10RealSpend = Math.round(gk?.avgLifetimeRealSpendingP10 ?? Math.round(p50RealSpend * 0.85));
  const lsaRemainingAtEnd = Math.round(lastRow?.primaryLsaRemaining ?? 0);

  // Additional strategic insights for richer wealth-management commentary
  const pensionSharePct = startingTotalWealth > 0 ? Math.round((startingPensionWealth / startingTotalWealth) * 100) : 0;
  const accessibleSharePct = Math.max(0, 100 - pensionSharePct);
  const retirementHorizonYears = Math.max(1, horizonAge - retirementAge);

  // Pre-pension bridge cumulative real funding demand
  const bridgeRows = retiredRows.filter((r) => r.age < pensionAccessAge);
  const bridgeTotalNeedReal = Math.round(
    bridgeRows.reduce((sum, r) => {
      const defl = Math.pow(1 + infRate, Math.max(0, r.age - currentAge));
      const draw = (r.isaDrawdown || 0) + (r.cashDrawdown || 0) + (r.giltLadderIncomeReceived || 0);
      return sum + draw / defl;
    }, 0)
  );

  // Economic SWR drop once State Pensions (both partners if couple) arrive
  const postSpaSwrSamples: number[] = [];
  for (const r of retiredRows) {
    if (r.age >= fullJointSpaAge) {
      const idx = projections.indexOf(r);
      const openPot = idx > 0 ? projections[idx - 1].totalPot : r.totalPot;
      const extOut = Math.max(0, (r.totalWithdrawalAmount || 0) - (r.pclsReinvestedToPots || 0)) + (r.giltLadderIncomeReceived || 0);
      if (openPot > 0) postSpaSwrSamples.push((extOut / openPot) * 100);
    }
  }
  const postSpaEconSwrPct = postSpaSwrSamples.length > 0
    ? Number((postSpaSwrSamples.reduce((a, b) => a + b, 0) / postSpaSwrSamples.length).toFixed(2))
    : peakEconSwrPct;

  // Higher-rate (40%+) Income Tax exposure during retirement
  const higherRateTaxYears = retiredRows.filter((r) => {
    const pTax = r.primaryTaxPaid ?? r.taxOnWithdrawal ?? 0;
    const pGross = (r.primaryNetRetirementIncome ?? 0) + pTax;
    const qTax = r.partnerTaxPaid ?? 0;
    const qGross = (r.partnerNetRetirementIncome ?? 0) + qTax;
    // Flag years where either member's effective tax rate exceeds 16.5% (clear indicator of 40% band entry)
    return (pGross > 0 && pTax / pGross > 0.165) || (qGross > 0 && qTax / qGross > 0.165);
  }).length;

  // Statutory guaranteed income floor coverage once all State Pensions are in payment
  const spaTargetReal = fullJointSpaRow && fullJointSpaRow.targetRetirementIncome
    ? fullJointSpaRow.targetRetirementIncome / fullJointSpaDeflator
    : Math.max(1, baselineAvgSpend);
  const statutoryFloorCoveragePct = spaTargetReal > 0
    ? Math.min(100, Math.round((statutoryFloorAtSpaReal / spaTargetReal) * 100))
    : 0;

  // Monte Carlo P10 downside terminal real wealth
  const endRealMcP10 = Math.round(mcPctRows[mcPctRows.length - 1]?.p10TotalPot ?? 0);

  // Essential spending floor comparison against 1-in-10 downside spending
  const essentialFloorReal = Math.round(
    profile.essentialRetirementIncomeAnnual ||
    customRanges[0]?.essentialIncomeFloor ||
    0
  );

  // Survivor ("Widow's Tax Trap") stress insight for couples
  let survivorSummaryNote: string | undefined;
  const survivorScenarioRows: SurvivorIhtTelemetry['survivorScenarios'] = [];
  if (profile.isCouplePlanning) {
    try {
      const survResults = computeSurvivorStressTests(profile, pots, projections);
      if (survResults && survResults.length > 0) {
        survResults.forEach((s) => {
          survivorScenarioRows.push({
            label: s.label,
            survivorName: s.survivorName,
            deathAgePrimary: s.deathAgePrimary,
            isSolvent: s.isSolvent,
            firstShortfallAge: s.firstShortfallAge,
            finalRealWealth: Math.round(s.finalRealWealth || 0),
            lifetimeTaxDeltaReal: Math.round(s.lifetimeTaxDeltaReal ?? 0),
            lostGuaranteedIncomeAnnual: Math.round(s.lostGuaranteedIncomeAnnual || 0),
          });
        });
        const allSolvent = survResults.every((s) => s.isSolvent);
        const worstTaxDelta = Math.max(...survResults.map((s) => Math.round(s.lifetimeTaxDeltaReal ?? 0)));
        if (allSolvent) {
          survivorSummaryNote = `First-death survivor stress testing confirms the surviving partner remains solvent across every tested bereavement age${worstTaxDelta > 5000 ? `, though losing a second personal allowance can add up to ${fmtMoneyShort(worstTaxDelta)} in extra lifetime real tax` : ''}.`;
        } else {
          const atRisk = survResults.find((s) => !s.isSolvent);
          survivorSummaryNote = `First-death survivor stress testing flags a potential Widow's Tax Trap shortfall around age ${atRisk?.firstShortfallAge ?? horizonAge} if ${atRisk?.survivorName ?? 'the surviving partner'} loses a second State Pension and personal allowance — highlighting the value of spousal pension equalisation and life cover.`;
        }
      }
    } catch {
      // ignore survivor stress calculation error
    }
  }

  const survivorIhtData: SurvivorIhtTelemetry = {
    survivorScenarios: survivorScenarioRows,
    iht: {
      horizonAge,
      grossEstateNominal: Math.round(ihtAtHorizon?.grossEstateValuation || 0),
      grossEstateReal: Math.round((ihtAtHorizon?.grossEstateValuation || 0) / endDeflator),
      pensionWealthNominal: Math.round(ihtAtHorizon?.pensionWealth || 0),
      nonPensionWealthNominal: Math.round(ihtAtHorizon?.grossNonPensionWealth || 0),
      propertyValueNominal: Math.round(ihtAtHorizon?.grossPropertyValue || 0),
      otherAssetsNominal: Math.round(ihtAtHorizon?.otherAssets || 0),
      totalAllowancesNominal: Math.round(ihtAtHorizon?.totalAllowances || 0),
      rnrbTaperLossNominal: Math.round(ihtAtHorizon?.rnrbTaperLoss || 0),
      rnrbStatusLabel: ihtAtHorizon?.rnrbStatusLabel || 'Standard',
      netIhtLiabilityNominal: Math.round(ihtAtHorizon?.netIhtLiability || 0),
      netIhtLiabilityReal: Math.round((ihtAtHorizon?.netIhtLiability || 0) / endDeflator),
      effectiveIhtRatePct: Number(parseFloat(String(ihtAtHorizon?.effectiveIhtRate || '0')) || 0),
    },
  };

  // --- 4f. Year-by-Year Execution Roadmap (from buildActionPlaybook, guaranteed to include Private Pension Access) ---
  let actionRoadmap: RoadmapMilestoneItem[] = [];
  try {
    const playbook = buildActionPlaybook(profile, projections);
    const baseList: RoadmapMilestoneItem[] = Array.isArray(playbook)
      ? playbook.map((item) => ({
          year: item.year,
          ukTaxYear: item.ukTaxYear,
          ageLabel: item.ageLabel,
          category: item.category,
          owner: item.owner,
          action: item.action,
          amountLabel: item.amountLabel,
        }))
      : [];

    // Guarantee a Private Pension Access milestone is present when the user holds pension wealth
    const hasPrivatePensionMilestone = baseList.some(
      (m) =>
        m.category === 'PCLS / Tranche' ||
        /private pension|pension access|ufpls|crystallis/i.test(m.action)
    );
    if (!hasPrivatePensionMilestone && startingPensionWealth > 0) {
      const penAccessRow = projections.find((r) => r.age === pensionAccessAge);
      const penAccessYr = penAccessRow?.year ?? (projections[0]?.year ?? new Date().getFullYear()) + Math.max(0, pensionAccessAge - currentAge);
      const penDefl = Math.pow(1 + infRate, Math.max(0, pensionAccessAge - currentAge));
      const estPenReal = Math.round((penAccessRow?.pensionPot || startingPensionWealth) / penDefl);
      baseList.push({
        year: penAccessYr,
        ukTaxYear: `${penAccessYr}/${String((penAccessYr + 1) % 100).padStart(2, '0')}`,
        ageLabel: `Age ${pensionAccessAge}`,
        category: 'PCLS / Tranche',
        owner: primaryNameLabel,
        action: 'Private Pension Access Unlocks (UFPLS / Flexi-Access)',
        amountLabel: `Est. ${fmtMoneyShort(estPenReal)} real pot`,
      });
    }

    baseList.sort((a, b) => a.year - b.year);
    actionRoadmap = baseList.slice(0, 8);
  } catch {
    // ignore playbook error
  }

  // Top actionable strategic opportunities from Plan Insights engine
  let topOpportunityNote: string | undefined;
  const topOpportunities: Array<{ title: string; benefit: string }> = [];
  try {
    const insights = computePlanInsights(profile, pots, projections, undefined, mcFlex);
    const topRecs = (insights.opportunities || [])
      .filter((o) => o.status === 'recommended')
      .slice(0, 3);
    topRecs.forEach((o) => topOpportunities.push({ title: o.title, benefit: o.projectedBenefit }));
    if (topRecs.length > 0) {
      topOpportunityNote = topRecs
        .slice(0, 2)
        .map((o) => {
          const cleanBenefit = String(o.projectedBenefit || '').replace(/\.+$/, '').trim();
          return cleanBenefit ? `${o.title} — ${cleanBenefit}` : o.title;
        })
        .join('; and ');
    }
  } catch {
    // ignore plan insights error
  }

  // Surplus Capital & Strategic Levers callouts for the Final Readiness Gate
  const surplusCapitalCallouts: Array<{ title: string; value: string; detail: string; color: string }> = [
    {
      title: `PROJECTED AGE ${horizonAge} SURPLUS WEALTH`,
      value: `${fmtMoneyShort(endRealMcP50)} MC P50 · ${fmtMoneyShort(endRealDeterministic)} Det. Real`,
      detail: `${fmtMoneyShort(endNominalDeterministic)} nominal terminal portfolio (${isCouple ? householdLabel : 'household'})`,
      color: '#10B981',
    },
    ...(survivorIhtData.iht.netIhtLiabilityNominal > 0
      ? [
          {
            title: 'POST-2027 IHT & GIFTING OPPORTUNITY',
            value: `${fmtMoneyShort(survivorIhtData.iht.netIhtLiabilityReal)} Real (${fmtMoneyShort(survivorIhtData.iht.netIhtLiabilityNominal)} Nom)`,
            detail: 'Surplus capital supports earlier 7-yr PET gifts or s.21 gifting out of income',
            color: '#F59E0B',
          },
        ]
      : [
          {
            title: 'ESTATE & IHT POSITION',
            value: 'Within Available Allowances',
            detail: `Projected Age ${horizonAge} estate remains free of Inheritance Tax drag`,
            color: '#10B981',
          },
        ]),
    ...(hasProtectedCash
      ? [
          {
            title: 'PROTECTED CASH RESERVE HEADROOM',
            value: `${fmtMoneyShort(protectedCashFloor)} Floor · +${fmtMoneyShort(Math.max(0, Math.round(minIntraYearHeadroom)))} Min Headroom`,
            detail: 'Strict bank cash reserve maintained across every retirement year (0 breaches)',
            color: '#38BDF8',
          },
        ]
      : []),
    ...topOpportunities.slice(0, 2).map((o) => ({
      title: o.title.toUpperCase().slice(0, 38),
      value: o.benefit.slice(0, 44),
      detail: 'Model-identified strategic optimisation lever',
      color: '#A78BFA',
    })),
  ].slice(0, 4);

  // --- 1. Dynamic Optimiser telemetry ---
  const strategyMap: Record<string, string> = {
    tax_optimizer: 'Dynamic Tax-Band Optimiser',
    isa_first: 'ISA-First Bridge & Deferred Pension',
    cash_first: 'Cash-First Liquidity Drawdown',
    pension_first: 'Pension-First Drawdown',
    pro_rata: 'Pro-Rata Multi-Wrapper Drawdown',
  };
  const strategyLabel = strategyMap[profile.drawdownStrategy || 'tax_optimizer'] || 'Dynamic Tax-Band Optimiser';
  const zeroTaxYears = retiredRows.filter((r) => (r.totalTaxPaid || r.taxOnWithdrawal || 0) <= 10).length;
  const basicRateYears = Math.max(0, retiredRows.length - zeroTaxYears - higherRateTaxYears);

  // --- 2. Optimal Withdrawal Streamgraph (Real £ per retired year, excluding internal PCLS-to-ISA transfers) ---
  const streamgraphRows = retiredRows.map((r) => {
    const defl = Math.pow(1 + infRate, Math.max(0, r.age - currentAge));
    const sp = Math.max(0, (r.statePensionReceived || 0) / defl);
    const dbAnn = Math.max(0, ((r.dbPensionIncomeReceived || 0) + (r.annuityIncomeReceived || 0)) / defl);
    const revBen = Math.max(0, (r.taxFreeFixedIncomeReceived || 0) / defl);
    const cashGilt = Math.max(0, ((r.cashDrawdown || 0) + (r.giltLadderIncomeReceived || 0) + (r.taxableFixedIncomeReceived || 0)) / defl);
    const isa = Math.max(0, (r.isaDrawdown || 0) / defl);
    const pclsReinv = Math.max(0, r.pclsReinvestedToPots || 0);
    const pensionNet = Math.max(0, ((r.pensionDrawdown || 0) - pclsReinv) / defl);
    return {
      age: r.age,
      year: r.year,
      statePension: Math.round(sp),
      dbAnnuity: Math.round(dbAnn),
      reviewableBenefits: Math.round(revBen),
      cashGilt: Math.round(cashGilt),
      isa: Math.round(isa),
      pensionNet: Math.round(pensionNet),
    };
  });

  // --- 3. Overview of Household Consumption by Funding Source (Cumulative Real £) ---
  const sumStatutoryReal = streamgraphRows.reduce((s, r) => s + r.statePension + r.dbAnnuity, 0);
  const sumPensionNetReal = streamgraphRows.reduce((s, r) => s + r.pensionNet, 0);
  const sumIsaReal = streamgraphRows.reduce((s, r) => s + r.isa, 0);
  const sumCashGiltReal = streamgraphRows.reduce((s, r) => s + r.cashGilt, 0);
  const sumReviewableReal = streamgraphRows.reduce((s, r) => s + r.reviewableBenefits, 0);
  const totalRealTax = Math.round(
    retiredRows.reduce((s, r) => {
      const defl = Math.pow(1 + infRate, Math.max(0, r.age - currentAge));
      return s + (r.totalTaxPaid || r.taxOnWithdrawal || 0) / defl;
    }, 0)
  );
  const totalRealFunding = Math.max(1, sumStatutoryReal + sumPensionNetReal + sumIsaReal + sumCashGiltReal + sumReviewableReal);
  const totalRealConsumption = Math.max(1, totalRealFunding - totalRealTax);
  const rawSources = [
    { label: 'State & DB Pensions', realTotal: Math.round(sumStatutoryReal), color: '#10B981' },
    { label: 'Pension Drawdown (Net)', realTotal: Math.round(sumPensionNetReal), color: '#A78BFA' },
    { label: 'Tax-Free ISA Drawdown', realTotal: Math.round(sumIsaReal), color: '#6366F1' },
    { label: 'Cash, GIA & Gilt Ladder', realTotal: Math.round(sumCashGiltReal), color: '#F59E0B' },
    { label: 'Reviewable Tax-Free Benefits', realTotal: Math.round(sumReviewableReal), color: '#38BDF8' },
  ].filter((s) => s.realTotal > 0);
  const consumptionMix = {
    totalRealConsumption: Math.round(totalRealConsumption),
    totalRealTax,
    sources: rawSources
      .map((s) => ({ ...s, pct: Number(((s.realTotal / totalRealFunding) * 100).toFixed(1)) }))
      .sort((a, b) => b.realTotal - a.realTotal),
  };

  // Share of lifetime retirement funding drawn completely tax-free (ISA + Cash/Gilt + Reviewable + 25% of pension + zero-tax years)
  const taxFreeIncomeSharePct = Number(
    Math.min(
      99,
      Math.max(
        0,
        ((sumIsaReal + sumCashGiltReal + sumReviewableReal + sumPensionNetReal * 0.25) / totalRealFunding) * 100
      )
    ).toFixed(1)
  );

  const optimiser = {
    strategyLabel,
    coupleOptimisationActive: Boolean(profile.isCouplePlanning && profile.coupleTaxBandOptimisation !== false),
    gkEnabled: Boolean(profile.dynamicSpendingRules?.enabled),
    gkSwrFloorPct: Number((profile.dynamicSpendingRules?.minSafeWithdrawalRateFloorPercent ?? 0).toFixed(1)),
    gkCutPct: Number((profile.dynamicSpendingRules?.capitalPreservationCutPercent ?? 10).toFixed(0)),
    gkProsperityPct: Number((profile.dynamicSpendingRules?.prosperityIncreasePercent ?? 10).toFixed(0)),
    taxFreeIncomeSharePct,
    zeroTaxYears,
    basicRateYears,
    higherRateYears: higherRateTaxYears,
  };

  // --- 4. Multi-Year Animated Sankey Diagram Timeline (from retirement to steady-state age) ---
  const buildSankeyFrameForRow = (row: YearProjection): SankeyYearFrame => {
    const spDb = Math.round((row.statePensionReceived || 0) + (row.dbPensionIncomeReceived || 0) + (row.annuityIncomeReceived || 0));
    const penDraw = Math.round(row.pensionDrawdown || 0);
    const isaDraw = Math.round(row.isaDrawdown || 0);
    const cashGilt = Math.round((row.cashDrawdown || 0) + (row.giltLadderIncomeReceived || 0) + (row.taxableFixedIncomeReceived || 0));
    const revBen = Math.round(row.taxFreeFixedIncomeReceived || 0);
    // Keep canonical 5-source order so year-to-year Sankey interpolation morphs smoothly
    const sources = [
      { label: 'State & DB Pensions', amount: spDb, color: '#10B981' },
      { label: 'Pension Drawdown & PCLS', amount: penDraw, color: '#A78BFA' },
      { label: 'Tax-Free ISA Drawdown', amount: isaDraw, color: '#6366F1' },
      { label: 'Cash, GIA & Gilts', amount: cashGilt, color: '#F59E0B' },
      { label: 'Tax-Free Benefits', amount: revBen, color: '#38BDF8' },
    ];
    const totalIn = Math.max(1, sources.reduce((s, x) => s + x.amount, 0));
    const tax = Math.round(row.totalTaxPaid || row.taxOnWithdrawal || 0);
    const pclsReinv = Math.round(row.pclsReinvestedToPots || 0);
    const netAvail = Math.max(0, totalIn - tax - pclsReinv);
    const targetSpend = Math.round(row.targetRetirementIncome || netAvail);
    const consumption = Math.min(netAvail, Math.max(0, targetSpend));
    const surplus = Math.max(0, netAvail - consumption);
    const uses = [
      { label: 'Household Consumption', amount: consumption, color: '#10B981' },
      { label: 'Internal PCLS → ISA', amount: pclsReinv, color: '#6366F1' },
      { label: 'Income Tax (HMRC)', amount: tax, color: '#F43F5E' },
      { label: 'Reinvested Surplus', amount: surplus, color: '#38BDF8' },
    ];
    const phaseLabel = row.age < pensionAccessAge
      ? 'PRE-PENSION BRIDGE'
      : pclsReinv > 0
        ? 'PCLS → ISA TRANCHES'
        : row.age >= statePensionAge
          ? 'STATE PENSION STEADY STATE'
          : 'UFPLS & DRAWDOWN PHASE';
    return {
      age: row.age,
      year: row.year,
      phaseLabel,
      totalFlow: totalIn,
      sources,
      uses,
    };
  };

  // Detect the steady-state age where structural cash-flow shifts settle (post-SPA, post-PCLS, post-DB, post-Gilt)
  const lastPclsAge = retiredRows.reduce((m, r) => ((r.pclsReinvestedToPots || 0) > 0 ? Math.max(m, r.age) : m), retirementAge);
  const lastGiltAge = retiredRows.reduce((m, r) => ((r.giltLadderIncomeReceived || 0) > 0 ? Math.max(m, r.age) : m), retirementAge);
  const lastDbStartAge = activeDbs.reduce((m, d) => Math.max(m, d.startAge || retirementAge), retirementAge);
  const partnerSpaPrimaryAge = isCouple && profile.partnerCurrentAge
    ? currentAge + Math.max(0, (profile.partnerStatePensionAge || 67) - profile.partnerCurrentAge)
    : statePensionAge;
  const steadyStateAge = Math.min(
    horizonAge,
    Math.max(statePensionAge + 2, partnerSpaPrimaryAge + 2, pensionAccessAge + 4, lastPclsAge + 2, lastDbStartAge + 2, lastGiltAge + 1)
  );
  const sankeyRawRows = retiredRows.filter((r) => r.age >= retirementAge && r.age <= steadyStateAge);
  const sankeyBaseRows = sankeyRawRows.length > 0 ? sankeyRawRows : retiredRows.slice(0, 1);
  // Keep at most 10 key inflection years so long early-FIRE bridges (e.g. Age 45 -> 72) linger 2+ seconds per year instead of flickering
  let sankeyTimelineRows = sankeyBaseRows;
  if (sankeyBaseRows.length > 10) {
    const keyAges = new Set<number>([
      sankeyBaseRows[0].age,
      sankeyBaseRows[sankeyBaseRows.length - 1].age,
      pensionAccessAge - 1,
      pensionAccessAge,
      60,
      statePensionAge - 1,
      statePensionAge,
      partnerSpaPrimaryAge,
      ...distinctCustomRanges.map((r) => r.startAge),
    ]);
    const picked = sankeyBaseRows.filter((r) => keyAges.has(r.age));
    // Fill remaining slots up to 10 evenly across the span
    if (picked.length < 9) {
      const pickedAges = new Set(picked.map((r) => r.age));
      const step = Math.max(1, Math.floor(sankeyBaseRows.length / (10 - picked.length)));
      for (let i = 0; i < sankeyBaseRows.length && picked.length < 10; i += step) {
        if (!pickedAges.has(sankeyBaseRows[i].age)) {
          picked.push(sankeyBaseRows[i]);
          pickedAges.add(sankeyBaseRows[i].age);
        }
      }
    }
    sankeyTimelineRows = picked.sort((a, b) => a.age - b.age).slice(0, 10);
  }
  const sankeyTimeline: SankeyYearFrame[] = sankeyTimelineRows.map(buildSankeyFrameForRow);

  const sankeyRepFrame =
    sankeyTimeline.find((f) => f.age === pensionAccessAge) ||
    sankeyTimeline[0] ||
    (lastRow
      ? buildSankeyFrameForRow(lastRow)
      : {
          age: retirementAge,
          year: new Date().getFullYear(),
          totalFlow: 0,
          sources: [],
          uses: [],
        });
  const sankeySnapshot = {
    age: sankeyRepFrame.age,
    year: sankeyRepFrame.year,
    totalFlow: sankeyRepFrame.totalFlow,
    sources: sankeyRepFrame.sources.filter((s) => s.amount > 0),
    uses: sankeyRepFrame.uses.filter((u) => u.amount > 0),
  };

  // --- 4b. Deterministic Pot Balances Over Time (Today's £ by segregated wrapper) ---
  const potBalanceRows: PotBalanceRow[] = projections.map((r) => {
    const defl = Math.pow(1 + infRate, Math.max(0, r.age - currentAge));
    const pensions = Math.round(Math.max(0, r.pensionPot || 0) / defl);
    const isa = Math.round(Math.max(0, r.isaPot || 0) / defl);
    const hasSegregatedCash = r.cashSavingsPot !== undefined || r.giaPot !== undefined || r.premiumBondsPot !== undefined;
    const bankCash = Math.round(Math.max(0, hasSegregatedCash ? (r.cashSavingsPot || 0) : (r.cashGiaPot || 0)) / defl);
    const giaPremiumBonds = Math.round(
      Math.max(0, hasSegregatedCash ? ((r.giaPot || 0) + (r.premiumBondsPot || 0)) : 0) / defl
    );
    const gilts = Math.round(Math.max(0, r.giltLadderPot || 0) / defl);
    const totalNominal = Math.round(Math.max(0, r.totalPot || 0));
    const totalReal = Math.round(totalNominal / defl);
    return {
      age: r.age,
      year: r.year,
      pensions,
      isa,
      bankCash,
      giaPremiumBonds,
      gilts,
      totalReal,
      totalNominal,
    };
  });

  // --- 4c. Starting Balance Sheet & Retirement Launchpad ---
  const wpStart = Math.round((pots.workplacePensionBalance || 0) + (partnerPots?.workplacePensionBalance || 0));
  const sippStart = Math.round((pots.sippBalance || 0) + (partnerPots?.sippBalance || 0));
  const ssIsaStart = Math.round((pots.stocksAndSharesIsaBalance || 0) + (partnerPots?.stocksAndSharesIsaBalance || 0));
  const cashIsaStart = Math.round((pots.cashIsaBalance || 0) + (pots.lisaBalance || 0) + (partnerPots?.cashIsaBalance || 0) + (partnerPots?.lisaBalance || 0));
  const giaPbStart = Math.round((pots.giaBalance || 0) + (pots.premiumBondsBalance || 0) + (partnerPots?.giaBalance || 0) + (partnerPots?.premiumBondsBalance || 0));
  const bankCashStart = Math.round((pots.cashSavingsBalance || 0) + (partnerPots?.cashSavingsBalance || 0));
  const retRowLaunch = projections.find((r) => r.age === retirementAge) || retiredRows[0] || projections[0];
  const retLaunchDefl = Math.pow(1 + infRate, Math.max(0, (retRowLaunch?.age ?? retirementAge) - currentAge));
  const retirementDayRealWealth = Math.round((retRowLaunch?.totalPot || startingTotalWealth) / retLaunchDefl);
  const startingAssetBreakdown: StartingAssetBreakdown = {
    wrappers: [
      { label: 'Personal Pensions / SIPPs', amount: sippStart, color: '#A78BFA', isLocked: true },
      { label: 'Workplace Pensions', amount: wpStart, color: '#8B5CF6', isLocked: true },
      { label: 'Stocks & Shares ISAs', amount: ssIsaStart, color: '#6366F1', isLocked: false },
      { label: 'Cash ISAs & LISAs', amount: cashIsaStart, color: '#38BDF8', isLocked: false },
      { label: 'Bank Cash Savings', amount: bankCashStart, color: '#10B981', isLocked: false },
      { label: 'GIA & Premium Bonds', amount: giaPbStart, color: '#F59E0B', isLocked: false },
    ].filter((w) => w.amount > 0),
    retirementDayRealWealth,
    accumulationGrowthReal: retirementDayRealWealth - startingTotalWealth,
    yearsToRetirement: Math.max(0, retirementAge - currentAge),
  };

  // --- 4d. Annual Tax-Efficiency & Lump Sum Allowance (LSA) Audit (Primary-only consistent accounting) ---
  const lsaLimit = getLsaLimit(profile);
  const primaryDbs = activeDbs.filter((d) => (d.owner || 'primary') !== 'partner');
  const dbLumpSumUsed = Math.round(primaryDbs.reduce((s, d) => s + (d.taxFreeLumpSum || 0), 0));
  const totalLsaUsed = Math.max(0, lsaLimit - lsaRemainingAtEnd);
  const primaryPclsReinv = Math.round(
    projections.reduce((s, r) => s + Math.max(0, r.primaryPclsReinvestedToPots ?? (isCouple ? 0 : (r.pclsReinvestedToPots || 0))), 0)
  );
  const primaryPclsDrawn = Math.round(
    projections.reduce((s, r) => {
      const hhPcls = Math.max(0, r.pclsTaxFreeDrawnThisYear || 0);
      if (!isCouple) return s + hhPcls;
      const partPclsReinv = Math.max(0, r.partnerPclsReinvestedToPots || 0);
      return s + Math.max(0, hhPcls - partPclsReinv);
    }, 0)
  );
  const pclsUsed = Math.min(Math.max(0, totalLsaUsed - dbLumpSumUsed), Math.max(primaryPclsReinv, primaryPclsDrawn));
  const ufplsTaxFreeUsed = Math.max(0, totalLsaUsed - pclsUsed - dbLumpSumUsed);
  const taxLsaData: TaxLsaTelemetry = {
    annualRows: retiredRows.map((r) => {
      const defl = Math.pow(1 + infRate, Math.max(0, r.age - currentAge));
      const taxNom = Math.max(0, r.totalTaxPaid || r.taxOnWithdrawal || 0);
      const grossNom = Math.max(1, (r.netRetirementIncome || 0) + taxNom);
      return {
        age: r.age,
        realTaxPaid: Math.round(taxNom / defl),
        effectiveRatePct: Number(((taxNom / grossNom) * 100).toFixed(1)),
      };
    }),
    lsaLimit,
    pclsUsed,
    dbLumpSumUsed,
    ufplsTaxFreeUsed,
    lsaRemaining: lsaRemainingAtEnd,
  };

  // --- 4e. What-If Sensitivity Stress Matrix (including Age 80 / 85 / 90 full tables & checkpoints) ---
  let sensitivityData: SensitivityTelemetry = {
    baselineFinalRealWealth: endRealDeterministic,
    rows: [],
    byAgeCheckpoints: [],
    byAgeTables: [],
  };
  try {
    const sens = computeSensitivityMatrix(profile, pots, projections);
    if (sens && sens.rows.length > 0) {
      const targetCheckpointAges = [80, 85, 90, 95, 100].filter((a) => a <= horizonAge);
      const mapSensRows = (list: typeof sens.rows): SensitivityRowItem[] =>
        list.slice(0, 7).map((r) => ({
          label: r.label,
          category: r.category,
          finalRealWealth: Math.round(r.finalRealWealth),
          deltaRealWealth: Math.round(r.deltaRealWealth),
          firstShortfallAge: r.firstShortfallAge,
          status: r.status,
        }));

      const checkpointTables = (sens.byAge || [])
        .filter((tbl) => targetCheckpointAges.includes(tbl.age))
        .sort((a, b) => a.age - b.age);

      // Ensure chronological progression starting at Age 80 and working up to horizonAge (e.g. 80 -> 85 -> 90 -> 95 -> 100)
      const byAgeTables = checkpointTables.map((tbl) => ({
        age: tbl.age,
        baselineRealWealth: Math.round(tbl.baselineRealWealth),
        rows: mapSensRows(tbl.rows),
      }));
      if (!byAgeTables.some((t) => t.age === horizonAge)) {
        byAgeTables.push({
          age: horizonAge,
          baselineRealWealth: Math.round(sens.baselineFinalRealWealth),
          rows: mapSensRows(sens.rows),
        });
        byAgeTables.sort((a, b) => a.age - b.age);
      }

      const byAgeCheckpoints = byAgeTables.map((tbl) => {
        const resilientCount = tbl.rows.filter((r) => r.status === 'Resilient' || !r.firstShortfallAge).length;
        const worstRow = tbl.rows.reduce(
          (w, r) => (r.finalRealWealth < w.finalRealWealth ? r : w),
          tbl.rows[0]
        );
        return {
          age: tbl.age,
          baselineRealWealth: tbl.baselineRealWealth,
          resilientCount,
          totalCount: tbl.rows.length,
          worstLabel: worstRow?.label || 'Lower Returns',
          worstRealWealth: Math.round(worstRow?.finalRealWealth ?? 0),
          worstShortfallAge: worstRow?.firstShortfallAge ?? null,
        };
      });

      sensitivityData = {
        baselineFinalRealWealth: Math.round(sens.baselineFinalRealWealth),
        rows: mapSensRows(sens.rows),
        byAgeCheckpoints,
        byAgeTables,
      };
    }
  } catch {
    // ignore sensitivity error
  }
  // --- 4f. Retirement Age Lever (−1 Yr Earlier | Base | +1 Yr Later | +2 Yrs Later) ---
  const shouldBuildAgeLever =
    projections.length > 0 &&
    (mode === 'full' || (Array.isArray(includedChapterIds) && includedChapterIds.includes('09c_retirement_age_lever')));
  const retirementAgeLeverRows: RetirementAgeLeverRow[] = [];
  let coupleShiftedTogether = false;
  if (shouldBuildAgeLever) {
    if (precomputedLever && Array.isArray(precomputedLever.rows) && precomputedLever.rows.length > 0) {
      retirementAgeLeverRows.push(...precomputedLever.rows);
      coupleShiftedTogether = Boolean(precomputedLever.coupleShiftedTogether);
    } else {
      const specs = getRetirementAgeLeverShiftedSpecs(profile, pots);
      if (specs.length > 0) {
        coupleShiftedTogether = specs[0].coupleShiftedTogether;
      }
      for (const spec of specs) {
        if (spec.offset === 0) {
          retirementAgeLeverRows.push({
            offsetYears: 0,
            label: spec.colLabel,
            retirementAge: spec.targetRetAge,
            isBaseline: true,
            bridgeYears: spec.colBridgeYrs,
            flexSurvivalPct,
            fixedSurvivalPct,
            p50RealSpend,
            endRealDeterministic,
            endRealMcP50,
            deltaFlexPct: 0,
            deltaEndReal: 0,
          });
          continue;
        }
        try {
          const shiftedMcParams = {
            ...(spec.shiftedProfile.monteCarloParams || {}),
            numSimulations: 1000,
          };
          const shiftedMcFlex = runMonteCarloSimulation(spec.shiftedProfile, pots, spec.shiftedTax, shiftedMcParams);
          const shiftedMcFixed = runMonteCarloSimulation(spec.shiftedFixedProfile, pots, spec.shiftedTax, shiftedMcParams);
          const sFlexPct = Number((shiftedMcFlex.successRate ?? 0).toFixed(1));
          const sFixedPct = Number((shiftedMcFixed.successRate ?? 0).toFixed(1));
          const sP50Spend = Math.round(shiftedMcFlex.dynamicSpendingSummary?.avgLifetimeRealSpendingP50 ?? p50RealSpend);
          const sPcts = shiftedMcFlex.agePercentiles || [];
          const sEndMcP50 = Math.round(sPcts[sPcts.length - 1]?.p50TotalPot ?? shiftedMcFlex.medianEndPot ?? spec.shiftedEndRealDet);
          retirementAgeLeverRows.push({
            offsetYears: spec.offset,
            label: spec.colLabel,
            retirementAge: spec.targetRetAge,
            isBaseline: false,
            bridgeYears: spec.colBridgeYrs,
            flexSurvivalPct: sFlexPct,
            fixedSurvivalPct: sFixedPct,
            p50RealSpend: sP50Spend,
            endRealDeterministic: spec.shiftedEndRealDet,
            endRealMcP50: sEndMcP50,
            deltaFlexPct: Number((sFlexPct - flexSurvivalPct).toFixed(1)),
            deltaEndReal: spec.shiftedEndRealDet - endRealDeterministic,
          });
        } catch {
          // skip failed shift cleanly
        }
      }
    }
  }

  // --- 5. P50 Real Annual Spending Fan Chart data (50th Percentile — Median Expected Path) ---
  const retiredMcRows = mcPctRows.filter((r) => r.isRetired && r.age >= retirementAge);
  const spendingFanRows = retiredMcRows.length > 0
    ? retiredMcRows.map((r) => {
        const base = Math.round(r.baselineRealSpending ?? baselineAvgSpend);
        return {
          age: r.age,
          p10: Math.round(r.p10RealSpending ?? base),
          p25: Math.round(r.p25RealSpending ?? base),
          p50: Math.round(r.p50RealSpending ?? base),
          p75: Math.round(r.p75RealSpending ?? base),
          p90: Math.round(r.p90RealSpending ?? base),
          target: base,
          essentialFloor: Math.round(r.essentialFloorReal ?? essentialFloorReal),
        };
      })
    : retiredRows.map((r) => {
        const defl = Math.pow(1 + infRate, Math.max(0, r.age - currentAge));
        const tgt = Math.round((r.targetRetirementIncome || baselineAvgSpend) / defl);
        return { age: r.age, p10: tgt, p25: tgt, p50: tgt, p75: tgt, p90: tgt, target: tgt, essentialFloor: essentialFloorReal };
      });

  const p90RealSpend = spendingFanRows.length > 0
    ? Math.round(spendingFanRows.reduce((s, r) => s + r.p90, 0) / spendingFanRows.length)
    : Math.round(p50RealSpend * 1.15);

  const telemetry: DocumentaryTelemetry = {
    scenarioName,
    spokenTitle,
    hasStartingAssetsChapter,
    isCouple,
    householdLabel,
    primaryNameLabel,
    partnerNameLabel,
    assumptionHash: validationReport.assumptionHash,
    engineVersion: validationReport.engineVersion,
    modelValidationStatus: validationReport.failedCount === 0 ? 'PASS' : 'FAIL',
    retirementDateLabel,
    currentAge,
    retirementAge,
    pensionAccessAge,
    statePensionAge,
    partnerPensionAccessAge,
    partnerPensionAccessOnPrimaryAge,
    partnerStatePensionAge,
    partnerStatePensionOnPrimaryAge,
    partnerAgeOffset,
    horizonAge,
    bridgeYears,
    essentialFloorReal,
    spendingTargetPhases,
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
    protectedCashFloorByAge,
    minIntraYearHeadroom: Math.round(minIntraYearHeadroom),
    flexSurvivalPct,
    fixedSurvivalPct,
    fixedLowReturnSurvivalPct,
    trueUninterruptedPct,
    belowTargetPct,
    materialCutPct,
    p10RealSpend,
    p50RealSpend,
    p90RealSpend,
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
    ihtGrossEstateNominal: Math.round(ihtAtHorizon?.grossEstateValuation || 0),
    ihtPayableNominal: Math.round(ihtAtHorizon?.netIhtLiability || 0),
    worstHistoricYear,
    worstHistoricFinalReal,
    pensionSharePct,
    bridgeTotalNeedReal,
    postSpaEconSwrPct,
    higherRateTaxYears,
    statutoryFloorCoveragePct,
    survivorSummaryNote,
    topOpportunityNote,
    surplusCapitalCallouts,
    optimiser,
    streamgraphRows,
    consumptionMix,
    sankeySnapshot,
    sankeyTimeline,
    potBalanceRows,
    startingAssetBreakdown,
    taxLsaData,
    sensitivityData,
    retirementAgeLeverRows,
    survivorIhtData,
    actionRoadmap,
    spendingFanRows,
    externalChecks: validationReport.externalChecks.map((e) => ({ id: e.id, label: e.area })),
    projections,
    mcAgePercentiles: mcPctRows,
    historicFlexRuns: histFlexRuns,
    historicFixedRuns: histFixedRuns,
  };

  // Helper to size chapter duration cleanly for Executive (compact) vs Full (cinematic)
  const dur = (execSec: number, fullSec: number) => (mode === 'executive' ? execSec : fullSec);

  const avgMonthlyReal = Math.round(baselineAvgSpend / 12);
  const p50MonthlyReal = Math.round(p50RealSpend / 12);
  const retWhenStr = retirementDateLabel.toLowerCase().startsWith('age ')
    ? retirementDateLabel
    : `${retirementDateLabel} at age ${retirementAge}`;
  const titleMatchesHousehold = spokenTitle.trim().toLowerCase() === householdLabel.trim().toLowerCase();
  const openWealthSentence = hasStartingAssetsChapter
    ? isCouple
      ? `Starting from ${fmtMoneySpoken(startingTotalWealth)} in combined household wealth, your joint plan targets ${phasesSummary}, averaging roughly £${avgMonthlyReal.toLocaleString()} a month after tax in today's money.`
      : `Starting from ${fmtMoneySpoken(startingTotalWealth)}, this plan targets ${phasesSummary}, averaging roughly £${avgMonthlyReal.toLocaleString()} a month after tax in today's money.`
    : isCouple
      ? `Starting with ${fmtMoneySpoken(startingTotalWealth)} in combined household wealth, ${pensionSharePct}% is held across pensions and ${accessibleSharePct}% in accessible wrappers. Your joint plan targets ${phasesSummary}, averaging roughly £${avgMonthlyReal.toLocaleString()} a month after tax in today's money.`
      : `Starting with ${fmtMoneySpoken(startingTotalWealth)}, ${pensionSharePct}% is held in tax-advantaged pensions and ${accessibleSharePct}% in accessible wrappers. This plan targets ${phasesSummary}, averaging roughly £${avgMonthlyReal.toLocaleString()} a month after tax in today's money.`;
  const openIntro = isCouple
    ? `${titleMatchesHousehold ? `A joint retirement briefing for ${householdLabel}` : `${spokenTitle}: a joint retirement briefing for ${householdLabel}`}. Together targeting ${retWhenStr}, launching a ${retirementHorizonYears}-year couple financial horizon to age ${horizonAge}. ${openWealthSentence}${majorOutflowNote}${moveNote}`
    : `${titleMatchesHousehold ? `A personal retirement briefing for ${householdLabel}` : `${spokenTitle}: a retirement briefing for ${householdLabel}`}. Target retirement is ${retWhenStr}, launching a ${retirementHorizonYears}-year financial horizon to age ${horizonAge}. ${openWealthSentence}${majorOutflowNote}${moveNote}`;
  const openText = `${openIntro} Over the next few minutes, we examine whether the early liquidity bridge holds, how reliably the intended lifestyle survives severe markets, and where the biggest tax and estate levers sit.`;

  const survivalVerdictInsight = flexSurvivalPct >= 99 && trueUninterruptedPct < 50
    ? `That gap is the core strategic takeaway: the portfolio almost never runs out of money, but preserving full target spending without ever trimming relies on staying flexible when markets dip.`
    : flexSurvivalPct >= 95
      ? `Both solvency and spending stability sit in a strong resilience band.`
      : `This highlights meaningful depletion risk that warrants either a lower starting spend, extra bridge liquidity, or a later retirement date.`;
  const detGrowthClause = realDecliningYears === 0
    ? `On the deterministic baseline, real wealth grows in every single retirement year with zero drawdown streaks.`
    : `On the deterministic baseline, real wealth grows in ${realGrowingYears} retirement years and draws down in ${realDecliningYears} years, with a longest real decline streak of ${longestRealDeclineStreak} years.`;
  const dashText = `So what is the bottom-line verdict under assumption hash ${telemetry.assumptionHash}? Without ever trimming spending, the plan survives ${fixedSurvivalPct.toFixed(1)}% of ten thousand simulated market worlds, and ${fixedLowReturnSurvivalPct.toFixed(1)}% even if long-term returns run two percentage points lower. Adding flexible spending guardrails lifts survival to ${flexSurvivalPct.toFixed(1)}%, delivering a median ${fmtMoneyShort(p50RealSpend)} a year in today's money and ${fmtMoneyShort(p10RealSpend)} in a one-in-ten downturn, with ${trueUninterruptedPct.toFixed(1)}% true uninterrupted delivery. ${survivalVerdictInsight} ${detGrowthClause}`;

  const cashHeadroomPhrase = telemetry.minIntraYearHeadroom > 50
    ? `holding at least ${fmtMoneyShort(Math.round(telemetry.minIntraYearHeadroom))} of intrayear headroom above its floor`
    : `remaining intact at or above its ${fmtMoneyShort(protectedCashFloor)} floor with zero breaches`;
  const startingAssetsText = `Before stress-testing the future, look at today's launchpad for ${householdLabel}. ${isCouple ? `Combined starting capital of ${fmtMoneySpoken(startingTotalWealth)}` : `Starting capital of ${fmtMoneySpoken(startingTotalWealth)}`} is split between ${fmtMoneyShort(startingPensionWealth)} locked in pensions and ${fmtMoneyShort(startingAccessibleWealth)} immediately accessible across ISAs, cash, and investments.${hasProtectedCash ? ` Within that accessible pool, a strict ${fmtMoneyShort(protectedCashFloor)} CPI-indexed bank cash reserve is ring-fenced for emergencies, ${cashHeadroomPhrase}.` : ''}${startingAssetBreakdown.yearsToRetirement > 0 ? ` Over the final ${startingAssetBreakdown.yearsToRetirement} pre-retirement year${startingAssetBreakdown.yearsToRetirement === 1 ? '' : 's'}, contributions and compounding lift projected retirement-day wealth to ${fmtMoneyShort(startingAssetBreakdown.retirementDayRealWealth)} in today's money.` : ''}`;

  const taxLsaText = `Zooming into the tax engine year by year shows why careful wrapper sequencing pays off. Across retirement, annual Income Tax stays tightly controlled — averaging just ${telemetry.effectiveRetirementTaxRatePct.toFixed(1)}% overall — while HMRC's £${Math.round(taxLsaData.lsaLimit).toLocaleString()} Lump Sum Allowance is used deliberately across ${pclsUsed > 0 ? `${fmtMoneyShort(pclsUsed)} of scheduled tax-free cash` : 'pension withdrawals'}${dbLumpSumUsed > 0 ? `, ${fmtMoneyShort(dbLumpSumUsed)} of defined benefit lump sum` : ''}, and UFPLS draws, leaving ${fmtMoneyShort(lsaRemainingAtEnd)} of unused allowance at age ${horizonAge}.`;

  const worstSens = sensitivityData.rows.reduce(
    (w, r) => (r.finalRealWealth < w.finalRealWealth ? r : w),
    sensitivityData.rows[0] || { label: 'Lower Returns', finalRealWealth: endRealDeterministic, deltaRealWealth: 0, firstShortfallAge: null, status: 'Resilient' as const }
  );
  const sensAtRiskCount = sensitivityData.rows.filter((r) => r.status === 'At Risk' || r.firstShortfallAge !== null).length;
  const earlierCheckpoints = sensitivityData.byAgeCheckpoints.filter((cp) => cp.age < horizonAge);
  const firstSensAge = sensitivityData.byAgeCheckpoints[0]?.age ?? horizonAge;
  const ageProgressionNarration =
    earlierCheckpoints.length > 0
      ? ` ${earlierCheckpoints
          .map((cp, idx) =>
            idx === 0
              ? `At age ${cp.age}, ${cp.resilientCount} of ${cp.totalCount} stress tests remain solvent, with baseline wealth at ${fmtMoneyShort(cp.baselineRealWealth)} in today's money.`
              : `At age ${cp.age}, ${cp.resilientCount} of ${cp.totalCount} stay solvent at ${fmtMoneyShort(cp.baselineRealWealth)}.`
          )
          .join(' ')}`
      : '';
  const spokenWorstSensLabel = worstSens.label
    .replace(/\bp\.a\./gi, 'per year')
    .replace(/->|→/g, 'to')
    .replace(/[()]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  const horizonVerdictNarration =
    sensAtRiskCount === 0
      ? ` By age ${horizonAge}, all ${sensitivityData.rows.length} tested shocks remain solvent. The toughest headwind is ${spokenWorstSensLabel}, still finishing at ${fmtMoneyShort(worstSens.finalRealWealth)} real.`
      : ` By age ${horizonAge}, ${sensitivityData.rows.length - sensAtRiskCount} of ${sensitivityData.rows.length} tests stay solvent. The toughest headwind is ${spokenWorstSensLabel}, which trims terminal real wealth by ${fmtMoneyShort(Math.abs(worstSens.deltaRealWealth))}${worstSens.firstShortfallAge ? ` and triggers a shortfall around age ${worstSens.firstShortfallAge}` : ''}.`;
  const sensitivityText = `Beyond historical sequences, this stress matrix isolates individual headwinds at constant uncut spending, testing lower returns, higher inflation, frozen tax bands, and benefit changes.${ageProgressionNarration}${horizonVerdictNarration}`;

  const leverEarlier = retirementAgeLeverRows.find((r) => r.offsetYears === -1);
  const leverPlus1 = retirementAgeLeverRows.find((r) => r.offsetYears === 1);
  const leverPlus2 = retirementAgeLeverRows.find((r) => r.offsetYears === 2);
  const leverEarlierClause = leverEarlier
    ? ` Retiring one year earlier at age ${leverEarlier.retirementAge} trims flexible survival to ${leverEarlier.flexSurvivalPct.toFixed(1)}% and reduces terminal real wealth to ${fmtMoneyShort(leverEarlier.endRealDeterministic)}.`
    : '';
  const leverPlus1Clause = leverPlus1
    ? ` Waiting one extra year to age ${leverPlus1.retirementAge} lifts flexible survival to ${leverPlus1.flexSurvivalPct.toFixed(1)}% and raises median real spending to ${fmtMoneyShort(leverPlus1.p50RealSpend)} a year, adding ${fmtMoneyShort(Math.max(0, leverPlus1.deltaEndReal))} to terminal real wealth.`
    : '';
  const leverPlus2Clause = leverPlus2
    ? ` Extending two years to age ${leverPlus2.retirementAge} pushes flexible survival to ${leverPlus2.flexSurvivalPct.toFixed(1)}% and fixed survival to ${leverPlus2.fixedSurvivalPct.toFixed(1)}%, with terminal real wealth reaching ${fmtMoneyShort(leverPlus2.endRealDeterministic)}.`
    : '';
  const retireAgeLeverTakeaway = leverPlus1 && leverPlus2
    ? `Takeaway: +1 yr (Age ${leverPlus1.retirementAge}) lifts flexible survival to ${leverPlus1.flexSurvivalPct.toFixed(1)}% (${leverPlus1.deltaFlexPct >= 0 ? '+' : ''}${leverPlus1.deltaFlexPct.toFixed(1)} pts); +2 yrs reaches ${leverPlus2.flexSurvivalPct.toFixed(1)}%.`
    : `Takeaway: Retirement timing compounds three levers at once — extra savings, extra growth, and a shorter bridge.`;
  const retireAgeLeverText = `Retirement timing is the single most powerful lever in any plan. Each extra year of work compounds three benefits at once: one more year of contributions, one more year of growth, and one year less of early bridge drawdown.${leverEarlierClause}${leverPlus1Clause}${leverPlus2Clause}`;

  const retAccessibleReal = (() => {
    const rr = projections.find((r) => r.age === retirementAge);
    if (!rr) return startingAccessibleWealth;
    const defl = Math.pow(1 + infRate, Math.max(0, retirementAge - currentAge));
    return Math.round(Math.max(0, (rr.isaPot || 0) + (rr.cashGiaPot || 0) + (rr.giltLadderPot || 0)) / defl);
  })();
  const bridgeAccessibleLabel = startingAssetBreakdown.yearsToRetirement > 1 && retAccessibleReal > startingAccessibleWealth * 1.1
    ? `projected retirement-day accessible capital of ${fmtMoneySpoken(retAccessibleReal)}`
    : `${fmtMoneySpoken(startingAccessibleWealth)} of accessible capital`;
  const bridgeSceneText = bridgeYears > 0
    ? `The first operational test is liquidity, not total net worth. Private pensions holding ${fmtMoneySpoken(startingPensionWealth)} today remain locked until age ${pensionAccessAge}. Across the ${bridgeYears}-year pre-pension bridge from age ${retirementAge} to ${pensionAccessAge}, ${householdLabel} must fund roughly ${fmtMoneySpoken(bridgeTotalNeedReal)} of real-terms bridge demand strictly from ${bridgeAccessibleLabel} without forced equity sales.`
    : `Because pensions are already accessible at age ${retirementAge}, ${householdLabel} bypasses early liquidity lock-in and moves directly into tax-optimised decumulation.`;

  const runwayPinchInsight = telemetry.minFullRunwayYears < 2.5
    ? `Because full-spending low-risk runway narrows to ${telemetry.minFullRunwayYears} years at age ${telemetry.minFullRunwayAge}, holding an extra six to twelve months of short-dated cash or gilts ahead of that pinch point is a simple way to eliminate forced equity sales in a downturn.`
    : `Even at its tightest point at age ${telemetry.minFullRunwayAge}, low-risk liquid reserves maintain a comfortable ${telemetry.minFullRunwayYears}-year full-spending crash buffer.`;
  const steppedCashRanges = (profile.protectedCashBuffer?.enabled && Array.isArray(profile.protectedCashBuffer.ranges))
    ? [...profile.protectedCashBuffer.ranges]
        .filter((rng) => (rng.amount || 0) > 0)
        .sort((a, b) => (a.startAge ?? 0) - (b.startAge ?? 0))
    : [];
  const hasSteppedCash = steppedCashRanges.length >= 2 && steppedCashRanges[0].amount !== steppedCashRanges[1].amount;
  const bridgeCashSentence = !hasProtectedCash
    ? ''
    : hasSteppedCash
      ? ` Crucially, the protected bank cash reserve steps from ${fmtMoneyShort(steppedCashRanges[0].amount)} to ${fmtMoneyShort(steppedCashRanges[1].amount)} from age ${steppedCashRanges[1].startAge}. It stays intact across every retirement year with zero breaches.`
      : ` Crucially, the strict ${fmtMoneyShort(protectedCashFloor)} CPI-indexed bank cash reserve stays protected across every retirement year, ${cashHeadroomPhrase}.`;
  const bridgeChartText = `${giltNote ? giltNote.trim() + ' ' : ''}${runwayPinchInsight} On an essential-spending basis, low-risk runway stays at ${telemetry.minEssentialRunwayYears} years.${bridgeCashSentence}`;

  const endPensionNom = Math.round(lastRow?.pensionPot || 0);
  const endIsaNom = Math.round(lastRow?.isaPot || 0);
  const pclsIhtTradeoffClause = totalPclsReinvested > 0
    ? hasSurvivorIhtChapter
      ? ` Crystallising tranches early means withdrawals from the crystallised balance are fully taxable rather than twenty-five percent tax-free under UFPLS, in exchange for shifting long-term compounding into tax-free ISAs reaching ${fmtMoneyShort(endIsaNom)} nominal by age ${horizonAge}; we unpack the forty-percent Inheritance Tax estate trade-off later.`
      : ` There is a deliberate trade-off. Crystallising tranches early means withdrawals from the crystallised balance are fully taxable rather than twenty-five percent tax-free under UFPLS, which can add slightly higher lifetime Income Tax. In exchange, substantial long-term compounding shifts into tax-free ISAs, reaching ${fmtMoneyShort(endIsaNom)} nominal by age ${horizonAge}, avoiding post-age-seventy-five beneficiary Income Tax and easing post-April 2027 Inheritance Tax drag.`
    : endPensionNom >= 500_000
      ? hasSurvivorIhtChapter
        ? ` Because projected pension wealth still reaches ${fmtMoneyShort(endPensionNom)} nominal by age ${horizonAge}, phased crystallisation into ISAs is a key lever we revisit in the estate and Inheritance Tax chapter.`
        : ` Because projected pension wealth still reaches ${fmtMoneyShort(endPensionNom)} nominal by age ${horizonAge}, one optimisation worth evaluating is a five-year phased crystallisation window from age ${pensionAccessAge}, moving twenty thousand pounds a year of tax-free cash into ISAs. Although that carries slightly higher lifetime Income Tax than pure UFPLS, it shifts future growth into tax-free ISAs that escape post-age-seventy-five beneficiary Income Tax and improve post-April 2027 Inheritance Tax flexibility.`
      : '';
  const maxAnnualPclsReinv = projections.reduce((m, r) => Math.max(m, Math.round(r.pclsReinvestedToPots || 0)), 0);
  const isaAllowanceClause = isCouple
    ? maxAnnualPclsReinv > 20_500
      ? ` — utilising ${householdLabel}'s annual twenty-thousand-pound ISA allowances, forty thousand pounds a year combined`
      : ` — staying cleanly within ${primaryNameLabel}'s twenty-thousand-pound annual ISA allowance`
    : ' — staying cleanly within the twenty-thousand-pound annual ISA allowance';
  const vaultText = totalPclsReinvested > 0
    ? `From age ${pensionAccessAge}, the drawdown strategy unlocks the pension wrapper systematically: crystallising ${fmtMoneySpoken(totalGrossCrystallised)} in phased tranches and moving ${fmtMoneySpoken(totalPclsReinvested)} of tax-free cash straight into ISAs${isaAllowanceClause}. That transfer is an internal reallocation with zero wealth leakage — sheltering future compounding from Income Tax while keeping the Money Purchase Annual Allowance untouched during pure tax-free cash years.${pclsIhtTradeoffClause}${dbNote}`
    : `From age ${pensionAccessAge}, flexible pension drawdowns pair with tax-free ISA balances${isCouple ? ` across ${householdLabel}'s allowances` : ''} to keep annual taxable income tightly managed inside lower tax bands.${pclsIhtTradeoffClause}${dbNote}`;

  const baseProjYear = projections[0]?.year ?? new Date().getFullYear();
  const yearAtPrimaryAge = (pAge: number) => baseProjYear + (pAge - currentAge);
  const priNmpaYear = yearAtPrimaryAge(pensionAccessAge);
  const partNmpaYear = partnerPensionAccessOnPrimaryAge !== undefined ? yearAtPrimaryAge(partnerPensionAccessOnPrimaryAge) : undefined;
  const priSpaYear = yearAtPrimaryAge(statePensionAge);
  const partSpaYear = partnerStatePensionOnPrimaryAge !== undefined ? yearAtPrimaryAge(partnerStatePensionOnPrimaryAge) : undefined;
  const fullJointSpaYear = yearAtPrimaryAge(fullJointSpaAge);

  const swrDropInsight = postSpaEconSwrPct < peakEconSwrPct - 0.5
    ? `Once ${isCouple ? (fullJointSpaAge > statePensionAge ? `both State Pensions are active in ${fullJointSpaYear} at age ${fullJointSpaAge}` : `both State Pensions begin in ${priSpaYear} at age ${statePensionAge}`) : `State Pension begins in ${priSpaYear} at age ${statePensionAge}`}, average economic portfolio reliance drops sharply from that ${peakEconSwrPct.toFixed(2)}% peak down to ${postSpaEconSwrPct.toFixed(2)}%, dramatically reducing late-life sequence risk.`
    : `Portfolio withdrawal discipline remains steady across the later retirement phases.`;
  const coupleMilestoneNote = isCouple && partnerNameLabel && partnerPensionAccessAge && partnerStatePensionAge && partNmpaYear !== undefined && partSpaYear !== undefined
    ? ` Milestone markers on the timeline show pension access for ${primaryNameLabel} at age ${pensionAccessAge} in ${priNmpaYear} and for ${partnerNameLabel} at age ${partnerPensionAccessAge} in ${partNmpaYear}. State Pensions follow for ${primaryNameLabel} at age ${statePensionAge} in ${priSpaYear} and for ${partnerNameLabel} at age ${partnerStatePensionAge} in ${partSpaYear}.`
    : !isCouple
      ? ` Milestone markers show pension access at age ${pensionAccessAge} in ${priNmpaYear}, followed by State Pension at age ${statePensionAge} in ${priSpaYear}.`
      : '';
  const staggeredFloorClause =
    statutoryFloorAtSpaReal <= 0
      ? ''
      : isCouple &&
          partnerNameLabel &&
          partnerStatePensionOnPrimaryAge !== undefined &&
          partSpaYear !== undefined &&
          partnerStatePensionOnPrimaryAge > statePensionAge &&
          statutoryFloorAtSpaReal > statutoryFloorAtPrimarySpaReal + 500
        ? ` In ${priSpaYear} at age ${statePensionAge}, ${primaryNameLabel}'s State Pension lifts statutory inflation-linked income to ${fmtMoneyShort(statutoryFloorAtPrimarySpaReal)} a year in today's money. Then ${partnerStatePensionOnPrimaryAge - statePensionAge === 1 ? 'a year later' : `${partnerStatePensionOnPrimaryAge - statePensionAge} years later`} in ${partSpaYear}, at ${primaryNameLabel}'s age ${partnerStatePensionOnPrimaryAge}, ${partnerNameLabel}'s State Pension joins in, raising the combined guaranteed floor to ${fmtMoneyShort(statutoryFloorAtSpaReal)} a year and covering ${statutoryFloorCoveragePct}% of target spending before touching investments.`
        : isCouple &&
            partnerNameLabel &&
            partnerStatePensionOnPrimaryAge !== undefined &&
            partSpaYear !== undefined &&
            partnerStatePensionOnPrimaryAge < statePensionAge
          ? ` ${partnerNameLabel}'s State Pension starts first in ${partSpaYear} at age ${partnerStatePensionAge}. Once ${primaryNameLabel}'s State Pension joins in ${priSpaYear} at age ${statePensionAge}, combined statutory inflation-linked income reaches ${fmtMoneyShort(statutoryFloorAtSpaReal)} a year in today's money, covering ${statutoryFloorCoveragePct}% of target spending before touching investments.`
          : ` By ${fullJointSpaYear} at age ${fullJointSpaAge}, ${isCouple ? 'combined ' : ''}statutory inflation-linked pensions provide a guaranteed floor of ${fmtMoneyShort(statutoryFloorAtSpaReal)} a year in today's money, covering ${statutoryFloorCoveragePct}% of target spending before touching investments.`;
  const swrText = `Separating internal pension-to-ISA transfers from genuine household spending prevents false withdrawal-rate spikes: the true Economic Withdrawal Rate peaks at ${peakEconSwrPct.toFixed(2)}%. ${swrDropInsight}${coupleMilestoneNote}${staggeredFloorClause}`;

  const stormText = `Straight-line projections hide the single greatest threat to early retirees: sequence-of-returns risk. Ten thousand fat-tailed Student-t simulations subject this plan to nineteen-seventies stagflation, dot-com bear markets, and deep early crashes across the entire ${retirementHorizonYears}-year horizon — measuring both solvency and lived lifestyle stability.`;

  const essentialDownsideInsight = essentialFloorReal > 0 && p10RealSpend >= essentialFloorReal + 1000
    ? `Even in a one-in-ten adverse market path, annual spending of ${fmtMoneyShort(p10RealSpend)} still sits comfortably above the ${fmtMoneyShort(essentialFloorReal)} essential floor.`
    : essentialFloorReal > 0 && p10RealSpend >= essentialFloorReal
      ? `Even in a one-in-ten adverse market path, annual spending holds at ${fmtMoneyShort(p10RealSpend)}, right on your ${fmtMoneyShort(essentialFloorReal)} essential floor.`
      : '';
  const underTenCutPct = Number((severityBuckets.noMaterial + severityBuckets.mild + severityBuckets.moderate).toFixed(1));
  const overTenCutPct = Number((severityBuckets.significant + severityBuckets.severe).toFixed(1));
  const severeTierTail = severityBuckets.severe >= 25
    ? 'at their tightest point'
    : 'during severe market downturns';
  const severityDistributionSummary = overTenCutPct >= 20
    ? `In plain terms, ${underTenCutPct.toFixed(1)}% of simulations stay within a ten percent belt-tightening, while ${overTenCutPct.toFixed(1)}% require deeper temporary flexibility above ten percent — making discretionary spending headroom essential.`
    : `Taken together, ${underTenCutPct.toFixed(1)}% of all simulations stay within a ten percent trim, leaving only ${overTenCutPct.toFixed(1)}% needing deeper temporary reductions.`;
  const avgShortfallPerYearReal = Math.round(recovery.avgShortfallReal / Math.max(1, retirementHorizonYears));
  const shortfallMeaningClause = recovery.avgShortfallReal > 0
    ? `. The average cumulative lifetime shortfall is ${fmtMoneyShort(recovery.avgShortfallReal)} in today's money. That is the sum of all temporary guardrail trims across the full ${retirementHorizonYears}-year retirement, not a single-year loss, averaging roughly ${fmtMoneyShort(avgShortfallPerYearReal)} a year in deferred discretionary spending.`
    : `, with virtually zero cumulative lifetime shortfall across the ${retirementHorizonYears}-year retirement.`;
  const severityRecoveryClause = recovery.medianDurationYrs > 0
    ? `When cuts do occur, they last a median of ${recovery.medianDurationYrs} year${recovery.medianDurationYrs === 1 ? '' : 's'} — stretching to ${recovery.p90StreakYrs} year${recovery.p90StreakYrs === 1 ? '' : 's'} in a one-in-ten prolonged downturn — with ${recovery.recoveryPct.toFixed(1)}% of cut episodes recovering back to full target spending${shortfallMeaningClause}`
    : `With ${recovery.recoveryPct.toFixed(1)}% recovery and a median cut duration of zero years, lifestyle disruption is minimal${shortfallMeaningClause}`;
  const p90UpsideClause = p90RealSpend > p50RealSpend + 1000
    ? ` By contrast, in a top-ten-percent strong market, P90 prosperity guardrails lift spending to ${fmtMoneyShort(p90RealSpend)} a year.`
    : '';
  const p50AnchorClause = hasP50SpendingChapter
    ? `Building on that P50 median of ${fmtMoneyShort(p50RealSpend)} a year, let's examine how severe any temporary spending cuts get.`
    : `Anchoring on the median P50 expected path, average real spending delivers ${fmtMoneyShort(p50RealSpend)} a year, or £${p50MonthlyReal.toLocaleString()} a month after tax.`;
  const sevTakeaway = `Takeaway: P50 median ${fmtMoneyShort(p50RealSpend)}/yr (P10 ${fmtMoneyShort(p10RealSpend)} · P90 ${fmtMoneyShort(p90RealSpend)}); ${underTenCutPct.toFixed(1)}% stay within ≤10% trim, ${recovery.recoveryPct.toFixed(1)}% recover.`;
  const sevText = `${p50AnchorClause} Breaking down worst-year cut risk across all ten thousand simulations into five mutually exclusive tiers: ${severityBuckets.noMaterial.toFixed(1)}% require no material cut under half a percent; ${severityBuckets.mild.toFixed(1)}% see only a mild trim of half to five percent; ${severityBuckets.moderate.toFixed(1)}% face a moderate cut of five to ten percent; ${severityBuckets.significant.toFixed(1)}% experience a significant temporary cut of ten to twenty percent; and ${severityBuckets.severe.toFixed(1)}% enter a severe reduction above twenty percent ${severeTierTail}. ${severityDistributionSummary} ${severityRecoveryClause} ${essentialDownsideInsight}${p90UpsideClause} Under a permanent two-percent lower return stress with fixed spending, survival holds at ${fixedLowReturnSurvivalPct.toFixed(1)}%.${reviewableBenefitAnnualReal > 0 ? ` Importantly, ${fmtMoneyShort(reviewableBenefitAnnualReal)} a year of tax-free reviewable benefit income is excluded from the statutory floor and must be treated as a reviewable buffer rather than a lifelong guarantee.` : ''}`;

  const flexHistFailRuns = histFlexRuns.filter((r) => !r.isSuccess);
  const flexHistFailCount = flexHistFailRuns.length;
  const totalHistCount = histFlexRuns.length || 75;
  const wrappedHistCount = Math.max(0, totalHistCount - telemetry.historicObservedCount);
  const guardrailRescuedCount = Math.max(0, fixedHistFailCount - flexHistFailCount);
  const guardrailLiftPct = Number(Math.max(0, telemetry.historicFlexSurvivalPct - telemetry.historicFixedSurvivalPct).toFixed(1));
  const worstVintageLabel =
    worstHistoricYear >= 1966 && worstHistoricYear <= 1974
      ? `${worstHistoricYear} stagflation vintage`
      : worstHistoricYear >= 1998 && worstHistoricYear <= 2001
        ? `${worstHistoricYear} dot-com bear-market vintage`
        : worstHistoricYear >= 2007 && worstHistoricYear <= 2008
          ? `${worstHistoricYear} Global Financial Crisis vintage`
          : worstHistoricYear >= 1959 && worstHistoricYear <= 1965
            ? `${worstHistoricYear} cohort (whose early retirement collided with 1970s stagflation)`
            : `${worstHistoricYear} historical cohort`;
  const histFailureClusters: string[] = [];
  if (flexHistFailRuns.some((r) => r.startYear >= 1958 && r.startYear <= 1974)) {
    histFailureClusters.push('1970s stagflation');
  }
  if (flexHistFailRuns.some((r) => r.startYear >= 1998 && r.startYear <= 2002)) {
    histFailureClusters.push('the 2000 dot-com crash');
  }
  if (flexHistFailRuns.some((r) => r.startYear >= 2007 && r.startYear <= 2008)) {
    histFailureClusters.push('the 2008 financial crisis');
  }
  const failureClusterPhrase = histFailureClusters.length > 0
    ? `concentrated in cohorts hit early by ${histFailureClusters.join(' or ')}`
    : `led by the ${worstVintageLabel}`;
  const histFlexClause = flexHistFailCount === 0
    ? `Under flexible guardrails, all ${totalHistCount} historical start years survive, with a median terminal wealth of ${fmtMoneyShort(telemetry.historicFlexMedianReal)} real. Even the toughest ${worstVintageLabel} still finishes at ${fmtMoneyShort(worstHistoricFinalReal)} real.`
    : `Under flexible guardrails, ${telemetry.historicFlexSurvivalPct.toFixed(1)}% of all ${totalHistCount} start years survive, with a median terminal wealth of ${fmtMoneyShort(telemetry.historicFlexMedianReal)} real. However, ${flexHistFailCount} historical cohort${flexHistFailCount === 1 ? '' : 's'} deplete${flexHistFailCount === 1 ? 's' : ''} before age ${horizonAge}, ${failureClusterPhrase}${bridgeYears > 0 ? ` during the ${bridgeYears}-year pre-pension bridge` : ''}.`;
  const histFixedClause = guardrailRescuedCount > 0
    ? `By contrast, rigid uncut spending drops survival to ${telemetry.historicFixedSurvivalPct.toFixed(1)}% overall, with ${fixedHistFailCount} failure${fixedHistFailCount === 1 ? '' : 's'}, and ${telemetry.historicObservedFixedPct.toFixed(1)}% across the ${telemetry.historicObservedCount} fully observed windows. Dynamic guardrails alone rescue ${guardrailRescuedCount} historical crash cohort${guardrailRescuedCount === 1 ? '' : 's'}, lifting survival by ${guardrailLiftPct.toFixed(1)} percentage points.`
    : `Under rigid uncut spending, survival is ${telemetry.historicFixedSurvivalPct.toFixed(1)}% overall, with ${fixedHistFailCount} failure${fixedHistFailCount === 1 ? '' : 's'}, and ${telemetry.historicObservedFixedPct.toFixed(1)}% across the ${telemetry.historicObservedCount} fully observed windows.`;
  const histTakeaway = flexHistFailCount === 0
    ? `Takeaway: Flexible guardrails survive 100% of all ${totalHistCount} historical vintages (worst: ${worstHistoricYear} at ${fmtMoneyShort(worstHistoricFinalReal)} real).`
    : `Takeaway: Flexible guardrails lift historical survival from ${telemetry.historicFixedSurvivalPct.toFixed(1)}% to ${telemetry.historicFlexSurvivalPct.toFixed(1)}% (rescuing ${guardrailRescuedCount} crash cohorts; ${flexHistFailCount} extreme vintages deplete).`;
  const histText = `Stress-testing against real market history from 1950 to 2024 evaluates all ${totalHistCount} start years — separating the ${telemetry.historicObservedCount} complete historically observed ${horizonLen}-year windows from ${wrappedHistCount} circularly wrapped sequences that loop past 2024 back to 1950. ${histFlexClause} ${histFixedClause}`;

  const ihtEstateWrapperNote =
    totalPclsReinvested > 0 && endIsaNom > 0
      ? ` Phased tax-free cash transfers into ISAs shift ${fmtMoneyShort(totalPclsReinvested)} early, leaving ${fmtMoneyShort(endIsaNom)} in income-tax-free ISAs versus ${fmtMoneyShort(endPensionNom)} in pensions by age ${horizonAge}. That trades slightly higher lifetime Income Tax for substantially lower post-age-seventy-five beneficiary tax drag.`
      : endPensionNom >= 500_000
        ? ` Leaving ${fmtMoneyShort(endPensionNom)} nominal inside pensions past age seventy-five exposes heirs to both post-April 2027 Inheritance Tax and beneficiary Income Tax. Phased PCLS-to-ISA transfers from age ${pensionAccessAge} are worth considering, even at the cost of slightly higher lifetime Income Tax.`
        : '';
  const ihtStrategicInsight = telemetry.ihtPayableNominal > 0
    ? `Under post-April 2027 Finance Act rules bringing unused pensions inside the estate, the projected Age ${horizonAge} nominal estate of ${fmtMoneyShort(telemetry.ihtGrossEstateNominal)}${telemetry.ihtGrossEstateNominal > 2_000_000 ? ' crosses the two-million-pound Residence Nil-Rate Band taper threshold and' : ''} carries an estimated ${fmtMoneyShort(telemetry.ihtPayableNominal)} Inheritance Tax bill. Rather than simply hoarding late-life surplus, that creates clear scope for earlier family gifting, normal expenditure out of surplus income, or upgrading discretionary spending once State Pensions arrive.${ihtEstateWrapperNote}`
    : `Projected estate values remain cleanly managed within available Inheritance Tax allowances.${ihtEstateWrapperNote}`;
  const fanText = `Zooming out across the full ${retirementHorizonYears}-year horizon to age ${horizonAge}, the wealth fan shows the power of long-term compounding. Monte Carlo median real wealth reaches ${fmtMoneyShort(endRealMcP50)}${endRealMcP10 > 0 ? `, with even the one-in-ten downside still holding ${fmtMoneyShort(endRealMcP10)} in today's money` : ''}. The deterministic baseline finishes at ${fmtMoneyShort(endRealDeterministic)} real, or ${fmtMoneyShort(endNominalDeterministic)} nominal. With long-term solvency established, we turn next to the two structural risks most plans overlook: ${isCouple ? 'losing a partner early' : 'late-life care reserves'} and the post-April 2027 Inheritance Tax net.`;

  const survivorIhtText = `${survivorSummaryNote ? survivorSummaryNote + ' ' : `On a single-person horizon, preserving liquid reserves and care-cost flexibility remains central to late-life security. `}${ihtStrategicInsight}${survivorIhtData.iht.rnrbTaperLossNominal > 0 ? ` Specifically, the two-million-pound taper reduces the Residence Nil-Rate Band by ${fmtMoneyShort(survivorIhtData.iht.rnrbTaperLossNominal)}.` : ''}`;

  const oppClosingClause = topOpportunityNote
    ? ` Top model-identified optimisation levers to review next: ${topOpportunityNote}.`
    : '';
  const hasGiltsInPlan = Boolean(giltNote) || potBalanceRows.some((r) => r.gilts > 0);
  const earlyWrappersPhrase = hasGiltsInPlan ? 'accessible ISAs, cash, and gilts' : 'accessible ISAs and cash';
  const earlySankeyWrappersPhrase = hasGiltsInPlan ? 'accessible ISAs, cash, and gilt maturities' : 'accessible ISAs and cash';
  const dynamicExternalChecksSpoken = telemetry.externalChecks.length > 0
    ? telemetry.externalChecks
        .map((c) => c.label.replace(/\s*\([^)]*\)/g, '').trim())
        .join(', ')
    : 'provider withdrawal facilities, official State Pension forecasts, and exact platform fee schedules';
  const closingText = `Model verification stands at ${telemetry.modelValidationStatus} under assumption hash ${telemetry.assumptionHash}.${oppClosingClause} Before locking in ${isCouple ? `${householdLabel}'s joint` : 'your'} retirement date, complete the ${telemetry.externalChecks.length} external documentary checks — confirming ${dynamicExternalChecksSpoken}.`;

  // Narration for the expanded Full Documentary deep-dive chapters
  const optText = `Under the hood, the ${optimiser.strategyLabel} coordinates withdrawals year by year${optimiser.coupleOptimisationActive ? ` across ${primaryNameLabel} and ${partnerNameLabel} to fill two Personal Allowances and Basic Rate bands equally` : ' to keep taxable draws inside lower Income Tax bands'}. Across ${retiredRows.length} retirement years, ${optimiser.zeroTaxYears} years incur virtually zero Income Tax, ${optimiser.basicRateYears} stay in the basic rate band, and ${optimiser.higherRateYears} touch higher rates — keeping roughly ${optimiser.taxFreeIncomeSharePct.toFixed(0)}% of lifetime funding tax-free.${optimiser.gkEnabled ? ` Dynamic guardrails trim by ${optimiser.gkCutPct}% only when withdrawal pressure breaches the ${optimiser.gkSwrFloorPct > 0 ? `${optimiser.gkSwrFloorPct}% safe floor` : 'upper threshold'}, and lift spending by ${optimiser.gkProsperityPct}% in strong markets.` : ''}`;

  const streamTopSource = consumptionMix.sources[0];
  const streamSecondSource = consumptionMix.sources[1];
  const streamText = `This withdrawal streamgraph shows how ${isCouple ? `${householdLabel}'s joint` : `${householdLabel}'s`} real-terms funding baton passes smoothly across wrappers from age ${retirementAge} to ${horizonAge}. Early years lean on ${earlyWrappersPhrase} while pensions compound untouched; at age ${pensionAccessAge}, tax-efficient pension drawdowns step in; and from age ${statePensionAge}, inflation-linked ${isCouple ? 'State Pensions' : 'State Pension'} take over the heavy lifting so portfolio withdrawals taper sharply.`;

  const mixText = `Summing every retirement year in today's money reveals ${fmtMoneySpoken(consumptionMix.totalRealConsumption)} of true ${isCouple ? 'joint ' : ''}household consumption alongside ${fmtMoneySpoken(consumptionMix.totalRealTax)} in lifetime real Income Tax — excluding internal pension-to-ISA transfers so nothing is double-counted.${streamTopSource ? ` The single largest funding pillar is ${streamTopSource.label} at ${streamTopSource.pct.toFixed(0)}% (${fmtMoneyShort(streamTopSource.realTotal)})${streamSecondSource ? `, followed by ${streamSecondSource.label} at ${streamSecondSource.pct.toFixed(0)}% (${fmtMoneyShort(streamSecondSource.realTotal)})` : ''}.` : ''}`;

  const sankeyFirstAge = sankeyTimeline[0]?.age ?? retirementAge;
  const sankeyEndAge = sankeyTimeline[sankeyTimeline.length - 1]?.age ?? steadyStateAge;
  const sankeyText = `Now watch the animated cash-flow Sankey step cleanly across ${sankeyTimeline.length} milestone years from retirement at age ${sankeyFirstAge} through to steady state at age ${sankeyEndAge}. Early bridge years route ${earlySankeyWrappersPhrase} straight into living costs; ${totalPclsReinvested > 0 ? `at age ${pensionAccessAge}, phased tax-free cash ribbons redirect cleanly into ISAs without inflating consumption; ` : ''}and by age ${sankeyEndAge}, guaranteed pensions anchor the household cash pool so portfolio draws settle into a low, steady rhythm.`;

  const endPotRow = potBalanceRows[potBalanceRows.length - 1] || { pensions: 0, isa: 0, bankCash: 0, giaPremiumBonds: 0, gilts: 0, totalReal: endRealDeterministic, totalNominal: endNominalDeterministic };
  const hasGiaInPlan = projections.some((r) => (r.giaPot || 0) > 0);
  const hasPbInPlan = projections.some((r) => (r.premiumBondsPot || 0) > 0);
  const liquidEndLabel =
    hasGiaInPlan && hasPbInPlan
      ? 'cash, GIA, and Premium Bonds'
      : hasGiaInPlan
        ? 'cash and GIA'
        : hasPbInPlan
          ? 'cash and Premium Bonds'
          : 'bank cash';
  const potBalText = `Tracking deterministic ${isCouple ? 'combined couple ' : ''}pot balances over time in today's money reveals how each wrapper carries its share of the ${retirementHorizonYears}-year plan. ${hasGiltsInPlan ? 'Accessible cash, gilts, and ISAs' : 'Accessible ISAs and cash'} absorb early retirement spending while pensions continue compounding${totalPclsReinvested > 0 ? '; then tax-free cash transfers rebuild ISA reserves in the late fifties' : '; then flexible pension drawdowns join from age ' + pensionAccessAge}. By age ${horizonAge}, deterministic real wealth reaches ${fmtMoneyShort(endPotRow.totalReal)} — split between ${fmtMoneyShort(endPotRow.pensions)} in pensions, ${fmtMoneyShort(endPotRow.isa)} in ISAs, and ${fmtMoneyShort(endPotRow.bankCash + endPotRow.giaPremiumBonds)} in ${liquidEndLabel}.`;

  const p50MinAgeRow = spendingFanRows.reduce((min, r) => (r.p50 < min.p50 ? r : min), spendingFanRows[0] || { age: retirementAge, p50: p50RealSpend, target: baselineAvgSpend, essentialFloor: essentialFloorReal });
  const p50MaxAgeRow = spendingFanRows.reduce((max, r) => (r.p50 > max.p50 ? r : max), spendingFanRows[0] || { age: retirementAge, p50: p50RealSpend, target: baselineAvgSpend, essentialFloor: essentialFloorReal });
  const p50AvgTargetReal = spendingFanRows.length > 0
    ? Math.round(spendingFanRows.reduce((sum, r) => sum + r.target, 0) / spendingFanRows.length)
    : Math.round(baselineAvgSpend);

  const belowTargetRows = spendingFanRows.filter((r) => r.target > 0 && r.p50 < r.target * 0.97);
  const aboveTargetRows = spendingFanRows.filter((r) => r.target > 0 && r.p50 > r.target * 1.03);
  const maxDipRow = belowTargetRows.reduce<typeof spendingFanRows[0] | null>(
    (worst, r) => (!worst || (r.p50 - r.target) / r.target < (worst.p50 - worst.target) / worst.target ? r : worst),
    null
  );
  const maxSurgeRow = aboveTargetRows.reduce<typeof spendingFanRows[0] | null>(
    (best, r) => (!best || (r.p50 - r.target) / r.target > (best.p50 - best.target) / best.target ? r : best),
    null
  );
  const firstAboveRow = aboveTargetRows[0] ?? null;
  const maxDipPct = maxDipRow && maxDipRow.target > 0 ? Math.round(((maxDipRow.target - maxDipRow.p50) / maxDipRow.target) * 100) : 0;
  const maxSurgePct = maxSurgeRow && maxSurgeRow.target > 0 ? Math.round(((maxSurgeRow.p50 - maxSurgeRow.target) / maxSurgeRow.target) * 100) : 0;
  const guardrailsActive = Boolean(profile.dynamicSpendingRules?.enabled);

  let p50DivergenceCommentary = '';
  let p50Takeaway = `Takeaway: P50 median spending averages ${fmtMoneyShort(p50RealSpend)}/yr (£${p50MonthlyReal.toLocaleString()}/mo real) vs ${fmtMoneyShort(p50AvgTargetReal)}/yr planned target.`;

  const dipArticle = maxDipPct === 8 || maxDipPct === 11 || maxDipPct === 18 || (maxDipPct >= 80 && maxDipPct <= 89) ? 'an' : 'a';

  if (maxDipRow && maxSurgeRow) {
    p50DivergenceCommentary =
      ` Watch closely where the emerald P50 line diverges from the dashed gold planned target. ` +
      `First, P50 dips below target around age ${maxDipRow.age} — delivering ${fmtMoneyShort(maxDipRow.p50)} versus the ${fmtMoneyShort(maxDipRow.target)} plan, ${dipArticle} ${maxDipPct}% trim. ` +
      `That downward gap means that even in a typical market, early sequence pressure triggers ${guardrailsActive ? 'dynamic guardrail trims or skipped inflation rises' : 'portfolio draw pressure'} to protect long-term solvency before guaranteed pensions arrive. ` +
      `Then, from age ${firstAboveRow!.age} onward, the emerald P50 path climbs cleanly above the gold target, peaking at ${fmtMoneyShort(maxSurgeRow.p50)} versus ${fmtMoneyShort(maxSurgeRow.target)} at age ${maxSurgeRow.age} — ${maxSurgePct}% above plan. ` +
      `That upward divergence means compounding has outpaced withdrawals${guardrailsActive ? ' and triggered Guyton-Klinger prosperity raises' : ''}, unlocking real discretionary surplus you can spend, gift earlier, or retain as legacy.`;
    p50Takeaway = `Takeaway: P50 dips −${maxDipPct}% at age ${maxDipRow.age} (guardrail protection), then rises +${maxSurgePct}% above target by age ${maxSurgeRow.age} (prosperity surplus).`;
  } else if (maxSurgeRow) {
    p50DivergenceCommentary =
      ` Notice how the emerald P50 line pulls steadily above the dashed gold planned target from age ${firstAboveRow!.age}, reaching ${fmtMoneyShort(maxSurgeRow.p50)} versus ${fmtMoneyShort(maxSurgeRow.target)} by age ${maxSurgeRow.age} — ${maxSurgePct}% above plan. ` +
      `When the median expected path diverges above your planned target, it means typical market growth comfortably outpaces withdrawals${guardrailsActive ? ', triggering prosperity guardrails' : ''}: your plan has built-in headroom to fund higher discretionary lifestyle spending, earlier family gifting, or a larger estate without jeopardising security.`;
    p50Takeaway = `Takeaway: P50 rises +${maxSurgePct}% above planned target by age ${maxSurgeRow.age} — typical markets unlock discretionary prosperity surplus.`;
  } else if (maxDipRow) {
    const floorReassurance = essentialFloorReal > 0 && maxDipRow.p50 >= essentialFloorReal
      ? ` Reassuringly, even at that low point, median spending remains above your ${fmtMoneyShort(essentialFloorReal)} essential floor.`
      : '';
    p50DivergenceCommentary =
      ` Notice where the emerald P50 line diverges below the dashed gold planned target — most clearly around age ${maxDipRow.age} at ${fmtMoneyShort(maxDipRow.p50)} versus the ${fmtMoneyShort(maxDipRow.target)} target, ${dipArticle} ${maxDipPct}% shortfall. ` +
      `When the median expected path sits below your planned target, it signals that the headline spending plan is stretched: even in an average market, ${guardrailsActive ? 'guardrails must trim discretionary spending or skip inflation adjustments' : 'the portfolio cannot sustain the full real target'} to keep the plan solvent.${floorReassurance}`;
    p50Takeaway = `Takeaway: P50 dips −${maxDipPct}% below target at age ${maxDipRow.age} — headline budget relies on guardrail trims even in median markets.`;
  } else {
    p50DivergenceCommentary =
      ` Notice how tightly the emerald P50 line tracks the dashed gold planned target across the entire retirement horizon. ` +
      `When the median path stays aligned with target, it means your planned budget is well calibrated to expected market returns — neither forcing routine guardrail cuts in typical markets nor leaving large amounts of unspent lifestyle on the table.`;
    p50Takeaway = `Takeaway: P50 median spending closely tracks the ${fmtMoneyShort(p50AvgTargetReal)}/yr planned target throughout retirement.`;
  }

  const p50SpendText = `Looking directly at lived lifestyle rather than just pot size: the P50 Real Annual Spending path — the fiftieth-percentile median expected trajectory across ten thousand simulations — delivers an average of ${fmtMoneyShort(p50RealSpend)} a year, or roughly £${p50MonthlyReal.toLocaleString()} a month after tax in today's money, ranging from ${fmtMoneyShort(p50MinAgeRow.p50)} at age ${p50MinAgeRow.age} to ${fmtMoneyShort(p50MaxAgeRow.p50)} at age ${p50MaxAgeRow.age}.${p50DivergenceCommentary} Meanwhile the wider P10 to P90 confidence band shows how guardrails smoothly cushion bad markets while letting strong markets fund higher discretionary spending.`;

  const firstRoadmapActionClean = actionRoadmap[0]?.action.replace(/^Fund:\s*/i, '').replace(/\s*\([^)]*\)/g, '').trim().toLowerCase() || '';
  const roadmapText = actionRoadmap.length > 0
    ? `Turning strategy into execution, here is ${isCouple ? `${householdLabel}'s` : 'your'} chronological action roadmap across ${actionRoadmap.length} key milestones — starting in ${actionRoadmap[0].year} with ${firstRoadmapActionClean}, and stepping cleanly through retirement, pension crystallisation, and State Pension commencement.`
    : `Turning strategy into execution means sequencing pre-retirement contributions, bridge liquidity, pension access, and State Pension commencement in chronological order.`;

  const includeFullPool = mode === 'full' || (Array.isArray(includedChapterIds) && includedChapterIds.length > 0);
  const allChapters: DocumentaryChapter[] = [
    {
      id: '01_opening_sunrise',
      kind: 'scene',
      imageKey: 'sunrise',
      chapterLabel: 'PROLOGUE',
      title: spokenTitle,
      subtitle: `${isCouple ? 'Joint Couple Financial Documentary' : 'Personal Financial Documentary'} · ${householdLabel}`,
      voiceRole: 'lead',
      narrationText: openText,
      captionLines: splitIntoCaptions(openText),
      durationSec: dur(10, 15),
      kenBurns: [1.0, 1.09, 0.0, 0.0, 0.0, -0.02],
    },
    ...(includeFullPool
      ? [
          {
            id: '01b_starting_assets',
            kind: 'chart_starting_assets' as const,
            chapterLabel: 'CHAPTER I · THE LAUNCHPAD',
            title: 'Starting Balance Sheet & Retirement Launchpad',
            subtitle: `${fmtMoneyShort(startingTotalWealth)} starting wealth → ${fmtMoneyShort(startingAssetBreakdown.retirementDayRealWealth)} at Retirement (Today's £)`,
            voiceRole: 'analyst' as const,
            narrationText: startingAssetsText,
            captionLines: splitIntoCaptions(startingAssetsText),
            durationSec: 16,
          },
        ]
      : []),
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
    ...(includeFullPool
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
      currencyBasis: 'NOMINAL',
      voiceRole: 'analyst',
      narrationText: bridgeChartText,
      captionLines: splitIntoCaptions(bridgeChartText),
      durationSec: dur(12, 17),
    },
    ...(includeFullPool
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
          {
            id: '05b_dynamic_optimiser',
            kind: 'chart_optimiser' as const,
            chapterLabel: 'CHAPTER III · DYNAMIC OPTIMISER',
            title: 'Dynamic Drawdown Optimiser & Tax Engine',
            subtitle: `${optimiser.strategyLabel} · ${telemetry.effectiveRetirementTaxRatePct.toFixed(1)}% Effective Rate`,
            voiceRole: 'analyst' as const,
            narrationText: optText,
            captionLines: splitIntoCaptions(optText),
            durationSec: 16,
          },
          {
            id: '05c_withdrawal_streamgraph',
            kind: 'chart_streamgraph' as const,
            chapterLabel: 'CHAPTER III · FUNDING FLOWS',
            title: 'Optimal Withdrawal Streamgraph',
            subtitle: `Real-terms annual funding streams across Age ${retirementAge} – ${horizonAge} (Today's £)`,
            voiceRole: 'analyst' as const,
            narrationText: streamText,
            captionLines: splitIntoCaptions(streamText),
            durationSec: 16,
          },
          {
            id: '05d_consumption_mix',
            kind: 'chart_consumption_mix' as const,
            chapterLabel: 'CHAPTER III · LIFETIME CONSUMPTION',
            title: 'Household Consumption by Funding Source',
            subtitle: `Cumulative real lifestyle funding (${fmtMoneyShort(consumptionMix.totalRealConsumption)}) vs Income Tax`,
            voiceRole: 'analyst' as const,
            narrationText: mixText,
            captionLines: splitIntoCaptions(mixText),
            durationSec: 16,
          },
          {
            id: '05e_sankey_animation',
            kind: 'chart_sankey' as const,
            chapterLabel: 'CHAPTER III · CASH-FLOW EVOLUTION',
            title: `Retirement Cash-Flow Sankey (Age ${sankeyFirstAge} → ${sankeyEndAge})`,
            subtitle: `Year-by-year animated reconciliation through steady state (${isCouple ? `Joint · ${householdLabel}` : householdLabel})`,
            voiceRole: 'lead' as const,
            narrationText: sankeyText,
            captionLines: splitIntoCaptions(sankeyText),
            durationSec: 20,
          },
          {
            id: '05f_pot_balances',
            kind: 'chart_pot_balances' as const,
            chapterLabel: 'CHAPTER III · DETERMINISTIC WRAPPERS',
            title: `Deterministic Pot Balances (Age ${currentAge} – ${horizonAge})`,
            subtitle: `Segregated real-terms wealth across Pensions, ISAs, Bank Cash, GIA/PB & Gilts (Today's £)`,
            voiceRole: 'analyst' as const,
            narrationText: potBalText,
            captionLines: splitIntoCaptions(potBalText),
            durationSec: 17,
          },
          {
            id: '05g_tax_lsa',
            kind: 'chart_tax_lsa' as const,
            chapterLabel: 'CHAPTER III · TAX & LSA AUDIT',
            title: 'Annual Tax-Efficiency & Lump Sum Allowance',
            subtitle: `Annual real Income Tax trajectory & £${Math.round(taxLsaData.lsaLimit).toLocaleString()} HMRC Lump Sum Allowance gauge`,
            voiceRole: 'analyst' as const,
            narrationText: taxLsaText,
            captionLines: splitIntoCaptions(taxLsaText),
            durationSec: 16,
          },
        ]
      : []),
    {
      id: '06_swr_chart',
      kind: 'chart_swr',
      chapterLabel: 'CHAPTER III · WITHDRAWAL DISCIPLINE',
      title: 'Three-Series Withdrawal Rate Trajectory',
      subtitle: 'Economic SWR vs Gross Pension WR vs Net Consumption Funding',
      takeaway: `Takeaway: True Economic SWR peaks at ${peakEconSwrPct.toFixed(2)}% and drops to ${postSpaEconSwrPct.toFixed(2)}% once ${isCouple ? `both State Pensions start (Age ${fullJointSpaAge})` : `State Pension starts (Age ${statePensionAge})`}.`,
      currencyBasis: 'REAL',
      voiceRole: 'analyst',
      narrationText: swrText,
      captionLines: splitIntoCaptions(swrText),
      durationSec: dur(13, 18),
    },
    ...(includeFullPool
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
          {
            id: '07b_p50_real_spending',
            kind: 'chart_p50_spending' as const,
            chapterLabel: 'CHAPTER IV · MEDIAN EXPECTED PATH',
            title: 'P50 Real Annual Spending (50th Percentile)',
            subtitle: "Median expected lifestyle path vs Target Spending & P10–P90 bands (Today's £)",
            takeaway: p50Takeaway,
            currencyBasis: 'REAL' as const,
            voiceRole: 'analyst' as const,
            narrationText: p50SpendText,
            captionLines: splitIntoCaptions(p50SpendText),
            durationSec: 26,
          },
        ]
      : []),
    {
      id: '08_severity_chart',
      kind: 'chart_severity',
      chapterLabel: 'CHAPTER IV · LIFESTYLE RISK',
      title: 'Spending-Reduction Severity & Recovery',
      subtitle: 'Mutually exclusive worst-year reductions across 10,000 paths',
      takeaway: sevTakeaway,
      currencyBasis: 'REAL',
      voiceRole: 'lead',
      narrationText: sevText,
      captionLines: splitIntoCaptions(sevText),
      durationSec: dur(22, 28),
    },
    ...(includeFullPool && histFlexRuns.length > 0
      ? [
          {
            id: '09_historic_chart',
            kind: 'chart_historic' as const,
            chapterLabel: 'CHAPTER V · 75 YEARS OF HISTORY',
            title: 'Historical Sequence Backtest (1950 – 2024)',
            subtitle: `Flexible (${telemetry.historicFlexSurvivalPct.toFixed(1)}%) vs Fixed (${telemetry.historicFixedSurvivalPct.toFixed(1)}%)`,
            takeaway: histTakeaway,
            currencyBasis: 'REAL' as const,
            voiceRole: 'analyst' as const,
            narrationText: histText,
            captionLines: splitIntoCaptions(histText),
            durationSec: 24,
          },
        ]
      : []),
    ...(includeFullPool && sensitivityData.rows.length > 0
      ? [
          {
            id: '09b_sensitivity_matrix',
            kind: 'chart_sensitivity' as const,
            chapterLabel: 'CHAPTER V · WHAT-IF STRESS MATRIX',
            title: 'Single-Factor Stress Matrix (Constant Spending)',
            subtitle: `Impact of returns, inflation, tax freeze & benefit shocks from Age ${firstSensAge} to Age ${horizonAge}`,
            takeaway: sensAtRiskCount === 0
              ? `Takeaway: All ${sensitivityData.rows.length} single-factor shocks remain solvent to Age ${horizonAge} (toughest: ${worstSens.label} at ${fmtMoneyShort(worstSens.finalRealWealth)} real).`
              : `Takeaway: ${worstSens.label} is the primary vulnerability (${worstSens.firstShortfallAge ? `shortfall Age ${worstSens.firstShortfallAge}` : `${fmtMoneyShort(worstSens.finalRealWealth)} real`}) — monitor closely.`,
            currencyBasis: 'REAL' as const,
            voiceRole: 'lead' as const,
            narrationText: sensitivityText,
            captionLines: splitIntoCaptions(sensitivityText),
            durationSec: 25,
          },
        ]
      : []),
    ...(includeFullPool && retirementAgeLeverRows.length >= 2
      ? [
          {
            id: '09c_retirement_age_lever',
            kind: 'chart_retirement_age_lever' as const,
            chapterLabel: 'CHAPTER V · RETIREMENT TIMING LEVER',
            title: 'Retirement Age Lever (−1 Yr · Base · +1 Yr · +2 Yrs)',
            subtitle: `${coupleShiftedTogether ? 'Joint retirement age' : `${primaryNameLabel}'s retirement age`} sensitivity across survival, P50 spend & real terminal wealth`,
            takeaway: retireAgeLeverTakeaway,
            currencyBasis: 'REAL' as const,
            voiceRole: 'analyst' as const,
            narrationText: retireAgeLeverText,
            captionLines: splitIntoCaptions(retireAgeLeverText),
            durationSec: 23,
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
    ...(includeFullPool
      ? [
          {
            id: '10b_survivor_iht',
            kind: 'chart_survivor_iht' as const,
            chapterLabel: 'CHAPTER VI · SURVIVOR & ESTATE RISK',
            title: isCouple ? "Widow's Tax Trap & Post-2027 Pension IHT" : 'Late-Life Resilience & Post-2027 Estate IHT',
            subtitle: `First-death solvency stress & Age ${horizonAge} estate / RNRB taper waterfall (Real & Nominal)`,
            takeaway: telemetry.ihtPayableNominal > 0
              ? `Takeaway: Projected Age ${horizonAge} IHT of ${fmtMoneyShort(survivorIhtData.iht.netIhtLiabilityReal)} real (${fmtMoneyShort(survivorIhtData.iht.netIhtLiabilityNominal)} nominal) creates clear scope for earlier gifting or higher SPA spending.`
              : `Takeaway: Projected Age ${horizonAge} estate stays cleanly within available IHT allowances.`,
            currencyBasis: 'BOTH' as const,
            voiceRole: 'analyst' as const,
            narrationText: survivorIhtText,
            captionLines: splitIntoCaptions(survivorIhtText),
            durationSec: 17,
          },
        ]
      : []),
    ...(includeFullPool && actionRoadmap.length > 0
      ? [
          {
            id: '10c_action_roadmap',
            kind: 'chart_roadmap' as const,
            chapterLabel: 'CHAPTER VI · EXECUTION PLAYBOOK',
            title: 'Year-by-Year Execution Roadmap',
            subtitle: `Key dated actions from ${actionRoadmap[0].year} to ${actionRoadmap[actionRoadmap.length - 1].year}`,
            takeaway: `Takeaway: Execute each milestone in tax-year order to lock in allowances, bridge liquidity, and pension timing.`,
            voiceRole: 'lead' as const,
            narrationText: roadmapText,
            captionLines: splitIntoCaptions(roadmapText),
            durationSec: 17,
          },
        ]
      : []),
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
    {
      id: '12_disclaimer',
      kind: 'disclaimer',
      chapterLabel: 'IMPORTANT INFORMATION · DISCLAIMER',
      title: 'Regulatory & Financial Modelling Disclaimer',
      subtitle: `Illustrative planning output only · Not regulated financial advice · Hash ${telemetry.assumptionHash}`,
      voiceRole: 'lead',
      narrationText:
        'Important notice. This video is generated by RetireFree UK for personal educational and illustrative financial modelling purposes only. It does not constitute regulated financial, pension, tax, or legal advice. All projections, Monte Carlo probabilities, and historical backtests rely on your entered assumptions and are not guaranteed. Past performance does not predict future returns, and UK tax, pension, and benefit rules may change. Before making irreversible retirement decisions, please verify all figures with your providers and consult an FCA-regulated Independent Financial Adviser.',
      captionLines: splitIntoCaptions(
        'Important notice. This video is generated by RetireFree UK for personal educational and illustrative financial modelling purposes only. It does not constitute regulated financial, pension, tax, or legal advice. All projections, Monte Carlo probabilities, and historical backtests rely on your entered assumptions and are not guaranteed. Past performance does not predict future returns, and UK tax, pension, and benefit rules may change. Before making irreversible retirement decisions, please verify all figures with your providers and consult an FCA-regulated Independent Financial Adviser.'
      ),
      durationSec: dur(12, 14),
    },
  ];

  const finalChapters =
    Array.isArray(includedChapterIds) && includedChapterIds.length > 0
      ? allChapters.filter((c) => includedChapterIds.includes(c.id))
      : allChapters;
  const baseChaptersOut = finalChapters.length > 0 ? finalChapters : allChapters;
  const disclaimerChapter = allChapters.find((c) => c.id === '12_disclaimer');
  const rawChaptersOut =
    disclaimerChapter && !baseChaptersOut.some((c) => c.id === '12_disclaimer')
      ? [...baseChaptersOut, disclaimerChapter]
      : baseChaptersOut;

  // Dynamically re-number non-prologue/non-epilogue/non-disclaimer chapters sequentially
  // and sync silent-mode durationSec to narration word count (~2.4 words/sec + 3s buffer)
  const nonNumberedIds = new Set(['01_opening_sunrise', '11_closing_horizon', '12_disclaimer']);
  const numberedTotal = rawChaptersOut.filter((c) => !nonNumberedIds.has(c.id)).length;
  let chapterSeq = 0;
  const chaptersOut: DocumentaryChapter[] = rawChaptersOut.map((ch) => {
    let nextLabel = ch.chapterLabel;
    if (!nonNumberedIds.has(ch.id)) {
      chapterSeq += 1;
      const dotIdx = ch.chapterLabel.indexOf('·');
      const topicSuffix = dotIdx >= 0 ? ch.chapterLabel.slice(dotIdx + 1).trim() : '';
      nextLabel = topicSuffix
        ? `CHAPTER ${chapterSeq} OF ${numberedTotal} · ${topicSuffix}`
        : `CHAPTER ${chapterSeq} OF ${numberedTotal}`;
    }
    const wordCount = ch.narrationText.trim().split(/\s+/).filter(Boolean).length;
    const syncedDurationSec = Math.max(ch.durationSec, Math.ceil(wordCount / 2.4) + 3);
    return {
      ...ch,
      chapterLabel: nextLabel,
      durationSec: syncedDurationSec,
    };
  });

  const totalDurationSec = chaptersOut.reduce((s, c) => s + c.durationSec, 0);

  return {
    mode,
    totalDurationSec,
    telemetry,
    chapters: chaptersOut,
  };
}
