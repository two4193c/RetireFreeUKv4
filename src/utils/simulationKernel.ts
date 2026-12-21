/**
 * Unified Simulation Kernel — Shared pure financial primitives used across
 * projectionEngine.ts, monteCarloEngine.ts, and historicModelingEngine.ts.
 *
 * Centralizing these invariants prevents cross-engine drift in:
 * - Finite numeric sanitization & inflation compounding
 * - ISA (£20k) and LISA (£4k / age < 50) annual subscription capping
 * - Crystallised vs uncrystallised pension withdrawal & LSA (£268,275) splitting
 * - Guyton-Klinger net-withdrawal-rate dynamic spending guardrails
 */

import { ISA_ANNUAL_LIMIT, LISA_ANNUAL_LIMIT, TRIPLE_LOCK_MIN_FLOOR, LISA_PENALTY_FREE_AGE, LISA_EARLY_WITHDRAWAL_PENALTY } from '../config/ukTaxRates';
import type { UserProfile, InvestmentPots } from '../types';

export function clampFiniteNumber(
  value: unknown,
  fallback: number,
  min?: number,
  max?: number
): number {
  const n = typeof value === 'number' ? value : Number(value);
  let out = Number.isFinite(n) ? n : fallback;
  if (min !== undefined && out < min) out = min;
  if (max !== undefined && out > max) out = max;
  return out;
}

export function computeInflationFactor(inflationRatePercent: number, yearOffset: number): number {
  const rate = clampFiniteNumber(inflationRatePercent, 2.5, -50, 100) / 100;
  const yrs = Math.max(0, clampFiniteNumber(yearOffset, 0));
  return Math.pow(1 + rate, yrs);
}

export interface IsaSubscriptionResult {
  toIsa: number;
  overflow: number;
  newSubscribed: number;
}

/**
 * Enforces the annual UK ISA subscription limit (£20,000 standard or custom override).
 */
export function applyIsaSubscriptionWithCap(
  requestedAmount: number,
  subscribedSoFar: number,
  isaLimit: number = ISA_ANNUAL_LIMIT
): IsaSubscriptionResult {
  const amt = Math.max(0, clampFiniteNumber(requestedAmount, 0));
  const used = Math.max(0, clampFiniteNumber(subscribedSoFar, 0));
  const limit = Math.max(0, clampFiniteNumber(isaLimit, ISA_ANNUAL_LIMIT));
  const headroom = Math.max(0, limit - used);
  const toIsa = Math.min(amt, headroom);
  const overflow = Math.max(0, amt - toIsa);
  return {
    toIsa,
    overflow,
    newSubscribed: used + toIsa,
  };
}

export interface LisaSubscriptionResult {
  toLisaPrincipal: number;
  bonus: number;
  overflow: number;
  newIsaSubscribed: number;
  newLisaSubscribed: number;
}

/**
 * Enforces HMRC LISA rules: age < 50, £4,000/yr LISA cap, shared £20,000/yr ISA cap, and 25% bonus.
 */
export function applyLisaSubscriptionWithCap(
  requestedAmount: number,
  ownerAge: number,
  isaSubscribedSoFar: number,
  lisaSubscribedSoFar: number,
  isaLimit: number = ISA_ANNUAL_LIMIT,
  lisaLimit: number = LISA_ANNUAL_LIMIT
): LisaSubscriptionResult {
  const amt = Math.max(0, clampFiniteNumber(requestedAmount, 0));
  if (amt <= 0 || ownerAge >= 50) {
    return {
      toLisaPrincipal: 0,
      bonus: 0,
      overflow: amt,
      newIsaSubscribed: isaSubscribedSoFar,
      newLisaSubscribed: lisaSubscribedSoFar,
    };
  }
  const isaHeadroom = Math.max(0, isaLimit - Math.max(0, isaSubscribedSoFar));
  const lisaHeadroom = Math.max(0, lisaLimit - Math.max(0, lisaSubscribedSoFar));
  const toLisaPrincipal = Math.min(amt, isaHeadroom, lisaHeadroom);
  const bonus = toLisaPrincipal * 0.25;
  const overflow = Math.max(0, amt - toLisaPrincipal);
  return {
    toLisaPrincipal,
    bonus,
    overflow,
    newIsaSubscribed: isaSubscribedSoFar + toLisaPrincipal,
    newLisaSubscribed: lisaSubscribedSoFar + toLisaPrincipal,
  };
}

export interface PensionDrawSplit {
  actualGrossDrawn: number;
  crystDrawn: number;
  uncrystDrawn: number;
  taxFreeCash: number;
  taxableAmount: number;
  remainingCrystPot: number;
  remainingUncrystPot: number;
  remainingLsaAfter: number;
}

/**
 * Splits a gross DC pension withdrawal across Crystallised (100% taxable) first,
 * then Uncrystallised (25% UFPLS tax-free capped by remaining HMRC LSA).
 */
export function computePensionDrawTaxSplit(
  grossRequested: number,
  crystallisedPot: number,
  uncrystallisedPot: number,
  remainingLsa: number
): PensionDrawSplit {
  const cryst = Math.max(0, clampFiniteNumber(crystallisedPot, 0));
  const uncryst = Math.max(0, clampFiniteNumber(uncrystallisedPot, 0));
  const lsa = Math.max(0, clampFiniteNumber(remainingLsa, 0));
  const totalAvail = cryst + uncryst;
  const actualGrossDrawn = Math.min(totalAvail, Math.max(0, clampFiniteNumber(grossRequested, 0)));

  const crystDrawn = Math.min(cryst, actualGrossDrawn);
  const uncrystDrawn = Math.min(uncryst, Math.max(0, actualGrossDrawn - crystDrawn));
  const taxFreeCash = Math.min(uncrystDrawn * 0.25, lsa);
  const taxableAmount = Math.max(0, actualGrossDrawn - taxFreeCash);

  return {
    actualGrossDrawn,
    crystDrawn,
    uncrystDrawn,
    taxFreeCash,
    taxableAmount,
    remainingCrystPot: Math.max(0, cryst - crystDrawn),
    remainingUncrystPot: Math.max(0, uncryst - uncrystDrawn),
    remainingLsaAfter: Math.max(0, lsa - taxFreeCash),
  };
}

export interface GuytonKlingerStepInput {
  currentMultiplier: number;
  initialNetWithdrawalRate: number;
  /**
   * Optional direct nominal net portfolio withdrawal for the current year
   * (e.g. `Math.max(0, candidateSpend - netGuaranteedIncome)`).
   * When provided, this is divided directly by `currentPortfolioWealth` (or treated as
   * 100% withdrawal rate if `currentPortfolioWealth <= 0 && currentNetPortfolioWithdrawal > 0`),
   * without re-multiplying by `currentMultiplier` or re-applying `phaseAwareGuardrails`.
   */
  currentNetPortfolioWithdrawal?: number;
  plannedNetWithdrawalNow?: number;
  plannedNetWithdrawalAtRet?: number;
  currentPortfolioWealth: number;
  priorYearReturn: number;
  inflationRate: number;
  age: number;
  horizonEndAge: number;
  capitalPreservationThresholdPercent?: number;
  capitalPreservationCutPercent?: number;
  prosperityThresholdPercent?: number;
  prosperityIncreasePercent?: number;
  skipInflationOnNegativeReturn?: boolean;
  phaseAwareGuardrails?: boolean;
  suspendCutsInLateRetirement?: boolean;
  /** Remaining horizon years threshold for late-retirement cut suspension (default: 12). */
  lateRetirementSuspensionYears?: number;
  /**
   * Optional absolute minimum SWR floor in percent (e.g. `3.5` for 3.5%) below which
   * Capital Preservation cuts will not fire even if `currentNetRate > initialNetWithdrawalRate * (1 + threshold)`.
   * Also raises the Inflation Freeze gate to `Math.max(initialNetWithdrawalRate, safeFloor * 0.85)`.
   */
  minSafeWithdrawalRateFloorPercent?: number;
  /**
   * Optional minimum multiplier floor (e.g. `essentialFloor / baseSpendingTarget`).
   * Explicitly clamps `nextMultiplier` so it cannot ratchet down invisibly below the essential floor.
   */
  floorMultiplier?: number;
  /**
   * When true, suppresses Prosperity Raises for this year (e.g. major capital outflow year
   * or `spend_clear_debt` PCLS lump-sum year where `phasedTaxFreeIncomeThisYear > 0`).
   */
  suppressProsperityRaise?: boolean;
}

export interface GuytonKlingerStepResult {
  nextMultiplier: number;
  event?: 'cut' | 'raise' | 'freeze';
  currentNetRate: number;
  didCut: boolean;
  didRaise: boolean;
  didFreezeInflation: boolean;
  didHitFloor: boolean;
}

/**
 * Unified Guyton-Klinger dynamic spending guardrail evaluator using net portfolio withdrawal rate.
 */
export function evaluateGuytonKlingerStep(input: GuytonKlingerStepInput): GuytonKlingerStepResult {
  const {
    currentMultiplier,
    initialNetWithdrawalRate,
    currentNetPortfolioWithdrawal,
    plannedNetWithdrawalNow = 0,
    plannedNetWithdrawalAtRet = 0,
    currentPortfolioWealth,
    priorYearReturn,
    inflationRate,
    age,
    horizonEndAge,
    capitalPreservationThresholdPercent = 20,
    capitalPreservationCutPercent = 10,
    prosperityThresholdPercent = 20,
    prosperityIncreasePercent = 10,
    skipInflationOnNegativeReturn = true,
    phaseAwareGuardrails = true,
    suspendCutsInLateRetirement = true,
    lateRetirementSuspensionYears = 12,
    minSafeWithdrawalRateFloorPercent,
    floorMultiplier,
    suppressProsperityRaise = false,
  } = input;

  if (initialNetWithdrawalRate <= 0) {
    return {
      nextMultiplier: currentMultiplier,
      currentNetRate: 0,
      didCut: false,
      didRaise: false,
      didFreezeInflation: false,
      didHitFloor: false,
    };
  }

  let currentNetRate: number;
  let skipGuardrails = false;

  if (currentNetPortfolioWithdrawal !== undefined) {
    const effectiveNet = Math.max(0, currentNetPortfolioWithdrawal);
    currentNetRate = currentPortfolioWealth > 0
      ? effectiveNet / currentPortfolioWealth
      : (effectiveNet > 0 ? 1 : 0);
  } else {
    if (currentPortfolioWealth <= 0) {
      return {
        nextMultiplier: currentMultiplier,
        currentNetRate: 0,
        didCut: false,
        didRaise: false,
        didFreezeInflation: false,
        didHitFloor: false,
      };
    }
    const rawNet = Math.max(0, plannedNetWithdrawalNow * currentMultiplier);
    let effectiveNet = rawNet;

    if (phaseAwareGuardrails) {
      if (plannedNetWithdrawalNow > 0 && plannedNetWithdrawalAtRet > 0) {
        effectiveNet = rawNet * (plannedNetWithdrawalAtRet / plannedNetWithdrawalNow);
      } else {
        skipGuardrails = true;
      }
    }

    currentNetRate = effectiveNet / currentPortfolioWealth;
  }

  const presThresh = 1 + Math.max(0, capitalPreservationThresholdPercent) / 100;
  const presCut = Math.max(0, Math.min(50, capitalPreservationCutPercent)) / 100;
  const prospThresh = 1 - Math.max(0, Math.min(99, prosperityThresholdPercent)) / 100;
  const prospInc = Math.max(0, Math.min(50, prosperityIncreasePercent)) / 100;

  const safeFloorDecimal =
    minSafeWithdrawalRateFloorPercent !== undefined &&
    Number.isFinite(minSafeWithdrawalRateFloorPercent) &&
    minSafeWithdrawalRateFloorPercent > 0
      ? minSafeWithdrawalRateFloorPercent / 100
      : 0;
  const effectiveCutThresholdRate = Math.max(initialNetWithdrawalRate * presThresh, safeFloorDecimal);
  const effectiveFreezeThresholdRate =
    safeFloorDecimal > 0
      ? Math.max(initialNetWithdrawalRate, safeFloorDecimal * 0.85)
      : initialNetWithdrawalRate;

  const yearsRemaining = Math.max(0, horizonEndAge - age);
  const cutsSuspended = suspendCutsInLateRetirement && (yearsRemaining <= lateRetirementSuspensionYears || age >= 80);

  let nextMultiplier = currentMultiplier;
  let event: 'cut' | 'raise' | 'freeze' | undefined;
  let didCut = false;
  let didRaise = false;
  let didFreezeInflation = false;
  let didHitFloor = false;

  if (
    skipInflationOnNegativeReturn &&
    priorYearReturn < 0 &&
    currentNetRate > effectiveFreezeThresholdRate &&
    !cutsSuspended
  ) {
    nextMultiplier /= (1 + Math.max(-0.5, inflationRate));
    didFreezeInflation = true;
    event = 'freeze';
  }

  if (!skipGuardrails && currentNetRate > effectiveCutThresholdRate && !cutsSuspended) {
    nextMultiplier *= (1 - presCut);
    didCut = true;
    event = 'cut';
  } else if (
    !skipGuardrails &&
    !suppressProsperityRaise &&
    currentPortfolioWealth > 0 &&
    currentNetRate < initialNetWithdrawalRate * prospThresh
  ) {
    nextMultiplier *= (1 + prospInc);
    didRaise = true;
    event = 'raise';
  }

  if (
    floorMultiplier !== undefined &&
    Number.isFinite(floorMultiplier) &&
    floorMultiplier > 0 &&
    nextMultiplier < floorMultiplier
  ) {
    nextMultiplier = floorMultiplier;
    didHitFloor = true;
  }

  return { nextMultiplier, event, currentNetRate, didCut, didRaise, didFreezeInflation, didHitFloor };
}

/**
 * Returns the annual escalation multiplier for working salaries & fixed regular contributions.
 * Defaults to 1.0 (flat nominal) unless profile.enableSalaryContributionEscalation is enabled.
 */
export function getSalaryEscalationFactor(profile: UserProfile, yearOffset: number): number {
  if (!profile.enableSalaryContributionEscalation || yearOffset <= 0) {
    return 1;
  }
  const ratePct =
    profile.salaryEscalationMode === 'custom'
      ? clampFiniteNumber(profile.customSalaryEscalationPercent, profile.expectedInflationRate ?? 2.5, -10, 20)
      : clampFiniteNumber(profile.expectedInflationRate, 2.5, -10, 20);
  return Math.pow(1 + ratePct / 100, Math.max(0, yearOffset));
}

/**
 * Builds escalated copies of UserProfile and InvestmentPots for a given accumulation yearOffset
 * when enableSalaryContributionEscalation is enabled. Returns the originals untouched when disabled.
 * Statutory ISA (£20k), LISA (£4k), and Annual Allowance (£60k) limits continue to be enforced by calculateUKTax.
 */
export function buildEscalatedTaxInputs(
  profile: UserProfile,
  primaryPots: InvestmentPots,
  partnerPots: InvestmentPots,
  yearOffset: number
): {
  evalProfile: UserProfile;
  evalPrimaryPots: InvestmentPots;
  evalPartnerPots: InvestmentPots;
  escalationFactor: number;
} {
  const factor = getSalaryEscalationFactor(profile, yearOffset);
  if (factor === 1) {
    return {
      evalProfile: profile,
      evalPrimaryPots: primaryPots,
      evalPartnerPots: partnerPots,
      escalationFactor: 1,
    };
  }

  const scalePots = (p: InvestmentPots): InvestmentPots => ({
    ...p,
    workplacePensionMonthlyEmployee:
      p.workplacePensionMonthlyEmployeeType === 'fixed'
        ? (p.workplacePensionMonthlyEmployee || 0) * factor
        : p.workplacePensionMonthlyEmployee,
    sippMonthlyContribution: (p.sippMonthlyContribution || 0) * factor,
    stocksAndSharesIsaMonthlyContribution: (p.stocksAndSharesIsaMonthlyContribution || 0) * factor,
    cashIsaMonthlyContribution: (p.cashIsaMonthlyContribution || 0) * factor,
    lisaMonthlyContribution: (p.lisaMonthlyContribution || 0) * factor,
    giaMonthlyContribution: (p.giaMonthlyContribution || 0) * factor,
    cashSavingsMonthlyContribution: (p.cashSavingsMonthlyContribution || 0) * factor,
  });

  const evalPrimaryPots = scalePots(primaryPots);
  const evalPartnerPots = scalePots(partnerPots);

  const scaledOneOffs = profile.oneOffContributions
    ? profile.oneOffContributions.map((c) => {
        if (c.frequency !== 'regular_monthly') return c;
        if (c.targetPot === 'workplace_pension' && c.workplaceContributionType !== 'fixed') {
          return c; // percentage-based workplace contributions scale automatically with escalated salary
        }
        return {
          ...c,
          grossAmount: (c.grossAmount || 0) * factor,
          employeeMonthlyAmount:
            c.employeeMonthlyAmount !== undefined ? c.employeeMonthlyAmount * factor : undefined,
          employerMonthlyAmount:
            c.employerMonthlyAmount !== undefined ? c.employerMonthlyAmount * factor : undefined,
        };
      })
    : undefined;

  const evalProfile: UserProfile = {
    ...profile,
    grossAnnualSalary: (profile.grossAnnualSalary || 0) * factor,
    partnerGrossAnnualSalary:
      profile.partnerGrossAnnualSalary !== undefined
        ? profile.partnerGrossAnnualSalary * factor
        : undefined,
    partnerPots: evalPartnerPots,
    oneOffContributions: scaledOneOffs,
  };

  return {
    evalProfile,
    evalPrimaryPots,
    evalPartnerPots,
    escalationFactor: factor,
  };
}

/**
 * Computes the nominal capital reserve required at `evalAge` for upcoming planned
 * decumulation capital outflows (e.g. a future house upsize). Subtracting this reserve
 * from the portfolio denominator when evaluating Guyton-Klinger withdrawal rates prevents
 * the "phantom wealth" illusion (overspending before a big purchase) AND eliminates the
 * artificial post-purchase guardrail cut cliff once the earmarked capital leaves the pot.
 */
export function getReservedFutureCapitalForGk(
  profile: UserProfile,
  evalAge: number,
  inflationFactor: number,
  includeCurrentAge: boolean = false
): number {
  const events = profile.decumulationLifeEvents;
  if (!events || events.length === 0) return 0;

  let reserved = 0;
  for (const ev of events) {
    if (!ev || ev.enabled === false) continue;
    const isOutflow = ev.type === 'expense' || (ev.type as string) === 'outflow';
    if (!isOutflow || !(ev.amount > 0)) continue;
    const isUpcoming = includeCurrentAge ? ev.age >= evalAge : ev.age > evalAge;
    if (!isUpcoming) continue;
    reserved += ev.inflationLinked !== false ? ev.amount * inflationFactor : ev.amount;
  }
  return Math.max(0, reserved);
}

/**
 * Returns true if the profile has an enabled capital outflow >= `minAmount` (default £25,000)
 * occurring at `evalAge`. Used by Guyton-Klinger guardrails to suppress Prosperity Raises
 * in the exact year of a major capital withdrawal (e.g. a £200k house purchase).
 */
export function hasMajorCapitalOutflowAtAge(
  profile: UserProfile,
  evalAge: number,
  minAmount: number = 25000
): boolean {
  const events = profile.decumulationLifeEvents;
  if (!events || events.length === 0) return false;
  return events.some(
    (ev) =>
      ev &&
      ev.enabled !== false &&
      (ev.type === 'expense' || (ev.type as string) === 'outflow') &&
      ev.age === evalAge &&
      (ev.amount || 0) >= minAmount
  );
}

/**
 * Computes the exact working fraction w in (0, 1) of the transition calendar year when
 * targetRetirementInputMode === 'date' specifies a mid-year departure date (e.g. '2027-07-01' -> 0.50).
 * Returns 0 when retirement is age-based or falls on 1 January / outside the transition row.
 */
/**
 * Computes the cumulative UK State Pension indexation factor from Year 0 to `yearOffset`.
 * - When `enableTripleLock === true`: compounds at `max(2.5%, CPI)` (UK Triple Lock floor,
 *   matching `excelFormulaExporter.ts` Settings!B15).
 * - When `enableTripleLock === false`: compounds at plain CPI (`inflationRatePercent`),
 *   matching the PDF/UI disclosure ("CPI") rather than freezing at 0% nominal.
 */
export function computeStatePensionIndexFactor(
  inflationRatePercent: number,
  yearOffset: number,
  enableTripleLock: boolean = true
): number {
  const cpi = clampFiniteNumber(inflationRatePercent, 2.5, -50, 100) / 100;
  const yrs = Math.max(0, clampFiniteNumber(yearOffset, 0));
  const rate = enableTripleLock ? Math.max(TRIPLE_LOCK_MIN_FLOOR, cpi) : cpi;
  return Math.pow(1 + rate, yrs);
}

/**
 * Computes gross LISA withdrawal, net cash received, and HMRC 25% early-withdrawal penalty
 * (Lifetime ISA Regulations 2017, SI 2017/466 reg. 11) when drawing from a LISA before age 60.
 */
export function computeLisaWithdrawalForNetNeed(
  netNeeded: number,
  lisaBalance: number,
  ownerAge: number
): { grossDrawn: number; netReceived: number; penalty: number } {
  const need = Math.max(0, clampFiniteNumber(netNeeded, 0));
  const bal = Math.max(0, clampFiniteNumber(lisaBalance, 0));
  if (need <= 0 || bal <= 0) return { grossDrawn: 0, netReceived: 0, penalty: 0 };
  if (ownerAge >= LISA_PENALTY_FREE_AGE) {
    const grossDrawn = Math.min(bal, need);
    return { grossDrawn, netReceived: grossDrawn, penalty: 0 };
  }
  const grossRequired = need / (1 - LISA_EARLY_WITHDRAWAL_PENALTY);
  const grossDrawn = Math.min(bal, grossRequired);
  const penalty = grossDrawn * LISA_EARLY_WITHDRAWAL_PENALTY;
  const netReceived = grossDrawn - penalty;
  return { grossDrawn, netReceived, penalty };
}

/**
 * Computes the exact working fraction w in (0, 1) of the transition calendar year when
 * targetRetirementInputMode === 'date' specifies a mid-year departure date (e.g. '2027-07-01' -> 0.50).
 * Returns 0 when retirement is age-based or falls on 1 January / outside the transition row.
 */
export function getPrimaryTransitionWorkingFraction(
  profile: UserProfile,
  calendarYear: number,
  age: number,
  safeTargetRetirementAge: number
): number {
  if (
    age !== safeTargetRetirementAge ||
    profile.targetRetirementInputMode !== 'date' ||
    !profile.targetRetirementDate ||
    !/^\d{4}-\d{2}-\d{2}$/.test(profile.targetRetirementDate)
  ) {
    return 0;
  }
  const [retY, retM, retD] = profile.targetRetirementDate.slice(0, 10).split('-').map(Number);
  if (!retY || !retM || !retD || retM < 1 || retM > 12 || retY !== calendarYear) {
    return 0;
  }
  const daysInMonth = new Date(retY, retM, 0).getDate() || 30;
  const workingMonths = Math.max(0, Math.min(12, (retM - 1) + Math.max(0, retD - 1) / Math.max(28, daysInMonth)));
  const frac = workingMonths / 12;
  return frac > 0.001 && frac < 0.999 ? frac : 0;
}

/**
 * Returns the primary earner's biological age during the working portion of a split transition year
 * (e.g. DOB 1975-11-04 retiring 2027-07-01 -> Age 51 during Jan–Jun 2027, even though the calendar-year
 * row is labelled Age 52). Ensures regular monthly workplace pension/savings with endAge: 51 continue
 * through the actual H1 working months.
 */
export function getPrimaryTransitionBiologicalAge(profile: UserProfile, calendarRowAge: number): number {
  if (
    profile.targetRetirementInputMode !== 'date' ||
    !profile.targetRetirementDate ||
    !/^\d{4}-\d{2}-\d{2}$/.test(profile.targetRetirementDate) ||
    !profile.dateOfBirth ||
    !/^\d{4}-\d{2}-\d{2}$/.test(profile.dateOfBirth)
  ) {
    return calendarRowAge;
  }
  const [retY, retM, retD] = profile.targetRetirementDate.slice(0, 10).split('-').map(Number);
  const [by, bm, bd] = profile.dateOfBirth.slice(0, 10).split('-').map(Number);
  let compAge = retY - by;
  if (retM < bm || (retM === bm && retD < bd)) compAge--;
  return Math.max(18, Math.min(calendarRowAge, compAge));
}


