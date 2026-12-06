import { describe, it, expect } from 'vitest';
import { DEFAULT_PROFILE, DEFAULT_POTS } from '../defaultData';
import { calculateUKTax } from '../ukTaxEngine';
import { buildGkCandidateGrid, optimizeGuytonKlingerRules } from '../gkRulesOptimizer';

describe('gkRulesOptimizer', () => {
  it('builds a 16-candidate Guyton-Klinger rule grid covering corridors, step sizes, and CPI skip', () => {
    const grid = buildGkCandidateGrid();
    expect(grid.length).toBe(16);
    expect(grid.every((c) => c.rules.enabled)).toBe(true);
    expect(grid.some((c) => c.rules.skipInflationOnNegativeReturn === false)).toBe(true);
    expect(grid.some((c) => c.rules.capitalPreservationThresholdPercent === 25)).toBe(true);
    expect(grid.some((c) => c.rules.capitalPreservationThresholdPercent === 15)).toBe(true);
  });

  it('runs two-stage screening and finalist verification returning valid Best Balanced, Max Spend, and Smoothest winners', () => {
    const profile = {
      ...DEFAULT_PROFILE,
      currentAge: 58,
      targetRetirementAge: 60,
      lifeExpectancyAge: 85,
      targetRetirementIncomeAnnual: 32000,
    };
    const pots = {
      ...DEFAULT_POTS,
      workplacePensionBalance: 450000,
      stocksAndSharesIsaBalance: 150000,
      cashSavingsBalance: 40000,
    };
    const tax = calculateUKTax(profile, pots);

    const result = optimizeGuytonKlingerRules(profile, pots, tax, {
      screeningRuns: 50,
      verificationRuns: 100,
      minTargetSuccessRate: 90,
    });

    expect(result.allEvaluated.length).toBe(16);
    expect(result.bestBalanced.runsUsed).toBe(100);
    expect(result.maxRealSpend.runsUsed).toBe(100);
    expect(result.smoothestIncome.runsUsed).toBe(100);
    expect(result.bestBalanced.summary.avgLifetimeRealSpendingP50).toBeGreaterThan(0);
    expect(result.maxRealSpend.summary.avgLifetimeRealSpendingP50).toBeGreaterThanOrEqual(
      result.bestBalanced.summary.avgLifetimeRealSpendingP50 - 5000
    );
  });
});
