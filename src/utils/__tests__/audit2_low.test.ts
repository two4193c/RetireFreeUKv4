import { describe, it, expect } from 'vitest';
import { DEFAULT_PROFILE, DEFAULT_POTS, ZERO_POTS } from '../defaultData';
import {
  calculateUKTax,
  getLsaLimit,
  getPartnerLsaLimit,
  getProjectedPensionAtAccessAge,
} from '../ukTaxEngine';
import { getTotalFeePercent } from '../assetAllocation';
import { getTargetIncomeForAge, getEssentialFloorForAge } from '../projectionEngine';
import { getProjectedPotBalance } from '../potTransferUtils';
import { runHistoricModelingSimulation } from '../historicModelingEngine';
import { UserProfile, InvestmentPots } from '../../types';

describe('Full Audit Low-Severity Fixes (audit2_low)', () => {
  it('getLsaLimit & getPartnerLsaLimit respect statutory IP2014 floor (£312,500) and custom IP2014/IP2016 values', () => {
    const ip14Default: UserProfile = { ...DEFAULT_PROFILE, lsaProtectionType: 'individual_2014', customLsaAllowance: undefined };
    expect(getLsaLimit(ip14Default)).toBe(312500);

    const ip14Custom: UserProfile = { ...DEFAULT_PROFILE, lsaProtectionType: 'individual_2014', customLsaAllowance: 350000 };
    expect(getLsaLimit(ip14Custom)).toBe(350000);

    const partIp16Custom: UserProfile = { ...DEFAULT_PROFILE, partnerLsaProtectionType: 'individual_2016', partnerCustomLsaAllowance: 295000 };
    expect(getPartnerLsaLimit(partIp16Custom)).toBe(295000);
  });

  it('calculateUKTax only flags PCLS recycling within +/- 2 years of take age when evalAge is specified', () => {
    const profile: UserProfile = {
      ...DEFAULT_PROFILE,
      currentAge: 35,
      dateOfBirth: '1991-06-15', // NMPA = 57
      targetRetirementAge: 60,
      takeLumpSumAtStart: true,
      crystallisationMode: 'upfront',
      oneOffContributions: [
        {
          id: 'oo-1',
          name: 'Early SIPP Topup',
          owner: 'primary',
          targetPot: 'sipp',
          frequency: 'one_off',
          grossAmount: 20000,
          startAge: 35,
          enabled: true,
        },
      ],
    };
    const pots: InvestmentPots = { ...ZERO_POTS, sippBalance: 200000 };
    const earlyResult = calculateUKTax(profile, pots, false, 35);
    expect(earlyResult.isPclsRecyclingRisk).toBe(false);
  });

  it('calculateUKTax uses post-sacrifice salary for eligibleEarnings under salary sacrifice', () => {
    const profile: UserProfile = {
      ...DEFAULT_PROFILE,
      grossAnnualSalary: 50000,
      pensionContributionMethod: 'salary_sacrifice',
    };
    const pots: InvestmentPots = {
      ...ZERO_POTS,
      workplacePensionMonthlyEmployee: 1000, // £12,000/yr sacrificed -> £38,000 post-sacrifice
      workplacePensionMonthlyEmployeeType: 'fixed',
    };
    const res = calculateUKTax(profile, pots);
    expect(res.eligibleEarnings).toBe(38000);
  });

  it('getProjectedPensionAtAccessAge stops adding contributions after targetRetirementAge for early retirees', () => {
    const earlyRetProfile: UserProfile = {
      ...DEFAULT_PROFILE,
      currentAge: 50,
      dateOfBirth: '1976-06-15', // NMPA 57
      targetRetirementAge: 52,
      expectedInvestmentReturn: 0,
    };
    const pots: InvestmentPots = { ...ZERO_POTS, workplacePensionBalance: 100000 };
    // Only 2 years of contributions (ages 50 & 51), NOT 7 years (ages 50..56)
    const proj = getProjectedPensionAtAccessAge(earlyRetProfile, pots, 10000);
    expect(proj).toBe(120000);
  });

  it('getTargetIncomeForAge falls back to base target (not legacy 3-phase) on gaps between custom ranges', () => {
    const profile: UserProfile = {
      ...DEFAULT_PROFILE,
      targetRetirementIncomeAnnual: 42000,
      spendingPhases: {
        enabled: true,
        goGoEndAge: 74,
        goGoIncomeAnnual: 35000,
        slowGoEndAge: 84,
        slowGoIncomeAnnual: 28000,
        noGoIncomeAnnual: 22000,
        customRanges: [
          { id: 'r1', name: 'Early', startAge: 60, endAge: 65, annualTargetIncome: 50000 },
          { id: 'r2', name: 'Late', startAge: 75, endAge: 95, annualTargetIncome: 30000 },
        ],
      },
    };
    expect(getTargetIncomeForAge(profile, 70)).toBe(42000);
  });

  it('getEssentialFloorForAge respects explicit £0 essential floor', () => {
    const profile: UserProfile = {
      ...DEFAULT_PROFILE,
      targetRetirementIncomeAnnual: 40000,
      essentialRetirementIncomeAnnual: 0,
      spendingPhases: { enabled: false },
    };
    expect(getEssentialFloorForAge(profile, 65)).toBe(0);
  });

  it('getTotalFeePercent supports balance-weighted per-pot fees and clamps negative fees to 0', () => {
    const fees = {
      enabled: true,
      platformFeePercent: 0.25,
      fundFeePercent: 0.4,
      advisorFeePercent: 0,
      perPotFeesEnabled: true,
      primaryPots: {
        workplacePension: { platformFeePercent: 0.2, fundFeePercent: 0.8, advisorFeePercent: 0 }, // 1.0%
        cashIsa: { platformFeePercent: 0, fundFeePercent: 0, advisorFeePercent: 0 }, // 0.0%
      },
    };
    const balances: InvestmentPots = {
      ...ZERO_POTS,
      workplacePensionBalance: 100000,
      cashIsaBalance: 0,
    };
    expect(getTotalFeePercent(fees, balances)).toBe(1);
  });

  it('getProjectedPotBalance returns £0 for partner owner when isCouplePlanning is false and caps monthly LISA at £4k/yr', () => {
    const singleProfile: UserProfile = {
      ...DEFAULT_PROFILE,
      isCouplePlanning: false,
      currentAge: 35,
      expectedInvestmentReturn: 0,
      potReturnOverrides: { ...DEFAULT_PROFILE.potReturnOverrides!, enabled: true, lisaReturn: 0 },
    };
    const pots: InvestmentPots = {
      ...ZERO_POTS,
      workplacePensionBalance: 100000,
      lisaBalance: 0,
      lisaMonthlyContribution: 1000, // £12k/yr entered, must cap at £4k/yr + £1k bonus = £5k/yr
    };
    const now = new Date('2026-04-06T00:00:00Z');
    expect(getProjectedPotBalance(singleProfile, pots, 'partner', 'workplace_pension', 2027, '2027-04-06', undefined, now)).toBe(0);
    const lisaAfter1Yr = getProjectedPotBalance(singleProfile, pots, 'primary', 'lisa', 2027, '2027-04-06', undefined, now);
    expect(lisaAfter1Yr).toBeCloseTo(5000, 0);
  });

  it('runHistoricModelingSimulation reports decumulation allocation for already-retired users', () => {
    const retiredProfile: UserProfile = {
      ...DEFAULT_PROFILE,
      currentAge: 65,
      targetRetirementAge: 60,
      lifeExpectancyAge: 75,
      monteCarloParams: { ...DEFAULT_PROFILE.monteCarloParams, maxAge: 75 },
    };
    const pots: InvestmentPots = { ...ZERO_POTS, workplacePensionBalance: 400000 };
    const tax = calculateUKTax(retiredProfile, pots);
    const hist = runHistoricModelingSimulation(retiredProfile, pots, tax);
    expect(hist.allocation.equityPercent).toBe(40);
    expect(hist.allocation.bondPercent).toBe(50);
    expect(hist.allocation.cashPercent).toBe(10);
  });
});
