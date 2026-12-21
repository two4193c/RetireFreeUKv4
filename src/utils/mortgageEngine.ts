import { MortgageDebtConfig, UserProfile } from '../types';
import { getEffectiveRetirementAge } from './dateAgeUtils';

export interface AnnualMortgageStep {
  age: number;
  openingBalance: number;
  closingBalance: number;
  /** Regular contractual + regular monthly overpayment paid during this age year (£) */
  annualPaymentOutflow: number;
  /** Interest portion paid during this age year (£) */
  annualInterestPaid: number;
  /** Scheduled one-off lump sum overpayments triggered at this age (£) */
  scheduledLumpSumPaid: number;
  /** Source pot for scheduled lump sums if configured */
  scheduledLumpSumSources: Array<{
    amount: number;
    source: 'cash_savings' | 'isa' | 'pension_lump_sum' | 'custom';
  }>;
  /** Remaining principal cleared via payoffAtRetirement at targetRetirementAge (£) */
  retirementPayoffAmount: number;
  /** Early Repayment Charge incurred this year (£) */
  ercPenaltyPaid: number;
  payoffSourcePot: 'pension_lump_sum' | 'cash_savings' | 'stocks_and_shares_isa' | 'cash_isa';
}

/**
 * Calculates the standard monthly contractual mortgage payment.
 */
export function calculateMonthlyMortgagePayment(
  balance: number,
  annualRatePercent: number,
  totalMonths: number,
  repaymentType: 'repayment' | 'interest_only' = 'repayment',
  customMonthlyPayment?: number
): number {
  if (balance <= 0 || totalMonths <= 0) return 0;
  if (customMonthlyPayment !== undefined && customMonthlyPayment > 0) {
    return customMonthlyPayment;
  }
  const monthlyRate = Math.max(0, annualRatePercent) / 100 / 12;
  if (repaymentType === 'interest_only') {
    return balance * monthlyRate;
  }
  if (monthlyRate === 0) {
    return balance / totalMonths;
  }
  const factor = Math.pow(1 + monthlyRate, totalMonths);
  return (balance * (monthlyRate * factor)) / (factor - 1);
}

/**
 * Precomputes an age-indexed annual mortgage amortization schedule from profile.currentAge to maxAge.
 * Supports repayment & interest-only loans, regular monthly overpayments, age-scheduled lump sum overpayments,
 * Early Repayment Charges (ERC), property downsizing clearance coordination, and retirement lump-sum payoff.
 */
export function computeMortgageSchedule(
  profile: UserProfile,
  maxAge: number = 105
): Map<number, AnnualMortgageStep> {
  const schedule = new Map<number, AnnualMortgageStep>();
  const m: Partial<MortgageDebtConfig> | undefined = profile.mortgage;
  if (!m || !m.enabled || (m.currentBalance ?? 0) <= 0) {
    return schedule;
  }

  const startAge = Math.max(18, profile.currentAge || 35);
  const retireAge = Math.max(startAge, getEffectiveRetirementAge(profile, false));
  const totalTermMonths = Math.max(
    1,
    Math.round((m.remainingTermYears ?? 20) * 12 + (m.remainingTermMonths ?? 0))
  );
  const annualRate = m.interestRatePercent ?? 4.5;
  const monthlyRate = Math.max(0, annualRate) / 100 / 12;
  const repaymentType = m.repaymentType || 'repayment';
  const regularOverpayment = Math.max(0, m.regularMonthlyOverpayment ?? 0);
  const payoffSourcePot = m.payoffSourcePot || 'pension_lump_sum';

  const baseMonthlyPayment = calculateMonthlyMortgagePayment(
    m.currentBalance!,
    annualRate,
    totalTermMonths,
    repaymentType,
    m.customMonthlyPayment
  );

  // If downsizing is enabled at a specific age, downsizing proceeds clear remaining mortgage at that age
  const downsizeClearsAtAge =
    profile.propertyDownsizePlan?.enabled && profile.propertyDownsizePlan.downsizeAge >= startAge
      ? profile.propertyDownsizePlan.downsizeAge
      : null;

  const lumpSums = (m.lumpSumOverpayments || []).filter((ls) => ls.enabled && ls.amount > 0);

  let balance = Math.max(0, m.currentBalance!);
  let monthsElapsed = 0;

  for (let age = startAge; age <= maxAge; age++) {
    if (balance <= 0.01) break;

    const openingBalance = balance;
    let annualPaymentOutflow = 0;
    let annualInterestPaid = 0;
    let scheduledLumpSumPaid = 0;
    let retirementPayoffAmount = 0;
    let ercPenaltyPaid = 0;
    const scheduledLumpSumSources: AnnualMortgageStep['scheduledLumpSumSources'] = [];

    // If downsizing happens at the start of this age, downsizing clears the opening balance directly
    // (handled in downsizing equity calculation so we don't double-deduct from liquid pots).
    if (downsizeClearsAtAge !== null && age === downsizeClearsAtAge) {
      schedule.set(age, {
        age,
        openingBalance,
        closingBalance: 0,
        annualPaymentOutflow: 0,
        annualInterestPaid: 0,
        scheduledLumpSumPaid: 0,
        scheduledLumpSumSources: [],
        retirementPayoffAmount: 0,
        ercPenaltyPaid: 0,
        payoffSourcePot,
      });
      balance = 0;
      break;
    }

    // Payoff at retirement (at start of retirement year, unless downsizing already cleared it above)
    if (m.payoffAtRetirement && age === retireAge && balance > 0) {
      const ercActive = m.ercEndAge === undefined || age <= m.ercEndAge;
      if (m.ercEnabled && ercActive && (m.ercPercent ?? 0) > 0) {
        const allowance = openingBalance * ((m.ercThresholdPercent ?? 10) / 100);
        const excess = Math.max(0, balance - allowance);
        ercPenaltyPaid += excess * ((m.ercPercent ?? 0) / 100);
      }
      retirementPayoffAmount = balance;
      balance = 0;
      schedule.set(age, {
        age,
        openingBalance,
        closingBalance: 0,
        annualPaymentOutflow: 0,
        annualInterestPaid: 0,
        scheduledLumpSumPaid: 0,
        scheduledLumpSumSources: [],
        retirementPayoffAmount: Math.round(retirementPayoffAmount),
        ercPenaltyPaid: Math.round(ercPenaltyPaid),
        payoffSourcePot,
      });
      break;
    }

    // Scheduled one-off lump sum overpayments at this age
    let annualExtraOverpayment = 0;
    for (const ls of lumpSums) {
      if (ls.age === age && balance > 0) {
        const applied = Math.min(balance, ls.amount);
        balance -= applied;
        scheduledLumpSumPaid += applied;
        annualExtraOverpayment += applied;
        scheduledLumpSumSources.push({
          amount: applied,
          source: ls.source || 'cash_savings',
        });
      }
    }

    // 12 monthly payments within the year (up to totalTermMonths)
    for (let mo = 0; mo < 12; mo++) {
      if (balance <= 0.01 || monthsElapsed >= totalTermMonths) break;
      monthsElapsed++;

      const interest = balance * monthlyRate;
      annualInterestPaid += interest;

      if (repaymentType === 'interest_only') {
        if (monthsElapsed === totalTermMonths) {
          // Interest-only balloon maturity at end of term
          const finalPayment = balance + interest;
          annualPaymentOutflow += finalPayment;
          balance = 0;
          break;
        }
        // Interest-only: regularPrincipal is strictly 0; only regularOverpayment reduces principal
        const totalPrincipalReduction = Math.min(balance, regularOverpayment);
        annualExtraOverpayment += totalPrincipalReduction;
        annualPaymentOutflow += interest + totalPrincipalReduction;
        balance = Math.max(0, balance - totalPrincipalReduction);
      } else {
        // Repayment mortgage
        if (monthsElapsed === totalTermMonths) {
          // Settle any remaining balance + interest at end of term so underpaid loans never freeze
          const finalPayment = balance + interest;
          annualPaymentOutflow += finalPayment;
          balance = 0;
          break;
        }

        if (m.customMonthlyPayment !== undefined && m.customMonthlyPayment > 0 && baseMonthlyPayment < interest) {
          // Custom payment is less than monthly interest: capitalize unpaid interest
          const unpaidInterest = interest - baseMonthlyPayment;
          balance += unpaidInterest;
          const overpaymentApplied = Math.min(balance, regularOverpayment);
          annualExtraOverpayment += overpaymentApplied;
          annualPaymentOutflow += baseMonthlyPayment + overpaymentApplied;
          balance = Math.max(0, balance - overpaymentApplied);
        } else {
          const regularPrincipal = Math.max(0, baseMonthlyPayment - interest);
          const totalPrincipalReduction = Math.min(balance, regularPrincipal + regularOverpayment);
          const actualOverpaymentThisMonth = Math.max(0, totalPrincipalReduction - regularPrincipal);

          annualExtraOverpayment += actualOverpaymentThisMonth;
          annualPaymentOutflow += interest + totalPrincipalReduction;
          balance = Math.max(0, balance - totalPrincipalReduction);
        }
      }
    }

    const ercActive = m.ercEndAge === undefined || age <= m.ercEndAge;
    if (m.ercEnabled && ercActive && (m.ercPercent ?? 0) > 0 && annualExtraOverpayment > 0) {
      const allowance = openingBalance * ((m.ercThresholdPercent ?? 10) / 100);
      const excess = Math.max(0, annualExtraOverpayment - allowance);
      ercPenaltyPaid += excess * ((m.ercPercent ?? 0) / 100);
    }

    schedule.set(age, {
      age,
      openingBalance: Math.round(openingBalance),
      closingBalance: Math.round(balance),
      annualPaymentOutflow: Math.round(annualPaymentOutflow),
      annualInterestPaid: Math.round(annualInterestPaid),
      scheduledLumpSumPaid: Math.round(scheduledLumpSumPaid),
      scheduledLumpSumSources,
      retirementPayoffAmount: 0,
      ercPenaltyPaid: Math.round(ercPenaltyPaid),
      payoffSourcePot,
    });
  }

  return schedule;
}

/**
 * Helper to look up remaining mortgage balance at any target age.
 */
export function getRemainingMortgageAtAge(profile: UserProfile, targetAge: number): number {
  const m = profile.mortgage;
  if (!m || !m.enabled || (m.currentBalance ?? 0) <= 0) return 0;
  const startAge = Math.max(18, profile.currentAge || 35);
  if (targetAge < startAge) return m.currentBalance;
  const schedule = computeMortgageSchedule(profile, Math.max(targetAge, 105));
  const step = schedule.get(targetAge);
  if (step) return step.closingBalance;
  // If targetAge is beyond last entry in schedule, mortgage was already paid off
  return 0;
}
