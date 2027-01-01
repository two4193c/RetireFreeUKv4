import { UserProfile, InvestmentPots, TaxCalculationResult, YearProjection } from '../types';
import { getPensionAccessAge, getPartnerPensionAccessAge, getProjectedPensionAtTakeAge, getLumpSumTakeAge, getPartnerLumpSumTakeAge, getLsaLimit, calculateMaxPcls, calculatePartnerMaxPcls, calculatePartnerUKTax, buildLsaAudit } from './ukTaxEngine';
import { sanitizePots, DEFAULT_POTS, DEFAULT_PARTNER_POTS } from './defaultData';
import { solveMaximizedSpend } from './maximizedSpendSolver';
import { STATE_PENSION_FULL_ANNUAL, ISA_ANNUAL_LIMIT, CLASS3_NI_ANNUAL_RATE } from '../config/ukTaxRates';
import { MonteCarloResult } from './monteCarloEngine';
import { getProjectionEndAge, getActualSpendingTargetForAge } from './projectionEngine';
import { getEffectiveRetirementAge } from './dateAgeUtils';

export interface PlanScorecard {
  runwayYears: number;
  retirementRunwayYears: number;
  isFullyFunded: boolean;
  depletionAge?: number;
  finalPotBalance: number;
  initialSwr: number;
  grossInitialSwr?: number;
  swrStatus: 'conservative' | 'moderate' | 'elevated' | 'high';
  guaranteedFloorAmount: number;
  guaranteedFloorAtRet?: number;
  reviewableBenefitsAmount: number;
  reviewableBenefitsAtRet?: number;
  guaranteedFloorCoveragePct: number;
  floorStatus: 'robust' | 'adequate' | 'low';
  effectiveTaxRate: number;
  taxEfficiencyStatus: 'optimal' | 'moderate' | 'high_drag';
  monteCarloEstimatedSuccess: number;
}

export interface PlanMilestoneInsight {
  type: 'bridge' | 'state_pension' | 'crystallisation' | 'spending_phases' | 'mortgage_clearance';
  title: string;
  age: number;
  summary: string;
  detail: string;
  badge: string;
  badgeColor: 'indigo' | 'emerald' | 'amber' | 'purple' | 'blue';
}

export interface ActionableOpportunity {
  id: string;
  category: 'Tax Efficiency' | 'Decumulation & SWR' | 'Allowances & Reliefs' | 'Cash Buffer & Risk' | 'Estate & IHT';
  title: string;
  impactLevel: 'High Impact' | 'Medium Impact' | 'Strategic Value';
  status: 'recommended' | 'already_optimised' | 'review_suggested';
  observation: string;
  actionableStep: string;
  projectedBenefit: string;
  owner?: 'Household' | 'Primary' | 'Partner';
}

export interface ComprehensivePlanInsights {
  scorecard: PlanScorecard;
  milestones: PlanMilestoneInsight[];
  opportunities: ActionableOpportunity[];
  executiveSummary: string;
}

function calculateActualMortgageClearanceAge(profile: UserProfile): number {
  const mortgage = profile.mortgage;
  if (!mortgage || !mortgage.enabled || !mortgage.currentBalance) return profile.currentAge;
  
  let balance = mortgage.currentBalance;
  const monthlyRate = (mortgage.interestRatePercent / 100) / 12;
  const n = Math.max(1, mortgage.remainingTermYears * 12 + (mortgage.remainingTermMonths || 0));
  
  let basePmt = 0;
  if (mortgage.customMonthlyPayment) {
    basePmt = mortgage.customMonthlyPayment;
  } else if (mortgage.repaymentType === 'interest_only') {
    basePmt = balance * monthlyRate;
  } else {
    basePmt = monthlyRate > 0 ? (balance * monthlyRate * Math.pow(1 + monthlyRate, n)) / (Math.pow(1 + monthlyRate, n) - 1) : balance / n;
  }
  
  const totalMonthlyPmt = basePmt + (mortgage.regularMonthlyOverpayment || 0);
  
  const lumpSumsByMonth = new Map<number, number>();
  if (mortgage.lumpSumOverpayments) {
    mortgage.lumpSumOverpayments.forEach(ls => {
      if (ls.enabled === false) return;
      if (ls.age >= profile.currentAge) {
        const monthOffset = Math.round((ls.age - profile.currentAge) * 12);
        lumpSumsByMonth.set(monthOffset, (lumpSumsByMonth.get(monthOffset) || 0) + ls.amount);
      }
    });
  }
  
  let monthsPassed = 0;
  const maxMonths = 100 * 12; // Prevent infinite loops
  
  // If payment doesn't even cover interest, and no lump sums exist to bail it out, it's infinite.
  // We'll let the while loop hit maxMonths in that case.
  while (balance > 0 && monthsPassed < maxMonths) {
    const lumpSum = lumpSumsByMonth.get(monthsPassed) || 0;
    if (lumpSum > 0) {
      balance -= lumpSum;
      if (balance <= 0) break;
    }
    
    balance += balance * monthlyRate;
    balance -= totalMonthlyPmt;
    
    monthsPassed++;
  }
  
  // If it hit maxMonths, just return the naive term to avoid crazy numbers
  if (monthsPassed >= maxMonths) {
    return profile.currentAge + mortgage.remainingTermYears + (mortgage.remainingTermMonths || 0) / 12;
  }
  
  return profile.currentAge + (monthsPassed / 12);
}

export function computeCanonicalDecumulationTaxMetrics(
  projections: YearProjection[],
  isCouple: boolean,
  horizonAge?: number
): { totalGross: number; totalTax: number; effectiveTaxRate: number } {
  const retRows = (projections || []).filter(
    (p) => p.isRetired && (horizonAge === undefined || p.age <= horizonAge)
  );
  const totalGross = retRows.reduce((sum, p) => {
    const hasMemberNetFields =
      p.primaryNetRetirementIncome !== undefined || p.partnerNetRetirementIncome !== undefined;
    if (hasMemberNetFields) {
      const pGross = (p.primaryNetRetirementIncome ?? 0) + (p.primaryTaxPaid ?? 0);
      const qGross = isCouple ? (p.partnerNetRetirementIncome ?? 0) + (p.partnerTaxPaid ?? 0) : 0;
      return sum + pGross + qGross;
    }
    return (
      sum +
      (p.pensionDrawdown || 0) +
      (p.statePensionReceived || 0) +
      (p.dbPensionIncomeReceived || 0) +
      (p.annuityIncomeReceived || 0) +
      (p.giltLadderIncomeReceived || 0) +
      (p.taxableFixedIncomeReceived || 0) +
      (p.taxFreeFixedIncomeReceived || 0) +
      (p.isaDrawdown || 0) +
      (p.cashDrawdown || 0)
    );
  }, 0);
  const totalTax = retRows.reduce((sum, p) => sum + (p.totalTaxPaid || p.taxOnWithdrawal || 0), 0);
  const effectiveTaxRate = totalGross > 0 ? (totalTax / totalGross) * 100 : 0;
  return { totalGross, totalTax, effectiveTaxRate };
}

export function computePlanInsights(
  profile: UserProfile,
  pots: InvestmentPots,
  projections: YearProjection[] = [],
  taxResult?: TaxCalculationResult,
  monteCarloResult?: MonteCarloResult | null
): ComprehensivePlanInsights {
  const isCouple = Boolean(profile.isCouplePlanning);
  const currentAge = profile.currentAge || 40;
  const targetAge = getEffectiveRetirementAge(profile, false);
  const horizonAge = getProjectionEndAge(profile);
  const targetIncome = profile.targetRetirementIncomeAnnual || 35000;
  const priDefYears = profile.statePensionDeferralYears || 0;
  const priDefBoost = 1 + (0.058 * priDefYears);
  const priSpaAge = (profile.statePensionAge || 67) + priDefYears;
  const priAccessAge = getPensionAccessAge(profile);
  const primaryName = profile.name || 'Primary';
  const partnerName = profile.partnerName || 'Partner';

  const cleanPots = sanitizePots(pots, DEFAULT_POTS);
  const cleanPartnerPots = sanitizePots(profile.partnerPots, DEFAULT_PARTNER_POTS);

  // ---------------------------------------------------------------------------
  // 1. Evaluate Projections & Decumulation Horizon
  // ---------------------------------------------------------------------------
  const retiredProjections = projections.filter((p) => (p.isRetired || p.age >= targetAge) && p.age <= horizonAge);
  const shortfallYears = projections.filter((p) => p.isRetired && p.age <= horizonAge && (p.incomeShortfall || 0) > 25);
  const isFullyFunded = shortfallYears.length === 0 && projections.length > 0;
  const firstShortfall = shortfallYears[0];
  const depletionAge = firstShortfall?.age;

  const lastProj = projections.find((p) => p.age === horizonAge) || projections[projections.length - 1];
  const finalPotBalance = lastProj ? Math.round(lastProj.totalPot) : 0;
  const terminalAge = lastProj?.age || horizonAge;
  const terminalYears = Math.max(0, terminalAge - currentAge);
  const terminalInfRate = (profile.expectedInflationRate ?? 2.5) / 100;
  const finalPotRealBalance = Math.round(finalPotBalance / Math.pow(1 + terminalInfRate, terminalYears));
  const runwayYears = isFullyFunded
    ? Math.max(0, horizonAge - currentAge)
    : Math.max(0, (depletionAge || targetAge) - currentAge);
  const retStartAge = Math.max(currentAge, targetAge);
  const retirementRunwayYears = isFullyFunded
    ? Math.max(0, horizonAge - retStartAge)
    : Math.max(0, (depletionAge || targetAge) - retStartAge);

  // ---------------------------------------------------------------------------
  // 2. Initial SWR & Pot at Retirement
  // ---------------------------------------------------------------------------
  const retProj = projections.find((p) => p.age === targetAge) || retiredProjections[0];
  const potAtRetirement = retProj ? retProj.totalPot : 0;
  // Exclude internal PCLS->ISA/pot transfers from drawdown (wrapper transfers, not spending),
  // but INCLUDE gilt ladder maturity proceeds (portfolio capital consumed to fund expenditure).
  const privateDrawdownAtRet = retProj
    ? Math.max(0, (retProj.pensionDrawdown || 0) - (retProj.pclsReinvestedToPots || 0)) +
      (retProj.isaDrawdown || 0) +
      (retProj.cashDrawdown || 0) +
      (retProj.giltLadderIncomeReceived || 0)
    : targetIncome;

  const initialSwr = potAtRetirement > 0
    ? (privateDrawdownAtRet / potAtRetirement) * 100
    : 0;
  const grossSpendAtRet = retProj ? (retProj.targetRetirementIncome || targetIncome) : targetIncome;
  const grossInitialSwr = potAtRetirement > 0
    ? (grossSpendAtRet / potAtRetirement) * 100
    : 0;

  let swrStatus: PlanScorecard['swrStatus'] = 'conservative';
  if (potAtRetirement <= 0 && !isFullyFunded) swrStatus = 'high';
  else if (initialSwr > 5.5) swrStatus = 'high';
  else if (initialSwr > 4.2) swrStatus = 'elevated';
  else if (initialSwr > 3.4) swrStatus = 'moderate';
  else swrStatus = 'conservative';

  // ---------------------------------------------------------------------------
  // 3. Guaranteed Floor & State Pension Coverage
  // ---------------------------------------------------------------------------
  const priStatePension = profile.includeStatePension !== false
    ? (profile.statePensionAmountAnnual ?? profile.fullStatePensionAmount ?? STATE_PENSION_FULL_ANNUAL) * priDefBoost
    : 0;
  const partDefYears = profile.partnerStatePensionDeferralYears || 0;
  const partDefBoost = 1 + (0.058 * partDefYears);
  const partStatePension = isCouple && profile.partnerIncludeStatePension !== false
    ? (profile.partnerStatePensionAmountAnnual ?? profile.partnerFullStatePensionAmount ?? STATE_PENSION_FULL_ANNUAL) * partDefBoost
    : 0;
  const statePensionTotalAnnual = priStatePension + partStatePension;

  const dbPensionTotalAnnual = (profile.dbPensions || [])
    .filter((db) => {
      if (db.enabled === false) return false;
      if (db.owner === 'partner' && !isCouple) return false;
      if (db.durationOption === 'until_age' && db.endAge !== undefined && db.endAge < targetAge) return false;
      return true;
    })
    .reduce((sum, db) => sum + (db.annualIncome || 0), 0);

  const reviewableBenefitRegex = /\b(pip|dla|attendance allowance|disability|benefit)\b/i;
  const activeFixedIncomeStreams = (profile.fixedIncomeStreams || []).filter((fi) => {
    if (fi.enabled === false) return false;
    if (fi.owner === 'partner' && !isCouple) return false;
    if (fi.endAge !== undefined && fi.endAge < targetAge) return false;
    return true;
  });

  const isReviewableBenefitStream = (fi: { type?: string; name?: string }) =>
    fi.type === 'tax_free' || reviewableBenefitRegex.test(fi.name || '');

  const reviewableBenefitsAmount = activeFixedIncomeStreams
    .filter((fi) => isReviewableBenefitStream(fi))
    .reduce((sum, fi) => sum + (fi.annualAmount || 0), 0);

  const contractualFixedIncomeAmount = activeFixedIncomeStreams
    .filter((fi) => !isReviewableBenefitStream(fi))
    .reduce((sum, fi) => sum + (fi.annualAmount || 0), 0);

  const retInflFactor = Math.pow(1 + terminalInfRate, Math.max(0, (retProj?.age ?? targetAge) - currentAge));
  const annuityAnnualAtRet = retProj
    ? Math.round((retProj.annuityIncomeReceived || 0) / Math.max(1, retInflFactor))
    : 0;

  // Strictly statutory/contractual guaranteed floor (State Pension + DB + contractual fixed income + annuity) — excludes reviewable benefits like PIP
  const guaranteedFloorAmount = Math.round(
    statePensionTotalAnnual + dbPensionTotalAnnual + contractualFixedIncomeAmount + annuityAnnualAtRet
  );
  const guaranteedFloorAtRet = retProj
    ? (retProj.statePensionReceived || 0) +
      (retProj.dbPensionIncomeReceived || 0) +
      (retProj.annuityIncomeReceived || 0) +
      (retProj.taxableFixedIncomeReceived || 0)
    : contractualFixedIncomeAmount;
  const reviewableBenefitsAtRet = retProj
    ? (retProj.taxFreeFixedIncomeReceived || 0)
    : reviewableBenefitsAmount;

  const configuredPhaseEssential = profile.spendingPhases?.enabled
    ? (profile.spendingPhases.customRanges || []).find(
        (r) => targetAge >= r.startAge && targetAge <= r.endAge && (r.essentialIncomeFloor || 0) > 0
      )?.essentialIncomeFloor
    : undefined;
  const configuredEssentialFloor =
    configuredPhaseEssential && configuredPhaseEssential > 0
      ? configuredPhaseEssential
      : profile.essentialRetirementIncomeAnnual && profile.essentialRetirementIncomeAnnual > 0
      ? profile.essentialRetirementIncomeAnnual
      : undefined;
  const essentialSpending = configuredEssentialFloor
    ? Math.round(configuredEssentialFloor)
    : Math.round(targetIncome * 0.7);
  const guaranteedFloorCoveragePct = essentialSpending > 0
    ? Math.min(250, Math.round((guaranteedFloorAmount / essentialSpending) * 100))
    : 100;

  let floorStatus: PlanScorecard['floorStatus'] = 'robust';
  if (guaranteedFloorCoveragePct < 60) floorStatus = 'low';
  else if (guaranteedFloorCoveragePct < 90) floorStatus = 'adequate';
  else floorStatus = 'robust';

  // ---------------------------------------------------------------------------
  // 4. Lifetime Effective Tax Rate in Decumulation
  // ---------------------------------------------------------------------------
  const { effectiveTaxRate } = computeCanonicalDecumulationTaxMetrics(
    retiredProjections.length > 0 ? retiredProjections : projections,
    isCouple,
    horizonAge
  );

  let taxEfficiencyStatus: PlanScorecard['taxEfficiencyStatus'] = 'optimal';
  if (effectiveTaxRate > 15) taxEfficiencyStatus = 'high_drag';
  else if (effectiveTaxRate > 8) taxEfficiencyStatus = 'moderate';
  else taxEfficiencyStatus = 'optimal';

  // ---------------------------------------------------------------------------
  // 5. Estimated Monte Carlo / Stochastic Resilience
  // ---------------------------------------------------------------------------
  let monteCarloEstimatedSuccess =
    monteCarloResult?.successRate ??
    monteCarloResult?.successRateTargetAge ??
    monteCarloResult?.successRateAge85;
  if (monteCarloEstimatedSuccess === undefined) {
    if (!isFullyFunded) {
      const yearsToDepletion = (depletionAge || targetAge) - targetAge;
      monteCarloEstimatedSuccess = Math.max(
        10,
        Math.min(75, Math.round((yearsToDepletion / Math.max(1, horizonAge - targetAge)) * 80))
      );
    } else {
      if (initialSwr <= 3.3) monteCarloEstimatedSuccess = 98;
      else if (initialSwr <= 3.8) monteCarloEstimatedSuccess = 94;
      else if (initialSwr <= 4.5) monteCarloEstimatedSuccess = 85;
      else monteCarloEstimatedSuccess = 72;
    }
  }

  const scorecard: PlanScorecard = {
    runwayYears,
    retirementRunwayYears,
    isFullyFunded,
    depletionAge,
    finalPotBalance,
    initialSwr: Number(initialSwr.toFixed(2)),
    grossInitialSwr: Number(grossInitialSwr.toFixed(2)),
    swrStatus,
    guaranteedFloorAmount: Math.round(guaranteedFloorAmount),
    guaranteedFloorAtRet: Math.round(guaranteedFloorAtRet),
    reviewableBenefitsAmount: Math.round(reviewableBenefitsAmount),
    reviewableBenefitsAtRet: Math.round(reviewableBenefitsAtRet),
    guaranteedFloorCoveragePct,
    floorStatus,
    effectiveTaxRate: Number(effectiveTaxRate.toFixed(1)),
    taxEfficiencyStatus,
    monteCarloEstimatedSuccess,
  };

  // ---------------------------------------------------------------------------
  // 6. KEY STRATEGIC MILESTONES & INFLECTION POINTS
  // ---------------------------------------------------------------------------
  const milestones: PlanMilestoneInsight[] = [];
  const baseCalendarYear = new Date().getFullYear();
  const yearAtPrimaryAge = (a: number) => baseCalendarYear + Math.round(a - currentAge);
  const ageYearLabel = (a: number) => `Age ${a} (${yearAtPrimaryAge(a)})`;

  // Milestone A: Pre-Pension ISA Bridge & Pre-State-Pension Drawdown (if targetAge < State Pension Age)
  if (targetAge < priSpaAge) {
    // Sub-Milestone A1: True Inaccessible-Pension Bridge (Pre-NMPA: Retirement Age -> Pension Access Age)
    const isaBridgeEnd = Math.min(priAccessAge, priSpaAge);
    const isaBridgeYears = Math.max(0, isaBridgeEnd - targetAge);
    if (isaBridgeYears > 0) {
      let isaBridgeSpend = 0;
      for (let a = targetAge; a < isaBridgeEnd; a++) {
        isaBridgeSpend += getActualSpendingTargetForAge(profile, a);
      }
      milestones.push({
        type: 'bridge',
        title: `Pre-Pension ISA/Cash Bridge (${isaBridgeYears} ${isaBridgeYears === 1 ? 'Year' : 'Years'}, ${ageYearLabel(targetAge)}–${isaBridgeEnd} (${yearAtPrimaryAge(isaBridgeEnd)}))`,
        age: targetAge,
        summary: `Ages ${targetAge} (${yearAtPrimaryAge(targetAge)}) to ${isaBridgeEnd} (${yearAtPrimaryAge(isaBridgeEnd)}): True inaccessible-pension bridge funded from ISAs & Cash before private pensions unlock at Age ${priAccessAge}.`,
        detail: `Requires approx. £${Math.round(isaBridgeSpend).toLocaleString()} from ISAs, Cash, and LISA/GIA buffers while DC pensions remain locked until NMPA Age ${priAccessAge} (${yearAtPrimaryAge(priAccessAge)}).`,
        badge: `${isaBridgeYears}-Yr ISA Bridge`,
        badgeColor: 'indigo',
      });
    }

    // Sub-Milestone A2: Pre-State-Pension Drawdown Phase (NMPA -> State Pension Age)
    const sippBridgeStart = Math.max(targetAge, priAccessAge);
    const sippBridgeYears = Math.max(0, priSpaAge - sippBridgeStart);
    if (sippBridgeYears > 0) {
      let sippBridgeSpend = 0;
      for (let a = sippBridgeStart; a < priSpaAge; a++) {
        sippBridgeSpend += getActualSpendingTargetForAge(profile, a);
      }
      milestones.push({
        type: 'bridge',
        title: `Pre-State-Pension Drawdown Phase (${sippBridgeYears} ${sippBridgeYears === 1 ? 'Year' : 'Years'}, ${ageYearLabel(sippBridgeStart)}–${priSpaAge} (${yearAtPrimaryAge(priSpaAge)}))`,
        age: sippBridgeStart,
        summary: `Ages ${sippBridgeStart} (${yearAtPrimaryAge(sippBridgeStart)}) to ${priSpaAge} (${yearAtPrimaryAge(priSpaAge)}): Ordinary Pension & ISA drawdown prior to State Pension commencement at Age ${priSpaAge}.`,
        detail: `Funds approx. £${Math.round(sippBridgeSpend).toLocaleString()} of spending across ${sippBridgeYears} years using accessible DC pensions & ISAs, utilizing 0% Personal Allowances & 20% Basic Rate bands before State Pension starts.`,
        badge: `${sippBridgeYears}-Yr Pre-SPA Drawdown`,
        badgeColor: 'indigo',
      });
    }
  }

  // Milestone B: State Pension Commencement & Drawdown Drop
  if (profile.includeStatePension !== false && priStatePension > 0) {
    const spaProj = projections.find((p) => p.age === priSpaAge);
    const preSpaProj = projections.find((p) => p.age === priSpaAge - 1);
    const drawBefore = preSpaProj
      ? (preSpaProj.pensionDrawdown || 0) + (preSpaProj.isaDrawdown || 0) + (preSpaProj.cashDrawdown || 0)
      : targetIncome;
    const drawAfter = spaProj
      ? (spaProj.pensionDrawdown || 0) + (spaProj.isaDrawdown || 0) + (spaProj.cashDrawdown || 0)
      : Math.max(0, targetIncome - statePensionTotalAnnual);
    const dropPct =
      drawBefore > 0 ? Math.max(0, Math.round(((drawBefore - drawAfter) / drawBefore) * 100)) : 0;

    milestones.push({
      type: 'state_pension',
      title: `${isCouple ? `${primaryName} ` : ''}State Pension Inflection (${ageYearLabel(priSpaAge)})`,
      age: priSpaAge,
      summary: `${isCouple ? `${primaryName}'s ` : ''}State Pension injects £${Math.round(priStatePension).toLocaleString()}/yr of guaranteed, triple-lock income from ${yearAtPrimaryAge(priSpaAge)}.`,
      detail: `At ${ageYearLabel(priSpaAge)}, private pot withdrawal dependency drops by ${dropPct > 0 ? `${dropPct}%` : 'a substantial margin'}, dramatically reducing sequence-of-returns vulnerability for remaining retirement.`,
      badge: `+£${Math.round(priStatePension).toLocaleString()}/yr Guaranteed`,
      badgeColor: 'emerald',
    });
  }

  // Milestone B2: Partner State Pension Commencement
  if (isCouple && (profile.partnerIncludeStatePension ?? true) && partStatePension > 0) {
    const partSpaAge = (profile.partnerStatePensionAge || 67) + partDefYears;
    const partnerAgeDiff = (profile.partnerCurrentAge ?? profile.currentAge) - profile.currentAge;
    const primaryAgeAtPartSpa = partSpaAge - partnerAgeDiff;
    const partSpaYear = yearAtPrimaryAge(primaryAgeAtPartSpa);

    milestones.push({
      type: 'state_pension',
      title: `${partnerName} State Pension Inflection (${partnerName} Age ${partSpaAge} / ${partSpaYear})`,
      age: primaryAgeAtPartSpa,
      summary: `${partnerName}'s State Pension commences in ${partSpaYear}, injecting £${Math.round(partStatePension).toLocaleString()}/yr of guaranteed, triple-lock income into the household.`,
      detail: `When ${partnerName} reaches age ${partSpaAge} (${primaryName} age ${primaryAgeAtPartSpa}, ${partSpaYear}), the additional guaranteed pension provides household stability and reduces reliance on private drawdown assets.`,
      badge: `+£${Math.round(partStatePension).toLocaleString()}/yr Guaranteed`,
      badgeColor: 'emerald',
    });
  }

  // Milestone C: Mortgage Clearance / Payoff
  if (profile.mortgage?.enabled && (profile.mortgage.currentBalance || 0) > 0) {
    const clearanceAge = Math.ceil(calculateActualMortgageClearanceAge(profile));
    const isPayoffAtRetirement = profile.mortgage.payoffAtRetirement;

    if (isPayoffAtRetirement) {
      milestones.push({
        type: 'mortgage_clearance',
        title: `Mortgage Lump Sum Clearance at Retirement (${ageYearLabel(targetAge)})`,
        age: targetAge,
        summary: `Mortgage debt cleared at ${ageYearLabel(targetAge)} using ${profile.mortgage.payoffSourcePot ? profile.mortgage.payoffSourcePot.replace(/_/g, ' ') : 'pension lump sum'}.`,
        detail: `Clearing the outstanding balance eliminates monthly debt service from retirement expenditure, lowering annual required income.`,
        badge: 'Debt-Free at Retirement',
        badgeColor: 'amber',
      });
    } else if (clearanceAge <= targetAge) {
      milestones.push({
        type: 'mortgage_clearance',
        title: `Mortgage Freedom Achieved (${ageYearLabel(clearanceAge)})`,
        age: clearanceAge,
        summary: `Mortgage scheduled to be fully repaid in ${yearAtPrimaryAge(clearanceAge)} (${targetAge - clearanceAge} years before target retirement).`,
        detail: `Monthly mortgage repayments cease at ${ageYearLabel(clearanceAge)}, unlocking surplus cash flow to supercharge pension and ISA accumulation in the final years before retirement.`,
        badge: `Mortgage-Free @ ${clearanceAge}`,
        badgeColor: 'amber',
      });
    } else {
      milestones.push({
        type: 'mortgage_clearance',
        title: `Mortgage Extends into Retirement (Until ${ageYearLabel(clearanceAge)})`,
        age: targetAge,
        summary: `Mortgage continues from ${ageYearLabel(targetAge)} for ${clearanceAge - targetAge} years into retirement until ${ageYearLabel(clearanceAge)}.`,
        detail: `Ongoing monthly mortgage repayments are factored into your decumulation expenditure until the loan amortizes in full at ${ageYearLabel(clearanceAge)}.`,
        badge: `${clearanceAge - targetAge} Yrs in Retirement`,
        badgeColor: 'amber',
      });
    }
  }

  // Milestone D: Crystallisation & Tax-Free Cash Extraction
  const tranches = profile.crystallisationTranches || [];
  const activeTranches = tranches.filter((t) => t.enabled);
  const isUfplsOnly = profile.crystallisationMode === 'ufpls' && !profile.takeLumpSumAtStart;
  if (activeTranches.length > 0 && profile.crystallisationMode === 'phased_tranches') {
    const firstTrancheAge = activeTranches[0]?.age || targetAge;
    const lastTrancheAge = activeTranches[activeTranches.length - 1]?.age || 75;
    milestones.push({
      type: 'crystallisation',
      title: `Phased Crystallisation Schedule (${activeTranches.length} Tranches, ${ageYearLabel(firstTrancheAge)})`,
      age: firstTrancheAge,
      summary: `Tax-free cash (PCLS) accessed systematically in ${activeTranches.length} planned tranches between ${ageYearLabel(firstTrancheAge)} and ${ageYearLabel(lastTrancheAge)}.`,
      detail: `Phasing crystallisation retains uncrystallised pension assets within tax-sheltered investment growth, taking PCLS only when needed to fund expenditure or fill ISA wrappers.`,
      badge: `${activeTranches.length} Active Tranches`,
      badgeColor: 'purple',
    });
  } else if (isUfplsOnly) {
    const ufplsStartAge = Math.max(priAccessAge, targetAge);
    const lsaCap = getLsaLimit(profile);
    milestones.push({
      type: 'crystallisation',
      title: `Dynamic UFPLS Tax-Free Drawdown (${ageYearLabel(ufplsStartAge)})`,
      age: ufplsStartAge,
      summary: `25% of each pension withdrawal taken tax-free dynamically from ${ageYearLabel(ufplsStartAge)} under UFPLS (within £${lsaCap.toLocaleString()} LSA cap).`,
      detail: `Uncrystallised pension funds remain 100% invested for tax-sheltered compounding growth, extracting the 25% tax-free slice alongside 75% taxable income as needed.`,
      badge: 'UFPLS Dynamic 25%',
      badgeColor: 'purple',
    });
  } else {
    const stdPclsAge = getLumpSumTakeAge(profile);
    const lsaCap = getLsaLimit(profile);
    milestones.push({
      type: 'crystallisation',
      title: `Standard Tax-Free Lump Sum (PCLS) Access (${ageYearLabel(stdPclsAge)})`,
      age: stdPclsAge,
      summary: `25% Tax-Free Cash accessed from ${ageYearLabel(stdPclsAge)} under Lump Sum Allowance (LSA £${lsaCap.toLocaleString()} cap).`,
      detail: `Extracted tax-free cash can be directed to Stocks & Shares ISA, Cash Reserves, or clearing liabilities to establish a robust multi-pot decumulation buffer.`,
      badge: 'LSA Compliant',
      badgeColor: 'purple',
    });
  }

  // Milestone E: Spending Phases / Spending Smile
  const spendingPhasesConfig = profile.spendingPhases;
  if (spendingPhasesConfig?.enabled) {
    milestones.push({
      type: 'spending_phases',
      title: `Dynamic Spending Phases Active (${ageYearLabel(targetAge)})`,
      age: targetAge,
      summary: `From ${ageYearLabel(targetAge)}, expenditure adjusts dynamically across active, moderate, and mature retirement stages.`,
      detail: `Aligns portfolio decumulation with real-world retirement spending behavior, allowing higher lifestyle spend in early active retirement while protecting long-term capital for late-life care.`,
      badge: 'Spending Smile Active',
      badgeColor: 'blue',
    });
  }

  // ---------------------------------------------------------------------------
  // 7. ACTIONABLE TAX OPTIMIZATIONS & WEALTH OPPORTUNITIES
  // ---------------------------------------------------------------------------
  const partnerTaxResult = profile.isCouplePlanning ? calculatePartnerUKTax(profile, cleanPartnerPots, profile.partnerCurrentAge ?? currentAge) : null;
  const opportunities: ActionableOpportunity[] = [];

  // Helper function to evaluate Tax Trap
  const evaluateTaxTrap = (ownerName: string, tRes: TaxCalculationResult | null | undefined, salary: number, ownerPrefix: string) => {
    const is60TrapActive = Boolean(tRes?.is60PercentTaxTrap);
    const trapAmount = tRes?.taxTrapAmountInBracket || 0;
    const recommendedTrapContrib = tRes?.recommendedTaxTrapPensionContribution || 0;
    const adjustedNetIncome = tRes?.adjustedNetIncome ?? salary;

    if (is60TrapActive && trapAmount > 0) {
      opportunities.push({
        id: `tax_trap_mitigation_${ownerPrefix}`,
        category: 'Allowances & Reliefs',
        title: `${ownerName}: 60% Marginal Tax Trap Elimination (£100k–£125k Taper)`,
        impactLevel: 'High Impact',
        status: 'recommended',
        observation: `${ownerName}'s Adjusted Net Income is £${Math.round(adjustedNetIncome).toLocaleString()}, placing £${Math.round(trapAmount).toLocaleString()} in the Personal Allowance taper zone where earnings suffer an effective 60% marginal tax rate.`,
        actionableStep: `Contribute an additional £${Math.round(recommendedTrapContrib).toLocaleString()}/yr into a workplace pension or SIPP to pull Adjusted Net Income down to exactly £100,000.`,
        projectedBenefit: `Reclaims £${Math.round(trapAmount * 0.5).toLocaleString()} of tax-free Personal Allowance, saving £${Math.round(trapAmount * 0.6).toLocaleString()}/yr in income tax (60% effective relief).`,
        owner: ownerPrefix === 'primary' ? 'Primary' : 'Partner',
      });
    } else if (salary > 100000 && !is60TrapActive && adjustedNetIncome <= 100000) {
      opportunities.push({
        id: `tax_trap_optimised_${ownerPrefix}`,
        category: 'Allowances & Reliefs',
        title: `${ownerName}: 60% Tax Trap Successfully Mitigated`,
        impactLevel: 'Strategic Value',
        status: 'already_optimised',
        observation: `Gross salary of £${salary.toLocaleString()} is above £100,000, but active pension contributions of £${Math.round(tRes?.totalPensionContributionsAnnual || 0).toLocaleString()}/yr successfully reduce Adjusted Net Income to £${Math.round(adjustedNetIncome).toLocaleString()}.`,
        actionableStep: `Maintain current pension contributions to protect the full £12,570 Personal Allowance each tax year.`,
        projectedBenefit: `Successfully avoiding up to £${Math.round(Math.min(25140, (salary - 100000)) * 0.6).toLocaleString()}/yr in 60% marginal tax drag.`,
        owner: ownerPrefix === 'primary' ? 'Primary' : 'Partner',
      });
    }
  };

  // Opportunity 1: 60% Marginal Tax Trap
  const priName = profile.isCouplePlanning ? (profile.name || 'Primary') : 'Primary';
  const partName = profile.isCouplePlanning ? (profile.partnerName || 'Partner') : 'Partner';
  
  evaluateTaxTrap(profile.isCouplePlanning ? priName : 'Primary', taxResult, profile.grossAnnualSalary || 0, 'primary');
  if (profile.isCouplePlanning) {
    evaluateTaxTrap(partName, partnerTaxResult, profile.partnerGrossAnnualSalary || 0, 'partner');
  }

  // Opportunity 2: Salary Sacrifice vs Relief at Source NI Savings
  const evaluateSalarySacrifice = (ownerName: string, tRes: TaxCalculationResult | null | undefined, salary: number, method: string, ownerPrefix: string) => {
    const isSalarySacrifice = method === 'salary_sacrifice';
    const employeePensionContrib = tRes?.employeePensionContributionsAnnual || 0;
    const workplaceSacrificed = Math.max(
      0,
      (tRes?.grossIncome || 0) - (tRes?.effectiveGrossIncomeAfterSacrifice ?? (tRes?.grossIncome || 0))
    );
    if (!isSalarySacrifice && salary > 12570 && employeePensionContrib > 0) {
      const estNicSavings = Math.round(employeePensionContrib * (salary > 50270 ? 0.02 : 0.08));
      opportunities.push({
        id: `salary_sacrifice_opportunity_${ownerPrefix}`,
        category: 'Tax Efficiency',
        title: `${ownerName}: Workplace Salary Sacrifice National Insurance Optimisation`,
        impactLevel: 'High Impact',
        status: 'recommended',
        observation: `Pension contributions are currently set to '${method.replace(/_/g, ' ')}'. Paying employee National Insurance on £${Math.round(employeePensionContrib).toLocaleString()}/yr of pension contributions.`,
        actionableStep: `Switch pension contributions to workplace Salary Sacrifice (SMART pensions) if offered by the employer.`,
        projectedBenefit: `Immediately saves ~£${estNicSavings.toLocaleString()}/yr in employee National Insurance, plus potential employer NI rebate pass-through.`,
        owner: ownerPrefix === 'primary' ? 'Primary' : 'Partner',
      });
    } else if (isSalarySacrifice && (tRes?.salarySacrificeNicSavedEmployee || 0) > 0) {
      const niShieldedAmount = workplaceSacrificed > 0 ? workplaceSacrificed : employeePensionContrib;
      opportunities.push({
        id: `salary_sacrifice_active_${ownerPrefix}`,
        category: 'Tax Efficiency',
        title: `${ownerName}: Salary Sacrifice National Insurance Shield`,
        impactLevel: 'Strategic Value',
        status: 'already_optimised',
        observation: `Salary Sacrifice is enabled on the workplace pension, shielding £${Math.round(niShieldedAmount).toLocaleString()}/yr from National Insurance.`,
        actionableStep: `Continue channeling all regular salary increments and annual bonuses via salary sacrifice to maximize NI relief.`,
        projectedBenefit: `Saving £${Math.round(tRes?.salarySacrificeNicSavedEmployee || 0).toLocaleString()}/yr in employee National Insurance.`,
        owner: ownerPrefix === 'primary' ? 'Primary' : 'Partner',
      });
    }
  };

  evaluateSalarySacrifice(profile.isCouplePlanning ? priName : 'Primary', taxResult, profile.grossAnnualSalary || 0, profile.pensionContributionMethod, 'primary');
  if (profile.isCouplePlanning) {
    evaluateSalarySacrifice(partName, partnerTaxResult, profile.partnerGrossAnnualSalary || 0, profile.partnerPensionContributionMethod || profile.pensionContributionMethod, 'partner');
  }

  // Opportunity 3: State Pension NI Qualifying Years Gaps
  const evaluateStatePensionGap = (ownerName: string, includeSP: boolean, qYears: number, ownerPrefix: string) => {
    if (includeSP) {
      const qualifyingYears = qYears;
      const fullSp = (ownerPrefix === 'primary' ? profile.fullStatePensionAmount : profile.partnerFullStatePensionAmount) ?? profile.fullStatePensionAmount ?? STATE_PENSION_FULL_ANNUAL;
      if (qualifyingYears < 35) {
        const missingYears = 35 - qualifyingYears;
        const annualStatePensionLoss = Math.round(missingYears * (fullSp / 35));
        const estClass3Cost = Math.round(missingYears * CLASS3_NI_ANNUAL_RATE);
        opportunities.push({
          id: `state_pension_gap_fill_${ownerPrefix}`,
          category: 'Allowances & Reliefs',
          title: `${ownerName}: State Pension Voluntary Class 3 NI Gap Maximisation`,
          impactLevel: 'High Impact',
          status: 'recommended',
          observation: `Profile has ${qualifyingYears} qualifying years (${missingYears} years short of the 35 years required for the full New State Pension).`,
          actionableStep: `Check National Insurance record on gov.uk and consider purchasing voluntary Class 3 NI contributions (~£${estClass3Cost.toLocaleString()} total).`,
          projectedBenefit: `Boosts guaranteed State Pension by +£${annualStatePensionLoss.toLocaleString()}/yr index-linked for life, typically breaking even in under 3 years of retirement.`,
        owner: ownerPrefix === 'primary' ? 'Primary' : 'Partner',
        });
      } else {
        const spaAge = ownerPrefix === 'primary' 
          ? (profile.statePensionAge || 67) + (profile.statePensionDeferralYears || 0)
          : (profile.partnerStatePensionAge || 67) + (profile.partnerStatePensionDeferralYears || 0);
        opportunities.push({
          id: `state_pension_maxed_${ownerPrefix}`,
          category: 'Allowances & Reliefs',
          title: `${ownerName}: Full State Pension Entitlement Secured`,
          impactLevel: 'Strategic Value',
          status: 'already_optimised',
          observation: `35 qualifying National Insurance years entered (full New State Pension £${Math.round(fullSp).toLocaleString()}/yr assumed; verify via GOV.UK State Pension Forecast as pre-April 2016 contracting-out can require >35 years).`,
          actionableStep: `Maintain NI record until State Pension Age (${spaAge}).`,
          projectedBenefit: `Guarantees £${Math.round(fullSp * (horizonAge - spaAge)).toLocaleString()} of cumulative triple-lock indexed income across retirement.`,
        owner: ownerPrefix === 'primary' ? 'Primary' : 'Partner',
        });
      }
    }
  };

  evaluateStatePensionGap(profile.isCouplePlanning ? priName : 'Primary', profile.includeStatePension !== false, profile.qualifyingYears ?? 35, 'primary');
  if (profile.isCouplePlanning) {
    evaluateStatePensionGap(partName, profile.partnerIncludeStatePension !== false, profile.partnerQualifyingYears ?? 35, 'partner');
  }

  // Opportunity 4: Spousal Allowance Equalisation (Couple Mode)
  if (isCouple) {
    const priPension = cleanPots.workplacePensionBalance + cleanPots.sippBalance;
    const partPension = cleanPartnerPots.workplacePensionBalance + cleanPartnerPots.sippBalance;

    // Calculate total ongoing partner annual pension contributions
    const partnerSippMonthly = profile.partnerPots?.sippMonthlyContribution || 0;
    const partnerSippType = cleanPartnerPots.sippContributionType || 'net';
    const partnerSippAnnualGross = (partnerSippType === 'gross' || partnerSippType === 'employer')
      ? partnerSippMonthly * 12
      : partnerSippMonthly * 1.25 * 12;

    const partnerSalary = profile.partnerGrossAnnualSalary || 0;
    let partnerWorkplaceAnnualGross = 0;
    if (cleanPartnerPots.workplacePensionMonthlyEmployeeType === 'fixed') {
      partnerWorkplaceAnnualGross = (cleanPartnerPots.workplacePensionMonthlyEmployee || 0) * 12;
    } else {
      partnerWorkplaceAnnualGross = partnerSalary * ((cleanPartnerPots.workplacePensionMonthlyEmployee || 0) / 100);
    }
    const partnerEmployerMatchAnnual = partnerSalary * ((cleanPartnerPots.employerMatchPercentage || 0) / 100);
    const partnerTotalWorkplaceAnnual = partnerWorkplaceAnnualGross + partnerEmployerMatchAnnual;

    // Check recurring regular one-off contributions for partner (grossing up net SIPP relief-at-source by 1.25).
    // Exclude single lump-sum / dated potTransfers from the recurring "/yr" rate so multi-year transfers aren't overstated.
    const partnerOneOffPensionAnnual = (profile.oneOffContributions || [])
      .filter((c) => c.enabled && c.owner === 'partner' && (c.targetPot === 'sipp' || c.targetPot === 'workplace_pension') && c.frequency === 'regular_monthly')
      .reduce((sum, c) => {
        const baseAmt = c.frequency === 'regular_monthly' ? (c.grossAmount || 0) * 12 : (c.grossAmount || 0);
        const grossAmt = c.targetPot === 'sipp' && c.sippContributionType !== 'gross' && c.sippContributionType !== 'employer' ? baseAmt * 1.25 : baseAmt;
        return sum + grossAmt;
      }, 0);

    const partnerAnnualPensionContrib = partnerSippAnnualGross + partnerTotalWorkplaceAnnual + partnerOneOffPensionAnnual;

    const projectedPartnerPensionAtRet = retProj ? (retProj.partnerPensionPot || 0) : partPension;
    const projectedPrimaryPensionAtRet = retProj ? (retProj.primaryPensionPot || 0) : priPension;
    const projectedRatio = projectedPrimaryPensionAtRet > 0 ? (projectedPartnerPensionAtRet / projectedPrimaryPensionAtRet) : 1;

    const isPartnerContributionActive = partnerAnnualPensionContrib >= 2400 || partnerSippMonthly > 0;

    if (isPartnerContributionActive || (projectedRatio >= 0.4 && projectedRatio <= 2.5) || projectedPartnerPensionAtRet >= 100000) {
      opportunities.push({
        id: 'spousal_balanced',
        category: 'Tax Efficiency',
        title: 'Spousal Pension Equalisation Strategy Active',
        impactLevel: 'Strategic Value',
        status: 'already_optimised',
        observation: isPartnerContributionActive
          ? `Spousal pension funding is actively configured: £${Math.round(partnerAnnualPensionContrib).toLocaleString()}/yr is being contributed into ${profile.partnerName || 'Partner'}'s pension, building a projected pot of £${Math.round(projectedPartnerPensionAtRet).toLocaleString()} at retirement.`
          : `Spousal pension pots are well-balanced (£${Math.round(priPension).toLocaleString()} vs £${Math.round(partPension).toLocaleString()}), enabling dual Personal Allowance utilization.`,
        actionableStep: `Continue scheduled monthly spousal contributions to maximize dual Personal Allowance utilisation (£25,140/yr combined) throughout retirement.`,
        projectedBenefit: `Maximises joint tax-free Personal Allowances and basic rate tax bands in retirement, saving up to £2,514/yr in joint income tax.`,
        owner: 'Household',
      });
    } else {
      const lowerMember = (partPension < priPension) ? (profile.partnerName || 'Partner') : (profile.name || 'Primary');
      opportunities.push({
        id: 'spousal_equalisation',
        category: 'Tax Efficiency',
        title: 'Spousal Pension Equalisation & Dual Personal Allowance',
        impactLevel: 'High Impact',
        status: 'recommended',
        observation: `Significant disparity between spousal pension sizes (${profile.name || 'Primary'}: £${Math.round(priPension).toLocaleString()} vs ${profile.partnerName || 'Partner'}: £${Math.round(partPension).toLocaleString()}), and no regular spousal pension contributions are currently configured.`,
        actionableStep: `Direct new pension contributions or spousal SIPP contributions (£2,880 net / £3,600 gross for non-earners) toward ${lowerMember}.`,
        projectedBenefit: `Utilises both spouses' £12,570 Personal Allowances and 20% basic rate bands in retirement, saving up to £2,514/yr in joint income tax.`,
        owner: 'Household',
      });
    }
  }

  // Opportunity 5: Mortgage Strategy & Decumulation Cash Flow
  if (profile.mortgage?.enabled && (profile.mortgage.currentBalance || 0) > 0) {
    const mortgageBal = profile.mortgage.currentBalance;
    const clearanceAgeExact = calculateActualMortgageClearanceAge(profile);
    const clearanceAge = Math.ceil(clearanceAgeExact);
    const isPayoffAtRetirement = profile.mortgage.payoffAtRetirement;

    if (clearanceAge > targetAge && !isPayoffAtRetirement) {
      const yearsIntoRetirement = Math.max(1, clearanceAge - targetAge);
      const overpaymentText = profile.mortgage.regularMonthlyOverpayment || profile.mortgage.lumpSumOverpayments?.length
        ? " (accounting for your configured overpayments/lump sums)"
        : "";

      opportunities.push({
        id: 'mortgage_retirement_clearance',
        category: 'Decumulation & SWR',
        title: 'Mortgage Retirement Clearance Strategy',
        impactLevel: 'High Impact',
        status: 'recommended',
        observation: `Outstanding mortgage of £${Math.round(mortgageBal).toLocaleString()} (${profile.mortgage.interestRatePercent}%) is projected to extend ${yearsIntoRetirement} years into retirement${overpaymentText}.`,
        actionableStep: `Evaluate enabling 'Pay off at retirement' using 25% Tax-Free Pension Lump Sum (PCLS) or increasing monthly overpayments (currently £${profile.mortgage.regularMonthlyOverpayment || 0}/mo).`,
        projectedBenefit: `Removes ongoing monthly debt service in retirement, reducing required gross portfolio withdrawals and lowering sequence risk.`,
        owner: 'Household',
      });
    } else if (isPayoffAtRetirement || clearanceAge <= targetAge) {
      opportunities.push({
        id: 'mortgage_clearance_optimised',
        category: 'Decumulation & SWR',
        title: 'Debt-Free Retirement Trajectory',
        impactLevel: 'Strategic Value',
        status: 'already_optimised',
        observation: isPayoffAtRetirement
          ? `Mortgage is set to be fully cleared at retirement (Age ${targetAge}) using ${profile.mortgage.payoffSourcePot?.replace(/_/g, ' ') || 'pension lump sum'}.`
          : `Mortgage will be fully repaid by Age ${clearanceAge} before retirement.`,
        actionableStep: `Ensure required payoff capital remains ring-fenced and protected from market volatility.`,
        projectedBenefit: `Ensures 100% of retirement cash flow is directed to living expenditure without debt drag.`,
        owner: 'Household',
      });
    }
  }

  // Opportunity 6: GIA Bed & ISA / CGT Allowance Harvesting
  const priGia = cleanPots.giaBalance || 0;
  const partGia = isCouple ? (cleanPartnerPots.giaBalance || 0) : 0;
  const giaTotal = priGia + partGia;
  const hasActiveGiaTransfer = (profile.potTransfers || []).some(
    (t) => t.enabled && t.sourcePot === 'gia' && (t.destinationPot === 'stocks_and_shares_isa' || t.destinationPot === 'cash_isa')
  );

  if (giaTotal > 15000 && !hasActiveGiaTransfer) {
    opportunities.push({
      id: 'gia_bed_and_isa',
      category: 'Tax Efficiency',
      title: 'Annual Bed & ISA Capital Gains Harvesting',
      impactLevel: 'Medium Impact',
      status: 'recommended',
      observation: `Taxable General Investment Accounts (GIA) hold £${Math.round(giaTotal).toLocaleString()} exposed to dividend tax and capital gains tax.`,
      actionableStep: `Schedule an annual Bed & ISA transfer of £20,000 per spouse in the Pot Transfer Manager, utilizing the £3,000 annual CGT allowance.`,
      projectedBenefit: `Permanently shelters investment capital in the zero-tax ISA wrapper, eliminating future dividend and capital gains tax liabilities.`,
        owner: 'Household',
    });
  } else if (giaTotal > 0 && hasActiveGiaTransfer) {
    opportunities.push({
      id: 'gia_bed_and_isa_active',
      category: 'Tax Efficiency',
      title: 'Bed & ISA Migration Active',
      impactLevel: 'Strategic Value',
      status: 'already_optimised',
      observation: `Annual Bed & ISA transfer is actively configured to systematically drain taxable GIA assets into tax-free ISAs.`,
      actionableStep: `Continue annual executions to migrate remaining GIA capital into ISAs.`,
      projectedBenefit: `Maximizes ISA wrapper utilization and prevents dividend tax leakage.`,
        owner: 'Household',
    });
  }

  // Opportunity 7: Lump Sum Allowance (LSA £268,275) Protection Check (unified lsaAudit)
  const lsaAudit = buildLsaAudit(profile, pots, projections);
  const priAudit = lsaAudit.primary;
  const priPensionAtTake = priAudit.pensionAtTake;
  const priMaxPcls = priAudit.pcls;
  const priRawPcls = priAudit.rawPcls;

  const priTotalRawTaxFree = Math.round(priRawPcls + (priMaxPcls.dbLumpSum || 0));
  const priDbNote = priMaxPcls.dbLumpSum > 0
    ? ` + £${Math.round(priMaxPcls.dbLumpSum).toLocaleString()} DB lump sum`
    : '';
  const execPriCrystRows = (projections || []).filter((p) => (p.primaryCrystallisedThisYear || 0) > 10);
  const hasExecPriCryst = priAudit.isPhased && execPriCrystRows.length > 0;
  const latestPriDbLumpSumAge = (profile.dbPensions || [])
    .filter((db) => db.enabled !== false && (db.owner || 'primary') !== 'partner' && (db.taxFreeLumpSum || 0) > 0)
    .reduce((maxA, db) => Math.max(maxA, db.startAge || 0), 0);
  const lastExecPriRow = execPriCrystRows[execPriCrystRows.length - 1];
  const priLsaEvalAge = lastExecPriRow ? Math.max(lastExecPriRow.age, latestPriDbLumpSumAge) : 0;
  const priLsaEvalRow = priLsaEvalAge > 0
    ? ((projections || []).find((p) => p.age === priLsaEvalAge) ?? lastExecPriRow)
    : lastExecPriRow;
  const priHeadroomFallback = priAudit.isPhased
    ? priAudit.remainingUnusedHeadroom
    : Math.max(0, priMaxPcls.lsaLimit - priTotalRawTaxFree);
  const execPriLsaHeadroom = hasExecPriCryst && priLsaEvalRow?.primaryLsaRemaining !== undefined
    ? Math.max(0, Math.round(priLsaEvalRow.primaryLsaRemaining))
    : Math.round(priHeadroomFallback);

  if (priMaxPcls.isCappedByLsa) {
    const priExcess = Math.max(0, priTotalRawTaxFree - priMaxPcls.lsaLimit);
    const priDcHeadroomNote = (priMaxPcls.dbLumpSum || 0) > 0
      ? `DC LSA Cap: £${Math.round(priAudit.availableDcCap).toLocaleString()} (£${priMaxPcls.lsaLimit.toLocaleString()} - £${Math.round(priMaxPcls.dbLumpSum).toLocaleString()} DB)${priAudit.isPhased ? `, Remaining Unused after Phased Tranches: £${execPriLsaHeadroom.toLocaleString()}` : ''}. `
      : '';
    opportunities.push({
      id: 'lsa_cap_monitoring_primary',
      category: 'Tax Efficiency',
      title: 'Lump Sum Allowance (£268,275 LSA Cap) Headroom Review',
      impactLevel: 'Medium Impact',
      status: 'review_suggested',
      observation: `${priDcHeadroomNote}Full-pot 25% check (£${Math.round(priPensionAtTake).toLocaleString()}): £${priRawPcls.toLocaleString()} max PCLS${priDbNote} = £${priTotalRawTaxFree.toLocaleString()}, exceeding £${priMaxPcls.lsaLimit.toLocaleString()} LSA by £${priExcess.toLocaleString()} if fully crystallised.`,
      actionableStep: `Check for transitional LSA protection (Enhanced, Fixed, or Individual Protection) or consider redirecting future surplus savings into ISAs.`,
      projectedBenefit: `Prevents excess pension lump sum withdrawals above your LSA from being taxed at marginal income tax rates (up to 40%–45%).`,
        owner: 'Primary',
    });
  } else {
    const priHeadroom = priHeadroomFallback;
    const execPriDcPcls = hasExecPriCryst
      ? Math.min(
          Math.max(0, priMaxPcls.lsaLimit - (priMaxPcls.dbLumpSum || 0)),
          execPriCrystRows.reduce((s, p) => s + Math.round((p.primaryCrystallisedThisYear || 0) * ((profile.pclsLumpSumPercent ?? 25) / 100)), 0)
        )
      : Math.round(priAudit.scheduledDcPcls);
    const priPhasedReconcile = priAudit.isPhased
      ? ` (executed nominal phased tranches extract £${execPriDcPcls.toLocaleString()} DC PCLS, leaving £${execPriLsaHeadroom.toLocaleString()} individual LSA headroom)`
      : `, leaving £${Math.round(priHeadroom).toLocaleString()} of Lump Sum Allowance headroom`;
    const priTakeCpiFactor = Math.pow(1 + ((profile.expectedInflationRate ?? 2.5) / 100), Math.max(0, priAudit.takeAge - currentAge));
    const priPensionAtTakeReal = Math.round(priPensionAtTake / Math.max(1, priTakeCpiFactor));
    opportunities.push({
      id: 'lsa_cap_monitoring_primary',
      category: 'Tax Efficiency',
      title: 'Lump Sum Allowance (£268,275 LSA Cap) Headroom Review',
      impactLevel: 'Strategic Value',
      status: 'already_optimised',
      observation: `Age ${priAudit.takeAge} pension pots (£${Math.round(priPensionAtTake).toLocaleString()} Nominal / £${priPensionAtTakeReal.toLocaleString()} Today's £) yield £${priRawPcls.toLocaleString()} (25% Nominal)${priDbNote}${priPhasedReconcile}.`,
      actionableStep: `Your projected pension size remains securely below the LSA threshold. No immediate action required.`,
      projectedBenefit: `Ensures all available tax-free cash can be withdrawn without incurring marginal tax penalties.`,
        owner: 'Primary',
    });
  }

  if (profile.isCouplePlanning && lsaAudit.partner) {
    const partAudit = lsaAudit.partner;
    const partPensionAtTake = partAudit.pensionAtTake;
    const partMaxPcls = partAudit.pcls;
    const partRawPcls = partAudit.rawPcls;
    const partTotalRawTaxFree = Math.round(partRawPcls + (partMaxPcls.dbLumpSum || 0));
    const partDbNote = partMaxPcls.dbLumpSum > 0
      ? ` (plus £${Math.round(partMaxPcls.dbLumpSum).toLocaleString()} DB lump sum = £${partTotalRawTaxFree.toLocaleString()} total)`
      : '';

    if (partMaxPcls.isCappedByLsa) {
      const partExcess = Math.max(0, partTotalRawTaxFree - partMaxPcls.lsaLimit);
      opportunities.push({
        id: 'lsa_cap_monitoring_partner',
        category: 'Tax Efficiency',
        title: 'Partner Lump Sum Allowance (£268,275 LSA Cap) Headroom Review',
        impactLevel: 'Medium Impact',
        status: 'review_suggested',
        observation: `Partner's projected pension pots (£${Math.round(partPensionAtTake).toLocaleString()}) produce a ${profile.partnerPclsLumpSumPercent ?? 25}% tax-free cash entitlement of £${partRawPcls.toLocaleString()}${partDbNote}, which exceeds their LSA allowance of £${partMaxPcls.lsaLimit.toLocaleString()} by £${partExcess.toLocaleString()}.`,
        actionableStep: `Check for partner transitional LSA protection or consider redirecting their surplus savings into ISAs.`,
        projectedBenefit: `Prevents partner's excess pension lump sum withdrawals above their LSA from being taxed at marginal income tax rates (up to 40%–45%).`,
        owner: 'Partner',
      });
    } else {
      const partHeadroom = partAudit.isPhased
        ? partAudit.remainingUnusedHeadroom
        : Math.max(0, partMaxPcls.lsaLimit - partTotalRawTaxFree);
      opportunities.push({
        id: 'lsa_cap_monitoring_partner',
        category: 'Tax Efficiency',
        title: 'Partner Lump Sum Allowance (£268,275 LSA Cap) Headroom Review',
        impactLevel: 'Strategic Value',
        status: 'already_optimised',
        observation: `Partner's projected pension pots (£${Math.round(partPensionAtTake).toLocaleString()}) produce a tax-free cash entitlement of £${partRawPcls.toLocaleString()}${partDbNote}, leaving £${Math.round(partHeadroom).toLocaleString()} of Lump Sum Allowance headroom.`,
        actionableStep: `Partner's projected pension size remains securely below the LSA threshold. No immediate action required.`,
        projectedBenefit: `Ensures all available tax-free cash can be withdrawn without incurring marginal tax penalties.`,
        owner: 'Partner',
      });
    }
  }

  // Opportunity 8: Plan Longevity & Maximized Spend Advisory
  if (profile.maximizedSpendConfig?.enabled) {
    opportunities.push({
      id: 'maximized_spend_active',
      category: 'Decumulation & SWR',
      title: 'Maximized Spend Mode Active',
      impactLevel: 'Strategic Value',
      status: 'already_optimised',
      observation: `Your plan is actively running in Maximized Spend mode with solved sustainable spending of £${Math.round(targetIncome).toLocaleString()}/yr, calibrating portfolio depletion to Age ${profile.maximizedSpendConfig.targetEndAge || horizonAge}.`,
      actionableStep: `Review actual annual spending vs solved drawdown capacity to decide whether to enjoy higher lifestyle spending or reinvest excess surplus into ISAs.`,
      projectedBenefit: `Unlocks 100% of your portfolio's sustainable spending capacity without running out of capital.`,
        owner: 'Household',
    });
  } else if (isFullyFunded && finalPotBalance > targetIncome * 2) {
    try {
      const isProportional = profile.spendingPhases?.enabled;
      const maxSpendResult = solveMaximizedSpend({
        profile,
        pots,
        targetEndAge: horizonAge,
        targetLegacyBuffer: 0,
        spendingPattern: isProportional ? 'proportional_phases' : 'uniform',
      });

      const maxIncome = Math.round(maxSpendResult.maxAnnualIncome);
      const extraAnnual = Math.round(maxSpendResult.extraAnnualSpend);
      const boostPct = Math.round(maxSpendResult.boostPercentage);
      const retirementYearsEst = Math.max(1, horizonAge - (profile.targetRetirementAge || 60));
      const extraLifetime = Math.round(
        maxSpendResult.extraLifetimeSpend > 0
          ? maxSpendResult.extraLifetimeSpend
          : extraAnnual * retirementYearsEst
      );

      const gkSummary = monteCarloResult?.dynamicSpendingSummary;
      const gkDeliveryPct =
        gkSummary && gkSummary.avgBaselineRealSpending > 0
          ? Math.round((gkSummary.avgLifetimeRealSpendingP50 / gkSummary.avgBaselineRealSpending) * 1000) / 10
          : 100;
      const gkIsCuttingBaseline = Boolean(
        profile.dynamicSpendingRules?.enabled &&
          gkSummary &&
          gkSummary.avgBaselineRealSpending > 0 &&
          (gkDeliveryPct < 92 || gkSummary.pctRunsWithAnyCut > 50)
      );

      if (extraAnnual >= 2500 && !gkIsCuttingBaseline) {
        let actionableText = '';
        if (isProportional) {
          actionableText = `The Max Spend Solver calculated that you can scale up your planned spending phases by +${boostPct}% (+£${extraAnnual.toLocaleString()}/yr, unlocking up to +£${extraLifetime.toLocaleString()} in extra deterministic lifetime spending), or retire earlier — verify against the Stress Matrix before increasing fixed spending.`;
        } else {
          actionableText = `The Max Spend Solver calculated that you can increase baseline spending from £${Math.round(targetIncome).toLocaleString()}/yr to £${maxIncome.toLocaleString()}/yr (+£${extraAnnual.toLocaleString()}/yr, a +${boostPct}% boost), or retire earlier — verify against the Stress Matrix before increasing fixed spending.`;
        }

        opportunities.push({
          id: 'maximized_spend_potential',
          category: 'Decumulation & SWR',
          title: 'Surplus Capital Optimization & Maximized Spend Solver',
          impactLevel: 'Strategic Value',
          status: 'recommended',
          observation: `Your portfolio maintains full solvency with a projected surplus of £${finalPotBalance.toLocaleString()} (Nominal £) remaining at Age ${terminalAge}. Initial SWR is conservative (${initialSwr.toFixed(1)}%).`,
          actionableStep: actionableText,
          projectedBenefit: `Unlocks up to +£${extraLifetime.toLocaleString()} in extra lifetime lifestyle spending during retirement while maintaining deterministic solvency to Age ${horizonAge}.`,
          owner: 'Household',
        });
      } else if (gkIsCuttingBaseline && gkSummary) {
        const retRowForBuf = projections.find((p) => p.age >= targetAge);
        const lowRiskAtRetCheck = retRowForBuf
          ? (retRowForBuf.cashSavingsPot ?? 0) +
            (retRowForBuf.premiumBondsPot ?? 0) +
            (retRowForBuf.cashIsaPot ?? 0) +
            (retRowForBuf.giltLadderPot ?? 0)
          : 0;
        const cashNeedAtRetCheck = retRowForBuf
          ? Math.max(0, Math.max(0, (retRowForBuf.totalWithdrawalAmount ?? 0) - (retRowForBuf.pclsReinvestedToPots ?? 0)) + (retRowForBuf.giltLadderIncomeReceived ?? 0) + (retRowForBuf.lifeEventsExpense ?? 0))
          : 0;
        const runwayAtRetCheck =
          cashNeedAtRetCheck > 0 ? Math.round((lowRiskAtRetCheck / cashNeedAtRetCheck) * 10) / 10 : 99;
        const hasCashBufferAlready = runwayAtRetCheck >= 2.5;

        const meetsHeadlineAtMedian = gkDeliveryPct >= 99.5;
        const gkBelowTargetCutPct = (gkSummary as any)?.pctRunsWithBelowTargetCut as number | undefined;
        const gkMaterialCutPct = (gkSummary as any)?.pctRunsWithMaterialCut as number | undefined;
        const meetsMedianCutObservation =
          gkBelowTargetCutPct !== undefined
            ? `${gkBelowTargetCutPct.toFixed(1)}% of stochastic runs dip below your baseline target (${(gkMaterialCutPct ?? 0).toFixed(1)}% experience a >10% cut; ${gkSummary.pctRunsWithAnyCut.toFixed(1)}% trigger any guardrail trim including trims of prior prosperity raises)`
            : `${gkSummary.pctRunsWithAnyCut.toFixed(1)}% of stochastic runs still trigger interim guardrail spending cuts`;
        const belowMedianCutObservation =
          gkBelowTargetCutPct !== undefined
            ? `${gkBelowTargetCutPct.toFixed(1)}% dip below target; ${(gkMaterialCutPct ?? 0).toFixed(1)}% >10% cut; ${gkSummary.pctRunsWithAnyCut.toFixed(1)}% any trim`
            : `${gkSummary.pctRunsWithAnyCut.toFixed(1)}% of runs trigger cuts`;
        opportunities.push({
          id: 'maximized_spend_calibrated',
          category: 'Decumulation & SWR',
          title: meetsHeadlineAtMedian
            ? 'Frequent Guardrail Cuts Despite Strong Median Delivery'
            : 'Spending Headroom Constrained by Guardrail Cuts',
          impactLevel: 'High Impact',
          status: 'review_suggested',
          observation: meetsHeadlineAtMedian
            ? `Although deterministic projections leave a surplus and median (P50) flexible spending reaches ${gkDeliveryPct}% of target via prosperity raises, ${meetsMedianCutObservation}.`
            : `Although a straight-line deterministic projection leaves a terminal surplus, stochastic Monte Carlo Guyton-Klinger guardrails deliver a median ${gkDeliveryPct}% of your headline spending target (${belowMedianCutObservation}).`,
          actionableStep: hasCashBufferAlready
            ? `Avoid raising fixed baseline spending further; maintain your existing ${runwayAtRetCheck >= 25 ? '25+' : runwayAtRetCheck}-year cash/gilt crash buffer and smooth Go-Go spending peaks to reduce interim cut frequency.`
            : `Avoid raising fixed baseline spending further; focus on smoothing Go-Go spending peaks or building a 3-year cash/gilt crash buffer to reduce interim cut frequency.`,
          projectedBenefit: `Prevents over-committing lifestyle spending beyond what stochastic markets and the Stress Matrix can reliably sustain.`,
          owner: 'Household',
        });
      } else {
        opportunities.push({
          id: 'maximized_spend_calibrated',
          category: 'Decumulation & SWR',
          title: 'Spending Requirement Efficiently Calibrated',
          impactLevel: 'Strategic Value',
          status: 'already_optimised',
          observation: `Your baseline target spending of £${Math.round(targetIncome).toLocaleString()}/yr closely matches your portfolio's sustainable drawdown capacity (limited deterministic headroom of +£${Math.max(0, extraAnnual).toLocaleString()}/yr leaves minimal buffer for stress shocks).`,
          actionableStep: `Maintain your current spending and drawdown sequencing.`,
          projectedBenefit: `Ensures full lifetime financial independence through Age ${horizonAge}.`,
        owner: 'Household',
        });
      }
    } catch {
      opportunities.push({
        id: 'maximized_spend_potential',
        category: 'Decumulation & SWR',
        title: 'Surplus Capital Optimization & Maximized Spend Solver',
        impactLevel: 'Strategic Value',
        status: 'recommended',
        observation: `Your portfolio maintains full solvency with a projected surplus of £${finalPotBalance.toLocaleString()} (Nominal £) remaining at Age ${terminalAge}. Initial SWR is conservative (${initialSwr.toFixed(1)}%).`,
        actionableStep: `Use the 'Maximize Sustainable Spend' modal to calculate your exact personalized maximum spending capacity.`,
        projectedBenefit: `Safely unlocks maximum lifestyle spending in your active retirement years without risk of running out of capital.`,
        owner: 'Household',
      });
    }
  } else if (!isFullyFunded) {
    const deficitYears = shortfallYears.length;
    const firstDeficit = shortfallYears[0];
    opportunities.push({
      id: 'plan_shortfall_remedy',
      category: 'Decumulation & SWR',
      title: 'Deficit Closure & Portfolio Longevity Action Plan',
      impactLevel: 'High Impact',
      status: 'recommended',
      observation: `Projected capital depletion occurs at Age ${firstDeficit?.age || targetAge} (${deficitYears} years of deficit before Horizon Age ${horizonAge}).`,
      actionableStep: `Review actionable levers: 1) Increase monthly accumulation contributions; 2) Adjust retirement age by +1 to +2 years; or 3) Optimize dynamic spending phases.`,
      projectedBenefit: `Eliminates the projected capital deficit and restores 100% lifetime portfolio solvency through age ${horizonAge}.`,
        owner: 'Household',
    });
  }

  // Opportunity 8b: Early-Retirement Capital Outflow Sequence-of-Returns Ring-Fence Check
  const earlyMajorOutflows = (profile.decumulationLifeEvents || []).filter(
    (e) => e.enabled !== false && e.type === 'expense' && (e.amount || 0) >= 50000 && e.age >= targetAge && e.age <= targetAge + 10
  );
  if (earlyMajorOutflows.length > 0) {
    const primaryEvent = earlyMajorOutflows.sort((a, b) => (b.amount || 0) - (a.amount || 0))[0];
    const ringFenceStart = Math.max(profile.currentAge || 50, primaryEvent.age - 5);
    const ringFenceEnd = Math.max(ringFenceStart, primaryEvent.age - 3);
    const hasCashPclsRingFence = (profile.crystallisationTranches || []).some(
      (t) =>
        t.enabled !== false &&
        t.age >= Math.max(priAccessAge, ringFenceStart) &&
        t.age < primaryEvent.age &&
        ['cash', 'cash_savings', 'cash_isa'].includes(t.targetPot || '')
    );
    const hasGiltRingFence = Boolean(
      profile.giltLadderConfig?.enabled &&
      (profile.giltLadderConfig.endAge || 0) >= primaryEvent.age
    );
    const isRingFenced = hasCashPclsRingFence || hasGiltRingFence;

    opportunities.push({
      id: 'early_retirement_capital_ringfence',
      category: 'Decumulation & SWR',
      title: isRingFenced
        ? `Sequence-of-Returns Ring-Fence Active for Age ${primaryEvent.age} Capital Outflow`
        : `Sequence-of-Returns Ring-Fence for Age ${primaryEvent.age} Capital Outflow`,
      impactLevel: isRingFenced ? 'Strategic Value' : 'High Impact',
      status: isRingFenced ? 'already_optimised' : 'review_suggested',
      observation: isRingFenced
        ? `Your £${Math.round(primaryEvent.amount).toLocaleString()} outflow ("${primaryEvent.name}") at Age ${primaryEvent.age} is ring-fenced ahead of time via ${hasGiltRingFence ? 'a UK Gilt ladder' : 'a pre-event Cash PCLS tranche'}, shielding it from equity crash risk.`
        : `Planned £${Math.round(primaryEvent.amount).toLocaleString()} outflow ("${primaryEvent.name}") at Age ${primaryEvent.age} falls within the early-retirement sequence-risk window (retiring at Age ${targetAge}).`,
      actionableStep: isRingFenced
        ? `Maintain the ring-fenced cash/gilt buffer until the Age ${primaryEvent.age} purchase completes.`
        : `Ring-fence the £${Math.round(primaryEvent.amount).toLocaleString()} capital fund into a short-dated UK Gilt ladder or cash/money-market buffer 3–5 years prior (Ages ${ringFenceStart}–${ringFenceEnd}) rather than keeping 100% exposed to equity volatility until purchase.`,
      projectedBenefit: `Protects major planned capital spending from forced equity sales during an early-retirement market crash.`,
      owner: 'Household',
    });
  }

  // Opportunity 8d: Individual Tax-Year ISA Allowance Audit (£20,000 per person per UK tax year, 6 Apr – 5 Apr)
  // Distinguishes new ISA subscriptions (monthly + one-off + non-ISA -> ISA transfers) from ISA-to-ISA wrapper transfers.
  // Note: HMRC's 19 Nov 2026 publications revoked the proposed £12,000 under-65 Cash ISA limit; standard £20,000 limit applies.
  const insightsCurrentYear = projections[0]?.year ?? new Date().getFullYear();
  const toUkTaxYear = (dateStr?: string, fallbackYear?: number): string => {
    if (dateStr && /^\d{4}-\d{2}-\d{2}/.test(dateStr)) {
      const y = Number(dateStr.slice(0, 4));
      const m = Number(dateStr.slice(5, 7));
      const d = Number(dateStr.slice(8, 10));
      const startYr = m < 4 || (m === 4 && d < 6) ? y - 1 : y;
      return `${startYr}/${String(startYr + 1).slice(-2)}`;
    }
    const y = fallbackYear ?? insightsCurrentYear;
    return `${y}/${String(y + 1).slice(-2)}`;
  };
  const isIsaPotType = (p?: string) => p === 'stocks_and_shares_isa' || p === 'cash_isa' || p === 'lisa';
  const checkMemberIsaBreaches = (isPartnerMember: boolean) => {
    const memberLabel = isPartnerMember ? (profile.partnerName || 'Partner') : (profile.name || 'Primary');
    const memberCurAge = isPartnerMember ? (profile.partnerCurrentAge ?? currentAge) : currentAge;
    const memberRetAge = isPartnerMember ? (profile.partnerTargetRetirementAge ?? targetAge) : targetAge;
    const mPots = isPartnerMember ? (profile.partnerPots || DEFAULT_PARTNER_POTS) : pots;
    const monthlyIsaAnnual =
      ((mPots.stocksAndSharesIsaMonthlyContribution || 0) +
        (mPots.cashIsaMonthlyContribution || 0) +
        (mPots.lisaMonthlyContribution || 0)) * 12;

    const byTaxYear = new Map<string, { total: number; items: string[] }>();
    const addSub = (ty: string, amt: number, desc: string) => {
      if (amt <= 0) return;
      const cur = byTaxYear.get(ty) || { total: 0, items: [] };
      cur.total += amt;
      cur.items.push(`${desc} (£${Math.round(amt).toLocaleString()})`);
      byTaxYear.set(ty, cur);
    };

    const accumYears = Math.max(1, Math.min(15, memberRetAge - memberCurAge));
    for (let i = 0; i < accumYears; i++) {
      const ty = `${insightsCurrentYear + i}/${String(insightsCurrentYear + i + 1).slice(-2)}`;
      if (monthlyIsaAnnual > 0) addSub(ty, monthlyIsaAnnual, 'Monthly ISA');
    }

    (profile.oneOffContributions || [])
      .filter((c) => c.enabled !== false && c.frequency === 'one_off' && isIsaPotType(c.targetPot) && (isPartnerMember ? c.owner === 'partner' : (c.owner || 'primary') !== 'partner'))
      .forEach((c) => {
        const fallbackYr = c.startAge !== undefined ? insightsCurrentYear + Math.max(0, c.startAge - memberCurAge) : insightsCurrentYear;
        const ty = toUkTaxYear(c.date, fallbackYr);
        addSub(ty, c.grossAmount || 0, c.name || 'One-off ISA');
      });

    (profile.potTransfers || [])
      .filter((pt) => pt.enabled !== false && isIsaPotType(pt.destinationPot) && !isIsaPotType(pt.sourcePot) && (isPartnerMember ? (pt.destinationOwner || pt.owner) === 'partner' : (pt.destinationOwner || pt.owner || 'primary') !== 'partner'))
      .forEach((pt) => {
        const fallbackYr = pt.transferAge !== undefined ? insightsCurrentYear + Math.max(0, pt.transferAge - memberCurAge) : insightsCurrentYear;
        const ty = toUkTaxYear(pt.transferDate, fallbackYr);
        addSub(ty, pt.amount || 0, pt.name || 'Savings -> ISA');
      });

    const breaches: { ty: string; total: number; excess: number; items: string[] }[] = [];
    byTaxYear.forEach((val, ty) => {
      if (val.total > ISA_ANNUAL_LIMIT + 1) {
        breaches.push({ ty, total: Math.round(val.total), excess: Math.round(val.total - ISA_ANNUAL_LIMIT), items: val.items });
      }
    });
    if (breaches.length > 0) {
      const worst = breaches.sort((a, b) => b.excess - a.excess)[0];
      opportunities.push({
        id: isPartnerMember ? 'individual_isa_allowance_breach_partner' : 'individual_isa_allowance_breach',
        category: 'Allowances & Reliefs',
        title: `${memberLabel}: Individual £20,000 ISA Allowance Breach (${worst.ty})`,
        impactLevel: 'High Impact',
        status: 'review_suggested',
        observation: `Planned new ISA subscriptions for ${memberLabel} in tax year ${worst.ty} total £${worst.total.toLocaleString()} (${worst.items.join(' + ')}), exceeding the £20,000 individual HMRC annual ISA limit by £${worst.excess.toLocaleString()}.`,
        actionableStep: profile.isCouplePlanning
          ? `Redirect £${worst.excess.toLocaleString()} of ${memberLabel}'s ${worst.ty} non-ISA transfer/contribution into your partner's unused £20,000 ISA allowance, or defer it past 6 April into the next tax year.`
          : `Reduce or defer £${worst.excess.toLocaleString()} of ${worst.ty} ISA subscriptions into the next UK tax year (post-6 April) or hold temporarily in Cash/GIA.`,
        projectedBenefit: `Prevents an HMRC ISA oversubscription breach and invalidation of tax-free wrapper status.`,
        owner: isPartnerMember ? 'Partner' : 'Primary',
      });
    }
  };
  checkMemberIsaBreaches(false);
  if (profile.isCouplePlanning) {
    checkMemberIsaBreaches(true);
  }

  // Opportunity 8c: Quantified 3-Year Cash/Gilt Crash Buffer at Retirement Start
  const firstRetiredProj = projections.find((p) => p.age >= targetAge);
  if (firstRetiredProj) {
    const lowRiskAtRet =
      (firstRetiredProj.cashSavingsPot ?? 0) +
      (firstRetiredProj.premiumBondsPot ?? 0) +
      (firstRetiredProj.cashIsaPot ?? 0) +
      (firstRetiredProj.giltLadderPot ?? 0);
    const cashNeedAtRet = Math.max(
      0,
      Math.max(0, (firstRetiredProj.totalWithdrawalAmount ?? 0) - (firstRetiredProj.pclsReinvestedToPots ?? 0)) + (firstRetiredProj.giltLadderIncomeReceived ?? 0) + (firstRetiredProj.lifeEventsExpense ?? 0)
    );
    const runwayAtRet = cashNeedAtRet > 0 ? Math.round((lowRiskAtRet / cashNeedAtRet) * 10) / 10 : 99;
    if (cashNeedAtRet > 0 && runwayAtRet < 2.5) {
      const topUpNeeded = Math.max(0, Math.round(3 * cashNeedAtRet - lowRiskAtRet));
      if (topUpNeeded >= 5000) {
        opportunities.push({
          id: 'sequence_risk_cash_buffer',
          category: 'Decumulation & SWR',
          title: `Build a 3-Year Cash/Gilt Crash Buffer Before Age ${targetAge}`,
          impactLevel: 'High Impact',
          status: 'review_suggested',
          observation: `At retirement (Age ${firstRetiredProj.age}), your low-risk liquid reserves (£${Math.round(lowRiskAtRet).toLocaleString()}) cover only ${runwayAtRet} years of your £${Math.round(cashNeedAtRet).toLocaleString()}/yr portfolio cash need — below the recommended 3-year sequence-of-returns crash buffer.`,
          actionableStep: `Shift approx. £${topUpNeeded.toLocaleString()} from equities (e.g. S&S ISA) into a short-dated UK Gilt ladder, Cash ISA, or Premium Bonds before retiring at Age ${targetAge} so an early market downturn cannot force depressed equity sales.`,
          projectedBenefit: `Lifts retirement-start crash runway from ${runwayAtRet} yrs to 3.0 yrs, protecting early bridge years against sequence-of-returns risk.`,
          owner: 'Household',
        });
      }
    }

    // Protected Cash Reserve Audit: reconcile required protected reserve vs available Cash Savings & eligible Cash/ISA/PB
    if (profile.protectedCashBuffer?.enabled && (profile.protectedCashBuffer.ranges || []).length > 0) {
      const activeRangeAtRet = (profile.protectedCashBuffer.ranges || []).find(
        (r) => firstRetiredProj.age >= r.startAge && (!r.endAge || firstRetiredProj.age <= r.endAge)
      );
      if (activeRangeAtRet && (activeRangeAtRet.amount || 0) > 0) {
        const retInflFactor = Math.pow(1 + ((profile.expectedInflationRate ?? 2.5) / 100), Math.max(0, firstRetiredProj.age - currentAge));
        const reqReserveReal = Math.round(activeRangeAtRet.amount || 0);
        const cashSavingsReal = Math.round((firstRetiredProj.cashSavingsPot ?? 0) / Math.max(1, retInflFactor));
        const eligibleCashReal = Math.round(
          ((firstRetiredProj.cashSavingsPot ?? 0) + (firstRetiredProj.premiumBondsPot ?? 0) + (firstRetiredProj.cashIsaPot ?? 0)) /
          Math.max(1, retInflFactor)
        );
        if (cashSavingsReal < reqReserveReal - 250) {
          const cashGap = reqReserveReal - cashSavingsReal;
          const coveredByIsaPb = eligibleCashReal >= reqReserveReal;
          opportunities.push({
            id: 'protected_cash_reserve_audit',
            category: 'Decumulation & SWR',
            title: `Protected Cash Reserve Audit (Age ${firstRetiredProj.age})`,
            impactLevel: coveredByIsaPb ? 'Strategic Value' : 'Medium Impact',
            status: coveredByIsaPb ? 'already_optimised' : 'review_suggested',
            observation: `Target protected cash reserve is £${reqReserveReal.toLocaleString()} (Today's £), while Age ${firstRetiredProj.age} Cash Savings alone are £${cashSavingsReal.toLocaleString()} (gap £${cashGap.toLocaleString()}). Total eligible cash reserves (Cash Savings + Cash ISA + Premium Bonds) are £${eligibleCashReal.toLocaleString()} Today's £.`,
            actionableStep: coveredByIsaPb
              ? `No immediate cash shortfall: Cash ISA / Premium Bonds cover the £${cashGap.toLocaleString()} gap above Cash Savings, though Cash Savings alone remain below the £${reqReserveReal.toLocaleString()} ring-fence.`
              : `Top up Cash Savings / Cash ISA by £${Math.round(reqReserveReal - eligibleCashReal).toLocaleString()} before Age ${firstRetiredProj.age} so eligible reserves meet your £${reqReserveReal.toLocaleString()} protected floor.`,
            projectedBenefit: `Ensures your protected emergency reserve reconciles transparently against actual eligible cash accounts.`,
            owner: 'Household',
          });
        }
      }
    }
  }

  // Opportunity 9: Inheritance Tax & Estate Planning
  const totalAssetsNow =
    Object.values(cleanPots).reduce((sum, val) => (typeof val === 'number' ? sum + val : sum), 0) +
    (isCouple
      ? Object.values(cleanPartnerPots).reduce((sum, val) => (typeof val === 'number' ? sum + val : sum), 0)
      : 0);

  if (totalAssetsNow > 650000 || finalPotBalance > 500000) {
    const highTerminalPot = finalPotBalance >= 1000000;
    const hasGuardrailIhtParadox = highTerminalPot && Boolean(profile.dynamicSpendingRules?.enabled);
    opportunities.push({
      id: 'iht_estate_planning',
      category: 'Estate & IHT',
      title: hasGuardrailIhtParadox
        ? 'Guardrail-vs-IHT Paradox: Post-April 2027 Pension Double-Taxation'
        : 'Post-April 2027 Pension IHT Integration & Estate Planning',
      impactLevel: highTerminalPot ? 'High Impact' : 'Strategic Value',
      status: 'review_suggested',
      observation: hasGuardrailIhtParadox
        ? `Under post-April 2027 rules, leaving £${Math.round(finalPotBalance).toLocaleString()} unspent to Age ${terminalAge} exposes unused post-75 pensions to a 52%–67% combined tax hit (40% IHT + 20%–40% beneficiary income tax) — even while Guyton-Klinger guardrails are cutting your 60s–70s lifestyle.`
        : highTerminalPot
        ? `Under April 2027 IHT rules, leaving £${Math.round(finalPotBalance).toLocaleString()} unspent to Age ${terminalAge} exposes your estate to 40% IHT, RNRB taper, and 20%–40% beneficiary income tax on post-75 pensions (52%–67% combined hit).`
        : `Under Autumn 2024 UK Budget legislation, unspent defined contribution pensions enter the scope of Inheritance Tax (IHT) from April 2027.`,
      actionableStep: hasGuardrailIhtParadox
        ? `Relax upper spending guardrails or accelerate pension drawdowns in ${isCouple ? "both spouses'" : 'your'} 20% band (60s–70s) to enjoy higher Go-Go spending or fund exempt gifts rather than hoarding surplus for HMRC.`
        : highTerminalPot
        ? `Accelerate drawdowns in ${isCouple ? "both spouses'" : 'your'} 20% band (60s–70s) to fund higher spending or exempt gifts instead of hoarding to Age ${terminalAge}.`
        : `Model your IHT exposure in the Estate Planning tab, utilizing spousal exemptions, annual £3,000 gifting allowances, and normal expenditure from income rules.`,
      projectedBenefit: `Replaces a 52%–67% post-75 pension double-tax hit with 20% basic-rate drawdown or exempt lifetime gifting.`,
      owner: 'Household',
    });
  }

  // ---------------------------------------------------------------------------
  // 8. EXECUTIVE SUMMARY TEXT
  // ---------------------------------------------------------------------------
  let executiveSummary = '';
  const execGkSum = monteCarloResult?.dynamicSpendingSummary;
  const execGkDeliveryPct =
    execGkSum && execGkSum.avgBaselineRealSpending > 0
      ? Math.round((execGkSum.avgLifetimeRealSpendingP50 / execGkSum.avgBaselineRealSpending) * 1000) / 10
      : 100;
  const execHasGkCuts = Boolean(
    profile.dynamicSpendingRules?.enabled &&
      execGkSum &&
      execGkSum.avgBaselineRealSpending > 0 &&
      (execGkDeliveryPct < 92 || execGkSum.pctRunsWithAnyCut > 50)
  );
  if (isFullyFunded) {
    const realSuffix = profile.adjustForInflation !== false ? `, £${finalPotRealBalance.toLocaleString()} in Today's £` : '';
    if (execHasGkCuts && execGkSum) {
      const execBelowTargetPct = (execGkSum as any)?.pctRunsWithBelowTargetCut as number | undefined;
      const execMaterialCutPct = (execGkSum as any)?.pctRunsWithMaterialCut as number | undefined;
      const execCutPhrase =
        execBelowTargetPct !== undefined
          ? `${Math.round(execBelowTargetPct)}% dip below target; ${Math.round(execMaterialCutPct ?? 0)}% >10% cut`
          : `${execGkSum.pctRunsWithAnyCut.toFixed(0)}% of runs trigger cuts`;
      executiveSummary = `On a deterministic basis, your portfolio remains solvent through age ${horizonAge} with a projected terminal surplus of £${finalPotBalance.toLocaleString()} (Nominal £ at Age ${terminalAge}${realSuffix}). However, under stochastic markets Guyton-Klinger guardrails preserve portfolio solvency by delivering a median ${execGkDeliveryPct}% of your headline spending target (${execCutPhrase}) — portfolio survival and full-lifestyle delivery are distinct outcomes.`;
    } else {
      executiveSummary = `Your retirement plan is in a strong, sustainable position. Based on a target retirement age of ${targetAge} and a desired net income of £${targetIncome.toLocaleString()}/yr, your portfolio supports full expenditure through age ${horizonAge} with a projected terminal surplus of £${finalPotBalance.toLocaleString()} (Nominal £ at Age ${terminalAge}${realSuffix}). Your initial Safe Withdrawal Rate of ${initialSwr.toFixed(1)}% and guaranteed floor coverage of ${guaranteedFloorCoveragePct}% provide robust protection against market sequence risk.`;
    }
  } else {
    executiveSummary = `Your retirement plan projects a capital shortfall starting at age ${depletionAge || targetAge} (${Math.max(0, (depletionAge || targetAge) - targetAge)} years post-retirement). While early retirement is funded, maintaining your net target of £${targetIncome.toLocaleString()}/yr requires strategic adjustments. Implementing salary sacrifice optimizations, spousal allowance equalisation, or adjusting spending phases can close this deficit and secure lifetime solvency.`;
  }

  return {
    scorecard,
    milestones,
    opportunities,
    executiveSummary,
  };
}
