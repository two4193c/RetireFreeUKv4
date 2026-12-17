import { UserProfile, InvestmentPots, YearProjection } from '../types';
import {
  PERSONAL_ALLOWANCE,
  NI_PRIMARY_THRESHOLD,
  NI_UPPER_EARNINGS_LIMIT,
  EMPLOYEE_NI_RATE,
  NI_ABOVE_UEL_RATE,
  LSA_STANDARD_LIMIT,
} from '../config/ukTaxRates';
import { computeIncomeTaxOnAmount, getPensionAccessAge } from './ukTaxEngine';

export interface AgeSavingsBreakdown {
  age: number;
  year: number;
  pensionNetReturnRatio: number; // e.g. 1.417 (£1.417 net value per £1 net cost)
  isaNetReturnRatio: number; // 1.000 (£1.000 net value per £1 net cost)
  taxReliefPercent: number; // Upfront relief %
  retirementTaxPercent: number; // Effective drawdown tax %
  isPrePensionAccess: boolean; // True if age < pensionAccessAge
  isRetirementPhase: boolean; // True if age >= targetRetirementAge
  isaBridgeNeededAnnual?: number;
  recommendedFocus: 'pension' | 'isa' | 'balanced' | 'drawdown';
  reason: string;
}

export interface TaxEfficientSavingsCrossoverResult {
  currentMarginalTaxRate: number; // e.g. 40
  contributionMethod: string;
  pensionAccessAge: number;
  targetRetirementAge: number;
  crossoverAge: number | null; // Age at which ISA savings become more beneficial or necessary
  crossoverReason: string;
  pensionAdvantagePercent: number; // Net percentage bonus of pension over ISA (e.g. +41.7%)
  isaBridgeYears: number; // Number of early retirement years before pension access
  isaBridgeRequiredTotal: number; // Total ISA fund needed at retirement age for bridge
  isaBridgeProjectedAtRetirement: number; // Projected ISA pot at retirement age
  isaBridgeDeficit: number; // Shortfall in ISA bridge pot
  recommendedMonthlySplit: {
    pensionPercent: number;
    isaPercent: number;
  };
  ageBreakdowns: AgeSavingsBreakdown[];
}

/**
 * Calculates the age at which tax-efficient savings (ISA vs Pension) become more beneficial
 * based on contribution tax relief, decumulation tax rates, LSA limits, and early retirement ISA bridge needs.
 */
export function calculateTaxEfficientSavingsCrossover(
  profile: UserProfile,
  pots: InvestmentPots,
  projections?: YearProjection[]
): TaxEfficientSavingsCrossoverResult {
  const currentAge = profile.currentAge || 45;
  const targetRetirementAge = profile.targetRetirementAge || 60;
  const pensionAccessAge = getPensionAccessAge(profile);
  const isScottish = profile.taxRegion === 'scotland';
  const salary = profile.grossAnnualSalary || 0;
  const method = profile.pensionContributionMethod || 'salary_sacrifice';

  // 1. Calculate Upfront Contribution Relief & Net Cost
  let contributionMarginalTaxRate = 0;
  let niSavingsRate = 0;

  if (salary > 0) {
    const taxInfo = computeIncomeTaxOnAmount(salary, isScottish, profile.customTaxBands);
    contributionMarginalTaxRate = taxInfo.marginalRate / 100;
  }

  // NI Savings under Salary Sacrifice
  if (method === 'salary_sacrifice') {
    if (salary > NI_UPPER_EARNINGS_LIMIT) {
      niSavingsRate = NI_ABOVE_UEL_RATE; // 2% NI above higher rate / upper earnings threshold (£50,270)
    } else if (salary > NI_PRIMARY_THRESHOLD) {
      niSavingsRate = EMPLOYEE_NI_RATE; // 8% NI basic rate (£12,570 - £50,270)
    }
  }

  const totalUpfrontReliefRate = Math.min(0.70, contributionMarginalTaxRate + niSavingsRate);

  // For £1,000 net take-home salary invested:
  // Net cost of ISA = £1,000 net. Gross into ISA = £1,000.
  // Net cost of Pension = £1,000 net. Gross into Pension = £1,000 / (1 - totalUpfrontReliefRate)
  const pensionGrossPer1000NetCost = totalUpfrontReliefRate > 0
    ? 1000 / (1 - totalUpfrontReliefRate)
    : 1000;

  // 2. Estimate Decumulation Drawdown Tax Rate
  // Evaluate at Math.max(targetRetirementAge, pensionAccessAge) so early-retirement pre-NMPA years
  // do not falsely report 0% retirement tax, and deflate nominal projection figures back to real terms.
  const evalTaxAge = Math.max(targetRetirementAge, pensionAccessAge);
  const inflRate = (profile.expectedInflationRate ?? 2.5) / 100;
  let retirementMarginalTaxRate = 0.20; // Default basic rate
  if (projections && projections.length > 0) {
    // Prefer steady-state pension drawdown years (where pension draw >= temporary Year-1 ISA-first draw)
    // so an initial Year-1 Cash/ISA depletion does not falsely report 0% marginal retirement tax.
    const postAccessRows = projections.filter((p) => p.age >= evalTaxAge);
    const activePensionRows = postAccessRows.filter((p) => (p.pensionDrawdown || 0) > 0);
    const steadyPensionRow = activePensionRows.find((p) => (p.pensionDrawdown || 0) >= (p.isaDrawdown || 0));
    const retProj = steadyPensionRow || activePensionRows[0] || postAccessRows[0] || projections[projections.length - 1];
    const yearsFromNow = Math.max(0, retProj.age - currentAge);
    const deflator = Math.pow(1 + inflRate, yearsFromNow);
    const taxablePensionDraw = retProj.pensionDrawdownTaxable !== undefined
      ? retProj.pensionDrawdownTaxable
      : (retProj.pensionDrawdown || 0) * (1 - (profile.pclsLumpSumPercent ?? 25) / 100);
    const nominalTaxableIncome =
      (retProj.statePensionReceived || 0) +
      (retProj.dbPensionIncomeReceived || 0) +
      (retProj.annuityIncomeReceived || 0) +
      (retProj.taxableFixedIncomeReceived || 0) +
      taxablePensionDraw;
    const realTaxableIncome = nominalTaxableIncome / deflator;
    if (realTaxableIncome > 0) {
      const taxInfo = computeIncomeTaxOnAmount(realTaxableIncome, isScottish, profile.customTaxBands);
      retirementMarginalTaxRate = taxInfo.marginalRate / 100;
    }
  }

  // Pension Decumulation Tax: 25% PCLS tax-free, 75% taxable at retirementMarginalTaxRate
  const pclsPercent = (profile.pclsLumpSumPercent ?? 25) / 100;
  const taxablePercent = 1 - pclsPercent;
  const effectiveRetirementTaxRate = taxablePercent * retirementMarginalTaxRate;

  // Pension Net Value at retirement per £1,000 Net Cost = Pension Gross * (1 - Effective Retirement Tax Rate)
  const pensionNetValueAtRetirement = pensionGrossPer1000NetCost * (1 - effectiveRetirementTaxRate);
  const pensionNetReturnRatio = pensionNetValueAtRetirement / 1000; // e.g. 1.417 (£1.417 per £1 net cost)
  const isaNetReturnRatio = 1.000; // Always 1.000 (£1.000 net per £1 net cost)

  const pensionAdvantagePercent = Math.round((pensionNetReturnRatio - 1) * 100 * 10) / 10;

  // 3. Early Retirement ISA Bridge Calculation (real terms vs real terms, excluding pre-60 LISA)
  const isaBridgeYears = Math.max(0, pensionAccessAge - targetRetirementAge);
  let isaBridgeRequiredTotal = 0;
  let isaBridgeProjectedAtRetirement = 0;
  let isaBridgeDeficit = 0;

  if (isaBridgeYears > 0) {
    const annualReq = profile.targetRetirementIncomeAnnual || 30000;
    isaBridgeRequiredTotal = annualReq * isaBridgeYears;

    if (projections && projections.length > 0) {
      const retProj = projections.find((p) => p.age === targetRetirementAge);
      if (retProj) {
        const bridgeDeflator = Math.pow(1 + inflRate, Math.max(0, targetRetirementAge - currentAge));
        const primaryLiquidIsa = (retProj.primaryStocksAndSharesIsaPot !== undefined || retProj.primaryCashIsaPot !== undefined)
          ? (retProj.primaryStocksAndSharesIsaPot || 0) + (retProj.primaryCashIsaPot || 0)
          : Math.max(0, (retProj.primaryIsaPot || 0) - (targetRetirementAge < 60 ? (retProj.primaryLisaPot || 0) : 0));
        const partnerLiquidIsa = (retProj.partnerStocksAndSharesIsaPot !== undefined || retProj.partnerCashIsaPot !== undefined)
          ? (retProj.partnerStocksAndSharesIsaPot || 0) + (retProj.partnerCashIsaPot || 0)
          : Math.max(0, (retProj.partnerIsaPot || 0) - (targetRetirementAge < 60 ? (retProj.partnerLisaPot || 0) : 0));
        const nominalLiquid = primaryLiquidIsa + partnerLiquidIsa + (retProj.primaryCashGiaPot || 0);
        isaBridgeProjectedAtRetirement = nominalLiquid / bridgeDeflator;
      }
    } else {
      isaBridgeProjectedAtRetirement = (pots.stocksAndSharesIsaBalance || 0) + (pots.cashIsaBalance || 0) + (pots.cashSavingsBalance || 0) + (pots.premiumBondsBalance || 0) + (pots.giaBalance || 0);
    }

    isaBridgeDeficit = Math.max(0, isaBridgeRequiredTotal - isaBridgeProjectedAtRetirement);
  }

  // 4. Determine Crossover Age and Reason
  let crossoverAge: number | null = null;
  let crossoverReason = '';

  const yearsToRetire = Math.max(0, targetRetirementAge - currentAge);

  if (currentAge >= targetRetirementAge) {
    crossoverAge = targetRetirementAge;
    crossoverReason = `You have reached Target Retirement Age ${targetRetirementAge}; active salary accumulation has ended and focus shifts to tax-efficient decumulation.`;
  } else if (isaBridgeYears > 0 && isaBridgeDeficit > 0) {
    // Need ISA savings to bridge early retirement gap
    const annualSavingsCapacity = 10000; // Default estimate
    const yearsNeededForBridge = Math.min(yearsToRetire, Math.ceil(isaBridgeDeficit / annualSavingsCapacity));
    crossoverAge = Math.max(currentAge, targetRetirementAge - yearsNeededForBridge);
    crossoverReason = `At Age ${crossoverAge}, ISA contributions become essential to build a £${Math.round(isaBridgeDeficit).toLocaleString()} ISA bridge for early retirement between Age ${targetRetirementAge} and Pension Access Age ${pensionAccessAge}.`;
  } else if (pensionNetReturnRatio <= 1.05) {
    // Pension and ISA have nearly identical tax efficiency (e.g. basic rate contributor drawing in basic rate without salary sacrifice)
    crossoverAge = currentAge;
    crossoverReason = `At Age ${currentAge}, Pension upfront relief matches future drawdown tax. ISA is recommended for higher liquidity and zero withdrawal tax.`;
  } else {
    // Pension is strictly more beneficial right up until target retirement age
    crossoverAge = targetRetirementAge;
    crossoverReason = `Pension savings remain ${pensionAdvantagePercent}% more tax-efficient than ISA from Age ${currentAge} up to Target Retirement Age ${targetRetirementAge} due to ${Math.round(totalUpfrontReliefRate * 100)}% upfront tax relief.`;
  }

  // 5. Recommended Monthly Contribution Split
  let recommendedPensionPercent = 80;
  let recommendedIsaPercent = 20;

  if (isaBridgeYears > 0 && isaBridgeDeficit > 0) {
    const urgencyRatio = isaBridgeDeficit / Math.max(1, isaBridgeRequiredTotal);
    if (urgencyRatio > 0.5) {
      recommendedIsaPercent = 60;
      recommendedPensionPercent = 40;
    } else {
      recommendedIsaPercent = 40;
      recommendedPensionPercent = 60;
    }
  } else if (pensionAdvantagePercent >= 30) {
    recommendedPensionPercent = 85;
    recommendedIsaPercent = 15;
  } else if (pensionAdvantagePercent <= 5) {
    recommendedPensionPercent = 50;
    recommendedIsaPercent = 50;
  }

  // 6. Generate Age-by-Age Breakdown Array (from currentAge to age 75 or maxAge)
  const ageBreakdowns: AgeSavingsBreakdown[] = [];
  const maxAge = Math.max(75, targetRetirementAge + 10);
  const currentYear = new Date().getFullYear();

  for (let age = currentAge; age <= maxAge; age++) {
    const year = currentYear + (age - currentAge);
    const isPrePensionAccess = age < pensionAccessAge;
    const isRetirementPhase = age >= targetRetirementAge;

    let focus: 'pension' | 'isa' | 'balanced' | 'drawdown' = 'pension';
    let reason = '';

    const needsIsaBridgePriority = isaBridgeYears > 0 && isaBridgeDeficit > 0;

    if (isRetirementPhase) {
      focus = 'drawdown';
      reason = `Decumulation phase: Draw down tax-free PCLS & ISA first, then pension flexi-drawdown.`;
    } else if (needsIsaBridgePriority && crossoverAge !== null && age >= crossoverAge) {
      focus = 'isa';
      reason = `Priority to ISA for early retirement liquidity prior to pension access at Age ${pensionAccessAge}.`;
    } else if (pensionAdvantagePercent > 10) {
      focus = 'pension';
      reason = `Pension is ${pensionAdvantagePercent}% more tax-efficient (${Math.round(totalUpfrontReliefRate * 100)}% tax relief) until retirement at Age ${targetRetirementAge}.`;
    } else {
      focus = 'balanced';
      reason = `Balanced split: Utilize both Pension upfront relief and ISA liquidity until retirement at Age ${targetRetirementAge}.`;
    }

    ageBreakdowns.push({
      age,
      year,
      pensionNetReturnRatio,
      isaNetReturnRatio,
      taxReliefPercent: Math.round(totalUpfrontReliefRate * 100),
      retirementTaxPercent: Math.round(effectiveRetirementTaxRate * 100),
      isPrePensionAccess,
      isRetirementPhase,
      isaBridgeNeededAnnual: isRetirementPhase && isPrePensionAccess ? (profile.targetRetirementIncomeAnnual || 30000) : 0,
      recommendedFocus: focus,
      reason,
    });
  }

  return {
    currentMarginalTaxRate: Math.round(contributionMarginalTaxRate * 100),
    contributionMethod: method,
    pensionAccessAge,
    targetRetirementAge,
    crossoverAge,
    crossoverReason,
    pensionAdvantagePercent,
    isaBridgeYears,
    isaBridgeRequiredTotal: Math.round(isaBridgeRequiredTotal),
    isaBridgeProjectedAtRetirement: Math.round(isaBridgeProjectedAtRetirement),
    isaBridgeDeficit: Math.round(isaBridgeDeficit),
    recommendedMonthlySplit: {
      pensionPercent: recommendedPensionPercent,
      isaPercent: recommendedIsaPercent,
    },
    ageBreakdowns,
  };
}
