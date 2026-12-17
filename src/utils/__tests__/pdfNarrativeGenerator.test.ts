import { describe, it, expect } from 'vitest';
import { generatePlanNarrative } from '../pdfNarrativeGenerator';
import { DEFAULT_PROFILE } from '../defaultData';
import { UserProfile, YearProjection } from '../../types';

describe('pdfNarrativeGenerator - generatePlanNarrative', () => {
  const mockProjectionsFeasible: YearProjection[] = [
    {
      age: 60,
      year: 2046,
      isRetired: true,
      totalPot: 500000,
      pensionPot: 300000,
      pclsTaxFreeDrawnThisYear: 75000,
      incomeShortfall: 0,
    } as unknown as YearProjection,
    {
      age: 65,
      year: 2051,
      isRetired: true,
      totalPot: 420000,
      incomeShortfall: 0,
    } as unknown as YearProjection,
    {
      age: 85,
      year: 2071,
      isRetired: true,
      totalPot: 150000,
      incomeShortfall: 0,
    } as unknown as YearProjection,
  ];

  const mockProjectionsShortfall: YearProjection[] = [
    {
      age: 60,
      year: 2046,
      isRetired: true,
      totalPot: 200000,
      incomeShortfall: 0,
    } as unknown as YearProjection,
    {
      age: 72,
      year: 2058,
      isRetired: true,
      totalPot: 0,
      incomeShortfall: 15000,
    } as unknown as YearProjection,
    {
      age: 73,
      year: 2059,
      isRetired: true,
      totalPot: 0,
      incomeShortfall: 16000,
    } as unknown as YearProjection,
  ];

  it('generates executive summary and decumulation narrative for a feasible plan with Monte Carlo and PCLS', () => {
    const profile: UserProfile = {
      ...DEFAULT_PROFILE,
      targetRetirementAge: 60,
      targetRetirementIncomeAnnual: 35000,
      taxRegion: 'scotland',
      isCouplePlanning: true,
    };

    const mcResult = {
      simulationsRun: 500,
      successRate: 92,
      p50EndBalance: 250000,
      p10EndBalance: 50000,
      p90EndBalance: 650000,
    };

    const ihtState = {
      primaryResidenceValue: 400000,
      passMainResidenceToDescendants: true,
      annualGiftingStrategy: 3000,
      includePensionsInEstate: true,
    };

    const narrative = generatePlanNarrative({
      profile,
      projections: mockProjectionsFeasible,
      mcResult,
      ihtState,
      drawdownStrategy: 'tax_efficient_waterfall',
    });

    expect(narrative.executiveSummary).toContain('demonstrates strong long-term sustainability');
    expect(narrative.executiveSummary).toContain('92% probability of success');
    expect(narrative.executiveSummary).toContain('joint income streams and combined tax allowances');

    expect(narrative.decumulationStrategy).toContain('tax efficient waterfall');
    expect(narrative.decumulationStrategy).toContain('Tax-Free Lump Sum (PCLS) of £75,000');
    expect(narrative.decumulationStrategy).toContain('Scottish tax bands');

    expect(narrative.stochasticRisk).toContain('median (p50) projected portfolio balance is £250,000');
    expect(narrative.stochasticRisk).toContain('residual portfolio balance of £50,000 is preserved');

    expect(narrative.estateTaxSummary).toContain('Nil-Rate Band (NRB) of £650,000');
    expect(narrative.estateTaxSummary).toContain('Residence Nil-Rate Band (RNRB) of £350,000');
    expect(narrative.estateTaxSummary).toContain('gifting strategy of £3,000/year');
    expect(narrative.estateTaxSummary).toContain('April 2027');
  });

  it('generates narrative for plan shortfall with p10 depletion and uncrystallised funds', () => {
    const profile: UserProfile = {
      ...DEFAULT_PROFILE,
      targetRetirementAge: 60,
      targetRetirementIncomeAnnual: 40000,
      taxRegion: 'england_ni_wales',
      isCouplePlanning: false,
      takeLumpSumAtStart: false,
    };

    const mcResult = {
      simulationsRun: 1000,
      successRate: 64,
      p50EndBalance: 120000,
      p10EndBalance: 0, // depleted
      p90EndBalance: 400000,
    };

    const ihtState = {
      primaryResidenceValue: 0,
      passMainResidenceToDescendants: false,
      annualGiftingStrategy: 0,
      includePensionsInEstate: false,
    };

    const narrative = generatePlanNarrative({
      profile,
      projections: mockProjectionsShortfall,
      mcResult,
      ihtState,
    });

    expect(narrative.executiveSummary).toContain('projects a potential capital shortfall beginning at age 72');
    expect(narrative.executiveSummary).toContain('64% probability');

    expect(narrative.decumulationStrategy).toContain('Uncrystallised funds remain invested to maximize compounding growth');
    expect(narrative.decumulationStrategy).toContain('Rest of UK (RUK) tax bands');

    expect(narrative.stochasticRisk).toContain('assets are depleted before age');

    expect(narrative.estateTaxSummary).toContain('Nil-Rate Band (NRB) of £325,000');
    expect(narrative.estateTaxSummary).toContain('Uncrystallised pensions are currently excluded from the taxable estate');
  });

  it('handles empty Monte Carlo and IHT fallback narratives smoothly', () => {
    const profile: UserProfile = {
      ...DEFAULT_PROFILE,
      targetRetirementAge: 65,
    };

    const narrative = generatePlanNarrative({
      profile,
      projections: mockProjectionsFeasible,
    });

    expect(narrative.stochasticRisk).toContain('Deterministic projections assume a steady investment return profile');
    expect(narrative.estateTaxSummary).toContain('Estate planning evaluation incorporates current UK Inheritance Tax rules');
  });

  it('reflects spending phases, couple distinct strategies, and LSA-capped phased crystallisation + DB lump sum', () => {
    const profile: UserProfile = {
      ...DEFAULT_PROFILE,
      name: 'Richard',
      partnerName: 'Natasha',
      isCouplePlanning: true,
      currentAge: 50,
      targetRetirementAge: 53,
      lifeExpectancyAge: 95,
      drawdownStrategy: 'basic_rate_bracket',
      partnerDrawdownStrategy: 'tax_free_bracket',
      crystallisationMode: 'phased_tranches',
      spendingPhases: {
        enabled: true,
        customRanges: [
          { id: 'r1', name: 'Bridge', startAge: 55, endAge: 56, annualTargetIncome: 30000 },
          { id: 'r2', name: 'Go-Go', startAge: 57, endAge: 65, annualTargetIncome: 45000 },
        ],
      },
      crystallisationTranches: [
        { id: 't1', name: 'T1', owner: 'primary', age: 57, amount: 500000, pclsPercent: 25, targetPot: 'stocks_and_shares_isa', enabled: true },
        { id: 't2', name: 'T2', owner: 'primary', age: 66, amount: 600000, pclsPercent: 25, targetPot: 'stocks_and_shares_isa', enabled: true },
      ],
      dbPensions: [
        { id: 'db1', name: 'DB 1', owner: 'primary', startAge: 60, annualIncome: 5000, taxFreeLumpSum: 30000, inflationLinked: true, enabled: true },
      ],
    };

    const narrative = generatePlanNarrative({
      profile,
      projections: mockProjectionsFeasible,
      drawdownStrategy: 'basic_rate_bracket',
    });

    expect(narrative.executiveSummary).toContain('ranging from £30,000 to £45,000/yr across 2 spending phases');
    expect(narrative.decumulationStrategy).toContain("'basic rate bracket' (Richard) and 'tax free bracket' (Natasha)");
    expect(narrative.decumulationStrategy).toContain('Phased crystallisation schedules 2 tranches across ages 57–66');
    expect(narrative.decumulationStrategy).toContain('extract £238,275 in Tax-Free Cash (PCLS) alongside a £30,000 DB tax-free lump sum');
  });

  it('does not falsely claim upfront PCLS in ufpls mode when legacy takeLumpSumAtStart is true, and filters shortfall to horizon', () => {
    const profile: UserProfile = {
      ...DEFAULT_PROFILE,
      currentAge: 47,
      targetRetirementAge: 53,
      lifeExpectancyAge: 90,
      crystallisationMode: 'ufpls',
      takeLumpSumAtStart: true,
    };

    const projs: YearProjection[] = [
      { age: 53, year: 2032, isRetired: true, pensionPot: 200000, totalPot: 250000, incomeShortfall: 0 } as unknown as YearProjection,
      { age: 88, year: 2067, isRetired: true, pensionPot: 0, totalPot: 0, incomeShortfall: 10000 } as unknown as YearProjection,
      { age: 95, year: 2074, isRetired: true, pensionPot: 0, totalPot: 0, incomeShortfall: 50000 } as unknown as YearProjection,
    ];

    const narrative = generatePlanNarrative({ profile, projections: projs });
    expect(narrative.decumulationStrategy).toContain('Uncrystallised funds remain invested');
    expect(narrative.decumulationStrategy).not.toContain('At retirement (age 53)');
    // Shortfall at age 95 (> horizon 90) is excluded, leaving only £10,000
    expect(narrative.executiveSummary).toContain('£10,000');
    expect(narrative.executiveSummary).not.toContain('£60,000');
  });
});
