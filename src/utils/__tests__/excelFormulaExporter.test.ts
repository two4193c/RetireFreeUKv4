import { describe, it, expect } from 'vitest';
import ExcelJS from 'exceljs';
import { DEFAULT_PROFILE, DEFAULT_POTS, DEFAULT_PARTNER_POTS } from '../defaultData';
import { generateProjections } from '../projectionEngine';
import { generateFormulaExcelWorkbook } from '../excelFormulaExporter';
import { UserProfile, InvestmentPots } from '../../types';

async function buildWorkbook(profile: UserProfile, pots: InvestmentPots, name = 'Test Plan') {
  const projections = generateProjections(profile, pots);
  const blob = await generateFormulaExcelWorkbook(profile, pots, projections, name, { mcRunsOverride: 100 });
  const ab = await blob.arrayBuffer();
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(ab);
  return { wb, projections };
}

describe('excelFormulaExporter - comprehensive formula regression suite', () => {
  it('enforces NMPA, separate partner strategy, tax-free PIP, DB lump sum exclusion, ISA/Cash transfers, and flexi_drawdown annuity gating', async () => {
    const profile: UserProfile = {
      ...DEFAULT_PROFILE,
      name: 'Richard',
      partnerName: 'Natasha',
      isCouplePlanning: true,
      currentAge: 50,
      targetRetirementAge: 53,
      partnerCurrentAge: 49,
      partnerTargetRetirementAge: 57,
      protectedPensionAccessAge: 57,
      partnerProtectedPensionAccessAge: 57,
      lifeExpectancyAge: 95,
      drawdownStrategy: 'basic_rate_bracket',
      partnerDrawdownStrategy: 'tax_free_bracket',
      incomeProductOption: 'flexi_drawdown',
      partnerIncomeProductOption: 'flexi_drawdown',
      crystallisationMode: 'phased_tranches',
      partnerCrystallisationMode: 'ufpls',
      indexTaxBands: false,
      assetAllocationSplit: {
        enabled: true,
        accumulation: { equity: 81, bond: 14, cash: 5 },
        decumulation: { equity: 75, bond: 20, cash: 5 },
        assetClassReturns: { equityReturn: 8, bondReturn: 4, cashReturn: 2 },
      },
      investmentFees: {
        ...DEFAULT_PROFILE.investmentFees!,
        enabled: true,
        platformFeePercent: 0.15,
        fundFeePercent: 0.15,
        advisorFeePercent: 0,
        perPotFeesEnabled: false,
      },
      crystallisationTranches: [
        { id: 't1', name: 'Tranche 1', owner: 'primary', age: 57, amount: 100000, pclsPercent: 25, targetPot: 'stocks_and_shares_isa', enabled: true },
        { id: 't2', name: 'Tranche 2', owner: 'primary', age: 60, amount: 100000, pclsPercent: 25, targetPot: 'stocks_and_shares_isa', enabled: true },
      ],
      // Leftover enabled annuity tranche in flexi_drawdown mode — must be suppressed
      annuityTranches: [
        { id: 'a1', name: 'Unused Annuity', owner: 'primary', purchaseAge: 65, allocationPercent: 100, annuityRatePercent: 5.5, annuityType: 'inflation_linked_single', durationOption: 'lifetime', enabled: true },
      ],
      dbPensions: [
        { id: 'db1', name: 'DB Scheme 1', owner: 'primary', startAge: 60, annualIncome: 5000, taxFreeLumpSum: 35000, inflationLinked: true, enabled: true, targetPot: 'spend_clear_debt' },
      ],
      fixedIncomeStreams: [
        { id: 'f1', name: 'PIP', owner: 'partner', type: 'tax_free', annualAmount: 6000, startAge: 50, inflationLinked: false, enabled: true },
      ],
      oneOffContributions: [
        { id: 'c1', name: 'SAYE 2027', owner: 'primary', targetPot: 'stocks_and_shares_isa', frequency: 'one_off', grossAmount: 15000, date: '2027-02-05', enabled: true },
      ],
      potTransfers: [
        { id: 'tr1', name: 'Cash to ISA', owner: 'primary', sourcePot: 'cash_savings', destinationOwner: 'primary', destinationPot: 'stocks_and_shares_isa', amount: 2000, transferDate: '2027-03-05', enabled: true },
      ],
      partnerPots: {
        ...DEFAULT_PARTNER_POTS,
        workplacePensionBalance: 0,
        sippBalance: 143000,
        stocksAndSharesIsaBalance: 32000,
        cashIsaBalance: 22000,
      },
    };

    const pots: InvestmentPots = {
      ...DEFAULT_POTS,
      workplacePensionBalance: 153000,
      sippBalance: 343000,
      stocksAndSharesIsaBalance: 87000,
      cashIsaBalance: 6600,
      cashSavingsBalance: 11000,
    };

    const { wb } = await buildWorkbook(profile, pots, 'Couple Phased Plan');

    // 1. Settings sheet: Accumulation rate (6.84%), Decumulation rate (6.60%), ISA cap (£20k), Frozen tax bands
    const wsSettings = wb.getWorksheet('Settings')!;
    expect(Number(wsSettings.getCell('B12').value)).toBeCloseTo(0.066, 4);
    expect(Number(wsSettings.getCell('B22').value)).toBeCloseTo(0.0684, 4);
    expect(wsSettings.getCell('B23').value).toBe(20000);
    expect(wsSettings.getCell('B24').value).toBe('Frozen Nominal');

    // 2. Fixed Income sheet: PIP tagged as Tax-Free, DB Scheme tagged as Taxable
    const wsFixed = wb.getWorksheet('Fixed Income')!;
    expect(wsFixed.getRow(4).getCell('G').value).toBe('Taxable');
    expect(wsFixed.getRow(5).getCell('G').value).toBe('Tax-Free');

    // 3. Annuity sheet: leftover tranche suppressed in flexi_drawdown mode, NOTICE row shown
    const wsAnnuity = wb.getWorksheet('Annuity')!;
    expect(wsAnnuity.getRow(6).getCell('A').value).toBe('NOTICE:');
    const annFormula = String((wsAnnuity.getRow(10).getCell('E').value as any)?.formula || '');
    expect(annFormula).toContain('I$4:I$5'); // NOTICE row 6 excluded

    // 4. Ledger sheet checks (Row 6 = Age 53/52, Row 10 = Age 57/56, Row 13 = Age 60/59)
    const wsLedger = wb.getWorksheet('Ledger')!;
    const r6 = wsLedger.getRow(6);
    expect((r6.getCell('D').value as any).result).toBe('Partial Retirement');
    const fO6 = String((r6.getCell('O').value as any).formula);
    const fP6 = String((r6.getCell('P').value as any).formula);
    expect(fO6).toContain("B6<'Inputs & Setup'!$B$5"); // Primary NMPA guard
    expect(fO6).toContain("'Settings'!$B$6"); // Primary basic_rate_bracket
    expect(fP6).toContain("C6<'Inputs & Setup'!$C$5"); // Partner NMPA guard
    expect(fP6).toContain("'Settings'!$B$5"); // Partner tax_free_bracket (NOT $B$6!)

    // Tax-free PIP excluded from taxable Col J, included in Net Income Col V
    const fJ6 = String((r6.getCell('J').value as any).formula);
    const fV6 = String((r6.getCell('V').value as any).formula);
    expect(fJ6).toContain('"Taxable"');
    expect(fV6).toContain('"Tax-Free"');

    // DB lump sum excluded from DC crystallisation (K13) and DC PCLS (M13)
    const r13 = wsLedger.getRow(13);
    const fK13 = String((r13.getCell('K').value as any).formula);
    const fM13 = String((r13.getCell('M').value as any).formula);
    expect(fK13).toContain('"<>DB Scheme Lump Sum"');
    expect(fM13).toContain('"<>DB Scheme Lump Sum"');

    // ISA (AA) and Cash/GIA (AB) formulas include One-Off Contributions, Pot Transfers, and £20k ISA cap
    const fAA6 = String((r6.getCell('AA').value as any).formula);
    const fAB6 = String((r6.getCell('AB').value as any).formula);
    expect(fAA6).toContain("'One-Off Contributions'");
    expect(fAA6).toContain("'Pot Transfers'");
    expect(fAA6).toContain("'Settings'!$B$23");
    expect(fAB6).toContain("'One-Off Contributions'");
    expect(fAB6).toContain("'Pot Transfers'");
  });

  it('caps cumulative phased crystallisation PCLS at remaining LSA after DB lump sums', async () => {
    const profile: UserProfile = {
      ...DEFAULT_PROFILE,
      currentAge: 55,
      targetRetirementAge: 57,
      crystallisationMode: 'phased_tranches',
      crystallisationTranches: [
        { id: 't1', name: 'T1', owner: 'primary', age: 57, amount: 500000, pclsPercent: 25, targetPot: 'stocks_and_shares_isa', enabled: true },
        { id: 't2', name: 'T2', owner: 'primary', age: 58, amount: 600000, pclsPercent: 25, targetPot: 'stocks_and_shares_isa', enabled: true },
      ],
      dbPensions: [
        { id: 'db1', name: 'DB 1', owner: 'primary', startAge: 60, annualIncome: 4000, taxFreeLumpSum: 30000, inflationLinked: true, enabled: true, targetPot: 'spend_clear_debt' },
      ],
    };

    const { wb } = await buildWorkbook(profile, { ...DEFAULT_POTS, sippBalance: 1200000 });
    const wsPcls = wb.getWorksheet('Tax Free Lump Sums')!;
    const totalPcls = (wsPcls.lastRow!.getCell(10).value as any).result;
    // £238,275 DC PCLS + £30,000 DB Lump Sum = £268,275 exact LSA cap
    expect(totalPcls).toBe(268275);
  });

  it('supports indexTaxBands, isa_first drawdown order, mortgage payments, and decumulation life events', async () => {
    const profile: UserProfile = {
      ...DEFAULT_PROFILE,
      currentAge: 55,
      targetRetirementAge: 57,
      indexTaxBands: true,
      drawdownStrategy: 'isa_first',
      mortgage: {
        ...DEFAULT_PROFILE.mortgage!,
        enabled: true,
        propertyName: 'Main Home',
        currentBalance: 100000,
        interestRatePercent: 4.5,
        remainingTermYears: 10,
        deductFromRetirementIncome: true,
      },
      decumulationLifeEvents: [
        { id: 'e1', name: 'New Car', age: 60, amount: 25000, type: 'expense', inflationLinked: false, enabled: true },
      ],
    };

    const { wb } = await buildWorkbook(profile, { ...DEFAULT_POTS, sippBalance: 400000, stocksAndSharesIsaBalance: 100000 });
    const wsSettings = wb.getWorksheet('Settings')!;
    expect(wsSettings.getCell('B24').value).toBe('CPI Indexed (Annual)');

    const wsInc = wb.getWorksheet('Income Requirements')!;
    expect(wsInc.getRow(24).getCell('A').value).toContain('Main Home');
    expect(wsInc.getRow(25).getCell('A').value).toBe('New Car');
    expect(wsInc.getRow(25).getCell('D').value).toBe(25000);

    const wsLedger = wb.getWorksheet('Ledger')!;
    const r5 = wsLedger.getRow(5); // Age 57
    const fF5 = String((r5.getCell('F').value as any).formula);
    const fO5 = String((r5.getCell('O').value as any).formula);
    const fS5 = String((r5.getCell('S').value as any).formula);
    expect(fF5).toContain("'Income Requirements'!$D$24:$D$40");
    expect(fO5).toContain('+ AA4 + AB4'); // isa_first deducts ISA + Cash before pension
    expect(fS5).toContain("^("); // CPI-indexed tax bands
  });

  it('exports hybrid annuity tranches when incomeProductOption is hybrid', async () => {
    const profile: UserProfile = {
      ...DEFAULT_PROFILE,
      currentAge: 55,
      targetRetirementAge: 60,
      incomeProductOption: 'hybrid',
      annuityAllocationPercent: 30,
      annuityTranches: [
        { id: 'a1', name: 'Age 65 Tranche', owner: 'primary', purchaseAge: 65, allocationPercent: 50, annuityRatePercent: 6.0, annuityType: 'inflation_linked_single', durationOption: 'lifetime', enabled: true },
      ],
    };

    const { wb } = await buildWorkbook(profile, { ...DEFAULT_POTS, sippBalance: 500000 });
    const wsAnnuity = wb.getWorksheet('Annuity')!;
    expect(wsAnnuity.getRow(5).getCell('B').value).toBe('Age 65 Tranche');
    expect(wsAnnuity.getRow(5).getCell('M').value).toBe('Purchased / Active');
  });

  it('gates Contributions at retirement age, respects triple-lock/inflation on Settings!B15, and exports mortgage lump-sum overpayments', async () => {
    const profile: UserProfile = {
      ...DEFAULT_PROFILE,
      currentAge: 52,
      targetRetirementAge: 55,
      isCouplePlanning: true,
      partnerCurrentAge: 50,
      partnerTargetRetirementAge: 54,
      expectedInflationRate: 3.2,
      enableTripleLock: true,
      mortgage: {
        enabled: true,
        propertyName: 'Family Home',
        propertyValue: 350000,
        currentBalance: 120000,
        interestRatePercent: 4.5,
        remainingTermYears: 10,
        repaymentType: 'repayment',
        regularMonthlyOverpayment: 0,
        deductFromRetirementIncome: true,
        payoffAtRetirement: true,
        lumpSumOverpayments: [
          { id: 'ov1', name: 'Bonus Overpay', age: 53, amount: 15000, enabled: true },
        ],
      },
      partnerPots: {
        ...DEFAULT_PARTNER_POTS,
        sippMonthlyContribution: 500,
        stocksAndSharesIsaMonthlyContribution: 300,
      },
    };
    const pots = {
      ...DEFAULT_POTS,
      sippMonthlyContribution: 1000,
      stocksAndSharesIsaMonthlyContribution: 500,
    };

    const { wb } = await buildWorkbook(profile, pots);

    // 1. Settings!B15 reflects max(2.5%, expectedInflationRate) when enableTripleLock is true
    const wsSettings = wb.getWorksheet('Settings')!;
    expect(wsSettings.getCell('B15').value).toBeCloseTo(0.032, 6);

    // 2. Contributions stops regular contributions at targetRetirementAge (B < 'Inputs & Setup'!$B$6)
    const wsContrib = wb.getWorksheet('Contributions')!;
    const preRetRow = wsContrib.getRow(15); // Primary age 52 (pre-retirement: £1k/mo net = £15k/yr grossed-up SIPP)
    expect((preRetRow.getCell('F').value as any).result).toBe(15000);

    const retRow = wsContrib.getRow(15 + (55 - 52)); // Primary age 55 (row 18)
    const priSippCell = retRow.getCell('F').value as any;
    expect(String(priSippCell.formula)).toContain("<'Inputs & Setup'!$B$6");
    expect(priSippCell.result ?? 0).toBe(0);

    const partRetRow = wsContrib.getRow(15 + (54 - 50)); // Partner age 54 (row 19)
    const partSippCell = partRetRow.getCell('Q').value as any;
    expect(String(partSippCell.formula)).toContain("<'Inputs & Setup'!$C$6");
    expect(partSippCell.result ?? 0).toBe(0);

    // 3. Income Requirements includes lumpSumOverpayments and payoffAtRetirement
    const wsInc = wb.getWorksheet('Income Requirements')!;
    const rowLabels: string[] = [];
    for (let r = 24; r <= 30; r++) {
      const val = wsInc.getRow(r).getCell('A').value;
      if (val) rowLabels.push(String(val));
    }
    expect(rowLabels.some((l) => l.includes('Overpayment: Bonus Overpay'))).toBe(true);
    expect(rowLabels.some((l) => l.includes('Payoff at Retirement'))).toBe(true);

    // 4. Settings!B15 uses plain expectedInflationRate when enableTripleLock is false
    const { wb: wbNoTriple } = await buildWorkbook(
      { ...profile, enableTripleLock: false, expectedInflationRate: 2.0 },
      pots
    );
    expect(wbNoTriple.getWorksheet('Settings')!.getCell('B15').value).toBeCloseTo(0.02, 6);
  });

  it('exports Scottish 6-band tax formulas, Premium Bonds balances, LSA Protection + DB/UFPLS LSA caps, and Real (Today\'s £) columns', async () => {
    const profile: UserProfile = {
      ...DEFAULT_PROFILE,
      isCouplePlanning: true,
      currentAge: 55,
      targetRetirementAge: 57,
      partnerCurrentAge: 54,
      partnerTargetRetirementAge: 57,
      taxRegion: 'scotland',
      partnerTaxRegion: 'england_ni_wales',
      lsaProtectionType: 'fixed_2016',
      crystallisationMode: 'upfront',
      partnerCrystallisationMode: 'ufpls',
      expectedInflationRate: 2.5,
      dbPensions: [
        { id: 'db1', name: 'DB Primary', owner: 'primary', startAge: 60, annualIncome: 6000, taxFreeLumpSum: 50000, inflationLinked: true, enabled: true, targetPot: 'spend_clear_debt' },
      ],
      partnerPots: {
        ...DEFAULT_PARTNER_POTS,
        sippBalance: 300000,
        cashSavingsBalance: 10000,
        premiumBondsBalance: 25000,
      },
    };
    const pots: InvestmentPots = {
      ...DEFAULT_POTS,
      sippBalance: 1500000,
      cashSavingsBalance: 20000,
      premiumBondsBalance: 50000,
    };

    const { wb } = await buildWorkbook(profile, pots, 'Scottish & LSA Parity');

    // 1. Inputs & Setup includes Premium Bonds in Row 18, Total Liquid Assets (Row 19), and Cash & GIA Total (Row 24)
    const wsInputs = wb.getWorksheet('Inputs & Setup')!;
    expect(wsInputs.getCell('A18').value).toContain('Premium Bonds');
    expect(wsInputs.getCell('B18').value).toBe(50000);
    expect(wsInputs.getCell('C18').value).toBe(25000);
    expect((wsInputs.getCell('C24').value as any).formula).toBe('B16+B17+B18');
    expect((wsInputs.getCell('C24').value as any).result).toBe(70000);
    expect((wsInputs.getCell('D24').value as any).result).toBe(35000);

    // 2. Settings!B8 respects Fixed Protection 2016 (£312,500) and exports Scottish 6-band thresholds (B27..B34)
    const wsSettings = wb.getWorksheet('Settings')!;
    expect(wsSettings.getCell('B8').value).toBe(312500);
    expect(wsSettings.getCell('B27').value).toBe('Scotland (6-Band)');
    expect(wsSettings.getCell('B28').value).toBe('England, Wales & NI (rUK)');
    expect(wsSettings.getCell('B29').value).toBe(3967);
    expect(wsSettings.getCell('B30').value).toBe(16956);
    expect(wsSettings.getCell('B31').value).toBe(31092);
    expect(wsSettings.getCell('B32').value).toBe(62430);
    expect(wsSettings.getCell('B33').value).toBe(125140);
    expect(wsSettings.getCell('B34').value).toBe(268275);

    // 3. Upfront PCLS subtracts DB lump sum (£50,000) from Primary LSA (£312,500 - £50,000 = £262,500)
    const wsPcls = wb.getWorksheet('Tax Free Lump Sums')!;
    const primaryUpfrontRow = wsPcls.getRow(4);
    expect(primaryUpfrontRow.getCell('B').value).toBe('Primary Tax-Free Cash (PCLS)');
    expect(primaryUpfrontRow.getCell('J').value).toBe(262500);

    // 4. Ledger: Scottish 6-band formula for Primary (Col S), rUK 3-band formula for Partner (Col T)
    const wsLedger = wb.getWorksheet('Ledger')!;
    const r6 = wsLedger.getRow(6); // Age 58/57 (Retirement)
    const fS6 = String((r6.getCell('S').value as any).formula);
    const fT6 = String((r6.getCell('T').value as any).formula);
    expect(fS6).toContain("*0.19");
    expect(fS6).toContain("*0.21");
    expect(fS6).toContain("*0.42");
    expect(fS6).toContain("*0.45");
    expect(fS6).toContain("*0.48");
    expect(fS6).toContain("'Settings'!$B$29");
    expect(fS6).toContain("'Settings'!$B$33");
    expect(fT6).toContain("*0.2");
    expect(fT6).toContain("*0.4");
    expect(fT6).toContain("*0.45");
    expect(fT6).not.toContain("*0.42");

    // 5. Dynamic UFPLS PCLS capped against remaining LSA in Col U & Col V
    const fU6 = String((r6.getCell('U').value as any).formula);
    const fV6 = String((r6.getCell('V').value as any).formula);
    expect(fU6).toContain("'Settings'!$B$8");
    expect(fV6).toContain("'Settings'!$B$34");

    // 6. Real (Today's £) columns AL/AM/AN, title merge A1:AN1, and Col 37..40 formatting
    const headerRow = wsLedger.getRow(2);
    expect(headerRow.getCell(37).value).toBe('Reinvested Surplus (£)');
    expect(headerRow.getCell(38).value).toBe('CPI Deflator');
    expect(headerRow.getCell(39).value).toBe('Real Household Net Income (£)');
    expect(headerRow.getCell(40).value).toBe('Real Total Wealth (£)');
    expect((r6.getCell(38).value as any).formula).toBe("(1 + 'Settings'!$B$11)^(3)");
    expect((r6.getCell(39).value as any).formula).toBe('W6 / AL6');
    expect((r6.getCell(40).value as any).formula).toBe('AJ6 / AL6');
    expect(r6.getCell(37).numFmt).toBe('£#,##0');
    expect(r6.getCell(38).numFmt).toBe('0.0000');
    expect(r6.getCell(39).numFmt).toBe('£#,##0');
    expect(r6.getCell(40).numFmt).toBe('£#,##0');
    expect(wsLedger.getCell('AN1').isMerged).toBe(true);
  });
});
