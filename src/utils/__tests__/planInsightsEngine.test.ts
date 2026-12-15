import { describe, it, expect } from 'vitest';
import { computePlanInsights } from '../planInsightsEngine';
import { DEFAULT_PROFILE, DEFAULT_POTS } from '../defaultData';
import { calculateUKTax } from '../ukTaxEngine';
import { generateProjections } from '../projectionEngine';
import { UserProfile, InvestmentPots } from '../../types';

describe('planInsightsEngine', () => {
  it('correctly assesses a well-funded plan with surplus and provides actionable insights', () => {
    const profile: UserProfile = {
      ...DEFAULT_PROFILE,
      currentAge: 40,
      targetRetirementAge: 60,
      grossAnnualSalary: 65000,
      qualifyingYears: 35,
      includeStatePension: true,
      targetRetirementIncomeAnnual: 30000,
    };
    const pots: InvestmentPots = {
      ...DEFAULT_POTS,
      workplacePensionBalance: 300000,
      sippBalance: 100000,
      stocksAndSharesIsaBalance: 100000,
    };
    const taxResult = calculateUKTax(profile, pots);
    const projections = generateProjections(profile, pots);

    const insights = computePlanInsights(profile, pots, projections, taxResult);

    expect(insights.scorecard.isFullyFunded).toBe(true);
    expect(insights.scorecard.runwayYears).toBe(50); // 90 - 40
    expect(insights.scorecard.initialSwr).toBeGreaterThan(0);
    expect(insights.opportunities.length).toBeGreaterThan(0);

    const maxSpendOpp = insights.opportunities.find((o) => o.id === 'maximized_spend_potential');
    expect(maxSpendOpp).toBeDefined();
    expect(maxSpendOpp?.status).toBe('recommended');
    expect(maxSpendOpp?.actionableStep).toContain('The Max Spend Solver calculated that you can increase baseline spending');
    expect(maxSpendOpp?.projectedBenefit).toContain('Unlocks up to');

    // When GK guardrails are actively cutting median spend below baseline, suppress "scale up" advice
    const gkProfile: UserProfile = {
      ...profile,
      dynamicSpendingRules: {
        enabled: true,
        capitalPreservationThresholdPercent: 20,
        capitalPreservationCutPercent: 10,
        prosperityThresholdPercent: 20,
        prosperityIncreasePercent: 10,
        skipInflationOnNegativeReturn: true,
      },
    };
    const mockMcCutting: any = {
      successRateAge85: 100,
      dynamicSpendingSummary: {
        avgLifetimeRealSpendingP25: 38000,
        avgLifetimeRealSpendingP50: 45305,
        avgLifetimeRealSpendingP75: 52000,
        avgBaselineRealSpending: 52417,
        pctRunsWithAnyCut: 92.3,
        pctRunsWithAnyRaise: 55,
        pctRunsWithFloorHit: 10,
        avgCutsPerRun: 3.1,
        avgRaisesPerRun: 1.5,
        peakCutAge: 61,
        peakCutRate: 57.6,
        peakRaiseAge: 68,
        peakRaiseRate: 40,
      },
    };
    const gkInsights = computePlanInsights(gkProfile, pots, projections, taxResult, mockMcCutting);
    expect(gkInsights.opportunities.find((o) => o.id === 'maximized_spend_potential')).toBeUndefined();
    const constrainedOpp = gkInsights.opportunities.find((o) => o.id === 'maximized_spend_calibrated');
    expect(constrainedOpp?.title).toContain('Constrained by Guardrail Cuts');
  });

  it('detects 60% tax trap when active and advises contribution', () => {
    const profile: UserProfile = {
      ...DEFAULT_PROFILE,
      grossAnnualSalary: 115000,
      pensionContributionMethod: 'relief_at_source',
    };
    const pots: InvestmentPots = {
      ...DEFAULT_POTS,
      workplacePensionMonthlyEmployee: 0,
      sippMonthlyContribution: 0,
    };
    const taxResult = calculateUKTax(profile, pots);
    const projections = generateProjections(profile, pots);

    const insights = computePlanInsights(profile, pots, projections, taxResult);
    const trapOpp = insights.opportunities.find((o) => o.id.startsWith('tax_trap_mitigation'));

    expect(trapOpp).toBeDefined();
    expect(trapOpp?.status).toBe('recommended');
    expect(trapOpp?.observation).toContain('115,000');
  });

  it('recognizes when 60% tax trap is already mitigated by pension contributions', () => {
    const profile: UserProfile = {
      ...DEFAULT_PROFILE,
      grossAnnualSalary: 115000,
      pensionContributionMethod: 'salary_sacrifice',
    };
    const pots: InvestmentPots = {
      ...DEFAULT_POTS,
      workplacePensionMonthlyEmployee: 15, // 15% of 115k = £17,250 -> ANI = £97,750
      workplacePensionMonthlyEmployeeType: 'percent',
    };
    const taxResult = calculateUKTax(profile, pots);
    const projections = generateProjections(profile, pots);

    const insights = computePlanInsights(profile, pots, projections, taxResult);
    const trapOptimisedOpp = insights.opportunities.find((o) => o.id.startsWith('tax_trap_optimised'));

    expect(trapOptimisedOpp).toBeDefined();
    expect(trapOptimisedOpp?.status).toBe('already_optimised');
  });

  it('detects State Pension missing qualifying years and advises Class 3 NI gap fill', () => {
    const profile: UserProfile = {
      ...DEFAULT_PROFILE,
      includeStatePension: true,
      qualifyingYears: 28, // 7 missing years
    };
    const taxResult = calculateUKTax(profile, DEFAULT_POTS);
    const projections = generateProjections(profile, DEFAULT_POTS);

    const insights = computePlanInsights(profile, DEFAULT_POTS, projections, taxResult);
    const niOpp = insights.opportunities.find((o) => o.id.startsWith('state_pension_gap_fill'));

    expect(niOpp).toBeDefined();
    expect(niOpp?.status).toBe('recommended');
    expect(niOpp?.observation).toContain('28 qualifying years');
  });

  it('detects mortgage extending into retirement and generates appropriate milestone and opportunity', () => {
    const profile: UserProfile = {
      ...DEFAULT_PROFILE,
      currentAge: 45,
      targetRetirementAge: 58,
      mortgage: {
        enabled: true,
        propertyName: 'Home',
        propertyValue: 400000,
        currentBalance: 150000,
        interestRatePercent: 4.5,
        remainingTermYears: 20, // 45 + 20 = age 65 (7 years past age 58)
        repaymentType: 'repayment',
        regularMonthlyOverpayment: 0,
        payoffAtRetirement: false,
        deductFromRetirementIncome: true,
      },
    };
    const taxResult = calculateUKTax(profile, DEFAULT_POTS);
    const projections = generateProjections(profile, DEFAULT_POTS);

    const insights = computePlanInsights(profile, DEFAULT_POTS, projections, taxResult);
    const mortOpp = insights.opportunities.find((o) => o.id === 'mortgage_retirement_clearance');

    expect(mortOpp).toBeDefined();
    expect(mortOpp?.status).toBe('recommended');
    expect(mortOpp?.observation).toContain('extend 7 years into retirement');
  });

  it('recognizes when spousal pension contributions are actively configured in couple mode', () => {
    const profile: UserProfile = {
      ...DEFAULT_PROFILE,
      isCouplePlanning: true,
      partnerName: 'Jane',
      partnerPots: {
        ...DEFAULT_POTS,
        sippBalance: 5000,
        workplacePensionBalance: 10000,
        sippMonthlyContribution: 240, // £240/mo net = £300/mo gross = £3,600/yr
      },
    };
    const primaryPots: InvestmentPots = {
      ...DEFAULT_POTS,
      sippBalance: 150000,
      workplacePensionBalance: 250000,
    };
    const taxResult = calculateUKTax(profile, primaryPots);
    const projections = generateProjections(profile, primaryPots);

    const insights = computePlanInsights(profile, primaryPots, projections, taxResult);
    const spousalOpp = insights.opportunities.find((o) => o.id === 'spousal_balanced');

    expect(spousalOpp).toBeDefined();
    expect(spousalOpp?.status).toBe('already_optimised');
    expect(spousalOpp?.observation).toContain('Spousal pension funding is actively configured');
  });

  it('correctly calculates actual mortgage clearance age including lump sums and overpayments', () => {
    const profile: UserProfile = {
      ...DEFAULT_PROFILE,
      currentAge: 50,
      targetRetirementAge: 60,
      mortgage: {
        enabled: true,
        currentBalance: 100000,
        interestRatePercent: 5,
        remainingTermYears: 20,
        repaymentType: 'repayment',
        regularMonthlyOverpayment: 500, // Speeds it up!
        lumpSumOverpayments: [
          { id: '1', name: 'lump', age: 52, amount: 20000 }, // Speeds it up even more!
        ],
        payoffAtRetirement: false,
        propertyName: 'Home',
        propertyValue: 300000,
        deductFromRetirementIncome: false
      } as any
    };

    const taxResult = calculateUKTax(profile, DEFAULT_POTS);
    const projections = generateProjections(profile, DEFAULT_POTS, taxResult);
    const insights = computePlanInsights(profile, DEFAULT_POTS, projections, taxResult);
    
    // With 100k bal, 5% int, 20 yrs normal payment is ~£660. 
    // Plus £500/mo overpayment = £1160/mo.
    // Plus a £20k lump sum in 2 years.
    // It should clear well before 60!
    
    const mortgageOpt = insights.opportunities.find((o) => o.id === 'mortgage_clearance_optimised');
    expect(mortgageOpt).toBeDefined();
    expect(mortgageOpt?.observation).toContain('repaid by Age');
    expect(mortgageOpt?.observation).not.toContain('Age 70'); // Should not be 50 + 20
  });

  it('recommends spousal pension contributions when couple has large pot disparity and zero partner contributions', () => {
    const profile: UserProfile = {
      ...DEFAULT_PROFILE,
      isCouplePlanning: true,
      partnerName: 'Jane',
      partnerPots: {
        ...DEFAULT_POTS,
        sippBalance: 0,
        workplacePensionBalance: 0,
        sippMonthlyContribution: 0,
        workplacePensionMonthlyEmployee: 0,
      },
    };
    const primaryPots: InvestmentPots = {
      ...DEFAULT_POTS,
      sippBalance: 200000,
      workplacePensionBalance: 300000,
    };
    const taxResult = calculateUKTax(profile, primaryPots);
    const projections = generateProjections(profile, primaryPots);

    const insights = computePlanInsights(profile, primaryPots, projections, taxResult);
    const spousalOpp = insights.opportunities.find((o) => o.id === 'spousal_equalisation');

    expect(spousalOpp).toBeDefined();
    expect(spousalOpp?.status).toBe('recommended');
    expect(spousalOpp?.observation).toContain('no regular spousal pension contributions are currently configured');
  });

  it('computes retirementRunwayYears, UFPLS milestone, and workplace-only NI-shielded amount accurately', () => {
    const profile: UserProfile = {
      ...DEFAULT_PROFILE,
      currentAge: 46,
      targetRetirementAge: 60,
      lifeExpectancyAge: 90,
      grossAnnualSalary: 30000,
      pensionContributionMethod: 'salary_sacrifice',
      targetRetirementIncomeAnnual: 30000,
      includeStatePension: true,
      qualifyingYears: 0,
      statePensionAmountAnnual: 0,
      crystallisationMode: 'ufpls',
      takeLumpSumAtStart: false,
      pensionAccessAge: 58,
      oneOffContributions: [
        {
          id: 'wp',
          name: 'Workplace Sacrifice',
          owner: 'primary',
          targetPot: 'workplace_pension',
          frequency: 'regular_monthly',
          grossAmount: 375,
          employeeMonthlyAmount: 375,
          workplaceContributionType: 'fixed',
          startAge: 46,
          endAge: 60,
          enabled: true,
        },
        {
          id: 'sipp',
          name: 'Personal SIPP',
          owner: 'primary',
          targetPot: 'sipp',
          frequency: 'regular_monthly',
          grossAmount: 100,
          startAge: 46,
          endAge: 60,
          enabled: true,
        },
      ],
    };
    const pots: InvestmentPots = {
      ...DEFAULT_POTS,
      workplacePensionBalance: 18000,
      sippBalance: 0,
      stocksAndSharesIsaBalance: 0,
      cashIsaBalance: 12000,
      cashSavingsBalance: 0,
    };

    const tax = calculateUKTax(profile, pots);
    const projections = generateProjections(profile, pots, tax);
    const insights = computePlanInsights(profile, pots, projections, tax);

    expect(insights.scorecard.depletionAge).toBeDefined();
    expect(insights.scorecard.runwayYears).toBe(insights.scorecard.depletionAge! - 46);
    expect(insights.scorecard.retirementRunwayYears).toBe(insights.scorecard.depletionAge! - 60);

    const crystMilestone = insights.milestones.find((m) => m.type === 'crystallisation');
    expect(crystMilestone?.title).toContain('Dynamic UFPLS');
    expect(crystMilestone?.age).toBe(60);

    const salSacOpp = insights.opportunities.find((o) => o.id === 'salary_sacrifice_active_primary');
    expect(salSacOpp?.observation).toContain('£4,500/yr');
    expect(salSacOpp?.projectedBenefit).toContain('£360/yr');
  });
});

