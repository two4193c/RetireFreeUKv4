import { describe, it, expect } from 'vitest';
import { DEFAULT_PROFILE, DEFAULT_POTS } from '../defaultData';
import { calculateUKTax } from '../ukTaxEngine';
import { generateProjections } from '../projectionEngine';
import { runMonteCarloSimulation } from '../monteCarloEngine';
import { runHistoricSimulation } from '../historicModelingEngine';
import { buildModelValidationReport } from '../planAuditAssertions';
import { buildDocumentaryPlan, formatTextForSpeech, shortenTitleForSpeech, DOCUMENTARY_CHAPTER_CATALOG } from '../documentaryScriptEngine';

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
    expect(plan.chapters.length).toBe(24);
    expect(plan.telemetry.isCouple).toBe(true);
    expect(plan.telemetry.householdLabel).toBe('Richard & Natasha');
    expect(plan.telemetry.spokenTitle).toBe('Test Horizon Plan');
    expect(plan.telemetry.effectiveRetirementTaxRatePct).toBeGreaterThanOrEqual(0);
    expect(plan.telemetry.minFullRunwayYears).toBeGreaterThanOrEqual(0);
    expect(plan.telemetry.realGrowingYears + plan.telemetry.realDecliningYears).toBeGreaterThan(0);
    expect(plan.telemetry.pensionSharePct).toBeGreaterThanOrEqual(0);
    expect(plan.telemetry.statutoryFloorCoveragePct).toBeGreaterThanOrEqual(0);
    expect(plan.telemetry.survivorSummaryNote).toBeTruthy();
    expect(plan.telemetry.streamgraphRows.length).toBeGreaterThan(0);
    expect(plan.telemetry.consumptionMix.sources.length).toBeGreaterThan(0);
    expect(plan.telemetry.sankeySnapshot.totalFlow).toBeGreaterThan(0);
    expect(plan.telemetry.sankeyTimeline.length).toBeGreaterThan(1);
    expect(plan.telemetry.potBalanceRows.length).toBeGreaterThan(0);
    expect(plan.telemetry.spendingTargetPhases.length).toBeGreaterThan(0);
    expect(plan.telemetry.primaryNameLabel).toBe('Richard');
    expect(plan.telemetry.partnerNameLabel).toBe('Natasha');
    expect(plan.telemetry.partnerPensionAccessAge).toBeGreaterThanOrEqual(55);
    expect(plan.telemetry.partnerStatePensionAge).toBeGreaterThanOrEqual(66);
    expect(plan.telemetry.spendingFanRows.length).toBeGreaterThan(0);
    expect(plan.chapters[0].narrationText).toContain('joint retirement briefing for Richard & Natasha');
    expect(plan.chapters.some((c) => c.kind === 'chart_optimiser')).toBe(true);
    expect(plan.chapters.some((c) => c.kind === 'chart_streamgraph')).toBe(true);
    expect(plan.chapters.some((c) => c.kind === 'chart_consumption_mix')).toBe(true);
    expect(plan.chapters.some((c) => c.kind === 'chart_sankey')).toBe(true);
    expect(plan.chapters.some((c) => c.kind === 'chart_pot_balances')).toBe(true);
    expect(plan.chapters.some((c) => c.kind === 'chart_p50_spending')).toBe(true);
    expect(plan.chapters.some((c) => c.kind === 'chart_starting_assets')).toBe(true);
    expect(plan.chapters.some((c) => c.kind === 'chart_tax_lsa')).toBe(true);
    expect(plan.chapters.some((c) => c.kind === 'chart_sensitivity')).toBe(true);
    expect(plan.chapters.some((c) => c.kind === 'chart_retirement_age_lever')).toBe(true);
    expect(plan.telemetry.retirementAgeLeverRows.length).toBeGreaterThanOrEqual(3);
    expect(plan.chapters.some((c) => c.kind === 'chart_historic')).toBe(true);
    expect(plan.chapters.some((c) => c.kind === 'chart_survivor_iht')).toBe(true);
    expect(plan.chapters.some((c) => c.kind === 'chart_roadmap')).toBe(true);
    expect(plan.telemetry.survivorIhtData.survivorScenarios.length).toBeGreaterThan(0);
    expect(plan.telemetry.actionRoadmap.length).toBeGreaterThan(0);
    expect(
      plan.telemetry.actionRoadmap.some(
        (m) => m.category === 'PCLS / Tranche' || /private pension|pension access|ufpls|crystallis/i.test(m.action)
      )
    ).toBe(true);
    expect(plan.telemetry.sensitivityData.byAgeCheckpoints.length).toBeGreaterThan(0);
    expect(plan.chapters.find((c) => c.kind === 'chart_swr')?.takeaway).toBeTruthy();
    expect(plan.chapters.some((c) => c.kind === 'scene_closing')).toBe(true);
    expect(plan.chapters.find((c) => c.kind === 'chart_bridge')?.narrationText).toContain('runway');
    expect(plan.chapters.find((c) => c.kind === 'chart_swr')?.narrationText).toContain('Economic Withdrawal Rate');
    expect(plan.chapters.find((c) => c.kind === 'chart_optimiser')?.narrationText).not.toMatch(/\bboth both\b/i);
    expect(plan.chapters.find((c) => c.kind === 'chart_optimiser')?.narrationText).toContain('Richard and Natasha');
    expect(plan.telemetry.surplusCapitalCallouts.length).toBeGreaterThan(0);
    expect(plan.chapters.find((c) => c.kind === 'chart_survivor_iht')?.narrationText).toContain('survivor stress testing');
    expect(plan.totalDurationSec).toBeGreaterThan(120);
  });

  it('normalises financial notation into natural spoken British English for TTS', () => {
    expect(formatTextForSpeech('Starting with £17k in cash and £1.66m at age 100.')).toBe(
      'Starting with seventeen thousand pounds in cash and one point six six million pounds at age 100.'
    );
    expect(formatTextForSpeech('Targets £36k, £2.4k/yr shortfall, and £1.02m at age 95.')).toBe(
      'Targets thirty-six thousand pounds, two thousand four hundred pounds a year shortfall, and one point zero two million pounds at age 95.'
    );
    expect(formatTextForSpeech('Median spend is £37,424/yr with 98.0% fixed survival and -2% stress.')).toBe(
      'Median spend is thirty-seven thousand four hundred and twenty-four pounds a year with 98 percent fixed survival and minus 2 percent stress.'
    );
    expect(formatTextForSpeech('PCLS->ISA and UFPLS under RF4-CA133F6F')).toBe(
      'tax-free cash to ISA and U F P L S under R F 4, C A 1 3 3 F 6 F'
    );
    expect(
      shortenTitleForSpeech('Plan 51 (Jul 2027) - Bank-Statement Baseline (£36k/£38k/£40k/£35k + £6k PIP)')
    ).toBe('Plan 51');
  });

  it('filters chapters cleanly when includedChapterIds is provided', () => {
    const customIds = ['01_opening_sunrise', '05e_sankey_animation', '05f_pot_balances', '06_swr_chart'];
    const plan = buildDocumentaryPlan({
      profile,
      pots,
      projections,
      mcFlex,
      historicFlex: histFlex,
      validationReport: valReport,
      mode: 'executive',
      includedChapterIds: customIds,
    });
    expect(DOCUMENTARY_CHAPTER_CATALOG.length).toBe(24);
    // 12_disclaimer is always appended for regulatory compliance
    expect(plan.chapters.map((c) => c.id)).toEqual([...customIds, '12_disclaimer']);
  });

  it('clearly narrates the two-step statutory floor when partner State Pension starts a year after primary SPA', () => {
    const staggeredCouple = {
      ...DEFAULT_PROFILE,
      name: 'Plan 51',
      primaryName: 'Richard',
      partnerName: 'Natasha',
      isCouplePlanning: true,
      currentAge: 51,
      partnerCurrentAge: 50,
      statePensionAge: 67,
      partnerStatePensionAge: 67,
      statePensionAmountAnnual: 11973,
      partnerStatePensionAmountAnnual: 11973,
    };
    const stTax = calculateUKTax(staggeredCouple, pots);
    const stProj = generateProjections(staggeredCouple, pots, stTax);
    const stVal = buildModelValidationReport(staggeredCouple, pots, stProj, 'Plan 51');
    const plan = buildDocumentaryPlan({
      profile: staggeredCouple,
      pots,
      projections: stProj,
      mcFlex,
      historicFlex: histFlex,
      validationReport: stVal,
      mode: 'executive',
    });
    const swrNarration = plan.chapters.find((c) => c.kind === 'chart_swr')?.narrationText || '';
    expect(swrNarration).toContain("Richard's State Pension lifts statutory inflation-linked income");
    expect(swrNarration).toMatch(/a year later in \d{4}, at Richard's age 68, Natasha's State Pension joins in/);
    expect(plan.telemetry.statutoryFloorAtSpaReal).toBeGreaterThan(20000);
  });
});
