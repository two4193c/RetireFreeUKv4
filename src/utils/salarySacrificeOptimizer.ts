import { computeIncomeTaxOnAmount, calculateStandardNI } from './ukTaxEngine';
import { EMPLOYER_NI_RATE, PENSION_ANNUAL_ALLOWANCE } from '../config/ukTaxRates';
import { UserProfile, InvestmentPots } from '../types';

export interface PlanContributionsInfo {
  employeeWorkplaceAnnual: number;
  employerWorkplaceAnnual: number;
  employeeWorkplaceMonthly: number;
  employerWorkplaceMonthly: number;
  employeePercentOfSalary: number;
  employerPercentOfSalary: number;
  sippAnnual: number;
  totalPensionAnnual: number;
  hasWorkplaceContributions: boolean;
  sourceDescription: string;
}

export interface SalarySacrificeInput {
  salary: number;
  sacrificeAmount: number;
  isScottish?: boolean;
  employerNiRate?: number; // e.g. 0.138 or 0.150
  employerPassThroughPercent?: number; // 0 to 100
  claimChildBenefit?: boolean;
  childBenefitChildren?: number;
  yearsToRetirement?: number;
  expectedReturn?: number; // percentage, e.g. 6.5
  currentPlanSacrifice?: number; // detected from user plan contributions
}

export interface ChildBenefitDetails {
  annualGrossBenefit: number;
  clawbackPercent: number; // 0 to 100
  clawbackTaxCharge: number;
  netBenefitRetained: number;
}

export interface ScenarioBreakdown {
  label: string;
  contractualSalary: number;
  adjustedNetIncome: number;
  incomeTax: number;
  employeeNi: number;
  childBenefitRetained: number;
  netTakeHomePay: number;
  employeePensionAdded: number;
  employerRebateAdded: number;
  totalPensionAdded: number;
  netCostToEmployee: number; // reduction in net take-home compared to baseline
  effectiveCostPer100InPension: number; // £ cost to net take home for every £100 in pension
}

export interface TrapOptimization {
  id: 'pa_taper' | 'child_benefit' | 'higher_rate' | 'annual_allowance' | 'current_plan';
  title: string;
  badge: string;
  description: string;
  recommendedSacrifice: number;
  targetSalary: number;
  marginalRateSavedPercent: number;
  annualNetSaving: number;
  isApplicable: boolean;
}

export interface YearlyAccumulationProjection {
  year: number;
  age: number;
  rasPotBalance: number;
  smartPotBalance: number;
  extraPotFromSmart: number;
  cumulativeEmployeeNiSaved: number;
  cumulativeEmployerBonusContributed: number;
}

export interface SalarySacrificeResult {
  baseline: ScenarioBreakdown;
  reliefAtSource: ScenarioBreakdown;
  salarySacrifice: ScenarioBreakdown;
  // Advantage of Salary Sacrifice with Pass-Through over Relief at Source
  advantagesOverRas: {
    employeeNiSavedAnnual: number;
    employeeNiSavedMonthly: number;
    employerBonusAnnual: number;
    employerBonusMonthly: number;
    totalAnnualAdvantage: number;
    totalMonthlyAdvantage: number;
    immediateRoiPercent: number; // (TotalPensionAdded - NetCost) / NetCost * 100
    rasImmediateRoiPercent: number;
  };
  // Marginal rates at the current salary level
  marginalRates: {
    incomeTaxRatePercent: number;
    employeeNiRatePercent: number;
    hicbcClawbackRatePercent: number;
    totalMarginalRatePercent: number;
    isInPaTaper: boolean;
    isInHicbcTaper: boolean;
  };
  // Presets and trap busters
  trapOptimizations: TrapOptimization[];
  // Compound projections until retirement
  compoundProjection: {
    yearsToRetirement: number;
    rasFinalPot: number;
    smartFinalPot: number;
    extraRetirementWealth: number;
    totalEmployeeNiSaved: number;
    totalEmployerBonusInvested: number;
    yearlyBreakdown: YearlyAccumulationProjection[];
  };
  // Alerts and warnings
  warnings: string[];
}

/**
 * Weekly rates for UK Child Benefit (2026/27):
 * 1st child: £27.05/week (£1,406.60/yr)
 * Each additional child: £17.90/week (£930.80/yr)
 */
export const CB_FIRST_CHILD_ANNUAL = 27.05 * 52; // 1406.60
export const CB_ADDITIONAL_CHILD_ANNUAL = 17.90 * 52; // 930.80
export const HICBC_LOWER_THRESHOLD = 60_000;
export const HICBC_UPPER_THRESHOLD = 80_000;
export const NMW_ESTIMATED_ANNUAL = 23_810; // ~37.5 hrs/wk at £12.21/hr (April 2025 NMW)

/**
 * Calculates statutory Child Benefit entitlement and HICBC clawback.
 */
export function calculateChildBenefitDetails(
  adjustedNetIncome: number,
  childrenCount: number
): ChildBenefitDetails {
  if (childrenCount <= 0) {
    return {
      annualGrossBenefit: 0,
      clawbackPercent: 0,
      clawbackTaxCharge: 0,
      netBenefitRetained: 0,
    };
  }

  const annualGrossBenefit =
    CB_FIRST_CHILD_ANNUAL + Math.max(0, childrenCount - 1) * CB_ADDITIONAL_CHILD_ANNUAL;

  if (adjustedNetIncome <= HICBC_LOWER_THRESHOLD) {
    return {
      annualGrossBenefit,
      clawbackPercent: 0,
      clawbackTaxCharge: 0,
      netBenefitRetained: annualGrossBenefit,
    };
  }

  // Statutory HICBC: 1% clawback for each complete £200 over £60,000, 100% at £80,000+
  // Statutory charge is rounded down to the nearest whole pound.
  const excess = adjustedNetIncome - HICBC_LOWER_THRESHOLD;
  const clawbackPercent = Math.min(100, Math.floor(excess / 200));
  const clawbackTaxCharge = Math.floor((annualGrossBenefit * clawbackPercent) / 100);
  const netBenefitRetained = Math.max(0, annualGrossBenefit - clawbackTaxCharge);

  return {
    annualGrossBenefit,
    clawbackPercent,
    clawbackTaxCharge,
    netBenefitRetained,
  };
}

/**
 * Calculates current marginal tax, NI, and HICBC rates on the next £1 earned or sacrificed.
 */
export function calculateMarginalRates(
  salary: number,
  isScottish: boolean = false,
  claimChildBenefit: boolean = false,
  childrenCount: number = 0
): {
  incomeTaxRatePercent: number;
  employeeNiRatePercent: number;
  hicbcClawbackRatePercent: number;
  totalMarginalRatePercent: number;
  isInPaTaper: boolean;
  isInHicbcTaper: boolean;
} {
  if (salary <= 0) {
    return {
      incomeTaxRatePercent: 0,
      employeeNiRatePercent: 0,
      hicbcClawbackRatePercent: 0,
      totalMarginalRatePercent: 0,
      isInPaTaper: false,
      isInHicbcTaper: false,
    };
  }

  // Marginal income tax by checking difference on £100 delta
  const delta = 100;
  const taxA = computeIncomeTaxOnAmount(salary, isScottish).tax;
  const taxB = computeIncomeTaxOnAmount(Math.max(0, salary - delta), isScottish).tax;
  const incomeTaxRatePercent = Math.round(((taxA - taxB) / delta) * 1000) / 10;

  // Marginal NI
  const niA = calculateStandardNI(salary);
  const niB = calculateStandardNI(Math.max(0, salary - delta));
  const employeeNiRatePercent = Math.round(((niA - niB) / delta) * 1000) / 10;

  // Marginal HICBC (use £200 step to match statutory £200 HICBC bracket width)
  let hicbcClawbackRatePercent = 0;
  const isInHicbcTaper = claimChildBenefit && childrenCount > 0 && salary > 60000 && salary <= 80000;
  if (isInHicbcTaper) {
    const cbDelta = 200;
    const cbA = calculateChildBenefitDetails(salary, childrenCount).netBenefitRetained;
    const cbB = calculateChildBenefitDetails(Math.max(0, salary - cbDelta), childrenCount).netBenefitRetained;
    // As salary drops, benefit retained increases (saving)
    hicbcClawbackRatePercent = Math.round(((cbB - cbA) / cbDelta) * 1000) / 10;
  }

  const isInPaTaper = salary > 100000 && salary <= 125140;
  const totalMarginalRatePercent =
    Math.round((incomeTaxRatePercent + employeeNiRatePercent + hicbcClawbackRatePercent) * 10) / 10;

  return {
    incomeTaxRatePercent,
    employeeNiRatePercent,
    hicbcClawbackRatePercent,
    totalMarginalRatePercent,
    isInPaTaper,
    isInHicbcTaper,
  };
}

/**
 * Main comparison engine: Relief at Source vs Salary Sacrifice with Employer NI Pass-Through.
 */
export function calculateSalarySacrificeComparison(input: SalarySacrificeInput): SalarySacrificeResult {
  const salary = Math.max(0, input.salary || 0);
  const sacrificeAmount = Math.min(salary, Math.max(0, input.sacrificeAmount || 0));
  const isScottish = Boolean(input.isScottish);
  const employerNiRate = input.employerNiRate ?? EMPLOYER_NI_RATE; // e.g. 0.138 or 0.150
  const passThroughPercent = Math.min(100, Math.max(0, input.employerPassThroughPercent ?? 0));
  const claimChildBenefit = Boolean(input.claimChildBenefit);
  const childrenCount = claimChildBenefit ? Math.max(0, input.childBenefitChildren ?? 0) : 0;
  const yearsToRetirement = Math.max(1, Math.min(50, input.yearsToRetirement ?? 10));
  const expectedReturn = input.expectedReturn ?? 6.5;

  // 1. Baseline: No Pension Contribution
  const baselineTax = computeIncomeTaxOnAmount(salary, isScottish).tax;
  const baselineNi = calculateStandardNI(salary);
  const baselineCb = claimChildBenefit
    ? calculateChildBenefitDetails(salary, childrenCount).netBenefitRetained
    : 0;
  const baselineTakeHome = Math.max(0, salary - baselineTax - baselineNi + baselineCb);

  const baseline: ScenarioBreakdown = {
    label: 'Baseline (Cash Only)',
    contractualSalary: salary,
    adjustedNetIncome: salary,
    incomeTax: baselineTax,
    employeeNi: baselineNi,
    childBenefitRetained: baselineCb,
    netTakeHomePay: baselineTakeHome,
    employeePensionAdded: 0,
    employerRebateAdded: 0,
    totalPensionAdded: 0,
    netCostToEmployee: 0,
    effectiveCostPer100InPension: 0,
  };

  // 2. Relief at Source (RAS):
  // Employee contributes sacrificeAmount gross.
  // In RAS:
  // - Contractual gross is NOT reduced for NI purposes (pays full employee NI).
  // - Employer NI is unchanged (pays full employer NI, 0 rebate).
  // - ANI is reduced by sacrificeAmount (so income tax relief is identical, and HICBC is clawed back less).
  const rasAni = Math.max(0, salary - sacrificeAmount);
  const rasTax = computeIncomeTaxOnAmount(rasAni, isScottish).tax;
  const rasNi = baselineNi; // NI is unchanged under RAS!
  const rasCb = claimChildBenefit
    ? calculateChildBenefitDetails(rasAni, childrenCount).netBenefitRetained
    : 0;
  
  // Under Relief at Source (RAS), HMRC ALWAYS adds 20% basic-rate relief at source
  // (employee pays 80% out of pocket even inside Personal Allowance or Scottish Starter band),
  // plus any additional higher-rate / PA taper tax relief above 20% reclaimed via Self Assessment.
  const rasBasicReliefAtSource = sacrificeAmount * 0.20;
  const rasHigherRateRelief = Math.max(0, (baselineTax - rasTax) - rasBasicReliefAtSource);
  const rasCbSaved = Math.max(0, rasCb - baselineCb);
  const rasNetCost = Math.max(0, sacrificeAmount * 0.80 - rasHigherRateRelief - rasCbSaved);
  const rasTakeHome = Math.max(0, baselineTakeHome - rasNetCost);
  const rasEffectiveCostPer100 =
    sacrificeAmount > 0 ? (rasNetCost / sacrificeAmount) * 100 : 0;

  const reliefAtSource: ScenarioBreakdown = {
    label: 'Relief at Source (RAS)',
    contractualSalary: salary,
    adjustedNetIncome: rasAni,
    incomeTax: rasTax,
    employeeNi: rasNi,
    childBenefitRetained: rasCb,
    netTakeHomePay: rasTakeHome,
    employeePensionAdded: sacrificeAmount,
    employerRebateAdded: 0,
    totalPensionAdded: sacrificeAmount,
    netCostToEmployee: rasNetCost,
    effectiveCostPer100InPension: rasEffectiveCostPer100,
  };

  // 3. Salary Sacrifice (SMART):
  // Contractual gross becomes salary - sacrificeAmount.
  // - Employee NI is calculated on reduced salary (employee NI savings!).
  // - Employer saves sacrificeAmount * employerNiRate.
  // - Employer passes through passThroughPercent % into pension.
  const smartContractualSalary = Math.max(0, salary - sacrificeAmount);
  const smartAni = smartContractualSalary;
  const smartTax = computeIncomeTaxOnAmount(smartAni, isScottish).tax;
  const smartNi = calculateStandardNI(smartContractualSalary);
  const smartCb = claimChildBenefit
    ? calculateChildBenefitDetails(smartAni, childrenCount).netBenefitRetained
    : 0;

  const employerNiSaved = sacrificeAmount * employerNiRate;
  const employerRebateAdded = employerNiSaved * (passThroughPercent / 100);
  const totalSmartPensionAdded = sacrificeAmount + employerRebateAdded;

  const smartTakeHome = Math.max(0, smartContractualSalary - smartTax - smartNi + smartCb);
  const smartNetCost = Math.max(0, baselineTakeHome - smartTakeHome);
  const smartEffectiveCostPer100 =
    totalSmartPensionAdded > 0 ? (smartNetCost / totalSmartPensionAdded) * 100 : 0;

  const salarySacrifice: ScenarioBreakdown = {
    label: 'Salary Sacrifice (SMART)',
    contractualSalary: smartContractualSalary,
    adjustedNetIncome: smartAni,
    incomeTax: smartTax,
    employeeNi: smartNi,
    childBenefitRetained: smartCb,
    netTakeHomePay: smartTakeHome,
    employeePensionAdded: sacrificeAmount,
    employerRebateAdded,
    totalPensionAdded: totalSmartPensionAdded,
    netCostToEmployee: smartNetCost,
    effectiveCostPer100InPension: smartEffectiveCostPer100,
  };

  // Advantages of Salary Sacrifice over Relief at Source:
  const employeeNiSavedAnnual = Math.max(0, baselineNi - smartNi);
  const employerBonusAnnual = employerRebateAdded;
  const totalAnnualAdvantage = employeeNiSavedAnnual + employerBonusAnnual;

  const smartImmediateRoi =
    smartNetCost > 0
      ? ((totalSmartPensionAdded - smartNetCost) / smartNetCost) * 100
      : 0;
  const rasImmediateRoi =
    rasNetCost > 0
      ? ((sacrificeAmount - rasNetCost) / rasNetCost) * 100
      : 0;

  const advantagesOverRas = {
    employeeNiSavedAnnual,
    employeeNiSavedMonthly: employeeNiSavedAnnual / 12,
    employerBonusAnnual,
    employerBonusMonthly: employerBonusAnnual / 12,
    totalAnnualAdvantage,
    totalMonthlyAdvantage: totalAnnualAdvantage / 12,
    immediateRoiPercent: smartImmediateRoi,
    rasImmediateRoiPercent: rasImmediateRoi,
  };

  // Marginal rates
  const marginalRates = calculateMarginalRates(salary, isScottish, claimChildBenefit, childrenCount);

  // Trap Buster presets
  const trapOptimizations = calculateTrapOptimizations(
    salary,
    claimChildBenefit,
    childrenCount,
    isScottish,
    input.currentPlanSacrifice
  );

  // Compound multi-year projection
  const compoundProjection = calculateCompoundProjection(
    yearsToRetirement,
    expectedReturn,
    sacrificeAmount,
    totalSmartPensionAdded,
    employeeNiSavedAnnual,
    employerBonusAnnual
  );

  // Warnings & compliance checks
  const warnings: string[] = [];
  if (salary - sacrificeAmount < NMW_ESTIMATED_ANNUAL && salary > 0) {
    warnings.push(
      `Warning: Reducing salary below ~£${Math.round(NMW_ESTIMATED_ANNUAL).toLocaleString()} may breach National Minimum Wage regulations. Check employer HR policy.`
    );
  }
  if (totalSmartPensionAdded > PENSION_ANNUAL_ALLOWANCE) {
    warnings.push(
      `Notice: Total pension contributions (£${Math.round(totalSmartPensionAdded).toLocaleString()}) exceed standard Pension Annual Allowance (£${PENSION_ANNUAL_ALLOWANCE.toLocaleString()}). Unused carry forward from the last 3 tax years may be required.`
    );
  }

  return {
    baseline,
    reliefAtSource,
    salarySacrifice,
    advantagesOverRas,
    marginalRates,
    trapOptimizations,
    compoundProjection,
    warnings,
  };
}

/**
 * Evaluates the 4 high-impact presets / trap busters:
 * 1. 60% Personal Allowance Trap (£100,000 - £125,140)
 * 2. Child Benefit Clawback Trap (£60,000 - £80,000)
 * 3. 40% Higher Rate Tax threshold (£50,270)
 * 4. Maximum Annual Allowance (£60,000)
 */
export function calculateTrapOptimizations(
  salary: number,
  claimChildBenefit: boolean,
  childrenCount: number,
  isScottish: boolean,
  currentPlanSacrifice?: number
): TrapOptimization[] {
  const traps: TrapOptimization[] = [];

  const baseTax = computeIncomeTaxOnAmount(salary, isScottish).tax;
  const baseNi = calculateStandardNI(salary);
  const baseCb = claimChildBenefit
    ? calculateChildBenefitDetails(salary, childrenCount).netBenefitRetained
    : 0;

  const computeActualSaving = (sac: number): { annualNetSaving: number; effectiveRate: number } => {
    if (sac <= 0 || salary <= 0) return { annualNetSaving: 0, effectiveRate: 0 };
    const clampedSac = Math.min(salary, sac);
    const newSal = Math.max(0, salary - clampedSac);
    const newTax = computeIncomeTaxOnAmount(newSal, isScottish).tax;
    const newNi = calculateStandardNI(newSal);
    const newCb = claimChildBenefit
      ? calculateChildBenefitDetails(newSal, childrenCount).netBenefitRetained
      : 0;
    const totalSaved = Math.max(0, (baseTax - newTax) + (baseNi - newNi) + (newCb - baseCb));
    const effectiveRate = clampedSac > 0 ? Math.round((totalSaved / clampedSac) * 1000) / 10 : 0;
    return { annualNetSaving: Math.round(totalSaved), effectiveRate };
  };

  // 0. Current Plan Contribution (if configured and > 0)
  if (currentPlanSacrifice !== undefined && currentPlanSacrifice > 0) {
    const planSac = Math.min(salary, currentPlanSacrifice);
    const planStats = computeActualSaving(planSac);
    traps.push({
      id: 'current_plan',
      title: 'Current Plan Contribution',
      badge: 'Current Plan',
      description: `Sacrifice your current configured workplace pension contribution (£${Math.round(currentPlanSacrifice).toLocaleString()}/yr) via SMART pensions.`,
      recommendedSacrifice: planSac,
      targetSalary: Math.max(0, salary - planSac),
      marginalRateSavedPercent: planStats.effectiveRate,
      annualNetSaving: planStats.annualNetSaving,
      isApplicable: true,
    });
  }

  // 1. Personal Allowance Trap (60% / 62% marginal tax)
  const isEligiblePa = salary > 100000;
  const targetPaSalary = 100000;
  const paSacrifice = isEligiblePa
    ? Math.min(salary - targetPaSalary, PENSION_ANNUAL_ALLOWANCE)
    : 0;
  const paStats = computeActualSaving(paSacrifice);

  traps.push({
    id: 'pa_taper',
    title: '60% Personal Allowance Trap Buster',
    badge: isScottish ? '69.5% Tax & NI Relief' : '62% Tax & NI Relief',
    description: `Sacrifice earnings down to £100,000 to eliminate the brutal Personal Allowance taper and reclaim £1 of tax-free allowance for every £2 sacrificed.`,
    recommendedSacrifice: paSacrifice,
    targetSalary: targetPaSalary,
    marginalRateSavedPercent: isEligiblePa ? paStats.effectiveRate : (isScottish ? 69.5 : 62),
    annualNetSaving: paStats.annualNetSaving,
    isApplicable: isEligiblePa,
  });

  // 2. Child Benefit Trap (£60k - £80k HICBC)
  const isEligibleCb = claimChildBenefit && childrenCount > 0 && salary > 60000;
  const targetCbSalary = 60000;
  const cbSacrifice = isEligibleCb
    ? Math.min(salary - targetCbSalary, PENSION_ANNUAL_ALLOWANCE)
    : 0;
  const cbStats = computeActualSaving(cbSacrifice);

  traps.push({
    id: 'child_benefit',
    title: '100% Child Benefit Reclaim',
    badge: 'Up to 53%–55% Relief',
    description: `Sacrifice down to £60,000 to eliminate the High Income Child Benefit Charge (HICBC) and reclaim 100% of your family's Child Benefit.`,
    recommendedSacrifice: cbSacrifice,
    targetSalary: targetCbSalary,
    marginalRateSavedPercent: isEligibleCb ? Math.round(cbStats.effectiveRate) : 0,
    annualNetSaving: cbStats.annualNetSaving,
    isApplicable: isEligibleCb,
  });

  // 3. Higher Rate Threshold (£50,270 rUK / £43,662 Scotland)
  const targetHrSalary = isScottish ? 43662 : 50270;
  const isEligibleHr = salary > targetHrSalary;
  const hrSacrifice = isEligibleHr
    ? Math.min(salary - targetHrSalary, PENSION_ANNUAL_ALLOWANCE)
    : 0;
  const hrStats = computeActualSaving(hrSacrifice);
  const hrBadgeRate = isScottish ? (salary > 50270 ? 44 : 50) : 42;

  traps.push({
    id: 'higher_rate',
    title: isScottish ? 'Higher Rate (42%) Bracket Buster' : 'Higher Rate (40%) Bracket Buster',
    badge: `${hrBadgeRate}% Relief`,
    description: isScottish
      ? `Sacrifice all income taxed at the Scottish Higher Rate (42% + NI) down to the Intermediate Rate threshold of £43,662.`
      : `Sacrifice all income taxed at the Higher Rate (40% + 2% NI) down to the Basic Rate threshold of £50,270.`,
    recommendedSacrifice: hrSacrifice,
    targetSalary: targetHrSalary,
    marginalRateSavedPercent: isEligibleHr ? hrStats.effectiveRate : hrBadgeRate,
    annualNetSaving: hrStats.annualNetSaving,
    isApplicable: isEligibleHr,
  });

  // 4. Maximum Pension Annual Allowance (£60,000)
  const maxAllowanceSacrifice = Math.min(salary, PENSION_ANNUAL_ALLOWANCE);
  const maxAaStats = computeActualSaving(maxAllowanceSacrifice);
  traps.push({
    id: 'annual_allowance',
    title: 'Max Annual Allowance (£60,000)',
    badge: 'Max Accumulation',
    description: `Maximize your annual pension allowance limit (£60,000/yr) before retirement to achieve peak tax efficiency.`,
    recommendedSacrifice: maxAllowanceSacrifice,
    targetSalary: Math.max(0, salary - maxAllowanceSacrifice),
    marginalRateSavedPercent: maxAaStats.effectiveRate,
    annualNetSaving: maxAaStats.annualNetSaving,
    isApplicable: salary > 0,
  });

  return traps;
}

/**
 * Multi-year compounding accumulator until retirement.
 */
function calculateCompoundProjection(
  years: number,
  annualReturnPercent: number,
  rasAnnualContribution: number,
  smartAnnualContribution: number,
  annualEmployeeNiSaved: number,
  annualEmployerBonus: number
) {
  const r = annualReturnPercent / 100;
  let rasPot = 0;
  let smartPot = 0;
  let cumNi = 0;
  let cumEmployerBonus = 0;

  const yearlyBreakdown: YearlyAccumulationProjection[] = [];

  for (let y = 1; y <= years; y++) {
    // Add annual contribution at beginning of year, grow at r
    rasPot = (rasPot + rasAnnualContribution) * (1 + r);
    smartPot = (smartPot + smartAnnualContribution) * (1 + r);
    cumNi += annualEmployeeNiSaved;
    cumEmployerBonus += annualEmployerBonus;

    yearlyBreakdown.push({
      year: y,
      age: y, // will be offset in UI with currentAge
      rasPotBalance: Math.round(rasPot),
      smartPotBalance: Math.round(smartPot),
      extraPotFromSmart: Math.round(smartPot - rasPot),
      cumulativeEmployeeNiSaved: Math.round(cumNi),
      cumulativeEmployerBonusContributed: Math.round(cumEmployerBonus),
    });
  }

  const rasFinalPot = Math.round(rasPot);
  const smartFinalPot = Math.round(smartPot);
  const extraRetirementWealth = smartFinalPot - rasFinalPot;

  return {
    yearsToRetirement: years,
    rasFinalPot,
    smartFinalPot,
    extraRetirementWealth,
    totalEmployeeNiSaved: Math.round(cumNi),
    totalEmployerBonusInvested: Math.round(cumEmployerBonus),
    yearlyBreakdown,
  };
}

/**
 * Derives workplace pension and SIPP contributions currently configured in the user's plan.
 * Checks active regular monthly items in profile.oneOffContributions, falling back to pots.
 */
export function getPlanContributionsInfo(
  profile: UserProfile,
  pots: InvestmentPots,
  owner: 'primary' | 'partner' = 'primary'
): PlanContributionsInfo {
  const isPartner = owner === 'partner';
  const salary = Math.max(
    0,
    isPartner
      ? (profile.partnerGrossAnnualSalary || 0)
      : (profile.grossAnnualSalary || 0)
  );
  const targetPots = isPartner ? (profile.partnerPots || pots) : pots;

  const activeContribs = (profile.oneOffContributions || []).filter(
    (c) => c.enabled !== false && (c.owner || 'primary') === owner
  );

  const workplaceRegular = activeContribs.filter(
    (c) => c.frequency === 'regular_monthly' && c.targetPot === 'workplace_pension'
  );

  let employeeWorkplaceAnnual = 0;
  let employerWorkplaceAnnual = 0;
  let sourceDescription = '';

  if (workplaceRegular.length > 0) {
    workplaceRegular.forEach((c) => {
      if (c.workplaceContributionType === 'fixed') {
        const empMonthly = c.employeeMonthlyAmount ?? c.grossAmount ?? 0;
        const emprMonthly = c.employerMonthlyAmount ?? 0;
        employeeWorkplaceAnnual += empMonthly * 12;
        employerWorkplaceAnnual += emprMonthly * 12;
        sourceDescription = sourceDescription
          ? `${sourceDescription} + ${c.name || 'Workplace Pension'} (£${Math.round(empMonthly)}/mo)`
          : `${c.name || 'Workplace Pension'} (£${Math.round(empMonthly)}/mo fixed)`;
      } else {
        const empPct = c.employeePercent ?? 5;
        const emprPct = c.employerPercent ?? 3;
        const empMonthly = (salary * (empPct / 100)) / 12;
        const emprMonthly = (salary * (emprPct / 100)) / 12;
        employeeWorkplaceAnnual += empMonthly * 12;
        employerWorkplaceAnnual += emprMonthly * 12;
        sourceDescription = sourceDescription
          ? `${sourceDescription} + ${c.name || 'Workplace Pension'} (${empPct}%)`
          : `${c.name || 'Workplace Pension'} (${empPct}% employee / ${emprPct}% employer)`;
      }
    });
  } else if (targetPots) {
    if (targetPots.workplacePensionMonthlyEmployeeType === 'percent') {
      const empPct = targetPots.workplacePensionMonthlyEmployee || 0;
      employeeWorkplaceAnnual = salary * (empPct / 100);
      sourceDescription = `Workplace Pension in Pots (${empPct}% employee)`;
    } else {
      const empMonthly = targetPots.workplacePensionMonthlyEmployee || 0;
      employeeWorkplaceAnnual = empMonthly * 12;
      sourceDescription = empMonthly > 0 ? `Workplace Pension in Pots (£${Math.round(empMonthly)}/mo)` : 'No active workplace contribution';
    }
    const emprPct = targetPots.employerMatchPercentage || 0;
    employerWorkplaceAnnual = salary * (emprPct / 100);
  }

  // Also calculate regular SIPP contributions for visibility
  let sippAnnual = 0;
  const sippRegular = activeContribs.filter(
    (c) => c.frequency === 'regular_monthly' && c.targetPot === 'sipp'
  );
  if (sippRegular.length > 0) {
    sippRegular.forEach((c) => {
      const raw = (c.grossAmount || 0) * 12;
      sippAnnual += (c.sippContributionType === 'gross' || c.sippContributionType === 'employer') ? raw : raw * 1.25;
    });
  } else if (targetPots && targetPots.sippMonthlyContribution) {
    const rawSipp = (targetPots.sippMonthlyContribution || 0) * 12;
    sippAnnual = (targetPots.sippContributionType === 'gross' || targetPots.sippContributionType === 'employer') ? rawSipp : rawSipp * 1.25;
  }

  employeeWorkplaceAnnual = Math.round(employeeWorkplaceAnnual);
  employerWorkplaceAnnual = Math.round(employerWorkplaceAnnual);
  sippAnnual = Math.round(sippAnnual);

  const employeePercentOfSalary =
    salary > 0 ? Math.round(((employeeWorkplaceAnnual / salary) * 100) * 10) / 10 : 0;
  const employerPercentOfSalary =
    salary > 0 ? Math.round(((employerWorkplaceAnnual / salary) * 100) * 10) / 10 : 0;

  return {
    employeeWorkplaceAnnual,
    employerWorkplaceAnnual,
    employeeWorkplaceMonthly: Math.round(employeeWorkplaceAnnual / 12),
    employerWorkplaceMonthly: Math.round(employerWorkplaceAnnual / 12),
    employeePercentOfSalary,
    employerPercentOfSalary,
    sippAnnual,
    totalPensionAnnual: employeeWorkplaceAnnual + employerWorkplaceAnnual + sippAnnual,
    hasWorkplaceContributions: employeeWorkplaceAnnual > 0,
    sourceDescription: sourceDescription || 'No workplace contributions configured',
  };
}
