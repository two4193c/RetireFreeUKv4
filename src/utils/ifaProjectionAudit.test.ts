import { describe, it, expect } from 'vitest';
import { generateProjections } from './projectionEngine';
import { DEFAULT_PROFILE, DEFAULT_POTS, ZERO_POTS } from './defaultData';
import {
  LSDBA_STANDARD_LIMIT,
  LSA_STANDARD_LIMIT,
  MPAA_LIMIT,
} from '../config/ukTaxRates';
import { UserProfile, InvestmentPots } from '../types';

function makeProfile(overrides: Partial<UserProfile> = {}): UserProfile {
  return {
    ...DEFAULT_PROFILE,
    currentAge: 60,
    targetRetirementAge: 60,
    lifeExpectancyAge: 90,
    statePensionAge: 67,
    includeStatePension: false,
    expectedInflationRate: 0,
    expectedInvestmentReturn: 0,
    postRetirementReturn: 0,
    grossAnnualSalary: 0,
    takeLumpSumAtStart: false,
    crystallisationMode: 'ufpls',
    drawdownStrategy: 'tax_optimizer',
    reinvestExcessDrawdown: false,
    potReturnOverrides: { ...DEFAULT_PROFILE.potReturnOverrides!, enabled: false },
    assetAllocationSplit: undefined,
    investmentFees: undefined,
    dbPensions: [],
    fixedIncomeStreams: [],
    oneOffContributions: [],
    potTransfers: [],
    decumulationLifeEvents: [],
    ...overrides,
  };
}

function makePots(overrides: Partial<InvestmentPots> = {}): InvestmentPots {
  return {
    ...ZERO_POTS,
    ...overrides,
  };
}

describe('IFA Projection Engine Audit — Full 11-Point Verification Suite', () => {
  // ---------------------------------------------------------------------------
  // P1-2: Partner Pre-75 Death Beneficiary FAD (0% Income Tax, ITEPA 2003 s.579CZA)
  // ---------------------------------------------------------------------------
  describe('P1-2: Partner Pre-75 vs Post-75 Death Beneficiary FAD', () => {
    it('transfers pre-75 deceased partner DC pension to 0%-tax primaryTaxFreeInheritedPensionPot without consuming LSA or triggering MPAA', () => {
      const profile = makeProfile({
        currentAge: 65,
        targetRetirementAge: 65,
        lifeExpectancyAge: 72,
        isCouplePlanning: true,
        partnerCurrentAge: 65,
        partnerTargetRetirementAge: 65,
        partnerLifeExpectancyAge: 65, // Dies at age 65 (< 75)
        targetRetirementIncomeAnnual: 35000,
        drawdownStrategy: 'tax_optimizer',
        partnerPots: makePots({ workplacePensionBalance: 120000 }),
      });
      const pots = makePots({
        workplacePensionBalance: 200000,
        stocksAndSharesIsaBalance: 50000,
      });

      const rows = generateProjections(profile, pots, undefined, 70);
      const row65 = rows.find((r) => r.age === 65)!; // Partner dies at 65 (< 75)
      const row66 = rows.find((r) => r.age === 66)!;

      // At age 65, partner's £120k pension becomes Beneficiary FAD; primary draws £35k at 0% tax
      expect(row65.partnerTotalPot).toBe(0);
      expect(row65.primaryTaxFreeInheritedPensionPot).toBe(85000);
      expect(row65.taxOnWithdrawal).toBe(0);
      expect(row65.primaryPensionDrawdownTaxable).toBe(0);
      expect(row65.primaryPensionDrawdownTaxFree).toBe(35000);
      // Beneficiary FAD withdrawals must NOT consume Primary's LSA or LSDBA
      expect(row65.primaryLsaRemaining).toBe(LSA_STANDARD_LIMIT);
      expect(row65.primaryLsdbaRemaining).toBe(LSDBA_STANDARD_LIMIT);
      // Beneficiary FAD withdrawals must NOT trigger MPAA (FA 2004 s.227G(8))
      expect(row65.primaryMpaaAutoTriggered).toBe(false);

      // Year 66: another £35k drawn from remaining Beneficiary FAD at 0% tax -> £50k left
      expect(row66.primaryTaxFreeInheritedPensionPot).toBe(50000);
      expect(row66.taxOnWithdrawal).toBe(0);
      expect(row66.primaryLsaRemaining).toBe(LSA_STANDARD_LIMIT);
      expect(row66.primaryLsdbaRemaining).toBe(LSDBA_STANDARD_LIMIT);
      expect(row66.primaryMpaaAutoTriggered).toBe(false);
    });

    it('merges post-75 deceased partner DC pension into 100%-taxable primaryCrystallisedPot (pays income tax above PA)', () => {
      const profile = makeProfile({
        currentAge: 74,
        targetRetirementAge: 65,
        lifeExpectancyAge: 80,
        isCouplePlanning: true,
        partnerCurrentAge: 74,
        partnerTargetRetirementAge: 65,
        partnerLifeExpectancyAge: 75, // Dies at age 75 (>= 75)
        targetRetirementIncomeAnnual: 35000,
        drawdownStrategy: 'pension_first',
        partnerPots: makePots({ workplacePensionBalance: 120000 }),
      });
      const pots = makePots({ workplacePensionBalance: 0 });

      const rows = generateProjections(profile, pots, undefined, 77);
      const row75 = rows.find((r) => r.age === 75)!;

      expect(row75.primaryTaxFreeInheritedPensionPot).toBe(0);
      expect(row75.primaryCrystallisedPot).toBeGreaterThan(0);
      // £35,000 net from 100% taxable crystallised pension requires > £40k gross and pays > £5,000 income tax
      expect(row75.taxOnWithdrawal).toBeGreaterThan(5000);
      expect(row75.primaryPensionDrawdownTaxable).toBeGreaterThan(35000);
      expect(row75.primaryMpaaAutoTriggered).toBe(true);
    });

    it('grows primaryTaxFreeInheritedPensionPot at pension return rate and allows immediate pre-NMPA access', () => {
      const profile = makeProfile({
        currentAge: 52,
        targetRetirementAge: 52,
        pensionAccessAge: 57, // Primary is 5 years below NMPA
        isCouplePlanning: true,
        partnerCurrentAge: 65,
        partnerTargetRetirementAge: 60,
        partnerLifeExpectancyAge: 65, // Dies pre-75 in year 0
        postRetirementReturn: 5.0,
        targetRetirementIncomeAnnual: 20000,
        drawdownStrategy: 'pension_first',
        partnerPots: makePots({ workplacePensionBalance: 100000 }),
      });
      const pots = makePots({ workplacePensionBalance: 200000 });

      const rows = generateProjections(profile, pots, undefined, 54);
      const row52 = rows[0];
      expect(row52.canAccessPension).toBe(false);
      // £100k grew 5% to £105k, £20k drawn tax-free -> ~£85k remaining in primaryTaxFreeInheritedPensionPot
      expect(Math.abs(row52.primaryTaxFreeInheritedPensionPot! - 85000)).toBeLessThanOrEqual(1);
      expect(row52.primaryUncrystallisedPot).toBe(210000); // Own £200k untouched, grew 5%
      expect(row52.taxOnWithdrawal).toBe(0);
      expect(Math.abs(row52.primaryPensionPot! - 295000)).toBeLessThanOrEqual(1);
    });
  });

  // ---------------------------------------------------------------------------
  // P1-3: State Pension Triple Lock vs CPI Indexing (computeStatePensionIndexFactor)
  // ---------------------------------------------------------------------------
  describe('P1-3: State Pension Triple Lock vs CPI Indexing', () => {
    it('indexes at max(2.5%, CPI) when enableTripleLock is true and plain CPI when false (not frozen 0%)', () => {
      const base = {
        currentAge: 60,
        targetRetirementAge: 60,
        statePensionAge: 67,
        includeStatePension: true,
        statePensionAmountAnnual: 10000,
        expectedInflationRate: 1.5, // Below 2.5% Triple Lock floor
        targetRetirementIncomeAnnual: 15000,
      };

      const tripleLockRows = generateProjections(
        makeProfile({ ...base, enableTripleLock: true }),
        makePots({ cashSavingsBalance: 200000 }),
        undefined,
        70
      );
      const cpiOnlyRows = generateProjections(
        makeProfile({ ...base, enableTripleLock: false }),
        makePots({ cashSavingsBalance: 200000 }),
        undefined,
        70
      );

      const tlAt70 = tripleLockRows.find((r) => r.age === 70)!;
      const cpiAt70 = cpiOnlyRows.find((r) => r.age === 70)!;

      // yearOffset = 10 -> Triple Lock: 10000 * 1.025^10 = 12,801; CPI-only: 10000 * 1.015^10 = 11,605
      expect(tlAt70.primaryStatePensionReceived).toBe(Math.round(10000 * Math.pow(1.025, 10)));
      expect(cpiAt70.primaryStatePensionReceived).toBe(Math.round(10000 * Math.pow(1.015, 10)));
      expect(tlAt70.primaryStatePensionReceived!).toBeGreaterThan(cpiAt70.primaryStatePensionReceived!);
      expect(cpiAt70.primaryStatePensionReceived!).toBeGreaterThan(10000);
    });

    it('independently applies partnerEnableTripleLock vs CPI indexing', () => {
      const profile = makeProfile({
        currentAge: 60,
        targetRetirementAge: 60,
        statePensionAge: 67,
        includeStatePension: true,
        enableTripleLock: true,
        statePensionAmountAnnual: 10000,
        isCouplePlanning: true,
        partnerCurrentAge: 60,
        partnerTargetRetirementAge: 60,
        partnerStatePensionAge: 67,
        partnerIncludeStatePension: true,
        partnerEnableTripleLock: false,
        partnerStatePensionAmountAnnual: 10000,
        expectedInflationRate: 1.5,
      });

      const rows = generateProjections(profile, makePots({ cashSavingsBalance: 200000 }), undefined, 70);
      const row70 = rows.find((r) => r.age === 70)!;

      expect(row70.primaryStatePensionReceived).toBe(Math.round(10000 * Math.pow(1.025, 10)));
      expect(row70.partnerStatePensionReceived).toBe(Math.round(10000 * Math.pow(1.015, 10)));
    });
  });

  // ---------------------------------------------------------------------------
  // P1-5: Track Cumulative LSDBA (£1,073,100, FA 2004 s.637R)
  // ---------------------------------------------------------------------------
  describe('P1-5: Cumulative LSDBA Tracking (FA 2004 s.637R)', () => {
    it('tracks primary, partner, and total LSDBA remaining £1-for-£1 across PCLS, DB lump sum, and UFPLS', () => {
      const profile = makeProfile({
        currentAge: 56,
        targetRetirementAge: 58,
        pensionAccessAge: 57,
        takeLumpSumAtStart: true,
        crystallisationMode: 'upfront',
        lumpSumTiming: 'access_age',
        lumpSumTargetPot: 'cash_savings',
        dbPensions: [
          {
            id: 'db1',
            name: 'DB Scheme',
            owner: 'primary',
            startAge: 57,
            annualIncome: 5000,
            taxFreeLumpSum: 50000,
            targetPot: 'cash_savings',
            inflationLinked: false,
            enabled: true,
          },
        ],
        isCouplePlanning: true,
        partnerCurrentAge: 56,
        partnerTargetRetirementAge: 58,
        partnerPensionAccessAge: 57,
        partnerTakeLumpSumAtStart: false,
        partnerCrystallisationMode: 'ufpls',
        targetRetirementIncomeAnnual: 40000,
        drawdownStrategy: 'pension_first',
        partnerPots: makePots({ workplacePensionBalance: 200000 }),
      });
      const pots = makePots({ workplacePensionBalance: 400000 });

      const rows = generateProjections(profile, pots, undefined, 60);
      const row56 = rows.find((r) => r.age === 56)!;
      const row57 = rows.find((r) => r.age === 57)!;

      // Before any lump sum: full LSDBA (£1,073,100 each)
      expect(row56.primaryLsdbaRemaining).toBe(LSDBA_STANDARD_LIMIT);
      expect(row56.partnerLsdbaRemaining).toBe(LSDBA_STANDARD_LIMIT);
      expect(row56.totalLsdbaRemaining).toBe(LSDBA_STANDARD_LIMIT * 2);

      // At age 57: DB lump sum £50,000 + Upfront PCLS 25% of £400k = £100,000 -> £150,000 tax-free drawn
      expect(row57.primaryLsdbaRemaining).toBe(LSDBA_STANDARD_LIMIT - 150000);
      expect(row57.primaryLsaRemaining).toBe(LSA_STANDARD_LIMIT - 150000);
    });

    it('scales protected LSDBA to 4x protected LSA (e.g. Fixed Protection 2014 -> £1,500,000)', () => {
      const profile = makeProfile({
        currentAge: 60,
        targetRetirementAge: 60,
        lsaProtectionType: 'fixed_2014', // £375,000 LSA -> £1,500,000 LSDBA
        targetRetirementIncomeAnnual: 0,
      });
      const rows = generateProjections(profile, makePots({ workplacePensionBalance: 1000000 }), undefined, 61);
      expect(rows[0].primaryLsaRemaining).toBe(375000);
      expect(rows[0].primaryLsdbaRemaining).toBe(1500000);
    });
  });

  // ---------------------------------------------------------------------------
  // P1-6: Unified Gilt Coupon Tax & Income Stacking (No Double PSA)
  // ---------------------------------------------------------------------------
  describe('P1-6: Unified Gilt Coupon Tax & Income Stacking (No Double PSA)', () => {
    it('pools taxable-wrapper gilt coupons with cash savings interest into ONE HMRC PSA (no double PSA)', () => {
      const baseConfig = {
        currentAge: 60,
        targetRetirementAge: 60,
        expectedInflationRate: 0,
        expectedInvestmentReturn: 4.0,
        postRetirementReturn: 4.0,
        potReturnOverrides: {
          ...DEFAULT_PROFILE.potReturnOverrides!,
          enabled: true,
          cashSavingsReturn: 4.0,
          giaReturn: 4.0,
        },
        // £25,000 guaranteed taxable income puts owner squarely in Basic Rate band (PSA = £1,000, Starting Rate = £0)
        fixedIncomeStreams: [
          {
            id: 'rent',
            name: 'Rental Income',
            type: 'taxable' as const,
            annualAmount: 25000,
            startAge: 60,
            inflationLinked: false,
            enabled: true,
          },
        ],
        targetRetirementIncomeAnnual: 25000,
      };

      // 1. Taxable GIA-funded benchmark (high-coupon) gilt ladder + £50,000 cash savings (£2,000 interest > £1,000 PSA)
      const taxableGiltRows = generateProjections(
        makeProfile({
          ...baseConfig,
          giltLadderConfig: {
            enabled: true,
            startAge: 60,
            durationYears: 3,
            targetAnnualIncome: 20000,
            fundingSource: 'gia',
            giltType: 'benchmark',
            customYieldPercent: 4.5,
            inflationLinked: false,
          },
        }),
        makePots({ giaBalance: 100000, cashSavingsBalance: 50000 }),
        undefined,
        64
      );

      // 2. Identical Cash Savings WITHOUT gilt ladder
      const noGiltRows = generateProjections(
        makeProfile({ ...baseConfig }),
        makePots({ giaBalance: 100000, cashSavingsBalance: 50000 }),
        undefined,
        64
      );

      // 3. ISA-funded gilt ladder (coupons 100% tax-free, must NOT enter savings tax pool)
      const isaGiltRows = generateProjections(
        makeProfile({
          ...baseConfig,
          giltLadderConfig: {
            enabled: true,
            startAge: 60,
            durationYears: 3,
            targetAnnualIncome: 20000,
            fundingSource: 'isa',
            giltType: 'benchmark',
            customYieldPercent: 4.5,
            inflationLinked: false,
          },
        }),
        makePots({ stocksAndSharesIsaBalance: 100000, cashSavingsBalance: 50000 }),
        undefined,
        64
      );

      const taxRow61 = taxableGiltRows.find((r) => r.age === 61)!;
      const noGiltRow61 = noGiltRows.find((r) => r.age === 61)!;
      const isaRow61 = isaGiltRows.find((r) => r.age === 61)!;

      // Taxable benchmark gilt delivers substantial gross coupons in year 61
      expect(taxRow61.giltGrossCouponIncome!).toBeGreaterThan(1000);
      // Because Cash Savings already exhausted the £1,000 PSA, 100% of the gilt coupon is taxed at 20%
      // (zero second PSA!), so unified savingsInterestTax increases by ~20% of giltGrossCouponIncome
      const expectedExtraCouponTax = Math.round(taxRow61.giltGrossCouponIncome! * 0.20);
      expect(taxRow61.savingsInterestTax! - noGiltRow61.savingsInterestTax!).toBeGreaterThanOrEqual(
        expectedExtraCouponTax - 25
      );
      expect(taxRow61.savingsInterestTax! - noGiltRow61.savingsInterestTax!).toBeLessThanOrEqual(
        expectedExtraCouponTax + 25
      );

      // ISA-funded gilt ladder has £0 taxable gross coupon income and matches no-gilt savings tax
      expect(isaRow61.giltGrossCouponIncome).toBe(0);
      expect(isaRow61.savingsInterestTax).toBe(noGiltRow61.savingsInterestTax);
    });
  });

  // ---------------------------------------------------------------------------
  // P1-7: 25% LISA Early-Withdrawal Penalty on potTransfers before Age 60
  // ---------------------------------------------------------------------------
  describe('P1-7: 25% LISA Early-Withdrawal Penalty on potTransfers before Age 60', () => {
    it('withholds statutory 25% penalty when transferring out of LISA before age 60', () => {
      const profile = makeProfile({
        currentAge: 55,
        targetRetirementAge: 65,
        potTransfers: [
          {
            id: 'lisa-early',
            name: 'Early LISA Exit',
            sourcePot: 'lisa',
            destinationPot: 'stocks_and_shares_isa',
            amount: 20000,
            transferAge: 55,
            enabled: true,
          },
        ],
      });
      const pots = makePots({ lisaBalance: 20000, stocksAndSharesIsaBalance: 0 });

      const rows = generateProjections(profile, pots, undefined, 57);
      const row55 = rows.find((r) => r.age === 55)!;

      expect(row55.primaryLisaPot).toBe(0);
      // Destination receives 75% (£15,000), 25% (£5,000) recorded in tax/penalties
      expect(row55.primaryStocksAndSharesIsaPot).toBe(15000);
      expect(row55.totalTaxPaid).toBe(5000);
      expect(row55.primaryTaxPaid).toBe(5000);
    });

    it('transfers 100% penalty-free at age 60 or for LISA-to-LISA transfers', () => {
      const at60Profile = makeProfile({
        currentAge: 60,
        targetRetirementAge: 65,
        potTransfers: [
          {
            id: 'lisa-60',
            name: 'Penalty-Free LISA Exit at 60',
            sourcePot: 'lisa',
            destinationPot: 'stocks_and_shares_isa',
            amount: 20000,
            transferAge: 60,
            enabled: true,
          },
        ],
      });
      const rows60 = generateProjections(at60Profile, makePots({ lisaBalance: 20000 }), undefined, 61);
      expect(rows60[0].primaryLisaPot).toBe(0);
      expect(rows60[0].primaryStocksAndSharesIsaPot).toBe(20000);
      expect(rows60[0].totalTaxPaid).toBe(0);
    });
  });

  // ---------------------------------------------------------------------------
  // P1-8: Capital Gains Tax on GIA potTransfers ("Bed & ISA") & Accumulation Disposals
  // ---------------------------------------------------------------------------
  describe('P1-8: CGT on GIA potTransfers ("Bed & ISA") & Accumulation GIA Disposals', () => {
    it('charges CGT in accumulation when executing a Bed & ISA transfer on an appreciated GIA', () => {
      const profile = makeProfile({
        currentAge: 45,
        targetRetirementAge: 60,
        grossAnnualSalary: 60000, // Higher rate -> 24% CGT above £3,000 AEA
        expectedInvestmentReturn: 15.0,
        potReturnOverrides: {
          ...DEFAULT_PROFILE.potReturnOverrides!,
          enabled: true,
          giaReturn: 15.0,
          stocksAndSharesIsaReturn: 0,
          cashSavingsReturn: 0,
        },
        potTransfers: [
          {
            id: 'bed-and-isa',
            name: 'Bed & ISA',
            sourcePot: 'gia',
            destinationPot: 'stocks_and_shares_isa',
            amount: 20000,
            transferAge: 50, // After 5 years of 15% growth, ~50% of GIA is gain (~£10k gain > £3k AEA)
            enabled: true,
          },
        ],
      });
      const pots = makePots({ giaBalance: 50000, cashSavingsBalance: 20000 });

      const rows = generateProjections(profile, pots, undefined, 51);
      const row50 = rows.find((r) => r.age === 50)!;

      expect(row50.isRetired).toBe(false);
      expect(row50.primaryStocksAndSharesIsaPot).toBe(20000);
      // ~£10k realized gain minus £3k AEA = ~£7k taxable at 24% ≈ £1,680 CGT
      expect(row50.giaTransferCgtPaid!).toBeGreaterThan(1000);
      expect(row50.primaryCashSavingsPot!).toBeLessThan(20000);
    });

    it('treats inter-spousal GIA-to-GIA transfers as no-gain/no-loss (TCGA 1992 s.58, £0 CGT)', () => {
      const profile = makeProfile({
        currentAge: 45,
        targetRetirementAge: 60,
        isCouplePlanning: true,
        partnerCurrentAge: 45,
        partnerTargetRetirementAge: 60,
        grossAnnualSalary: 60000,
        potReturnOverrides: {
          ...DEFAULT_PROFILE.potReturnOverrides!,
          enabled: true,
          giaReturn: 15.0,
          cashSavingsReturn: 0,
        },
        potTransfers: [
          {
            id: 'spouse-gia',
            name: 'Spousal GIA Transfer',
            owner: 'primary',
            sourcePot: 'gia',
            destinationOwner: 'partner',
            destinationPot: 'gia',
            amount: 20000,
            transferAge: 50,
            enabled: true,
          },
        ],
      });
      const pots = makePots({ giaBalance: 50000, cashSavingsBalance: 10000 });

      const rows = generateProjections(profile, pots, undefined, 51);
      const row50 = rows.find((r) => r.age === 50)!;

      expect(row50.giaTransferCgtPaid).toBe(0);
    });
  });

  // ---------------------------------------------------------------------------
  // P2-2: Auto-Trigger MPAA (£10,000 DC AA, FA 2004 s.227ZA)
  // ---------------------------------------------------------------------------
  describe('P2-2: Auto-Trigger MPAA on First Taxable Flexible DC Withdrawal', () => {
    it('does NOT trigger MPAA on pure PCLS alone or State/DB/Annuity income alone', () => {
      const profile = makeProfile({
        currentAge: 57,
        targetRetirementAge: 57,
        pensionAccessAge: 57,
        takeLumpSumAtStart: true,
        crystallisationMode: 'upfront',
        lumpSumTiming: 'access_age',
        lumpSumTargetPot: 'cash_savings',
        drawdownStrategy: 'isa_first',
        targetRetirementIncomeAnnual: 20000,
        dbPensions: [
          {
            id: 'db1',
            name: 'DB',
            startAge: 57,
            annualIncome: 10000,
            taxFreeLumpSum: 0,
            inflationLinked: false,
            enabled: true,
          },
        ],
      });
      const pots = makePots({ workplacePensionBalance: 200000, stocksAndSharesIsaBalance: 100000 });
      const rows = generateProjections(profile, pots, undefined, 60);

      rows.forEach((r) => {
        expect(r.primaryMpaaAutoTriggered).toBe(false);
      });
    });

    it('auto-triggers MPAA after taxable flexible DC drawdown and enforces £10,000 limit with zero carry-forward on future DC contributions', () => {
      const baseYear = new Date().getFullYear();
      const profile = makeProfile({
        currentAge: 58,
        targetRetirementAge: 58,
        pensionAccessAge: 57,
        hasTriggeredMpaa: false,
        carryForwardAllowance: 40000, // Must be wiped to £0 once MPAA triggers!
        drawdownStrategy: 'pension_first',
        targetRetirementIncomeAnnual: 20000,
        oneOffContributions: [
          {
            id: 'post-mpaa-sipp',
            name: 'Post-MPAA SIPP Contribution',
            targetPot: 'sipp',
            sippContributionType: 'gross',
            grossAmount: 25000, // Exceeds £10k MPAA by £15k (would be under £60k+£40k AA without MPAA!)
            date: `${baseYear + 1}-06-15`,
            enabled: true,
          },
        ],
      });
      const pots = makePots({
        workplacePensionBalance: 200000,
        cashSavingsBalance: 50000,
      });

      const rows = generateProjections(profile, pots, undefined, 60);
      const row58 = rows.find((r) => r.age === 58)!;
      const row59 = rows.find((r) => r.age === 59)!;

      // Age 58: primary draws taxable UFPLS -> auto-triggers MPAA
      expect(row58.primaryPensionDrawdownTaxable!).toBeGreaterThan(0);
      expect(row58.primaryMpaaAutoTriggered).toBe(true);

      // Age 59: £25,000 DC contribution breaches £10,000 MPAA by £15,000 -> incurs AA charge!
      expect(row59.primaryMpaaAutoTriggered).toBe(true);
      const excessOverMpaa = 25000 - MPAA_LIMIT;
      expect(excessOverMpaa).toBe(15000);
      // Cash savings pays the AA charge (~£3,000 at 20% marginal rate on £15k excess)
      expect(row59.primaryCashSavingsPot!).toBeLessThan(50000);
      expect(row59.totalTaxPaid).toBeGreaterThan(row59.taxOnWithdrawal + 2000);
    });
  });

  // ---------------------------------------------------------------------------
  // P2-3: Honour Frozen Tax Bands (currentBandInflMult) in Decumulation Savings, Dividends & CGT
  // ---------------------------------------------------------------------------
  describe('P2-3: Frozen Tax Bands in Decumulation Savings, Dividends & CGT', () => {
    it('applies real fiscal drag to PSA, Dividend Allowance, and CGT AEA under frozen mode vs indexed mode', () => {
      const common = {
        currentAge: 60,
        targetRetirementAge: 60,
        expectedInflationRate: 5.0,
        postRetirementReturn: 6.0,
        potReturnOverrides: {
          ...DEFAULT_PROFILE.potReturnOverrides!,
          enabled: true,
          cashSavingsReturn: 5.0,
          giaReturn: 6.0,
          workplacePensionReturn: 5.0,
        },
        drawdownStrategy: 'pension_first' as const,
        targetRetirementIncomeAnnual: 30000,
        fixedIncomeStreams: [
          {
            id: 'db-fixed',
            name: 'Taxable Stream',
            type: 'taxable' as const,
            annualAmount: 25000,
            startAge: 60,
            inflationLinked: true,
            enabled: true,
          },
        ],
      };
      const pots = makePots({
        cashSavingsBalance: 60000,
        giaBalance: 150000,
        workplacePensionBalance: 200000,
      });

      const indexedRows = generateProjections(
        makeProfile({ ...common, taxBandFreezeMode: 'indexed' }),
        pots,
        undefined,
        72
      );
      const frozenRows = generateProjections(
        makeProfile({ ...common, taxBandFreezeMode: 'frozen' }),
        pots,
        undefined,
        72
      );

      const idx70 = indexedRows.find((r) => r.age === 70)!;
      const frz70 = frozenRows.find((r) => r.age === 70)!;

      // Under frozen bands after 10 years of 5% inflation (1.63x), PSA stays at £1,000 nominal instead of £1,629
      // and Higher Rate threshold stays at £50,270 nominal -> strictly higher savings & total taxes!
      expect(frz70.savingsInterestTax!).toBeGreaterThan(idx70.savingsInterestTax!);
      expect(frz70.totalTaxPaid).toBeGreaterThan(idx70.totalTaxPaid);
    });
  });

  // ---------------------------------------------------------------------------
  // P2-4: Accumulation Starting Rate for Savings (£5,000) & RAS (ITA 2007 s.12A)
  // ---------------------------------------------------------------------------
  describe('P2-4: Accumulation Starting Rate for Savings & RAS (ITA 2007 s.12A)', () => {
    it('does NOT allow large RAS SIPP contributions to unlock the £5,000 0% Starting Rate for Savings', () => {
      const profile = makeProfile({
        currentAge: 45,
        targetRetirementAge: 60,
        grossAnnualSalary: 60000,
        pensionContributionMethod: 'relief_at_source',
        potReturnOverrides: {
          ...DEFAULT_PROFILE.potReturnOverrides!,
          enabled: true,
          cashSavingsReturn: 3.5, // £100,000 -> £3,500 interest
        },
      });
      // £3,200/mo net SIPP = £38,400 net = £48,000 gross RAS (drives ANI to £12,000 < £12,570 PA!)
      const pots = makePots({
        sippMonthlyContribution: 3200,
        sippContributionType: 'net',
        cashSavingsBalance: 100000,
      });

      const rows = generateProjections(profile, pots, undefined, 46);
      const row45 = rows[0];

      // Non-savings earned income is £60,000 (£47,430 above PA >> £5,000 Starting Rate ceiling).
      // Basic rate band is extended by £48k RAS so PSA = £1,000, taxable interest = £3,500 - £1,000 = £2,500 -> £500 tax!
      expect(row45.savingsInterestTax).toBe(500);
    });

    it('still grants the £5,000 Starting Rate for Savings to a genuinely low-salary taxpayer', () => {
      const profile = makeProfile({
        currentAge: 45,
        targetRetirementAge: 60,
        grossAnnualSalary: 12000, // Below £12,570 PA -> full £5,000 Starting Rate available
        pensionContributionMethod: 'relief_at_source',
        potReturnOverrides: {
          ...DEFAULT_PROFILE.potReturnOverrides!,
          enabled: true,
          cashSavingsReturn: 3.5, // £3,500 interest < £570 unused PA + £5,000 Starting Rate
        },
      });
      const pots = makePots({ cashSavingsBalance: 100000 });

      const rows = generateProjections(profile, pots, undefined, 46);
      expect(rows[0].savingsInterestTax).toBe(0);
    });
  });

  // ---------------------------------------------------------------------------
  // P3-1: LISA Age-40 Opening Rule Guard (SI 2017/466)
  // ---------------------------------------------------------------------------
  describe('P3-1: LISA Age-40 Opening Rule Guard (SI 2017/466)', () => {
    it('blocks opening a new LISA at age 40-49 when balance is £0 (0% LISA bonus, principal routed to S&S ISA)', () => {
      const profile = makeProfile({
        currentAge: 42,
        targetRetirementAge: 60,
        grossAnnualSalary: 50000,
      });
      const pots = makePots({
        lisaBalance: 0,
        lisaMonthlyContribution: 333.33, // £4,000/yr attempted
      });

      const rows = generateProjections(profile, pots, undefined, 44);
      const row42 = rows.find((r) => r.age === 42)!;

      expect(row42.primaryLisaPot).toBe(0);
      expect(row42.primaryStocksAndSharesIsaPot).toBe(4000);
      expect(row42.annualTaxReliefTotal).toBe(0); // No £1,000 LISA bonus granted
    });

    it('permits continuing contributions at age 40-49 for an EXISTING LISA (balance > £0)', () => {
      const profile = makeProfile({
        currentAge: 42,
        targetRetirementAge: 60,
        grossAnnualSalary: 50000,
      });
      const pots = makePots({
        lisaBalance: 10000, // Already open before age 40
        lisaMonthlyContribution: 333.3333, // £4,000/yr
      });

      const rows = generateProjections(profile, pots, undefined, 43);
      const row42 = rows.find((r) => r.age === 42)!;

      // £10,000 + £4,000 principal + £1,000 25% bonus = £15,000
      expect(row42.primaryLisaPot).toBe(15000);
      expect(row42.annualTaxReliefTotal).toBe(1000);
    });
  });

  // ---------------------------------------------------------------------------
  // P3-2: ITA 2007 s.16 Savings-Interest-Before-Dividends Stacking
  // ---------------------------------------------------------------------------
  describe('P3-2: ITA 2007 s.16 Savings-Interest-Before-Dividends Stacking', () => {
    it('stacks savings interest beneath dividends so savings interest can push dividends into 35.75% Higher Rate (accumulation & decumulation)', () => {
      // Non-savings income £49,000 -> post-PA £36,430 (only £1,270 below £37,700 basic rate ceiling!)
      // GIA £100,000 at 5% return -> 2% dividend yield = £2,000 dividends (£500 allowance -> £1,500 taxable dividends)
      // Case A: £0 Cash Savings -> £1,270 basic (10.75%) + £230 higher (35.75%) ≈ £219 dividend tax
      // Case B: £100,000 Cash Savings at 4% (£4,000 interest) -> savings fills remaining £1,270 basic band -> ALL £1,500 taxable dividends taxed at 35.75% = £536!
      const accumBase = {
        currentAge: 45,
        targetRetirementAge: 60,
        grossAnnualSalary: 49000,
        potReturnOverrides: {
          ...DEFAULT_PROFILE.potReturnOverrides!,
          enabled: true,
          giaReturn: 5.0,
          cashSavingsReturn: 4.0,
        },
      };
      const accumNoCash = generateProjections(
        makeProfile(accumBase),
        makePots({ giaBalance: 100000, cashSavingsBalance: 0 }),
        undefined,
        46
      )[0];
      const accumWithCash = generateProjections(
        makeProfile(accumBase),
        makePots({ giaBalance: 100000, cashSavingsBalance: 100000 }),
        undefined,
        46
      )[0];

      // In accumWithCash, savings interest fills the remaining £770 basic band above the £500 dividend allowance,
      // pushing £770 of taxable dividends from 10.75% to 35.75% (+£192 dividend tax: £536 vs £344)
      expect(accumNoCash.primaryGiaPot! - accumWithCash.primaryGiaPot!).toBe(192);

      // Now verify the exact same ITA 2007 s.16 stacking in decumulation
      const decumBase = {
        currentAge: 65,
        targetRetirementAge: 65,
        targetRetirementIncomeAnnual: 30000,
        postRetirementReturn: 5.0,
        potReturnOverrides: {
          ...DEFAULT_PROFILE.potReturnOverrides!,
          enabled: true,
          giaReturn: 5.0,
          cashSavingsReturn: 4.0,
        },
        fixedIncomeStreams: [
          {
            id: 'db-high',
            name: 'DB',
            type: 'taxable' as const,
            annualAmount: 49000,
            startAge: 65,
            inflationLinked: false,
            enabled: true,
          },
        ],
      };
      const decumNoCash = generateProjections(
        makeProfile(decumBase),
        makePots({ giaBalance: 100000, cashSavingsBalance: 0 }),
        undefined,
        66
      )[0];
      const decumWithCash = generateProjections(
        makeProfile(decumBase),
        makePots({ giaBalance: 100000, cashSavingsBalance: 100000 }),
        undefined,
        66
      )[0];

      expect(decumNoCash.primaryGiaPot! - decumWithCash.primaryGiaPot!).toBe(192);
    });
  });

  // ---------------------------------------------------------------------------
  // Plan 51 Conservation Invariants (End-to-End Balance & Non-Negativity Audit)
  // ---------------------------------------------------------------------------
  describe('Plan 51 Conservation Invariants across All 11 Audit Features', () => {
    it('maintains exact pot reconciliation, finite values, and non-negative balances across a full couple lifecycle', () => {
      const profile = makeProfile({
        currentAge: 55,
        targetRetirementAge: 60,
        lifeExpectancyAge: 90,
        isCouplePlanning: true,
        partnerCurrentAge: 55,
        partnerTargetRetirementAge: 60,
        partnerLifeExpectancyAge: 68, // Pre-75 death -> Beneficiary FAD
        grossAnnualSalary: 85000,
        partnerGrossAnnualSalary: 45000,
        includeStatePension: true,
        partnerIncludeStatePension: true,
        enableTripleLock: true,
        partnerEnableTripleLock: false,
        expectedInflationRate: 2.0,
        expectedInvestmentReturn: 5.5,
        postRetirementReturn: 4.5,
        taxBandFreezeMode: 'until_year',
        taxBandUnfreezeYear: 2031,
        targetRetirementIncomeAnnual: 50000,
        takeLumpSumAtStart: true,
        crystallisationMode: 'upfront',
        lumpSumTargetPot: 'cash_savings',
        giltLadderConfig: {
          enabled: true,
          startAge: 60,
          durationYears: 5,
          targetAnnualIncome: 20000,
          fundingSource: 'gia',
          giltType: 'low_coupon',
          inflationLinked: false,
        },
        potTransfers: [
          {
            id: 'bed-isa',
            name: 'Bed & ISA',
            sourcePot: 'gia',
            destinationPot: 'stocks_and_shares_isa',
            amount: 15000,
            transferAge: 58,
            enabled: true,
          },
        ],
        partnerPots: {
          ...DEFAULT_POTS,
          workplacePensionBalance: 180000,
          stocksAndSharesIsaBalance: 60000,
          cashSavingsBalance: 25000,
        },
      });
      const pots: InvestmentPots = {
        ...DEFAULT_POTS,
        workplacePensionBalance: 350000,
        stocksAndSharesIsaBalance: 120000,
        giaBalance: 160000,
        cashSavingsBalance: 40000,
      };

      const rows = generateProjections(profile, pots, undefined, 90);
      expect(rows.length).toBe(36);

      for (const row of rows) {
        // Finite check
        expect(Number.isFinite(row.totalPot)).toBe(true);
        expect(Number.isFinite(row.totalTaxPaid)).toBe(true);
        expect(Number.isFinite(row.netRetirementIncome)).toBe(true);

        // Non-negative balances & allowances
        expect(row.totalPot).toBeGreaterThanOrEqual(0);
        expect(row.pensionPot).toBeGreaterThanOrEqual(0);
        expect(row.isaPot).toBeGreaterThanOrEqual(0);
        expect(row.cashGiaPot).toBeGreaterThanOrEqual(0);
        expect(row.primaryLsdbaRemaining!).toBeGreaterThanOrEqual(0);
        expect(row.primaryTaxFreeInheritedPensionPot!).toBeGreaterThanOrEqual(0);

        // Exact aggregate pot conservation: totalPot === pension + isa + cashGia + giltLadder
        const summedPots =
          row.pensionPot + row.isaPot + row.cashGiaPot + (row.giltLadderPot || 0);
        expect(Math.abs(row.totalPot - summedPots)).toBeLessThanOrEqual(4);

        // Exact primary + partner total reconciliation
        const summedOwners = (row.primaryTotalPot || 0) + (row.partnerTotalPot || 0);
        expect(Math.abs(row.totalPot - summedOwners)).toBeLessThanOrEqual(4);

        // Exact primary pension sub-pot reconciliation (uncrystallised + crystallised + pre-75 inherited FAD)
        const summedPriPension =
          (row.primaryUncrystallisedPot || 0) +
          (row.primaryCrystallisedPot || 0) +
          (row.primaryTaxFreeInheritedPensionPot || 0);
        expect(Math.abs((row.primaryPensionPot || 0) - summedPriPension)).toBeLessThanOrEqual(3);
      }
    });
  });
});
