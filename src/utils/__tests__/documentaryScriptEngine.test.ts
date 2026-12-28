import { describe, it, expect } from 'vitest';
import { DEFAULT_PROFILE, DEFAULT_POTS } from '../defaultData';
import { calculateUKTax } from '../ukTaxEngine';
import { generateProjections } from '../projectionEngine';
import { runMonteCarloSimulation } from '../monteCarloEngine';
import { runHistoricSimulation } from '../historicModelingEngine';
import { buildModelValidationReport } from '../planAuditAssertions';
import { buildDocumentaryPlan } from '../documentaryScriptEngine';

describe('documentaryScriptEngine — dynamic in-browser documentary scripting', () => {
  const profile = { ...DEFAULT_PROFILE, name: 'Test Horizon Plan', primaryName: 'Alex', isCouplePlanning: false };
  const pots = { ...DEFAULT_POTS };
  const tax = calculateUKTax(profile, pots);
  const projections = generateProjections(profile, pots, tax);
  const mcFlex = runMonteCarloSimulation(profile, pots, tax, { numSimulations: 250, maxAge: 95, marketScenario: 'standard' });
  const histFlex = runHistoricSimulation(profile, pots, tax, 95);
  const valReport = buildModelValidationReport(profile, pots, projections, 'Test Horizon Plan');

  it('builds a clean Executive Brief plan with dynamic narration and zero NaN/undefined tokens', () => {
    const plan = buildDocumentaryPlan({
      profile,
      pots,
      projections,
      mcFlex,
      historicFlex: histFlex,
      validationReport: valReport,
      mode: 'executive',
    });

    expect(plan.mode).toBe('executive');
    expect(plan.chapters.length).toBeGreaterThanOrEqual(6);
    expect(plan.totalDurationSec).toBeGreaterThanOrEqual(60);
    expect(plan.telemetry.assumptionHash).toBe(valReport.assumptionHash);
    expect(plan.telemetry.householdLabel).toBe('Alex');

    for (const ch of plan.chapters) {
      expect(ch.narrationText.length).toBeGreaterThan(20);
      expect(ch.narrationText).not.toMatch(/NaN|undefined|Infinity/);
      expect(ch.captionLines.length).toBeGreaterThan(0);
    }
  });

  it('builds a Full Documentary plan including all 5 illustrated scenes and 75-year historic chapter', () => {
    const coupleProfile = { ...profile, isCouplePlanning: true, primaryName: 'Richard', partnerName: 'Natasha' };
    const plan = buildDocumentaryPlan({
      profile: coupleProfile,
      pots,
      projections,
      mcFlex,
      historicFlex: histFlex,
      historicFixed: histFlex,
      validationReport: valReport,
      mode: 'full',
    });

    expect(plan.mode).toBe('full');
    expect(plan.chapters.length).toBe(11);
    expect(plan.telemetry.householdLabel).toBe('Richard & Natasha');
    expect(plan.telemetry.effectiveRetirementTaxRatePct).toBeGreaterThanOrEqual(0);
    expect(plan.telemetry.minFullRunwayYears).toBeGreaterThanOrEqual(0);
    expect(plan.telemetry.realGrowingYears + plan.telemetry.realDecliningYears).toBeGreaterThan(0);
    expect(plan.chapters.some((c) => c.kind === 'chart_historic')).toBe(true);
    expect(plan.chapters.some((c) => c.kind === 'scene_closing')).toBe(true);
    expect(plan.chapters.find((c) => c.kind === 'chart_bridge')?.narrationText).toContain('runway');
    expect(plan.chapters.find((c) => c.kind === 'chart_swr')?.narrationText).toContain('effective household tax rate');
    expect(plan.totalDurationSec).toBeGreaterThan(120);
  });
});
