import { UserProfile, InvestmentPots, YearProjection, TaxCalculationResult } from '../types';
import { DEFAULT_PARTNER_POTS, DEFAULT_POTS, ZERO_POTS, sanitizePots } from './defaultData';
import { calculateGiltLadder } from './giltLadderEngine';
import { getEffectiveRetirementAge } from './dateAgeUtils';
import { parseTransferYear } from './potTransferUtils';
import { getEffectiveAccumulationReturn, getEffectiveDecumulationReturn, getTotalFeePercent, getPotFeePercent, calculateWeightedAssetReturn, getPotGrossReturn } from './assetAllocation';
import {
  getPensionAccessAge,
  getLumpSumTakeAge,
  calculateUKTax,
  calculatePartnerUKTax,
  getPartnerPensionAccessAge,
  getPartnerLumpSumTakeAge,
  getPartnerLsaLimit,
  getLsaLimit,
  computeIncomeTaxOnAmount,
  computeRegularEmployeePensionNetOutgoings,
  getDrawdownStrategyForAge,
  getTaxBandInflationMultiplier,
  getEffectiveTaxBandFreezeMode,
  computeDecumulationMarriageAllowanceCredit,
  allocateLumpSumToPots,
  calculatePSAAndSavingsTax,
  calculateDividendTax,
  calculateCapitalGainsTax,
  calculateUKStampDuty,
} from './ukTaxEngine';
import {
  PERSONAL_ALLOWANCE,
  PENSION_ANNUAL_ALLOWANCE,
  MPAA_LIMIT,
  ISA_ANNUAL_LIMIT,
  LISA_ANNUAL_LIMIT,
  LISA_MAX_OPENING_AGE,
  LISA_PENALTY_FREE_AGE,
  LISA_EARLY_WITHDRAWAL_PENALTY,
  LSA_STANDARD_LIMIT,
  LSDBA_STANDARD_LIMIT,
  RUK_BASIC_THRESHOLD,
  RUK_ADDITIONAL_THRESHOLD,
  SCOT_INTERMEDIATE_THRESHOLD,
  SCOT_HIGHER_THRESHOLD,
  PA_TAPER_THRESHOLD,
  STATE_PENSION_FULL_ANNUAL,
} from '../config/ukTaxRates';
import { solveTaxOptimalAnnualDrawdown } from './taxOptimizerSolver';
import { computeMortgageSchedule } from './mortgageEngine';
import { buildEscalatedTaxInputs, evaluateGuytonKlingerStep, getReservedFutureCapitalForGk, hasMajorCapitalOutflowAtAge, getPrimaryTransitionWorkingFraction, getPrimaryTransitionBiologicalAge, computeStatePensionIndexFactor, computeLisaWithdrawalForNetNeed } from './simulationKernel';

export { getPensionAccessAge, getLsaLimit };

export function getTargetIncomeForAge(profile: UserProfile, age: number): number {
  if (profile.maximizedSpendConfig?.enabled) {
    const maxConfig = profile.maximizedSpendConfig;
    if (maxConfig.spendingPhases?.enabled) {
      const phases = maxConfig.spendingPhases;
      if (phases.customRanges && phases.customRanges.length > 0) {
        const sorted = [...phases.customRanges].sort((a, b) => a.startAge - b.startAge);
        const match = sorted.find(
          (r) => age >= r.startAge && (r.endAge === undefined || r.endAge === null || r.endAge <= 0 || age <= r.endAge)
        );
        if (match) {
          return match.annualTargetIncome;
        }
        const lastRange = sorted[sorted.length - 1];
        if (lastRange && lastRange.endAge && age > lastRange.endAge) {
          return lastRange.annualTargetIncome;
        }
        if (sorted[0] && age < sorted[0].startAge) {
          return sorted[0].annualTargetIncome;
        }
        return maxConfig.targetAnnualIncome || profile.targetRetirementIncomeAnnual;
      }
      if (phases.goGoEndAge !== undefined && phases.goGoIncomeAnnual !== undefined) {
        if (age <= phases.goGoEndAge) {
          return phases.goGoIncomeAnnual;
        } else if (phases.slowGoEndAge !== undefined && age <= phases.slowGoEndAge && phases.slowGoIncomeAnnual !== undefined) {
          return phases.slowGoIncomeAnnual;
        } else if (phases.noGoIncomeAnnual !== undefined) {
          return phases.noGoIncomeAnnual;
        }
      }
    }
    const maxTarget = maxConfig.targetAnnualIncome || profile.targetRetirementIncomeAnnual;
    if (maxTarget !== undefined && maxTarget > 0) {
      return maxTarget;
    }
  }

  if (profile.spendingPhases?.enabled) {
    const phases = profile.spendingPhases;

    // Check flexible custom age ranges first
    if (phases.customRanges && phases.customRanges.length > 0) {
      const sorted = [...phases.customRanges].sort((a, b) => a.startAge - b.startAge);
      const match = sorted.find(
        (r) => age >= r.startAge && (r.endAge === undefined || r.endAge === null || r.endAge <= 0 || age <= r.endAge)
      );
      if (match) {
        return match.annualTargetIncome;
      }
      // If age exceeds all specified endAges, pick last range target
      const lastRange = sorted[sorted.length - 1];
      if (lastRange && lastRange.endAge && age > lastRange.endAge) {
        return lastRange.annualTargetIncome;
      }
      // If age precedes first range startAge, pick first range target
      if (sorted[0] && age < sorted[0].startAge) {
        return sorted[0].annualTargetIncome;
      }
      // If age falls in an explicit gap between custom ranges, fall back to base target income (not legacy 3-phase)
      return profile.targetRetirementIncomeAnnual;
    }

    // Legacy 3-phase fallback
    if (phases.goGoEndAge !== undefined && phases.goGoIncomeAnnual !== undefined) {
      if (age <= phases.goGoEndAge) {
        return phases.goGoIncomeAnnual;
      } else if (phases.slowGoEndAge !== undefined && age <= phases.slowGoEndAge && phases.slowGoIncomeAnnual !== undefined) {
        return phases.slowGoIncomeAnnual;
      } else if (phases.noGoIncomeAnnual !== undefined) {
        return phases.noGoIncomeAnnual;
      }
    }
  }
  return profile.targetRetirementIncomeAnnual;
}

export function getEssentialFloorForAge(profile: UserProfile, age: number): number {
  if (profile.spendingPhases?.enabled) {
    const phases = profile.spendingPhases;
    if (phases.customRanges && phases.customRanges.length > 0) {
      const sorted = [...phases.customRanges].sort((a, b) => a.startAge - b.startAge);
      const match = sorted.find(
        (r) => age >= r.startAge && (r.endAge === undefined || r.endAge === null || r.endAge <= 0 || age <= r.endAge)
      );
      if (match && match.essentialIncomeFloor !== undefined && match.essentialIncomeFloor !== null && match.essentialIncomeFloor >= 0) {
        return match.essentialIncomeFloor;
      }
      const lastRange = sorted[sorted.length - 1];
      if (lastRange && lastRange.endAge && age > lastRange.endAge && lastRange.essentialIncomeFloor !== undefined && lastRange.essentialIncomeFloor !== null && lastRange.essentialIncomeFloor >= 0) {
        return lastRange.essentialIncomeFloor;
      }
      if (sorted[0] && age < sorted[0].startAge && sorted[0].essentialIncomeFloor !== undefined && sorted[0].essentialIncomeFloor !== null && sorted[0].essentialIncomeFloor >= 0) {
        return sorted[0].essentialIncomeFloor;
      }
    }
  }

  if (profile.essentialRetirementIncomeAnnual !== undefined && profile.essentialRetirementIncomeAnnual !== null && profile.essentialRetirementIncomeAnnual >= 0) {
    return profile.essentialRetirementIncomeAnnual;
  }

  const target = getTargetIncomeForAge(profile, age) || profile.targetRetirementIncomeAnnual || 32000;
  return Math.round((target * 0.65) / 500) * 500;
}

export function isEssentialFloorInflationLinked(profile: UserProfile): boolean {
  return profile.essentialFloorInflationLinked !== false;
}

/**
 * Returns the nominal Essential Spending Floor for a given age and inflation factor.
 * Scales with inflationFactor when essentialFloorInflationLinked !== false (default);
 * remains flat nominal £/yr when essentialFloorInflationLinked === false.
 */
export function getEssentialFloorNominalForAge(
  profile: UserProfile,
  age: number,
  inflationFactor: number = 1
): number {
  const baseFloor = getEssentialFloorForAge(profile, age);
  return isEssentialFloorInflationLinked(profile) ? baseFloor * inflationFactor : baseFloor;
}

/**
 * Returns the Essential Spending Floor in today's real terms (base-year £).
 * Preserves purchasing power when essentialFloorInflationLinked !== false (default);
 * erodes by 1 / inflationFactor when fixed in nominal terms.
 */
export function getEssentialFloorRealForAge(
  profile: UserProfile,
  age: number,
  inflationFactor: number = 1
): number {
  const baseFloor = getEssentialFloorForAge(profile, age);
  if (isEssentialFloorInflationLinked(profile)) return baseFloor;
  return inflationFactor > 0 ? baseFloor / inflationFactor : baseFloor;
}

/**
 * Returns the nominal protected Cash Savings reserve floor for a given age.
 * Unlike income phases, returns 0 when no configured age range covers `age`.
 */
export function getProtectedCashBufferForAge(
  profile: UserProfile,
  age: number,
  inflationFactor: number = 1
): number {
  const cfg = profile.protectedCashBuffer;
  if (!cfg?.enabled || !cfg.ranges || cfg.ranges.length === 0) {
    return 0;
  }
  const sorted = [...cfg.ranges].sort((a, b) => a.startAge - b.startAge);
  const match = sorted.find(
    (r) => age >= r.startAge && (r.endAge === undefined || r.endAge === null || r.endAge <= 0 || age <= r.endAge)
  );
  if (!match || !(match.amount > 0)) {
    return 0;
  }
  return match.inflationLinked !== false ? match.amount * inflationFactor : match.amount;
}

/**
 * Single source of truth for the plan's projection end age (Projection Horizon).
 * Priority: Projection Horizon → Maximised Spend end age → life expectancy → 95. Clamped to [currentAge+1, 100].
 */
export function getProjectionEndAge(profile: UserProfile): number {
  const raw = Number(
    profile.monteCarloParams?.maxAge ??
    (profile.maximizedSpendConfig?.targetEndAge || profile.lifeExpectancyAge || 95)
  ) || 95;
  const minAge = (Number(profile.currentAge) || 0) + 1;
  return Math.max(minAge, Math.min(100, Math.floor(raw)));
}

export function getActualSpendingTargetForAge(profile: UserProfile, age: number): number {
  const isReinvest = Boolean(
    profile.reinvestExcessDrawdown ||
    profile.maximizedSpendConfig?.reinvestExcessDrawdown
  );

  if (!isReinvest) {
    return getTargetIncomeForAge(profile, age);
  }

  const maxConfig = profile.maximizedSpendConfig;
  const baselinePhases = maxConfig?.baselineSpendingPhases || profile.spendingPhases;

  if (baselinePhases?.enabled) {
    if (baselinePhases.customRanges && baselinePhases.customRanges.length > 0) {
      const sorted = [...baselinePhases.customRanges].sort((a, b) => a.startAge - b.startAge);
      const match = sorted.find(
        (r) => age >= r.startAge && (r.endAge === undefined || r.endAge === null || r.endAge <= 0 || age <= r.endAge)
      );
      if (match) return match.annualTargetIncome;
      const lastRange = sorted[sorted.length - 1];
      if (lastRange && lastRange.endAge && age > lastRange.endAge) return lastRange.annualTargetIncome;
      if (sorted[0] && age < sorted[0].startAge) return sorted[0].annualTargetIncome;
    }
    if (baselinePhases.goGoEndAge !== undefined && baselinePhases.goGoIncomeAnnual !== undefined) {
      if (age <= baselinePhases.goGoEndAge) return baselinePhases.goGoIncomeAnnual;
      if (baselinePhases.slowGoEndAge !== undefined && age <= baselinePhases.slowGoEndAge && baselinePhases.slowGoIncomeAnnual !== undefined) {
        return baselinePhases.slowGoIncomeAnnual;
      }
      if (baselinePhases.noGoIncomeAnnual !== undefined) return baselinePhases.noGoIncomeAnnual;
    }
  }

  return (
    maxConfig?.actualSpendingTargetAnnual ??
    profile.actualSpendingTargetAnnual ??
    maxConfig?.baselineTargetAnnualIncome ??
    profile.targetRetirementIncomeAnnual ??
    30000
  );
}

export function generateProjections(
  rawProfile: UserProfile,
  pots: InvestmentPots,
  taxResult?: TaxCalculationResult,
  maxAge = 100
): YearProjection[] {
  const projections: YearProjection[] = [];
  const toNum = (v: unknown, fallback: number): number => {
    if (v === '' || v === null || v === undefined) return fallback;
    const n = Number(v);
    return Number.isFinite(n) ? n : fallback;
  };

  const safeCurrentAge = Math.max(18, Math.min(100, Math.floor(toNum(rawProfile.currentAge, 30))));
  const safeTargetRetirementAge = getEffectiveRetirementAge(rawProfile, false);
  const safePartnerCurrentAge = Math.max(18, Math.min(100, Math.floor(toNum(rawProfile.partnerCurrentAge, safeCurrentAge))));
  const safePartnerTargetRetirementAge = rawProfile.isCouplePlanning
    ? getEffectiveRetirementAge(rawProfile, true)
    : safeTargetRetirementAge;
  const safeInflationRate = toNum(rawProfile.expectedInflationRate, 2.5);
  const safeExpectedInvestmentReturn = toNum(rawProfile.expectedInvestmentReturn, 6.5);
  const safePostRetirementReturn = toNum(rawProfile.postRetirementReturn, 4.5);
  const safeTargetRetirementIncomeAnnual = Math.max(0, toNum(rawProfile.targetRetirementIncomeAnnual, 30000));
  const effectiveMaxAge = Math.max(safeCurrentAge + 1, Math.floor(toNum(maxAge, 100)));

  const profile: UserProfile = {
    ...rawProfile,
    currentAge: safeCurrentAge,
    targetRetirementAge: safeTargetRetirementAge,
    partnerCurrentAge: rawProfile.isCouplePlanning ? safePartnerCurrentAge : rawProfile.partnerCurrentAge,
    partnerTargetRetirementAge: rawProfile.isCouplePlanning ? safePartnerTargetRetirementAge : rawProfile.partnerTargetRetirementAge,
    expectedInflationRate: safeInflationRate,
    expectedInvestmentReturn: safeExpectedInvestmentReturn,
    postRetirementReturn: safePostRetirementReturn,
    targetRetirementIncomeAnnual: safeTargetRetirementIncomeAnnual,
    grossAnnualSalary: Math.max(0, toNum(rawProfile.grossAnnualSalary, 0)),
    partnerGrossAnnualSalary: Math.max(0, toNum(rawProfile.partnerGrossAnnualSalary, 0)),
  };

  const isaLimit =
    profile.customTaxBands?.enabled && profile.customTaxBands.isaAnnualAllowance !== undefined
      ? Math.max(0, toNum(profile.customTaxBands.isaAnnualAllowance, ISA_ANNUAL_LIMIT))
      : ISA_ANNUAL_LIMIT;
  const lisaLimit =
    profile.customTaxBands?.enabled && profile.customTaxBands.lisaAnnualAllowance !== undefined
      ? Math.max(0, toNum(profile.customTaxBands.lisaAnnualAllowance, LISA_ANNUAL_LIMIT))
      : LISA_ANNUAL_LIMIT;

  const cleanPots = sanitizePots(pots, pots ? ZERO_POTS : DEFAULT_POTS);
  const effectiveTaxResult = taxResult || calculateUKTax(profile, cleanPots);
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

  let primaryPensionPot = cleanPots.workplacePensionBalance + cleanPots.sippBalance;
  let primarySsIsaPot = cleanPots.stocksAndSharesIsaBalance;
  let primaryCashIsaPot = cleanPots.cashIsaBalance;
  let primaryLisaPot = cleanPots.lisaBalance;
  let primaryIsaPot = primarySsIsaPot + primaryCashIsaPot + primaryLisaPot;
  let primaryGiaPot = cleanPots.giaBalance;
  let primaryGiaCostBasis = cleanPots.giaBalance;
  let primaryGiaDisposedThisYear = 0;
  let partnerGiaDisposedThisYear = 0;
  let primaryCashSavingsPot = cleanPots.cashSavingsBalance;
  let primaryPremiumBondsPot = Math.min(50000, cleanPots.premiumBondsBalance ?? 0);
  if ((cleanPots.premiumBondsBalance ?? 0) > 50000) {
    primaryCashSavingsPot += (cleanPots.premiumBondsBalance ?? 0) - 50000;
  }
  let primaryCashGiaPot = primaryGiaPot + primaryCashSavingsPot + primaryPremiumBondsPot;

  let partnerPensionPot = profile.isCouplePlanning
    ? partnerPots.workplacePensionBalance + partnerPots.sippBalance
    : 0;
  let partnerSsIsaPot = profile.isCouplePlanning ? partnerPots.stocksAndSharesIsaBalance : 0;
  let partnerCashIsaPot = profile.isCouplePlanning ? partnerPots.cashIsaBalance : 0;
  let partnerLisaPot = profile.isCouplePlanning ? partnerPots.lisaBalance : 0;
  let partnerIsaPot = profile.isCouplePlanning
    ? partnerSsIsaPot + partnerCashIsaPot + partnerLisaPot
    : 0;
  let partnerGiaPot = profile.isCouplePlanning
    ? partnerPots.giaBalance
    : 0;
  let partnerGiaCostBasis = partnerGiaPot;
  let partnerCashSavingsPot = profile.isCouplePlanning
    ? partnerPots.cashSavingsBalance
    : 0;
  let partnerPremiumBondsPot = profile.isCouplePlanning
    ? Math.min(50000, partnerPots.premiumBondsBalance ?? 0)
    : 0;
  if (profile.isCouplePlanning && (partnerPots.premiumBondsBalance ?? 0) > 50000) {
    partnerCashSavingsPot += (partnerPots.premiumBondsBalance ?? 0) - 50000;
  }
  let partnerCashGiaPot = partnerGiaPot + partnerCashSavingsPot + partnerPremiumBondsPot;

  let primaryUncrystallisedPot = primaryPensionPot;
  let primaryCrystallisedPot = 0;
  let primaryTaxFreeInheritedPensionPot = 0; // Pre-75 Partner Death Beneficiary FAD (0% Income Tax, ITEPA 2003 s.579CZA)
  let partnerUncrystallisedPot = partnerPensionPot;
  let partnerCrystallisedPot = 0;

  let pensionPot = primaryPensionPot + partnerPensionPot;
  let isaPot = primaryIsaPot + partnerIsaPot;
  let giaPot = primaryGiaPot + partnerGiaPot;
  let cashSavingsPot = primaryCashSavingsPot + partnerCashSavingsPot;
  let premiumBondsPot = primaryPremiumBondsPot + partnerPremiumBondsPot;
  let cashGiaPot = giaPot + cashSavingsPot + premiumBondsPot;

  const inflation = (profile.expectedInflationRate ?? 2.5) / 100;
  const returnAccumulation = getEffectiveAccumulationReturn(profile.expectedInvestmentReturn ?? 6.5, profile.assetAllocationSplit, profile.investmentFees) / 100;
  const returnDecumulation = getEffectiveDecumulationReturn(profile.postRetirementReturn ?? 4.5, profile.assetAllocationSplit, profile.investmentFees) / 100;

  const pensionAccessAge = getPensionAccessAge(profile);
  const lumpSumTakeAge = getLumpSumTakeAge(profile);
  const primaryMaxLsa = getLsaLimit(profile);
  const primaryMaxLsdba = primaryMaxLsa === LSA_STANDARD_LIMIT ? LSDBA_STANDARD_LIMIT : primaryMaxLsa * 4;

  const partnerPensionAccessAge = profile.isCouplePlanning ? getPartnerPensionAccessAge(profile) : 57;
  const partnerLumpSumTakeAge = profile.isCouplePlanning ? getPartnerLumpSumTakeAge(profile) : 57;
  const partnerMaxLsa = profile.isCouplePlanning ? getPartnerLsaLimit(profile) : LSA_STANDARD_LIMIT;
  const partnerMaxLsdba = profile.isCouplePlanning
    ? (partnerMaxLsa === LSA_STANDARD_LIMIT ? LSDBA_STANDARD_LIMIT : partnerMaxLsa * 4)
    : LSDBA_STANDARD_LIMIT;

  // Dynamic MPAA tracking (FA 2004 s.227ZA): auto-triggers £10,000 DC AA on first taxable flexible DC withdrawal
  let primaryMpaaTriggered = Boolean(profile.hasTriggeredMpaa);
  let partnerMpaaTriggered = Boolean(profile.partnerHasTriggeredMpaa);
  let primaryMpaaAutoTriggered = false;
  let partnerMpaaAutoTriggered = false;

  const partnerTaxResult = profile.isCouplePlanning ? calculatePartnerUKTax(profile, partnerPots) : null;
  let partnerDead = false;

  // Annual contribution totals (regular ongoing recurring contributions; one-offs are added separately by year)
  const annualPensionContribution = effectiveTaxResult.regularPensionContributionsAnnual ?? effectiveTaxResult.totalPensionContributionsAnnual;
  const annualIsaContribution = (effectiveTaxResult.regularIsaContributionsAnnual ?? effectiveTaxResult.totalIsaContributionsAnnual) + effectiveTaxResult.lisaGovernmentBonusAnnual;
  const annualGiaContribution = (cleanPots.giaMonthlyContribution || 0) * 12;
  const annualCashSavingsContribution = (cleanPots.cashSavingsMonthlyContribution || 0) * 12;
  const annualCashGiaContribution = annualGiaContribution + annualCashSavingsContribution;

  const partnerAnnualPensionContrib = partnerTaxResult
    ? (partnerTaxResult.regularPensionContributionsAnnual ?? partnerTaxResult.totalPensionContributionsAnnual)
    : 0;
  const partnerAnnualIsaContrib = partnerTaxResult
    ? ((partnerTaxResult.regularIsaContributionsAnnual ?? partnerTaxResult.totalIsaContributionsAnnual) + partnerTaxResult.lisaGovernmentBonusAnnual)
    : 0;
  const partnerAnnualGiaContrib = partnerTaxResult ? (partnerPots.giaMonthlyContribution || 0) * 12 : 0;
  const partnerAnnualCashSavingsContrib = partnerTaxResult ? (partnerPots.cashSavingsMonthlyContribution || 0) * 12 : 0;
  const partnerAnnualCashGiaContrib = partnerAnnualGiaContrib + partnerAnnualCashSavingsContrib;

  let depletionAge: number | undefined = undefined;

  // Track annuity, PCLS, and cumulative excess state across timeline
  let annuityPurchasedPrimary = false;
  let annuityPurchasedPartner = false;
  let pclsTaken = false;
  let partnerPclsTaken = false;
  let cumulativeExcessIncome = 0;

  // Sum DB lump sums already taken prior to projection start (where db.startAge < profile.currentAge)
  const priorPrimaryDbLumpSum = (profile.dbPensions || [])
    .filter((p) => p.enabled && (p.owner || 'primary') !== 'partner' && (p.startAge || 65) < profile.currentAge)
    .reduce((sum, p) => sum + (p.taxFreeLumpSum || 0), 0);
  const priorPartnerDbLumpSum = (profile.dbPensions || [])
    .filter((p) => p.enabled && p.owner === 'partner' && (p.startAge || 65) < (profile.partnerCurrentAge ?? profile.currentAge))
    .reduce((sum, p) => sum + (p.taxFreeLumpSum || 0), 0);

  // Dual individual LSA tracking for primary and partner
  let primaryCumulativeTaxFreeDrawn = priorPrimaryDbLumpSum;
  let partnerCumulativeTaxFreeDrawn = priorPartnerDbLumpSum;

  // Property Downsizing Tracker
  let currentPropertyValue = profile.propertyDownsizePlan?.enabled ? profile.propertyDownsizePlan.currentPropertyValue : 0;
  let hasDownsized = false;

  // Gilt Ladder Setup & Tracking (Primary & Partner)
  const giltLadderConfig = profile.giltLadderConfig;
  const isGiltLadderEnabled = Boolean(giltLadderConfig && giltLadderConfig.enabled);
  const giltLadderSummary = isGiltLadderEnabled
    ? calculateGiltLadder({ ...giltLadderConfig!, owner: 'primary' }, profile, cleanPots)
    : null;
  let giltLadderPurchased = false;
  let primaryGiltFundedFraction = 0;

  const partnerGiltLadderConfig = profile.isCouplePlanning ? profile.partnerGiltLadderConfig : undefined;
  const isPartnerGiltLadderEnabled = Boolean(profile.isCouplePlanning && partnerGiltLadderConfig && partnerGiltLadderConfig.enabled);
  const partnerGiltLadderSummary = isPartnerGiltLadderEnabled
    ? calculateGiltLadder({ ...partnerGiltLadderConfig!, owner: 'partner' }, profile, partnerPots)
    : null;
  let partnerGiltLadderPurchased = false;
  let partnerGiltFundedFraction = 0;

  // Dynamic Spending (Guyton-Klinger Guardrails) state across decumulation
  let gkInitialWithdrawalRate: number | null = null;
  let gkSpendingMultiplier = 1.0;
  let gkPrevPhaseBaseTarget: number | null = null;
  let gkPrevRealNetNeed: number | null = null;

  const isScottishTax = profile.taxRegion === 'scotland';
  const isPartnerScottishTax = (profile.partnerTaxRegion || profile.taxRegion) === 'scotland';
  const taxBandFreezeMode = getEffectiveTaxBandFreezeMode(profile);
  const indexTaxBands = taxBandFreezeMode !== 'frozen';
  const baseCalendarYear = new Date().getFullYear();
  let currentBandInflMult = 1;

  const computeIncomeTax = (grossTaxableIncome: number, _inflationMult: number, isScottish: boolean = isScottishTax): number => {
    if (grossTaxableIncome <= 0) return 0;

    if (currentBandInflMult <= 1) {
      // Frozen tax bands (or during pre-unfreeze fiscal drag window): grossTaxableIncome is in nominal £.
      const { tax: nominalTax } = computeIncomeTaxOnAmount(grossTaxableIncome, isScottish, profile.customTaxBands);
      return nominalTax;
    } else {
      // Indexed tax bands: scale back to effective band-year money, compute tax against base bands, scale forward.
      const baseYearGross = grossTaxableIncome / currentBandInflMult;
      const { tax: nominalTax } = computeIncomeTaxOnAmount(baseYearGross, isScottish, profile.customTaxBands);
      return nominalTax * currentBandInflMult;
    }
  };

function parseAnnuityTypeConfig(type?: string) {
  const str = type || '';
  const isInflationLinked = str.includes('inflation_linked');
  const isJointLife = str.includes('joint');
  let fixedEscalationRate: number | undefined = undefined;
  if (str.includes('_3')) {
    fixedEscalationRate = 0.03;
  } else if (str.includes('_5')) {
    fixedEscalationRate = 0.05;
  }
  return { isInflationLinked, fixedEscalationRate, isJointLife };
}

  interface ActiveAnnuityStream {
    id: string;
    baseNominal: number;
    isInflationLinked: boolean;
    fixedEscalationRate?: number;
    isJointLife: boolean;
    durationOption: string;
    durationUntilAge?: number;
    owner: 'primary' | 'partner';
    purchaseInflationFactor: number;
    purchaseYearOffset: number;
  }

  const activeAnnuityStreams: ActiveAnnuityStream[] = [];
  const mortgageSchedule = computeMortgageSchedule(profile, effectiveMaxAge);
  let currentProtectedCashBuffer = 0;

  const getHouseholdCashBufferFloors = (): { priFloor: number; partFloor: number } => {
    if (currentProtectedCashBuffer <= 0) return { priFloor: 0, partFloor: 0 };
    const coupleActive = Boolean(profile.isCouplePlanning && !partnerDead);
    const totalCash = primaryCashSavingsPot + (coupleActive ? partnerCashSavingsPot : 0);
    if (totalCash <= currentProtectedCashBuffer) {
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
    const priShare = currentProtectedCashBuffer * (primaryCashSavingsPot / totalCash);
    const priFloor = Math.min(primaryCashSavingsPot, priShare);
    const partFloor = Math.min(partnerCashSavingsPot, Math.max(0, currentProtectedCashBuffer - priFloor));
    return { priFloor, partFloor };
  };

  const getSpendableCashGiaPot = (owner: 'primary' | 'partner'): number => {
    const { priFloor, partFloor } = getHouseholdCashBufferFloors();
    if (owner === 'primary') {
      return Math.max(0, primaryCashSavingsPot - priFloor) + primaryPremiumBondsPot + primaryGiaPot;
    }
    return Math.max(0, partnerCashSavingsPot - partFloor) + partnerPremiumBondsPot + partnerGiaPot;
  };

  const deductHouseholdPotForLiability = (
    amountToDeduct: number,
    preferredSource: 'pension_lump_sum' | 'cash_savings' | 'stocks_and_shares_isa' | 'cash_isa' | 'isa' | 'custom',
    allowPriPensionFallback: boolean,
    allowPartPensionFallback: boolean = false
  ) => {
    let rem = amountToDeduct;
    if (rem <= 0) return;

    const takeCashSavings = (respectBuffer: boolean = true) => {
      if (rem <= 0) return;
      const { priFloor, partFloor } = respectBuffer ? getHouseholdCashBufferFloors() : { priFloor: 0, partFloor: 0 };
      const priAvailCash = Math.max(0, primaryCashSavingsPot - priFloor);
      const dPri = Math.min(priAvailCash, rem);
      primaryCashSavingsPot -= dPri;
      rem -= dPri;
      if (rem > 0 && profile.isCouplePlanning && !partnerDead) {
        const partAvailCash = Math.max(0, partnerCashSavingsPot - partFloor);
        const dPart = Math.min(partAvailCash, rem);
        partnerCashSavingsPot -= dPart;
        rem -= dPart;
      }
      if (rem > 0 && primaryPremiumBondsPot > 0) {
        const dPriPb = Math.min(primaryPremiumBondsPot, rem);
        primaryPremiumBondsPot -= dPriPb;
        rem -= dPriPb;
      }
      if (rem > 0 && profile.isCouplePlanning && !partnerDead && partnerPremiumBondsPot > 0) {
        const dPartPb = Math.min(partnerPremiumBondsPot, rem);
        partnerPremiumBondsPot -= dPartPb;
        rem -= dPartPb;
      }
      if (rem > 0) {
        const dPriGia = Math.min(primaryGiaPot, rem);
        primaryGiaPot -= dPriGia;
        primaryGiaDisposedThisYear += dPriGia;
        rem -= dPriGia;
      }
      if (rem > 0 && profile.isCouplePlanning && !partnerDead) {
        const dPartGia = Math.min(partnerGiaPot, rem);
        partnerGiaPot -= dPartGia;
        partnerGiaDisposedThisYear += dPartGia;
        rem -= dPartGia;
      }
    };

    const takeSsIsa = () => {
      if (rem <= 0) return;
      const dPri = Math.min(primarySsIsaPot, rem);
      primarySsIsaPot -= dPri;
      rem -= dPri;
      if (rem > 0 && profile.isCouplePlanning && !partnerDead) {
        const dPart = Math.min(partnerSsIsaPot, rem);
        partnerSsIsaPot -= dPart;
        rem -= dPart;
      }
    };

    const takeCashIsa = () => {
      if (rem <= 0) return;
      const dPri = Math.min(primaryCashIsaPot, rem);
      primaryCashIsaPot -= dPri;
      rem -= dPri;
      if (rem > 0 && profile.isCouplePlanning && !partnerDead) {
        const dPart = Math.min(partnerCashIsaPot, rem);
        partnerCashIsaPot -= dPart;
        rem -= dPart;
      }
    };

    const takePension = (canUsePri: boolean, canUsePart: boolean) => {
      if (rem <= 0) return;
      if (canUsePri && primaryPensionPot > 0) {
        if (primaryTaxFreeInheritedPensionPot > 0) {
          const dInh = Math.min(primaryTaxFreeInheritedPensionPot, rem);
          primaryTaxFreeInheritedPensionPot -= dInh;
          rem -= dInh;
        }
        if (rem > 0 && primaryCrystallisedPot > 0) {
          const dC = Math.min(primaryCrystallisedPot, rem);
          primaryCrystallisedPot -= dC;
          rem -= dC;
        }
        if (rem > 0 && primaryUncrystallisedPot > 0) {
          // Extract tax-free PCLS first if available, else gross uncrystallised
          const remLsa = Math.max(0, primaryMaxLsa - primaryCumulativeTaxFreeDrawn);
          if (remLsa > 0) {
            const pclsAvail = Math.min(primaryUncrystallisedPot * 0.25, remLsa);
            const pclsUsed = Math.min(pclsAvail, rem);
            if (pclsUsed > 0) {
              const crystCreated = Math.min(primaryUncrystallisedPot - pclsUsed, pclsUsed * 3);
              primaryUncrystallisedPot = Math.max(0, primaryUncrystallisedPot - (pclsUsed + crystCreated));
              primaryCrystallisedPot += crystCreated;
              primaryCumulativeTaxFreeDrawn += pclsUsed;
              rem -= pclsUsed;
            }
          }
          if (rem > 0 && primaryCrystallisedPot > 0) {
            const dC2 = Math.min(primaryCrystallisedPot, rem);
            primaryCrystallisedPot -= dC2;
            rem -= dC2;
          }
          if (rem > 0 && primaryUncrystallisedPot > 0) {
            const dU = Math.min(primaryUncrystallisedPot, rem);
            primaryUncrystallisedPot -= dU;
            rem -= dU;
          }
        }
        primaryPensionPot = primaryUncrystallisedPot + primaryCrystallisedPot + primaryTaxFreeInheritedPensionPot;
      }
      if (rem > 0 && canUsePart && profile.isCouplePlanning && !partnerDead && partnerPensionPot > 0) {
        if (partnerCrystallisedPot > 0) {
          const dC = Math.min(partnerCrystallisedPot, rem);
          partnerCrystallisedPot -= dC;
          rem -= dC;
        }
        if (rem > 0 && partnerUncrystallisedPot > 0) {
          const dU = Math.min(partnerUncrystallisedPot, rem);
          partnerUncrystallisedPot -= dU;
          rem -= dU;
        }
        partnerPensionPot = partnerUncrystallisedPot + partnerCrystallisedPot;
      }
    };

    if (preferredSource === 'stocks_and_shares_isa' || preferredSource === 'isa') {
      takeSsIsa();
      takeCashIsa();
      takeCashSavings();
    } else if (preferredSource === 'cash_isa') {
      takeCashIsa();
      takeSsIsa();
      takeCashSavings();
    } else if (preferredSource === 'pension_lump_sum') {
      takePension(allowPriPensionFallback, allowPartPensionFallback);
      takeCashSavings();
      takeSsIsa();
      takeCashIsa();
    } else if (preferredSource !== 'custom') {
      takeCashSavings();
      takeCashIsa();
      takeSsIsa();
    }
    if (rem > 0 && (allowPriPensionFallback || allowPartPensionFallback)) {
      takePension(allowPriPensionFallback, allowPartPensionFallback);
    }
    if (rem > 0 && currentProtectedCashBuffer > 0 && preferredSource !== 'custom') {
      // Last-resort dip into protected Cash Savings buffer after ISAs and fallback pension are exhausted
      takeCashSavings(false);
    }

    primaryIsaPot = primarySsIsaPot + primaryCashIsaPot + primaryLisaPot;
    partnerIsaPot = partnerSsIsaPot + partnerCashIsaPot + partnerLisaPot;
    primaryCashGiaPot = primaryGiaPot + primaryCashSavingsPot + primaryPremiumBondsPot;
    partnerCashGiaPot = partnerGiaPot + partnerCashSavingsPot + partnerPremiumBondsPot;
    pensionPot = primaryPensionPot + partnerPensionPot;
    isaPot = primaryIsaPot + partnerIsaPot;
    giaPot = primaryGiaPot + partnerGiaPot;
    cashSavingsPot = primaryCashSavingsPot + partnerCashSavingsPot;
    premiumBondsPot = primaryPremiumBondsPot + partnerPremiumBondsPot; cashGiaPot = giaPot + cashSavingsPot + premiumBondsPot;
  };

  for (let age = safeCurrentAge; age <= effectiveMaxAge; age++) {
    let propertyDownsizeEquityReleasedThisYear = 0;
    primaryGiaDisposedThisYear = 0;
    partnerGiaDisposedThisYear = 0;
    let primaryGiaTransferRealizedGainThisYear = 0;
    let partnerGiaTransferRealizedGainThisYear = 0;
    let primaryLisaTransferPenaltyThisYear = 0;
    let partnerLisaTransferPenaltyThisYear = 0;
    let priOneOffDcContribThisYear = 0;
    let partOneOffDcContribThisYear = 0;
    const mortgageStep = mortgageSchedule.get(age);
    const remainingMortgageBalanceThisYear = mortgageStep ? mortgageStep.closingBalance : 0;
    let mortgagePaymentOutflowThisYear = mortgageStep
      ? mortgageStep.annualPaymentOutflow + mortgageStep.scheduledLumpSumPaid + mortgageStep.retirementPayoffAmount + mortgageStep.ercPenaltyPaid
      : 0;
    const yearOffset = age - safeCurrentAge;
    const inflationFactor = Math.pow(1 + inflation, yearOffset);
    currentProtectedCashBuffer = getProtectedCashBufferForAge(profile, age, inflationFactor);
    const calendarYear = baseCalendarYear + yearOffset;
    currentBandInflMult = getTaxBandInflationMultiplier(profile, calendarYear, inflationFactor, baseCalendarYear);
    const isRetired = age >= safeTargetRetirementAge;
    const primaryTransitionWorkFrac = isRetired
      ? getPrimaryTransitionWorkingFraction(profile, calendarYear, age, safeTargetRetirementAge)
      : 0;
    const primaryWorkScale = !isRetired ? 1 : primaryTransitionWorkFrac;
    const isPhasedPrimary = profile.crystallisationMode === 'phased_tranches';
    const isPhasedPartner = profile.partnerCrystallisationMode === 'phased_tranches';

    const canAccessPension = age >= pensionAccessAge;

    const partnerAge = profile.isCouplePlanning
      ? age + (safePartnerCurrentAge - safeCurrentAge)
      : age;
    const partnerRetireAge = safePartnerTargetRetirementAge;

    // Pre-compute current year tax results (with optional salary & contribution escalation + dynamic MPAA enforcement) so regular ISA/LISA subscriptions reserve annual allowance first
    const {
      evalProfile: rawTaxEvalProfile,
      evalPrimaryPots: taxEvalPrimaryPots,
      evalPartnerPots: taxEvalPartnerPots,
    } = buildEscalatedTaxInputs(profile, cleanPots, partnerPots, yearOffset);
    const taxEvalProfile: UserProfile = {
      ...rawTaxEvalProfile,
      hasTriggeredMpaa: primaryMpaaTriggered,
      carryForwardAllowance: primaryMpaaTriggered ? 0 : rawTaxEvalProfile.carryForwardAllowance,
      partnerHasTriggeredMpaa: partnerMpaaTriggered,
      partnerCarryForwardAllowance: partnerMpaaTriggered ? 0 : rawTaxEvalProfile.partnerCarryForwardAllowance,
    };
    const priTaxProfileForYr = primaryTransitionWorkFrac > 0
      ? { ...taxEvalProfile, targetRetirementInputMode: 'age' as const, targetRetirementAge: age + 1 }
      : taxEvalProfile;
    const priTaxEvalAge = primaryTransitionWorkFrac > 0
      ? getPrimaryTransitionBiologicalAge(profile, age)
      : age;
    const primaryTaxThisYr = calculateUKTax(priTaxProfileForYr, taxEvalPrimaryPots, false, priTaxEvalAge);
    const partnerAgeForYr = profile.isCouplePlanning ? partnerAge : undefined;
    const partnerTaxThisYr =
      profile.isCouplePlanning && !partnerDead && partnerAgeForYr !== undefined
        ? calculatePartnerUKTax(taxEvalProfile, taxEvalPartnerPots, partnerAgeForYr)
        : null;

    let priIsaSubscribedThisYear = primaryWorkScale > 0
      ? Math.min(isaLimit, (primaryTaxThisYr.regularIsaContributionsAnnual ?? primaryTaxThisYr.totalIsaContributionsAnnual ?? 0) * primaryWorkScale)
      : 0;
    let partIsaSubscribedThisYear =
      profile.isCouplePlanning && !partnerDead && partnerAge < partnerRetireAge && partnerTaxThisYr
        ? Math.min(isaLimit, partnerTaxThisYr.regularIsaContributionsAnnual ?? partnerTaxThisYr.totalIsaContributionsAnnual ?? 0)
        : 0;
    let primaryLisaContribsThisYear = primaryWorkScale > 0
      ? (primaryTaxThisYr.regularLisaContributionsAnnual ?? (primaryTaxThisYr.lisaGovernmentBonusAnnual * 4)) * primaryWorkScale
      : 0;
    let partnerLisaContribsThisYear =
      profile.isCouplePlanning && !partnerDead && partnerAge < partnerRetireAge && partnerTaxThisYr
        ? (partnerTaxThisYr.regularLisaContributionsAnnual ?? (partnerTaxThisYr.lisaGovernmentBonusAnnual * 4))
        : 0;
    const openingCashSavingsPotThisYear = Math.round(
      primaryCashSavingsPot + (profile.isCouplePlanning && !partnerDead ? partnerCashSavingsPot : 0)
    );
    let priRetiredSippNetUsedThisYear = 0;
    let partRetiredSippNetUsedThisYear = 0;

    const depositToIsaWithCap = (
      amount: number,
      target: 'stocks_and_shares_isa' | 'cash_isa' | 'lisa',
      isPartner: boolean,
      overflowTarget: 'gia' | 'cash_savings' = target === 'cash_isa' ? 'cash_savings' : 'gia'
    ): { toIsa: number; toOverflow: number; lisaBonus: number } => {
      if (amount <= 0) return { toIsa: 0, toOverflow: 0, lisaBonus: 0 };
      const ownerAge = isPartner ? partnerAge : age;
      const usedIsa = isPartner ? partIsaSubscribedThisYear : priIsaSubscribedThisYear;
      const remIsa = Math.max(0, isaLimit - usedIsa);

      let toIsa = 0;
      let lisaBonus = 0;
      if (target === 'lisa') {
        const currentLisaBal = isPartner ? partnerLisaPot : primaryLisaPot;
        const canOpenOrContribLisa = ownerAge >= 18 && ownerAge < 50 && (ownerAge < LISA_MAX_OPENING_AGE || currentLisaBal > 0);
        if (canOpenOrContribLisa) {
          const usedLisa = isPartner ? partnerLisaContribsThisYear : primaryLisaContribsThisYear;
          const remLisa = Math.max(0, lisaLimit - usedLisa);
          toIsa = Math.min(amount, remIsa, remLisa);
          lisaBonus = toIsa * 0.25;
          if (isPartner) {
            partIsaSubscribedThisYear += toIsa;
            partnerLisaContribsThisYear += toIsa;
            partnerLisaPot += toIsa + lisaBonus;
            partnerIsaPot = partnerSsIsaPot + partnerCashIsaPot + partnerLisaPot;
          } else {
            priIsaSubscribedThisYear += toIsa;
            primaryLisaContribsThisYear += toIsa;
            primaryLisaPot += toIsa + lisaBonus;
            primaryIsaPot = primarySsIsaPot + primaryCashIsaPot + primaryLisaPot;
          }
        } else if (ownerAge >= LISA_MAX_OPENING_AGE && ownerAge < 50 && currentLisaBal <= 0) {
          // SI 2017/466: Cannot open a new LISA at age 40+; route to S&S ISA (0% LISA bonus, respects £20k ISA cap)
          toIsa = Math.min(amount, remIsa);
          if (isPartner) {
            partIsaSubscribedThisYear += toIsa;
            partnerSsIsaPot += toIsa;
            partnerIsaPot = partnerSsIsaPot + partnerCashIsaPot + partnerLisaPot;
          } else {
            priIsaSubscribedThisYear += toIsa;
            primarySsIsaPot += toIsa;
            primaryIsaPot = primarySsIsaPot + primaryCashIsaPot + primaryLisaPot;
          }
        }
      } else {
        toIsa = Math.min(amount, remIsa);
        if (isPartner) {
          partIsaSubscribedThisYear += toIsa;
          if (target === 'cash_isa') partnerCashIsaPot += toIsa;
          else partnerSsIsaPot += toIsa;
          partnerIsaPot = partnerSsIsaPot + partnerCashIsaPot + partnerLisaPot;
        } else {
          priIsaSubscribedThisYear += toIsa;
          if (target === 'cash_isa') primaryCashIsaPot += toIsa;
          else primarySsIsaPot += toIsa;
          primaryIsaPot = primarySsIsaPot + primaryCashIsaPot + primaryLisaPot;
        }
      }

      const toOverflow = Math.max(0, amount - toIsa);
      if (toOverflow > 0) {
        if (isPartner) {
          if (overflowTarget === 'cash_savings') partnerCashSavingsPot += toOverflow;
          else {
            partnerGiaPot += toOverflow;
            partnerGiaCostBasis += toOverflow;
          }
          partnerCashGiaPot = partnerGiaPot + partnerCashSavingsPot + partnerPremiumBondsPot;
        } else {
          if (overflowTarget === 'cash_savings') primaryCashSavingsPot += toOverflow;
          else {
            primaryGiaPot += toOverflow;
            primaryGiaCostBasis += toOverflow;
          }
          primaryCashGiaPot = primaryGiaPot + primaryCashSavingsPot + primaryPremiumBondsPot;
        }
      }
      return { toIsa, toOverflow, lisaBonus };
    };

    const depositPremiumBondsWithCap = (amount: number, isPartner: boolean) => {
      if (amount <= 0) return;
      const PB_CAP = 50000;
      const canSpillToSpouse = Boolean(profile.isCouplePlanning && !partnerDead);
      if (isPartner) {
        const headroom = Math.max(0, PB_CAP - partnerPremiumBondsPot);
        const toPb = Math.min(amount, headroom);
        let overflow = Math.max(0, amount - toPb);
        partnerPremiumBondsPot += toPb;
        if (overflow > 0 && canSpillToSpouse) {
          const priHeadroom = Math.max(0, PB_CAP - primaryPremiumBondsPot);
          const toPriPb = Math.min(overflow, priHeadroom);
          primaryPremiumBondsPot += toPriPb;
          overflow = Math.max(0, overflow - toPriPb);
          primaryCashGiaPot = primaryGiaPot + primaryCashSavingsPot + primaryPremiumBondsPot;
        }
        partnerCashSavingsPot += overflow;
        partnerCashGiaPot = partnerGiaPot + partnerCashSavingsPot + partnerPremiumBondsPot;
      } else {
        const headroom = Math.max(0, PB_CAP - primaryPremiumBondsPot);
        const toPb = Math.min(amount, headroom);
        let overflow = Math.max(0, amount - toPb);
        primaryPremiumBondsPot += toPb;
        if (overflow > 0 && canSpillToSpouse) {
          const partHeadroom = Math.max(0, PB_CAP - partnerPremiumBondsPot);
          const toPartPb = Math.min(overflow, partHeadroom);
          partnerPremiumBondsPot += toPartPb;
          overflow = Math.max(0, overflow - toPartPb);
          partnerCashGiaPot = partnerGiaPot + partnerCashSavingsPot + partnerPremiumBondsPot;
        }
        primaryCashSavingsPot += overflow;
        primaryCashGiaPot = primaryGiaPot + primaryCashSavingsPot + primaryPremiumBondsPot;
      }
      premiumBondsPot = primaryPremiumBondsPot + partnerPremiumBondsPot;
      cashSavingsPot = primaryCashSavingsPot + partnerCashSavingsPot;
      cashGiaPot = giaPot + cashSavingsPot + premiumBondsPot;
    };

    const depositAllocatedPclsToPots = (
      alloc: { toIsa: number; toSsIsa: number; toCashIsa: number; toPartnerSsIsa?: number; toPartnerCashIsa?: number; toGia: number; toCashSavings: number; toPremiumBonds?: number; spentOrDebt: number },
      isPartner: boolean
    ) => {
      if (alloc.toSsIsa > 0) {
        depositToIsaWithCap(alloc.toSsIsa, 'stocks_and_shares_isa', isPartner, 'gia');
      }
      if (alloc.toCashIsa > 0) {
        depositToIsaWithCap(alloc.toCashIsa, 'cash_isa', isPartner, 'cash_savings');
      }
      const canUseOtherSpouseIsa = profile.isCouplePlanning && !partnerDead;
      if ((alloc.toPartnerSsIsa ?? 0) > 0) {
        if (canUseOtherSpouseIsa) {
          depositToIsaWithCap(alloc.toPartnerSsIsa!, 'stocks_and_shares_isa', !isPartner, 'gia');
        } else {
          depositToIsaWithCap(alloc.toPartnerSsIsa!, 'stocks_and_shares_isa', isPartner, 'gia');
        }
      }
      if ((alloc.toPartnerCashIsa ?? 0) > 0) {
        if (canUseOtherSpouseIsa) {
          depositToIsaWithCap(alloc.toPartnerCashIsa!, 'cash_isa', !isPartner, 'cash_savings');
        } else {
          depositToIsaWithCap(alloc.toPartnerCashIsa!, 'cash_isa', isPartner, 'cash_savings');
        }
      }
      if ((alloc.toPremiumBonds ?? 0) > 0) {
        depositPremiumBondsWithCap(alloc.toPremiumBonds!, isPartner);
      }
      if (isPartner) {
        partnerGiaPot += alloc.toGia;
        partnerGiaCostBasis += alloc.toGia;
        partnerCashSavingsPot += alloc.toCashSavings;
        partnerCashGiaPot = partnerGiaPot + partnerCashSavingsPot + partnerPremiumBondsPot;
      } else {
        primaryGiaPot += alloc.toGia;
        primaryGiaCostBasis += alloc.toGia;
        primaryCashSavingsPot += alloc.toCashSavings;
        primaryCashGiaPot = primaryGiaPot + primaryCashSavingsPot + primaryPremiumBondsPot;
      }
    };

    let priRelEarningsGrossUsedThisYear = 0;
    let partRelEarningsGrossUsedThisYear = 0;

    const computeSippAdditionWithRelief = (
      rawAmount: number,
      isGrossInput: boolean,
      isPartner: boolean
    ): number => {
      if (rawAmount <= 0) return 0;
      const ownerAge = isPartner ? partnerAge : age;
      const ownerIsRetired = isPartner ? partnerAge >= partnerRetireAge : isRetired;
      const ownerSalary = isPartner ? (profile.partnerGrossAnnualSalary || 0) : (profile.grossAnnualSalary || 0);
      const hasRelevantEarnings = !ownerIsRetired && ownerSalary > 0;
      if (isGrossInput) {
        if (hasRelevantEarnings) {
          if (isPartner) partRelEarningsGrossUsedThisYear += rawAmount;
          else priRelEarningsGrossUsedThisYear += rawAmount;
        }
        return rawAmount;
      }
      if (ownerAge >= 75) {
        return rawAmount;
      }
      if (hasRelevantEarnings) {
        // FA 2004 s.190: personal pension RAS 25% gross-up strictly capped at relevant UK earnings (min £3,600 gross)
        const maxRelGross = Math.max(3600, ownerSalary);
        const usedGross = isPartner ? partRelEarningsGrossUsedThisYear : priRelEarningsGrossUsedThisYear;
        const remGrossHeadroom = Math.max(0, maxRelGross - usedGross);
        const maxNetForRelief = remGrossHeadroom * 0.8;
        const eligibleNet = Math.min(rawAmount, maxNetForRelief);
        const grossAdded = rawAmount + eligibleNet * 0.25;
        if (isPartner) partRelEarningsGrossUsedThisYear += eligibleNet * 1.25;
        else priRelEarningsGrossUsedThisYear += eligibleNet * 1.25;
        return grossAdded;
      }
      // Retired / no relevant earnings (under age 75): HMRC £2,880 net/yr (£3,600 gross) relief cap
      const usedNet = isPartner ? partRetiredSippNetUsedThisYear : priRetiredSippNetUsedThisYear;
      const eligibleNet = Math.min(rawAmount, Math.max(0, 2880 - usedNet));
      if (isPartner) partRetiredSippNetUsedThisYear += eligibleNet;
      else priRetiredSippNetUsedThisYear += eligibleNet;
      return rawAmount + eligibleNet * 0.25;
    };

    // Property Downsizing Event
    if (profile.propertyDownsizePlan?.enabled && !hasDownsized && age >= profile.propertyDownsizePlan.downsizeAge) {
      const plan = profile.propertyDownsizePlan;
      
      // Calculate SDLT on the new property (inflated to today's nominal terms using general inflation)
      const targetNewPropertyCostNominal = plan.targetNewPropertyCostToday * inflationFactor;
      const stampDuty = calculateUKStampDuty(targetNewPropertyCostNominal, plan.stampDutySecondHomeSurcharge);
      
      // Calculate selling costs on the current property
      const sellingCosts = currentPropertyValue * (plan.sellingCostsPercent / 100);
      
      // Deduct any outstanding mortgage balance from exact amortized schedule
      let outstandingMortgageToClear = 0;
      if (profile.mortgage?.enabled) {
        outstandingMortgageToClear = mortgageStep ? mortgageStep.openingBalance : 0;
      }

      // Calculate Net Equity
      const netEquityReleased = currentPropertyValue - outstandingMortgageToClear - targetNewPropertyCostNominal - stampDuty - sellingCosts;

      // Inject Equity
      if (netEquityReleased > 0) {
        propertyDownsizeEquityReleasedThisYear = netEquityReleased;
        const splitRatio = profile.isCouplePlanning && !partnerDead ? 0.5 : 1;
        const primaryShare = netEquityReleased * splitRatio;
        const partnerShare = netEquityReleased - primaryShare;

        if (plan.destinationPot === 'isa') {
          depositToIsaWithCap(primaryShare, 'stocks_and_shares_isa', false, 'gia');
          if (partnerShare > 0) {
            depositToIsaWithCap(partnerShare, 'stocks_and_shares_isa', true, 'gia');
          }
        } else if (plan.destinationPot === 'cash') {
          primaryCashSavingsPot += primaryShare;
          primaryCashGiaPot = primaryGiaPot + primaryCashSavingsPot + primaryPremiumBondsPot;
          if (partnerShare > 0) {
            partnerCashSavingsPot += partnerShare;
            partnerCashGiaPot = partnerGiaPot + partnerCashSavingsPot + partnerPremiumBondsPot;
          }
        } else if (plan.destinationPot === 'cash_isa') {
          depositToIsaWithCap(primaryShare, 'cash_isa', false, 'cash_savings');
          if (partnerShare > 0) {
            depositToIsaWithCap(partnerShare, 'cash_isa', true, 'cash_savings');
          }
        } else {
          primaryGiaPot += primaryShare;
          primaryGiaCostBasis += primaryShare;
          primaryCashGiaPot = primaryGiaPot + primaryCashSavingsPot + primaryPremiumBondsPot;
          if (partnerShare > 0) {
            partnerGiaPot += partnerShare;
            partnerGiaCostBasis += partnerShare;
            partnerCashGiaPot = partnerGiaPot + partnerCashSavingsPot + partnerPremiumBondsPot;
          }
        }
        isaPot = primaryIsaPot + partnerIsaPot;
        giaPot = primaryGiaPot + partnerGiaPot;
        cashSavingsPot = primaryCashSavingsPot + partnerCashSavingsPot;
        premiumBondsPot = primaryPremiumBondsPot + partnerPremiumBondsPot; cashGiaPot = giaPot + cashSavingsPot + premiumBondsPot;
      }
      
      hasDownsized = true;
    }

    // Partner Mortality Inheritance
    if (profile.isCouplePlanning && !partnerDead && partnerAge >= (profile.partnerLifeExpectancyAge ?? profile.lifeExpectancyAge ?? 95)) {
      partnerDead = true;
      partIsaSubscribedThisYear = 0;
      partnerLisaContribsThisYear = 0;
      
      // P1-2: Distinguish Pre-75 vs Post-75 Partner Death Beneficiary FAD (ITEPA 2003 s.579CZA)
      // - Death before age 75: Beneficiary FAD is 0% Income Tax and does NOT consume beneficiary's LSA or generate further PCLS.
      // - Death at/after age 75: Inherited pension is 100% taxable at beneficiary's marginal income tax rate; no further PCLS.
      const partnerAgeAtDeath = partnerAge;
      if (partnerAgeAtDeath < 75) {
        primaryTaxFreeInheritedPensionPot += partnerPensionPot;
      } else {
        primaryCrystallisedPot += partnerPensionPot;
      }
      primaryPensionPot = primaryUncrystallisedPot + primaryCrystallisedPot + primaryTaxFreeInheritedPensionPot;
      
      partnerPensionPot = 0;
      partnerUncrystallisedPot = 0;
      partnerCrystallisedPot = 0;

      // Transfer ALL ISA sub-pots to primary and zero them out to prevent ghost growth in later years.
      primaryIsaPot += partnerIsaPot;
      primarySsIsaPot += partnerSsIsaPot;
      primaryCashIsaPot += partnerCashIsaPot;
      primaryLisaPot += partnerLisaPot;
      partnerIsaPot = 0;
      partnerSsIsaPot = 0;
      partnerCashIsaPot = 0;
      partnerLisaPot = 0;

      primaryCashGiaPot += partnerCashGiaPot;
      primaryGiaPot += partnerGiaPot;
      primaryGiaCostBasis += partnerGiaPot; // UK TCGA 1992 s.62 probate uplift on death to market value
      primaryCashSavingsPot += partnerCashSavingsPot;
      const inheritedPb = partnerPremiumBondsPot;
      partnerPremiumBondsPot = 0;
      partnerCashGiaPot = 0;
      partnerGiaPot = 0;
      partnerGiaCostBasis = 0;
      partnerCashSavingsPot = 0;
      if (inheritedPb > 0) {
        const pbHeadroom = Math.max(0, 50000 - primaryPremiumBondsPot);
        const toPb = Math.min(inheritedPb, pbHeadroom);
        primaryPremiumBondsPot += toPb;
        primaryCashSavingsPot += inheritedPb - toPb;
      }
    }

    const partnerCanAccessPension = profile.isCouplePlanning && !partnerDead && partnerAge >= partnerPensionAccessAge;

    const primaryPensionPotBeforePcls = Math.round(primaryPensionPot);
    const partnerPensionPotBeforePcls = Math.round(partnerPensionPot);

    let primaryCrystallisedThisYear = 0;
    let partnerCrystallisedThisYear = 0;
    let primaryPclsDrawnThisYear = 0;
    let partnerPclsDrawnThisYear = 0;
    let primaryPclsSpentOrDebt = 0;
    let partnerPclsSpentOrDebt = 0;

    const isUpfrontPrimary = (profile.crystallisationMode === 'upfront') || (!profile.crystallisationMode && profile.takeLumpSumAtStart);
    const isUpfrontPartner = (profile.partnerCrystallisationMode === 'upfront') || (!profile.partnerCrystallisationMode && (profile.partnerTakeLumpSumAtStart ?? profile.takeLumpSumAtStart));

    // Defined Benefit (DB) pensions processing - evaluated before DC crystallisation so contractual DB lump sums take precedence & reserve LSA
    const activeDbPensions = (profile.dbPensions || []).filter((p) => p.enabled);
    let primaryDbPensionReceived = 0;
    let partnerDbPensionReceived = 0;
    let dbTaxFreeLumpSumReceived = 0;
    let primaryDbLumpSumSpentOrDebt = 0;
    let partnerDbLumpSumSpentOrDebt = 0;

    activeDbPensions.forEach((db) => {
      const isPartner = db.owner === 'partner';
      if (isPartner && (!profile.isCouplePlanning || partnerDead)) return;

      const evalAge = isPartner ? partnerAge : age;

      const dbStartAge = db.startAge || 65;
      const isStartAgeReached = evalAge >= dbStartAge;
      const isUntilAge = db.durationOption === 'until_age' || (db.endAge !== undefined && db.endAge > 0);
      const isBeforeEndAge = !isUntilAge || (db.endAge !== undefined && evalAge <= db.endAge);

      if (isStartAgeReached && isBeforeEndAge) {
        const ownerCurrentAge = isPartner ? safePartnerCurrentAge : safeCurrentAge;
        const effectiveStartAge = Math.max(dbStartAge, ownerCurrentAge);
        const yearsInPayment = Math.max(0, evalAge - effectiveStartAge);
        const dbEscalation = db.inflationLinked
          ? Math.pow(1 + inflation, yearsInPayment)
          : 1;
        const dbIncome = db.annualIncome * dbEscalation;
        if (isPartner) partnerDbPensionReceived += dbIncome;
        else primaryDbPensionReceived += dbIncome;
      }
      if (evalAge === dbStartAge && db.taxFreeLumpSum > 0) {
        const maxLsa = profile.isCouplePlanning && isPartner ? partnerMaxLsa : primaryMaxLsa;
        const cumTaxFree = profile.isCouplePlanning && isPartner ? partnerCumulativeTaxFreeDrawn : primaryCumulativeTaxFreeDrawn;
        const remLsa = Math.max(0, maxLsa - cumTaxFree);
        const lumpSumReceived = Math.min(db.taxFreeLumpSum, remLsa);
        dbTaxFreeLumpSumReceived += lumpSumReceived;
        if (profile.isCouplePlanning && isPartner) {
          partnerCumulativeTaxFreeDrawn += lumpSumReceived;
        } else {
          primaryCumulativeTaxFreeDrawn += lumpSumReceived;
        }
        const target = db.targetPot || 'cash_savings';
        const isPartnerTarget = Boolean(profile.isCouplePlanning && isPartner);
        if (target === 'spend_clear_debt') {
          if (isPartnerTarget) partnerDbLumpSumSpentOrDebt += lumpSumReceived;
          else primaryDbLumpSumSpentOrDebt += lumpSumReceived;
        } else if (target === 'stocks_and_shares_isa') {
          depositToIsaWithCap(lumpSumReceived, 'stocks_and_shares_isa', isPartnerTarget, 'gia');
        } else if (target === 'cash_isa') {
          depositToIsaWithCap(lumpSumReceived, 'cash_isa', isPartnerTarget, 'cash_savings');
        } else if (target === 'lisa') {
          depositToIsaWithCap(lumpSumReceived, 'lisa', isPartnerTarget, 'gia');
        } else if (target === 'gia') {
          if (isPartnerTarget) {
            partnerGiaPot += lumpSumReceived;
            partnerGiaCostBasis += lumpSumReceived;
            partnerCashGiaPot = partnerGiaPot + partnerCashSavingsPot + partnerPremiumBondsPot;
          } else {
            primaryGiaPot += lumpSumReceived;
            primaryGiaCostBasis += lumpSumReceived;
            primaryCashGiaPot = primaryGiaPot + primaryCashSavingsPot + primaryPremiumBondsPot;
          }
        } else if (target === 'premium_bonds') {
          depositPremiumBondsWithCap(lumpSumReceived, isPartnerTarget);
        } else {
          if (isPartnerTarget) {
            partnerCashSavingsPot += lumpSumReceived;
            partnerCashGiaPot = partnerGiaPot + partnerCashSavingsPot + partnerPremiumBondsPot;
          } else {
            primaryCashSavingsPot += lumpSumReceived;
            primaryCashGiaPot = primaryGiaPot + primaryCashSavingsPot + primaryPremiumBondsPot;
          }
        }
        isaPot = primaryIsaPot + partnerIsaPot;
        giaPot = primaryGiaPot + partnerGiaPot;
        cashSavingsPot = primaryCashSavingsPot + partnerCashSavingsPot;
        premiumBondsPot = primaryPremiumBondsPot + partnerPremiumBondsPot; cashGiaPot = giaPot + cashSavingsPot + premiumBondsPot;
      }
    });

    const dbPensionIncomeReceived = primaryDbPensionReceived + partnerDbPensionReceived;

    // 1. Phased Crystallisation Tranches - Primary (requires age >= pensionAccessAge NMPA)
    const primaryActiveTranches = isPhasedPrimary && age >= pensionAccessAge
      ? (profile.crystallisationTranches || []).filter(
          (t) => t.enabled && (t.owner || 'primary') !== 'partner' && (
            t.frequency === 'recurring'
              ? (age >= t.age && (!t.endAge || age <= t.endAge))
              : (t.age === age)
          )
        )
      : [];
    if (age >= pensionAccessAge && primaryUncrystallisedPot > 0 && primaryActiveTranches.length > 0) {
      for (const tranche of primaryActiveTranches) {
        if (primaryUncrystallisedPot <= 0) break;
        const requestedGross = tranche.amount;
        const pclsPct = Math.min(25, Math.max(0, tranche.pclsPercent ?? 25)) / 100;
        const pendingPrimaryDbLumpSum = activeDbPensions
          .filter((db) => (db.owner || 'primary') !== 'partner' && (db.startAge || 65) > age && db.taxFreeLumpSum > 0)
          .reduce((sum, db) => sum + db.taxFreeLumpSum, 0);
        const remainingLsa = Math.max(0, primaryMaxLsa - primaryCumulativeTaxFreeDrawn - pendingPrimaryDbLumpSum);
        const maxGrossForLsa = pclsPct > 0 ? Math.floor(remainingLsa / pclsPct) : primaryUncrystallisedPot;
        const grossCrystallised = Math.min(primaryUncrystallisedPot, requestedGross, maxGrossForLsa);
        if (grossCrystallised <= 0) continue;

        const pclsAmount = Math.min(grossCrystallised * pclsPct, remainingLsa);
        const crystallisedDrawdownRemaining = Math.max(0, grossCrystallised - pclsAmount);

        primaryCrystallisedPot += crystallisedDrawdownRemaining;
        primaryUncrystallisedPot -= grossCrystallised;
        primaryCumulativeTaxFreeDrawn += pclsAmount;
        primaryCrystallisedThisYear += grossCrystallised;
        primaryPclsDrawnThisYear += pclsAmount;

        primaryPensionPot = primaryUncrystallisedPot + primaryCrystallisedPot + primaryTaxFreeInheritedPensionPot;

        // Route PCLS cash into chosen target pot / splits (enforcing annual ISA allowance)
        if (pclsAmount > 0) {
          const alloc = allocateLumpSumToPots(pclsAmount, tranche.targetPot || profile.lumpSumTargetPot, tranche.splits || profile.lumpSumSplits);
          depositAllocatedPclsToPots(alloc, false);
          primaryPclsSpentOrDebt += alloc.spentOrDebt;
        }
      }
      pensionPot = primaryPensionPot + partnerPensionPot;
      isaPot = primaryIsaPot + partnerIsaPot;
      giaPot = primaryGiaPot + partnerGiaPot;
      cashSavingsPot = primaryCashSavingsPot + partnerCashSavingsPot;
      premiumBondsPot = primaryPremiumBondsPot + partnerPremiumBondsPot; cashGiaPot = giaPot + cashSavingsPot + premiumBondsPot;
    }

    // 2. Phased Crystallisation Tranches - Partner (requires partnerAge >= partnerPensionAccessAge NMPA)
    const partnerActiveTranches = isPhasedPartner && partnerCanAccessPension
      ? (profile.partnerCrystallisationTranches || profile.crystallisationTranches || []).filter(
          (t) => t.enabled && t.owner === 'partner' && (
            t.frequency === 'recurring'
              ? (partnerAge >= t.age && (!t.endAge || partnerAge <= t.endAge))
              : (t.age === partnerAge)
          )
        )
      : [];
    if (profile.isCouplePlanning && !partnerDead && partnerCanAccessPension && partnerUncrystallisedPot > 0 && partnerActiveTranches.length > 0) {
      for (const tranche of partnerActiveTranches) {
        if (partnerUncrystallisedPot <= 0) break;
        const requestedGross = tranche.amount;
        const pclsPct = Math.min(25, Math.max(0, tranche.pclsPercent ?? 25)) / 100;
        const pendingPartnerDbLumpSum = activeDbPensions
          .filter((db) => db.owner === 'partner' && (db.startAge || 65) > partnerAge && db.taxFreeLumpSum > 0)
          .reduce((sum, db) => sum + db.taxFreeLumpSum, 0);
        const remainingLsa = Math.max(0, partnerMaxLsa - partnerCumulativeTaxFreeDrawn - pendingPartnerDbLumpSum);
        const maxGrossForLsa = pclsPct > 0 ? Math.floor(remainingLsa / pclsPct) : partnerUncrystallisedPot;
        const grossCrystallised = Math.min(partnerUncrystallisedPot, requestedGross, maxGrossForLsa);
        if (grossCrystallised <= 0) continue;

        const pclsAmount = Math.min(grossCrystallised * pclsPct, remainingLsa);
        const crystallisedDrawdownRemaining = Math.max(0, grossCrystallised - pclsAmount);

        partnerCrystallisedPot += crystallisedDrawdownRemaining;
        partnerUncrystallisedPot -= grossCrystallised;
        partnerCumulativeTaxFreeDrawn += pclsAmount;
        partnerCrystallisedThisYear += grossCrystallised;
        partnerPclsDrawnThisYear += pclsAmount;

        partnerPensionPot = partnerUncrystallisedPot + partnerCrystallisedPot;

        if (pclsAmount > 0) {
          const alloc = allocateLumpSumToPots(pclsAmount, tranche.targetPot || profile.partnerLumpSumTargetPot, tranche.splits || profile.partnerLumpSumSplits);
          depositAllocatedPclsToPots(alloc, true);
          partnerPclsSpentOrDebt += alloc.spentOrDebt;
        }
      }
      pensionPot = primaryPensionPot + partnerPensionPot;
      isaPot = primaryIsaPot + partnerIsaPot;
      giaPot = primaryGiaPot + partnerGiaPot;
      cashSavingsPot = primaryCashSavingsPot + partnerCashSavingsPot;
      premiumBondsPot = primaryPremiumBondsPot + partnerPremiumBondsPot; cashGiaPot = giaPot + cashSavingsPot + premiumBondsPot;
    }

    // 3. Upfront Tax-Free Lump Sum (PCLS) extraction for Primary
    if (
      isUpfrontPrimary &&
      !pclsTaken &&
      age >= lumpSumTakeAge &&
      canAccessPension &&
      primaryUncrystallisedPot > 0 &&
      !annuityPurchasedPrimary &&
      (profile.pclsLumpSumPercent ?? 25) > 0
    ) {
      const lumpSumPercent = Math.min(25, profile.pclsLumpSumPercent ?? 25) / 100;
      const pendingPrimaryDbLumpSum = activeDbPensions
        .filter((db) => (db.owner || 'primary') !== 'partner' && (db.startAge || 65) > age && db.taxFreeLumpSum > 0)
        .reduce((sum, db) => sum + db.taxFreeLumpSum, 0);
      const remainingLsa = Math.max(0, primaryMaxLsa - primaryCumulativeTaxFreeDrawn - pendingPrimaryDbLumpSum);
      const pclsAmount = Math.min(primaryUncrystallisedPot * lumpSumPercent, remainingLsa);
      
      const crystallisedTotal = Math.min(primaryUncrystallisedPot, pclsAmount * 4);
      const crystallisedDrawdownRemaining = Math.max(0, crystallisedTotal - pclsAmount);

      primaryCrystallisedPot += crystallisedDrawdownRemaining;
      primaryUncrystallisedPot = Math.max(0, primaryUncrystallisedPot - crystallisedTotal);
      primaryCumulativeTaxFreeDrawn += pclsAmount;
      primaryCrystallisedThisYear += crystallisedTotal;
      primaryPclsDrawnThisYear += pclsAmount;

      primaryPensionPot = primaryUncrystallisedPot + primaryCrystallisedPot + primaryTaxFreeInheritedPensionPot;

      // Add PCLS into Primary's chosen target pots / splits (enforcing annual ISA allowance)
      const primaryAlloc = allocateLumpSumToPots(pclsAmount, profile.lumpSumTargetPot, profile.lumpSumSplits);
      depositAllocatedPclsToPots(primaryAlloc, false);
      primaryPclsSpentOrDebt += primaryAlloc.spentOrDebt;

      pensionPot = primaryPensionPot + partnerPensionPot;
      isaPot = primaryIsaPot + partnerIsaPot;
      giaPot = primaryGiaPot + partnerGiaPot;
      cashSavingsPot = primaryCashSavingsPot + partnerCashSavingsPot;
      premiumBondsPot = primaryPremiumBondsPot + partnerPremiumBondsPot; cashGiaPot = giaPot + cashSavingsPot + premiumBondsPot;
      pclsTaken = true;
    }

    // 4. Upfront Tax-Free Lump Sum (PCLS) extraction for Partner
    if (
      profile.isCouplePlanning &&
      !partnerDead &&
      isUpfrontPartner &&
      !partnerPclsTaken &&
      partnerAge >= partnerLumpSumTakeAge &&
      partnerCanAccessPension &&
      partnerUncrystallisedPot > 0 &&
      !annuityPurchasedPartner &&
      (profile.partnerPclsLumpSumPercent ?? 25) > 0
    ) {
      const partnerLumpSumPercent = Math.min(25, profile.partnerPclsLumpSumPercent ?? 25) / 100;
      const pendingPartnerDbLumpSum = activeDbPensions
        .filter((db) => db.owner === 'partner' && (db.startAge || 65) > partnerAge && db.taxFreeLumpSum > 0)
        .reduce((sum, db) => sum + db.taxFreeLumpSum, 0);
      const remainingLsa = Math.max(0, partnerMaxLsa - partnerCumulativeTaxFreeDrawn - pendingPartnerDbLumpSum);
      const partnerPclsAmount = Math.min(partnerUncrystallisedPot * partnerLumpSumPercent, remainingLsa);
      
      const crystallisedTotal = Math.min(partnerUncrystallisedPot, partnerPclsAmount * 4);
      const crystallisedDrawdownRemaining = Math.max(0, crystallisedTotal - partnerPclsAmount);

      partnerCrystallisedPot += crystallisedDrawdownRemaining;
      partnerUncrystallisedPot = Math.max(0, partnerUncrystallisedPot - crystallisedTotal);
      partnerCumulativeTaxFreeDrawn += partnerPclsAmount;
      partnerCrystallisedThisYear += crystallisedTotal;
      partnerPclsDrawnThisYear += partnerPclsAmount;

      partnerPensionPot = partnerUncrystallisedPot + partnerCrystallisedPot;

      // Add Partner PCLS into Partner's chosen target pots / splits (enforcing annual ISA allowance)
      const partnerAlloc = allocateLumpSumToPots(partnerPclsAmount, profile.partnerLumpSumTargetPot, profile.partnerLumpSumSplits);
      depositAllocatedPclsToPots(partnerAlloc, true);
      partnerPclsSpentOrDebt += partnerAlloc.spentOrDebt;

      pensionPot = primaryPensionPot + partnerPensionPot;
      isaPot = primaryIsaPot + partnerIsaPot;
      giaPot = primaryGiaPot + partnerGiaPot;
      cashSavingsPot = primaryCashSavingsPot + partnerCashSavingsPot;
      premiumBondsPot = primaryPremiumBondsPot + partnerPremiumBondsPot; cashGiaPot = giaPot + cashSavingsPot + premiumBondsPot;
      partnerPclsTaken = true;
    }

    // Add annual regular monthly contributions for current year into pots prior to custom lump sums and transfers
    const primaryPensionContribThisYr = primaryWorkScale > 0
      ? (primaryTaxThisYr.regularPensionContributionsAnnual ?? primaryTaxThisYr.totalPensionContributionsAnnual) * primaryWorkScale
      : 0;
    const primaryTotalIsaContribs = primaryTaxThisYr.totalIsaContributionsAnnual || 0;
    const primaryRegSsIsaContrib = primaryTaxThisYr.regularSsIsaContributionsAnnual ?? 
                                   (primaryTaxThisYr.regularIsaContributionsAnnual ?? primaryTotalIsaContribs);
    const primaryRegCashIsaContrib = primaryTaxThisYr.regularCashIsaContributionsAnnual ?? 0;
    const primaryRegLisaContrib = primaryTaxThisYr.regularLisaContributionsAnnual ?? 0;
    // P3-1: LISA Age-40 Opening Rule Guard (SI 2017/466) — cannot open a new LISA at age 40-49 when balance <= 0
    const primaryLisaOpeningBlocked = age >= LISA_MAX_OPENING_AGE && age < 50 && primaryLisaPot <= 0 && primaryRegLisaContrib > 0;
    const primaryEffectiveLisaBonus = primaryLisaOpeningBlocked ? 0 : primaryTaxThisYr.lisaGovernmentBonusAnnual;
    if (primaryLisaOpeningBlocked) {
      primaryLisaContribsThisYear = 0;
    }

    const primarySsIsaContribThisYr = primaryWorkScale > 0
      ? (primaryRegSsIsaContrib + (primaryLisaOpeningBlocked ? primaryRegLisaContrib : 0)) * primaryWorkScale
      : 0;
    const primaryCashIsaContribThisYr = primaryWorkScale > 0 ? primaryRegCashIsaContrib * primaryWorkScale : 0;
    const primaryLisaContribThisYr = primaryWorkScale > 0 && !primaryLisaOpeningBlocked
      ? (primaryRegLisaContrib + primaryEffectiveLisaBonus) * primaryWorkScale
      : 0;
    const primaryIsaContribThisYr = primarySsIsaContribThisYr + primaryCashIsaContribThisYr + primaryLisaContribThisYr;
    const primaryCashGiaPotContribThisYr = primaryWorkScale > 0
      ? (primaryTaxThisYr.regularCashGiaContributionsAnnual ?? primaryTaxThisYr.totalCashGiaContributionsAnnual ?? 0) * primaryWorkScale
      : 0;
    // Split contributions into separate GIA and Cash Savings pots
    const primaryGiaContribThisYr = primaryWorkScale > 0 ? (primaryTaxThisYr.regularGiaContributionsAnnual ?? 0) * primaryWorkScale : 0;
    const primaryCashSavingsContribThisYr = primaryWorkScale > 0 ? (primaryTaxThisYr.regularCashSavingsContributionsAnnual ?? 0) * primaryWorkScale : 0;

    let partnerPContribThisYr = 0;
    let partnerIContribThisYr = 0;
    let partnerSsIContribThisYr = 0;
    let partnerCashIContribThisYr = 0;
    let partnerLisaContribThisYr = 0;
    let partnerEffectiveLisaBonus = 0;
    let partnerCContribThisYr = 0;
    let partnerGiaContribThisYr = 0;
    let partnerCashSavingsContribThisYr = 0;

    if (profile.isCouplePlanning && !partnerDead && partnerTaxThisYr && partnerAgeForYr !== undefined) {
      if (partnerAgeForYr < partnerRetireAge) {
        partnerPContribThisYr = partnerTaxThisYr.regularPensionContributionsAnnual ?? partnerTaxThisYr.totalPensionContributionsAnnual;
        const partnerTotalIsaContribs = partnerTaxThisYr.totalIsaContributionsAnnual || 0;
        const partnerRegSsIsaContrib = partnerTaxThisYr.regularSsIsaContributionsAnnual ?? 
                                       (partnerTaxThisYr.regularIsaContributionsAnnual ?? partnerTotalIsaContribs);
        const partnerRegCashIsaContrib = partnerTaxThisYr.regularCashIsaContributionsAnnual ?? 0;
        const partnerRegLisaContrib = partnerTaxThisYr.regularLisaContributionsAnnual ?? 0;
        const partnerLisaOpeningBlocked = partnerAgeForYr >= LISA_MAX_OPENING_AGE && partnerAgeForYr < 50 && partnerLisaPot <= 0 && partnerRegLisaContrib > 0;
        partnerEffectiveLisaBonus = partnerLisaOpeningBlocked ? 0 : partnerTaxThisYr.lisaGovernmentBonusAnnual;
        if (partnerLisaOpeningBlocked) {
          partnerLisaContribsThisYear = 0;
        }
        
        partnerSsIContribThisYr = partnerRegSsIsaContrib + (partnerLisaOpeningBlocked ? partnerRegLisaContrib : 0);
        partnerCashIContribThisYr = partnerRegCashIsaContrib;
        partnerLisaContribThisYr = partnerLisaOpeningBlocked ? 0 : (partnerRegLisaContrib + partnerEffectiveLisaBonus);
        partnerIContribThisYr = partnerSsIContribThisYr + partnerCashIContribThisYr + partnerLisaContribThisYr;
        partnerCContribThisYr = partnerTaxThisYr.regularCashGiaContributionsAnnual ?? partnerTaxThisYr.totalCashGiaContributionsAnnual ?? 0;
        partnerGiaContribThisYr = partnerTaxThisYr.regularGiaContributionsAnnual ?? 0;
        partnerCashSavingsContribThisYr = partnerTaxThisYr.regularCashSavingsContributionsAnnual ?? 0;
      }
    }

    primaryUncrystallisedPot += primaryPensionContribThisYr;
    primaryPensionPot = primaryUncrystallisedPot + primaryCrystallisedPot + primaryTaxFreeInheritedPensionPot;
    primarySsIsaPot += primarySsIsaContribThisYr;
    primaryCashIsaPot += primaryCashIsaContribThisYr;
    primaryLisaPot += primaryLisaContribThisYr;
    primaryIsaPot = primarySsIsaPot + primaryCashIsaPot + primaryLisaPot;
    primaryGiaPot += primaryGiaContribThisYr;
    primaryCashSavingsPot += primaryCashSavingsContribThisYr;
    primaryCashGiaPot = primaryGiaPot + primaryCashSavingsPot + primaryPremiumBondsPot;

    if (profile.isCouplePlanning && !partnerDead) {
      partnerUncrystallisedPot += partnerPContribThisYr;
      partnerPensionPot += partnerPContribThisYr;
      partnerSsIsaPot += partnerSsIContribThisYr;
      partnerCashIsaPot += partnerCashIContribThisYr;
      partnerLisaPot += partnerLisaContribThisYr;
      partnerIsaPot = partnerSsIsaPot + partnerCashIsaPot + partnerLisaPot;
      partnerGiaPot += partnerGiaContribThisYr;
      partnerCashSavingsPot += partnerCashSavingsContribThisYr;
      partnerCashGiaPot = partnerGiaPot + partnerCashSavingsPot + partnerPremiumBondsPot;
    }

    pensionPot = primaryPensionPot + partnerPensionPot;
    isaPot = primaryIsaPot + partnerIsaPot;
    giaPot = primaryGiaPot + partnerGiaPot;
    cashSavingsPot = primaryCashSavingsPot + partnerCashSavingsPot;
    premiumBondsPot = primaryPremiumBondsPot + partnerPremiumBondsPot; cashGiaPot = giaPot + cashSavingsPot + premiumBondsPot;

    // Process One-Off Gross Lump Sum Contributions for this calendar year
    const activeOneOffs = (profile.oneOffContributions || []).filter((c) => c.enabled && c.frequency !== 'regular_monthly');
    let oneOffInflowsThisYear = 0;

    activeOneOffs.forEach((contrib) => {
      const isPartner = contrib.owner === 'partner';
      if (isPartner && (!profile.isCouplePlanning || partnerDead)) return;

      let contribYear: number | undefined;
      if (contrib.date) {
        contribYear = parseInt(contrib.date.split('-')[0], 10);
      }

      if (contribYear !== undefined && !isNaN(contribYear) && contribYear === calendarYear) {
        const rawGross = Number(contrib.grossAmount) || 0;
        const gross = contrib.inflationLinked === true ? rawGross * inflationFactor : rawGross;
        if (gross > 0) {
          oneOffInflowsThisYear += gross;
          if (contrib.targetPot === 'workplace_pension') {
            if (isPartner) {
              partnerPensionPot += gross;
              partnerUncrystallisedPot += gross;
              partOneOffDcContribThisYear += gross;
            } else {
              primaryUncrystallisedPot += gross;
              primaryPensionPot = primaryUncrystallisedPot + primaryCrystallisedPot + primaryTaxFreeInheritedPensionPot;
              priOneOffDcContribThisYear += gross;
            }
          } else if (contrib.targetPot === 'sipp') {
            const sippGross = contrib.sippContributionType === 'employer'
              ? gross
              : computeSippAdditionWithRelief(gross, contrib.sippContributionType === 'gross', isPartner);
            if (isPartner) {
              partnerPensionPot += sippGross;
              partnerUncrystallisedPot += sippGross;
              partOneOffDcContribThisYear += sippGross;
            } else {
              primaryUncrystallisedPot += sippGross;
              primaryPensionPot = primaryUncrystallisedPot + primaryCrystallisedPot + primaryTaxFreeInheritedPensionPot;
              priOneOffDcContribThisYear += sippGross;
            }
          } else if (contrib.targetPot === 'stocks_and_shares_isa') {
            depositToIsaWithCap(gross, 'stocks_and_shares_isa', isPartner, 'gia');
          } else if (contrib.targetPot === 'cash_isa') {
            depositToIsaWithCap(gross, 'cash_isa', isPartner, 'cash_savings');
          } else if (contrib.targetPot === 'lisa') {
            depositToIsaWithCap(gross, 'lisa', isPartner, 'gia');
          } else if (contrib.targetPot === 'gia') {
            if (isPartner) {
              partnerGiaPot += gross;
              partnerGiaCostBasis += gross;
              partnerCashGiaPot = partnerGiaPot + partnerCashSavingsPot + partnerPremiumBondsPot;
            } else {
              primaryGiaPot += gross;
              primaryGiaCostBasis += gross;
              primaryCashGiaPot = primaryGiaPot + primaryCashSavingsPot + primaryPremiumBondsPot;
            }
          } else if (contrib.targetPot === 'cash_savings') {
            if (isPartner) {
              partnerCashSavingsPot += gross;
              partnerCashGiaPot = partnerGiaPot + partnerCashSavingsPot + partnerPremiumBondsPot;
            } else {
              primaryCashSavingsPot += gross;
              primaryCashGiaPot = primaryGiaPot + primaryCashSavingsPot + primaryPremiumBondsPot;
            }
          }
        }
      }
    });

    pensionPot = primaryPensionPot + partnerPensionPot;
    isaPot = primaryIsaPot + partnerIsaPot;
    giaPot = primaryGiaPot + partnerGiaPot;
    cashSavingsPot = primaryCashSavingsPot + partnerCashSavingsPot;
    premiumBondsPot = primaryPremiumBondsPot + partnerPremiumBondsPot; cashGiaPot = giaPot + cashSavingsPot + premiumBondsPot;

    // Process Investment Pot Transfers for this calendar year or age
    const activeTransfers = (profile.potTransfers || []).filter((t) => t.enabled);
    activeTransfers.forEach((transfer) => {
      const isSrcPartner = (transfer.owner || 'primary') === 'partner';
      const isDstPartner = (transfer.destinationOwner || transfer.owner || 'primary') === 'partner';
      if ((isSrcPartner || isDstPartner) && (!profile.isCouplePlanning || partnerDead)) return;

      let match = false;
      if (transfer.transferDate) {
        const transferYear = parseTransferYear(transfer.transferDate);
        if (transferYear !== undefined && transferYear === calendarYear) {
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
        const srcIsSsIsa = transfer.sourcePot === 'stocks_and_shares_isa';
        const srcIsCashIsa = transfer.sourcePot === 'cash_isa';
        const srcIsLisa = transfer.sourcePot === 'lisa';
        const srcIsIsa = srcIsSsIsa || srcIsCashIsa || srcIsLisa;
        const srcIsGia = transfer.sourcePot === 'gia';
        const srcIsCashSavings = transfer.sourcePot === 'cash_savings';

        const dstIsSipp = transfer.destinationPot === 'sipp';
        const dstIsWorkplace = transfer.destinationPot === 'workplace_pension';
        const dstIsPension = dstIsSipp || dstIsWorkplace;
        const dstIsSsIsa = transfer.destinationPot === 'stocks_and_shares_isa';
        const dstIsCashIsa = transfer.destinationPot === 'cash_isa';
        const dstIsLisa = transfer.destinationPot === 'lisa';
        const dstIsIsa = dstIsSsIsa || dstIsCashIsa || dstIsLisa;
        const dstIsGia = transfer.destinationPot === 'gia';
        const dstIsCashSavings = transfer.destinationPot === 'cash_savings';

        // Block pension -> non-pension transfers before owner pension access age (NMPA)
        const srcOwnerAge = isSrcPartner ? partnerAge : age;
        const srcAccessAge = isSrcPartner ? partnerPensionAccessAge : pensionAccessAge;
        if (srcIsPension && !dstIsPension && srcOwnerAge < srcAccessAge) {
          return;
        }
        // Note: HMRC's 19 Nov 2026 publications revoked the proposed £12k under-65 Cash ISA limit & transfer restriction;
        // S&S ISA -> Cash ISA transfers remain permitted within the £20k annual ISA subscription rules.

        let availableSrc = 0;
        if (isSrcPartner) {
          availableSrc = srcIsPension ? partnerPensionPot : srcIsSsIsa ? partnerSsIsaPot : srcIsCashIsa ? partnerCashIsaPot : srcIsLisa ? partnerLisaPot : srcIsGia ? partnerGiaPot : srcIsCashSavings ? partnerCashSavingsPot : 0;
        } else {
          availableSrc = srcIsPension ? primaryPensionPot : srcIsSsIsa ? primarySsIsaPot : srcIsCashIsa ? primaryCashIsaPot : srcIsLisa ? primaryLisaPot : srcIsGia ? primaryGiaPot : srcIsCashSavings ? primaryCashSavingsPot : 0;
        }

        const requestedTransfer = (transfer.amount != null && transfer.amount > 0) ? transfer.amount : availableSrc;
        let actualTransfer = Math.min(requestedTransfer, Math.max(0, availableSrc));

        // Enforce ISA / LISA annual allowance on non-ISA -> ISA transfers (excess stays in source pot)
        const dstOwnerAge = isDstPartner ? partnerAge : age;
        const dstLisaBalance = isDstPartner ? partnerLisaPot : primaryLisaPot;
        const canOpenOrContribDstLisa = dstOwnerAge >= 18 && dstOwnerAge < 50 && (dstOwnerAge < LISA_MAX_OPENING_AGE || dstLisaBalance > 0);
        if (dstIsLisa && !srcIsLisa && !canOpenOrContribDstLisa) {
          actualTransfer = 0;
        } else if (dstIsIsa && !srcIsIsa) {
          const dstUsedIsa = isDstPartner ? partIsaSubscribedThisYear : priIsaSubscribedThisYear;
          const remIsa = Math.max(0, isaLimit - dstUsedIsa);
          if (dstIsLisa) {
            const dstUsedLisa = isDstPartner ? partnerLisaContribsThisYear : primaryLisaContribsThisYear;
            const remLisa = Math.max(0, lisaLimit - dstUsedLisa);
            actualTransfer = Math.min(actualTransfer, remIsa, remLisa);
          } else {
            actualTransfer = Math.min(actualTransfer, remIsa);
          }
        }

        if (actualTransfer > 0) {
          // Track crystallised vs uncrystallised portions deducted for pension sources
          let crystDeducted = 0;
          let uncrystDeducted = 0;
          let taxFreeInhDeducted = 0;
          // Track inter-spousal no-gain/no-loss GIA cost basis transfer (TCGA 1992 s.58)
          const isInterSpousalGiaTransfer = srcIsGia && dstIsGia && isSrcPartner !== isDstPartner;
          let transferredGiaBasis = 0;

          // Subtract from source
          if (isSrcPartner) {
            if (srcIsPension) {
              crystDeducted = Math.min(partnerCrystallisedPot, actualTransfer);
              partnerCrystallisedPot = Math.max(0, partnerCrystallisedPot - crystDeducted);
              uncrystDeducted = Math.min(partnerUncrystallisedPot, Math.max(0, actualTransfer - crystDeducted));
              partnerUncrystallisedPot = Math.max(0, partnerUncrystallisedPot - uncrystDeducted);
              partnerPensionPot = partnerUncrystallisedPot + partnerCrystallisedPot;
            } else if (srcIsSsIsa) {
              partnerSsIsaPot = Math.max(0, partnerSsIsaPot - actualTransfer);
              partnerIsaPot = partnerSsIsaPot + partnerCashIsaPot + partnerLisaPot;
            } else if (srcIsCashIsa) {
              partnerCashIsaPot = Math.max(0, partnerCashIsaPot - actualTransfer);
              partnerIsaPot = partnerSsIsaPot + partnerCashIsaPot + partnerLisaPot;
            } else if (srcIsLisa) {
              partnerLisaPot = Math.max(0, partnerLisaPot - actualTransfer);
              partnerIsaPot = partnerSsIsaPot + partnerCashIsaPot + partnerLisaPot;
            } else if (srcIsGia) {
              const prePartGia = partnerGiaPot;
              const propBasis = prePartGia > 0 ? Math.min(prePartGia, partnerGiaCostBasis * (actualTransfer / prePartGia)) : 0;
              transferredGiaBasis = propBasis;
              partnerGiaPot = Math.max(0, partnerGiaPot - actualTransfer);
              partnerGiaCostBasis = Math.max(0, partnerGiaCostBasis - propBasis);
              if (!isInterSpousalGiaTransfer) {
                partnerGiaTransferRealizedGainThisYear += Math.max(0, actualTransfer - propBasis);
              }
            } else if (srcIsCashSavings) {
              partnerCashSavingsPot = Math.max(0, partnerCashSavingsPot - actualTransfer);
            }
          } else {
            if (srcIsPension) {
              crystDeducted = Math.min(primaryCrystallisedPot, actualTransfer);
              primaryCrystallisedPot = Math.max(0, primaryCrystallisedPot - crystDeducted);
              uncrystDeducted = Math.min(primaryUncrystallisedPot, Math.max(0, actualTransfer - crystDeducted));
              primaryUncrystallisedPot = Math.max(0, primaryUncrystallisedPot - uncrystDeducted);
              taxFreeInhDeducted = Math.min(primaryTaxFreeInheritedPensionPot, Math.max(0, actualTransfer - crystDeducted - uncrystDeducted));
              primaryTaxFreeInheritedPensionPot = Math.max(0, primaryTaxFreeInheritedPensionPot - taxFreeInhDeducted);
              primaryPensionPot = primaryUncrystallisedPot + primaryCrystallisedPot + primaryTaxFreeInheritedPensionPot;
            } else if (srcIsSsIsa) {
              primarySsIsaPot = Math.max(0, primarySsIsaPot - actualTransfer);
              primaryIsaPot = primarySsIsaPot + primaryCashIsaPot + primaryLisaPot;
            } else if (srcIsCashIsa) {
              primaryCashIsaPot = Math.max(0, primaryCashIsaPot - actualTransfer);
              primaryIsaPot = primarySsIsaPot + primaryCashIsaPot + primaryLisaPot;
            } else if (srcIsLisa) {
              primaryLisaPot = Math.max(0, primaryLisaPot - actualTransfer);
              primaryIsaPot = primarySsIsaPot + primaryCashIsaPot + primaryLisaPot;
            } else if (srcIsGia) {
              const prePriGia = primaryGiaPot;
              const propBasis = prePriGia > 0 ? Math.min(prePriGia, primaryGiaCostBasis * (actualTransfer / prePriGia)) : 0;
              transferredGiaBasis = propBasis;
              primaryGiaPot = Math.max(0, primaryGiaPot - actualTransfer);
              primaryGiaCostBasis = Math.max(0, primaryGiaCostBasis - propBasis);
              if (!isInterSpousalGiaTransfer) {
                primaryGiaTransferRealizedGainThisYear += Math.max(0, actualTransfer - propBasis);
              }
            } else if (srcIsCashSavings) {
              primaryCashSavingsPot = Math.max(0, primaryCashSavingsPot - actualTransfer);
            }
          }

          // P1-7: Enforce statutory 25% HMRC LISA Early-Withdrawal Penalty (SI 2017/466 reg. 11) before age 60
          let netTransferred = actualTransfer;
          if (srcIsLisa && !dstIsLisa && srcOwnerAge < LISA_PENALTY_FREE_AGE) {
            const lisaPenalty = actualTransfer * LISA_EARLY_WITHDRAWAL_PENALTY;
            netTransferred = actualTransfer - lisaPenalty;
            if (isSrcPartner) {
              partnerLisaTransferPenaltyThisYear += lisaPenalty;
            } else {
              primaryLisaTransferPenaltyThisYear += lisaPenalty;
            }
          }

          // Update ISA/LISA allowance usage for non-ISA -> ISA transfers
          if (dstIsIsa && !srcIsIsa) {
            if (isDstPartner) {
              partIsaSubscribedThisYear += netTransferred;
              if (dstIsLisa) partnerLisaContribsThisYear += netTransferred;
            } else {
              priIsaSubscribedThisYear += netTransferred;
              if (dstIsLisa) primaryLisaContribsThisYear += netTransferred;
            }
          }

          // Add to destination
          let addedAmount = netTransferred;
          if (dstIsSipp && !srcIsPension) {
            addedAmount = computeSippAdditionWithRelief(netTransferred, false, isDstPartner);
            if (isDstPartner) partOneOffDcContribThisYear += addedAmount;
            else priOneOffDcContribThisYear += addedAmount;
          } else if (dstIsWorkplace && !srcIsPension) {
            if (isDstPartner) partOneOffDcContribThisYear += addedAmount;
            else priOneOffDcContribThisYear += addedAmount;
          } else if (dstIsLisa && !srcIsLisa) {
            if (canOpenOrContribDstLisa) {
              if (srcIsIsa) {
                // ISA -> LISA transfer bonus still respects £4,000 LISA bonus cap
                const dstUsedLisa = isDstPartner ? partnerLisaContribsThisYear : primaryLisaContribsThisYear;
                const eligibleContrib = Math.min(netTransferred, Math.max(0, lisaLimit - dstUsedLisa));
                if (isDstPartner) partnerLisaContribsThisYear += eligibleContrib;
                else primaryLisaContribsThisYear += eligibleContrib;
                addedAmount = netTransferred + eligibleContrib * 0.25;
              } else {
                // Already capped at remLisa above
                addedAmount = netTransferred * 1.25;
              }
            }
          }

          if (isDstPartner) {
            if (dstIsPension) {
              if (srcIsPension) {
                partnerCrystallisedPot += crystDeducted;
                partnerUncrystallisedPot += uncrystDeducted;
                partnerPensionPot = partnerUncrystallisedPot + partnerCrystallisedPot;
              } else {
                partnerUncrystallisedPot += addedAmount;
                partnerPensionPot = partnerUncrystallisedPot + partnerCrystallisedPot;
              }
            } else if (dstIsSsIsa) {
              partnerSsIsaPot += addedAmount;
              partnerIsaPot = partnerSsIsaPot + partnerCashIsaPot + partnerLisaPot;
            } else if (dstIsCashIsa) {
              partnerCashIsaPot += addedAmount;
              partnerIsaPot = partnerSsIsaPot + partnerCashIsaPot + partnerLisaPot;
            } else if (dstIsLisa) {
              partnerLisaPot += addedAmount;
              partnerIsaPot = partnerSsIsaPot + partnerCashIsaPot + partnerLisaPot;
            } else if (dstIsGia) {
              partnerGiaPot += addedAmount;
              partnerGiaCostBasis += isInterSpousalGiaTransfer ? transferredGiaBasis : addedAmount;
            } else if (dstIsCashSavings) {
              partnerCashSavingsPot += addedAmount;
            }
          } else {
            if (dstIsPension) {
              if (srcIsPension) {
                primaryCrystallisedPot += crystDeducted;
                primaryUncrystallisedPot += uncrystDeducted;
                primaryTaxFreeInheritedPensionPot += taxFreeInhDeducted;
                primaryPensionPot = primaryUncrystallisedPot + primaryCrystallisedPot + primaryTaxFreeInheritedPensionPot;
              } else {
                primaryUncrystallisedPot += addedAmount;
                primaryPensionPot = primaryUncrystallisedPot + primaryCrystallisedPot + primaryTaxFreeInheritedPensionPot;
              }
            } else if (dstIsSsIsa) {
              primarySsIsaPot += addedAmount;
              primaryIsaPot = primarySsIsaPot + primaryCashIsaPot + primaryLisaPot;
            } else if (dstIsCashIsa) {
              primaryCashIsaPot += addedAmount;
              primaryIsaPot = primarySsIsaPot + primaryCashIsaPot + primaryLisaPot;
            } else if (dstIsLisa) {
              primaryLisaPot += addedAmount;
              primaryIsaPot = primarySsIsaPot + primaryCashIsaPot + primaryLisaPot;
            } else if (dstIsGia) {
              primaryGiaPot += addedAmount;
              primaryGiaCostBasis += isInterSpousalGiaTransfer ? transferredGiaBasis : addedAmount;
            } else if (dstIsCashSavings) {
              primaryCashSavingsPot += addedAmount;
            }
          }

          primaryCashGiaPot = primaryGiaPot + primaryCashSavingsPot + primaryPremiumBondsPot;
          partnerCashGiaPot = partnerGiaPot + partnerCashSavingsPot + partnerPremiumBondsPot;

          pensionPot = primaryPensionPot + partnerPensionPot;
          isaPot = primaryIsaPot + partnerIsaPot;
          giaPot = primaryGiaPot + partnerGiaPot;
          cashSavingsPot = primaryCashSavingsPot + partnerCashSavingsPot;
          premiumBondsPot = primaryPremiumBondsPot + partnerPremiumBondsPot; cashGiaPot = giaPot + cashSavingsPot + premiumBondsPot;
        }
      }
    });

    // Additional Fixed Income Streams (Taxable e.g. Rental/Consulting & Tax-Free e.g. PIP/Disability)
    const activeFixedIncomeStreams = (profile.fixedIncomeStreams || []).filter((s) => s.enabled);
    let primaryTaxableFixedIncomeReceived = 0;
    let partnerTaxableFixedIncomeReceived = 0;
    let primaryTaxFreeFixedIncomeReceived = 0;
    let partnerTaxFreeFixedIncomeReceived = 0;

    activeFixedIncomeStreams.forEach((stream) => {
      const isPartner = stream.owner === 'partner';
      if (isPartner && (!profile.isCouplePlanning || partnerDead)) return;

      const evalAge = isPartner
        ? age + ((profile.partnerCurrentAge ?? profile.currentAge) - profile.currentAge)
        : age;

      const isStartAgeReached = evalAge >= stream.startAge;
      const isBeforeEndAge = !stream.endAge || evalAge <= stream.endAge;

      if (isStartAgeReached && isBeforeEndAge) {
        const amount = stream.inflationLinked
          ? stream.annualAmount * inflationFactor
          : stream.annualAmount;

        if (stream.type === 'taxable') {
          if (isPartner) partnerTaxableFixedIncomeReceived += amount;
          else primaryTaxableFixedIncomeReceived += amount;
        } else {
          if (isPartner) partnerTaxFreeFixedIncomeReceived += amount;
          else primaryTaxFreeFixedIncomeReceived += amount;
        }
      }
    });

    const taxableFixedIncomeReceived = primaryTaxableFixedIncomeReceived + partnerTaxableFixedIncomeReceived;
    const taxFreeFixedIncomeReceived = primaryTaxFreeFixedIncomeReceived + partnerTaxFreeFixedIncomeReceived;


      // Dynamic tax-free percentage accounting for individual uncrystallised pension ratios and LSA limits
      const primaryUncrystallisedRatio = primaryPensionPot > 0 ? Math.max(0, Math.min(1.0, primaryUncrystallisedPot / primaryPensionPot)) : 0;
      const partnerUncrystallisedRatio = partnerPensionPot > 0 ? Math.max(0, Math.min(1.0, partnerUncrystallisedPot / partnerPensionPot)) : 0;

      const primaryTaxablePercent = (primaryCumulativeTaxFreeDrawn >= primaryMaxLsa || primaryUncrystallisedRatio <= 0)
        ? 1.0
        : 1.0 - (0.25 * primaryUncrystallisedRatio);

      const partnerTaxablePercent = (partnerCumulativeTaxFreeDrawn >= partnerMaxLsa || partnerUncrystallisedRatio <= 0)
        ? 1.0
        : 1.0 - (0.25 * partnerUncrystallisedRatio);

      const totalAvailPensionForTax = (canAccessPension ? primaryPensionPot : 0) + (profile.isCouplePlanning && partnerCanAccessPension ? partnerPensionPot : 0);
      const priPensionRatioForTax = (canAccessPension && totalAvailPensionForTax > 0) ? primaryPensionPot / totalAvailPensionForTax : (canAccessPension ? 1 : 0);
      const partPensionRatioForTax = (profile.isCouplePlanning && partnerCanAccessPension) ? (1 - priPensionRatioForTax) : 0;

      const taxablePercent = (primaryTaxablePercent * priPensionRatioForTax) + (partnerTaxablePercent * partPensionRatioForTax);
      let annuityCapitalAllocatedThisYear = 0;
      const primaryPensionPotBeforeAnnuity = Math.round(primaryPensionPot);
      const partnerPensionPotBeforeAnnuity = Math.round(partnerPensionPot);


      // 1. Primary Annuity Purchase Logic
      if (canAccessPension && primaryPensionPot > 0) {
        // Single Annuity Option for Primary (cannot purchase before pensionAccessAge NMPA)
        const primaryTargetPurchaseAge = Math.max(pensionAccessAge, profile.annuityPurchaseAge || profile.targetRetirementAge);
        if (
          !annuityPurchasedPrimary &&
          age >= primaryTargetPurchaseAge &&
          (profile.incomeProductOption === 'annuity' || profile.incomeProductOption === 'hybrid')
        ) {
          const allocPercent =
            profile.incomeProductOption === 'annuity'
              ? 100
              : Math.min(100, Math.max(1, profile.annuityAllocationPercent || 50));
          const potForAnnuity = primaryPensionPot * (allocPercent / 100);
          primaryPensionPot -= potForAnnuity;
          let remAnnuityCap = potForAnnuity;
          let actualAnnuityPurchaseAmount = 0;
          let pclsGenerated = 0;
          if (primaryCrystallisedPot > 0) {
            const drawCryst = Math.min(primaryCrystallisedPot, remAnnuityCap);
            primaryCrystallisedPot -= drawCryst;
            remAnnuityCap -= drawCryst;
            actualAnnuityPurchaseAmount += drawCryst;
          }
          if (remAnnuityCap > 0 && primaryUncrystallisedPot > 0) {
            const drawUncryst = Math.min(primaryUncrystallisedPot, remAnnuityCap);
            primaryUncrystallisedPot -= drawUncryst;
            remAnnuityCap -= drawUncryst;
            
            const uncrystPcls = Math.min(drawUncryst * 0.25, Math.max(0, primaryMaxLsa - primaryCumulativeTaxFreeDrawn));
            pclsGenerated += uncrystPcls;
            primaryCumulativeTaxFreeDrawn += uncrystPcls;
            actualAnnuityPurchaseAmount += (drawUncryst - uncrystPcls);
          }
          if (remAnnuityCap > 0 && primaryTaxFreeInheritedPensionPot > 0) {
            const drawInh = Math.min(primaryTaxFreeInheritedPensionPot, remAnnuityCap);
            primaryTaxFreeInheritedPensionPot -= drawInh;
            remAnnuityCap -= drawInh;
            actualAnnuityPurchaseAmount += drawInh;
          }
          primaryPensionPot = primaryUncrystallisedPot + primaryCrystallisedPot + primaryTaxFreeInheritedPensionPot;
          annuityCapitalAllocatedThisYear += potForAnnuity;
          
          if (pclsGenerated > 0) {
            const alloc = allocateLumpSumToPots(pclsGenerated, profile.lumpSumTargetPot, profile.lumpSumSplits);
            depositAllocatedPclsToPots(alloc, false);
          }

          const rate = (profile.annuityRatePercent || 4.2) / 100;
          const baseNominal = actualAnnuityPurchaseAmount * rate;
          annuityPurchasedPrimary = true;

          const cfgPrimary = parseAnnuityTypeConfig(profile.annuityType);
          activeAnnuityStreams.push({
            id: `primary-single-${age}`,
            baseNominal,
            isInflationLinked: cfgPrimary.isInflationLinked,
            fixedEscalationRate: cfgPrimary.fixedEscalationRate,
            isJointLife: cfgPrimary.isJointLife,
            durationOption: profile.annuityDurationOption || 'lifetime',
            durationUntilAge: profile.annuityDurationUntilAge || 75,
            owner: 'primary',
            purchaseInflationFactor: inflationFactor,
            purchaseYearOffset: yearOffset,
          });
        }

        // Multi-tranche Annuity Purchases for Primary (ONLY applied if incomeProductOption === 'hybrid' & age >= pensionAccessAge)
        if (profile.incomeProductOption === 'hybrid') {
          (profile.annuityTranches || []).forEach((t) => {
            if (t.enabled && (t.owner || 'primary') === 'primary' && t.purchaseAge === age && age >= pensionAccessAge && primaryPensionPot > 0) {
              const allocPercent = Math.min(100, Math.max(1, t.allocationPercent || 50));
              const potForAnnuity = primaryPensionPot * (allocPercent / 100);
              primaryPensionPot -= potForAnnuity;
              let remAnnuityCap = potForAnnuity;
              let actualAnnuityPurchaseAmount = 0;
              let pclsGenerated = 0;
              if (primaryCrystallisedPot > 0) {
                const drawCryst = Math.min(primaryCrystallisedPot, remAnnuityCap);
                primaryCrystallisedPot -= drawCryst;
                remAnnuityCap -= drawCryst;
                actualAnnuityPurchaseAmount += drawCryst;
              }
              if (remAnnuityCap > 0 && primaryUncrystallisedPot > 0) {
                const drawUncryst = Math.min(primaryUncrystallisedPot, remAnnuityCap);
                primaryUncrystallisedPot -= drawUncryst;
                remAnnuityCap -= drawUncryst;
                
                // H15: PCLS entitlement on annuity purchase from uncrystallised funds
                const uncrystPcls = Math.min(drawUncryst * 0.25, Math.max(0, primaryMaxLsa - primaryCumulativeTaxFreeDrawn));
                pclsGenerated += uncrystPcls;
                primaryCumulativeTaxFreeDrawn += uncrystPcls;
                actualAnnuityPurchaseAmount += (drawUncryst - uncrystPcls);
              }
              if (remAnnuityCap > 0 && primaryTaxFreeInheritedPensionPot > 0) {
                const drawInh = Math.min(primaryTaxFreeInheritedPensionPot, remAnnuityCap);
                primaryTaxFreeInheritedPensionPot -= drawInh;
                remAnnuityCap -= drawInh;
                actualAnnuityPurchaseAmount += drawInh;
              }
              primaryPensionPot = primaryUncrystallisedPot + primaryCrystallisedPot + primaryTaxFreeInheritedPensionPot;
              annuityCapitalAllocatedThisYear += potForAnnuity;
              
              if (pclsGenerated > 0) {
                const alloc = allocateLumpSumToPots(pclsGenerated, profile.lumpSumTargetPot, profile.lumpSumSplits);
                depositAllocatedPclsToPots(alloc, false);
              }

              const rate = (t.annuityRatePercent || 4.2) / 100;
              const baseNominal = actualAnnuityPurchaseAmount * rate;

              const cfgTranchePrimary = parseAnnuityTypeConfig(t.annuityType || profile.annuityType);
              activeAnnuityStreams.push({
                id: t.id || `primary-tranche-${t.purchaseAge}-${t.allocationPercent}-${t.annuityRatePercent}`,
                baseNominal,
                isInflationLinked: cfgTranchePrimary.isInflationLinked,
                fixedEscalationRate: cfgTranchePrimary.fixedEscalationRate,
                isJointLife: cfgTranchePrimary.isJointLife,
                durationOption: t.durationOption || 'lifetime',
                durationUntilAge: t.durationUntilAge || 75,
                owner: 'primary',
                purchaseInflationFactor: inflationFactor,
                purchaseYearOffset: yearOffset,
              });
            }
          });
        }
      }

      // 2. Partner Annuity Purchase Logic
      if (profile.isCouplePlanning && !partnerDead && partnerPensionPot > 0) {
        const partnerCanAccess = partnerAge >= partnerPensionAccessAge;

        if (partnerCanAccess) {
          const partnerOption = profile.partnerIncomeProductOption || profile.incomeProductOption;
          const partnerTargetPurchaseAge = Math.max(partnerPensionAccessAge, profile.partnerAnnuityPurchaseAge ?? (profile.partnerTargetRetirementAge ?? profile.targetRetirementAge));
          if (
            !annuityPurchasedPartner &&
            partnerAge >= partnerTargetPurchaseAge &&
            (partnerOption === 'annuity' || partnerOption === 'hybrid')
          ) {
            const allocPercent =
              partnerOption === 'annuity'
                ? 100
                : Math.min(100, Math.max(1, profile.partnerAnnuityAllocationPercent || 50));
            const potForAnnuity = partnerPensionPot * (allocPercent / 100);
            partnerPensionPot -= potForAnnuity;
            let remAnnuityCapPart = potForAnnuity;
            let actualAnnuityPurchaseAmount = 0;
            let pclsGenerated = 0;
            if (partnerCrystallisedPot > 0) {
              const drawCryst = Math.min(partnerCrystallisedPot, remAnnuityCapPart);
              partnerCrystallisedPot -= drawCryst;
              remAnnuityCapPart -= drawCryst;
              actualAnnuityPurchaseAmount += drawCryst;
            }
            if (remAnnuityCapPart > 0 && partnerUncrystallisedPot > 0) {
              const drawUncryst = Math.min(partnerUncrystallisedPot, remAnnuityCapPart);
              partnerUncrystallisedPot -= drawUncryst;
              remAnnuityCapPart -= drawUncryst;
              
              const uncrystPcls = Math.min(drawUncryst * 0.25, Math.max(0, partnerMaxLsa - partnerCumulativeTaxFreeDrawn));
              pclsGenerated += uncrystPcls;
              partnerCumulativeTaxFreeDrawn += uncrystPcls;
              actualAnnuityPurchaseAmount += (drawUncryst - uncrystPcls);
            }
            annuityCapitalAllocatedThisYear += potForAnnuity;

            if (pclsGenerated > 0) {
              const alloc = allocateLumpSumToPots(pclsGenerated, profile.partnerLumpSumTargetPot, profile.partnerLumpSumSplits);
              depositAllocatedPclsToPots(alloc, true);
            }

            const rate = (profile.partnerAnnuityRatePercent || profile.annuityRatePercent || 4.2) / 100;
            const baseNominal = actualAnnuityPurchaseAmount * rate;
            annuityPurchasedPartner = true;

            const cfgPartner = parseAnnuityTypeConfig(profile.partnerAnnuityType || profile.annuityType);
            activeAnnuityStreams.push({
              id: `partner-single-${partnerAge}`,
              baseNominal,
              isInflationLinked: cfgPartner.isInflationLinked,
              fixedEscalationRate: cfgPartner.fixedEscalationRate,
              isJointLife: cfgPartner.isJointLife,
              durationOption: profile.partnerAnnuityDurationOption || 'lifetime',
              durationUntilAge: profile.partnerAnnuityDurationUntilAge || 75,
              owner: 'partner',
              purchaseInflationFactor: inflationFactor,
              purchaseYearOffset: yearOffset,
            });
          }

          // Partner Tranches (ONLY applied if partnerOption === 'hybrid' & partnerAge >= partnerPensionAccessAge)
          if (partnerOption === 'hybrid') {
            const partnerTranches = profile.partnerAnnuityTranches || (profile.annuityTranches || []).filter((t) => t.owner === 'partner');
            partnerTranches.forEach((t) => {
              if (t.enabled && t.purchaseAge === partnerAge && partnerAge >= partnerPensionAccessAge && partnerPensionPot > 0) {
                const allocPercent = Math.min(100, Math.max(1, t.allocationPercent || 50));
                const potForAnnuity = partnerPensionPot * (allocPercent / 100);
                partnerPensionPot -= potForAnnuity;
                let remAnnuityCapPart = potForAnnuity;
                let actualAnnuityPurchaseAmount = 0;
                let pclsGenerated = 0;
                if (partnerCrystallisedPot > 0) {
                  const drawCryst = Math.min(partnerCrystallisedPot, remAnnuityCapPart);
                  partnerCrystallisedPot -= drawCryst;
                  remAnnuityCapPart -= drawCryst;
                  actualAnnuityPurchaseAmount += drawCryst;
                }
                if (remAnnuityCapPart > 0 && partnerUncrystallisedPot > 0) {
                  const drawUncryst = Math.min(partnerUncrystallisedPot, remAnnuityCapPart);
                  partnerUncrystallisedPot -= drawUncryst;
                  remAnnuityCapPart -= drawUncryst;
                  
                  const uncrystPcls = Math.min(drawUncryst * 0.25, Math.max(0, partnerMaxLsa - partnerCumulativeTaxFreeDrawn));
                  pclsGenerated += uncrystPcls;
                  partnerCumulativeTaxFreeDrawn += uncrystPcls;
                  actualAnnuityPurchaseAmount += (drawUncryst - uncrystPcls);
                }
                annuityCapitalAllocatedThisYear += potForAnnuity;

                if (pclsGenerated > 0) {
                  const alloc = allocateLumpSumToPots(pclsGenerated, profile.partnerLumpSumTargetPot, profile.partnerLumpSumSplits);
                  depositAllocatedPclsToPots(alloc, true);
                }

                const rate = (t.annuityRatePercent || 4.2) / 100;
                const baseNominal = actualAnnuityPurchaseAmount * rate;

                const cfgTranchePartner = parseAnnuityTypeConfig(t.annuityType || profile.partnerAnnuityType || profile.annuityType);
                activeAnnuityStreams.push({
                  id: t.id || `partner-tranche-${t.purchaseAge}-${t.allocationPercent}-${t.annuityRatePercent}`,
                  baseNominal,
                  isInflationLinked: cfgTranchePartner.isInflationLinked,
                  fixedEscalationRate: cfgTranchePartner.fixedEscalationRate,
                  isJointLife: cfgTranchePartner.isJointLife,
                  durationOption: t.durationOption || 'lifetime',
                  durationUntilAge: t.durationUntilAge || 75,
                  owner: 'partner',
                  purchaseInflationFactor: inflationFactor,
                  purchaseYearOffset: yearOffset,
                });
              }
            });
          }
        }
      }

      // Re-aggregate total pension pot after annuity deductions
      pensionPot = primaryPensionPot + partnerPensionPot;

      // 3. Calculate Annuity Income for Current Year across all active streams

      let primaryAnnuityIncomeThisYear = 0;
      let partnerAnnuityIncomeThisYear = 0;
      const currentPartnerAge = partnerAge;

      activeAnnuityStreams.forEach((stream) => {
        const ownerAge = stream.owner === 'partner' ? currentPartnerAge : age;
        if (stream.durationOption === 'until_age' && stream.durationUntilAge && ownerAge >= stream.durationUntilAge) {
          return; // Annuity expired at target age
        }

        let amt = stream.baseNominal;
        if (stream.isInflationLinked) {
          amt = stream.baseNominal * (inflationFactor / (stream.purchaseInflationFactor || 1));
        } else if (stream.fixedEscalationRate) {
          const yearsSincePurchase = Math.max(0, yearOffset - (stream.purchaseYearOffset || 0));
          amt = stream.baseNominal * Math.pow(1 + stream.fixedEscalationRate, yearsSincePurchase);
        }
        if (stream.owner === 'partner') {
          if (!partnerDead) {
            partnerAnnuityIncomeThisYear += amt;
          } else if (stream.isJointLife) {
            // Joint-life annuity continues paying the surviving primary partner
            primaryAnnuityIncomeThisYear += amt;
          }
        } else {
          primaryAnnuityIncomeThisYear += amt;
        }
      });

      const annuityIncomeThisYear = primaryAnnuityIncomeThisYear + partnerAnnuityIncomeThisYear;

      // 4. Gilt Ladder Execution & Income Calculation (Primary & Partner)
      let primaryGiltLadderIncomeThisYear = 0;
      let primaryGiltLadderCapitalAllocatedThisYear = 0;
      let primaryGiltLadderPurchasedThisYear = false;

      let partnerGiltLadderIncomeThisYear = 0;
      let partnerGiltLadderCapitalAllocatedThisYear = 0;
      let partnerGiltLadderPurchasedThisYear = false;

      // Primary Gilt Ladder Execution
      if (isGiltLadderEnabled && giltLadderSummary && !giltLadderPurchased) {
        const giltPurchaseAge = Math.max(safeCurrentAge, giltLadderConfig!.purchaseAge || giltLadderConfig!.startAge || safeTargetRetirementAge);
        if (age >= giltPurchaseAge) {
          const source = giltLadderConfig!.fundingSource || 'gia';
          if (source === 'pension' && !canAccessPension) {
            // Cannot purchase pension-funded gilt ladder before pension access age (NMPA)
            giltLadderPurchased = true;
            primaryGiltFundedFraction = 0;
          } else {
            const totalCost = giltLadderSummary.totalUpfrontCost;
            let upfrontCost = totalCost;

            if (source === 'gia') {
              const drawPriGia = Math.min(primaryGiaPot, upfrontCost);
              primaryGiaPot -= drawPriGia;
              upfrontCost -= drawPriGia;
              if (upfrontCost > 0) {
                const drawPriCash = Math.min(primaryCashSavingsPot, upfrontCost);
                primaryCashSavingsPot -= drawPriCash;
                upfrontCost -= drawPriCash;
              }
              if (upfrontCost > 0 && profile.isCouplePlanning && !partnerDead) {
                const drawPartGia = Math.min(partnerGiaPot, upfrontCost);
                partnerGiaPot -= drawPartGia;
                upfrontCost -= drawPartGia;
              }
              if (upfrontCost > 0 && profile.isCouplePlanning && !partnerDead) {
                const drawPartCash = Math.min(partnerCashSavingsPot, upfrontCost);
                partnerCashSavingsPot -= drawPartCash;
                upfrontCost -= drawPartCash;
              }
            } else if (source === 'isa') {
              const drawPriSs = Math.min(primarySsIsaPot, upfrontCost);
              primarySsIsaPot -= drawPriSs;
              upfrontCost -= drawPriSs;
              if (upfrontCost > 0) {
                const drawPriCashIsa = Math.min(primaryCashIsaPot, upfrontCost);
                primaryCashIsaPot -= drawPriCashIsa;
                upfrontCost -= drawPriCashIsa;
              }
              if (upfrontCost > 0 && profile.isCouplePlanning && !partnerDead) {
                const drawPartSs = Math.min(partnerSsIsaPot, upfrontCost);
                partnerSsIsaPot -= drawPartSs;
                upfrontCost -= drawPartSs;
              }
              if (upfrontCost > 0 && profile.isCouplePlanning && !partnerDead) {
                const drawPartCashIsa = Math.min(partnerCashIsaPot, upfrontCost);
                partnerCashIsaPot -= drawPartCashIsa;
                upfrontCost -= drawPartCashIsa;
              }
            } else if (source === 'cash') {
              const drawPriCash = Math.min(primaryCashSavingsPot, upfrontCost);
              primaryCashSavingsPot -= drawPriCash;
              upfrontCost -= drawPriCash;
              if (upfrontCost > 0) {
                const drawPriCashIsa = Math.min(primaryCashIsaPot, upfrontCost);
                primaryCashIsaPot -= drawPriCashIsa;
                upfrontCost -= drawPriCashIsa;
              }
              if (upfrontCost > 0 && profile.isCouplePlanning && !partnerDead) {
                const drawPartCash = Math.min(partnerCashSavingsPot, upfrontCost);
                partnerCashSavingsPot -= drawPartCash;
                upfrontCost -= drawPartCash;
              }
            } else if (source === 'pension' && canAccessPension) {
              if (primaryCrystallisedPot > 0) {
                const drawCryst = Math.min(primaryCrystallisedPot, upfrontCost);
                primaryCrystallisedPot -= drawCryst;
                upfrontCost -= drawCryst;
              }
              if (upfrontCost > 0 && primaryUncrystallisedPot > 0) {
                const drawUncryst = Math.min(primaryUncrystallisedPot, upfrontCost);
                primaryUncrystallisedPot -= drawUncryst;
                upfrontCost -= drawUncryst;
              }
            } else if (source === 'blended') {
              const drawPriGia = Math.min(primaryGiaPot, upfrontCost);
              primaryGiaPot -= drawPriGia;
              upfrontCost -= drawPriGia;

              if (upfrontCost > 0) {
                const drawPriCash = Math.min(primaryCashSavingsPot, upfrontCost);
                primaryCashSavingsPot -= drawPriCash;
                upfrontCost -= drawPriCash;
              }

              if (upfrontCost > 0) {
                primaryIsaPot = primarySsIsaPot + primaryCashIsaPot + primaryLisaPot;
                const drawPriIsa = Math.min(primaryIsaPot, upfrontCost);
                if (drawPriIsa > 0 && primaryIsaPot > 0) {
                  const ratio = drawPriIsa / primaryIsaPot;
                  primarySsIsaPot = Math.max(0, primarySsIsaPot - primarySsIsaPot * ratio);
                  primaryCashIsaPot = Math.max(0, primaryCashIsaPot - primaryCashIsaPot * ratio);
                  primaryLisaPot = Math.max(0, primaryLisaPot - primaryLisaPot * ratio);
                }
                upfrontCost -= drawPriIsa;
              }

              if (upfrontCost > 0 && profile.isCouplePlanning && !partnerDead) {
                const drawPartGia = Math.min(partnerGiaPot, upfrontCost);
                partnerGiaPot -= drawPartGia;
                upfrontCost -= drawPartGia;
              }
              if (upfrontCost > 0 && profile.isCouplePlanning && !partnerDead) {
                const drawPartCash = Math.min(partnerCashSavingsPot, upfrontCost);
                partnerCashSavingsPot -= drawPartCash;
                upfrontCost -= drawPartCash;
              }
              if (upfrontCost > 0 && profile.isCouplePlanning && !partnerDead) {
                partnerIsaPot = partnerSsIsaPot + partnerCashIsaPot + partnerLisaPot;
                const drawPartIsa = Math.min(partnerIsaPot, upfrontCost);
                if (drawPartIsa > 0 && partnerIsaPot > 0) {
                  const ratio = drawPartIsa / partnerIsaPot;
                  partnerSsIsaPot = Math.max(0, partnerSsIsaPot - partnerSsIsaPot * ratio);
                  partnerCashIsaPot = Math.max(0, partnerCashIsaPot - partnerCashIsaPot * ratio);
                  partnerLisaPot = Math.max(0, partnerLisaPot - partnerLisaPot * ratio);
                }
                upfrontCost -= drawPartIsa;
              }
            }

            const actualDeducted = Math.max(0, totalCost - upfrontCost);
            primaryGiltFundedFraction = totalCost > 0 ? Math.min(1, actualDeducted / totalCost) : 0;
            primaryGiltLadderCapitalAllocatedThisYear = actualDeducted;
            giltLadderPurchased = true;
            primaryGiltLadderPurchasedThisYear = actualDeducted > 0;

            primaryIsaPot = primarySsIsaPot + primaryCashIsaPot + primaryLisaPot;
            partnerIsaPot = partnerSsIsaPot + partnerCashIsaPot + partnerLisaPot;
            primaryPensionPot = primaryUncrystallisedPot + primaryCrystallisedPot + primaryTaxFreeInheritedPensionPot;
            partnerPensionPot = partnerUncrystallisedPot + partnerCrystallisedPot;
            primaryCashGiaPot = primaryGiaPot + primaryCashSavingsPot + primaryPremiumBondsPot;
            partnerCashGiaPot = partnerGiaPot + partnerCashSavingsPot + partnerPremiumBondsPot;
            pensionPot = primaryPensionPot + partnerPensionPot;
            isaPot = primaryIsaPot + partnerIsaPot;
            giaPot = primaryGiaPot + partnerGiaPot;
            cashSavingsPot = primaryCashSavingsPot + partnerCashSavingsPot;
            premiumBondsPot = primaryPremiumBondsPot + partnerPremiumBondsPot; cashGiaPot = giaPot + cashSavingsPot + premiumBondsPot;
          }
        }
      }

      // Partner Gilt Ladder Execution
      if (isPartnerGiltLadderEnabled && !partnerDead && partnerGiltLadderSummary && !partnerGiltLadderPurchased) {
        const partnerGiltPurchaseAge = Math.max(
          safePartnerCurrentAge,
          partnerGiltLadderConfig!.purchaseAge || partnerGiltLadderConfig!.startAge || safePartnerTargetRetirementAge
        );
        if (partnerAge >= partnerGiltPurchaseAge) {
          const source = partnerGiltLadderConfig!.fundingSource || 'gia';
          if (source === 'pension' && !partnerCanAccessPension) {
            partnerGiltLadderPurchased = true;
            partnerGiltFundedFraction = 0;
          } else {
            const totalCost = partnerGiltLadderSummary.totalUpfrontCost;
            let upfrontCost = totalCost;

            if (source === 'gia') {
              const drawPartGia = Math.min(partnerGiaPot, upfrontCost);
              partnerGiaPot -= drawPartGia;
              upfrontCost -= drawPartGia;
              if (upfrontCost > 0) {
                const drawPartCash = Math.min(partnerCashSavingsPot, upfrontCost);
                partnerCashSavingsPot -= drawPartCash;
                upfrontCost -= drawPartCash;
              }
              if (upfrontCost > 0) {
                const drawPriGia = Math.min(primaryGiaPot, upfrontCost);
                primaryGiaPot -= drawPriGia;
                upfrontCost -= drawPriGia;
              }
              if (upfrontCost > 0) {
                const drawPriCash = Math.min(primaryCashSavingsPot, upfrontCost);
                primaryCashSavingsPot -= drawPriCash;
                upfrontCost -= drawPriCash;
              }
            } else if (source === 'isa') {
              const drawPartSs = Math.min(partnerSsIsaPot, upfrontCost);
              partnerSsIsaPot -= drawPartSs;
              upfrontCost -= drawPartSs;
              if (upfrontCost > 0) {
                const drawPartCashIsa = Math.min(partnerCashIsaPot, upfrontCost);
                partnerCashIsaPot -= drawPartCashIsa;
                upfrontCost -= drawPartCashIsa;
              }
              if (upfrontCost > 0) {
                const drawPriSs = Math.min(primarySsIsaPot, upfrontCost);
                primarySsIsaPot -= drawPriSs;
                upfrontCost -= drawPriSs;
              }
              if (upfrontCost > 0) {
                const drawPriCashIsa = Math.min(primaryCashIsaPot, upfrontCost);
                primaryCashIsaPot -= drawPriCashIsa;
                upfrontCost -= drawPriCashIsa;
              }
            } else if (source === 'cash') {
              const drawPartCash = Math.min(partnerCashSavingsPot, upfrontCost);
              partnerCashSavingsPot -= drawPartCash;
              upfrontCost -= drawPartCash;
              if (upfrontCost > 0) {
                const drawPartCashIsa = Math.min(partnerCashIsaPot, upfrontCost);
                partnerCashIsaPot -= drawPartCashIsa;
                upfrontCost -= drawPartCashIsa;
              }
              if (upfrontCost > 0) {
                const drawPriCash = Math.min(primaryCashSavingsPot, upfrontCost);
                primaryCashSavingsPot -= drawPriCash;
                upfrontCost -= drawPriCash;
              }
            } else if (source === 'pension' && partnerCanAccessPension) {
              if (partnerCrystallisedPot > 0) {
                const drawCryst = Math.min(partnerCrystallisedPot, upfrontCost);
                partnerCrystallisedPot -= drawCryst;
                upfrontCost -= drawCryst;
              }
              if (upfrontCost > 0 && partnerUncrystallisedPot > 0) {
                const drawUncryst = Math.min(partnerUncrystallisedPot, upfrontCost);
                partnerUncrystallisedPot -= drawUncryst;
                upfrontCost -= drawUncryst;
              }
            } else if (source === 'blended') {
              const drawPartGia = Math.min(partnerGiaPot, upfrontCost);
              partnerGiaPot -= drawPartGia;
              upfrontCost -= drawPartGia;

              if (upfrontCost > 0) {
                const drawPartCash = Math.min(partnerCashSavingsPot, upfrontCost);
                partnerCashSavingsPot -= drawPartCash;
                upfrontCost -= drawPartCash;
              }

              if (upfrontCost > 0) {
                partnerIsaPot = partnerSsIsaPot + partnerCashIsaPot + partnerLisaPot;
                const drawPartIsa = Math.min(partnerIsaPot, upfrontCost);
                if (drawPartIsa > 0 && partnerIsaPot > 0) {
                  const ratio = drawPartIsa / partnerIsaPot;
                  partnerSsIsaPot = Math.max(0, partnerSsIsaPot - partnerSsIsaPot * ratio);
                  partnerCashIsaPot = Math.max(0, partnerCashIsaPot - partnerCashIsaPot * ratio);
                  partnerLisaPot = Math.max(0, partnerLisaPot - partnerLisaPot * ratio);
                }
                upfrontCost -= drawPartIsa;
              }

              if (upfrontCost > 0) {
                const drawPriGia = Math.min(primaryGiaPot, upfrontCost);
                primaryGiaPot -= drawPriGia;
                upfrontCost -= drawPriGia;
              }
              if (upfrontCost > 0) {
                const drawPriCash = Math.min(primaryCashSavingsPot, upfrontCost);
                primaryCashSavingsPot -= drawPriCash;
                upfrontCost -= drawPriCash;
              }
              if (upfrontCost > 0) {
                primaryIsaPot = primarySsIsaPot + primaryCashIsaPot + primaryLisaPot;
                const drawPriIsa = Math.min(primaryIsaPot, upfrontCost);
                if (drawPriIsa > 0 && primaryIsaPot > 0) {
                  const ratio = drawPriIsa / primaryIsaPot;
                  primarySsIsaPot = Math.max(0, primarySsIsaPot - primarySsIsaPot * ratio);
                  primaryCashIsaPot = Math.max(0, primaryCashIsaPot - primaryCashIsaPot * ratio);
                  primaryLisaPot = Math.max(0, primaryLisaPot - primaryLisaPot * ratio);
                }
                upfrontCost -= drawPriIsa;
              }
            }

            const actualDeducted = Math.max(0, totalCost - upfrontCost);
            partnerGiltFundedFraction = totalCost > 0 ? Math.min(1, actualDeducted / totalCost) : 0;
            partnerGiltLadderCapitalAllocatedThisYear = actualDeducted;
            partnerGiltLadderPurchased = true;
            partnerGiltLadderPurchasedThisYear = actualDeducted > 0;

            primaryIsaPot = primarySsIsaPot + primaryCashIsaPot + primaryLisaPot;
            partnerIsaPot = partnerSsIsaPot + partnerCashIsaPot + partnerLisaPot;
            primaryPensionPot = primaryUncrystallisedPot + primaryCrystallisedPot + primaryTaxFreeInheritedPensionPot;
            partnerPensionPot = partnerUncrystallisedPot + partnerCrystallisedPot;
            primaryCashGiaPot = primaryGiaPot + primaryCashSavingsPot + primaryPremiumBondsPot;
            partnerCashGiaPot = partnerGiaPot + partnerCashSavingsPot + partnerPremiumBondsPot;
            pensionPot = primaryPensionPot + partnerPensionPot;
            isaPot = primaryIsaPot + partnerIsaPot;
            giaPot = primaryGiaPot + partnerGiaPot;
            cashSavingsPot = primaryCashSavingsPot + partnerCashSavingsPot;
            premiumBondsPot = primaryPremiumBondsPot + partnerPremiumBondsPot; cashGiaPot = giaPot + cashSavingsPot + premiumBondsPot;
          }
        }
      }

      // P1-6: Unified Gilt Coupon Tax & Income Stacking (No Double PSA)
      // For taxable wrappers (GIA / Cash / Blended), extract gross coupon cashflow across active rungs
      // so Cash Savings + Gilt Coupons share ONE HMRC Personal Savings Allowance & Starting Rate for Savings,
      // while redemption / pull-to-par gains remain 100% CGT-exempt (TCGA 1992 s.115).
      const isPrimaryGiltTaxable = Boolean(
        giltLadderConfig && ['gia', 'cash', 'blended'].includes(giltLadderConfig.fundingSource || 'gia')
      );
      const isPartnerGiltTaxable = Boolean(
        partnerGiltLadderConfig && ['gia', 'cash', 'blended'].includes(partnerGiltLadderConfig.fundingSource || 'gia')
      );
      let primaryGiltGrossCouponThisYear = 0;
      let primaryGiltRedemptionThisYear = 0;
      let partnerGiltGrossCouponThisYear = 0;
      let partnerGiltRedemptionThisYear = 0;

      if (isGiltLadderEnabled && giltLadderSummary && giltLadderPurchased && primaryGiltFundedFraction > 0) {
        const activeRung = giltLadderSummary.rungs.find((r) => r.age === age);
        if (activeRung) {
          if (isPrimaryGiltTaxable) {
            primaryGiltRedemptionThisYear = activeRung.redemptionValue * primaryGiltFundedFraction;
            primaryGiltGrossCouponThisYear =
              giltLadderSummary.rungs
                .filter((r) => r.age >= age)
                .reduce((sum, r) => sum + r.nominalRequired * (r.couponPercent / 100), 0) *
              primaryGiltFundedFraction;
            primaryGiltLadderIncomeThisYear = primaryGiltRedemptionThisYear + primaryGiltGrossCouponThisYear;
          } else {
            // ISA / Pension funded gilts: 100% tax-free coupons and redemption
            primaryGiltLadderIncomeThisYear = activeRung.totalNetPayout * primaryGiltFundedFraction;
          }
        }
      }

      if (isPartnerGiltLadderEnabled && !partnerDead && partnerGiltLadderSummary && partnerGiltLadderPurchased && partnerGiltFundedFraction > 0) {
        const activeRung = partnerGiltLadderSummary.rungs.find((r) => r.age === partnerAge);
        if (activeRung) {
          if (isPartnerGiltTaxable) {
            partnerGiltRedemptionThisYear = activeRung.redemptionValue * partnerGiltFundedFraction;
            partnerGiltGrossCouponThisYear =
              partnerGiltLadderSummary.rungs
                .filter((r) => r.age >= partnerAge)
                .reduce((sum, r) => sum + r.nominalRequired * (r.couponPercent / 100), 0) *
              partnerGiltFundedFraction;
            partnerGiltLadderIncomeThisYear = partnerGiltRedemptionThisYear + partnerGiltGrossCouponThisYear;
          } else {
            partnerGiltLadderIncomeThisYear = activeRung.totalNetPayout * partnerGiltFundedFraction;
          }
        }
      }

      let giltLadderIncomeThisYear = primaryGiltLadderIncomeThisYear + partnerGiltLadderIncomeThisYear;
      const giltGrossCouponIncomeThisYear = primaryGiltGrossCouponThisYear + partnerGiltGrossCouponThisYear;
      const giltLadderCapitalAllocatedThisYear = primaryGiltLadderCapitalAllocatedThisYear + partnerGiltLadderCapitalAllocatedThisYear;
      const giltLadderPurchasedThisYear = primaryGiltLadderPurchasedThisYear || partnerGiltLadderPurchasedThisYear;


      // State Pension income (Primary + Partner if couple mode)
      // P1-3: Triple Lock (max(2.5%, CPI)) when enabled; plain CPI when disabled (via computeStatePensionIndexFactor)
      let primaryStatePensionReceived = 0;
      let partnerStatePensionReceived = 0;

      const primaryDeferralYears = profile.statePensionDeferralYears || 0;
        const primaryDeferralBoost = 1 + (0.058 * primaryDeferralYears);
        if ((profile.includeStatePension ?? true) && age >= (profile.statePensionAge || 67) + primaryDeferralYears) {
        const primaryYears = profile.qualifyingYears ?? 35;
        if (primaryYears >= 10) {
          const primaryTripleLock = profile.enableTripleLock ?? true;
          const primaryIndexFactor = computeStatePensionIndexFactor(profile.expectedInflationRate ?? 2.5, yearOffset, primaryTripleLock);
          const primaryFull = profile.fullStatePensionAmount ?? STATE_PENSION_FULL_ANNUAL;
          const primaryAnnualCalculated = Math.round((Math.min(primaryYears, 35) / 35) * primaryFull * 100) / 100;
          const primaryBaseAmount = profile.statePensionAmountAnnual ?? primaryAnnualCalculated;
            primaryStatePensionReceived = primaryBaseAmount * primaryIndexFactor * primaryDeferralBoost;
          }
        }
      if (profile.isCouplePlanning && !partnerDead && (profile.partnerIncludeStatePension ?? true)) {
        const partnerAge = age + ((profile.partnerCurrentAge ?? profile.currentAge) - profile.currentAge);
        const partnerDeferralYears = profile.partnerStatePensionDeferralYears || 0;
          const partnerDeferralBoost = 1 + (0.058 * partnerDeferralYears);
          if (partnerAge >= (profile.partnerStatePensionAge ?? 67) + partnerDeferralYears) {
          const partnerYears = profile.partnerQualifyingYears ?? 35;
          if (partnerYears >= 10) {
            const partnerTripleLock = profile.partnerEnableTripleLock ?? true;
            const partnerIndexFactor = computeStatePensionIndexFactor(profile.expectedInflationRate ?? 2.5, yearOffset, partnerTripleLock);
            const partnerFull = profile.partnerFullStatePensionAmount ?? STATE_PENSION_FULL_ANNUAL;
            const partnerAnnualCalculated = Math.round((Math.min(partnerYears, 35) / 35) * partnerFull * 100) / 100;
            const partnerBaseAmount = profile.partnerStatePensionAmountAnnual ?? partnerAnnualCalculated;
              partnerStatePensionReceived = partnerBaseAmount * partnerIndexFactor * partnerDeferralBoost;
            }
          }
      }

      const statePensionReceived = primaryStatePensionReceived + partnerStatePensionReceived;

      let primaryLifeEventsIncomeThisYear = 0;
      let primaryLifeEventsExpenseThisYear = 0;
      let partnerLifeEventsIncomeThisYear = 0;
      let partnerLifeEventsExpenseThisYear = 0;
      let lifeEventsIncomeThisYear = 0;
      let lifeEventsExpenseThisYear = 0;
      let unpaidLifeEventsExpenseThisYear = 0;
      const decumulationEventSummaries: string[] = [];

      const processLifeEventsThisYear = () => {
        const activeLifeEvents = (profile.decumulationLifeEvents || []).filter((e) => e.enabled);
        for (const event of activeLifeEvents) {
          const isPartnerEvent = event.owner === 'partner';
          if (isPartnerEvent && (!profile.isCouplePlanning || partnerDead)) continue;
          const targetAgeMatches = isPartnerEvent ? partnerAge === event.age : age === event.age;

          if (targetAgeMatches) {
            const rawAmount = Number(event.amount) || 0;
            if (rawAmount > 0) {
              const inflLinked = event.inflationLinked ?? true;
              const eventAmount = inflLinked ? rawAmount * inflationFactor : rawAmount;
              const isIncome = event.type === 'income';
              const potTarget = (event.targetPot || 'cash_savings') as string;
              const adjustInflationPref = profile.adjustForInflation !== false;

              if (isIncome) {
                if (isPartnerEvent) {
                  partnerLifeEventsIncomeThisYear += eventAmount;
                } else {
                  primaryLifeEventsIncomeThisYear += eventAmount;
                }
                lifeEventsIncomeThisYear += eventAmount;
                decumulationEventSummaries.push(`+£${Math.round(eventAmount / (adjustInflationPref ? inflationFactor : 1)).toLocaleString()} ${event.name}`);

                if (potTarget === 'stocks_and_shares_isa' || potTarget === 'isa') {
                  depositToIsaWithCap(eventAmount, 'stocks_and_shares_isa', isPartnerEvent, 'gia');
                } else if (potTarget === 'cash_isa') {
                  depositToIsaWithCap(eventAmount, 'cash_isa', isPartnerEvent, 'cash_savings');
                } else if (potTarget === 'lisa') {
                  depositToIsaWithCap(eventAmount, 'lisa', isPartnerEvent, 'gia');
                } else if (potTarget === 'gia') {
                  if (isPartnerEvent) {
                    partnerGiaPot += eventAmount;
                    partnerGiaCostBasis += eventAmount;
                  } else {
                    primaryGiaPot += eventAmount;
                    primaryGiaCostBasis += eventAmount;
                  }
                } else if (potTarget === 'sipp') {
                  if (isPartnerEvent) {
                    partnerUncrystallisedPot += eventAmount;
                    partnerPensionPot += eventAmount;
                  } else {
                    primaryUncrystallisedPot += eventAmount;
                    primaryPensionPot += eventAmount;
                  }
                } else if (potTarget === 'premium_bonds') {
                  depositPremiumBondsWithCap(eventAmount, isPartnerEvent);
                } else {
                  if (isPartnerEvent) partnerCashSavingsPot += eventAmount; else primaryCashSavingsPot += eventAmount;
                }
              } else {
                if (isPartnerEvent) {
                  partnerLifeEventsExpenseThisYear += eventAmount;
                } else {
                  primaryLifeEventsExpenseThisYear += eventAmount;
                }
                lifeEventsExpenseThisYear += eventAmount;
                decumulationEventSummaries.push(`-£${Math.round(eventAmount / (adjustInflationPref ? inflationFactor : 1)).toLocaleString()} ${event.name}`);

                let remainingToDeduct = eventAmount;
                const deductFromPrimaryCash = (amt: number, respectBuffer: boolean = true) => {
                  const { priFloor } = respectBuffer ? getHouseholdCashBufferFloors() : { priFloor: 0 };
                  const avail = Math.max(0, primaryCashSavingsPot - priFloor);
                  const drawn = Math.min(avail, amt);
                  primaryCashSavingsPot -= drawn;
                  return amt - drawn;
                };
                const deductFromPartnerCash = (amt: number, respectBuffer: boolean = true) => {
                  const { partFloor } = respectBuffer ? getHouseholdCashBufferFloors() : { partFloor: 0 };
                  const avail = Math.max(0, partnerCashSavingsPot - partFloor);
                  const drawn = Math.min(avail, amt);
                  partnerCashSavingsPot -= drawn;
                  return amt - drawn;
                };
                const deductFromPrimaryGia = (amt: number) => {
                  const drawn = Math.min(primaryGiaPot, amt);
                  primaryGiaPot -= drawn;
                  primaryGiaDisposedThisYear += drawn;
                  return amt - drawn;
                };
                const deductFromPartnerGia = (amt: number) => {
                  const drawn = Math.min(partnerGiaPot, amt);
                  partnerGiaPot -= drawn;
                  partnerGiaDisposedThisYear += drawn;
                  return amt - drawn;
                };
                const deductFromPrimaryPb = (amt: number) => {
                  const drawn = Math.min(primaryPremiumBondsPot, amt);
                  primaryPremiumBondsPot -= drawn;
                  return amt - drawn;
                };
                const deductFromPartnerPb = (amt: number) => {
                  const drawn = Math.min(partnerPremiumBondsPot, amt);
                  partnerPremiumBondsPot -= drawn;
                  return amt - drawn;
                };
                const deductFromPrimaryIsa = (amt: number) => {
                  const drawn = Math.min(primaryIsaPot, amt);
                  if (drawn > 0) {
                    const drawSs = drawn * (primarySsIsaPot / (primaryIsaPot || 1));
                    const drawCash = drawn * (primaryCashIsaPot / (primaryIsaPot || 1));
                    const drawLisa = drawn * (primaryLisaPot / (primaryIsaPot || 1));
                    primarySsIsaPot = Math.max(0, primarySsIsaPot - drawSs);
                    primaryCashIsaPot = Math.max(0, primaryCashIsaPot - drawCash);
                    primaryLisaPot = Math.max(0, primaryLisaPot - drawLisa);
                    primaryIsaPot = Math.max(0, primaryIsaPot - drawn);
                  }
                  return amt - drawn;
                };
                const deductFromPartnerIsa = (amt: number) => {
                  const drawn = Math.min(partnerIsaPot, amt);
                  if (drawn > 0) {
                    const drawSs = drawn * (partnerSsIsaPot / (partnerIsaPot || 1));
                    const drawCash = drawn * (partnerCashIsaPot / (partnerIsaPot || 1));
                    const drawLisa = drawn * (partnerLisaPot / (partnerIsaPot || 1));
                    partnerSsIsaPot = Math.max(0, partnerSsIsaPot - drawSs);
                    partnerCashIsaPot = Math.max(0, partnerCashIsaPot - drawCash);
                    partnerLisaPot = Math.max(0, partnerLisaPot - drawLisa);
                    partnerIsaPot = Math.max(0, partnerIsaPot - drawn);
                  }
                  return amt - drawn;
                };

                const deductFromPrimaryPension = (amt: number) => {
                  const avail = canAccessPension ? primaryPensionPot : primaryTaxFreeInheritedPensionPot;
                  if (avail <= 0) return amt;
                  const drawn = Math.min(avail, amt);
                  if (drawn > 0) {
                    const inhDrawn = Math.min(primaryTaxFreeInheritedPensionPot, drawn);
                    primaryTaxFreeInheritedPensionPot = Math.max(0, primaryTaxFreeInheritedPensionPot - inhDrawn);
                    let remDrawn = drawn - inhDrawn;
                    const crystDrawn = canAccessPension ? Math.min(primaryCrystallisedPot, remDrawn) : 0;
                    primaryCrystallisedPot = Math.max(0, primaryCrystallisedPot - crystDrawn);
                    remDrawn -= crystDrawn;
                    const uncrystDrawn = canAccessPension ? Math.min(primaryUncrystallisedPot, remDrawn) : 0;
                    primaryUncrystallisedPot = Math.max(0, primaryUncrystallisedPot - uncrystDrawn);
                    primaryPensionPot = primaryUncrystallisedPot + primaryCrystallisedPot + primaryTaxFreeInheritedPensionPot;
                  }
                  return amt - drawn;
                };
                const deductFromPartnerPension = (amt: number) => {
                  if (!partnerCanAccessPension) return amt;
                  const drawn = Math.min(partnerPensionPot, amt);
                  if (drawn > 0) {
                    const crystDrawn = Math.min(partnerCrystallisedPot, drawn);
                    partnerCrystallisedPot = Math.max(0, partnerCrystallisedPot - crystDrawn);
                    const uncrystDrawn = Math.min(partnerUncrystallisedPot, drawn - crystDrawn);
                    partnerUncrystallisedPot = Math.max(0, partnerUncrystallisedPot - uncrystDrawn);
                    partnerPensionPot = partnerUncrystallisedPot + partnerCrystallisedPot;
                  }
                  return amt - drawn;
                };

                if (potTarget === 'stocks_and_shares_isa' || potTarget === 'cash_isa') {
                  remainingToDeduct = isPartnerEvent ? deductFromPartnerIsa(remainingToDeduct) : deductFromPrimaryIsa(remainingToDeduct);
                } else if (potTarget === 'gia') {
                  remainingToDeduct = isPartnerEvent ? deductFromPartnerGia(remainingToDeduct) : deductFromPrimaryGia(remainingToDeduct);
                } else if (potTarget === 'cash_savings') {
                  remainingToDeduct = isPartnerEvent ? deductFromPartnerCash(remainingToDeduct) : deductFromPrimaryCash(remainingToDeduct);
                } else if (potTarget === 'premium_bonds') {
                  remainingToDeduct = isPartnerEvent ? deductFromPartnerPb(remainingToDeduct) : deductFromPrimaryPb(remainingToDeduct);
                } else if (potTarget === 'sipp') {
                  remainingToDeduct = isPartnerEvent ? deductFromPartnerPension(remainingToDeduct) : deductFromPrimaryPension(remainingToDeduct);
                }

                const shouldWaterfall = event.allowWaterfall ?? false;
                if (shouldWaterfall && remainingToDeduct > 0) {
                  if (remainingToDeduct > 0) remainingToDeduct = deductFromPrimaryCash(remainingToDeduct);
                  if (remainingToDeduct > 0 && profile.isCouplePlanning && !partnerDead) remainingToDeduct = deductFromPartnerCash(remainingToDeduct);
                  if (remainingToDeduct > 0) remainingToDeduct = deductFromPrimaryPb(remainingToDeduct);
                  if (remainingToDeduct > 0 && profile.isCouplePlanning && !partnerDead) remainingToDeduct = deductFromPartnerPb(remainingToDeduct);
                  if (remainingToDeduct > 0) remainingToDeduct = deductFromPrimaryGia(remainingToDeduct);
                  if (remainingToDeduct > 0 && profile.isCouplePlanning && !partnerDead) remainingToDeduct = deductFromPartnerGia(remainingToDeduct);
                  if (remainingToDeduct > 0) remainingToDeduct = deductFromPrimaryIsa(remainingToDeduct);
                  if (remainingToDeduct > 0 && profile.isCouplePlanning && !partnerDead) remainingToDeduct = deductFromPartnerIsa(remainingToDeduct);
                  if (remainingToDeduct > 0 && currentProtectedCashBuffer > 0) {
                    remainingToDeduct = deductFromPrimaryCash(remainingToDeduct, false);
                    if (remainingToDeduct > 0 && profile.isCouplePlanning && !partnerDead) {
                      remainingToDeduct = deductFromPartnerCash(remainingToDeduct, false);
                    }
                  }
                }
                if (remainingToDeduct > 0) {
                  unpaidLifeEventsExpenseThisYear += remainingToDeduct;
                }
              }

              primaryCashGiaPot = primaryGiaPot + primaryCashSavingsPot + primaryPremiumBondsPot;
              partnerCashGiaPot = partnerGiaPot + partnerCashSavingsPot + partnerPremiumBondsPot;
              pensionPot = primaryPensionPot + partnerPensionPot;
              isaPot = primaryIsaPot + partnerIsaPot;
              giaPot = primaryGiaPot + partnerGiaPot;
              cashSavingsPot = primaryCashSavingsPot + partnerCashSavingsPot;
              premiumBondsPot = primaryPremiumBondsPot + partnerPremiumBondsPot;
              cashGiaPot = giaPot + cashSavingsPot + premiumBondsPot;
            }
          }
        }
      };


    // Execute scheduled mortgage lump-sum overpayments & retirement mortgage payoff (after PCLS extraction so PCLS cash can fund payoff)
    if (mortgageStep) {
      for (const ls of mortgageStep.scheduledLumpSumSources) {
        if (ls.amount > 0 && ls.source !== 'custom') {
          deductHouseholdPotForLiability(ls.amount, ls.source, canAccessPension, partnerCanAccessPension);
        }
      }
      if (mortgageStep.retirementPayoffAmount > 0) {
        // Subtract any PCLS or DB lump sum explicitly routed to 'spend_clear_debt' this year so it isn't double-deducted
        const totalPayoffDue = mortgageStep.retirementPayoffAmount + mortgageStep.ercPenaltyPaid;
        let remPayoff = totalPayoffDue;
        const debtClearedByPcls = Math.min(remPayoff, primaryPclsSpentOrDebt + partnerPclsSpentOrDebt);
        if (debtClearedByPcls > 0) {
          const priShare = Math.min(primaryPclsSpentOrDebt, debtClearedByPcls);
          primaryPclsSpentOrDebt -= priShare;
          partnerPclsSpentOrDebt = Math.max(0, partnerPclsSpentOrDebt - (debtClearedByPcls - priShare));
          remPayoff -= debtClearedByPcls;
        }
        const debtClearedByDb = Math.min(remPayoff, primaryDbLumpSumSpentOrDebt + partnerDbLumpSumSpentOrDebt);
        if (debtClearedByDb > 0) {
          const priDbShare = Math.min(primaryDbLumpSumSpentOrDebt, debtClearedByDb);
          primaryDbLumpSumSpentOrDebt -= priDbShare;
          partnerDbLumpSumSpentOrDebt = Math.max(0, partnerDbLumpSumSpentOrDebt - (debtClearedByDb - priDbShare));
          remPayoff -= debtClearedByDb;
        }
        if (remPayoff > 0) {
          deductHouseholdPotForLiability(remPayoff, mortgageStep.payoffSourcePot, canAccessPension, partnerCanAccessPension);
        }
      } else if (mortgageStep.ercPenaltyPaid > 0) {
        deductHouseholdPotForLiability(mortgageStep.ercPenaltyPaid, 'cash_savings', false, false);
      }
    }

    if (!isRetired) {
      // ACCUMULATION PHASE — Credit pre-retirement pension, annuity, gilt, & fixed income streams net of marginal tax
      const primaryExtraTaxableGross =
        primaryStatePensionReceived +
        primaryDbPensionReceived +
        primaryTaxableFixedIncomeReceived +
        primaryAnnuityIncomeThisYear;
      if (primaryExtraTaxableGross > 0) {
        const salaryAfterSacrifice = Math.max(
          0,
          primaryTaxThisYr.effectiveGrossIncomeAfterSacrifice -
            (primaryStatePensionReceived + primaryDbPensionReceived + primaryTaxableFixedIncomeReceived)
        );
        const baseSalaryTax = computeIncomeTax(salaryAfterSacrifice, inflationFactor, isScottishTax);
        const stackedTax = computeIncomeTax(salaryAfterSacrifice + primaryExtraTaxableGross, inflationFactor, isScottishTax);
        const incrementalExtraTax = Math.max(0, stackedTax - baseSalaryTax);
        primaryCashSavingsPot += Math.max(0, primaryExtraTaxableGross - incrementalExtraTax);
      }
      if (primaryTaxFreeFixedIncomeReceived + primaryGiltLadderIncomeThisYear > 0) {
        primaryCashSavingsPot += primaryTaxFreeFixedIncomeReceived + primaryGiltLadderIncomeThisYear;
      }
      primaryCashGiaPot = primaryGiaPot + primaryCashSavingsPot + primaryPremiumBondsPot;

      if (profile.isCouplePlanning && !partnerDead) {
        const partnerExtraTaxableGross =
          partnerStatePensionReceived +
          partnerDbPensionReceived +
          partnerTaxableFixedIncomeReceived +
          partnerAnnuityIncomeThisYear;
        if (partnerExtraTaxableGross > 0) {
          const partSalaryAfterSacrifice = Math.max(
            0,
            (partnerTaxThisYr?.effectiveGrossIncomeAfterSacrifice || 0) -
              (partnerStatePensionReceived + partnerDbPensionReceived + partnerTaxableFixedIncomeReceived)
          );
          const partBaseTax = computeIncomeTax(partSalaryAfterSacrifice, inflationFactor, isPartnerScottishTax);
          const partStackedTax = computeIncomeTax(partSalaryAfterSacrifice + partnerExtraTaxableGross, inflationFactor, isPartnerScottishTax);
          const partIncrementalTax = Math.max(0, partStackedTax - partBaseTax);
          partnerCashSavingsPot += Math.max(0, partnerExtraTaxableGross - partIncrementalTax);
        }
        if (partnerTaxFreeFixedIncomeReceived + partnerGiltLadderIncomeThisYear > 0) {
          partnerCashSavingsPot += partnerTaxFreeFixedIncomeReceived + partnerGiltLadderIncomeThisYear;
        }
        partnerCashGiaPot = partnerGiaPot + partnerCashSavingsPot + partnerPremiumBondsPot;
      }

      // Apply pot-specific growth rate overrides during accumulation if enabled
      const overrides = profile.potReturnOverrides;
      const useOverrides = Boolean(overrides?.enabled);

      const returnAccumulationGross = (profile.assetAllocationSplit && profile.assetAllocationSplit.enabled)
        ? calculateWeightedAssetReturn(profile.assetAllocationSplit.accumulation, profile.assetAllocationSplit.assetClassReturns) / 100
        : (profile.expectedInvestmentReturn ?? 6.5) / 100;

      const primaryPensionFee = getPotFeePercent(profile.investmentFees, 'primary', 'pension', cleanPots) / 100;
      const partnerPensionFee = getPotFeePercent(profile.investmentFees, 'partner', 'pension', profile.partnerPots) / 100;
      const primaryIsaFee = getPotFeePercent(profile.investmentFees, 'primary', 'stocksAndSharesIsa') / 100;
      const partnerIsaFee = getPotFeePercent(profile.investmentFees, 'partner', 'stocksAndSharesIsa') / 100;
      const primaryGiaFee = getPotFeePercent(profile.investmentFees, 'primary', 'gia') / 100;
      const partnerGiaFee = getPotFeePercent(profile.investmentFees, 'partner', 'gia') / 100;

      const primaryAccumPensionGross = useOverrides
        ? toNum(overrides!.workplacePensionReturn, 7.0) / 100
        : getPotGrossReturn(profile.assetAllocationSplit, 'primary', 'pension', 'accumulation', returnAccumulationGross * 100) / 100;
      const partnerAccumPensionGross = useOverrides
        ? toNum(overrides!.workplacePensionReturn, 7.0) / 100
        : getPotGrossReturn(profile.assetAllocationSplit, 'partner', 'pension', 'accumulation', returnAccumulationGross * 100) / 100;

      const primaryAccumIsaGross = useOverrides
        ? toNum(overrides!.stocksAndSharesIsaReturn, 7.5) / 100
        : getPotGrossReturn(profile.assetAllocationSplit, 'primary', 'stocksAndSharesIsa', 'accumulation', returnAccumulationGross * 100) / 100;
      const partnerAccumIsaGross = useOverrides
        ? toNum(overrides!.stocksAndSharesIsaReturn, 7.5) / 100
        : getPotGrossReturn(profile.assetAllocationSplit, 'partner', 'stocksAndSharesIsa', 'accumulation', returnAccumulationGross * 100) / 100;

      const primaryAccumGiaGross = useOverrides
        ? toNum(overrides!.giaReturn, 6.5) / 100
        : getPotGrossReturn(profile.assetAllocationSplit, 'primary', 'gia', 'accumulation', returnAccumulationGross * 90) / 100;
      const partnerAccumGiaGross = useOverrides
        ? toNum(overrides!.giaReturn, 6.5) / 100
        : getPotGrossReturn(profile.assetAllocationSplit, 'partner', 'gia', 'accumulation', returnAccumulationGross * 90) / 100;

      const primaryAccumPensionRate = Math.max(-0.05, primaryAccumPensionGross - primaryPensionFee);
      const partnerAccumPensionRate = Math.max(-0.05, partnerAccumPensionGross - partnerPensionFee);
      const primaryAccumIsaRate = Math.max(-0.05, primaryAccumIsaGross - primaryIsaFee);
      const partnerAccumIsaRate = Math.max(-0.05, partnerAccumIsaGross - partnerIsaFee);
      const primaryAccumGiaRate = Math.max(-0.05, primaryAccumGiaGross - primaryGiaFee);
      const partnerAccumGiaRate = Math.max(-0.05, partnerAccumGiaGross - partnerGiaFee);

      const accumCashRate = useOverrides ? toNum(overrides!.cashSavingsReturn, 3.5) / 100 : returnAccumulationGross * 0.85;

      const accumFeesPaid = Math.round(
        (primaryPensionPot * primaryPensionFee) +
        (partnerPensionPot * partnerPensionFee) +
        (primarySsIsaPot * primaryIsaFee) +
        (partnerSsIsaPot * partnerIsaFee) +
        (primaryGiaPot * primaryGiaFee) +
        (partnerGiaPot * partnerGiaFee)
      );

      // Calculate growth on pot balances (Contributions receive half-year growth; negative net returns preserved)
      const getGrowth = (pot: number, contrib: number, rate: number) => {
        if (pot <= 0) return 0;
        const effectiveContrib = Math.min(pot, Math.max(0, contrib));
        return (pot - effectiveContrib) * rate + effectiveContrib * (rate / 2);
      };
      
      const pensionGrowth = getGrowth(primaryPensionPot, primaryPensionContribThisYr, primaryAccumPensionRate) + 
                            getGrowth(partnerPensionPot, partnerPContribThisYr, partnerAccumPensionRate);
      
      const isaGrowth = getGrowth(primarySsIsaPot, primarySsIsaContribThisYr, primaryAccumIsaRate) + 
                        getGrowth(primaryLisaPot, primaryLisaContribThisYr, primaryAccumIsaRate) + 
                        getGrowth(primaryCashIsaPot, primaryCashIsaContribThisYr, accumCashRate) +
                        getGrowth(partnerSsIsaPot, partnerSsIContribThisYr, partnerAccumIsaRate) + 
                        getGrowth(partnerLisaPot, partnerLisaContribThisYr, partnerAccumIsaRate) +
                        getGrowth(partnerCashIsaPot, partnerCashIContribThisYr, accumCashRate);
                        
      const giaGrowth = getGrowth(primaryGiaPot, primaryGiaContribThisYr, primaryAccumGiaRate) + 
                        getGrowth(partnerGiaPot, partnerGiaContribThisYr, partnerAccumGiaRate);
      
      // Interest on cash savings + unified taxable gilt coupons (P1-6: single HMRC PSA & Starting Rate)
      const primaryCashInterest = getGrowth(primaryCashSavingsPot, primaryCashSavingsContribThisYr, accumCashRate);
      const partnerCashInterest = (profile.isCouplePlanning && !partnerDead) ? getGrowth(partnerCashSavingsPot, partnerCashSavingsContribThisYr, accumCashRate) : 0;

      // P2-4: ITA 2007 s.12A — Do NOT subtract Relief-at-Source (SIPP / RAS) contributions from
      // non-savings income when checking the £5,000 0% Starting Rate for Savings! Only Salary Sacrifice
      // and Net Pay reduce taxable non-savings income; RAS extends the Basic Rate band via grossRasToExtendBand.
      const getAccumNonSavingsAndRas = (taxRes: TaxCalculationResult, method: UserProfile['pensionContributionMethod']) => {
        const grossRasToExtendBand = Math.max(0, (taxRes.pensionBasicRateTaxRelief || 0) * 5);
        let taxableIncomeBase = taxRes.effectiveGrossIncomeAfterSacrifice || 0;
        if (method === 'net_pay') {
          const sippNet = grossRasToExtendBand * 0.8;
          const workplaceGross = Math.max(0, (taxRes.employeePensionContributionsAnnual || 0) - sippNet);
          taxableIncomeBase = Math.max(0, taxableIncomeBase - workplaceGross);
        }
        const postPa = Math.max(0, taxableIncomeBase - taxRes.personalAllowance);
        const unusedPa = Math.max(0, taxRes.personalAllowance - taxableIncomeBase);
        return { taxableIncomeBase, postPa, unusedPa, grossRasToExtendBand };
      };

      const priAccumBase = getAccumNonSavingsAndRas(primaryTaxThisYr, profile.pensionContributionMethod);
      const priUnifiedSavingsPool = Math.max(0, primaryCashInterest) + primaryGiltGrossCouponThisYear;
      const primaryPsa = calculatePSAAndSavingsTax(
        priAccumBase.postPa,
        priUnifiedSavingsPool,
        profile.taxRegion === 'scotland',
        priAccumBase.postPa,
        priAccumBase.unusedPa,
        priAccumBase.grossRasToExtendBand
      );
      if (primaryGiltGrossCouponThisYear > 0) {
        const priPsaCashOnly = calculatePSAAndSavingsTax(
          priAccumBase.postPa,
          Math.max(0, primaryCashInterest),
          profile.taxRegion === 'scotland',
          priAccumBase.postPa,
          priAccumBase.unusedPa,
          priAccumBase.grossRasToExtendBand
        );
        const priGiltCouponTaxAccum = Math.max(0, primaryPsa.savingsInterestTax - priPsaCashOnly.savingsInterestTax);
        primaryGiltLadderIncomeThisYear = Math.max(0, primaryGiltRedemptionThisYear + primaryGiltGrossCouponThisYear - priGiltCouponTaxAccum);
      }

      const partAccumBase = partnerTaxThisYr
        ? getAccumNonSavingsAndRas(partnerTaxThisYr, profile.partnerPensionContributionMethod || profile.pensionContributionMethod)
        : { taxableIncomeBase: 0, postPa: 0, unusedPa: 0, grossRasToExtendBand: 0 };
      const partUnifiedSavingsPool = Math.max(0, partnerCashInterest) + partnerGiltGrossCouponThisYear;
      const partnerPsa = (profile.isCouplePlanning && !partnerDead && partnerTaxThisYr) ? calculatePSAAndSavingsTax(
        partAccumBase.postPa,
        partUnifiedSavingsPool,
        isPartnerScottishTax,
        partAccumBase.postPa,
        partAccumBase.unusedPa,
        partAccumBase.grossRasToExtendBand
      ) : { savingsInterestTax: 0, personalSavingsAllowance: 1000, taxableSavingsInterest: 0, startingRateForSavingsUsed: 0 };
      if (profile.isCouplePlanning && !partnerDead && partnerTaxThisYr && partnerGiltGrossCouponThisYear > 0) {
        const partPsaCashOnly = calculatePSAAndSavingsTax(
          partAccumBase.postPa,
          Math.max(0, partnerCashInterest),
          isPartnerScottishTax,
          partAccumBase.postPa,
          partAccumBase.unusedPa,
          partAccumBase.grossRasToExtendBand
        );
        const partGiltCouponTaxAccum = Math.max(0, partnerPsa.savingsInterestTax - partPsaCashOnly.savingsInterestTax);
        partnerGiltLadderIncomeThisYear = Math.max(0, partnerGiltRedemptionThisYear + partnerGiltGrossCouponThisYear - partGiltCouponTaxAccum);
      }
      giltLadderIncomeThisYear = primaryGiltLadderIncomeThisYear + partnerGiltLadderIncomeThisYear;

      const accumSavingsTax = primaryPsa.savingsInterestTax + partnerPsa.savingsInterestTax;
      // P3-2: ITA 2007 s.16 Savings-Interest-Before-Dividends Stacking (savings income sits beneath dividends)
      const priSavingsAbovePaAccum = Math.max(0, priUnifiedSavingsPool - priAccumBase.unusedPa);
      const priUnusedPaAfterSavingsAccum = Math.max(0, priAccumBase.unusedPa - priUnifiedSavingsPool);
      const partSavingsAbovePaAccum = Math.max(0, partUnifiedSavingsPool - partAccumBase.unusedPa);
      const partUnusedPaAfterSavingsAccum = Math.max(0, partAccumBase.unusedPa - partUnifiedSavingsPool);

      // UK GIA Dividend Tax (up to 2.0% illustrative equity dividend yield, scaled to 0% when GIA return is 0%, £500 HMRC dividend allowance)
      const priAccumDivYield = Math.min(0.02, Math.max(0, primaryAccumGiaRate * 0.4));
      const partAccumDivYield = Math.min(0.02, Math.max(0, partnerAccumGiaRate * 0.4));
      const priAccumGrossDiv = primaryGiaPot > 0 && priAccumDivYield > 0 ? primaryGiaPot * priAccumDivYield : 0;
      const partAccumGrossDiv = (profile.isCouplePlanning && !partnerDead && partnerGiaPot > 0 && partAccumDivYield > 0) ? partnerGiaPot * partAccumDivYield : 0;
      const primaryGiaDivTax = priAccumGrossDiv > 0
        ? calculateDividendTax(
            priAccumBase.postPa + priSavingsAbovePaAccum,
            priAccumGrossDiv,
            isScottishTax,
            priAccumBase.grossRasToExtendBand,
            priUnusedPaAfterSavingsAccum
          ).dividendTax
        : 0;
      const partnerGiaDivTax = partAccumGrossDiv > 0
        ? calculateDividendTax(
            partAccumBase.postPa + partSavingsAbovePaAccum,
            partAccumGrossDiv,
            isPartnerScottishTax,
            partAccumBase.grossRasToExtendBand,
            partUnusedPaAfterSavingsAccum
          ).dividendTax
        : 0;
      const totalPsaUsed = Math.min(primaryPsa.personalSavingsAllowance, priUnifiedSavingsPool) + (profile.isCouplePlanning ? Math.min(partnerPsa.personalSavingsAllowance, partUnifiedSavingsPool) : 0);

      const cashGrowthNet = Math.max(0, primaryCashInterest + partnerCashInterest - accumSavingsTax);
      const estimatedPotGrowth = Math.round(pensionGrowth + isaGrowth + Math.max(0, giaGrowth - primaryGiaDivTax - partnerGiaDivTax) + cashGrowthNet);

      const applyGrowthToPot = (pot: number, contrib: number, rate: number) => {
        return Math.max(0, pot + getGrowth(pot, contrib, rate));
      };

      primaryUncrystallisedPot = applyGrowthToPot(primaryUncrystallisedPot, primaryPensionContribThisYr, primaryAccumPensionRate);
      primaryCrystallisedPot = applyGrowthToPot(primaryCrystallisedPot, 0, primaryAccumPensionRate);
      primaryTaxFreeInheritedPensionPot = applyGrowthToPot(primaryTaxFreeInheritedPensionPot, 0, primaryAccumPensionRate);
      primaryPensionPot = primaryUncrystallisedPot + primaryCrystallisedPot + primaryTaxFreeInheritedPensionPot;

      primarySsIsaPot = applyGrowthToPot(primarySsIsaPot, primarySsIsaContribThisYr, primaryAccumIsaRate);
      primaryCashIsaPot = applyGrowthToPot(primaryCashIsaPot, primaryCashIsaContribThisYr, accumCashRate);
      primaryLisaPot = applyGrowthToPot(primaryLisaPot, primaryLisaContribThisYr, primaryAccumIsaRate);
      primaryIsaPot = primarySsIsaPot + primaryCashIsaPot + primaryLisaPot;
      
      primaryGiaPot = Math.max(0, applyGrowthToPot(primaryGiaPot, primaryGiaContribThisYr, primaryAccumGiaRate) - primaryGiaDivTax);
      primaryGiaCostBasis += primaryGiaContribThisYr;
      const rawPriCashAfterTax = applyGrowthToPot(primaryCashSavingsPot, primaryCashSavingsContribThisYr, accumCashRate) - primaryPsa.savingsInterestTax;
      if (rawPriCashAfterTax < 0) {
        primaryGiaPot = Math.max(0, primaryGiaPot + rawPriCashAfterTax);
        primaryCashSavingsPot = 0;
      } else {
        primaryCashSavingsPot = rawPriCashAfterTax;
      }
      // Premium Bonds grow tax-free (0% tax on prize returns), capped at £50,000 statutory holding limit (excess prizes paid out to Cash Savings)
      const grownPriPbAccum = applyGrowthToPot(primaryPremiumBondsPot, 0, accumCashRate);
      if (grownPriPbAccum > 50000) {
        primaryCashSavingsPot += grownPriPbAccum - 50000;
        primaryPremiumBondsPot = 50000;
      } else {
        primaryPremiumBondsPot = grownPriPbAccum;
      }
      primaryCashGiaPot = primaryGiaPot + primaryCashSavingsPot + primaryPremiumBondsPot;

      if (profile.isCouplePlanning) {
        partnerUncrystallisedPot = applyGrowthToPot(partnerUncrystallisedPot, partnerPContribThisYr, partnerAccumPensionRate);
        partnerCrystallisedPot = applyGrowthToPot(partnerCrystallisedPot, 0, partnerAccumPensionRate);
        partnerPensionPot = partnerUncrystallisedPot + partnerCrystallisedPot;

        partnerSsIsaPot = applyGrowthToPot(partnerSsIsaPot, partnerSsIContribThisYr, partnerAccumIsaRate);
        partnerCashIsaPot = applyGrowthToPot(partnerCashIsaPot, partnerCashIContribThisYr, accumCashRate);
        partnerLisaPot = applyGrowthToPot(partnerLisaPot, partnerLisaContribThisYr, partnerAccumIsaRate);
        partnerIsaPot = partnerSsIsaPot + partnerCashIsaPot + partnerLisaPot;
        
        partnerGiaPot = Math.max(0, applyGrowthToPot(partnerGiaPot, partnerGiaContribThisYr, partnerAccumGiaRate) - partnerGiaDivTax);
        partnerGiaCostBasis += partnerGiaContribThisYr;
        const rawPartCashAfterTax = applyGrowthToPot(partnerCashSavingsPot, partnerCashSavingsContribThisYr, accumCashRate) - partnerPsa.savingsInterestTax;
        if (rawPartCashAfterTax < 0) {
          partnerGiaPot = Math.max(0, partnerGiaPot + rawPartCashAfterTax);
          partnerCashSavingsPot = 0;
        } else {
          partnerCashSavingsPot = rawPartCashAfterTax;
        }
        const grownPartPbAccum = applyGrowthToPot(partnerPremiumBondsPot, 0, accumCashRate);
        if (grownPartPbAccum > 50000) {
          partnerCashSavingsPot += grownPartPbAccum - 50000;
          partnerPremiumBondsPot = 50000;
        } else {
          partnerPremiumBondsPot = grownPartPbAccum;
        }
        partnerCashGiaPot = partnerGiaPot + partnerCashSavingsPot + partnerPremiumBondsPot;
      }

      pensionPot = primaryPensionPot + partnerPensionPot;
      isaPot = primaryIsaPot + partnerIsaPot;
      const stocksAndSharesIsaPot = primarySsIsaPot + partnerSsIsaPot;
      const cashIsaPot = primaryCashIsaPot + partnerCashIsaPot;
      const lisaPot = primaryLisaPot + partnerLisaPot;
      giaPot = primaryGiaPot + partnerGiaPot;
      cashSavingsPot = primaryCashSavingsPot + partnerCashSavingsPot;
      premiumBondsPot = primaryPremiumBondsPot + partnerPremiumBondsPot;
      cashGiaPot = giaPot + cashSavingsPot + premiumBondsPot;

      let aaChargePrimary = primaryTaxThisYr.annualAllowanceCharge || 0;
      let aaChargePartner = (partnerTaxThisYr?.annualAllowanceCharge) || 0;
      // P2-2: Enforce MPAA (£10,000 DC AA, 0 carry-forward) on total DC contributions including future-year one-offs/transfers
      if (primaryMpaaTriggered) {
        const totalPriDc = primaryPensionContribThisYr + priOneOffDcContribThisYear;
        if (totalPriDc > MPAA_LIMIT) {
          const excess = totalPriDc - MPAA_LIMIT;
          const extraTax = Math.max(
            0,
            computeIncomeTax(priAccumBase.taxableIncomeBase + excess, inflationFactor, isScottishTax) -
              computeIncomeTax(priAccumBase.taxableIncomeBase, inflationFactor, isScottishTax)
          );
          aaChargePrimary = Math.max(aaChargePrimary, Math.round(extraTax));
        }
      }
      if (partnerMpaaTriggered && profile.isCouplePlanning && !partnerDead) {
        const totalPartDc = partnerPContribThisYr + partOneOffDcContribThisYear;
        if (totalPartDc > MPAA_LIMIT) {
          const excess = totalPartDc - MPAA_LIMIT;
          const extraTax = Math.max(
            0,
            computeIncomeTax(partAccumBase.taxableIncomeBase + excess, inflationFactor, isPartnerScottishTax) -
              computeIncomeTax(partAccumBase.taxableIncomeBase, inflationFactor, isPartnerScottishTax)
          );
          aaChargePartner = Math.max(aaChargePartner, Math.round(extraTax));
        }
      }
      if (aaChargePrimary > 0) {
        if (profile.annualAllowanceSchemePays) {
          const dUncryst = Math.min(primaryUncrystallisedPot, aaChargePrimary);
          primaryUncrystallisedPot -= dUncryst;
          const remCharge = aaChargePrimary - dUncryst;
          if (remCharge > 0) {
            primaryCrystallisedPot = Math.max(0, primaryCrystallisedPot - remCharge);
          }
          primaryPensionPot = primaryUncrystallisedPot + primaryCrystallisedPot + primaryTaxFreeInheritedPensionPot;
        } else {
          const dCash = Math.min(primaryCashSavingsPot, aaChargePrimary);
          primaryCashSavingsPot -= dCash;
          const remCharge = aaChargePrimary - dCash;
          if (remCharge > 0) {
            primaryGiaPot = Math.max(0, primaryGiaPot - remCharge);
          }
          primaryCashGiaPot = primaryGiaPot + primaryCashSavingsPot + primaryPremiumBondsPot;
        }
      }
      if (aaChargePartner > 0 && profile.isCouplePlanning) {
        if (profile.partnerAnnualAllowanceSchemePays) {
          const dUncryst = Math.min(partnerUncrystallisedPot, aaChargePartner);
          partnerUncrystallisedPot -= dUncryst;
          const remCharge = aaChargePartner - dUncryst;
          if (remCharge > 0) {
            partnerCrystallisedPot = Math.max(0, partnerCrystallisedPot - remCharge);
          }
          partnerPensionPot = partnerUncrystallisedPot + partnerCrystallisedPot;
        } else {
          const dCash = Math.min(partnerCashSavingsPot, aaChargePartner);
          partnerCashSavingsPot -= dCash;
          const remCharge = aaChargePartner - dCash;
          if (remCharge > 0) {
            partnerGiaPot = Math.max(0, partnerGiaPot - remCharge);
          }
          partnerCashGiaPot = partnerGiaPot + partnerCashSavingsPot + partnerPremiumBondsPot;
        }
      }
      pensionPot = primaryPensionPot + partnerPensionPot;
      giaPot = primaryGiaPot + partnerGiaPot;
      cashSavingsPot = primaryCashSavingsPot + partnerCashSavingsPot;
      cashGiaPot = primaryCashGiaPot + partnerCashGiaPot;
      const priAccumGiltPotBalance = isGiltLadderEnabled && giltLadderSummary && giltLadderPurchased && primaryGiltFundedFraction > 0
        ? giltLadderSummary.rungs.filter((r) => r.age > age).reduce((sum, r) => sum + r.purchaseCost, 0) * primaryGiltFundedFraction
        : 0;
      const partAccumGiltPotBalance = isPartnerGiltLadderEnabled && !partnerDead && partnerGiltLadderSummary && partnerGiltLadderPurchased && partnerGiltFundedFraction > 0
        ? partnerGiltLadderSummary.rungs.filter((r) => r.age > partnerAge).reduce((sum, r) => sum + r.purchaseCost, 0) * partnerGiltFundedFraction
        : 0;
      const currentGiltPotBalance = priAccumGiltPotBalance + partAccumGiltPotBalance;
      const totalPot = Math.max(0, pensionPot + isaPot + cashGiaPot + currentGiltPotBalance);
      const partnerIncomeAndNiTax = profile.isCouplePlanning && partnerTaxThisYr
        ? (partnerTaxThisYr.totalIncomeTax || 0) + (partnerTaxThisYr.totalNationalInsurance || 0)
        : 0;
      const totalTaxPaid = Math.round(
        (primaryTaxThisYr.totalIncomeTax || 0) +
        (primaryTaxThisYr.totalNationalInsurance || 0) +
        partnerIncomeAndNiTax +
        accumSavingsTax +
        primaryGiaDivTax +
        partnerGiaDivTax +
        aaChargePrimary +
        aaChargePartner
      );

      processLifeEventsThisYear();
      let priAccumOtherRealizedGain = 0;
      if (primaryGiaDisposedThisYear > 0) {
        const prePriGia = primaryGiaPot + primaryGiaDisposedThisYear;
        const gainRatio = prePriGia > 0 ? Math.max(0, 1 - Math.min(1, primaryGiaCostBasis / prePriGia)) : 0;
        priAccumOtherRealizedGain = primaryGiaDisposedThisYear * gainRatio;
        primaryGiaCostBasis = prePriGia > 0 ? primaryGiaCostBasis * (primaryGiaPot / prePriGia) : 0;
      }
      let partAccumOtherRealizedGain = 0;
      if (partnerGiaDisposedThisYear > 0) {
        const prePartGia = partnerGiaPot + partnerGiaDisposedThisYear;
        const gainRatio = prePartGia > 0 ? Math.max(0, 1 - Math.min(1, partnerGiaCostBasis / prePartGia)) : 0;
        partAccumOtherRealizedGain = partnerGiaDisposedThisYear * gainRatio;
        partnerGiaCostBasis = prePartGia > 0 ? partnerGiaCostBasis * (partnerGiaPot / prePartGia) : 0;
      }

      // Partner-First Asynchronous Retirement: Partner is already retired while Primary is still working.
      // Primary continues accumulating; if Primary's working net take-home + Partner's guaranteed income
      // does not cover household target spending, Partner draws from Partner's accessible pots.
      let partFirstPensionDraw = 0;
      let partFirstPensionTaxFree = 0;
      let partFirstPensionTaxable = 0;
      let partFirstIsaDraw = 0;
      let partFirstCashDraw = 0;
      let partFirstWithdrawalTax = 0;
      let partFirstNetIncome = 0;
      let partFirstTargetNominal = 0;
      let partFirstShortfall = 0;

      const isPartnerRetiredBeforePrimary = Boolean(
        profile.isCouplePlanning && !partnerDead && partnerAge >= partnerRetireAge
      );
      if (isPartnerRetiredBeforePrimary) {
        const baseTarget = getTargetIncomeForAge(profile, age);
        partFirstTargetNominal = baseTarget * inflationFactor;
        const primaryWorkingNet = Math.max(0, primaryTaxThisYr.netTakeHomePay || 0);
        const partnerGuaranteedTaxable =
          partnerStatePensionReceived +
          partnerDbPensionReceived +
          partnerAnnuityIncomeThisYear +
          partnerTaxableFixedIncomeReceived;
        const partnerGuaranteedTax = computeIncomeTax(
          partnerGuaranteedTaxable,
          inflationFactor,
          profile.partnerTaxRegion === 'scotland'
        );
        const partnerGuaranteedNet =
          Math.max(0, partnerGuaranteedTaxable - partnerGuaranteedTax) +
          partnerTaxFreeFixedIncomeReceived +
          partnerGiltLadderIncomeThisYear +
          partnerPclsSpentOrDebt +
          partnerDbLumpSumSpentOrDebt;

        let partnerRemNeed = Math.max(0, partFirstTargetNominal - primaryWorkingNet - partnerGuaranteedNet);
        let partnerTaxableAccum = partnerGuaranteedTaxable;

        const drawPartnerCash = (amt: number, allowDipProtectedBuffer: boolean = false) => {
          if (amt <= 0) return 0;
          const { partFloor } = allowDipProtectedBuffer ? { partFloor: 0 } : getHouseholdCashBufferFloors();
          let remaining = amt;
          const availCash = Math.max(0, partnerCashSavingsPot - partFloor);
          if (availCash > 0) {
            const fromCash = Math.min(availCash, remaining);
            partnerCashSavingsPot -= fromCash;
            remaining -= fromCash;
          }
          if (remaining > 0 && partnerPremiumBondsPot > 0) {
            const fromPb = Math.min(partnerPremiumBondsPot, remaining);
            partnerPremiumBondsPot -= fromPb;
            remaining -= fromPb;
          }
          if (remaining > 0 && partnerGiaPot > 0) {
            const preGia = partnerGiaPot;
            const fromGia = Math.min(partnerGiaPot, remaining);
            const propBasis = preGia > 0 ? Math.min(preGia, partnerGiaCostBasis * (fromGia / preGia)) : 0;
            partAccumOtherRealizedGain += Math.max(0, fromGia - propBasis);
            partnerGiaPot -= fromGia;
            partnerGiaCostBasis = Math.max(0, partnerGiaCostBasis - propBasis);
            remaining -= fromGia;
          }
          const drawn = amt - remaining;
          if (drawn > 0) {
            partnerCashGiaPot = partnerCashSavingsPot + partnerPremiumBondsPot + partnerGiaPot;
            partFirstCashDraw += drawn;
          }
          return drawn;
        };

        const drawPartnerIsa = (amt: number) => {
          const penaltyFreeAvail = partnerSsIsaPot + partnerCashIsaPot;
          let drawn = Math.min(penaltyFreeAvail, Math.max(0, amt));
          if (drawn > 0) {
            const fromCashIsa = Math.min(partnerCashIsaPot, drawn);
            partnerCashIsaPot -= fromCashIsa;
            const fromSsIsa = Math.min(partnerSsIsaPot, drawn - fromCashIsa);
            partnerSsIsaPot -= fromSsIsa;
            partFirstIsaDraw += drawn;
          }
          const remAfterFree = Math.max(0, amt - drawn);
          if (remAfterFree > 0 && partnerLisaPot > 0) {
            if (partnerAge >= 60) {
              const fromLisa = Math.min(partnerLisaPot, remAfterFree);
              partnerLisaPot -= fromLisa;
              partFirstIsaDraw += fromLisa;
              drawn += fromLisa;
            } else {
              const grossLisaNeeded = remAfterFree / 0.75;
              const grossFromLisa = Math.min(partnerLisaPot, grossLisaNeeded);
              partnerLisaPot -= grossFromLisa;
              const netFromLisa = grossFromLisa * 0.75;
              partFirstIsaDraw += netFromLisa;
              drawn += netFromLisa;
            }
          }
          partnerIsaPot = partnerSsIsaPot + partnerCashIsaPot + partnerLisaPot;
          return drawn;
        };

        const drawPartnerPension = (netNeed: number) => {
          if (!partnerCanAccessPension || partnerPensionPot <= 0 || netNeed <= 0) return 0;
          const isPartScot = (profile.partnerTaxRegion || profile.taxRegion) === 'scotland';
          const baseTax = computeIncomeTax(partnerTaxableAccum, inflationFactor, isPartScot);
          const remLsa = Math.max(0, partnerMaxLsa - partnerCumulativeTaxFreeDrawn);

          const evalGross = (g: number) => {
            const cryst = Math.min(partnerCrystallisedPot, g);
            const uncryst = Math.min(partnerUncrystallisedPot, Math.max(0, g - cryst));
            const tf = Math.min(uncryst * 0.25, remLsa);
            const taxable = Math.max(0, g - tf);
            const newTax = computeIncomeTax(partnerTaxableAccum + taxable, inflationFactor, isPartScot);
            const taxDelta = Math.max(0, newTax - baseTax);
            return { cryst, uncryst, tf, taxable, taxDelta, net: g - taxDelta };
          };

          let lo = 0;
          let hi = partnerPensionPot;
          let bestGross = hi;
          if (evalGross(hi).net >= netNeed) {
            for (let i = 0; i < 24; i++) {
              const mid = (lo + hi) / 2;
              if (evalGross(mid).net >= netNeed) {
                bestGross = mid;
                hi = mid;
              } else {
                lo = mid;
              }
            }
          }
          const res = evalGross(bestGross);
          partnerCrystallisedPot = Math.max(0, partnerCrystallisedPot - res.cryst);
          partnerUncrystallisedPot = Math.max(0, partnerUncrystallisedPot - res.uncryst);
          partnerPensionPot = partnerCrystallisedPot + partnerUncrystallisedPot;
          partnerCumulativeTaxFreeDrawn += res.tf;
          partnerTaxableAccum += res.taxable;
          partFirstPensionDraw += bestGross;
          partFirstPensionTaxFree += res.tf;
          partFirstPensionTaxable += res.taxable;
          partFirstWithdrawalTax += res.taxDelta;
          return res.net;
        };

        if (partnerRemNeed > 0) {
          const partStrat = getDrawdownStrategyForAge(profile, partnerAge, true);
          if (partStrat === 'pension_first') {
            partnerRemNeed = Math.max(0, partnerRemNeed - drawPartnerPension(partnerRemNeed));
            partnerRemNeed = Math.max(0, partnerRemNeed - drawPartnerIsa(partnerRemNeed));
            partnerRemNeed = Math.max(0, partnerRemNeed - drawPartnerCash(partnerRemNeed, false));
          } else if (partStrat === 'cash_first') {
            partnerRemNeed = Math.max(0, partnerRemNeed - drawPartnerCash(partnerRemNeed, false));
            partnerRemNeed = Math.max(0, partnerRemNeed - drawPartnerIsa(partnerRemNeed));
            partnerRemNeed = Math.max(0, partnerRemNeed - drawPartnerPension(partnerRemNeed));
          } else {
            partnerRemNeed = Math.max(0, partnerRemNeed - drawPartnerIsa(partnerRemNeed));
            partnerRemNeed = Math.max(0, partnerRemNeed - drawPartnerCash(partnerRemNeed, false));
            partnerRemNeed = Math.max(0, partnerRemNeed - drawPartnerPension(partnerRemNeed));
          }
          // Last-resort fallback: dip protected partner Cash Savings only after all other partner pots are exhausted
          if (partnerRemNeed > 0 && partnerCashSavingsPot > 0) {
            partnerRemNeed = Math.max(0, partnerRemNeed - drawPartnerCash(partnerRemNeed, true));
          }
        }

        pensionPot = primaryPensionPot + partnerPensionPot;
        isaPot = primaryIsaPot + partnerIsaPot;
        giaPot = primaryGiaPot + partnerGiaPot;
        cashSavingsPot = primaryCashSavingsPot + partnerCashSavingsPot;
        premiumBondsPot = primaryPremiumBondsPot + partnerPremiumBondsPot; cashGiaPot = giaPot + cashSavingsPot + premiumBondsPot;

        partFirstNetIncome = partnerGuaranteedNet + partFirstIsaDraw + partFirstCashDraw + (partFirstPensionDraw - partFirstWithdrawalTax);
        partFirstShortfall = Math.max(0, partnerRemNeed);

        // P2-2: Auto-trigger Partner MPAA if Partner drew > £0 taxable flexible DC pension income
        if (!partnerMpaaTriggered && partFirstPensionTaxable > 0) {
          partnerMpaaTriggered = true;
          partnerMpaaAutoTriggered = true;
        }
      }

      // P1-8: Enforce Capital Gains Tax on GIA potTransfers ("Bed & ISA") & Accumulation GIA Disposals
      const priAccumTotalRealizedGain = primaryGiaTransferRealizedGainThisYear + priAccumOtherRealizedGain;
      const partAccumTotalRealizedGain = partnerGiaTransferRealizedGainThisYear + partAccumOtherRealizedGain;
      let priAccumGiaCgt = 0;
      let partAccumGiaCgt = 0;

      if (priAccumTotalRealizedGain > 0) {
        const priDivAbovePaAccum = Math.max(0, priAccumGrossDiv - priUnusedPaAfterSavingsAccum);
        const priCgtIncomeBand = (priAccumBase.postPa + priSavingsAbovePaAccum + priDivAbovePaAccum) / currentBandInflMult;
        const priGainBand = priAccumTotalRealizedGain / currentBandInflMult;
        priAccumGiaCgt =
          calculateCapitalGainsTax(
            priCgtIncomeBand,
            priGainBand,
            false,
            isScottishTax,
            priAccumBase.grossRasToExtendBand / currentBandInflMult
          ).cgtTax * currentBandInflMult;
        if (priAccumGiaCgt > 0) {
          let remCgt = priAccumGiaCgt;
          const fromCash = Math.min(primaryCashSavingsPot, remCgt);
          primaryCashSavingsPot -= fromCash;
          remCgt -= fromCash;
          if (remCgt > 0 && primaryGiaPot > 0) {
            const fromGia = Math.min(primaryGiaPot, remCgt);
            primaryGiaPot -= fromGia;
            remCgt -= fromGia;
          }
          if (remCgt > 0 && primaryPremiumBondsPot > 0) {
            const fromPb = Math.min(primaryPremiumBondsPot, remCgt);
            primaryPremiumBondsPot -= fromPb;
            remCgt -= fromPb;
          }
          if (remCgt > 0 && primaryCashIsaPot > 0) {
            const fromCashIsa = Math.min(primaryCashIsaPot, remCgt);
            primaryCashIsaPot -= fromCashIsa;
            remCgt -= fromCashIsa;
          }
          if (remCgt > 0 && primarySsIsaPot > 0) {
            const fromSsIsa = Math.min(primarySsIsaPot, remCgt);
            primarySsIsaPot -= fromSsIsa;
            remCgt -= fromSsIsa;
          }
          primaryIsaPot = primarySsIsaPot + primaryCashIsaPot + primaryLisaPot;
          primaryCashGiaPot = primaryCashSavingsPot + primaryPremiumBondsPot + primaryGiaPot;
        }
      }
      if (profile.isCouplePlanning && !partnerDead && partAccumTotalRealizedGain > 0) {
        const partDivAbovePaAccum = Math.max(0, partAccumGrossDiv - partUnusedPaAfterSavingsAccum);
        const partCgtIncomeBand = (partAccumBase.postPa + partSavingsAbovePaAccum + partDivAbovePaAccum) / currentBandInflMult;
        const partGainBand = partAccumTotalRealizedGain / currentBandInflMult;
        partAccumGiaCgt =
          calculateCapitalGainsTax(
            partCgtIncomeBand,
            partGainBand,
            false,
            isPartnerScottishTax,
            partAccumBase.grossRasToExtendBand / currentBandInflMult
          ).cgtTax * currentBandInflMult;
        if (partAccumGiaCgt > 0) {
          let remCgt = partAccumGiaCgt;
          const fromCash = Math.min(partnerCashSavingsPot, remCgt);
          partnerCashSavingsPot -= fromCash;
          remCgt -= fromCash;
          if (remCgt > 0 && partnerGiaPot > 0) {
            const fromGia = Math.min(partnerGiaPot, remCgt);
            partnerGiaPot -= fromGia;
            remCgt -= fromGia;
          }
          if (remCgt > 0 && partnerPremiumBondsPot > 0) {
            const fromPb = Math.min(partnerPremiumBondsPot, remCgt);
            partnerPremiumBondsPot -= fromPb;
            remCgt -= fromPb;
          }
          if (remCgt > 0 && partnerCashIsaPot > 0) {
            const fromCashIsa = Math.min(partnerCashIsaPot, remCgt);
            partnerCashIsaPot -= fromCashIsa;
            remCgt -= fromCashIsa;
          }
          if (remCgt > 0 && partnerSsIsaPot > 0) {
            const fromSsIsa = Math.min(partnerSsIsaPot, remCgt);
            partnerSsIsaPot -= fromSsIsa;
            remCgt -= fromSsIsa;
          }
          partnerIsaPot = partnerSsIsaPot + partnerCashIsaPot + partnerLisaPot;
          partnerCashGiaPot = partnerCashSavingsPot + partnerPremiumBondsPot + partnerGiaPot;
        }
      }
      if (priAccumGiaCgt > 0 || partAccumGiaCgt > 0) {
        giaPot = primaryGiaPot + partnerGiaPot;
        cashSavingsPot = primaryCashSavingsPot + partnerCashSavingsPot;
        premiumBondsPot = primaryPremiumBondsPot + partnerPremiumBondsPot;
        cashGiaPot = primaryCashGiaPot + partnerCashGiaPot;
        isaPot = primaryIsaPot + partnerIsaPot;
      }

      const finalTotalPot = Math.max(0, pensionPot + isaPot + cashGiaPot + currentGiltPotBalance);
      const accumPrimaryLsdbaRemaining = Math.round(Math.max(0, primaryMaxLsdba - primaryCumulativeTaxFreeDrawn));
      const accumPartnerLsdbaRemaining = Math.round(Math.max(0, partnerMaxLsdba - partnerCumulativeTaxFreeDrawn));

      projections.push({
        year: calendarYear,
        age,
        isRetired: false,
        pensionPot: Math.round(pensionPot),
        uncrystallisedPot: Math.round(primaryUncrystallisedPot + partnerUncrystallisedPot),
        crystallisedPot: Math.round(primaryCrystallisedPot + partnerCrystallisedPot),
        primaryUncrystallisedPot: Math.round(primaryUncrystallisedPot),
        primaryCrystallisedPot: Math.round(primaryCrystallisedPot),
        primaryTaxFreeInheritedPensionPot: Math.round(primaryTaxFreeInheritedPensionPot),
        partnerUncrystallisedPot: Math.round(partnerUncrystallisedPot),
        partnerCrystallisedPot: Math.round(partnerCrystallisedPot),
        crystallisedThisYear: Math.round(primaryCrystallisedThisYear + partnerCrystallisedThisYear),
        primaryCrystallisedThisYear: Math.round(primaryCrystallisedThisYear),
        partnerCrystallisedThisYear: Math.round(partnerCrystallisedThisYear),
        pclsTaxFreeDrawnThisYear: Math.round(primaryPclsDrawnThisYear + partnerPclsDrawnThisYear),
        pclsReinvestedToPots: Math.round(Math.max(0, (primaryPclsDrawnThisYear - primaryPclsSpentOrDebt) + (partnerPclsDrawnThisYear - partnerPclsSpentOrDebt))),
        primaryPclsReinvestedToPots: Math.round(Math.max(0, primaryPclsDrawnThisYear - primaryPclsSpentOrDebt)),
        partnerPclsReinvestedToPots: Math.round(Math.max(0, partnerPclsDrawnThisYear - partnerPclsSpentOrDebt)),
        netLivingIncome: Math.round(partFirstNetIncome),
        primaryLsaRemaining: Math.round(Math.max(0, primaryMaxLsa - primaryCumulativeTaxFreeDrawn)),
        partnerLsaRemaining: Math.round(Math.max(0, partnerMaxLsa - partnerCumulativeTaxFreeDrawn)),
        totalLsaRemaining: Math.round(Math.max(0, primaryMaxLsa - primaryCumulativeTaxFreeDrawn) + (profile.isCouplePlanning ? Math.max(0, partnerMaxLsa - partnerCumulativeTaxFreeDrawn) : 0)),
        primaryLsdbaRemaining: accumPrimaryLsdbaRemaining,
        partnerLsdbaRemaining: accumPartnerLsdbaRemaining,
        totalLsdbaRemaining: accumPrimaryLsdbaRemaining + (profile.isCouplePlanning ? accumPartnerLsdbaRemaining : 0),
        primaryMpaaAutoTriggered,
        partnerMpaaAutoTriggered,
        giltGrossCouponIncome: Math.round(giltGrossCouponIncomeThisYear),
        giaTransferCgtPaid: Math.round(priAccumGiaCgt + partAccumGiaCgt),
        isaPot: Math.round(isaPot),
        stocksAndSharesIsaPot: Math.round(primarySsIsaPot + partnerSsIsaPot),
        cashIsaPot: Math.round(primaryCashIsaPot + partnerCashIsaPot),
        lisaPot: Math.round(primaryLisaPot + partnerLisaPot),
        cashGiaPot: Math.round(cashGiaPot),
        giaPot: Math.round(giaPot),
        cashSavingsPot: Math.round(cashSavingsPot),
        premiumBondsPot: Math.round(premiumBondsPot),
        giltLadderPot: Math.round(currentGiltPotBalance),
        totalPot: Math.round(finalTotalPot),

        primaryPensionPot: Math.round(primaryPensionPot),
        primaryPensionPotBeforeAnnuity: Math.round(primaryPensionPot),
        primaryPensionPotBeforePcls,
        primaryIsaPot: Math.round(primaryIsaPot),
        primaryStocksAndSharesIsaPot: Math.round(primarySsIsaPot),
        primaryCashIsaPot: Math.round(primaryCashIsaPot),
        primaryLisaPot: Math.round(primaryLisaPot),
        primaryCashGiaPot: Math.round(primaryCashGiaPot),
        primaryGiaPot: Math.round(primaryGiaPot),
        primaryCashSavingsPot: Math.round(primaryCashSavingsPot),
        primaryPremiumBondsPot: Math.round(primaryPremiumBondsPot),
        primaryGiltLadderPot: Math.round(priAccumGiltPotBalance),
        primaryTotalPot: Math.round(primaryPensionPot + primaryIsaPot + primaryCashGiaPot + priAccumGiltPotBalance),

        partnerPensionPot: Math.round(partnerPensionPot),
        partnerPensionPotBeforeAnnuity: Math.round(partnerPensionPot),
        partnerPensionPotBeforePcls,
        partnerIsaPot: Math.round(partnerIsaPot),
        partnerStocksAndSharesIsaPot: Math.round(partnerSsIsaPot),
        partnerCashIsaPot: Math.round(partnerCashIsaPot),
        partnerLisaPot: Math.round(partnerLisaPot),
        partnerCashGiaPot: Math.round(partnerCashGiaPot),
        partnerGiaPot: Math.round(partnerGiaPot),
        partnerCashSavingsPot: Math.round(partnerCashSavingsPot),
        partnerPremiumBondsPot: Math.round(partnerPremiumBondsPot),
        partnerGiltLadderPot: Math.round(partAccumGiltPotBalance),
        partnerTotalPot: Math.round(partnerPensionPot + partnerIsaPot + partnerCashGiaPot + partAccumGiltPotBalance),

        estimatedPotGrowth,
        estimatedInvestmentFees: accumFeesPaid,
        annualContributionTotal: Math.round(primaryPensionContribThisYr + primaryIsaContribThisYr + (primaryCashGiaPotContribThisYr ?? 0) + partnerPContribThisYr + partnerIContribThisYr + partnerCContribThisYr),
        oneOffContributionsReceived: Math.round(oneOffInflowsThisYear),
        lifeEventsIncome: Math.round(lifeEventsIncomeThisYear),
        propertyDownsizeEquityReleased: Math.round(propertyDownsizeEquityReleasedThisYear),
        mortgagePaymentThisYear: Math.round(mortgagePaymentOutflowThisYear),
        remainingMortgageBalance: Math.round(remainingMortgageBalanceThisYear),
        lifeEventsExpense: Math.round(lifeEventsExpenseThisYear),
        decumulationLifeEventsSummary: decumulationEventSummaries.join(', '),
        annualTaxReliefTotal: Math.round(primaryTaxThisYr.totalPensionTaxRelief + primaryEffectiveLisaBonus + (partnerTaxThisYr ? partnerTaxThisYr.totalPensionTaxRelief + partnerEffectiveLisaBonus : 0)),
        statePensionReceived: Math.round(statePensionReceived),
        primaryStatePensionReceived: Math.round(primaryStatePensionReceived),
        partnerStatePensionReceived: Math.round(partnerStatePensionReceived),
        dbPensionIncomeReceived: Math.round(dbPensionIncomeReceived),
        dbTaxFreeLumpSumReceived: Math.round(dbTaxFreeLumpSumReceived),
        taxableFixedIncomeReceived: Math.round(taxableFixedIncomeReceived),
        taxFreeFixedIncomeReceived: Math.round(taxFreeFixedIncomeReceived),
        pensionDrawdown: Math.round(partFirstPensionDraw),
        pensionDrawdownTaxFree: Math.round(partFirstPensionTaxFree),
        pensionDrawdownTaxable: Math.round(partFirstPensionTaxable),
        partnerPensionDrawdown: Math.round(partFirstPensionDraw),
        partnerPensionDrawdownTaxFree: Math.round(partFirstPensionTaxFree),
        partnerPensionDrawdownTaxable: Math.round(partFirstPensionTaxable),
        annuityIncomeReceived: Math.round(annuityIncomeThisYear),
        giltLadderIncomeReceived: Math.round(giltLadderIncomeThisYear),
        giltLadderCapitalAllocated: Math.round(giltLadderCapitalAllocatedThisYear),
        giltLadderPurchasedThisYear: giltLadderCapitalAllocatedThisYear > 0,
        isaDrawdown: Math.round(partFirstIsaDraw),
        partnerIsaDrawdown: Math.round(partFirstIsaDraw),
        cashDrawdown: Math.round(partFirstCashDraw),
        partnerCashDrawdown: Math.round(partFirstCashDraw),
        totalWithdrawalAmount: Math.round(partFirstPensionDraw + partFirstIsaDraw + partFirstCashDraw),
        taxOnWithdrawal: Math.round(partFirstWithdrawalTax),
        totalTaxPaid: Math.round(totalTaxPaid + partFirstWithdrawalTax + priAccumGiaCgt + partAccumGiaCgt + primaryLisaTransferPenaltyThisYear + partnerLisaTransferPenaltyThisYear),
        primaryTaxPaid: Math.round(primaryTaxThisYr.totalIncomeTax + primaryTaxThisYr.totalNationalInsurance + primaryPsa.savingsInterestTax + primaryGiaDivTax + aaChargePrimary + priAccumGiaCgt + primaryLisaTransferPenaltyThisYear),
        partnerTaxPaid: Math.round((partnerTaxThisYr ? partnerTaxThisYr.totalIncomeTax + partnerTaxThisYr.totalNationalInsurance + partnerPsa.savingsInterestTax : 0) + partnerGiaDivTax + aaChargePartner + partFirstWithdrawalTax + partAccumGiaCgt + partnerLisaTransferPenaltyThisYear),
        primaryNetIncome: 0,
        partnerNetIncome: Math.round(partFirstNetIncome),
        partnerNetRetirementIncome: Math.round(partFirstNetIncome),
        savingsInterestTax: Math.round(accumSavingsTax),
        primarySavingsInterestTax: Math.round(primaryPsa.savingsInterestTax),
        partnerSavingsInterestTax: Math.round(partnerPsa.savingsInterestTax),
        personalSavingsAllowanceUsed: Math.round(totalPsaUsed),
        netRetirementIncome: Math.round(partFirstNetIncome),
        purchasingPowerAdjustedIncome: isPartnerRetiredBeforePrimary ? Math.round(partFirstNetIncome / inflationFactor) : 0,
        targetRetirementIncome: isPartnerRetiredBeforePrimary ? Math.round(partFirstTargetNominal) : 0,
        incomeShortfall: Math.round(partFirstShortfall),
        incomeRequirementMet: partFirstShortfall <= 1,
        potDepleted: false,
        canAccessPension,
      });
    } else {
      // DECUMULATION PHASE
      const priGiaOpeningForDiv = primaryGiaPot;
      const partGiaOpeningForDiv = partnerGiaPot;

      // Pot-specific growth rates (if overrides enabled)
      const overrides = profile.potReturnOverrides;
      const useOverrides = Boolean(overrides?.enabled);

      const returnAccumulationGross = (profile.assetAllocationSplit && profile.assetAllocationSplit.enabled)
        ? calculateWeightedAssetReturn(profile.assetAllocationSplit.accumulation, profile.assetAllocationSplit.assetClassReturns) / 100
        : (profile.expectedInvestmentReturn ?? 6.5) / 100;

      const returnDecumulationGross = (profile.assetAllocationSplit && profile.assetAllocationSplit.enabled)
        ? calculateWeightedAssetReturn(profile.assetAllocationSplit.decumulation, profile.assetAllocationSplit.assetClassReturns) / 100
        : (profile.postRetirementReturn ?? 4.5) / 100;
      const returnBaseGross = isRetired ? returnDecumulationGross : returnAccumulationGross;

      const primaryPensionFeeDecum = getPotFeePercent(profile.investmentFees, 'primary', 'pension', cleanPots) / 100;
      const partnerPensionFeeDecum = getPotFeePercent(profile.investmentFees, 'partner', 'pension', profile.partnerPots) / 100;
      const primaryIsaFeeDecum = getPotFeePercent(profile.investmentFees, 'primary', 'stocksAndSharesIsa') / 100;
      const partnerIsaFeeDecum = getPotFeePercent(profile.investmentFees, 'partner', 'stocksAndSharesIsa') / 100;
      const primaryGiaFeeDecum = getPotFeePercent(profile.investmentFees, 'primary', 'gia') / 100;
      const partnerGiaFeeDecum = getPotFeePercent(profile.investmentFees, 'partner', 'gia') / 100;

      const currentPhase = isRetired ? 'decumulation' : 'accumulation';

      const primaryPensionGrossDecum = useOverrides
        ? toNum(overrides!.workplacePensionReturn, 7.0) / 100
        : getPotGrossReturn(profile.assetAllocationSplit, 'primary', 'pension', currentPhase, returnBaseGross * 100) / 100;
      const partnerPensionGrossDecum = useOverrides
        ? toNum(overrides!.workplacePensionReturn, 7.0) / 100
        : getPotGrossReturn(profile.assetAllocationSplit, 'partner', 'pension', currentPhase, returnBaseGross * 100) / 100;

      const primaryIsaGrossDecum = useOverrides
        ? toNum(overrides!.stocksAndSharesIsaReturn, 7.5) / 100
        : getPotGrossReturn(profile.assetAllocationSplit, 'primary', 'stocksAndSharesIsa', currentPhase, returnBaseGross * 100) / 100;
      const partnerIsaGrossDecum = useOverrides
        ? toNum(overrides!.stocksAndSharesIsaReturn, 7.5) / 100
        : getPotGrossReturn(profile.assetAllocationSplit, 'partner', 'stocksAndSharesIsa', currentPhase, returnBaseGross * 100) / 100;

      const primaryGiaGrossDecum = useOverrides
        ? toNum(overrides!.giaReturn, 6.5) / 100
        : getPotGrossReturn(profile.assetAllocationSplit, 'primary', 'gia', currentPhase, (isRetired ? returnDecumulationGross * 95 : returnAccumulationGross * 90)) / 100;
      const partnerGiaGrossDecum = useOverrides
        ? toNum(overrides!.giaReturn, 6.5) / 100
        : getPotGrossReturn(profile.assetAllocationSplit, 'partner', 'gia', currentPhase, (isRetired ? returnDecumulationGross * 95 : returnAccumulationGross * 90)) / 100;

      const primaryPensionRateDecum = Math.max(-0.05, primaryPensionGrossDecum - primaryPensionFeeDecum);
      const partnerPensionRateDecum = Math.max(-0.05, partnerPensionGrossDecum - partnerPensionFeeDecum);
      const primaryIsaRateDecum = Math.max(-0.05, primaryIsaGrossDecum - primaryIsaFeeDecum);
      const partnerIsaRateDecum = Math.max(-0.05, partnerIsaGrossDecum - partnerIsaFeeDecum);
      const primaryGiaRateDecum = Math.max(-0.05, primaryGiaGrossDecum - primaryGiaFeeDecum);
      const partnerGiaRateDecum = Math.max(-0.05, partnerGiaGrossDecum - partnerGiaFeeDecum);

      const effectiveCashIsaRate = useOverrides
        ? toNum(overrides!.cashIsaReturn, 4.2) / 100
        : (isRetired ? returnDecumulation * 0.85 : returnAccumulation * 0.85);

      const effectiveCashSavingsRate = useOverrides
        ? toNum(overrides!.cashSavingsReturn, 3.5) / 100
        : (isRetired ? returnDecumulation * 0.85 : returnAccumulation * 0.80);

      // Apply annual investment growth for remaining active pots (Primary & Partner).
      // Any in-year regular contributions (e.g. split-year transition H1 or working partner) receive half-year growth.
      const getDecumGrowth = (pot: number, contrib: number, rate: number) => {
        if (pot <= 0) return 0;
        const effectiveContrib = Math.min(pot, Math.max(0, contrib));
        return (pot - effectiveContrib) * rate + effectiveContrib * (rate * 0.5);
      };

      const priUncrystGrowthDecum = getDecumGrowth(primaryUncrystallisedPot, primaryPensionContribThisYr, primaryPensionRateDecum);
      const priCrystGrowthDecum = primaryCrystallisedPot * primaryPensionRateDecum;
      const priTaxFreeInhGrowthDecum = primaryTaxFreeInheritedPensionPot * primaryPensionRateDecum;
      const primaryPensionGrowth = priUncrystGrowthDecum + priCrystGrowthDecum + priTaxFreeInhGrowthDecum;

      const partUncrystGrowthDecum = profile.isCouplePlanning
        ? getDecumGrowth(partnerUncrystallisedPot, partnerPContribThisYr, partnerPensionRateDecum)
        : 0;
      const partCrystGrowthDecum = profile.isCouplePlanning
        ? partnerCrystallisedPot * partnerPensionRateDecum
        : partnerPensionPot * partnerPensionRateDecum;
      const partnerPensionGrowth = partUncrystGrowthDecum + partCrystGrowthDecum;

      const priSsIsaGrowthDecum = getDecumGrowth(primarySsIsaPot, primarySsIsaContribThisYr, primaryIsaRateDecum);
      const priCashIsaGrowthDecum = getDecumGrowth(primaryCashIsaPot, primaryCashIsaContribThisYr, effectiveCashIsaRate);
      const priLisaGrowthDecum = getDecumGrowth(primaryLisaPot, primaryLisaContribThisYr, primaryIsaRateDecum);
      const primaryIsaGrowth = priSsIsaGrowthDecum + priCashIsaGrowthDecum + priLisaGrowthDecum;

      const partSsIsaGrowthDecum = getDecumGrowth(partnerSsIsaPot, partnerSsIContribThisYr, partnerIsaRateDecum);
      const partCashIsaGrowthDecum = getDecumGrowth(partnerCashIsaPot, partnerCashIContribThisYr, effectiveCashIsaRate);
      const partLisaGrowthDecum = getDecumGrowth(partnerLisaPot, partnerLisaContribThisYr, partnerIsaRateDecum);
      const partnerIsaGrowth = partSsIsaGrowthDecum + partCashIsaGrowthDecum + partLisaGrowthDecum;

      const primaryGiaGrowth = getDecumGrowth(primaryGiaPot, primaryGiaContribThisYr, primaryGiaRateDecum);
      const partnerGiaGrowth = getDecumGrowth(partnerGiaPot, partnerGiaContribThisYr, partnerGiaRateDecum);
      const primaryCashGrowth = getDecumGrowth(primaryCashSavingsPot, primaryCashSavingsContribThisYr, effectiveCashSavingsRate);
      const partnerCashGrowth = getDecumGrowth(partnerCashSavingsPot, partnerCashSavingsContribThisYr, effectiveCashSavingsRate);

      const decumFeesPaid = Math.round(
        (primaryPensionPot * primaryPensionFeeDecum) +
        (partnerPensionPot * partnerPensionFeeDecum) +
        (primarySsIsaPot * primaryIsaFeeDecum) +
        (partnerSsIsaPot * partnerIsaFeeDecum) +
        (primaryGiaPot * primaryGiaFeeDecum) +
        (partnerGiaPot * partnerGiaFeeDecum)
      );

      let estimatedPotGrowth = Math.round(
        primaryPensionGrowth + partnerPensionGrowth +
        primaryIsaGrowth + partnerIsaGrowth +
        primaryGiaGrowth + partnerGiaGrowth +
        primaryCashGrowth + partnerCashGrowth
      );

      primaryUncrystallisedPot = Math.max(0, primaryUncrystallisedPot + priUncrystGrowthDecum);
      primaryCrystallisedPot = Math.max(0, primaryCrystallisedPot + priCrystGrowthDecum);
      primaryTaxFreeInheritedPensionPot = Math.max(0, primaryTaxFreeInheritedPensionPot + priTaxFreeInhGrowthDecum);
      primaryPensionPot = primaryUncrystallisedPot + primaryCrystallisedPot + primaryTaxFreeInheritedPensionPot;

      if (profile.isCouplePlanning) {
        partnerUncrystallisedPot = Math.max(0, partnerUncrystallisedPot + partUncrystGrowthDecum);
        partnerCrystallisedPot = Math.max(0, partnerCrystallisedPot + partCrystGrowthDecum);
        partnerPensionPot = partnerUncrystallisedPot + partnerCrystallisedPot;
      } else {
        partnerPensionPot *= (1 + partnerPensionRateDecum);
      }

      primarySsIsaPot = Math.max(0, primarySsIsaPot + priSsIsaGrowthDecum);
      primaryCashIsaPot = Math.max(0, primaryCashIsaPot + priCashIsaGrowthDecum);
      primaryLisaPot = Math.max(0, primaryLisaPot + priLisaGrowthDecum);
      primaryIsaPot = primarySsIsaPot + primaryCashIsaPot + primaryLisaPot;

      partnerSsIsaPot = Math.max(0, partnerSsIsaPot + partSsIsaGrowthDecum);
      partnerCashIsaPot = Math.max(0, partnerCashIsaPot + partCashIsaGrowthDecum);
      partnerLisaPot = Math.max(0, partnerLisaPot + partLisaGrowthDecum);
      partnerIsaPot = partnerSsIsaPot + partnerCashIsaPot + partnerLisaPot;

      primaryGiaPot = Math.max(0, primaryGiaPot + primaryGiaGrowth);
      if (primaryGiaContribThisYr > 0) primaryGiaCostBasis += primaryGiaContribThisYr;
      partnerGiaPot = Math.max(0, partnerGiaPot + partnerGiaGrowth);
      if (partnerGiaContribThisYr > 0) partnerGiaCostBasis += partnerGiaContribThisYr;
      primaryCashSavingsPot = Math.max(0, primaryCashSavingsPot + primaryCashGrowth);
      partnerCashSavingsPot = Math.max(0, partnerCashSavingsPot + partnerCashGrowth);
      const grownPriPbDecum = primaryPremiumBondsPot * (1 + effectiveCashSavingsRate);
      if (grownPriPbDecum > 50000) {
        primaryCashSavingsPot += grownPriPbDecum - 50000;
        primaryPremiumBondsPot = 50000;
      } else {
        primaryPremiumBondsPot = grownPriPbDecum;
      }
      const grownPartPbDecum = partnerPremiumBondsPot * (1 + effectiveCashSavingsRate);
      if (grownPartPbDecum > 50000) {
        partnerCashSavingsPot += grownPartPbDecum - 50000;
        partnerPremiumBondsPot = 50000;
      } else {
        partnerPremiumBondsPot = grownPartPbDecum;
      }

      primaryCashGiaPot = primaryGiaPot + primaryCashSavingsPot + primaryPremiumBondsPot;
      partnerCashGiaPot = partnerGiaPot + partnerCashSavingsPot + partnerPremiumBondsPot;

      pensionPot = primaryPensionPot + partnerPensionPot;
      isaPot = primaryIsaPot + partnerIsaPot;
      giaPot = primaryGiaPot + partnerGiaPot;
      cashSavingsPot = primaryCashSavingsPot + partnerCashSavingsPot;
      premiumBondsPot = primaryPremiumBondsPot + partnerPremiumBondsPot;
      cashGiaPot = giaPot + cashSavingsPot + premiumBondsPot;

      processLifeEventsThisYear();

      // Desired gross retirement income adjusted for inflationion
      const maxDrawdownIncomeTarget = getTargetIncomeForAge(profile, age);
      const actualSpendingBase = getActualSpendingTargetForAge(profile, age);

      const isReinvestExcess = Boolean(
        profile.reinvestExcessDrawdown ||
        profile.maximizedSpendConfig?.reinvestExcessDrawdown
      );

      let incomeIncreaseFactor = inflationFactor;
      if (profile.incomeIncreaseMode === 'custom') {
        const customRate = (profile.customIncomeIncreasePercent ?? 0) / 100;
        incomeIncreaseFactor = Math.pow(1 + customRate, yearOffset);
      }

      const activeStrategy = getDrawdownStrategyForAge(profile, age, false);
      const isBracketStrategy = !profile.capBracketFillToSpending && ['tax_free_bracket', 'basic_rate_bracket', 'higher_rate_bracket'].includes(activeStrategy);
      const effectiveReinvestExcess = isReinvestExcess || isBracketStrategy;

      const decumMortgageService =
        profile.mortgage?.enabled && (profile.mortgage.deductFromRetirementIncome ?? true) && mortgageStep
          ? mortgageStep.annualPaymentOutflow
          : 0;

      let requiredNetIncomeTarget = actualSpendingBase * incomeIncreaseFactor + decumMortgageService;
      let drawdownNetTarget = effectiveReinvestExcess
        ? (maxDrawdownIncomeTarget * incomeIncreaseFactor + decumMortgageService)
        : requiredNetIncomeTarget;

      // Asynchronous couple: Partner still working while Primary is retired
      const partnerStillWorking = Boolean(
        profile.isCouplePlanning &&
        !partnerDead &&
        partnerAge < partnerRetireAge &&
        (profile.partnerGrossAnnualSalary || 0) > 0 &&
        partnerTaxThisYr
      );
      const partnerWorkingSalaryTaxable = partnerStillWorking
        ? Math.max(
            0,
            (partnerTaxThisYr!.effectiveGrossIncomeAfterSacrifice || 0) -
              (partnerStatePensionReceived + partnerDbPensionReceived + partnerTaxableFixedIncomeReceived)
          )
        : 0;
      const partnerWorkingNetTakeHome = partnerStillWorking ? Math.max(0, partnerTaxThisYr!.netTakeHomePay || 0) : 0;
      const partnerWorkingNi = partnerStillWorking ? (partnerTaxThisYr!.totalNationalInsurance || 0) : 0;
      const partnerWorkingSalaryBaseTax = partnerStillWorking
        ? computeIncomeTax(partnerWorkingSalaryTaxable, inflationFactor, isPartnerScottishTax)
        : 0;

      // Individual Guaranteed Income Streams
      const primaryTaxableGuaranteed = primaryStatePensionReceived + primaryAnnuityIncomeThisYear + primaryDbPensionReceived + primaryTaxableFixedIncomeReceived;
      const primaryGuaranteedTotal = primaryTaxableGuaranteed + primaryTaxFreeFixedIncomeReceived;

      const partnerNonSalaryTaxableGuaranteed = profile.isCouplePlanning && !partnerDead
        ? partnerStatePensionReceived + partnerAnnuityIncomeThisYear + partnerDbPensionReceived + partnerTaxableFixedIncomeReceived
        : 0;
      const partnerTaxableGuaranteed = partnerNonSalaryTaxableGuaranteed + partnerWorkingSalaryTaxable;
      const partnerNonSalaryGuaranteedGross =
        partnerNonSalaryTaxableGuaranteed + (profile.isCouplePlanning && !partnerDead ? partnerTaxFreeFixedIncomeReceived : 0);
      const partnerGuaranteedTotal = partnerTaxableGuaranteed + (profile.isCouplePlanning && !partnerDead ? partnerTaxFreeFixedIncomeReceived : 0);

      const taxableGuaranteedIncome = primaryTaxableGuaranteed + partnerTaxableGuaranteed;
      const guaranteedIncomeTotal = primaryGuaranteedTotal + partnerGuaranteedTotal;

      // Split-year H1 taxable employment pay (already consumes Personal Allowance / Basic Rate bands in H1)
      const transGrossPay = primaryTransitionWorkFrac > 0 ? (taxEvalProfile.grossAnnualSalary || 0) * primaryTransitionWorkFrac : 0;
      const transSalarySac = primaryTransitionWorkFrac > 0
        ? Math.max(0, (taxEvalProfile.grossAnnualSalary || 0) - (primaryTaxThisYr.effectiveGrossIncomeAfterSacrifice ?? (taxEvalProfile.grossAnnualSalary || 0))) * primaryTransitionWorkFrac
        : 0;
      const h1TaxablePay = primaryTransitionWorkFrac > 0 ? Math.max(0, transGrossPay - transSalarySac) : 0;

      // Compute guaranteed income tax liability using strict individual assessment
      const primaryGuaranteedTax = h1TaxablePay > 0
        ? Math.max(0, computeIncomeTax(h1TaxablePay + primaryTaxableGuaranteed, inflationFactor, isScottishTax) - computeIncomeTax(h1TaxablePay, inflationFactor, isScottishTax))
        : computeIncomeTax(primaryTaxableGuaranteed, inflationFactor, isScottishTax);
      const partnerGuaranteedTax = profile.isCouplePlanning && !partnerDead
        ? computeIncomeTax(partnerTaxableGuaranteed, inflationFactor, isPartnerScottishTax)
        : 0;
      const partnerNonSalaryGuaranteedTax = partnerStillWorking
        ? Math.max(0, partnerGuaranteedTax - partnerWorkingSalaryBaseTax)
        : partnerGuaranteedTax;

      // True Net Guaranteed Income secured (including working Partner's net take-home salary)
      const primaryNetGuaranteedSecured = Math.max(0, primaryGuaranteedTotal - primaryGuaranteedTax);
      const partnerNetGuaranteedSecured =
        partnerWorkingNetTakeHome + Math.max(0, partnerNonSalaryGuaranteedGross - partnerNonSalaryGuaranteedTax);
      const netGuaranteedIncomeSecured = primaryNetGuaranteedSecured + partnerNetGuaranteedSecured;

      // Phased Crystallisation / PCLS & DB 'spend_clear_debt' Tax-Free Income secured this year
      const phasedTaxFreeIncomeThisYear =
        primaryPclsSpentOrDebt + partnerPclsSpentOrDebt + primaryDbLumpSumSpentOrDebt + partnerDbLumpSumSpentOrDebt;
      // Estimate incremental unified savings tax on taxable gilt coupons before drawdown so drawdown avoids artificial shortfall
      const getBandPAForGiltEst = (income: number) =>
        Math.max(0, PERSONAL_ALLOWANCE - (income > PA_TAPER_THRESHOLD ? Math.floor((income - PA_TAPER_THRESHOLD) / 2) : 0));
      let estPriGiltCouponTax = 0;
      if (primaryGiltGrossCouponThisYear > 0) {
        const priIncBand = (h1TaxablePay + primaryTaxableGuaranteed) / currentBandInflMult;
        const priPaBand = getBandPAForGiltEst(priIncBand);
        const priPostPaBand = Math.max(0, priIncBand - priPaBand);
        const priUnusedPaBand = Math.max(0, priPaBand - priIncBand);
        const priCashBand = Math.max(0, primaryCashGrowth) / currentBandInflMult;
        const priGiltBand = primaryGiltGrossCouponThisYear / currentBandInflMult;
        const psaWith = calculatePSAAndSavingsTax(priPostPaBand, priCashBand + priGiltBand, isScottishTax, priPostPaBand, priUnusedPaBand);
        const psaWithout = calculatePSAAndSavingsTax(priPostPaBand, priCashBand, isScottishTax, priPostPaBand, priUnusedPaBand);
        estPriGiltCouponTax = Math.max(0, (psaWith.savingsInterestTax - psaWithout.savingsInterestTax) * currentBandInflMult);
      }
      let estPartGiltCouponTax = 0;
      if (profile.isCouplePlanning && !partnerDead && partnerGiltGrossCouponThisYear > 0) {
        const partIncBand = partnerTaxableGuaranteed / currentBandInflMult;
        const partPaBand = getBandPAForGiltEst(partIncBand);
        const partPostPaBand = Math.max(0, partIncBand - partPaBand);
        const partUnusedPaBand = Math.max(0, partPaBand - partIncBand);
        const partCashBand = Math.max(0, partnerCashGrowth) / currentBandInflMult;
        const partGiltBand = partnerGiltGrossCouponThisYear / currentBandInflMult;
        const psaWith = calculatePSAAndSavingsTax(partPostPaBand, partCashBand + partGiltBand, isPartnerScottishTax, partPostPaBand, partUnusedPaBand);
        const psaWithout = calculatePSAAndSavingsTax(partPostPaBand, partCashBand, isPartnerScottishTax, partPostPaBand, partUnusedPaBand);
        estPartGiltCouponTax = Math.max(0, (psaWith.savingsInterestTax - psaWithout.savingsInterestTax) * currentBandInflMult);
      }
      const estNetGiltLadderIncome = Math.max(0, giltLadderIncomeThisYear - estPriGiltCouponTax - estPartGiltCouponTax);
      const netInitialIncomeSecured = netGuaranteedIncomeSecured + phasedTaxFreeIncomeThisYear + estNetGiltLadderIncome;

      // Unmatured gilt ladder value for dynamic spending wealth check
      const preDrawPriGiltBal = isGiltLadderEnabled && giltLadderSummary && giltLadderPurchased && primaryGiltFundedFraction > 0
        ? giltLadderSummary.rungs.filter((r) => r.age > age).reduce((sum, r) => sum + r.purchaseCost, 0) * primaryGiltFundedFraction
        : 0;
      const preDrawPartGiltBal = isPartnerGiltLadderEnabled && !partnerDead && partnerGiltLadderSummary && partnerGiltLadderPurchased && partnerGiltFundedFraction > 0
        ? partnerGiltLadderSummary.rungs.filter((r) => r.age > partnerAge).reduce((sum, r) => sum + r.purchaseCost, 0) * partnerGiltFundedFraction
        : 0;

      // Capture pre-GK headline CPI-indexed target for full spending-target reconciliation
      const originalTargetRetirementIncomeNominal = Math.round(requiredNetIncomeTarget);

      // Dynamic Spending Rules (Guyton-Klinger Guardrails) in decumulation
      if (profile.dynamicSpendingRules?.enabled) {
        const rules = profile.dynamicSpendingRules;
        const rawWealthForGk = Math.max(0, pensionPot + isaPot + cashGiaPot + preDrawPriGiltBal + preDrawPartGiltBal);
        // Current-age life-event outflows were already deducted by processLifeEventsThisYear() above, so includeCurrentAge is false here.
        const reservedCapForGk = getReservedFutureCapitalForGk(profile, age, inflationFactor, false);
        const totalWealthForGk = Math.max(0, rawWealthForGk - reservedCapForGk);
        const plannedBaseNominal = requiredNetIncomeTarget;
        const essentialFloorNominal = Math.min(
          getEssentialFloorNominalForAge(profile, age, incomeIncreaseFactor) + decumMortgageService,
          plannedBaseNominal
        );
        // Use permanent netGuaranteedIncomeSecured (excluding finite gilt ladder maturities & one-off PCLS)
        // so GK does not double-count the gilt ladder as both portfolio wealth AND external guaranteed income.
        const baseRealNeedForPhase = Math.max(0, plannedBaseNominal - netGuaranteedIncomeSecured) / Math.max(0.01, incomeIncreaseFactor);
        const phaseBaseTargetNow = getActualSpendingTargetForAge(profile, age);

        if (
          rules.phaseAwareGuardrails &&
          gkInitialWithdrawalRate !== null &&
          gkInitialWithdrawalRate > 0 &&
          gkPrevRealNetNeed !== null &&
          gkPrevRealNetNeed > 0
        ) {
          const needChangeRatio = Math.abs(baseRealNeedForPhase - gkPrevRealNetNeed) / Math.max(1000, gkPrevRealNetNeed);
          if (needChangeRatio > 0.05 || (gkPrevPhaseBaseTarget !== null && phaseBaseTargetNow !== gkPrevPhaseBaseTarget)) {
            const structuralRatio = Math.max(0.15, Math.min(2.0, baseRealNeedForPhase / gkPrevRealNetNeed));
            gkInitialWithdrawalRate = Math.max(0.005, Math.min(0.065, gkInitialWithdrawalRate * structuralRatio));
          }
        }
        gkPrevPhaseBaseTarget = phaseBaseTargetNow;
        gkPrevRealNetNeed = baseRealNeedForPhase;

        if (gkInitialWithdrawalRate === null) {
          const initialNetPortfolioDraw = Math.max(0, plannedBaseNominal - netGuaranteedIncomeSecured);
          const anchorWealthForGk = totalWealthForGk > 0 ? totalWealthForGk : rawWealthForGk;
          if (rules.targetStartingWithdrawalRate && rules.targetStartingWithdrawalRate > 0) {
            gkInitialWithdrawalRate = rules.targetStartingWithdrawalRate / 100;
          } else {
            gkInitialWithdrawalRate = anchorWealthForGk > 0 ? initialNetPortfolioDraw / anchorWealthForGk : 0.04;
          }
          gkSpendingMultiplier = 1.0;
          requiredNetIncomeTarget = Math.max(essentialFloorNominal, plannedBaseNominal);
        } else {
          const stepRate = profile.incomeIncreaseMode === 'custom'
            ? (profile.customIncomeIncreasePercent ?? 0) / 100
            : inflation;
          const preStepSpend = plannedBaseNominal * gkSpendingMultiplier;
          const netPortfolioDraw = Math.max(0, preStepSpend - netGuaranteedIncomeSecured);
          const floorMultiplier = plannedBaseNominal > 0
            ? Math.min(1, essentialFloorNominal / plannedBaseNominal)
            : undefined;
          const gkPriorReturn = rawWealthForGk > 0
            ? estimatedPotGrowth / rawWealthForGk
            : (estimatedPotGrowth < 0 ? -0.01 : 0);

          const gkStep = evaluateGuytonKlingerStep({
            currentMultiplier: gkSpendingMultiplier,
            initialNetWithdrawalRate: gkInitialWithdrawalRate,
            currentNetPortfolioWithdrawal: netPortfolioDraw,
            currentPortfolioWealth: totalWealthForGk,
            priorYearReturn: gkPriorReturn,
            inflationRate: stepRate,
            age,
            horizonEndAge: effectiveMaxAge,
            capitalPreservationThresholdPercent: rules.capitalPreservationThresholdPercent ?? 20,
            capitalPreservationCutPercent: rules.capitalPreservationCutPercent ?? 10,
            prosperityThresholdPercent: rules.prosperityThresholdPercent ?? 20,
            prosperityIncreasePercent: rules.prosperityIncreasePercent ?? 10,
            skipInflationOnNegativeReturn: Boolean(rules.skipInflationOnNegativeReturn),
            suspendCutsInLateRetirement: Boolean(rules.suspendCutsInLateRetirement),
            lateRetirementSuspensionYears: 12,
            minSafeWithdrawalRateFloorPercent: rules.minSafeWithdrawalRateFloorPercent,
            floorMultiplier,
            suppressProsperityRaise: hasMajorCapitalOutflowAtAge(profile, age) || phasedTaxFreeIncomeThisYear > 0 || !canAccessPension,
          });

          gkSpendingMultiplier = gkStep.nextMultiplier;
          requiredNetIncomeTarget = Math.max(essentialFloorNominal, plannedBaseNominal * gkSpendingMultiplier);
        }

        drawdownNetTarget = effectiveReinvestExcess
          ? Math.max(requiredNetIncomeTarget, maxDrawdownIncomeTarget * incomeIncreaseFactor + decumMortgageService)
          : requiredNetIncomeTarget;
      }

      // Split-Year Employment -> Retirement Transition (e.g. Jan–Jun employment + Jul–Dec retirement):
      // Evaluated AFTER Guyton-Klinger so the lifetime GK anchor SWR remains undistorted by temporary H1 salary.
      const transTaxAndNi = primaryTransitionWorkFrac > 0
        ? ((primaryTaxThisYr.totalIncomeTax || 0) + (primaryTaxThisYr.totalNationalInsurance || 0)) * primaryTransitionWorkFrac
        : 0;
      const transTrueAnnualTakeHome = Math.max(
        0,
        (primaryTaxThisYr.effectiveGrossIncomeAfterSacrifice ?? (taxEvalProfile.grossAnnualSalary || 0)) -
          (primaryTaxThisYr.totalIncomeTax || 0) -
          (primaryTaxThisYr.totalNationalInsurance || 0)
      );
      const transNetTakeHome = primaryTransitionWorkFrac > 0 ? transTrueAnnualTakeHome * primaryTransitionWorkFrac : 0;
      const transPensionNetOutgoings = primaryTransitionWorkFrac > 0
        ? computeRegularEmployeePensionNetOutgoings(priTaxProfileForYr, taxEvalPrimaryPots, priTaxEvalAge) * primaryTransitionWorkFrac
        : 0;
      const transPostTaxRegSaved = primaryTransitionWorkFrac > 0
        ? primarySsIsaContribThisYr + primaryCashIsaContribThisYr + primaryRegLisaContrib * primaryTransitionWorkFrac + primaryGiaContribThisYr + primaryCashSavingsContribThisYr + transPensionNetOutgoings
        : 0;
      const transDisposableSalary = Math.max(0, transNetTakeHome - transPostTaxRegSaved);
      const transLivingFundedBySalary = primaryTransitionWorkFrac > 0
        ? Math.min(requiredNetIncomeTarget * primaryTransitionWorkFrac, transDisposableSalary)
        : 0;
      const transCashSurplus = primaryTransitionWorkFrac > 0
        ? Math.max(0, transDisposableSalary - transLivingFundedBySalary)
        : 0;
      if (transCashSurplus > 0) {
        const transCashGrowth = transCashSurplus * (effectiveCashSavingsRate * 0.5);
        primaryCashSavingsPot += transCashSurplus + transCashGrowth;
        primaryCashGiaPot = primaryGiaPot + primaryCashSavingsPot + primaryPremiumBondsPot;
        cashSavingsPot = primaryCashSavingsPot + partnerCashSavingsPot;
        cashGiaPot = giaPot + cashSavingsPot + premiumBondsPot;
        estimatedPotGrowth += Math.round(transCashGrowth);
      }

      const effectiveDrawdownNetTarget = Math.max(0, drawdownNetTarget - transLivingFundedBySalary);

      // Remaining net income needed from investment pots to reach effectiveDrawdownNetTarget
      let remainingIncomeNeeded = Math.max(0, effectiveDrawdownNetTarget - netInitialIncomeSecured);

      let priActualUncrystDrawn = 0;
      let partActualUncrystDrawn = 0;
      let priActualDraw = 0;
      let partActualDraw = 0;
      let primaryIsaDrawdown = 0;
      let partnerIsaDrawdown = 0;
      let primaryCashDrawdown = 0;
      let partnerCashDrawdown = 0;
      let primaryGiaDrawdown = 0;
      let partnerGiaDrawdown = 0;
      let pensionDrawdown = 0;
      let isaDrawdown = 0;
      let cashDrawdown = 0;
      let taxOnWithdrawal = 0;

      const hasPriAcc = age >= pensionAccessAge;
      const hasPartAcc = profile.isCouplePlanning && !partnerDead && partnerAge >= partnerPensionAccessAge;

      const getAccessiblePensionPot = (owner: 'primary' | 'partner'): number => {
        if (owner === 'primary') {
          // Pre-75 Beneficiary FAD (primaryTaxFreeInheritedPensionPot) is immediately accessible at any age
          return hasPriAcc ? primaryPensionPot : (primaryCrystallisedPot + primaryTaxFreeInheritedPensionPot);
        }
        if (!profile.isCouplePlanning || partnerDead) return 0;
        return hasPartAcc ? partnerPensionPot : partnerCrystallisedPot;
      };

      const splitPrimaryPensionDraw = (grossDraw: number) => {
        let rem = Math.max(0, grossDraw);
        // 1. Pre-75 Partner Death Beneficiary FAD: 0% income tax, £0 LSA consumed (ITEPA 2003 s.579CZA)
        const taxFreeInhDrawn = Math.min(primaryTaxFreeInheritedPensionPot, rem);
        rem -= taxFreeInhDrawn;
        let crystDrawn = 0;
        let uncrystDrawn = 0;
        if (profile.preferUfplsFromUncrystallised && hasPriAcc) {
          uncrystDrawn = Math.min(primaryUncrystallisedPot, rem);
          rem -= uncrystDrawn;
          crystDrawn = Math.min(primaryCrystallisedPot, rem);
          rem -= crystDrawn;
        } else {
          crystDrawn = Math.min(primaryCrystallisedPot, rem);
          rem -= crystDrawn;
          if (hasPriAcc) {
            uncrystDrawn = Math.min(primaryUncrystallisedPot, rem);
            rem -= uncrystDrawn;
          }
        }
        const actualDrawn = taxFreeInhDrawn + crystDrawn + uncrystDrawn;
        const lsaTaxFree = Math.min(uncrystDrawn * 0.25, Math.max(0, primaryMaxLsa - primaryCumulativeTaxFreeDrawn));
        const totalTaxFree = taxFreeInhDrawn + lsaTaxFree;
        const taxable = Math.max(0, actualDrawn - totalTaxFree);
        return { actualDrawn, taxFreeInhDrawn, crystDrawn, uncrystDrawn, lsaTaxFree, totalTaxFree, taxable };
      };

      const getAccessibleIsaNet = (owner: 'primary' | 'partner', includePenalisedLisa: boolean = false): number => {
        if (owner === 'primary') {
          const lisaNet = age >= 60 ? primaryLisaPot : (includePenalisedLisa ? primaryLisaPot * 0.75 : 0);
          return primarySsIsaPot + primaryCashIsaPot + lisaNet;
        }
        if (!profile.isCouplePlanning || partnerDead) return 0;
        const lisaNet = partnerAge >= 60 ? partnerLisaPot : (includePenalisedLisa ? partnerLisaPot * 0.75 : 0);
        return partnerSsIsaPot + partnerCashIsaPot + lisaNet;
      };

      let primaryGuaranteedIncome = 0;
      let partnerGuaranteedIncome = 0;
      if (profile.isCouplePlanning && !partnerDead) {
        primaryGuaranteedIncome = primaryTaxableGuaranteed + h1TaxablePay;
        partnerGuaranteedIncome = partnerTaxableGuaranteed;
      } else {
        primaryGuaranteedIncome = primaryTaxableGuaranteed + h1TaxablePay;
      }

      let primaryLisaDrawPenaltyThisYear = 0;
      let partnerLisaDrawPenaltyThisYear = 0;

      const executeDeduct = (
        potType: 'pension' | 'isa' | 'cashGia',
        amount: number,
        owner: 'primary' | 'partner',
        allowDipProtectedBuffer: boolean = false,
        allowPenalisedLisa: boolean = false
      ): number => {
        if (amount <= 0) return 0;
        if (potType === 'pension') {
          if (owner === 'primary') {
            const sp = splitPrimaryPensionDraw(amount);
            primaryTaxFreeInheritedPensionPot = Math.max(0, primaryTaxFreeInheritedPensionPot - sp.taxFreeInhDrawn);
            primaryCrystallisedPot = Math.max(0, primaryCrystallisedPot - sp.crystDrawn);
            primaryUncrystallisedPot = Math.max(0, primaryUncrystallisedPot - sp.uncrystDrawn);
            priActualUncrystDrawn += sp.uncrystDrawn;
            priActualDraw += sp.actualDrawn;
            primaryPensionPot = primaryCrystallisedPot + primaryUncrystallisedPot + primaryTaxFreeInheritedPensionPot;
            pensionDrawdown += sp.actualDrawn;
            pensionPot = primaryPensionPot + partnerPensionPot;
            return sp.actualDrawn;
          } else {
            let remaining = amount;
            if (partnerCrystallisedPot > 0) {
              const d = Math.min(partnerCrystallisedPot, remaining);
              partnerCrystallisedPot -= d;
              remaining -= d;
              partActualDraw += d;
            }
            if (remaining > 0 && hasPartAcc && partnerUncrystallisedPot > 0) {
              const d = Math.min(partnerUncrystallisedPot, remaining);
              partnerUncrystallisedPot -= d;
              remaining -= d;
              partActualUncrystDrawn += d;
              partActualDraw += d;
            }
            partnerPensionPot = partnerCrystallisedPot + partnerUncrystallisedPot;
            const drawn = amount - remaining;
            pensionDrawdown += drawn;
            pensionPot = primaryPensionPot + partnerPensionPot;
            return drawn;
          }
        } else if (potType === 'isa') {
          const ownerAge = owner === 'primary' ? age : partnerAge;
          let actualNetDrawn = 0;
          if (owner === 'primary') {
            if (ownerAge >= 60) {
              const actualDraw = Math.min(primaryIsaPot, amount);
              if (actualDraw > 0) {
                const r = primaryIsaPot > 0 ? (actualDraw / primaryIsaPot) : 1;
                primarySsIsaPot = Math.max(0, primarySsIsaPot * (1 - r));
                primaryCashIsaPot = Math.max(0, primaryCashIsaPot * (1 - r));
                primaryLisaPot = Math.max(0, primaryLisaPot * (1 - r));
                primaryIsaPot = primarySsIsaPot + primaryCashIsaPot + primaryLisaPot;
                actualNetDrawn = actualDraw;
              }
            } else {
              // Before age 60: drain penalty-free S&S and Cash ISAs first, then LISA with 25% withdrawal penalty
              let remNet = amount;
              const penaltyFreeIsa = primarySsIsaPot + primaryCashIsaPot;
              if (penaltyFreeIsa > 0 && remNet > 0) {
                const drawPf = Math.min(penaltyFreeIsa, remNet);
                const r = drawPf / penaltyFreeIsa;
                primarySsIsaPot = Math.max(0, primarySsIsaPot * (1 - r));
                primaryCashIsaPot = Math.max(0, primaryCashIsaPot * (1 - r));
                remNet -= drawPf;
                actualNetDrawn += drawPf;
              }
              if (remNet > 0 && allowPenalisedLisa && primaryLisaPot > 0) {
                const lisaDraw = computeLisaWithdrawalForNetNeed(remNet, primaryLisaPot, ownerAge);
                primaryLisaPot = Math.max(0, primaryLisaPot - lisaDraw.grossDrawn);
                primaryLisaDrawPenaltyThisYear += lisaDraw.penalty;
                actualNetDrawn += lisaDraw.netReceived;
              }
              primaryIsaPot = primarySsIsaPot + primaryCashIsaPot + primaryLisaPot;
            }
            primaryIsaDrawdown += actualNetDrawn;
            isaDrawdown += actualNetDrawn;
          } else {
            if (ownerAge >= 60) {
              const actualDraw = Math.min(partnerIsaPot, amount);
              if (actualDraw > 0) {
                const r = partnerIsaPot > 0 ? (actualDraw / partnerIsaPot) : 1;
                partnerSsIsaPot = Math.max(0, partnerSsIsaPot * (1 - r));
                partnerCashIsaPot = Math.max(0, partnerCashIsaPot * (1 - r));
                partnerLisaPot = Math.max(0, partnerLisaPot * (1 - r));
                partnerIsaPot = partnerSsIsaPot + partnerCashIsaPot + partnerLisaPot;
                actualNetDrawn = actualDraw;
              }
            } else {
              let remNet = amount;
              const penaltyFreeIsa = partnerSsIsaPot + partnerCashIsaPot;
              if (penaltyFreeIsa > 0 && remNet > 0) {
                const drawPf = Math.min(penaltyFreeIsa, remNet);
                const r = drawPf / penaltyFreeIsa;
                partnerSsIsaPot = Math.max(0, partnerSsIsaPot * (1 - r));
                partnerCashIsaPot = Math.max(0, partnerCashIsaPot * (1 - r));
                remNet -= drawPf;
                actualNetDrawn += drawPf;
              }
              if (remNet > 0 && allowPenalisedLisa && partnerLisaPot > 0) {
                const lisaDraw = computeLisaWithdrawalForNetNeed(remNet, partnerLisaPot, ownerAge);
                partnerLisaPot = Math.max(0, partnerLisaPot - lisaDraw.grossDrawn);
                partnerLisaDrawPenaltyThisYear += lisaDraw.penalty;
                actualNetDrawn += lisaDraw.netReceived;
              }
              partnerIsaPot = partnerSsIsaPot + partnerCashIsaPot + partnerLisaPot;
            }
            partnerIsaDrawdown += actualNetDrawn;
            isaDrawdown += actualNetDrawn;
          }
          isaPot = primaryIsaPot + partnerIsaPot;
          return actualNetDrawn;
        } else {
          const { priFloor, partFloor } = allowDipProtectedBuffer ? { priFloor: 0, partFloor: 0 } : getHouseholdCashBufferFloors();
          if (owner === 'primary') {
            let remaining = amount;
            const availCash = Math.max(0, primaryCashSavingsPot - priFloor);
            if (availCash > 0) {
              const d = Math.min(availCash, remaining);
              primaryCashSavingsPot -= d;
              remaining -= d;
            }
            if (remaining > 0 && primaryPremiumBondsPot > 0) {
              const d = Math.min(primaryPremiumBondsPot, remaining);
              primaryPremiumBondsPot -= d;
              remaining -= d;
            }
            if (remaining > 0 && primaryGiaPot > 0) {
              const d = Math.min(primaryGiaPot, remaining);
              primaryGiaPot -= d;
              primaryGiaDrawdown += d;
              remaining -= d;
            }
            const drawn = amount - remaining;
            primaryCashGiaPot = primaryCashSavingsPot + primaryPremiumBondsPot + primaryGiaPot;
            primaryCashDrawdown += drawn;
            cashDrawdown += drawn;
            cashGiaPot = primaryCashGiaPot + partnerCashGiaPot;
            cashSavingsPot = primaryCashSavingsPot + partnerCashSavingsPot;
            premiumBondsPot = primaryPremiumBondsPot + partnerPremiumBondsPot;
            giaPot = primaryGiaPot + partnerGiaPot;
            return drawn;
          } else {
            let remaining = amount;
            const availCash = Math.max(0, partnerCashSavingsPot - partFloor);
            if (availCash > 0) {
              const d = Math.min(availCash, remaining);
              partnerCashSavingsPot -= d;
              remaining -= d;
            }
            if (remaining > 0 && partnerPremiumBondsPot > 0) {
              const d = Math.min(partnerPremiumBondsPot, remaining);
              partnerPremiumBondsPot -= d;
              remaining -= d;
            }
            if (remaining > 0 && partnerGiaPot > 0) {
              const d = Math.min(partnerGiaPot, remaining);
              partnerGiaPot -= d;
              partnerGiaDrawdown += d;
              remaining -= d;
            }
            const drawn = amount - remaining;
            partnerCashGiaPot = partnerCashSavingsPot + partnerPremiumBondsPot + partnerGiaPot;
            partnerCashDrawdown += drawn;
            cashDrawdown += drawn;
            cashGiaPot = primaryCashGiaPot + partnerCashGiaPot;
            cashSavingsPot = primaryCashSavingsPot + partnerCashSavingsPot;
            premiumBondsPot = primaryPremiumBondsPot + partnerPremiumBondsPot;
            giaPot = primaryGiaPot + partnerGiaPot;
            return drawn;
          }
        }
      };

      let primaryTaxableDrawnThisYear = 0;
      let partnerTaxableDrawnThisYear = 0;
      let primaryDrawTaxFreeThisYear = 0;
      let partnerDrawTaxFreeThisYear = 0;

      const approximateNetFromGrossForOwner = (grossDraw: number, owner: 'primary' | 'partner'): number => {
        let taxableDrawdown = 0;
        let effectiveGross = grossDraw;
        if (owner === 'primary') {
          const sp = splitPrimaryPensionDraw(grossDraw);
          taxableDrawdown = sp.taxable;
          effectiveGross = sp.actualDrawn;
        } else {
          const crystDrawn = Math.min(partnerCrystallisedPot, grossDraw);
          const uncrystDrawn = hasPartAcc ? Math.min(partnerUncrystallisedPot, Math.max(0, grossDraw - crystDrawn)) : 0;
          const taxFree = Math.min(uncrystDrawn * 0.25, Math.max(0, partnerMaxLsa - partnerCumulativeTaxFreeDrawn));
          taxableDrawdown = Math.max(0, grossDraw - taxFree);
        }

        const guaranteedTaxable = owner === 'primary' ? primaryGuaranteedIncome : partnerGuaranteedIncome;
        const previousDraws = owner === 'primary' ? primaryTaxableDrawnThisYear : partnerTaxableDrawnThisYear;
        const totalTaxable = guaranteedTaxable + previousDraws + taxableDrawdown;
        const isScot = owner === 'primary' ? isScottishTax : isPartnerScottishTax;

        const totalTax = computeIncomeTax(totalTaxable, inflationFactor, isScot);
        const baseTax = computeIncomeTax(guaranteedTaxable + previousDraws, inflationFactor, isScot);
        const marginalTax = Math.max(0, totalTax - baseTax);

        return effectiveGross - marginalTax;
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

      const executePensionDeduct = (grossDrawNeeded: number, owner: 'primary' | 'partner'): number => {
        const isPrimary = owner === 'primary';
        const pPot = getAccessiblePensionPot(owner);
        const draw = Math.min(pPot, grossDrawNeeded);
        if (draw <= 0) return 0;
        const netDraw = approximateNetFromGrossForOwner(draw, owner);

        if (isPrimary) {
          const sp = splitPrimaryPensionDraw(draw);
          primaryTaxableDrawnThisYear += sp.taxable;
          // Pre-75 Beneficiary FAD (sp.taxFreeInhDrawn) does NOT consume primary's LSA!
          primaryCumulativeTaxFreeDrawn += sp.lsaTaxFree;
          primaryDrawTaxFreeThisYear += sp.totalTaxFree;
        } else {
          const uncrystDrawn = hasPartAcc ? Math.min(partnerUncrystallisedPot, Math.max(0, draw - partnerCrystallisedPot)) : 0;
          const taxFreeThisDraw = Math.min(uncrystDrawn * 0.25, Math.max(0, partnerMaxLsa - partnerCumulativeTaxFreeDrawn));
          partnerTaxableDrawnThisYear += (draw - taxFreeThisDraw);
          partnerCumulativeTaxFreeDrawn += taxFreeThisDraw;
          partnerDrawTaxFreeThisYear += taxFreeThisDraw;
        }

        executeDeduct('pension', draw, owner);
        return netDraw;
      };

      const executeStrategyForOwner = (strategy: string, owner: 'primary' | 'partner', targetNetNeeded: number): number => {
        const isFixedBracketFill = !profile.capBracketFillToSpending && (strategy === 'basic_rate_bracket' || strategy === 'tax_free_bracket' || strategy === 'higher_rate_bracket');
        if (targetNetNeeded <= 0 && !isFixedBracketFill) return 0;

        const isPrimary = owner === 'primary';
        const pPot = getAccessiblePensionPot(owner);
        const iPot = getAccessibleIsaNet(owner);
        const cPot = getSpendableCashGiaPot(owner);
        const ownerEvalAge = isPrimary ? age : partnerAge;
        const ownerHasNmpa = isPrimary ? hasPriAcc : hasPartAcc;
        const canDrawPension = pPot > 0;

        let remaining = targetNetNeeded;
        let netAchieved = 0;

        const executePensionDeductInStrategy = (grossDrawNeeded: number) => {
          const netDraw = executePensionDeduct(grossDrawNeeded, owner);
          remaining = Math.max(0, remaining - netDraw);
          netAchieved += netDraw;
        };

        if (strategy === 'tax_optimizer') {
          // P1-2: Draw 0%-tax Pre-75 Partner Death Beneficiary FAD first (0% income tax, 0 LSA consumed, no MPAA)
          if (isPrimary && primaryTaxFreeInheritedPensionPot > 0 && remaining > 0) {
            const inhDraw = Math.min(primaryTaxFreeInheritedPensionPot, remaining);
            executePensionDeductInStrategy(inhDraw);
          }
          if (remaining > 0) {
          const optRes = solveTaxOptimalAnnualDrawdown({
            age: ownerEvalAge,
            pensionAccessAge: canDrawPension ? Math.min(ownerEvalAge, isPrimary ? pensionAccessAge : partnerPensionAccessAge) : (isPrimary ? pensionAccessAge : partnerPensionAccessAge),
            netIncomeNeeded: remaining,
            primaryTaxableGuaranteed: (isPrimary ? primaryGuaranteedIncome : partnerGuaranteedIncome) + (isPrimary ? primaryTaxableDrawnThisYear : partnerTaxableDrawnThisYear),
            partnerTaxableGuaranteed: 0,
            primaryTaxFreeGuaranteed: isPrimary ? primaryTaxFreeFixedIncomeReceived : partnerTaxFreeFixedIncomeReceived,
            partnerTaxFreeGuaranteed: 0,
            primaryMaxLsa: isPrimary ? primaryMaxLsa : partnerMaxLsa,
            partnerMaxLsa: 0,
            primaryCumulativeTaxFreeDrawn: isPrimary ? primaryCumulativeTaxFreeDrawn : partnerCumulativeTaxFreeDrawn,
            partnerCumulativeTaxFreeDrawn: 0,
            pots: {
              primaryUncrystallisedPot: ownerHasNmpa ? (isPrimary ? primaryUncrystallisedPot : partnerUncrystallisedPot) : 0,
              primaryCrystallisedPot: isPrimary ? primaryCrystallisedPot : partnerCrystallisedPot,
              partnerUncrystallisedPot: 0,
              partnerCrystallisedPot: 0,
              primarySsIsaPot: isPrimary ? primarySsIsaPot : partnerSsIsaPot,
              primaryCashIsaPot: isPrimary ? primaryCashIsaPot : partnerCashIsaPot,
              primaryLisaPot: isPrimary ? primaryLisaPot : partnerLisaPot,
              partnerSsIsaPot: 0,
              partnerCashIsaPot: 0,
              primaryCashGiaPot: cPot,
              partnerCashGiaPot: 0,
            },
            inflationFactor,
            taxBandInflationFactor: currentBandInflMult,
            isScottishTax: isPrimary ? isScottishTax : isPartnerScottishTax,
            isPartnerScottishTax: false,
            indexTaxBands,
            isCouple: false,
            remainingRetirementYears: Math.max(1, effectiveMaxAge - age),
            customTaxBands: profile.customTaxBands,
            preferUfplsFromUncrystallised: isPrimary && Boolean(profile.preferUfplsFromUncrystallised),
          });
          if (optRes.primaryGrossPensionDraw > 0 && canDrawPension) {
            executePensionDeductInStrategy(optRes.primaryGrossPensionDraw);
          }
          if (optRes.cashGiaDrawdown > 0 && remaining > 0) {
            const draw = Math.min(getSpendableCashGiaPot(owner), Math.min(optRes.cashGiaDrawdown, remaining));
            const netDrawn = executeDeduct('cashGia', draw, owner);
            remaining = Math.max(0, remaining - netDrawn);
            netAchieved += netDrawn;
          }
          if (optRes.isaDrawdown > 0 && remaining > 0) {
            const netDrawn = executeDeduct('isa', Math.min(optRes.isaDrawdown, remaining), owner);
            remaining = Math.max(0, remaining - netDrawn);
            netAchieved += netDrawn;
          }
          if (remaining > 0) {
            if (getSpendableCashGiaPot(owner) > 0) {
              const netDrawn = executeDeduct('cashGia', remaining, owner);
              remaining = Math.max(0, remaining - netDrawn);
              netAchieved += netDrawn;
            }
            if (remaining > 0 && getAccessibleIsaNet(owner) > 0) {
              const netDrawn = executeDeduct('isa', remaining, owner);
              remaining = Math.max(0, remaining - netDrawn);
              netAchieved += netDrawn;
            }
            if (remaining > 0 && getAccessiblePensionPot(owner) > 0) {
              const grossNeeded = getGrossPensionNeededForNetForOwner(remaining, getAccessiblePensionPot(owner), owner);
              executePensionDeductInStrategy(grossNeeded);
            }
          }
          }
        } else if (strategy === 'isa_first' || strategy === 'cash_first' || strategy === 'pension_first') {
          const order = strategy === 'cash_first'
              ? ['cashGia', 'isa', 'pension']
              : strategy === 'pension_first'
              ? ['pension', 'isa', 'cashGia']
              : ['isa', 'cashGia', 'pension'];

          for (const potType of order) {
            if (remaining <= 0) break;
            if (potType === 'isa' && getAccessibleIsaNet(owner) > 0) {
              const netDrawn = executeDeduct('isa', remaining, owner);
              remaining = Math.max(0, remaining - netDrawn);
              netAchieved += netDrawn;
            } else if (potType === 'cashGia' && getSpendableCashGiaPot(owner) > 0) {
              const netDrawn = executeDeduct('cashGia', remaining, owner);
              remaining = Math.max(0, remaining - netDrawn);
              netAchieved += netDrawn;
            } else if (potType === 'pension' && getAccessiblePensionPot(owner) > 0) {
              const grossDrawNeeded = getGrossPensionNeededForNetForOwner(remaining, getAccessiblePensionPot(owner), owner);
              executePensionDeductInStrategy(grossDrawNeeded);
            }
          }
        } else if (strategy === 'tax_free_bracket' || strategy === 'basic_rate_bracket' || strategy === 'higher_rate_bracket') {
          const isScot = isPrimary ? profile.taxRegion === 'scotland' : (profile.partnerTaxRegion || profile.taxRegion) === 'scotland';
          const inflMult = currentBandInflMult;

          const cb = profile.customTaxBands;
          const cEnabled = cb?.enabled;
          const paBase = cEnabled ? (cb.personalAllowance ?? PERSONAL_ALLOWANCE) : PERSONAL_ALLOWANCE;
          const singlePersonalAllowance = paBase * inflMult;

          const rukBasicThresh = cEnabled && cb.basicRateThreshold != null ? cb.basicRateThreshold : RUK_BASIC_THRESHOLD;
          const rukAddThresh = cEnabled && cb.higherRateThreshold != null ? cb.higherRateThreshold : RUK_ADDITIONAL_THRESHOLD;
          const scotIntThresh = cEnabled && cb.scotIntermediateThreshold != null ? cb.scotIntermediateThreshold : SCOT_INTERMEDIATE_THRESHOLD;
          const scotHigherThresh = cEnabled && cb.scotHigherThreshold != null ? cb.scotHigherThreshold : SCOT_HIGHER_THRESHOLD;

          let thresholdGross = singlePersonalAllowance;
          if (strategy === 'basic_rate_bracket') {
            thresholdGross = singlePersonalAllowance + ((isScot ? scotIntThresh : rukBasicThresh) * inflMult);
          } else if (strategy === 'higher_rate_bracket') {
            thresholdGross = (isScot ? (singlePersonalAllowance + (scotHigherThresh * inflMult)) : (rukAddThresh * inflMult));
          }

          const incomeAlready = isPrimary ? primaryGuaranteedIncome : partnerGuaranteedIncome;
          const room = Math.max(0, thresholdGross - incomeAlready);

          const remLsa = Math.max(0, (isPrimary ? primaryMaxLsa : partnerMaxLsa) - (isPrimary ? primaryCumulativeTaxFreeDrawn : partnerCumulativeTaxFreeDrawn));
          const crystPot = isPrimary ? primaryCrystallisedPot : partnerCrystallisedPot;
          const uncrystPot = ownerHasNmpa ? (isPrimary ? primaryUncrystallisedPot : partnerUncrystallisedPot) : 0;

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

          const preferUfplsFirst = Boolean(isPrimary && profile.preferUfplsFromUncrystallised && ownerHasNmpa);
          const taxFreeInhAvail = isPrimary ? Math.min(primaryTaxFreeInheritedPensionPot, Math.max(0, remaining)) : 0;
          const maxGrossForBracket = canDrawPension
            ? (taxFreeInhAvail + getGrossForTaxableTarget(room, crystPot, uncrystPot, ownerHasNmpa ? remLsa : 0, preferUfplsFirst))
            : 0;
          let targetGross = Math.min(pPot, maxGrossForBracket);
          if (targetGross > 0) {
            const maxNet = approximateNetFromGrossForOwner(targetGross, owner);
            if (!isFixedBracketFill && maxNet > remaining) targetGross = getGrossPensionNeededForNetForOwner(remaining, pPot, owner);
            executePensionDeductInStrategy(targetGross);
          }
          if (getAccessibleIsaNet(owner) > 0 && remaining > 0) {
            const netDrawn = executeDeduct('isa', remaining, owner);
            remaining = Math.max(0, remaining - netDrawn);
            netAchieved += netDrawn;
          }
          if (getSpendableCashGiaPot(owner) > 0 && remaining > 0) {
            const netDrawn = executeDeduct('cashGia', remaining, owner);
            remaining = Math.max(0, remaining - netDrawn);
            netAchieved += netDrawn;
          }
        } else if (strategy === 'pro_rata') {
          const totalAccessible = cPot + iPot + pPot;
          if (totalAccessible > 0 && remaining > 0) {
            if (pPot > 0) {
              const portion = pPot / totalAccessible;
              const netToDraw = remaining * portion;
              const grossDrawNeeded = getGrossPensionNeededForNetForOwner(netToDraw, pPot, owner);
              executePensionDeductInStrategy(grossDrawNeeded);
            }
            const curIsaNet = getAccessibleIsaNet(owner);
            const curCash = getSpendableCashGiaPot(owner);
            const nonPensionAccessible = curIsaNet + curCash;
            if (nonPensionAccessible > 0 && remaining > 0) {
              if (curIsaNet > 0) {
                const portion = curIsaNet / nonPensionAccessible;
                const netDrawn = executeDeduct('isa', remaining * portion, owner);
                remaining = Math.max(0, remaining - netDrawn);
                netAchieved += netDrawn;
              }
              if (curCash > 0 && remaining > 0) {
                const netDrawn = executeDeduct('cashGia', remaining, owner);
                remaining = Math.max(0, remaining - netDrawn);
                netAchieved += netDrawn;
              }
            }
          }
        }
        return netAchieved;
      };

      const primaryStrategy = getDrawdownStrategyForAge(profile, age, false);
      const partnerStrategy = profile.isCouplePlanning ? getDrawdownStrategyForAge(profile, partnerAge, true) : primaryStrategy;

      const priAvailTotal = getAccessibleIsaNet('primary') + getSpendableCashGiaPot('primary') + getAccessiblePensionPot('primary');
      const partAvailTotal = profile.isCouplePlanning && !partnerDead
        ? getAccessibleIsaNet('partner') + getSpendableCashGiaPot('partner') + getAccessiblePensionPot('partner')
        : 0;

      const totalAvail = priAvailTotal + partAvailTotal;
      let priRatio = 1;
      let partRatio = 0;
      if (totalAvail > 0) {
        priRatio = priAvailTotal / totalAvail;
        partRatio = partAvailTotal / totalAvail;
      }

      let priAchieved = 0;
      let partAchieved = 0;

      if (
        profile.isCouplePlanning &&
        !partnerDead &&
        primaryStrategy === 'tax_optimizer' &&
        partnerStrategy === 'tax_optimizer' &&
        remainingIncomeNeeded > 0
      ) {
        // Joint household tax optimizer equalizes both partners' 0% Personal Allowances & Basic Rate bands
        const priCanDrawOpt = getAccessiblePensionPot('primary') > 0;
        const partCanDrawOpt = getAccessiblePensionPot('partner') > 0;
        const jointOpt = solveTaxOptimalAnnualDrawdown({
          age,
          partnerAge,
          pensionAccessAge: priCanDrawOpt ? Math.min(age, pensionAccessAge) : pensionAccessAge,
          partnerPensionAccessAge: partCanDrawOpt ? Math.min(partnerAge, partnerPensionAccessAge) : partnerPensionAccessAge,
          netIncomeNeeded: remainingIncomeNeeded,
          primaryTaxableGuaranteed: primaryGuaranteedIncome,
          partnerTaxableGuaranteed: partnerGuaranteedIncome,
          primaryTaxFreeGuaranteed: primaryTaxFreeFixedIncomeReceived,
          partnerTaxFreeGuaranteed: partnerTaxFreeFixedIncomeReceived,
          primaryMaxLsa,
          partnerMaxLsa,
          primaryCumulativeTaxFreeDrawn,
          partnerCumulativeTaxFreeDrawn,
          pots: {
            primaryUncrystallisedPot: hasPriAcc ? primaryUncrystallisedPot : 0,
            primaryCrystallisedPot,
            partnerUncrystallisedPot: hasPartAcc ? partnerUncrystallisedPot : 0,
            partnerCrystallisedPot,
            primarySsIsaPot,
            primaryCashIsaPot,
            primaryLisaPot,
            partnerSsIsaPot,
            partnerCashIsaPot,
            partnerLisaPot,
            primaryCashGiaPot: getSpendableCashGiaPot('primary'),
            partnerCashGiaPot: getSpendableCashGiaPot('partner'),
          },
          inflationFactor,
          taxBandInflationFactor: currentBandInflMult,
          isScottishTax,
          isPartnerScottishTax,
          indexTaxBands,
          isCouple: true,
          remainingRetirementYears: Math.max(1, effectiveMaxAge - age),
          customTaxBands: profile.customTaxBands,
          preferUfplsFromUncrystallised: Boolean(profile.preferUfplsFromUncrystallised),
        });

        if (jointOpt.primaryGrossPensionDraw > 0 && priCanDrawOpt) {
          priAchieved += executePensionDeduct(jointOpt.primaryGrossPensionDraw, 'primary');
        }
        if (jointOpt.partnerGrossPensionDraw > 0 && partCanDrawOpt) {
          partAchieved += executePensionDeduct(jointOpt.partnerGrossPensionDraw, 'partner');
        }
        let remCashGia = jointOpt.cashGiaDrawdown;
        if (remCashGia > 0 && getSpendableCashGiaPot('primary') > 0) {
          const d = executeDeduct('cashGia', remCashGia, 'primary');
          remCashGia -= d;
          priAchieved += d;
        }
        if (remCashGia > 0 && getSpendableCashGiaPot('partner') > 0) {
          const d = executeDeduct('cashGia', remCashGia, 'partner');
          remCashGia -= d;
          partAchieved += d;
        }
        let remIsa = jointOpt.isaDrawdown;
        if (remIsa > 0 && getAccessibleIsaNet('primary') > 0) {
          const d = executeDeduct('isa', remIsa, 'primary');
          remIsa -= d;
          priAchieved += d;
        }
        if (remIsa > 0 && getAccessibleIsaNet('partner') > 0) {
          const d = executeDeduct('isa', remIsa, 'partner');
          remIsa -= d;
          partAchieved += d;
        }
      } else {
        let primaryNetNeeded = remainingIncomeNeeded * priRatio;
        let partnerNetNeeded = remainingIncomeNeeded * partRatio;

        if (profile.isCouplePlanning && !partnerDead && profile.coupleTaxBandOptimisation && remainingIncomeNeeded > 0) {
          // Marginal-rate equalisation: allocate household need to fill both partners' 0% PA and 20% Basic Rate bands
          // before pushing either partner into higher marginal tax rates.
          const cbOpt = profile.customTaxBands;
          const paBaseOpt = cbOpt?.enabled ? (cbOpt.personalAllowance ?? PERSONAL_ALLOWANCE) : PERSONAL_ALLOWANCE;
          const singlePAOpt = paBaseOpt * currentBandInflMult;
          const priBasicW = (isScottishTax
            ? (cbOpt?.enabled ? (cbOpt.scotIntermediateThreshold ?? SCOT_INTERMEDIATE_THRESHOLD) : SCOT_INTERMEDIATE_THRESHOLD)
            : (cbOpt?.enabled ? (cbOpt.basicRateThreshold ?? RUK_BASIC_THRESHOLD) : RUK_BASIC_THRESHOLD)) * currentBandInflMult;
          const partBasicW = (isPartnerScottishTax
            ? (cbOpt?.enabled ? (cbOpt.scotIntermediateThreshold ?? SCOT_INTERMEDIATE_THRESHOLD) : SCOT_INTERMEDIATE_THRESHOLD)
            : (cbOpt?.enabled ? (cbOpt.basicRateThreshold ?? RUK_BASIC_THRESHOLD) : RUK_BASIC_THRESHOLD)) * currentBandInflMult;

          const priPaRoom = Math.max(0, singlePAOpt - primaryGuaranteedIncome);
          const partPaRoom = Math.max(0, singlePAOpt - partnerTaxableGuaranteed);
          const priBasicRoom = Math.max(0, singlePAOpt + priBasicW - Math.max(primaryGuaranteedIncome, singlePAOpt));
          const partBasicRoom = Math.max(0, singlePAOpt + partBasicW - Math.max(partnerTaxableGuaranteed, singlePAOpt));

          const priPenAvail = getAccessiblePensionPot('primary');
          const partPenAvail = getAccessiblePensionPot('partner');

          // Convert taxable room into approximate net capacity (accounting for 25% PCLS if uncrystallised)
          const priEffPaCap = priPenAvail > 0 ? Math.min(priAvailTotal, priPaRoom) : 0;
          const partEffPaCap = partPenAvail > 0 ? Math.min(partAvailTotal, partPaRoom) : 0;
          const priEffBasicCap = priPenAvail > 0 ? Math.min(Math.max(0, priAvailTotal - priEffPaCap), priBasicRoom * 0.8) : 0;
          const partEffBasicCap = partPenAvail > 0 ? Math.min(Math.max(0, partAvailTotal - partEffPaCap), partBasicRoom * 0.8) : 0;

          let remAlloc = remainingIncomeNeeded;
          let priOptNeed = 0;
          let partOptNeed = 0;

          // Tier 1: Fill 0% Personal Allowance headroom across both partners
          const totalPaCap = priEffPaCap + partEffPaCap;
          if (remAlloc > 0 && totalPaCap > 0) {
            const takePa = Math.min(remAlloc, totalPaCap);
            priOptNeed += takePa * (priEffPaCap / totalPaCap);
            partOptNeed += takePa * (partEffPaCap / totalPaCap);
            remAlloc -= takePa;
          }

          // Tier 2: Fill 20% Basic Rate headroom across both partners
          const totalBasicCap = priEffBasicCap + partEffBasicCap;
          if (remAlloc > 0 && totalBasicCap > 0) {
            const takeBasic = Math.min(remAlloc, totalBasicCap);
            priOptNeed += takeBasic * (priEffBasicCap / totalBasicCap);
            partOptNeed += takeBasic * (partEffBasicCap / totalBasicCap);
            remAlloc -= takeBasic;
          }

          // Tier 3: Any remainder pro-rata across remaining accessible pots
          if (remAlloc > 0) {
            const remPriAvail = Math.max(0, priAvailTotal - priOptNeed);
            const remPartAvail = Math.max(0, partAvailTotal - partOptNeed);
            const remTot = remPriAvail + remPartAvail;
            if (remTot > 0) {
              priOptNeed += remAlloc * (remPriAvail / remTot);
              partOptNeed += remAlloc * (remPartAvail / remTot);
            } else {
              priOptNeed += remAlloc * priRatio;
              partOptNeed += remAlloc * partRatio;
            }
          }

          primaryNetNeeded = priOptNeed;
          partnerNetNeeded = partOptNeed;
        }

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

      remainingIncomeNeeded = Math.max(0, effectiveDrawdownNetTarget - netInitialIncomeSecured - priAchieved - partAchieved);

      // Fallback: if the strategy loop didn't fully meet the income need, try remaining pots in order.
      if (remainingIncomeNeeded > 0) {
        let fallbackRemaining = remainingIncomeNeeded;
        if (getAccessibleIsaNet('primary') > 0 && fallbackRemaining > 0) {
          const netDrawn = executeDeduct('isa', fallbackRemaining, 'primary');
          fallbackRemaining = Math.max(0, fallbackRemaining - netDrawn);
        }
        if (profile.isCouplePlanning && !partnerDead && getAccessibleIsaNet('partner') > 0 && fallbackRemaining > 0) {
          const netDrawn = executeDeduct('isa', fallbackRemaining, 'partner');
          fallbackRemaining = Math.max(0, fallbackRemaining - netDrawn);
        }
        if (getSpendableCashGiaPot('primary') > 0 && fallbackRemaining > 0) {
          const netDrawn = executeDeduct('cashGia', fallbackRemaining, 'primary');
          fallbackRemaining = Math.max(0, fallbackRemaining - netDrawn);
        }
        if (profile.isCouplePlanning && !partnerDead && getSpendableCashGiaPot('partner') > 0 && fallbackRemaining > 0) {
          const netDrawn = executeDeduct('cashGia', fallbackRemaining, 'partner');
          fallbackRemaining = Math.max(0, fallbackRemaining - netDrawn);
        }
        const priAvailPenFallback = getAccessiblePensionPot('primary');
        const partAvailPenFallback = profile.isCouplePlanning && !partnerDead ? getAccessiblePensionPot('partner') : 0;
        if (priAvailPenFallback > 0 && partAvailPenFallback > 0 && fallbackRemaining > 0) {
          // Equalize fallback pension drawdown 50/50 across both spouses to share 20% Basic Rate bands evenly
          const halfNeed = fallbackRemaining * 0.5;
          const priGross1 = getGrossPensionNeededForNetForOwner(halfNeed, priAvailPenFallback, 'primary');
          const priNet1 = executePensionDeduct(priGross1, 'primary');
          fallbackRemaining = Math.max(0, fallbackRemaining - priNet1);

          const partTarget1 = Math.min(fallbackRemaining, halfNeed + Math.max(0, halfNeed - priNet1));
          const partGross1 = getGrossPensionNeededForNetForOwner(partTarget1, getAccessiblePensionPot('partner'), 'partner');
          const partNet1 = executePensionDeduct(partGross1, 'partner');
          fallbackRemaining = Math.max(0, fallbackRemaining - partNet1);

          // If one spouse's pension exhausted before covering their share, cover any remainder from the other
          if (fallbackRemaining > 0.5 && getAccessiblePensionPot('primary') > 0) {
            const priGross2 = getGrossPensionNeededForNetForOwner(fallbackRemaining, getAccessiblePensionPot('primary'), 'primary');
            const priNet2 = executePensionDeduct(priGross2, 'primary');
            fallbackRemaining = Math.max(0, fallbackRemaining - priNet2);
          }
          if (fallbackRemaining > 0.5 && getAccessiblePensionPot('partner') > 0) {
            const partGross2 = getGrossPensionNeededForNetForOwner(fallbackRemaining, getAccessiblePensionPot('partner'), 'partner');
            const partNet2 = executePensionDeduct(partGross2, 'partner');
            fallbackRemaining = Math.max(0, fallbackRemaining - partNet2);
          }
        } else {
          if (priAvailPenFallback > 0 && fallbackRemaining > 0) {
            const grossNeeded = getGrossPensionNeededForNetForOwner(fallbackRemaining, priAvailPenFallback, 'primary');
            const netDrawn = executePensionDeduct(grossNeeded, 'primary');
            fallbackRemaining = Math.max(0, fallbackRemaining - netDrawn);
          }
          if (partAvailPenFallback > 0 && fallbackRemaining > 0) {
            const grossNeeded = getGrossPensionNeededForNetForOwner(fallbackRemaining, partAvailPenFallback, 'partner');
            const netDrawn = executePensionDeduct(grossNeeded, 'partner');
            fallbackRemaining = Math.max(0, fallbackRemaining - netDrawn);
          }
        }
        // Last-resort dip into Protected Cash Buffer (0% penalty) before pre-60 penalised LISA (25% HMRC penalty), matching MC and Historic
        if (fallbackRemaining > 0 && currentProtectedCashBuffer > 0) {
          if (primaryCashSavingsPot > 0 && fallbackRemaining > 0) {
            const netDrawn = executeDeduct('cashGia', fallbackRemaining, 'primary', true);
            fallbackRemaining = Math.max(0, fallbackRemaining - netDrawn);
          }
          if (profile.isCouplePlanning && !partnerDead && partnerCashSavingsPot > 0 && fallbackRemaining > 0) {
            const netDrawn = executeDeduct('cashGia', fallbackRemaining, 'partner', true);
            fallbackRemaining = Math.max(0, fallbackRemaining - netDrawn);
          }
        }
        // Final last-resort: Pre-60 LISA (25% HMRC penalty) only tapped after penalty-free ISAs, Cash/GIA, accessible Pensions, and Protected Cash Buffer
        if (fallbackRemaining > 0 && age < 60 && primaryLisaPot > 0) {
          const netDrawn = executeDeduct('isa', fallbackRemaining, 'primary', false, true);
          fallbackRemaining = Math.max(0, fallbackRemaining - netDrawn);
        }
        if (profile.isCouplePlanning && !partnerDead && fallbackRemaining > 0 && partnerAge < 60 && partnerLisaPot > 0) {
          const netDrawn = executeDeduct('isa', fallbackRemaining, 'partner', false, true);
          fallbackRemaining = Math.max(0, fallbackRemaining - netDrawn);
        }
      }

      // Calculate Total Taxable Income & Comprehensive Income Tax Liability in Retirement (Annuity, State, DB, & Pension Drawdown)
      const priDrawGross = priActualDraw;
      const partDrawGross = partActualDraw;

      const priDrawTaxFree = primaryDrawTaxFreeThisYear;
      const priDrawTaxable = priDrawGross - priDrawTaxFree;

      const partDrawTaxFree = partnerDrawTaxFreeThisYear;
      const partDrawTaxable = partDrawGross - partDrawTaxFree;

      // Include phased crystallisation PCLS into pension tax-free drawdown
      const priPensionDrawdownTaxFree = primaryPclsDrawnThisYear + priDrawTaxFree;
      const partPensionDrawdownTaxFree = partnerPclsDrawnThisYear + partDrawTaxFree;
      const pensionDrawdownTaxFree = priPensionDrawdownTaxFree + partPensionDrawdownTaxFree;

      const priPensionDrawdownTaxable = priDrawTaxable;
      const partPensionDrawdownTaxable = partDrawTaxable;
      const pensionDrawdownTaxable = priPensionDrawdownTaxable + partPensionDrawdownTaxable;

      const primaryPensionDrawdown = priPensionDrawdownTaxFree + priPensionDrawdownTaxable;
      const partnerPensionDrawdown = partPensionDrawdownTaxFree + partPensionDrawdownTaxable;
      pensionDrawdown = primaryPensionDrawdown + partnerPensionDrawdown;

      const totalTaxableIncomeRetirement = taxableGuaranteedIncome + pensionDrawdownTaxable;

      // Calculate Decumulation Personal Savings Allowance & Savings Interest Tax
      // P2-3: Use currentBandInflMult (honours 'frozen' and 'until_year' 2031 fiscal drag policies)
      // P1-6: Pool Cash Savings Interest + Taxable Gilt Coupons into ONE HMRC PSA & Starting Rate
      const bandMult = Math.max(1e-9, currentBandInflMult);
      const psaPaBase = profile.customTaxBands?.enabled && profile.customTaxBands.personalAllowance != null
        ? profile.customTaxBands.personalAllowance
        : PERSONAL_ALLOWANCE;
      const psaPaTaperThresh = profile.customTaxBands?.enabled && profile.customTaxBands.paTaperThreshold != null
        ? profile.customTaxBands.paTaperThreshold
        : PA_TAPER_THRESHOLD;
      const getPA = (income: number) =>
        Math.max(0, psaPaBase - (income > psaPaTaperThresh ? Math.floor((income - psaPaTaperThresh) / 2) : 0));

      const priTaxableIncBand = (h1TaxablePay + primaryTaxableGuaranteed + priDrawTaxable) / bandMult;
      const priCashIntBand = Math.max(0, primaryCashGrowth) / bandMult;
      const priGiltCouponBand = primaryGiltGrossCouponThisYear / bandMult;
      const priUnifiedSavingsBand = priCashIntBand + priGiltCouponBand;
      const priPA = getPA(priTaxableIncBand);
      const priPostPaDecum = Math.max(0, priTaxableIncBand - priPA);
      const priUnusedPaDecum = Math.max(0, priPA - priTaxableIncBand);

      const psaP1Unified = calculatePSAAndSavingsTax(
        priPostPaDecum,
        priUnifiedSavingsBand,
        isScottishTax,
        priPostPaDecum,
        priUnusedPaDecum
      );
      const psaP1CashOnly = priGiltCouponBand > 0
        ? calculatePSAAndSavingsTax(priPostPaDecum, priCashIntBand, isScottishTax, priPostPaDecum, priUnusedPaDecum)
        : psaP1Unified;

      const priSavingsTaxNominal = psaP1Unified.savingsInterestTax * bandMult;
      const priCashOnlyTaxNominal = psaP1CashOnly.savingsInterestTax * bandMult;
      const priGiltCouponTaxNominal = Math.max(0, priSavingsTaxNominal - priCashOnlyTaxNominal);
      let priGiltTaxUnderestimateNominal = 0;
      if (primaryGiltGrossCouponThisYear > 0) {
        const withheldFromGilt = Math.min(estPriGiltCouponTax, priGiltCouponTaxNominal);
        priGiltTaxUnderestimateNominal = Math.max(0, priGiltCouponTaxNominal - withheldFromGilt);
        primaryGiltLadderIncomeThisYear = Math.max(
          0,
          primaryGiltRedemptionThisYear + primaryGiltGrossCouponThisYear - withheldFromGilt
        );
      }

      let partPostPaDecum = 0;
      let partUnusedPaDecum = 0;
      let partUnifiedSavingsBand = 0;
      let partSavingsTaxNominal = 0;
      let partCashOnlyTaxNominal = 0;
      let partGiltTaxUnderestimateNominal = 0;
      let partPsaUsedBand = 0;

      if (profile.isCouplePlanning && !partnerDead) {
        const partTaxableIncBand = (partnerTaxableGuaranteed + partDrawTaxable) / bandMult;
        const partCashIntBand = Math.max(0, partnerCashGrowth) / bandMult;
        const partGiltCouponBand = partnerGiltGrossCouponThisYear / bandMult;
        partUnifiedSavingsBand = partCashIntBand + partGiltCouponBand;
        const partPA = getPA(partTaxableIncBand);
        partPostPaDecum = Math.max(0, partTaxableIncBand - partPA);
        partUnusedPaDecum = Math.max(0, partPA - partTaxableIncBand);

        const psaP2Unified = calculatePSAAndSavingsTax(
          partPostPaDecum,
          partUnifiedSavingsBand,
          isPartnerScottishTax,
          partPostPaDecum,
          partUnusedPaDecum
        );
        const psaP2CashOnly = partGiltCouponBand > 0
          ? calculatePSAAndSavingsTax(partPostPaDecum, partCashIntBand, isPartnerScottishTax, partPostPaDecum, partUnusedPaDecum)
          : psaP2Unified;

        partSavingsTaxNominal = psaP2Unified.savingsInterestTax * bandMult;
        partCashOnlyTaxNominal = psaP2CashOnly.savingsInterestTax * bandMult;
        const partGiltCouponTaxNominal = Math.max(0, partSavingsTaxNominal - partCashOnlyTaxNominal);
        if (partnerGiltGrossCouponThisYear > 0) {
          const withheldFromGilt = Math.min(estPartGiltCouponTax, partGiltCouponTaxNominal);
          partGiltTaxUnderestimateNominal = Math.max(0, partGiltCouponTaxNominal - withheldFromGilt);
          partnerGiltLadderIncomeThisYear = Math.max(
            0,
            partnerGiltRedemptionThisYear + partnerGiltGrossCouponThisYear - withheldFromGilt
          );
        }
        partPsaUsedBand = Math.min(psaP2Unified.personalSavingsAllowance, partUnifiedSavingsBand);
      }

      giltLadderIncomeThisYear = primaryGiltLadderIncomeThisYear + partnerGiltLadderIncomeThisYear;
      const decumSavingsTaxNominal = priSavingsTaxNominal + partSavingsTaxNominal;
      const decumPsaUsedNominal = (Math.min(psaP1Unified.personalSavingsAllowance, priUnifiedSavingsBand) + partPsaUsedBand) * bandMult;

      // Deduct cash-only savings interest tax + any post-drawdown gilt coupon tax underestimate from liquid pots (avoids phantom incomeShortfall while conserving wealth)
      const priPotSavingsTaxDue = priCashOnlyTaxNominal + priGiltTaxUnderestimateNominal;
      const partPotSavingsTaxDue = partCashOnlyTaxNominal + partGiltTaxUnderestimateNominal;
      if (priPotSavingsTaxDue > 0 || partPotSavingsTaxDue > 0) {
        if (priPotSavingsTaxDue > 0) {
          let rem = priPotSavingsTaxDue;
          if (primaryCashSavingsPot > 0) {
            const draw = Math.min(primaryCashSavingsPot, rem);
            primaryCashSavingsPot -= draw;
            rem -= draw;
          }
          if (rem > 0 && primaryGiaPot > 0) {
            const draw = Math.min(primaryGiaPot, rem);
            primaryGiaPot -= draw;
            rem -= draw;
          }
          if (rem > 0 && primaryPremiumBondsPot > 0) {
            const draw = Math.min(primaryPremiumBondsPot, rem);
            primaryPremiumBondsPot -= draw;
            rem -= draw;
          }
          if (rem > 0 && primaryCashIsaPot > 0) {
            const draw = Math.min(primaryCashIsaPot, rem);
            primaryCashIsaPot -= draw;
            rem -= draw;
          }
          if (rem > 0 && primarySsIsaPot > 0) {
            const draw = Math.min(primarySsIsaPot, rem);
            primarySsIsaPot -= draw;
            rem -= draw;
          }
          primaryIsaPot = primarySsIsaPot + primaryCashIsaPot + primaryLisaPot;
          primaryCashGiaPot = primaryCashSavingsPot + primaryPremiumBondsPot + primaryGiaPot;
        }
        if (partPotSavingsTaxDue > 0) {
          let rem = partPotSavingsTaxDue;
          if (partnerCashSavingsPot > 0) {
            const draw = Math.min(partnerCashSavingsPot, rem);
            partnerCashSavingsPot -= draw;
            rem -= draw;
          }
          if (rem > 0 && partnerGiaPot > 0) {
            const draw = Math.min(partnerGiaPot, rem);
            partnerGiaPot -= draw;
            rem -= draw;
          }
          if (rem > 0 && partnerPremiumBondsPot > 0) {
            const draw = Math.min(partnerPremiumBondsPot, rem);
            partnerPremiumBondsPot -= draw;
            rem -= draw;
          }
          if (rem > 0 && partnerCashIsaPot > 0) {
            const draw = Math.min(partnerCashIsaPot, rem);
            partnerCashIsaPot -= draw;
            rem -= draw;
          }
          if (rem > 0 && partnerSsIsaPot > 0) {
            const draw = Math.min(partnerSsIsaPot, rem);
            partnerSsIsaPot -= draw;
            rem -= draw;
          }
          partnerIsaPot = partnerSsIsaPot + partnerCashIsaPot + partnerLisaPot;
          partnerCashGiaPot = partnerCashSavingsPot + partnerPremiumBondsPot + partnerGiaPot;
        }
        giaPot = primaryGiaPot + partnerGiaPot;
        cashSavingsPot = primaryCashSavingsPot + partnerCashSavingsPot;
        premiumBondsPot = primaryPremiumBondsPot + partnerPremiumBondsPot;
        cashGiaPot = primaryCashGiaPot + partnerCashGiaPot;
        isaPot = primaryIsaPot + partnerIsaPot;
      }

      // Compute UK GIA Dividend Tax (up to 2.0% yield on opening GIA balance, scaled to 0% when return is 0%, £500 HMRC allowance) & Realised CGT (£3,000 AEA, 18%/24%) in Decumulation
      // P2-3: Use currentBandInflMult (bandMult) instead of inflationFactor so frozen bands apply fiscal drag
      // P3-2: ITA 2007 s.16 Savings-Interest-Before-Dividends Stacking (savings income sits beneath dividends)
      const decumGiaDivYield = Math.min(0.02, Math.max(0, returnBaseGross * 0.4));
      const priSavingsAbovePaDecum = Math.max(0, priUnifiedSavingsBand - priUnusedPaDecum);
      const priUnusedPaAfterSavingsDecum = Math.max(0, priUnusedPaDecum - priUnifiedSavingsBand);
      const partSavingsAbovePaDecum = Math.max(0, partUnifiedSavingsBand - partUnusedPaDecum);
      const partUnusedPaAfterSavingsDecum = Math.max(0, partUnusedPaDecum - partUnifiedSavingsBand);

      const priGrossDivBand = priGiaOpeningForDiv > 0 && decumGiaDivYield > 0 ? (priGiaOpeningForDiv / bandMult) * decumGiaDivYield : 0;
      const partGrossDivBand = (profile.isCouplePlanning && !partnerDead && partGiaOpeningForDiv > 0 && decumGiaDivYield > 0)
        ? (partGiaOpeningForDiv / bandMult) * decumGiaDivYield
        : 0;

      const priGiaDivTaxNominal = priGrossDivBand > 0
        ? calculateDividendTax(
            priPostPaDecum + priSavingsAbovePaDecum,
            priGrossDivBand,
            isScottishTax,
            0,
            priUnusedPaAfterSavingsDecum
          ).dividendTax * bandMult
        : 0;
      const partGiaDivTaxNominal = partGrossDivBand > 0
        ? calculateDividendTax(
            partPostPaDecum + partSavingsAbovePaDecum,
            partGrossDivBand,
            isPartnerScottishTax,
            0,
            partUnusedPaAfterSavingsDecum
          ).dividendTax * bandMult
        : 0;

      // Estimate realised CGT on GIA drawdown, life-event disposals, and potTransfers ("Bed & ISA", P1-8)
      const totalPriGiaDrawn = primaryGiaDrawdown + primaryGiaDisposedThisYear;
      let priOtherRealizedGainNominal = 0;
      if (totalPriGiaDrawn > 0 && primaryGiaPot >= 0) {
        const preDrawPriGia = primaryGiaPot + totalPriGiaDrawn;
        const gainRatio = preDrawPriGia > 0 ? Math.max(0, 1 - Math.min(1, primaryGiaCostBasis / preDrawPriGia)) : 0;
        priOtherRealizedGainNominal = totalPriGiaDrawn * gainRatio;
        primaryGiaCostBasis = preDrawPriGia > 0 ? primaryGiaCostBasis * (primaryGiaPot / preDrawPriGia) : 0;
      }
      const priTotalRealizedGainNominal = priOtherRealizedGainNominal + primaryGiaTransferRealizedGainThisYear;
      let priGiaCgtNominal = 0;
      let priTransferCgtNominal = 0;
      if (priTotalRealizedGainNominal > 0) {
        const priDivAbovePaDecum = Math.max(0, priGrossDivBand - priUnusedPaAfterSavingsDecum);
        const priCgtIncomeBand = priPostPaDecum + priSavingsAbovePaDecum + priDivAbovePaDecum;
        priGiaCgtNominal = calculateCapitalGainsTax(priCgtIncomeBand, priTotalRealizedGainNominal / bandMult).cgtTax * bandMult;
        if (primaryGiaTransferRealizedGainThisYear > 0) {
          priTransferCgtNominal = priGiaCgtNominal * (primaryGiaTransferRealizedGainThisYear / priTotalRealizedGainNominal);
        }
      }

      const totalPartGiaDrawn = partnerGiaDrawdown + partnerGiaDisposedThisYear;
      let partOtherRealizedGainNominal = 0;
      if (profile.isCouplePlanning && !partnerDead && totalPartGiaDrawn > 0 && partnerGiaPot >= 0) {
        const preDrawPartGia = partnerGiaPot + totalPartGiaDrawn;
        const gainRatio = preDrawPartGia > 0 ? Math.max(0, 1 - Math.min(1, partnerGiaCostBasis / preDrawPartGia)) : 0;
        partOtherRealizedGainNominal = totalPartGiaDrawn * gainRatio;
        partnerGiaCostBasis = preDrawPartGia > 0 ? partnerGiaCostBasis * (partnerGiaPot / preDrawPartGia) : 0;
      }
      const partTotalRealizedGainNominal = partOtherRealizedGainNominal + partnerGiaTransferRealizedGainThisYear;
      let partGiaCgtNominal = 0;
      let partTransferCgtNominal = 0;
      if (profile.isCouplePlanning && !partnerDead && partTotalRealizedGainNominal > 0) {
        const partDivAbovePaDecum = Math.max(0, partGrossDivBand - partUnusedPaAfterSavingsDecum);
        const partCgtIncomeBand = partPostPaDecum + partSavingsAbovePaDecum + partDivAbovePaDecum;
        partGiaCgtNominal = calculateCapitalGainsTax(partCgtIncomeBand, partTotalRealizedGainNominal / bandMult).cgtTax * bandMult;
        if (partnerGiaTransferRealizedGainThisYear > 0) {
          partTransferCgtNominal = partGiaCgtNominal * (partnerGiaTransferRealizedGainThisYear / partTotalRealizedGainNominal);
        }
      }

      const totalPriGiaTax = priGiaDivTaxNominal + priGiaCgtNominal;
      const totalPartGiaTax = partGiaDivTaxNominal + partGiaCgtNominal;
      if (totalPriGiaTax > 0) {
        let remTax = totalPriGiaTax;
        const fromGia = Math.min(primaryGiaPot, remTax);
        primaryGiaPot = Math.max(0, primaryGiaPot - fromGia);
        remTax -= fromGia;
        if (remTax > 0 && primaryCashSavingsPot > 0) {
          const fromCash = Math.min(primaryCashSavingsPot, remTax);
          primaryCashSavingsPot = Math.max(0, primaryCashSavingsPot - fromCash);
          remTax -= fromCash;
        }
        if (remTax > 0 && primaryPremiumBondsPot > 0) {
          const fromPb = Math.min(primaryPremiumBondsPot, remTax);
          primaryPremiumBondsPot = Math.max(0, primaryPremiumBondsPot - fromPb);
          remTax -= fromPb;
        }
        if (remTax > 0 && primaryCashIsaPot > 0) {
          const fromCashIsa = Math.min(primaryCashIsaPot, remTax);
          primaryCashIsaPot = Math.max(0, primaryCashIsaPot - fromCashIsa);
          remTax -= fromCashIsa;
        }
        if (remTax > 0 && primarySsIsaPot > 0) {
          const fromSsIsa = Math.min(primarySsIsaPot, remTax);
          primarySsIsaPot = Math.max(0, primarySsIsaPot - fromSsIsa);
          remTax -= fromSsIsa;
        }
        primaryIsaPot = primarySsIsaPot + primaryCashIsaPot + primaryLisaPot;
      }
      if (totalPartGiaTax > 0) {
        let remTax = totalPartGiaTax;
        const fromGia = Math.min(partnerGiaPot, remTax);
        partnerGiaPot = Math.max(0, partnerGiaPot - fromGia);
        remTax -= fromGia;
        if (remTax > 0 && partnerCashSavingsPot > 0) {
          const fromCash = Math.min(partnerCashSavingsPot, remTax);
          partnerCashSavingsPot = Math.max(0, partnerCashSavingsPot - fromCash);
          remTax -= fromCash;
        }
        if (remTax > 0 && partnerPremiumBondsPot > 0) {
          const fromPb = Math.min(partnerPremiumBondsPot, remTax);
          partnerPremiumBondsPot = Math.max(0, partnerPremiumBondsPot - fromPb);
          remTax -= fromPb;
        }
        if (remTax > 0 && partnerCashIsaPot > 0) {
          const fromCashIsa = Math.min(partnerCashIsaPot, remTax);
          partnerCashIsaPot = Math.max(0, partnerCashIsaPot - fromCashIsa);
          remTax -= fromCashIsa;
        }
        if (remTax > 0 && partnerSsIsaPot > 0) {
          const fromSsIsa = Math.min(partnerSsIsaPot, remTax);
          partnerSsIsaPot = Math.max(0, partnerSsIsaPot - fromSsIsa);
          remTax -= fromSsIsa;
        }
        partnerIsaPot = partnerSsIsaPot + partnerCashIsaPot + partnerLisaPot;
      }
      if (totalPriGiaTax > 0 || totalPartGiaTax > 0) {
        primaryCashGiaPot = primaryCashSavingsPot + primaryPremiumBondsPot + primaryGiaPot;
        partnerCashGiaPot = partnerCashSavingsPot + partnerPremiumBondsPot + partnerGiaPot;
        giaPot = primaryGiaPot + partnerGiaPot;
        cashSavingsPot = primaryCashSavingsPot + partnerCashSavingsPot;
        premiumBondsPot = primaryPremiumBondsPot + partnerPremiumBondsPot;
        cashGiaPot = primaryCashGiaPot + partnerCashGiaPot;
        isaPot = primaryIsaPot + partnerIsaPot;
      }

      // P2-2: Enforce MPAA (£10,000 DC AA, 0 carry-forward) on any decumulation DC contributions (working partner or one-off/transfer DC contributions)
      let decumAaChargePrimary = 0;
      let decumAaChargePartner = partnerStillWorking && partnerTaxThisYr ? (partnerTaxThisYr.annualAllowanceCharge || 0) : 0;
      if (primaryMpaaTriggered) {
        const totalPriDcDecum = primaryPensionContribThisYr + priOneOffDcContribThisYear;
        if (totalPriDcDecum > MPAA_LIMIT) {
          const excess = totalPriDcDecum - MPAA_LIMIT;
          const priBaseTaxable = h1TaxablePay + primaryTaxableGuaranteed + priDrawTaxable;
          decumAaChargePrimary = Math.round(
            Math.max(0, computeIncomeTax(priBaseTaxable + excess, inflationFactor, isScottishTax) - computeIncomeTax(priBaseTaxable, inflationFactor, isScottishTax))
          );
        }
      }
      if (partnerMpaaTriggered && profile.isCouplePlanning && !partnerDead) {
        const totalPartDcDecum = partnerPContribThisYr + partOneOffDcContribThisYear;
        if (totalPartDcDecum > MPAA_LIMIT) {
          const excess = totalPartDcDecum - MPAA_LIMIT;
          const partBaseTaxable = partnerTaxableGuaranteed + partDrawTaxable;
          const computedCharge = Math.round(
            Math.max(0, computeIncomeTax(partBaseTaxable + excess, inflationFactor, isPartnerScottishTax) - computeIncomeTax(partBaseTaxable, inflationFactor, isPartnerScottishTax))
          );
          decumAaChargePartner = Math.max(decumAaChargePartner, computedCharge);
        }
      }
      if (decumAaChargePrimary > 0) {
        if (profile.annualAllowanceSchemePays) {
          const dU = Math.min(primaryUncrystallisedPot, decumAaChargePrimary);
          primaryUncrystallisedPot -= dU;
          const remC = decumAaChargePrimary - dU;
          if (remC > 0) primaryCrystallisedPot = Math.max(0, primaryCrystallisedPot - remC);
          primaryPensionPot = primaryUncrystallisedPot + primaryCrystallisedPot + primaryTaxFreeInheritedPensionPot;
        } else {
          const dCash = Math.min(primaryCashSavingsPot, decumAaChargePrimary);
          primaryCashSavingsPot -= dCash;
          const remC = decumAaChargePrimary - dCash;
          if (remC > 0) primaryGiaPot = Math.max(0, primaryGiaPot - remC);
          primaryCashGiaPot = primaryGiaPot + primaryCashSavingsPot + primaryPremiumBondsPot;
        }
      }
      if (decumAaChargePartner > 0 && profile.isCouplePlanning && !partnerDead) {
        if (profile.partnerAnnualAllowanceSchemePays) {
          const dU = Math.min(partnerUncrystallisedPot, decumAaChargePartner);
          partnerUncrystallisedPot -= dU;
          const remC = decumAaChargePartner - dU;
          if (remC > 0) partnerCrystallisedPot = Math.max(0, partnerCrystallisedPot - remC);
          partnerPensionPot = partnerUncrystallisedPot + partnerCrystallisedPot;
        } else {
          const dCash = Math.min(partnerCashSavingsPot, decumAaChargePartner);
          partnerCashSavingsPot -= dCash;
          const remC = decumAaChargePartner - dCash;
          if (remC > 0) partnerGiaPot = Math.max(0, partnerGiaPot - remC);
          partnerCashGiaPot = partnerGiaPot + partnerCashSavingsPot + partnerPremiumBondsPot;
        }
      }
      if (decumAaChargePrimary > 0 || decumAaChargePartner > 0) {
        pensionPot = primaryPensionPot + partnerPensionPot;
        giaPot = primaryGiaPot + partnerGiaPot;
        cashSavingsPot = primaryCashSavingsPot + partnerCashSavingsPot;
        cashGiaPot = primaryCashGiaPot + partnerCashGiaPot;
      }

      // P2-2: Auto-trigger MPAA (FA 2004 s.227ZA) for subsequent years on first > £0 taxable flexible DC pension withdrawal
      // (Pure PCLS, State Pension, DB Pension, Annuity, and Pre-75 Beneficiary FAD do NOT trigger MPAA)
      if (!primaryMpaaTriggered && priDrawTaxable > 0) {
        primaryMpaaTriggered = true;
        primaryMpaaAutoTriggered = true;
      }
      if (!partnerMpaaTriggered && partDrawTaxable > 0) {
        partnerMpaaTriggered = true;
        partnerMpaaAutoTriggered = true;
      }

      // Compute total retirement tax using strict individual assessment (stacking H2 retirement income on H1 split-year pay)
      const priTotalTaxableRetirement = primaryTaxableGuaranteed + priDrawTaxable;
      const partTotalTaxableRetirement = partnerTaxableGuaranteed + partDrawTaxable;

      let priTaxRetirement = h1TaxablePay > 0
        ? Math.max(0, computeIncomeTax(h1TaxablePay + priTotalTaxableRetirement, inflationFactor, isScottishTax) - computeIncomeTax(h1TaxablePay, inflationFactor, isScottishTax))
        : computeIncomeTax(priTotalTaxableRetirement, inflationFactor, isScottishTax);
      let partTaxRetirement = profile.isCouplePlanning && !partnerDead
        ? computeIncomeTax(partTotalTaxableRetirement, inflationFactor, isPartnerScottishTax)
        : 0;

      if (profile.isCouplePlanning && !partnerDead && (profile.enableMarriageAllowance || profile.coupleTaxBandOptimisation)) {
        const maCredit = computeDecumulationMarriageAllowanceCredit(
          h1TaxablePay + priTotalTaxableRetirement,
          partTotalTaxableRetirement,
          currentBandInflMult,
          isScottishTax,
          isPartnerScottishTax,
          profile.customTaxBands
        );
        priTaxRetirement = Math.max(0, priTaxRetirement - maCredit.primaryCredit);
        partTaxRetirement = Math.max(0, partTaxRetirement - maCredit.partnerCredit);
      }
      const partNonSalaryAndDrawTax = partnerStillWorking
        ? Math.max(0, partTaxRetirement - partnerWorkingSalaryBaseTax)
        : partTaxRetirement;
      const partEffectiveIncomeTax = partnerStillWorking
        ? (partnerTaxThisYr!.totalIncomeTax || 0) + partNonSalaryAndDrawTax
        : partTaxRetirement;

      const totalRetirementTax = priTaxRetirement + partEffectiveIncomeTax;
      taxOnWithdrawal = totalRetirementTax;

      const totalWithdrawal = pensionDrawdown + isaDrawdown + cashDrawdown;
      const primaryNetRetirementIncomeVal = Math.max(
        0,
        transLivingFundedBySalary +
          primaryGuaranteedTotal +
          primaryDbLumpSumSpentOrDebt +
          primaryGiltLadderIncomeThisYear +
          primaryPensionDrawdown +
          primaryIsaDrawdown +
          primaryCashDrawdown -
          priTaxRetirement
      );
      const partnerNetRetirementIncomeVal = profile.isCouplePlanning && !partnerDead
        ? Math.max(
            0,
            partnerWorkingNetTakeHome +
              partnerNonSalaryGuaranteedGross +
              partnerDbLumpSumSpentOrDebt +
              partnerGiltLadderIncomeThisYear +
              partnerPensionDrawdown +
              partnerIsaDrawdown +
              partnerCashDrawdown -
              partNonSalaryAndDrawTax
          )
        : 0;
      const netRetirementIncome = primaryNetRetirementIncomeVal + partnerNetRetirementIncomeVal;
      const purchasingPowerAdjustedIncome = netRetirementIncome / inflationFactor;

      const priGiltPotBalance = isGiltLadderEnabled && giltLadderSummary && giltLadderPurchased && primaryGiltFundedFraction > 0
        ? giltLadderSummary.rungs.filter((r) => r.age > age).reduce((sum, r) => sum + r.purchaseCost, 0) * primaryGiltFundedFraction
        : 0;
      const partGiltPotBalance = isPartnerGiltLadderEnabled && !partnerDead && partnerGiltLadderSummary && partnerGiltLadderPurchased && partnerGiltFundedFraction > 0
        ? partnerGiltLadderSummary.rungs.filter((r) => r.age > partnerAge).reduce((sum, r) => sum + r.purchaseCost, 0) * partnerGiltFundedFraction
        : 0;
      const decumGiltPotBalance = priGiltPotBalance + partGiltPotBalance;

      let totalPot = Math.max(0, pensionPot + isaPot + cashGiaPot + decumGiltPotBalance);
      const isDepleted = totalPot <= 0 && netRetirementIncome < requiredNetIncomeTarget;

      if (isDepleted && !depletionAge) {
        depletionAge = age;
      }

      // Net liquid income available for living expenses this year
      const pclsDepositedToPots = Math.max(0, (primaryPclsDrawnThisYear - primaryPclsSpentOrDebt) + (partnerPclsDrawnThisYear - partnerPclsSpentOrDebt));
      const netLivingIncome = Math.max(0, netRetirementIncome - pclsDepositedToPots);

      const targetRetirementIncomeNominal = Math.round(requiredNetIncomeTarget);
      const netRetirementIncomeNominal = Math.round(netRetirementIncome);
      const rawShortfall = Math.max(0, targetRetirementIncomeNominal - Math.round(netLivingIncome)) + Math.round(unpaidLifeEventsExpenseThisYear);
      const incomeShortfall = rawShortfall > 1 ? rawShortfall : 0;
      const incomeRequirementMet = incomeShortfall === 0;

      // Transaction-level intra-year post-withdrawal minimum Bank Cash Savings (captured BEFORE any end-of-year excess reinvestment)
      const intraYearMinCashSavingsVal = Math.round(primaryCashSavingsPot + (profile.isCouplePlanning && !partnerDead ? partnerCashSavingsPot : 0));

      const rawExcess = Math.max(0, Math.round(netLivingIncome) - targetRetirementIncomeNominal);
      const annualIncomeExcess = rawExcess > 1 ? rawExcess : 0;
      cumulativeExcessIncome += annualIncomeExcess;

      // Reinvest excess income into designated non-pension pot if option is set (enforcing annual ISA limit)
      if (annualIncomeExcess > 0) {
        let primaryOption = profile.reinvestDestinationPot || profile.annuityExcessReinvestOption || profile.maximizedSpendConfig?.reinvestDestinationPot || 'stocks_and_shares_isa';
        let partnerOption = profile.isCouplePlanning ? (profile.partnerReinvestDestinationPot || profile.partnerAnnuityExcessReinvestOption || primaryOption) : primaryOption;

        if (isBracketStrategy && primaryOption === 'none') {
          primaryOption = profile.reinvestDestinationPot || 'stocks_and_shares_isa';
        }
        if (isBracketStrategy && partnerOption === 'none') {
          partnerOption = profile.partnerReinvestDestinationPot || primaryOption;
        }

        const isIsaTarget = (opt: string) => opt === 'isa' || opt === 'stocks_and_shares_isa' || opt === 'cash_isa';
        const isGiaTarget = (opt: string) => opt === 'gia';
        const isNoneTarget = (opt: string) => opt === 'none';

        const applyReinvest = (opt: string, amt: number, isPartner: boolean) => {
          if (isNoneTarget(opt) || amt <= 0) {
            return;
          }
          if (isGiaTarget(opt)) {
            const growthRate = isPartner ? partnerGiaRateDecum : primaryGiaRateDecum;
            const inYearGrowth = amt * (growthRate * 0.5);
            if (isPartner) {
              partnerGiaPot += (amt + inYearGrowth);
              partnerGiaCostBasis += amt;
            } else {
              primaryGiaPot += (amt + inYearGrowth);
              primaryGiaCostBasis += amt;
            }
            estimatedPotGrowth += Math.round(inYearGrowth);
          } else if (isIsaTarget(opt)) {
            const usedIsa = isPartner ? partIsaSubscribedThisYear : priIsaSubscribedThisYear;
            const remIsa = Math.max(0, isaLimit - usedIsa);
            const toIsa = Math.min(amt, remIsa);
            const toOverflow = Math.max(0, amt - toIsa);
            if (isPartner) partIsaSubscribedThisYear += toIsa;
            else priIsaSubscribedThisYear += toIsa;

            if (opt === 'cash_isa') {
              if (toIsa > 0) {
                const inYearGrowth = toIsa * (effectiveCashIsaRate * 0.5);
                if (isPartner) { partnerIsaPot += (toIsa + inYearGrowth); partnerCashIsaPot += (toIsa + inYearGrowth); }
                else { primaryIsaPot += (toIsa + inYearGrowth); primaryCashIsaPot += (toIsa + inYearGrowth); }
                estimatedPotGrowth += Math.round(inYearGrowth);
              }
              if (toOverflow > 0) {
                const overflowGrowth = toOverflow * (effectiveCashSavingsRate * 0.5);
                if (isPartner) partnerCashSavingsPot += (toOverflow + overflowGrowth);
                else primaryCashSavingsPot += (toOverflow + overflowGrowth);
                estimatedPotGrowth += Math.round(overflowGrowth);
              }
            } else {
              // 'stocks_and_shares_isa' or 'isa' -> overflow to GIA
              if (toIsa > 0) {
                const growthRate = isPartner ? partnerIsaRateDecum : primaryIsaRateDecum;
                const inYearGrowth = toIsa * (growthRate * 0.5);
                if (isPartner) { partnerIsaPot += (toIsa + inYearGrowth); partnerSsIsaPot += (toIsa + inYearGrowth); }
                else { primaryIsaPot += (toIsa + inYearGrowth); primarySsIsaPot += (toIsa + inYearGrowth); }
                estimatedPotGrowth += Math.round(inYearGrowth);
              }
              if (toOverflow > 0) {
                const giaRate = isPartner ? partnerGiaRateDecum : primaryGiaRateDecum;
                const overflowGrowth = toOverflow * (giaRate * 0.5);
                if (isPartner) {
                  partnerGiaPot += (toOverflow + overflowGrowth);
                  partnerGiaCostBasis += toOverflow;
                } else {
                  primaryGiaPot += (toOverflow + overflowGrowth);
                  primaryGiaCostBasis += toOverflow;
                }
                estimatedPotGrowth += Math.round(overflowGrowth);
              }
            }
          } else if (opt === 'premium_bonds') {
            const inYearGrowth = amt * (effectiveCashSavingsRate * 0.5);
            depositPremiumBondsWithCap(amt + inYearGrowth, isPartner);
            estimatedPotGrowth += Math.round(inYearGrowth);
          } else {
            // 'cash', 'cash_savings'
            const inYearGrowth = amt * (effectiveCashSavingsRate * 0.5);
            if (isPartner) partnerCashSavingsPot += (amt + inYearGrowth); else primaryCashSavingsPot += (amt + inYearGrowth);
            estimatedPotGrowth += Math.round(inYearGrowth);
          }
        };

        if (profile.isCouplePlanning && !partnerDead) {
          const halfExcess = annualIncomeExcess * 0.5;
          applyReinvest(primaryOption, halfExcess, false);
          applyReinvest(partnerOption, halfExcess, true);
        } else {
          applyReinvest(primaryOption, annualIncomeExcess, false);
        }

        primaryCashGiaPot = primaryGiaPot + primaryCashSavingsPot + primaryPremiumBondsPot;
        partnerCashGiaPot = partnerGiaPot + partnerCashSavingsPot + partnerPremiumBondsPot;

        pensionPot = primaryPensionPot + partnerPensionPot;
        isaPot = primaryIsaPot + partnerIsaPot;
        giaPot = primaryGiaPot + partnerGiaPot;
        cashSavingsPot = primaryCashSavingsPot + partnerCashSavingsPot;
        premiumBondsPot = primaryPremiumBondsPot + partnerPremiumBondsPot;
        cashGiaPot = giaPot + cashSavingsPot + premiumBondsPot;
        totalPot = Math.max(0, pensionPot + isaPot + cashGiaPot + decumGiltPotBalance);
      }

      const decumPrimaryLsdbaRemaining = Math.round(Math.max(0, primaryMaxLsdba - primaryCumulativeTaxFreeDrawn));
      const decumPartnerLsdbaRemaining = Math.round(Math.max(0, partnerMaxLsdba - partnerCumulativeTaxFreeDrawn));

      projections.push({
        year: calendarYear,
        age,
        isRetired: true,
        pensionPot: Math.round(pensionPot),
        uncrystallisedPot: Math.round(primaryUncrystallisedPot + partnerUncrystallisedPot),
        crystallisedPot: Math.round(primaryCrystallisedPot + partnerCrystallisedPot),
        primaryUncrystallisedPot: Math.round(primaryUncrystallisedPot),
        primaryCrystallisedPot: Math.round(primaryCrystallisedPot),
        primaryTaxFreeInheritedPensionPot: Math.round(primaryTaxFreeInheritedPensionPot),
        partnerUncrystallisedPot: Math.round(partnerUncrystallisedPot),
        partnerCrystallisedPot: Math.round(partnerCrystallisedPot),
        crystallisedThisYear: Math.round(primaryCrystallisedThisYear + partnerCrystallisedThisYear),
        primaryCrystallisedThisYear: Math.round(primaryCrystallisedThisYear),
        partnerCrystallisedThisYear: Math.round(partnerCrystallisedThisYear),
        pclsTaxFreeDrawnThisYear: Math.round(primaryPclsDrawnThisYear + partnerPclsDrawnThisYear),
        pclsReinvestedToPots: Math.round(pclsDepositedToPots),
        primaryPclsReinvestedToPots: Math.round(Math.max(0, primaryPclsDrawnThisYear - primaryPclsSpentOrDebt)),
        partnerPclsReinvestedToPots: Math.round(Math.max(0, partnerPclsDrawnThisYear - partnerPclsSpentOrDebt)),
        netLivingIncome: Math.round(netLivingIncome),
        primaryLsaRemaining: Math.round(Math.max(0, primaryMaxLsa - primaryCumulativeTaxFreeDrawn)),
        partnerLsaRemaining: Math.round(Math.max(0, partnerMaxLsa - partnerCumulativeTaxFreeDrawn)),
        totalLsaRemaining: Math.round(Math.max(0, primaryMaxLsa - primaryCumulativeTaxFreeDrawn) + (profile.isCouplePlanning ? Math.max(0, partnerMaxLsa - partnerCumulativeTaxFreeDrawn) : 0)),
        primaryLsdbaRemaining: decumPrimaryLsdbaRemaining,
        partnerLsdbaRemaining: decumPartnerLsdbaRemaining,
        totalLsdbaRemaining: decumPrimaryLsdbaRemaining + (profile.isCouplePlanning ? decumPartnerLsdbaRemaining : 0),
        primaryMpaaAutoTriggered,
        partnerMpaaAutoTriggered,
        giltGrossCouponIncome: Math.round(giltGrossCouponIncomeThisYear),
        giaTransferCgtPaid: Math.round(priTransferCgtNominal + partTransferCgtNominal),
        isaPot: Math.round(isaPot),
        stocksAndSharesIsaPot: Math.round(primarySsIsaPot + partnerSsIsaPot),
        cashIsaPot: Math.round(primaryCashIsaPot + partnerCashIsaPot),
        lisaPot: Math.round(primaryLisaPot + partnerLisaPot),
        cashGiaPot: Math.round(cashGiaPot),
        giaPot: Math.round(giaPot),
        cashSavingsPot: Math.round(cashSavingsPot),
        premiumBondsPot: Math.round(premiumBondsPot),
        giltLadderPot: Math.round(decumGiltPotBalance),
        totalPot: Math.round(totalPot),

        primaryPensionPot: Math.round(primaryPensionPot),
        primaryPensionPotBeforeAnnuity,
        primaryPensionPotBeforePcls,
        primaryIsaPot: Math.round(primaryIsaPot),
        primaryStocksAndSharesIsaPot: Math.round(primarySsIsaPot),
        primaryCashIsaPot: Math.round(primaryCashIsaPot),
        primaryLisaPot: Math.round(primaryLisaPot),
        primaryCashGiaPot: Math.round(primaryCashGiaPot),
        primaryGiaPot: Math.round(primaryGiaPot),
        primaryCashSavingsPot: Math.round(primaryCashSavingsPot),
        primaryPremiumBondsPot: Math.round(primaryPremiumBondsPot),
        primaryGiltLadderPot: Math.round(priGiltPotBalance),
        primaryTotalPot: Math.round(primaryPensionPot + primaryIsaPot + primaryCashGiaPot + priGiltPotBalance),

        partnerPensionPot: Math.round(partnerPensionPot),
        partnerPensionPotBeforeAnnuity,
        partnerPensionPotBeforePcls,
        partnerIsaPot: Math.round(partnerIsaPot),
        partnerStocksAndSharesIsaPot: Math.round(partnerSsIsaPot),
        partnerCashIsaPot: Math.round(partnerCashIsaPot),
        partnerLisaPot: Math.round(partnerLisaPot),
        partnerCashGiaPot: Math.round(partnerCashGiaPot),
        partnerGiaPot: Math.round(partnerGiaPot),
        partnerCashSavingsPot: Math.round(partnerCashSavingsPot),
        partnerPremiumBondsPot: Math.round(partnerPremiumBondsPot),
        partnerGiltLadderPot: Math.round(partGiltPotBalance),
        partnerTotalPot: Math.round(partnerPensionPot + partnerIsaPot + partnerCashGiaPot + partGiltPotBalance),

        primaryStatePensionReceived: Math.round(primaryStatePensionReceived),
        primaryDbPensionIncomeReceived: Math.round(primaryDbPensionReceived),
        primaryAnnuityIncomeReceived: Math.round(primaryAnnuityIncomeThisYear),
        primaryGiltLadderIncomeReceived: Math.round(primaryGiltLadderIncomeThisYear),
        primaryGiltLadderCapitalAllocated: Math.round(primaryGiltLadderCapitalAllocatedThisYear),
        primaryGiltLadderPurchasedThisYear,
        primaryTaxableFixedIncomeReceived: Math.round(primaryTaxableFixedIncomeReceived),
        primaryTaxFreeFixedIncomeReceived: Math.round(primaryTaxFreeFixedIncomeReceived),
        primaryPensionDrawdown: Math.round(primaryPensionDrawdown),
        primaryPensionDrawdownTaxFree: Math.round(priPensionDrawdownTaxFree),
        primaryPensionDrawdownTaxable: Math.round(priPensionDrawdownTaxable),
        primaryIsaDrawdown: Math.round(primaryIsaDrawdown),
        primaryCashDrawdown: Math.round(primaryCashDrawdown),
        primaryNetRetirementIncome: Math.round(primaryNetRetirementIncomeVal),

        partnerStatePensionReceived: Math.round(partnerStatePensionReceived),
        partnerDbPensionIncomeReceived: Math.round(partnerDbPensionReceived),
        partnerAnnuityIncomeReceived: Math.round(partnerAnnuityIncomeThisYear),
        partnerGiltLadderIncomeReceived: Math.round(partnerGiltLadderIncomeThisYear),
        partnerGiltLadderCapitalAllocated: Math.round(partnerGiltLadderCapitalAllocatedThisYear),
        partnerGiltLadderPurchasedThisYear,
        partnerTaxableFixedIncomeReceived: Math.round(partnerTaxableFixedIncomeReceived),
        partnerTaxFreeFixedIncomeReceived: Math.round(partnerTaxFreeFixedIncomeReceived),
        partnerPensionDrawdown: Math.round(partnerPensionDrawdown),
        partnerPensionDrawdownTaxFree: Math.round(partPensionDrawdownTaxFree),
        partnerPensionDrawdownTaxable: Math.round(partPensionDrawdownTaxable),
        partnerIsaDrawdown: Math.round(partnerIsaDrawdown),
        partnerCashDrawdown: Math.round(partnerCashDrawdown),
        partnerNetRetirementIncome: Math.round(partnerNetRetirementIncomeVal),

        estimatedPotGrowth,
        estimatedInvestmentFees: decumFeesPaid,
        annualContributionTotal: Math.round(
          primaryPensionContribThisYr + primaryIsaContribThisYr + primaryGiaContribThisYr + primaryCashSavingsContribThisYr +
          partnerPContribThisYr + partnerIContribThisYr + partnerCContribThisYr
        ),
        lifeEventsIncome: Math.round(lifeEventsIncomeThisYear),
        lifeEventsExpense: Math.round(lifeEventsExpenseThisYear),
        primaryLifeEventsIncome: Math.round(primaryLifeEventsIncomeThisYear),
        primaryLifeEventsExpense: Math.round(primaryLifeEventsExpenseThisYear),
        partnerLifeEventsIncome: Math.round(partnerLifeEventsIncomeThisYear),
        partnerLifeEventsExpense: Math.round(partnerLifeEventsExpenseThisYear),
        propertyDownsizeEquityReleased: Math.round(propertyDownsizeEquityReleasedThisYear),
        mortgagePaymentThisYear: Math.round(mortgagePaymentOutflowThisYear),
        remainingMortgageBalance: Math.round(remainingMortgageBalanceThisYear),
        decumulationLifeEventsSummary: decumulationEventSummaries.join(', '),
        annualTaxReliefTotal: Math.round(
          partnerStillWorking && partnerTaxThisYr
            ? (partnerTaxThisYr.totalPensionTaxRelief + partnerEffectiveLisaBonus)
            : 0
        ),
        statePensionReceived: Math.round(statePensionReceived),
        dbPensionIncomeReceived: Math.round(dbPensionIncomeReceived),
        dbTaxFreeLumpSumReceived: Math.round(dbTaxFreeLumpSumReceived),
        taxableFixedIncomeReceived: Math.round(taxableFixedIncomeReceived),
        taxFreeFixedIncomeReceived: Math.round(taxFreeFixedIncomeReceived),
        pensionDrawdown: Math.round(pensionDrawdown),
        pensionDrawdownTaxFree: Math.round(pensionDrawdownTaxFree),
        pensionDrawdownTaxable: Math.round(pensionDrawdownTaxable),
        annuityIncomeReceived: Math.round(annuityIncomeThisYear),
        annuityCapitalAllocated: Math.round(annuityCapitalAllocatedThisYear),
        annuityPurchasedThisYear: annuityCapitalAllocatedThisYear > 0,
        giltLadderIncomeReceived: Math.round(giltLadderIncomeThisYear),
        giltLadderCapitalAllocated: Math.round(giltLadderCapitalAllocatedThisYear),
        giltLadderPurchasedThisYear: giltLadderCapitalAllocatedThisYear > 0,
        isaDrawdown: Math.round(isaDrawdown),
        cashDrawdown: Math.round(cashDrawdown),
        totalWithdrawalAmount: Math.round(totalWithdrawal),
        taxOnWithdrawal: Math.round(taxOnWithdrawal),
        totalTaxPaid: Math.round(taxOnWithdrawal + transTaxAndNi + partnerWorkingNi + decumSavingsTaxNominal + totalPriGiaTax + totalPartGiaTax + decumAaChargePrimary + decumAaChargePartner + primaryLisaTransferPenaltyThisYear + partnerLisaTransferPenaltyThisYear + primaryLisaDrawPenaltyThisYear + partnerLisaDrawPenaltyThisYear),
        primaryTaxPaid: Math.round(priTaxRetirement + transTaxAndNi + priSavingsTaxNominal + totalPriGiaTax + decumAaChargePrimary + primaryLisaTransferPenaltyThisYear + primaryLisaDrawPenaltyThisYear),
        partnerTaxPaid: Math.round(profile.isCouplePlanning && !partnerDead ? (partEffectiveIncomeTax + partnerWorkingNi + partSavingsTaxNominal + totalPartGiaTax + decumAaChargePartner + partnerLisaTransferPenaltyThisYear + partnerLisaDrawPenaltyThisYear) : 0),
        primaryNetIncome: Math.round(primaryNetRetirementIncomeVal),
        partnerNetIncome: Math.round(partnerNetRetirementIncomeVal),
        savingsInterestTax: Math.round(decumSavingsTaxNominal),
        primarySavingsInterestTax: Math.round(priSavingsTaxNominal),
        partnerSavingsInterestTax: Math.round(partSavingsTaxNominal),
        personalSavingsAllowanceUsed: Math.round(decumPsaUsedNominal),
        netRetirementIncome: netRetirementIncomeNominal,
        purchasingPowerAdjustedIncome: Math.round(purchasingPowerAdjustedIncome),
        targetRetirementIncome: targetRetirementIncomeNominal,
        originalTargetRetirementIncome: originalTargetRetirementIncomeNominal,
        gkSpendingAdjustment: targetRetirementIncomeNominal - originalTargetRetirementIncomeNominal,
        incomeShortfall,
        annualIncomeExcess,
        cumulativeExcessIncome: Math.round(cumulativeExcessIncome),
        incomeRequirementMet,
        potDepleted: totalPot <= 0,
        depletionAge,
        canAccessPension,
        intraYearMinCashSavingsPot: intraYearMinCashSavingsVal,
        openingCashSavingsPot: openingCashSavingsPotThisYear,
        cashSavingsWithdrawalsThisYear: Math.round(cashDrawdown) + Math.max(0, openingCashSavingsPotThisYear - Math.round(cashSavingsPot) - Math.round(cashDrawdown)),
        cashSavingsDepositsThisYear: Math.round(Math.max(0, Math.round(cashSavingsPot) - openingCashSavingsPotThisYear + Math.round(cashDrawdown))),
        ...(primaryTransitionWorkFrac > 0
          ? {
              transitionWorkingFraction: Number(primaryTransitionWorkFrac.toFixed(4)),
              transitionEmploymentGrossPay: Math.round(transGrossPay),
              transitionSalarySacrifice: Math.round(transSalarySac),
              transitionEmploymentTaxAndNi: Math.round(transTaxAndNi),
              transitionEmploymentNetPay: Math.round(transNetTakeHome),
              transitionWorkingLivingSpend: Math.round(transLivingFundedBySalary),
              transitionEmploymentCashSurplus: Math.round(transCashSurplus),
              transitionPensionContributions: Math.round(primaryPensionContribThisYr),
            }
          : {}),
      });
    }

    // Compound property value for the next year
    if (profile.propertyDownsizePlan?.enabled && !hasDownsized) {
      currentPropertyValue *= (1 + (profile.propertyDownsizePlan.expectedAnnualGrowthRate / 100));
    }
  }

  return projections;
}



