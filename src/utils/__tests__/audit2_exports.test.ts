import { describe, it, expect } from 'vitest';
import ExcelJS from 'exceljs';
import { generateFormulaExcelWorkbook } from '../excelFormulaExporter';
import { calculateIhtAtAge } from '../ihtCalculator';
import { generatePlanNarrative } from '../pdfNarrativeGenerator';
import { DEFAULT_PROFILE, DEFAULT_POTS, DEFAULT_PARTNER_POTS, DEFAULT_IHT_SETTINGS } from '../defaultData';
import { UserProfile, InvestmentPots, YearProjection } from '../../types';

async function loadWorkbook(blob: Blob): Promise<ExcelJS.Workbook> {
  const wb = new ExcelJS.Workbook();
  const ab = await blob.arrayBuffer();
  await wb.xlsx.load(ab);
  return wb;
}

describe('CRIT-14: Excel Formula Exporter fixes', () => {
  it('depletes partner uncrystallised pension, splits couple target 50/50, fixes custom basic band ceiling, avoids SUMPRODUCT*IF, caches calendar year, honours includeStatePension=false, and excludes one-offs from regular contributions', async () => {
    const currentYear = new Date().getFullYear();
    const profile: UserProfile = {
      ...DEFAULT_PROFILE,
      currentAge: 55,
      targetRetirementAge: 60,
      isCouplePlanning: true,
      partnerCurrentAge: 54,
      partnerTargetRetirementAge: 60,
      includeStatePension: false,
      partnerIncludeStatePension: false,
      drawdownStrategy: 'isa_first',
      customTaxBands: {
        enabled: true,
        personalAllowance: 15000,
        paTaperThreshold: 100000,
        basicRatePercent: 20,
        basicRateThreshold: 40000,
        higherRatePercent: 40,
        higherRateThreshold: 130000,
        additionalRatePercent: 45,
      },
      oneOffContributions: [
        {
          id: 'one-off-current-yr',
          name: 'Bonus Lump Sum',
          owner: 'primary',
          targetPot: 'stocks_and_shares_isa',
          frequency: 'one_off',
          grossAmount: 10000,
          date: `${currentYear}-06-01`,
          enabled: true,
        },
      ],
      dbPensions: [
        {
          id: 'db-1',
          name: 'Test DB',
          owner: 'primary',
          startAge: 65,
          annualIncome: 8000,
          taxFreeLumpSum: 0,
          inflationLinked: true,
          enabled: true,
        },
      ],
      incomeProductOption: 'hybrid',
      annuityAllocationPercent: 30,
      annuityRatePercent: 5,
      partnerPots: {
        ...DEFAULT_PARTNER_POTS,
        workplacePensionBalance: 200000,
        stocksAndSharesIsaBalance: 50000,
      },
    };

    const pots: InvestmentPots = {
      ...DEFAULT_POTS,
      workplacePensionBalance: 250000,
      stocksAndSharesIsaBalance: 60000,
      stocksAndSharesIsaMonthlyContribution: 500, // £6,000/yr regular
    };

    const blob = await generateFormulaExcelWorkbook(profile, pots, [], 'Audit2 Test', { mcRunsOverride: 100 });
    const wb = await loadWorkbook(blob);

    // 1. Settings!$B$6 = paVal + basicRateThreshold = 15000 + 40000 = 55000
    const wsSettings = wb.getWorksheet('Settings')!;
    expect(wsSettings.getCell('B5').value).toBe(15000);
    expect(wsSettings.getCell('B6').value).toBe(55000);

    // 2. includeStatePension === false & partnerIncludeStatePension === false -> 0 in Inputs & Setup B8 / C8
    const wsInputs = wb.getWorksheet('Inputs & Setup')!;
    expect(wsInputs.getCell('B8').value).toBe(0);
    expect(wsInputs.getCell('C8').value).toBe(0);

    // 3. Regular Contributions excludes current-year £10,000 one-off lump sum (should be £6,000, not £16,000)
    const wsReg = wb.getWorksheet('Regular Contributions')!;
    const isaAnnualCell = wsReg.getCell('C6').value as { formula: string; result: number };
    expect(isaAnnualCell.result).toBe(6000);

    // 4. Ledger sheet checks
    const wsLedger = wb.getWorksheet('Ledger')!;
    // Row 3 is idx=0
    const yearCell = wsLedger.getCell('A3').value as { formula: string; result: number };
    expect(yearCell.result).toBe(currentYear);

    // Row 8 is age 60 (retirement)
    const taxableYou = (wsLedger.getCell('O8').value as { formula: string }).formula;
    const taxablePartner = (wsLedger.getCell('P8').value as { formula: string }).formula;
    expect(taxableYou).toContain('(F8/2)');
    expect(taxablePartner).toContain('(F8/2)');

    // Partner uncrystallised pension (Col AD) must subtract dynamicCrystPartnerFormula
    const partnerUncryst = (wsLedger.getCell('AD8').value as { formula: string }).formula;
    expect(partnerUncryst).toContain('MAX(0, P8 -');

    // 5. No non-CSE SUMPRODUCT(... * IF(...)) formulas anywhere in Ledger or Annuity sheets
    const dbYou = (wsLedger.getCell('I8').value as { formula: string }).formula;
    const dbPartner = (wsLedger.getCell('J8').value as { formula: string }).formula;
    expect(dbYou).not.toMatch(/SUMPRODUCT\(.*IF\(/);
    expect(dbPartner).not.toMatch(/SUMPRODUCT\(.*IF\(/);

    const wsAnnuity = wb.getWorksheet('Annuity')!;
    wsAnnuity.eachRow((row) => {
      row.eachCell((cell) => {
        const val = cell.value as any;
        if (val && typeof val === 'object' && typeof val.formula === 'string') {
          expect(val.formula).not.toMatch(/SUMPRODUCT\(.*IF\(/);
        }
      });
    });
  });
});

describe('H14: calculateIhtAtAge shared pure IHT calculator', () => {
  const baseProj: YearProjection = {
    age: 80,
    year: 2050,
    isRetired: true,
    pensionPot: 400000,
    isaPot: 300000,
    cashGiaPot: 100000,
    giltLadderPot: 150000,
    totalPot: 950000,
    remainingMortgageBalance: 100000,
  } as YearProjection;

  it('applies 100% spousal exemption in couple mode when nonPensionBeneficiary is spouse', () => {
    const profile: UserProfile = {
      ...DEFAULT_PROFILE,
      currentAge: 60,
      isCouplePlanning: true,
      ihtSettings: {
        ...DEFAULT_IHT_SETTINGS,
        primaryResidenceValue: 600000,
        annualPropertyGrowthPercent: 0,
        includePensionsInEstate: true,
        nonPensionBeneficiary: 'spouse',
      },
    };
    const res = calculateIhtAtAge(profile, baseProj, 80);
    expect(res.isSpouseTransfer).toBe(true);
    expect(res.netIhtLiability).toBe(0);
    expect(res.totalGiltPot).toBe(150000);
    expect(res.grossNonPensionWealth).toBe(550000); // 300k + 100k + 150k gilt
  });

  it('deducts remaining mortgage and caps RNRB at net home equity', () => {
    const profile: UserProfile = {
      ...DEFAULT_PROFILE,
      currentAge: 60,
      isCouplePlanning: false,
      ihtSettings: {
        ...DEFAULT_IHT_SETTINGS,
        primaryResidenceValue: 200000,
        annualPropertyGrowthPercent: 0,
        passMainResidenceToDescendants: true,
        includePensionsInEstate: false,
        nonPensionBeneficiary: 'descendants',
      },
    };
    const res = calculateIhtAtAge(profile, baseProj, 80);
    // Gross home 200k - 100k mortgage = 100k net equity -> RNRB capped at 100k (not 175k)
    expect(res.propertyValue).toBe(100000);
    expect(res.baseRnrb).toBe(100000);
    expect(res.totalAllowances).toBe(425000); // 325k NRB + 100k RNRB
  });

  it('uses downsized home value after downsizeAge instead of double-counting original home', () => {
    const profile: UserProfile = {
      ...DEFAULT_PROFILE,
      currentAge: 60,
      expectedInflationRate: 0,
      isCouplePlanning: false,
      propertyDownsizePlan: {
        enabled: true,
        currentPropertyValue: 800000,
        expectedAnnualGrowthRate: 0,
        downsizeAge: 70,
        targetNewPropertyCostToday: 300000,
        sellingCostsPercent: 1.5,
        stampDutySecondHomeSurcharge: false,
        destinationPot: 'gia',
      },
      ihtSettings: {
        ...DEFAULT_IHT_SETTINGS,
        primaryResidenceValue: 800000,
        annualPropertyGrowthPercent: 0,
        includePensionsInEstate: false,
        nonPensionBeneficiary: 'descendants',
      },
    };
    const projNoMortgage = { ...baseProj, remainingMortgageBalance: 0 };
    const res = calculateIhtAtAge(profile, projNoMortgage, 80);
    expect(res.grossPropertyValue).toBe(300000);
    expect(res.propertyValue).toBe(300000);
  });

  it('applies BPR, 10% charity 36% rate, life insurance in trust, and 7-year PET taper relief', () => {
    const profile: UserProfile = {
      ...DEFAULT_PROFILE,
      currentAge: 76,
      targetRetirementAge: 60,
      isCouplePlanning: false,
      ihtSettings: {
        ...DEFAULT_IHT_SETTINGS,
        primaryResidenceValue: 500000,
        annualPropertyGrowthPercent: 0,
        otherTaxableAssets: 0,
        includePensionsInEstate: true,
        passMainResidenceToDescendants: true,
        annualGiftingStrategy: 0,
        nonPensionBeneficiary: 'descendants',
        businessReliefAssets: 100000,
        businessReliefExemptionPercent: 50,
        charityGiftingPercent: 10,
        lifeInsuranceInTrust: 25000,
        petGifts: [{ id: 'g1', amount: 400000, yearsAgo: 0, recipient: 'Child' }],
      },
    };
    const projNoMortgage = { ...baseProj, remainingMortgageBalance: 0 };
    const res = calculateIhtAtAge(profile, projNoMortgage, 80);
    // yearsFromNow = 4 -> PET totalYearsSinceGift = 4 -> 24% taper rate on (400k - 325k NRB) = 75k * 0.24 = 18,000
    expect(res.failedPetTaxLiability).toBe(18000);
    expect(res.baseNrb).toBe(0);
    expect(res.bprExemptionDeduction).toBe(50000);
    expect(res.isCharityRateUnlocked).toBe(true);
    expect(res.applicableIhtRate).toBe(0.36);
    expect(res.netIhtLiability).toBe(Math.max(0, res.grossIhtLiability - 25000));
  });
});

describe('H15: generatePlanNarrative includes IHT details when ihtState is provided', () => {
  it('populates estateTaxSummary with NRB/RNRB details from ihtState', () => {
    const profile: UserProfile = {
      ...DEFAULT_PROFILE,
      isCouplePlanning: true,
      ihtSettings: {
        ...DEFAULT_IHT_SETTINGS,
        primaryResidenceValue: 500000,
        passMainResidenceToDescendants: true,
      },
    };
    const narrative = generatePlanNarrative({
      profile,
      projections: [],
      ihtState: profile.ihtSettings,
    });
    expect(narrative.estateTaxSummary).toContain('£650,000');
    expect(narrative.estateTaxSummary).toContain('£350,000');
  });
});
