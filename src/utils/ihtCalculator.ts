import { UserProfile, YearProjection } from '../types';
import { DEFAULT_IHT_SETTINGS } from './defaultData';
import { getRemainingMortgageAtAge } from './mortgageEngine';

export interface IhtMilestoneResult {
  age: number;
  year: number;
  grossPropertyValue: number;
  outstandingMortgage: number;
  propertyValue: number;
  totalIsaPot: number;
  totalCashGiaPot: number;
  totalGiltPot: number;
  grossNonPensionWealth: number;
  bprExemptionDeduction: number;
  taxableNonPensionWealth: number;
  pensionWealth: number;
  otherAssets: number;
  grossEstateValuation: number;
  netTaxableEstateBeforeAllowances: number;
  baseNrb: number;
  baseRnrb: number;
  totalAllowances: number;
  charityDeduction: number;
  isCharityRateUnlocked: boolean;
  taxableSurplus: number;
  applicableIhtRate: number;
  failedPetTaxLiability: number;
  grossIhtLiability: number;
  insurancePayout: number;
  netIhtLiability: number;
  netPassedToHeirs: number;
  effectiveIhtRate: string;
  cumulativeAnnualGifting: number;
  isSpouseTransfer: boolean;
}

/**
 * Pure Inheritance Tax (IHT) calculator matching IhtEstatePlanningCard.tsx rules:
 * - Spousal exemption (100% when nonPensionBeneficiary === 'spouse' && isCouple; 50% split when 'mixed')
 * - Mortgage deduction via projectionRow.remainingMortgageBalance or getRemainingMortgageAtAge
 * - Downsized home value when propertyDownsizePlan.enabled && age >= downsizeAge (avoids double-counting)
 * - Includes giltLadderPot in non-pension wealth
 * - RNRB capped at net home equity and tapered by £1 per £2 above £2,000,000 gross estate
 * - Business Property Relief (BPR), 10% charity bequest -> 36% IHT rate, life insurance in trust
 * - 7-year PET gift rule with HMRC taper relief
 */
export function calculateIhtAtAge(
  profile: UserProfile,
  projectionRow: YearProjection | undefined,
  age: number
): IhtMilestoneResult {
  const iht = profile.ihtSettings || DEFAULT_IHT_SETTINGS;
  const isCouple = profile.isCouplePlanning ?? false;
  const currentAge = profile.currentAge || 35;
  const targetAge = age;
  const yearsFromNow = Math.max(0, targetAge - currentAge);

  // Property compounding, accounting for downsizing/upsizing if already executed at/before targetAge
  const propGrowthPct = iht.annualPropertyGrowthPercent ?? 3.0;
  const inflationPct = profile.expectedInflationRate ?? 2.5;
  const dsPlan = profile.propertyDownsizePlan;
  let grossPropertyValue: number;
  if (dsPlan?.enabled && targetAge >= (dsPlan.downsizeAge ?? Infinity)) {
    const yearsToDownsize = Math.max(0, dsPlan.downsizeAge - currentAge);
    const yearsAfterDownsize = Math.max(0, targetAge - dsPlan.downsizeAge);
    const newHomeCostAtDownsize =
      (dsPlan.targetNewPropertyCostToday || 0) * Math.pow(1 + inflationPct / 100, yearsToDownsize);
    grossPropertyValue = Math.round(
      newHomeCostAtDownsize * Math.pow(1 + propGrowthPct / 100, yearsAfterDownsize)
    );
  } else {
    grossPropertyValue = Math.round(
      (iht.primaryResidenceValue || 0) * Math.pow(1 + propGrowthPct / 100, yearsFromNow)
    );
  }

  // Adjust property value for any enabled property upsize/downsize decumulation life events executed at/before targetAge
  const propertyEventRegex = /\b(house|home|property|upsize|downsize|right.?size|extension|loft|annexe|flat|cottage|bungalow)\b/i;
  for (const ev of profile.decumulationLifeEvents || []) {
    if (ev.enabled === false || targetAge < ev.age || !propertyEventRegex.test(ev.name || '')) continue;
    // Avoid double-counting if propertyDownsizePlan already replaced the home at the same age
    if (dsPlan?.enabled && ev.age === dsPlan.downsizeAge && ev.type === 'income') continue;
    const yrsToEvent = Math.max(0, ev.age - currentAge);
    const yrsAfterEvent = Math.max(0, targetAge - ev.age);
    const evAmtAtEvent = (ev.amount || 0) * (ev.inflationLinked ? Math.pow(1 + inflationPct / 100, yrsToEvent) : 1);
    const compoundedDelta = Math.round(evAmtAtEvent * Math.pow(1 + propGrowthPct / 100, yrsAfterEvent));
    const isExpenseEvent = (ev.type as string) === 'expense' || (ev.type as string) === 'outflow';
    if (isExpenseEvent) {
      grossPropertyValue += compoundedDelta;
    } else if ((ev.type as string) === 'income' || (ev.type as string) === 'inflow') {
      grossPropertyValue = Math.max(0, grossPropertyValue - compoundedDelta);
    }
  }

  const outstandingMortgage = Math.round(
    projectionRow?.remainingMortgageBalance !== undefined
      ? projectionRow.remainingMortgageBalance
      : getRemainingMortgageAtAge(profile, targetAge)
  );
  const propertyValue = Math.max(0, grossPropertyValue - outstandingMortgage);

  // Non-pension financial assets (ISA, Cash Savings, GIA, Gilt Ladder) at target age
  const totalIsaPot = Math.round(projectionRow?.isaPot || 0);
  const totalCashGiaPot = Math.round(projectionRow?.cashGiaPot || 0);
  const totalGiltPot = Math.round(projectionRow?.giltLadderPot || 0);
  const grossNonPensionWealth = totalIsaPot + totalCashGiaPot + totalGiltPot;

  // Business Property Relief (AIM ISAs / BPR shares)
  const bprAmount = Math.min(grossNonPensionWealth, iht.businessReliefAssets || 0);
  const bprExemptionPct = (iht.businessReliefExemptionPercent ?? 50) / 100;
  const bprExemptionDeduction = Math.round(bprAmount * bprExemptionPct);
  const taxableNonPensionWealth = Math.max(0, grossNonPensionWealth - bprExemptionDeduction);

  // Pension wealth (Workplace + SIPP) at target age
  const pensionWealth = Math.round(projectionRow?.pensionPot || 0);

  // Other taxable physical assets (BTL, vehicles, art)
  const otherAssets = iht.otherTaxableAssets || 0;

  // Beneficiary Spousal Exemption check
  const nonPensionBeneficiary = iht.nonPensionBeneficiary || (isCouple ? 'spouse' : 'descendants');
  const isSpouseTransfer = nonPensionBeneficiary === 'spouse' && isCouple;
  const isMixedBeneficiary = nonPensionBeneficiary === 'mixed' && isCouple;

  // Gross Estate Valuation before deductions & exemptions
  const grossEstateValuation = propertyValue + grossNonPensionWealth + pensionWealth + otherAssets;

  // Non-Pension & Property Taxable Portion
  let taxablePropertyAndAssets = propertyValue + taxableNonPensionWealth + otherAssets;
  if (isSpouseTransfer) {
    taxablePropertyAndAssets = 0;
  } else if (isMixedBeneficiary) {
    taxablePropertyAndAssets = Math.round(taxablePropertyAndAssets * 0.5);
  }

  // Pension inclusion (April 2027 Budget Rule) - Spousal exemption applies to pensions too
  const taxablePensionPortion =
    iht.includePensionsInEstate && !isSpouseTransfer
      ? isMixedBeneficiary
        ? Math.round(pensionWealth * 0.5)
        : pensionWealth
      : 0;

  // Gross Taxable Estate before annual gifting & PETs
  const grossTaxableEstateBeforeGifting = taxablePropertyAndAssets + taxablePensionPortion;

  // Gross Estate for RNRB Tapering (before BPR and Spousal Exemption)
  const grossEstateForTaper =
    propertyValue +
    grossNonPensionWealth +
    otherAssets +
    (iht.includePensionsInEstate ? pensionWealth : 0);

  // Cumulative Annual Gifting Deduction (only applied when annual gifting is explicitly toggled on)
  const retirementAge = profile.targetRetirementAge || 60;
  const giftingYears = Math.max(0, targetAge - retirementAge);
  const cumulativeAnnualGifting = iht.annualGiftingEnabled
    ? (iht.annualGiftingStrategy || 0) * giftingYears
    : 0;

  // Evaluate Potentially Exempt Transfers (PETs) under HMRC 7-Year Rule & Taper Relief
  const petGifts = iht.petGifts || [];
  let failedPetTaxLiability = 0;
  const fullNrb = isCouple ? 650000 : 325000;
  let remainingNrbAfterPets = fullNrb;

  for (const gift of petGifts) {
    const giftAmount = Math.max(0, Number(gift.amount) || 0);
    if (giftAmount <= 0) continue;
    const totalYearsSinceGift = Math.max(0, (Number(gift.yearsAgo) || 0) + yearsFromNow);
    if (totalYearsSinceGift < 7) {
      const nrbUsed = Math.min(remainingNrbAfterPets, giftAmount);
      remainingNrbAfterPets -= nrbUsed;
      const excessAboveNrb = giftAmount - nrbUsed;
      if (excessAboveNrb > 0) {
        let petRate = 0.40;
        if (totalYearsSinceGift >= 6) petRate = 0.08;
        else if (totalYearsSinceGift >= 5) petRate = 0.16;
        else if (totalYearsSinceGift >= 4) petRate = 0.24;
        else if (totalYearsSinceGift >= 3) petRate = 0.32;
        failedPetTaxLiability += Math.round(excessAboveNrb * petRate);
      }
    }
  }

  const netTaxableEstateBeforeAllowances = Math.max(
    0,
    grossTaxableEstateBeforeGifting - cumulativeAnnualGifting
  );

  // Allowances (NRB & RNRB)
  const baseNrb = remainingNrbAfterPets;

  let baseRnrb = 0;
  if (iht.passMainResidenceToDescendants && propertyValue > 0 && !isSpouseTransfer) {
    const statutoryRnrbMax = isCouple ? 350000 : 175000;
    const eligibleResidence = isMixedBeneficiary ? Math.round(propertyValue * 0.5) : propertyValue;
    baseRnrb = Math.min(eligibleResidence, statutoryRnrbMax);

    // HMRC Tapering Rule: RNRB tapers by £1 for every £2 gross estate exceeds £2,000,000
    const taperThreshold = 2000000;
    if (grossEstateForTaper > taperThreshold) {
      const excess = grossEstateForTaper - taperThreshold;
      const reduction = Math.floor(excess / 2);
      baseRnrb = Math.max(0, baseRnrb - reduction);
    }
  }

  const totalAllowances = baseNrb + baseRnrb;

  // Charitable Legacy 10% Rule -> 36% IHT Rate
  const charityPct = iht.charityGiftingPercent || 0;
  const charityDeduction = Math.round(netTaxableEstateBeforeAllowances * (charityPct / 100));
  const baselineAmount = Math.max(0, netTaxableEstateBeforeAllowances - totalAllowances);
  const isCharityRateUnlocked =
    charityPct >= 10 || (baselineAmount > 0 && charityDeduction >= baselineAmount * 0.10);

  // Taxable Surplus above allowances & charity deduction
  const taxableSurplus = Math.max(
    0,
    netTaxableEstateBeforeAllowances - totalAllowances - charityDeduction
  );

  // Applicable IHT Tax Rate (36% if 10%+ to charity, else 40%)
  const applicableIhtRate = isCharityRateUnlocked ? 0.36 : 0.40;
  const grossIhtLiability = Math.round(taxableSurplus * applicableIhtRate) + failedPetTaxLiability;

  // Life Insurance Policy in Trust Offset
  const insurancePayout = iht.lifeInsuranceInTrust || 0;
  const netIhtLiability = Math.max(0, grossIhtLiability - insurancePayout);

  // Net Estate passed to beneficiaries / heirs
  const netPassedToHeirs = Math.max(0, grossEstateValuation - netIhtLiability - charityDeduction);

  // Effective Tax Rate
  const effectiveIhtRate =
    grossEstateValuation > 0 ? ((netIhtLiability / grossEstateValuation) * 100).toFixed(1) : '0.0';

  return {
    age: targetAge,
    year: projectionRow?.year ?? new Date().getFullYear() + yearsFromNow,
    grossPropertyValue,
    outstandingMortgage,
    propertyValue,
    totalIsaPot,
    totalCashGiaPot,
    totalGiltPot,
    grossNonPensionWealth,
    bprExemptionDeduction,
    taxableNonPensionWealth,
    pensionWealth,
    otherAssets,
    grossEstateValuation,
    netTaxableEstateBeforeAllowances,
    baseNrb,
    baseRnrb,
    totalAllowances,
    charityDeduction,
    isCharityRateUnlocked,
    taxableSurplus,
    applicableIhtRate,
    failedPetTaxLiability,
    grossIhtLiability,
    insurancePayout,
    netIhtLiability,
    netPassedToHeirs,
    effectiveIhtRate,
    cumulativeAnnualGifting,
    isSpouseTransfer,
  };
}

export interface SpaSurplusSpendingCheckpoint {
  evalAge: number;
  spaStartAge: number;
  windowEndAge: number;
  windowYears: number;
  isSecondDeathBasis: boolean;
  finalIhtNominal: number;
  finalIhtReal: number;
  spendableIhtSurplusReal: number;
  grossAnnualExtraReal: number;
  netAnnualExtraSpendReal: number;
  estTaxSavedReal: number;
  pensionSharePct: number;
  charityRateAlreadyUnlocked: boolean;
}

/**
 * Evaluates whether an estate has material 2nd-death (or final) IHT exposure (>= £100k nominal)
 * backed by spendable liquid financial wealth, and quantifies how much additional annual spending
 * (in Today's £) could be safely unlocked once State Pensions begin (Ages SPA–85) — conditional
 * on the portfolio being on/above plan at State Pension Age — to convert 52%–67% death-taxed
 * pension/estate surplus into 20%-taxed lifestyle spending or exempt gifts.
 */
export function calculateSpaSurplusSpendingCheckpoint(
  profile: UserProfile,
  projections: YearProjection[],
  preferredEvalAge?: number
): SpaSurplusSpendingCheckpoint | null {
  if (!projections || projections.length === 0) return null;

  const currentAge = profile.currentAge || 35;
  const maxProjAge = projections[projections.length - 1]?.age ?? 95;
  const evalAge = Math.min(maxProjAge, preferredEvalAge ?? (maxProjAge >= 90 ? 90 : maxProjAge));
  const pObj = projections.find((p) => p.age === evalAge) || projections[projections.length - 1];
  if (!pObj) return null;

  const baseRes = calculateIhtAtAge(profile, pObj, evalAge);
  const ihtSettings = profile.ihtSettings || DEFAULT_IHT_SETTINGS;
  const finalRes = baseRes.isSpouseTransfer
    ? calculateIhtAtAge(
        { ...profile, ihtSettings: { ...ihtSettings, nonPensionBeneficiary: 'descendants' } },
        pObj,
        evalAge
      )
    : baseRes;

  if (finalRes.netIhtLiability < 100000 || finalRes.taxableSurplus <= 0) return null;

  const liquidFinancialNominal = finalRes.pensionWealth + finalRes.grossNonPensionWealth;
  const spendableIhtSurplusNominal = Math.min(finalRes.taxableSurplus, liquidFinancialNominal);
  if (spendableIhtSurplusNominal < 50000) return null;

  const infRate = (profile.expectedInflationRate ?? 2.5) / 100;
  const deflator = Math.pow(1 + infRate, Math.max(0, evalAge - currentAge));
  const spendableIhtSurplusReal = Math.round(spendableIhtSurplusNominal / deflator);
  const finalIhtReal = Math.round(finalRes.netIhtLiability / deflator);

  if (spendableIhtSurplusReal < 30000) return null;

  const priSpa = (profile.statePensionAge || 67) + (profile.statePensionDeferralYears || 0);
  const spaStartAge = Math.max(profile.targetRetirementAge || 60, priSpa);
  const windowEndAge = Math.max(spaStartAge + 10, Math.min(85, evalAge));
  const windowYears = Math.max(10, windowEndAge - spaStartAge);

  const pensionShare =
    liquidFinancialNominal > 0 ? Math.min(1, Math.max(0, finalRes.pensionWealth / liquidFinancialNominal)) : 0;
  const effectiveDrawTaxRate = pensionShare * 0.20; // Basic-rate drawdown while alive
  const deathTaxRate =
    finalRes.applicableIhtRate +
    (ihtSettings.includePensionsInEstate ? pensionShare * (1 - finalRes.applicableIhtRate) * 0.20 : 0);

  const grossAnnualExtraReal = Math.round(spendableIhtSurplusReal / windowYears);
  const netAnnualExtraSpendReal = Math.round(grossAnnualExtraReal * (1 - effectiveDrawTaxRate));
  const estTaxSavedReal = Math.max(0, Math.round(spendableIhtSurplusReal * Math.max(0, deathTaxRate - effectiveDrawTaxRate)));

  if (netAnnualExtraSpendReal < 2000) return null;

  return {
    evalAge,
    spaStartAge,
    windowEndAge,
    windowYears,
    isSecondDeathBasis: baseRes.isSpouseTransfer,
    finalIhtNominal: finalRes.netIhtLiability,
    finalIhtReal,
    spendableIhtSurplusReal,
    grossAnnualExtraReal,
    netAnnualExtraSpendReal,
    estTaxSavedReal,
    pensionSharePct: Math.round(pensionShare * 100),
    charityRateAlreadyUnlocked: finalRes.isCharityRateUnlocked,
  };
}
