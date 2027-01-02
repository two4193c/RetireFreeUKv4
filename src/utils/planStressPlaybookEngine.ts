import { InvestmentPots, UserProfile, YearProjection } from '../types';
import { STATE_PENSION_FULL_ANNUAL } from '../config/ukTaxRates';
import { generateProjections, getProjectionEndAge, isEssentialFloorInflationLinked } from './projectionEngine';
import { getPensionAccessAge, getPartnerPensionAccessAge, getLsaLimit, getPartnerLsaLimit, getLsdbaLimit, getPartnerLsdbaLimit } from './ukTaxEngine';
import { getEffectiveRetirementAge } from './dateAgeUtils';

export interface SensitivityRow {
  id: string;
  label: string;
  category: 'Returns' | 'Inflation' | 'Policy' | 'Timing' | 'Spending';
  finalRealWealth: number;
  deltaRealWealth: number;
  firstShortfallAge: number | null;
  totalShortfallNominal: number;
  status: 'Resilient' | 'Watch' | 'At Risk';
  gkAvgRealSpend?: number;
  gkDeliveryPct?: number;
}

export interface SensitivityAgeTable {
  age: number;
  baselineRealWealth: number;
  rows: SensitivityRow[];
}

export interface SurvivorScenarioResult {
  id: string;
  label: string;
  deceasedOwner: 'primary' | 'partner';
  deathAgePrimary: number;
  survivorName: string;
  expenseRetentionPercent: number;
  isSolvent: boolean;
  firstShortfallAge: number | null;
  finalRealWealth: number;
  lifetimeTaxDeltaNominal: number;
  lostGuaranteedIncomeAnnual: number;
  summaryNote: string;
  pensionTaxRuleLabel?: string;
  peakMarginalRatePct?: number;
  lifetimeTaxDeltaReal?: number;
  lostIncomeBreakdown?: string;
  isSolvent85?: boolean;
  firstShortfallAge85?: number | null;
  finalRealWealth85?: number;
  lsdbaNote?: string;
}

export interface LiquidityRunwayRow {
  age: number;
  year: number;
  cashSavings: number;
  premiumBonds: number;
  cashIsa: number;
  giltLadder: number;
  totalLowRiskLiquid: number;
  annualPortfolioDraw: number;
  plannedCapitalOutflow: number;
  totalAnnualCashNeed: number;
  runwayYears: number;
  status: 'Strong' | 'Adequate' | 'Tight';
  essentialTargetNominal: number;
  guaranteedIncome: number;
  statutoryGuaranteedIncome?: number;
  reviewableBenefitsIncome?: number;
  guaranteedIncomeWithReviewable?: number;
  essentialCashNeed: number;
  essentialRunwayYears: number;
  essentialCoveredByGuaranteed: boolean;
  essentialCoveredWithReviewable?: boolean;
  essentialStatus: 'Strong' | 'Adequate' | 'Tight';
}

export interface ActionPlaybookItem {
  sortKey: number;
  year: number;
  ukTaxYear: string;
  ageLabel: string;
  category: 'Contribution' | 'Transfer' | 'Retirement' | 'PCLS / Tranche' | 'DB / State Pension' | 'Capital Event' | 'Drawdown Phase' | 'Gilt / Annuity';
  owner: string;
  action: string;
  amountLabel: string;
  notes: string;
}

export interface PlanStressPlaybookReport {
  baselineFinalRealWealth: number;
  evaluatedWithoutGuardrails: boolean;
  sensitivityRows: SensitivityRow[];
  sensitivityByAge: SensitivityAgeTable[];
  survivorScenarios: SurvivorScenarioResult[];
  liquidityRunway: LiquidityRunwayRow[];
  minRunwayYears: number;
  minRunwayAge: number;
  minEssentialRunwayYears: number;
  minEssentialRunwayAge: number;
  essentialFloorReal: number;
  recommendedBufferTopUp: number;
  playbookItems: ActionPlaybookItem[];
}

function getUkTaxYearLabel(dateOrYear: string | number): string {
  if (typeof dateOrYear === 'string' && /^\d{4}-\d{2}-\d{2}/.test(dateOrYear)) {
    const [yStr, mStr, dStr] = dateOrYear.split('-');
    const y = Number(yStr);
    const m = Number(mStr);
    const d = Number(dStr);
    const startYear = m < 4 || (m === 4 && d < 6) ? y - 1 : y;
    return `${startYear}/${String((startYear + 1) % 100).padStart(2, '0')}`;
  }
  const y = Number(dateOrYear) || new Date().getFullYear();
  return `${y}/${String((y + 1) % 100).padStart(2, '0')}`;
}

function summarizeProjectionAtAge(profile: UserProfile, proj: YearProjection[], targetAge?: number) {
  const slice = targetAge !== undefined ? proj.filter((r) => r.age <= targetAge) : proj;
  const last = slice[slice.length - 1] || proj[proj.length - 1];
  const infl = Math.pow(
    1 + (profile.expectedInflationRate ?? 2.5) / 100,
    Math.max(0, (last?.age ?? 100) - (profile.currentAge || 50))
  );
  const finalRealWealth = Math.round((last?.totalPot || 0) / Math.max(0.01, infl));
  const shortfalls = slice.filter((r) => r.isRetired && (r.incomeShortfall || 0) > 1);
  const firstShortfallAge = shortfalls.length > 0 ? shortfalls[0].age : null;
  const totalShortfallNominal = Math.round(shortfalls.reduce((s, r) => s + (r.incomeShortfall || 0), 0));
  const totalTaxNominal = Math.round(slice.filter((r) => r.isRetired).reduce((s, r) => s + (r.totalTaxPaid || 0), 0));
  return { finalRealWealth, firstShortfallAge, totalShortfallNominal, totalTaxNominal };
}

function summarizeProjection(profile: UserProfile, proj: YearProjection[]) {
  return summarizeProjectionAtAge(profile, proj);
}

function shiftSpendingTargets(profile: UserProfile, annualDelta: number): UserProfile {
  const nextBase = Math.max(0, (profile.targetRetirementIncomeAnnual || 30000) + annualDelta);
  const sp = profile.spendingPhases;
  return {
    ...profile,
    targetRetirementIncomeAnnual: nextBase,
    ...(sp?.enabled
      ? {
          spendingPhases: {
            ...sp,
            goGoIncomeAnnual: Math.max(0, (sp.goGoIncomeAnnual || nextBase) + annualDelta),
            slowGoIncomeAnnual: Math.max(0, (sp.slowGoIncomeAnnual || nextBase) + annualDelta),
            noGoIncomeAnnual: Math.max(0, (sp.noGoIncomeAnnual || nextBase) + annualDelta),
            customRanges: sp.customRanges?.map((r) => ({
              ...r,
              annualTargetIncome: Math.max(0, (r.annualTargetIncome || 0) + annualDelta),
            })),
          },
        }
      : {}),
  };
}

function scaleSpendingTargets(profile: UserProfile, factor: number): UserProfile {
  const nextBase = Math.round((profile.targetRetirementIncomeAnnual || 30000) * factor);
  const sp = profile.spendingPhases;
  return {
    ...profile,
    targetRetirementIncomeAnnual: nextBase,
    essentialRetirementIncomeAnnual: Math.round((profile.essentialRetirementIncomeAnnual || nextBase * 0.65) * factor),
    ...(sp?.enabled
      ? {
          spendingPhases: {
            ...sp,
            goGoIncomeAnnual: Math.round((sp.goGoIncomeAnnual || nextBase) * factor),
            slowGoIncomeAnnual: Math.round((sp.slowGoIncomeAnnual || nextBase) * factor),
            noGoIncomeAnnual: Math.round((sp.noGoIncomeAnnual || nextBase) * factor),
            customRanges: sp.customRanges?.map((r) => ({
              ...r,
              annualTargetIncome: Math.round((r.annualTargetIncome || 0) * factor),
            })),
          },
        }
      : {}),
  };
}

function shiftProfileReturns(profile: UserProfile, deltaPercent: number): UserProfile {
  const curPre = profile.expectedInvestmentReturn ?? 6.5;
  const curPost = profile.postRetirementReturn ?? 4.5;
  const aa = profile.assetAllocationSplit;
  return {
    ...profile,
    expectedInvestmentReturn: Math.max(0, curPre + deltaPercent),
    postRetirementReturn: Math.max(0, curPost + deltaPercent),
    ...(aa?.enabled && aa.assetClassReturns
      ? {
          assetAllocationSplit: {
            ...aa,
            assetClassReturns: {
              ...aa.assetClassReturns,
              equityReturn: Math.max(0, (aa.assetClassReturns.equityReturn ?? 8.0) + deltaPercent),
              bondReturn: Math.max(0, (aa.assetClassReturns.bondReturn ?? 4.0) + deltaPercent),
              cashReturn: Math.max(0, (aa.assetClassReturns.cashReturn ?? 2.0) + deltaPercent),
            },
          },
        }
      : {}),
  };
}

export function computeSensitivityMatrix(
  profile: UserProfile,
  pots: InvestmentPots,
  baselineProjections?: YearProjection[]
): { baselineFinalRealWealth: number; evaluatedWithoutGuardrails: boolean; rows: SensitivityRow[]; byAge: SensitivityAgeTable[] } {
  // Suspend Guyton-Klinger guardrails during sensitivity stress tests so negative shocks (e.g. State Pension cut/delay)
  // reflect their true capital cost at constant planned spending instead of appearing to increase wealth via hidden spending cuts.
  const evaluatedWithoutGuardrails = Boolean(profile.dynamicSpendingRules?.enabled);
  const evalProfile: UserProfile = evaluatedWithoutGuardrails
    ? { ...profile, dynamicSpendingRules: { ...profile.dynamicSpendingRules!, enabled: false } }
    : profile;
  const baseProj =
    !evaluatedWithoutGuardrails && baselineProjections && baselineProjections.length > 0
      ? baselineProjections
      : generateProjections(evalProfile, pots);
  const baseStats = summarizeProjection(evalProfile, baseProj);

  const curInf = evalProfile.expectedInflationRate ?? 2.5;
  const curRet = getEffectiveRetirementAge(evalProfile, false);
  const curAge = evalProfile.currentAge || 50;
  const curSp = evalProfile.statePensionAmountAnnual ?? STATE_PENSION_FULL_ANNUAL;
  const curPartSp = evalProfile.partnerStatePensionAmountAnnual ?? curSp;

  const activeFixedStreams = (evalProfile.fixedIncomeStreams || []).filter(
    (s) => s.enabled !== false && (s.annualAmount || 0) > 0 && ((s.owner || 'primary') !== 'partner' || evalProfile.isCouplePlanning)
  );
  const hasPipOrFixedIncome = activeFixedStreams.length > 0;
  const pipLabel = activeFixedStreams.some((s) => /\bpip\b|independence/i.test(s.name || ''))
    ? 'PIP / Fixed Income'
    : 'Fixed Income Streams';

  const variants: Array<{ id: string; label: string; category: SensitivityRow['category']; mod: UserProfile }> = [
    {
      id: 'ret_minus_1',
      label: 'Investment Returns -1.0% p.a.',
      category: 'Returns',
      mod: shiftProfileReturns(evalProfile, -1.0),
    },
    {
      id: 'ret_minus_15',
      label: 'Investment Returns -1.5% p.a.',
      category: 'Returns',
      mod: shiftProfileReturns(evalProfile, -1.5),
    },
    {
      id: 'inf_plus_1',
      label: `Higher Inflation (+1.0% -> ${(curInf + 1.0).toFixed(1)}% CPI)`,
      category: 'Inflation',
      mod: {
        ...evalProfile,
        expectedInflationRate: curInf + 1.0,
      },
    },
    {
      id: 'stagflation_combo',
      label: `Combined Stagflation (-1.0% Ret & +1.0% CPI)`,
      category: 'Inflation',
      mod: {
        ...shiftProfileReturns(evalProfile, -1.0),
        expectedInflationRate: curInf + 1.0,
      },
    },
    {
      id: 'sp_cut_25',
      label: 'State Pension Cut by 25% (Policy Risk)',
      category: 'Policy',
      mod: {
        ...evalProfile,
        ...(evalProfile.statePensionAmountAnnual !== undefined
          ? { statePensionAmountAnnual: evalProfile.statePensionAmountAnnual * 0.75 }
          : {}),
        fullStatePensionAmount: (evalProfile.fullStatePensionAmount ?? STATE_PENSION_FULL_ANNUAL) * 0.75,
        ...(evalProfile.partnerStatePensionAmountAnnual !== undefined
          ? { partnerStatePensionAmountAnnual: evalProfile.partnerStatePensionAmountAnnual * 0.75 }
          : {}),
        partnerFullStatePensionAmount: (evalProfile.partnerFullStatePensionAmount ?? evalProfile.fullStatePensionAmount ?? STATE_PENSION_FULL_ANNUAL) * 0.75,
      },
    },
    {
      id: 'sp_delay_2y',
      label: `State Pension Delayed +2 Years (Age ${(evalProfile.statePensionAge || 67) + 2})`,
      category: 'Policy',
      mod: {
        ...evalProfile,
        statePensionAge: (evalProfile.statePensionAge || 67) + 2,
        partnerStatePensionAge: (evalProfile.partnerStatePensionAge || 67) + 2,
      },
    },
    ...(hasPipOrFixedIncome
      ? [
          {
            id: 'fixed_inc_ends_spa',
            label: `${pipLabel} Ends at State Pension Age`,
            category: 'Policy' as const,
            mod: {
              ...evalProfile,
              fixedIncomeStreams: (evalProfile.fixedIncomeStreams || []).map((s) => {
                if (s.enabled === false) return s;
                const spa = (s.owner || 'primary') === 'partner'
                  ? (evalProfile.partnerStatePensionAge || 67)
                  : (evalProfile.statePensionAge || 67);
                const cappedEnd = s.endAge !== undefined ? Math.min(s.endAge, spa) : spa;
                return { ...s, endAge: cappedEnd };
              }),
            },
          },
          {
            id: 'fixed_inc_removed',
            label: `${pipLabel} Removed (Without Benefit)`,
            category: 'Policy' as const,
            mod: {
              ...evalProfile,
              fixedIncomeStreams: (evalProfile.fixedIncomeStreams || []).map((s) => ({ ...s, enabled: false })),
            },
          },
        ]
      : []),
    ...(curRet > curAge + 1
      ? [
          {
            id: 'retire_1y_earlier',
            label: `Retire 1 Year Earlier (Age ${curRet - 1})`,
            category: 'Timing' as const,
            mod: {
              ...evalProfile,
              targetRetirementAge: curRet - 1,
              targetRetirementInputMode: 'age' as const,
            },
          },
        ]
      : []),
    {
      id: 'retire_1y_later',
      label: `Retire 1 Year Later (Age ${curRet + 1})`,
      category: 'Timing',
      mod: {
        ...evalProfile,
        targetRetirementAge: curRet + 1,
        targetRetirementInputMode: 'age' as const,
      },
    },
    {
      id: 'spend_plus_3k',
      label: 'Higher Spending (+£3,000/yr Real)',
      category: 'Spending',
      mod: shiftSpendingTargets(evalProfile, 3000),
    },
    {
      id: 'spend_plus_5k',
      label: 'Higher Spending (+£5,000/yr Real)',
      category: 'Spending',
      mod: shiftSpendingTargets(evalProfile, 5000),
    },
  ];

  const variantRuns = variants.map((v) => ({
    ...v,
    proj: generateProjections(v.mod, pots),
    gkProj: evaluatedWithoutGuardrails
      ? generateProjections({ ...v.mod, dynamicSpendingRules: { ...profile.dynamicSpendingRules!, enabled: true } }, pots)
      : null,
  }));

  const computeGkSpendMetrics = (vMod: UserProfile, gkRows: YearProjection[] | null, maxEvalAge?: number) => {
    if (!gkRows || gkRows.length === 0) return { gkAvgRealSpend: undefined, gkDeliveryPct: undefined };
    const inf = (vMod.expectedInflationRate ?? 2.5) / 100;
    const baseAge = vMod.currentAge || 50;
    const retSlices = gkRows.filter((r) => r.isRetired && (maxEvalAge === undefined || r.age <= maxEvalAge));
    if (retSlices.length === 0) return { gkAvgRealSpend: undefined, gkDeliveryPct: undefined };
    let sumRealSpend = 0;
    let sumRealOrig = 0;
    for (const r of retSlices) {
      const def = Math.pow(1 + inf, Math.max(0, r.age - baseAge));
      const actualNom = Math.min(r.targetRetirementIncome || 0, r.netLivingIncome ?? r.netRetirementIncome ?? 0);
      const origNom = r.originalTargetRetirementIncome ?? r.targetRetirementIncome ?? actualNom;
      sumRealSpend += actualNom / Math.max(0.01, def);
      sumRealOrig += origNom / Math.max(0.01, def);
    }
    return {
      gkAvgRealSpend: Math.round(sumRealSpend / retSlices.length),
      gkDeliveryPct: sumRealOrig > 0 ? Number(((sumRealSpend / sumRealOrig) * 100).toFixed(1)) : 100,
    };
  };

  const buildRowsAtAge = (targetAge?: number): { baselineRealWealth: number; rows: SensitivityRow[] } => {
    const bStats = summarizeProjectionAtAge(profile, baseProj, targetAge);
    const rList: SensitivityRow[] = variantRuns.map((v) => {
      const st = summarizeProjectionAtAge(v.mod, v.proj, targetAge);
      const gkMetrics = computeGkSpendMetrics(v.mod, v.gkProj, targetAge);
      const status: SensitivityRow['status'] =
        st.firstShortfallAge !== null
          ? 'At Risk'
          : st.finalRealWealth < Math.max(50000, bStats.finalRealWealth * 0.25)
          ? 'Watch'
          : 'Resilient';
      return {
        id: v.id,
        label: v.label,
        category: v.category,
        finalRealWealth: st.finalRealWealth,
        deltaRealWealth: st.finalRealWealth - bStats.finalRealWealth,
        firstShortfallAge: st.firstShortfallAge,
        totalShortfallNominal: st.totalShortfallNominal,
        status,
        ...gkMetrics,
      };
    });
    return { baselineRealWealth: bStats.finalRealWealth, rows: rList };
  };

  const terminalSummary = buildRowsAtAge();
  const maxProjAge = baseProj[baseProj.length - 1]?.age ?? 100;
  const candidateAges = [100, 95, 90, 85, 80];
  const milestoneAges = candidateAges.filter((a) => a <= maxProjAge && a > curRet && baseProj.some((p) => p.age === a));
  if (milestoneAges.length === 0 || (maxProjAge !== 100 && !milestoneAges.includes(maxProjAge))) {
    milestoneAges.unshift(maxProjAge);
  }
  const byAge: SensitivityAgeTable[] = milestoneAges.map((age) => {
    const res = buildRowsAtAge(age);
    return {
      age,
      baselineRealWealth: res.baselineRealWealth,
      rows: res.rows,
    };
  });

  return { baselineFinalRealWealth: terminalSummary.baselineRealWealth, evaluatedWithoutGuardrails, rows: terminalSummary.rows, byAge };
}

function scaleSpendingFromAge(profile: UserProfile, fromAge: number, factor: number, horizonAge: number): UserProfile {
  const sp = profile.spendingPhases;
  const baseInc = profile.targetRetirementIncomeAnnual || 30000;
  const curAge = profile.currentAge || 50;
  const startRet = getEffectiveRetirementAge(profile, false);

  // Build age-by-age custom ranges that keep 100% before `fromAge` and apply `factor` from `fromAge` onward
  const ranges: Array<{ id: string; name: string; startAge: number; endAge: number; annualTargetIncome: number }> = [];
  const getOrigTarget = (a: number): number => {
    if (sp?.enabled && sp.customRanges && sp.customRanges.length > 0) {
      const hit = sp.customRanges.find((r) => a >= r.startAge && a <= (r.endAge ?? horizonAge));
      if (hit) return hit.annualTargetIncome || baseInc;
    }
    if (sp?.enabled) {
      const goEnd = sp.goGoEndAge ?? 72;
      const slowEnd = sp.slowGoEndAge ?? 82;
      if (a <= goEnd) return sp.goGoIncomeAnnual || baseInc;
      if (a <= slowEnd) return sp.slowGoIncomeAnnual || baseInc;
      return sp.noGoIncomeAnnual || baseInc;
    }
    return baseInc;
  };

  let segStart = Math.min(curAge, startRet);
  let segVal = Math.round(getOrigTarget(segStart) * (segStart >= fromAge ? factor : 1));
  for (let a = segStart + 1; a <= horizonAge; a++) {
    const val = Math.round(getOrigTarget(a) * (a >= fromAge ? factor : 1));
    if (val !== segVal) {
      ranges.push({
        id: `surv_rng_${segStart}_${a - 1}`,
        name: segStart >= fromAge ? `Survivor (${Math.round(factor * 100)}%)` : 'Couple (100%)',
        startAge: segStart,
        endAge: a - 1,
        annualTargetIncome: segVal,
      });
      segStart = a;
      segVal = val;
    }
  }
  ranges.push({
    id: `surv_rng_${segStart}_${horizonAge}`,
    name: segStart >= fromAge ? `Survivor (${Math.round(factor * 100)}%)` : 'Couple (100%)',
    startAge: segStart,
    endAge: horizonAge,
    annualTargetIncome: segVal,
  });

  return {
    ...profile,
    spendingPhases: {
      ...(sp || {}),
      enabled: true,
      customRanges: ranges,
    },
  };
}

function computeProRataStatePension(
  explicitAnnual: number | undefined,
  qualifyingYears: number | undefined,
  fullAmount: number | undefined
): number {
  if (explicitAnnual !== undefined) return explicitAnnual;
  const years = qualifyingYears ?? 35;
  const fullAmt = fullAmount ?? STATE_PENSION_FULL_ANNUAL;
  return years >= 10 ? Math.round((Math.min(35, years) / 35) * fullAmt * 100) / 100 : 0;
}

export function computeSurvivorStressTests(
  profile: UserProfile,
  pots: InvestmentPots,
  baselineProjections?: YearProjection[]
): SurvivorScenarioResult[] {
  if (!profile.isCouplePlanning) return [];

  const baseProj = baselineProjections && baselineProjections.length > 0 ? baselineProjections : generateProjections(profile, pots);
  const baseStats = summarizeProjection(profile, baseProj);
  const primaryName = profile.name || 'Primary';
  const partnerName = profile.partnerName || 'Partner';
  const currentAge = profile.currentAge || 50;
  const partnerCurrentAge = profile.partnerCurrentAge ?? currentAge;
  const ageDelta = partnerCurrentAge - currentAge;
  const horizonAge = getProjectionEndAge(profile);
  const infRate = (profile.expectedInflationRate ?? 2.5) / 100;
  const targetRetAge = getEffectiveRetirementAge(profile, false);
  const priNmpa = getPensionAccessAge(profile);

  const baseTotalTaxReal = Math.round(
    baseProj
      .filter((r) => r.isRetired)
      .reduce((s, r) => s + (r.totalTaxPaid || 0) / Math.pow(1 + infRate, Math.max(0, r.age - currentAge)), 0)
  );

  const primarySp = profile.includeStatePension !== false
    ? computeProRataStatePension(profile.statePensionAmountAnnual, profile.qualifyingYears, profile.fullStatePensionAmount)
    : 0;
  const partnerSp = profile.partnerIncludeStatePension !== false
    ? computeProRataStatePension(
        profile.partnerStatePensionAmountAnnual,
        profile.partnerQualifyingYears,
        profile.partnerFullStatePensionAmount ?? profile.fullStatePensionAmount
      )
    : 0;
  const primaryDbAnnual = (profile.dbPensions || [])
    .filter((d) => d.enabled !== false && (d.owner || 'primary') !== 'partner')
    .reduce((s, d) => s + (d.annualIncome || 0), 0);
  const partnerDbAnnual = (profile.dbPensions || [])
    .filter((d) => d.enabled !== false && d.owner === 'partner')
    .reduce((s, d) => s + (d.annualIncome || 0), 0);
  const primaryFixedAnnual = (profile.fixedIncomeStreams || [])
    .filter((f) => f.enabled !== false && (f.owner || 'primary') !== 'partner')
    .reduce((s, f) => s + (f.annualAmount || 0), 0);
  const partnerFixedAnnual = (profile.fixedIncomeStreams || [])
    .filter((f) => f.enabled !== false && f.owner === 'partner')
    .reduce((s, f) => s + (f.annualAmount || 0), 0);

  const calcPeakMarginalRate = (rows: YearProjection[], baseAgeForInf: number): number => {
    let peak = 0;
    for (const r of rows) {
      if (!r.isRetired) continue;
      const taxPaid = r.totalTaxPaid || 0;
      if (taxPaid <= 1) continue;
      const def = Math.pow(1 + infRate, Math.max(0, r.age - baseAgeForInf));
      const taxableEst =
        (r.statePensionReceived || 0) +
        (r.dbPensionIncomeReceived || 0) +
        (r.annuityIncomeReceived || 0) +
        (r.taxableFixedIncomeReceived || 0) +
        Math.max(0, (r.pensionDrawdown || 0) - (r.pclsTaxFreeDrawnThisYear || 0));
      if (taxableEst > 125140 * def) peak = Math.max(peak, 45);
      else if (taxableEst > 50270 * def) peak = Math.max(peak, 40);
      else peak = Math.max(peak, 20);
    }
    return peak;
  };

  const testCases: Array<{ id: string; label: string; deceasedOwner: 'primary' | 'partner'; deathAgePrimary: number; retention: number }> = [];

  // Early-retirement / Pre-NMPA bridge death test when retiring before pension access
  if (targetRetAge < priNmpa && targetRetAge + 2 < priNmpa) {
    const bridgeDeathAge = Math.max(currentAge + 2, Math.min(priNmpa - 1, targetRetAge + 2));
    testCases.push({
      id: 'pri_dies_bridge',
      label: `${primaryName} Passes Early @ Age ${bridgeDeathAge} (Bridge / Pre-75)`,
      deceasedOwner: 'primary',
      deathAgePrimary: bridgeDeathAge,
      retention: 0.75,
    });
  }

  testCases.push(
    {
      id: 'pri_dies_65',
      label: `${primaryName} Passes @ Age 65 (${partnerName} Age ${65 + ageDelta}, Pre-75)`,
      deceasedOwner: 'primary',
      deathAgePrimary: Math.max(currentAge + 2, 65),
      retention: 0.75,
    },
    {
      id: 'pri_dies_75',
      label: `${primaryName} Passes @ Age 75 (${partnerName} Age ${75 + ageDelta}, Post-75)`,
      deceasedOwner: 'primary',
      deathAgePrimary: Math.max(currentAge + 2, 75),
      retention: 0.75,
    },
    {
      id: 'part_dies_70',
      label: `${partnerName} Passes @ Age ${70 + ageDelta} (${primaryName} Age 70, ${(70 + ageDelta) < 75 ? 'Pre-75' : 'Post-75'})`,
      deceasedOwner: 'partner',
      deathAgePrimary: Math.max(currentAge + 2, 70),
      retention: 0.75,
    }
  );

  const runPartnerPasses = (deathAgePrimary: number, retention: number) => {
    const partnerDeathAge = deathAgePrimary + ageDelta;
    // Retain 50% of partner's DB pension(s) for surviving primary spouse from deathAgePrimary (or partner DB start age if later)
    const partnerDbSurvivorStreams = (profile.dbPensions || [])
      .filter((d) => d.enabled !== false && d.owner === 'partner' && (d.annualIncome || 0) > 0)
      .map((d) => ({
        ...d,
        id: `${d.id || 'partner_db'}_survivor_50`,
        name: `${d.name || 'Partner DB'} (50% Survivor)`,
        owner: 'primary' as const,
        startAge: Math.max(deathAgePrimary, (d.startAge || 65) - ageDelta),
        endAge: d.endAge !== undefined && d.endAge > 0 ? Math.max(0, d.endAge - ageDelta) : d.endAge,
        annualIncome: Math.round((d.annualIncome || 0) * 0.5),
        taxFreeLumpSum: 0,
      }));
    const dbPensionsWithSurvivor = partnerDbSurvivorStreams.length > 0
      ? [...(profile.dbPensions || []), ...partnerDbSurvivorStreams]
      : profile.dbPensions;
    // Scale spending ONLY from deathAgePrimary onward (100% couple spending preserved before death!)
    const scaled = scaleSpendingFromAge(
      {
        ...profile,
        partnerLifeExpectancyAge: partnerDeathAge,
        dbPensions: dbPensionsWithSurvivor,
      },
      deathAgePrimary,
      retention,
      horizonAge
    );
    const proj = generateProjections(scaled, pots);
    const st = summarizeProjection(scaled, proj);
    const postDeathRows = proj.filter((r) => r.age >= deathAgePrimary);
    const totalTaxReal = Math.round(
      proj
        .filter((r) => r.isRetired)
        .reduce((s, r) => s + (r.totalTaxPaid || 0) / Math.pow(1 + infRate, Math.max(0, r.age - currentAge)), 0)
    );
    return {
      st,
      totalTaxReal,
      peakMarginalRatePct: calcPeakMarginalRate(postDeathRows, currentAge),
    };
  };

  const runPrimaryPasses = (deathAgePrimary: number, retention: number) => {
    const snapAtDeath = baseProj.find((r) => r.age === deathAgePrimary) || baseProj[baseProj.length - 1];
    const survivorAgeAtDeath = deathAgePrimary + ageDelta;
    const isPre75Death = deathAgePrimary < 75;
    // Deflate nominal pots at death back to Today's £ so pots, spending, State Pension & UK tax bands share the exact same base year!
    const inflAtDeath = Math.pow(1 + infRate, Math.max(0, deathAgePrimary - currentAge));
    const toRealAtDeath = (nomVal: number | undefined) => Math.max(0, (nomVal || 0) / Math.max(0.01, inflAtDeath));

    const priPenReal = toRealAtDeath(snapAtDeath?.primaryPensionPot ?? (snapAtDeath?.pensionPot || 0));
    const partPenReal = toRealAtDeath(snapAtDeath?.partnerPensionPot ?? 0);

    // HMRC Age-75 Rule:
    // - Death BEFORE Age 75: Deceased's DC pension passes into Beneficiary Flexi-Access Drawdown (0% income tax for survivor's lifetime!)
    // - Death AT/AFTER Age 75: Deceased's DC pension is 100% taxable at survivor's marginal income-tax rate (no second 25% PCLS!)
    const survivorOwnPensionReal = isPre75Death ? partPenReal : partPenReal + priPenReal;
    const inheritedTaxFreePensionReal = isPre75Death ? priPenReal : 0;

    // Shift spending phases to survivor's age axis and scale to retention %
    const spOrig = profile.spendingPhases;
    const shiftedSpendingPhases = spOrig?.enabled
      ? {
          ...spOrig,
          goGoEndAge: (spOrig.goGoEndAge ?? 72) + ageDelta,
          slowGoEndAge: (spOrig.slowGoEndAge ?? 82) + ageDelta,
          customRanges: spOrig.customRanges?.map((r) => ({
            ...r,
            startAge: r.startAge + ageDelta,
            endAge: r.endAge !== undefined ? r.endAge + ageDelta : undefined,
          })),
        }
      : spOrig;

    const survivorProfileBase: UserProfile = scaleSpendingTargets(
      {
        ...profile,
        name: partnerName,
        currentAge: survivorAgeAtDeath,
        targetRetirementAge: survivorAgeAtDeath,
        targetRetirementInputMode: 'age',
        targetRetirementDate: undefined,
        lifeExpectancyAge: Math.max(survivorAgeAtDeath + 5, profile.partnerLifeExpectancyAge || profile.lifeExpectancyAge || 100),
        pensionAccessAge: getPartnerPensionAccessAge(profile),
        statePensionAge: profile.partnerStatePensionAge || 67,
        includeStatePension: profile.partnerIncludeStatePension !== false,
        qualifyingYears: profile.partnerQualifyingYears,
        statePensionAmountAnnual: partnerSp,
        grossAnnualSalary: 0,
        isCouplePlanning: false,
        partnerPots: undefined,
        spendingPhases: shiftedSpendingPhases,
        // Prevent accidental second 25% PCLS on post-75 inherited pension; cap LSA to partner's own remaining entitlement
        crystallisationMode: 'ufpls',
        takeLumpSumAtStart: false,
        crystallisationTranches: [],
        preferUfplsFromUncrystallised: false,
        lsaProtectionType: 'custom',
        customLsaAllowance: isPre75Death
          ? Math.max(0, Math.round(snapAtDeath?.partnerLsaRemaining ?? 268275))
          : Math.min(Math.round(partPenReal * 0.25), Math.max(0, Math.round(snapAtDeath?.partnerLsaRemaining ?? 268275))),
        // 50% DB survivor pension retained for surviving spouse
        dbPensions: (profile.dbPensions || [])
          .filter((d) => d.enabled !== false)
          .map((d) => ({
            ...d,
            owner: 'primary' as const,
            startAge: Math.max(survivorAgeAtDeath, (d.owner === 'partner' ? d.startAge : d.startAge + ageDelta)),
            endAge: (d.owner || 'primary') !== 'partner' && d.endAge !== undefined && d.endAge > 0
              ? Math.max(0, d.endAge + ageDelta)
              : d.endAge,
            annualIncome: (d.owner || 'primary') !== 'partner' ? Math.round((d.annualIncome || 0) * 0.5) : d.annualIncome,
            taxFreeLumpSum: 0,
          })),
        fixedIncomeStreams: (profile.fixedIncomeStreams || [])
          .filter((f) => f.enabled !== false && f.owner === 'partner')
          .map((f) => ({ ...f, owner: 'primary' as const })),
        oneOffContributions: [],
        potTransfers: [],
        decumulationLifeEvents: (profile.decumulationLifeEvents || [])
          .filter((e) => e.enabled !== false && (e.owner === 'partner' ? e.age > survivorAgeAtDeath : e.age > deathAgePrimary))
          .map((e) => ({ ...e, owner: 'primary' as const, age: e.owner === 'partner' ? e.age : e.age + ageDelta })),
        giltLadderConfig: undefined,
        partnerGiltLadderConfig: undefined,
        drawdownPhases: undefined,
        drawdownStrategy: 'tax_optimizer',
      },
      retention
    );

    const survivorPots: InvestmentPots = {
      workplacePensionBalance: 0,
      workplacePensionMonthlyEmployee: 0,
      workplacePensionMonthlyEmployeeType: 'percent',
      employerMatchPercentage: 0,
      sippBalance: survivorOwnPensionReal,
      sippMonthlyContribution: 0,
      // Pre-75 inherited DC pension behaves identically to a 0%-tax wrapper (Beneficiary FAD); ISA passes via tax-free APS
      stocksAndSharesIsaBalance: toRealAtDeath(snapAtDeath?.stocksAndSharesIsaPot ?? snapAtDeath?.isaPot ?? 0) + inheritedTaxFreePensionReal,
      stocksAndSharesIsaMonthlyContribution: 0,
      cashIsaBalance: toRealAtDeath(snapAtDeath?.cashIsaPot),
      cashIsaMonthlyContribution: 0,
      lisaBalance: toRealAtDeath(snapAtDeath?.lisaPot),
      lisaMonthlyContribution: 0,
      giaBalance: toRealAtDeath(snapAtDeath?.giaPot),
      giaMonthlyContribution: 0,
      cashSavingsBalance: toRealAtDeath(snapAtDeath?.cashSavingsPot) + toRealAtDeath(snapAtDeath?.giltLadderPot),
      cashSavingsMonthlyContribution: 0,
      premiumBondsBalance: Math.min(50000, toRealAtDeath(snapAtDeath?.premiumBondsPot)),
      premiumBondsMonthlyContribution: 0,
    };
    if (toRealAtDeath(snapAtDeath?.premiumBondsPot) > 50000) {
      survivorPots.cashSavingsBalance += toRealAtDeath(snapAtDeath?.premiumBondsPot) - 50000;
    }

    const survProj = generateProjections(survivorProfileBase, survivorPots);
    const survLast = survProj[survProj.length - 1];
    const inflPostDeath = Math.pow(1 + infRate, Math.max(0, (survLast?.age ?? 100) - survivorAgeAtDeath));
    const survFinalReal = Math.round((survLast?.totalPot || 0) / Math.max(0.01, inflPostDeath));
    const survShortfalls = survProj.filter((r) => r.isRetired && (r.incomeShortfall || 0) > 1);
    const firstShortfallAge = survShortfalls.length > 0 ? survShortfalls[0].age : null;

    // Combine pre-death couple tax + post-death survivor tax (both in Today's £ real and Nominal £)
    const preDeathTaxNom = baseProj.filter((r) => r.isRetired && r.age < deathAgePrimary).reduce((s, r) => s + (r.totalTaxPaid || 0), 0);
    const preDeathTaxReal = baseProj
      .filter((r) => r.isRetired && r.age < deathAgePrimary)
      .reduce((s, r) => s + (r.totalTaxPaid || 0) / Math.pow(1 + infRate, Math.max(0, r.age - currentAge)), 0);
    const postDeathTaxReal = survProj
      .filter((r) => r.isRetired)
      .reduce((s, r) => s + (r.totalTaxPaid || 0) / Math.pow(1 + infRate, Math.max(0, r.age - survivorAgeAtDeath)), 0);
    const postDeathTaxNom = survProj
      .filter((r) => r.isRetired)
      .reduce((s, r) => s + (r.totalTaxPaid || 0) * inflAtDeath, 0);

    return {
      isSolvent: firstShortfallAge === null,
      firstShortfallAge,
      finalRealWealth: survFinalReal,
      totalTaxNominal: Math.round(preDeathTaxNom + postDeathTaxNom),
      totalTaxReal: Math.round(preDeathTaxReal + postDeathTaxReal),
      peakMarginalRatePct: calcPeakMarginalRate(survProj, survivorAgeAtDeath),
      endAge: survLast?.age ?? 100,
    };
  };

  return testCases
    .filter((tc) => tc.deathAgePrimary < horizonAge)
    .map((tc) => {
      if (tc.deceasedOwner === 'partner') {
        const res75 = runPartnerPasses(tc.deathAgePrimary, tc.retention);
        const res85 = runPartnerPasses(tc.deathAgePrimary, 0.85);
        const partnerDeathAge = tc.deathAgePrimary + ageDelta;
        const isPre75 = partnerDeathAge < 75;
        const lostParts: string[] = [];
        if (partnerSp > 0) lostParts.push(`SP £${Math.round(partnerSp).toLocaleString()}`);
        if (partnerDbAnnual > 0) lostParts.push(`50% DB £${Math.round(partnerDbAnnual * 0.5).toLocaleString()}`);
        if (partnerFixedAnnual > 0) lostParts.push(`Fixed/PIP £${Math.round(partnerFixedAnnual).toLocaleString()}`);
        const lostTotal = Math.round(partnerSp + partnerDbAnnual * 0.5 + partnerFixedAnnual);
        const taxDeltaReal = res75.totalTaxReal - baseTotalTaxReal;
        const snapAtDeath = baseProj.find((r) => r.age === tc.deathAgePrimary) || baseProj[baseProj.length - 1];
        const inheritedPartnerDcAtDeath = snapAtDeath?.partnerPensionPot ?? 0;
        const partnerLsaCap = getPartnerLsaLimit(profile);
        const partnerLsaUsed = Math.max(0, partnerLsaCap - (snapAtDeath?.partnerLsaRemaining ?? partnerLsaCap));
        const partnerLsdbaLimit = getPartnerLsdbaLimit(profile);
        const partnerExceedsLsdba = isPre75 && (inheritedPartnerDcAtDeath + partnerLsaUsed > partnerLsdbaLimit);
        const lsdbaNote = partnerExceedsLsdba
          ? `Beneficiary FAD avoids LSDBA (£${partnerLsdbaLimit.toLocaleString()}) lump-sum tax on £${Math.round(inheritedPartnerDcAtDeath).toLocaleString()} inherited DC`
          : undefined;

        return {
          id: tc.id,
          label: tc.label,
          deceasedOwner: 'partner',
          deathAgePrimary: tc.deathAgePrimary,
          survivorName: primaryName,
          expenseRetentionPercent: Math.round(tc.retention * 100),
          isSolvent: res75.st.firstShortfallAge === null,
          firstShortfallAge: res75.st.firstShortfallAge,
          finalRealWealth: res75.st.finalRealWealth,
          lifetimeTaxDeltaNominal: res75.st.totalTaxNominal - baseStats.totalTaxNominal,
          lifetimeTaxDeltaReal: taxDeltaReal,
          lostGuaranteedIncomeAnnual: lostTotal,
          lostIncomeBreakdown: lostParts.join(' + ') || '£0',
          pensionTaxRuleLabel: isPre75 ? 'Pre-75 (0% Tax FAD)' : 'Post-75 (Marginal Tax)',
          peakMarginalRatePct: res75.peakMarginalRatePct,
          isSolvent85: res85.st.firstShortfallAge === null,
          firstShortfallAge85: res85.st.firstShortfallAge,
          finalRealWealth85: res85.st.finalRealWealth,
          ...(lsdbaNote ? { lsdbaNote } : {}),
          summaryNote:
            res75.st.firstShortfallAge === null
              ? `${primaryName} stays solvent to Age ${horizonAge} (${res85.st.firstShortfallAge === null ? `also solvent @ 85%: £${res85.st.finalRealWealth.toLocaleString()} real` : `85% spend shortfalls @ Age ${res85.st.firstShortfallAge}`}; ${isPre75 ? 'Pre-75 0% tax Beneficiary FAD' : `Post-75 taxable DC, peak ${res75.peakMarginalRatePct}% tax`}, loses ${lostParts.join(' + ')}/yr${lsdbaNote ? `; ${lsdbaNote}` : ''}).`
              : `Shortfall begins at Age ${res75.st.firstShortfallAge} after losing ${lostParts.join(' + ')}/yr & 1 Personal Allowance${lsdbaNote ? ` (${lsdbaNote})` : ''}.`,
        };
      }

      const res75 = runPrimaryPasses(tc.deathAgePrimary, tc.retention);
      const res85 = runPrimaryPasses(tc.deathAgePrimary, 0.85);
      const isPre75 = tc.deathAgePrimary < 75;
      const lostParts: string[] = [];
      if (primarySp > 0) lostParts.push(`SP £${Math.round(primarySp).toLocaleString()}`);
      if (primaryDbAnnual > 0) lostParts.push(`50% DB £${Math.round(primaryDbAnnual * 0.5).toLocaleString()}`);
      if (primaryFixedAnnual > 0) lostParts.push(`Fixed £${Math.round(primaryFixedAnnual).toLocaleString()}`);
      const lostTotal = Math.round(primarySp + primaryDbAnnual * 0.5 + primaryFixedAnnual);
      const taxDeltaReal = res75.totalTaxReal - baseTotalTaxReal;
      const snapAtPriDeath = baseProj.find((r) => r.age === tc.deathAgePrimary) || baseProj[baseProj.length - 1];
      const inheritedPrimaryDcAtDeath = snapAtPriDeath?.primaryPensionPot ?? (snapAtPriDeath?.pensionPot || 0);
      const primaryLsaCap = getLsaLimit(profile);
      const primaryLsaUsed = Math.max(0, primaryLsaCap - (snapAtPriDeath?.primaryLsaRemaining ?? primaryLsaCap));
      const primaryLsdbaLimit = getLsdbaLimit(profile);
      const primaryExceedsLsdba = isPre75 && (inheritedPrimaryDcAtDeath + primaryLsaUsed > primaryLsdbaLimit);
      const priLsdbaNote = primaryExceedsLsdba
        ? `Beneficiary FAD avoids LSDBA (£${primaryLsdbaLimit.toLocaleString()}) lump-sum tax on £${Math.round(inheritedPrimaryDcAtDeath).toLocaleString()} inherited DC`
        : undefined;

      return {
        id: tc.id,
        label: tc.label,
        deceasedOwner: 'primary',
        deathAgePrimary: tc.deathAgePrimary,
        survivorName: partnerName,
        expenseRetentionPercent: Math.round(tc.retention * 100),
        isSolvent: res75.isSolvent,
        firstShortfallAge: res75.firstShortfallAge,
        finalRealWealth: res75.finalRealWealth,
        lifetimeTaxDeltaNominal: res75.totalTaxNominal - baseStats.totalTaxNominal,
        lifetimeTaxDeltaReal: taxDeltaReal,
        lostGuaranteedIncomeAnnual: lostTotal,
        lostIncomeBreakdown: lostParts.join(' + ') || '£0',
        pensionTaxRuleLabel: isPre75 ? 'Pre-75 (0% Tax FAD)' : 'Post-75 (Marginal Tax)',
        peakMarginalRatePct: res75.peakMarginalRatePct,
        isSolvent85: res85.isSolvent,
        firstShortfallAge85: res85.firstShortfallAge,
        finalRealWealth85: res85.finalRealWealth,
        ...(priLsdbaNote ? { lsdbaNote: priLsdbaNote } : {}),
        summaryNote: res75.isSolvent
          ? `${partnerName} stays solvent to Age ${res75.endAge} (${res85.isSolvent ? `also solvent @ 85%: £${res85.finalRealWealth.toLocaleString()} real` : `85% spend shortfalls @ Age ${res85.firstShortfallAge}`}; ${isPre75 ? 'Pre-75 0% tax Beneficiary FAD' : `Post-75 taxable DC, peak ${res75.peakMarginalRatePct}% rate`}${priLsdbaNote ? `; ${priLsdbaNote}` : ''}).`
          : `${partnerName} faces a shortfall at Age ${res75.firstShortfallAge} (loses ${lostParts.join(' + ')}/yr & 1 Personal Allowance${priLsdbaNote ? `; ${priLsdbaNote}` : ''}).`,
      };
    });
}

export function computeLiquidityRunway(
  profile: UserProfile,
  projections: YearProjection[]
): {
  rows: LiquidityRunwayRow[];
  minRunwayYears: number;
  minRunwayAge: number;
  minEssentialRunwayYears: number;
  minEssentialRunwayAge: number;
  essentialFloorReal: number;
} {
  const retAge = getEffectiveRetirementAge(profile, false);
  const currentAge = profile.currentAge || 50;
  const infRate = (profile.expectedInflationRate ?? 2.5) / 100;
  const baseEssentialReal =
    profile.essentialRetirementIncomeAnnual && profile.essentialRetirementIncomeAnnual > 0
      ? profile.essentialRetirementIncomeAnnual
      : Math.round((profile.targetRetirementIncomeAnnual || 30000) * 0.65);
  const windowRows = (projections || []).filter((p) => p.age >= retAge && p.age <= retAge + 12);

  const rows: LiquidityRunwayRow[] = windowRows.map((p) => {
    const cashSavings = p.cashSavingsPot || 0;
    const premiumBonds = p.premiumBondsPot || 0;
    const cashIsa = p.cashIsaPot || 0;
    const giltLadder = p.giltLadderPot || 0;
    const totalLowRiskLiquid = cashSavings + premiumBonds + cashIsa + giltLadder;

    const spendablePenDraw = Math.max(0, (p.pensionDrawdown || 0) - (p.pclsReinvestedToPots || 0));
    // Include gilt maturity proceeds in annualPortfolioDraw so the gilt ladder (already inside totalLowRiskLiquid) is not double-counted
    const annualPortfolioDraw = spendablePenDraw + (p.isaDrawdown || 0) + (p.cashDrawdown || 0) + (p.giltLadderIncomeReceived || 0);
    const plannedCapitalOutflow = p.lifeEventsExpense || 0;
    // Include any unmet retirement income shortfall so depleted (£0) portfolios are never graded as 25y "Strong" runway
    const unmetShortfall = Math.max(0, p.incomeShortfall || 0);
    const totalAnnualCashNeed = annualPortfolioDraw + plannedCapitalOutflow + unmetShortfall;

    const runwayYears =
      totalAnnualCashNeed > 0
        ? Number(Math.min(25, totalLowRiskLiquid / totalAnnualCashNeed).toFixed(1))
        : 25;

    const status: LiquidityRunwayRow['status'] =
      runwayYears >= 2.0 ? 'Strong' : runwayYears >= 1.0 ? 'Adequate' : 'Tight';

    // Essential spending runway: low-risk liquid reserves vs (inflated essential floor - guaranteed income)
    const matchingStage = profile.spendingPhases?.enabled
      ? (profile.spendingPhases.customRanges || []).find((r) => p.age >= r.startAge && p.age <= r.endAge)
      : undefined;
    const essentialRealForAge =
      matchingStage?.essentialIncomeFloor && matchingStage.essentialIncomeFloor > 0
        ? matchingStage.essentialIncomeFloor
        : baseEssentialReal;
    const essentialNominalForAge = isEssentialFloorInflationLinked(profile)
      ? essentialRealForAge * Math.pow(1 + infRate, Math.max(0, p.age - currentAge))
      : essentialRealForAge;
    // Strictly separate statutory/contractual guaranteed income from health-assessed reviewable benefits (e.g. PIP)
    const statutoryGuaranteedIncome =
      (p.statePensionReceived || 0) +
      (p.dbPensionIncomeReceived || 0) +
      (p.annuityIncomeReceived || 0) +
      (p.taxableFixedIncomeReceived || 0);
    const reviewableBenefitsIncome = p.taxFreeFixedIncomeReceived || 0;
    const guaranteedIncome = statutoryGuaranteedIncome;
    const guaranteedIncomeWithReviewable = statutoryGuaranteedIncome + reviewableBenefitsIncome;
    const essentialCashNeed = Math.max(0, essentialNominalForAge - statutoryGuaranteedIncome);
    const essentialCoveredByGuaranteed = essentialCashNeed <= 1;
    const essentialCoveredWithReviewable = Math.max(0, essentialNominalForAge - guaranteedIncomeWithReviewable) <= 1;
    const essentialRunwayYears = essentialCoveredByGuaranteed
      ? 25
      : Number(Math.min(25, totalLowRiskLiquid / essentialCashNeed).toFixed(1));
    const essentialStatus: LiquidityRunwayRow['essentialStatus'] =
      essentialRunwayYears >= 2.0 ? 'Strong' : essentialRunwayYears >= 1.0 ? 'Adequate' : 'Tight';

    return {
      age: p.age,
      year: p.year,
      cashSavings: Math.round(cashSavings),
      premiumBonds: Math.round(premiumBonds),
      cashIsa: Math.round(cashIsa),
      giltLadder: Math.round(giltLadder),
      totalLowRiskLiquid: Math.round(totalLowRiskLiquid),
      annualPortfolioDraw: Math.round(annualPortfolioDraw),
      plannedCapitalOutflow: Math.round(plannedCapitalOutflow),
      totalAnnualCashNeed: Math.round(totalAnnualCashNeed),
      runwayYears,
      status,
      essentialTargetNominal: Math.round(essentialNominalForAge),
      guaranteedIncome: Math.round(guaranteedIncome),
      statutoryGuaranteedIncome: Math.round(statutoryGuaranteedIncome),
      reviewableBenefitsIncome: Math.round(reviewableBenefitsIncome),
      guaranteedIncomeWithReviewable: Math.round(guaranteedIncomeWithReviewable),
      essentialCashNeed: Math.round(essentialCashNeed),
      essentialRunwayYears,
      essentialCoveredByGuaranteed,
      essentialCoveredWithReviewable,
      essentialStatus,
    };
  });

  let minRunwayYears = rows.length > 0 ? rows[0].runwayYears : 0;
  let minRunwayAge = rows.length > 0 ? rows[0].age : retAge;
  let minEssentialRunwayYears = rows.length > 0 ? rows[0].essentialRunwayYears : 0;
  let minEssentialRunwayAge = rows.length > 0 ? rows[0].age : retAge;
  rows.forEach((r) => {
    if (r.runwayYears < minRunwayYears) {
      minRunwayYears = r.runwayYears;
      minRunwayAge = r.age;
    }
    if (r.essentialRunwayYears < minEssentialRunwayYears) {
      minEssentialRunwayYears = r.essentialRunwayYears;
      minEssentialRunwayAge = r.age;
    }
  });

  return {
    rows,
    minRunwayYears,
    minRunwayAge,
    minEssentialRunwayYears,
    minEssentialRunwayAge,
    essentialFloorReal: Math.round(baseEssentialReal),
  };
}

export function buildActionPlaybook(profile: UserProfile, projections?: YearProjection[]): ActionPlaybookItem[] {
  const items: ActionPlaybookItem[] = [];
  const baseYear = new Date().getFullYear();
  const currentAge = profile.currentAge || 50;
  const partnerCurrentAge = profile.partnerCurrentAge ?? currentAge;
  const primaryName = profile.name || 'Primary';
  const partnerName = profile.partnerName || 'Partner';
  const yearForPrimaryAge = (a: number) => baseYear + Math.max(0, a - currentAge);
  const getPrimaryAgeOnDate = (dateStr?: string, fallbackAge?: number, fallbackYear?: number): number => {
    if (dateStr && /^\d{4}-\d{2}-\d{2}/.test(dateStr) && profile.dateOfBirth && /^\d{4}-\d{2}-\d{2}/.test(profile.dateOfBirth)) {
      const [dy, dm, dd] = dateStr.slice(0, 10).split('-').map(Number);
      const [by, bm, bd] = profile.dateOfBirth.slice(0, 10).split('-').map(Number);
      let age = dy - by;
      if (dm < bm || (dm === bm && dd < bd)) age -= 1;
      return Math.max(0, age);
    }
    if (fallbackAge !== undefined) return fallbackAge;
    if (fallbackYear !== undefined) return currentAge + Math.max(0, fallbackYear - baseYear);
    return currentAge;
  };

  // 1. Scheduled Pot Transfers
  (profile.potTransfers || [])
    .filter((t) => t.enabled !== false)
    .forEach((t) => {
      const transferAge = t.transferAge ?? (t as { age?: number }).age;
      const y = t.transferDate ? Number(t.transferDate.slice(0, 4)) : yearForPrimaryAge(transferAge ?? currentAge);
      const ageAtY = getPrimaryAgeOnDate(t.transferDate, transferAge, y);
      const isIsaDestination =
        t.destinationPot === 'stocks_and_shares_isa' ||
        t.destinationPot === 'cash_isa' ||
        t.destinationPot === 'lisa';
      const hasMisleadingPensionGrossUp =
        isIsaDestination &&
        Boolean(t.description && /\b(gross|tax relief|annual allowance)\b/i.test(t.description));

      const actionText = t.name || `Transfer ${t.sourcePot} -> ${t.destinationPot}`;
      const notesText = hasMisleadingPensionGrossUp
        ? `ISA subscription (${t.transferDate || y}): £${Math.round(t.amount || 0).toLocaleString()} invested net (no pension tax-relief gross-up applies to ISA contributions).`
        : (t.description || `Date: ${t.transferDate || y}. Execute before 5 April tax-year deadline where applicable.`);

      items.push({
        sortKey: y * 100 + (t.transferDate ? Number(t.transferDate.slice(5, 7)) : 4),
        year: y,
        ukTaxYear: getUkTaxYearLabel(t.transferDate || y),
        ageLabel: `Age ${ageAtY}`,
        category: 'Transfer',
        owner: (t.owner || 'primary') === 'partner' ? partnerName : primaryName,
        action: actionText,
        amountLabel: `£${Math.round(t.amount || 0).toLocaleString()}`,
        notes: notesText,
      });
    });

  // 2. One-Off Contributions (e.g. SAYE maturities, lump sums)
  (profile.oneOffContributions || [])
    .filter((c) => c.enabled !== false && c.frequency === 'one_off')
    .forEach((c) => {
      const y = c.date ? Number(c.date.slice(0, 4)) : yearForPrimaryAge(c.startAge || currentAge);
      const ageAtY = getPrimaryAgeOnDate(c.date, c.startAge, y);
      const isIsaTarget =
        c.targetPot === 'stocks_and_shares_isa' ||
        c.targetPot === 'cash_isa' ||
        c.targetPot === 'lisa';
      const hasMisleadingIsaGrossUp =
        isIsaTarget &&
        Boolean(c.description && /\b(gross|tax relief|annual allowance)\b/i.test(c.description));
      const contribNotes = hasMisleadingIsaGrossUp
        ? `ISA contribution (${c.date || y}): £${Math.round(c.grossAmount || 0).toLocaleString()} invested net (no pension tax-relief gross-up applies to ISAs).`
        : (c.description || `Target pot: ${c.targetPot}${c.date ? ` (${c.date})` : ''}`);
      items.push({
        sortKey: y * 100 + (c.date ? Number(c.date.slice(5, 7)) : 2),
        year: y,
        ukTaxYear: getUkTaxYearLabel(c.date || y),
        ageLabel: `Age ${ageAtY}`,
        category: 'Contribution',
        owner: (c.owner || 'primary') === 'partner' ? partnerName : primaryName,
        action: c.name || `One-off contribution to ${c.targetPot}`,
        amountLabel: `£${Math.round(c.grossAmount || 0).toLocaleString()}`,
        notes: contribNotes,
      });
    });

  // 3. Target Retirement Milestone (preserves exact targetRetirementDate when in date mode)
  const retAge = getEffectiveRetirementAge(profile, false);
  const retDateStr = profile.targetRetirementInputMode === 'date' ? profile.targetRetirementDate : undefined;
  const modelledRetYear = yearForPrimaryAge(retAge);
  const retYear = retDateStr && /^\d{4}-\d{2}-\d{2}/.test(retDateStr) ? Number(retDateStr.slice(0, 4)) : modelledRetYear;
  const retAgeLabel = getPrimaryAgeOnDate(retDateStr, retAge, retYear);
  const retDateNote = retDateStr && /^\d{4}-\d{2}-\d{2}/.test(retDateStr)
    ? retYear !== modelledRetYear
      ? `Timing convention: Target leave-work date ${retDateStr} (${getUkTaxYearLabel(retDateStr)}); annual projection indexes Age ${retAge} from ${modelledRetYear}. `
      : `Target date: ${retDateStr}. `
    : '';
  const accessAge = getPensionAccessAge(profile);
  items.push({
    sortKey: retYear * 100 + (retDateStr ? Number(retDateStr.slice(5, 7)) : 4),
    year: retYear,
    ukTaxYear: getUkTaxYearLabel(retDateStr || retYear),
    ageLabel: `Age ${retAgeLabel}`,
    category: 'Retirement',
    owner: primaryName,
    action: retAge < accessAge ? `Retire & Start ${accessAge - retAge}-Year ISA/Cash Bridge` : 'Target Retirement & Begin Drawdown',
    amountLabel: `£${Math.round(profile.spendingPhases?.customRanges?.[0]?.annualTargetIncome || profile.targetRetirementIncomeAnnual || 0).toLocaleString()}/yr`,
    notes: `${retDateNote}Cease workplace salary sacrifice; fund living expenses from ${retAge < accessAge ? 'ISA/Cash until NMPA Age ' + accessAge : 'retirement waterfall'}.`,
  });

  // 4. Age-Phased Drawdown Transitions
  if (profile.drawdownPhases?.enabled) {
    (profile.drawdownPhases.primaryPhases || [])
      .filter((p) => p.enabled !== false)
      .forEach((p) => {
        const y = yearForPrimaryAge(p.startAge);
        items.push({
          sortKey: y * 100 + 5,
          year: y,
          ukTaxYear: getUkTaxYearLabel(y),
          ageLabel: `Age ${p.startAge}`,
          category: 'Drawdown Phase',
          owner: primaryName,
          action: `Switch Drawdown Strategy -> ${p.strategy.replace(/_/g, ' ').toUpperCase()}`,
          amountLabel: `Ages ${p.startAge}–${p.endAge}`,
          notes:
            p.strategy === 'tax_free_bracket'
              ? 'Cap taxable pension draw to Personal Allowance (£12,570) and fund balance from ISA/Cash.'
              : p.strategy === 'tax_optimizer'
              ? 'Use dual Personal Allowances & dynamic tax-band smoothing (spending-only).'
              : `Active from Age ${p.startAge} to ${p.endAge}.`,
        });
      });
  }

  // 5. Phased Crystallisation Tranches (PCLS — synchronised with actual executed projection amounts)
  if (profile.crystallisationMode === 'phased_tranches') {
    (profile.crystallisationTranches || [])
      .filter((t) => t.enabled !== false)
      .forEach((t) => {
        const y = yearForPrimaryAge(t.age);
        const isPartTr = t.owner === 'partner';
        const trProj = (projections || []).find((p) => (isPartTr ? (p.age + (partnerCurrentAge - currentAge)) : p.age) === t.age);
        const execGross = trProj
          ? (isPartTr ? (trProj.partnerCrystallisedThisYear ?? t.amount ?? 0) : (trProj.primaryCrystallisedThisYear ?? t.amount ?? 0))
          : (t.amount || 0);
        const pclsAmt = Math.round(execGross * ((t.pclsPercent ?? 25) / 100));
        let destStr: string;
        if (t.targetPot === 'split' && t.splits?.length) {
          let remAlloc = pclsAmt;
          const parts: string[] = [];
          t.splits.forEach((s) => {
            const desired = s.mode === 'percentage' ? Math.round(pclsAmt * (s.value / 100)) : Math.round(s.value);
            const alloc = Math.min(desired, remAlloc);
            remAlloc = Math.max(0, remAlloc - alloc);
            if (alloc > 0) parts.push(`${s.pot.replace(/_/g, ' ')} £${alloc.toLocaleString()}`);
          });
          destStr = parts.length > 0 ? parts.join(' + ') : 'ISA';
        } else {
          destStr = (t.targetPot || 'ISA').replace(/_/g, ' ');
        }
        items.push({
          sortKey: y * 100 + 6,
          year: y,
          ukTaxYear: getUkTaxYearLabel(y),
          ageLabel: `Age ${t.age}`,
          category: 'PCLS / Tranche',
          owner: (t.owner || 'primary') === 'partner' ? partnerName : primaryName,
          action: `${t.name || 'Crystallise Tranche'} (Gross £${Math.round(execGross).toLocaleString()})`,
          amountLabel: `£${pclsAmt.toLocaleString()} PCLS`,
          notes: `Route 25% tax-free cash -> ${destStr}${profile.isCouplePlanning ? ' (uses couple £100k NS&I Premium Bonds cap where selected)' : ''}.`,
        });
      });
  }

  // 6. DB Pensions & Lump Sums
  (profile.dbPensions || [])
    .filter((db) => db.enabled !== false)
    .forEach((db) => {
      const isPart = db.owner === 'partner';
      const priAgeEq = isPart ? db.startAge - (partnerCurrentAge - currentAge) : db.startAge;
      const y = yearForPrimaryAge(priAgeEq);
      items.push({
        sortKey: y * 100 + 7,
        year: y,
        ukTaxYear: getUkTaxYearLabel(y),
        ageLabel: `Age ${db.startAge}`,
        category: 'DB / State Pension',
        owner: isPart ? partnerName : primaryName,
        action: `Commence ${db.name || 'DB Pension'}`,
        amountLabel: `£${Math.round(db.annualIncome || 0).toLocaleString()}/yr${db.taxFreeLumpSum ? ` + £${Math.round(db.taxFreeLumpSum).toLocaleString()} cash` : ''}`,
        notes: db.taxFreeLumpSum ? `Tax-free DB lump sum routed to ${(db.targetPot || 'cash_savings').replace(/_/g, ' ')}.` : 'Guaranteed DB pension income starts.',
      });
    });

  // 7. Planned Decumulation Capital Events
  const partnerAgeOffsetEv = partnerCurrentAge - currentAge;
  (profile.decumulationLifeEvents || [])
    .filter((e) => e.enabled !== false)
    .forEach((e) => {
      const isPartnerEv = (e.owner || 'primary') === 'partner' && Boolean(profile.isCouplePlanning);
      const mappedPrimaryAge = isPartnerEv ? e.age - partnerAgeOffsetEv : e.age;
      const y = yearForPrimaryAge(mappedPrimaryAge);
      items.push({
        sortKey: y * 100 + 8,
        year: y,
        ukTaxYear: getUkTaxYearLabel(y),
        ageLabel: `Age ${e.age}`,
        category: 'Capital Event',
        owner: isPartnerEv ? partnerName : primaryName,
        action: `${e.type === 'income' ? 'Receive' : 'Fund'}: ${e.name}`,
        amountLabel: `${e.type === 'income' ? '+' : '-'}£${Math.round(e.amount || 0).toLocaleString()}${e.inflationLinked ? ' (real)' : ''}`,
        notes: e.description || `Source/target: ${(e.targetPot || 'cash_savings').replace(/_/g, ' ')}`,
      });
    });

  // 8. State Pensions (only emit when actual expected State Pension > £0)
  const priDefBoost = 1 + 0.058 * (profile.statePensionDeferralYears || 0);
  const priSpAnnual =
    computeProRataStatePension(profile.statePensionAmountAnnual, profile.qualifyingYears, profile.fullStatePensionAmount) * priDefBoost;
  if (profile.includeStatePension !== false && priSpAnnual > 0) {
    const spAge = (profile.statePensionAge || 67) + (profile.statePensionDeferralYears || 0);
    const y = yearForPrimaryAge(spAge);
    items.push({
      sortKey: y * 100 + 9,
      year: y,
      ukTaxYear: getUkTaxYearLabel(y),
      ageLabel: `Age ${spAge}`,
      category: 'DB / State Pension',
      owner: primaryName,
      action: `${primaryName} UK State Pension Commences`,
      amountLabel: `£${Math.round(priSpAnnual).toLocaleString()}/yr`,
      notes: 'Claim online via GOV.UK approx. 4 months before State Pension Age. Review IHT gifting capacity once guaranteed floor activates.',
    });
  }
  const partDefBoost = 1 + 0.058 * (profile.partnerStatePensionDeferralYears || 0);
  const partSpAnnual =
    computeProRataStatePension(
      profile.partnerStatePensionAmountAnnual,
      profile.partnerQualifyingYears,
      profile.partnerFullStatePensionAmount ?? profile.fullStatePensionAmount
    ) * partDefBoost;
  if (profile.isCouplePlanning && profile.partnerIncludeStatePension !== false && partSpAnnual > 0) {
    const pSpAge = (profile.partnerStatePensionAge || 67) + (profile.partnerStatePensionDeferralYears || 0);
    const priAgeAtPSp = pSpAge - (partnerCurrentAge - currentAge);
    const y = yearForPrimaryAge(priAgeAtPSp);
    items.push({
      sortKey: y * 100 + 9,
      year: y,
      ukTaxYear: getUkTaxYearLabel(y),
      ageLabel: `${partnerName} ${pSpAge}`,
      category: 'DB / State Pension',
      owner: partnerName,
      action: `${partnerName} UK State Pension Commences`,
      amountLabel: `£${Math.round(partSpAnnual).toLocaleString()}/yr`,
      notes: 'Dual State Pension floor now active; portfolio withdrawal rate drops materially.',
    });
  }

  // Sort chronologically by (year, biological age when present, month/category priority)
  const extractAgeNum = (ageLbl: string): number => {
    const m = ageLbl.match(/\d+/);
    return m ? Number(m[0]) : 999;
  };
  return items.sort((a, b) => {
    if (a.year !== b.year) return a.year - b.year;
    const ageA = extractAgeNum(a.ageLabel);
    const ageB = extractAgeNum(b.ageLabel);
    if (ageA !== ageB) return ageA - ageB;
    return a.sortKey - b.sortKey;
  });
}

export function computePlanStressPlaybookReport(
  profile: UserProfile,
  pots: InvestmentPots,
  projections?: YearProjection[]
): PlanStressPlaybookReport {
  const proj = projections && projections.length > 0 ? projections : generateProjections(profile, pots);
  const { baselineFinalRealWealth, evaluatedWithoutGuardrails, rows: sensitivityRows, byAge: sensitivityByAge } = computeSensitivityMatrix(profile, pots, proj);
  const survivorScenarios = computeSurvivorStressTests(profile, pots, proj);
  const {
    rows: liquidityRunway,
    minRunwayYears,
    minRunwayAge,
    minEssentialRunwayYears,
    minEssentialRunwayAge,
    essentialFloorReal,
  } = computeLiquidityRunway(profile, proj);
  const playbookItems = buildActionPlaybook(profile, proj);

  // Quantified 3-year low-risk crash buffer top-up at retirement start (if early-retirement runway < 2.5 yrs)
  const firstRetRow = liquidityRunway[0];
  const recommendedBufferTopUp =
    firstRetRow && firstRetRow.runwayYears < 2.5 && firstRetRow.totalAnnualCashNeed > 0
      ? Math.max(0, Math.round(firstRetRow.totalAnnualCashNeed * 3 - firstRetRow.totalLowRiskLiquid))
      : 0;

  return {
    baselineFinalRealWealth,
    evaluatedWithoutGuardrails,
    sensitivityRows,
    sensitivityByAge,
    survivorScenarios,
    liquidityRunway,
    minRunwayYears,
    minRunwayAge,
    minEssentialRunwayYears,
    minEssentialRunwayAge,
    essentialFloorReal,
    recommendedBufferTopUp,
    playbookItems,
  };
}
