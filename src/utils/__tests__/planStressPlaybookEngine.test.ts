import { describe, it, expect } from 'vitest';
import ExcelJS from 'exceljs';
import { DEFAULT_PROFILE, DEFAULT_POTS, DEFAULT_PARTNER_POTS } from '../defaultData';
import { generateProjections } from '../projectionEngine';
import {
  computeSensitivityMatrix,
  computeSurvivorStressTests,
  computeLiquidityRunway,
  buildActionPlaybook,
  computePlanStressPlaybookReport,
} from '../planStressPlaybookEngine';
import { buildModelValidationReport } from '../planAuditAssertions';
import { generateFormulaExcelWorkbook } from '../excelFormulaExporter';
import { InvestmentPots, UserProfile } from '../../types';

function makeCoupleProfile(): { profile: UserProfile; pots: InvestmentPots } {
  const pots: InvestmentPots = {
    ...DEFAULT_POTS,
    workplacePensionBalance: 400000,
    sippBalance: 250000,
    stocksAndSharesIsaBalance: 150000,
    cashIsaBalance: 40000,
    cashSavingsBalance: 60000,
    premiumBondsBalance: 50000,
  };

  const partnerPots: InvestmentPots = {
    ...DEFAULT_PARTNER_POTS,
    workplacePensionBalance: 180000,
    sippBalance: 80000,
    stocksAndSharesIsaBalance: 90000,
    cashSavingsBalance: 25000,
    premiumBondsBalance: 25000,
  };

  const profile: UserProfile = {
    ...DEFAULT_PROFILE,
    name: 'Alex',
    currentAge: 52,
    targetRetirementAge: 58,
    targetRetirementDate: '2032-04-06',
    isCouplePlanning: true,
    partnerName: 'Sam',
    partnerCurrentAge: 50,
    partnerTargetRetirementAge: 56,
    partnerPots,
    targetRetirementIncomeAnnual: 48000,
    expectedInvestmentReturn: 6,
    postRetirementReturn: 5,
    expectedInflationRate: 2.5,
    takeLumpSumAtStart: true,
    pclsLumpSumPercent: 25,
    lumpSumTargetPot: 'cash_savings',
    potTransfers: [
      {
        id: 'tr-1',
        name: 'Bed & ISA Transfer',
        owner: 'primary',
        sourcePot: 'cash_savings',
        destinationPot: 'stocks_and_shares_isa',
        amount: 20000,
        transferAge: 53,
        enabled: true,
      },
    ],
    decumulationLifeEvents: [
      {
        id: 'ev-1',
        name: 'Home Upgrade',
        type: 'expense',
        amount: 80000,
        age: 60,
        enabled: true,
      },
    ],
  };

  return { profile, pots };
}

describe('planStressPlaybookEngine', () => {
  it('computes a 10-scenario sensitivity matrix (including Combined Stagflation) with directionally consistent deltas', () => {
    const { profile, pots } = makeCoupleProfile();
    const baseline = generateProjections(profile, pots);
    const { baselineFinalRealWealth, rows, byAge } = computeSensitivityMatrix(profile, pots, baseline);

    expect(baselineFinalRealWealth).toBeGreaterThan(0);
    expect(rows.length).toBe(10);
    expect(byAge.map((t) => t.age)).toEqual([100, 95, 90, 85, 80]);
    expect(byAge.every((t) => t.rows.length === 10)).toBe(true);
    const byId = new Map(rows.map((r) => [r.id, r]));

    const lowerRet = byId.get('ret_minus_1')!;
    const deeperRet = byId.get('ret_minus_15')!;
    const higherInfl = byId.get('inf_plus_1')!;
    const stagflation = byId.get('stagflation_combo')!;
    const higherSpend = byId.get('spend_plus_5k')!;
    const retireLater = byId.get('retire_1y_later')!;

    expect(lowerRet).toBeDefined();
    expect(stagflation).toBeDefined();
    expect(stagflation.deltaRealWealth).toBeLessThanOrEqual(lowerRet.deltaRealWealth);
    expect(deeperRet).toBeDefined();
    expect(lowerRet.deltaRealWealth).toBeLessThanOrEqual(0);
    expect(deeperRet.deltaRealWealth).toBeLessThanOrEqual(lowerRet.deltaRealWealth);
    expect(higherInfl.deltaRealWealth).toBeLessThanOrEqual(0);
    expect(higherSpend.deltaRealWealth).toBeLessThanOrEqual(0);
    expect(retireLater.deltaRealWealth).toBeGreaterThanOrEqual(0);
  });

  it('returns empty survivor stress tests for single mode and 3 scenarios for couple mode', () => {
    const singleProfile: UserProfile = {
      ...DEFAULT_PROFILE,
      isCouplePlanning: false,
    };
    expect(computeSurvivorStressTests(singleProfile, DEFAULT_POTS)).toEqual([]);

    const { profile, pots } = makeCoupleProfile();
    const scenarios = computeSurvivorStressTests(profile, pots);
    expect(scenarios.length).toBe(3);
    expect(scenarios[0].deceasedOwner).toBe('primary');
    expect(scenarios[1].deceasedOwner).toBe('primary');
    expect(scenarios[2].deceasedOwner).toBe('partner');
    expect(scenarios[0].expenseRetentionPercent).toBe(75);
    expect(scenarios[0].lostGuaranteedIncomeAnnual).toBeGreaterThan(0);
    expect(scenarios[2].lostGuaranteedIncomeAnnual).toBeGreaterThan(0);
  });

  it('computes liquidity & crash runway rows including planned capital outflows', () => {
    const { profile, pots } = makeCoupleProfile();
    const proj = generateProjections(profile, pots);
    const { rows, minRunwayYears, minRunwayAge } = computeLiquidityRunway(profile, proj);

    expect(rows.length).toBeGreaterThan(0);
    expect(rows.length).toBeLessThanOrEqual(13);
    expect(rows[0].age).toBe(profile.targetRetirementAge);
    expect(minRunwayYears).toBeGreaterThanOrEqual(0);
    expect(minRunwayAge).toBeGreaterThanOrEqual(profile.targetRetirementAge);

    const age60Row = rows.find((r) => r.age === 60);
    expect(age60Row).toBeDefined();
    expect(age60Row!.plannedCapitalOutflow).toBeGreaterThan(0);
    expect(age60Row!.totalLowRiskLiquid).toBeGreaterThanOrEqual(0);
    expect(['Strong', 'Adequate', 'Tight']).toContain(age60Row!.status);
    expect(age60Row!.essentialRunwayYears).toBeGreaterThanOrEqual(age60Row!.runwayYears);
    expect(['Strong', 'Adequate', 'Tight']).toContain(age60Row!.essentialStatus);
    expect(age60Row!.essentialTargetNominal).toBeGreaterThan(0);
    expect(age60Row!.guaranteedIncome).toBeGreaterThanOrEqual(0);
  });

  it('builds a chronologically sorted UK tax-year action playbook', () => {
    const { profile } = makeCoupleProfile();
    const items = buildActionPlaybook(profile);

    expect(items.length).toBeGreaterThanOrEqual(4);
    for (let i = 1; i < items.length; i++) {
      expect(items[i].sortKey).toBeGreaterThanOrEqual(items[i - 1].sortKey);
    }

    const actionsText = items.map((i) => `${i.category}:${i.action}`).join(' | ');
    expect(actionsText).toContain('Transfer');
    expect(actionsText).toContain('Retirement');
    expect(actionsText).toContain('Capital Event');
    expect(actionsText).toContain('DB / State Pension');
    expect(items.every((i) => /^\d{4}\/\d{2}$/.test(i.ukTaxYear))).toBe(true);
  });

  it('assembles a complete PlanStressPlaybookReport', () => {
    const { profile, pots } = makeCoupleProfile();
    const report = computePlanStressPlaybookReport(profile, pots);

    expect(report.sensitivityRows.length).toBe(10);
    expect(report.survivorScenarios.length).toBe(3);
    expect(report.liquidityRunway.length).toBeGreaterThan(0);
    expect(report.playbookItems.length).toBeGreaterThan(0);
    expect(report.minRunwayAge).toBeGreaterThanOrEqual(profile.targetRetirementAge);
  });

  it('includes the Action Playbook worksheet in the generated Excel formula workbook', async () => {
    const { profile, pots } = makeCoupleProfile();
    const projections = generateProjections(profile, pots);
    const blob = await generateFormulaExcelWorkbook(profile, pots, projections, undefined, { mcRunsOverride: 100 });

    const arrayBuffer = await blob.arrayBuffer();
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(arrayBuffer);

    const ws = wb.getWorksheet('Action Playbook');
    expect(ws).toBeDefined();
    expect(ws!.getRow(1).getCell(1).value).toContain('CHRONOLOGICAL ACTION PLAYBOOK');
    expect(ws!.getRow(4).getCell(2).value).toBe('UK Tax Year');
    expect(ws!.getRow(4).getCell(6).value).toBe('Action Item');
    expect(ws!.getRow(4).getCell(9).value).toBe('Status');

    const playbookItems = buildActionPlaybook(profile);
    expect(ws!.getRow(5).getCell(6).value).toBe(playbookItems[0].action);
    expect(ws!.getRow(5).getCell(9).value).toBe('Pending');
  });

  it('applies -1.0% and -1.5% return drags even when assetAllocationSplit is enabled', () => {
    const { profile, pots } = makeCoupleProfile();
    const aaProfile: UserProfile = {
      ...profile,
      assetAllocationSplit: {
        enabled: true,
        accumulation: { equity: 80, bond: 15, cash: 5 },
        decumulation: { equity: 60, bond: 30, cash: 10 },
        assetClassReturns: { equityReturn: 7.5, bondReturn: 4.0, cashReturn: 2.0 },
      },
    };
    const { rows } = computeSensitivityMatrix(aaProfile, pots);
    const byId = new Map(rows.map((r) => [r.id, r]));
    const r1 = byId.get('ret_minus_1')!;
    const r15 = byId.get('ret_minus_15')!;

    expect(r1.deltaRealWealth).toBeLessThan(-10000);
    expect(r15.deltaRealWealth).toBeLessThan(r1.deltaRealWealth);
  });

  it('computes exact biological age from dateOfBirth for dated playbook events', () => {
    const { profile } = makeCoupleProfile();
    const datedProfile: UserProfile = {
      ...profile,
      dateOfBirth: '1975-09-15',
      currentAge: 51,
      targetRetirementAge: 53,
      targetRetirementInputMode: 'date',
      targetRetirementDate: '2029-04-06',
      oneOffContributions: [
        {
          id: 'saye-2028',
          name: 'SAYE 2028 Maturity',
          owner: 'primary',
          targetPot: 'stocks_and_shares_isa',
          grossAmount: 18000,
          frequency: 'one_off',
          date: '2029-02-01',
          enabled: true,
        },
      ],
    };

    const items = buildActionPlaybook(datedProfile);
    const saye = items.find((i) => i.action === 'SAYE 2028 Maturity')!;
    const retire = items.find((i) => i.category === 'Retirement')!;

    expect(saye).toBeDefined();
    expect(retire).toBeDefined();
    expect(saye.ageLabel).toBe('Age 53');
    expect(retire.ageLabel).toBe('Age 53');
    expect(saye.ukTaxYear).toBe('2028/29');
    expect(retire.ukTaxYear).toBe('2029/30');
  });

  it('omits £0 State Pension from playbook and grades depleted (£0) portfolio years as Tight rather than 25y Strong', () => {
    const underfundedProfile: UserProfile = {
      ...DEFAULT_PROFILE,
      currentAge: 46,
      targetRetirementAge: 60,
      lifeExpectancyAge: 90,
      includeStatePension: true,
      qualifyingYears: 0,
      statePensionAmountAnnual: 0,
      grossAnnualSalary: 30000,
      targetRetirementIncomeAnnual: 30000,
      essentialRetirementIncomeAnnual: 0, // unset 0 should fall back to 65% (£19,500), not £0
      crystallisationMode: 'ufpls',
    };
    const smallPots: InvestmentPots = {
      ...DEFAULT_POTS,
      workplacePensionBalance: 18000,
      sippBalance: 0,
      stocksAndSharesIsaBalance: 0,
      cashIsaBalance: 12000,
      cashSavingsBalance: 0,
    };

    const report = computePlanStressPlaybookReport(underfundedProfile, smallPots);
    // No phantom £11,973/yr State Pension row when statePensionAmountAnnual === 0
    expect(report.playbookItems.some((i) => i.action.includes('State Pension'))).toBe(false);

    // Essential floor falls back to 65% of £30,000 = £19,500/yr
    expect(report.essentialFloorReal).toBe(19500);

    // Post-depletion years (e.g. Age 66+) must be 0y Tight, never 25y Strong or Covered
    const depletedRow = report.liquidityRunway.find((r) => r.age === 66)!;
    expect(depletedRow).toBeDefined();
    expect(depletedRow.runwayYears).toBe(0);
    expect(depletedRow.status).toBe('Tight');
    expect(depletedRow.essentialCoveredByGuaranteed).toBe(false);
    expect(depletedRow.essentialRunwayYears).toBe(0);
    expect(depletedRow.essentialStatus).toBe('Tight');
  });

  it('suspends GK guardrails in sensitivity matrix, appends PIP/fixed-income stress rows, and computes 3-year cash buffer top-up', () => {
    const { profile, pots } = makeCoupleProfile();
    const gkPipProfile: UserProfile = {
      ...profile,
      dynamicSpendingRules: {
        enabled: true,
        capitalPreservationThresholdPercent: 20,
        capitalPreservationCutPercent: 10,
        prosperityThresholdPercent: 20,
        prosperityIncreasePercent: 10,
        skipInflationOnNegativeReturn: true,
        phaseAwareGuardrails: true,
        suspendCutsInLateRetirement: true,
      },
      fixedIncomeStreams: [
        {
          id: 'pip-1',
          name: 'Personal Independence Payment (PIP)',
          owner: 'partner',
          type: 'tax_free',
          annualAmount: 6000,
          startAge: 50,
          inflationLinked: false,
          enabled: true,
        },
      ],
    };
    const lowCashPots: InvestmentPots = {
      ...pots,
      cashSavingsBalance: 10000,
      cashIsaBalance: 0,
      premiumBondsBalance: 0,
    };

    const report = computePlanStressPlaybookReport(gkPipProfile, lowCashPots);
    expect(report.evaluatedWithoutGuardrails).toBe(true);
    expect(report.sensitivityRows.length).toBe(12);

    const byId = new Map(report.sensitivityRows.map((r) => [r.id, r]));
    expect(byId.get('stagflation_combo')!.gkDeliveryPct).toBeDefined();
    // Negative State Pension shocks must never make final wealth higher than baseline
    expect(byId.get('sp_cut_25')!.deltaRealWealth).toBeLessThanOrEqual(0);
    expect(byId.get('sp_delay_2y')!.deltaRealWealth).toBeLessThanOrEqual(0);
    // PIP sensitivity rows must exist and reflect negative or zero delta
    expect(byId.get('fixed_inc_ends_spa')!.label).toContain('PIP');
    expect(byId.get('fixed_inc_removed')!.deltaRealWealth).toBeLessThanOrEqual(0);
    // Low starting cash should trigger a quantified 3-year crash buffer top-up
    expect(report.recommendedBufferTopUp).toBeGreaterThan(0);
  });

  it('natively pro-rates mid-year dated transition employment/retirement and passes A1..A11 validation report', () => {
    const { profile, pots } = makeCoupleProfile();
    const midYearYear = new Date().getFullYear() + 1;
    const midYrProfile: UserProfile = {
      ...profile,
      currentAge: 51,
      targetRetirementAge: 51,
      targetRetirementInputMode: 'date',
      targetRetirementDate: `${midYearYear}-07-01`,
      grossAnnualSalary: 116000,
    };
    const rows = generateProjections(midYrProfile, pots);
    const transRow = rows.find((r) => r.year === midYearYear)!;
    expect(transRow).toBeDefined();
    expect(transRow.transitionWorkingFraction).toBeCloseTo(0.5, 3);
    expect(transRow.transitionEmploymentNetPay).toBeGreaterThan(20000);
    expect(transRow.transitionWorkingLivingSpend).toBeGreaterThan(10000);

    const valReport = buildModelValidationReport(midYrProfile, pots, rows, 'Mid-Year Audit Plan');
    expect(valReport.failedCount).toBe(0);
    expect(valReport.assertions.find((a) => a.id === 'A8')?.status).toBe('PASS');
    expect(valReport.assertions.find((a) => a.id === 'A9')?.status).toBe('PASS');
    expect(valReport.assertions.find((a) => a.id === 'A10')?.status).toBe('PASS');
    expect(valReport.assertions.find((a) => a.id === 'A11')?.status).toBe('PASS');
    expect(valReport.assumptionHash).toMatch(/^RF4-[0-9A-F]{8}$/);
  });
});
