import { describe, it, expect } from 'vitest';
import { DEFAULT_PROFILE, DEFAULT_POTS } from '../defaultData';
import { generateProjections } from '../projectionEngine';
import { calculateUKTax } from '../ukTaxEngine';
import { computeCashFlowSankeyData } from '../sankeyEngine';
import { computePlanInsights } from '../planInsightsEngine';
import { calculateIhtAtAge } from '../ihtCalculator';
import { calculateCashBufferRequiredDetails } from '../monteCarloEngine';
import { generateFormulaExcelWorkbook } from '../excelFormulaExporter';
import ExcelJS from 'exceljs';
import { UserProfile, InvestmentPots } from '../../types';

describe('Plan 55 Anomaly Regression Fixes', () => {
  it('1. Partner stays alive and receives State Pension past age 95 when lifeExpectancyAge is 100 and partnerLifeExpectancyAge is omitted', () => {
    const profile: UserProfile = {
      ...DEFAULT_PROFILE,
      currentAge: 51,
      targetRetirementAge: 60,
      lifeExpectancyAge: 100,
      isCouplePlanning: true,
      partnerCurrentAge: 50,
      partnerTargetRetirementAge: 59,
      partnerLifeExpectancyAge: undefined,
      includeStatePension: true,
      partnerIncludeStatePension: true,
      statePensionAge: 67,
      partnerStatePensionAge: 67,
      targetRetirementIncomeAnnual: 55000,
      partnerPots: {
        ...DEFAULT_POTS,
        workplacePensionBalance: 150000,
        stocksAndSharesIsaBalance: 100000,
      },
    };
    const pots: InvestmentPots = {
      ...DEFAULT_POTS,
      workplacePensionBalance: 250000,
      sippBalance: 250000,
      stocksAndSharesIsaBalance: 150000,
    };
    const projs = generateProjections(profile, pots);

    const age95 = projs.find((p) => p.age === 95);
    const age96 = projs.find((p) => p.age === 96);
    const age99 = projs.find((p) => p.age === 99);

    expect(age95).toBeDefined();
    expect(age96).toBeDefined();
    expect(age99).toBeDefined();

    // Partner is 1 year younger (partnerAge = 95 at primaryAge = 96), must NOT die at 95 when lifeExpectancyAge is 100
    expect(age96!.partnerStatePensionReceived || 0).toBeGreaterThan(0);
    expect(age96!.partnerStatePensionReceived || 0).toBeGreaterThanOrEqual(age95!.partnerStatePensionReceived || 0);
    expect(age99!.partnerStatePensionReceived || 0).toBeGreaterThan(0);
  });

  it('2. Sankey prioritizes Life Events Capital (£220k) ahead of PCLS Re-invested Drawdown in both split and combined modes', () => {
    const profile: UserProfile = {
      ...DEFAULT_PROFILE,
      currentAge: 51,
      targetRetirementAge: 60,
      lifeExpectancyAge: 100,
      isCouplePlanning: true,
      partnerCurrentAge: 50,
      partnerTargetRetirementAge: 59,
      lumpSumTargetPot: 'cash_savings',
      adjustForInflation: false,
      targetRetirementIncomeAnnual: 55000,
    };

    const mockProjectionYear: any = {
      age: 60,
      year: 2036,
      isRetired: true,
      inflationFactor: 1.25,
      primaryStatePensionReceived: 0,
      partnerStatePensionReceived: 0,
      primaryDbPensionIncomeReceived: 12000,
      partnerDbPensionIncomeReceived: 0,
      dbPensionIncomeReceived: 12000,
      primaryAnnuityIncomeReceived: 0,
      partnerAnnuityIncomeReceived: 0,
      primaryGiltLadderIncomeReceived: 0,
      partnerGiltLadderIncomeReceived: 0,
      primaryTaxableFixedIncomeReceived: 0,
      partnerTaxableFixedIncomeReceived: 0,
      primaryTaxFreeFixedIncomeReceived: 0,
      partnerTaxFreeFixedIncomeReceived: 6000,
      taxFreeFixedIncomeReceived: 6000,
      primaryPensionDrawdownTaxable: 25000,
      partnerPensionDrawdownTaxable: 15000,
      pensionDrawdownTaxable: 40000,
      primaryPensionDrawdownTaxFree: 187500,
      partnerPensionDrawdownTaxFree: 0,
      pensionDrawdownTaxFree: 187500,
      pclsTaxFreeDrawnThisYear: 187500,
      primaryCrystallisedThisYear: 750000,
      partnerCrystallisedThisYear: 0,
      primaryIsaDrawdown: 35000,
      partnerIsaDrawdown: 15000,
      isaDrawdown: 50000,
      primaryCashDrawdown: 10000,
      partnerCashDrawdown: 5000,
      cashDrawdown: 15000,
      primaryTaxPaid: 4500,
      partnerTaxPaid: 500,
      totalTaxPaid: 5000,
      netRetirementIncome: 305500,
      lifeEventsExpense: 220000,
      primaryLifeEventsExpense: 110000,
      partnerLifeEventsExpense: 110000,
      decumulationLifeEventsSummary: 'Countryside House Upsize',
      annualIncomeExcess: 15000,
      propertyDownsizeEquityReleased: 0,
      incomeShortfall: 0,
    };

    for (const viewMode of ['split', 'combined'] as const) {
      const sankey = computeCashFlowSankeyData(profile, DEFAULT_POTS, [mockProjectionYear], 60, viewMode);
      expect(sankey).not.toBeNull();
      const leNode = sankey!.nodes.find((n) => n.id === 'life_events_expense');
      const riNode = sankey!.nodes.find((n) => n.id === 'reinvested_surplus');

      expect(leNode).toBeDefined();
      expect(Math.round(leNode!.amount)).toBe(220000);
      // PCLS (£187.5k) was consumed by the £220k house upsize, so reinvested drawdown should only reflect genuine annualIncomeExcess (£15k)
      expect(Math.round(riNode?.amount || 0)).toBe(15000);
    }
  });

  it('3. Section 4 LSA warning clearly states full-pot 25% check when projected pot exceeds LSA', () => {
    const profile: UserProfile = {
      ...DEFAULT_PROFILE,
      currentAge: 55,
      targetRetirementAge: 60,
      lifeExpectancyAge: 95,
      expectedInvestmentReturn: 6,
      pclsLumpSumPercent: 25,
    };
    const pots: InvestmentPots = {
      ...DEFAULT_POTS,
      sippBalance: 1000000,
    };
    const tax = calculateUKTax(profile, pots);
    const projs = generateProjections(profile, pots);
    const insights = computePlanInsights(profile, pots, projs, tax);
    const lsaOpp = insights.opportunities.find((o) => o.id === 'lsa_cap_monitoring_primary');

    expect(lsaOpp).toBeDefined();
    expect(lsaOpp!.status).toBe('review_suggested');
    expect(lsaOpp!.observation).toContain('Full-pot 25% check');
    expect(lsaOpp!.observation).toContain('if fully crystallised');
  });

  it('4. Excel Ledger tax_free_bracket formula falls back to pension drawdown after ISA/Cash depletion', async () => {
    const profile: UserProfile = {
      ...DEFAULT_PROFILE,
      currentAge: 51,
      targetRetirementAge: 55,
      lifeExpectancyAge: 100,
      isCouplePlanning: true,
      partnerCurrentAge: 50,
      partnerTargetRetirementAge: 54,
      drawdownStrategy: 'tax_free_bracket',
      partnerDrawdownStrategy: 'tax_free_bracket',
      indexTaxBands: true,
    };
    const pots: InvestmentPots = {
      ...DEFAULT_POTS,
      sippBalance: 500000,
      stocksAndSharesIsaBalance: 100000,
    };
    const projs = generateProjections(profile, pots);
    const blob = await generateFormulaExcelWorkbook(profile, pots, projs, 'Test Plan', { mcRunsOverride: 100 });
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(await blob.arrayBuffer());
    const ws = wb.getWorksheet('Ledger')!;

    // Row 25 = Age 73 (after ISA depletion & SP start)
    const youDrawFormula = (ws.getRow(25).getCell(15).value as any)?.formula || '';
    const partDrawFormula = (ws.getRow(25).getCell(16).value as any)?.formula || '';

    expect(youDrawFormula).toContain('/ 0.8');
    expect(partDrawFormula).toContain('/ 0.8');
  });

  it('5. Sankey displays 100% of direct-pot-funded Life Events Capital via flow-balanced Capital Draw in split and combined modes', () => {
    const profile: UserProfile = {
      ...DEFAULT_PROFILE,
      currentAge: 51,
      targetRetirementAge: 53,
      lifeExpectancyAge: 100,
      isCouplePlanning: true,
      partnerCurrentAge: 50,
      partnerTargetRetirementAge: 52,
      adjustForInflation: false,
    };
    const mockYear: any = {
      age: 60,
      year: 2036,
      isRetired: true,
      inflationFactor: 1.25,
      primaryPensionDrawdownTaxable: 50000,
      partnerPensionDrawdownTaxable: 22479,
      pensionDrawdownTaxable: 72479,
      primaryPensionDrawdownTaxFree: 25000,
      partnerPensionDrawdownTaxFree: 5233,
      pensionDrawdownTaxFree: 30233,
      pclsTaxFreeDrawnThisYear: 25000,
      primaryTaxPaid: 2000,
      partnerTaxPaid: 500,
      totalTaxPaid: 2500,
      netRetirementIncome: 100212,
      lifeEventsExpense: 249773,
      primaryLifeEventsExpense: 124886.5,
      partnerLifeEventsExpense: 124886.5,
      decumulationLifeEventsSummary: 'Countryside House Upsize',
      annualIncomeExcess: 0,
      propertyDownsizeEquityReleased: 0,
      incomeShortfall: 0,
    };

    for (const mode of ['split', 'combined'] as const) {
      const sankey = computeCashFlowSankeyData(profile, DEFAULT_POTS, [mockYear], 60, mode);
      expect(sankey).not.toBeNull();
      const leNode = sankey!.nodes.find((n) => n.id === 'life_events_expense');
      expect(leNode).toBeDefined();
      expect(Math.round(leNode!.amount)).toBe(249773);
    }
  });

  it('6. Late-life couple fallback pension drawdown splits evenly across both spouses instead of draining primary 100% first', () => {
    const profile: UserProfile = {
      ...DEFAULT_PROFILE,
      currentAge: 51,
      targetRetirementAge: 55,
      lifeExpectancyAge: 100,
      isCouplePlanning: true,
      partnerCurrentAge: 50,
      partnerTargetRetirementAge: 54,
      drawdownStrategy: 'tax_free_bracket',
      partnerDrawdownStrategy: 'tax_free_bracket',
      targetRetirementIncomeAnnual: 65000,
      includeStatePension: true,
      partnerIncludeStatePension: true,
      partnerPots: {
        ...DEFAULT_POTS,
        workplacePensionBalance: 400000,
        stocksAndSharesIsaBalance: 50000,
      },
    };
    const pots: InvestmentPots = {
      ...DEFAULT_POTS,
      sippBalance: 500000,
      stocksAndSharesIsaBalance: 50000,
    };
    const projs = generateProjections(profile, pots);
    // By age 75, ISAs are depleted and both spouses have pensions; both should share fallback drawdown
    const age75 = projs.find((p) => p.age === 75)!;
    expect(age75).toBeDefined();
    expect(age75.primaryPensionDrawdownTaxable || 0).toBeGreaterThan(5000);
    expect(age75.partnerPensionDrawdownTaxable || 0).toBeGreaterThan(5000);
  });

  it('7. Plan Insights generates Sequence-of-Returns Ring-Fence & High-IHT Acceleration recommendations', () => {
    const profile: UserProfile = {
      ...DEFAULT_PROFILE,
      currentAge: 51,
      targetRetirementAge: 53,
      lifeExpectancyAge: 100,
      isCouplePlanning: true,
      partnerCurrentAge: 50,
      partnerTargetRetirementAge: 52,
      targetRetirementIncomeAnnual: 40000,
      decumulationLifeEvents: [
        {
          id: 'evt_house',
          name: 'Countryside House Upsize',
          age: 60,
          amount: 220000,
          type: 'expense',
          inflationLinked: true,
          enabled: true,
        },
      ],
      partnerPots: {
        ...DEFAULT_POTS,
        workplacePensionBalance: 250000,
      },
    };
    const pots: InvestmentPots = {
      ...DEFAULT_POTS,
      sippBalance: 700000,
      stocksAndSharesIsaBalance: 200000,
    };
    const tax = calculateUKTax(profile, pots);
    const projs = generateProjections(profile, pots);
    const insights = computePlanInsights(profile, pots, projs, tax);

    const ringFence = insights.opportunities.find((o) => o.id === 'early_retirement_capital_ringfence');
    expect(ringFence).toBeDefined();
    expect(ringFence!.actionableStep).toContain('UK Gilt ladder');

    const ihtOpp = insights.opportunities.find((o) => o.id === 'iht_estate_planning');
    expect(ihtOpp).toBeDefined();
    expect(ihtOpp!.actionableStep).toContain('20% band');
  });

  it('8. Strategic Milestones include Early Retirement ISA Bridge, SIPP Bridge, and calendar years next to ages', () => {
    const curYear = new Date().getFullYear();
    const profile: UserProfile = {
      ...DEFAULT_PROFILE,
      currentAge: 51,
      targetRetirementAge: 53,
      lifeExpectancyAge: 100,
      statePensionAge: 67,
      includeStatePension: true,
      pensionAccessAge: 57,
      targetRetirementIncomeAnnual: 45000,
      spendingPhases: { enabled: true, customRanges: [] },
    };
    const pots: InvestmentPots = {
      ...DEFAULT_POTS,
      sippBalance: 500000,
      stocksAndSharesIsaBalance: 200000,
    };
    const tax = calculateUKTax(profile, pots);
    const projs = generateProjections(profile, pots);
    const insights = computePlanInsights(profile, pots, projs, tax);

    const titles = insights.milestones.map((m) => m.title);
    expect(titles.some((t) => t.includes('Pre-Pension ISA/Cash Bridge (4 Years') && t.includes(`(${curYear + 2})`) && t.includes(`(${curYear + 6})`))).toBe(true);
    expect(titles.some((t) => t.includes('Pre-State-Pension Drawdown Phase (10 Years') && t.includes(`(${curYear + 6})`) && t.includes(`(${curYear + 16})`))).toBe(true);

    // Every milestone title should include a 4-digit calendar year next to the age
    for (const m of insights.milestones) {
      expect(m.title).toMatch(/\b20\d{2}\b/);
    }
  });

  it('9. Plan Insights marks Sequence-of-Returns Ring-Fence as already_optimised when pre-event Cash PCLS tranche is configured', () => {
    const profile: UserProfile = {
      ...DEFAULT_PROFILE,
      currentAge: 51,
      targetRetirementAge: 53,
      lifeExpectancyAge: 100,
      pensionAccessAge: 57,
      targetRetirementIncomeAnnual: 40000,
      crystallisationTranches: [
        {
          id: 'tranche_house_ringfence',
          name: 'House PCLS Ring-Fence (Age 57 -> Cash)',
          owner: 'primary',
          age: 57,
          amount: 750000,
          pclsPercent: 25,
          targetPot: 'cash_savings',
          enabled: true,
        },
      ],
      decumulationLifeEvents: [
        {
          id: 'evt_house',
          name: 'Countryside House Upsize',
          age: 60,
          amount: 220000,
          type: 'expense',
          inflationLinked: true,
          enabled: true,
        },
      ],
    };
    const pots: InvestmentPots = {
      ...DEFAULT_POTS,
      sippBalance: 700000,
      stocksAndSharesIsaBalance: 200000,
    };
    const tax = calculateUKTax(profile, pots);
    const projs = generateProjections(profile, pots);
    const insights = computePlanInsights(profile, pots, projs, tax);

    const ringFence = insights.opportunities.find((o) => o.id === 'early_retirement_capital_ringfence');
    expect(ringFence).toBeDefined();
    expect(ringFence!.status).toBe('already_optimised');
  });

  it('10. IHT calculator adjusts primaryResidenceValue upward for house upsize decumulation life events', () => {
    const baseProfile: UserProfile = {
      ...DEFAULT_PROFILE,
      currentAge: 51,
      targetRetirementAge: 53,
      lifeExpectancyAge: 100,
      expectedInflationRate: 2.5,
      ihtSettings: {
        primaryResidenceValue: 270000,
        annualPropertyGrowthPercent: 3,
        otherTaxableAssets: 50000,
        includePensionsInEstate: true,
        passMainResidenceToDescendants: true,
        annualGiftingStrategy: 3000,
      },
      decumulationLifeEvents: [
        {
          id: 'evt_house_upsize',
          name: 'Countryside House Upsize (£200k + SDLT/Fees)',
          age: 60,
          amount: 220000,
          type: 'expense',
          inflationLinked: true,
          enabled: true,
        },
      ],
    };

    const mockRow: any = { age: 80, totalPot: 1000000, pensionPot: 1000000, isaPot: 0, cashGiaPot: 0, remainingMortgageBalance: 0 };
    const noUpsizeProfile: UserProfile = { ...baseProfile, decumulationLifeEvents: [] };

    const ihtWithoutUpsize = calculateIhtAtAge(noUpsizeProfile, mockRow, 80);
    const ihtWithUpsize = calculateIhtAtAge(baseProfile, mockRow, 80);

    expect(ihtWithUpsize.grossPropertyValue).toBeGreaterThan(ihtWithoutUpsize.grossPropertyValue + 400000);
  });

  it('11. Monte Carlo Cash Buffer counts both Primary and Partner Cash ISA balances alongside Cash Savings', () => {
    const profile: UserProfile = {
      ...DEFAULT_PROFILE,
      currentAge: 55,
      targetRetirementAge: 55,
      lifeExpectancyAge: 90,
      isCouplePlanning: true,
      partnerCurrentAge: 54,
      partnerTargetRetirementAge: 54,
      targetRetirementIncomeAnnual: 40000,
      partnerPots: {
        ...DEFAULT_POTS,
        cashIsaBalance: 30000,
        cashSavingsBalance: 10000,
      },
    };
    const pots: InvestmentPots = {
      ...DEFAULT_POTS,
      cashIsaBalance: 40000,
      cashSavingsBalance: 15000,
    };

    const summary = calculateCashBufferRequiredDetails(profile, pots, 55, 2);
    expect(summary.existingCashAvailable).toBe(95000);
    expect(summary.isFullyCovered).toBe(true);
  });
});
