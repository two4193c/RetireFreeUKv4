import { describe, it, expect } from 'vitest';
import { DEFAULT_PROFILE, DEFAULT_POTS, sanitizeProfile } from './defaultData';
import {
  generateProjections,
  getEssentialFloorNominalForAge,
  getEssentialFloorRealForAge,
  isEssentialFloorInflationLinked,
} from './projectionEngine';
import { computeLiquidityRunway } from './planStressPlaybookEngine';
import { runMonteCarloSimulation } from './monteCarloEngine';
import { calculateUKTax } from './ukTaxEngine';

describe('Essential Floor Inflation Linking (essentialFloorInflationLinked)', () => {
  it('defaults to inflation-linked (true) and preserves explicit false in sanitizeProfile', () => {
    const defaultSanitized = sanitizeProfile({});
    expect(defaultSanitized.essentialFloorInflationLinked).toBe(true);
    expect(isEssentialFloorInflationLinked(defaultSanitized)).toBe(true);

    const fixedNominal = sanitizeProfile({ essentialFloorInflationLinked: false });
    expect(fixedNominal.essentialFloorInflationLinked).toBe(false);
    expect(isEssentialFloorInflationLinked(fixedNominal)).toBe(false);
  });

  it('scales nominal floor with inflation when linked, and holds nominal floor flat when unlinked', () => {
    const baseProfile = sanitizeProfile({
      ...DEFAULT_PROFILE,
      currentAge: 50,
      targetRetirementAge: 60,
      targetRetirementIncomeAnnual: 40000,
      essentialRetirementIncomeAnnual: 24000,
      expectedInflationRate: 3,
      spendingPhases: { enabled: false },
    });

    const inflationFactor20Yr = Math.pow(1.03, 20);

    const linkedProfile = { ...baseProfile, essentialFloorInflationLinked: true };
    expect(getEssentialFloorNominalForAge(linkedProfile, 70, inflationFactor20Yr)).toBeCloseTo(
      24000 * inflationFactor20Yr,
      2
    );
    expect(getEssentialFloorRealForAge(linkedProfile, 70, inflationFactor20Yr)).toBeCloseTo(24000, 2);

    const unlinkedProfile = { ...baseProfile, essentialFloorInflationLinked: false };
    expect(getEssentialFloorNominalForAge(unlinkedProfile, 70, inflationFactor20Yr)).toBeCloseTo(24000, 2);
    expect(getEssentialFloorRealForAge(unlinkedProfile, 70, inflationFactor20Yr)).toBeCloseTo(
      24000 / inflationFactor20Yr,
      2
    );
  });

  it('keeps essential floor nominal in computeLiquidityRunway when essentialFloorInflationLinked is false', () => {
    const pots = {
      ...DEFAULT_POTS,
      workplacePensionBalance: 400000,
      stocksAndSharesIsaBalance: 150000,
      cashSavingsBalance: 60000,
    };

    const linkedProfile = sanitizeProfile({
      ...DEFAULT_PROFILE,
      currentAge: 50,
      targetRetirementAge: 60,
      lifeExpectancyAge: 85,
      targetRetirementIncomeAnnual: 40000,
      essentialRetirementIncomeAnnual: 25000,
      essentialFloorInflationLinked: true,
      expectedInflationRate: 3.0,
      spendingPhases: { enabled: false },
      includeStatePension: false,
    });
    const unlinkedProfile = sanitizeProfile({
      ...linkedProfile,
      essentialFloorInflationLinked: false,
    });

    const linkedProj = generateProjections(linkedProfile, pots);
    const unlinkedProj = generateProjections(unlinkedProfile, pots);

    const linkedRunway = computeLiquidityRunway(linkedProfile, linkedProj);
    const unlinkedRunway = computeLiquidityRunway(unlinkedProfile, unlinkedProj);

    // At retirement (10 years of 3% inflation = 1.3439x), unlinked nominal essential floor (£25,000)
    // is lower than CPI-linked (£33,598), so unlinked essential runway should be strictly higher.
    expect(unlinkedRunway.rows.length).toBeGreaterThan(0);
    expect(unlinkedRunway.rows[0].essentialRunwayYears).toBeGreaterThan(linkedRunway.rows[0].essentialRunwayYears);
  });

  it('erodes agePercentiles.essentialFloorReal over time in Monte Carlo when essentialFloorInflationLinked is false', () => {
    const pots = {
      ...DEFAULT_POTS,
      workplacePensionBalance: 500000,
      stocksAndSharesIsaBalance: 200000,
      cashSavingsBalance: 50000,
    };

    const baseProfile = sanitizeProfile({
      ...DEFAULT_PROFILE,
      currentAge: 55,
      targetRetirementAge: 60,
      lifeExpectancyAge: 85,
      targetRetirementIncomeAnnual: 40000,
      essentialRetirementIncomeAnnual: 25000,
      expectedInflationRate: 3.0,
      spendingPhases: { enabled: false },
      dynamicSpendingRules: {
        enabled: true,
        capitalPreservationThresholdPercent: 20,
        capitalPreservationCutPercent: 10,
        prosperityThresholdPercent: 20,
        prosperityIncreasePercent: 10,
        skipInflationOnNegativeReturn: true,
        suspendCutsInLateRetirement: true,
      },
    });

    const taxResult = calculateUKTax(baseProfile, pots);
    const mcLinked = runMonteCarloSimulation(
      { ...baseProfile, essentialFloorInflationLinked: true },
      pots,
      taxResult,
      { numSimulations: 50, accumulationVolatility: 10, decumulationVolatility: 10 }
    );
    const mcUnlinked = runMonteCarloSimulation(
      { ...baseProfile, essentialFloorInflationLinked: false },
      pots,
      taxResult,
      { numSimulations: 50, accumulationVolatility: 10, decumulationVolatility: 10 }
    );

    const linkedAge80 = mcLinked.agePercentiles.find((p) => p.age === 80);
    const unlinkedAge80 = mcUnlinked.agePercentiles.find((p) => p.age === 80);

    expect(linkedAge80?.essentialFloorReal).toBe(25000);
    // 25 years of 3% inflation: 25000 / 1.03^25 ≈ 11940
    const expectedRealAt80 = Math.round(25000 / Math.pow(1.03, 25));
    expect(unlinkedAge80?.essentialFloorReal).toBe(expectedRealAt80);
    expect((unlinkedAge80?.essentialFloorReal ?? 0)).toBeLessThan(linkedAge80?.essentialFloorReal ?? 0);
  });
});
