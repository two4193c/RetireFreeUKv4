import { UserProfile, InvestmentPots, TaxCalculationResult, MarketScenario, MonteCarloParams } from '../types';
import { DEFAULT_PARTNER_POTS, DEFAULT_POTS, ZERO_POTS, sanitizePots } from './defaultData';
import { parseTransferYear } from './potTransferUtils';
import { getPensionAccessAge, getPartnerPensionAccessAge, getLsaLimit, getPartnerLsaLimit, getLumpSumTakeAge, getPartnerLumpSumTakeAge, calculateUKTax, calculatePartnerUKTax, allocateLumpSumToPots, computeIncomeTaxOnAmount, computeRegularEmployeePensionNetOutgoings, getTaxBandInflationMultiplier, calculateUKStampDuty, getDrawdownStrategyForAge } from './ukTaxEngine';
import { getTargetIncomeForAge, getActualSpendingTargetForAge, getEssentialFloorForAge, getProtectedCashBufferForAge, isEssentialFloorInflationLinked } from './projectionEngine';
import { SCOT_INTERMEDIATE_THRESHOLD, RUK_BASIC_THRESHOLD, SCOT_HIGHER_THRESHOLD, RUK_ADDITIONAL_THRESHOLD, STATE_PENSION_FULL_ANNUAL, ISA_ANNUAL_LIMIT, LISA_ANNUAL_LIMIT, LISA_PENALTY_FREE_AGE, LISA_EARLY_WITHDRAWAL_PENALTY } from '../config/ukTaxRates';
import { getEffectiveAccumulationReturn, getEffectiveDecumulationReturn, getPotAssetAllocation } from './assetAllocation';
import { computeMortgageSchedule } from './mortgageEngine';
import { buildEscalatedTaxInputs, evaluateGuytonKlingerStep, getReservedFutureCapitalForGk, hasMajorCapitalOutflowAtAge, getPrimaryTransitionWorkingFraction, getPrimaryTransitionBiologicalAge, computeStatePensionIndexFactor, computeLisaWithdrawalForNetNeed } from './simulationKernel';
import { calculateGiltLadder } from './giltLadderEngine';
import { getEffectiveRetirementAge } from './dateAgeUtils';

export type { MarketScenario, MonteCarloParams };

export interface CashBufferYearDetail {
  crashYearIndex: number;
  age: number;
  calendarYear: number;
  targetNetIncome: number;
  statePension: number;
  dbIncome: number;
  fixedIncome: number;
  totalGuaranteedIncome: number;
  netCashBufferRequired: number;
  grossPensionAvoided: number;
  isCoveredByExistingCash: boolean;
}

export interface CashBufferSummary {
  useCashBuffer: boolean;
  cashBufferYears: number;
  crashStartAge: number;
  totalNetCashBufferRequired: number;
  totalGrossPensionAvoided: number;
  existingCashAvailable: number;
  shortfallOrSurplus: number;
  isFullyCovered: boolean;
  yearlyDetails: CashBufferYearDetail[];
}

export function calculateCashBufferRequiredDetails(
  profile: UserProfile,
  pots: InvestmentPots,
  crashStartAge: number,
  cashBufferYears: number,
  projectedCashAtCrashStart?: number
): CashBufferSummary {
  const safeCurrentAge = Math.max(18, Math.min(100, Number(profile.currentAge) || 30));
  const safePartnerCurrentAge = Math.max(18, Math.min(100, Number(profile.partnerCurrentAge) || safeCurrentAge));
  const currentYear = new Date().getFullYear();
  const inflation = (profile.expectedInflationRate ?? 2.5) / 100;
  
  const sanitizedPots = sanitizePots(pots, pots ? ZERO_POTS : DEFAULT_POTS);
  const sanitizedPartnerPots = sanitizePots(profile.partnerPots, profile.partnerPots ? ZERO_POTS : (profile.isCouplePlanning ? DEFAULT_PARTNER_POTS : ZERO_POTS));

  const startingCashToday = (sanitizedPots.cashSavingsBalance || 0) + (sanitizedPots.premiumBondsBalance || 0) + (sanitizedPots.cashIsaBalance || 0) +
    (profile.isCouplePlanning ? ((sanitizedPartnerPots.cashSavingsBalance || 0) + (sanitizedPartnerPots.premiumBondsBalance || 0) + (sanitizedPartnerPots.cashIsaBalance || 0)) : 0);

  let existingCashAvailable = startingCashToday;

  if (projectedCashAtCrashStart !== undefined && projectedCashAtCrashStart >= 0) {
    existingCashAvailable = projectedCashAtCrashStart;
  } else if (crashStartAge > safeCurrentAge) {
    const yearsToCrash = crashStartAge - safeCurrentAge;
    const primaryTax = calculateUKTax(profile, sanitizedPots, false, safeCurrentAge);
    const partnerTax = profile.isCouplePlanning ? calculatePartnerUKTax(profile, sanitizedPartnerPots, safePartnerCurrentAge) : null;
    
    const annualCashContribPrimary = (primaryTax.regularCashIsaContributionsAnnual ?? 0) + ((sanitizedPots.cashSavingsMonthlyContribution || 0) * 12);
    const annualCashContribPartner = partnerTax ? ((partnerTax.regularCashIsaContributionsAnnual ?? 0) + ((sanitizedPartnerPots.cashSavingsMonthlyContribution || 0) * 12)) : 0;
    const totalAnnualCashContrib = annualCashContribPrimary + annualCashContribPartner;

    let projCash = startingCashToday;
    const cashGrowthRate = 0.02;

    const effRetAgeCashBuf = getEffectiveRetirementAge(profile, false);
    for (let y = 0; y < yearsToCrash; y++) {
      const evalAge = safeCurrentAge + y;
      projCash = projCash * (1 + cashGrowthRate);
      if (evalAge < effRetAgeCashBuf) {
        projCash += totalAnnualCashContrib;
      }
    }
    existingCashAvailable = projCash;
  }

  const yearlyDetails: CashBufferYearDetail[] = [];
  let totalNetCashBufferRequired = 0;
  let totalGrossPensionAvoided = 0;
  let cumulativeCashUsed = 0;

  for (let i = 0; i < cashBufferYears; i++) {
    const age = crashStartAge + i;
    const yearOffset = age - safeCurrentAge;
    const calendarYear = currentYear + yearOffset;
    const inflationFactor = Math.pow(1 + inflation, Math.max(0, yearOffset));

    let incomeIncreaseFactor = inflationFactor;
    if (profile.incomeIncreaseMode === 'custom') {
      const customRate = (profile.customIncomeIncreasePercent ?? 0) / 100;
      incomeIncreaseFactor = Math.pow(1 + customRate, Math.max(0, yearOffset));
    }

    const baseIncomeTarget = getTargetIncomeForAge(profile, age);
    const targetNetIncome = baseIncomeTarget * incomeIncreaseFactor;

    // Guaranteed State Pension
    let statePension = 0;
    const primaryDeferralYears = profile.statePensionDeferralYears || 0;
    const primaryDeferralBoost = 1 + (0.058 * primaryDeferralYears);
    if ((profile.includeStatePension ?? true) && age >= (profile.statePensionAge || 67) + primaryDeferralYears) {
      const primaryYears = Math.min(35, profile.qualifyingYears ?? 35);
      if (primaryYears >= 10) {
        const primaryTripleLock = profile.enableTripleLock ?? true;
        const primaryIndexFactor = computeStatePensionIndexFactor(profile.expectedInflationRate ?? 2.5, yearOffset, primaryTripleLock);
        const primaryFull = profile.fullStatePensionAmount ?? STATE_PENSION_FULL_ANNUAL;
        const primaryAnnualCalculated = Math.round((primaryYears / 35) * primaryFull * 100) / 100;
        const primaryBaseAmount = profile.statePensionAmountAnnual ?? primaryAnnualCalculated;
        statePension += primaryBaseAmount * primaryIndexFactor * primaryDeferralBoost;
      }
    }
    if (profile.isCouplePlanning && (profile.partnerIncludeStatePension ?? true)) {
      const partnerAge = age + (safePartnerCurrentAge - safeCurrentAge);
      const partnerDeferralYears = profile.partnerStatePensionDeferralYears || 0;
      const partnerDeferralBoost = 1 + (0.058 * partnerDeferralYears);
      if (partnerAge >= (profile.partnerStatePensionAge || 67) + partnerDeferralYears) {
        const partnerYears = Math.min(35, profile.partnerQualifyingYears ?? 35);
        if (partnerYears >= 10) {
          const partnerTripleLock = profile.partnerEnableTripleLock ?? true;
          const partnerIndexFactor = computeStatePensionIndexFactor(profile.expectedInflationRate ?? 2.5, yearOffset, partnerTripleLock);
          const partnerFull = profile.partnerFullStatePensionAmount ?? STATE_PENSION_FULL_ANNUAL;
          const partnerAnnualCalculated = Math.round((partnerYears / 35) * partnerFull * 100) / 100;
          const partnerBaseAmount = profile.partnerStatePensionAmountAnnual ?? partnerAnnualCalculated;
          statePension += partnerBaseAmount * partnerIndexFactor * partnerDeferralBoost;
        }
      }
    }

    // Defined Benefit Pensions
    let dbIncome = 0;
    (profile.dbPensions || []).filter((p) => p.enabled).forEach((db) => {
      const isPartner = db.owner === 'partner';
      if (isPartner && !profile.isCouplePlanning) return;
      const ownerCurrentAge = isPartner ? safePartnerCurrentAge : safeCurrentAge;
      const evalAge = isPartner ? age + (safePartnerCurrentAge - safeCurrentAge) : age;
      const isUntilAge = db.durationOption === 'until_age' || (db.endAge !== undefined && db.endAge > 0);
      const isBeforeEndAge = !isUntilAge || (db.endAge !== undefined && evalAge <= db.endAge);
      if (evalAge >= db.startAge && isBeforeEndAge) {
        const effectiveStartAge = Math.max(db.startAge, ownerCurrentAge);
        const yearsInPayment = Math.max(0, evalAge - effectiveStartAge);
        const dbEscalation = db.inflationLinked ? Math.pow(1 + inflation, yearsInPayment) : 1;
        dbIncome += db.annualIncome * dbEscalation;
      }
    });

    // Fixed Income Streams (separate taxable streams from tax-free streams like PIP so PIP never consumes Personal Allowance)
    let taxableFixedIncome = 0;
    let taxFreeFixedIncome = 0;
    (profile.fixedIncomeStreams || []).filter((s) => s.enabled).forEach((stream) => {
      const isPartner = stream.owner === 'partner';
      if (isPartner && !profile.isCouplePlanning) return;
      const evalAge = isPartner ? age + (safePartnerCurrentAge - safeCurrentAge) : age;
      if (evalAge >= stream.startAge && (!stream.endAge || evalAge <= stream.endAge)) {
        const streamAmt = stream.inflationLinked ? stream.annualAmount * inflationFactor : stream.annualAmount;
        if (stream.type === 'taxable') {
          taxableFixedIncome += streamAmt;
        } else {
          taxFreeFixedIncome += streamAmt;
        }
      }
    });
    const fixedIncome = taxableFixedIncome + taxFreeFixedIncome;

    const totalTaxableGuaranteedIncome = statePension + dbIncome + taxableFixedIncome;
    const totalGuaranteedIncome = totalTaxableGuaranteedIncome + taxFreeFixedIncome;
    let taxFreePensionAvoided = 0;
    const isBracketStrategy = ['tax_optimizer', 'tax_free_bracket', 'basic_rate_bracket', 'higher_rate_bracket'].includes(profile.drawdownStrategy || 'isa_first');
    
    if (isBracketStrategy) {
      const paMult = getTaxBandInflationMultiplier(profile, currentYear + yearOffset, inflationFactor, currentYear);
      const singlePa = profile.customTaxBands?.enabled ? (profile.customTaxBands?.personalAllowance ?? 12570) : 12570;
      const paRoom = (profile.isCouplePlanning ? singlePa * 2 : singlePa) * paMult;
      // Only taxable guaranteed income (State Pension + DB + taxable fixed) consumes Personal Allowance; tax-free PIP does not
      const availablePA = Math.max(0, paRoom - totalTaxableGuaranteedIncome);
      taxFreePensionAvoided = Math.min(availablePA, Math.max(0, targetNetIncome - totalGuaranteedIncome));
    }

    const netCashBufferRequired = Math.max(0, targetNetIncome - totalGuaranteedIncome - taxFreePensionAvoided);

    // Approximate gross pension needed if drawn from pension
    const grossPensionAvoided = netCashBufferRequired > 0 ? (netCashBufferRequired / 0.85) : 0;

    cumulativeCashUsed += netCashBufferRequired;
    const isCoveredByExistingCash = existingCashAvailable >= cumulativeCashUsed;

    yearlyDetails.push({
      crashYearIndex: i + 1,
      age,
      calendarYear,
      targetNetIncome: Math.round(targetNetIncome),
      statePension: Math.round(statePension),
      dbIncome: Math.round(dbIncome),
      fixedIncome: Math.round(fixedIncome),
      totalGuaranteedIncome: Math.round(totalGuaranteedIncome),
      netCashBufferRequired: Math.round(netCashBufferRequired),
      grossPensionAvoided: Math.round(grossPensionAvoided),
      isCoveredByExistingCash,
    });

    totalNetCashBufferRequired += netCashBufferRequired;
    totalGrossPensionAvoided += grossPensionAvoided;
  }

  const shortfallOrSurplus = existingCashAvailable - totalNetCashBufferRequired;

  return {
    useCashBuffer: true,
    cashBufferYears,
    crashStartAge,
    totalNetCashBufferRequired: Math.round(totalNetCashBufferRequired),
    totalGrossPensionAvoided: Math.round(totalGrossPensionAvoided),
    existingCashAvailable: Math.round(existingCashAvailable),
    shortfallOrSurplus: Math.round(shortfallOrSurplus),
    isFullyCovered: shortfallOrSurplus >= 0,
    yearlyDetails,
  };
}

export interface AgePercentiles {
  age: number;
  year: number;
  isRetired: boolean;
  p10TotalPot: number;
  p25TotalPot: number;
  p50TotalPot: number; // Median
  p75TotalPot: number;
  p90TotalPot: number;
  p50PensionPot: number;
  p50IsaPot: number;
  p50CashGiaPot: number;
  p50GiltLadderPot?: number;
  survivalRate: number; // % of runs with pot > 0 at this age AND income met
  incomeSurvivalRate: number; // % of runs where income is met (even if pot is depleted)
  // Flexible / Dynamic Spending (Guyton-Klinger Guardrails) telemetry (populated when dynamicSpendingRules.enabled)
  p10RealSpending?: number;
  p25RealSpending?: number;
  p50RealSpending?: number;
  p75RealSpending?: number;
  p90RealSpending?: number;
  baselineRealSpending?: number;
  essentialFloorReal?: number;
  cutTriggerRate?: number; // % of sims where Capital Preservation Cut fired at this age
  prosperityTriggerRate?: number; // % of sims where Prosperity Raise fired at this age
  inflationSkipRate?: number; // % of sims where Inflation Skip fired at this age
  floorHitRate?: number; // % of sims cushioned at Essential Floor at this age
}

export interface FailureBreakdown {
  /** % of runs with an unfunded shortfall before pension access age while locked pension assets remain (> £100) */
  preNmpaBridgeFailureRate: number;
  /** % of runs that had a temporary liquidity shortfall or GK spending cut without total portfolio depletion */
  temporaryShortfallOrCutRate: number;
  /** % of runs where total wealth was completely exhausted (<= £100) with an unfunded shortfall */
  completeDepletionRate: number;
  /** % of runs delivering 100% of target spending every year with zero shortfalls and zero cuts */
  fullTargetUninterruptedRate: number;
}

export interface DynamicSpendingSummary {
  /** Mean 10th-percentile real spending across retired years (1-in-10 downside lifestyle budget) */
  avgLifetimeRealSpendingP10?: number;
  avgLifetimeRealSpendingP25: number;
  avgLifetimeRealSpendingP50: number;
  avgLifetimeRealSpendingP75: number;
  avgBaselineRealSpending: number;
  pctRunsWithAnyCut: number;
  /** % of runs where real spending EVER drops < 99.5% of Original Real Target (excludes harmless trims of prior prosperity raises) */
  pctRunsWithBelowTargetCut?: number;
  /** % of runs where real spending EVER drops < 90% of Original Real Target (genuine >10% belt-tightening) */
  pctRunsWithMaterialCut?: number;
  pctRunsWithAnyRaise: number;
  pctRunsWithFloorHit: number;
  avgCutsPerRun: number;
  avgRaisesPerRun: number;
  peakCutAge: number;
  peakCutRate: number;
  peakRaiseAge: number;
  peakRaiseRate: number;
  /** Average % below baseline target in years where spending is below target */
  avgCutMagnitudePct?: number;
  /** 90th-percentile worst single-year % cut across all simulations */
  p90WorstCutMagnitudePct?: number;
  /** Average longest consecutive streak of below-target years (across runs that cut) */
  avgConsecutiveCutYears?: number;
  /** 90th-percentile longest consecutive streak of below-target years across all runs */
  p90ConsecutiveCutYears?: number;
  /** % of runs whose lifetime average spending is >= 99.5% of baseline target */
  probMeeting100Pct?: number;
  /** % of runs whose lifetime average spending is >= 95% of baseline target */
  probMeeting95Pct?: number;
  /** % of runs whose lifetime average spending is >= 90% of baseline target */
  probMeeting90Pct?: number;
  /** Median (P50) cumulative real lifetime underspending vs baseline target (£ Today's money) */
  p50CumulativeUnderspendReal?: number;
  /** 90th-percentile (P90) cumulative real lifetime underspending vs baseline target (£ Today's money) */
  p90CumulativeUnderspendReal?: number;
  /** Average years for a below-target episode to recover back to >=99.5% of baseline target */
  avgRecoveryYearsToTarget?: number;
  /** % of below-target episodes that recover back to >=99.5% of baseline target before horizon end */
  pctEpisodesRecovering?: number;
  /** Mutually exclusive Spending-Reduction Severity Histogram buckets (% of all simulations, summing to 100%) */
  severityNoMaterialCutPct?: number;    // < 0.5% max reduction
  severityMildCutPct?: number;          // 0.5% to < 5.0%
  severityModerateCutPct?: number;      // 5.0% to < 10.0%
  severitySignificantCutPct?: number;   // 10.0% to < 20.0%
  severitySevereCutPct?: number;        // >= 20.0%
  /** Median longest consecutive years below target (among runs that dipped below target) */
  medianCutDurationYears?: number;
  /** Maximum longest consecutive period below target observed across all simulations */
  maxConsecutiveCutYears?: number;
  /** Mean cumulative real lifetime spending shortfall vs baseline target across all simulations (£ Today's money) */
  avgCumulativeUnderspendReal?: number;
}

export interface MonteCarloReproducibilityMeta {
  prngAlgorithm: 'mulberry32';
  shockMatrixSeed: number;
  distribution: string;
  driftEquation: string;
  accumNetMeanPct: number;
  decumNetMeanPct: number;
  accumVolPct: number;
  decumVolPct: number;
}

export interface MonteCarloResult {
  params: Required<MonteCarloParams>;
  agePercentiles: AgePercentiles[];
  percentiles: (AgePercentiles & {
    p10: number;
    p25: number;
    p50: number;
    p75: number;
    p90: number;
  })[];
  paths?: {
    mc10Returns: number[];
    mc50Returns: number[];
    mc90Returns: number[];
  };
  successRateTargetAge: number; // % runs lasting to maxAge or target age (e.g. 85)
  successRateAge80: number;
  successRateAge85: number;
  incomeSuccessRateAge85: number; // % of runs with income needs met at age 85
  successRateAge90: number;
  successRate: number; // overall success rate
  medianRetirementPot: number;
  p10RetirementPot: number;
  p90RetirementPot: number;
  medianEndPot: number;
  p10EndPot: number;
  p90EndPot: number;
  medianFinalWealth: number;
  p10FinalWealth: number;
  medianDepletionAge?: number;
  dynamicSpendingSummary?: DynamicSpendingSummary;
  failureBreakdown?: FailureBreakdown;
  reproducibilityMeta?: MonteCarloReproducibilityMeta;
}

// 32-bit Mulberry32 PRNG for deterministic, reproducible simulation runs
function mulberry32(seed: number): () => number {
  return function () {
    let t = (seed += 0x6d2b79f5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Box-Muller transform for standard normal random variable N(0,1)
function randomNormal(mean = 0, stdDev = 1, prng?: () => number): number {
  const rng = prng || Math.random;
  let u = 0;
  let v = 0;
  while (u === 0) u = rng();
  while (v === 0) v = rng();
  const z = Math.sqrt(-2.0 * Math.log(u)) * Math.cos(2.0 * Math.PI * v);
  return mean + z * stdDev;
}

// Variance-normalized Student-t (df=5) random shock for fat-tailed market crash modeling.
// Has mean 0 and variance 1.0, matching volatility scale while producing ~5x more 3-sigma+ tail events.
function randomFatTailShock(prng?: () => number, df = 5): number {
  const z = randomNormal(0, 1, prng);
  let chi2 = 0;
  for (let i = 0; i < df; i++) {
    const g = randomNormal(0, 1, prng);
    chi2 += g * g;
  }
  const t = z / Math.sqrt(Math.max(1e-6, chi2 / df));
  const varianceScale = Math.sqrt(df / Math.max(1, df - 2)); // sqrt(5/3) ≈ 1.291
  return Math.max(-6.5, Math.min(6.5, t / varianceScale));
}

export interface RecommendedVolatilityResult {
  accumVol: number;
  decVol: number;
  equityPctAccum: number;
  equityPctDecum: number;
  source: 'allocation' | 'implied_return';
}

/**
 * Estimates realistic annual portfolio volatility (%) from either the user's configured
 * Equity/Bond/Cash allocation split or (if disabled) the equity weight implied by their
 * expected return assumptions (16% equity vol, 6% bond vol, 1% cash vol, 0.2 eq-bond corr).
 */
export function getRecommendedAllocationVolatility(profile: UserProfile): RecommendedVolatilityResult {
  const calcVol = (eqPct: number, bondPct: number, cashPct: number): number => {
    const total = Math.max(1, eqPct + bondPct + cashPct);
    const wE = Math.max(0, eqPct) / total;
    const wB = Math.max(0, bondPct) / total;
    const wC = Math.max(0, cashPct) / total;
    const sE = wE * 16.0;
    const sB = wB * 6.0;
    const sC = wC * 1.0;
    const corrEB = 0.2;
    const vol = Math.sqrt(sE * sE + sB * sB + sC * sC + 2 * corrEB * sE * sB);
    return Math.round(vol * 10) / 10;
  };

  if (profile.assetAllocationSplit?.enabled) {
    const acc = profile.assetAllocationSplit.accumulation || { equity: 80, bond: 15, cash: 5 };
    const dec = profile.assetAllocationSplit.decumulation || { equity: 60, bond: 30, cash: 10 };
    return {
      accumVol: calcVol(acc.equity ?? 80, acc.bond ?? 15, acc.cash ?? 5),
      decVol: calcVol(dec.equity ?? 60, dec.bond ?? 30, dec.cash ?? 10),
      equityPctAccum: Math.round(acc.equity ?? 80),
      equityPctDecum: Math.round(dec.equity ?? 60),
      source: 'allocation',
    };
  }

  // Fallback: infer implied equity weight from expected nominal returns (2% cash -> 8% equity)
  const accRet = profile.expectedInvestmentReturn ?? 7.0;
  const decRet = profile.postRetirementReturn ?? accRet;
  const impEqAcc = Math.round(Math.max(0, Math.min(100, ((accRet - 2.0) / 6.0) * 100)));
  const impEqDec = Math.round(Math.max(0, Math.min(100, ((decRet - 2.0) / 6.0) * 100)));
  return {
    accumVol: calcVol(impEqAcc, Math.max(0, 100 - impEqAcc - 5), 5),
    decVol: calcVol(impEqDec, Math.max(0, 100 - impEqDec - 5), 5),
    equityPctAccum: impEqAcc,
    equityPctDecum: impEqDec,
    source: 'implied_return',
  };
}

// Quick percentile calculation from sorted array
function getPercentile(sortedArr: number[], percentile: number): number {
  if (sortedArr.length === 0) return 0;
  const index = (percentile / 100) * (sortedArr.length - 1);
  const lower = Math.floor(index);
  const upper = Math.ceil(index);
  const weight = index - lower;
  if (upper >= sortedArr.length) return sortedArr[sortedArr.length - 1];
  return sortedArr[lower] * (1 - weight) + sortedArr[upper] * weight;
}

// Pre-generated 10,000 x 100 standard normal shock matrix N(0,1) (~4 MB Float32Array).
// Normalised shocks are independent of any user plan and are scaled on the fly by
// each plan's mean return & volatility, eliminating millions of Box-Muller calls on load.
const SHOCK_MATRIX_MAX_SIMS = 10000;
const SHOCK_MATRIX_MAX_YEARS = 100;
let preGeneratedShockMatrix: Float32Array | null = null;
let preGeneratedFatTailShockMatrix: Float32Array | null = null;

export function getPreGeneratedShockMatrix(): Float32Array {
  if (!preGeneratedShockMatrix) {
    const matrix = new Float32Array(SHOCK_MATRIX_MAX_SIMS * SHOCK_MATRIX_MAX_YEARS);
    const rng = mulberry32(20260406);
    for (let i = 0; i < matrix.length; i++) {
      matrix[i] = randomNormal(0, 1, rng);
    }
    preGeneratedShockMatrix = matrix;
  }
  return preGeneratedShockMatrix;
}

export function getPreGeneratedFatTailShockMatrix(): Float32Array {
  if (!preGeneratedFatTailShockMatrix) {
    const matrix = new Float32Array(SHOCK_MATRIX_MAX_SIMS * SHOCK_MATRIX_MAX_YEARS);
    const rng = mulberry32(20260407);
    for (let i = 0; i < matrix.length; i++) {
      matrix[i] = randomFatTailShock(rng, 5);
    }
    preGeneratedFatTailShockMatrix = matrix;
  }
  return preGeneratedFatTailShockMatrix;
}

export function warmMonteCarloShockMatrix(): void {
  getPreGeneratedShockMatrix();
}

function sampleLogNormalReturnFromZ(meanReturn: number, volatility: number, z: number): number {
  const safeBase = Math.max(0.01, 1 + (Number.isFinite(meanReturn) ? meanReturn : 0));
  const safeVol = Math.max(0, Number.isFinite(volatility) ? volatility : 0);
  const drift = Math.log(safeBase) - 0.5 * safeVol * safeVol;
  return Math.exp(drift + safeVol * z) - 1;
}

function sampleLogNormalReturn(meanReturn: number, volatility: number, prng?: () => number, useFatTails = false): number {
  const z = useFatTails ? randomFatTailShock(prng, 5) : randomNormal(0, 1, prng);
  return sampleLogNormalReturnFromZ(meanReturn, volatility, z);
}

export function runMonteCarloSimulation(
  profile: UserProfile,
  pots: InvestmentPots,
  taxResult: TaxCalculationResult,
  customParams?: MonteCarloParams
): MonteCarloResult {
  const numSimulations = Math.max(10, Math.min(10000, Math.floor(Number(customParams?.numSimulations) || 10000)));
  const accumulationVolatility = (customParams?.accumulationVolatility ?? 12.0) / 100;
  const decumulationVolatility = (customParams?.decumulationVolatility ?? 8.0) / 100;
  
  const safeCurrentAge = Math.max(18, Math.min(100, Number(profile.currentAge) || 30));
  const maxAgeInput = Math.floor(Number(customParams?.maxAge) || 95);
  const effectiveMaxAge = Math.max(safeCurrentAge + 1, maxAgeInput);

  const marketScenario = customParams?.marketScenario || 'standard';

  const inflation = (profile.expectedInflationRate ?? 2.5) / 100;
  let meanAccumReturn = getEffectiveAccumulationReturn(profile.expectedInvestmentReturn ?? 6.0, profile.assetAllocationSplit, profile.investmentFees) / 100;
  let meanDecumReturn = getEffectiveDecumulationReturn(profile.postRetirementReturn ?? 4.5, profile.assetAllocationSplit, profile.investmentFees) / 100;

  const stressedReturnDrop = (customParams?.stressedReturnDropPercent ?? 2.0) / 100;
  const crashStartAge = customParams?.crashStartAge ?? getEffectiveRetirementAge(profile, false);
  const crashDuration = Math.max(1, customParams?.crashDurationYears ?? 2);

  const getCrashDropForYearIndex = (yearIdx: number): number => {
    if (customParams?.crashYearDropsPercent && customParams.crashYearDropsPercent[yearIdx] !== undefined) {
      return customParams.crashYearDropsPercent[yearIdx] / 100;
    }
    if (yearIdx === 0) return (customParams?.crashDepthPercent ?? 30.0) / 100;
    if (yearIdx === 1) return 0.15;
    return 0.10;
  };

  if (marketScenario === 'stressed') {
    meanAccumReturn -= stressedReturnDrop;
    meanDecumReturn -= stressedReturnDrop;
  }

  const pensionAccessAge = getPensionAccessAge(profile);
  const partnerPensionAccessAge = profile.isCouplePlanning ? getPartnerPensionAccessAge(profile) : 57;
  const lumpSumTakeAge = getLumpSumTakeAge(profile);
  const partnerLumpSumTakeAge = profile.isCouplePlanning ? getPartnerLumpSumTakeAge(profile) : 57;
  const maxLsa = getLsaLimit(profile);
  const partnerMaxLsa = profile.isCouplePlanning ? getPartnerLsaLimit(profile) : maxLsa;

  const cleanPots = sanitizePots(pots, pots ? ZERO_POTS : DEFAULT_POTS);
  const iterSeed = customParams?.iterationSeed ?? 0;
  const baseSeed = iterSeed * 7919 +
    Math.abs(
      Math.round(
        safeCurrentAge * 1013 +
        Number(profile.targetRetirementAge || 60) * 317 +
        Number(profile.targetRetirementIncomeAnnual || 30000) % 50000 +
        (cleanPots.workplacePensionBalance || 0) % 10000 +
        (cleanPots.stocksAndSharesIsaBalance || 0) % 10000 +
        numSimulations +
        (marketScenario === 'stressed' ? 777 : marketScenario === 'early_crash' ? 999 : 333)
      )
    ) || 1234567;
  const prng = mulberry32(baseSeed);
  const partnerFallback = profile.isCouplePlanning ? DEFAULT_PARTNER_POTS : ZERO_POTS;
  const partnerPots = sanitizePots(
    profile.partnerPots,
    profile.partnerPots
      ? ZERO_POTS
      : {
          ...partnerFallback,
          workplacePensionBalance: profile.partnerWorkplacePensionBalance ?? partnerFallback.workplacePensionBalance,
          sippBalance: profile.partnerSippBalance ?? partnerFallback.sippBalance,
          stocksAndSharesIsaBalance: profile.partnerIsaBalance ?? partnerFallback.stocksAndSharesIsaBalance,
        }
  );

  const partnerTaxResult = profile.isCouplePlanning ? calculatePartnerUKTax(profile, partnerPots) : null;

function parseAnnuityTypeConfig(type?: string) {
  const str = type || '';
  const isInflationLinked = str.includes('inflation_linked');
  let fixedEscalationRate: number | undefined = undefined;
  if (str.includes('_3')) {
    fixedEscalationRate = 0.03;
  } else if (str.includes('_5')) {
    fixedEscalationRate = 0.05;
  }
  return { isInflationLinked, fixedEscalationRate };
}

  // Annual contribution totals (regular ongoing recurring contributions; one-offs and transfers added separately)
  const annualPensionContribution = taxResult.regularPensionContributionsAnnual ?? taxResult.totalPensionContributionsAnnual;
  const annualIsaContribution = (taxResult.regularIsaContributionsAnnual ?? taxResult.totalIsaContributionsAnnual) + taxResult.lisaGovernmentBonusAnnual;
  const annualCashGiaContribution = taxResult.regularCashGiaContributionsAnnual ?? taxResult.totalCashGiaContributionsAnnual ?? ((cleanPots.giaMonthlyContribution + cleanPots.cashSavingsMonthlyContribution) * 12);

  const partnerAnnualPensionContrib = partnerTaxResult
    ? (partnerTaxResult.regularPensionContributionsAnnual ?? partnerTaxResult.totalPensionContributionsAnnual)
    : 0;
  const partnerAnnualIsaContrib = partnerTaxResult
    ? ((partnerTaxResult.regularIsaContributionsAnnual ?? partnerTaxResult.totalIsaContributionsAnnual) + partnerTaxResult.lisaGovernmentBonusAnnual)
    : 0;
  const partnerAnnualCashGiaContrib = partnerTaxResult
    ? (partnerTaxResult.regularCashGiaContributionsAnnual ?? partnerTaxResult.totalCashGiaContributionsAnnual ?? ((partnerPots.giaMonthlyContribution + partnerPots.cashSavingsMonthlyContribution) * 12))
    : 0;

  const numYears = Math.max(1, effectiveMaxAge - safeCurrentAge + 1);
  const usePreGeneratedShocks =
    iterSeed === 0 &&
    numSimulations <= SHOCK_MATRIX_MAX_SIMS &&
    numYears <= SHOCK_MATRIX_MAX_YEARS;
  const useFatTails = Boolean(customParams?.useFatTails);
  const shockMatrix = usePreGeneratedShocks
    ? (useFatTails ? getPreGeneratedFatTailShockMatrix() : getPreGeneratedShockMatrix())
    : null;

  // Matrix to hold results: simulations[simIndex][yearIndex]
  const simTotalPots: number[][] = Array.from({ length: numSimulations }, () => new Array(numYears).fill(0));
  const simPensionPots: number[][] = Array.from({ length: numSimulations }, () => new Array(numYears).fill(0));
  const simIsaPots: number[][] = Array.from({ length: numSimulations }, () => new Array(numYears).fill(0));
  const simCashGiaPots: number[][] = Array.from({ length: numSimulations }, () => new Array(numYears).fill(0));
  const simGiltPots: number[][] = Array.from({ length: numSimulations }, () => new Array(numYears).fill(0));
  const simRemainingNeeded: number[][] = Array.from({ length: numSimulations }, () => new Array(numYears).fill(0));
  
  const depletionAges: number[] = [];

  const safePartnerCurrentAge = Math.max(18, Math.min(100, Number(profile.partnerCurrentAge) || safeCurrentAge));
  const safeTargetRetirementAge = getEffectiveRetirementAge(profile, false);
  const safePartnerTargetRetirementAge = profile.isCouplePlanning
    ? getEffectiveRetirementAge(profile, true)
    : safeTargetRetirementAge;
  const isaLimit = (profile.customTaxBands?.enabled && profile.customTaxBands?.isaAnnualAllowance !== undefined)
    ? profile.customTaxBands.isaAnnualAllowance
    : ISA_ANNUAL_LIMIT;
  const lisaLimit = (profile.customTaxBands?.enabled && profile.customTaxBands?.lisaAnnualAllowance !== undefined)
    ? profile.customTaxBands.lisaAnnualAllowance
    : LISA_ANNUAL_LIMIT;
  const cashReturnRate = (profile.potReturnOverrides?.enabled && profile.potReturnOverrides.cashSavingsReturn !== undefined)
    ? (Number(profile.potReturnOverrides.cashSavingsReturn) || 0) / 100
    : (profile.assetAllocationSplit?.enabled
      ? (Number(profile.assetAllocationSplit.assetClassReturns?.cashReturn) ?? 2.0) / 100
      : 0.02);
  const cashIsaReturnRate = (profile.potReturnOverrides?.enabled && profile.potReturnOverrides.cashIsaReturn !== undefined)
    ? (Number(profile.potReturnOverrides.cashIsaReturn) || 0) / 100
    : cashReturnRate;
  const cashYield = cashReturnRate;

  const simDecumReturns: number[][] = Array.from({ length: numSimulations }, () => []);
  const trackDynamicSpending = Boolean(profile.dynamicSpendingRules?.enabled);
  const simRealSpending: Float32Array[] | null = trackDynamicSpending
    ? Array.from({ length: numYears }, () => new Float32Array(numSimulations))
    : null;
  const cutTriggerCounts = trackDynamicSpending ? new Int32Array(numYears) : null;
  const prosperityTriggerCounts = trackDynamicSpending ? new Int32Array(numYears) : null;
  const inflationSkipCounts = trackDynamicSpending ? new Int32Array(numYears) : null;
  const floorHitCounts = trackDynamicSpending ? new Int32Array(numYears) : null;
  let runsWithAnyCut = 0;
  let runsWithAnyRaise = 0;
  let runsWithFloorHit = 0;
  let totalCutsAcrossAllRuns = 0;
  let totalRaisesAcrossAllRuns = 0;
  let runsWithPreNmpaBridgeFailure = 0;
  let runsWithCompleteDepletion = 0;
  let runsWithTempShortfallOrCut = 0;
  let runsWithFullTargetUninterrupted = 0;
  let totalBelowTargetCutPctSum = 0;
  let totalBelowTargetYears = 0;
  const simMaxCutPcts = trackDynamicSpending ? new Float32Array(numSimulations) : null;
  const simMaxBelowStreaks = trackDynamicSpending ? new Int32Array(numSimulations) : null;
  const simLifetimeDeliveryPcts = trackDynamicSpending ? new Float32Array(numSimulations) : null;
  const simCumUnderspendReals = trackDynamicSpending ? new Float32Array(numSimulations) : null;
  let totalBelowEpisodes = 0;
  let totalRecoveredEpisodes = 0;
  let totalRecoveredEpisodeYears = 0;
  const baseCalYrMc = new Date().getFullYear();
  const mortgageSchedule = computeMortgageSchedule(profile, effectiveMaxAge);
  const mcPriGiltSummary = profile.giltLadderConfig?.enabled
    ? calculateGiltLadder({ ...profile.giltLadderConfig, owner: 'primary' }, profile, cleanPots)
    : null;
  const mcPartGiltSummary = profile.isCouplePlanning && profile.partnerGiltLadderConfig?.enabled
    ? calculateGiltLadder({ ...profile.partnerGiltLadderConfig, owner: 'partner' }, profile, partnerPots)
    : null;

  for (let sim = 0; sim < numSimulations; sim++) {
    let simHadCut = false;
    let simHadRaise = false;
    let simHadFloorHit = false;
    let simPreNmpaBridgeFailure = false;
    let simCompleteDepletion = false;
    let simSumActualSpend = 0;
    let simSumBaseSpend = 0;
    let simMaxCutPct = 0;
    let simCurrentBelowStreak = 0;
    let simMaxBelowStreak = 0;
    let simCumUnderspendReal = 0;
    let mcPropertyValue = profile.propertyDownsizePlan?.enabled ? profile.propertyDownsizePlan.currentPropertyValue : 0;
    let mcHasDownsized = false;
    let mcPriGiltPurchased = false;
    let mcPartGiltPurchased = false;
    let mcPriGiltFundedFraction = 0;
    let mcPartGiltFundedFraction = 0;

    let primaryUncrystallisedPot = cleanPots.workplacePensionBalance + cleanPots.sippBalance;
    let primaryCrystallisedPot = 0;
    let primaryTaxFreeInheritedPensionPot = 0; // Pre-75 Partner Death Beneficiary FAD (0% Income Tax, ITEPA 2003 s.579CZA)
    let partnerUncrystallisedPot = profile.isCouplePlanning ? (partnerPots.workplacePensionBalance + partnerPots.sippBalance) : 0;
    let partnerCrystallisedPot = 0;

    let primarySsIsaPot = cleanPots.stocksAndSharesIsaBalance;
    let primaryCashIsaPot = cleanPots.cashIsaBalance;
    let primaryLisaPot = cleanPots.lisaBalance;
    let partnerSsIsaPot = profile.isCouplePlanning ? partnerPots.stocksAndSharesIsaBalance : 0;
    let partnerCashIsaPot = profile.isCouplePlanning ? partnerPots.cashIsaBalance : 0;
    let partnerLisaPot = profile.isCouplePlanning ? partnerPots.lisaBalance : 0;

    let primaryGiaPot = cleanPots.giaBalance;
    let primaryCashSavingsPot = cleanPots.cashSavingsBalance + (cleanPots.premiumBondsBalance ?? 0);
    let partnerGiaPot = profile.isCouplePlanning ? partnerPots.giaBalance : 0;
    let partnerCashSavingsPot = profile.isCouplePlanning ? partnerPots.cashSavingsBalance + (partnerPots.premiumBondsBalance ?? 0) : 0;

    let primaryPensionPot = primaryUncrystallisedPot + primaryCrystallisedPot;
    let partnerPensionPot = partnerUncrystallisedPot + partnerCrystallisedPot;
    let primaryIsaPot = primarySsIsaPot + primaryCashIsaPot + primaryLisaPot;
    let partnerIsaPot = partnerSsIsaPot + partnerCashIsaPot + partnerLisaPot;
    let primaryCashGiaPot = primaryGiaPot + primaryCashSavingsPot;
    let partnerCashGiaPot = partnerGiaPot + partnerCashSavingsPot;

    let pensionPot = primaryPensionPot + partnerPensionPot;
    let isaPot = primaryIsaPot + partnerIsaPot;
    let cashGiaPot = primaryCashGiaPot + partnerCashGiaPot;

    const syncPotTotals = () => {
      primaryUncrystallisedPot = Math.max(0, primaryUncrystallisedPot);
      primaryCrystallisedPot = Math.max(0, primaryCrystallisedPot);
      primaryTaxFreeInheritedPensionPot = Math.max(0, primaryTaxFreeInheritedPensionPot);
      partnerUncrystallisedPot = Math.max(0, partnerUncrystallisedPot);
      partnerCrystallisedPot = Math.max(0, partnerCrystallisedPot);
      primarySsIsaPot = Math.max(0, primarySsIsaPot);
      primaryCashIsaPot = Math.max(0, primaryCashIsaPot);
      primaryLisaPot = Math.max(0, primaryLisaPot);
      partnerSsIsaPot = Math.max(0, partnerSsIsaPot);
      partnerCashIsaPot = Math.max(0, partnerCashIsaPot);
      partnerLisaPot = Math.max(0, partnerLisaPot);
      primaryGiaPot = Math.max(0, primaryGiaPot);
      primaryCashSavingsPot = Math.max(0, primaryCashSavingsPot);
      partnerGiaPot = Math.max(0, partnerGiaPot);
      partnerCashSavingsPot = Math.max(0, partnerCashSavingsPot);

      primaryPensionPot = primaryUncrystallisedPot + primaryCrystallisedPot + primaryTaxFreeInheritedPensionPot;
      partnerPensionPot = partnerUncrystallisedPot + partnerCrystallisedPot;
      primaryIsaPot = primarySsIsaPot + primaryCashIsaPot + primaryLisaPot;
      partnerIsaPot = partnerSsIsaPot + partnerCashIsaPot + partnerLisaPot;
      primaryCashGiaPot = primaryGiaPot + primaryCashSavingsPot;
      partnerCashGiaPot = partnerGiaPot + partnerCashSavingsPot;

      pensionPot = primaryPensionPot + partnerPensionPot;
      isaPot = primaryIsaPot + partnerIsaPot;
      cashGiaPot = primaryCashGiaPot + partnerCashGiaPot;
    };

    const getUnmaturedGiltValue = (evalAge: number, evalPartnerAge: number): number => {
      let val = 0;
      if (mcPriGiltSummary && mcPriGiltPurchased && mcPriGiltFundedFraction > 0) {
        val += mcPriGiltSummary.rungs
          .filter((r) => r.age > evalAge)
          .reduce((sum, r) => sum + (r.purchaseCost || 0), 0) * mcPriGiltFundedFraction;
      }
      if (mcPartGiltSummary && mcPartGiltPurchased && mcPartGiltFundedFraction > 0 && !partnerDead) {
        val += mcPartGiltSummary.rungs
          .filter((r) => r.age > evalPartnerAge)
          .reduce((sum, r) => sum + (r.purchaseCost || 0), 0) * mcPartGiltFundedFraction;
      }
      return val;
    };

    let annuityPurchased = false;
    let partnerAnnuityPurchased = false;
    let pclsTaken = false;
    let partnerPclsTaken = false;

    const priorPrimaryDbLumpSum = (profile.dbPensions || [])
      .filter((p) => p.enabled && (p.owner || 'primary') !== 'partner' && (p.startAge || 65) < safeCurrentAge)
      .reduce((sum, p) => sum + (p.taxFreeLumpSum || 0), 0);
    const priorPartnerDbLumpSum = (profile.dbPensions || [])
      .filter((p) => p.enabled && p.owner === 'partner' && (p.startAge || 65) < safePartnerCurrentAge)
      .reduce((sum, p) => sum + (p.taxFreeLumpSum || 0), 0);

    let primaryCumulativeTaxFreeDrawn = priorPrimaryDbLumpSum;
    let gkMultiplier = 1.0;
    let initialWithdrawalRate = 0;
    let prevPhaseBaseTarget: number | null = null;
    let prevRealNetNeed: number | null = null;
    let partnerCumulativeTaxFreeDrawn = priorPartnerDbLumpSum;
    let depletedAtAge: number | null = null;
    let partnerDead = false;

    const mcAnnuityStreams: Array<{
      baseNominal: number;
      isInflationLinked: boolean;
      fixedEscalationRate?: number;
      durationOption: string;
      durationUntilAge: number;
      owner: 'primary' | 'partner';
      purchaseInflationFactor: number;
      purchaseYearOffset: number;
    }> = [];

    for (let yr = 0; yr < numYears; yr++) {
      const age = safeCurrentAge + yr;
      const partnerAge = age + (safePartnerCurrentAge - safeCurrentAge);

      // Partner Mortality Inheritance (start of year loop, matching projectionEngine.ts)
      if (profile.isCouplePlanning && !partnerDead && partnerAge >= (profile.partnerLifeExpectancyAge ?? profile.lifeExpectancyAge ?? 95)) {
        partnerDead = true;
        // Pre-75 vs Post-75 Partner Death Beneficiary FAD (ITEPA 2003 s.579CZA)
        if (partnerAge < 75) {
          primaryTaxFreeInheritedPensionPot += partnerUncrystallisedPot + partnerCrystallisedPot;
        } else {
          primaryCrystallisedPot += partnerUncrystallisedPot + partnerCrystallisedPot;
        }
        primarySsIsaPot += partnerSsIsaPot;
        primaryCashIsaPot += partnerCashIsaPot;
        primaryLisaPot += partnerLisaPot;
        primaryGiaPot += partnerGiaPot;
        primaryCashSavingsPot += partnerCashSavingsPot;

        partnerUncrystallisedPot = 0;
        partnerCrystallisedPot = 0;
        partnerSsIsaPot = 0;
        partnerCashIsaPot = 0;
        partnerLisaPot = 0;
        partnerGiaPot = 0;
        partnerCashSavingsPot = 0;
        syncPotTotals();
      }

      const isRetired = age >= safeTargetRetirementAge;
      const calendarYearMc = baseCalYrMc + yr;
      const primaryTransitionWorkFrac = isRetired
        ? getPrimaryTransitionWorkingFraction(profile, calendarYearMc, age, safeTargetRetirementAge)
        : 0;
      const isPartnerWorking = profile.isCouplePlanning && !partnerDead && partnerAge < safePartnerTargetRetirementAge;
      const isPhasedPrimary = profile.crystallisationMode === 'phased_tranches';
      const isPhasedPartner = profile.partnerCrystallisationMode === 'phased_tranches';
      const canAccessPension = age >= pensionAccessAge;
      const partnerCanAccessPension = profile.isCouplePlanning && !partnerDead && partnerAge >= partnerPensionAccessAge;
      const inflationFactor = Math.pow(1 + inflation, yr);

      // Compute tax results upfront for working owners (with optional salary & contribution escalation)
      const {
        evalProfile: taxEvalProfile,
        evalPrimaryPots: taxEvalPrimaryPots,
        evalPartnerPots: taxEvalPartnerPots,
      } = buildEscalatedTaxInputs(profile, cleanPots, partnerPots, yr);
      const priMcTaxProfile = primaryTransitionWorkFrac > 0
        ? { ...taxEvalProfile, targetRetirementInputMode: 'age' as const, targetRetirementAge: age + 1 }
        : taxEvalProfile;
      const priMcTaxEvalAge = primaryTransitionWorkFrac > 0
        ? getPrimaryTransitionBiologicalAge(profile, age)
        : age;
      const primaryTaxThisYr = (!isRetired || primaryTransitionWorkFrac > 0)
        ? calculateUKTax(priMcTaxProfile, taxEvalPrimaryPots, false, priMcTaxEvalAge)
        : null;
      const partnerTaxThisYr = isPartnerWorking ? calculatePartnerUKTax(taxEvalProfile, taxEvalPartnerPots, partnerAge) : null;

      const priMcWorkScale = !isRetired ? 1 : primaryTransitionWorkFrac;
      let primaryIsaSubscribedThisYear = (primaryTaxThisYr && priMcWorkScale > 0)
        ? Math.min(isaLimit, Math.max(0, (primaryTaxThisYr.regularIsaContributionsAnnual ?? 0) * priMcWorkScale))
        : 0;
      let primaryLisaSubscribedThisYear = (primaryTaxThisYr && priMcWorkScale > 0)
        ? Math.min(lisaLimit, Math.max(0, (primaryTaxThisYr.regularLisaContributionsAnnual ?? 0) * priMcWorkScale))
        : 0;
      let partnerIsaSubscribedThisYear = partnerTaxThisYr
        ? Math.min(isaLimit, Math.max(0, partnerTaxThisYr.regularIsaContributionsAnnual ?? 0))
        : 0;
      let partnerLisaSubscribedThisYear = partnerTaxThisYr
        ? Math.min(lisaLimit, Math.max(0, partnerTaxThisYr.regularLisaContributionsAnnual ?? 0))
        : 0;

      let spentOrDebtCreditThisYr = 0;

      const getAccessibleIsaNet = (owner: 'primary' | 'partner', includePenalisedLisa: boolean = false): number => {
        if (owner === 'partner') {
          const lisaNet = partnerAge >= LISA_PENALTY_FREE_AGE
            ? partnerLisaPot
            : (includePenalisedLisa ? partnerLisaPot * (1 - LISA_EARLY_WITHDRAWAL_PENALTY) : 0);
          return partnerSsIsaPot + partnerCashIsaPot + lisaNet;
        }
        const lisaNet = age >= LISA_PENALTY_FREE_AGE
          ? primaryLisaPot
          : (includePenalisedLisa ? primaryLisaPot * (1 - LISA_EARLY_WITHDRAWAL_PENALTY) : 0);
        return primarySsIsaPot + primaryCashIsaPot + lisaNet;
      };

      const currentProtectedCashBuffer = getProtectedCashBufferForAge(profile, age, inflationFactor);
      const getHouseholdCashBufferFloors = (): { priFloor: number; partFloor: number } => {
        if (currentProtectedCashBuffer <= 0) return { priFloor: 0, partFloor: 0 };
        const coupleActive = Boolean(profile.isCouplePlanning && !partnerDead);
        const totalCashSav = primaryCashSavingsPot + (coupleActive ? partnerCashSavingsPot : 0);
        if (totalCashSav <= currentProtectedCashBuffer) {
          return {
            priFloor: primaryCashSavingsPot,
            partFloor: coupleActive ? partnerCashSavingsPot : 0,
          };
        }
        if (!coupleActive || partnerCashSavingsPot <= 0) {
          return { priFloor: Math.min(primaryCashSavingsPot, currentProtectedCashBuffer), partFloor: 0 };
        }
        if (primaryCashSavingsPot <= 0) {
          return { priFloor: 0, partFloor: Math.min(partnerCashSavingsPot, currentProtectedCashBuffer) };
        }
        const priFloor = Math.min(primaryCashSavingsPot, currentProtectedCashBuffer * (primaryCashSavingsPot / totalCashSav));
        const partFloor = Math.min(partnerCashSavingsPot, Math.max(0, currentProtectedCashBuffer - priFloor));
        return { priFloor, partFloor };
      };

      const getAccessiblePrimaryPensionPot = (): number =>
        canAccessPension ? primaryPensionPot : (primaryCrystallisedPot + primaryTaxFreeInheritedPensionPot);

      const deductOwnerPot = (
        potType: 'pension' | 'isa' | 'cashGia',
        amount: number,
        isPartner: boolean,
        allowPenalisedLisa: boolean = false,
        allowDipProtectedBuffer: boolean = false
      ): number => {
        if (amount <= 0) return 0;
        let deducted = 0;
        if (potType === 'pension') {
          if (isPartner) {
            const fromCryst = Math.min(partnerCrystallisedPot, amount);
            partnerCrystallisedPot -= fromCryst;
            const fromUncryst = Math.min(partnerUncrystallisedPot, amount - fromCryst);
            partnerUncrystallisedPot -= fromUncryst;
            deducted = fromCryst + fromUncryst;
          } else {
            // Draw Pre-75 Beneficiary FAD (0% tax, £0 LSA, accessible pre-NMPA) first
            const fromTaxFreeInh = Math.min(primaryTaxFreeInheritedPensionPot, amount);
            primaryTaxFreeInheritedPensionPot -= fromTaxFreeInh;
            const remAfterInh = amount - fromTaxFreeInh;
            if (profile.preferUfplsFromUncrystallised && canAccessPension) {
              const fromUncryst = Math.min(primaryUncrystallisedPot, remAfterInh);
              primaryUncrystallisedPot -= fromUncryst;
              const fromCryst = Math.min(primaryCrystallisedPot, remAfterInh - fromUncryst);
              primaryCrystallisedPot -= fromCryst;
              deducted = fromTaxFreeInh + fromUncryst + fromCryst;
            } else {
              const fromCryst = Math.min(primaryCrystallisedPot, remAfterInh);
              primaryCrystallisedPot -= fromCryst;
              const fromUncryst = canAccessPension ? Math.min(primaryUncrystallisedPot, remAfterInh - fromCryst) : 0;
              primaryUncrystallisedPot -= fromUncryst;
              deducted = fromTaxFreeInh + fromCryst + fromUncryst;
            }
          }
        } else if (potType === 'isa') {
          // Draw S&S ISA -> Cash ISA -> LISA (age >= 60 penalty-free; pre-60 LISA only when allowPenalisedLisa is true)
          const ownerAge = isPartner ? partnerAge : age;
          let remNet = amount;
          if (isPartner) {
            const fromSsIsa = Math.min(partnerSsIsaPot, remNet);
            partnerSsIsaPot -= fromSsIsa;
            remNet -= fromSsIsa;
            const fromCashIsa = Math.min(partnerCashIsaPot, remNet);
            partnerCashIsaPot -= fromCashIsa;
            remNet -= fromCashIsa;
            let fromLisaNet = 0;
            if (remNet > 0 && partnerLisaPot > 0 && (ownerAge >= LISA_PENALTY_FREE_AGE || allowPenalisedLisa)) {
              const lisaDraw = computeLisaWithdrawalForNetNeed(remNet, partnerLisaPot, ownerAge);
              partnerLisaPot = Math.max(0, partnerLisaPot - lisaDraw.grossDrawn);
              fromLisaNet = lisaDraw.netReceived;
            }
            deducted = fromSsIsa + fromCashIsa + fromLisaNet;
          } else {
            const fromSsIsa = Math.min(primarySsIsaPot, remNet);
            primarySsIsaPot -= fromSsIsa;
            remNet -= fromSsIsa;
            const fromCashIsa = Math.min(primaryCashIsaPot, remNet);
            primaryCashIsaPot -= fromCashIsa;
            remNet -= fromCashIsa;
            let fromLisaNet = 0;
            if (remNet > 0 && primaryLisaPot > 0 && (ownerAge >= LISA_PENALTY_FREE_AGE || allowPenalisedLisa)) {
              const lisaDraw = computeLisaWithdrawalForNetNeed(remNet, primaryLisaPot, ownerAge);
              primaryLisaPot = Math.max(0, primaryLisaPot - lisaDraw.grossDrawn);
              fromLisaNet = lisaDraw.netReceived;
            }
            deducted = fromSsIsa + fromCashIsa + fromLisaNet;
          }
        } else if (potType === 'cashGia') {
          const { priFloor, partFloor } = allowDipProtectedBuffer ? { priFloor: 0, partFloor: 0 } : getHouseholdCashBufferFloors();
          if (isPartner) {
            const availCash = Math.max(0, partnerCashSavingsPot - partFloor);
            const fromCash = Math.min(availCash, amount);
            partnerCashSavingsPot -= fromCash;
            const fromGia = Math.min(partnerGiaPot, amount - fromCash);
            partnerGiaPot -= fromGia;
            deducted = fromCash + fromGia;
          } else {
            const availCash = Math.max(0, primaryCashSavingsPot - priFloor);
            const fromCash = Math.min(availCash, amount);
            primaryCashSavingsPot -= fromCash;
            const fromGia = Math.min(primaryGiaPot, amount - fromCash);
            primaryGiaPot -= fromGia;
            deducted = fromCash + fromGia;
          }
        }
        syncPotTotals();
        return deducted;
      };

      const deductProRata = (potType: 'pension' | 'isa' | 'cashGia', amount: number): number => {
        if (amount <= 0) return 0;
        if (potType === 'pension') {
          const priAvailPen = getAccessiblePrimaryPensionPot();
          const totalAvailPension = priAvailPen + (partnerCanAccessPension ? partnerPensionPot : 0);
          if (totalAvailPension <= 0) return 0;
          const draw = Math.min(amount, totalAvailPension);
          const priRatio = priAvailPen / totalAvailPension;
          const d1 = deductOwnerPot('pension', draw * priRatio, false);
          const d2 = deductOwnerPot('pension', draw * (1 - priRatio), true);
          return d1 + d2;
        } else if (potType === 'isa') {
          const priNet = getAccessibleIsaNet('primary');
          const partNet = (profile.isCouplePlanning && !partnerDead) ? getAccessibleIsaNet('partner') : 0;
          const totalNet = priNet + partNet;
          if (totalNet <= 0) return 0;
          const draw = Math.min(amount, totalNet);
          const priRatio = priNet / totalNet;
          const d1 = deductOwnerPot('isa', draw * priRatio, false);
          const d2 = deductOwnerPot('isa', draw * (1 - priRatio), true);
          return d1 + d2;
        } else {
          if (cashGiaPot <= 0) return 0;
          const draw = Math.min(amount, cashGiaPot);
          const priRatio = primaryCashGiaPot / cashGiaPot;
          const priAmt = draw * priRatio;
          const partAmt = draw * (1 - priRatio);
          let d1 = deductOwnerPot('cashGia', priAmt, false, false, false);
          if (priAmt - d1 > 0.01) d1 += deductOwnerPot('cashGia', priAmt - d1, false, false, true);
          let d2 = deductOwnerPot('cashGia', partAmt, true, false, false);
          if (partAmt - d2 > 0.01) d2 += deductOwnerPot('cashGia', partAmt - d2, true, false, true);
          return d1 + d2;
        }
      };

      const addProRata = (
        potType: 'pension' | 'isa' | 'cashGia',
        amount: number,
        isPartner = false,
        subType?: 'ss_isa' | 'cash_isa' | 'lisa' | 'gia' | 'cash_savings' | 'crystallised'
      ) => {
        if (amount <= 0) return;
        if (potType === 'pension') {
          if (subType === 'crystallised') {
            if (isPartner) partnerCrystallisedPot += amount; else primaryCrystallisedPot += amount;
          } else {
            if (isPartner) partnerUncrystallisedPot += amount; else primaryUncrystallisedPot += amount;
          }
        } else if (potType === 'isa') {
          if (subType === 'cash_isa') {
            if (isPartner) partnerCashIsaPot += amount; else primaryCashIsaPot += amount;
          } else if (subType === 'lisa') {
            if (isPartner) partnerLisaPot += amount; else primaryLisaPot += amount;
          } else {
            if (isPartner) partnerSsIsaPot += amount; else primarySsIsaPot += amount;
          }
        } else if (potType === 'cashGia') {
          if (subType === 'gia') {
            if (isPartner) partnerGiaPot += amount; else primaryGiaPot += amount;
          } else {
            if (isPartner) partnerCashSavingsPot += amount; else primaryCashSavingsPot += amount;
          }
        }
        syncPotTotals();
      };

      const depositIsaWithCap = (
        amount: number,
        isPartner: boolean,
        isCashIsa = false,
        overflowToCash = false
      ): { toIsa: number; overflow: number } => {
        if (amount <= 0) return { toIsa: 0, overflow: 0 };
        const used = isPartner ? partnerIsaSubscribedThisYear : primaryIsaSubscribedThisYear;
        const rem = Math.max(0, isaLimit - used);
        const toIsa = Math.min(amount, rem);
        const overflow = Math.max(0, amount - toIsa);
        if (isPartner) partnerIsaSubscribedThisYear += toIsa;
        else primaryIsaSubscribedThisYear += toIsa;
        if (toIsa > 0) addProRata('isa', toIsa, isPartner, isCashIsa ? 'cash_isa' : 'ss_isa');
        if (overflow > 0) addProRata('cashGia', overflow, isPartner, (overflowToCash || isCashIsa) ? 'cash_savings' : 'gia');
        return { toIsa, overflow };
      };

      const depositLisaWithCap = (
        amount: number,
        isPartner: boolean,
        ownerAge: number,
        addBonus = true
      ): { toLisa: number; bonus: number; overflow: number } => {
        if (amount <= 0) return { toLisa: 0, bonus: 0, overflow: 0 };
        if (ownerAge < 18 || ownerAge >= 50) {
          addProRata('cashGia', amount, isPartner, 'gia');
          return { toLisa: 0, bonus: 0, overflow: amount };
        }
        const isaUsed = isPartner ? partnerIsaSubscribedThisYear : primaryIsaSubscribedThisYear;
        const lisaUsed = isPartner ? partnerLisaSubscribedThisYear : primaryLisaSubscribedThisYear;
        const allowed = Math.min(amount, Math.max(0, lisaLimit - lisaUsed), Math.max(0, isaLimit - isaUsed));
        const bonus = addBonus ? allowed * 0.25 : 0;
        const overflow = Math.max(0, amount - allowed);
        if (isPartner) {
          partnerIsaSubscribedThisYear += allowed;
          partnerLisaSubscribedThisYear += allowed;
        } else {
          primaryIsaSubscribedThisYear += allowed;
          primaryLisaSubscribedThisYear += allowed;
        }
        if (allowed + bonus > 0) addProRata('isa', allowed + bonus, isPartner, 'lisa');
        if (overflow > 0) addProRata('cashGia', overflow, isPartner, 'gia');
        return { toLisa: allowed, bonus, overflow };
      };

      const allocatePclsWithCap = (
        alloc: ReturnType<typeof allocateLumpSumToPots>,
        isPartner: boolean
      ) => {
        if (alloc.toSsIsa > 0) depositIsaWithCap(alloc.toSsIsa, isPartner, false, false);
        if (alloc.toCashIsa > 0) depositIsaWithCap(alloc.toCashIsa, isPartner, true, true);
        if ((alloc.toPartnerSsIsa ?? 0) > 0) {
          depositIsaWithCap(alloc.toPartnerSsIsa!, (profile.isCouplePlanning && !partnerDead) ? !isPartner : isPartner, false, false);
        }
        if ((alloc.toPartnerCashIsa ?? 0) > 0) {
          depositIsaWithCap(alloc.toPartnerCashIsa!, (profile.isCouplePlanning && !partnerDead) ? !isPartner : isPartner, true, true);
        }
        if (alloc.toGia > 0) addProRata('cashGia', alloc.toGia, isPartner, 'gia');
        if (alloc.toCashSavings > 0) addProRata('cashGia', alloc.toCashSavings, isPartner, 'cash_savings');
        if ((alloc.toPremiumBonds ?? 0) > 0) addProRata('cashGia', alloc.toPremiumBonds!, isPartner, 'cash_savings');
        if (alloc.spentOrDebt > 0) spentOrDebtCreditThisYr += alloc.spentOrDebt;
      };

      const growPots = (pensionReturn: number, equityIsaReturn: number, giaReturn: number) => {
        primaryUncrystallisedPot = Math.max(0, primaryUncrystallisedPot * (1 + pensionReturn));
        primaryCrystallisedPot = Math.max(0, primaryCrystallisedPot * (1 + pensionReturn));
        primaryTaxFreeInheritedPensionPot = Math.max(0, primaryTaxFreeInheritedPensionPot * (1 + pensionReturn));
        partnerUncrystallisedPot = Math.max(0, partnerUncrystallisedPot * (1 + pensionReturn));
        partnerCrystallisedPot = Math.max(0, partnerCrystallisedPot * (1 + pensionReturn));

        primarySsIsaPot = Math.max(0, primarySsIsaPot * (1 + equityIsaReturn));
        partnerSsIsaPot = Math.max(0, partnerSsIsaPot * (1 + equityIsaReturn));
        primaryLisaPot = Math.max(0, primaryLisaPot * (1 + equityIsaReturn));
        partnerLisaPot = Math.max(0, partnerLisaPot * (1 + equityIsaReturn));
        primaryCashIsaPot = Math.max(0, primaryCashIsaPot * (1 + cashIsaReturnRate));
        partnerCashIsaPot = Math.max(0, partnerCashIsaPot * (1 + cashIsaReturnRate));

        primaryGiaPot = Math.max(0, primaryGiaPot * (1 + giaReturn));
        partnerGiaPot = Math.max(0, partnerGiaPot * (1 + giaReturn));
        primaryCashSavingsPot = Math.max(0, primaryCashSavingsPot * (1 + cashReturnRate));
        partnerCashSavingsPot = Math.max(0, partnerCashSavingsPot * (1 + cashReturnRate));

        syncPotTotals();
      };

      const isUpfrontPrimary = (profile.crystallisationMode === 'upfront') || (!profile.crystallisationMode && profile.takeLumpSumAtStart);
      const isUpfrontPartner = (profile.partnerCrystallisationMode === 'upfront') || (!profile.partnerCrystallisationMode && (profile.partnerTakeLumpSumAtStart ?? profile.takeLumpSumAtStart));

      // Defined Benefit (DB) pension calculations - evaluated before DC crystallisation so DB lump sum takes precedence & reserves LSA
      const activeDbPensions = (profile.dbPensions || []).filter((p) => p.enabled);
      let primaryDbIncomeThisYear = 0;
      let partnerDbIncomeThisYear = 0;

      activeDbPensions.forEach((db) => {
        const isPartner = db.owner === 'partner';
        if (isPartner && (!profile.isCouplePlanning || partnerDead)) return;

        const evalAge = isPartner ? partnerAge : age;
        const dbStartAge = db.startAge || 65;
        const isUntilAge = db.durationOption === 'until_age' || (db.endAge !== undefined && db.endAge > 0);
        const isBeforeEndAge = !isUntilAge || (db.endAge !== undefined && evalAge <= db.endAge);

        if (evalAge >= dbStartAge && isBeforeEndAge) {
          const ownerCurrentAge = isPartner ? safePartnerCurrentAge : safeCurrentAge;
          const effectiveStartAge = Math.max(dbStartAge, ownerCurrentAge);
          const yearsInPayment = Math.max(0, evalAge - effectiveStartAge);
          const dbEscalation = db.inflationLinked
            ? Math.pow(1 + inflation, yearsInPayment)
            : 1;
          const dbIncome = db.annualIncome * dbEscalation;
          if (isPartner) {
            partnerDbIncomeThisYear += dbIncome;
          } else {
            primaryDbIncomeThisYear += dbIncome;
          }
        }
        if (evalAge === dbStartAge && db.taxFreeLumpSum > 0) {
          const personMaxLsa = profile.isCouplePlanning && isPartner ? partnerMaxLsa : maxLsa;
          const cumTaxFree = profile.isCouplePlanning && isPartner ? partnerCumulativeTaxFreeDrawn : primaryCumulativeTaxFreeDrawn;
          const remLsa = Math.max(0, personMaxLsa - cumTaxFree);
          const lumpSumReceived = Math.min(db.taxFreeLumpSum, remLsa);
          
          if (profile.isCouplePlanning && isPartner) {
            partnerCumulativeTaxFreeDrawn += lumpSumReceived;
          } else {
            primaryCumulativeTaxFreeDrawn += lumpSumReceived;
          }

          const target = db.targetPot || 'cash_savings';
          if (target === 'spend_clear_debt') {
            spentOrDebtCreditThisYr += lumpSumReceived;
          } else if (target === 'stocks_and_shares_isa') {
            depositIsaWithCap(lumpSumReceived, isPartner, false, false);
          } else if (target === 'cash_isa') {
            depositIsaWithCap(lumpSumReceived, isPartner, true, true);
          } else if (target === 'lisa') {
            depositLisaWithCap(lumpSumReceived, isPartner, evalAge, true);
          } else if (target === 'gia') {
            addProRata('cashGia', lumpSumReceived, isPartner, 'gia');
          } else {
            addProRata('cashGia', lumpSumReceived, isPartner, 'cash_savings');
          }
        }
      });

      // Phased Crystallisation Tranches - Primary (requires NMPA / canAccessPension & operates on uncrystallised pot only)
      const primaryActiveTranches = isPhasedPrimary && canAccessPension
        ? (profile.crystallisationTranches || []).filter(
            (t) => t.enabled && (t.owner || 'primary') !== 'partner' && (
              t.frequency === 'recurring'
                ? (age >= t.age && (!t.endAge || age <= t.endAge))
                : (t.age === age)
            )
          )
        : [];
      if (primaryUncrystallisedPot > 0 && primaryActiveTranches.length > 0) {
        for (const tranche of primaryActiveTranches) {
          if (primaryUncrystallisedPot <= 0) break;
          const pclsPct = Math.min(25, Math.max(0, tranche.pclsPercent ?? 25)) / 100;
          const pendingPrimaryDbLumpSum = activeDbPensions
            .filter((db) => (db.owner || 'primary') !== 'partner' && (db.startAge || 65) > age && db.taxFreeLumpSum > 0)
            .reduce((sum, db) => sum + db.taxFreeLumpSum, 0);
          const remainingLsa = Math.max(0, maxLsa - primaryCumulativeTaxFreeDrawn - pendingPrimaryDbLumpSum);
          const maxGrossForLsa = pclsPct > 0 ? Math.floor(remainingLsa / pclsPct) : primaryUncrystallisedPot;
          const grossCrystallised = Math.min(primaryUncrystallisedPot, tranche.amount, maxGrossForLsa);
          if (grossCrystallised <= 0) continue;

          const pclsAmount = Math.min(grossCrystallised * pclsPct, remainingLsa);
          primaryUncrystallisedPot -= grossCrystallised;
          primaryCrystallisedPot += Math.max(0, grossCrystallised - pclsAmount);
          primaryCumulativeTaxFreeDrawn += pclsAmount;
          const alloc = allocateLumpSumToPots(pclsAmount, tranche.targetPot || profile.lumpSumTargetPot, tranche.splits || profile.lumpSumSplits);
          allocatePclsWithCap(alloc, false);
        }
        syncPotTotals();
      }

      // Phased Crystallisation Tranches - Partner (requires NMPA / partnerCanAccessPension & !partnerDead)
      const partnerActiveTranches = isPhasedPartner && partnerCanAccessPension
        ? (profile.partnerCrystallisationTranches || profile.crystallisationTranches || []).filter(
            (t) => t.enabled && t.owner === 'partner' && (
              t.frequency === 'recurring'
                ? (partnerAge >= t.age && (!t.endAge || partnerAge <= t.endAge))
                : (t.age === partnerAge)
            )
          )
        : [];
      if (profile.isCouplePlanning && !partnerDead && partnerUncrystallisedPot > 0 && partnerActiveTranches.length > 0) {
        for (const tranche of partnerActiveTranches) {
          if (partnerUncrystallisedPot <= 0) break;
          const pclsPct = Math.min(25, Math.max(0, tranche.pclsPercent ?? 25)) / 100;
          const pendingPartnerDbLumpSum = activeDbPensions
            .filter((db) => db.owner === 'partner' && (db.startAge || 65) > partnerAge && db.taxFreeLumpSum > 0)
            .reduce((sum, db) => sum + db.taxFreeLumpSum, 0);
          const remainingLsa = Math.max(0, partnerMaxLsa - partnerCumulativeTaxFreeDrawn - pendingPartnerDbLumpSum);
          const maxGrossForLsa = pclsPct > 0 ? Math.floor(remainingLsa / pclsPct) : partnerUncrystallisedPot;
          const grossCrystallised = Math.min(partnerUncrystallisedPot, tranche.amount, maxGrossForLsa);
          if (grossCrystallised <= 0) continue;

          const pclsAmount = Math.min(grossCrystallised * pclsPct, remainingLsa);
          partnerUncrystallisedPot -= grossCrystallised;
          partnerCrystallisedPot += Math.max(0, grossCrystallised - pclsAmount);
          partnerCumulativeTaxFreeDrawn += pclsAmount;
          const alloc = allocateLumpSumToPots(pclsAmount, tranche.targetPot || profile.partnerLumpSumTargetPot || profile.lumpSumTargetPot, tranche.splits || profile.partnerLumpSumSplits || profile.lumpSumSplits);
          allocatePclsWithCap(alloc, true);
        }
        syncPotTotals();
      }

      // Upfront Tax-Free Lump Sum (PCLS) extraction - Primary
      if (
        isUpfrontPrimary &&
        !pclsTaken &&
        age >= lumpSumTakeAge &&
        canAccessPension &&
        primaryUncrystallisedPot > 0 &&
        !annuityPurchased &&
        (profile.pclsLumpSumPercent ?? 25) > 0
      ) {
        const lumpSumPercent = Math.min(25, profile.pclsLumpSumPercent ?? 25) / 100;
        const pendingPrimaryDbLumpSum = activeDbPensions
          .filter((db) => (db.owner || 'primary') !== 'partner' && (db.startAge || 65) > age && db.taxFreeLumpSum > 0)
          .reduce((sum, db) => sum + db.taxFreeLumpSum, 0);
        const remainingLsa = Math.max(0, maxLsa - primaryCumulativeTaxFreeDrawn - pendingPrimaryDbLumpSum);
        const pclsAmount = Math.min(primaryUncrystallisedPot * lumpSumPercent, remainingLsa);
        const grossCrystallised = Math.min(primaryUncrystallisedPot, pclsAmount * 4);
        primaryUncrystallisedPot = Math.max(0, primaryUncrystallisedPot - grossCrystallised);
        primaryCrystallisedPot += Math.max(0, grossCrystallised - pclsAmount);
        syncPotTotals();
        const alloc = allocateLumpSumToPots(pclsAmount, profile.lumpSumTargetPot, profile.lumpSumSplits);
        allocatePclsWithCap(alloc, false);
        primaryCumulativeTaxFreeDrawn += pclsAmount;
        pclsTaken = true;
      }

      // Upfront Tax-Free Lump Sum (PCLS) extraction - Partner
      if (
        profile.isCouplePlanning &&
        isUpfrontPartner &&
        !partnerDead && !partnerPclsTaken &&
        partnerAge >= partnerLumpSumTakeAge &&
        partnerCanAccessPension &&
        partnerUncrystallisedPot > 0 &&
        (profile.partnerPclsLumpSumPercent ?? 25) > 0
      ) {
        const lumpSumPercent = Math.min(25, profile.partnerPclsLumpSumPercent ?? 25) / 100;
        const pendingPartnerDbLumpSum = activeDbPensions
          .filter((db) => db.owner === 'partner' && (db.startAge || 65) > partnerAge && db.taxFreeLumpSum > 0)
          .reduce((sum, db) => sum + db.taxFreeLumpSum, 0);
        const remainingLsa = Math.max(0, partnerMaxLsa - partnerCumulativeTaxFreeDrawn - pendingPartnerDbLumpSum);
        const partnerPclsAmount = Math.min(partnerUncrystallisedPot * lumpSumPercent, remainingLsa);
        const grossCrystallised = Math.min(partnerUncrystallisedPot, partnerPclsAmount * 4);
        partnerUncrystallisedPot = Math.max(0, partnerUncrystallisedPot - grossCrystallised);
        partnerCrystallisedPot += Math.max(0, grossCrystallised - partnerPclsAmount);
        syncPotTotals();
        const alloc = allocateLumpSumToPots(partnerPclsAmount, profile.partnerLumpSumTargetPot || profile.lumpSumTargetPot, profile.partnerLumpSumSplits || profile.lumpSumSplits);
        allocatePclsWithCap(alloc, true);
        partnerCumulativeTaxFreeDrawn += partnerPclsAmount;
        partnerPclsTaken = true;
      }

      // Process One-Off Gross Lump Sum Contributions for this simulation year
      const simCalendarYear = new Date().getFullYear() + yr;
      const activeOneOffs = (profile.oneOffContributions || []).filter((c) => c.enabled && c.frequency !== 'regular_monthly');

      activeOneOffs.forEach((contrib) => {
        const isPartner = contrib.owner === 'partner';
        if (isPartner && (!profile.isCouplePlanning || partnerDead)) return;

        let contribYear: number | undefined;
        if (contrib.date) {
          contribYear = parseInt(contrib.date.split('-')[0], 10);
        }

        if (contribYear !== undefined && !isNaN(contribYear) && contribYear === simCalendarYear) {
          // Flat nominal unless inflationLinked === true (CRIT-10)
          const gross = (contrib.grossAmount || 0) * (contrib.inflationLinked === true ? inflationFactor : 1);
          const ownerAge = isPartner ? partnerAge : age;
          const ownerIsRetired = isPartner ? !isPartnerWorking : isRetired;
          if (gross > 0) {
            if (contrib.targetPot === 'workplace_pension') {
              addProRata('pension', gross, isPartner);
            } else if (contrib.targetPot === 'sipp') {
              let sippGross = gross;
              if (contrib.sippContributionType !== 'gross' && contrib.sippContributionType !== 'employer' && ownerAge < 75) {
                const reliefEligibleNet = ownerIsRetired ? Math.min(gross, 2880) : gross;
                sippGross = gross + reliefEligibleNet * 0.25;
              }
              addProRata('pension', sippGross, isPartner);
            } else if (contrib.targetPot === 'stocks_and_shares_isa') {
              depositIsaWithCap(gross, isPartner, false, false);
            } else if (contrib.targetPot === 'cash_isa') {
              depositIsaWithCap(gross, isPartner, true, true);
            } else if (contrib.targetPot === 'lisa') {
              depositLisaWithCap(gross, isPartner, ownerAge, true);
            } else if (contrib.targetPot === 'gia') {
              addProRata('cashGia', gross, isPartner, 'gia');
            } else if (contrib.targetPot === 'cash_savings') {
              addProRata('cashGia', gross, isPartner, 'cash_savings');
            }
          }
        }
      });

      // Process Pot Transfers for this simulation year
      const activeTransfers = (profile.potTransfers || []).filter((t) => t.enabled);
      activeTransfers.forEach((transfer) => {
        const isSrcPartner = (transfer.owner || 'primary') === 'partner';
        const isDstPartner = (transfer.destinationOwner || transfer.owner || 'primary') === 'partner';
        if ((isSrcPartner || isDstPartner) && (!profile.isCouplePlanning || partnerDead)) return;

        let match = false;
        if (transfer.transferDate) {
          const transferYear = parseTransferYear(transfer.transferDate);
          if (transferYear !== undefined && transferYear === simCalendarYear) {
            match = true;
          }
        } else if (transfer.transferAge !== undefined && transfer.transferAge > 0) {
          const evalAge = isSrcPartner ? partnerAge : age;
          if (evalAge === transfer.transferAge) {
            match = true;
          }
        }

        if (match) {
          const srcIsPension = transfer.sourcePot === 'workplace_pension' || transfer.sourcePot === 'sipp';
          const srcIsCashIsa = transfer.sourcePot === 'cash_isa';
          const srcIsSsIsa = transfer.sourcePot === 'stocks_and_shares_isa';
          const srcIsLisaPot = transfer.sourcePot === 'lisa';
          const srcIsIsa = srcIsCashIsa || srcIsSsIsa || srcIsLisaPot;
          const srcIsGia = transfer.sourcePot === 'gia';
          const srcIsCashSavings = transfer.sourcePot === 'cash_savings';
          const srcIsGiaCash = srcIsGia || srcIsCashSavings;

          const dstIsSipp = transfer.destinationPot === 'sipp';
          const dstIsWorkplace = transfer.destinationPot === 'workplace_pension';
          const dstIsPension = dstIsSipp || dstIsWorkplace;
          const dstIsCashIsa = transfer.destinationPot === 'cash_isa';
          const dstIsSsIsa = transfer.destinationPot === 'stocks_and_shares_isa';
          const dstIsLisa = transfer.destinationPot === 'lisa';
          const dstIsIsaWrapper = dstIsCashIsa || dstIsSsIsa || dstIsLisa;
          const dstIsGia = transfer.destinationPot === 'gia';
          const dstIsCashSavings = transfer.destinationPot === 'cash_savings';

          // Pension -> non-pension transfers blocked unless owner has reached NMPA
          const srcCanAccess = isSrcPartner ? partnerCanAccessPension : canAccessPension;
          if (srcIsPension && !dstIsPension && !srcCanAccess) {
            return;
          }

          let availableSrc = 0;
          if (srcIsPension) {
            availableSrc = isSrcPartner ? partnerPensionPot : primaryPensionPot;
          } else if (srcIsCashIsa) {
            availableSrc = isSrcPartner ? partnerCashIsaPot : primaryCashIsaPot;
          } else if (srcIsSsIsa) {
            availableSrc = isSrcPartner ? partnerSsIsaPot : primarySsIsaPot;
          } else if (srcIsLisaPot) {
            availableSrc = isSrcPartner ? partnerLisaPot : primaryLisaPot;
          } else if (srcIsGia) {
            availableSrc = isSrcPartner ? partnerGiaPot : primaryGiaPot;
          } else if (srcIsCashSavings) {
            availableSrc = isSrcPartner ? partnerCashSavingsPot : primaryCashSavingsPot;
          }

          const requestedTransfer = (transfer.amount != null && transfer.amount > 0) ? transfer.amount : availableSrc;
          let actualTransfer = Math.min(requestedTransfer, Math.max(0, availableSrc));

          const dstOwnerAge = isDstPartner ? partnerAge : age;
          const dstIsRetired = isDstPartner ? !isPartnerWorking : isRetired;

          // Cap GIA/Cash -> ISA/LISA transfers at remaining ISA/LISA allowance BEFORE deducting from source (excess stays in source)
          if (!srcIsIsa && dstIsIsaWrapper) {
            const dstIsaRem = Math.max(0, isaLimit - (isDstPartner ? partnerIsaSubscribedThisYear : primaryIsaSubscribedThisYear));
            if (dstIsLisa) {
              if (dstOwnerAge < 18 || dstOwnerAge >= 50) {
                actualTransfer = 0;
              } else {
                const dstLisaRem = Math.max(0, lisaLimit - (isDstPartner ? partnerLisaSubscribedThisYear : primaryLisaSubscribedThisYear));
                actualTransfer = Math.min(actualTransfer, dstIsaRem, dstLisaRem);
              }
            } else {
              actualTransfer = Math.min(actualTransfer, dstIsaRem);
            }
          }

          if (actualTransfer > 0) {
            // Deduct from source
            let transferredCrystPortion = 0;
            let transferredUncrystPortion = 0;
            let taxFreeInhMoved = 0;
            if (srcIsPension) {
              if (dstIsPension) {
                if (isSrcPartner) {
                  // Pension -> Pension preserves uncryst/cryst ratio for partner
                  const srcTotal = partnerPensionPot;
                  const crystRatio = srcTotal > 0 ? partnerCrystallisedPot / srcTotal : 0;
                  transferredCrystPortion = Math.min(partnerCrystallisedPot, actualTransfer * crystRatio);
                  transferredUncrystPortion = Math.min(partnerUncrystallisedPot, Math.max(0, actualTransfer - transferredCrystPortion));
                  partnerCrystallisedPot = Math.max(0, partnerCrystallisedPot - transferredCrystPortion);
                  partnerUncrystallisedPot = Math.max(0, partnerUncrystallisedPot - transferredUncrystPortion);
                } else {
                  const crystMoved = Math.min(primaryCrystallisedPot, actualTransfer);
                  const uncrystMoved = Math.min(primaryUncrystallisedPot, Math.max(0, actualTransfer - crystMoved));
                  taxFreeInhMoved = Math.min(primaryTaxFreeInheritedPensionPot, Math.max(0, actualTransfer - crystMoved - uncrystMoved));
                  transferredCrystPortion = crystMoved;
                  transferredUncrystPortion = uncrystMoved;
                  primaryCrystallisedPot = Math.max(0, primaryCrystallisedPot - crystMoved);
                  primaryUncrystallisedPot = Math.max(0, primaryUncrystallisedPot - uncrystMoved);
                  primaryTaxFreeInheritedPensionPot = Math.max(0, primaryTaxFreeInheritedPensionPot - taxFreeInhMoved);
                }
              } else {
                // Pension -> non-pension deducts inherited/crystallised/uncrystallised via deductOwnerPot
                deductOwnerPot('pension', actualTransfer, isSrcPartner);
              }
            } else if (srcIsCashIsa) {
              if (isSrcPartner) partnerCashIsaPot = Math.max(0, partnerCashIsaPot - actualTransfer);
              else primaryCashIsaPot = Math.max(0, primaryCashIsaPot - actualTransfer);
            } else if (srcIsSsIsa) {
              if (isSrcPartner) partnerSsIsaPot = Math.max(0, partnerSsIsaPot - actualTransfer);
              else primarySsIsaPot = Math.max(0, primarySsIsaPot - actualTransfer);
            } else if (srcIsLisaPot) {
              if (isSrcPartner) partnerLisaPot = Math.max(0, partnerLisaPot - actualTransfer);
              else primaryLisaPot = Math.max(0, primaryLisaPot - actualTransfer);
            } else if (srcIsGia) {
              if (isSrcPartner) partnerGiaPot = Math.max(0, partnerGiaPot - actualTransfer);
              else primaryGiaPot = Math.max(0, primaryGiaPot - actualTransfer);
            } else if (srcIsCashSavings) {
              if (isSrcPartner) partnerCashSavingsPot = Math.max(0, partnerCashSavingsPot - actualTransfer);
              else primaryCashSavingsPot = Math.max(0, primaryCashSavingsPot - actualTransfer);
            }
            syncPotTotals();

            // Credit to destination
            const srcIsLisa = transfer.sourcePot === 'lisa';
            if (dstIsPension) {
              if (srcIsPension) {
                addProRata('pension', transferredCrystPortion, isDstPartner, 'crystallised');
                addProRata('pension', transferredUncrystPortion, isDstPartner);
                if (taxFreeInhMoved > 0) {
                  if (!isDstPartner) {
                    primaryTaxFreeInheritedPensionPot += taxFreeInhMoved;
                  } else {
                    addProRata('pension', taxFreeInhMoved, true, 'crystallised');
                  }
                  syncPotTotals();
                }
              } else {
                let addedAmount = actualTransfer;
                if (dstIsSipp && dstOwnerAge < 75) {
                  const reliefEligibleNet = dstIsRetired ? Math.min(actualTransfer, 2880) : actualTransfer;
                  addedAmount = actualTransfer + reliefEligibleNet * 0.25;
                }
                addProRata('pension', addedAmount, isDstPartner);
              }
            } else if (dstIsCashIsa) {
              if (!srcIsIsa) {
                if (isDstPartner) partnerIsaSubscribedThisYear += actualTransfer;
                else primaryIsaSubscribedThisYear += actualTransfer;
              }
              addProRata('isa', actualTransfer, isDstPartner, 'cash_isa');
            } else if (dstIsSsIsa) {
              if (!srcIsIsa) {
                if (isDstPartner) partnerIsaSubscribedThisYear += actualTransfer;
                else primaryIsaSubscribedThisYear += actualTransfer;
              }
              addProRata('isa', actualTransfer, isDstPartner, 'ss_isa');
            } else if (dstIsLisa) {
              let lisaBonus = 0;
              if (dstOwnerAge >= 18 && dstOwnerAge < 50 && !srcIsLisa) {
                const lisaRem = Math.max(0, lisaLimit - (isDstPartner ? partnerLisaSubscribedThisYear : primaryLisaSubscribedThisYear));
                const bonusEligible = Math.min(actualTransfer, lisaRem);
                lisaBonus = bonusEligible * 0.25;
                if (isDstPartner) partnerLisaSubscribedThisYear += bonusEligible;
                else primaryLisaSubscribedThisYear += bonusEligible;
              }
              if (!srcIsIsa) {
                if (isDstPartner) partnerIsaSubscribedThisYear += actualTransfer;
                else primaryIsaSubscribedThisYear += actualTransfer;
              }
              addProRata('isa', actualTransfer + lisaBonus, isDstPartner, 'lisa');
            } else if (dstIsGia) {
              addProRata('cashGia', actualTransfer, isDstPartner, 'gia');
            } else if (dstIsCashSavings) {
              addProRata('cashGia', actualTransfer, isDstPartner, 'cash_savings');
            }
          }
        }
      });

      // Fixed Income Streams (Taxable & Tax-Free e.g. PIP)
      const activeFixedIncomeStreams = (profile.fixedIncomeStreams || []).filter((s) => s.enabled);
      let primaryTaxableFixedIncomeThisYr = 0;
      let partnerTaxableFixedIncomeThisYr = 0;
      let primaryTaxFreeFixedIncomeThisYr = 0;
      let partnerTaxFreeFixedIncomeThisYr = 0;

      activeFixedIncomeStreams.forEach((stream) => {
        const isPartner = stream.owner === 'partner';
        if (isPartner && (!profile.isCouplePlanning || partnerDead)) return;

        const evalAge = isPartner ? partnerAge : age;
        if (evalAge >= stream.startAge && (!stream.endAge || evalAge <= stream.endAge)) {
          const amount = stream.inflationLinked
            ? stream.annualAmount * inflationFactor
            : stream.annualAmount;
          if (stream.type === 'taxable') {
            if (isPartner) partnerTaxableFixedIncomeThisYr += amount;
            else primaryTaxableFixedIncomeThisYr += amount;
          } else {
            if (isPartner) partnerTaxFreeFixedIncomeThisYr += amount;
            else primaryTaxFreeFixedIncomeThisYr += amount;
          }
        }
      });

      let remainingNeeded = 0;

      const useCashBuf = customParams?.useCashBuffer ?? false;
      const cashBufYears = Math.max(1, customParams?.cashBufferYears ?? crashDuration);

      // If Cash Buffer strategy is enabled, ensure required buffer is ring-fenced across Cash Savings + Cash ISA at crash start age
      if (useCashBuf && marketScenario === 'early_crash' && age === crashStartAge) {
        const bufSummary = calculateCashBufferRequiredDetails(profile, cleanPots, crashStartAge, cashBufYears);
        const neededBuffer = bufSummary.totalNetCashBufferRequired;
        const cashBufferHoldings = primaryCashSavingsPot + partnerCashSavingsPot + primaryCashIsaPot + partnerCashIsaPot;
        if (cashBufferHoldings < neededBuffer) {
          let shortfall = neededBuffer - cashBufferHoldings;

          // Draw from S&S ISA first (tax-free) while keeping existing Cash ISA intact inside its tax-free wrapper
          const totalSsIsa = primarySsIsaPot + partnerSsIsaPot;
          if (totalSsIsa > 0 && shortfall > 0) {
            const ssIsaDraw = Math.min(totalSsIsa, shortfall);
            const priDraw = ssIsaDraw * (primarySsIsaPot / totalSsIsa);
            const partDraw = ssIsaDraw - priDraw;
            if (priDraw > 0) {
              primarySsIsaPot -= priDraw;
              addProRata('cashGia', priDraw, false, 'cash_savings');
            }
            if (partDraw > 0) {
              partnerSsIsaPot -= partDraw;
              addProRata('cashGia', partDraw, true, 'cash_savings');
            }
            syncPotTotals();
            shortfall -= ssIsaDraw;
          }
          
          // Draw remaining from Pension (approximate 15% effective tax)
          if ((canAccessPension || partnerCanAccessPension) && pensionPot > 0 && shortfall > 0) {
            const totalAvail = (canAccessPension ? primaryPensionPot : 0) + (partnerCanAccessPension ? partnerPensionPot : 0);
            if (totalAvail > 0) {
              const pensionGrossNeeded = shortfall / 0.85;
              const pensionDraw = Math.min(totalAvail, pensionGrossNeeded);
              const actualNetAdded = pensionDraw * 0.85;
              const priR = (canAccessPension && totalAvail > 0) ? primaryPensionPot / totalAvail : (canAccessPension ? 1 : 0);
              const priDraw = canAccessPension ? pensionDraw * priR : 0;
              const partDraw = partnerCanAccessPension ? pensionDraw * (1 - priR) : 0;
              const priUncrystBefore = primaryUncrystallisedPot;
              const partUncrystBefore = partnerUncrystallisedPot;
              const priCrystBefore = primaryCrystallisedPot;
              const partCrystBefore = partnerCrystallisedPot;
              deductProRata('pension', pensionDraw);

              const priFromUncryst = Math.max(0, Math.min(priUncrystBefore, priDraw - priCrystBefore));
              const partFromUncryst = Math.max(0, Math.min(partUncrystBefore, partDraw - partCrystBefore));
              if (priFromUncryst > 0 && primaryCumulativeTaxFreeDrawn < maxLsa) {
                primaryCumulativeTaxFreeDrawn += Math.min(priFromUncryst * 0.25, Math.max(0, maxLsa - primaryCumulativeTaxFreeDrawn));
              }
              if (partFromUncryst > 0 && partnerCumulativeTaxFreeDrawn < partnerMaxLsa) {
                partnerCumulativeTaxFreeDrawn += Math.min(partFromUncryst * 0.25, Math.max(0, partnerMaxLsa - partnerCumulativeTaxFreeDrawn));
              }
              
              addProRata('cashGia', priDraw * 0.85, false, 'cash_savings');
              addProRata('cashGia', partDraw * 0.85, true, 'cash_savings');
              shortfall -= actualNetAdded;
            }
          }
        }
      }

      // Property Downsizing, Gilt Ladder Purchase/Income, & Mortgage Lump Sums/Payoff
      const mortgageStep = mortgageSchedule.get(age);
      if (profile.propertyDownsizePlan?.enabled && !mcHasDownsized && age >= profile.propertyDownsizePlan.downsizeAge) {
        const plan = profile.propertyDownsizePlan;
        const newCostNominal = plan.targetNewPropertyCostToday * inflationFactor;
        const sdlt = calculateUKStampDuty(newCostNominal, plan.stampDutySecondHomeSurcharge);
        const sellingCosts = mcPropertyValue * (plan.sellingCostsPercent / 100);
        const mortToClear = profile.mortgage?.enabled && mortgageStep ? mortgageStep.openingBalance : 0;
        const netEq = mcPropertyValue - mortToClear - newCostNominal - sdlt - sellingCosts;
        if (netEq > 0) {
          const splitRatio = profile.isCouplePlanning && !partnerDead ? 0.5 : 1;
          const priShare = netEq * splitRatio;
          const partShare = netEq - priShare;
          if (plan.destinationPot === 'isa' || plan.destinationPot === 'cash_isa') {
            const isCashIsaDest = plan.destinationPot === 'cash_isa';
            depositIsaWithCap(priShare, false, isCashIsaDest, isCashIsaDest);
            if (partShare > 0) depositIsaWithCap(partShare, true, isCashIsaDest, isCashIsaDest);
          } else {
            const sub = plan.destinationPot === 'gia' ? 'gia' : 'cash_savings';
            addProRata('cashGia', priShare, false, sub);
            if (partShare > 0) addProRata('cashGia', partShare, true, sub);
          }
        }
        mcHasDownsized = true;
      } else if (profile.propertyDownsizePlan?.enabled && !mcHasDownsized) {
        mcPropertyValue *= (1 + (profile.propertyDownsizePlan.expectedAnnualGrowthRate || 0) / 100);
      }

      let giltIncomeThisYr = 0;
      if (mcPriGiltSummary && !mcPriGiltPurchased) {
        const pAge = Math.max(safeCurrentAge, profile.giltLadderConfig!.purchaseAge || profile.giltLadderConfig!.startAge || safeTargetRetirementAge);
        if (age >= pAge) {
          mcPriGiltPurchased = true;
          const src = profile.giltLadderConfig!.fundingSource || 'gia';
          if (src === 'pension' && !canAccessPension) {
            mcPriGiltFundedFraction = 0;
          } else {
            const potKey: 'isa' | 'pension' | 'cashGia' = src === 'isa' ? 'isa' : src === 'pension' ? 'pension' : 'cashGia';
            const actualDeducted = deductOwnerPot(potKey, mcPriGiltSummary.totalUpfrontCost, false);
            mcPriGiltFundedFraction = mcPriGiltSummary.totalUpfrontCost > 0
              ? Math.min(1, actualDeducted / mcPriGiltSummary.totalUpfrontCost)
              : 0;
          }
        }
      }
      if (mcPartGiltSummary && !mcPartGiltPurchased && profile.isCouplePlanning && !partnerDead) {
        const pAge = Math.max(safePartnerCurrentAge, profile.partnerGiltLadderConfig!.purchaseAge || profile.partnerGiltLadderConfig!.startAge || safePartnerTargetRetirementAge);
        if (partnerAge >= pAge) {
          mcPartGiltPurchased = true;
          const src = profile.partnerGiltLadderConfig!.fundingSource || 'gia';
          if (src === 'pension' && !partnerCanAccessPension) {
            mcPartGiltFundedFraction = 0;
          } else {
            const potKey: 'isa' | 'pension' | 'cashGia' = src === 'isa' ? 'isa' : src === 'pension' ? 'pension' : 'cashGia';
            const actualDeducted = deductOwnerPot(potKey, mcPartGiltSummary.totalUpfrontCost, true);
            mcPartGiltFundedFraction = mcPartGiltSummary.totalUpfrontCost > 0
              ? Math.min(1, actualDeducted / mcPartGiltSummary.totalUpfrontCost)
              : 0;
          }
        }
      }
      if (mcPriGiltSummary && mcPriGiltPurchased && mcPriGiltFundedFraction > 0) {
        const rung = mcPriGiltSummary.rungs.find((r) => r.age === age);
        if (rung) {
          const scaledPayout = rung.totalNetPayout * mcPriGiltFundedFraction;
          if (isRetired) giltIncomeThisYr += scaledPayout;
          else addProRata('cashGia', scaledPayout, false, 'cash_savings');
        }
      }
      if (mcPartGiltSummary && mcPartGiltPurchased && mcPartGiltFundedFraction > 0 && !partnerDead) {
        const rung = mcPartGiltSummary.rungs.find((r) => r.age === partnerAge);
        if (rung) {
          const scaledPayout = rung.totalNetPayout * mcPartGiltFundedFraction;
          if (isRetired) giltIncomeThisYr += scaledPayout;
          else addProRata('cashGia', scaledPayout, true, 'cash_savings');
        }
      }

      if (mortgageStep) {
        for (const ls of mortgageStep.scheduledLumpSumSources) {
          if (ls.amount > 0 && ls.source !== 'custom') {
            const potKey = ls.source === 'isa' ? 'isa' : ls.source === 'pension_lump_sum' && canAccessPension ? 'pension' : 'cashGia';
            deductProRata(potKey, ls.amount);
          }
        }
        let payoffTotal = mortgageStep.retirementPayoffAmount + mortgageStep.ercPenaltyPaid;
        if (payoffTotal > 0) {
          // Offset mortgage payoff using any spend_clear_debt lump sum credit first (H9)
          if (spentOrDebtCreditThisYr > 0) {
            const offset = Math.min(payoffTotal, spentOrDebtCreditThisYr);
            payoffTotal -= offset;
            spentOrDebtCreditThisYr -= offset;
          }
          if (payoffTotal > 0) {
            const src = mortgageStep.payoffSourcePot;
            const potKey = src === 'stocks_and_shares_isa' || src === 'cash_isa' ? 'isa' : src === 'pension_lump_sum' && canAccessPension ? 'pension' : 'cashGia';
            deductProRata(potKey, payoffTotal);
          }
        }
      }

      if (!isRetired) {
        // ACCUMULATION PHASE (Flat nominal regular contributions; Cash ISA & Cash Savings earn cash yield)
        const primaryPensionContrib = primaryTaxThisYr
          ? (primaryTaxThisYr.regularPensionContributionsAnnual ?? primaryTaxThisYr.totalPensionContributionsAnnual)
          : 0;
        const primaryRegularSsIsa = primaryTaxThisYr
          ? (primaryTaxThisYr.regularSsIsaContributionsAnnual ?? primaryTaxThisYr.regularIsaContributionsAnnual ?? 0)
          : 0;
        const primaryRegularCashIsa = primaryTaxThisYr ? (primaryTaxThisYr.regularCashIsaContributionsAnnual ?? 0) : 0;
        const primaryRegularLisa = primaryTaxThisYr ? (primaryTaxThisYr.regularLisaContributionsAnnual ?? 0) : 0;
        const primaryRegularLisaBonus = (age >= 18 && age < 50) ? Math.min(primaryRegularLisa, lisaLimit) * 0.25 : 0;
        const primaryRegularGia = primaryTaxThisYr
          ? (primaryTaxThisYr.regularGiaContributionsAnnual ?? Math.max(0, (primaryTaxThisYr.regularCashGiaContributionsAnnual ?? 0) - (primaryTaxThisYr.regularCashSavingsContributionsAnnual ?? (cleanPots.cashSavingsMonthlyContribution * 12))))
          : 0;
        const primaryRegularCashSavings = primaryTaxThisYr
          ? (primaryTaxThisYr.regularCashSavingsContributionsAnnual ?? (cleanPots.cashSavingsMonthlyContribution * 12))
          : 0;

        let partnerPensionContrib = 0;
        let partnerRegularSsIsa = 0;
        let partnerRegularCashIsa = 0;
        let partnerRegularLisa = 0;
        let partnerRegularLisaBonus = 0;
        let partnerRegularGia = 0;
        let partnerRegularCashSavings = 0;

        if (isPartnerWorking && partnerTaxThisYr) {
          partnerPensionContrib = partnerTaxThisYr.regularPensionContributionsAnnual ?? partnerTaxThisYr.totalPensionContributionsAnnual;
          partnerRegularSsIsa = partnerTaxThisYr.regularSsIsaContributionsAnnual ?? partnerTaxThisYr.regularIsaContributionsAnnual ?? 0;
          partnerRegularCashIsa = partnerTaxThisYr.regularCashIsaContributionsAnnual ?? 0;
          partnerRegularLisa = partnerTaxThisYr.regularLisaContributionsAnnual ?? 0;
          partnerRegularLisaBonus = (partnerAge >= 18 && partnerAge < 50) ? Math.min(partnerRegularLisa, lisaLimit) * 0.25 : 0;
          partnerRegularGia = partnerTaxThisYr.regularGiaContributionsAnnual ?? Math.max(0, (partnerTaxThisYr.regularCashGiaContributionsAnnual ?? 0) - (partnerTaxThisYr.regularCashSavingsContributionsAnnual ?? (partnerPots.cashSavingsMonthlyContribution * 12)));
          partnerRegularCashSavings = partnerTaxThisYr.regularCashSavingsContributionsAnnual ?? (partnerPots.cashSavingsMonthlyContribution * 12);
        }

        const isCrashYear = marketScenario === 'early_crash' && age >= crashStartAge && age < (crashStartAge + crashDuration);
        const crashYearIdx = age - crashStartAge;
        const crashDrop = isCrashYear ? getCrashDropForYearIndex(crashYearIdx) : 0;
        const randomReturn = shockMatrix
          ? sampleLogNormalReturnFromZ(
              isCrashYear ? -crashDrop : meanAccumReturn,
              accumulationVolatility,
              shockMatrix[sim * SHOCK_MATRIX_MAX_YEARS + yr]
            )
          : isCrashYear
          ? sampleLogNormalReturn(-crashDrop, accumulationVolatility, prng, useFatTails)
          : sampleLogNormalReturn(meanAccumReturn, accumulationVolatility, prng, useFatTails);

        // Existing equity pots earn full year randomReturn; Cash ISA & Cash Savings earn cash return.
        // During early_crash years, isolate the equity shock to each pot's equity weight (leaving bond/cash allocations unshocked).
        const crashPotReturn = (potType: 'pension' | 'stocksAndSharesIsa' | 'gia', baseRet: number) => {
          if (!isCrashYear || !profile.assetAllocationSplit?.enabled) return baseRet;
          const alloc = getPotAssetAllocation(profile.assetAllocationSplit, 'primary', potType, 'accumulation');
          const eqW = Math.max(0, Math.min(1, (alloc.equity ?? 100) / 100));
          const bondW = Math.max(0, Math.min(1 - eqW, (alloc.bond ?? 0) / 100));
          const cashW = Math.max(0, 1 - eqW - bondW);
          const bondRet = (profile.assetAllocationSplit.assetClassReturns?.bondReturn ?? 4.0) / 100;
          return eqW * baseRet + bondW * bondRet + cashW * cashReturnRate;
        };
        const accPenRet = crashPotReturn('pension', randomReturn);
        const accIsaRet = crashPotReturn('stocksAndSharesIsa', randomReturn);
        const accGiaRet = crashPotReturn('gia', randomReturn);
        growPots(accPenRet, accIsaRet, accGiaRet);

        // Flat nominal ongoing monthly contributions earn half-year return
        addProRata('pension', primaryPensionContrib * (1 + randomReturn / 2), false);
        addProRata('isa', primaryRegularSsIsa * (1 + randomReturn / 2), false, 'ss_isa');
        if (primaryRegularLisa + primaryRegularLisaBonus > 0) {
          addProRata('isa', (primaryRegularLisa + primaryRegularLisaBonus) * (1 + randomReturn / 2), false, 'lisa');
        }
        addProRata('isa', primaryRegularCashIsa * (1 + cashIsaReturnRate / 2), false, 'cash_isa');
        addProRata('cashGia', primaryRegularGia * (1 + randomReturn / 2), false, 'gia');
        addProRata('cashGia', primaryRegularCashSavings * (1 + cashReturnRate / 2), false, 'cash_savings');

        if (partnerPensionContrib > 0) addProRata('pension', partnerPensionContrib * (1 + randomReturn / 2), true);
        if (partnerRegularSsIsa > 0) {
          addProRata('isa', partnerRegularSsIsa * (1 + randomReturn / 2), true, 'ss_isa');
        }
        if (partnerRegularLisa + partnerRegularLisaBonus > 0) {
          addProRata('isa', (partnerRegularLisa + partnerRegularLisaBonus) * (1 + randomReturn / 2), true, 'lisa');
        }
        if (partnerRegularCashIsa > 0) addProRata('isa', partnerRegularCashIsa * (1 + cashIsaReturnRate / 2), true, 'cash_isa');
        if (partnerRegularGia > 0) addProRata('cashGia', partnerRegularGia * (1 + randomReturn / 2), true, 'gia');
        if (partnerRegularCashSavings > 0) addProRata('cashGia', partnerRegularCashSavings * (1 + cashReturnRate / 2), true, 'cash_savings');

        // Process accumulation life events (income injections or capital expense deductions)
        const activeAccumEvents = (profile.decumulationLifeEvents || []).filter((e) => e.enabled);
        for (const event of activeAccumEvents) {
          const isPartnerEvent = event.owner === 'partner';
          if (isPartnerEvent && (!profile.isCouplePlanning || partnerDead)) continue;
          const targetAgeMatches = isPartnerEvent ? partnerAge === event.age : age === event.age;
          if (targetAgeMatches) {
            const rawAmount = Number(event.amount) || 0;
            if (rawAmount > 0) {
              const inflLinked = event.inflationLinked ?? true;
              const eventAmount = inflLinked ? rawAmount * inflationFactor : rawAmount;
              const potTarget = event.targetPot || 'cash_savings';
              if (event.type === 'income') {
                if (potTarget === 'sipp') {
                  addProRata('pension', eventAmount, isPartnerEvent);
                } else if ((potTarget as string) === 'stocks_and_shares_isa' || (potTarget as string) === 'isa') {
                  depositIsaWithCap(eventAmount, isPartnerEvent, false, false);
                } else if ((potTarget as string) === 'cash_isa') {
                  depositIsaWithCap(eventAmount, isPartnerEvent, true, true);
                } else if ((potTarget as string) === 'lisa') {
                  depositLisaWithCap(eventAmount, isPartnerEvent, isPartnerEvent ? partnerAge : age, true);
                } else if (potTarget === 'gia') {
                  addProRata('cashGia', eventAmount, isPartnerEvent, 'gia');
                } else {
                  addProRata('cashGia', eventAmount, isPartnerEvent, 'cash_savings');
                }
              } else {
                const isPension = potTarget === 'sipp';
                const isIsa = (potTarget as string) === 'stocks_and_shares_isa' || (potTarget as string) === 'cash_isa' || (potTarget as string) === 'lisa' || (potTarget as string) === 'isa';
                const potName: 'pension' | 'isa' | 'cashGia' = isPension ? 'pension' : isIsa ? 'isa' : 'cashGia';
                const ownerHasPensionAccess = isPartnerEvent ? partnerCanAccessPension : canAccessPension;

                const availTarget = potName === 'pension' ? (ownerHasPensionAccess ? (isPartnerEvent ? partnerPensionPot : primaryPensionPot) : 0) : potName === 'isa' ? isaPot : cashGiaPot;
                const drawn = Math.min(availTarget, eventAmount);
                if (potName === 'pension') deductOwnerPot('pension', drawn, isPartnerEvent);
                else deductProRata(potName, drawn);
                let remExpense = eventAmount - drawn;
                if ((event.allowWaterfall ?? false) && remExpense > 0) {
                  if (cashGiaPot > 0 && remExpense > 0) {
                    const d = Math.min(cashGiaPot, remExpense);
                    deductProRata('cashGia', d);
                    remExpense -= d;
                  }
                  if (isaPot > 0 && remExpense > 0) {
                    const d = Math.min(isaPot, remExpense);
                    deductProRata('isa', d);
                    remExpense -= d;
                  }
                }
              }
            }
          }
        }

        // Partner-First Asynchronous Retirement: Partner is retired while Primary is still working.
        if (profile.isCouplePlanning && !partnerDead && !isPartnerWorking) {
          const targetNominal = getTargetIncomeForAge(profile, age) * inflationFactor;
          const primaryWorkingNet = primaryTaxThisYr ? Math.max(0, primaryTaxThisYr.netTakeHomePay || 0) : 0;
          const partnerGuaranteed = partnerDbIncomeThisYear + partnerTaxableFixedIncomeThisYr + partnerTaxFreeFixedIncomeThisYr + spentOrDebtCreditThisYr;
          let partnerRemNeed = Math.max(0, targetNominal - primaryWorkingNet - partnerGuaranteed);
          if (partnerRemNeed > 0) {
            const dIsa = deductOwnerPot('isa', partnerRemNeed, true);
            partnerRemNeed = Math.max(0, partnerRemNeed - dIsa);
          }
          if (partnerRemNeed > 0) {
            const dCash = deductOwnerPot('cashGia', partnerRemNeed, true);
            partnerRemNeed = Math.max(0, partnerRemNeed - dCash);
          }
          if (partnerRemNeed > 0 && partnerCanAccessPension && partnerPensionPot > 0) {
            const grossNeeded = partnerRemNeed / 0.85;
            deductOwnerPot('pension', Math.min(partnerPensionPot, grossNeeded), true);
          }
        }

      } else {
        // DECUMULATION PHASE (For Primary, but partner might still be working)
        const partnerWorkingGrossSalary = (isPartnerWorking && partnerTaxThisYr)
          ? Math.max(0, partnerTaxThisYr.effectiveGrossIncomeAfterSacrifice ?? (profile.partnerGrossAnnualSalary || 0))
          : 0;
        const partnerWorkingNetSalary = (isPartnerWorking && partnerTaxThisYr)
          ? Math.max(0, partnerTaxThisYr.netTakeHomePay || 0)
          : 0;

        // Primary Single / Initial Hybrid Annuity Purchase
        const primaryTargetPurchaseAge = Math.max(pensionAccessAge, profile.annuityPurchaseAge || safeTargetRetirementAge);
        if (
          canAccessPension &&
          primaryPensionPot > 0 &&
          !annuityPurchased &&
          (profile.incomeProductOption === 'annuity' || profile.incomeProductOption === 'hybrid') &&
          age >= primaryTargetPurchaseAge
        ) {
          const allocPercent =
            profile.incomeProductOption === 'annuity'
              ? 100
              : Math.min(100, Math.max(1, profile.annuityAllocationPercent ?? 50));

          const grossPotForAnnuity = primaryPensionPot * (allocPercent / 100);
          const fromUncryst = Math.min(primaryUncrystallisedPot, grossPotForAnnuity);
          const fromCryst = Math.min(primaryCrystallisedPot, Math.max(0, grossPotForAnnuity - fromUncryst));
          const remAnnuityCap = Math.max(0, grossPotForAnnuity - fromUncryst - fromCryst);
          const fromTaxFreeInh = Math.min(primaryTaxFreeInheritedPensionPot, remAnnuityCap);
          let actualCapitalToAnnuity = grossPotForAnnuity;

          if (fromUncryst > 0 && primaryCumulativeTaxFreeDrawn < maxLsa) {
            const uncrystPcls = Math.min(fromUncryst * 0.25, Math.max(0, maxLsa - primaryCumulativeTaxFreeDrawn));
            actualCapitalToAnnuity = grossPotForAnnuity - uncrystPcls;
            const alloc = allocateLumpSumToPots(uncrystPcls, profile.lumpSumTargetPot, profile.lumpSumSplits);
            allocatePclsWithCap(alloc, false);
            primaryCumulativeTaxFreeDrawn += uncrystPcls;
          }

          primaryUncrystallisedPot = Math.max(0, primaryUncrystallisedPot - fromUncryst);
          primaryCrystallisedPot = Math.max(0, primaryCrystallisedPot - fromCryst);
          primaryTaxFreeInheritedPensionPot = Math.max(0, primaryTaxFreeInheritedPensionPot - fromTaxFreeInh);
          syncPotTotals();

          const rate = (profile.annuityRatePercent || 4.2) / 100;
          const baseNominal = actualCapitalToAnnuity * rate;
          annuityPurchased = true;

          const cfgPrimary = parseAnnuityTypeConfig(profile.annuityType);
          mcAnnuityStreams.push({
            baseNominal,
            isInflationLinked: cfgPrimary.isInflationLinked,
            fixedEscalationRate: cfgPrimary.fixedEscalationRate,
            durationOption: profile.annuityDurationOption || 'lifetime',
            durationUntilAge: profile.annuityDurationUntilAge || 75,
            owner: 'primary',
            purchaseInflationFactor: inflationFactor,
            purchaseYearOffset: yr,
          });
        }

        // Partner Base / Hybrid Annuity Purchase
        const partnerTargetPurchaseAge = Math.max(partnerPensionAccessAge, profile.partnerAnnuityPurchaseAge || safePartnerTargetRetirementAge);
        if (
          profile.isCouplePlanning &&
          !partnerDead &&
          partnerCanAccessPension &&
          partnerPensionPot > 0 &&
          !partnerAnnuityPurchased &&
          (profile.partnerIncomeProductOption === 'annuity' || profile.partnerIncomeProductOption === 'hybrid') &&
          partnerAge >= partnerTargetPurchaseAge
        ) {
          const allocPercent =
            profile.partnerIncomeProductOption === 'annuity'
              ? 100
              : Math.min(100, Math.max(1, profile.partnerAnnuityAllocationPercent ?? 50));

          const grossPotForAnnuity = partnerPensionPot * (allocPercent / 100);
          const fromUncryst = Math.min(partnerUncrystallisedPot, grossPotForAnnuity);
          const fromCryst = Math.min(partnerCrystallisedPot, Math.max(0, grossPotForAnnuity - fromUncryst));
          let actualCapitalToAnnuity = grossPotForAnnuity;

          if (fromUncryst > 0 && partnerCumulativeTaxFreeDrawn < partnerMaxLsa) {
            const uncrystPcls = Math.min(fromUncryst * 0.25, Math.max(0, partnerMaxLsa - partnerCumulativeTaxFreeDrawn));
            actualCapitalToAnnuity = grossPotForAnnuity - uncrystPcls;
            const alloc = allocateLumpSumToPots(uncrystPcls, profile.partnerLumpSumTargetPot || profile.lumpSumTargetPot, profile.partnerLumpSumSplits || profile.lumpSumSplits);
            allocatePclsWithCap(alloc, true);
            partnerCumulativeTaxFreeDrawn += uncrystPcls;
          }

          partnerUncrystallisedPot = Math.max(0, partnerUncrystallisedPot - fromUncryst);
          partnerCrystallisedPot = Math.max(0, partnerCrystallisedPot - fromCryst);
          syncPotTotals();

          const rate = (profile.partnerAnnuityRatePercent || 4.2) / 100;
          const baseNominal = actualCapitalToAnnuity * rate;
          partnerAnnuityPurchased = true;

          const cfgPartner = parseAnnuityTypeConfig(profile.partnerAnnuityType || profile.annuityType);
          mcAnnuityStreams.push({
            baseNominal,
            isInflationLinked: cfgPartner.isInflationLinked,
            fixedEscalationRate: cfgPartner.fixedEscalationRate,
            durationOption: profile.partnerAnnuityDurationOption || 'lifetime',
            durationUntilAge: profile.partnerAnnuityDurationUntilAge || 75,
            owner: 'partner',
            purchaseInflationFactor: inflationFactor,
            purchaseYearOffset: yr,
          });
        }

        // Multi-tranche Hybrid Annuities for Primary
        if (profile.incomeProductOption === 'hybrid' && canAccessPension) {
          (profile.annuityTranches || []).forEach((t) => {
            if (t.enabled && (t.owner || 'primary') === 'primary' && t.purchaseAge === age && primaryPensionPot > 0) {
              const allocPercent = Math.min(100, Math.max(1, t.allocationPercent ?? 25));
              const grossPotForAnnuity = primaryPensionPot * (allocPercent / 100);
              const fromUncryst = Math.min(primaryUncrystallisedPot, grossPotForAnnuity);
              const fromCryst = Math.min(primaryCrystallisedPot, Math.max(0, grossPotForAnnuity - fromUncryst));
              const remAnnuityCap = Math.max(0, grossPotForAnnuity - fromUncryst - fromCryst);
              const fromTaxFreeInh = Math.min(primaryTaxFreeInheritedPensionPot, remAnnuityCap);
              let actualCapitalToAnnuity = grossPotForAnnuity;

              if (fromUncryst > 0 && primaryCumulativeTaxFreeDrawn < maxLsa) {
                const uncrystPcls = Math.min(fromUncryst * 0.25, Math.max(0, maxLsa - primaryCumulativeTaxFreeDrawn));
                actualCapitalToAnnuity = grossPotForAnnuity - uncrystPcls;
                const alloc = allocateLumpSumToPots(uncrystPcls, profile.lumpSumTargetPot, profile.lumpSumSplits);
                allocatePclsWithCap(alloc, false);
                primaryCumulativeTaxFreeDrawn += uncrystPcls;
              }

              primaryUncrystallisedPot = Math.max(0, primaryUncrystallisedPot - fromUncryst);
              primaryCrystallisedPot = Math.max(0, primaryCrystallisedPot - fromCryst);
              primaryTaxFreeInheritedPensionPot = Math.max(0, primaryTaxFreeInheritedPensionPot - fromTaxFreeInh);
              syncPotTotals();

              const rate = (t.annuityRatePercent || 4.2) / 100;
              const baseNominal = actualCapitalToAnnuity * rate;

              const cfgTranchePrimary = parseAnnuityTypeConfig(t.annuityType || profile.annuityType);
              mcAnnuityStreams.push({
                baseNominal,
                isInflationLinked: cfgTranchePrimary.isInflationLinked,
                fixedEscalationRate: cfgTranchePrimary.fixedEscalationRate,
                durationOption: t.durationOption || 'lifetime',
                durationUntilAge: t.durationUntilAge || 75,
                owner: 'primary',
                purchaseInflationFactor: inflationFactor,
                purchaseYearOffset: yr,
              });
            }
          });
        }

        // Multi-tranche Hybrid Annuities for Partner (requires partnerCanAccessPension & !partnerDead)
        if (profile.isCouplePlanning && !partnerDead && partnerCanAccessPension && profile.partnerIncomeProductOption === 'hybrid') {
          const partnerTranches = profile.partnerAnnuityTranches || (profile.annuityTranches || []).filter((t) => t.owner === 'partner');
          partnerTranches.forEach((t) => {
            if (t.enabled && t.purchaseAge === partnerAge && partnerPensionPot > 0) {
              const allocPercent = Math.min(100, Math.max(1, t.allocationPercent ?? 25));
              const grossPotForAnnuity = partnerPensionPot * (allocPercent / 100);
              const fromUncryst = Math.min(partnerUncrystallisedPot, grossPotForAnnuity);
              const fromCryst = Math.min(partnerCrystallisedPot, Math.max(0, grossPotForAnnuity - fromUncryst));
              let actualCapitalToAnnuity = grossPotForAnnuity;

              if (fromUncryst > 0 && partnerCumulativeTaxFreeDrawn < partnerMaxLsa) {
                const uncrystPcls = Math.min(fromUncryst * 0.25, Math.max(0, partnerMaxLsa - partnerCumulativeTaxFreeDrawn));
                actualCapitalToAnnuity = grossPotForAnnuity - uncrystPcls;
                const alloc = allocateLumpSumToPots(uncrystPcls, profile.partnerLumpSumTargetPot || profile.lumpSumTargetPot, profile.partnerLumpSumSplits || profile.lumpSumSplits);
                allocatePclsWithCap(alloc, true);
                partnerCumulativeTaxFreeDrawn += uncrystPcls;
              }

              partnerUncrystallisedPot = Math.max(0, partnerUncrystallisedPot - fromUncryst);
              partnerCrystallisedPot = Math.max(0, partnerCrystallisedPot - fromCryst);
              syncPotTotals();

              const rate = (t.annuityRatePercent || 4.2) / 100;
              const baseNominal = actualCapitalToAnnuity * rate;

              const cfgTranchePartner = parseAnnuityTypeConfig(t.annuityType || profile.partnerAnnuityType || profile.annuityType);
              mcAnnuityStreams.push({
                baseNominal,
                isInflationLinked: cfgTranchePartner.isInflationLinked,
                fixedEscalationRate: cfgTranchePartner.fixedEscalationRate,
                durationOption: t.durationOption || 'lifetime',
                durationUntilAge: t.durationUntilAge || 75,
                owner: 'partner',
                purchaseInflationFactor: inflationFactor,
                purchaseYearOffset: yr,
              });
            }
          });
        }

        // Compute total active annuity income for current simulation year
        let primaryAnnuityIncomeThisYear = 0;
        let partnerAnnuityIncomeThisYear = 0;
        mcAnnuityStreams.forEach((stream) => {
          if (stream.owner === 'partner' && partnerDead) return;
          const isPartner = stream.owner === 'partner';
          const ownerAge = isPartner ? partnerAge : age;
          if (stream.durationOption === 'until_age' && stream.durationUntilAge && ownerAge >= stream.durationUntilAge) {
            return;
          }
          
          let amount = stream.baseNominal;
          if (stream.isInflationLinked) {
            amount *= (inflationFactor / (stream.purchaseInflationFactor || 1));
          } else if (stream.fixedEscalationRate) {
            const yearsSincePurchase = Math.max(0, yr - (stream.purchaseYearOffset || 0));
            amount *= Math.pow(1 + stream.fixedEscalationRate, yearsSincePurchase);
          }
          
          if (isPartner) partnerAnnuityIncomeThisYear += amount;
          else primaryAnnuityIncomeThisYear += amount;
        });

        // Apply random decumulation return (or custom crash in designated crash window)
        const isCrashYear = marketScenario === 'early_crash' && age >= crashStartAge && age < (crashStartAge + crashDuration);
        const crashYearIdx = age - crashStartAge;
        const crashDrop = isCrashYear ? getCrashDropForYearIndex(crashYearIdx) : 0;
        let randomReturn: number;
        if (shockMatrix) {
          randomReturn = sampleLogNormalReturnFromZ(
            isCrashYear ? -crashDrop : meanDecumReturn,
            decumulationVolatility,
            shockMatrix[sim * SHOCK_MATRIX_MAX_YEARS + yr]
          );
        } else if (isCrashYear) {
          randomReturn = sampleLogNormalReturn(-crashDrop, decumulationVolatility, prng, useFatTails);
        } else {
          randomReturn = sampleLogNormalReturn(meanDecumReturn, decumulationVolatility, prng, useFatTails);
        }
        simDecumReturns[sim].push(randomReturn);

        // Equity pots (Pension, S&S ISA, GIA) earn randomReturn; Cash ISA & Cash Savings earn cash return (never equity crash!).
        // During early_crash years, isolate the equity shock to each pot's equity weight (leaving bond/cash allocations unshocked).
        const crashDecumPotReturn = (potType: 'pension' | 'stocksAndSharesIsa' | 'gia', baseRet: number) => {
          if (!isCrashYear || !profile.assetAllocationSplit?.enabled) return baseRet;
          const alloc = getPotAssetAllocation(profile.assetAllocationSplit, 'primary', potType, 'decumulation');
          const eqW = Math.max(0, Math.min(1, (alloc.equity ?? 100) / 100));
          const bondW = Math.max(0, Math.min(1 - eqW, (alloc.bond ?? 0) / 100));
          const cashW = Math.max(0, 1 - eqW - bondW);
          const bondRet = (profile.assetAllocationSplit.assetClassReturns?.bondReturn ?? 4.0) / 100;
          return eqW * baseRet + bondW * bondRet + cashW * cashReturnRate;
        };
        growPots(
          crashDecumPotReturn('pension', randomReturn),
          crashDecumPotReturn('stocksAndSharesIsa', randomReturn),
          crashDecumPotReturn('gia', randomReturn)
        );

        // Working partner regular contributions added ONCE after growPots (flat nominal, half-year return — fixes CRIT-10 & CRIT-12 1.5x bug)
        if (isPartnerWorking && partnerTaxThisYr) {
          const pPen = partnerTaxThisYr.regularPensionContributionsAnnual ?? partnerTaxThisYr.totalPensionContributionsAnnual;
          const pSsIsa = partnerTaxThisYr.regularSsIsaContributionsAnnual ?? partnerTaxThisYr.regularIsaContributionsAnnual ?? 0;
          const pCashIsa = partnerTaxThisYr.regularCashIsaContributionsAnnual ?? 0;
          const pLisa = partnerTaxThisYr.regularLisaContributionsAnnual ?? 0;
          const pLisaBonus = (partnerAge >= 18 && partnerAge < 50) ? Math.min(pLisa, lisaLimit) * 0.25 : 0;
          const pGia = partnerTaxThisYr.regularGiaContributionsAnnual ?? Math.max(0, (partnerTaxThisYr.regularCashGiaContributionsAnnual ?? 0) - (partnerTaxThisYr.regularCashSavingsContributionsAnnual ?? (partnerPots.cashSavingsMonthlyContribution * 12)));
          const pCashSav = partnerTaxThisYr.regularCashSavingsContributionsAnnual ?? (partnerPots.cashSavingsMonthlyContribution * 12);

          if (pPen > 0) addProRata('pension', pPen * (1 + randomReturn / 2), true);
          if (pSsIsa > 0) addProRata('isa', pSsIsa * (1 + randomReturn / 2), true, 'ss_isa');
          if (pLisa + pLisaBonus > 0) addProRata('isa', (pLisa + pLisaBonus) * (1 + randomReturn / 2), true, 'lisa');
          if (pCashIsa > 0) addProRata('isa', pCashIsa * (1 + cashIsaReturnRate / 2), true, 'cash_isa');
          if (pGia > 0) addProRata('cashGia', pGia * (1 + randomReturn / 2), true, 'gia');
          if (pCashSav > 0) addProRata('cashGia', pCashSav * (1 + cashReturnRate / 2), true, 'cash_savings');
        }

        let lifeEventsExpenseThisYear = 0;
        const activeDecumEvents = (profile.decumulationLifeEvents || []).filter(e => e.enabled);
        for (const event of activeDecumEvents) {
          const isPartnerEvent = event.owner === 'partner';
          if (isPartnerEvent && (!profile.isCouplePlanning || partnerDead)) continue;
          const targetAgeMatches = isPartnerEvent ? partnerAge === event.age : age === event.age;
          if (targetAgeMatches) {
            const rawAmount = Number(event.amount) || 0;
            if (rawAmount > 0) {
              const inflLinked = event.inflationLinked ?? true;
              const eventAmount = inflLinked ? rawAmount * inflationFactor : rawAmount;
              if (event.type === 'income') {
                const potTarget = event.targetPot || 'cash_savings';
                if (potTarget === 'sipp') {
                  addProRata('pension', eventAmount, isPartnerEvent);
                } else if ((potTarget as string) === 'stocks_and_shares_isa' || (potTarget as string) === 'isa') {
                  depositIsaWithCap(eventAmount, isPartnerEvent, false, false);
                } else if ((potTarget as string) === 'cash_isa') {
                  depositIsaWithCap(eventAmount, isPartnerEvent, true, true);
                } else if ((potTarget as string) === 'lisa') {
                  depositLisaWithCap(eventAmount, isPartnerEvent, isPartnerEvent ? partnerAge : age, true);
                } else if (potTarget === 'gia') {
                  addProRata('cashGia', eventAmount, isPartnerEvent, 'gia');
                } else {
                  addProRata('cashGia', eventAmount, isPartnerEvent, 'cash_savings');
                }
              } else {
                lifeEventsExpenseThisYear += eventAmount;
              }
            }
          }
        }

        let incomeIncreaseFactor = inflationFactor;
        if (profile.incomeIncreaseMode === 'custom') {
          const customRate = (profile.customIncomeIncreasePercent ?? 0) / 100;
          incomeIncreaseFactor = Math.pow(1 + customRate, yr);
        }

        // State Pension (Primary + Partner if couple mode) — computed BEFORE GK guardrails so GK uses net portfolio withdrawal rate
        let primaryStatePension = 0;
        const primaryDeferralYears = profile.statePensionDeferralYears || 0;
        const primaryDeferralBoost = 1 + (0.058 * primaryDeferralYears);
        if ((profile.includeStatePension ?? true) && age >= (profile.statePensionAge || 67) + primaryDeferralYears) {
          const primaryYears = Math.min(35, profile.qualifyingYears ?? 35);
          if (primaryYears >= 10) {
            const primaryTripleLock = profile.enableTripleLock ?? true;
            const primaryIndexFactor = computeStatePensionIndexFactor(profile.expectedInflationRate ?? 2.5, yr, primaryTripleLock);
            const primaryFull = profile.fullStatePensionAmount ?? STATE_PENSION_FULL_ANNUAL;
            const primaryAnnualCalculated = Math.round((primaryYears / 35) * primaryFull * 100) / 100;
            const primaryBaseAmount = profile.statePensionAmountAnnual ?? primaryAnnualCalculated;
            primaryStatePension = primaryBaseAmount * primaryIndexFactor * primaryDeferralBoost;
          }
        }
        let partnerStatePension = 0;
        if (profile.isCouplePlanning && !partnerDead && (profile.partnerIncludeStatePension ?? true)) {
          const partnerDeferralYears = profile.partnerStatePensionDeferralYears || 0;
          const partnerDeferralBoost = 1 + (0.058 * partnerDeferralYears);
          if (partnerAge >= (profile.partnerStatePensionAge || 67) + partnerDeferralYears) {
            const partnerYears = Math.min(35, profile.partnerQualifyingYears ?? 35);
            if (partnerYears >= 10) {
              const partnerTripleLock = profile.partnerEnableTripleLock ?? true;
              const partnerIndexFactor = computeStatePensionIndexFactor(profile.expectedInflationRate ?? 2.5, yr, partnerTripleLock);
              const partnerFull = profile.partnerFullStatePensionAmount ?? STATE_PENSION_FULL_ANNUAL;
              const partnerAnnualCalculated = Math.round((partnerYears / 35) * partnerFull * 100) / 100;
              const partnerBaseAmount = profile.partnerStatePensionAmountAnnual ?? partnerAnnualCalculated;
              partnerStatePension = partnerBaseAmount * partnerIndexFactor * partnerDeferralBoost;
            }
          }
        }

        const primaryTaxableGuaranteed = primaryStatePension + primaryAnnuityIncomeThisYear + primaryDbIncomeThisYear + primaryTaxableFixedIncomeThisYr;
        const partnerNonSalaryTaxableGuaranteed = profile.isCouplePlanning && !partnerDead
          ? (partnerStatePension + partnerAnnuityIncomeThisYear + partnerDbIncomeThisYear + partnerTaxableFixedIncomeThisYr)
          : 0;
        // Include working partner gross taxable salary in partnerTaxableGuaranteed so decumulation tax bands don't double-use partner's PA (CRIT-12)
        const partnerTaxableGuaranteed = partnerNonSalaryTaxableGuaranteed + partnerWorkingGrossSalary;

        const baseCalYrMC = new Date().getFullYear();
        const inflMult = getTaxBandInflationMultiplier(profile, baseCalYrMC + (age - safeCurrentAge), inflationFactor, baseCalYrMC);
        const isScottishTax = profile.taxRegion === 'scotland';
        const isPartnerScottishTax = (profile.partnerTaxRegion || profile.taxRegion) === 'scotland';

        const computeIncomeTax = (grossIncome: number, inflFact: number, isScot: boolean): number => {
          if (grossIncome <= 0) return 0;
          const safeInfl = inflFact > 0 ? inflFact : 1;
          const { tax } = computeIncomeTaxOnAmount(grossIncome / safeInfl, isScot, profile.customTaxBands);
          return tax * safeInfl;
        };

        const transGrossPayMc = primaryTransitionWorkFrac > 0 ? (taxEvalProfile.grossAnnualSalary || 0) * primaryTransitionWorkFrac : 0;
        const transSalarySacMc = primaryTransitionWorkFrac > 0 && primaryTaxThisYr
          ? Math.max(0, (taxEvalProfile.grossAnnualSalary || 0) - (primaryTaxThisYr.effectiveGrossIncomeAfterSacrifice ?? (taxEvalProfile.grossAnnualSalary || 0))) * primaryTransitionWorkFrac
          : 0;
        const h1TaxablePayMc = primaryTransitionWorkFrac > 0 ? Math.max(0, transGrossPayMc - transSalarySacMc) : 0;

        const priBaseTax = h1TaxablePayMc > 0
          ? Math.max(0, computeIncomeTax(h1TaxablePayMc + primaryTaxableGuaranteed, inflMult, isScottishTax) - computeIncomeTax(h1TaxablePayMc, inflMult, isScottishTax))
          : computeIncomeTax(primaryTaxableGuaranteed, inflMult, isScottishTax);
        const partNonSalaryTax = profile.isCouplePlanning && !partnerDead
          ? Math.max(0, computeIncomeTax(partnerTaxableGuaranteed, inflMult, isPartnerScottishTax) - computeIncomeTax(partnerWorkingGrossSalary, inflMult, isPartnerScottishTax))
          : 0;
        const partnerTaxFreeSecured = (profile.isCouplePlanning && !partnerDead) ? partnerTaxFreeFixedIncomeThisYr : 0;
        const netGuaranteedIncomeSecured = Math.max(
          0,
          (primaryTaxableGuaranteed - priBaseTax) +
          (partnerNonSalaryTaxableGuaranteed - partNonSalaryTax) +
          partnerWorkingNetSalary +
          primaryTaxFreeFixedIncomeThisYr +
          partnerTaxFreeSecured +
          giltIncomeThisYr
        );

        // Guyton-Klinger Dynamic Spending Rules (uses net portfolio withdrawal rate & includes unmatured gilt value)
        const baseSpendingTarget = getActualSpendingTargetForAge(profile, age);
        let gkHitFloorThisYr = false;
        if (profile.dynamicSpendingRules?.enabled) {
          const rules = profile.dynamicSpendingRules;
          const rawTotalWealth = pensionPot + isaPot + cashGiaPot + getUnmaturedGiltValue(age, partnerAge);
          // GK runs prior to deducting this year's lifeEventsExpenseThisYear, so includeCurrentAge is true.
          const reservedFutureCapital = getReservedFutureCapitalForGk(profile, age, inflationFactor, true);
          const totalWealth = Math.max(0, rawTotalWealth - reservedFutureCapital);
          // Exclude finite gilt maturity proceeds from GK guaranteed income so the gilt ladder (already counted
          // inside rawTotalWealth via getUnmaturedGiltValue) is not double-counted, avoiding an artificial cliff when it ends.
          const netGuaranteedForGk = Math.max(0, netGuaranteedIncomeSecured - giltIncomeThisYr);
          const nominalBaseTarget = baseSpendingTarget * incomeIncreaseFactor;
          const netPortfolioBaseNeed = Math.max(0, nominalBaseTarget - netGuaranteedForGk);

          const currRealNetNeed = netPortfolioBaseNeed / Math.max(0.01, incomeIncreaseFactor);
          if (
            rules.phaseAwareGuardrails &&
            prevRealNetNeed !== null &&
            prevRealNetNeed > 0 &&
            initialWithdrawalRate > 0
          ) {
            const needChangeRatio = Math.abs(currRealNetNeed - prevRealNetNeed) / Math.max(1000, prevRealNetNeed);
            if (needChangeRatio > 0.05 || (prevPhaseBaseTarget !== null && baseSpendingTarget !== prevPhaseBaseTarget)) {
              // Proportionally scale anchor SWR for planned spending-phase or guaranteed-income (SPA/DB) inflections
              // without dividing by crashed path wealth, preserving Early-Crash capital protection.
              const structuralRatio = Math.max(0.15, Math.min(2.0, currRealNetNeed / prevRealNetNeed));
              initialWithdrawalRate = Math.max(0.005, Math.min(0.065, initialWithdrawalRate * structuralRatio));
            }
          }
          prevPhaseBaseTarget = baseSpendingTarget;
          prevRealNetNeed = currRealNetNeed;

          if (initialWithdrawalRate === 0 && rawTotalWealth > 0) {
            const anchorWealth = totalWealth > 0 ? totalWealth : rawTotalWealth;
            initialWithdrawalRate = rules.targetStartingWithdrawalRate
              ? rules.targetStartingWithdrawalRate / 100
              : (netPortfolioBaseNeed / anchorWealth);
          } else if (initialWithdrawalRate > 0 && rawTotalWealth > 0) {
            const currentNetPortfolioNeed = Math.max(0, (nominalBaseTarget * gkMultiplier) - netGuaranteedForGk);
            const rawFloorBase = getEssentialFloorForAge(profile, age);
            const rawFloor = isEssentialFloorInflationLinked(profile)
              ? rawFloorBase
              : rawFloorBase / Math.max(0.01, incomeIncreaseFactor);
            const essentialFloor = Math.min(rawFloor, baseSpendingTarget);
            const floorMultiplier = baseSpendingTarget > 0 ? Math.min(1, essentialFloor / baseSpendingTarget) : undefined;

            const gkStep = evaluateGuytonKlingerStep({
              currentMultiplier: gkMultiplier,
              initialNetWithdrawalRate: initialWithdrawalRate,
              currentNetPortfolioWithdrawal: currentNetPortfolioNeed,
              currentPortfolioWealth: totalWealth,
              priorYearReturn: randomReturn,
              inflationRate: inflation,
              age,
              horizonEndAge: effectiveMaxAge,
              capitalPreservationThresholdPercent: rules.capitalPreservationThresholdPercent,
              capitalPreservationCutPercent: rules.capitalPreservationCutPercent,
              prosperityThresholdPercent: rules.prosperityThresholdPercent,
              prosperityIncreasePercent: rules.prosperityIncreasePercent,
              skipInflationOnNegativeReturn: Boolean(rules.skipInflationOnNegativeReturn),
              suspendCutsInLateRetirement: Boolean(rules.suspendCutsInLateRetirement),
              lateRetirementSuspensionYears: 12,
              minSafeWithdrawalRateFloorPercent: rules.minSafeWithdrawalRateFloorPercent,
              floorMultiplier,
              suppressProsperityRaise: hasMajorCapitalOutflowAtAge(profile, age) || !canAccessPension,
            });

            gkMultiplier = gkStep.nextMultiplier;
            gkHitFloorThisYr = gkStep.didHitFloor;
            if (gkStep.didCut && cutTriggerCounts) {
              cutTriggerCounts[yr]++;
              simHadCut = true;
              totalCutsAcrossAllRuns++;
            }
            if (gkStep.didRaise && prosperityTriggerCounts) {
              prosperityTriggerCounts[yr]++;
              simHadRaise = true;
              totalRaisesAcrossAllRuns++;
            }
            if (gkStep.didFreezeInflation && inflationSkipCounts) {
              inflationSkipCounts[yr]++;
            }
          }
        }

        // Required inflation-adjusted gross target (strictly cushioned at Essential Floor)
        // Essential Floor only cushions GK cuts; it must never lift spending above the plan target
        const baseIncomeTarget = getTargetIncomeForAge(profile, age);
        let maxDrawdownIncomeTarget = baseIncomeTarget * gkMultiplier;
        let actualSpendingBase = baseSpendingTarget * gkMultiplier;
        if (profile.dynamicSpendingRules?.enabled && gkMultiplier < 1) {
          const rawFloorBase = getEssentialFloorForAge(profile, age);
          const rawFloor = isEssentialFloorInflationLinked(profile)
            ? rawFloorBase
            : rawFloorBase / Math.max(0.01, incomeIncreaseFactor);
          const essentialFloor = Math.min(rawFloor, baseSpendingTarget);
          if (baseSpendingTarget > 0 && actualSpendingBase < essentialFloor) {
            // Safety clamp if essential floor changed due to spending phase step-down
            gkMultiplier = essentialFloor / baseSpendingTarget;
            actualSpendingBase = essentialFloor;
            maxDrawdownIncomeTarget = baseIncomeTarget * gkMultiplier;
            gkHitFloorThisYr = true;
          }
          if (gkHitFloorThisYr && floorHitCounts) {
            floorHitCounts[yr]++;
            simHadFloorHit = true;
          }
        }
        if (simRealSpending) {
          simRealSpending[yr][sim] = actualSpendingBase;
        }
        if (trackDynamicSpending && age >= safeTargetRetirementAge) {
          simSumActualSpend += actualSpendingBase;
          simSumBaseSpend += baseSpendingTarget;
          if (baseSpendingTarget > 0 && actualSpendingBase < baseSpendingTarget * 0.995) {
            const cutPct = ((baseSpendingTarget - actualSpendingBase) / baseSpendingTarget) * 100;
            totalBelowTargetCutPctSum += cutPct;
            totalBelowTargetYears++;
            simCumUnderspendReal += Math.max(0, baseSpendingTarget - actualSpendingBase);
            if (cutPct > simMaxCutPct) simMaxCutPct = cutPct;
            if (simCurrentBelowStreak === 0) totalBelowEpisodes++;
            simCurrentBelowStreak++;
            if (simCurrentBelowStreak > simMaxBelowStreak) simMaxBelowStreak = simCurrentBelowStreak;
          } else {
            if (simCurrentBelowStreak > 0) {
              totalRecoveredEpisodes++;
              totalRecoveredEpisodeYears += simCurrentBelowStreak;
            }
            simCurrentBelowStreak = 0;
          }
        }
        const isReinvestExcess = Boolean(
          profile.reinvestExcessDrawdown ||
          profile.maximizedSpendConfig?.reinvestExcessDrawdown
        );

        const mcMortgageService =
          profile.mortgage?.enabled && (profile.mortgage.deductFromRetirementIncome ?? true) && mortgageStep
            ? mortgageStep.annualPaymentOutflow
            : 0;

        const fullRequiredNetIncomeTarget = actualSpendingBase * incomeIncreaseFactor + lifeEventsExpenseThisYear + mcMortgageService;
        const isBracketStrategy = !profile.capBracketFillToSpending && (['tax_free_bracket', 'basic_rate_bracket', 'higher_rate_bracket'].includes(getDrawdownStrategyForAge(profile, age, false))
          || (profile.isCouplePlanning && ['tax_free_bracket', 'basic_rate_bracket', 'higher_rate_bracket'].includes(getDrawdownStrategyForAge(profile, partnerAge, true))));
        const effectiveReinvestExcess = isReinvestExcess || isBracketStrategy;
        const fullDrawdownNetTarget = effectiveReinvestExcess ? (maxDrawdownIncomeTarget * incomeIncreaseFactor + lifeEventsExpenseThisYear + mcMortgageService) : fullRequiredNetIncomeTarget;

        // Pro-rate mid-year employment -> retirement transition cash flows when configured
        let transLivingFundedMc = 0;
        if (primaryTransitionWorkFrac > 0 && primaryTaxThisYr) {
          const priPenC = (primaryTaxThisYr.regularPensionContributionsAnnual ?? primaryTaxThisYr.totalPensionContributionsAnnual) * primaryTransitionWorkFrac;
          const priLisaC = (primaryTaxThisYr.regularLisaContributionsAnnual ?? 0) * primaryTransitionWorkFrac;
          const priLisaOpeningBlocked = age >= 40 && age < 50 && primaryLisaPot <= 0 && priLisaC > 0;
          const priSsIsaC = ((primaryTaxThisYr.regularSsIsaContributionsAnnual ?? primaryTaxThisYr.regularIsaContributionsAnnual ?? 0) * primaryTransitionWorkFrac) + (priLisaOpeningBlocked ? priLisaC : 0);
          const priCashIsaC = (primaryTaxThisYr.regularCashIsaContributionsAnnual ?? 0) * primaryTransitionWorkFrac;
          const priLisaActualC = priLisaOpeningBlocked ? 0 : priLisaC;
          const priLisaB = (age >= 18 && age < 50 && !priLisaOpeningBlocked) ? Math.min(priLisaActualC, lisaLimit) * 0.25 : 0;
          const priGiaC = (primaryTaxThisYr.regularGiaContributionsAnnual ?? 0) * primaryTransitionWorkFrac;
          const priCashSavC = (primaryTaxThisYr.regularCashSavingsContributionsAnnual ?? 0) * primaryTransitionWorkFrac;
          if (priPenC > 0) addProRata('pension', priPenC * (1 + randomReturn * 0.5), false);
          if (priSsIsaC > 0) addProRata('isa', priSsIsaC * (1 + randomReturn * 0.5), false, 'ss_isa');
          if (priLisaActualC + priLisaB > 0) addProRata('isa', (priLisaActualC + priLisaB) * (1 + randomReturn * 0.5), false, 'lisa');
          if (priCashIsaC > 0) addProRata('isa', priCashIsaC * (1 + cashIsaReturnRate * 0.5), false, 'cash_isa');
          if (priGiaC > 0) addProRata('cashGia', priGiaC * (1 + randomReturn * 0.5), false, 'gia');
          if (priCashSavC > 0) addProRata('cashGia', priCashSavC * (1 + cashYield * 0.5), false, 'cash_savings');

          const priPenNetOut = computeRegularEmployeePensionNetOutgoings(priMcTaxProfile, taxEvalPrimaryPots, priMcTaxEvalAge) * primaryTransitionWorkFrac;
          const trueAnnTakeHome = Math.max(
            0,
            (primaryTaxThisYr.effectiveGrossIncomeAfterSacrifice ?? (taxEvalProfile.grossAnnualSalary || 0)) -
              (primaryTaxThisYr.totalIncomeTax || 0) -
              (primaryTaxThisYr.totalNationalInsurance || 0)
          );
          const h1Disp = Math.max(0, trueAnnTakeHome * primaryTransitionWorkFrac - (priSsIsaC + priCashIsaC + priLisaActualC + priGiaC + priCashSavC + priPenNetOut));
          transLivingFundedMc = Math.min(fullRequiredNetIncomeTarget * primaryTransitionWorkFrac, h1Disp);
          const h1CashSurp = Math.max(0, h1Disp - transLivingFundedMc);
          if (h1CashSurp > 0) {
            addProRata('cashGia', h1CashSurp * (1 + cashYield * 0.5), false, 'cash_savings');
          }
        }
        const requiredNetIncomeTarget = Math.max(0, fullRequiredNetIncomeTarget - transLivingFundedMc);
        const drawdownNetTarget = Math.max(requiredNetIncomeTarget, fullDrawdownNetTarget - transLivingFundedMc);

        const applyReinvest = (opt: string, amt: number, isPartner: boolean) => {
          if (amt <= 0 || opt === 'none') return;
          if (opt === 'gia') {
            addProRata('cashGia', amt * (1 + randomReturn * 0.5), isPartner, 'gia');
          } else if (opt === 'cash' || opt === 'cash_savings' || opt === 'premium_bonds') {
            addProRata('cashGia', amt * (1 + cashYield * 0.5), isPartner, 'cash_savings');
          } else if (opt === 'isa' || opt === 'stocks_and_shares_isa' || opt === 'cash_isa') {
            const isCashIsaDest = opt === 'cash_isa';
            const used = isPartner ? partnerIsaSubscribedThisYear : primaryIsaSubscribedThisYear;
            const rem = Math.max(0, isaLimit - used);
            const toIsa = Math.min(amt, rem);
            const overflow = Math.max(0, amt - toIsa);
            if (isPartner) partnerIsaSubscribedThisYear += toIsa;
            else primaryIsaSubscribedThisYear += toIsa;
            if (toIsa > 0) {
              const isaHalfGrowth = isCashIsaDest ? cashIsaReturnRate * 0.5 : randomReturn * 0.5;
              addProRata('isa', toIsa * (1 + isaHalfGrowth), isPartner, isCashIsaDest ? 'cash_isa' : 'ss_isa');
            }
            if (overflow > 0) {
              const ovHalfGrowth = isCashIsaDest ? cashYield * 0.5 : randomReturn * 0.5;
              addProRata('cashGia', overflow * (1 + ovHalfGrowth), isPartner, isCashIsaDest ? 'cash_savings' : 'gia');
            }
          } else {
            addProRata('cashGia', amt * (1 + cashYield * 0.5), isPartner, 'cash_savings');
          }
        };

        // Reinvest surplus guaranteed income if it exceeds the net required income
        if (netGuaranteedIncomeSecured > requiredNetIncomeTarget) {
          const surplus = netGuaranteedIncomeSecured - requiredNetIncomeTarget;
          const reinvestOpt = profile.annuityExcessReinvestOption || profile.reinvestDestinationPot || profile.maximizedSpendConfig?.reinvestDestinationPot || 'stocks_and_shares_isa';

          if (profile.isCouplePlanning && !partnerDead) {
            const partnerReinvestOpt = profile.partnerAnnuityExcessReinvestOption || reinvestOpt;
            const halfExcess = surplus * 0.5;
            applyReinvest(reinvestOpt, halfExcess, false);
            applyReinvest(partnerReinvestOpt, halfExcess, true);
          } else {
            applyReinvest(reinvestOpt, surplus, false);
          }
        }

        remainingNeeded = Math.max(0, drawdownNetTarget - netGuaranteedIncomeSecured - spentOrDebtCreditThisYr);

        const executeDeduct = (
          potType: 'pension' | 'isa' | 'cashGia',
          amount: number,
          owner: 'primary' | 'partner',
          allowPenalisedLisa: boolean = false,
          allowDipProtectedBuffer: boolean = false
        ): number => {
          return deductOwnerPot(potType, amount, owner === 'partner', allowPenalisedLisa, allowDipProtectedBuffer);
        };

        let primaryTaxableDrawnThisYear = 0;
        let partnerTaxableDrawnThisYear = 0;

        // Draws from Pre-75 Beneficiary FAD first (0% tax, £0 LSA), then crystallised (0% PCLS), then uncrystallised (25% PCLS up to remaining LSA)
        const approximateNetFromGrossForOwner = (grossDraw: number, owner: 'primary' | 'partner'): number => {
          if (grossDraw <= 0) return 0;
          const isPrimary = owner === 'primary';
          const fromTaxFreeInh = isPrimary ? Math.min(primaryTaxFreeInheritedPensionPot, grossDraw) : 0;
          const remAfterInh = Math.max(0, grossDraw - fromTaxFreeInh);
          const crystPot = isPrimary ? primaryCrystallisedPot : partnerCrystallisedPot;
          const uncrystPot = isPrimary ? (canAccessPension ? primaryUncrystallisedPot : 0) : partnerUncrystallisedPot;
          const usePriUfplsFirst = isPrimary && Boolean(profile.preferUfplsFromUncrystallised) && canAccessPension;
          const fromUncryst = usePriUfplsFirst
            ? Math.min(uncrystPot, remAfterInh)
            : Math.min(uncrystPot, Math.max(0, remAfterInh - Math.min(crystPot, remAfterInh)));
          const remLsa = Math.max(0, (isPrimary ? maxLsa : partnerMaxLsa) - (isPrimary ? primaryCumulativeTaxFreeDrawn : partnerCumulativeTaxFreeDrawn));
          const lsaTaxFree = Math.min(fromUncryst * 0.25, remLsa);
          const taxFree = fromTaxFreeInh + lsaTaxFree;
          const taxableDrawdown = Math.max(0, grossDraw - taxFree);
          const guaranteedTaxable = isPrimary ? (primaryTaxableGuaranteed + h1TaxablePayMc) : partnerTaxableGuaranteed;
          const previousDraws = isPrimary ? primaryTaxableDrawnThisYear : partnerTaxableDrawnThisYear;
          const totalTaxable = guaranteedTaxable + previousDraws + taxableDrawdown;
          const isScot = isPrimary ? isScottishTax : isPartnerScottishTax;
          
          const totalTax = computeIncomeTax(totalTaxable, inflMult, isScot);
          const baseTax = computeIncomeTax(guaranteedTaxable + previousDraws, inflMult, isScot);
          const marginalTax = Math.max(0, totalTax - baseTax);
          
          return grossDraw - marginalTax;
        };

        const getGrossPensionNeededForNetForOwner = (netNeeded: number, potAvailable: number, owner: 'primary' | 'partner'): number => {
          if (netNeeded <= 0 || potAvailable <= 0) return 0;
          let low = 0;
          let high = Math.min(potAvailable, netNeeded * 5.0);
          let bestGross = high;
          for (let i = 0; i < 25; i++) {
            const mid = (low + high) / 2;
            const net = approximateNetFromGrossForOwner(mid, owner);
            if (net >= netNeeded) { high = mid; bestGross = mid; } else { low = mid; }
          }
          return Math.min(potAvailable, Math.ceil(bestGross));
        };

        // Shared pension deduction helper tracking Pre-75 Beneficiary FAD, crystallised/uncrystallised split, LSA, and cumulative taxable draws
        const executePensionDeductForOwner = (grossDrawNeeded: number, owner: 'primary' | 'partner'): { netDraw: number; actualDraw: number } => {
          const isPrimary = owner === 'primary';
          const currentPPot = isPrimary ? getAccessiblePrimaryPensionPot() : partnerPensionPot;
          const draw = Math.min(currentPPot, grossDrawNeeded);
          if (draw <= 0) return { netDraw: 0, actualDraw: 0 };

          const fromTaxFreeInh = isPrimary ? Math.min(primaryTaxFreeInheritedPensionPot, draw) : 0;
          const remAfterInh = Math.max(0, draw - fromTaxFreeInh);
          const crystPotBefore = isPrimary ? primaryCrystallisedPot : partnerCrystallisedPot;
          const uncrystPotBefore = isPrimary ? (canAccessPension ? primaryUncrystallisedPot : 0) : partnerUncrystallisedPot;
          const usePriUfplsFirst = isPrimary && Boolean(profile.preferUfplsFromUncrystallised) && canAccessPension;
          const fromUncryst = usePriUfplsFirst
            ? Math.min(uncrystPotBefore, remAfterInh)
            : Math.min(uncrystPotBefore, Math.max(0, remAfterInh - Math.min(crystPotBefore, remAfterInh)));

          const netDraw = approximateNetFromGrossForOwner(draw, owner);
          executeDeduct('pension', draw, owner);

          const lsaHeadroomBefore = isPrimary
            ? Math.max(0, maxLsa - primaryCumulativeTaxFreeDrawn)
            : Math.max(0, partnerMaxLsa - partnerCumulativeTaxFreeDrawn);
          const lsaTaxFreeThisDraw = Math.min(fromUncryst * 0.25, lsaHeadroomBefore);

          if (lsaTaxFreeThisDraw > 0) {
            if (isPrimary) primaryCumulativeTaxFreeDrawn += lsaTaxFreeThisDraw;
            else partnerCumulativeTaxFreeDrawn += lsaTaxFreeThisDraw;
          }
          const taxableThisDraw = Math.max(0, draw - fromTaxFreeInh - lsaTaxFreeThisDraw);
          if (isPrimary) primaryTaxableDrawnThisYear += taxableThisDraw;
          else partnerTaxableDrawnThisYear += taxableThisDraw;

          return { netDraw, actualDraw: draw };
        };

        const isCashBufferActiveYr = useCashBuf && marketScenario === 'early_crash' && age >= crashStartAge && age < (crashStartAge + cashBufYears);

        const getSpendableCashGiaForOwner = (owner: 'primary' | 'partner'): number => {
          const { priFloor, partFloor } = getHouseholdCashBufferFloors();
          return owner === 'primary'
            ? Math.max(0, primaryCashSavingsPot - priFloor) + primaryGiaPot
            : Math.max(0, partnerCashSavingsPot - partFloor) + partnerGiaPot;
        };

        const executeStrategyForOwner = (strategy: string, owner: 'primary' | 'partner', targetNetNeeded: number): number => {
          if (targetNetNeeded <= 0) return 0;

          const isPrimary = owner === 'primary';
          const pPot = isPrimary ? getAccessiblePrimaryPensionPot() : partnerPensionPot;
          const iPot = getAccessibleIsaNet(owner);
          const cPot = getSpendableCashGiaForOwner(owner);
          const hasAccess = isPrimary ? (canAccessPension || pPot > 0) : (profile.isCouplePlanning && partnerCanAccessPension && !partnerDead);
          
          let remaining = targetNetNeeded;
          let netAchieved = 0;

          // Map 'annuity' | 'hybrid_annuity' to pension-led flexi drawdown on any residual pot (CRIT-11)
          const normalizedStrategy = (strategy === 'annuity' || strategy === 'hybrid_annuity') ? 'pension_first' : strategy;
          const isBracketStrat = ['tax_optimizer', 'tax_free_bracket', 'basic_rate_bracket', 'higher_rate_bracket'].includes(normalizedStrategy);
          const activeStrategy = isCashBufferActiveYr ? (isBracketStrat ? 'tax_free_then_cash' : 'cash_first') : normalizedStrategy;
          const doReinvest = isCashBufferActiveYr ? false : isReinvestExcess;

          const executePensionDeduct = (grossDrawNeeded: number) => {
            const { netDraw } = executePensionDeductForOwner(grossDrawNeeded, owner);
            remaining = Math.max(0, remaining - netDraw);
            netAchieved += netDraw;
          };

          if (doReinvest) {
            if (hasAccess && pPot > 0) {
              const grossDrawNeeded = getGrossPensionNeededForNetForOwner(remaining, pPot, owner);
              executePensionDeduct(grossDrawNeeded);
            }
            const curI = isPrimary ? primaryIsaPot : partnerIsaPot;
            if (curI > 0 && remaining > 0) {
              const netDrawn = executeDeduct('isa', remaining, owner);
              remaining = Math.max(0, remaining - netDrawn);
              netAchieved += netDrawn;
            }
            const curC = getSpendableCashGiaForOwner(owner);
            if (curC > 0 && remaining > 0) {
              const draw = Math.min(curC, remaining);
              executeDeduct('cashGia', draw, owner);
              remaining -= draw;
              netAchieved += draw;
            }
          } else if (activeStrategy === 'isa_first' || activeStrategy === 'cash_first' || activeStrategy === 'pension_first') {
            const order = activeStrategy === 'cash_first'
                ? ['cashGia', 'isa', 'pension']
                : activeStrategy === 'pension_first'
                ? ['pension', 'isa', 'cashGia']
                : ['isa', 'cashGia', 'pension'];

            for (const potType of order) {
              if (remaining <= 0) break;
              if (potType === 'isa') {
                const curI = isPrimary ? primaryIsaPot : partnerIsaPot;
                if (curI > 0) {
                  const netDrawn = executeDeduct('isa', remaining, owner);
                  remaining = Math.max(0, remaining - netDrawn);
                  netAchieved += netDrawn;
                }
              } else if (potType === 'cashGia') {
                const curC = getSpendableCashGiaForOwner(owner);
                if (curC > 0) {
                  const draw = Math.min(curC, remaining);
                  executeDeduct('cashGia', draw, owner);
                  remaining -= draw;
                  netAchieved += draw;
                }
              } else if (potType === 'pension' && hasAccess) {
                const curP = isPrimary ? getAccessiblePrimaryPensionPot() : partnerPensionPot;
                if (curP > 0) {
                  const grossDrawNeeded = getGrossPensionNeededForNetForOwner(remaining, curP, owner);
                  executePensionDeduct(grossDrawNeeded);
                }
              }
            }
          } else if (activeStrategy === 'tax_optimizer' || activeStrategy === 'tax_free_bracket' || activeStrategy === 'basic_rate_bracket' || activeStrategy === 'higher_rate_bracket' || activeStrategy === 'tax_free_then_cash') {
            const isScot = isPrimary ? profile.taxRegion === 'scotland' : (profile.partnerTaxRegion || profile.taxRegion) === 'scotland';
            const baseCalYrMcBrk = new Date().getFullYear();
            const bandInflMult = getTaxBandInflationMultiplier(profile, baseCalYrMcBrk + (age - safeCurrentAge), inflationFactor, baseCalYrMcBrk);

            const cb = profile.customTaxBands;
            const cEnabled = cb?.enabled;
            const paBase = cEnabled ? (cb.personalAllowance ?? 12570) : 12570;
            const singlePersonalAllowance = paBase * bandInflMult;

            const rukBasicThresh = cEnabled && cb.basicRateThreshold != null ? cb.basicRateThreshold : RUK_BASIC_THRESHOLD;
            const rukAddThresh = cEnabled && cb.higherRateThreshold != null ? cb.higherRateThreshold : RUK_ADDITIONAL_THRESHOLD;
            const scotIntThresh = cEnabled && cb.scotIntermediateThreshold != null ? cb.scotIntermediateThreshold : SCOT_INTERMEDIATE_THRESHOLD;
            const scotHigherThresh = cEnabled && cb.scotHigherThreshold != null ? cb.scotHigherThreshold : SCOT_HIGHER_THRESHOLD;

            const getGrossForTaxableTarget = (
              taxableTarget: number,
              cryst: number,
              uncryst: number,
              remainingLsa: number,
              preferUfplsFirst: boolean
            ): number => {
              if (taxableTarget <= 0) return 0;
              const uncrystWithPcls = Math.min(Math.max(0, uncryst), Math.max(0, remainingLsa) * 4);
              const maxTaxableWithPcls = uncrystWithPcls * 0.75;
              if (preferUfplsFirst) {
                if (taxableTarget <= maxTaxableWithPcls) {
                  return taxableTarget / 0.75;
                }
                return uncrystWithPcls + (taxableTarget - maxTaxableWithPcls);
              }
              if (taxableTarget <= cryst) return taxableTarget;
              const remTaxable = taxableTarget - cryst;
              if (remTaxable <= maxTaxableWithPcls) {
                return cryst + (remTaxable / 0.75);
              }
              return cryst + uncrystWithPcls + (remTaxable - maxTaxableWithPcls);
            };

            const incomeAlready = (isPrimary ? (primaryTaxableGuaranteed + h1TaxablePayMc) : partnerTaxableGuaranteed) + (isPrimary ? primaryTaxableDrawnThisYear : partnerTaxableDrawnThisYear);
            const remLsa = Math.max(0, (isPrimary ? maxLsa : partnerMaxLsa) - (isPrimary ? primaryCumulativeTaxFreeDrawn : partnerCumulativeTaxFreeDrawn));
            const crystPot = isPrimary ? primaryCrystallisedPot : partnerCrystallisedPot;
            const uncrystPot = isPrimary ? (canAccessPension ? primaryUncrystallisedPot : 0) : partnerUncrystallisedPot;
            const preferUfplsFirst = Boolean(isPrimary && profile.preferUfplsFromUncrystallised && canAccessPension);

            if (activeStrategy === 'tax_optimizer') {
              // Pre-75 Partner Death Beneficiary FAD: 0% tax, £0 LSA, accessible pre-NMPA — draw first before taxable pension
              if (isPrimary && primaryTaxFreeInheritedPensionPot > 0 && remaining > 0) {
                const inhDraw = Math.min(primaryTaxFreeInheritedPensionPot, remaining);
                executePensionDeduct(inhDraw);
              }
              // Unified 5-step decumulation order matching projectionEngine.ts / taxOptimizerSolver.ts (P0-1 & CRIT-09):
              // Step 1: 0% Personal Allowance pension room, capped strictly at `remaining`
              const paRoom = Math.max(0, singlePersonalAllowance - incomeAlready);
              const curP1 = isPrimary ? getAccessiblePrimaryPensionPot() : partnerPensionPot;
              if (hasAccess && curP1 > 0 && paRoom > 0 && remaining > 0) {
                const maxGrossPA = getGrossForTaxableTarget(paRoom, crystPot, uncrystPot, remLsa, preferUfplsFirst);
                const grossNeededForRem = getGrossPensionNeededForNetForOwner(remaining, curP1, owner);
                const targetGrossPA = Math.min(curP1, maxGrossPA, grossNeededForRem);
                if (targetGrossPA > 0) executePensionDeduct(targetGrossPA);
              }
              // Step 2: 20% Basic Rate pension room (rUK or Scottish intermediate ceiling), capped strictly at `remaining`
              const curPBr = isPrimary ? getAccessiblePrimaryPensionPot() : partnerPensionPot;
              if (hasAccess && curPBr > 0 && remaining > 0) {
                const basicRateLimit = singlePersonalAllowance + ((isScot ? scotIntThresh : rukBasicThresh) * bandInflMult);
                const incomeAlready2 = (isPrimary ? (primaryTaxableGuaranteed + h1TaxablePayMc) : partnerTaxableGuaranteed) + (isPrimary ? primaryTaxableDrawnThisYear : partnerTaxableDrawnThisYear);
                const brRoom = Math.max(0, basicRateLimit - incomeAlready2);
                if (brRoom > 0) {
                  const crystPot2 = isPrimary ? primaryCrystallisedPot : partnerCrystallisedPot;
                  const uncrystPot2 = isPrimary ? (canAccessPension ? primaryUncrystallisedPot : 0) : partnerUncrystallisedPot;
                  const remLsa2 = Math.max(0, (isPrimary ? maxLsa : partnerMaxLsa) - (isPrimary ? primaryCumulativeTaxFreeDrawn : partnerCumulativeTaxFreeDrawn));
                  const maxGrossBR = getGrossForTaxableTarget(brRoom, crystPot2, uncrystPot2, remLsa2, preferUfplsFirst);
                  const grossNeededForRem = getGrossPensionNeededForNetForOwner(remaining, curPBr, owner);
                  const targetGrossBR = Math.min(curPBr, maxGrossBR, grossNeededForRem);
                  if (targetGrossBR > 0) executePensionDeduct(targetGrossBR);
                }
              }
              // Step 3: Spendable Cash/GIA above protected cash reserve floor, capped at `remaining`
              const currentCPot = getSpendableCashGiaForOwner(owner);
              if (currentCPot > 0 && remaining > 0) {
                const draw = Math.min(currentCPot, remaining);
                executeDeduct('cashGia', draw, owner);
                remaining -= draw;
                netAchieved += draw;
              }
              // Step 4: Tax-free ISA (S&S ISA -> Cash ISA -> LISA >=60 -> LISA <60 with 25% penalty), capped at `remaining`
              const currentIPot = isPrimary ? primaryIsaPot : partnerIsaPot;
              if (currentIPot > 0 && remaining > 0) {
                const netDrawn = executeDeduct('isa', remaining, owner);
                remaining = Math.max(0, remaining - netDrawn);
                netAchieved += netDrawn;
              }
              // Step 5: Remaining shortfall from Pension into Higher Rate, capped strictly at `remaining`
              const curP2 = isPrimary ? getAccessiblePrimaryPensionPot() : partnerPensionPot;
              if (hasAccess && curP2 > 0 && remaining > 0) {
                const grossDrawNeeded = getGrossPensionNeededForNetForOwner(remaining, curP2, owner);
                executePensionDeduct(grossDrawNeeded);
              }
            } else {
              // Pre-75 Partner Death Beneficiary FAD: 0% tax, £0 LSA, accessible pre-NMPA — draw first before taxable pension
              if (isPrimary && primaryTaxFreeInheritedPensionPot > 0 && remaining > 0) {
                const inhDraw = Math.min(primaryTaxFreeInheritedPensionPot, remaining);
                executePensionDeduct(inhDraw);
              }
              // Bracket-filling strategies (`tax_free_bracket`, `basic_rate_bracket`, `higher_rate_bracket`, `tax_free_then_cash`)
              let thresholdGross = singlePersonalAllowance;
              if (activeStrategy === 'basic_rate_bracket') {
                thresholdGross = singlePersonalAllowance + ((isScot ? scotIntThresh : rukBasicThresh) * bandInflMult);
              } else if (activeStrategy === 'higher_rate_bracket') {
                thresholdGross = (isScot ? (singlePersonalAllowance + (scotHigherThresh * bandInflMult)) : (rukAddThresh * bandInflMult));
              }

              const curPBracket = isPrimary ? getAccessiblePrimaryPensionPot() : partnerPensionPot;
              const room = Math.max(0, thresholdGross - incomeAlready);
              const maxGrossForBracket = hasAccess ? getGrossForTaxableTarget(room, crystPot, uncrystPot, remLsa, preferUfplsFirst) : 0;
              let targetGross = Math.min(hasAccess ? curPBracket : 0, maxGrossForBracket);
              if (profile.capBracketFillToSpending && targetGross > 0) {
                const maxNet = approximateNetFromGrossForOwner(targetGross, owner);
                if (maxNet > remaining) targetGross = getGrossPensionNeededForNetForOwner(remaining, curPBracket, owner);
              }

              if (targetGross > 0) {
                executePensionDeduct(targetGross);
              }
              if (activeStrategy === 'tax_free_then_cash') {
                const currentCPot = getSpendableCashGiaForOwner(owner);
                if (currentCPot > 0 && remaining > 0) {
                  const draw = Math.min(currentCPot, remaining);
                  executeDeduct('cashGia', draw, owner);
                  remaining -= draw;
                  netAchieved += draw;
                }
                const currentIPot = isPrimary ? primaryIsaPot : partnerIsaPot;
                if (currentIPot > 0 && remaining > 0) {
                  const netDrawn = executeDeduct('isa', remaining, owner);
                  remaining = Math.max(0, remaining - netDrawn);
                  netAchieved += netDrawn;
                }
              } else {
                const currentIPot = isPrimary ? primaryIsaPot : partnerIsaPot;
                if (currentIPot > 0 && remaining > 0) {
                  const netDrawn = executeDeduct('isa', remaining, owner);
                  remaining = Math.max(0, remaining - netDrawn);
                  netAchieved += netDrawn;
                }
                const currentCPot = getSpendableCashGiaForOwner(owner);
                if (currentCPot > 0 && remaining > 0) {
                  const draw = Math.min(currentCPot, remaining);
                  executeDeduct('cashGia', draw, owner);
                  remaining -= draw;
                  netAchieved += draw;
                }
              }
              // If spending need still remains after bracket, ISA, and Cash are drawn, draw remaining shortfall from pension
              if (hasAccess && remaining > 0) {
                const currentPPot = isPrimary ? getAccessiblePrimaryPensionPot() : partnerPensionPot;
                if (currentPPot > 0) {
                  const grossDrawNeeded = getGrossPensionNeededForNetForOwner(remaining, currentPPot, owner);
                  executePensionDeduct(grossDrawNeeded);
                }
              }
            }
          } else if (activeStrategy === 'pro_rata') {
            const totalAccessible = cPot + iPot + (hasAccess ? pPot : 0);
            if (totalAccessible > 0 && remaining > 0) {
              if (hasAccess && pPot > 0) {
                const portion = pPot / totalAccessible;
                const netToDraw = remaining * portion;
                const grossDrawNeeded = getGrossPensionNeededForNetForOwner(netToDraw, pPot, owner);
                executePensionDeduct(grossDrawNeeded);
              }
              const curINet = getAccessibleIsaNet(owner);
              const curC = getSpendableCashGiaForOwner(owner);
              const nonPensionAccessible = curINet + curC;
              if (nonPensionAccessible > 0 && remaining > 0) {
                if (curINet > 0) {
                  const portion = curINet / nonPensionAccessible;
                  const netDrawn = executeDeduct('isa', Math.min(curINet, remaining * portion), owner);
                  remaining = Math.max(0, remaining - netDrawn);
                  netAchieved += netDrawn;
                }
                if (curC > 0 && remaining > 0) {
                  const draw = Math.min(curC, remaining);
                  executeDeduct('cashGia', draw, owner);
                  remaining -= draw;
                  netAchieved += draw;
                }
              }
            }
          }
          return netAchieved;
        };

        const primaryStrategy = getDrawdownStrategyForAge(profile, age, false);
        const partnerStrategy = profile.isCouplePlanning ? getDrawdownStrategyForAge(profile, partnerAge, true) : primaryStrategy;

        let priAchieved = 0;
        let partAchieved = 0;

        if (
          profile.isCouplePlanning &&
          !partnerDead &&
          primaryStrategy === 'tax_optimizer' &&
          partnerStrategy === 'tax_optimizer' &&
          !isCashBufferActiveYr &&
          !isReinvestExcess &&
          remainingNeeded > 0
        ) {
          // ENG-10: Joint 5-step household tax-band equalization matching taxOptimizerSolver.ts
          const baseCalYrJoint = new Date().getFullYear();
          const bandInflMultJoint = getTaxBandInflationMultiplier(profile, baseCalYrJoint + (age - safeCurrentAge), inflationFactor, baseCalYrJoint);
          const cbJoint = profile.customTaxBands;
          const cEnabledJoint = cbJoint?.enabled;
          const paBaseJoint = cEnabledJoint ? (cbJoint.personalAllowance ?? 12570) : 12570;
          const singlePAJoint = paBaseJoint * bandInflMultJoint;
          const rukBasicJoint = cEnabledJoint && cbJoint.basicRateThreshold != null ? cbJoint.basicRateThreshold : RUK_BASIC_THRESHOLD;
          const scotIntJoint = cEnabledJoint && cbJoint.scotIntermediateThreshold != null ? cbJoint.scotIntermediateThreshold : SCOT_INTERMEDIATE_THRESHOLD;
          const priBasicLimit = singlePAJoint + ((isScottishTax ? scotIntJoint : rukBasicJoint) * bandInflMultJoint);
          const partBasicLimit = singlePAJoint + ((isPartnerScottishTax ? scotIntJoint : rukBasicJoint) * bandInflMultJoint);

          const getGrossForTaxableTargetJoint = (
            taxableTarget: number,
            cryst: number,
            uncryst: number,
            remainingLsa: number,
            preferUfplsFirst: boolean
          ): number => {
            if (taxableTarget <= 0) return 0;
            const uncrystWithPcls = Math.min(Math.max(0, uncryst), Math.max(0, remainingLsa) * 4);
            const maxTaxableWithPcls = uncrystWithPcls * 0.75;
            if (preferUfplsFirst) {
              if (taxableTarget <= maxTaxableWithPcls) return taxableTarget / 0.75;
              return uncrystWithPcls + (taxableTarget - maxTaxableWithPcls);
            }
            if (taxableTarget <= cryst) return taxableTarget;
            const remTaxable = taxableTarget - cryst;
            if (remTaxable <= maxTaxableWithPcls) return cryst + (remTaxable / 0.75);
            return cryst + uncrystWithPcls + (remTaxable - maxTaxableWithPcls);
          };

          let jointRem = remainingNeeded;
          const priPreferUfpls = Boolean(profile.preferUfplsFromUncrystallised && canAccessPension);

          const drawJointPensionBand = (priMaxGross: number, partMaxGross: number) => {
            if (jointRem <= 0) return;
            const priMaxNet = priMaxGross > 0 ? approximateNetFromGrossForOwner(priMaxGross, 'primary') : 0;
            const partMaxNet = partMaxGross > 0 ? approximateNetFromGrossForOwner(partMaxGross, 'partner') : 0;
            const totalBandNet = priMaxNet + partMaxNet;
            if (totalBandNet <= 0) return;

            if (totalBandNet <= jointRem) {
              if (priMaxGross > 0) {
                const { netDraw } = executePensionDeductForOwner(priMaxGross, 'primary');
                jointRem = Math.max(0, jointRem - netDraw);
                priAchieved += netDraw;
              }
              if (partMaxGross > 0 && jointRem > 0) {
                const { netDraw } = executePensionDeductForOwner(partMaxGross, 'partner');
                jointRem = Math.max(0, jointRem - netDraw);
                partAchieved += netDraw;
              }
            } else {
              let priDrawnGross = 0;
              const priTargetNet = Math.min(priMaxNet, jointRem * (priMaxNet / totalBandNet));
              if (priTargetNet > 0 && primaryPensionPot > 0) {
                const g = Math.min(priMaxGross, getGrossPensionNeededForNetForOwner(priTargetNet, primaryPensionPot, 'primary'));
                const { netDraw, actualDraw } = executePensionDeductForOwner(g, 'primary');
                priDrawnGross = actualDraw;
                jointRem = Math.max(0, jointRem - netDraw);
                priAchieved += netDraw;
              }
              if (partMaxGross > 0 && jointRem > 0 && partnerPensionPot > 0) {
                const partTargetNet = Math.min(partMaxNet, jointRem);
                const g = Math.min(partMaxGross, getGrossPensionNeededForNetForOwner(partTargetNet, partnerPensionPot, 'partner'));
                const { netDraw } = executePensionDeductForOwner(g, 'partner');
                jointRem = Math.max(0, jointRem - netDraw);
                partAchieved += netDraw;
              }
              const priLeftGross = Math.max(0, priMaxGross - priDrawnGross);
              if (jointRem > 0.5 && priLeftGross > 0 && primaryPensionPot > 0) {
                const g = Math.min(priLeftGross, getGrossPensionNeededForNetForOwner(jointRem, primaryPensionPot, 'primary'));
                const { netDraw } = executePensionDeductForOwner(g, 'primary');
                jointRem = Math.max(0, jointRem - netDraw);
                priAchieved += netDraw;
              }
            }
          };

          // Step 1: Both spouses' 0% Personal Allowance pension rooms (equalized, capped at remainingNeeded)
          const priPaRoom = Math.max(0, singlePAJoint - (primaryTaxableGuaranteed + h1TaxablePayMc + primaryTaxableDrawnThisYear));
          const partPaRoom = Math.max(0, singlePAJoint - (partnerTaxableGuaranteed + partnerTaxableDrawnThisYear));
          const priRemLsa1 = Math.max(0, maxLsa - primaryCumulativeTaxFreeDrawn);
          const partRemLsa1 = Math.max(0, partnerMaxLsa - partnerCumulativeTaxFreeDrawn);
          const priMaxGrossPA = canAccessPension && primaryPensionPot > 0 && priPaRoom > 0
            ? Math.min(primaryPensionPot, getGrossForTaxableTargetJoint(priPaRoom, primaryCrystallisedPot, primaryUncrystallisedPot, priRemLsa1, priPreferUfpls))
            : 0;
          const partMaxGrossPA = partnerCanAccessPension && partnerPensionPot > 0 && partPaRoom > 0
            ? Math.min(partnerPensionPot, getGrossForTaxableTargetJoint(partPaRoom, partnerCrystallisedPot, partnerUncrystallisedPot, partRemLsa1, false))
            : 0;
          drawJointPensionBand(priMaxGrossPA, partMaxGrossPA);

          // Step 2: Both spouses' 20% Basic Rate pension ceilings (equalized before either hits 40% Higher Rate)
          if (jointRem > 0) {
            const priBrRoom = Math.max(0, priBasicLimit - (primaryTaxableGuaranteed + h1TaxablePayMc + primaryTaxableDrawnThisYear));
            const partBrRoom = Math.max(0, partBasicLimit - (partnerTaxableGuaranteed + partnerTaxableDrawnThisYear));
            const priRemLsa2 = Math.max(0, maxLsa - primaryCumulativeTaxFreeDrawn);
            const partRemLsa2 = Math.max(0, partnerMaxLsa - partnerCumulativeTaxFreeDrawn);
            const priMaxGrossBR = canAccessPension && primaryPensionPot > 0 && priBrRoom > 0
              ? Math.min(primaryPensionPot, getGrossForTaxableTargetJoint(priBrRoom, primaryCrystallisedPot, primaryUncrystallisedPot, priRemLsa2, priPreferUfpls))
              : 0;
            const partMaxGrossBR = partnerCanAccessPension && partnerPensionPot > 0 && partBrRoom > 0
              ? Math.min(partnerPensionPot, getGrossForTaxableTargetJoint(partBrRoom, partnerCrystallisedPot, partnerUncrystallisedPot, partRemLsa2, false))
              : 0;
            drawJointPensionBand(priMaxGrossBR, partMaxGrossBR);
          }

          // Step 3: Both spouses' spendable Cash/GIA (above protected reserve), capped at remainingNeeded
          if (jointRem > 0) {
            const priCash = getSpendableCashGiaForOwner('primary');
            const partCash = getSpendableCashGiaForOwner('partner');
            const totalCash = priCash + partCash;
            if (totalCash > 0) {
              if (priCash > 0 && jointRem > 0) {
                const draw = Math.min(priCash, jointRem * (priCash / totalCash));
                executeDeduct('cashGia', draw, 'primary');
                jointRem = Math.max(0, jointRem - draw);
                priAchieved += draw;
              }
              if (partCash > 0 && jointRem > 0) {
                const draw = Math.min(partCash, jointRem);
                executeDeduct('cashGia', draw, 'partner');
                jointRem = Math.max(0, jointRem - draw);
                partAchieved += draw;
              }
              const priCashRem = getSpendableCashGiaForOwner('primary');
              if (priCashRem > 0 && jointRem > 0) {
                const draw = Math.min(priCashRem, jointRem);
                executeDeduct('cashGia', draw, 'primary');
                jointRem = Math.max(0, jointRem - draw);
                priAchieved += draw;
              }
            }
          }

          // Step 4: Both spouses' penalty-free ISAs (S&S ISA + Cash ISA + LISA age >= 60), capped at remainingNeeded
          if (jointRem > 0) {
            const priIsaPf = getAccessibleIsaNet('primary', false);
            const partIsaPf = getAccessibleIsaNet('partner', false);
            const totalIsaPf = priIsaPf + partIsaPf;
            if (totalIsaPf > 0) {
              if (priIsaPf > 0 && jointRem > 0) {
                const netDrawn = executeDeduct('isa', Math.min(priIsaPf, jointRem * (priIsaPf / totalIsaPf)), 'primary', false);
                jointRem = Math.max(0, jointRem - netDrawn);
                priAchieved += netDrawn;
              }
              if (partIsaPf > 0 && jointRem > 0) {
                const netDrawn = executeDeduct('isa', Math.min(partIsaPf, jointRem), 'partner', false);
                jointRem = Math.max(0, jointRem - netDrawn);
                partAchieved += netDrawn;
              }
              const priIsaPfRem = getAccessibleIsaNet('primary', false);
              if (priIsaPfRem > 0 && jointRem > 0) {
                const netDrawn = executeDeduct('isa', Math.min(priIsaPfRem, jointRem), 'primary', false);
                jointRem = Math.max(0, jointRem - netDrawn);
                priAchieved += netDrawn;
              }
            }
          }

          // Step 5: Both spouses' Higher-Rate pension overflow (equalized 50/50 where possible)
          if (jointRem > 0) {
            const priHasP = canAccessPension && primaryPensionPot > 0;
            const partHasP = partnerCanAccessPension && partnerPensionPot > 0;
            if (priHasP && partHasP) {
              const halfTarget = jointRem * 0.5;
              const g1 = getGrossPensionNeededForNetForOwner(halfTarget, primaryPensionPot, 'primary');
              const { netDraw: n1 } = executePensionDeductForOwner(g1, 'primary');
              jointRem = Math.max(0, jointRem - n1);
              priAchieved += n1;
              if (jointRem > 0 && partnerPensionPot > 0) {
                const g2 = getGrossPensionNeededForNetForOwner(jointRem, partnerPensionPot, 'partner');
                const { netDraw: n2 } = executePensionDeductForOwner(g2, 'partner');
                jointRem = Math.max(0, jointRem - n2);
                partAchieved += n2;
              }
              if (jointRem > 0.5 && primaryPensionPot > 0) {
                const g3 = getGrossPensionNeededForNetForOwner(jointRem, primaryPensionPot, 'primary');
                const { netDraw: n3 } = executePensionDeductForOwner(g3, 'primary');
                jointRem = Math.max(0, jointRem - n3);
                priAchieved += n3;
              }
            } else if (priHasP) {
              const g = getGrossPensionNeededForNetForOwner(jointRem, primaryPensionPot, 'primary');
              const { netDraw } = executePensionDeductForOwner(g, 'primary');
              jointRem = Math.max(0, jointRem - netDraw);
              priAchieved += netDraw;
            } else if (partHasP) {
              const g = getGrossPensionNeededForNetForOwner(jointRem, partnerPensionPot, 'partner');
              const { netDraw } = executePensionDeductForOwner(g, 'partner');
              jointRem = Math.max(0, jointRem - netDraw);
              partAchieved += netDraw;
            }
          }
        } else {
          const priAvailTotal = getAccessibleIsaNet('primary') + getSpendableCashGiaForOwner('primary') + getAccessiblePrimaryPensionPot();
          let partAvailTotal = 0;
          if (profile.isCouplePlanning && !partnerDead) {
            partAvailTotal = getAccessibleIsaNet('partner') + getSpendableCashGiaForOwner('partner') + (partnerCanAccessPension ? partnerPensionPot : 0);
          }

          const totalAvail = priAvailTotal + partAvailTotal;
          let priRatio = 1;
          let partRatio = 0;
          if (totalAvail > 0) {
            priRatio = priAvailTotal / totalAvail;
            partRatio = partAvailTotal / totalAvail;
          }

          const primaryNetNeeded = remainingNeeded * priRatio;
          let partnerNetNeeded = remainingNeeded * partRatio;

          priAchieved = executeStrategyForOwner(primaryStrategy, 'primary', primaryNetNeeded);
          
          const primaryShortfall = primaryNetNeeded - priAchieved;
          if (profile.isCouplePlanning && !partnerDead) {
            partnerNetNeeded += Math.max(0, primaryShortfall);
            partAchieved = executeStrategyForOwner(partnerStrategy, 'partner', partnerNetNeeded);
            
            const partnerShortfall = partnerNetNeeded - partAchieved;
            if (partnerShortfall > 0) {
              priAchieved += executeStrategyForOwner(primaryStrategy, 'primary', partnerShortfall);
            }
          }
        }
        
        let totalNetAchieved = priAchieved + partAchieved;
        let householdShortfall = remainingNeeded - totalNetAchieved;

        // Household safety fallback: sweep penalty-free ISAs, spendable Cash/GIA, accessible pensions, protected Cash reserve, then last-resort penalised pre-60 LISA
        if (householdShortfall > 0) {
          if (primaryIsaPot > 0 && householdShortfall > 0) {
            const netDrawn = executeDeduct('isa', householdShortfall, 'primary', false);
            householdShortfall = Math.max(0, householdShortfall - netDrawn);
            priAchieved += netDrawn;
          }
          if (profile.isCouplePlanning && !partnerDead && partnerIsaPot > 0 && householdShortfall > 0) {
            const netDrawn = executeDeduct('isa', householdShortfall, 'partner', false);
            householdShortfall = Math.max(0, householdShortfall - netDrawn);
            partAchieved += netDrawn;
          }
          const priSpendCash = getSpendableCashGiaForOwner('primary');
          if (priSpendCash > 0 && householdShortfall > 0) {
            const draw = Math.min(priSpendCash, householdShortfall);
            executeDeduct('cashGia', draw, 'primary');
            householdShortfall -= draw;
            priAchieved += draw;
          }
          const partSpendCash = (profile.isCouplePlanning && !partnerDead) ? getSpendableCashGiaForOwner('partner') : 0;
          if (partSpendCash > 0 && householdShortfall > 0) {
            const draw = Math.min(partSpendCash, householdShortfall);
            executeDeduct('cashGia', draw, 'partner');
            householdShortfall -= draw;
            partAchieved += draw;
          }
          const priAvailPenFb = getAccessiblePrimaryPensionPot();
          if (priAvailPenFb > 0 && householdShortfall > 0) {
            const grossNeeded = getGrossPensionNeededForNetForOwner(householdShortfall, priAvailPenFb, 'primary');
            const { netDraw } = executePensionDeductForOwner(grossNeeded, 'primary');
            householdShortfall = Math.max(0, householdShortfall - netDraw);
            priAchieved += netDraw;
          }
          if (profile.isCouplePlanning && !partnerDead && partnerCanAccessPension && partnerPensionPot > 0 && householdShortfall > 0) {
            const grossNeeded = getGrossPensionNeededForNetForOwner(householdShortfall, partnerPensionPot, 'partner');
            const { netDraw } = executePensionDeductForOwner(grossNeeded, 'partner');
            householdShortfall = Math.max(0, householdShortfall - netDraw);
            partAchieved += netDraw;
          }
          // Last-resort dip into protected Cash Savings reserve only after penalty-free ISAs and accessible pensions are exhausted
          if (householdShortfall > 0 && primaryCashGiaPot > 0) {
            const draw = Math.min(primaryCashGiaPot, householdShortfall);
            const drawn = executeDeduct('cashGia', draw, 'primary', false, true);
            householdShortfall = Math.max(0, householdShortfall - drawn);
            priAchieved += drawn;
          }
          if (householdShortfall > 0 && profile.isCouplePlanning && !partnerDead && partnerCashGiaPot > 0) {
            const draw = Math.min(partnerCashGiaPot, householdShortfall);
            const drawn = executeDeduct('cashGia', draw, 'partner', false, true);
            householdShortfall = Math.max(0, householdShortfall - drawn);
            partAchieved += drawn;
          }
          // Final last-resort: penalised pre-60 LISA withdrawal (25% HMRC penalty) only if all penalty-free sources are exhausted
          if (householdShortfall > 0 && primaryLisaPot > 0 && age < LISA_PENALTY_FREE_AGE) {
            const netDrawn = executeDeduct('isa', householdShortfall, 'primary', true);
            householdShortfall = Math.max(0, householdShortfall - netDrawn);
            priAchieved += netDrawn;
          }
          if (householdShortfall > 0 && profile.isCouplePlanning && !partnerDead && partnerLisaPot > 0 && partnerAge < LISA_PENALTY_FREE_AGE) {
            const netDrawn = executeDeduct('isa', householdShortfall, 'partner', true);
            householdShortfall = Math.max(0, householdShortfall - netDrawn);
            partAchieved += netDrawn;
          }
        }

        totalNetAchieved = priAchieved + partAchieved;
        remainingNeeded = Math.max(0, drawdownNetTarget - netGuaranteedIncomeSecured - spentOrDebtCreditThisYr - totalNetAchieved);

        // Handle Reinvest Surplus (drawdown excess only — guaranteed surplus already reinvested above)
        if (!isCashBufferActiveYr) {
          const guaranteedAlreadyReinvested = Math.max(0, netGuaranteedIncomeSecured - requiredNetIncomeTarget);
          const actualNetSecured = netGuaranteedIncomeSecured + totalNetAchieved;
          if (actualNetSecured > requiredNetIncomeTarget) {
            const surplus = Math.max(0, actualNetSecured - requiredNetIncomeTarget - guaranteedAlreadyReinvested);
            if (surplus > 0) {
              const reinvestOpt = profile.reinvestDestinationPot || profile.annuityExcessReinvestOption || profile.maximizedSpendConfig?.reinvestDestinationPot || 'stocks_and_shares_isa';
              if (profile.isCouplePlanning && !partnerDead) {
                const partnerReinvestOpt = profile.partnerReinvestDestinationPot || profile.partnerAnnuityExcessReinvestOption || reinvestOpt;
                applyReinvest(reinvestOpt, surplus * 0.5, false);
                applyReinvest(partnerReinvestOpt, surplus * 0.5, true);
              } else {
                applyReinvest(reinvestOpt, surplus, false);
              }
            }
            remainingNeeded = 0;
          }
        }
      }

      const deflator = (profile.adjustForInflation !== false) ? inflationFactor : 1.0;
      const unmaturedGiltVal = getUnmaturedGiltValue(age, partnerAge);
      const totalPot = Math.max(0, pensionPot + isaPot + cashGiaPot + unmaturedGiltVal);
      const cleanDust = (v: number) => (v < 5 ? 0 : Math.round(v));
      simPensionPots[sim][yr] = cleanDust(pensionPot / deflator);
      simIsaPots[sim][yr] = cleanDust(isaPot / deflator);
      simCashGiaPots[sim][yr] = cleanDust(cashGiaPot / deflator);
      simGiltPots[sim][yr] = cleanDust(unmaturedGiltVal / deflator);
      simTotalPots[sim][yr] = cleanDust(totalPot / deflator);
      // Track whether this sim has ever had an unfunded shortfall
      // Once depleted, mark ALL subsequent years as failed (remainingNeeded >= 1)
      if (isRetired && Math.round(remainingNeeded) >= 1 && age >= safeTargetRetirementAge) {
        if (depletedAtAge === null) {
          depletedAtAge = age;
        }
        const lockedPension =
          (!canAccessPension ? primaryUncrystallisedPot : 0) +
          (profile.isCouplePlanning && !partnerDead && !partnerCanAccessPension ? partnerPensionPot : 0);
        if (lockedPension > 100) {
          simPreNmpaBridgeFailure = true;
        }
        if (totalPot <= 100) {
          simCompleteDepletion = true;
        }
      }
      // If the sim has already depleted, persistently mark it as failed
      const effectiveRemaining = isRetired
        ? (depletedAtAge !== null ? Math.max(1, Math.round(remainingNeeded / deflator)) : Math.round(remainingNeeded / deflator))
        : 0;
      simRemainingNeeded[sim][yr] = effectiveRemaining;
    }

    if (depletedAtAge !== null) {
      depletionAges.push(depletedAtAge);
    }
    const simDippedBelowTarget = simMaxCutPct >= 0.5;
    if (simPreNmpaBridgeFailure) runsWithPreNmpaBridgeFailure++;
    if (simCompleteDepletion) runsWithCompleteDepletion++;
    if (!simCompleteDepletion && (depletedAtAge !== null || simHadCut || simDippedBelowTarget)) runsWithTempShortfallOrCut++;
    if (depletedAtAge === null && !simHadCut && !simDippedBelowTarget) runsWithFullTargetUninterrupted++;
    if (trackDynamicSpending) {
      if (simHadCut) runsWithAnyCut++;
      if (simHadRaise) runsWithAnyRaise++;
      if (simHadFloorHit) runsWithFloorHit++;
      if (simMaxCutPcts) simMaxCutPcts[sim] = simMaxCutPct;
      if (simMaxBelowStreaks) simMaxBelowStreaks[sim] = simMaxBelowStreak;
      if (simLifetimeDeliveryPcts) {
        simLifetimeDeliveryPcts[sim] = simSumBaseSpend > 0 ? (simSumActualSpend / simSumBaseSpend) * 100 : 100;
      }
      if (simCumUnderspendReals) {
        simCumUnderspendReals[sim] = simCumUnderspendReal;
      }
    }
  }

  // Calculate age percentiles across simulations
  const currentYear = new Date().getFullYear();
  const agePercentiles: AgePercentiles[] = [];

  for (let yr = 0; yr < numYears; yr++) {
    const age = safeCurrentAge + yr;
    const year = currentYear + yr;
    const isRetired = age >= safeTargetRetirementAge;

    const totalsThisYr = simTotalPots.map((s) => s[yr]).sort((a, b) => a - b);
    const pensionsThisYr = simPensionPots.map((s) => s[yr]).sort((a, b) => a - b);
    const isasThisYr = simIsaPots.map((s) => s[yr]).sort((a, b) => a - b);
    const cashsThisYr = simCashGiaPots.map((s) => s[yr]).sort((a, b) => a - b);
    const giltsThisYr = simGiltPots.map((s) => s[yr]).sort((a, b) => a - b);

    const survivalRates = (() => {
      let incomeCount = 0;
      for (let sim = 0; sim < numSimulations; sim++) {
        // Evaluate solvency by whether spending needs were met without unfunded shortfall (H8)
        const incomeOk = simRemainingNeeded[sim][yr] <= 0;
        if (isRetired ? incomeOk : true) incomeCount++;
      }
      const rate = Math.round((incomeCount / numSimulations) * 100);
      return {
        survivalRate: rate,
        incomeSurvivalRate: rate,
      };
    })();

    let dynamicFields: Partial<AgePercentiles> = {};
    if (trackDynamicSpending && isRetired && simRealSpending && cutTriggerCounts && prosperityTriggerCounts && inflationSkipCounts && floorHitCounts) {
      const spendSorted = Array.from(simRealSpending[yr]).sort((a, b) => a - b);
      const baseSpendThisYr = getActualSpendingTargetForAge(profile, age);
      const rawFloorBase = getEssentialFloorForAge(profile, age);
      const detInfFactor = Math.pow(1 + (profile.expectedInflationRate ?? 2.5) / 100, yr);
      const rawFloor = isEssentialFloorInflationLinked(profile)
        ? rawFloorBase
        : rawFloorBase / Math.max(0.01, detInfFactor);
      dynamicFields = {
        p10RealSpending: Math.round(getPercentile(spendSorted, 10)),
        p25RealSpending: Math.round(getPercentile(spendSorted, 25)),
        p50RealSpending: Math.round(getPercentile(spendSorted, 50)),
        p75RealSpending: Math.round(getPercentile(spendSorted, 75)),
        p90RealSpending: Math.round(getPercentile(spendSorted, 90)),
        baselineRealSpending: Math.round(baseSpendThisYr),
        essentialFloorReal: Math.round(Math.min(rawFloor, baseSpendThisYr)),
        cutTriggerRate: Number(((cutTriggerCounts[yr] / numSimulations) * 100).toFixed(1)),
        prosperityTriggerRate: Number(((prosperityTriggerCounts[yr] / numSimulations) * 100).toFixed(1)),
        inflationSkipRate: Number(((inflationSkipCounts[yr] / numSimulations) * 100).toFixed(1)),
        floorHitRate: Number(((floorHitCounts[yr] / numSimulations) * 100).toFixed(1)),
      };
    }

    agePercentiles.push({
      age,
      year,
      isRetired,
      p10TotalPot: Math.round(getPercentile(totalsThisYr, 10)),
      p25TotalPot: Math.round(getPercentile(totalsThisYr, 25)),
      p50TotalPot: Math.round(getPercentile(totalsThisYr, 50)),
      p75TotalPot: Math.round(getPercentile(totalsThisYr, 75)),
      p90TotalPot: Math.round(getPercentile(totalsThisYr, 90)),
      p50PensionPot: Math.round(getPercentile(pensionsThisYr, 50)),
      p50IsaPot: Math.round(getPercentile(isasThisYr, 50)),
      p50CashGiaPot: Math.round(getPercentile(cashsThisYr, 50)),
      p50GiltLadderPot: Math.round(getPercentile(giltsThisYr, 50)),
      survivalRate: survivalRates.survivalRate,
      incomeSurvivalRate: survivalRates.incomeSurvivalRate,
      ...dynamicFields,
    });
  }

  let dynamicSpendingSummary: DynamicSpendingSummary | undefined;
  if (trackDynamicSpending) {
    const retPctRows = agePercentiles.filter((r) => r.isRetired);
    const nRet = retPctRows.length || 1;
    let peakCutAge = safeTargetRetirementAge;
    let peakCutRate = 0;
    let peakRaiseAge = safeTargetRetirementAge;
    let peakRaiseRate = 0;
    retPctRows.forEach((r) => {
      if ((r.cutTriggerRate ?? 0) > peakCutRate) {
        peakCutRate = r.cutTriggerRate ?? 0;
        peakCutAge = r.age;
      }
      if ((r.prosperityTriggerRate ?? 0) > peakRaiseRate) {
        peakRaiseRate = r.prosperityTriggerRate ?? 0;
        peakRaiseAge = r.age;
      }
    });
    const maxCutSorted = simMaxCutPcts ? Array.from(simMaxCutPcts).sort((a, b) => a - b) : [];
    const maxStreakSorted = simMaxBelowStreaks ? Array.from(simMaxBelowStreaks).sort((a, b) => a - b) : [];
    const cutRunsStreaks = simMaxBelowStreaks ? Array.from(simMaxBelowStreaks).filter((s) => s > 0).sort((a, b) => a - b) : [];
    const avgConsecutiveCutYears = cutRunsStreaks.length > 0
      ? Number((cutRunsStreaks.reduce((a, b) => a + b, 0) / cutRunsStreaks.length).toFixed(1))
      : 0;
    const medianCutDurationYears = cutRunsStreaks.length > 0
      ? Math.round(getPercentile(cutRunsStreaks, 50))
      : 0;
    const maxConsecutiveCutYears = maxStreakSorted.length > 0
      ? Math.round(maxStreakSorted[maxStreakSorted.length - 1])
      : 0;
    const avgCutMagnitudePct = totalBelowTargetYears > 0
      ? Number((totalBelowTargetCutPctSum / totalBelowTargetYears).toFixed(1))
      : 0;
    const p90WorstCutMagnitudePct = maxCutSorted.length > 0
      ? Number(getPercentile(maxCutSorted, 90).toFixed(1))
      : 0;
    const p90ConsecutiveCutYears = maxStreakSorted.length > 0
      ? Math.round(getPercentile(maxStreakSorted, 90))
      : 0;
    let cnt100 = 0;
    let cnt95 = 0;
    let cnt90 = 0;
    if (simLifetimeDeliveryPcts) {
      for (let i = 0; i < numSimulations; i++) {
        const d = simLifetimeDeliveryPcts[i];
        if (d >= 99.5) cnt100++;
        if (d >= 95.0) cnt95++;
        if (d >= 90.0) cnt90++;
      }
    }
    let cntBelowTargetCut = 0;
    let cntMaterialCut = 0;
    let sevNone = 0;
    let sevMild = 0;
    let sevModerate = 0;
    let sevSignificant = 0;
    let sevSevere = 0;
    if (simMaxCutPcts) {
      for (let i = 0; i < numSimulations; i++) {
        const mc = simMaxCutPcts[i];
        if (mc >= 0.5) cntBelowTargetCut++;
        if (mc >= 10.0) cntMaterialCut++;
        if (mc < 0.5) sevNone++;
        else if (mc < 5.0) sevMild++;
        else if (mc < 10.0) sevModerate++;
        else if (mc < 20.0) sevSignificant++;
        else sevSevere++;
      }
    }
    const avgCumulativeUnderspendReal = simCumUnderspendReals && numSimulations > 0
      ? Math.round(Array.from(simCumUnderspendReals).reduce((a, b) => a + b, 0) / numSimulations)
      : 0;
    dynamicSpendingSummary = {
      avgLifetimeRealSpendingP10: Math.round(retPctRows.reduce((s, r) => s + (r.p10RealSpending ?? 0), 0) / nRet),
      avgLifetimeRealSpendingP25: Math.round(retPctRows.reduce((s, r) => s + (r.p25RealSpending ?? 0), 0) / nRet),
      avgLifetimeRealSpendingP50: Math.round(retPctRows.reduce((s, r) => s + (r.p50RealSpending ?? 0), 0) / nRet),
      avgLifetimeRealSpendingP75: Math.round(retPctRows.reduce((s, r) => s + (r.p75RealSpending ?? 0), 0) / nRet),
      avgBaselineRealSpending: Math.round(retPctRows.reduce((s, r) => s + (r.baselineRealSpending ?? 0), 0) / nRet),
      pctRunsWithAnyCut: Number(((runsWithAnyCut / numSimulations) * 100).toFixed(1)),
      pctRunsWithBelowTargetCut: Number(((cntBelowTargetCut / numSimulations) * 100).toFixed(1)),
      pctRunsWithMaterialCut: Number(((cntMaterialCut / numSimulations) * 100).toFixed(1)),
      pctRunsWithAnyRaise: Number(((runsWithAnyRaise / numSimulations) * 100).toFixed(1)),
      pctRunsWithFloorHit: Number(((runsWithFloorHit / numSimulations) * 100).toFixed(1)),
      avgCutsPerRun: Number((totalCutsAcrossAllRuns / numSimulations).toFixed(2)),
      avgRaisesPerRun: Number((totalRaisesAcrossAllRuns / numSimulations).toFixed(2)),
      peakCutAge,
      peakCutRate,
      peakRaiseAge,
      peakRaiseRate,
      avgCutMagnitudePct,
      p90WorstCutMagnitudePct,
      avgConsecutiveCutYears,
      p90ConsecutiveCutYears,
      probMeeting100Pct: Number(((cnt100 / numSimulations) * 100).toFixed(1)),
      probMeeting95Pct: Number(((cnt95 / numSimulations) * 100).toFixed(1)),
      probMeeting90Pct: Number(((cnt90 / numSimulations) * 100).toFixed(1)),
      p50CumulativeUnderspendReal: simCumUnderspendReals
        ? Math.round(getPercentile(Array.from(simCumUnderspendReals).sort((a, b) => a - b), 50))
        : 0,
      p90CumulativeUnderspendReal: simCumUnderspendReals
        ? Math.round(getPercentile(Array.from(simCumUnderspendReals).sort((a, b) => a - b), 90))
        : 0,
      avgRecoveryYearsToTarget: totalRecoveredEpisodes > 0
        ? Number((totalRecoveredEpisodeYears / totalRecoveredEpisodes).toFixed(1))
        : 0,
      pctEpisodesRecovering: totalBelowEpisodes > 0
        ? Number(((totalRecoveredEpisodes / totalBelowEpisodes) * 100).toFixed(1))
        : 100,
      severityNoMaterialCutPct: Number(((sevNone / numSimulations) * 100).toFixed(1)),
      severityMildCutPct: Number(((sevMild / numSimulations) * 100).toFixed(1)),
      severityModerateCutPct: Number(((sevModerate / numSimulations) * 100).toFixed(1)),
      severitySignificantCutPct: Number(((sevSignificant / numSimulations) * 100).toFixed(1)),
      severitySevereCutPct: Number(((sevSevere / numSimulations) * 100).toFixed(1)),
      medianCutDurationYears,
      maxConsecutiveCutYears,
      avgCumulativeUnderspendReal,
    };
  }

  const failureBreakdown: FailureBreakdown = {
    preNmpaBridgeFailureRate: Number(((runsWithPreNmpaBridgeFailure / numSimulations) * 100).toFixed(1)),
    temporaryShortfallOrCutRate: Number(((runsWithTempShortfallOrCut / numSimulations) * 100).toFixed(1)),
    completeDepletionRate: Number(((runsWithCompleteDepletion / numSimulations) * 100).toFixed(1)),
    fullTargetUninterruptedRate: Number(((runsWithFullTargetUninterrupted / numSimulations) * 100).toFixed(1)),
  };

  // Success rates at benchmark ages
  const getSuccessRateForAge = (targetAge: number) => {
    const yrIndex = Math.min(numYears - 1, Math.max(0, targetAge - safeCurrentAge));
    return agePercentiles[yrIndex]?.survivalRate ?? 100;
  };

  const getIncomeSuccessRateForAge = (targetAge: number) => {
    const yrIndex = Math.min(numYears - 1, Math.max(0, targetAge - safeCurrentAge));
    return agePercentiles[yrIndex]?.incomeSurvivalRate ?? 100;
  };

  const retirementYrIndex = Math.min(numYears - 1, Math.max(0, safeTargetRetirementAge - safeCurrentAge));
  const endYrIndex = Math.max(0, numYears - 1);

  const retirementTotals = simTotalPots.map((s) => s[retirementYrIndex]).sort((a, b) => a - b);
  const endTotals = simTotalPots.map((s) => s[endYrIndex]).sort((a, b) => a - b);

  // Identify simulation run indices closest to 10th, 50th, and 90th percentiles of performance
  const simCompoundPerformance = simDecumReturns.map((returns, idx) => {
    let compound = 1.0;
    for (const r of returns) {
      compound *= 1 + r;
    }
    const endPot = simTotalPots[idx]?.[endYrIndex] ?? 0;
    return { endPot, compound, idx };
  });

  simCompoundPerformance.sort((a, b) => {
    if (a.endPot !== b.endPot) return a.endPot - b.endPot;
    return a.compound - b.compound;
  });

  const p10SimIdx = simCompoundPerformance[Math.max(0, Math.min(simCompoundPerformance.length - 1, Math.floor(simCompoundPerformance.length * 0.1)))].idx;
  const p50SimIdx = simCompoundPerformance[Math.max(0, Math.min(simCompoundPerformance.length - 1, Math.floor(simCompoundPerformance.length * 0.5)))].idx;
  const p90SimIdx = simCompoundPerformance[Math.max(0, Math.min(simCompoundPerformance.length - 1, Math.floor(simCompoundPerformance.length * 0.9)))].idx;

  depletionAges.sort((a, b) => a - b);
  const medianDepletionAge = depletionAges.length > 0 ? getPercentile(depletionAges, 50) : undefined;
  const horizonTargetAge = customParams?.maxAge ? effectiveMaxAge : (profile.lifeExpectancyAge || effectiveMaxAge);

  return {
    params: {
      numSimulations,
      accumulationVolatility: customParams?.accumulationVolatility ?? 12.0,
      decumulationVolatility: customParams?.decumulationVolatility ?? 8.0,
      maxAge: effectiveMaxAge,
      marketScenario,
      stressedReturnDropPercent: customParams?.stressedReturnDropPercent ?? 2.0,
      crashDepthPercent: Math.round(getCrashDropForYearIndex(0) * 100),
      crashStartAge,
      crashDurationYears: crashDuration,
      crashYearDropsPercent: Array.from({ length: crashDuration }, (_, i) => Math.round(getCrashDropForYearIndex(i) * 100)),
      useCashBuffer: customParams?.useCashBuffer ?? false,
      cashBufferYears: customParams?.cashBufferYears ?? crashDuration,
      useFatTails,
      iterationSeed: iterSeed,
    },
    agePercentiles,
    percentiles: agePercentiles.map((p) => ({
      ...p,
      p10: p.p10TotalPot,
      p25: p.p25TotalPot,
      p50: p.p50TotalPot,
      p75: p.p75TotalPot,
      p90: p.p90TotalPot,
    })),
    paths: {
      mc10Returns: simDecumReturns[p10SimIdx] || [],
      mc50Returns: simDecumReturns[p50SimIdx] || [],
      mc90Returns: simDecumReturns[p90SimIdx] || [],
    },
    successRateTargetAge: getSuccessRateForAge(horizonTargetAge),
    successRateAge80: getSuccessRateForAge(80),
    successRateAge85: getSuccessRateForAge(85),
    incomeSuccessRateAge85: getIncomeSuccessRateForAge(85),
    successRateAge90: getSuccessRateForAge(90),
    successRate: getSuccessRateForAge(effectiveMaxAge),
    medianRetirementPot: Math.round(getPercentile(retirementTotals, 50)),
    p10RetirementPot: Math.round(getPercentile(retirementTotals, 10)),
    p90RetirementPot: Math.round(getPercentile(retirementTotals, 90)),
    medianEndPot: Math.round(getPercentile(endTotals, 50)),
    p10EndPot: Math.round(getPercentile(endTotals, 10)),
    p90EndPot: Math.round(getPercentile(endTotals, 90)),
    medianFinalWealth: Math.round(getPercentile(endTotals, 50)),
    p10FinalWealth: Math.round(getPercentile(endTotals, 10)),
    medianDepletionAge: medianDepletionAge ? Math.round(medianDepletionAge) : undefined,
    ...(dynamicSpendingSummary ? { dynamicSpendingSummary } : {}),
    failureBreakdown,
    reproducibilityMeta: {
      prngAlgorithm: 'mulberry32',
      shockMatrixSeed: usePreGeneratedShocks ? (useFatTails ? 20260407 : 20260406) : baseSeed,
      distribution: useFatTails
        ? 'Student-t (df=5, variance-normalised sqrt(5/3), clamped [-6.5, 6.5])'
        : 'Standard Normal N(0,1) via Box-Muller',
      driftEquation: 'R = exp(ln(1 + mu) - 0.5 * sigma^2 + sigma * z) - 1',
      accumNetMeanPct: Number((getEffectiveAccumulationReturn(profile.expectedInvestmentReturn ?? 6.5, profile.assetAllocationSplit, profile.investmentFees)).toFixed(2)),
      decumNetMeanPct: Number((getEffectiveDecumulationReturn(profile.postRetirementReturn ?? 4.5, profile.assetAllocationSplit, profile.investmentFees)).toFixed(2)),
      accumVolPct: Number((accumulationVolatility * 100).toFixed(2)),
      decumVolPct: Number((decumulationVolatility * 100).toFixed(2)),
    },
  };
}


