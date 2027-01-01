import { describe, it, expect } from 'vitest';
import { DEFAULT_PROFILE, ZERO_POTS, sanitizeProfile } from './defaultData';
import { calculateUKTax } from './ukTaxEngine';
import { generateProjections } from './projectionEngine';

describe('Ltd Company / Employer Direct SIPP (sippContributionType: "employer")', () => {
  it('exempts £60k company SIPP from 100% relevant-earnings cap on a £12,570 director salary, adds £0 personal RAS relief, and counts toward £60k AA', () => {
    const profile = sanitizeProfile({
      ...DEFAULT_PROFILE,
      currentAge: 36,
      targetRetirementAge: 55,
      grossAnnualSalary: 12570,
      pensionContributionMethod: 'relief_at_source',
      oneOffContributions: [
        {
          id: 'ltd_co_sipp_60k',
          name: 'Ltd Company Direct SIPP (£5,000/mo)',
          owner: 'primary',
          targetPot: 'sipp',
          frequency: 'regular_monthly',
          grossAmount: 5000, // £60,000/yr directly from Ltd company
          sippContributionType: 'employer',
          startAge: 36,
          endAge: 54,
          enabled: true,
        },
      ],
    });
    const pots = { ...ZERO_POTS, sippBalance: 200000 };
    const tax = calculateUKTax(profile, pots);

    // 1. Exact £60,000 gross added as employer contribution (no +25% RAS top-up)
    expect(tax.totalPensionContributionsAnnual).toBe(60000);
    expect(tax.employerPensionContributionsAnnual).toBe(60000);
    expect(tax.employeePensionContributionsAnnual).toBe(0);

    // 2. £0 personal tax relief (Corporation Tax relief happens inside the Ltd Co, not personal RAS)
    expect(tax.pensionBasicRateTaxRelief).toBe(0);
    expect(tax.pensionHigherRateTaxReliefClaimable).toBe(0);
    expect(tax.totalPensionTaxRelief).toBe(0);

    // 3. Exempt from 100% relevant UK earnings cap (£60k > £12,570 salary is fully legal for employer contribs)
    expect(tax.exceedsEligibleIncome).toBe(false);

    // 4. Fully counted toward the £60,000 Annual Allowance (0 remaining, £0 AA charge at £60k)
    expect(tax.pensionAnnualAllowanceUsed).toBe(60000);
    expect(tax.pensionAnnualAllowanceRemaining).toBe(0);
    expect(tax.annualAllowanceCharge).toBe(0);
  });

  it('triggers Annual Allowance charge if Ltd Company SIPP exceeds £60,000 while still not triggering exceedsEligibleIncome', () => {
    const profile = sanitizeProfile({
      ...DEFAULT_PROFILE,
      currentAge: 40,
      targetRetirementAge: 55,
      grossAnnualSalary: 12570,
      oneOffContributions: [
        {
          id: 'ltd_co_sipp_70k',
          name: 'Ltd Co SIPP £70k/yr',
          owner: 'primary',
          targetPot: 'sipp',
          frequency: 'one_off',
          grossAmount: 70000,
          sippContributionType: 'employer',
          date: `${new Date().getFullYear()}-06-15`,
          enabled: true,
        },
      ],
    });
    const pots = { ...ZERO_POTS, sippBalance: 100000 };
    const tax = calculateUKTax(profile, pots);

    expect(tax.totalPensionContributionsAnnual).toBe(70000);
    expect(tax.exceedsEligibleIncome).toBe(false);
    expect(tax.exceedsAnnualAllowanceOnly).toBe(true);
    expect(tax.annualAllowanceCharge).toBeGreaterThan(0);
  });

  it('grows the SIPP pot by the exact employer gross amount without personal relief distortion in projectionEngine', () => {
    const baseProfile = sanitizeProfile({
      ...DEFAULT_PROFILE,
      currentAge: 36,
      targetRetirementAge: 46,
      lifeExpectancyAge: 60,
      grossAnnualSalary: 12570,
      expectedInvestmentReturn: 0,
      postRetirementReturn: 0,
      expectedInflationRate: 0,
      investmentFees: { enabled: false, platformFeePercent: 0, fundFeePercent: 0, advisorFeePercent: 0 },
      assetAllocationSplit: { enabled: false, accumulation: { equity: 100, bond: 0, cash: 0 }, decumulation: { equity: 100, bond: 0, cash: 0 }, assetClassReturns: { equityReturn: 0, bondReturn: 0, cashReturn: 0 } },
      oneOffContributions: [
        {
          id: 'ltd_co_sipp_1k_mo',
          name: 'Ltd Co SIPP £1k/mo',
          owner: 'primary',
          targetPot: 'sipp',
          frequency: 'regular_monthly',
          grossAmount: 1000,
          sippContributionType: 'employer',
          startAge: 36,
          endAge: 45,
          enabled: true,
        },
      ],
    });
    const pots = { ...ZERO_POTS, sippBalance: 100000 };
    const proj = generateProjections(baseProfile, pots);
    const at45 = proj.find((r) => r.age === 45);
    // 10 years (ages 36..45 inclusive) × £12,000/yr = £120,000 added -> £220,000 exact at 0% return
    expect(Math.round(at45?.pensionPot || 0)).toBe(220000);
  });
});
