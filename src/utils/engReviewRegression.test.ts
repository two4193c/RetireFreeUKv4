import { describe, it, expect } from 'vitest';
import ExcelJS from 'exceljs';
import { DEFAULT_PROFILE, DEFAULT_POTS, ZERO_POTS, sanitizeProfile } from './defaultData';
import { getPartnerPensionAccessAge, calculateUKTax } from './ukTaxEngine';
import { generateProjections } from './projectionEngine';
import { calculateIhtAtAge } from './ihtCalculator';
import { runPlanAuditAssertions } from './planAuditAssertions';
import { generateFormulaExcelWorkbook } from './excelFormulaExporter';
import type { UserProfile, InvestmentPots } from '../types';

describe('Post-a5417c4 Engineering Review Regression Suite', () => {
  it('ENG-04: getPartnerPensionAccessAge does not fall back to primary dateOfBirth when partnerDateOfBirth is omitted', () => {
    const profile: UserProfile = sanitizeProfile({
      ...DEFAULT_PROFILE,
      isCouplePlanning: true,
      dateOfBirth: '1970-01-15', // Primary born 1970 -> NMPA 55
      currentAge: 56,
      partnerDateOfBirth: undefined, // Omitted -> must use partnerCurrentAge (45 -> born ~1981 -> NMPA 57)
      partnerCurrentAge: 45,
      partnerTargetRetirementAge: 55,
      partnerPensionAccessAge: undefined,
      partnerProtectedPensionAccessAge: undefined,
      partnerHasProtectedPensionAge55: false,
    });
    expect(getPartnerPensionAccessAge(profile)).toBe(57);
  });

  it('ENG-03: 100% GIA Bed & ISA transfer with £0 Cash Savings conserves wealth by cascading CGT into ISA', () => {
    const profile: UserProfile = sanitizeProfile({
      ...DEFAULT_PROFILE,
      currentAge: 50,
      targetRetirementAge: 60,
      grossAnnualSalary: 60000,
      expectedInvestmentReturn: 0,
      postRetirementReturn: 0,
      expectedInflationRate: 0,
      potTransfers: [
        {
          id: 'bed_isa_all',
          name: 'Full GIA to ISA',
          owner: 'primary',
          sourcePot: 'gia',
          destinationOwner: 'primary',
          destinationPot: 'stocks_and_shares_isa',
          amount: 20000,
          transferAge: 50,
          enabled: true,
        },
      ],
    });
    // Start with £10,000 GIA which doubles to £20,000 by age 51 (£10,000 gain > £3,000 AEA),
    // then transfer 100% (£20,000, fits inside £20,000 ISA cap) to S&S ISA with £0 Cash Savings!
    const growthProfile: UserProfile = sanitizeProfile({
      ...profile,
      expectedInvestmentReturn: 100, // Doubles GIA £10k -> £20k (£10k gain)
      potTransfers: [
        {
          id: 'bed_isa_all_51',
          name: 'Full GIA to ISA at 51',
          owner: 'primary',
          sourcePot: 'gia',
          destinationOwner: 'primary',
          destinationPot: 'stocks_and_shares_isa',
          amount: 20000,
          transferAge: 51,
          enabled: true,
        },
      ],
    });
    const pots: InvestmentPots = {
      ...ZERO_POTS,
      giaBalance: 10000,
      cashSavingsBalance: 0,
      stocksAndSharesIsaBalance: 0,
    };
    const proj = generateProjections(growthProfile, pots);
    const r51 = proj.find((r) => r.age === 51)!;
    expect(r51.giaTransferCgtPaid).toBeGreaterThan(0);
    // Cash Savings & GIA are £0, so CGT MUST have been deducted from the ISA (totalPot < 20000 * 2)
    expect(r51.cashSavingsPot).toBe(0);
    expect(r51.giaPot).toBe(0);
    expect(r51.isaPot).toBeLessThan(40000);
  });

  it('ENG-11 & ENG-13: pre-60 LISA is not raided before penalty-free Cash Savings, and fallback penalty is reported in totalTaxPaid', () => {
    const profile: UserProfile = sanitizeProfile({
      ...DEFAULT_PROFILE,
      currentAge: 55,
      targetRetirementAge: 55,
      lifeExpectancyAge: 62,
      pensionAccessAge: 57,
      targetRetirementIncomeAnnual: 15000,
      expectedInvestmentReturn: 0,
      postRetirementReturn: 0,
      expectedInflationRate: 0,
      includeStatePension: false,
      drawdownStrategy: 'isa_first',
      dynamicSpendingRules: { ...DEFAULT_PROFILE.dynamicSpendingRules!, enabled: false },
    });
    // Has £20k LISA (<60) and £20k Cash Savings (penalty-free). Under isa_first, must NOT raid LISA at 25% penalty!
    const potsWithCash: InvestmentPots = {
      ...ZERO_POTS,
      lisaBalance: 20000,
      cashSavingsBalance: 20000,
    };
    const projCash = generateProjections(profile, potsWithCash);
    const r55Cash = projCash.find((r) => r.age === 55)!;
    expect(r55Cash.lisaPot).toBe(20000); // Untouched!
    expect(r55Cash.cashDrawdown).toBe(15000);

    // Now with ONLY £20k LISA and £0 Cash: fallback MUST raid LISA at 25% penalty and report penalty in totalTaxPaid!
    const potsLisaOnly: InvestmentPots = {
      ...ZERO_POTS,
      lisaBalance: 20000,
    };
    const projLisa = generateProjections(profile, potsLisaOnly);
    const r55Lisa = projLisa.find((r) => r.age === 55)!;
    expect(r55Lisa.lisaPot).toBe(0); // £20k gross -> £15k net + £5k penalty
    expect(r55Lisa.totalTaxPaid).toBeGreaterThanOrEqual(5000);
  });

  it('ENG-12: computeSippAdditionWithRelief caps one-off SIPP RAS 1.25x gross-up at FA 2004 s.190 relevant UK earnings', () => {
    const profile: UserProfile = sanitizeProfile({
      ...DEFAULT_PROFILE,
      currentAge: 50,
      targetRetirementAge: 60,
      grossAnnualSalary: 10000, // Relevant UK earnings = £10,000 gross (£8,000 max net eligible for 25% relief = £2,000 max relief)
      expectedInvestmentReturn: 0,
      postRetirementReturn: 0,
      expectedInflationRate: 0,
      oneOffContributions: [
        {
          id: 'big_sipp',
          name: 'Large Net SIPP',
          owner: 'primary',
          targetPot: 'sipp',
          frequency: 'one_off',
          sippContributionType: 'net',
          grossAmount: 20000, // £20k net -> only £8k gets 25% relief (+£2k), remaining £12k gets £0 relief -> £22k total (not £25k!)
          date: `${new Date().getFullYear()}-06-15`,
          enabled: true,
        },
      ],
    });
    const proj = generateProjections(profile, { ...ZERO_POTS });
    const r50 = proj.find((r) => r.age === 50)!;
    expect(r50.pensionPot).toBe(22000);
  });

  it('ENG-06 & ENG-07 & ENG-18: A3 catches monthly ISA/LISA breaches, A4 catches LSA over-extraction, A9 renamed & A11 golden verified', () => {
    const profile: UserProfile = sanitizeProfile({
      ...DEFAULT_PROFILE,
      currentAge: 45,
      targetRetirementAge: 55,
      lifeExpectancyAge: 65,
    });
    // Monthly £2,500 S&S ISA = £30,000/yr (> £20,000 ISA cap)
    const breachPots: InvestmentPots = {
      ...ZERO_POTS,
      stocksAndSharesIsaMonthlyContribution: 2500,
    };
    const proj = generateProjections(profile, breachPots);
    const assertions = runPlanAuditAssertions(profile, breachPots, proj);
    const a3 = assertions.find((a) => a.id === 'A3')!;
    expect(a3.status).toBe('FAIL');
    expect(a3.detail).toContain('30,000');

    // A4 must FAIL if synthetic rows show cumulative tax-free cash > £268,275 even when primaryLsaRemaining is clamped to 0!
    const fakeOverLsaRows = proj.map((r, i) =>
      i === proj.length - 1
        ? { ...r, primaryPensionDrawdownTaxFree: 300000, pensionDrawdownTaxFree: 300000, primaryLsaRemaining: 0 }
        : r
    );
    const assertionsOverLsa = runPlanAuditAssertions(profile, { ...ZERO_POTS }, fakeOverLsaRows);
    const a4 = assertionsOverLsa.find((a) => a.id === 'A4')!;
    expect(a4.status).toBe('FAIL');

    // A9 honest rename & A11 golden PRNG verification
    const a9 = assertions.find((a) => a.id === 'A9')!;
    expect(a9.check).toBe('Milestone Disjoint Wrapper Parity');
    const a11 = assertions.find((a) => a.id === 'A11')!;
    expect(a11.status).toBe('PASS');
    expect(a11.detail).toContain('norm z[0]=');
  });

  it('ENG-14: sanitizeProfile validates and clamps new a5417c4 fields', () => {
    const dirty = sanitizeProfile({
      ...DEFAULT_PROFILE,
      hasProtectedPensionAge55: 1 as any,
      ihtSettings: {
        ...DEFAULT_PROFILE.ihtSettings!,
        post75BeneficiaryTaxRate: 0.99 as any,
        businessReliefAimAssets: -50000,
        annualGiftingIsNormalExpenditure: 1 as any,
        petGifts: [{ id: 'p1', amount: 10000, yearsAgo: 2, recipient: 'Child', isJointGift: 1 as any }],
      },
      dynamicSpendingRules: {
        ...DEFAULT_PROFILE.dynamicSpendingRules!,
        enabled: true,
        minSafeWithdrawalRateFloorPercent: 99,
      },
    });
    expect(dirty.hasProtectedPensionAge55).toBe(true);
    expect(dirty.ihtSettings?.post75BeneficiaryTaxRate).toBe(0.20);
    expect(dirty.ihtSettings?.businessReliefAimAssets).toBe(0);
    expect(dirty.ihtSettings?.annualGiftingIsNormalExpenditure).toBe(true);
    expect(dirty.ihtSettings?.petGifts?.[0].isJointGift).toBe(true);
    expect(dirty.dynamicSpendingRules?.minSafeWithdrawalRateFloorPercent).toBe(15);
  });

  it('ENG-19: ihtCalculator couple LSDBA fallback sums both spouses when totalLsdbaRemaining is absent', () => {
    const coupleProfile: UserProfile = sanitizeProfile({
      ...DEFAULT_PROFILE,
      isCouplePlanning: true,
      lsaProtectionType: 'standard',
      partnerLsaProtectionType: 'standard',
      ihtSettings: {
        ...DEFAULT_PROFILE.ihtSettings!,
        nonPensionBeneficiary: 'descendants',
      },
    });
    const res = calculateIhtAtAge(coupleProfile, { pensionPot: 1500000 } as any, 70);
    expect(res.lsdbaRemaining).toBe(2146200); // 2 * £1,073,100
    expect(res.pre75LumpSumExcessTax).toBe(0);
  });

  it('ENG-01 & ENG-15 & ENG-16: Excel workbook includes Partner SP Triple Lock cell B44, static snapshot warning, and UFPLS/PIP-aware tax_optimizer formula', async () => {
    const profile: UserProfile = sanitizeProfile({
      ...DEFAULT_PROFILE,
      isCouplePlanning: true,
      currentAge: 57,
      targetRetirementAge: 57,
      lifeExpectancyAge: 62,
      partnerCurrentAge: 57,
      partnerTargetRetirementAge: 57,
      enableTripleLock: true,
      partnerEnableTripleLock: false,
      expectedInflationRate: 2.0,
      drawdownStrategy: 'tax_optimizer',
      partnerDrawdownStrategy: 'tax_optimizer',
      preferUfplsFromUncrystallised: true,
      fixedIncomeStreams: [
        { id: 'pip1', name: 'PIP', owner: 'primary', type: 'tax_free', annualAmount: 6000, startAge: 57, inflationLinked: false, enabled: true },
      ],
    });
    const pots: InvestmentPots = { ...DEFAULT_POTS, sippBalance: 400000 };
    const tax = calculateUKTax(profile, pots);
    const proj = generateProjections(profile, pots, tax);
    const blob = await generateFormulaExcelWorkbook(profile, pots, proj, 'ENG Review Test', { mcRunsOverride: 100 });
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(await blob.arrayBuffer());

    const wsSettings = wb.getWorksheet('Settings')!;
    expect(wsSettings.getCell('B15').value).toBeCloseTo(0.025, 5); // Primary Triple Lock 2.5% floor
    expect(wsSettings.getCell('B44').value).toBeCloseTo(0.02, 5); // Partner CPI 2.0%

    const wsLedger = wb.getWorksheet('Ledger')!;
    const partSpFormula = (wsLedger.getCell('H3').value as any)?.formula || '';
    expect(partSpFormula).toContain("'Settings'!$B$44");
    const priDrawFormula = (wsLedger.getCell('O3').value as any)?.formula || '';
    expect(priDrawFormula).toContain('*(4/3)'.replace('*', ' * ')); // UFPLS 4/3 net factor present
    expect(priDrawFormula).toContain('"Tax-Free"'); // PIP subtracted from targetNetYouExpr

    const wsVal = wb.getWorksheet('Monte Carlo & Validation')!;
    expect(String(wsVal.getCell('A2').value)).toContain('Static export-time stochastic & audit snapshot');
  });
});
