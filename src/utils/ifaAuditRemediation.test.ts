import { describe, it, expect } from 'vitest';
import {
  calculateUKTax,
  calculatePartnerUKTax,
  getPensionAccessAge,
  getPartnerPensionAccessAge,
  getLsdbaLimit,
  getPartnerLsdbaLimit,
} from './ukTaxEngine';
import { calculateGiltLadder, getCouponTaxRate, GiltLadderRungWithGross } from './giltLadderEngine';
import { calculateIhtAtAge } from './ihtCalculator';
import { computeCashFlowSankeyData } from './sankeyEngine';
import { DEFAULT_PROFILE, DEFAULT_POTS, DEFAULT_IHT_SETTINGS, ZERO_POTS } from './defaultData';
import { UserProfile, InvestmentPots, YearProjection, GiltLadderConfig } from '../types';
import { LSDBA_STANDARD_LIMIT } from '../config/ukTaxRates';

describe('IFA Audit Remediation — Workstream 1', () => {
  describe('P1-4: NMPA 6 Apr 1971 – 5 Apr 1973 Transitional Lock-Out Cohort (FA 2022 s.10 / PTM062205)', () => {
    it('locks out transitional cohort member whose targetRetirementAge falls on/after 6 Apr 2028 while < 57', () => {
      const profile: UserProfile = {
        ...DEFAULT_PROFILE,
        dateOfBirth: '1972-06-01', // Turns 55 on 2027-06-01, turns 56 on 2028-06-01 (>= 2028-04-06!), turns 57 on 2029-06-01
        currentAge: 54,
        targetRetirementAge: 56,
        targetRetirementInputMode: 'age',
        hasProtectedPensionAge55: false,
      };
      expect(getPensionAccessAge(profile)).toBe(57);
      const tax = calculateUKTax(profile, ZERO_POTS);
      expect(tax.pensionAccessAge).toBe(57);
      expect(tax.isNmpaRestricted).toBe(true);
      expect(tax.nmpaTransitionalWarning).toMatch(/6 April 2028/i);
      expect(tax.nmpaTransitionalWarning).toMatch(/locked out until age 57/i);
    });

    it('locks out transitional cohort member whose explicit targetRetirementDate falls on/after 6 Apr 2028 while < 57', () => {
      const profile: UserProfile = {
        ...DEFAULT_PROFILE,
        dateOfBirth: '1972-01-01', // Turns 57 on 2029-01-01
        currentAge: 54,
        targetRetirementAge: 56,
        targetRetirementDate: '2028-06-01', // Age 56.4 on/after 6 Apr 2028
        targetRetirementInputMode: 'date',
      };
      expect(getPensionAccessAge(profile)).toBe(57);
      const tax = calculateUKTax(profile, ZERO_POTS);
      expect(tax.nmpaTransitionalWarning).toBeDefined();
    });

    it('allows age 55 when hasProtectedPensionAge55 is true and suppresses transitional lock-out warning', () => {
      const profile: UserProfile = {
        ...DEFAULT_PROFILE,
        dateOfBirth: '1972-06-01',
        currentAge: 54,
        targetRetirementAge: 56,
        hasProtectedPensionAge55: true,
      };
      expect(getPensionAccessAge(profile)).toBe(55);
      const tax = calculateUKTax(profile, ZERO_POTS);
      expect(tax.pensionAccessAge).toBe(55);
      expect(tax.isNmpaRestricted).toBe(false);
      expect(tax.nmpaTransitionalWarning).toBeUndefined();
    });

    it('permits pre-6 Apr 2028 access at 55 for transitional cohort while still surfacing transitional window warning', () => {
      const profile: UserProfile = {
        ...DEFAULT_PROFILE,
        dateOfBirth: '1972-01-01', // Turns 55 on 2027-01-01 (< 2028-04-06)
        currentAge: 54,
        targetRetirementAge: 55,
        targetRetirementInputMode: 'age',
      };
      expect(getPensionAccessAge(profile)).toBe(55);
      const tax = calculateUKTax(profile, ZERO_POTS);
      expect(tax.pensionAccessAge).toBe(55);
      expect(tax.nmpaTransitionalWarning).toMatch(/6 April 2028/i);
    });

    it('applies identical transitional lock-out and protected age 55 rules to partner', () => {
      const coupleLocked: UserProfile = {
        ...DEFAULT_PROFILE,
        isCouplePlanning: true,
        partnerDateOfBirth: '1972-09-01',
        partnerCurrentAge: 54,
        partnerTargetRetirementAge: 56,
        partnerTargetRetirementInputMode: 'age',
        partnerHasProtectedPensionAge55: false,
      };
      expect(getPartnerPensionAccessAge(coupleLocked)).toBe(57);
      const partnerTax = calculatePartnerUKTax(coupleLocked, ZERO_POTS);
      expect(partnerTax.pensionAccessAge).toBe(57);
      expect(partnerTax.nmpaTransitionalWarning).toMatch(/6 April 2028/i);

      const coupleProtected: UserProfile = {
        ...coupleLocked,
        partnerHasProtectedPensionAge55: true,
      };
      expect(getPartnerPensionAccessAge(coupleProtected)).toBe(55);
      expect(calculatePartnerUKTax(coupleProtected, ZERO_POTS).nmpaTransitionalWarning).toBeUndefined();
    });

    it('does not flag transitional warning for pre-cohort (<= 1971-04-05) or post-cohort (>= 1973-04-06)', () => {
      const preCohort: UserProfile = { ...DEFAULT_PROFILE, dateOfBirth: '1971-04-05', currentAge: 55, targetRetirementAge: 56 };
      expect(getPensionAccessAge(preCohort)).toBe(55);
      expect(calculateUKTax(preCohort, ZERO_POTS).nmpaTransitionalWarning).toBeUndefined();

      const postCohort: UserProfile = { ...DEFAULT_PROFILE, dateOfBirth: '1973-04-06', currentAge: 53, targetRetirementAge: 56 };
      expect(getPensionAccessAge(postCohort)).toBe(57);
      expect(calculateUKTax(postCohort, ZERO_POTS).nmpaTransitionalWarning).toBeUndefined();
    });
  });

  describe('P1-5: LSDBA (£1,073,100) in ukTaxEngine & ihtCalculator (FA 2004 s.637R / PTM174300)', () => {
    it('returns statutory and protected LSDBA limits for primary and partner', () => {
      expect(getLsdbaLimit({ ...DEFAULT_PROFILE, lsaProtectionType: 'standard' })).toBe(LSDBA_STANDARD_LIMIT);
      expect(getLsdbaLimit({ ...DEFAULT_PROFILE, lsaProtectionType: 'fixed_2014' })).toBe(1_500_000);
      expect(getLsdbaLimit({ ...DEFAULT_PROFILE, lsaProtectionType: 'fixed_2016' })).toBe(1_250_000);
      expect(getLsdbaLimit({ ...DEFAULT_PROFILE, lsaProtectionType: 'individual_2014', customLsaAllowance: 350_000 })).toBe(1_400_000);
      expect(getLsdbaLimit({ ...DEFAULT_PROFILE, lsaProtectionType: 'individual_2016', customLsaAllowance: 290_000 })).toBe(1_160_000);
      expect(getLsdbaLimit({ ...DEFAULT_PROFILE, lsaProtectionType: 'custom', customLsaAllowance: 300_000 })).toBe(1_200_000);

      expect(getPartnerLsdbaLimit({ ...DEFAULT_PROFILE, partnerLsaProtectionType: 'standard' })).toBe(LSDBA_STANDARD_LIMIT);
      expect(getPartnerLsdbaLimit({ ...DEFAULT_PROFILE, partnerLsaProtectionType: 'fixed_2014' })).toBe(1_500_000);
      expect(getPartnerLsdbaLimit({ ...DEFAULT_PROFILE, partnerLsaProtectionType: 'fixed_2016' })).toBe(1_250_000);
      expect(getPartnerLsdbaLimit({ ...DEFAULT_PROFILE, partnerLsaProtectionType: 'individual_2016', partnerCustomLsaAllowance: 295_000 })).toBe(1_180_000);
    });

    it('populates lsdbaLimit on TaxCalculationResult', () => {
      const tax = calculateUKTax({ ...DEFAULT_PROFILE, lsaProtectionType: 'fixed_2016' }, ZERO_POTS);
      expect(tax.lsdbaLimit).toBe(1_250_000);
    });

    it('tracks lsdbaRemaining and computes pre75LumpSumExcessTax on pre-75 death lump sum above LSDBA', () => {
      const profile: UserProfile = {
        ...DEFAULT_PROFILE,
        currentAge: 65,
        targetRetirementAge: 65,
        isCouplePlanning: false,
        lsaProtectionType: 'standard',
        ihtSettings: {
          ...DEFAULT_IHT_SETTINGS,
          nonPensionBeneficiary: 'descendants',
          post75BeneficiaryTaxRate: 0.40,
        },
      };
      const rowPre75: Partial<YearProjection> = {
        age: 70,
        year: 2031,
        pensionPot: 1_500_000,
        isaPot: 0,
        cashGiaPot: 0,
        giltLadderPot: 0,
        remainingMortgageBalance: 0,
        totalLsdbaRemaining: 900_000, // £173,100 already used via prior PCLS
      };
      const resPre75 = calculateIhtAtAge(profile, rowPre75 as YearProjection, 70);
      expect(resPre75.lsdbaRemaining).toBe(900_000);
      // Excess = £1,500,000 - £900,000 = £600,000; at 40% beneficiary rate = £240,000 (if taken as lump sum rather than Beneficiary FAD)
      expect(resPre75.pre75LumpSumExcessTax).toBe(240_000);

      // Falls back to LSDBA_STANDARD_LIMIT when projectionRow.totalLsdbaRemaining is omitted
      const rowNoLsdba: Partial<YearProjection> = { ...rowPre75, totalLsdbaRemaining: undefined };
      const resFallback = calculateIhtAtAge(profile, rowNoLsdba as YearProjection, 70);
      expect(resFallback.lsdbaRemaining).toBe(LSDBA_STANDARD_LIMIT);
      expect(resFallback.pre75LumpSumExcessTax).toBe(Math.round((1_500_000 - LSDBA_STANDARD_LIMIT) * 0.40));

      // At age >= 75, pre75LumpSumExcessTax is 0 (post-75 beneficiary income tax applies instead)
      const resPost75 = calculateIhtAtAge(profile, { ...rowPre75, age: 78 } as YearProjection, 78);
      expect(resPost75.pre75LumpSumExcessTax).toBe(0);
      expect(resPost75.post75BeneficiaryIncomeTax).toBeGreaterThan(0);
    });
  });

  describe('P1-6: Gilt Ladder Coupon Tax, Starting Rate for Savings & Inflation-Scaled Thresholds', () => {
    it('populates grossCouponIncome, annualCouponCashflow, futureGrossCouponsReceived, and annualGrossCouponCashflow on every rung', () => {
      const profile: UserProfile = {
        ...DEFAULT_PROFILE,
        currentAge: 58,
        targetRetirementAge: 60,
        grossAnnualSalary: 80_000,
        targetRetirementIncomeAnnual: 30_000,
      };
      const config: GiltLadderConfig = {
        enabled: true,
        purchaseAge: 60,
        durationYears: 5,
        targetAnnualIncome: 30_000,
        fundingSource: 'gia',
        giltType: 'benchmark', // Higher coupons so gross > net is clearly observable
        taxBracketOverride: 'higher',
      };
      const summary = calculateGiltLadder(config, profile, { ...DEFAULT_POTS, giaBalance: 250_000 });
      expect(summary.rungs.length).toBe(5);

      summary.rungs.forEach((rawRung, idx) => {
        const rung = rawRung as GiltLadderRungWithGross;
        expect(rung.grossCouponIncome).toBeGreaterThan(0);
        expect(rung.annualCouponCashflow).toBeDefined();
        expect(rung.annualGrossCouponCashflow).toBe(rung.grossCouponIncome + rung.futureGrossCouponsReceived);
        expect(rung.annualGrossCouponCashflow).toBeGreaterThanOrEqual(rung.annualCouponCashflow!);
        if (idx < 4) {
          expect(rung.futureGrossCouponsReceived).toBeGreaterThan(0);
        } else {
          expect(rung.futureGrossCouponsReceived).toBe(0);
        }
      });
    });

    it('respects the £5,000 Starting Rate for Savings (ITA 2007 s.12B) when non-savings income < PA + £5,000', () => {
      // Non-savings income £15,000 -> £2,430 above PA (£12,570) -> Starting Rate = £2,570 + PSA £1,000 = £3,570 0% headroom
      expect(
        getCouponTaxRate('gia', 'auto', 15_000, { estimatedAnnualCouponIncome: 3_000 })
      ).toBe(0);

      // £5,000 coupon income -> £3,570 at 0%, £1,430 taxable at 20% -> effective rate = 0.20 * (1430 / 5000)
      expect(
        getCouponTaxRate('gia', 'auto', 15_000, { estimatedAnnualCouponIncome: 5_000 })
      ).toBeCloseTo(0.20 * (1430 / 5000), 6);

      // Without explicit coupon size, first pound of savings falls in 0% Starting Rate band
      expect(getCouponTaxRate('gia', 'auto', 15_000)).toBe(0);
    });

    it('inflation-scales UK tax thresholds when taxBandInflationMultiplier > 1', () => {
      // At 1.0x thresholds, £60,000 is Higher Rate (40%)
      expect(getCouponTaxRate('gia', 'auto', 60_000, { taxBandInflationMultiplier: 1.0 })).toBe(0.40);
      // At 1.3x thresholds (basic ceiling = £50,270 * 1.3 = £65,351), £60,000 is Basic Rate (20%)
      expect(getCouponTaxRate('gia', 'auto', 60_000, { taxBandInflationMultiplier: 1.3 })).toBe(0.20);
    });
  });

  describe('P1-9: Post-6 April 2026 Business Property Relief (BPR) Statutory Cap', () => {
    const baseEstateProfile: UserProfile = {
      ...DEFAULT_PROFILE,
      currentAge: 75,
      targetRetirementAge: 65,
      isCouplePlanning: false,
      ihtSettings: {
        ...DEFAULT_IHT_SETTINGS,
        primaryResidenceValue: 0,
        otherTaxableAssets: 0,
        includePensionsInEstate: false,
        passMainResidenceToDescendants: false,
        nonPensionBeneficiary: 'descendants',
        businessReliefExemptionPercent: 100,
      },
    };

    it('caps individual unlisted BPR at 100% up to £2.5m and 50% on excess above £2.5m', () => {
      const profile: UserProfile = {
        ...baseEstateProfile,
        ihtSettings: {
          ...baseEstateProfile.ihtSettings!,
          businessReliefAssets: 4_000_000,
        },
      };
      const row = { age: 75, isaPot: 0, cashGiaPot: 4_000_000, pensionPot: 0, giltLadderPot: 0, remainingMortgageBalance: 0 } as YearProjection;
      const res = calculateIhtAtAge(profile, row, 75);
      // 100% of £2.5m (£2.5m) + 50% of £1.5m (£750k) = £3,250,000 BPR deduction
      expect(res.bprExemptionDeduction).toBe(3_250_000);
      expect(res.taxableNonPensionWealth).toBe(750_000);
    });

    it('applies transferable £5.0m combined BPR allowance for couples and 50% on excess', () => {
      const coupleProfile: UserProfile = {
        ...baseEstateProfile,
        isCouplePlanning: true,
        ihtSettings: {
          ...baseEstateProfile.ihtSettings!,
          businessReliefAssets: 6_000_000,
        },
      };
      const row = { age: 75, isaPot: 0, cashGiaPot: 6_000_000, pensionPot: 0, giltLadderPot: 0, remainingMortgageBalance: 0 } as YearProjection;
      const res = calculateIhtAtAge(coupleProfile, row, 75);
      // 100% of £5.0m (£5.0m) + 50% of £1.0m (£500k) = £5,500,000
      expect(res.bprExemptionDeduction).toBe(5_500_000);
      expect(res.taxableNonPensionWealth).toBe(500_000);
    });

    it('grants flat 50% relief to AIM-listed shares outside the £2.5m unlisted BPR cap', () => {
      const profile: UserProfile = {
        ...baseEstateProfile,
        ihtSettings: {
          ...baseEstateProfile.ihtSettings!,
          businessReliefAssets: 2_500_000,
          businessReliefAimAssets: 1_000_000,
        },
      };
      const row = { age: 75, isaPot: 0, cashGiaPot: 3_500_000, pensionPot: 0, giltLadderPot: 0, remainingMortgageBalance: 0 } as YearProjection;
      const res = calculateIhtAtAge(profile, row, 75);
      // £2.5m * 100% + £1.0m AIM * 50% = £3,000,000
      expect(res.bprExemptionDeduction).toBe(3_000_000);
      expect(res.taxableNonPensionWealth).toBe(500_000);
    });
  });

  describe('P2-1: HMRC PCLS Recycling Rule across Upfront, Phased Tranches, UFPLS & 5-Tax-Year Window', () => {
    it('flags PCLS recycling for phased_tranches when 5-tax-year cumulative one-off contributions exceed 30% of tranche PCLS', () => {
      const profile: UserProfile = {
        ...DEFAULT_PROFILE,
        currentAge: 58,
        dateOfBirth: '1968-06-15',
        targetRetirementAge: 65,
        takeLumpSumAtStart: false,
        crystallisationMode: 'phased_tranches',
        crystallisationTranches: [
          {
            id: 'tr-1',
            name: 'Age 60 Tranche',
            owner: 'primary',
            age: 60,
            amount: 100_000, // £25,000 PCLS (> £7,500); 30% threshold = £7,500
            pclsPercent: 25,
            enabled: true,
            frequency: 'one_off',
          },
        ],
        oneOffContributions: [
          {
            id: 'c1',
            name: 'Prior Year Topup',
            owner: 'primary',
            targetPot: 'sipp',
            frequency: 'one_off',
            sippContributionType: 'gross',
            grossAmount: 5_000,
            startAge: 59,
            enabled: true,
          },
          {
            id: 'c2',
            name: 'Post Year Topup',
            owner: 'primary',
            targetPot: 'sipp',
            frequency: 'one_off',
            sippContributionType: 'gross',
            grossAmount: 5_000,
            startAge: 61,
            enabled: true,
          },
        ],
      };
      const res = calculateUKTax(profile, { ...ZERO_POTS, sippBalance: 400_000 }, false, 60);
      expect(res.isPclsRecyclingRisk).toBe(true);
      expect(res.pclsRecyclingDetails?.pclsAmount).toBe(25_000);
      expect(res.pclsRecyclingDetails?.annualContributions).toBe(10_000); // 5-yr cumulative £5k + £5k
      expect(res.pclsRecyclingDetails?.threshold).toBe(7_500);
    });

    it('flags PCLS recycling for UFPLS when annual tax-free UFPLS > £7,500 and 5-year contributions exceed 30%', () => {
      const profile: UserProfile = {
        ...DEFAULT_PROFILE,
        currentAge: 58,
        dateOfBirth: '1968-06-15',
        targetRetirementAge: 60,
        targetRetirementIncomeAnnual: 50_000, // 25% UFPLS tax-free = £12,500 (> £7,500); 30% = £3,750
        takeLumpSumAtStart: false,
        crystallisationMode: 'ufpls',
        oneOffContributions: [
          {
            id: 'u1',
            name: 'Pre-UFPLS SIPP Boost',
            owner: 'primary',
            targetPot: 'sipp',
            frequency: 'one_off',
            sippContributionType: 'gross',
            grossAmount: 5_000,
            startAge: 59,
            enabled: true,
          },
        ],
      };
      const res = calculateUKTax(profile, { ...ZERO_POTS, sippBalance: 300_000 }, false, 59);
      expect(res.isPclsRecyclingRisk).toBe(true);
      expect(res.pclsRecyclingDetails?.pclsAmount).toBe(12_500);
      expect(res.pclsRecyclingDetails?.annualContributions).toBe(5_000);
    });

    it('detects step-ups in regular monthly pension contributions inside the 5-tax-year window while exempting unchanged routine contributions', () => {
      const baseRegularProfile: UserProfile = {
        ...DEFAULT_PROFILE,
        currentAge: 55,
        dateOfBirth: '1970-06-15',
        targetRetirementAge: 62,
        takeLumpSumAtStart: true,
        crystallisationMode: 'upfront',
        lumpSumTiming: 'custom',
        lumpSumCustomAge: 58, // £25,000 PCLS from £100k pot; 30% threshold = £7,500
        oneOffContributions: [
          {
            id: 'routine-1',
            name: 'Routine SIPP',
            owner: 'primary',
            targetPot: 'sipp',
            frequency: 'regular_monthly',
            sippContributionType: 'gross',
            grossAmount: 300, // £3,600/yr continuously from age 40 to 62
            startAge: 40,
            endAge: 62,
            enabled: true,
          },
        ],
      };
      const pots: InvestmentPots = { ...ZERO_POTS, sippBalance: 100_000 };

      // Routine unchanged contribution -> NO recycling risk
      const resRoutine = calculateUKTax(baseRegularProfile, pots, false, 58);
      expect(resRoutine.isPclsRecyclingRisk).toBe(false);

      // Add a £400/mo (£4,800/yr) step-up starting at age 58 for 3 years (58, 59, 60 = £14,400 > £7,500)
      const steppedUpProfile: UserProfile = {
        ...baseRegularProfile,
        oneOffContributions: [
          ...baseRegularProfile.oneOffContributions!,
          {
            id: 'stepup-1',
            name: 'Step-Up SIPP',
            owner: 'primary',
            targetPot: 'sipp',
            frequency: 'regular_monthly',
            sippContributionType: 'gross',
            grossAmount: 400,
            startAge: 58,
            endAge: 60,
            enabled: true,
          },
        ],
      };
      const resSteppedUp = calculateUKTax(steppedUpProfile, pots, false, 58);
      expect(resSteppedUp.isPclsRecyclingRisk).toBe(true);
      expect(resSteppedUp.pclsRecyclingDetails?.annualContributions).toBe(14_400);
    });
  });

  describe('P2-5: Relevant UK Earnings Cap Enforced on Pension Tax Relief (FA 2004 s.190)', () => {
    it('caps personal SIPP tax relief at £3,600 gross for non-earner even with £60k DB pension income', () => {
      const profile: UserProfile = {
        ...DEFAULT_PROFILE,
        currentAge: 55,
        targetRetirementAge: 65,
        grossAnnualSalary: 0, // No relevant UK earnings!
        pensionContributionMethod: 'relief_at_source',
        dbPensions: [
          {
            id: 'db-1',
            name: 'DB Pension (not relevant UK earnings)',
            owner: 'primary',
            startAge: 55,
            annualIncome: 60_000,
            taxFreeLumpSum: 0,
            inflationLinked: false,
            enabled: true,
          },
        ],
      };
      const pots: InvestmentPots = {
        ...ZERO_POTS,
        sippMonthlyContribution: 1_000, // £12,000 gross attempted
        sippContributionType: 'gross',
      };
      const tax = calculateUKTax(profile, pots);
      expect(tax.eligibleEarnings).toBe(3_600);
      expect(tax.exceedsEligibleIncome).toBe(true);
      // Only £3,600 receives 20% RAS relief = £720 (NOT £2,400!)
      expect(tax.pensionBasicRateTaxRelief).toBeCloseTo(720, 2);
      // Basic rate band only extended by £3,600 (saving 20% higher-rate extra relief on £3,600 = £720, NOT on £12,000!)
      expect(tax.pensionHigherRateTaxReliefClaimable).toBeCloseTo(720, 2);
      expect(tax.totalPensionTaxRelief).toBeCloseTo(1_440, 2);
    });

    it('caps net_pay workplace relief at relevant UK earnings while keeping employer contributions uncapped by earnings', () => {
      const profile: UserProfile = {
        ...DEFAULT_PROFILE,
        currentAge: 50,
        targetRetirementAge: 65,
        grossAnnualSalary: 20_000,
        pensionContributionMethod: 'net_pay',
        fixedIncomeStreams: [
          {
            id: 'rent-1',
            name: 'Rental Income (not relevant earnings)',
            owner: 'primary',
            type: 'taxable',
            annualAmount: 40_000,
            startAge: 40,
            endAge: 70,
            inflationLinked: false,
            enabled: true,
          },
        ],
      };
      const pots: InvestmentPots = {
        ...ZERO_POTS,
        workplacePensionMonthlyEmployee: 2_500, // £30,000/yr attempted (> £20,000 relevant earnings)
        workplacePensionMonthlyEmployeeType: 'fixed',
        employerMatchPercentage: 50, // £10,000 employer match (not subject to relevant earnings cap)
      };
      const tax = calculateUKTax(profile, pots);
      expect(tax.eligibleEarnings).toBe(20_000);
      expect(tax.exceedsEligibleIncome).toBe(true);
      expect(tax.employerPensionContributionsAnnual).toBe(10_000);
      // Taxable income reduced only by £20,000 (from £60,000 to £40,000), NOT by £30,000 (to £30,000)
      // Tax on £40,000 = (40000 - 12570) * 0.20 = £5,486
      expect(tax.totalIncomeTax).toBeCloseTo(5_486, 1);
    });

    it('enforces FA 2004 s.190 relevant UK earnings cap for partner via calculatePartnerUKTax', () => {
      const profile: UserProfile = {
        ...DEFAULT_PROFILE,
        isCouplePlanning: true,
        partnerCurrentAge: 50,
        partnerTargetRetirementAge: 65,
        partnerGrossAnnualSalary: 10_000,
        partnerPensionContributionMethod: 'relief_at_source',
      };
      const partnerPots: InvestmentPots = {
        ...ZERO_POTS,
        sippMonthlyContribution: 2_000, // £24,000 gross attempted (> £10,000 salary)
        sippContributionType: 'gross',
      };
      const partnerTax = calculatePartnerUKTax(profile, partnerPots);
      expect(partnerTax.eligibleEarnings).toBe(10_000);
      expect(partnerTax.exceedsEligibleIncome).toBe(true);
      expect(partnerTax.pensionBasicRateTaxRelief).toBeCloseTo(2_000, 2); // 20% of £10,000, NOT £4,800
    });
  });

  describe('P2-8: Couple Failed PET NRB (£325k default) & Configurable Post-75 Beneficiary Tax Rate', () => {
    const coupleProfile: UserProfile = {
      ...DEFAULT_PROFILE,
      currentAge: 75,
      targetRetirementAge: 65,
      isCouplePlanning: true,
      ihtSettings: {
        ...DEFAULT_IHT_SETTINGS,
        primaryResidenceValue: 0,
        otherTaxableAssets: 0,
        includePensionsInEstate: true,
        passMainResidenceToDescendants: false,
        nonPensionBeneficiary: 'descendants',
      },
    };

    it('applies single £325k NRB to non-joint couple PETs and £650k combined NRB only when isJointGift is true', () => {
      const row = { age: 77, isaPot: 0, cashGiaPot: 500_000, pensionPot: 0, giltLadderPot: 0, remainingMortgageBalance: 0 } as YearProjection;

      // Non-joint £500k gift made 0 years ago, death in 2 years (total 2 yrs < 3 -> 40% PET tax)
      const nonJointProfile: UserProfile = {
        ...coupleProfile,
        ihtSettings: {
          ...coupleProfile.ihtSettings!,
          petGifts: [{ id: 'g1', amount: 500_000, yearsAgo: 0, recipient: 'Child' }],
        },
      };
      const resNonJoint = calculateIhtAtAge(nonJointProfile, row, 77);
      // Donor uses £325k NRB; excess £175k taxed at 40% = £70,000; partner's £325k NRB remains intact!
      expect(resNonJoint.failedPetTaxLiability).toBe(70_000);
      expect(resNonJoint.baseNrb).toBe(325_000);

      // Explicit joint 50/50 £500k gift (£250k each <= £325k) -> £0 failed PET tax, £150k combined NRB left
      const jointProfile: UserProfile = {
        ...coupleProfile,
        ihtSettings: {
          ...coupleProfile.ihtSettings!,
          petGifts: [{ id: 'g1', amount: 500_000, yearsAgo: 0, recipient: 'Child', isJointGift: true }],
        },
      };
      const resJoint = calculateIhtAtAge(jointProfile, row, 77);
      expect(resJoint.failedPetTaxLiability).toBe(0);
      expect(resJoint.baseNrb).toBe(150_000);
    });

    it('supports configurable post75BeneficiaryTaxRate (0.20, 0.40, 0.45 -> 52%, 64%, 67% combined drag)', () => {
      const singleProfile: UserProfile = {
        ...coupleProfile,
        isCouplePlanning: false,
      };
      // £325k cash consumes entire NRB; £1,000,000 DC pension suffers full 40% IHT (£400k) + beneficiary income tax on remaining £600k
      const row = { age: 80, isaPot: 0, cashGiaPot: 325_000, pensionPot: 1_000_000, giltLadderPot: 0, remainingMortgageBalance: 0 } as YearProjection;

      const rates: Array<{ rate: 0.20 | 0.40 | 0.45; expectedPensionTax: number }> = [
        { rate: 0.20, expectedPensionTax: 120_000 }, // 40% IHT + 20% of 60% = 52%
        { rate: 0.40, expectedPensionTax: 240_000 }, // 40% IHT + 40% of 60% = 64%
        { rate: 0.45, expectedPensionTax: 270_000 }, // 40% IHT + 45% of 60% = 67%
      ];

      for (const { rate, expectedPensionTax } of rates) {
        const p: UserProfile = {
          ...singleProfile,
          ihtSettings: {
            ...singleProfile.ihtSettings!,
            post75BeneficiaryTaxRate: rate,
          },
        };
        const res = calculateIhtAtAge(p, row, 80);
        // Pension share of £1,325,000 estate = 1000/1325; verify proportional scaling cleanly with pure pension estate (£1,325,000):
        expect(res.post75BeneficiaryIncomeTax).toBeGreaterThan(0);
        const purePensionRow = { age: 80, isaPot: 0, cashGiaPot: 0, pensionPot: 1_325_000, giltLadderPot: 0, remainingMortgageBalance: 0 } as YearProjection;
        const pureRes = calculateIhtAtAge(p, purePensionRow, 80);
        // £1,325,000 - £325,000 NRB = £1,000,000 taxable -> £400,000 IHT -> surviving pension = £925,000
        expect(pureRes.netIhtLiability).toBe(400_000);
        expect(pureRes.post75BeneficiaryIncomeTax).toBe(Math.round(925_000 * rate));
        // Marginal drag on an additional £1,000,000 pension above NRB:
        const plus1mRow = { ...purePensionRow, pensionPot: 2_325_000 } as YearProjection;
        const plus1mRes = calculateIhtAtAge(p, plus1mRow, 80);
        const marginalIht = plus1mRes.netIhtLiability - pureRes.netIhtLiability;
        const marginalIncomeTax = plus1mRes.post75BeneficiaryIncomeTax - pureRes.post75BeneficiaryIncomeTax;
        expect(marginalIht).toBe(400_000);
        expect(marginalIncomeTax).toBe(expectedPensionTax);
      }
    });
  });

  describe('P3-1: LISA Age-40 Opening Rule Warning (SI 2017/466)', () => {
    it('warns and suppresses phantom 25% LISA bonus when age 40-49 with £0 existing LISA balance', () => {
      const profile: UserProfile = {
        ...DEFAULT_PROFILE,
        currentAge: 42,
        targetRetirementAge: 60,
        grossAnnualSalary: 50_000,
      };
      const res = calculateUKTax(profile, { ...ZERO_POTS, lisaBalance: 0, lisaMonthlyContribution: 300 });
      expect(res.lisaOpeningAgeWarning).toMatch(/age 40/i);
      expect(res.lisaGovernmentBonusAnnual).toBe(0);
    });

    it('permits 25% LISA bonus without warning for age 40-49 with an existing LISA balance (> £0) or age < 40', () => {
      const age42WithLisa: UserProfile = {
        ...DEFAULT_PROFILE,
        currentAge: 42,
        targetRetirementAge: 60,
        grossAnnualSalary: 50_000,
      };
      const resExisting = calculateUKTax(age42WithLisa, { ...ZERO_POTS, lisaBalance: 5_000, lisaMonthlyContribution: 300 });
      expect(resExisting.lisaOpeningAgeWarning).toBeUndefined();
      expect(resExisting.lisaGovernmentBonusAnnual).toBe(900); // 25% of £3,600

      const age35NewLisa: UserProfile = { ...age42WithLisa, currentAge: 35 };
      const resYoung = calculateUKTax(age35NewLisa, { ...ZERO_POTS, lisaBalance: 0, lisaMonthlyContribution: 300 });
      expect(resYoung.lisaOpeningAgeWarning).toBeUndefined();
      expect(resYoung.lisaGovernmentBonusAnnual).toBe(900);
    });
  });

  describe('P3-4: Annual Gifting Exemption (£3k/£6k & s.21 Normal Expenditure) & 7-Year PET Clawback', () => {
    const baseProfile: UserProfile = {
      ...DEFAULT_PROFILE,
      currentAge: 60,
      targetRetirementAge: 60,
      isCouplePlanning: false,
      ihtSettings: {
        ...DEFAULT_IHT_SETTINGS,
        primaryResidenceValue: 0,
        otherTaxableAssets: 0,
        includePensionsInEstate: false,
        passMainResidenceToDescendants: false,
        nonPensionBeneficiary: 'descendants',
        annualGiftingEnabled: true,
        annualGiftingStrategy: 13_000, // £3,000 exempt + £10,000 excess/yr
      },
    };
    const row = { age: 70, isaPot: 0, cashGiaPot: 1_000_000, pensionPot: 0, giltLadderPot: 0, remainingMortgageBalance: 0 } as YearProjection;

    it('claws back excess annual gifting above £3,000/yr in the final 7 years before death as failed PETs', () => {
      const resClawback = calculateIhtAtAge(baseProfile, row, 70);
      // 10 years of £13k gifted = £130k total; final 7 years excess (£10k * 7 = £70k) clawed back against £325k NRB
      expect(resClawback.cumulativeAnnualGifting).toBe(130_000);
      expect(resClawback.clawedBackAnnualGifting).toBe(70_000);
      expect(resClawback.baseNrb).toBe(325_000 - 70_000);
      // Taxable surplus = (1,000,000 - 130,000) - 255,000 = £615,000 -> 40% = £246,000
      expect(resClawback.netIhtLiability).toBe(246_000);
    });

    it('exempts 100% of annual gifting when annualGiftingIsNormalExpenditure (IHTA 1984 s.21) is true', () => {
      const s21Profile: UserProfile = {
        ...baseProfile,
        ihtSettings: {
          ...baseProfile.ihtSettings!,
          annualGiftingIsNormalExpenditure: true,
        },
      };
      const resS21 = calculateIhtAtAge(s21Profile, row, 70);
      expect(resS21.clawedBackAnnualGifting).toBe(0);
      expect(resS21.baseNrb).toBe(325_000);
      // Taxable surplus = (1,000,000 - 130,000) - 325,000 = £545,000 -> 40% = £218,000 (£28,000 lower than non-s.21!)
      expect(resS21.netIhtLiability).toBe(218_000);
    });

    it('exempts up to £6,000/yr for couples with zero PET clawback', () => {
      const coupleGiftProfile: UserProfile = {
        ...baseProfile,
        isCouplePlanning: true,
        ihtSettings: {
          ...baseProfile.ihtSettings!,
          annualGiftingStrategy: 6_000,
        },
      };
      const resCouple = calculateIhtAtAge(coupleGiftProfile, row, 70);
      expect(resCouple.clawedBackAnnualGifting).toBe(0);
      expect(resCouple.baseNrb).toBe(650_000);
    });
  });

  describe('P1-3: Sankey State Pension Label ("CPI Triple-Lock")', () => {
    it('labels State Pension nodes with "CPI Triple-Lock" in combined and split couple decumulation views', () => {
      const profile: UserProfile = {
        ...DEFAULT_PROFILE,
        isCouplePlanning: true,
        currentAge: 65,
        targetRetirementAge: 65,
        partnerCurrentAge: 65,
        partnerTargetRetirementAge: 65,
      };
      const proj: YearProjection[] = [
        {
          year: 2029,
          age: 68,
          isRetired: true,
          pensionPot: 200_000,
          isaPot: 50_000,
          cashGiaPot: 20_000,
          totalPot: 270_000,
          estimatedPotGrowth: 0,
          annualContributionTotal: 0,
          annualTaxReliefTotal: 0,
          statePensionReceived: 25_095,
          primaryStatePensionReceived: 12_548,
          partnerStatePensionReceived: 12_547,
          pensionDrawdown: 10_000,
          annuityIncomeReceived: 0,
          isaDrawdown: 0,
          cashDrawdown: 0,
          totalWithdrawalAmount: 10_000,
          taxOnWithdrawal: 0,
          totalTaxPaid: 0,
          netRetirementIncome: 35_095,
          purchasingPowerAdjustedIncome: 35_095,
          potDepleted: false,
          canAccessPension: true,
        },
      ];

      const combined = computeCashFlowSankeyData(profile, ZERO_POTS, proj, 68, 'combined');
      const spCombined = combined?.nodes.find((n) => n.id === 'state_pension');
      expect(spCombined?.sublabel).toContain('CPI Triple-Lock');
      expect(spCombined?.sublabel).not.toContain('Double-Lock');

      const split = computeCashFlowSankeyData(profile, ZERO_POTS, proj, 68, 'split');
      const spPri = split?.nodes.find((n) => n.id === 'pri_state_pension');
      const spPart = split?.nodes.find((n) => n.id === 'part_state_pension');
      expect(spPri?.sublabel).toBe('CPI Triple-Lock');
      expect(spPart?.sublabel).toBe('CPI Triple-Lock');
    });
  });
});
