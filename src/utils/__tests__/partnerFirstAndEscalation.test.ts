import { describe, it, expect } from 'vitest';
import { DEFAULT_PROFILE, ZERO_POTS } from '../defaultData';
import { generateProjections } from '../projectionEngine';
import { runMonteCarloSimulation } from '../monteCarloEngine';
import { runHistoricModelingSimulation } from '../historicModelingEngine';
import { calculateUKTax } from '../ukTaxEngine';
import { buildEscalatedTaxInputs, getSalaryEscalationFactor } from '../simulationKernel';
import { UserProfile, InvestmentPots } from '../../types';

describe('Partner-First Asynchronous Retirement & Optional Salary/Contribution Escalation', () => {
  it('Partner-First: Partner draws from Partner pots when Partner retires before Primary and Primary salary is below household target', () => {
    const profile: UserProfile = {
      ...DEFAULT_PROFILE,
      isCouplePlanning: true,
      currentAge: 52,
      dateOfBirth: '1974-06-15',
      targetRetirementAge: 60,
      grossAnnualSalary: 22000, // ~£19.4k net take-home, below £45k target
      partnerCurrentAge: 58,
      partnerDateOfBirth: '1968-06-15',
      partnerTargetRetirementAge: 58, // Partner already retired!
      partnerGrossAnnualSalary: 0,
      targetRetirementIncomeAnnual: 45000,
      expectedInflationRate: 0,
      expectedInvestmentReturn: 0,
      postRetirementReturn: 0,
      includeStatePension: false,
      partnerIncludeStatePension: false,
      drawdownStrategy: 'isa_first',
      partnerDrawdownStrategy: 'isa_first',
      partnerPots: {
        ...ZERO_POTS,
        stocksAndSharesIsaBalance: 200000,
        workplacePensionBalance: 200000,
      },
    };
    const pots: InvestmentPots = {
      ...ZERO_POTS,
      workplacePensionBalance: 100000,
      workplacePensionMonthlyEmployee: 5,
      workplacePensionMonthlyEmployeeType: 'percent',
      employerMatchPercentage: 5,
    };

    const proj = generateProjections(profile, pots);
    const row52 = proj.find((p) => p.age === 52)!;
    expect(row52.isRetired).toBe(false); // Primary still working
    expect(row52.annualContributionTotal).toBeGreaterThan(0); // Primary still contributing
    expect(row52.partnerIsaDrawdown).toBeGreaterThan(20000); // Partner covers ~£25k gap from Partner ISA
    expect(row52.partnerIsaPot).toBeLessThan(180000);
    expect(row52.incomeShortfall).toBe(0);

    // Monte Carlo & Historic parity: Partner ISA also reduces at age 52
    const tax = calculateUKTax(profile, pots);
    const mc = runMonteCarloSimulation(profile, pots, tax, {
      numSimulations: 10,
      accumulationVolatility: 0,
      decumulationVolatility: 0,
      maxAge: 65,
    });
    const mcRow52 = mc.agePercentiles.find((r) => r.age === 52)!;
    expect(mcRow52.p50IsaPot).toBeLessThan(185000);

    const histPartnerRetired = runHistoricModelingSimulation(profile, pots, tax, 65);
    const histPartnerWorking = runHistoricModelingSimulation(
      { ...profile, partnerTargetRetirementAge: 65 },
      pots,
      tax,
      65
    );
    expect(histPartnerRetired.runResults.length).toBeGreaterThan(0);
    expect(histPartnerRetired.runResults[0].trajectory[0].isaPot).toBeLessThan(
      histPartnerWorking.runResults[0].trajectory[0].isaPot - 20000
    );
  });

  it('Partner-First: Partner pots stay untouched when Primary working net salary covers household target', () => {
    const profile: UserProfile = {
      ...DEFAULT_PROFILE,
      isCouplePlanning: true,
      currentAge: 52,
      targetRetirementAge: 60,
      grossAnnualSalary: 95000, // ~£65k net take-home > £40k target
      partnerCurrentAge: 58,
      partnerTargetRetirementAge: 58,
      partnerGrossAnnualSalary: 0,
      targetRetirementIncomeAnnual: 40000,
      expectedInflationRate: 0,
      expectedInvestmentReturn: 0,
      includeStatePension: false,
      partnerIncludeStatePension: false,
      partnerPots: {
        ...ZERO_POTS,
        stocksAndSharesIsaBalance: 100000,
      },
    };
    const pots: InvestmentPots = { ...ZERO_POTS, workplacePensionBalance: 100000 };

    const proj = generateProjections(profile, pots);
    const row52 = proj.find((p) => p.age === 52)!;
    expect(row52.partnerIsaDrawdown).toBe(0);
    expect(row52.partnerPensionDrawdown).toBe(0);
    expect(row52.partnerIsaPot).toBe(100000);
  });

  it('Salary & Contribution Escalation: defaults to flat nominal and scales cleanly with statutory ISA cap when enabled', () => {
    const baseProfile: UserProfile = {
      ...DEFAULT_PROFILE,
      currentAge: 40,
      targetRetirementAge: 55,
      grossAnnualSalary: 60000,
      expectedInflationRate: 3.0,
      expectedInvestmentReturn: 0,
      enableSalaryContributionEscalation: false,
    };
    const pots: InvestmentPots = {
      ...ZERO_POTS,
      workplacePensionMonthlyEmployee: 10,
      workplacePensionMonthlyEmployeeType: 'percent',
      employerMatchPercentage: 5,
      stocksAndSharesIsaMonthlyContribution: 1500, // £18,000/yr at yr 0 -> exceeds £20k after escalation!
    };

    expect(getSalaryEscalationFactor(baseProfile, 10)).toBe(1);
    const escalatedProfile: UserProfile = {
      ...baseProfile,
      enableSalaryContributionEscalation: true,
      salaryEscalationMode: 'custom',
      customSalaryEscalationPercent: 5.0,
    };
    expect(getSalaryEscalationFactor(escalatedProfile, 10)).toBeCloseTo(Math.pow(1.05, 10), 6);

    const { evalProfile, evalPrimaryPots } = buildEscalatedTaxInputs(escalatedProfile, pots, ZERO_POTS, 10);
    expect(evalProfile.grossAnnualSalary).toBeCloseTo(60000 * Math.pow(1.05, 10), 1);
    expect(evalPrimaryPots.stocksAndSharesIsaMonthlyContribution).toBeCloseTo(1500 * Math.pow(1.05, 10), 1);

    // Compare flat vs escalated projections at retirement age 55
    const flatProj = generateProjections(baseProfile, pots);
    const escProj = generateProjections(escalatedProfile, pots);
    const flatAt54 = flatProj.find((p) => p.age === 54)!;
    const escAt54 = escProj.find((p) => p.age === 54)!;

    expect(escAt54.primaryPensionPot).toBeGreaterThan(flatAt54.primaryPensionPot * 1.25);
    // Annual ISA contribution is capped at £20,000/yr even when escalated, overflowing excess into GIA!
    expect(escAt54.primaryGiaPot).toBeGreaterThan(0);
    expect(flatAt54.primaryGiaPot).toBe(0);
  });
});
