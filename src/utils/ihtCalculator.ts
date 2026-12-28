import { UserProfile, YearProjection, IhtEstateSettings } from '../types';
import { DEFAULT_IHT_SETTINGS } from './defaultData';
import { getRemainingMortgageAtAge } from './mortgageEngine';
import { getEffectiveDecumulationReturn } from './assetAllocation';
import { getEffectiveRetirementAge } from './dateAgeUtils';
import { getLsdbaLimit, getPartnerLsdbaLimit } from './ukTaxEngine';
import {
  LSDBA_STANDARD_LIMIT,
  BPR_STANDARD_CAP_INDIVIDUAL,
  BPR_STANDARD_CAP_COUPLE,
  BPR_EXCESS_RELIEF_RATE,
  BPR_AIM_RELIEF_RATE,
} from '../config/ukTaxRates';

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
  rnrbTaperLoss: number;
  rnrbStatusLabel: string;
  totalAllowances: number;
  charityDeduction: number;
  isCharityRateUnlocked: boolean;
  taxableSurplus: number;
  applicableIhtRate: number;
  failedPetTaxLiability: number;
  grossIhtLiability: number;
  insurancePayout: number;
  netIhtLiability: number;
  post75BeneficiaryIncomeTax: number;
  lsdbaRemaining?: number;
  pre75LumpSumExcessTax?: number;
  clawedBackAnnualGifting?: number;
  netPassedToHeirs: number;
  netPassedToHeirsAfterPensionTax: number;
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
  const iht: IhtEstateSettings = profile.ihtSettings || DEFAULT_IHT_SETTINGS;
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
    const basePropertyVal =
      (iht.primaryResidenceValue && iht.primaryResidenceValue > 0)
        ? iht.primaryResidenceValue
        : (profile.mortgage?.enabled ? (profile.mortgage.propertyValue || 0) : 0);
    grossPropertyValue = Math.round(
      basePropertyVal * Math.pow(1 + propGrowthPct / 100, yearsFromNow)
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
  const excessMortgageDebt = Math.max(0, outstandingMortgage - grossPropertyValue);

  // Non-pension financial assets (ISA, Cash Savings, GIA, Gilt Ladder) at target age
  const totalIsaPot = Math.round(projectionRow?.isaPot || 0);
  const totalCashGiaPot = Math.round(projectionRow?.cashGiaPot || 0);
  const totalGiltPot = Math.round(projectionRow?.giltLadderPot || 0);
  const grossNonPensionWealth = totalIsaPot + totalCashGiaPot + totalGiltPot;

  // Pension wealth (Workplace + SIPP) at target age
  const pensionWealth = Math.round(projectionRow?.pensionPot || 0);

  // Other taxable physical assets (BTL, vehicles, art)
  const otherAssets = iht.otherTaxableAssets || 0;

  // Post-6 April 2026 Business Property Relief (BPR) Statutory Cap:
  // - Unlisted qualifying BPR assets (businessReliefAssets): 100% relief up to £2.5m individual
  //   (£5.0m combined transferable couple cap), and 50% relief on any excess above the cap.
  //   Respects explicit user-set businessReliefExemptionPercent < 100 (e.g. 50%).
  // - AIM-listed shares (businessReliefAimAssets): flat 50% relief outside the £2.5m/£5.0m cap.
  const bprEligiblePool = grossNonPensionWealth + otherAssets;
  const unlistedBprAssets = Math.min(bprEligiblePool, Math.max(0, iht.businessReliefAssets || 0));
  const remainingPoolForAim = Math.max(0, bprEligiblePool - unlistedBprAssets);
  const aimBprAssets = Math.min(remainingPoolForAim, Math.max(0, iht.businessReliefAimAssets || 0));

  const bprAllowanceCap = isCouple ? BPR_STANDARD_CAP_COUPLE : BPR_STANDARD_CAP_INDIVIDUAL;
  const withinCapRate =
    iht.businessReliefExemptionPercent !== undefined && iht.businessReliefExemptionPercent < 100
      ? Math.max(0, iht.businessReliefExemptionPercent) / 100
      : 1.0;
  const unlistedWithinCap = Math.min(unlistedBprAssets, bprAllowanceCap);
  const unlistedExcess = Math.max(0, unlistedBprAssets - bprAllowanceCap);
  const unlistedBprDeduction =
    unlistedWithinCap * withinCapRate + unlistedExcess * Math.min(withinCapRate, BPR_EXCESS_RELIEF_RATE);
  const aimBprDeduction = aimBprAssets * BPR_AIM_RELIEF_RATE;
  const bprExemptionDeduction = Math.round(unlistedBprDeduction + aimBprDeduction);

  const bprAgainstFinancial = Math.min(grossNonPensionWealth, bprExemptionDeduction);
  const bprAgainstOther = Math.max(0, bprExemptionDeduction - bprAgainstFinancial);
  const taxableNonPensionWealth = Math.max(0, grossNonPensionWealth - bprAgainstFinancial);
  const taxableOtherAssets = Math.max(0, otherAssets - bprAgainstOther);

  // Beneficiary Spousal Exemption check
  const nonPensionBeneficiary = iht.nonPensionBeneficiary || (isCouple ? 'spouse' : 'descendants');
  const isSpouseTransfer = nonPensionBeneficiary === 'spouse' && isCouple;
  const isMixedBeneficiary = nonPensionBeneficiary === 'mixed' && isCouple;

  // Gross Estate Valuation before deductions & exemptions (net of any excess mortgage debt above property value)
  const grossEstateValuation = Math.max(0, propertyValue + grossNonPensionWealth + pensionWealth + otherAssets - excessMortgageDebt);

  // Non-Pension & Property Taxable Portion
  let taxablePropertyAndAssets = Math.max(0, propertyValue + taxableNonPensionWealth + taxableOtherAssets - excessMortgageDebt);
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

  // Cumulative Annual Gifting Deduction (only applied when annual gifting is explicitly toggled on)
  // IHTA 1984 s.19 (£3,000/yr single / £6,000/yr couple) & s.21 (100% exempt if normal expenditure out of income).
  // Any annual gifting ABOVE the annual exemption (when not s.21) in the final 7 years before death
  // is clawed back into the taxable estate as failed PETs.
  const retirementAge = getEffectiveRetirementAge(profile, false);
  const giftingYears = Math.max(0, targetAge - retirementAge);
  const annualGiftAmount = iht.annualGiftingEnabled ? Math.max(0, iht.annualGiftingStrategy || 0) : 0;
  const cumulativeAnnualGifting = annualGiftAmount * giftingYears;

  const annualExemptAllowance = iht.annualGiftingIsNormalExpenditure
    ? annualGiftAmount
    : (isCouple ? 6000 : 3000);
  const annualNonExemptExcess = Math.max(0, annualGiftAmount - annualExemptAllowance);
  const recentClawbackYears = annualNonExemptExcess > 0 ? Math.min(7, giftingYears) : 0;
  const clawedBackAnnualGifting = Math.round(annualNonExemptExcess * recentClawbackYears);

  // Gross Estate for RNRB Tapering (before BPR and Spousal Exemption, net of cumulative annual gifting & excess debt)
  const grossEstateForTaper = Math.max(
    0,
    propertyValue +
      grossNonPensionWealth +
      otherAssets +
      (iht.includePensionsInEstate ? pensionWealth : 0) -
      excessMortgageDebt -
      cumulativeAnnualGifting
  );

  // Evaluate Potentially Exempt Transfers (PETs) under HMRC 7-Year Rule & Taper Relief
  // - Individual gifts use a single £325,000 NRB by default; only explicitly marked `isJointGift: true` (couple)
  //   splits 50/50 across both spouses' £325,000 NRBs (£650,000 combined).
  // - Non-exempt annual gifts from the final 7 years before death are appended as failed PETs.
  // - HMRC requires applying NRB chronologically (oldest gift first -> highest totalYearsSinceGift first).
  interface EffectivePet {
    amount: number;
    totalYearsSinceGift: number;
    isJointGift: boolean;
  }

  const allPets: EffectivePet[] = [];
  for (const gift of iht.petGifts || []) {
    const giftAmount = Math.max(0, Number(gift.amount) || 0);
    if (giftAmount <= 0) continue;
    const totalYearsSinceGift = Math.max(0, (Number(gift.yearsAgo) || 0) + yearsFromNow);
    if (totalYearsSinceGift < 7) {
      allPets.push({
        amount: giftAmount,
        totalYearsSinceGift,
        isJointGift: Boolean(gift.isJointGift && isCouple),
      });
    }
  }

  // Claw back excess annual gifts from the final 7 years before death (at 0..6 years prior to death)
  for (let yrBeforeDeath = 0; yrBeforeDeath < recentClawbackYears; yrBeforeDeath++) {
    allPets.push({
      amount: annualNonExemptExcess,
      totalYearsSinceGift: yrBeforeDeath,
      isJointGift: isCouple,
    });
  }

  allPets.sort((a, b) => b.totalYearsSinceGift - a.totalYearsSinceGift);

  let failedPetTaxLiability = 0;
  let primaryNrbRemaining = 325000;
  let partnerNrbRemaining = isCouple ? 325000 : 0;

  const getPetTaperRate = (totalYrs: number): number => {
    if (totalYrs >= 6) return 0.08;
    if (totalYrs >= 5) return 0.16;
    if (totalYrs >= 4) return 0.24;
    if (totalYrs >= 3) return 0.32;
    return 0.40;
  };

  for (const pet of allPets) {
    const petRate = getPetTaperRate(pet.totalYearsSinceGift);
    if (pet.isJointGift && isCouple) {
      // Joint 50/50 gift: each spouse applies their own £325,000 NRB to their half
      const half = pet.amount / 2;
      const priUsed = Math.min(primaryNrbRemaining, half);
      primaryNrbRemaining -= priUsed;
      const partUsed = Math.min(partnerNrbRemaining, half);
      partnerNrbRemaining -= partUsed;
      const excessAboveNrb = (half - priUsed) + (half - partUsed);
      if (excessAboveNrb > 0) {
        failedPetTaxLiability += Math.round(excessAboveNrb * petRate);
      }
    } else {
      // Individual gift: strictly limited to a single £325,000 NRB even for couples
      const nrbUsed = Math.min(primaryNrbRemaining, pet.amount);
      primaryNrbRemaining -= nrbUsed;
      const excessAboveNrb = pet.amount - nrbUsed;
      if (excessAboveNrb > 0) {
        failedPetTaxLiability += Math.round(excessAboveNrb * petRate);
      }
    }
  }

  const netTaxableEstateBeforeAllowances = Math.max(
    0,
    grossTaxableEstateBeforeGifting - cumulativeAnnualGifting
  );

  // Allowances (NRB & RNRB)
  const baseNrb = primaryNrbRemaining + partnerNrbRemaining;

  let baseRnrb = 0;
  let rnrbTaperLoss = 0;
  let rnrbStatusLabel = 'Full RNRB';
  if (!iht.passMainResidenceToDescendants) {
    rnrbTaperLoss = 0;
    rnrbStatusLabel = 'N/A (No Direct Descendants)';
  } else if (isSpouseTransfer) {
    rnrbTaperLoss = 0;
    rnrbStatusLabel = 'Deferred (Spousal Exemption)';
  } else {
    const statutoryRnrbMax = isCouple ? 350000 : 175000;
    const eligibleResidence = isMixedBeneficiary ? Math.round(propertyValue * 0.5) : propertyValue;
    const unTaperedRnrb = propertyValue > 0 ? Math.min(eligibleResidence, statutoryRnrbMax) : 0;
    baseRnrb = unTaperedRnrb;

    // HMRC Tapering Rule: RNRB tapers by £1 for every £2 gross estate exceeds £2,000,000
    const taperThreshold = 2000000;
    if (baseRnrb > 0 && grossEstateForTaper > taperThreshold) {
      const excess = grossEstateForTaper - taperThreshold;
      const reduction = Math.floor(excess / 2);
      baseRnrb = Math.max(0, baseRnrb - reduction);
    }

    rnrbTaperLoss = Math.max(0, unTaperedRnrb - baseRnrb);
    if (baseRnrb === 0 && rnrbTaperLoss > 0) {
      rnrbStatusLabel = isCouple ? '£0 (Fully Tapered >£2.7m)' : '£0 (Fully Tapered >£2.35m)';
    } else if (rnrbTaperLoss > 0) {
      rnrbStatusLabel = `Tapered (-£${Math.round(rnrbTaperLoss / 1000)}k)`;
    } else if (propertyValue <= 0) {
      rnrbStatusLabel = '£0 (No Main Residence)';
    } else {
      rnrbStatusLabel = 'Full RNRB';
    }
  }

  const totalAllowances = baseNrb + baseRnrb;

  // Charitable Legacy 10% Rule -> 36% IHT Rate (IHTA 1984 Sch 1A: baseline deducts NRB only, not RNRB)
  const charityPct = iht.charityGiftingPercent || 0;
  const charityDeduction = Math.round(netTaxableEstateBeforeAllowances * (charityPct / 100));
  const baselineAmount = Math.max(0, netTaxableEstateBeforeAllowances - baseNrb);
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

  // Post-75 Beneficiary Income Tax on unused DC pension pots (non-spouse death at Age >= 75)
  // Under post-April 2027 rules, unused pensions suffer IHT (if in estate) and beneficiaries pay marginal Income Tax on the remainder
  // Configurable beneficiary tax rate (0.20 / 0.40 / 0.45 -> 52% / 64% / 67% combined IHT + Income Tax drag).
  const beneficiaryTaxRate = iht.post75BeneficiaryTaxRate ?? 0.20;
  let post75BeneficiaryIncomeTax = 0;
  if (targetAge >= 75 && !isSpouseTransfer && pensionWealth > 0) {
    const pensionFractionOfTaxable =
      netTaxableEstateBeforeAllowances > 0 && taxablePensionPortion > 0
        ? Math.min(1, taxablePensionPortion / netTaxableEstateBeforeAllowances)
        : 0;
    const ihtAttributedToPension = Math.round(netIhtLiability * pensionFractionOfTaxable);
    const survivingPensionForHeirs = Math.max(0, (isMixedBeneficiary ? Math.round(pensionWealth * 0.5) : pensionWealth) - ihtAttributedToPension);
    post75BeneficiaryIncomeTax = Math.round(survivingPensionForHeirs * beneficiaryTaxRate);
  }

  // FA 2004 s.637R / HMRC PTM174300: Lump Sum & Death Benefit Allowance (LSDBA, standard £1,073,100)
  // Pre-75 death lump sums exceeding remaining LSDBA incur Income Tax at beneficiary's marginal rate.
  // (Designating to Beneficiary Flexi-Access Drawdown avoids LSDBA testing under ITEPA 2003 s.579CZA.)
  const defaultLsdba = isCouple
    ? (getLsdbaLimit(profile) || LSDBA_STANDARD_LIMIT) + (getPartnerLsdbaLimit(profile) || LSDBA_STANDARD_LIMIT)
    : (getLsdbaLimit(profile) || LSDBA_STANDARD_LIMIT);
  const lsdbaRemaining =
    projectionRow?.totalLsdbaRemaining !== undefined
      ? Math.max(0, Math.round(projectionRow.totalLsdbaRemaining))
      : defaultLsdba;
  const pre75LumpSumExcessTax =
    targetAge < 75 && pensionWealth > lsdbaRemaining
      ? Math.round((pensionWealth - lsdbaRemaining) * beneficiaryTaxRate)
      : 0;

  // Net Estate passed to beneficiaries / heirs
  const netPassedToHeirs = Math.max(0, grossEstateValuation - netIhtLiability - charityDeduction);
  const netPassedToHeirsAfterPensionTax = Math.max(0, netPassedToHeirs - post75BeneficiaryIncomeTax);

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
    rnrbTaperLoss,
    rnrbStatusLabel,
    totalAllowances,
    charityDeduction,
    isCharityRateUnlocked,
    taxableSurplus,
    applicableIhtRate,
    failedPetTaxLiability,
    grossIhtLiability,
    insurancePayout,
    netIhtLiability,
    post75BeneficiaryIncomeTax,
    lsdbaRemaining,
    pre75LumpSumExcessTax,
    clawedBackAnnualGifting,
    netPassedToHeirs,
    netPassedToHeirsAfterPensionTax,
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
  wasBasicBandCapped: boolean;
}

/**
 * Evaluates whether an estate has material 2nd-death (or final) IHT exposure (>= £100k nominal)
 * backed by truly unspent terminal liquid financial wealth at the end of the planning horizon
 * (so Ages 90–100 are fully funded first). Quantifies sustainable extra annual spending
 * (in Today's £) across Ages SPA–85 using a present-value real compounding annuity factor
 * (accounting for forgone real returns between SPA and horizon) and capping pension draws
 * within remaining 20% basic-rate tax band headroom (with a safety margin for frozen HMRC bands).
 */
export function calculateSpaSurplusSpendingCheckpoint(
  profile: UserProfile,
  projections: YearProjection[],
  preferredEvalAge?: number
): SpaSurplusSpendingCheckpoint | null {
  if (!projections || projections.length === 0) return null;

  const currentAge = profile.currentAge || 35;
  const maxProjAge = projections[projections.length - 1]?.age ?? 95;
  // Evaluate at horizon end (e.g. Age 100) so late-life spending (Ages 90–100) is fully funded first
  const evalAge = Math.min(maxProjAge, preferredEvalAge ?? maxProjAge);
  const pObj = projections.find((p) => p.age === evalAge) || projections[projections.length - 1];
  if (!pObj) return null;

  const baseRes = calculateIhtAtAge(profile, pObj, evalAge);
  const ihtSettings: IhtEstateSettings = profile.ihtSettings || DEFAULT_IHT_SETTINGS;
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
  const spaStartAge = Math.max(getEffectiveRetirementAge(profile, false), priSpa);
  const windowEndAge = Math.max(spaStartAge + 10, Math.min(85, evalAge));
  const windowYears = Math.max(10, windowEndAge - spaStartAge);

  // Discount terminal surplus for lost real compounding across Ages spaStartAge -> windowEndAge -> evalAge:
  // FV(evalAge) = G * [((1 + r)^n - 1) / r] * (1 + r)^m  =>  G = TerminalSurplus / fvFactor
  const decumNomPct = getEffectiveDecumulationReturn(
    profile.postRetirementReturn ?? profile.expectedInvestmentReturn ?? 6.0,
    profile.assetAllocationSplit,
    profile.investmentFees
  );
  const rawRealReturn = (1 + decumNomPct / 100) / Math.max(1e-6, 1 + infRate) - 1;
  const rReal = Math.max(0.005, Math.min(0.06, rawRealReturn));
  const postWindowYears = Math.max(0, evalAge - windowEndAge);
  const fvFactor =
    rReal > 0.0001
      ? ((Math.pow(1 + rReal, windowYears) - 1) / rReal) * Math.pow(1 + rReal, postWindowYears)
      : windowYears;

  const pensionShare =
    liquidFinancialNominal > 0 ? Math.min(1, Math.max(0, finalRes.pensionWealth / liquidFinancialNominal)) : 0;
  const effectiveDrawTaxRate = pensionShare * 0.20; // Basic-rate drawdown while alive
  const beneficiaryRate = ihtSettings.post75BeneficiaryTaxRate ?? 0.20;
  const deathTaxRate =
    finalRes.applicableIhtRate +
    (ihtSettings.includePensionsInEstate ? pensionShare * (1 - finalRes.applicableIhtRate) * beneficiaryRate : 0);

  let grossAnnualExtraReal = Math.round(spendableIhtSurplusReal / Math.max(1, fvFactor));

  // Cap extra gross taxable pension draw within remaining 20% Basic Rate band headroom (with 15% safety margin
  // for frozen HMRC thresholds / Widow's Tax Trap) so we never recommend triggering the 40% tax cliff.
  const isCouple = Boolean(profile.isCouplePlanning);
  const spaRow =
    projections.find((p) => p.age === spaStartAge + 1) ||
    projections.find((p) => p.age === spaStartAge);
  let wasBasicBandCapped = false;
  if (spaRow && pensionShare > 0.1) {
    const spaDeflator = Math.pow(1 + infRate, Math.max(0, spaRow.age - currentAge));
    const existingTaxableReal =
      ((spaRow.statePensionReceived || 0) +
        (spaRow.dbPensionIncomeReceived || 0) +
        (spaRow.annuityIncomeReceived || 0) +
        (spaRow.taxableFixedIncomeReceived || 0) +
        (spaRow.pensionDrawdownTaxable || (spaRow.pensionDrawdown || 0) * 0.75)) /
      Math.max(1, spaDeflator);
    const priBasicCeiling = profile.taxRegion === 'scotland' ? 43662 : 50270;
    const partBasicCeiling = (profile.partnerTaxRegion ?? profile.taxRegion) === 'scotland' ? 43662 : 50270;
    const householdBasicCeiling = isCouple ? (priBasicCeiling + partBasicCeiling) : priBasicCeiling;
    // Leave 15% headroom margin for frozen tax bands / 1st-death Widow's Tax Trap
    const safeBasicHeadroomReal = Math.max(0, (householdBasicCeiling - existingTaxableReal) * 0.85);
    const maxGrossBeforeCliff = Math.round(safeBasicHeadroomReal / Math.max(0.25, pensionShare));
    if (grossAnnualExtraReal > maxGrossBeforeCliff && maxGrossBeforeCliff >= 3000) {
      grossAnnualExtraReal = maxGrossBeforeCliff;
      wasBasicBandCapped = true;
    }
  }

  const netAnnualExtraSpendReal = Math.round(grossAnnualExtraReal * (1 - effectiveDrawTaxRate));
  // Tax arbitrage saved applies only to the actual cumulative real capital drawn down across the window
  const actualRealDrawnCapital = Math.min(spendableIhtSurplusReal, Math.round(grossAnnualExtraReal * fvFactor));
  const estTaxSavedReal = Math.max(
    0,
    Math.round(actualRealDrawnCapital * Math.max(0, deathTaxRate - effectiveDrawTaxRate))
  );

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
    wasBasicBandCapped,
  };
}

export interface IhtStrategyTradeoffRow {
  id: 'baseline' | 'annual_gifting' | 'post_spa_drawdown_pets';
  strategy: string;
  grossEstate: number;
  totalAllowances: number;
  ihtLiability: number;
  post75PensionTax: number;
  totalDeathTaxes: number;
  netEstateToHeirs: number;
  taxSavedVsBaseline: number;
}

function resolveProjectionEndAge(profile: UserProfile): number {
  const raw =
    Number(
      profile.monteCarloParams?.maxAge ??
        (profile.maximizedSpendConfig?.targetEndAge || profile.lifeExpectancyAge || 95)
    ) || 95;
  const minAge = (Number(profile.currentAge) || 0) + 1;
  return Math.max(minAge, Math.min(100, Math.floor(raw)));
}

/**
 * Evaluates 2nd-death (descendants) IHT & post-75 pension tax exposure at evalAge (defaulting to
 * projection horizon end, e.g. Age 100) across 3 comparable strategies:
 * 1. Baseline (Current Plan)
 * 2. Annual Exempt Gifting (£6k/yr Couple / £3k/yr Single)
 * 3. Post-SPA 20%-Band Drawdown / PETs (Ages SPA–85)
 */
export function computeIhtStrategyTradeoffs(
  profile: UserProfile,
  projections: YearProjection[],
  evalAge?: number
): IhtStrategyTradeoffRow[] {
  if (!projections || projections.length === 0) return [];

  const maxProjAge = projections[projections.length - 1]?.age ?? resolveProjectionEndAge(profile);
  const resolvedEvalAge = Math.min(maxProjAge, evalAge ?? resolveProjectionEndAge(profile));
  const pObj = projections.find((p) => p.age === resolvedEvalAge) || projections[projections.length - 1];
  if (!pObj) return [];

  const iht: IhtEstateSettings = profile.ihtSettings || DEFAULT_IHT_SETTINGS;
  const isCouple = Boolean(profile.isCouplePlanning);
  const secondDeathProfile: UserProfile = {
    ...profile,
    ihtSettings: {
      ...iht,
      nonPensionBeneficiary: 'descendants',
    },
  };

  // 1. Baseline (Current Plan)
  const baselineRes = calculateIhtAtAge(secondDeathProfile, pObj, resolvedEvalAge);
  const baselineTotalDeathTaxes = baselineRes.netIhtLiability + baselineRes.post75BeneficiaryIncomeTax;

  const baselineRow: IhtStrategyTradeoffRow = {
    id: 'baseline',
    strategy: 'Baseline (Current Plan)',
    grossEstate: baselineRes.grossEstateValuation,
    totalAllowances: baselineRes.totalAllowances,
    ihtLiability: baselineRes.netIhtLiability,
    post75PensionTax: baselineRes.post75BeneficiaryIncomeTax,
    totalDeathTaxes: baselineTotalDeathTaxes,
    netEstateToHeirs: baselineRes.netPassedToHeirsAfterPensionTax,
    taxSavedVsBaseline: 0,
  };

  // 2. Annual Exempt Gifting (£6k/yr Couple / £3k/yr Single)
  const exemptAnnual = isCouple ? 6000 : 3000;
  const giftingProfile: UserProfile = {
    ...secondDeathProfile,
    ihtSettings: {
      ...secondDeathProfile.ihtSettings!,
      annualGiftingEnabled: true,
      annualGiftingStrategy: exemptAnnual,
    },
  };
  const giftingRes = calculateIhtAtAge(giftingProfile, pObj, resolvedEvalAge);
  const giftingTotalDeathTaxes = giftingRes.netIhtLiability + giftingRes.post75BeneficiaryIncomeTax;
  const giftingRow: IhtStrategyTradeoffRow = {
    id: 'annual_gifting',
    strategy: isCouple ? 'Annual Exempt Gifting (£6k/yr Couple)' : 'Annual Exempt Gifting (£3k/yr Single)',
    grossEstate: Math.max(0, giftingRes.grossEstateValuation - giftingRes.cumulativeAnnualGifting),
    totalAllowances: giftingRes.totalAllowances,
    ihtLiability: giftingRes.netIhtLiability,
    post75PensionTax: giftingRes.post75BeneficiaryIncomeTax,
    totalDeathTaxes: giftingTotalDeathTaxes,
    netEstateToHeirs: giftingRes.netPassedToHeirsAfterPensionTax,
    taxSavedVsBaseline: baselineTotalDeathTaxes - giftingTotalDeathTaxes,
  };

  // 3. Post-SPA 20%-Band Drawdown / PETs (Ages SPA–85)
  const spaCheckpoint = calculateSpaSurplusSpendingCheckpoint(profile, projections, resolvedEvalAge);
  const defaultSpaAge = (profile.statePensionAge || 67) + (profile.statePensionDeferralYears || 0);
  const windowLabel = spaCheckpoint
    ? `Ages ${spaCheckpoint.spaStartAge}–${spaCheckpoint.windowEndAge}`
    : `Ages ${defaultSpaAge}–${Math.min(85, resolvedEvalAge)}`;

  let drawdownRes = baselineRes;
  if (spaCheckpoint) {
    const currentAge = profile.currentAge || 35;
    const infRate = (profile.expectedInflationRate ?? 2.5) / 100;
    const deflator = Math.pow(1 + infRate, Math.max(0, resolvedEvalAge - currentAge));
    const decumNomPct = getEffectiveDecumulationReturn(
      profile.postRetirementReturn ?? profile.expectedInvestmentReturn ?? 6.0,
      profile.assetAllocationSplit,
      profile.investmentFees
    );
    const rawRealReturn = (1 + decumNomPct / 100) / Math.max(1e-6, 1 + infRate) - 1;
    const rReal = Math.max(0.005, Math.min(0.06, rawRealReturn));
    const postWindowYears = Math.max(0, spaCheckpoint.evalAge - spaCheckpoint.windowEndAge);
    const fvFactor =
      rReal > 0.0001
        ? ((Math.pow(1 + rReal, spaCheckpoint.windowYears) - 1) / rReal) * Math.pow(1 + rReal, postWindowYears)
        : spaCheckpoint.windowYears;
    const drawnTerminalReal = Math.min(
      spaCheckpoint.spendableIhtSurplusReal,
      Math.round(spaCheckpoint.grossAnnualExtraReal * fvFactor)
    );
    const nominalReduction = Math.round(drawnTerminalReal * deflator);
    const pensionPotNominal = Math.round(pObj.pensionPot || 0);
    const pensionReductionNominal = Math.min(pensionPotNominal, Math.max(0, nominalReduction));

    if (pensionReductionNominal > 0) {
      const reducedProjectionRow: YearProjection = {
        ...pObj,
        pensionPot: Math.max(0, pensionPotNominal - pensionReductionNominal),
      };
      drawdownRes = calculateIhtAtAge(secondDeathProfile, reducedProjectionRow, resolvedEvalAge);
    }
  }

  const drawdownTotalDeathTaxes = drawdownRes.netIhtLiability + drawdownRes.post75BeneficiaryIncomeTax;
  const drawdownRow: IhtStrategyTradeoffRow = {
    id: 'post_spa_drawdown_pets',
    strategy: `Post-SPA 20%-Band Drawdown / PETs (${windowLabel})`,
    grossEstate: drawdownRes.grossEstateValuation,
    totalAllowances: drawdownRes.totalAllowances,
    ihtLiability: drawdownRes.netIhtLiability,
    post75PensionTax: drawdownRes.post75BeneficiaryIncomeTax,
    totalDeathTaxes: drawdownTotalDeathTaxes,
    netEstateToHeirs: drawdownRes.netPassedToHeirsAfterPensionTax,
    taxSavedVsBaseline: Math.max(0, baselineTotalDeathTaxes - drawdownTotalDeathTaxes),
  };

  return [baselineRow, giftingRow, drawdownRow];
}
