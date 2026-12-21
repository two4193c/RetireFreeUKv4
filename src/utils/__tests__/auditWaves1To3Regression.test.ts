import { describe, it, expect } from 'vitest';
import ExcelJS from 'exceljs';
import { DEFAULT_PROFILE, DEFAULT_POTS, DEFAULT_PARTNER_POTS } from '../defaultData';
import { generateProjections } from '../projectionEngine';
import { runMonteCarloSimulation } from '../monteCarloEngine';
import { calculateUKTax } from '../ukTaxEngine';
import { computePlanAssumptionHash } from '../planAuditAssertions';
import { parseAndValidateImportJson } from '../importValidation';
import { formatCsvCell, formatCsvRow } from '../csvUtils';
import { generateFormulaExcelWorkbook } from '../excelFormulaExporter';
import { computeCashFlowSankeyData } from '../sankeyEngine';
import { calculateIhtAtAge, computeIhtStrategyTradeoffs } from '../ihtCalculator';
import { computePlanInsights } from '../planInsightsEngine';
import { evaluateGuytonKlingerStep } from '../simulationKernel';
import type { UserProfile, InvestmentPots } from '../../types';

describe('Engineering Audit Waves 1–3 Regression Suite', () => {
  it('P0-1: split-year transition does not double-withdraw H1 salary-funded living costs', () => {
    const currentYear = new Date().getFullYear();
    const transitionYear = currentYear + 1;
    const profile: UserProfile = {
      ...DEFAULT_PROFILE,
      currentAge: 51,
      targetRetirementAge: 52,
      targetRetirementInputMode: 'date',
      targetRetirementDate: `${transitionYear}-07-01`,
      grossAnnualSalary: 116000,
      targetRetirementIncomeAnnual: 36000,
      expectedInflationRate: 2.5,
      drawdownStrategy: 'isa_first',
      isCouplePlanning: false,
      includeStatePension: true,
      statePensionAge: 67,
    };
    const pots: InvestmentPots = {
      ...DEFAULT_POTS,
      workplacePensionBalance: 200000,
      sippBalance: 400000,
      stocksAndSharesIsaBalance: 150000,
      cashSavingsBalance: 40000,
    };

    const rows = generateProjections(profile, pots);
    const transRow = rows.find((r) => r.year === transitionYear);
    expect(transRow).toBeDefined();
    expect(transRow!.transitionWorkingFraction).toBeCloseTo(0.5, 2);
    expect(transRow!.transitionWorkingLivingSpend).toBeGreaterThan(0);
    // Net living income should equal target (~£36,900), NOT target + H1 (~£55,350)
    const targetInc = transRow!.targetRetirementIncome ?? 36900;
    expect(Math.abs((transRow!.netLivingIncome ?? transRow!.netRetirementIncome) - targetInc)).toBeLessThanOrEqual(25);
    expect(transRow!.incomeShortfall).toBe(0);
    expect(transRow!.annualIncomeExcess || 0).toBeLessThanOrEqual(25);
  });

  it('P0-2: Monte Carlo partner mortality preserves DC pension inside pension pot rather than converting to ISA', () => {
    const profile: UserProfile = {
      ...DEFAULT_PROFILE,
      currentAge: 70,
      targetRetirementAge: 65,
      lifeExpectancyAge: 75,
      isCouplePlanning: true,
      partnerCurrentAge: 70,
      partnerTargetRetirementAge: 65,
      partnerLifeExpectancyAge: 72,
      targetRetirementIncomeAnnual: 25000,
      reinvestExcessDrawdown: false,
      takeLumpSumAtStart: false,
      partnerTakeLumpSumAtStart: false,
      expectedInvestmentReturn: 0,
      postRetirementReturn: 0,
      expectedInflationRate: 0,
      includeStatePension: true,
      statePensionAge: 67,
      statePensionAmountAnnual: 12500,
      partnerIncludeStatePension: true,
      partnerStatePensionAge: 67,
      partnerStatePensionAmountAnnual: 12500,
      partnerPots: {
        ...DEFAULT_PARTNER_POTS,
        workplacePensionBalance: 0,
        sippBalance: 120000,
        stocksAndSharesIsaBalance: 25000,
        cashIsaBalance: 0,
        cashSavingsBalance: 0,
        giaBalance: 0,
      },
    };
    const pots: InvestmentPots = {
      ...DEFAULT_POTS,
      workplacePensionBalance: 0,
      sippBalance: 60000,
      stocksAndSharesIsaBalance: 15000,
      cashIsaBalance: 0,
      cashSavingsBalance: 0,
      giaBalance: 0,
    };

    const tax = calculateUKTax(profile, pots);
    const mc = runMonteCarloSimulation(profile, pots, tax, {
      numSimulations: 25,
      accumulationVolatility: 0,
      decumulationVolatility: 0,
      maxAge: 75,
      useFatTails: false,
    });

    const postDeathRow = mc.percentiles.find((p) => p.age === 73);
    expect(postDeathRow).toBeDefined();
    // Inherited £120k partner SIPP must remain in Pension (~£180k), NOT jump into ISA (~£40k)
    expect(postDeathRow!.p50PensionPot).toBeGreaterThanOrEqual(160000);
    expect(postDeathRow!.p50IsaPot).toBeLessThanOrEqual(45000);
  });

  it('P1-5: computePlanAssumptionHash distinguishes PIP, life events, and per-pot changes while ignoring display names', () => {
    const baseProfile: UserProfile = {
      ...DEFAULT_PROFILE,
      name: 'Richard',
      partnerName: 'Natasha',
      fixedIncomeStreams: [
        { id: 'pip', name: 'PIP', owner: 'partner', type: 'tax_free', startAge: 51, endAge: 100, annualAmount: 6000, inflationLinked: true, enabled: true },
      ],
      decumulationLifeEvents: [],
    };
    const renamedProfile: UserProfile = {
      ...baseProfile,
      name: 'Alex',
      partnerName: 'Sam',
    };
    const zeroPipProfile: UserProfile = {
      ...baseProfile,
      fixedIncomeStreams: [],
    };
    const houseMoveProfile: UserProfile = {
      ...baseProfile,
      decumulationLifeEvents: [
        { id: 'hm', name: 'House Move', type: 'expense', age: 62, amount: 200000, inflationLinked: true, targetPot: 'stocks_and_shares_isa', enabled: true },
      ],
    };

    const hBase = computePlanAssumptionHash(baseProfile, DEFAULT_POTS);
    const hRenamed = computePlanAssumptionHash(renamedProfile, DEFAULT_POTS);
    const hZeroPip = computePlanAssumptionHash(zeroPipProfile, DEFAULT_POTS);
    const hHouseMove = computePlanAssumptionHash(houseMoveProfile, DEFAULT_POTS);

    expect(hBase).toBe(hRenamed);
    expect(hBase).not.toBe(hZeroPip);
    expect(hBase).not.toBe(hHouseMove);
    expect(hZeroPip).not.toBe(hHouseMove);
  });

  it('P1-11: CSV formatter escapes RFC 4180 special chars and neutralizes formula injection without mangling negative numbers', () => {
    expect(formatCsvCell(1234.5)).toBe('1234.5');
    expect(formatCsvCell(-500)).toBe('-500');
    expect(formatCsvCell('-123.45')).toBe('-123.45');
    expect(formatCsvCell('=CMD("calc")')).toBe('"\'=CMD(""calc"")"');
    expect(formatCsvCell('+SUM(A1:A5)')).toBe("'+SUM(A1:A5)");
    expect(formatCsvCell('-HYPERLINK("http://evil")')).toBe('"\'-HYPERLINK(""http://evil"")"');
    expect(formatCsvCell('@SUM(1,2)')).toBe('"\'@SUM(1,2)"');
    expect(formatCsvCell('Plan, "Alpha"')).toBe('"Plan, ""Alpha"""');
    expect(formatCsvRow(['Age', '=1+1', -42, 'A, B'])).toBe('Age,\'=1+1,-42,"A, B"');
  });

  it('P2-17: parseAndValidateImportJson rejects empty scenarios arrays and malformed items cleanly', () => {
    const emptyWrapper = parseAndValidateImportJson(JSON.stringify({ scenarios: [] }));
    expect(emptyWrapper.ok).toBe(false);
    if (!emptyWrapper.ok) {
      expect(emptyWrapper.error).toMatch(/Invalid JSON format: No valid scenario objects found/i);
    }

    const nullElem = parseAndValidateImportJson(JSON.stringify({ scenarios: [null] }));
    expect(nullElem.ok).toBe(false);

    const invalidRoot = parseAndValidateImportJson(JSON.stringify({ someKey: 123 }));
    expect(invalidRoot.ok).toBe(false);
    if (!invalidRoot.ok) {
      expect(invalidRoot.error).toMatch(/Invalid JSON format: No valid scenario objects found/i);
    }

    const validWrapper = parseAndValidateImportJson(JSON.stringify({
      scenarios: [{ id: 's1', name: 'Valid', profile: DEFAULT_PROFILE, pots: DEFAULT_POTS }],
    }));
    expect(validWrapper.ok).toBe(true);
  });

  it('P0-3 / P0-4 / P3-21: Excel workbook populates Annuity total cached results, aligns PCLS SUM(I4:I25), and respects mcRunsOverride', async () => {
    const profile: UserProfile = {
      ...DEFAULT_PROFILE,
      currentAge: 55,
      targetRetirementAge: 60,
      lifeExpectancyAge: 90,
      drawdownStrategy: 'tax_optimizer',
      preferUfplsFromUncrystallised: true,
    };
    const projections = generateProjections(profile, DEFAULT_POTS);
    const blob = await generateFormulaExcelWorkbook(profile, DEFAULT_POTS, projections, 'AuditTest', { mcRunsOverride: 100 });
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(await blob.arrayBuffer());

    // P3-21: Tax Free Lump Sums total row sums I4:I25
    const wsPcls = wb.getWorksheet('Tax Free Lump Sums')!;
    const pclsTotCell = wsPcls.getRow(26).getCell(9);
    expect((pclsTotCell.value as any)?.formula).toBe('SUM(I4:I25)');

    // P0-3: Annuity timeline total row has defined numeric cached results (even when 0)
    const wsAnnuity = wb.getWorksheet('Annuity')!;
    let foundTotalRow = false;
    wsAnnuity.eachRow((row) => {
      if (row.getCell(1).value === 'TOTAL CUMULATIVE ANNUITY INCOME') {
        foundTotalRow = true;
        expect(typeof row.getCell(5).result).toBe('number');
        expect(typeof row.getCell(6).result).toBe('number');
        expect(typeof row.getCell(7).result).toBe('number');
        expect(typeof row.getCell(8).result).toBe('number');
      }
    });
    expect(foundTotalRow).toBe(true);

    // P0-4 & fast MC override
    const wsVal = wb.getWorksheet('Monte Carlo & Validation')!;
    const headerNote = String(wsVal.getCell('A2').value || '');
    expect(headerNote).toContain('Runs: 100');
  });

  it('P1-1: withdrawing exclusively from tax-free Bank Cash while holding GIA incurs £0 CGT', () => {
    const profile: UserProfile = {
      ...DEFAULT_PROFILE,
      currentAge: 55,
      targetRetirementAge: 55,
      lifeExpectancyAge: 65,
      isCouplePlanning: false,
      drawdownStrategy: 'cash_first',
      targetRetirementIncomeAnnual: 20000,
      expectedInvestmentReturn: 0,
      postRetirementReturn: 0,
      expectedInflationRate: 0,
      includeStatePension: false,
      takeLumpSumAtStart: false,
    };
    const pots: InvestmentPots = {
      ...DEFAULT_POTS,
      workplacePensionBalance: 0,
      sippBalance: 300000,
      stocksAndSharesIsaBalance: 0,
      cashIsaBalance: 0,
      cashSavingsBalance: 60000,
      giaBalance: 50000,
    };

    const rows = generateProjections(profile, pots);
    // Run 3 years so GIA compounds with unrealized gain while Bank Cash covers spending
    const yr1 = rows[0];
    expect(yr1.cashDrawdown).toBe(20000);
    // Bank Cash covered £20k completely; £0 GIA sold => £0 CGT and GIA remains untouched
    expect(yr1.totalTaxPaid).toBe(0);
    expect(yr1.giaPot).toBe(50000);
  });

  it('P1-2: split-year transition stacks H1 salary under H2 taxable pension and includes H1 PAYE in totalTaxPaid', () => {
    const currentYear = new Date().getFullYear();
    const transitionYear = currentYear + 1;
    const profile: UserProfile = {
      ...DEFAULT_PROFILE,
      currentAge: 57,
      targetRetirementAge: 58,
      targetRetirementInputMode: 'date',
      targetRetirementDate: `${transitionYear}-07-01`,
      grossAnnualSalary: 100000, // H1 = £50k -> consumes full PA + nearly full Basic Rate
      targetRetirementIncomeAnnual: 30000, // H2 living = £15k funded from taxable pension
      expectedInvestmentReturn: 0,
      postRetirementReturn: 0,
      expectedInflationRate: 0,
      drawdownStrategy: 'pension_first',
      isCouplePlanning: false,
      includeStatePension: false,
      takeLumpSumAtStart: false,
      crystallisationMode: 'upfront',
    };
    const pots: InvestmentPots = {
      ...DEFAULT_POTS,
      workplacePensionBalance: 0,
      sippBalance: 500000,
      stocksAndSharesIsaBalance: 0,
      cashIsaBalance: 0,
      cashSavingsBalance: 0,
      giaBalance: 0,
    };

    const rows = generateProjections(profile, pots);
    const transRow = rows.find((r) => r.year === transitionYear)!;
    expect(transRow).toBeDefined();
    // H1 PAYE+NI alone on £50k is >£9,000; H2 taxable pension stacked on top pays >=20%/40% marginal tax (NOT 0% PA again!)
    expect(transRow.transitionEmploymentTaxAndNi).toBeGreaterThan(8000);
    expect(transRow.taxOnWithdrawal).toBeGreaterThan(2000);
    expect(transRow.totalTaxPaid).toBeGreaterThanOrEqual((transRow.transitionEmploymentTaxAndNi || 0) + transRow.taxOnWithdrawal - 5);
  });

  it('P2-1 / P2-2 / P3-1: Excel respects qualifyingYears, ignores disabled spendingPhases, and populates Fixed Income E26 result', async () => {
    const profile: UserProfile = {
      ...DEFAULT_PROFILE,
      currentAge: 55,
      targetRetirementAge: 60,
      lifeExpectancyAge: 85,
      includeStatePension: true,
      qualifyingYears: 20,
      statePensionAmountAnnual: undefined as any,
      spendingPhases: {
        enabled: false,
        customRanges: [
          { id: 'disabled1', name: 'Stale Phase', startAge: 60, endAge: 85, annualTargetIncome: 99000 },
        ],
      },
      dbPensions: [
        { id: 'db1', name: 'DB Scheme', owner: 'primary', startAge: 60, annualIncome: 8000, taxFreeLumpSum: 0, inflationLinked: true, enabled: true },
      ],
    };
    const projections = generateProjections(profile, DEFAULT_POTS);
    const blob = await generateFormulaExcelWorkbook(profile, DEFAULT_POTS, projections, 'ParityCheck', { mcRunsOverride: 100 });
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(await blob.arrayBuffer());

    // P2-1: 20/35 qualifying years pro-rating (< £8,000, not full £12,548)
    const wsInputs = wb.getWorksheet('Inputs & Setup')!;
    const spVal = Number(wsInputs.getCell('B8').value);
    expect(spVal).toBeGreaterThan(6000);
    expect(spVal).toBeLessThan(8000);

    // P2-2: Disabled customRanges must NOT appear in Income Requirements
    const wsInc = wb.getWorksheet('Income Requirements')!;
    let foundDisabledPhase = false;
    wsInc.eachRow((row) => {
      if (String(row.getCell(1).value || '').includes('Stale Phase')) foundDisabledPhase = true;
    });
    expect(foundDisabledPhase).toBe(false);

    // P3-1: Fixed Income E26 cached total reflects £8,000 DB pension (not hardcoded 0)
    const wsFixed = wb.getWorksheet('Fixed Income')!;
    expect(Number(wsFixed.getCell('E26').result)).toBeGreaterThanOrEqual(8000);
  });

  it('P2-7: PDF Sankey includes split-year H1 living pay and links every accumulation node cleanly', () => {
    const currentYear = new Date().getFullYear();
    const transitionYear = currentYear + 1;
    const profile: UserProfile = {
      ...DEFAULT_PROFILE,
      currentAge: 51,
      targetRetirementAge: 52,
      targetRetirementInputMode: 'date',
      targetRetirementDate: `${transitionYear}-07-01`,
      grossAnnualSalary: 100000,
      targetRetirementIncomeAnnual: 36000,
      isCouplePlanning: true,
      partnerCurrentAge: 50,
      partnerTargetRetirementAge: 57,
      partnerGrossAnnualSalary: 0,
      partnerPots: { ...DEFAULT_PARTNER_POTS, sippBalance: 100000, stocksAndSharesIsaBalance: 40000 },
    };
    const rows = generateProjections(profile, DEFAULT_POTS);

    // Split-year decumulation Sankey must contain Pre-Retirement Pay (H1) node
    const transSankey = computeCashFlowSankeyData(profile, DEFAULT_POTS, rows, 52, 'split');
    expect(transSankey).not.toBeNull();
    expect(transSankey!.nodes.some((n) => n.id.includes('transition_work_pay'))).toBe(true);

    // Accumulation split Sankey must have no orphaned nodes (every node referenced by >= 1 link)
    const accumSankey = computeCashFlowSankeyData(profile, DEFAULT_POTS, rows, 51, 'split');
    expect(accumSankey).not.toBeNull();
    const linkedIds = new Set<string>();
    accumSankey!.links.forEach((l) => { linkedIds.add(l.sourceId); linkedIds.add(l.targetId); });
    const orphans = accumSankey!.nodes.filter((n) => !linkedIds.has(n.id));
    expect(orphans.map((o) => o.id)).toEqual([]);
  });

  it('P3-3: IHT 10% charity reduced-rate baseline deducts NRB only (IHTA 1984 Sch 1A)', () => {
    // £600k net estate, single person: NRB=£325k, RNRB=£175k
    // NRB-only Sch 1A baseline = £600k - £325k = £275k (10% threshold = £27,500)
    // NRB+RNRB baseline would be £100k (10% threshold = £10,000)
    // With 3% charity (£18,000): exceeds £10,000 (old buggy baseline) but below £27,500 (true Sch 1A baseline) -> MUST stay 40%!
    const pBoundary: UserProfile = {
      ...DEFAULT_PROFILE,
      currentAge: 65,
      targetRetirementAge: 65,
      lifeExpectancyAge: 85,
      isCouplePlanning: false,
      ihtSettings: {
        primaryResidenceValue: 600000,
        annualPropertyGrowthPercent: 0,
        otherTaxableAssets: 0,
        includePensionsInEstate: true,
        passMainResidenceToDescendants: true,
        annualGiftingStrategy: 0,
        annualGiftingEnabled: false,
        nonPensionBeneficiary: 'descendants',
        charityGiftingPercent: 3,
      },
    };
    const res = calculateIhtAtAge(pBoundary, undefined, 85);
    expect(res.isCharityRateUnlocked).toBe(false);
    expect(res.applicableIhtRate).toBe(0.40);
  });

  it('Upgrade 1: IHT exposes RNRB taper status and 3-strategy trade-off comparison', () => {
    const profile: UserProfile = {
      ...DEFAULT_PROFILE,
      currentAge: 55,
      targetRetirementAge: 60,
      lifeExpectancyAge: 90,
      isCouplePlanning: true,
      partnerCurrentAge: 55,
      partnerTargetRetirementAge: 60,
      ihtSettings: {
        primaryResidenceValue: 400000,
        annualPropertyGrowthPercent: 3,
        otherTaxableAssets: 50000,
        includePensionsInEstate: true,
        passMainResidenceToDescendants: true,
        annualGiftingStrategy: 6000,
        annualGiftingEnabled: false,
        nonPensionBeneficiary: 'descendants',
      },
    };
    const highPotRow: any = {
      age: 90,
      pensionPot: 2200000,
      isaPot: 600000,
      cashGiaPot: 200000,
      giltLadderPot: 0,
      totalPot: 3000000,
      remainingMortgageBalance: 0,
    };
    const taperedRes = calculateIhtAtAge(profile, highPotRow, 90);
    expect(taperedRes.baseNrb).toBe(650000);
    expect(taperedRes.baseRnrb).toBe(0);
    expect(taperedRes.rnrbTaperLoss).toBe(350000);
    expect(taperedRes.rnrbStatusLabel).toMatch(/Fully Tapered/i);

    const noDescProfile: UserProfile = {
      ...profile,
      ihtSettings: { ...profile.ihtSettings!, passMainResidenceToDescendants: false },
    };
    const noDescRes = calculateIhtAtAge(noDescProfile, highPotRow, 90);
    expect(noDescRes.rnrbStatusLabel).toMatch(/No Direct Descendants/i);

    const rows = generateProjections(noDescProfile, DEFAULT_POTS);
    const tradeoffs = computeIhtStrategyTradeoffs(noDescProfile, rows, 90);
    expect(tradeoffs.length).toBe(3);
    expect(tradeoffs[0].taxSavedVsBaseline).toBe(0);
    expect(tradeoffs[1].taxSavedVsBaseline).toBeGreaterThanOrEqual(0);
  });

  it('Upgrade 2: PlanInsights excludes reviewable tax-free PIP from statutory guaranteedFloorAmount', () => {
    const profile: UserProfile = {
      ...DEFAULT_PROFILE,
      currentAge: 51,
      targetRetirementAge: 52,
      isCouplePlanning: true,
      partnerCurrentAge: 50,
      partnerTargetRetirementAge: 57,
      includeStatePension: true,
      statePensionAmountAnnual: 12548,
      partnerIncludeStatePension: true,
      partnerStatePensionAmountAnnual: 12548,
      dbPensions: [
        { id: 'db1', name: 'DB 1', owner: 'primary', startAge: 60, annualIncome: 5000, taxFreeLumpSum: 30000, inflationLinked: true, enabled: true },
      ],
      fixedIncomeStreams: [
        { id: 'pip', name: 'PIP', owner: 'partner', type: 'tax_free', startAge: 50, endAge: 100, annualAmount: 6000, inflationLinked: false, enabled: true },
      ],
    };
    const rows = generateProjections(profile, DEFAULT_POTS);
    const tax = calculateUKTax(profile, DEFAULT_POTS);
    const insights = computePlanInsights(profile, DEFAULT_POTS, rows, tax);

    // Strictly statutory + DB = 12548 + 12548 + 5000 = £30,096 (NOT £36,096!)
    expect(insights.scorecard.guaranteedFloorAmount).toBe(30096);
    expect(insights.scorecard.reviewableBenefitsAmount).toBe(6000);
  });

  it('Upgrade 3: Safe-Floor SWR gate suppresses false-alarm cuts below 3.5% SWR and MC tracks below-target cut metrics', () => {
    // Starting SWR 2.4%, current SWR 3.0% (> 2.4% * 1.2 = 2.88%, but safely below 3.5% floor)
    const suppressed = evaluateGuytonKlingerStep({
      currentMultiplier: 1,
      initialNetWithdrawalRate: 0.024,
      currentNetPortfolioWithdrawal: 30000,
      currentPortfolioWealth: 1000000,
      priorYearReturn: -0.05,
      inflationRate: 0.025,
      age: 55,
      horizonEndAge: 100,
      capitalPreservationThresholdPercent: 20,
      capitalPreservationCutPercent: 10,
      minSafeWithdrawalRateFloorPercent: 3.5,
    });
    expect(suppressed.didCut).toBe(false);

    // Current SWR 3.8% (> both 2.88% and 3.5% safe floor) -> MUST cut
    const triggered = evaluateGuytonKlingerStep({
      currentMultiplier: 1,
      initialNetWithdrawalRate: 0.024,
      currentNetPortfolioWithdrawal: 38000,
      currentPortfolioWealth: 1000000,
      priorYearReturn: -0.05,
      inflationRate: 0.025,
      age: 55,
      horizonEndAge: 100,
      capitalPreservationThresholdPercent: 20,
      capitalPreservationCutPercent: 10,
      minSafeWithdrawalRateFloorPercent: 3.5,
    });
    expect(triggered.didCut).toBe(true);

    const mcProfile: UserProfile = {
      ...DEFAULT_PROFILE,
      currentAge: 55,
      targetRetirementAge: 60,
      lifeExpectancyAge: 90,
      dynamicSpendingRules: {
        enabled: true,
        capitalPreservationThresholdPercent: 20,
        capitalPreservationCutPercent: 10,
        prosperityThresholdPercent: 20,
        prosperityIncreasePercent: 10,
        skipInflationOnNegativeReturn: true,
        minSafeWithdrawalRateFloorPercent: 3.5,
      },
    };
    const tax = calculateUKTax(mcProfile, DEFAULT_POTS);
    const mc = runMonteCarloSimulation(mcProfile, DEFAULT_POTS, tax, { numSimulations: 100, maxAge: 90 });
    expect(mc.dynamicSpendingSummary).toBeDefined();
    expect(typeof mc.dynamicSpendingSummary!.avgLifetimeRealSpendingP10).toBe('number');
    expect(typeof mc.dynamicSpendingSummary!.pctRunsWithBelowTargetCut).toBe('number');
    expect(typeof mc.dynamicSpendingSummary!.pctRunsWithMaterialCut).toBe('number');
    expect(mc.dynamicSpendingSummary!.pctRunsWithMaterialCut!).toBeLessThanOrEqual(mc.dynamicSpendingSummary!.pctRunsWithBelowTargetCut!);
  });
});
