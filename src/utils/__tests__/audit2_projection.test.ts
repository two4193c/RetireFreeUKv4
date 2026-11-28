import { describe, it, expect } from 'vitest';
import { generateProjections } from '../projectionEngine';
import { DEFAULT_PROFILE, ZERO_POTS } from '../defaultData';
import { UserProfile, InvestmentPots } from '../../types';

const makeProfile = (overrides: Partial<UserProfile> = {}): UserProfile => ({
  ...DEFAULT_PROFILE,
  currentAge: 50,
  dateOfBirth: `${new Date().getFullYear() - 50}-06-15`,
  targetRetirementAge: 60,
  lifeExpectancyAge: 90,
  expectedInflationRate: 2.5,
  expectedInvestmentReturn: 0,
  postRetirementReturn: 0,
  includeStatePension: false,
  grossAnnualSalary: 60000,
  targetRetirementIncomeAnnual: 30000,
  drawdownStrategy: 'isa_first',
  takeLumpSumAtStart: false,
  crystallisationMode: 'ufpls',
  isCouplePlanning: false,
  dbPensions: [],
  fixedIncomeStreams: [],
  oneOffContributions: [],
  potTransfers: [],
  decumulationLifeEvents: [],
  crystallisationTranches: [],
  annuityTranches: [],
  ...overrides,
});

const makePots = (overrides: Partial<InvestmentPots> = {}): InvestmentPots => ({
  ...ZERO_POTS,
  ...overrides,
});

describe('Audit 2 Remediation — projectionEngine', () => {
  const currentYear = new Date().getFullYear();

  describe('CRIT-05 & H17: ISA Limit Enforcement', () => {
    it('caps one-off ISA contribution at remaining £20k allowance and routes overflow to GIA without phantom wealth', () => {
      const profile = makeProfile({
        currentAge: 45,
        targetRetirementAge: 60,
        expectedInvestmentReturn: 0,
        oneOffContributions: [
          {
            id: 'oneoff-isa',
            name: 'Big ISA Deposit',
            targetPot: 'stocks_and_shares_isa',
            frequency: 'one_off',
            grossAmount: 30000,
            date: `${currentYear}-06-01`,
            enabled: true,
          },
        ],
      });
      // Regular ISA contrib = £500/mo = £6,000/yr -> remaining ISA allowance = £14,000
      const pots = makePots({
        stocksAndSharesIsaMonthlyContribution: 500,
      });

      const proj = generateProjections(profile, pots, undefined, 47);
      const yr0 = proj[0];

      // Regular £6k + capped £14k = £20k in ISA; £16k overflow to GIA
      expect(yr0.stocksAndSharesIsaPot).toBe(20000);
      expect(yr0.giaPot).toBe(16000);
      // Total wealth = £6k regular + £30k one-off = £36k (no phantom wealth!)
      expect(yr0.totalPot).toBe(36000);
    });

    it('caps GIA -> S&S ISA PotTransfer at remaining £20k allowance and leaves excess in GIA (no phantom wealth)', () => {
      const profile = makeProfile({
        currentAge: 45,
        targetRetirementAge: 60,
        expectedInvestmentReturn: 0,
        potTransfers: [
          {
            id: 'gia-to-isa',
            name: 'Bed & ISA',
            sourcePot: 'gia',
            destinationPot: 'stocks_and_shares_isa',
            amount: 50000,
            transferAge: 45,
            enabled: true,
          },
        ],
      });
      const pots = makePots({
        giaBalance: 100000,
      });

      const proj = generateProjections(profile, pots, undefined, 47);
      const yr0 = proj[0];

      expect(yr0.stocksAndSharesIsaPot).toBe(20000);
      expect(yr0.giaPot).toBe(80000);
      expect(yr0.totalPot).toBe(100000);
    });

    it('allows ISA-to-ISA transfers without consuming the £20k annual ISA allowance', () => {
      const profile = makeProfile({
        currentAge: 45,
        targetRetirementAge: 60,
        expectedInvestmentReturn: 0,
        potTransfers: [
          {
            id: 'cash-isa-to-ss-isa',
            name: 'ISA Wrapper Transfer',
            sourcePot: 'cash_isa',
            destinationPot: 'stocks_and_shares_isa',
            amount: 40000,
            transferAge: 45,
            enabled: true,
          },
        ],
      });
      const pots = makePots({
        cashIsaBalance: 40000,
        stocksAndSharesIsaMonthlyContribution: 1000, // £12k/yr regular
      });

      const proj = generateProjections(profile, pots, undefined, 47);
      const yr0 = proj[0];

      expect(yr0.cashIsaPot).toBe(0);
      expect(yr0.stocksAndSharesIsaPot).toBe(52000);
      expect(yr0.giaPot).toBe(0);
    });

    it('enforces £20k ISA limit on post-retirement PCLS, downsizing, life-event income, and surplus reinvestment', () => {
      // 1. Upfront PCLS routed to S&S ISA -> £20k to ISA, rest to GIA
      const pclsProfile = makeProfile({
        currentAge: 60,
        targetRetirementAge: 60,
        pensionAccessAge: 57,
        crystallisationMode: 'upfront',
        takeLumpSumAtStart: true,
        pclsLumpSumPercent: 25,
        lumpSumTargetPot: 'stocks_and_shares_isa',
        targetRetirementIncomeAnnual: 0,
      });
      const pclsProj = generateProjections(pclsProfile, makePots({ workplacePensionBalance: 400000 }), undefined, 62);
      // 25% of £400k = £100k PCLS -> £20k to S&S ISA, £80k overflow to GIA
      expect(pclsProj[0].stocksAndSharesIsaPot).toBe(20000);
      expect(pclsProj[0].giaPot).toBe(80000);

      // 2. Downsizing routed to Cash ISA -> £20k to Cash ISA, overflow to Cash Savings
      const downsizeProfile = makeProfile({
        currentAge: 65,
        targetRetirementAge: 60,
        targetRetirementIncomeAnnual: 0,
        propertyDownsizePlan: {
          enabled: true,
          currentPropertyValue: 500000,
          expectedAnnualGrowthRate: 0,
          downsizeAge: 65,
          targetNewPropertyCostToday: 300000,
          sellingCostsPercent: 0,
          stampDutySecondHomeSurcharge: false,
          destinationPot: 'cash_isa',
        },
      });
      const downsizeProj = generateProjections(downsizeProfile, makePots(), undefined, 67);
      expect(downsizeProj[0].cashIsaPot).toBe(20000);
      expect(downsizeProj[0].cashSavingsPot).toBeGreaterThan(150000);

      // 3. Surplus reinvestment routed to S&S ISA -> £20k cap, overflow to GIA
      const surplusProfile = makeProfile({
        currentAge: 65,
        targetRetirementAge: 60,
        targetRetirementIncomeAnnual: 10000,
        reinvestDestinationPot: 'isa',
        fixedIncomeStreams: [
          {
            id: 'tf',
            name: 'Tax-Free Stream',
            type: 'tax_free',
            annualAmount: 60000,
            startAge: 65,
            inflationLinked: false,
            enabled: true,
          },
        ],
      });
      const surplusProj = generateProjections(surplusProfile, makePots(), undefined, 67);
      // £50k excess -> £20k into S&S ISA, £30k overflow into GIA
      expect(surplusProj[0].stocksAndSharesIsaPot).toBe(20000);
      expect(surplusProj[0].giaPot).toBe(30000);
    });
  });

  describe('CRIT-06: PotTransfer Integrity, SIPP Relief & LISA Age Cutoff', () => {
    it('blocks pension -> non-pension transfer before NMPA and deducts crystallised first when allowed', () => {
      const blockedProfile = makeProfile({
        currentAge: 50,
        targetRetirementAge: 60,
        pensionAccessAge: 57,
        potTransfers: [
          {
            id: 'early-pension-out',
            name: 'Early Pension Out',
            sourcePot: 'sipp',
            destinationPot: 'gia',
            amount: 20000,
            transferAge: 50,
            enabled: true,
          },
        ],
      });
      const blockedProj = generateProjections(blockedProfile, makePots({ sippBalance: 100000 }), undefined, 52);
      expect(blockedProj[0].pensionPot).toBe(100000);
      expect(blockedProj[0].giaPot).toBe(0);

      // Allowed at age 58 after upfront crystallisation
      const allowedProfile = makeProfile({
        currentAge: 58,
        targetRetirementAge: 60,
        pensionAccessAge: 57,
        crystallisationMode: 'upfront',
        takeLumpSumAtStart: true,
        pclsLumpSumPercent: 25,
        lumpSumTargetPot: 'cash_savings',
        potTransfers: [
          {
            id: 'cryst-transfer',
            name: 'Post-NMPA Transfer',
            sourcePot: 'sipp',
            destinationPot: 'gia',
            amount: 50000,
            transferAge: 58,
            enabled: true,
          },
        ],
      });
      const allowedProj = generateProjections(allowedProfile, makePots({ sippBalance: 200000 }), undefined, 60);
      // Upfront PCLS = £50k to cash_savings, £150k left in crystallised pot, then £50k transferred to GIA -> £100k crystallised left
      expect(allowedProj[0].primaryCrystallisedPot).toBe(100000);
      expect(allowedProj[0].primaryUncrystallisedPot).toBe(0);
      expect(allowedProj[0].pensionPot).toBe(100000);
      expect(allowedProj[0].giaPot).toBe(50000);
    });

    it('denies +25% SIPP tax relief on pension-to-pension transfers, at age >= 75, and above £2,880 net when retired', () => {
      // 1. Pension -> SIPP consolidation: no +25% relief
      const p2pProfile = makeProfile({
        currentAge: 50,
        targetRetirementAge: 60,
        potTransfers: [
          {
            id: 'wp-to-sipp',
            name: 'Consolidate',
            sourcePot: 'workplace_pension',
            destinationPot: 'sipp',
            amount: 50000,
            transferAge: 50,
            enabled: true,
          },
        ],
      });
      const p2pProj = generateProjections(p2pProfile, makePots({ workplacePensionBalance: 50000 }), undefined, 52);
      expect(p2pProj[0].pensionPot).toBe(50000);

      // 2. Age >= 75: no +25% relief on GIA -> SIPP transfer
      const age75Profile = makeProfile({
        currentAge: 75,
        targetRetirementAge: 65,
        targetRetirementIncomeAnnual: 0,
        potTransfers: [
          {
            id: 'gia-to-sipp-75',
            name: 'Late SIPP',
            sourcePot: 'gia',
            destinationPot: 'sipp',
            amount: 10000,
            transferAge: 75,
            enabled: true,
          },
        ],
      });
      const age75Proj = generateProjections(age75Profile, makePots({ giaBalance: 10000 }), undefined, 77);
      expect(age75Proj[0].pensionPot).toBe(10000);

      // 3. Retired under 75: relief capped at £2,880 net (£720 relief)
      const retiredProfile = makeProfile({
        currentAge: 62,
        targetRetirementAge: 60,
        targetRetirementIncomeAnnual: 0,
        potTransfers: [
          {
            id: 'gia-to-sipp-ret',
            name: 'Retired SIPP',
            sourcePot: 'gia',
            destinationPot: 'sipp',
            amount: 10000,
            transferAge: 62,
            enabled: true,
          },
        ],
      });
      const retiredProj = generateProjections(retiredProfile, makePots({ giaBalance: 10000 }), undefined, 64);
      expect(retiredProj[0].pensionPot).toBe(10720); // 10000 + 2880 * 0.25
    });

    it('enforces age < 50 cutoff on one-off LISA contributions and bonuses', () => {
      const profile = makeProfile({
        currentAge: 50,
        targetRetirementAge: 60,
        oneOffContributions: [
          {
            id: 'late-lisa',
            name: 'Late LISA',
            targetPot: 'lisa',
            frequency: 'one_off',
            grossAmount: 4000,
            date: `${currentYear}-06-01`,
            enabled: true,
          },
        ],
      });
      const proj = generateProjections(profile, makePots(), undefined, 52);
      expect(proj[0].lisaPot).toBe(0);
      // Overflow routed to GIA without £1,000 bonus
      expect(proj[0].giaPot).toBe(4000);
    });
  });

  describe('CRIT-10: Flat Nominal Accumulation & One-Off inflationLinked', () => {
    it('inflates one-off contributions ONLY when inflationLinked === true', () => {
      const targetYear = currentYear + 5;
      const profile = makeProfile({
        currentAge: 45,
        targetRetirementAge: 60,
        expectedInflationRate: 10,
        expectedInvestmentReturn: 0,
        oneOffContributions: [
          {
            id: 'uninflated',
            name: 'Uninflated Bonus',
            targetPot: 'gia',
            frequency: 'one_off',
            grossAmount: 10000,
            date: `${targetYear}-06-01`,
            enabled: true,
          },
          {
            id: 'inflated',
            name: 'Inflated Bonus',
            targetPot: 'cash_savings',
            frequency: 'one_off',
            grossAmount: 10000,
            date: `${targetYear}-06-01`,
            inflationLinked: true,
            enabled: true,
          },
        ],
      });
      const proj = generateProjections(profile, makePots(), undefined, 52);
      const yr5 = proj.find((p) => p.age === 50)!;
      expect(yr5.giaPot).toBe(10000);
      expect(yr5.cashSavingsPot).toBe(Math.round(10000 * Math.pow(1.1, 5)));
    });
  });

  describe('CRIT-12: Async Couples & NMPA Enforcement', () => {
    it('credits working Partner take-home salary, tax, NI, and contributions while Primary is retired', () => {
      const profile = makeProfile({
        currentAge: 60,
        targetRetirementAge: 60,
        isCouplePlanning: true,
        partnerCurrentAge: 55,
        partnerTargetRetirementAge: 60,
        partnerGrossAnnualSalary: 50000,
        targetRetirementIncomeAnnual: 30000,
        partnerPots: makePots({
          workplacePensionMonthlyEmployee: 5,
          workplacePensionMonthlyEmployeeType: 'percent',
          employerMatchPercentage: 5,
        }),
      });
      const pots = makePots({ stocksAndSharesIsaBalance: 200000 });
      const proj = generateProjections(profile, pots, undefined, 63);
      const yr0 = proj[0];

      // Working Partner earns ~£37k+ net take-home, covering £30k spend -> Primary ISA should NOT be drawn!
      expect(yr0.isaDrawdown).toBe(0);
      expect(yr0.incomeRequirementMet).toBe(true);
      expect(yr0.partnerTaxPaid).toBeGreaterThan(5000);
      expect(yr0.totalTaxPaid).toBeGreaterThanOrEqual(yr0.partnerTaxPaid!);
      expect(yr0.annualContributionTotal).toBeGreaterThan(0);
      expect(yr0.annualTaxReliefTotal).toBeGreaterThan(0);
    });

    it('blocks phased crystallisation tranches before NMPA and does not unlock uncrystallised pot via inherited crystallised pot', () => {
      // 1. Phased tranche at age 52 with NMPA 57 must not execute
      const trancheProfile = makeProfile({
        currentAge: 52,
        targetRetirementAge: 52,
        pensionAccessAge: 57,
        crystallisationMode: 'phased_tranches',
        crystallisationTranches: [
          {
            id: 'early-tranche',
            age: 52,
            amount: 50000,
            pclsPercent: 25,
            targetPot: 'cash_savings',
            enabled: true,
          },
        ],
        targetRetirementIncomeAnnual: 10000,
      });
      const trancheProj = generateProjections(trancheProfile, makePots({ workplacePensionBalance: 200000 }), undefined, 58);
      expect(trancheProj[0].canAccessPension).toBe(false);
      expect(trancheProj[0].primaryCrystallisedThisYear).toBe(0);
      expect(trancheProj[0].pensionDrawdown).toBe(0);

      // 2. Partner dies when Primary is 52 (< NMPA 57): Primary inherits partner's £20k into primaryCrystallisedPot
      // Primary can draw the £20k inherited crystallised pot, but CANNOT touch Primary's own £200k uncrystallised pot!
      const inheritProfile = makeProfile({
        currentAge: 52,
        targetRetirementAge: 52,
        pensionAccessAge: 57,
        isCouplePlanning: true,
        partnerCurrentAge: 65,
        partnerLifeExpectancyAge: 65, // Partner dies at year 0
        partnerTargetRetirementAge: 60,
        targetRetirementIncomeAnnual: 50000,
        drawdownStrategy: 'pension_first',
        partnerPots: makePots({ workplacePensionBalance: 20000 }),
      });
      const inheritProj = generateProjections(inheritProfile, makePots({ workplacePensionBalance: 200000 }), undefined, 54);
      expect(inheritProj[0].canAccessPension).toBe(false);
      expect(inheritProj[0].primaryUncrystallisedPot).toBe(200000);
      expect(inheritProj[0].primaryCrystallisedPot).toBe(0);
      expect(inheritProj[0].pensionDrawdown).toBe(20000);
    });

    it('does not draw from SIPP life-event expense before NMPA and waterfalls to liquid pots if allowed', () => {
      const profile = makeProfile({
        currentAge: 52,
        targetRetirementAge: 52,
        pensionAccessAge: 57,
        targetRetirementIncomeAnnual: 0,
        decumulationLifeEvents: [
          {
            id: 'car',
            name: 'New Car',
            type: 'expense',
            amount: 15000,
            age: 52,
            targetPot: 'sipp',
            inflationLinked: false,
            allowWaterfall: true,
            enabled: true,
          },
        ],
      });
      const proj = generateProjections(
        profile,
        makePots({ sippBalance: 100000, cashSavingsBalance: 20000 }),
        undefined,
        54
      );
      expect(proj[0].pensionPot).toBe(100000);
      expect(proj[0].cashSavingsPot).toBe(5000);
    });
  });

  describe('H8: Gilt Ladder Funding Scaling & NMPA Guard', () => {
    it('pays £0 when funding pot is £0 and blocks pension-funded ladder before NMPA', () => {
      const unfundedProfile = makeProfile({
        currentAge: 60,
        targetRetirementAge: 60,
        targetRetirementIncomeAnnual: 0,
        giltLadderConfig: {
          enabled: true,
          purchaseAge: 60,
          startAge: 61,
          durationYears: 3,
          targetAnnualIncome: 20000,
          fundingSource: 'gia',
        },
      });
      const unfundedProj = generateProjections(unfundedProfile, makePots({ giaBalance: 0 }), undefined, 65);
      expect(unfundedProj[0].giltLadderCapitalAllocated).toBe(0);
      expect(unfundedProj[0].giltLadderPot).toBe(0);
      expect(unfundedProj[1].giltLadderIncomeReceived).toBe(0);

      // Pension-funded before NMPA -> not purchased
      const lockedProfile = makeProfile({
        currentAge: 52,
        targetRetirementAge: 52,
        pensionAccessAge: 57,
        targetRetirementIncomeAnnual: 0,
        giltLadderConfig: {
          enabled: true,
          purchaseAge: 52,
          startAge: 53,
          durationYears: 3,
          targetAnnualIncome: 20000,
          fundingSource: 'pension',
        },
      });
      const lockedProj = generateProjections(lockedProfile, makePots({ workplacePensionBalance: 200000 }), undefined, 56);
      expect(lockedProj[0].giltLadderCapitalAllocated).toBe(0);
      expect(lockedProj[0].pensionPot).toBe(200000);
      expect(lockedProj[1].giltLadderIncomeReceived).toBe(0);
    });
  });

  describe('H9: DB Lump Sum Target Routing', () => {
    it('routes DB lump sums to cash_isa (with ISA cap) and spend_clear_debt (reducing drawdown needed)', () => {
      const cashIsaDbProfile = makeProfile({
        currentAge: 65,
        targetRetirementAge: 60,
        targetRetirementIncomeAnnual: 0,
        dbPensions: [
          {
            id: 'db1',
            name: 'DB Cash ISA',
            startAge: 65,
            annualIncome: 0,
            taxFreeLumpSum: 35000,
            targetPot: 'cash_isa',
            inflationLinked: false,
            enabled: true,
          },
        ],
      });
      const proj1 = generateProjections(cashIsaDbProfile, makePots(), undefined, 67);
      expect(proj1[0].cashIsaPot).toBe(20000);
      expect(proj1[0].cashSavingsPot).toBe(15000);

      const spendDbProfile = makeProfile({
        currentAge: 65,
        targetRetirementAge: 60,
        targetRetirementIncomeAnnual: 25000,
        dbPensions: [
          {
            id: 'db2',
            name: 'DB Spend',
            startAge: 65,
            annualIncome: 0,
            taxFreeLumpSum: 25000,
            targetPot: 'spend_clear_debt',
            inflationLinked: false,
            enabled: true,
          },
        ],
      });
      const proj2 = generateProjections(spendDbProfile, makePots({ stocksAndSharesIsaBalance: 100000 }), undefined, 67);
      // £25k DB spend_clear_debt covers the £25k target -> £0 ISA drawn!
      expect(proj2[0].isaDrawdown).toBe(0);
      expect(proj2[0].incomeRequirementMet).toBe(true);
    });
  });

  describe('H11: Dynamic Spending Guardrails (Guyton-Klinger)', () => {
    it('cuts spending when net withdrawal rate breaches upper guardrail and respects essential floor', () => {
      const profile = makeProfile({
        currentAge: 65,
        targetRetirementAge: 65,
        expectedInflationRate: 0,
        postRetirementReturn: 0,
        targetRetirementIncomeAnnual: 40000,
        essentialRetirementIncomeAnnual: 25000,
        dynamicSpendingRules: {
          enabled: true,
          capitalPreservationThresholdPercent: 10,
          capitalPreservationCutPercent: 15,
          prosperityThresholdPercent: 20,
          prosperityIncreasePercent: 10,
          skipInflationOnNegativeReturn: false,
          suspendCutsInLateRetirement: false,
        },
      });
      // Starting wealth = £200k, initial WR = 20%. Year 1 wealth drops to £160k -> WR = 25% (> 22% trigger) -> 15% cut to £34k
      const proj = generateProjections(profile, makePots({ stocksAndSharesIsaBalance: 200000 }), undefined, 70);
      expect(proj[0].targetRetirementIncome).toBe(40000);
      expect(proj[1].targetRetirementIncome).toBe(34000);
      // Never drops below essential floor £25,000
      for (const row of proj) {
        expect(row.targetRetirementIncome).toBeGreaterThanOrEqual(25000);
      }
    });
  });

  describe('H12 & Medium Fixes', () => {
    it('coerces NaN / empty-string numeric profile fields safely', () => {
      const dirtyProfile = makeProfile({
        currentAge: Number.NaN,
        targetRetirementAge: '' as unknown as number,
        expectedInflationRate: Number.NaN,
        expectedInvestmentReturn: '' as unknown as number,
      });
      const proj = generateProjections(dirtyProfile, makePots({ stocksAndSharesIsaBalance: 50000 }), undefined, 65);
      expect(proj.length).toBeGreaterThan(0);
      expect(Number.isFinite(proj[0].totalPot)).toBe(true);
      expect(Number.isFinite(proj[0].age)).toBe(true);
    });

    it('preserves negative net returns in getGrowth when fees exceed gross return', () => {
      const profile = makeProfile({
        currentAge: 45,
        targetRetirementAge: 60,
        expectedInvestmentReturn: 0.5,
        investmentFees: {
          enabled: true,
          platformFeePercent: 1.0,
          fundFeePercent: 1.5,
          advisorFeePercent: 0,
        },
      });
      // Net return = 0.5% - 2.5% = -2.0% -> £100k should shrink to £98k
      const proj = generateProjections(profile, makePots({ stocksAndSharesIsaBalance: 100000 }), undefined, 47);
      expect(proj[0].stocksAndSharesIsaPot).toBeLessThan(100000);
      expect(proj[0].estimatedPotGrowth).toBeLessThan(0);
    });

    it('drains S&S/Cash ISA before LISA when age < 60 and applies 25% LISA withdrawal penalty', () => {
      const profile = makeProfile({
        currentAge: 55,
        targetRetirementAge: 55,
        targetRetirementIncomeAnnual: 16000,
        drawdownStrategy: 'isa_first',
      });
      // £10k S&S ISA + £10k LISA. To get £16k net: £10k from S&S ISA + £6k net from LISA (= £8k gross from LISA, leaving £2k LISA!)
      const proj = generateProjections(
        profile,
        makePots({ stocksAndSharesIsaBalance: 10000, lisaBalance: 10000 }),
        undefined,
        57
      );
      expect(proj[0].stocksAndSharesIsaPot).toBe(0);
      expect(proj[0].lisaPot).toBe(2000);
      expect(proj[0].isaDrawdown).toBe(16000);
    });

    it('keeps primaryNetRetirementIncome + partnerNetRetirementIncome consistent with netRetirementIncome when savings tax applies', () => {
      const profile = makeProfile({
        currentAge: 65,
        targetRetirementAge: 60,
        postRetirementReturn: 5,
        targetRetirementIncomeAnnual: 30000,
        dbPensions: [
          {
            id: 'db-taxable',
            name: 'Taxable DB',
            startAge: 60,
            annualIncome: 25000,
            taxFreeLumpSum: 0,
            inflationLinked: false,
            enabled: true,
          },
        ],
        potReturnOverrides: {
          enabled: true,
          workplacePensionReturn: 5,
          sippReturn: 5,
          stocksAndSharesIsaReturn: 5,
          cashIsaReturn: 4,
          lisaReturn: 5,
          giaReturn: 5,
          cashSavingsReturn: 5,
        },
      });
      const proj = generateProjections(profile, makePots({ cashSavingsBalance: 200000 }), undefined, 67);
      expect(proj[0].savingsInterestTax).toBeGreaterThan(0);
      expect(Math.abs((proj[0].primaryNetRetirementIncome || 0) - proj[0].netRetirementIncome)).toBeLessThanOrEqual(1);
    });

    it('does not raid younger Partner locked pension for mortgage payoff fallback', () => {
      const profile = makeProfile({
        currentAge: 60,
        targetRetirementAge: 60,
        pensionAccessAge: 57,
        isCouplePlanning: true,
        partnerCurrentAge: 50,
        partnerTargetRetirementAge: 60,
        partnerPensionAccessAge: 57,
        targetRetirementIncomeAnnual: 0,
        partnerPots: makePots({ workplacePensionBalance: 100000 }),
        mortgage: {
          enabled: true,
          propertyName: 'Home',
          propertyValue: 400000,
          currentBalance: 80000,
          interestRatePercent: 4,
          remainingTermYears: 10,
          repaymentType: 'repayment',
          regularMonthlyOverpayment: 0,
          payoffAtRetirement: true,
          payoffSourcePot: 'pension_lump_sum',
          deductFromRetirementIncome: false,
        },
      });
      const proj = generateProjections(profile, makePots({ workplacePensionBalance: 30000 }), undefined, 62);
      // Primary's £30k pension can be used, but Partner's £100k locked pension (age 50 < 57) must remain untouched!
      expect(proj[0].partnerPensionPot).toBe(100000);
    });

    it('preserves joint-life partner annuity on partner death while terminating single-life partner annuity', () => {
      const baseCouple: Partial<UserProfile> = {
        currentAge: 60,
        targetRetirementAge: 60,
        pensionAccessAge: 57,
        isCouplePlanning: true,
        partnerCurrentAge: 60,
        partnerTargetRetirementAge: 60,
        partnerPensionAccessAge: 57,
        partnerLifeExpectancyAge: 62, // Partner dies at age 62
        incomeProductOption: 'flexi_drawdown',
        partnerIncomeProductOption: 'annuity',
        partnerAnnuityPurchaseAge: 60,
        partnerAnnuityRatePercent: 5,
        targetRetirementIncomeAnnual: 0,
        partnerPots: makePots({ workplacePensionBalance: 200000 }),
      };

      const jointProj = generateProjections(
        makeProfile({ ...baseCouple, partnerAnnuityType: 'level_joint' }),
        makePots(),
        undefined,
        64
      );
      const singleProj = generateProjections(
        makeProfile({ ...baseCouple, partnerAnnuityType: 'level_single' }),
        makePots(),
        undefined,
        64
      );

      // At age 62 (after partner death), joint-life continues paying primary; single-life stops!
      const jointAt62 = jointProj.find((p) => p.age === 62)!;
      const singleAt62 = singleProj.find((p) => p.age === 62)!;
      expect(jointAt62.annuityIncomeReceived).toBeGreaterThan(0);
      expect(jointAt62.primaryAnnuityIncomeReceived).toBeGreaterThan(0);
      expect(singleAt62.annuityIncomeReceived).toBe(0);
    });
  });
});
