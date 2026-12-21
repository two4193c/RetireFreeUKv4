import { describe, it, expect } from 'vitest';
import {
  SCOT_STARTER_THRESHOLD,
  SCOT_BASIC_THRESHOLD,
} from '../../config/ukTaxRates';
import {
  DEFAULT_CUSTOM_TAX_BANDS,
  DEFAULT_PROFILE,
  DEFAULT_POTS,
  ZERO_POTS,
  PRESET_SCENARIOS,
  sanitizePots,
  sanitizeProfile,
  createBlankScenario,
} from '../defaultData';
import {
  calculateUKTax,
  calculatePartnerUKTax,
  computeIncomeTaxOnAmount,
  calculateDividendTax,
  calculateUKStampDuty,
} from '../ukTaxEngine';
import {
  CB_FIRST_CHILD_ANNUAL,
  CB_ADDITIONAL_CHILD_ANNUAL,
  calculateChildBenefitDetails,
  calculateSalarySacrificeComparison,
  calculateTrapOptimizations,
  getPlanContributionsInfo,
} from '../salarySacrificeOptimizer';
import { getProjectedPotBalance } from '../potTransferUtils';
import { computePlanInsights } from '../planInsightsEngine';
import { getGuaranteedIncomeForAge } from '../dynamicSpendingSimulator';
import {
  calculateRetirementDateFromAge,
  calculateAgeFromRetirementDate,
} from '../dateAgeUtils';
import { calculateTaxEfficientSavingsCrossover } from '../taxEfficientSavingsEngine';
import { UserProfile, InvestmentPots } from '../../types';

describe('Audit 2 — Tax, Rates, Allowances & Auxiliary Engines Regression Suite', () => {
  describe('1. 2026/27 Statutory Rates', () => {
    it('exports 2026/27 Scottish cumulative thresholds and LISA default allowance', () => {
      expect(SCOT_STARTER_THRESHOLD).toBe(3967);
      expect(SCOT_BASIC_THRESHOLD).toBe(16956);
      expect(DEFAULT_CUSTOM_TAX_BANDS.scotStarterThreshold).toBe(3967);
      expect(DEFAULT_CUSTOM_TAX_BANDS.scotBasicThreshold).toBe(16956);
      expect(DEFAULT_CUSTOM_TAX_BANDS.lisaAnnualAllowance).toBe(4000);
    });

    it('uses 2026/27 dividend rates (10.75% / 35.75% / 39.35%) and clamps negative taxableIncome', () => {
      expect(calculateDividendTax(10000, 1500).dividendTax).toBe(Math.round(1000 * 0.1075));
      expect(calculateDividendTax(50000, 1500).dividendTax).toBe(Math.round(1000 * 0.3575));
      expect(calculateDividendTax(150000, 1500).dividendTax).toBe(Math.round(1000 * 0.3935));
      expect(calculateDividendTax(-5000, 1500).dividendTax).toBe(Math.round(1000 * 0.1075));
    });

    it('uses post-April 2025 SDLT bands and 5% surcharge for properties >= £40,000', () => {
      expect(calculateUKStampDuty(125000)).toBe(0);
      expect(calculateUKStampDuty(250000)).toBe(2500);
      expect(calculateUKStampDuty(925000)).toBe(2500 + 675000 * 0.05);
      expect(calculateUKStampDuty(35000, true)).toBe(0); // below £40k exempt from surcharge
      expect(calculateUKStampDuty(100000, true)).toBe(5000); // 5% on £100k
    });

    it('sets Employee Class 1 NI to £0 at or above State Pension Age', () => {
      const profile: UserProfile = sanitizeProfile({
        currentAge: 67,
        targetRetirementAge: 70,
        statePensionAge: 67,
        grossAnnualSalary: 50000,
        pensionContributionMethod: 'salary_sacrifice',
      });
      const pots: InvestmentPots = {
        ...ZERO_POTS,
        workplacePensionMonthlyEmployee: 5,
        workplacePensionMonthlyEmployeeType: 'percent',
      };
      const res = calculateUKTax(profile, pots, false, 67);
      expect(res.totalNationalInsurance).toBe(0);
      expect(res.salarySacrificeNicSavedEmployee).toBe(0);
    });

    it('uses 2026/27 Child Benefit rates and statutory floor HICBC calculation', () => {
      expect(CB_FIRST_CHILD_ANNUAL).toBeCloseTo(27.05 * 52, 2);
      expect(CB_ADDITIONAL_CHILD_ANNUAL).toBeCloseTo(17.90 * 52, 2);

      // £60,199 is < £200 over £60k -> 0% clawback (not 0.995%)
      const cb199 = calculateChildBenefitDetails(60199, 1);
      expect(cb199.clawbackPercent).toBe(0);
      expect(cb199.clawbackTaxCharge).toBe(0);

      // £60,200 is 1 complete £200 step -> 1% clawback, floored to whole £
      const cb200 = calculateChildBenefitDetails(60200, 1);
      expect(cb200.clawbackPercent).toBe(1);
      expect(cb200.clawbackTaxCharge).toBe(Math.floor(CB_FIRST_CHILD_ANNUAL * 0.01));
    });
  });

  describe('2. CRIT-04 PotTransfer & ISA/LISA Apportionment', () => {
    it('ignores pension-source transfers and ISA-to-ISA transfers completely', () => {
      const yr = new Date().getFullYear();
      const profile: UserProfile = sanitizeProfile({
        currentAge: 40,
        targetRetirementAge: 60,
        grossAnnualSalary: 60000,
        potTransfers: [
          {
            id: 'p2p',
            name: 'Consolidate Workplace to SIPP',
            owner: 'primary',
            sourcePot: 'workplace_pension',
            destinationOwner: 'primary',
            destinationPot: 'sipp',
            amount: 80000,
            transferDate: `${yr}-06-01`,
            enabled: true,
          },
          {
            id: 'isa2isa',
            name: 'Cash ISA to S&S ISA',
            owner: 'primary',
            sourcePot: 'cash_isa',
            destinationOwner: 'primary',
            destinationPot: 'stocks_and_shares_isa',
            amount: 30000,
            transferDate: `${yr}-06-01`,
            enabled: true,
          },
        ],
      });
      const res = calculateUKTax(profile, { ...ZERO_POTS });
      expect(res.totalPensionContributionsAnnual).toBe(0);
      expect(res.pensionAnnualAllowanceUsed).toBe(0);
      expect(res.annualAllowanceCharge).toBe(0);
      expect(res.isaAllowanceUsed).toBe(0);
      expect(res.totalIsaContributionsAnnual).toBe(0);
    });

    it('excludes pot transfers from netOutgoings and routes one-off ISA overflow to oneOffIsaOverflowToGiaAnnual', () => {
      const yr = new Date().getFullYear();
      const baseProfile: UserProfile = sanitizeProfile({
        currentAge: 40,
        targetRetirementAge: 60,
        grossAnnualSalary: 60000,
      });
      const pots: InvestmentPots = {
        ...ZERO_POTS,
        stocksAndSharesIsaMonthlyContribution: 500, // £6,000/yr regular ISA
      };
      const baseTax = calculateUKTax(baseProfile, pots);

      const withTransfer: UserProfile = {
        ...baseProfile,
        potTransfers: [
          {
            id: 'bed_and_isa',
            name: 'GIA to ISA',
            owner: 'primary',
            sourcePot: 'gia',
            destinationOwner: 'primary',
            destinationPot: 'stocks_and_shares_isa',
            amount: 50000,
            transferDate: `${yr}-06-01`,
            enabled: true,
          },
        ],
      };
      const res = calculateUKTax(withTransfer, pots);

      // Regular ISA (£6k) takes priority; remaining £14k for transfer; £36k overflows to oneOffIsaOverflowToGiaAnnual
      expect(res.regularSsIsaContributionsAnnual).toBe(6000);
      expect(res.isaAllowanceRemainingForOneOffs).toBe(14000);
      expect(res.totalIsaContributionsAnnual).toBe(20000);
      expect(res.regularGiaContributionsAnnual).toBe(0);
      expect(res.oneOffIsaOverflowToGiaAnnual).toBe(36000);
      expect(res.totalCashGiaContributionsAnnual).toBe(36000);
      // Net take-home pay is UNCHANGED by internal pot transfer
      expect(res.netTakeHomePay).toBe(baseTax.netTakeHomePay);
    });

    it('caps LISA at £4,000 and ignores LISA contributions at age >= 50', () => {
      const yr = new Date().getFullYear();
      const under50: UserProfile = sanitizeProfile({
        currentAge: 40,
        targetRetirementAge: 60,
        grossAnnualSalary: 50000,
      });
      const res40 = calculateUKTax(under50, { ...ZERO_POTS, lisaBalance: 1000, lisaMonthlyContribution: 500 }); // £6k/yr into existing LISA opened before age 40
      expect(res40.lisaAllowanceUsed).toBe(4000);
      expect(res40.lisaGovernmentBonusAnnual).toBe(1000);
      expect(res40.regularGiaContributionsAnnual).toBe(2000);

      const at50: UserProfile = sanitizeProfile({
        currentAge: 50,
        targetRetirementAge: 60,
        grossAnnualSalary: 50000,
        oneOffContributions: [
          {
            id: 'lisa_50',
            name: 'Late LISA',
            owner: 'primary',
            targetPot: 'lisa',
            frequency: 'one_off',
            grossAmount: 4000,
            date: `${yr}-06-01`,
            enabled: true,
          },
        ],
      });
      const res50 = calculateUKTax(at50, { ...ZERO_POTS });
      expect(res50.lisaAllowanceUsed).toBe(0);
      expect(res50.lisaGovernmentBonusAnnual).toBe(0);
      expect(res50.oneOffIsaOverflowToGiaAnnual).toBe(4000);
    });

    it('deducts employee workplace pension from netTakeHomePay for net_pay and relief_at_source (Sankey conservation)', () => {
      const pots: InvestmentPots = {
        ...ZERO_POTS,
        workplacePensionMonthlyEmployee: 10,
        workplacePensionMonthlyEmployeeType: 'percent',
      };
      const netPayProfile = sanitizeProfile({
        grossAnnualSalary: 50000,
        pensionContributionMethod: 'net_pay',
      });
      const resNetPay = calculateUKTax(netPayProfile, pots);
      expect(
        Math.round(resNetPay.totalIncomeTax + resNetPay.totalNationalInsurance + 5000 + resNetPay.netTakeHomePay)
      ).toBe(50000);

      const rasProfile = sanitizeProfile({
        grossAnnualSalary: 50000,
        pensionContributionMethod: 'relief_at_source',
      });
      const resRas = calculateUKTax(rasProfile, pots);
      expect(
        Math.round(resRas.totalIncomeTax + resRas.totalNationalInsurance + 4000 + resRas.netTakeHomePay)
      ).toBe(50000);
    });
  });

  describe('3. High Fixes in ukTaxEngine', () => {
    it('does not double-count RAS in PSA calculation and respects potReturnOverrides.enabled', () => {
      const profile = sanitizeProfile({
        grossAnnualSalary: 70000,
        pensionContributionMethod: 'relief_at_source',
        potReturnOverrides: {
          ...DEFAULT_PROFILE.potReturnOverrides!,
          enabled: false,
          cashSavingsReturn: 10.0, // must be ignored when disabled
        },
      });
      // £8k net -> £10k gross SIPP -> ANI £60k (Higher Rate, PSA should be £500, NOT £1,000)
      const pots: InvestmentPots = {
        ...ZERO_POTS,
        sippMonthlyContribution: 8000 / 12,
        cashSavingsBalance: 40000,
      };
      const res = calculateUKTax(profile, pots);
      expect(res.savingsInterestEarned).toBe(Math.round(40000 * 0.035)); // 3.5%, not 10%
      expect(res.personalSavingsAllowance).toBe(500);
    });

    it('honours sippContributionType === gross across ukTaxEngine, defaultData, potTransferUtils, and salarySacrificeOptimizer', () => {
      const sanitized = sanitizePots({ sippMonthlyContribution: 1000, sippContributionType: 'gross' }, ZERO_POTS);
      expect(sanitized.sippContributionType).toBe('gross');

      const profile = sanitizeProfile({ grossAnnualSalary: 60000, currentAge: 40, targetRetirementAge: 60 });
      const res = calculateUKTax(profile, sanitized);
      expect(res.totalPensionContributionsAnnual).toBe(12000); // NOT 15000

      const planInfo = getPlanContributionsInfo(profile, sanitized, 'primary');
      expect(planInfo.sippAnnual).toBe(12000);

      const now = new Date('2026-01-01');
      const projBal = getProjectedPotBalance(
        { ...profile, expectedInvestmentReturn: 0 },
        sanitized,
        'primary',
        'sipp',
        2027,
        '2027-01-02',
        undefined,
        now
      );
      expect(Math.round(projBal)).toBe(12000);
    });

    it('honours custom PA/taper, Scottish 19% starter marginal rate, and 60% trap upper bound', () => {
      const scotStarter = calculateUKTax(
        sanitizeProfile({ taxRegion: 'scotland', grossAnnualSalary: 14000 }),
        ZERO_POTS
      );
      expect(scotStarter.marginalTaxRate).toBe(19);

      const high250k = calculateUKTax(sanitizeProfile({ grossAnnualSalary: 250000 }), ZERO_POTS);
      expect(high250k.is60PercentTaxTrap).toBe(false);
      expect(high250k.recommendedTaxTrapPensionContribution).toBe(0);

      const at125140 = computeIncomeTaxOnAmount(125140, false);
      expect(at125140.marginalRate).toBe(40); // at exact ceiling, PA is already 0

      const customProfile = sanitizeProfile({
        grossAnnualSalary: 50000,
        customTaxBands: {
          ...DEFAULT_CUSTOM_TAX_BANDS,
          enabled: true,
          personalAllowance: 15000,
          paTaperThreshold: 120000,
        },
      });
      const resCustom = calculateUKTax(customProfile, ZERO_POTS);
      expect(resCustom.personalAllowance).toBe(15000);
    });

    it('handles Marriage Allowance for cross-border couples and retired spouse with DB/State pension', () => {
      // Primary in England (£45,000, eligible receiver up to £50,270), Partner in Scotland (£10,000 giver)
      const crossBorder = sanitizeProfile({
        isCouplePlanning: true,
        enableMarriageAllowance: true,
        taxRegion: 'england_ni_wales',
        partnerTaxRegion: 'scotland',
        grossAnnualSalary: 45000,
        partnerGrossAnnualSalary: 10000,
      });
      const partRes = calculatePartnerUKTax(crossBorder, ZERO_POTS);
      // Partner is giver -> PA reduced by £1,260 because Primary is rUK (limit £50,270, not Scot £43,662!)
      expect(partRes.personalAllowance).toBe(12570 - 1260);

      // Retired partner with £0 salary but £30,000 DB pension -> NOT a giver!
      const retiredSpouse = sanitizeProfile({
        isCouplePlanning: true,
        enableMarriageAllowance: true,
        currentAge: 62,
        targetRetirementAge: 65,
        partnerCurrentAge: 62,
        partnerTargetRetirementAge: 60,
        grossAnnualSalary: 35000,
        partnerGrossAnnualSalary: 0,
        dbPensions: [
          {
            id: 'db1',
            name: 'Partner DB',
            owner: 'partner',
            startAge: 60,
            annualIncome: 30000,
            taxFreeLumpSum: 0,
            inflationLinked: true,
            enabled: true,
          },
        ],
      });
      const priRes = calculateUKTax(retiredSpouse, ZERO_POTS);
      // Primary should NOT get £252 Marriage Allowance credit because Partner has £30k DB income
      expect(priRes.totalIncomeTax).toBeCloseTo(computeIncomeTaxOnAmount(35000, false).tax, 1);
    });
  });

  describe('4. Auxiliary Engine Fixes', () => {
    it('salarySacrificeOptimizer gives 20% RAS relief inside PA and computes actual preset savings', () => {
      // Low earner £12,000 sacrificing £2,000 gross under RAS pays £1,600 net (20% relief at source)
      const lowRes = calculateSalarySacrificeComparison({ salary: 12000, sacrificeAmount: 2000 });
      expect(lowRes.reliefAtSource.netCostToEmployee).toBe(1600);

      // Basic rate earner £35,000 annual_allowance preset should NOT claim 42% tax relief
      const traps = calculateTrapOptimizations(35000, false, 0, false);
      const aaTrap = traps.find((t) => t.id === 'annual_allowance')!;
      expect(aaTrap.marginalRateSavedPercent).toBeLessThan(30);
    });

    it('defaultData computes partial qualifyingYears SP, migrates partnerRetirementAge, and deep-clones', () => {
      const partial = sanitizeProfile({ qualifyingYears: 20 });
      expect(partial.statePensionAmountAnnual).toBeCloseTo((20 / 35) * 12547.6, 2);

      const legacy = sanitizeProfile({ partnerRetirementAge: 58 } as any);
      expect(legacy.partnerTargetRetirementAge).toBe(58);

      // Mutating a preset or blank scenario must not mutate DEFAULT_PROFILE
      const blank = createBlankScenario('b1', 'Blank');
      blank.profile.mortgage!.currentBalance = 999999;
      expect(DEFAULT_PROFILE.mortgage!.currentBalance).toBe(220000);
      expect(PRESET_SCENARIOS[0].profile.mortgage).not.toBe(DEFAULT_PROFILE.mortgage);

      // sanitizePots guards Infinity / NaN
      const badPots = sanitizePots({ sippBalance: Infinity, giaBalance: NaN }, ZERO_POTS);
      expect(badPots.sippBalance).toBe(0);
      expect(badPots.giaBalance).toBe(0);
    });

    it('planInsightsEngine skips disabled lump sums, filters partner/expired streams, and flags bankrupt pot', () => {
      const profile = sanitizeProfile({
        isCouplePlanning: false,
        currentAge: 50,
        targetRetirementAge: 60,
        includeStatePension: true,
        dbPensions: [
          { id: 'p1', name: 'Partner DB', owner: 'partner', startAge: 60, annualIncome: 15000, taxFreeLumpSum: 0, inflationLinked: true, enabled: true },
          { id: 'e1', name: 'Expired DB', owner: 'primary', startAge: 50, durationOption: 'until_age', endAge: 55, annualIncome: 10000, taxFreeLumpSum: 0, inflationLinked: true, enabled: true },
        ],
        mortgage: {
          ...DEFAULT_PROFILE.mortgage!,
          enabled: true,
          currentBalance: 100000,
          remainingTermYears: 20,
          regularMonthlyOverpayment: 0,
          lumpSumOverpayments: [
            { id: 'ls1', name: 'Disabled', age: 51, amount: 100000, enabled: false },
          ],
        },
      });
      const bankruptProj: any[] = [
        { age: 60, isRetired: true, totalPot: 0, incomeShortfall: 20000 },
      ];
      const insights = computePlanInsights(profile, ZERO_POTS, bankruptProj);
      expect(insights.scorecard.swrStatus).toBe('high'); // NOT 'conservative'
      // Guaranteed floor should only include primary SP (not partner DB or expired DB)
      expect(insights.scorecard.guaranteedFloorAmount).toBe(Math.round(12547.6));
      // Disabled £100k lump sum must not clear mortgage at age 51
      const mortMilestone = insights.milestones.find((m) => m.type === 'mortgage_clearance');
      expect(mortMilestone?.badge).toContain('Yrs in Retirement');
    });

    it('dynamicSpendingSimulator applies +5.8%/yr State Pension deferral boost and includes fixedIncomeStreams', () => {
      const profile = sanitizeProfile({
        currentAge: 60,
        statePensionAge: 67,
        statePensionDeferralYears: 2,
        statePensionAmountAnnual: 12000,
        fixedIncomeStreams: [
          { id: 'f1', name: 'Rental', owner: 'primary', type: 'taxable', annualAmount: 5000, startAge: 65, endAge: 75, inflationLinked: true, enabled: true },
        ],
      });
      // At age 69 (67 + 2): SP = 12000 * (1 + 0.058 * 2) = 13392, plus £5000 fixed = 18392
      expect(getGuaranteedIncomeForAge(profile, 69)).toBe(Math.round(12000 * 1.116 + 5000));
    });

    it('dateAgeUtils round-trips Feb 29 leap-year birthdays without off-by-one drop', () => {
      const retDate = calculateRetirementDateFromAge('1988-02-29', 38, 61);
      expect(retDate).toBe('2049-02-28');
      const roundTripped = calculateAgeFromRetirementDate('1988-02-29', 38, retDate);
      expect(roundTripped.targetAge).toBe(61);
      expect(roundTripped.exactMonths).toBe(0);
    });

    it('taxEfficientSavingsEngine evaluates retirement tax at pensionAccessAge and excludes pre-60 LISA from bridge', () => {
      const profile = sanitizeProfile({
        currentAge: 45,
        targetRetirementAge: 52,
        protectedPensionAccessAge: 57,
        expectedInflationRate: 2.5,
        grossAnnualSalary: 70000,
        targetRetirementIncomeAnnual: 30000,
      });
      const projections: any[] = [
        {
          age: 52,
          primaryIsaPot: 100000,
          primaryStocksAndSharesIsaPot: 60000,
          primaryCashIsaPot: 10000,
          primaryLisaPot: 30000, // locked until 60
          primaryCashGiaPot: 0,
          pensionDrawdown: 0,
          statePensionReceived: 0,
        },
        {
          age: 57,
          pensionDrawdown: 40000 * Math.pow(1.025, 12),
          pensionDrawdownTaxable: 30000 * Math.pow(1.025, 12),
          statePensionReceived: 0,
        },
      ];
      const res = calculateTaxEfficientSavingsCrossover(profile, ZERO_POTS, projections);
      // Pre-60 LISA (£30k) excluded; £70k nominal deflated 7 yrs at 2.5%
      expect(res.isaBridgeProjectedAtRetirement).toBe(Math.round(70000 / Math.pow(1.025, 7)));
      // At age 57, real taxable pension draw is £30k -> 20% marginal rate -> 15% effective drawdown tax (not 0%)
      expect(res.ageBreakdowns[0].retirementTaxPercent).toBe(15);
    });
  });
});
