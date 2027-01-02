import { UserProfile, InvestmentPots, YearProjection } from '../types';
import { generateProjections } from './projectionEngine';
import { calculateUKTax, isCurrentTaxYearContribution } from './ukTaxEngine';
import { getEffectiveRetirementAge } from './dateAgeUtils';

export interface ContributionSolution {
  potType: 'sipp' | 'isa' | 'workplace';
  potLabel: string;
  monthlyGross: number;
  monthlyNetCost: number;
  annualGross: number;
  annualNetCost: number;
  taxReliefRate: number; // e.g. 0.20 or 0.40
  monthlyTaxRelief: number; // e.g. monthlyGross * taxReliefRate
  /** The net equivalent to store in pots (for SIPP: gross/1.25, i.e. what the pot field expects) */
  monthlyPotFieldValue: number;
  workingYearsRemaining: number;
  isSuccessful: boolean;
  projectedRetirementPot: number;
  deficitEliminatedPct: number;
}

export interface ContributionAnalysisResult {
  canContribute: boolean;
  /** True only when at least one bisection found a feasible solution within the £25k/mo ceiling */
  hasSolution: boolean;
  workingYearsRemaining: number;
  sippSolution: ContributionSolution | null;
  isaSolution: ContributionSolution | null;
  workplaceSolution: ContributionSolution | null;
  bestSolution: ContributionSolution | null;
}

/**
 * Solves for the minimal monthly contribution increase needed between current age
 * and target retirement age to eliminate retirement income deficits and achieve 100% plan success.
 */
export function solveContributionIncrease(
  profile: UserProfile,
  pots?: InvestmentPots,
  adjustInflation: boolean = true
): ContributionAnalysisResult {
  const currentAge = profile.currentAge || 35;
  const retAge = getEffectiveRetirementAge(profile, false);
  const workingYearsRemaining = Math.max(0, retAge - currentAge);
  const activePots = pots || ({} as InvestmentPots);

  if (workingYearsRemaining <= 0) {
    return {
      canContribute: false,
      hasSolution: false,
      workingYearsRemaining: 0,
      sippSolution: null,
      isaSolution: null,
      workplaceSolution: null,
      bestSolution: null,
    };
  }

  // Calculate user's upfront tax relief rates
  const baseTax = calculateUKTax(profile, activePots);
  const baseProjections = generateProjections(profile, activePots, baseTax);

  const primaryLe = profile.lifeExpectancyAge || 90;
  const partnerAgeDiff = (profile.partnerCurrentAge ?? profile.currentAge) - profile.currentAge;
  const partnerLePrimaryAge = (profile.partnerLifeExpectancyAge ?? profile.lifeExpectancyAge ?? 95) - partnerAgeDiff;
  const maxPlanAge = profile.isCouplePlanning ? Math.max(primaryLe, partnerLePrimaryAge) : primaryLe;

  const baseRetiredYears = baseProjections.filter((p) => p.isRetired && p.age <= maxPlanAge);
  const baseShortfalls = baseRetiredYears.filter((p) => (p.incomeShortfall || 0) > 25);

  // If there are no deficits within the client's lifetime, no contribution increase is needed
  if (baseShortfalls.length === 0) {
    return {
      canContribute: true,
      hasSolution: false,
      workingYearsRemaining,
      sippSolution: null,
      isaSolution: null,
      workplaceSolution: null,
      bestSolution: null,
    };
  }

  const marginalTaxRate = (baseTax.marginalTaxRate ?? 20) / 100;
  const isSalarySacrifice = profile.pensionContributionMethod === 'salary_sacrifice';
  const grossSalary = profile.grossAnnualSalary || 0;
  // NI savings rate: 0 below Primary Threshold (£12,570), 2% above Upper Earnings Limit (£50,270), 8% between PT and UEL
  const niSavingsRate = grossSalary <= 12570 ? 0 : grossSalary > 50270 ? 0.02 : 0.08;
  const salarySacrificeReliefRate = marginalTaxRate + niSavingsRate;
  // Whether the user has a salary / employer to contribute to workplace pension
  const hasWorkplaceSalary = grossSalary > 0;

  // Account for existing active primary contributions in profile.oneOffContributions
  // (both regular_monthly rules and current-tax-year one-off pension contributions)
  const currentCalYear = new Date().getFullYear();
  let oneOffRegWorkplaceAnnual = 0;
  let oneOffCurrYrWorkplaceAnnual = 0;
  let oneOffRegSippGrossAnnual = 0;
  let oneOffCurrYrSippGrossAnnual = 0;
  let hasActiveRegWorkplaceInOneOff = false;

  (profile.oneOffContributions || []).forEach((c) => {
    if (!c.enabled) return;
    if ((c.owner || 'primary') !== 'primary') return;

    if (c.frequency === 'regular_monthly') {
      let startAge = c.startAge;
      if (startAge === undefined && c.date && c.date.trim() !== '') {
        const parts = c.date.split('-');
        if (parts.length >= 1) {
          const yr = parseInt(parts[0], 10);
          if (!isNaN(yr)) startAge = currentAge + (yr - currentCalYear);
        }
      }
      const effectiveStartAge = startAge ?? currentAge;
      const effectiveEndAge = c.endAge ?? retAge;
      if (currentAge >= effectiveStartAge && currentAge <= effectiveEndAge && currentAge < retAge) {
        if (c.targetPot === 'workplace_pension') {
          hasActiveRegWorkplaceInOneOff = true;
          if (c.workplaceContributionType === 'fixed') {
            oneOffRegWorkplaceAnnual += (c.employeeMonthlyAmount ?? c.grossAmount ?? 0) * 12;
          } else {
            oneOffRegWorkplaceAnnual += grossSalary * ((c.employeePercent ?? 5) / 100);
          }
        } else if (c.targetPot === 'sipp') {
          const rawAnnual = (c.grossAmount || 0) * 12;
          oneOffRegSippGrossAnnual += (c.sippContributionType === 'gross' || c.sippContributionType === 'employer') ? rawAnnual : rawAnnual * 1.25;
        }
      }
    } else if (isCurrentTaxYearContribution(c, currentAge, currentAge, currentCalYear)) {
      const rawAmt = c.grossAmount || 0;
      if (rawAmt > 0) {
        if (c.targetPot === 'workplace_pension') {
          oneOffCurrYrWorkplaceAnnual += rawAmt;
        } else if (c.targetPot === 'sipp') {
          oneOffCurrYrSippGrossAnnual += (c.sippContributionType === 'gross' || c.sippContributionType === 'employer') ? rawAmt : rawAmt * 1.25;
        }
      }
    }
  });

  // Baseline monthly workplace amount stored in pots that calculateUKTax actually includes:
  // When oneOffContributions already defines an active regular_monthly workplace_pension,
  // calculateUKTax only adds pots.workplacePensionMonthlyEmployee when its type is 'fixed'.
  const baseWorkplaceMonthly = hasActiveRegWorkplaceInOneOff
    ? (activePots.workplacePensionMonthlyEmployeeType === 'fixed' ? (activePots.workplacePensionMonthlyEmployee || 0) : 0)
    : (activePots.workplacePensionMonthlyEmployeeType === 'percent'
        ? (grossSalary * ((activePots.workplacePensionMonthlyEmployee || 0) / 100)) / 12
        : (activePots.workplacePensionMonthlyEmployee || 0));

  const existingWorkplaceGrossAnnual = baseWorkplaceMonthly * 12 + oneOffRegWorkplaceAnnual + oneOffCurrYrWorkplaceAnnual;
  const potsSippGrossAnnual = (activePots.sippMonthlyContribution || 0) * 12 * ((activePots.sippContributionType === 'gross' || activePots.sippContributionType === 'employer') ? 1 : 1.25);
  const existingSippGrossAnnual = potsSippGrossAnnual + oneOffRegSippGrossAnnual + oneOffCurrYrSippGrossAnnual;

  // ISA limit headroom calculation:
  // baseTax.isaAllowanceRemaining is the remaining ISA allowance for the current tax year (already includes oneOffContributions).
  // We only allow monthly contributions up to remaining ISA allowance / 12 so that contributions
  // never exceed the ISA limit and never spill over into cash/GIA.
  const remainingIsaAnnual = Math.max(0, baseTax.isaAllowanceRemaining ?? 0);
  const maxMonthlyIsaIncrease = Math.floor(remainingIsaAnnual / 12);
  const canContributeIsa = maxMonthlyIsaIncrease >= 1;

  const remainingPensionAnnual = Math.max(0, baseTax.pensionAnnualAllowanceRemaining ?? 60000);

  // Under salary sacrifice, post-sacrifice salary must remain >= existingSippGrossAnnual if existing SIPP exceeds £3,600 de minimis.
  // Under net_pay / relief_at_source, employee workplace + personal SIPP share 100% of UK relevant earnings.
  const minPostSacrificeForExistingSipp = existingSippGrossAnnual > 3600 ? existingSippGrossAnnual : 0;
  const maxAnnualWorkplaceIncrease = isSalarySacrifice
    ? Math.max(0, grossSalary - existingWorkplaceGrossAnnual - minPostSacrificeForExistingSipp)
    : Math.max(0, grossSalary - existingWorkplaceGrossAnnual - existingSippGrossAnnual);
  const maxMonthlyWorkplaceCap = Math.floor(maxAnnualWorkplaceIncrease / 12);

  // Under salary sacrifice, UK relevant earnings for SIPP is post-sacrifice salary (floored at £3,600 HMRC de minimis).
  const postSacrificeSalary = isSalarySacrifice
    ? Math.max(0, grossSalary - existingWorkplaceGrossAnnual)
    : grossSalary;
  const eligibleEarningsForSipp = Math.max(3600, postSacrificeSalary);
  const existingEligiblePersonalPension = isSalarySacrifice
    ? existingSippGrossAnnual
    : (existingWorkplaceGrossAnnual + existingSippGrossAnnual);
  const maxMonthlySippCap = Math.max(0, Math.floor((eligibleEarningsForSipp - existingEligiblePersonalPension) / 12));

  function buildTestPots(potType: 'sipp' | 'isa' | 'workplace', monthlyGrossAmount: number): InvestmentPots {
    const sippPotDelta = potType === 'sipp'
      ? ((activePots.sippContributionType === 'gross' || activePots.sippContributionType === 'employer') ? monthlyGrossAmount : monthlyGrossAmount / 1.25)
      : 0;
    return {
      ...activePots,
      sippMonthlyContribution: potType === 'sipp' ? (activePots.sippMonthlyContribution || 0) + sippPotDelta : activePots.sippMonthlyContribution,
      stocksAndSharesIsaMonthlyContribution: potType === 'isa' ? (activePots.stocksAndSharesIsaMonthlyContribution || 0) + monthlyGrossAmount : activePots.stocksAndSharesIsaMonthlyContribution,
      workplacePensionMonthlyEmployee: potType === 'workplace' ? baseWorkplaceMonthly + monthlyGrossAmount : activePots.workplacePensionMonthlyEmployee,
      workplacePensionMonthlyEmployeeType: potType === 'workplace' ? 'fixed' : activePots.workplacePensionMonthlyEmployeeType,
    };
  }

  function searchRange(
    potType: 'sipp' | 'isa' | 'workplace',
    rangeLow: number,
    rangeHigh: number,
    useMandatorySchemePays: boolean = false
  ): { bestMid: number | null; bestProjections: YearProjection[] | null } {
    let low = rangeLow;
    let high = rangeHigh;
    let bestMid: number | null = null;
    let bestProjections: YearProjection[] | null = null;
    const evalProfile: UserProfile = useMandatorySchemePays
      ? { ...profile, annualAllowanceSchemePays: true }
      : profile;

    for (let iter = 0; iter < 18; iter++) {
      const mid = (low + high) / 2;
      const testPots = buildTestPots(potType, mid);

      const candTax = calculateUKTax(evalProfile, testPots);
      const candProjections = generateProjections(evalProfile, testPots, candTax);

      const retiredYears = candProjections.filter((p) => p.isRetired && p.age <= maxPlanAge);
      const shortfalls = retiredYears.filter((p) => (p.incomeShortfall || 0) > 25);

      if (shortfalls.length === 0) {
        bestMid = mid;
        bestProjections = candProjections;
        high = mid;
      } else {
        low = mid;
      }
    }

    return { bestMid, bestProjections };
  }

  function runBisection(potType: 'sipp' | 'isa' | 'workplace'): ContributionSolution | null {
    if (potType === 'isa' && !canContributeIsa) {
      return null;
    }

    const potUpperCap = potType === 'workplace'
      ? Math.min(25000, maxMonthlyWorkplaceCap)
      : potType === 'sipp'
        ? Math.min(25000, maxMonthlySippCap)
        : 25000;

    if (potType !== 'isa' && potUpperCap < 1) {
      return null;
    }

    const aaMonthlyCap = Math.min(potUpperCap, Math.floor(remainingPensionAnnual / 12));

    // For pensions (SIPP / Workplace), search within remaining Annual Allowance headroom first
    // so excess contributions do not trigger Annual Allowance tax charges that drain Cash/GIA early-retirement bridges.
    let { bestMid, bestProjections } =
      potType === 'isa'
        ? searchRange('isa', 0, 25000)
        : (aaMonthlyCap >= 1
            ? searchRange(potType, 0, aaMonthlyCap)
            : { bestMid: null, bestProjections: null });

    if (bestMid === null && potType !== 'isa' && aaMonthlyCap < potUpperCap) {
      // Contributions above £60k AA elect HMRC Mandatory Scheme Pays (FA 2004 s.237B) so Cash/ISA early-retirement bridges remain intact
      const fallback = searchRange(potType, aaMonthlyCap, potUpperCap, true);
      bestMid = fallback.bestMid;
      bestProjections = fallback.bestProjections;
    }

    let monthlyGross: number;
    let isSuccessful = true;
    let deficitEliminatedPct = 100;

    if (potType === 'isa') {
      if (bestMid !== null && bestMid <= maxMonthlyIsaIncrease && bestMid > 0.01) {
        monthlyGross = Math.max(1, Math.ceil(bestMid));
        isSuccessful = true;
        deficitEliminatedPct = 100;
      } else {
        // Deficit requires more than remaining ISA allowance, so contribute up to the ISA limit
        monthlyGross = maxMonthlyIsaIncrease;
        const maxIsaPots = buildTestPots('isa', monthlyGross);
        const maxIsaTax = calculateUKTax(profile, maxIsaPots);
        bestProjections = generateProjections(profile, maxIsaPots, maxIsaTax);
        const initDeficit = baseShortfalls.reduce((sum, p) => sum + (p.incomeShortfall || 0), 0);
        const newDeficit = bestProjections
          .filter((p) => p.isRetired && p.age <= maxPlanAge)
          .reduce((sum, p) => sum + (p.incomeShortfall || 0), 0);
        isSuccessful = newDeficit <= 25;
        const rawPct = initDeficit > 0
          ? Math.round(((initDeficit - newDeficit) / initDeficit) * 100)
          : 100;
        deficitEliminatedPct = isSuccessful
          ? 100
          : Math.max(1, Math.min(99, rawPct));
      }
    } else {
      if (bestMid !== null && bestMid > 0.01) {
        monthlyGross = Math.max(1, Math.ceil(bestMid));
        isSuccessful = true;
        deficitEliminatedPct = 100;
      } else {
        // Deficit exceeds single-wrapper capacity; offer partial shortfall reduction up to penalty-free AA & Relevant Earnings cap
        if (aaMonthlyCap < 1) return null;
        monthlyGross = aaMonthlyCap;
        const maxPensionPots = buildTestPots(potType, monthlyGross);
        const maxPensionTax = calculateUKTax(profile, maxPensionPots);
        bestProjections = generateProjections(profile, maxPensionPots, maxPensionTax);
        const initDeficit = baseShortfalls.reduce((sum, p) => sum + (p.incomeShortfall || 0), 0);
        const newDeficit = bestProjections
          .filter((p) => p.isRetired && p.age <= maxPlanAge)
          .reduce((sum, p) => sum + (p.incomeShortfall || 0), 0);
        // Do not suggest locked pension increase if shortfall is strictly in pre-NMPA bridge years (no deficit reduction)
        if (initDeficit > 0 && initDeficit - newDeficit <= 25) return null;
        isSuccessful = newDeficit <= 25;
        const rawPct = initDeficit > 0
          ? Math.round(((initDeficit - newDeficit) / initDeficit) * 100)
          : 100;
        if (!isSuccessful && rawPct < 1) return null;
        deficitEliminatedPct = isSuccessful
          ? 100
          : Math.max(1, Math.min(99, rawPct));
      }
    }

    const annualGross = monthlyGross * 12;

    // Compute exact net cost from actual tax/NI delta (handles crossing tax bands & PA taper accurately)
    const finalPots = buildTestPots(potType, monthlyGross);
    const finalTax = calculateUKTax(profile, finalPots);
    let actualAnnualNetCost: number;
    if (potType === 'isa') {
      actualAnnualNetCost = annualGross;
    } else if (baseTax.netTakeHomePay > 0 && finalTax.netTakeHomePay > 0) {
      actualAnnualNetCost = Math.max(0, baseTax.netTakeHomePay - finalTax.netTakeHomePay);
    } else {
      const taxSaved = Math.max(0, baseTax.totalIncomeTax - finalTax.totalIncomeTax);
      const niSaved = Math.max(0, baseTax.totalNationalInsurance - finalTax.totalNationalInsurance);
      const rasBasicRelief = (potType === 'sipp' || (potType === 'workplace' && profile.pensionContributionMethod === 'relief_at_source'))
        ? annualGross * 0.20
        : 0;
      actualAnnualNetCost = Math.max(0, annualGross - rasBasicRelief - taxSaved - niSaved);
    }

    const annualNetCost = Math.round(actualAnnualNetCost);
    const monthlyNetCost = Math.round(actualAnnualNetCost / 12);
    const monthlyTaxRelief = Math.max(0, monthlyGross - monthlyNetCost);
    const effectiveReliefRate = annualGross > 0
      ? Math.max(0, Math.min(1, (annualGross - actualAnnualNetCost) / annualGross))
      : 0;

    // monthlyPotFieldValue: the value to WRITE into the pots field to produce this gross.
    // For SIPP: respects sippContributionType ('gross' vs default 'net' out-of-pocket).
    // For ISA and Workplace: the pot field IS the gross amount.
    const monthlyPotFieldValue = potType === 'sipp'
      ? ((activePots.sippContributionType === 'gross' || activePots.sippContributionType === 'employer') ? monthlyGross : Math.round(monthlyGross / 1.25))
      : monthlyGross;

    // Projected retirement pot at target retirement age
    const retObj = bestProjections?.find((p) => p.age === retAge);
    const offset = retAge - currentAge;
    // Use ?? not || so that 0% inflation is respected
    const inflFactor = Math.pow(1 + (profile.expectedInflationRate ?? 2.5) / 100, offset);
    const scale = adjustInflation ? 1 / inflFactor : 1;
    const retirementPot = Math.round((retObj?.totalPot || 0) * scale);

    const workplaceLabel = isSalarySacrifice
      ? 'Workplace Pension (Salary Sacrifice)'
      : 'Workplace Pension';

    return {
      potType,
      potLabel: potType === 'sipp'
        ? 'SIPP / Personal Pension'
        : potType === 'workplace'
          ? workplaceLabel
          : 'Stocks & Shares ISA',
      monthlyGross,
      monthlyNetCost,
      monthlyPotFieldValue,
      annualGross,
      annualNetCost,
      taxReliefRate: effectiveReliefRate,
      monthlyTaxRelief,
      workingYearsRemaining,
      isSuccessful,
      projectedRetirementPot: retirementPot,
      deficitEliminatedPct,
    };
  }

  const sippSolution = runBisection('sipp');
  const isaSolution = canContributeIsa ? runBisection('isa') : null;
  // Only run workplace bisection if user has a salary / employer relationship
  const workplaceSolution = hasWorkplaceSalary ? runBisection('workplace') : null;

  // Select best solution:
  // 1. Prioritize fully successful solutions (100% eliminated), picking lowest net take-home cost.
  // 2. When all options are partial (!isSuccessful), pick the one eliminating the highest % of deficit (tie-break: lowest net cost).
  const options = [workplaceSolution, sippSolution, isaSolution].filter(Boolean) as ContributionSolution[];
  const fullySuccessfulOptions = options.filter((o) => o.isSuccessful);
  const bestSolution = fullySuccessfulOptions.length > 0
    ? fullySuccessfulOptions.reduce((a, b) => a.monthlyNetCost <= b.monthlyNetCost ? a : b)
    : (options.length > 0
        ? options.reduce((a, b) => {
            if (b.deficitEliminatedPct !== a.deficitEliminatedPct) {
              return b.deficitEliminatedPct > a.deficitEliminatedPct ? b : a;
            }
            return b.monthlyNetCost < a.monthlyNetCost ? b : a;
          })
        : null);

  const hasSolution = bestSolution !== null;

  return {
    canContribute: true,
    hasSolution,
    workingYearsRemaining,
    sippSolution,
    isaSolution,
    workplaceSolution,
    bestSolution,
  };
}
