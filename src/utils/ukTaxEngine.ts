import { UserProfile, InvestmentPots, TaxCalculationResult, LumpSumTargetPot, LumpSumSplit, YearProjection, DrawdownStrategy } from '../types';
import { DEFAULT_PARTNER_POTS, DEFAULT_POTS, ZERO_POTS, sanitizePots } from './defaultData';
import { parseTransferTaxYear } from './potTransferUtils';
import { getEffectiveRetirementAge } from './dateAgeUtils';
import {
  PERSONAL_ALLOWANCE,
  PA_TAPER_THRESHOLD,
  PA_TAPER_CEILING,
  RUK_BASIC_RATE,
  RUK_BASIC_THRESHOLD,
  RUK_HIGHER_RATE,
  RUK_ADDITIONAL_THRESHOLD,
  RUK_ADDITIONAL_RATE,
  SCOT_STARTER_RATE,
  SCOT_STARTER_THRESHOLD,
  SCOT_BASIC_RATE,
  SCOT_BASIC_THRESHOLD,
  SCOT_INTERMEDIATE_RATE,
  SCOT_INTERMEDIATE_THRESHOLD,
  SCOT_HIGHER_RATE,
  SCOT_HIGHER_THRESHOLD,
  SCOT_ADVANCED_RATE,
  SCOT_ADVANCED_THRESHOLD,
  SCOT_TOP_RATE,
  EMPLOYER_NI_RATE,
  LSA_STANDARD_LIMIT,
  LSDBA_STANDARD_LIMIT,
  PENSION_ANNUAL_ALLOWANCE,
  MPAA_LIMIT,
  ISA_ANNUAL_LIMIT,
  LISA_ANNUAL_LIMIT,
  LISA_MAX_OPENING_AGE,
  LISA_MAX_CONTRIBUTION_AGE,
  PCLS_RECYCLING_THRESHOLD,
  PCLS_RECYCLING_PERCENTAGE,
  STATE_PENSION_FULL_ANNUAL,
  NMPA_CURRENT,
  NMPA_FROM_2028,
} from '../config/ukTaxRates';

export const DEFAULT_TAX_BAND_UNFREEZE_YEAR = 2031;

/**
 * Resolves the effective tax-band indexing mode, preserving backward compatibility
 * with the legacy boolean `profile.indexTaxBands`.
 */
export function getEffectiveTaxBandFreezeMode(
  profile: Pick<UserProfile, 'indexTaxBands' | 'taxBandFreezeMode'>
): 'indexed' | 'until_year' | 'frozen' {
  if (profile.taxBandFreezeMode) return profile.taxBandFreezeMode;
  return profile.indexTaxBands === false ? 'frozen' : 'indexed';
}

/**
 * Returns the cumulative inflation multiplier to apply to UK Income Tax thresholds
 * in `calendarYear`. Under `'until_year'` (default UK current law: unfreezes April 2031),
 * bands remain frozen at 1.0 until `unfreezeYear` and only index from `unfreezeYear` onward,
 * permanently baking in the fiscal drag accumulated during the freeze window.
 */
export function getTaxBandInflationMultiplier(
  profile: Pick<UserProfile, 'indexTaxBands' | 'taxBandFreezeMode' | 'taxBandUnfreezeYear' | 'expectedInflationRate'>,
  calendarYear: number,
  cumulativeInflationFactor: number,
  baseYear: number = new Date().getFullYear(),
  unfreezeBaselineFactor?: number
): number {
  const mode = getEffectiveTaxBandFreezeMode(profile);
  if (mode === 'frozen') return 1;
  if (mode === 'indexed') return Math.max(1, cumulativeInflationFactor);

  const unfreezeYear = profile.taxBandUnfreezeYear ?? DEFAULT_TAX_BAND_UNFREEZE_YEAR;
  if (calendarYear < unfreezeYear) return 1;

  if (unfreezeBaselineFactor !== undefined && unfreezeBaselineFactor > 0) {
    return Math.max(1, cumulativeInflationFactor / unfreezeBaselineFactor);
  }
  const infRate = (profile.expectedInflationRate ?? 2.5) / 100;
  const freezeYears = Math.max(0, unfreezeYear - baseYear);
  const freezeFactor = Math.pow(1 + infRate, freezeYears);
  return Math.max(1, cumulativeInflationFactor / freezeFactor);
}

/**
 * Calculates the UK Marriage Allowance tax credit (£252 in base money, scaled by bandMult)
 * when one partner's taxable income is below Personal Allowance and the other is strictly
 * within the Basic Rate band.
 */
export function computeDecumulationMarriageAllowanceCredit(
  primaryTaxableIncome: number,
  partnerTaxableIncome: number,
  bandMult: number,
  isPrimaryScottish: boolean = false,
  isPartnerScottish: boolean = false,
  customTaxBands?: UserProfile['customTaxBands']
): { primaryCredit: number; partnerCredit: number } {
  const useOverrides = Boolean(customTaxBands?.enabled);
  const paBase = useOverrides ? (customTaxBands?.personalAllowance ?? PERSONAL_ALLOWANCE) : PERSONAL_ALLOWANCE;
  const pa = paBase * bandMult;
  const priBasicTop = pa + ((isPrimaryScottish
    ? (useOverrides ? (customTaxBands?.scotIntermediateThreshold ?? SCOT_INTERMEDIATE_THRESHOLD) : SCOT_INTERMEDIATE_THRESHOLD)
    : (useOverrides ? (customTaxBands?.basicRateThreshold ?? RUK_BASIC_THRESHOLD) : RUK_BASIC_THRESHOLD)) * bandMult);
  const partBasicTop = pa + ((isPartnerScottish
    ? (useOverrides ? (customTaxBands?.scotIntermediateThreshold ?? SCOT_INTERMEDIATE_THRESHOLD) : SCOT_INTERMEDIATE_THRESHOLD)
    : (useOverrides ? (customTaxBands?.basicRateThreshold ?? RUK_BASIC_THRESHOLD) : RUK_BASIC_THRESHOLD)) * bandMult);

  const maTransfer = Math.ceil((paBase * 0.1) / 10) * 10; // £1,260 under HMRC rules
  const scaledTransfer = maTransfer * bandMult;
  const maxCredit = Math.round(scaledTransfer * 0.2); // £252 in base terms

  if (primaryTaxableIncome < pa && partnerTaxableIncome > pa && partnerTaxableIncome <= partBasicTop) {
    // Giver's PA is reduced by scaledTransfer; compute extra tax incurred by giver so net household credit is exact
    const giverReducedPa = Math.max(0, pa - scaledTransfer);
    const giverTaxableExcess = Math.max(0, primaryTaxableIncome - giverReducedPa);
    const giverExtraTax = Math.round(giverTaxableExcess * (isPrimaryScottish ? SCOT_STARTER_RATE : RUK_BASIC_RATE));
    const netCredit = Math.max(0, maxCredit - giverExtraTax);
    return { primaryCredit: 0, partnerCredit: netCredit };
  }
  if (partnerTaxableIncome < pa && primaryTaxableIncome > pa && primaryTaxableIncome <= priBasicTop) {
    const giverReducedPa = Math.max(0, pa - scaledTransfer);
    const giverTaxableExcess = Math.max(0, partnerTaxableIncome - giverReducedPa);
    const giverExtraTax = Math.round(giverTaxableExcess * (isPartnerScottish ? SCOT_STARTER_RATE : RUK_BASIC_RATE));
    const netCredit = Math.max(0, maxCredit - giverExtraTax);
    return { primaryCredit: netCredit, partnerCredit: 0 };
  }
  return { primaryCredit: 0, partnerCredit: 0 };
}

/**
 * Lightweight, unified income tax calculation function for a given taxable gross amount.
 * Can be used by decumulation engines (e.g. projectionEngine binary search) and display components.
 */
export function computeIncomeTaxOnAmount(
  grossIncome: number,
  isScottish: boolean = false,
  customTaxBands?: UserProfile['customTaxBands']
): { tax: number; marginalRate: number } {
  if (grossIncome <= 0) return { tax: 0, marginalRate: 0 };

  const useOverrides = Boolean(customTaxBands?.enabled);
  const paValue = useOverrides ? (customTaxBands?.personalAllowance ?? PERSONAL_ALLOWANCE) : PERSONAL_ALLOWANCE;
  const paTaperThresh = useOverrides ? (customTaxBands?.paTaperThreshold ?? PA_TAPER_THRESHOLD) : PA_TAPER_THRESHOLD;

  // Calculate Personal Allowance with Taper (£1 for every £2 over taper threshold)
  let pa = paValue;
  if (grossIncome > paTaperThresh) {
    const reduction = Math.floor((grossIncome - paTaperThresh) / 2);
    pa = Math.max(0, paValue - reduction);
  }

  const taxableIncome = Math.max(0, grossIncome - pa);
  if (taxableIncome <= 0) return { tax: 0, marginalRate: 0 };

  let tax = 0;
  let marginalRate = 0;

  if (isScottish && !useOverrides) {
    if (taxableIncome <= SCOT_STARTER_THRESHOLD) {
      tax = taxableIncome * SCOT_STARTER_RATE;
      marginalRate = SCOT_STARTER_RATE * 100;
    } else if (taxableIncome <= SCOT_BASIC_THRESHOLD) {
      tax = (SCOT_STARTER_THRESHOLD * SCOT_STARTER_RATE) +
        ((taxableIncome - SCOT_STARTER_THRESHOLD) * SCOT_BASIC_RATE);
      marginalRate = SCOT_BASIC_RATE * 100;
    } else if (taxableIncome <= SCOT_INTERMEDIATE_THRESHOLD) {
      tax = (SCOT_STARTER_THRESHOLD * SCOT_STARTER_RATE) +
        ((SCOT_BASIC_THRESHOLD - SCOT_STARTER_THRESHOLD) * SCOT_BASIC_RATE) +
        ((taxableIncome - SCOT_BASIC_THRESHOLD) * SCOT_INTERMEDIATE_RATE);
      marginalRate = SCOT_INTERMEDIATE_RATE * 100;
    } else if (taxableIncome <= SCOT_HIGHER_THRESHOLD) {
      tax = (SCOT_STARTER_THRESHOLD * SCOT_STARTER_RATE) +
        ((SCOT_BASIC_THRESHOLD - SCOT_STARTER_THRESHOLD) * SCOT_BASIC_RATE) +
        ((SCOT_INTERMEDIATE_THRESHOLD - SCOT_BASIC_THRESHOLD) * SCOT_INTERMEDIATE_RATE) +
        ((taxableIncome - SCOT_INTERMEDIATE_THRESHOLD) * SCOT_HIGHER_RATE);
      marginalRate = SCOT_HIGHER_RATE * 100;
    } else if (taxableIncome <= SCOT_ADVANCED_THRESHOLD) {
      tax = (SCOT_STARTER_THRESHOLD * SCOT_STARTER_RATE) +
        ((SCOT_BASIC_THRESHOLD - SCOT_STARTER_THRESHOLD) * SCOT_BASIC_RATE) +
        ((SCOT_INTERMEDIATE_THRESHOLD - SCOT_BASIC_THRESHOLD) * SCOT_INTERMEDIATE_RATE) +
        ((SCOT_HIGHER_THRESHOLD - SCOT_INTERMEDIATE_THRESHOLD) * SCOT_HIGHER_RATE) +
        ((taxableIncome - SCOT_HIGHER_THRESHOLD) * SCOT_ADVANCED_RATE);
      marginalRate = SCOT_ADVANCED_RATE * 100;
    } else {
      tax = (SCOT_STARTER_THRESHOLD * SCOT_STARTER_RATE) +
        ((SCOT_BASIC_THRESHOLD - SCOT_STARTER_THRESHOLD) * SCOT_BASIC_RATE) +
        ((SCOT_INTERMEDIATE_THRESHOLD - SCOT_BASIC_THRESHOLD) * SCOT_INTERMEDIATE_RATE) +
        ((SCOT_HIGHER_THRESHOLD - SCOT_INTERMEDIATE_THRESHOLD) * SCOT_HIGHER_RATE) +
        ((SCOT_ADVANCED_THRESHOLD - SCOT_HIGHER_THRESHOLD) * SCOT_ADVANCED_RATE) +
        ((taxableIncome - SCOT_ADVANCED_THRESHOLD) * SCOT_TOP_RATE);
      marginalRate = SCOT_TOP_RATE * 100;
    }
  } else if (isScottish && useOverrides) {
    const sStarRate = (customTaxBands?.scotStarterRatePercent ?? 19) / 100;
    const sStarThresh = customTaxBands?.scotStarterThreshold ?? SCOT_STARTER_THRESHOLD;
    const sBasicRate = (customTaxBands?.scotBasicRatePercent ?? 20) / 100;
    const sBasicThresh = customTaxBands?.scotBasicThreshold ?? SCOT_BASIC_THRESHOLD;
    const sInterRate = (customTaxBands?.scotIntermediateRatePercent ?? 21) / 100;
    const sInterThresh = customTaxBands?.scotIntermediateThreshold ?? SCOT_INTERMEDIATE_THRESHOLD;
    const sHighRate = (customTaxBands?.scotHigherRatePercent ?? 42) / 100;
    const sHighThresh = customTaxBands?.scotHigherThreshold ?? SCOT_HIGHER_THRESHOLD;
    const sAdvRate = (customTaxBands?.scotAdvancedRatePercent ?? 45) / 100;
    const sAdvThresh = customTaxBands?.scotAdvancedThreshold ?? SCOT_ADVANCED_THRESHOLD;
    const sTopRate = (customTaxBands?.scotTopRatePercent ?? 48) / 100;

    if (taxableIncome <= sStarThresh) {
      tax = taxableIncome * sStarRate;
      marginalRate = sStarRate * 100;
    } else if (taxableIncome <= sBasicThresh) {
      tax = (sStarThresh * sStarRate) + ((taxableIncome - sStarThresh) * sBasicRate);
      marginalRate = sBasicRate * 100;
    } else if (taxableIncome <= sInterThresh) {
      tax = (sStarThresh * sStarRate) + ((sBasicThresh - sStarThresh) * sBasicRate) + ((taxableIncome - sBasicThresh) * sInterRate);
      marginalRate = sInterRate * 100;
    } else if (taxableIncome <= sHighThresh) {
      tax = (sStarThresh * sStarRate) + ((sBasicThresh - sStarThresh) * sBasicRate) + ((sInterThresh - sBasicThresh) * sInterRate) + ((taxableIncome - sInterThresh) * sHighRate);
      marginalRate = sHighRate * 100;
    } else if (taxableIncome <= sAdvThresh) {
      tax = (sStarThresh * sStarRate) + ((sBasicThresh - sStarThresh) * sBasicRate) + ((sInterThresh - sBasicThresh) * sInterRate) + ((sHighThresh - sInterThresh) * sHighRate) + ((taxableIncome - sHighThresh) * sAdvRate);
      marginalRate = sAdvRate * 100;
    } else {
      tax = (sStarThresh * sStarRate) + ((sBasicThresh - sStarThresh) * sBasicRate) + ((sInterThresh - sBasicThresh) * sInterRate) + ((sHighThresh - sInterThresh) * sHighRate) + ((sAdvThresh - sHighThresh) * sAdvRate) + ((taxableIncome - sAdvThresh) * sTopRate);
      marginalRate = sTopRate * 100;
    }
  } else {
    // Rest of UK (or Custom Overrides)
    const basicRate = useOverrides ? (customTaxBands?.basicRatePercent ?? 20) / 100 : RUK_BASIC_RATE;
    const basicThresh = useOverrides ? (customTaxBands?.basicRateThreshold ?? RUK_BASIC_THRESHOLD) : RUK_BASIC_THRESHOLD;
    const higherRate = useOverrides ? (customTaxBands?.higherRatePercent ?? 40) / 100 : RUK_HIGHER_RATE;
    const higherGrossLimit = useOverrides ? (customTaxBands?.higherRateThreshold ?? RUK_ADDITIONAL_THRESHOLD) : RUK_ADDITIONAL_THRESHOLD;
    const additionalRate = useOverrides ? (customTaxBands?.additionalRatePercent ?? 45) / 100 : RUK_ADDITIONAL_RATE;

    const higherTaxableMax = Math.max(0, higherGrossLimit - basicThresh);

    if (taxableIncome <= basicThresh) {
      tax = taxableIncome * basicRate;
      marginalRate = basicRate * 100;
    } else if (taxableIncome <= basicThresh + higherTaxableMax) {
      tax = (basicThresh * basicRate) + ((taxableIncome - basicThresh) * higherRate);
      marginalRate = higherRate * 100;
    } else {
      tax = (basicThresh * basicRate) +
        (higherTaxableMax * higherRate) +
        ((taxableIncome - (basicThresh + higherTaxableMax)) * additionalRate);
      marginalRate = additionalRate * 100;
    }
  }

  const taperCeiling = paTaperThresh + (paValue * 2);
  if (grossIncome > paTaperThresh && grossIncome < taperCeiling) {
    marginalRate *= 1.5;
  }

  return { tax, marginalRate };
}

function parseUtcIsoDate(dateStr?: string): { year: number; month: number; day: number; ms: number } | null {
  if (!dateStr || typeof dateStr !== 'string') return null;
  const trimmed = dateStr.trim();
  const isoMatch = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(trimmed);
  if (isoMatch) {
    const year = parseInt(isoMatch[1], 10);
    const month = parseInt(isoMatch[2], 10) - 1;
    const day = parseInt(isoMatch[3], 10);
    const ms = Date.UTC(year, month, day);
    if (!isNaN(ms)) return { year, month, day, ms };
  }
  const parsed = new Date(trimmed);
  if (isNaN(parsed.getTime())) return null;
  const year = parsed.getUTCFullYear();
  const month = parsed.getUTCMonth();
  const day = parsed.getUTCDate();
  return { year, month, day, ms: Date.UTC(year, month, day) };
}

const NMPA_TRANSITIONAL_COHORT_START_MS = Date.UTC(1971, 3, 6); // 6 April 1971
const NMPA_TRANSITIONAL_COHORT_END_MS = Date.UTC(1973, 3, 5);   // 5 April 1973
const NMPA_INCREASE_EFFECTIVE_MS = Date.UTC(2028, 3, 6);        // 6 April 2028

/**
 * Evaluates statutory Normal Minimum Pension Age (NMPA) under Finance Act 2022 s.10 & HMRC PTM062205,
 * including the 6 April 1971 – 5 April 1973 transitional lock-out cohort.
 */
export function evaluateNmpaStatus(
  profile: UserProfile,
  isPartner: boolean = false
): { accessAge: number; isTransitionalCohort: boolean; isTransitionalLockedOut: boolean; transitionalWarning?: string } {
  const explicitAccessAge = isPartner ? profile.partnerPensionAccessAge : profile.pensionAccessAge;
  if (explicitAccessAge !== undefined && explicitAccessAge !== null && !isNaN(explicitAccessAge) && explicitAccessAge > 0) {
    return { accessAge: explicitAccessAge, isTransitionalCohort: false, isTransitionalLockedOut: false };
  }
  const protectedAccessAge = isPartner ? profile.partnerProtectedPensionAccessAge : profile.protectedPensionAccessAge;
  if (protectedAccessAge !== undefined && protectedAccessAge !== null && !isNaN(protectedAccessAge) && protectedAccessAge > 0) {
    return { accessAge: protectedAccessAge, isTransitionalCohort: false, isTransitionalLockedOut: false };
  }
  const hasProtected55 = isPartner
    ? Boolean(profile.partnerHasProtectedPensionAge55)
    : Boolean(profile.hasProtectedPensionAge55);
  if (hasProtected55) {
    return { accessAge: NMPA_CURRENT, isTransitionalCohort: false, isTransitionalLockedOut: false };
  }

  const dobStr = isPartner ? profile.partnerDateOfBirth : profile.dateOfBirth;
  const dob = parseUtcIsoDate(dobStr);
  if (dob) {
    if (dob.ms < NMPA_TRANSITIONAL_COHORT_START_MS) {
      return { accessAge: NMPA_CURRENT, isTransitionalCohort: false, isTransitionalLockedOut: false };
    }
    if (dob.ms > NMPA_TRANSITIONAL_COHORT_END_MS) {
      return { accessAge: NMPA_FROM_2028, isTransitionalCohort: false, isTransitionalLockedOut: false };
    }

    // Transitional cohort: DOB between 6 April 1971 and 5 April 1973 inclusive.
    // Reaches age 55 before 6 April 2028, but turns 57 on or after 6 April 2028.
    const turns55Ms = Date.UTC(dob.year + NMPA_CURRENT, dob.month, dob.day);
    const turns57Ms = Date.UTC(dob.year + NMPA_FROM_2028, dob.month, dob.day);

    const targetDateStr = isPartner ? profile.partnerTargetRetirementDate : profile.targetRetirementDate;
    const targetInputMode = isPartner ? profile.partnerTargetRetirementInputMode : profile.targetRetirementInputMode;
    const targetRetAge = isPartner
      ? (profile.partnerTargetRetirementAge ?? profile.partnerRetirementAge)
      : profile.targetRetirementAge;
    const lumpSumTiming = isPartner ? profile.partnerLumpSumTiming : profile.lumpSumTiming;
    const lumpSumCustomAge = isPartner ? profile.partnerLumpSumCustomAge : profile.lumpSumCustomAge;

    let isLockedOut = turns55Ms >= NMPA_INCREASE_EFFECTIVE_MS;

    // Check explicit target retirement date falling on/after 6 April 2028 while still under age 57
    const parsedTargetDate = parseUtcIsoDate(targetDateStr);
    if (parsedTargetDate && parsedTargetDate.ms >= NMPA_INCREASE_EFFECTIVE_MS && parsedTargetDate.ms < turns57Ms) {
      isLockedOut = true;
    }

    // Check target retirement age falling in [55, 57) on/after 6 April 2028
    if (
      !isLockedOut &&
      targetInputMode !== 'date' &&
      targetRetAge !== undefined &&
      targetRetAge >= NMPA_CURRENT &&
      targetRetAge < NMPA_FROM_2028
    ) {
      const wholeYears = Math.floor(targetRetAge);
      const extraMonths = Math.round((targetRetAge - wholeYears) * 12);
      const targetAgeDateMs = Date.UTC(dob.year + wholeYears, dob.month + extraMonths, dob.day);
      if (targetAgeDateMs >= NMPA_INCREASE_EFFECTIVE_MS && targetAgeDateMs < turns57Ms) {
        isLockedOut = true;
      }
    }

    // Check custom PCLS take age falling in [55, 57) on/after 6 April 2028
    if (
      !isLockedOut &&
      lumpSumTiming === 'custom' &&
      lumpSumCustomAge !== undefined &&
      lumpSumCustomAge >= NMPA_CURRENT &&
      lumpSumCustomAge < NMPA_FROM_2028
    ) {
      const wholeYears = Math.floor(lumpSumCustomAge);
      const extraMonths = Math.round((lumpSumCustomAge - wholeYears) * 12);
      const customAgeDateMs = Date.UTC(dob.year + wholeYears, dob.month + extraMonths, dob.day);
      if (customAgeDateMs >= NMPA_INCREASE_EFFECTIVE_MS && customAgeDateMs < turns57Ms) {
        isLockedOut = true;
      }
    }

    if (isLockedOut) {
      return {
        accessAge: NMPA_FROM_2028,
        isTransitionalCohort: true,
        isTransitionalLockedOut: true,
        transitionalWarning:
          'HMRC NMPA Transitional Lock-Out (FA 2022 s.10 / PTM062205): Born between 6 April 1971 and 5 April 1973, your planned access falls on or after 6 April 2028 while under age 57. Without a Protected Pension Age (55) established before 4 November 2021, uncrystallised pension access is locked out until age 57 unless benefits are crystallised before 6 April 2028.',
      };
    }

    return {
      accessAge: NMPA_CURRENT,
      isTransitionalCohort: true,
      isTransitionalLockedOut: false,
      transitionalWarning:
        'HMRC NMPA Transitional Window (FA 2022 s.10 / PTM062205): Born between 6 April 1971 and 5 April 1973, you can access your pension from age 55 before 6 April 2028. Any uncrystallised pension not accessed before 6 April 2028 will be locked out until age 57 unless you hold a Protected Pension Age (55).',
    };
  }

  const age = isPartner ? (profile.partnerCurrentAge ?? profile.currentAge ?? 35) : (profile.currentAge ?? 35);
  const birthYear = new Date().getFullYear() - age;
  return {
    accessAge: birthYear < 1973 ? NMPA_CURRENT : NMPA_FROM_2028,
    isTransitionalCohort: false,
    isTransitionalLockedOut: false,
  };
}

export function getPensionAccessAge(profile: UserProfile): number {
  return evaluateNmpaStatus(profile, false).accessAge;
}

export function getLumpSumTakeAge(profile: UserProfile): number {
  const accessAge = getPensionAccessAge(profile);
  if (profile.lumpSumTiming === 'custom' && profile.lumpSumCustomAge) {
    return Math.max(accessAge, profile.lumpSumCustomAge);
  }
  return accessAge;
}

export function allocateLumpSumToPots(
  lumpSumAmount: number,
  targetPot: LumpSumTargetPot | undefined,
  splits: LumpSumSplit[] | undefined
): {
  toIsa: number;
  toSsIsa: number;
  toCashIsa: number;
  toPartnerSsIsa: number;
  toPartnerCashIsa: number;
  toGia: number;
  toCashSavings: number;
  toPremiumBonds: number;
  toCashGia: number;
  spentOrDebt: number;
} {
  let toSsIsa = 0;
  let toCashIsa = 0;
  let toPartnerSsIsa = 0;
  let toPartnerCashIsa = 0;
  let toIsa = 0;
  let toGia = 0;
  let toCashSavings = 0;
  let toPremiumBonds = 0;
  let spentOrDebt = 0;

  if (targetPot === 'split' && splits && splits.length > 0) {
    let remaining = lumpSumAmount;
    splits.forEach((s) => {
      let allocated = 0;
      if (s.mode === 'percentage') {
        allocated = Math.round((s.value / 100) * lumpSumAmount);
      } else {
        allocated = Math.max(0, s.value);
      }
      allocated = Math.min(remaining, allocated);
      if (allocated <= 0) return;

      if (s.pot === 'stocks_and_shares_isa') {
        toSsIsa += allocated;
        toIsa += allocated;
      } else if (s.pot === 'cash_isa') {
        toCashIsa += allocated;
        toIsa += allocated;
      } else if (s.pot === 'partner_stocks_and_shares_isa') {
        toPartnerSsIsa += allocated;
      } else if (s.pot === 'partner_cash_isa') {
        toPartnerCashIsa += allocated;
      } else if (s.pot === 'gia') {
        toGia += allocated;
      } else if (s.pot === 'cash_savings') {
        toCashSavings += allocated;
      } else if (s.pot === 'premium_bonds') {
        toPremiumBonds += allocated;
      } else if (s.pot === 'spend_clear_debt') {
        spentOrDebt += allocated;
      }
      remaining -= allocated;
    });
    if (remaining > 0) {
      toCashSavings += remaining;
    }
  } else {
    const pot = targetPot || 'stocks_and_shares_isa';
    if (pot === 'stocks_and_shares_isa') {
      toSsIsa += lumpSumAmount;
      toIsa += lumpSumAmount;
    } else if (pot === 'cash_isa') {
      toCashIsa += lumpSumAmount;
      toIsa += lumpSumAmount;
    } else if (pot === 'gia') {
      toGia += lumpSumAmount;
    } else if (pot === 'cash_savings') {
      toCashSavings += lumpSumAmount;
    } else if (pot === 'premium_bonds') {
      toPremiumBonds += lumpSumAmount;
    } else if (pot === 'spend_clear_debt') {
      spentOrDebt += lumpSumAmount;
    } else {
      toSsIsa += lumpSumAmount;
      toIsa += lumpSumAmount;
    }
  }

  const toCashGia = toGia + toCashSavings + toPremiumBonds;
  return { toIsa, toSsIsa, toCashIsa, toPartnerSsIsa, toPartnerCashIsa, toGia, toCashSavings, toPremiumBonds, toCashGia, spentOrDebt };
}

export function calculateStandardNI(income: number): number {
  if (income <= 12570) return 0;
  let ni = 0;
  const band1 = Math.min(income - 12570, 50270 - 12570);
  ni += band1 * 0.08;
  if (income > 50270) {
    const band2 = income - 50270;
    ni += band2 * 0.02;
  }
  return ni;
}

export function getLsaLimit(profile: UserProfile): number {
  if (profile.lsaProtectionType === 'fixed_2014') return 375000;
  if (profile.lsaProtectionType === 'fixed_2016') return 312500;
  if (profile.lsaProtectionType === 'individual_2014') {
    if (profile.customLsaAllowance !== undefined && profile.customLsaAllowance !== null && !isNaN(profile.customLsaAllowance) && profile.customLsaAllowance >= 312500 && profile.customLsaAllowance <= 375000) {
      return profile.customLsaAllowance;
    }
    return 312500;
  }
  if (profile.lsaProtectionType === 'individual_2016') {
    if (profile.customLsaAllowance !== undefined && profile.customLsaAllowance !== null && !isNaN(profile.customLsaAllowance) && profile.customLsaAllowance >= 268275 && profile.customLsaAllowance <= 312500) {
      return profile.customLsaAllowance;
    }
    return 280000;
  }
  if (profile.lsaProtectionType === 'standard') return 268275;
  if (profile.lsaProtectionType === 'custom') {
    if (profile.customLsaAllowance !== undefined && profile.customLsaAllowance !== null && !isNaN(profile.customLsaAllowance) && profile.customLsaAllowance >= 0) {
      return profile.customLsaAllowance;
    }
    return 268275;
  }
  if (profile.customLsaAllowance !== undefined && profile.customLsaAllowance !== null && !isNaN(profile.customLsaAllowance) && profile.customLsaAllowance >= 0) {
    return profile.customLsaAllowance;
  }
  return 268275; // Standard UK 2024/25 Lump Sum Allowance limit
}

export function getLsdbaLimit(profile: UserProfile): number {
  if (profile.lsaProtectionType === 'fixed_2014') return 1_500_000;
  if (profile.lsaProtectionType === 'fixed_2016') return 1_250_000;
  if (
    profile.lsaProtectionType === 'individual_2014' ||
    profile.lsaProtectionType === 'individual_2016' ||
    profile.lsaProtectionType === 'custom'
  ) {
    return getLsaLimit(profile) * 4;
  }
  if (profile.lsaProtectionType === 'standard') return LSDBA_STANDARD_LIMIT;
  if (
    profile.customLsaAllowance !== undefined &&
    profile.customLsaAllowance !== null &&
    !isNaN(profile.customLsaAllowance) &&
    profile.customLsaAllowance >= 0
  ) {
    return profile.customLsaAllowance * 4;
  }
  return LSDBA_STANDARD_LIMIT; // Standard UK £1,073,100 LSDBA cap (FA 2004 s.637R)
}

export function calculateMaxPcls(pensionBalance: number, profile: UserProfile) {
  const lsaLimit = getLsaLimit(profile);
  const pclsPercent = profile.pclsLumpSumPercent ?? 25;
  const uncappedPcls = pensionBalance * (pclsPercent / 100);

  // Sum active DB scheme tax-free lump sums for primary
  const dbLumpSum = (profile.dbPensions || [])
    .filter((p) => p.enabled && (p.owner || 'primary') === 'primary')
    .reduce((acc, p) => acc + (p.taxFreeLumpSum || 0), 0);

  // Remaining LSA available for DC PCLS after DB lump sum usage
  const remainingLsaForDc = Math.max(0, lsaLimit - dbLumpSum);
  const maxDcPcls = Math.min(uncappedPcls, remainingLsaForDc);

  // Total Max Tax-Free Cash across both DC and DB schemes capped at LSA
  const totalMaxTaxFreeCash = Math.min(uncappedPcls + dbLumpSum, lsaLimit);
  const isCappedByLsa = (uncappedPcls + dbLumpSum) > lsaLimit;

  return {
    maxTaxFreeCash: totalMaxTaxFreeCash,
    maxDcPcls,
    dbLumpSum,
    lsaLimit,
    remainingLsaForDc,
    pclsPercent,
    isCappedByLsa,
  };
}

export interface MemberLsaAudit {
  takeAge: number;
  pensionAtTake: number;
  rawPcls: number;
  pcls: ReturnType<typeof calculateMaxPcls>;
  availableDcCap: number;
  isPhased: boolean;
  scheduledDcPcls: number;
  remainingUnusedHeadroom: number;
}

export interface HouseholdLsaAudit {
  primary: MemberLsaAudit;
  partner?: MemberLsaAudit;
}

/**
 * Single source of truth for PCLS & Lump Sum Allowance (LSA) headroom across
 * Actionable Opportunities (Page 4), Section 6a (Page 6), and Phased Tranches (Page 8).
 */
export function buildLsaAudit(
  profile: UserProfile,
  pots: InvestmentPots,
  projections: YearProjection[] = []
): HouseholdLsaAudit {
  const currentAge = profile.currentAge || 35;
  const partnerAgeDelta = (profile.partnerCurrentAge ?? currentAge) - currentAge;

  const priIsUfplsOnly = profile.crystallisationMode === 'ufpls' && !profile.takeLumpSumAtStart;
  const priAccessAge = getPensionAccessAge(profile);
  const priTakeAge = priIsUfplsOnly
    ? Math.max(priAccessAge, getEffectiveRetirementAge(profile, false))
    : getLumpSumTakeAge(profile);
  const priTakeProj = projections.find((p) => p.age === priTakeAge);
  const priPensionAtTake = priTakeProj
    ? (priTakeProj.primaryPensionPotBeforePcls ??
        priTakeProj.primaryPensionPotBeforeAnnuity ??
        priTakeProj.primaryPensionPot ??
        getProjectedPensionAtTakeAge(profile, pots, priTakeAge, false))
    : getProjectedPensionAtTakeAge(profile, pots, priTakeAge, false);
  const priPcls = calculateMaxPcls(priPensionAtTake, profile);
  const priRawPcls = Math.round(priPensionAtTake * (priPcls.pclsPercent / 100));
  const priAvailableDcCap = priPcls.remainingLsaForDc;

  const priTranches = (profile.crystallisationTranches || []).filter(
    (t) => t.enabled !== false && (t.owner || 'primary') !== 'partner'
  );
  const priIsPhased = profile.crystallisationMode === 'phased_tranches' && priTranches.length > 0;
  let priScheduledDcPcls = priPcls.maxDcPcls;
  let priRemainingUnusedHeadroom = Math.max(0, priAvailableDcCap - priScheduledDcPcls);
  if (priIsPhased) {
    const execPriRows = projections.filter((p) => (p.primaryCrystallisedThisYear || 0) > 10);
    if (execPriRows.length > 0) {
      const pclsPct = (profile.pclsLumpSumPercent ?? 25) / 100;
      const rawExecPcls = execPriRows.reduce(
        (sum, p) => sum + Math.round((p.primaryCrystallisedThisYear || 0) * pclsPct),
        0
      );
      priScheduledDcPcls = Math.min(priAvailableDcCap, rawExecPcls);
      const lastExec = execPriRows[execPriRows.length - 1];
      priRemainingUnusedHeadroom =
        lastExec.primaryLsaRemaining !== undefined
          ? Math.max(0, Math.round(lastExec.primaryLsaRemaining))
          : Math.max(0, priAvailableDcCap - priScheduledDcPcls);
    } else {
      let rem = priAvailableDcCap;
      let total = 0;
      for (const t of priTranches) {
        const occurrences =
          t.frequency === 'recurring'
            ? Math.max(1, (t.endAge ?? t.age) - t.age + 1)
            : 1;
        for (let occ = 0; occ < occurrences; occ++) {
          const raw = Math.round((t.amount || 0) * ((t.pclsPercent ?? 25) / 100));
          const capped = Math.min(raw, rem);
          rem = Math.max(0, rem - capped);
          total += capped;
        }
      }
      priScheduledDcPcls = total;
      priRemainingUnusedHeadroom = Math.max(0, priAvailableDcCap - priScheduledDcPcls);
    }
  }

  const primary: MemberLsaAudit = {
    takeAge: priTakeAge,
    pensionAtTake: priPensionAtTake,
    rawPcls: priRawPcls,
    pcls: priPcls,
    availableDcCap: priAvailableDcCap,
    isPhased: priIsPhased,
    scheduledDcPcls: priScheduledDcPcls,
    remainingUnusedHeadroom: priRemainingUnusedHeadroom,
  };

  if (!profile.isCouplePlanning) {
    return { primary };
  }

  const partMode = profile.partnerCrystallisationMode || profile.crystallisationMode;
  const partIsUfplsOnly = partMode === 'ufpls' && !(profile.partnerTakeLumpSumAtStart ?? profile.takeLumpSumAtStart);
  const partAccessAge = getPartnerPensionAccessAge(profile);
  const partRetAge = getEffectiveRetirementAge(profile, true);
  const partTakeAge = partIsUfplsOnly
    ? Math.max(partAccessAge, partRetAge)
    : getPartnerLumpSumTakeAge(profile);
  const partTakeProj = projections.find((p) => p.age + partnerAgeDelta === partTakeAge);
  const partPensionAtTake = partTakeProj
    ? (partTakeProj.partnerPensionPotBeforePcls ??
        partTakeProj.partnerPensionPotBeforeAnnuity ??
        partTakeProj.partnerPensionPot ??
        getProjectedPensionAtTakeAge(profile, pots, partTakeAge, true))
    : getProjectedPensionAtTakeAge(profile, pots, partTakeAge, true);
  const partPcls = calculatePartnerMaxPcls(partPensionAtTake, profile);
  const partRawPcls = Math.round(partPensionAtTake * (partPcls.pclsPercent / 100));
  const partAvailableDcCap = partPcls.remainingLsaForDc;

  const partTranches = (
    profile.partnerCrystallisationTranches && profile.partnerCrystallisationTranches.length > 0
      ? profile.partnerCrystallisationTranches
      : (profile.crystallisationTranches || []).filter((t) => t.owner === 'partner')
  ).filter((t) => t.enabled !== false);
  const partIsPhased = partMode === 'phased_tranches' && partTranches.length > 0;
  let partScheduledDcPcls = partPcls.maxDcPcls;
  let partRemainingUnusedHeadroom = Math.max(0, partAvailableDcCap - partScheduledDcPcls);
  if (partIsPhased) {
    const execPartRows = projections.filter((p) => (p.partnerCrystallisedThisYear || 0) > 10);
    if (execPartRows.length > 0) {
      const pclsPct = (profile.partnerPclsLumpSumPercent ?? 25) / 100;
      const rawExecPcls = execPartRows.reduce(
        (sum, p) => sum + Math.round((p.partnerCrystallisedThisYear || 0) * pclsPct),
        0
      );
      partScheduledDcPcls = Math.min(partAvailableDcCap, rawExecPcls);
      const lastExec = execPartRows[execPartRows.length - 1];
      partRemainingUnusedHeadroom =
        lastExec.partnerLsaRemaining !== undefined
          ? Math.max(0, Math.round(lastExec.partnerLsaRemaining))
          : Math.max(0, partAvailableDcCap - partScheduledDcPcls);
    } else {
      let rem = partAvailableDcCap;
      let total = 0;
      for (const t of partTranches) {
        const occurrences =
          t.frequency === 'recurring'
            ? Math.max(1, (t.endAge ?? t.age) - t.age + 1)
            : 1;
        for (let occ = 0; occ < occurrences; occ++) {
          const raw = Math.round((t.amount || 0) * ((t.pclsPercent ?? 25) / 100));
          const capped = Math.min(raw, rem);
          rem = Math.max(0, rem - capped);
          total += capped;
        }
      }
      partScheduledDcPcls = total;
      partRemainingUnusedHeadroom = Math.max(0, partAvailableDcCap - partScheduledDcPcls);
    }
  }

  return {
    primary,
    partner: {
      takeAge: partTakeAge,
      pensionAtTake: partPensionAtTake,
      rawPcls: partRawPcls,
      pcls: partPcls,
      availableDcCap: partAvailableDcCap,
      isPhased: partIsPhased,
      scheduledDcPcls: partScheduledDcPcls,
      remainingUnusedHeadroom: partRemainingUnusedHeadroom,
    },
  };
}

/**
 * Resolves the active DrawdownStrategy for a member at a specific age,
 * honoring age-phased drawdown rules when enabled and falling back to base strategy.
 */
export function getDrawdownStrategyForAge(
  profile: Pick<UserProfile, 'drawdownStrategy' | 'partnerDrawdownStrategy' | 'drawdownPhases'>,
  age: number,
  isPartner: boolean = false
): DrawdownStrategy {
  if (profile.drawdownPhases?.enabled) {
    const phases = isPartner
      ? (profile.drawdownPhases.partnerPhases || [])
      : (profile.drawdownPhases.primaryPhases || []);
    const match = phases.find((p) => p.enabled !== false && age >= p.startAge && age <= p.endAge);
    if (match) return match.strategy;
  }
  return isPartner
    ? (profile.partnerDrawdownStrategy || profile.drawdownStrategy || 'isa_first')
    : (profile.drawdownStrategy || 'isa_first');
}

export function getPartnerPensionAccessAge(profile: UserProfile): number {
  return evaluateNmpaStatus(profile, true).accessAge;
}

export function getPartnerLumpSumTakeAge(profile: UserProfile): number {
  const accessAge = getPartnerPensionAccessAge(profile);
  if (profile.partnerLumpSumTiming === 'custom' && profile.partnerLumpSumCustomAge) {
    return Math.max(accessAge, profile.partnerLumpSumCustomAge);
  }
  return accessAge;
}

export function getPartnerLsaLimit(profile: UserProfile): number {
  if (profile.partnerLsaProtectionType === 'fixed_2014') return 375000;
  if (profile.partnerLsaProtectionType === 'fixed_2016') return 312500;
  if (profile.partnerLsaProtectionType === 'individual_2014') {
    if (profile.partnerCustomLsaAllowance !== undefined && profile.partnerCustomLsaAllowance !== null && !isNaN(profile.partnerCustomLsaAllowance) && profile.partnerCustomLsaAllowance >= 312500 && profile.partnerCustomLsaAllowance <= 375000) {
      return profile.partnerCustomLsaAllowance;
    }
    return 312500;
  }
  if (profile.partnerLsaProtectionType === 'individual_2016') {
    if (profile.partnerCustomLsaAllowance !== undefined && profile.partnerCustomLsaAllowance !== null && !isNaN(profile.partnerCustomLsaAllowance) && profile.partnerCustomLsaAllowance >= 268275 && profile.partnerCustomLsaAllowance <= 312500) {
      return profile.partnerCustomLsaAllowance;
    }
    return 280000;
  }
  if (profile.partnerLsaProtectionType === 'standard') return 268275;
  if (profile.partnerLsaProtectionType === 'custom') {
    if (profile.partnerCustomLsaAllowance !== undefined && profile.partnerCustomLsaAllowance !== null && !isNaN(profile.partnerCustomLsaAllowance) && profile.partnerCustomLsaAllowance >= 0) {
      return profile.partnerCustomLsaAllowance;
    }
    return 268275;
  }
  if (profile.partnerCustomLsaAllowance !== undefined && profile.partnerCustomLsaAllowance !== null && !isNaN(profile.partnerCustomLsaAllowance) && profile.partnerCustomLsaAllowance >= 0) {
    return profile.partnerCustomLsaAllowance;
  }
  return 268275;
}

export function getPartnerLsdbaLimit(profile: UserProfile): number {
  if (profile.partnerLsaProtectionType === 'fixed_2014') return 1_500_000;
  if (profile.partnerLsaProtectionType === 'fixed_2016') return 1_250_000;
  if (
    profile.partnerLsaProtectionType === 'individual_2014' ||
    profile.partnerLsaProtectionType === 'individual_2016' ||
    profile.partnerLsaProtectionType === 'custom'
  ) {
    return getPartnerLsaLimit(profile) * 4;
  }
  if (profile.partnerLsaProtectionType === 'standard') return LSDBA_STANDARD_LIMIT;
  if (
    profile.partnerCustomLsaAllowance !== undefined &&
    profile.partnerCustomLsaAllowance !== null &&
    !isNaN(profile.partnerCustomLsaAllowance) &&
    profile.partnerCustomLsaAllowance >= 0
  ) {
    return profile.partnerCustomLsaAllowance * 4;
  }
  return LSDBA_STANDARD_LIMIT;
}

export function calculatePartnerMaxPcls(pensionBalance: number, profile: UserProfile) {
  const lsaLimit = getPartnerLsaLimit(profile);
  const pclsPercent = profile.partnerPclsLumpSumPercent ?? 25;
  const uncappedPcls = pensionBalance * (pclsPercent / 100);

  // Sum active DB scheme tax-free lump sums for partner
  const dbLumpSum = (profile.dbPensions || [])
    .filter((p) => p.enabled && p.owner === 'partner')
    .reduce((acc, p) => acc + (p.taxFreeLumpSum || 0), 0);

  const remainingLsaForDc = Math.max(0, lsaLimit - dbLumpSum);
  const maxDcPcls = Math.min(uncappedPcls, remainingLsaForDc);

  const totalMaxTaxFreeCash = Math.min(uncappedPcls + dbLumpSum, lsaLimit);
  const isCappedByLsa = (uncappedPcls + dbLumpSum) > lsaLimit;

  return {
    maxTaxFreeCash: totalMaxTaxFreeCash,
    maxDcPcls,
    dbLumpSum,
    lsaLimit,
    remainingLsaForDc,
    pclsPercent,
    isCappedByLsa,
  };
}

export function getProjectedPensionAtTakeAge(
  profile: UserProfile,
  pots: InvestmentPots,
  takeAge: number,
  isPartner: boolean = false
): number {
  const currentAge = isPartner ? (profile.partnerCurrentAge || profile.currentAge || 35) : profile.currentAge;
  
  let pensionPot = isPartner
    ? ((profile.partnerPots?.workplacePensionBalance ?? profile.partnerWorkplacePensionBalance ?? 25000) +
       (profile.partnerPots?.sippBalance ?? profile.partnerSippBalance ?? 10000))
    : (pots.workplacePensionBalance + pots.sippBalance);

  if (currentAge >= takeAge) {
    return Math.round(pensionPot);
  }

  const overrides = profile.potReturnOverrides;
  const returnAccumulation = overrides?.enabled && overrides.workplacePensionReturn !== undefined && overrides.workplacePensionReturn !== null
    ? overrides.workplacePensionReturn / 100
    : (profile.expectedInvestmentReturn ?? 6.0) / 100;

  const targetRetireAge = getEffectiveRetirementAge(profile, isPartner);

  const activePots = isPartner
    ? (profile.partnerPots || {
        ...ZERO_POTS,
        workplacePensionBalance: profile.partnerWorkplacePensionBalance ?? 0,
        sippBalance: profile.partnerSippBalance ?? 0,
        stocksAndSharesIsaBalance: profile.partnerIsaBalance ?? 0,
      })
    : pots;
  const taxRes = isPartner 
    ? calculatePartnerUKTax(profile, activePots) 
    : calculateUKTax(profile, pots);
  const totalAnnualContrib = taxRes.regularPensionContributionsAnnual ?? taxRes.totalPensionContributionsAnnual;

  for (let age = currentAge; age < takeAge; age++) {
    const isRetired = age >= targetRetireAge;
    const yearOffset = age - currentAge;
    const calendarYear = new Date().getFullYear() + yearOffset;

    // Incorporate one-off / custom pension contributions for this year
    const activeOneOffs = (profile.oneOffContributions || []).filter((c) => c.enabled && c.frequency !== 'regular_monthly');
    activeOneOffs.forEach((contrib) => {
      const cOwner = contrib.owner || 'primary';
      if (cOwner === 'partner' && !profile.isCouplePlanning) return;

      let contribYear: number | undefined;
      if (contrib.date) {
        contribYear = parseInt(contrib.date.split('-')[0], 10);
      }
      if (contribYear !== undefined && !isNaN(contribYear) && contribYear === calendarYear) {
        const isMatchOwner = isPartner ? cOwner === 'partner' : cOwner === 'primary';
        if (isMatchOwner) {
          const gross = contrib.grossAmount || 0;
          if (gross > 0) {
            if (contrib.targetPot === 'workplace_pension') {
              pensionPot += gross;
            } else if (contrib.targetPot === 'sipp') {
              const sippGross = (contrib.sippContributionType === 'gross' || contrib.sippContributionType === 'employer') ? gross : gross * 1.25;
              pensionPot += sippGross;
            }
          }
        }
      }
    });

    // Incorporate pot transfers into SIPP / workplace pension
    const activeTransfers = (profile.potTransfers || []).filter((t) => t.enabled);
    activeTransfers.forEach((t) => {
      const srcOwner = t.owner || 'primary';
      const dstOwner = t.destinationOwner || srcOwner;
      if ((srcOwner === 'partner' || dstOwner === 'partner') && !profile.isCouplePlanning) return;

      let tYear: number | undefined;
      if (t.transferDate) {
        tYear = parseTransferTaxYear(t.transferDate);
      } else if (t.transferAge !== undefined && t.transferAge > 0) {
        tYear = new Date().getFullYear() + (t.transferAge - currentAge);
      }
      if (tYear !== undefined && tYear === calendarYear) {
        const isMatchDst = isPartner ? dstOwner === 'partner' : dstOwner === 'primary';
        const srcIsPension = t.sourcePot === 'sipp' || t.sourcePot === 'workplace_pension';
        if (isMatchDst && ((t.destinationPot as string) === 'sipp' || (t.destinationPot as string) === 'workplace_pension')) {
          const added = ((t.destinationPot as string) === 'sipp' && !srcIsPension) ? (t.amount || 0) * 1.25 : (t.amount || 0);
          pensionPot += added;
        }
      }
    });

    const contribThisYear = isRetired ? 0 : totalAnnualContrib;

    pensionPot = pensionPot * (1 + returnAccumulation) + contribThisYear * (1 + returnAccumulation / 2);
  }

  return Math.round(pensionPot);
}

export function getProjectedPensionAtAccessAge(
  profile: UserProfile,
  pots: InvestmentPots,
  annualPensionContributionTotal: number
): number {
  const pensionAccessAge = getPensionAccessAge(profile);
  let pensionPot = pots.workplacePensionBalance + pots.sippBalance;

  if (profile.currentAge >= pensionAccessAge) {
    return Math.round(pensionPot);
  }

  const returnAccumulation = (profile.expectedInvestmentReturn ?? 6.0) / 100;

  const retireAge = getEffectiveRetirementAge(profile, false);
  for (let age = profile.currentAge; age < pensionAccessAge; age++) {
    // Existing pot earns full year return; ongoing monthly contributions only occur pre-retirement
    const contribThisYr = age < retireAge ? annualPensionContributionTotal : 0;
    pensionPot = pensionPot * (1 + returnAccumulation) + contribThisYr * (1 + returnAccumulation / 2);
  }

  return Math.round(pensionPot);
}

export function isCurrentTaxYearContribution(
  c: { enabled?: boolean; date?: string; age?: number; startAge?: number },
  ownerCurrentAge?: number,
  currentEvalAge?: number,
  evalCalYear?: number
): boolean {
  if (!c.enabled) return false;

  const targetEvalAge = currentEvalAge;
  const targetCalYear = evalCalYear ?? new Date().getFullYear();

  // If age or startAge is set on a one-off contribution:
  const cAge = c.startAge ?? c.age;
  if (cAge !== undefined && cAge > 0) {
    if (targetEvalAge !== undefined) {
      return cAge === targetEvalAge;
    }
  }

  // If date is set:
  if (c.date && c.date.trim() !== '') {
    const parts = c.date.split('-');
    if (parts.length >= 3) {
      const year = parseInt(parts[0], 10);
      const month = parseInt(parts[1], 10);
      const day = parseInt(parts[2], 10);
      if (!isNaN(year) && !isNaN(month) && !isNaN(day)) {
        const contribTaxYearStartYear = (month > 4 || (month === 4 && day >= 6)) ? year : year - 1;
        return contribTaxYearStartYear === targetCalYear;
      }
    } else if (parts.length >= 1) {
      const year = parseInt(parts[0], 10);
      if (!isNaN(year)) {
        return year === targetCalYear;
      }
    }
  }

  // Fallback: if no date and no age, include only if targetEvalAge matches ownerCurrentAge
  if (targetEvalAge !== undefined && ownerCurrentAge !== undefined) {
    return targetEvalAge === ownerCurrentAge;
  }

  return true;
}

export function calculateStandardIncomeTax(grossSalary: number, taxRegion?: string): number {
  if (grossSalary <= 0) return 0;

  let pa = PERSONAL_ALLOWANCE;
  if (grossSalary > PA_TAPER_THRESHOLD) {
    const reduction = Math.min(PERSONAL_ALLOWANCE, (grossSalary - PA_TAPER_THRESHOLD) / 2);
    pa = PERSONAL_ALLOWANCE - reduction;
  }

  const taxable = Math.max(0, grossSalary - pa);
  if (taxable <= 0) return 0;

  if (taxRegion === 'scotland') {
    let tax = 0;
    let rem = taxable;
    const b1 = Math.min(rem, SCOT_STARTER_THRESHOLD);
    tax += b1 * SCOT_STARTER_RATE;
    rem -= b1;

    if (rem > 0) {
      const b2 = Math.min(rem, SCOT_BASIC_THRESHOLD - SCOT_STARTER_THRESHOLD);
      tax += b2 * SCOT_BASIC_RATE;
      rem -= b2;
    }
    if (rem > 0) {
      const b3 = Math.min(rem, SCOT_INTERMEDIATE_THRESHOLD - SCOT_BASIC_THRESHOLD);
      tax += b3 * SCOT_INTERMEDIATE_RATE;
      rem -= b3;
    }
    if (rem > 0) {
      const b4 = Math.min(rem, SCOT_HIGHER_THRESHOLD - SCOT_INTERMEDIATE_THRESHOLD);
      tax += b4 * SCOT_HIGHER_RATE;
      rem -= b4;
    }
    if (rem > 0) {
      const b5 = Math.min(rem, SCOT_ADVANCED_THRESHOLD - SCOT_HIGHER_THRESHOLD);
      tax += b5 * SCOT_ADVANCED_RATE;
      rem -= b5;
    }
    if (rem > 0) {
      tax += rem * SCOT_TOP_RATE;
    }
    return tax;
  } else {
    let tax = 0;
    const basicPortion = Math.min(taxable, RUK_BASIC_THRESHOLD);
    tax += basicPortion * RUK_BASIC_RATE;

    const remainingAfterBasic = taxable - basicPortion;
    if (remainingAfterBasic > 0) {
      const higherPortion = Math.min(remainingAfterBasic, RUK_ADDITIONAL_THRESHOLD - RUK_BASIC_THRESHOLD);
      tax += Math.max(0, higherPortion) * RUK_HIGHER_RATE;

      const additionalPortion = remainingAfterBasic - higherPortion;
      if (additionalPortion > 0) {
        tax += additionalPortion * RUK_ADDITIONAL_RATE;
      }
    }
    return tax;
  }
}

export interface IncomeAggregation {
  grossSalary: number;
  taxableFixedIncome: number;
  dbPensionIncome: number;
  statePensionIncome: number;
  nonInvestmentTaxableIncome: number;
  investmentIncome: number;
  totalTaxableIncome: number;
}

export function aggregateIncome(
  profile: UserProfile,
  isPartner: boolean = false,
  evalAge?: number
): IncomeAggregation {
  const ownerTarget = isPartner ? 'partner' : 'primary';
  const ownerCurrentAge = isPartner ? (profile.partnerCurrentAge ?? profile.currentAge) : profile.currentAge;
  const ownerRetireAge = getEffectiveRetirementAge(profile, isPartner);
  const currentEvalAge = evalAge ?? ownerCurrentAge;
  const isRetired = currentEvalAge >= ownerRetireAge;

  const grossSalary = isRetired ? 0 : (isPartner ? (profile.partnerGrossAnnualSalary ?? profile.grossAnnualSalary ?? 0) : (profile.grossAnnualSalary || 0));

  let taxableFixedIncome = 0;
  (profile.fixedIncomeStreams || []).forEach((stream) => {
    if (stream.enabled === false) return;
    const streamOwner = stream.owner || 'primary';
    if (streamOwner !== ownerTarget) return;
    if (stream.type !== 'taxable') return;
    const start = stream.startAge ?? 0;
    const end = stream.endAge ?? 100;
    if (currentEvalAge >= start && currentEvalAge <= end) {
      taxableFixedIncome += stream.annualAmount || 0;
    }
  });

  let dbPensionIncome = 0;
  (profile.dbPensions || []).forEach((db) => {
    if (db.enabled === false) return;
    const dbOwner = db.owner || 'primary';
    if (dbOwner !== ownerTarget) return;
    const startAge = db.startAge ?? 60;
    if (currentEvalAge >= startAge) {
      dbPensionIncome += db.annualIncome || 0;
    }
  });

  let statePensionIncome = 0;
  const includeSp = isPartner ? (profile.partnerIncludeStatePension !== false) : (profile.includeStatePension !== false);
  const deferralYears = isPartner ? (profile.partnerStatePensionDeferralYears || 0) : (profile.statePensionDeferralYears || 0);
  const deferralBoost = 1 + (0.058 * deferralYears);
  const spAge = (isPartner ? (profile.partnerStatePensionAge ?? 67) : (profile.statePensionAge ?? 67)) + deferralYears;
  if (includeSp && currentEvalAge >= spAge) {
    const rawSp = isPartner
      ? (profile.partnerStatePensionAmountAnnual ?? profile.partnerFullStatePensionAmount ?? STATE_PENSION_FULL_ANNUAL)
      : (profile.statePensionAmountAnnual ?? profile.fullStatePensionAmount ?? STATE_PENSION_FULL_ANNUAL);
    statePensionIncome = rawSp * deferralBoost;
  }

  const nonInvestmentTaxableIncome = grossSalary + taxableFixedIncome + dbPensionIncome + statePensionIncome;
  const investmentIncome = 0; // Explicitly excluded from threshold income taper
  const totalTaxableIncome = nonInvestmentTaxableIncome + investmentIncome;

  return {
    grossSalary,
    taxableFixedIncome,
    dbPensionIncome,
    statePensionIncome,
    nonInvestmentTaxableIncome,
    investmentIncome,
    totalTaxableIncome,
  };
}

export function calculateUKTax(
  profile: UserProfile,
  pots: InvestmentPots,
  isPartner: boolean = false,
  evalAge?: number
): TaxCalculationResult {
  // Process active contributions for selected owner
  const ownerTarget = isPartner ? 'partner' : 'primary';
  const ownerCurrentAge = isPartner ? (profile.partnerCurrentAge ?? profile.currentAge) : profile.currentAge;
  const ownerRetireAge = getEffectiveRetirementAge(profile, isPartner);
  const currentEvalAge = evalAge ?? ownerCurrentAge;
  const currentCalYear = new Date().getFullYear();
  const evalCalYear = currentCalYear + (currentEvalAge - ownerCurrentAge);

  const incomeAgg = aggregateIncome(profile, isPartner, evalAge);
  const grossSalary = incomeAgg.grossSalary;
  const gross = incomeAgg.nonInvestmentTaxableIncome;


  const activeContributions = (profile.oneOffContributions || []).filter((c) => {
    if (!c.enabled) return false;
    const cOwner = c.owner || 'primary';
    if (cOwner === 'partner' && !profile.isCouplePlanning) return false;
    return cOwner === ownerTarget;
  });

  let oneOffWorkplacePensionGross = 0;
  let oneOffSippGross = 0;
  let oneOffSippNet = 0;
  let oneOffEmployerSippAnnual = 0;
  let oneOffSsIsa = 0;
  let oneOffCashIsa = 0;
  let oneOffLisa = 0;
  let oneOffGia = 0;
  let oneOffCashSavings = 0;

  let regularWorkplaceEmployeeAnnual = 0;
  let regularEmployerMatchAnnual = 0;
  let regularSippNetAnnual = 0;
  let regularSippGrossAnnual = 0;
  let regularEmployerSippAnnual = 0;
  let regularSsIsaAnnual = 0;
  let regularCashIsaAnnual = 0;
  let regularLisaAnnual = 0;
  let regularGiaAnnual = 0;
  let regularCashSavingsAnnual = 0;

  activeContributions.forEach((c) => {
    const isRegular = c.frequency === 'regular_monthly';

    if (isRegular) {
      let startAge = c.startAge;
      if (startAge === undefined && c.date && c.date.trim() !== '') {
        const parts = c.date.split('-');
        if (parts.length >= 1) {
          const year = parseInt(parts[0], 10);
          if (!isNaN(year)) {
            startAge = ownerCurrentAge + (year - new Date().getFullYear());
          }
        }
      }
      const effectiveStartAge = startAge ?? ownerCurrentAge;
      const effectiveEndAge = c.endAge ?? ownerRetireAge;

      if (currentEvalAge >= effectiveStartAge && currentEvalAge <= effectiveEndAge && currentEvalAge < ownerRetireAge) {
        if (c.targetPot === 'workplace_pension') {
          if (c.workplaceContributionType === 'fixed') {
            regularWorkplaceEmployeeAnnual += (c.employeeMonthlyAmount ?? c.grossAmount ?? 0) * 12;
            regularEmployerMatchAnnual += (c.employerMonthlyAmount ?? 0) * 12;
          } else {
            regularWorkplaceEmployeeAnnual += grossSalary * ((c.employeePercent ?? 5) / 100);
            regularEmployerMatchAnnual += grossSalary * ((c.employerPercent ?? 3) / 100);
          }
        } else if (c.targetPot === 'sipp') {
          const rawAmt = (c.grossAmount || 0) * 12;
          if (c.sippContributionType === 'employer') {
            // Ltd Company / Employer direct gross SIPP: 0% personal RAS relief, £0 personal outlay, exempt from 100% salary cap, counts toward £60k AA
            regularEmployerSippAnnual += rawAmt;
          } else if (c.sippContributionType === 'gross') {
            regularSippGrossAnnual += rawAmt;
            regularSippNetAnnual += rawAmt * 0.8;
          } else {
            // Default: Net out of pocket paid by user, grossed up by +25%
            regularSippNetAnnual += rawAmt;
            regularSippGrossAnnual += rawAmt * 1.25;
          }
        } else if (c.targetPot === 'stocks_and_shares_isa') {
          regularSsIsaAnnual += (c.grossAmount || 0) * 12;
        } else if (c.targetPot === 'cash_isa') {
          regularCashIsaAnnual += (c.grossAmount || 0) * 12;
        } else if (c.targetPot === 'lisa') {
          regularLisaAnnual += (c.grossAmount || 0) * 12;
        } else if (c.targetPot === 'gia') {
          regularGiaAnnual += (c.grossAmount || 0) * 12;
        } else if (c.targetPot === 'cash_savings') {
          regularCashSavingsAnnual += (c.grossAmount || 0) * 12;
        }
      }
    } else {
      if (!isCurrentTaxYearContribution(c, ownerCurrentAge, currentEvalAge, evalCalYear)) return;
      const rawAmt = c.grossAmount || 0;
      if (rawAmt <= 0) return;
      switch (c.targetPot) {
        case 'workplace_pension':
          oneOffWorkplacePensionGross += rawAmt;
          break;
        case 'sipp':
          if (c.sippContributionType === 'employer') {
            // Ltd Company / Employer direct gross lump sum into SIPP
            oneOffEmployerSippAnnual += rawAmt;
          } else if (c.sippContributionType === 'gross') {
            oneOffSippGross += rawAmt;
            oneOffSippNet += rawAmt * 0.8;
          } else {
            // Net out of pocket, grossed up by +25%
            oneOffSippNet += rawAmt;
            oneOffSippGross += rawAmt * 1.25;
          }
          break;
        case 'stocks_and_shares_isa':
          oneOffSsIsa += rawAmt;
          break;
        case 'cash_isa':
          oneOffCashIsa += rawAmt;
          break;
        case 'lisa':
          oneOffLisa += rawAmt;
          break;
        case 'gia':
          oneOffGia += rawAmt;
          break;
        case 'cash_savings':
          oneOffCashSavings += rawAmt;
          break;
      }
    }
  });

  // Incorporate pot transfers for evaluated tax year
  // CRIT-04: Pension-source transfers (workplace_pension/sipp) are NEVER new contributions
  // (no tax relief, no AA, no ANI). ISA-to-ISA transfers never consume ISA allowance.
  // Only transfers from gia/cash_savings into pension/ISA count as new subscriptions,
  // and ALL pot transfers are funded from existing pots so they are excluded from netOutgoings.
  const isPensionPot = (p: string) => p === 'workplace_pension' || p === 'sipp';
  const isIsaPot = (p: string) => p === 'stocks_and_shares_isa' || p === 'cash_isa' || p === 'lisa';

  let transferWorkplacePensionGross = 0;
  let transferSippNet = 0;
  let transferSsIsa = 0;
  let transferCashIsa = 0;
  let transferLisa = 0;

  const activeTransfers = (profile.potTransfers || []).filter((t) => {
    if (!t.enabled) return false;
    const dstOwner = t.destinationOwner || t.owner || 'primary';
    if (dstOwner === 'partner' && !profile.isCouplePlanning) return false;
    return dstOwner === ownerTarget;
  });

  activeTransfers.forEach((t) => {
    let tYear: number | undefined;
    if (t.transferDate) {
      tYear = parseTransferTaxYear(t.transferDate);
    } else if (t.transferAge !== undefined && t.transferAge > 0) {
      tYear = currentCalYear + (t.transferAge - ownerCurrentAge);
    }

    if (tYear !== undefined && !isNaN(tYear) && tYear === evalCalYear) {
      const rawAmt = t.amount || 0;
      if (rawAmt <= 0) return;

      // Ignore pension-source transfers completely (no tax relief, no AA, no ANI)
      if (isPensionPot(t.sourcePot)) return;
      // Ignore ISA-to-ISA transfers completely (do not consume ISA allowance)
      if (isIsaPot(t.sourcePot) && isIsaPot(t.destinationPot)) return;

      // Only gia / cash_savings -> pension / ISA count as new subscriptions
      const isTaxableCashSource = t.sourcePot === 'gia' || t.sourcePot === 'cash_savings';
      if (!isTaxableCashSource) return;

      switch (t.destinationPot) {
        case 'workplace_pension':
          oneOffWorkplacePensionGross += rawAmt;
          transferWorkplacePensionGross += rawAmt;
          break;
        case 'sipp':
          // Net transfer into SIPP grossed up by +25% (£19,000 net -> £23,750 gross in SIPP)
          oneOffSippNet += rawAmt;
          oneOffSippGross += rawAmt * 1.25;
          transferSippNet += rawAmt;
          break;
        case 'stocks_and_shares_isa':
          oneOffSsIsa += rawAmt;
          transferSsIsa += rawAmt;
          break;
        case 'cash_isa':
          oneOffCashIsa += rawAmt;
          transferCashIsa += rawAmt;
          break;
        case 'lisa':
          oneOffLisa += rawAmt;
          transferLisa += rawAmt;
          break;
      }
    }
  });

  const totalOneOffPensionGross = oneOffWorkplacePensionGross + oneOffSippGross + oneOffEmployerSippAnnual;
  const totalOneOffIsaGross = oneOffSsIsa + oneOffCashIsa + oneOffLisa;

  // Check which pots have active regular monthly contributions defined in profile.oneOffContributions
  const isPotActiveInContributions = (targetPot: string) => {
    return activeContributions.some((c) => {
      if (c.frequency !== 'regular_monthly' || c.targetPot !== targetPot) return false;
      let startAge = c.startAge;
      if (startAge === undefined && c.date && c.date.trim() !== '') {
        const parts = c.date.split('-');
        if (parts.length >= 1) {
          const year = parseInt(parts[0], 10);
          if (!isNaN(year)) startAge = ownerCurrentAge + (year - new Date().getFullYear());
        }
      }
      const effectiveStartAge = startAge ?? ownerCurrentAge;
      const effectiveEndAge = c.endAge ?? ownerRetireAge;
      return currentEvalAge >= effectiveStartAge && currentEvalAge <= effectiveEndAge && currentEvalAge < ownerRetireAge;
    });
  };

  const hasWorkplaceInActive = isPotActiveInContributions('workplace_pension');

  let workplaceEmployeeAnnual = regularWorkplaceEmployeeAnnual;
  let employerMatchAnnual = regularEmployerMatchAnnual;

  if (!hasWorkplaceInActive && currentEvalAge < ownerRetireAge) {
    if (pots.workplacePensionMonthlyEmployeeType === 'percent') {
      workplaceEmployeeAnnual += grossSalary * ((pots.workplacePensionMonthlyEmployee || 0) / 100);
    } else {
      workplaceEmployeeAnnual += (pots.workplacePensionMonthlyEmployee || 0) * 12;
    }
    employerMatchAnnual += grossSalary * ((pots.employerMatchPercentage || 0) / 100);
  } else if (hasWorkplaceInActive && currentEvalAge < ownerRetireAge && pots.workplacePensionMonthlyEmployeeType === 'fixed' && (pots.workplacePensionMonthlyEmployee || 0) > 0) {
    // If active workplace contribution exists in oneOffContributions, but pots also has a fixed employee contribution (e.g. from solver increase), include it
    workplaceEmployeeAnnual += (pots.workplacePensionMonthlyEmployee || 0) * 12;
  }

  // Include baseline pot monthly contributions if pre-retirement (and add to any active regular contributions)
  if (currentEvalAge < ownerRetireAge) {
    const rawBaselineSippAnnual = (pots.sippMonthlyContribution || 0) * 12;
    if (pots.sippContributionType === 'employer') {
      regularEmployerSippAnnual += rawBaselineSippAnnual;
    } else if (pots.sippContributionType === 'gross') {
      regularSippGrossAnnual += rawBaselineSippAnnual;
      regularSippNetAnnual += rawBaselineSippAnnual * 0.8;
    } else {
      regularSippNetAnnual += rawBaselineSippAnnual;
      regularSippGrossAnnual += rawBaselineSippAnnual * 1.25;
    }
    regularSsIsaAnnual += (pots.stocksAndSharesIsaMonthlyContribution || 0) * 12;
    regularCashIsaAnnual += (pots.cashIsaMonthlyContribution || 0) * 12;
    if (currentEvalAge < 50) {
      regularLisaAnnual += (pots.lisaMonthlyContribution || 0) * 12;
    }
    regularGiaAnnual += (pots.giaMonthlyContribution || 0) * 12;
    regularCashSavingsAnnual += (pots.cashSavingsMonthlyContribution || 0) * 12;
  }

  // Fold Ltd Company / Employer direct SIPP contributions into employerMatchAnnual so they:
  // - Count 100% gross toward pot growth, £60k Annual Allowance & Adjusted Income
  // - Do NOT deduct from personal take-home pay or generate personal RAS/higher-rate relief
  // - Are EXEMPT from the 100% relevant UK earnings cap (HMRC Finance Act 2004)
  employerMatchAnnual += regularEmployerSippAnnual + oneOffEmployerSippAnnual;

  const sippNetAnnual = regularSippNetAnnual + oneOffSippNet;
  const grossSippAnnual = regularSippGrossAnnual + oneOffSippGross;

  // Calculate ISA & LISA annual contributions with priority apportionment:
  // 1. Cap LISA at lisaLimit (£4,000) and ignore LISA contributions at age >= 50 (overflow to GIA).
  // 2. Regular ISA contributions take priority up to isaLimit (regular overflow -> regularGiaAnnual).
  // 3. One-off/transfer ISA subscriptions use remaining allowance (overflow -> oneOffIsaOverflowToGiaAnnual).
  const isaLimit = profile.customTaxBands?.enabled
    ? (profile.customTaxBands.isaAnnualAllowance ?? ISA_ANNUAL_LIMIT)
    : ISA_ANNUAL_LIMIT;
  const lisaLimit = profile.customTaxBands?.enabled
    ? (profile.customTaxBands.lisaAnnualAllowance ?? LISA_ANNUAL_LIMIT)
    : LISA_ANNUAL_LIMIT;
  const lisaEligibleAge = currentEvalAge < LISA_MAX_CONTRIBUTION_AGE;

  let oneOffIsaOverflowToGiaAnnual = 0;

  if (!lisaEligibleAge) {
    // At age >= 50, no new LISA contributions are permitted; route to GIA overflow
    if (regularLisaAnnual > 0) {
      regularGiaAnnual += regularLisaAnnual;
      regularLisaAnnual = 0;
    }
    if (oneOffLisa > 0) {
      oneOffIsaOverflowToGiaAnnual += oneOffLisa;
      oneOffLisa = 0;
    }
  } else {
    // Cap regular LISA at lisaLimit first
    const regularLisaExcess = Math.max(0, regularLisaAnnual - lisaLimit);
    if (regularLisaExcess > 0) {
      regularLisaAnnual = lisaLimit;
      regularGiaAnnual += regularLisaExcess;
    }
    // Cap one-off/transfer LISA at remaining LISA allowance
    const remainingLisaForOneOffs = Math.max(0, lisaLimit - regularLisaAnnual);
    const oneOffLisaExcess = Math.max(0, oneOffLisa - remainingLisaForOneOffs);
    if (oneOffLisaExcess > 0) {
      oneOffLisa = remainingLisaForOneOffs;
      oneOffIsaOverflowToGiaAnnual += oneOffLisaExcess;
    }
  }

  // Regular ISA contributions take priority up to isaLimit
  let regularIsaTotal = regularSsIsaAnnual + regularCashIsaAnnual + regularLisaAnnual;
  if (regularIsaTotal > isaLimit) {
    const regularIsaExcess = regularIsaTotal - isaLimit;
    regularGiaAnnual += regularIsaExcess;
    const regScale = isaLimit / regularIsaTotal;
    regularSsIsaAnnual *= regScale;
    regularCashIsaAnnual *= regScale;
    regularLisaAnnual *= regScale;
    regularIsaTotal = regularSsIsaAnnual + regularCashIsaAnnual + regularLisaAnnual;
  }

  const isaAllowanceRemainingForOneOffs = Math.max(0, isaLimit - regularIsaTotal);

  // One-off & transfer ISA subscriptions use remaining ISA allowance; overflow goes to oneOffIsaOverflowToGiaAnnual
  const oneOffIsaRawTotal = oneOffSsIsa + oneOffCashIsa + oneOffLisa;
  if (oneOffIsaRawTotal > isaAllowanceRemainingForOneOffs) {
    const oneOffIsaExcess = oneOffIsaRawTotal - isaAllowanceRemainingForOneOffs;
    oneOffIsaOverflowToGiaAnnual += oneOffIsaExcess;
    if (isaAllowanceRemainingForOneOffs > 0 && oneOffIsaRawTotal > 0) {
      const oneOffScale = isaAllowanceRemainingForOneOffs / oneOffIsaRawTotal;
      oneOffSsIsa *= oneOffScale;
      oneOffCashIsa *= oneOffScale;
      oneOffLisa *= oneOffScale;
    } else {
      oneOffSsIsa = 0;
      oneOffCashIsa = 0;
      oneOffLisa = 0;
    }
  }

  const ssIsaAnnual = regularSsIsaAnnual + oneOffSsIsa;
  const cashIsaAnnual = regularCashIsaAnnual + oneOffCashIsa;
  const lisaAnnual = regularLisaAnnual + oneOffLisa;
  const totalIsaAnnual = ssIsaAnnual + cashIsaAnnual + lisaAnnual;
  const giaAnnual = regularGiaAnnual + oneOffGia + oneOffIsaOverflowToGiaAnnual;
  const cashSavingsAnnual = regularCashSavingsAnnual + oneOffCashSavings;

  // SI 2017/466: HMRC prohibits opening a new Lifetime ISA from age 40 onwards.
  // If the member is currently age 40-49 with £0 existing LISA balance and configures LISA contributions,
  // warn them and do not award a phantom 25% government bonus.
  const cannotOpenNewLisa =
    ownerCurrentAge >= LISA_MAX_OPENING_AGE &&
    currentEvalAge < LISA_MAX_CONTRIBUTION_AGE &&
    (pots.lisaBalance || 0) <= 0 &&
    lisaAnnual > 0;
  const lisaOpeningAgeWarning = cannotOpenNewLisa
    ? `HMRC Lifetime ISA Opening Rule (SI 2017/466): You cannot open a new Lifetime ISA from age ${LISA_MAX_OPENING_AGE} onwards. With a £0 existing LISA balance at age ${ownerCurrentAge}, no 25% government bonus applies unless you already hold a LISA opened before age 40.`
    : undefined;
  const lisaBonusAnnual = lisaEligibleAge && !cannotOpenNewLisa ? Math.min(lisaAnnual, lisaLimit) * 0.25 : 0;

  let effectiveGross = gross;
  let salarySacrificeNicSavedEmployee = 0;
  let salarySacrificeNicSavedEmployer = 0;

  // Total workplace pension employee gross contribution including one-off
  const totalWorkplacePensionGross = workplaceEmployeeAnnual + oneOffWorkplacePensionGross;

  // NI relief on salary sacrifice (exclude non-salary pot transfers from GIA/Cash, and cap at grossSalary)
  const niReliefEligibleSacrifice = profile.pensionContributionMethod === 'salary_sacrifice'
    ? Math.min(grossSalary, Math.max(0, totalWorkplacePensionGross - transferWorkplacePensionGross))
    : 0;

  // Statutory Class 1 Employee NI ceases at State Pension Age (SSCBA 1992 s.6(3))
  const ownerStatePensionAge = isPartner
    ? (profile.partnerStatePensionAge ?? 67)
    : (profile.statePensionAge ?? 67);
  const isAtOrOverSpaForNi = currentEvalAge >= ownerStatePensionAge;

  // Handle Salary Sacrifice
  let employerNiRebateRegularAnnual = 0;
  if (profile.pensionContributionMethod === 'salary_sacrifice') {
    effectiveGross = Math.max(0, gross - niReliefEligibleSacrifice);
    
    // Calculate NI savings on salary sacrificed (0 if at or over State Pension Age)
    if (!isAtOrOverSpaForNi) {
      const niOnGross = calculateStandardNI(grossSalary);
      const niOnGrossAfterSacrifice = calculateStandardNI(Math.max(0, grossSalary - niReliefEligibleSacrifice));
      salarySacrificeNicSavedEmployee = Math.max(0, niOnGross - niOnGrossAfterSacrifice);
    }

    const empNiRate = profile.employerNiRate ?? EMPLOYER_NI_RATE;
    const EMPLOYER_NI_SECONDARY_THRESHOLD = 5_000; // UK 2025/26 & 2026/27 Employer NI Secondary Threshold
    const empNiBefore = Math.max(0, grossSalary - EMPLOYER_NI_SECONDARY_THRESHOLD) * empNiRate;
    const empNiAfter = Math.max(0, Math.max(0, grossSalary - niReliefEligibleSacrifice) - EMPLOYER_NI_SECONDARY_THRESHOLD) * empNiRate;
    salarySacrificeNicSavedEmployer = Math.max(0, empNiBefore - empNiAfter);

    const passThroughPct = Math.max(
      0,
      Math.min(
        100,
        (isPartner
          ? (profile.partnerEmployerNiPassThroughPercent ?? profile.employerNiPassThroughPercent)
          : profile.employerNiPassThroughPercent) || 0
      )
    );
    if (passThroughPct > 0) {
      const totalRebate = salarySacrificeNicSavedEmployer * (passThroughPct / 100);
      const regularEmpNiAfter = Math.max(0, Math.max(0, grossSalary - Math.min(grossSalary, workplaceEmployeeAnnual)) - EMPLOYER_NI_SECONDARY_THRESHOLD) * empNiRate;
      const regularEmpNiSaved = Math.max(0, empNiBefore - regularEmpNiAfter);
      employerNiRebateRegularAnnual = regularEmpNiSaved * (passThroughPct / 100);
      employerMatchAnnual += totalRebate;
    }
  }

  const totalEmployeePensionGross = totalWorkplacePensionGross + grossSippAnnual;
  const totalPensionContributionsAnnual = totalEmployeePensionGross + employerMatchAnnual;

  // FA 2004 s.190 Relevant UK Earnings Cap on Personal Pension Tax Relief:
  // Personal contributions eligible for income tax relief (20% RAS basic-rate top-up, band extension, and net-pay)
  // are strictly capped at 100% of relevant UK earnings (minimum £3,600 gross basic-rate floor for non/low earners).
  // Under salary sacrifice, workplace contributions are employer contributions (uncapped by relevant earnings,
  // subject only to Annual Allowance), so post-sacrifice salary caps any personal SIPP contributions.
  const postSacrificeSalary = profile.pensionContributionMethod === 'salary_sacrifice'
    ? Math.max(0, grossSalary - niReliefEligibleSacrifice)
    : grossSalary;
  const eligibleEarnings = Math.max(3600, postSacrificeSalary);

  let relievableWorkplaceNetPayGross = 0;
  let relievableSippGross = 0;
  let relievableRasGross = 0;

  if (profile.pensionContributionMethod === 'salary_sacrifice') {
    relievableWorkplaceNetPayGross = niReliefEligibleSacrifice; // Employer contribution via sacrifice (capped at grossSalary, excluding pot transfers)
    const excessWorkplacePersonalGross = Math.max(0, totalWorkplacePensionGross - niReliefEligibleSacrifice);
    const relievableExcessWorkplace = Math.min(excessWorkplacePersonalGross, eligibleEarnings);
    const remainingEarningsForSipp = Math.max(0, eligibleEarnings - relievableExcessWorkplace);
    relievableSippGross = Math.min(grossSippAnnual, remainingEarningsForSipp);
    relievableRasGross = relievableExcessWorkplace + relievableSippGross;
  } else if (profile.pensionContributionMethod === 'net_pay') {
    relievableWorkplaceNetPayGross = Math.min(totalWorkplacePensionGross, eligibleEarnings);
    const remainingEarningsForSipp = Math.max(0, eligibleEarnings - relievableWorkplaceNetPayGross);
    relievableSippGross = Math.min(grossSippAnnual, remainingEarningsForSipp);
    relievableRasGross = relievableSippGross;
  } else {
    // relief_at_source: both workplace employee and SIPP are personal RAS contributions capped at eligibleEarnings
    relievableRasGross = Math.min(totalWorkplacePensionGross + grossSippAnnual, eligibleEarnings);
    const relievableWorkplaceRas = Math.min(totalWorkplacePensionGross, relievableRasGross);
    relievableSippGross = Math.max(0, relievableRasGross - relievableWorkplaceRas);
  }

  // Adjusted Net Income for Personal Allowance Tapering
  // ANI = Taxable Income - Relievable Personal Pension Contributions (capped at FA 2004 s.190 relevant UK earnings)
  const isNetPayOrSacrifice = profile.pensionContributionMethod === 'salary_sacrifice' || profile.pensionContributionMethod === 'net_pay';
  const taxableIncomeBase = isNetPayOrSacrifice ? Math.max(0, gross - relievableWorkplaceNetPayGross) : gross;
  const grossPensionReliefAtSourceToDeduct = relievableRasGross;
  
  const adjustedNetIncome = Math.max(0, taxableIncomeBase - grossPensionReliefAtSourceToDeduct);

  // Extract Custom Tax Bands with fallbacks to global constants
  const cb = profile.customTaxBands;
  const cEnabled = Boolean(cb?.enabled);
  const paBase = cEnabled && cb?.personalAllowance != null ? cb.personalAllowance : PERSONAL_ALLOWANCE;
  const paTaperThresh = cEnabled && cb?.paTaperThreshold != null ? cb.paTaperThreshold : PA_TAPER_THRESHOLD;
  const paTaperCeiling = paTaperThresh + (paBase * 2);

  // Personal Allowance Taper (reduced by £1 for every £2 over paTaperThresh)
  let personalAllowance = paBase;
  if (adjustedNetIncome > paTaperThresh) {
    const reduction = Math.min(paBase, (adjustedNetIncome - paTaperThresh) / 2);
    personalAllowance = paBase - reduction;
  }

  // Marriage Allowance Logic (M9)
  let marriageAllowanceTaxCredit = 0;
  if (profile.isCouplePlanning && profile.enableMarriageAllowance) {
    // For the person currently being evaluated, use their simulated adjustedNetIncome.
    // For the other spouse, compute aggregated taxable income at matching age (not salary-only).
    const partnerAgeDiff = (profile.partnerCurrentAge ?? profile.currentAge) - profile.currentAge;
    const priIncome = !isPartner
      ? adjustedNetIncome
      : (profile._primaryGrossAnnualSalaryForMA ?? aggregateIncome(profile, false, currentEvalAge).nonInvestmentTaxableIncome);
    const partIncome = isPartner
      ? adjustedNetIncome
      : aggregateIncome(profile, true, currentEvalAge + partnerAgeDiff).nonInvestmentTaxableIncome;
    
    const priTaxRegion = isPartner ? (profile._primaryTaxRegionForMA || profile.taxRegion) : profile.taxRegion;
    const priIsScot = priTaxRegion === 'scotland';
    const partIsScot = (profile.partnerTaxRegion || priTaxRegion) === 'scotland';
    
    // Limits
    const priReceiverLimit = paBase + (priIsScot ? SCOT_INTERMEDIATE_THRESHOLD : RUK_BASIC_THRESHOLD);
    const partReceiverLimit = paBase + (partIsScot ? SCOT_INTERMEDIATE_THRESHOLD : RUK_BASIC_THRESHOLD);

    const isPriGiver = priIncome <= paBase && partIncome > paBase && partIncome <= partReceiverLimit;
    const isPartGiver = partIncome <= paBase && priIncome > paBase && priIncome <= priReceiverLimit;

    if (isPartner && isPartGiver) {
      personalAllowance = Math.max(0, personalAllowance - 1260);
    } else if (!isPartner && isPriGiver) {
      personalAllowance = Math.max(0, personalAllowance - 1260);
    } else if (isPartner && isPriGiver) {
      marriageAllowanceTaxCredit = 252;
    } else if (!isPartner && isPartGiver) {
      marriageAllowanceTaxCredit = 252;
    }
  }

  // Check 60% Tax Trap (paTaperThresh < ANI < paTaperCeiling)
  const is60PercentTaxTrap = taxableIncomeBase > paTaperThresh && adjustedNetIncome > paTaperThresh && adjustedNetIncome < paTaperCeiling;
  const taxTrapAmountInBracket = is60PercentTaxTrap
    ? Math.min(adjustedNetIncome - paTaperThresh, paBase * 2)
    : 0;
  
  // Recommended contribution to clear 60% tax trap
  const recommendedTaxTrapPensionContribution = is60PercentTaxTrap
    ? adjustedNetIncome - paTaperThresh
    : 0;

  const grossRasToExtendBand = relievableRasGross;

  const scotStarterThresh = cEnabled && cb?.scotStarterThreshold != null ? cb.scotStarterThreshold : SCOT_STARTER_THRESHOLD;
  const scotBasicThresh = cEnabled && cb?.scotBasicThreshold != null ? cb.scotBasicThreshold : SCOT_BASIC_THRESHOLD;
  const scotIntThresh = cEnabled && cb?.scotIntermediateThreshold != null ? cb.scotIntermediateThreshold : SCOT_INTERMEDIATE_THRESHOLD;
  const scotHigherThresh = cEnabled && cb?.scotHigherThreshold != null ? cb.scotHigherThreshold : SCOT_HIGHER_THRESHOLD;
  const scotAdvThresh = cEnabled && cb?.scotAdvancedThreshold != null ? cb.scotAdvancedThreshold : SCOT_ADVANCED_THRESHOLD;

  const scotStarterRate = cEnabled && cb?.scotStarterRatePercent != null ? cb.scotStarterRatePercent / 100 : SCOT_STARTER_RATE;
  const scotBasicRate = cEnabled && cb?.scotBasicRatePercent != null ? cb.scotBasicRatePercent / 100 : SCOT_BASIC_RATE;
  const scotIntRate = cEnabled && cb?.scotIntermediateRatePercent != null ? cb.scotIntermediateRatePercent / 100 : SCOT_INTERMEDIATE_RATE;
  const scotHigherRate = cEnabled && cb?.scotHigherRatePercent != null ? cb.scotHigherRatePercent / 100 : SCOT_HIGHER_RATE;
  const scotAdvRate = cEnabled && cb?.scotAdvancedRatePercent != null ? cb.scotAdvancedRatePercent / 100 : SCOT_ADVANCED_RATE;
  const scotTopRate = cEnabled && cb?.scotTopRatePercent != null ? cb.scotTopRatePercent / 100 : SCOT_TOP_RATE;

  const rukBasicThresh = cEnabled && cb?.basicRateThreshold != null ? cb.basicRateThreshold : RUK_BASIC_THRESHOLD;
  const rukAddThresh = cEnabled && cb?.higherRateThreshold != null ? cb.higherRateThreshold : RUK_ADDITIONAL_THRESHOLD;

  const rukBasicRate = cEnabled && cb?.basicRatePercent != null ? cb.basicRatePercent / 100 : RUK_BASIC_RATE;
  const rukHigherRate = cEnabled && cb?.higherRatePercent != null ? cb.higherRatePercent / 100 : RUK_HIGHER_RATE;
  const rukAddRate = cEnabled && cb?.additionalRatePercent != null ? cb.additionalRatePercent / 100 : RUK_ADDITIONAL_RATE;

  // Calculate Income Tax
  let totalIncomeTax = 0;
  let marginalTaxRate = 20;

  const taxable = Math.max(0, taxableIncomeBase - personalAllowance);

  if (profile.taxRegion === 'scotland') {
    if (taxable <= 0) {
      totalIncomeTax = 0;
      marginalTaxRate = 0;
    } else {
      let rem = taxable;
      const b1 = Math.min(rem, scotStarterThresh);
      totalIncomeTax += b1 * scotStarterRate;
      rem -= b1;

      if (rem > 0) {
        // Basic band is NOT extended by RAS in Scotland (ITA 2007 s.192(4) extends the Intermediate Rate band)
        const b2 = Math.min(rem, scotBasicThresh - scotStarterThresh);
        totalIncomeTax += b2 * scotBasicRate;
        rem -= b2;
      }
      if (rem > 0) {
        // Intermediate Rate band extended by gross RAS contributions (ITA 2007 s.192(4))
        const b3 = Math.min(rem, (scotIntThresh - scotBasicThresh) + grossRasToExtendBand);
        totalIncomeTax += b3 * scotIntRate;
        rem -= b3;
      }
      if (rem > 0) {
        const b4 = Math.min(rem, scotHigherThresh - scotIntThresh);
        totalIncomeTax += b4 * scotHigherRate;
        rem -= b4;
      }
      if (rem > 0) {
        // Advanced Rate band
        const b5 = Math.min(rem, scotAdvThresh - scotHigherThresh);
        totalIncomeTax += b5 * scotAdvRate;
        rem -= b5;
      }
      if (rem > 0) {
        totalIncomeTax += rem * scotTopRate;
      }

      // Scottish Top Rate starts when taxable income > Advanced Threshold
      if (taxable > (scotAdvThresh + grossRasToExtendBand)) marginalTaxRate = scotTopRate * 100;
      else if (is60PercentTaxTrap) marginalTaxRate = (scotAdvRate * 100) * 1.5; // 67.5% PA clawback
      else if (taxable > (scotHigherThresh + grossRasToExtendBand)) marginalTaxRate = scotAdvRate * 100;
      else if (taxable > (scotIntThresh + grossRasToExtendBand)) marginalTaxRate = scotHigherRate * 100;
      else if (taxable > scotBasicThresh) marginalTaxRate = scotIntRate * 100;
      else if (taxable > scotStarterThresh) marginalTaxRate = scotBasicRate * 100;
      else marginalTaxRate = scotStarterRate * 100;
    }
  } else {
    // Rest of UK (England, NI, Wales)
    const basicRateBandWidth = rukBasicThresh + grossRasToExtendBand;

    if (taxable <= 0) {
      totalIncomeTax = 0;
      marginalTaxRate = 0;
    } else {
      const basicPortion = Math.min(taxable, basicRateBandWidth);
      totalIncomeTax += basicPortion * rukBasicRate;

      const remainingAfterBasic = taxable - basicPortion;
      if (remainingAfterBasic > 0) {
        const higherPortion = Math.min(remainingAfterBasic, rukAddThresh - rukBasicThresh);
        totalIncomeTax += Math.max(0, higherPortion) * rukHigherRate;

        const additionalPortion = remainingAfterBasic - higherPortion;
        if (additionalPortion > 0) {
          totalIncomeTax += additionalPortion * rukAddRate;
        }
      }

      if (taxable > (basicRateBandWidth + (rukAddThresh - rukBasicThresh))) marginalTaxRate = rukAddRate * 100;
      else if (is60PercentTaxTrap) marginalTaxRate = (rukHigherRate * 100) * 1.5; // 60% effective
      else if (taxable > basicRateBandWidth) marginalTaxRate = rukHigherRate * 100;
      else marginalTaxRate = rukBasicRate * 100;
    }
  }

  totalIncomeTax = Math.max(0, totalIncomeTax - marriageAllowanceTaxCredit);

  // Calculate National Insurance
  // Salary sacrifice reduces employee gross salary for National Insurance purposes.
  // Employee Class 1 NI = 0 once age >= ownerStatePensionAge (SSCBA 1992 s.6(3)).
  const niTaxableIncome = profile.pensionContributionMethod === 'salary_sacrifice'
    ? Math.max(0, grossSalary - niReliefEligibleSacrifice)
    : grossSalary;
  const totalNationalInsurance = isAtOrOverSpaForNi ? 0 : calculateStandardNI(niTaxableIncome);

  // Net Take-Home Pay
  const grossPayAfterSalarySacrifice = effectiveGross;
  const netPayBeforeOutgoings = grossPayAfterSalarySacrifice - totalIncomeTax - totalNationalInsurance;

  // Deduct employee workplace pension contribution for net_pay (100%) and relief_at_source (80% net).
  // Exclude ALL pot transfers from netOutgoings because transfers are funded from existing pots, not salary.
  const nonTransferWorkplaceEmployee = workplaceEmployeeAnnual + Math.max(0, oneOffWorkplacePensionGross - transferWorkplacePensionGross);
  const workplaceNetOutgoings = profile.pensionContributionMethod === 'net_pay'
    ? nonTransferWorkplaceEmployee
    : profile.pensionContributionMethod === 'relief_at_source'
      ? nonTransferWorkplaceEmployee * 0.80
      : 0;
  const totalTransferIsaRaw = transferSsIsa + transferCashIsa + transferLisa;
  const nonTransferSippNet = Math.max(0, sippNetAnnual - transferSippNet);
  const nonTransferIsaAndGia = Math.max(0, (totalIsaAnnual + giaAnnual) - totalTransferIsaRaw);

  const netOutgoings = workplaceNetOutgoings + nonTransferSippNet + nonTransferIsaAndGia + cashSavingsAnnual;
  const netTakeHomePay = Math.max(0, netPayBeforeOutgoings - netOutgoings);

  // Total Pension Tax Relief Gained across all channels (honours customTaxBands)
  const isScottishRegion = profile.taxRegion === 'scotland';
  const taxWithoutPension = computeIncomeTaxOnAmount(gross, isScottishRegion, profile.customTaxBands).tax;
  const totalIncomeTaxSaved = Math.max(0, taxWithoutPension - totalIncomeTax);

  let pensionBasicRateTaxRelief = 0;
  let pensionHigherRateTaxReliefClaimable = 0;
  let totalPensionTaxRelief = 0;

  if (profile.pensionContributionMethod === 'relief_at_source') {
    pensionBasicRateTaxRelief = relievableRasGross * 0.20;
    // Under Relief at Source, 20% basic-rate relief is claimed by the provider from HMRC rather than reducing PAYE tax,
    // so totalIncomeTaxSaved (band extension + PA taper restoration) is strictly the higher/additional-rate relief claimable.
    pensionHigherRateTaxReliefClaimable = Math.max(0, totalIncomeTaxSaved);
    totalPensionTaxRelief = pensionBasicRateTaxRelief + pensionHigherRateTaxReliefClaimable;
  } else if (profile.pensionContributionMethod === 'salary_sacrifice') {
    const taxWithoutWorkplace = computeIncomeTaxOnAmount(Math.max(0, gross - relievableWorkplaceNetPayGross), isScottishRegion, profile.customTaxBands).tax;
    const workplaceIncomeTaxSaved = Math.max(0, taxWithoutPension - taxWithoutWorkplace);
    pensionBasicRateTaxRelief = relievableSippGross * 0.20;
    const sippTaxSaved = Math.max(0, totalIncomeTaxSaved - workplaceIncomeTaxSaved);
    pensionHigherRateTaxReliefClaimable = Math.max(0, sippTaxSaved);
    totalPensionTaxRelief = workplaceIncomeTaxSaved + salarySacrificeNicSavedEmployee + pensionBasicRateTaxRelief + pensionHigherRateTaxReliefClaimable;
  } else {
    // net_pay
    const taxWithoutWorkplace = computeIncomeTaxOnAmount(Math.max(0, gross - relievableWorkplaceNetPayGross), isScottishRegion, profile.customTaxBands).tax;
    const workplaceIncomeTaxSaved = Math.max(0, taxWithoutPension - taxWithoutWorkplace);
    pensionBasicRateTaxRelief = relievableSippGross * 0.20;
    const sippTaxSaved = Math.max(0, totalIncomeTaxSaved - workplaceIncomeTaxSaved);
    pensionHigherRateTaxReliefClaimable = Math.max(0, sippTaxSaved);
    totalPensionTaxRelief = workplaceIncomeTaxSaved + pensionBasicRateTaxRelief + pensionHigherRateTaxReliefClaimable;
  }

  // Allowances & Pension Cap Checks (postSacrificeSalary & eligibleEarnings computed above per FA 2004 s.190)

  // Threshold Income Test (£200,000): Under FA 2004 s.228ZA(5), post-8 July 2015 salary sacrifice
  // does NOT reduce Threshold Income; only non-salary-sacrifice member contributions & personal SIPP do.
  const thresholdWorkplaceDeduction = profile.pensionContributionMethod === 'salary_sacrifice'
    ? 0
    : totalWorkplacePensionGross;
  const thresholdIncome = Math.max(0, gross - thresholdWorkplaceDeduction - grossSippAnnual);
  
  // Adjusted Income Test (£260,000): Threshold Income plus all employer/member pension contributions.
  // HMRC rule: SIPP contributions (grossSippAnnual) reduce threshold income but must be added back
  // to adjustedIncome - member pension contributions must NOT reduce Adjusted Income.
  // Under salary sacrifice, totalWorkplacePensionGross is already inside gross/thresholdIncome, so avoid double-counting.
  const adjustedIncome = thresholdIncome + thresholdWorkplaceDeduction + grossSippAnnual + employerMatchAnnual;

  const hasTriggeredMpaa = isPartner ? profile.partnerHasTriggeredMpaa : profile.hasTriggeredMpaa;
  const carryForward = isPartner ? (profile.partnerCarryForwardAllowance || 0) : (profile.carryForwardAllowance || 0);

  const basePensionAnnualAllowance = profile.customTaxBands?.enabled
    ? (profile.customTaxBands.pensionAnnualAllowance ?? PENSION_ANNUAL_ALLOWANCE)
    : PENSION_ANNUAL_ALLOWANCE;

  let pensionAnnualAllowanceLimit = hasTriggeredMpaa ? MPAA_LIMIT : (basePensionAnnualAllowance + carryForward);
  let isTaperedAnnualAllowance = false;
  let taperedReduction = 0;

  // Annual Allowance Tapering: Applies ONLY IF Threshold Income > £200,000 AND Adjusted Income > £260,000 AND user has NOT triggered MPAA
  if (!hasTriggeredMpaa && thresholdIncome > 200000 && adjustedIncome > 260000) {
    isTaperedAnnualAllowance = true;
    const maxReduction = Math.max(0, basePensionAnnualAllowance - 10000);
    taperedReduction = Math.min(maxReduction, Math.floor((adjustedIncome - 260000) / 2));
    pensionAnnualAllowanceLimit = Math.max(10000, basePensionAnnualAllowance - taperedReduction) + carryForward;
  }

  const pensionAnnualAllowanceUsed = totalPensionContributionsAnnual;
  const pensionAnnualAllowanceRemaining = Math.max(0, pensionAnnualAllowanceLimit - pensionAnnualAllowanceUsed);
  
  // HMRC Rule: Employer contributions are NOT capped by 100% of the employee's relevant UK earnings.
  // ONLY employee/personal contributions are capped by 100% of earnings. Both share the AA.
  // Under salary sacrifice, the employee's contribution is treated as an employer contribution.
  const eligibleEmployeePensionGross = profile.pensionContributionMethod === 'salary_sacrifice'
    ? (Math.max(0, totalWorkplacePensionGross - niReliefEligibleSacrifice) + grossSippAnnual)
    : totalEmployeePensionGross;
  const exceedsEligibleIncome = eligibleEmployeePensionGross > eligibleEarnings;
  const actualPensionAllowance = pensionAnnualAllowanceLimit;
  const actualPensionAllowanceRemaining = pensionAnnualAllowanceRemaining;
  const exceedsAnnualAllowanceOnly = pensionAnnualAllowanceUsed > pensionAnnualAllowanceLimit && !exceedsEligibleIncome;

  // HMRC Annual Allowance & MPAA Tax Charge Calculation (Finance Act 2004 s.227)
  const excessPensionContributions = Math.max(0, pensionAnnualAllowanceUsed - pensionAnnualAllowanceLimit);
  let annualAllowanceCharge = 0;
  if (excessPensionContributions > 0) {
    const computeSliceTax = (slice: number): number => {
      if (slice <= 0) return 0;
      if (profile.taxRegion === 'scotland') {
        let taxAcc = 0;
        let rem = slice;
        const b1 = Math.min(rem, scotStarterThresh);
        taxAcc += b1 * scotStarterRate;
        rem -= b1;
        if (rem > 0) {
          const b2 = Math.min(rem, scotBasicThresh - scotStarterThresh);
          taxAcc += b2 * scotBasicRate;
          rem -= b2;
        }
        if (rem > 0) {
          const b3 = Math.min(rem, (scotIntThresh - scotBasicThresh) + grossRasToExtendBand);
          taxAcc += b3 * scotIntRate;
          rem -= b3;
        }
        if (rem > 0) {
          const b4 = Math.min(rem, scotHigherThresh - scotIntThresh);
          taxAcc += b4 * scotHigherRate;
          rem -= b4;
        }
        if (rem > 0) {
          const b5 = Math.min(rem, scotAdvThresh - scotHigherThresh);
          taxAcc += b5 * scotAdvRate;
          rem -= b5;
        }
        if (rem > 0) {
          taxAcc += rem * scotTopRate;
        }
        return taxAcc;
      } else {
        let taxAcc = 0;
        const basicWidth = rukBasicThresh + grossRasToExtendBand;
        const basicPart = Math.min(slice, basicWidth);
        taxAcc += basicPart * rukBasicRate;
        const remAfterBasic = slice - basicPart;
        if (remAfterBasic > 0) {
          const higherPart = Math.min(remAfterBasic, Math.max(0, rukAddThresh - rukBasicThresh));
          taxAcc += higherPart * rukHigherRate;
          const addPart = remAfterBasic - higherPart;
          if (addPart > 0) {
            taxAcc += addPart * rukAddRate;
          }
        }
        return taxAcc;
      }
    };
    annualAllowanceCharge = Math.round(
      Math.max(0, computeSliceTax(taxable + excessPensionContributions) - computeSliceTax(taxable))
    );
  }

  const isaAllowanceLimit = profile.customTaxBands?.enabled
    ? (profile.customTaxBands.isaAnnualAllowance ?? ISA_ANNUAL_LIMIT)
    : ISA_ANNUAL_LIMIT;
  const isaAllowanceUsed = totalIsaAnnual;
  const isaAllowanceRemaining = Math.max(0, isaAllowanceLimit - isaAllowanceUsed);

  const lisaAllowanceLimit = profile.customTaxBands?.enabled 
    ? (profile.customTaxBands.lisaAnnualAllowance ?? LISA_ANNUAL_LIMIT)
    : LISA_ANNUAL_LIMIT;
  const lisaAllowanceUsed = lisaAnnual;

  // PCLS, LSA, LSDBA & NMPA calculations
  const totalCurrentPension = pots.workplacePensionBalance + pots.sippBalance;
  // Use regular pension contributions for ongoing annual projections (including any salary sacrifice employer NI pass-through & Ltd Co direct SIPP)
  const annualPensionContributionTotal = workplaceEmployeeAnnual + (regularEmployerMatchAnnual + regularEmployerSippAnnual + employerNiRebateRegularAnnual + (!hasWorkplaceInActive && currentEvalAge < ownerRetireAge ? grossSalary * ((pots.employerMatchPercentage || 0) / 100) : 0)) + regularSippGrossAnnual;
  const projectedPensionAtAccessAge = getProjectedPensionAtAccessAge(profile, pots, annualPensionContributionTotal);
  const { maxTaxFreeCash: maxTaxFreeCashCurrentBalance } = isPartner
    ? calculatePartnerMaxPcls(totalCurrentPension, profile)
    : calculateMaxPcls(totalCurrentPension, profile);
  const { maxTaxFreeCash: maxTaxFreeCashAtAccessAge } = isPartner
    ? calculatePartnerMaxPcls(projectedPensionAtAccessAge, profile)
    : calculateMaxPcls(projectedPensionAtAccessAge, profile);
  const lsaLimit = isPartner && profile.partnerLsaProtectionType ? getPartnerLsaLimit(profile) : getLsaLimit(profile);
  const lsdbaLimit = isPartner && profile.partnerLsaProtectionType ? getPartnerLsdbaLimit(profile) : getLsdbaLimit(profile);
  const nmpaStatus = evaluateNmpaStatus(profile, isPartner);
  const pensionAccessAge = nmpaStatus.accessAge;
  const nmpaTransitionalWarning = nmpaStatus.transitionalWarning;
  const isNmpaRestricted = pensionAccessAge === 57;
  const isRetirementBeforeAccessAge = getEffectiveRetirementAge(profile, isPartner) < pensionAccessAge;

  // HMRC PCLS Recycling Rule Check (FA 2004 Sch 29 para 3A & HMRC PTM133810)
  // Evaluates upfront PCLS, phased PCLS tranches (12m cumulative), and UFPLS (annual tax-free > £7,500)
  // against 5-tax-year cumulative contribution increases (2 yrs prior + PCLS year + 2 yrs post),
  // including both one-off top-ups/transfers and step-ups in regular monthly pension contributions.
  // Routine pre-existing workplace/SIPP contributions continuing unchanged from normal salary are exempt (PTM133800).
  const activeMode = isPartner ? (profile.partnerCrystallisationMode ?? profile.crystallisationMode) : profile.crystallisationMode;
  const takeLumpAtStart = isPartner ? (profile.partnerTakeLumpSumAtStart ?? false) : (profile.takeLumpSumAtStart ?? false);
  const isUpfrontPcls = activeMode === 'upfront' || takeLumpAtStart;
  const isPhasedPcls = activeMode === 'phased_tranches';
  const isUfplsMode = activeMode === 'ufpls' && !takeLumpAtStart;

  const resolveContribAge = (c: { startAge?: number; date?: string }): number | undefined => {
    if (c.startAge !== undefined && c.startAge > 0) return c.startAge;
    if (c.date && c.date.trim() !== '') {
      const parts = c.date.trim().split('-');
      if (parts.length >= 3) {
        const y = parseInt(parts[0], 10);
        const m = parseInt(parts[1], 10);
        const d = parseInt(parts[2], 10);
        if (!isNaN(y) && !isNaN(m) && !isNaN(d)) {
          const taxYearStart = (m > 4 || (m === 4 && d >= 6)) ? y : y - 1;
          return ownerCurrentAge + (taxYearStart - currentCalYear);
        }
      } else if (parts.length >= 1) {
        const y = parseInt(parts[0], 10);
        if (!isNaN(y)) return ownerCurrentAge + (y - currentCalYear);
      }
    }
    return undefined;
  };

  const getPensionItemAnnualGross = (c: (typeof activeContributions)[number]): number => {
    if (c.targetPot !== 'workplace_pension' && c.targetPot !== 'sipp') return 0;
    if (c.frequency === 'regular_monthly') {
      if (c.targetPot === 'workplace_pension') {
        if (c.workplaceContributionType === 'fixed') {
          return ((c.employeeMonthlyAmount ?? c.grossAmount ?? 0) + (c.employerMonthlyAmount ?? 0)) * 12;
        }
        return grossSalary * (((c.employeePercent ?? 5) + (c.employerPercent ?? 3)) / 100);
      }
      const rawAnnual = (c.grossAmount || 0) * 12;
      return (c.sippContributionType === 'gross' || c.sippContributionType === 'employer') ? rawAnnual : rawAnnual * 1.25;
    }
    const rawAmt = c.grossAmount || 0;
    if (c.targetPot === 'sipp') {
      return (c.sippContributionType === 'gross' || c.sippContributionType === 'employer') ? rawAmt : rawAmt * 1.25;
    }
    return rawAmt;
  };

  const compute5YearContributionIncrease = (pclsAge: number): number => {
    const windowStart = pclsAge - 2;
    const windowEnd = pclsAge + 2;
    let cumulativeIncrease = 0;

    // 1. One-off pension contributions inside [pclsAge - 2, pclsAge + 2]
    for (const c of activeContributions) {
      if (c.frequency === 'regular_monthly') continue;
      if (c.targetPot !== 'workplace_pension' && c.targetPot !== 'sipp') continue;
      const cAge = resolveContribAge(c);
      const grossAmt = getPensionItemAnnualGross(c);
      if (grossAmt <= 0) continue;
      if (cAge !== undefined) {
        if (cAge >= windowStart && cAge <= windowEnd) {
          cumulativeIncrease += grossAmt;
        }
      } else if (evalAge === undefined || Math.abs(currentEvalAge - pclsAge) <= 2) {
        // Undated one-off contribution in current planning snapshot
        cumulativeIncrease += grossAmt;
      }
    }

    // 2. Taxable-pot transfers (GIA / Cash) into Pension inside [pclsAge - 2, pclsAge + 2]
    for (const t of activeTransfers) {
      if (t.sourcePot !== 'gia' && t.sourcePot !== 'cash_savings') continue;
      if (t.destinationPot !== 'workplace_pension' && t.destinationPot !== 'sipp') continue;
      const rawAmt = t.amount || 0;
      if (rawAmt <= 0) continue;
      let tAge: number | undefined;
      if (t.transferAge !== undefined && t.transferAge > 0) {
        tAge = t.transferAge;
      } else if (t.transferDate) {
        const tYear = parseTransferTaxYear(t.transferDate);
        if (tYear !== undefined && !isNaN(tYear)) {
          tAge = ownerCurrentAge + (tYear - currentCalYear);
        }
      }
      if (tAge !== undefined && tAge >= windowStart && tAge <= windowEnd) {
        cumulativeIncrease += t.destinationPot === 'sipp' ? rawAmt * 1.25 : rawAmt;
      }
    }

    // 3. Step-ups in regular monthly pension contributions starting or increasing within [pclsAge - 2, pclsAge + 2]
    const regularPensionItems = activeContributions.filter(
      (c) => c.frequency === 'regular_monthly' && (c.targetPot === 'workplace_pension' || c.targetPot === 'sipp')
    );
    if (regularPensionItems.length > 0) {
      const regularTotalAtAge = (yrAge: number): number => {
        if (yrAge >= ownerRetireAge) return 0;
        let sum = 0;
        for (const c of regularPensionItems) {
          const sAge = resolveContribAge(c) ?? ownerCurrentAge;
          const eAge = c.endAge ?? ownerRetireAge;
          if (yrAge >= sAge && yrAge <= eAge) {
            sum += getPensionItemAnnualGross(c);
          }
        }
        return sum;
      };
      // Baseline is the pre-window routine regular pension contribution rate at pclsAge - 3
      const baselineAge = pclsAge - 3;
      const baselineRegular = baselineAge >= 0 ? regularTotalAtAge(baselineAge) : 0;
      for (let yrAge = windowStart; yrAge <= windowEnd; yrAge++) {
        if (yrAge < ownerCurrentAge) continue;
        const yrTotal = regularTotalAtAge(yrAge);
        if (yrTotal > baselineRegular) {
          cumulativeIncrease += (yrTotal - baselineRegular);
        }
      }
    }

    return Math.round(cumulativeIncrease);
  };

  interface PclsCandidateEvent {
    pclsAge: number;
    pclsAmount: number;
    modeLabel: string;
  }

  const pclsCandidates: PclsCandidateEvent[] = [];

  if (isUpfrontPcls) {
    const takeAgeForRecycling = isPartner ? getPartnerLumpSumTakeAge(profile) : getLumpSumTakeAge(profile);
    const pclsVal = Math.round(maxTaxFreeCashCurrentBalance);
    if (pclsVal > PCLS_RECYCLING_THRESHOLD) {
      pclsCandidates.push({ pclsAge: takeAgeForRecycling, pclsAmount: pclsVal, modeLabel: 'upfront PCLS' });
    }
  }

  if (isPhasedPcls) {
    const ownerTranches = (
      (isPartner && profile.partnerCrystallisationTranches && profile.partnerCrystallisationTranches.length > 0)
        ? profile.partnerCrystallisationTranches
        : (profile.crystallisationTranches || [])
    ).filter((t) => t.enabled !== false && (isPartner ? t.owner === 'partner' : (t.owner || 'primary') !== 'partner'));

    const pclsByAge = new Map<number, number>();
    const defaultPclsPct = (isPartner ? profile.partnerPclsLumpSumPercent : profile.pclsLumpSumPercent) ?? 25;
    for (const tranche of ownerTranches) {
      const annualTranchePcls = Math.round((tranche.amount || 0) * ((tranche.pclsPercent ?? defaultPclsPct) / 100));
      if (annualTranchePcls <= 0) continue;
      if (tranche.frequency === 'recurring') {
        const endAge = tranche.endAge ?? Math.max(tranche.age, ownerRetireAge + 5);
        for (let a = tranche.age; a <= endAge; a++) {
          pclsByAge.set(a, Math.min(lsaLimit, (pclsByAge.get(a) || 0) + annualTranchePcls));
        }
      } else {
        pclsByAge.set(tranche.age, Math.min(lsaLimit, (pclsByAge.get(tranche.age) || 0) + annualTranchePcls));
      }
    }
    pclsByAge.forEach((pclsVal, ageKey) => {
      if (pclsVal > PCLS_RECYCLING_THRESHOLD) {
        pclsCandidates.push({ pclsAge: ageKey, pclsAmount: pclsVal, modeLabel: 'phased PCLS tranche' });
      }
    });
  }

  if (isUfplsMode) {
    const ufplsStartAge = Math.max(pensionAccessAge, ownerRetireAge);
    const annualIncomeTarget = profile.isCouplePlanning
      ? (profile.targetRetirementIncomeAnnual || 0) * 0.5
      : (profile.targetRetirementIncomeAnnual || 0);
    const availablePensionForUfpls = Math.max(totalCurrentPension, projectedPensionAtAccessAge);
    const estimatedAnnualUfplsTaxFree = Math.round(
      Math.min(annualIncomeTarget, availablePensionForUfpls) * 0.25
    );
    if (estimatedAnnualUfplsTaxFree > PCLS_RECYCLING_THRESHOLD) {
      pclsCandidates.push({
        pclsAge: ufplsStartAge,
        pclsAmount: estimatedAnnualUfplsTaxFree,
        modeLabel: 'UFPLS tax-free lump sum',
      });
    }
  }

  let isPclsRecyclingRisk = false;
  let pclsRecyclingDetails: { pclsAmount: number; annualContributions: number; threshold: number; recyclingReason: string } | undefined = undefined;

  for (const candidate of pclsCandidates) {
    const inWindow = evalAge === undefined || Math.abs(currentEvalAge - candidate.pclsAge) <= 2;
    if (!inWindow) continue;
    const recyclingThreshold = Math.round(candidate.pclsAmount * PCLS_RECYCLING_PERCENTAGE);
    const windowed5YearIncrease = compute5YearContributionIncrease(candidate.pclsAge);
    const cumulative5YearIncrease =
      evalAge === undefined
        ? Math.max(windowed5YearIncrease, Math.round(totalOneOffPensionGross))
        : windowed5YearIncrease;
    if (cumulative5YearIncrease > recyclingThreshold) {
      isPclsRecyclingRisk = true;
      pclsRecyclingDetails = {
        pclsAmount: candidate.pclsAmount,
        annualContributions: cumulative5YearIncrease,
        threshold: recyclingThreshold,
        recyclingReason: `HMRC Schedule 29 (FA 2004 / PTM133810) flags a potential PCLS recycling risk around age ${candidate.pclsAge} (${candidate.modeLabel} of £${candidate.pclsAmount.toLocaleString()}): cumulative 5-tax-year pension contribution increases (2 years prior + PCLS year + 2 years post) total £${cumulative5YearIncrease.toLocaleString()}, exceeding 30% of the tax-free lump sum (£${recyclingThreshold.toLocaleString()}). Routine pre-existing salary contributions are exempt, but lump-sum top-ups or stepped-up regular contributions can trigger unauthorised payment charges up to 55%.`,
      };
      break;
    }
  }

  // Personal Savings Allowance (PSA) & Savings Interest Tax Calculation
  // Respect potReturnOverrides?.enabled and do NOT double-count RAS (use taxableIncomeBase - PA with grossRasToExtendBand).
  const cashSavingsRate = ((profile.potReturnOverrides?.enabled ? (profile.potReturnOverrides.cashSavingsReturn ?? 3.5) : 3.5) / 100);
  const savingsInterestEarned = Math.round((pots.cashSavingsBalance || 0) * cashSavingsRate);
  const postAllowanceNonSavings = Math.max(0, taxableIncomeBase - personalAllowance);
  const unusedPersonalAllowance = Math.max(0, personalAllowance - taxableIncomeBase);
  const psaResult = calculatePSAAndSavingsTax(
    postAllowanceNonSavings,
    savingsInterestEarned,
    profile.taxRegion === 'scotland',
    postAllowanceNonSavings,
    unusedPersonalAllowance,
    grossRasToExtendBand
  );

  return {
    grossIncome: gross,
    effectiveGrossIncomeAfterSacrifice: effectiveGross,
    personalAllowance,
    adjustedNetIncome,
    totalIncomeTax,
    totalNationalInsurance,
    netTakeHomePay,
    marginalTaxRate,
    totalPensionContributionsAnnual,
    regularPensionContributionsAnnual: annualPensionContributionTotal,
    employeePensionContributionsAnnual: totalWorkplacePensionGross + sippNetAnnual,
    employerPensionContributionsAnnual: employerMatchAnnual,
    pensionBasicRateTaxRelief,
    pensionHigherRateTaxReliefClaimable,
    totalPensionTaxRelief,
    salarySacrificeNicSavedEmployee,
    annualAllowanceCharge,
    salarySacrificeNicSavedEmployer,
    totalIsaContributionsAnnual: totalIsaAnnual,
    regularIsaContributionsAnnual: regularSsIsaAnnual + regularCashIsaAnnual + regularLisaAnnual,
    regularSsIsaContributionsAnnual: regularSsIsaAnnual,
    regularCashIsaContributionsAnnual: regularCashIsaAnnual,
    regularLisaContributionsAnnual: regularLisaAnnual,
    lisaGovernmentBonusAnnual: lisaBonusAnnual,
    lisaAllowanceRemaining: Math.max(0, lisaAllowanceLimit - lisaAnnual),
    totalCashGiaContributionsAnnual: giaAnnual + cashSavingsAnnual,
    regularCashGiaContributionsAnnual: regularGiaAnnual + regularCashSavingsAnnual,
    regularGiaContributionsAnnual: regularGiaAnnual,
    regularCashSavingsContributionsAnnual: regularCashSavingsAnnual,
    is60PercentTaxTrap,
    taxTrapAmountInBracket,
    recommendedTaxTrapPensionContribution,
    oneOffPensionContributionsGross: totalOneOffPensionGross,
    oneOffIsaContributionsGross: totalOneOffIsaGross,
    eligibleEarnings,
    pensionAnnualAllowanceUsed,
    pensionAnnualAllowanceLimit,
    thresholdIncome: Math.round(thresholdIncome),
    adjustedIncome: Math.round(adjustedIncome),
    isTaperedAnnualAllowance,
    taperedReduction: Math.round(taperedReduction),
    actualPensionAllowance,
    pensionAnnualAllowanceRemaining,
    actualPensionAllowanceRemaining,
    exceedsEligibleIncome,
    exceedsAnnualAllowanceOnly,
    isaAllowanceUsed,
    isaAllowanceLimit,
    isaAllowanceRemaining,
    isaAllowanceRemainingForOneOffs,
    oneOffIsaOverflowToGiaAnnual,
    lisaAllowanceUsed,
    lisaAllowanceLimit,
    maxTaxFreeCashCurrentBalance: Math.round(maxTaxFreeCashCurrentBalance),
    projectedPensionAtAccessAge,
    maxTaxFreeCashAtAccessAge: Math.round(maxTaxFreeCashAtAccessAge),
    lsaLimit,
    lsdbaLimit,
    pensionAccessAge,
    isNmpaRestricted,
    isRetirementBeforeAccessAge,
    nmpaTransitionalWarning,
    lisaOpeningAgeWarning,
    isPclsRecyclingRisk,
    pclsRecyclingDetails,
    savingsInterestEarned,
    personalSavingsAllowance: psaResult.personalSavingsAllowance,
    taxableSavingsInterest: psaResult.taxableSavingsInterest,
    savingsInterestTax: psaResult.savingsInterestTax,
    savingsInterestTaxRate: psaResult.savingsInterestTaxRate,
  };
}

/**
 * Calculates Personal Savings Allowance (PSA) and Tax on Savings Interest based on taxpayer's income tax band.
 * - Basic Rate Taxpayer (<= £50,270): £1,000 allowance, 20% tax on excess
 * - Higher Rate Taxpayer (£50,271 - £125,140): £500 allowance, 40%/42% tax on excess
 * - Additional Rate Taxpayer (> £125,140): £0 allowance, 45%/48% tax on excess
 */
export function calculatePSAAndSavingsTax(
  taxableIncome: number,
  grossInterestEarned: number,
  isScottish: boolean = false,
  nonSavingsEarnedIncome?: number,
  unusedPersonalAllowance: number = 0,
  grossRasToExtendBand: number = 0
): {
  personalSavingsAllowance: number;
  startingRateForSavingsUsed: number;
  taxableSavingsInterest: number;
  savingsInterestTax: number;
  savingsInterestTaxRate: number;
  taxBandLabel: 'Basic Rate' | 'Higher Rate' | 'Additional Rate';
} {
  let personalSavingsAllowance = 1000;
  let savingsInterestTaxRate = 0;
  let taxBandLabel: 'Basic Rate' | 'Higher Rate' | 'Additional Rate' = 'Basic Rate';

  // Savings interest tax is NOT devolved to Scotland. Always use UK-wide rates and thresholds.
  // `taxableIncome` represents post-Personal-Allowance non-savings taxable income.
  const thresholdBasic = RUK_BASIC_THRESHOLD + grossRasToExtendBand;
  const additionalThreshold = RUK_ADDITIONAL_THRESHOLD + grossRasToExtendBand;
  const totalTaxableIncome = Math.max(0, taxableIncome) + Math.max(0, grossInterestEarned - unusedPersonalAllowance);

  if (totalTaxableIncome > additionalThreshold) {
    personalSavingsAllowance = 0;
    taxBandLabel = 'Additional Rate';
  } else if (totalTaxableIncome > thresholdBasic) {
    personalSavingsAllowance = 500;
    taxBandLabel = 'Higher Rate';
  } else {
    personalSavingsAllowance = 1000;
    taxBandLabel = 'Basic Rate';
  }

  // 0% Starting Rate for Savings (up to £5,000 reduced by £1 per £1 of post-PA non-savings income)
  const earnedIncAbovePA = Math.max(0, nonSavingsEarnedIncome !== undefined ? nonSavingsEarnedIncome : taxableIncome);
  const startingRateAllowance = Math.max(0, 5000 - earnedIncAbovePA);
  const interestAfterPA = Math.max(0, grossInterestEarned - unusedPersonalAllowance);
  const startingRateForSavingsUsed = Math.min(interestAfterPA, startingRateAllowance);

  const interestAfterStartingRate = Math.max(0, interestAfterPA - startingRateForSavingsUsed);
  const taxableSavingsInterest = Math.max(0, interestAfterStartingRate - personalSavingsAllowance);

  // Band the taxable savings interest
  let remainingInterest = taxableSavingsInterest;
  let savingsInterestTax = 0;
  let currentIncome = Math.max(0, taxableIncome) + startingRateForSavingsUsed + Math.min(interestAfterStartingRate, personalSavingsAllowance);

  // Basic Rate Band (20%)
  if (currentIncome < thresholdBasic && remainingInterest > 0) {
    const spaceInBasic = thresholdBasic - currentIncome;
    const amountInBasic = Math.min(spaceInBasic, remainingInterest);
    savingsInterestTax += amountInBasic * 0.20;
    remainingInterest -= amountInBasic;
    currentIncome += amountInBasic;
  }

  // Higher Rate Band (40%)
  if (currentIncome < additionalThreshold && remainingInterest > 0) {
    const spaceInHigher = additionalThreshold - currentIncome;
    const amountInHigher = Math.min(spaceInHigher, remainingInterest);
    savingsInterestTax += amountInHigher * 0.40;
    remainingInterest -= amountInHigher;
    currentIncome += amountInHigher;
  }

  // Additional Rate Band (45%)
  if (remainingInterest > 0) {
    savingsInterestTax += remainingInterest * 0.45;
  }

  savingsInterestTax = Math.round(savingsInterestTax);
  savingsInterestTaxRate = taxableSavingsInterest > 0 ? savingsInterestTax / taxableSavingsInterest : 0;

  return {
    personalSavingsAllowance,
    startingRateForSavingsUsed,
    taxableSavingsInterest,
    savingsInterestTax,
    savingsInterestTaxRate,
    taxBandLabel,
  };
}

export function calculatePartnerUKTax(
  profile: UserProfile,
  customPartnerPots?: InvestmentPots,
  evalAge?: number
): TaxCalculationResult {
  const partnerPotsInput = customPartnerPots || profile.partnerPots;
  const partnerFallback = profile.isCouplePlanning ? DEFAULT_PARTNER_POTS : ZERO_POTS;
  const pots = sanitizePots(
    partnerPotsInput,
    partnerPotsInput
      ? ZERO_POTS
      : {
          ...partnerFallback,
          workplacePensionBalance: profile.partnerWorkplacePensionBalance ?? partnerFallback.workplacePensionBalance,
          sippBalance: profile.partnerSippBalance ?? partnerFallback.sippBalance,
          stocksAndSharesIsaBalance: profile.partnerIsaBalance ?? partnerFallback.stocksAndSharesIsaBalance,
        }
  );

  const partnerAge = profile.partnerCurrentAge || profile.currentAge || 35;
  const partnerBirthYear = new Date().getFullYear() - partnerAge;
  const partnerEvalAge = evalAge ?? partnerAge;
  const matchingPrimaryEvalAge = partnerEvalAge - (partnerAge - profile.currentAge);
  const primaryAggIncomeForMA = aggregateIncome(profile, false, matchingPrimaryEvalAge).nonInvestmentTaxableIncome;

  const partnerProfile: UserProfile = {
    ...profile,
    _primaryGrossAnnualSalaryForMA: primaryAggIncomeForMA,
    _primaryTaxRegionForMA: profile.taxRegion,
    name: profile.partnerName || 'Partner',
    grossAnnualSalary: profile.partnerGrossAnnualSalary ?? 35000,
    taxRegion: profile.partnerTaxRegion || profile.taxRegion,
    pensionContributionMethod: profile.partnerPensionContributionMethod || profile.pensionContributionMethod,
    currentAge: partnerAge,
    targetRetirementAge: profile.partnerTargetRetirementAge ?? 60,
    targetRetirementDate: profile.partnerTargetRetirementDate,
    targetRetirementInputMode: profile.partnerTargetRetirementInputMode,
    dateOfBirth: profile.partnerDateOfBirth || `${partnerBirthYear}-06-15`,
    pensionAccessAge: profile.partnerPensionAccessAge,
    protectedPensionAccessAge: profile.partnerProtectedPensionAccessAge,
    hasProtectedPensionAge55: profile.partnerHasProtectedPensionAge55,
    pclsLumpSumPercent: profile.partnerPclsLumpSumPercent ?? 25,
    takeLumpSumAtStart: profile.partnerTakeLumpSumAtStart ?? false,
    crystallisationMode: profile.partnerCrystallisationMode ?? profile.crystallisationMode,
    crystallisationTranches: profile.partnerCrystallisationTranches,
    lumpSumTargetPot: profile.partnerLumpSumTargetPot,
    lumpSumSplits: profile.partnerLumpSumSplits,
    lumpSumTiming: profile.partnerLumpSumTiming ?? 'access_age',
    lumpSumCustomAge: profile.partnerLumpSumCustomAge,
    lsaProtectionType: profile.partnerLsaProtectionType ?? 'standard',
    customLsaAllowance: profile.partnerCustomLsaAllowance,
    drawdownStrategy: profile.partnerDrawdownStrategy || profile.drawdownStrategy,
    incomeProductOption: profile.partnerIncomeProductOption || profile.incomeProductOption,
    employerNiPassThroughPercent: profile.partnerEmployerNiPassThroughPercent ?? profile.employerNiPassThroughPercent,
    employerNiRate: profile.partnerEmployerNiRate ?? profile.employerNiRate,
    hasTriggeredMpaa: profile.partnerHasTriggeredMpaa ?? false,
    carryForwardAllowance: profile.partnerCarryForwardAllowance,
    giltLadderConfig: profile.partnerGiltLadderConfig,
  };

  return calculateUKTax(partnerProfile, pots, true, evalAge);
}

/**
 * Calculates UK Dividend Tax for 2026/27 tax year.
 * - Dividend Allowance: £500
 * - Basic Rate: 10.75%
 * - Higher Rate: 35.75%
 * - Additional Rate: 39.35%
 */
export function calculateDividendTax(
  taxableIncome: number,
  grossDividendIncome: number,
  _isScottish: boolean = false, // Dividend tax is UK-wide and not devolved to Scotland
  grossRasToExtendBand: number = 0,
  unusedPersonalAllowance: number = 0
): {
  dividendAllowance: number;
  taxableDividendIncome: number;
  dividendTax: number;
  dividendTaxRate: number;
} {
  const dividendAllowance = 500;
  const dividendAfterPA = Math.max(0, grossDividendIncome - unusedPersonalAllowance);
  const taxableDividendIncome = Math.max(0, dividendAfterPA - dividendAllowance);
  if (taxableDividendIncome <= 0) {
    return { dividendAllowance, taxableDividendIncome: 0, dividendTax: 0, dividendTaxRate: 0 };
  }

  // Dividend tax is NOT devolved to Scotland. Always use UK-wide basic rate ceiling.
  const basicRateCeiling = 37700 + grossRasToExtendBand;
  const additionalRateThreshold = 125140 + grossRasToExtendBand;

  let remainingDividend = taxableDividendIncome;
  let dividendTax = 0;
  let currentIncome = Math.max(0, taxableIncome) + Math.min(dividendAfterPA, dividendAllowance);

  // Basic Rate Band (10.75% from April 2026)
  if (currentIncome < basicRateCeiling && remainingDividend > 0) {
    const spaceInBasic = basicRateCeiling - currentIncome;
    const amountInBasic = Math.min(spaceInBasic, remainingDividend);
    dividendTax += amountInBasic * 0.1075;
    remainingDividend -= amountInBasic;
    currentIncome += amountInBasic;
  }

  // Higher Rate Band (35.75% from April 2026)
  if (currentIncome < additionalRateThreshold && remainingDividend > 0) {
    const spaceInHigher = additionalRateThreshold - currentIncome;
    const amountInHigher = Math.min(spaceInHigher, remainingDividend);
    dividendTax += amountInHigher * 0.3575;
    remainingDividend -= amountInHigher;
    currentIncome += amountInHigher;
  }

  // Additional Rate Band (39.35%)
  if (remainingDividend > 0) {
    dividendTax += remainingDividend * 0.3935;
  }

  dividendTax = Math.round(dividendTax);
  const dividendTaxRate = dividendTax / taxableDividendIncome;
  return {
    dividendAllowance,
    taxableDividendIncome,
    dividendTax,
    dividendTaxRate,
  };
}

/**
 * Calculates UK Capital Gains Tax (CGT) (rates in force from 30 Oct 2024).
 * - Annual Exempt Amount (AEA): £3,000
 * - All assets (shares, funds, property): 18% basic / 24% higher
 */
export function calculateCapitalGainsTax(
  taxableIncome: number,
  totalCapitalGains: number,
  isResidentialProperty: boolean = false,
  isScottish: boolean = false,
  grossRasToExtendBand: number = 0
): {
  annualExemptAmount: number;
  taxableGain: number;
  cgtTax: number;
  cgtRate: number;
} {
  const annualExemptAmount = 3000;
  const taxableGain = Math.max(0, totalCapitalGains - annualExemptAmount);
  if (taxableGain <= 0) {
    return { annualExemptAmount, taxableGain: 0, cgtTax: 0, cgtRate: 0 };
  }

  // CGT is NOT devolved to Scotland. Always use UK-wide basic rate ceiling.
  // CGT does not use Personal Allowance, so the threshold is strictly taxable income (37700).
  const basicRateCeiling = 37700 + grossRasToExtendBand;
  // From 30 Oct 2024 CGT is 18% / 24% for all asset classes (shares, funds and property alike).
  // `isResidentialProperty` is retained for API compatibility but no longer alters the rate.
  void isResidentialProperty;
  const basicRate = 0.18;
  const higherRate = 0.24;

  let cgtTax = 0;
  if (taxableIncome >= basicRateCeiling) {
    cgtTax = taxableGain * higherRate;
  } else {
    const remainingBasicBand = Math.max(0, basicRateCeiling - taxableIncome);
    const basicPortion = Math.min(taxableGain, remainingBasicBand);
    const higherPortion = taxableGain - basicPortion;
    cgtTax = (basicPortion * basicRate) + (higherPortion * higherRate);
  }

  cgtTax = Math.round(cgtTax);
  const cgtRate = taxableGain > 0 ? cgtTax / taxableGain : 0;
  return {
    annualExemptAmount,
    taxableGain,
    cgtTax,
    cgtRate,
  };
}

/**
 * Calculates UK Stamp Duty Land Tax (SDLT) for England & Northern Ireland residential properties (from 1 April 2025):
 * £0 - £125,000 : 0%
 * £125,001 - £250,000 : 2%
 * £250,001 - £925,000 : 5%
 * £925,001 - £1,500,000 : 10%
 * Over £1,500,000 : 12%
 * Additional-dwelling surcharge adds 5% to all bands (for properties >= £40,000).
 */
export function calculateUKStampDuty(propertyValue: number, isSecondHome: boolean = false): number {
  if (propertyValue <= 0) return 0;

  const surcharge = (isSecondHome && propertyValue >= 40000) ? 0.05 : 0;
  let tax = 0;

  // Band 1: 0 - 125,000 (0% or 5%)
  const band1Limit = 125000;
  const band1Taxable = Math.min(propertyValue, band1Limit);
  tax += band1Taxable * (0.0 + surcharge);

  // Band 2: 125,001 - 250,000 (2% or 7%)
  const band2Limit = 250000;
  if (propertyValue > band1Limit) {
    const band2Taxable = Math.min(propertyValue - band1Limit, band2Limit - band1Limit);
    tax += band2Taxable * (0.02 + surcharge);
  }

  // Band 3: 250,001 - 925,000 (5% or 10%)
  const band3Limit = 925000;
  if (propertyValue > band2Limit) {
    const band3Taxable = Math.min(propertyValue - band2Limit, band3Limit - band2Limit);
    tax += band3Taxable * (0.05 + surcharge);
  }

  // Band 4: 925,001 - 1,500,000 (10% or 15%)
  const band4Limit = 1500000;
  if (propertyValue > band3Limit) {
    const band4Taxable = Math.min(propertyValue - band3Limit, band4Limit - band3Limit);
    tax += band4Taxable * (0.10 + surcharge);
  }

  // Band 5: Over 1,500,000 (12% or 17%)
  if (propertyValue > band4Limit) {
    const band5Taxable = propertyValue - band4Limit;
    tax += band5Taxable * (0.12 + surcharge);
  }

  return tax;
}

/**
 * Computes annual out-of-pocket regular personal pension deductions from post-sacrifice take-home pay
 * for split-year retirement transitions (FIN-03):
 * - Non-salary-sacrifice employee workplace pension: 100% for net_pay, 80% for relief_at_source, 0% for salary_sacrifice
 * - Regular personal SIPP net contribution (excluding employer/Ltd Co direct SIPP and excluding pot transfers)
 */
export function computeRegularEmployeePensionNetOutgoings(
  profile: UserProfile,
  pots: InvestmentPots,
  evalAge?: number,
  isPartner: boolean = false
): number {
  const ownerTarget = isPartner ? 'partner' : 'primary';
  const ownerCurrentAge = profile.currentAge || 35;
  const ownerRetireAge = getEffectiveRetirementAge(profile, isPartner);
  const currentEvalAge = evalAge ?? ownerCurrentAge;
  if (currentEvalAge >= ownerRetireAge) return 0;

  const grossSalary = profile.grossAnnualSalary || 0;
  const activeContributions = (profile.oneOffContributions || []).filter((c) => {
    if (!c.enabled || c.frequency !== 'regular_monthly') return false;
    const owner = c.owner || 'primary';
    if (owner === 'partner' && !profile.isCouplePlanning) return false;
    return owner === ownerTarget;
  });

  let workplaceEmployeeAnnual = 0;
  let regularSippNetAnnual = 0;
  let hasWorkplaceInActive = false;

  for (const c of activeContributions) {
    let startAge = c.startAge;
    if (startAge === undefined && c.date && c.date.trim() !== '') {
      const parts = c.date.split('-');
      if (parts.length >= 1) {
        const year = parseInt(parts[0], 10);
        if (!isNaN(year)) {
          startAge = ownerCurrentAge + (year - new Date().getFullYear());
        }
      }
    }
    const effectiveStartAge = startAge ?? ownerCurrentAge;
    const effectiveEndAge = c.endAge ?? ownerRetireAge;
    if (currentEvalAge < effectiveStartAge || currentEvalAge > effectiveEndAge) continue;

    if (c.targetPot === 'workplace_pension') {
      hasWorkplaceInActive = true;
      if (c.workplaceContributionType === 'fixed') {
        workplaceEmployeeAnnual += (c.employeeMonthlyAmount ?? c.grossAmount ?? 0) * 12;
      } else {
        workplaceEmployeeAnnual += grossSalary * ((c.employeePercent ?? 5) / 100);
      }
    } else if (c.targetPot === 'sipp') {
      const rawAmt = (c.grossAmount || 0) * 12;
      if (c.sippContributionType === 'employer') {
        // Employer / Ltd Co direct SIPP has £0 personal cash outlay
      } else if (c.sippContributionType === 'gross') {
        regularSippNetAnnual += rawAmt * 0.8;
      } else {
        regularSippNetAnnual += rawAmt;
      }
    }
  }

  if (!hasWorkplaceInActive) {
    if (pots.workplacePensionMonthlyEmployeeType === 'percent') {
      workplaceEmployeeAnnual += grossSalary * ((pots.workplacePensionMonthlyEmployee || 0) / 100);
    } else {
      workplaceEmployeeAnnual += (pots.workplacePensionMonthlyEmployee || 0) * 12;
    }
  } else if (pots.workplacePensionMonthlyEmployeeType === 'fixed' && (pots.workplacePensionMonthlyEmployee || 0) > 0) {
    workplaceEmployeeAnnual += (pots.workplacePensionMonthlyEmployee || 0) * 12;
  }

  const rawBaselineSippAnnual = (pots.sippMonthlyContribution || 0) * 12;
  if (pots.sippContributionType === 'employer') {
    // Employer / Ltd Co direct SIPP has £0 personal cash outlay
  } else if (pots.sippContributionType === 'gross') {
    regularSippNetAnnual += rawBaselineSippAnnual * 0.8;
  } else {
    regularSippNetAnnual += rawBaselineSippAnnual;
  }

  const method = isPartner
    ? (profile.partnerPensionContributionMethod || profile.pensionContributionMethod)
    : profile.pensionContributionMethod;
  const workplaceNetOutgoings = method === 'net_pay'
    ? workplaceEmployeeAnnual
    : method === 'relief_at_source'
      ? workplaceEmployeeAnnual * 0.80
      : 0;

  return Math.max(0, workplaceNetOutgoings + regularSippNetAnnual);
}


