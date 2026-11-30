import { describe, it, expect } from 'vitest';
import { DEFAULT_PROFILE, DEFAULT_POTS, DEFAULT_MORTGAGE, sanitizeProfile, ZERO_POTS } from '../defaultData';
import { calculateUKTax, calculatePartnerUKTax } from '../ukTaxEngine';
import { generateProjections } from '../projectionEngine';
import { runHistoricModelingSimulation } from '../historicModelingEngine';
import { runMonteCarloSimulation } from '../monteCarloEngine';
import { computeMortgageSchedule } from '../mortgageEngine';
import { UK_GILT_DATABASE } from '../giltLadderEngine';
import { generatePlanNarrative } from '../pdfNarrativeGenerator';
import { computeCashFlowSankeyData } from '../sankeyEngine';
import { UserProfile, InvestmentPots } from '../../types';

describe('Phases 1–3 Comprehensive Bug-Fix Regression Suite (ERR-01 to ERR-13)', () => {
  it('ERR-01: classifies £45k rUK earner as Basic Rate for PSA (£1,000 PSA, 20% tax) and does not double-count PA in projections', () => {
    const profile: UserProfile = {
      ...DEFAULT_PROFILE,
      currentAge: 45,
      targetRetirementAge: 60,
      grossAnnualSalary: 45000,
      taxRegion: 'england_ni_wales',
      potReturnOverrides: {
        ...DEFAULT_PROFILE.potReturnOverrides!,
        enabled: true,
        cashSavingsReturn: 5.0,
      },
    };
    const pots: InvestmentPots = {
      ...ZERO_POTS,
      cashSavingsBalance: 60000, // 5% = £3,000 interest -> £1,000 PSA -> £2,000 taxed at 20% = £400
    };

    const tax = calculateUKTax(profile, pots);
    expect(tax.personalSavingsAllowance).toBe(1000);
    expect(tax.savingsInterestTax).toBe(400);

    const rows = generateProjections(profile, pots, tax, 50);
    const firstRow = rows[0];
    expect(firstRow.savingsInterestTax).toBe(400);
  });

  it('ERR-02: computes Annual Allowance tax charge above £60k and honors Scheme Pays vs Cash/GIA deduction', () => {
    const baseProfile: UserProfile = {
      ...DEFAULT_PROFILE,
      currentAge: 50,
      targetRetirementAge: 55,
      grossAnnualSalary: 95000,
      pensionContributionMethod: 'salary_sacrifice',
      carryForwardAllowance: 0,
      expectedInvestmentReturn: 0,
      potReturnOverrides: { ...DEFAULT_PROFILE.potReturnOverrides!, enabled: true, workplacePensionReturn: 0, cashSavingsReturn: 0 },
    };
    const pots: InvestmentPots = {
      ...ZERO_POTS,
      workplacePensionBalance: 100000,
      workplacePensionMonthlyEmployee: 6000, // £72,000/yr -> £12,000 excess over £60k AA
      workplacePensionMonthlyEmployeeType: 'fixed',
      cashSavingsBalance: 25000,
    };

    const tax = calculateUKTax(baseProfile, pots);
    expect(tax.annualAllowanceCharge).toBeGreaterThan(0);

    const rowsCashPaid = generateProjections({ ...baseProfile, annualAllowanceSchemePays: false }, pots, tax, 52);
    const rowsSchemePays = generateProjections({ ...baseProfile, annualAllowanceSchemePays: true }, pots, tax, 52);

    expect(rowsSchemePays[0].pensionPot).toBeLessThan(rowsCashPaid[0].pensionPot);
    expect(rowsSchemePays[0].cashSavingsPot).toBeGreaterThan(rowsCashPaid[0].cashSavingsPot!);
  });

  it('ERR-03: wires tax_optimizer to solveTaxOptimalAnnualDrawdown rather than blindly over-drawing Basic Rate ceiling', () => {
    const base: UserProfile = {
      ...DEFAULT_PROFILE,
      currentAge: 60,
      targetRetirementAge: 60,
      lifeExpectancyAge: 85,
      targetRetirementIncomeAnnual: 20000,
      includeStatePension: false,
      reinvestExcessDrawdown: false,
    };
    const pots: InvestmentPots = {
      ...ZERO_POTS,
      workplacePensionBalance: 350000,
      stocksAndSharesIsaBalance: 80000,
      cashSavingsBalance: 40000,
    };

    const optRows = generateProjections({ ...base, drawdownStrategy: 'tax_optimizer' }, pots);
    const brRows = generateProjections({ ...base, drawdownStrategy: 'basic_rate_bracket' }, pots);

    // Basic rate bracket forces full £50,270 bracket extraction and creates large excess; tax_optimizer targets £20k efficiently
    expect(optRows[0].annualIncomeExcess || 0).toBeLessThan(brRows[0].annualIncomeExcess || 0);
    expect(optRows[0].taxOnWithdrawal).toBeLessThan(brRows[0].taxOnWithdrawal);
  });

  it('ERR-04: normalizes AssetAllocationConfig keys {equity, bond, cash} to 100% in historicModelingEngine', () => {
    const profile: UserProfile = {
      ...DEFAULT_PROFILE,
      currentAge: 60,
      targetRetirementAge: 60,
      assetAllocationSplit: {
        enabled: true,
        accumulation: { equity: 80, bond: 0, cash: 20 },
        decumulation: { equity: 70, bond: 10, cash: 20 },
        assetClassReturns: { equityReturn: 8, bondReturn: 4, cashReturn: 2 },
      },
    };
    const tax = calculateUKTax(profile, DEFAULT_POTS);
    const hist = runHistoricModelingSimulation(profile, DEFAULT_POTS, tax, 70);

    // At currentAge 60 === targetRetirementAge 60, historic modeling uses the normalized decumulation allocation (70/10/20)
    expect(hist.allocation.equityPercent).toBe(70);
    expect(hist.allocation.bondPercent).toBe(10);
    expect(hist.allocation.cashPercent).toBe(20);
    expect(hist.allocation.equityPercent + hist.allocation.bondPercent + hist.allocation.cashPercent).toBe(100);
  });

  it('ERR-05: defaults DEFAULT_MORTGAGE.enabled to false and deducts active mortgage payoffs/payments when enabled', () => {
    expect(DEFAULT_MORTGAGE.enabled).toBe(false);

    const noMortgageProfile: UserProfile = {
      ...DEFAULT_PROFILE,
      currentAge: 58,
      targetRetirementAge: 60,
      mortgage: { ...DEFAULT_MORTGAGE, enabled: false },
    };
    const activeMortgageProfile: UserProfile = {
      ...noMortgageProfile,
      mortgage: {
        ...DEFAULT_MORTGAGE,
        enabled: true,
        currentBalance: 80000,
        interestRatePercent: 4.5,
        remainingTermYears: 15,
        regularMonthlyOverpayment: 0,
        payoffAtRetirement: true,
        payoffSourcePot: 'cash_savings',
      },
    };
    const richPots: InvestmentPots = {
      ...DEFAULT_POTS,
      cashSavingsBalance: 150000,
    };

    const schedule = computeMortgageSchedule(activeMortgageProfile, 75);
    expect(schedule.get(60)?.retirementPayoffAmount).toBeGreaterThan(65000);

    const rowsWithout = generateProjections(noMortgageProfile, richPots, undefined, 65);
    const rowsWith = generateProjections(activeMortgageProfile, richPots, undefined, 65);
    const retWithout = rowsWithout.find((r) => r.age === 60)!;
    const retWith = rowsWith.find((r) => r.age === 60)!;

    expect(retWith.totalPot).toBeLessThan(retWithout.totalPot - 60000);
    expect(retWith.remainingMortgageBalance).toBe(0);
  });

  it('ERR-06: preserves partner Marriage Allowance credit, early-1973 NMPA 55, and Employer NI pass-through', () => {
    const coupleProfile: UserProfile = {
      ...DEFAULT_PROFILE,
      isCouplePlanning: true,
      enableMarriageAllowance: true,
      grossAnnualSalary: 8000, // Primary is giver (<= £12,570)
      partnerGrossAnnualSalary: 30000, // Partner is basic-rate receiver
      partnerCurrentAge: 53,
      partnerDateOfBirth: '1973-02-10', // Before 6 Apr 1973 -> NMPA 55!
      pensionContributionMethod: 'salary_sacrifice',
      partnerPensionContributionMethod: 'salary_sacrifice',
      partnerEmployerNiPassThroughPercent: 100,
      partnerEmployerNiRate: 0.15,
    };
    const partnerPots: InvestmentPots = {
      ...ZERO_POTS,
      workplacePensionMonthlyEmployee: 500, // £6,000/yr sacrificed -> £900 employer NI rebate
      workplacePensionMonthlyEmployeeType: 'fixed',
    };

    const partnerTax = calculatePartnerUKTax(coupleProfile, partnerPots);
    expect(partnerTax.pensionAccessAge).toBe(55);
    expect(partnerTax.employerPensionContributionsAnnual).toBeCloseTo(900, 1);

    // Without Marriage Allowance, £24,000 post-sacrifice salary has taxable £11,430 * 20% = £2,286; with MA credit (-£252) = £2,034
    expect(partnerTax.totalIncomeTax).toBeCloseTo(2286 - 252, 1);
  });

  it('ERR-07: assigns unique ISIN to T39 gilt and retains Gilt Ladder balance in decumulation totalPot', () => {
    const isins = UK_GILT_DATABASE.map((g) => g.isin);
    expect(new Set(isins).size).toBe(isins.length);
    expect(UK_GILT_DATABASE.find((g) => g.shortCode === 'T39')?.isin).toBe('GB00B3KJDS62');

    const giltProfile: UserProfile = {
      ...DEFAULT_PROFILE,
      currentAge: 60,
      targetRetirementAge: 60,
      targetRetirementIncomeAnnual: 30000,
      includeStatePension: false,
      giltLadderConfig: {
        enabled: true,
        purchaseAge: 60,
        startAge: 60,
        durationYears: 5,
        targetAnnualIncome: 15000,
        fundingSource: 'gia',
      },
    };
    const pots: InvestmentPots = {
      ...ZERO_POTS,
      giaBalance: 200000,
      stocksAndSharesIsaBalance: 100000,
    };

    const rows = generateProjections(giltProfile, pots, undefined, 66);
    const row60 = rows.find((r) => r.age === 60)!;
    expect(row60.giltLadderPot).toBeGreaterThan(30000);
    expect(row60.totalPot).toBeGreaterThanOrEqual((row60.pensionPot + row60.isaPot + row60.cashGiaPot + (row60.giltLadderPot || 0)) - 5);
  });

  it('ERR-08 & ERR-09: includes partner tax in accumulation totalTaxPaid and keeps couple Monte Carlo deterministic', () => {
    const couple: UserProfile = {
      ...DEFAULT_PROFILE,
      isCouplePlanning: true,
      currentAge: 58,
      targetRetirementAge: 60,
      partnerCurrentAge: 52,
      partnerTargetRetirementAge: 60,
      grossAnnualSalary: 60000,
      partnerGrossAnnualSalary: 45000,
    };
    const tax = calculateUKTax(couple, DEFAULT_POTS);
    const rows = generateProjections(couple, DEFAULT_POTS, tax, 65);
    const priOnlyTax = (tax.totalIncomeTax || 0) + (tax.totalNationalInsurance || 0);
    expect(rows[0].totalTaxPaid).toBeGreaterThan(priOnlyTax + 4000);

    const mc1 = runMonteCarloSimulation(couple, DEFAULT_POTS, tax, { numSimulations: 30, iterationSeed: 42, maxAge: 75 });
    const mc2 = runMonteCarloSimulation(couple, DEFAULT_POTS, tax, { numSimulations: 30, iterationSeed: 42, maxAge: 75 });
    expect(mc1.medianEndPot).toBe(mc2.medianEndPot);
    expect(mc1.p10EndPot).toBe(mc2.p10EndPot);
  });

  it('ERR-11 & ERR-13: maps MonteCarloResult keys in PDF narrative, avoids Sankey ISA double-deduction, and preserves dynamicSpendingRules', () => {
    const sanitized = sanitizeProfile({
      dynamicSpendingRules: {
        enabled: true,
        capitalPreservationThresholdPercent: 20,
        capitalPreservationCutPercent: 10,
        prosperityThresholdPercent: 20,
        prosperityIncreasePercent: 10,
        skipInflationOnNegativeReturn: true,
        phaseAwareGuardrails: true,
        suspendCutsInLateRetirement: true,
        targetStartingWithdrawalRate: 4.2,
      },
    });
    expect(sanitized.dynamicSpendingRules?.phaseAwareGuardrails).toBe(true);
    expect(sanitized.dynamicSpendingRules?.suspendCutsInLateRetirement).toBe(true);
    expect(sanitized.dynamicSpendingRules?.targetStartingWithdrawalRate).toBe(4.2);

    const fundedPots: InvestmentPots = {
      ...DEFAULT_POTS,
      workplacePensionBalance: 450000,
      stocksAndSharesIsaBalance: 150000,
    };
    const tax = calculateUKTax(DEFAULT_PROFILE, fundedPots);
    const projections = generateProjections(DEFAULT_PROFILE, fundedPots, tax, 85);
    const mc = runMonteCarloSimulation(DEFAULT_PROFILE, fundedPots, tax, { numSimulations: 40, maxAge: 85 });
    const narrative = generatePlanNarrative({ profile: DEFAULT_PROFILE, projections, mcResult: mc });
    expect(narrative.executiveSummary).toContain('40 randomized market paths');
    expect(narrative.stochasticRisk).not.toContain('balance is £0.');

    const potsWithIsa: InvestmentPots = {
      ...DEFAULT_POTS,
      stocksAndSharesIsaMonthlyContribution: 1000, // £12,000/yr ISA
    };
    const taxWithIsa = calculateUKTax(DEFAULT_PROFILE, potsWithIsa);
    const projsWithIsa = generateProjections(DEFAULT_PROFILE, potsWithIsa, taxWithIsa, 65);
    const sankey = computeCashFlowSankeyData(DEFAULT_PROFILE, potsWithIsa, projsWithIsa, DEFAULT_PROFILE.currentAge, 'combined')!;
    expect(Math.round(sankey.metrics.netIncome)).toBe(Math.round(taxWithIsa.netTakeHomePay));
  });
});
