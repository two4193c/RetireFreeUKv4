import { describe, it, expect } from 'vitest';
import { runMonteCarloSimulation, calculateCashBufferRequiredDetails } from './monteCarloEngine';
import { runHistoricModelingSimulation } from './historicModelingEngine';
import { computePlanInsights } from './planInsightsEngine';
import { computeLiquidityRunway, computeSurvivorStressTests } from './planStressPlaybookEngine';
import { generateProjections } from './projectionEngine';
import { calculateUKTax } from './ukTaxEngine';
import { DEFAULT_PROFILE, DEFAULT_POTS, DEFAULT_PARTNER_POTS, ZERO_POTS } from './defaultData';
import { CLASS3_NI_ANNUAL_RATE, LSDBA_STANDARD_LIMIT } from '../config/ukTaxRates';
import { UserProfile, InvestmentPots, YearProjection } from '../types';

const zeroVolParams = {
  numSimulations: 10,
  accumulationVolatility: 0,
  decumulationVolatility: 0,
  marketScenario: 'standard' as const,
  iterationSeed: 42,
};

const emptyTax = {
  primaryTotalTax: 0,
  primaryNetIncome: 0,
  partnerTotalTax: 0,
  partnerNetIncome: 0,
} as any;

describe('Workstream 3: IFA Stochastic Parity, Triple Lock, LISA, PIP, LSDBA & Essential Floor', () => {
  describe('P0-1: tax_optimizer 5-step decumulation order parity across Deterministic, MC, and Historic', () => {
    it('draws 0% PA + 20% Basic Rate pension first (preserving Cash/GIA and ISA) when need fits inside Basic Rate', () => {
      const profile: UserProfile = {
        ...DEFAULT_PROFILE,
        currentAge: 60,
        targetRetirementAge: 60,
        lifeExpectancyAge: 65,
        targetRetirementIncomeAnnual: 35000, // Above PA (£16,760 UFPLS) but inside 20% Basic Rate ceiling
        includeStatePension: false,
        expectedInflationRate: 0,
        adjustForInflation: false,
        expectedInvestmentReturn: 0,
        postRetirementReturn: 0,
        potReturnOverrides: {
          ...DEFAULT_PROFILE.potReturnOverrides!,
          enabled: true,
          workplacePensionReturn: 0,
          sippReturn: 0,
          stocksAndSharesIsaReturn: 0,
          cashSavingsReturn: 0,
          cashIsaReturn: 0,
          lisaReturn: 0,
          giaReturn: 0,
        },
        drawdownStrategy: 'tax_optimizer',
        crystallisationMode: 'ufpls',
        takeLumpSumAtStart: false,
        reinvestExcessDrawdown: false,
        annuityExcessReinvestOption: 'none',
      };
      const pots: InvestmentPots = {
        ...ZERO_POTS,
        workplacePensionBalance: 400000,
        cashSavingsBalance: 60000,
        stocksAndSharesIsaBalance: 80000,
      };
      const tax = calculateUKTax(profile, pots);

      // Deterministic projection
      const detProj = generateProjections(profile, pots, tax);
      const det60 = detProj.find((r) => r.age === 60)!;

      // Monte Carlo (0% vol, 0% return)
      const mcRes = runMonteCarloSimulation(profile, pots, tax, { ...zeroVolParams, maxAge: 62 });
      const mc60 = mcRes.agePercentiles.find((r) => r.age === 60)!;

      // Historic (100% cash allocation to keep returns minimal and clear)
      const histRes = runHistoricModelingSimulation(profile, pots, emptyTax, 62, {
        equityPercent: 0,
        bondPercent: 0,
        cashPercent: 100,
      });
      const hist60 = histRes.runResults[0].trajectory[0];

      // All three engines preserve 100% of Cash/GIA and ISA at age 60 while drawing ~£38.2k gross pension inside 20% Basic Rate
      expect(det60.isaDrawdown).toBe(0);
      expect(det60.cashDrawdown).toBe(0);

      expect(mc60.p50IsaPot).toBe(80000);
      expect(mc60.p50CashGiaPot).toBe(60000);
      expect(mc60.p50PensionPot).toBeLessThan(365000);
      expect(mc60.p50PensionPot).toBeGreaterThan(358000);

      // Historic starts with 1950 cash return (~0.6%): ISA & Cash/GIA untouched, pension drawn ~£38.2k
      expect(hist60.isaPot).toBeGreaterThanOrEqual(80000);
      expect(hist60.cashGiaPot).toBeGreaterThanOrEqual(60000);
      expect(hist60.pensionPot).toBeLessThan(370000);
    });

    it('above Basic Rate ceiling: stops pension at 20% band, draws Cash/GIA BEFORE ISA, then ISA, then Higher Rate pension', () => {
      // Need £62,000 net at age 60 with 100% crystallised-style / UFPLS pension + £15k Cash + £100k ISA:
      // Wait: using crystallised-only (via upfront 0% PCLS? No, UFPLS max net at Basic Rate is:
      // Taxable £50,270 -> gross = £50,270 / 0.75 = £67,026.67, tax = £37,700 * 0.20 = £7,540 -> net = £59,486.67!
      // So £70,000 net exceeds Basic Rate net (£59,487) by ~£10,513 -> MUST draw Cash/GIA FIRST before touching ISA!
      const profile: UserProfile = {
        ...DEFAULT_PROFILE,
        currentAge: 60,
        targetRetirementAge: 60,
        lifeExpectancyAge: 62,
        targetRetirementIncomeAnnual: 70000,
        includeStatePension: false,
        expectedInflationRate: 0,
        adjustForInflation: false,
        expectedInvestmentReturn: 0,
        postRetirementReturn: 0,
        potReturnOverrides: {
          ...DEFAULT_PROFILE.potReturnOverrides!,
          enabled: true,
          workplacePensionReturn: 0,
          sippReturn: 0,
          stocksAndSharesIsaReturn: 0,
          cashSavingsReturn: 0,
          cashIsaReturn: 0,
          lisaReturn: 0,
          giaReturn: 0,
        },
        drawdownStrategy: 'tax_optimizer',
        crystallisationMode: 'ufpls',
        takeLumpSumAtStart: false,
        reinvestExcessDrawdown: false,
        annuityExcessReinvestOption: 'none',
      };
      const pots: InvestmentPots = {
        ...ZERO_POTS,
        workplacePensionBalance: 400000,
        cashSavingsBalance: 25000, // Should absorb the ~£10.5k overflow above Basic Rate BEFORE ISA!
        stocksAndSharesIsaBalance: 100000, // Should remain 100% intact!
      };
      const tax = calculateUKTax(profile, pots);

      const mcRes = runMonteCarloSimulation(profile, pots, tax, { ...zeroVolParams, maxAge: 61 });
      const mc60 = mcRes.agePercentiles.find((r) => r.age === 60)!;

      // Cash/GIA drawn (~£10.5k), ISA preserved at £100,000, pension stopped at Basic Rate (~£67,027 drawn -> ~£332,973 left)
      expect(mc60.p50IsaPot).toBe(100000);
      expect(mc60.p50CashGiaPot).toBeLessThan(16000);
      expect(mc60.p50CashGiaPot).toBeGreaterThan(12000);
      expect(mc60.p50PensionPot).toBeGreaterThan(330000);
      expect(mc60.p50PensionPot).toBeLessThan(336000);

      const histRes = runHistoricModelingSimulation(profile, pots, emptyTax, 61, {
        equityPercent: 0,
        bondPercent: 0,
        cashPercent: 100,
      });
      const hist60 = histRes.runResults[0].trajectory[0];
      expect(hist60.isaPot).toBeGreaterThanOrEqual(100000); // ISA untouched!
      expect(hist60.cashGiaPot).toBeLessThan(17000); // Cash drawn before ISA!
      expect(hist60.pensionPot).toBeGreaterThan(330000);
    });

    it('respects Scottish Intermediate Threshold for Scottish taxpayers in MC & Historic tax_optimizer', () => {
      // Scottish Intermediate ceiling = £12,570 PA + £31,092 = £43,662 taxable (vs rUK £50,270).
      // With 100% UFPLS pension, max gross at Scottish intermediate ceiling = 43,662 / 0.75 = £58,216
      // (vs rUK 50,270 / 0.75 = £67,027). So needing £56,000 net forces Scottish taxpayer into Cash/GIA
      // while rUK taxpayer still fits inside Basic Rate pension!
      const base: UserProfile = {
        ...DEFAULT_PROFILE,
        currentAge: 60,
        targetRetirementAge: 60,
        lifeExpectancyAge: 62,
        targetRetirementIncomeAnnual: 56000,
        includeStatePension: false,
        expectedInflationRate: 0,
        adjustForInflation: false,
        expectedInvestmentReturn: 0,
        postRetirementReturn: 0,
        potReturnOverrides: {
          ...DEFAULT_PROFILE.potReturnOverrides!,
          enabled: true,
          workplacePensionReturn: 0,
          sippReturn: 0,
          stocksAndSharesIsaReturn: 0,
          cashSavingsReturn: 0,
          cashIsaReturn: 0,
          lisaReturn: 0,
          giaReturn: 0,
        },
        drawdownStrategy: 'tax_optimizer',
        crystallisationMode: 'ufpls',
        takeLumpSumAtStart: false,
        reinvestExcessDrawdown: false,
        annuityExcessReinvestOption: 'none',
      };
      const pots: InvestmentPots = {
        ...ZERO_POTS,
        workplacePensionBalance: 400000,
        cashSavingsBalance: 30000,
        stocksAndSharesIsaBalance: 50000,
      };

      const rukMc = runMonteCarloSimulation(
        { ...base, taxRegion: 'england_ni_wales' },
        pots,
        calculateUKTax({ ...base, taxRegion: 'england_ni_wales' }, pots),
        { ...zeroVolParams, maxAge: 61 }
      );
      const scotMc = runMonteCarloSimulation(
        { ...base, taxRegion: 'scotland' },
        pots,
        calculateUKTax({ ...base, taxRegion: 'scotland' }, pots),
        { ...zeroVolParams, maxAge: 61 }
      );

      // rUK preserves £30k Cash (fits in £59.5k Basic Rate net), while Scotland caps pension at Intermediate ceiling and draws from Cash!
      expect(rukMc.agePercentiles.find((r) => r.age === 60)!.p50CashGiaPot).toBe(30000);
      expect(scotMc.agePercentiles.find((r) => r.age === 60)!.p50CashGiaPot).toBeLessThan(28000);
    });
  });

  describe('P1-3: State Pension Triple Lock vs CPI & Terminology', () => {
    it('Monte Carlo applies max(2.5%, CPI) when Triple Lock is ON and plain CPI (not frozen 1.0x) when OFF', () => {
      const baseLowInf: UserProfile = {
        ...DEFAULT_PROFILE,
        currentAge: 57,
        targetRetirementAge: 67,
        statePensionAge: 67,
        includeStatePension: true,
        qualifyingYears: 35,
        statePensionAmountAnnual: 12000,
        expectedInflationRate: 1.0, // Below 2.5% Triple Lock floor
        adjustForInflation: false,
        expectedInvestmentReturn: 0,
        postRetirementReturn: 0,
        targetRetirementIncomeAnnual: 30000,
      };
      const pots: InvestmentPots = { ...ZERO_POTS, cashSavingsBalance: 200000 };

      const cbTripleOn = calculateCashBufferRequiredDetails(
        { ...baseLowInf, enableTripleLock: true },
        pots,
        67,
        1
      );
      const cbTripleOff = calculateCashBufferRequiredDetails(
        { ...baseLowInf, enableTripleLock: false },
        pots,
        67,
        1
      );

      // 10 years at 2.5% floor = 12000 * 1.025^10 = £15,361 vs 10 years at 1.0% CPI = 12000 * 1.01^10 = £13,255 (NOT frozen £12,000!)
      expect(cbTripleOn.yearlyDetails[0].statePension).toBeCloseTo(15361, -1);
      expect(cbTripleOff.yearlyDetails[0].statePension).toBeCloseTo(13255, -1);
      expect(cbTripleOn.yearlyDetails[0].statePension).toBeGreaterThan(cbTripleOff.yearlyDetails[0].statePension);

      // Also verify inside runMonteCarloSimulation main loop (with 3% CPI, Triple Lock OFF still compounds at 3% CPI, not frozen)
      const mcHighCpiBase: UserProfile = {
        ...baseLowInf,
        currentAge: 67,
        targetRetirementAge: 67,
        expectedInflationRate: 1.0,
        targetRetirementIncomeAnnual: 25000,
        potReturnOverrides: {
          ...DEFAULT_PROFILE.potReturnOverrides!,
          enabled: true,
          workplacePensionReturn: 0,
          sippReturn: 0,
          stocksAndSharesIsaReturn: 0,
          cashSavingsReturn: 0,
          cashIsaReturn: 0,
          lisaReturn: 0,
          giaReturn: 0,
        },
      };
      const mcOn = runMonteCarloSimulation(
        { ...mcHighCpiBase, enableTripleLock: true },
        pots,
        calculateUKTax(mcHighCpiBase, pots),
        { ...zeroVolParams, maxAge: 80 }
      );
      const mcOff = runMonteCarloSimulation(
        { ...mcHighCpiBase, enableTripleLock: false },
        pots,
        calculateUKTax(mcHighCpiBase, pots),
        { ...zeroVolParams, maxAge: 80 }
      );
      // With 1% CPI, Triple Lock ON compounds SP at 2.5%/yr -> higher end pot than Triple Lock OFF (1%/yr CPI)
      expect(mcOn.medianEndPot).toBeGreaterThan(mcOff.medianEndPot + 5000);
    });

    it('Historic engine applies max(2.5%, hCPI) when Triple Lock is ON and actual hCPI when OFF', () => {
      const baseHist: UserProfile = {
        ...DEFAULT_PROFILE,
        currentAge: 67,
        targetRetirementAge: 67,
        statePensionAge: 67,
        includeStatePension: true,
        qualifyingYears: 35,
        statePensionAmountAnnual: 12000,
        targetRetirementIncomeAnnual: 25000,
      };
      const pots: InvestmentPots = { ...ZERO_POTS, cashSavingsBalance: 300000 };

      const histOn = runHistoricModelingSimulation(
        { ...baseHist, enableTripleLock: true },
        pots,
        emptyTax,
        82,
        { equityPercent: 0, bondPercent: 0, cashPercent: 100 }
      );
      const histOff = runHistoricModelingSimulation(
        { ...baseHist, enableTripleLock: false },
        pots,
        emptyTax,
        82,
        { equityPercent: 0, bondPercent: 0, cashPercent: 100 }
      );

      // Across 75 historical eras (including low-inflation eras where hCPI < 2.5%), Triple Lock ON must leave >= median nominal balance
      expect(histOn.medianFinalNominal).toBeGreaterThan(histOff.medianFinalNominal);
      // And in high-inflation 1970s (startYear 1973), Triple Lock OFF still tracks hCPI (so it stays solvent rather than collapsing from 0% frozen SP)
      const run1973Off = histOff.runResults.find((r) => r.startYear === 1973)!;
      expect(run1973Off).toBeDefined();
      expect(run1973Off.finalNominalBalance).toBeGreaterThan(0);
    });

    it('planInsightsEngine uses "Triple Lock" terminology and never "Double Lock"', () => {
      const profile: UserProfile = {
        ...DEFAULT_PROFILE,
        isCouplePlanning: true,
        includeStatePension: true,
        partnerIncludeStatePension: true,
        qualifyingYears: 35,
        partnerQualifyingYears: 35,
        partnerPots: DEFAULT_PARTNER_POTS,
      };
      const tax = calculateUKTax(profile, DEFAULT_POTS);
      const proj = generateProjections(profile, DEFAULT_POTS, tax);
      const insights = computePlanInsights(profile, DEFAULT_POTS, proj, tax);

      const allText = [
        insights.executiveSummary,
        ...insights.milestones.map((m) => `${m.title} ${m.summary} ${m.detail}`),
        ...insights.opportunities.map((o) => `${o.title} ${o.observation} ${o.actionableStep} ${o.projectedBenefit}`),
      ].join(' ');

      expect(allText.toLowerCase()).not.toContain('double-lock');
      expect(allText.toLowerCase()).not.toContain('double lock');
      expect(allText.toLowerCase()).toContain('triple-lock');
    });
  });

  describe('P1-7: LISA 25% early-withdrawal penalty before age 60 in MC & Historic', () => {
    it('Monte Carlo enforces 25% HMRC penalty on LISA draws before age 60 and penalty-free at age 60+', () => {
      const makeProfile = (age: number): UserProfile => ({
        ...DEFAULT_PROFILE,
        currentAge: age,
        targetRetirementAge: age,
        lifeExpectancyAge: age + 2,
        targetRetirementIncomeAnnual: 30000,
        includeStatePension: false,
        expectedInflationRate: 0,
        adjustForInflation: false,
        expectedInvestmentReturn: 0,
        postRetirementReturn: 0,
        drawdownStrategy: 'isa_first',
      });
      // £40,000 LISA only: at age 55, £30,000 net requires £40,000 gross (£10k penalty -> £0 left);
      // at age 60, £30,000 net requires £30,000 gross (£0 penalty -> £10k left)!
      const lisaOnlyPots: InvestmentPots = {
        ...ZERO_POTS,
        lisaBalance: 40000,
      };

      const prof55 = makeProfile(55);
      const res55 = runMonteCarloSimulation(prof55, lisaOnlyPots, calculateUKTax(prof55, lisaOnlyPots), {
        ...zeroVolParams,
        maxAge: 56,
      });
      const row55 = res55.agePercentiles.find((r) => r.age === 55)!;
      expect(row55.p50IsaPot).toBe(0);

      const prof60 = makeProfile(60);
      const res60 = runMonteCarloSimulation(prof60, lisaOnlyPots, calculateUKTax(prof60, lisaOnlyPots), {
        ...zeroVolParams,
        maxAge: 61,
      });
      const row60 = res60.agePercentiles.find((r) => r.age === 60)!;
      expect(row60.p50IsaPot).toBe(10000);

      // £36,000 LISA needing £18,000/yr over 2 years:
      // At age 55..56, 25% penalty reduces £36,000 LISA to £27,000 net -> fails (0% success);
      // At age 60..61, penalty-free £36,000 covers both years -> succeeds (100% success)!
      const twoYrLisaPots: InvestmentPots = { ...ZERO_POTS, lisaBalance: 36000 };
      const p55Fail: UserProfile = { ...prof55, targetRetirementIncomeAnnual: 18000 };
      const p60Pass: UserProfile = { ...prof60, targetRetirementIncomeAnnual: 18000 };
      const res55Fail = runMonteCarloSimulation(p55Fail, twoYrLisaPots, calculateUKTax(p55Fail, twoYrLisaPots), {
        ...zeroVolParams,
        maxAge: 56,
      });
      const res60Pass = runMonteCarloSimulation(p60Pass, twoYrLisaPots, calculateUKTax(p60Pass, twoYrLisaPots), {
        ...zeroVolParams,
        maxAge: 61,
      });
      expect(res55Fail.successRate).toBe(0);
      expect(res60Pass.successRate).toBe(100);
    });

    it('Historic engine enforces 25% HMRC penalty on LISA draws before age 60 and penalty-free at age 60+', () => {
      const makeProfile = (age: number): UserProfile => ({
        ...DEFAULT_PROFILE,
        currentAge: age,
        targetRetirementAge: age,
        targetRetirementIncomeAnnual: 30000,
        includeStatePension: false,
        drawdownStrategy: 'isa_first',
      });
      const lisaOnlyPots: InvestmentPots = { ...ZERO_POTS, lisaBalance: 40000 };

      const hist55 = runHistoricModelingSimulation(makeProfile(55), lisaOnlyPots, emptyTax, 56, {
        equityPercent: 0,
        bondPercent: 0,
        cashPercent: 100,
      });
      const hist60 = runHistoricModelingSimulation(makeProfile(60), lisaOnlyPots, emptyTax, 61, {
        equityPercent: 0,
        bondPercent: 0,
        cashPercent: 100,
      });

      // Age 55 draws ~£40,000 gross (25% penalty) leaving ~£240 (1yr 0.6% return on £40k - £40k),
      // while Age 60 draws £30,000 gross leaving ~£10,240!
      const snap55 = hist55.runResults[0].trajectory[0];
      const snap60 = hist60.runResults[0].trajectory[0];
      expect(snap55.drawdownAmount).toBeCloseTo(40000, -2);
      expect(snap60.drawdownAmount).toBeCloseTo(30000, -2);
      expect(snap60.isaPot - snap55.isaPot).toBeGreaterThan(9500);
    });
  });

  describe('P2-6: Class 3 Voluntary NI Rate 2026/27 (£956.80/yr)', () => {
    it('planInsightsEngine computes voluntary Class 3 NI cost using 2026/27 CLASS3_NI_ANNUAL_RATE (£956.80)', () => {
      const profile: UserProfile = {
        ...DEFAULT_PROFILE,
        includeStatePension: true,
        qualifyingYears: 30, // 5 missing years -> 5 * £956.80 = £4,784
      };
      const tax = calculateUKTax(profile, DEFAULT_POTS);
      const proj = generateProjections(profile, DEFAULT_POTS, tax);
      const insights = computePlanInsights(profile, DEFAULT_POTS, proj, tax);

      const niOpp = insights.opportunities.find((o) => o.id === 'state_pension_gap_fill_primary')!;
      expect(niOpp).toBeDefined();
      const expectedCost = Math.round(5 * CLASS3_NI_ANNUAL_RATE); // 4784
      expect(expectedCost).toBe(4784);
      expect(niOpp.actionableStep).toContain(`£${expectedCost.toLocaleString()}`);
      expect(niOpp.actionableStep).not.toContain('£4,537'); // old 2024/25 £907.40 rate
    });
  });

  describe('P2-7: PIP Leaks fixed in MC Cash Buffer & Stress Playbook Liquidity Runway', () => {
    it('calculateCashBufferRequiredDetails does NOT subtract tax-free PIP from Personal Allowance room', () => {
      const profileWithPip: UserProfile = {
        ...DEFAULT_PROFILE,
        currentAge: 60,
        targetRetirementAge: 60,
        targetRetirementIncomeAnnual: 30000,
        includeStatePension: false,
        expectedInflationRate: 0,
        drawdownStrategy: 'tax_optimizer',
        fixedIncomeStreams: [
          {
            id: 'pip-1',
            name: 'PIP Enhanced',
            owner: 'primary',
            type: 'tax_free',
            annualAmount: 10000,
            startAge: 60,
            inflationLinked: false,
            enabled: true,
          },
        ],
      };
      const cb = calculateCashBufferRequiredDetails(profileWithPip, ZERO_POTS, 60, 1);
      // Target £30,000 - £10,000 tax-free PIP = £20,000 remaining net need.
      // Full £12,570 PA remains intact (NOT reduced by PIP!) -> taxFreePensionAvoided = £12,570 -> netCashBufferRequired = £7,430!
      expect(cb.yearlyDetails[0].fixedIncome).toBe(10000);
      expect(cb.yearlyDetails[0].netCashBufferRequired).toBe(30000 - 10000 - 12570);
    });

    it('computeLiquidityRunway excludes reviewable tax-free PIP from statutory guaranteed essential floor coverage', () => {
      const profile: UserProfile = {
        ...DEFAULT_PROFILE,
        currentAge: 67,
        targetRetirementAge: 67,
        expectedInflationRate: 0,
        targetRetirementIncomeAnnual: 30000,
        essentialRetirementIncomeAnnual: 20000,
      };
      const mockRow: YearProjection = {
        age: 67,
        year: 2026,
        isRetired: true,
        statePensionReceived: 12000,
        dbPensionIncomeReceived: 0,
        annuityIncomeReceived: 0,
        taxableFixedIncomeReceived: 0,
        taxFreeFixedIncomeReceived: 10000, // Reviewable PIP
        cashSavingsPot: 4000, // Only 0.5 years of £8,000 statutory essential gap!
        premiumBondsPot: 0,
        cashIsaPot: 0,
        giltLadderPot: 0,
        pensionDrawdown: 8000,
        isaDrawdown: 0,
        cashDrawdown: 0,
        totalPot: 100000,
        incomeShortfall: 0,
      } as any;

      const runway = computeLiquidityRunway(profile, [mockRow]);
      const row = runway.rows[0];
      expect(row.guaranteedIncome).toBe(12000); // Statutory only!
      expect(row.statutoryGuaranteedIncome).toBe(12000);
      expect(row.reviewableBenefitsIncome).toBe(10000);
      expect(row.guaranteedIncomeWithReviewable).toBe(22000);
      expect(row.essentialCashNeed).toBe(8000); // £20,000 - £12,000 statutory
      expect(row.essentialCoveredByGuaranteed).toBe(false); // NOT falsely covered by PIP!
      expect(row.essentialCoveredWithReviewable).toBe(true);
      expect(row.essentialRunwayYears).toBe(0.5); // £4,000 / £8,000
      expect(row.essentialStatus).toBe('Tight');
    });
  });

  describe('P1-2: Partner Pre-75 Death Survivor Stress Test & LSDBA Note', () => {
    it('displays Pre-75 0% Tax Beneficiary FAD and LSDBA lump-sum avoidance note when inherited pension + tax-free cash > £1,073,100', () => {
      const coupleProfile: UserProfile = {
        ...DEFAULT_PROFILE,
        name: 'Alex',
        partnerName: 'Sam',
        currentAge: 62,
        targetRetirementAge: 62,
        partnerCurrentAge: 60,
        partnerTargetRetirementAge: 60,
        lifeExpectancyAge: 90,
        partnerLifeExpectancyAge: 90,
        isCouplePlanning: true,
        targetRetirementIncomeAnnual: 45000,
        expectedInvestmentReturn: 5,
        postRetirementReturn: 5,
        expectedInflationRate: 2.5,
        partnerPots: {
          ...DEFAULT_PARTNER_POTS,
          workplacePensionBalance: 900000,
          sippBalance: 400000, // £1.3m partner DC pension -> exceeds £1,073,100 LSDBA on pre-75 death!
          stocksAndSharesIsaBalance: 100000,
        },
      };
      const priPots: InvestmentPots = {
        ...DEFAULT_POTS,
        workplacePensionBalance: 400000,
        stocksAndSharesIsaBalance: 100000,
      };

      const scenarios = computeSurvivorStressTests(coupleProfile, priPots);
      const partDies = scenarios.find((s) => s.deceasedOwner === 'partner')!;
      expect(partDies).toBeDefined();
      expect(partDies.pensionTaxRuleLabel).toBe('Pre-75 (0% Tax FAD)');
      expect(partDies.summaryNote).toContain('Beneficiary FAD');
      expect(partDies.lsdbaNote).toBeDefined();
      expect(partDies.lsdbaNote).toContain(LSDBA_STANDARD_LIMIT.toLocaleString());
      expect(partDies.summaryNote).toContain('LSDBA');
    });
  });

  describe('P3-3: planInsightsEngine uses configured essential spending floor instead of hardcoded 70%', () => {
    it('uses profile.essentialRetirementIncomeAnnual and phase-specific essentialIncomeFloor, falling back to 70% only when unset/0', () => {
      const baseProfile: UserProfile = {
        ...DEFAULT_PROFILE,
        currentAge: 67,
        targetRetirementAge: 67,
        includeStatePension: true,
        qualifyingYears: 35,
        statePensionAmountAnnual: 12000,
        targetRetirementIncomeAnnual: 40000, // 70% fallback would be £28,000
      };
      const pots: InvestmentPots = { ...DEFAULT_POTS, workplacePensionBalance: 400000 };
      const tax = calculateUKTax(baseProfile, pots);
      const proj = generateProjections(baseProfile, pots, tax);

      // 1. Configured essentialRetirementIncomeAnnual = £15,000 -> coverage = 12000 / 15000 = 80%
      const withConfigured = computePlanInsights(
        { ...baseProfile, essentialRetirementIncomeAnnual: 15000 },
        pots,
        proj,
        tax
      );
      expect(withConfigured.scorecard.guaranteedFloorCoveragePct).toBe(80);

      // 2. Phase-specific essentialIncomeFloor = £20,000 -> coverage = 12000 / 20000 = 60%
      const withPhaseFloor = computePlanInsights(
        {
          ...baseProfile,
          essentialRetirementIncomeAnnual: 15000,
          spendingPhases: {
            enabled: true,
            goGoIncomeAnnual: 40000,
            goGoEndAge: 75,
            slowGoIncomeAnnual: 32000,
            slowGoEndAge: 85,
            noGoIncomeAnnual: 28000,
            customRanges: [
              {
                id: 'r1',
                name: 'Active',
                startAge: 67,
                endAge: 80,
                annualTargetIncome: 40000,
                essentialIncomeFloor: 20000,
              },
            ],
          },
        },
        pots,
        proj,
        tax
      );
      expect(withPhaseFloor.scorecard.guaranteedFloorCoveragePct).toBe(60);

      // 3. Unset / 0 falls back to 70% of targetIncome (£28,000) -> 12000 / 28000 = 43%
      const withFallback = computePlanInsights(
        { ...baseProfile, essentialRetirementIncomeAnnual: 0 },
        pots,
        proj,
        tax
      );
      expect(withFallback.scorecard.guaranteedFloorCoveragePct).toBe(Math.round((12000 / 28000) * 100));
    });
  });

  describe('ENG-10: Asymmetric couple tax_optimizer joint 5-step household band equalization parity', () => {
    it('equalizes both spouses 0% PA and 20% Basic Rate pension bands before hitting Higher Rate across Deterministic, MC, and Historic', () => {
      // Asymmetric couple: Primary has £500k pension + £0 cash/ISA; Partner has £80k pension + £0 cash/ISA.
      // Household net need = £70,000 at age 60 (both retired, 0% return, 0% inflation, UFPLS).
      // Under old pot-ratio split (86.2% / 13.8%): Primary got £60.3k net -> pushed Primary into 40% Higher Rate,
      // while Partner only drew £9.7k net (wasting Partner's PA + 20% band!).
      // Under joint 5-step equalization: BOTH spouses fill 0% PA (£16,760 gross each = £33,520 net) and share 20% BR
      // (~£42.9k gross total for remaining £36.48k net), keeping BOTH strictly inside 20% Basic Rate -> total gross drawn ~£76.4k
      // (total remaining pension ~£503.6k, vs ~£499k+ under 40% HR spill).
      const coupleProfile: UserProfile = {
        ...DEFAULT_PROFILE,
        isCouplePlanning: true,
        currentAge: 60,
        targetRetirementAge: 60,
        lifeExpectancyAge: 62,
        partnerCurrentAge: 60,
        partnerTargetRetirementAge: 60,
        partnerLifeExpectancyAge: 62,
        targetRetirementIncomeAnnual: 70000,
        includeStatePension: false,
        partnerIncludeStatePension: false,
        expectedInflationRate: 0,
        adjustForInflation: false,
        expectedInvestmentReturn: 0,
        postRetirementReturn: 0,
        potReturnOverrides: {
          ...DEFAULT_PROFILE.potReturnOverrides!,
          enabled: true,
          workplacePensionReturn: 0,
          sippReturn: 0,
          stocksAndSharesIsaReturn: 0,
          cashSavingsReturn: 0,
          cashIsaReturn: 0,
          lisaReturn: 0,
          giaReturn: 0,
        },
        drawdownStrategy: 'tax_optimizer',
        partnerDrawdownStrategy: 'tax_optimizer',
        crystallisationMode: 'ufpls',
        takeLumpSumAtStart: false,
        reinvestExcessDrawdown: false,
        annuityExcessReinvestOption: 'none',
        partnerPots: {
          ...ZERO_POTS,
          workplacePensionBalance: 80000,
        },
      };
      const priPots: InvestmentPots = {
        ...ZERO_POTS,
        workplacePensionBalance: 500000,
      };
      const tax = calculateUKTax(coupleProfile, priPots);

      const detProj = generateProjections(coupleProfile, priPots, tax);
      const det60 = detProj.find((r) => r.age === 60)!;

      const mcRes = runMonteCarloSimulation(coupleProfile, priPots, tax, { ...zeroVolParams, maxAge: 61 });
      const mc60 = mcRes.agePercentiles.find((r) => r.age === 60)!;

      const histRes = runHistoricModelingSimulation(coupleProfile, priPots, emptyTax, 61, {
        equityPercent: 0,
        bondPercent: 0,
        cashPercent: 100,
      });
      const hist60 = histRes.runResults[0].trajectory[0];

      // Total starting pension = £580,000. Both spouses staying inside 20% BR means:
      // 0% PA: £16,760 * 2 = £33,520 gross -> £33,520 net.
      // Remaining net = £36,480. In 20% BR with 25% UFPLS tax-free, effective tax rate = 15% (net = 85% of gross),
      // so £36,480 / 0.85 = £42,918 gross -> total gross drawn = £76,438 -> remaining pension = £503,562!
      const detEndPension = det60.pensionPot;
      expect(detEndPension).toBeGreaterThan(502500);
      expect(detEndPension).toBeLessThan(505000);

      // MC must match Deterministic within £1,000 (proving zero Higher-Rate tax spill!)
      expect(Math.abs(mc60.p50PensionPot - detEndPension)).toBeLessThan(1000);

      // Historic (1950 cash return ~0.6% on £580k = ~£3.5k growth) must also stay closely aligned with no 40% HR spill
      expect(hist60.pensionPot).toBeGreaterThan(502000);
      expect(hist60.pensionPot).toBeLessThan(510000);
    });
  });

  describe('ENG-11: Pre-60 LISA is NOT raided before penalty-free Cash or 0% PA pension', () => {
    it('preserves pre-60 LISA under isa_first when penalty-free Cash Savings and accessible pension exist in both MC and Historic', () => {
      const profile: UserProfile = {
        ...DEFAULT_PROFILE,
        currentAge: 58,
        targetRetirementAge: 58,
        lifeExpectancyAge: 60,
        targetRetirementIncomeAnnual: 25000,
        includeStatePension: false,
        expectedInflationRate: 0,
        adjustForInflation: false,
        expectedInvestmentReturn: 0,
        postRetirementReturn: 0,
        potReturnOverrides: {
          ...DEFAULT_PROFILE.potReturnOverrides!,
          enabled: true,
          workplacePensionReturn: 0,
          sippReturn: 0,
          stocksAndSharesIsaReturn: 0,
          cashSavingsReturn: 0,
          cashIsaReturn: 0,
          lisaReturn: 0,
          giaReturn: 0,
        },
        drawdownStrategy: 'isa_first',
        crystallisationMode: 'ufpls',
        takeLumpSumAtStart: false,
        reinvestExcessDrawdown: false,
        annuityExcessReinvestOption: 'none',
      };
      // £30k LISA (penalised before age 60!), £15k Cash Savings (penalty-free), £100k Pension (accessible at age 57/58!)
      const pots: InvestmentPots = {
        ...ZERO_POTS,
        lisaBalance: 30000,
        cashSavingsBalance: 15000,
        workplacePensionBalance: 100000,
      };
      const tax = calculateUKTax(profile, pots);

      const mcRes = runMonteCarloSimulation(profile, pots, tax, { ...zeroVolParams, maxAge: 59 });
      const mc58 = mcRes.agePercentiles.find((r) => r.age === 58)!;

      // Under ENG-11: LISA (£30k) MUST remain 100% untouched at age 58!
      // Cash (£15k) is depleted first, then £10k net drawn from Pension (0% PA) -> £90k pension left.
      expect(mc58.p50IsaPot).toBe(30000);
      expect(mc58.p50CashGiaPot).toBe(0);
      expect(mc58.p50PensionPot).toBeGreaterThan(89000);
      expect(mc58.p50PensionPot).toBeLessThan(91000);

      const histRes = runHistoricModelingSimulation(profile, pots, emptyTax, 59, {
        equityPercent: 0,
        bondPercent: 0,
        cashPercent: 100,
      });
      const hist58 = histRes.runResults[0].trajectory[0];
      // Historic: LISA (£30k + tiny 1950 cash growth) remains untouched; Cash Savings depleted; Pension drawn for remainder
      expect(hist58.isaPot).toBeGreaterThanOrEqual(30000);
      expect(hist58.cashGiaPot).toBeLessThan(500);
      expect(hist58.pensionPot).toBeLessThan(92000);
    });
  });

  describe('ENG-19: Survivor stress playbook respects protected LSDBA limits', () => {
    it('uses getLsdbaLimit / getPartnerLsdbaLimit instead of hardcoded LSDBA_STANDARD_LIMIT for protected pensions', () => {
      const baseProfile: UserProfile = {
        ...DEFAULT_PROFILE,
        isCouplePlanning: true,
        currentAge: 65,
        targetRetirementAge: 65,
        lifeExpectancyAge: 90,
        partnerCurrentAge: 65,
        partnerTargetRetirementAge: 65,
        partnerLifeExpectancyAge: 90,
        targetRetirementIncomeAnnual: 30000,
        expectedInflationRate: 0,
        expectedInvestmentReturn: 0,
        postRetirementReturn: 0,
        lsaProtectionType: 'fixed_2014', // Protected LSDBA = £1,500,000
        partnerLsaProtectionType: 'fixed_2014', // Protected LSDBA = £1,500,000
        partnerPots: {
          ...ZERO_POTS,
          workplacePensionBalance: 1_200_000, // Above standard £1,073,100 but BELOW protected £1,500,000
        },
      };
      const priPotsBelowProtected: InvestmentPots = {
        ...ZERO_POTS,
        workplacePensionBalance: 1_200_000, // Above standard £1,073,100 but BELOW protected £1,500,000
      };

      const scenariosBelow = computeSurvivorStressTests(baseProfile, priPotsBelowProtected);
      const priDiesBelow = scenariosBelow.find((s) => s.deceasedOwner === 'primary' && s.deathAgePrimary < 75)!;
      const partDiesBelow = scenariosBelow.find((s) => s.deceasedOwner === 'partner' && s.deathAgePrimary < 75)!;
      expect(priDiesBelow.lsdbaNote).toBeUndefined();
      expect(partDiesBelow.lsdbaNote).toBeUndefined();

      // Now exceed protected £1,500,000 limit: note MUST trigger and cite £1,500,000 (not £1,073,100)
      const scenariosAbove = computeSurvivorStressTests(
        {
          ...baseProfile,
          partnerPots: {
            ...ZERO_POTS,
            workplacePensionBalance: 1_700_000,
          },
        },
        {
          ...ZERO_POTS,
          workplacePensionBalance: 1_700_000,
        }
      );
      const priDiesAbove = scenariosAbove.find((s) => s.deceasedOwner === 'primary' && s.deathAgePrimary < 75)!;
      const partDiesAbove = scenariosAbove.find((s) => s.deceasedOwner === 'partner' && s.deathAgePrimary < 75)!;
      expect(priDiesAbove.lsdbaNote).toBeDefined();
      expect(priDiesAbove.lsdbaNote).toContain('1,500,000');
      expect(priDiesAbove.lsdbaNote).not.toContain(LSDBA_STANDARD_LIMIT.toLocaleString());
      expect(partDiesAbove.lsdbaNote).toBeDefined();
      expect(partDiesAbove.lsdbaNote).toContain('1,500,000');
      expect(partDiesAbove.lsdbaNote).not.toContain(LSDBA_STANDARD_LIMIT.toLocaleString());
    });
  });
});
