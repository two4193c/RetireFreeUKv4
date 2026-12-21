import { UserProfile, YearProjection } from '../types';
import { getProjectionEndAge } from './projectionEngine';
import { getLsaLimit, getPensionAccessAge } from './ukTaxEngine';

export interface NarrativeContext {
  profile: UserProfile;
  projections: YearProjection[];
  mcResult?: any;
  ihtState?: any;
  taxRegion?: string;
  drawdownStrategy?: string;
}

export interface GeneratedPlanNarrative {
  executiveSummary: string;
  decumulationStrategy: string;
  stochasticRisk: string;
  estateTaxSummary: string;
}

export function generatePlanNarrative(ctx: NarrativeContext): GeneratedPlanNarrative {
  const { profile, projections, mcResult, ihtState, drawdownStrategy } = ctx;

  const currentAge = profile.currentAge || 35;
  const retAge = profile.targetRetirementAge || 60;
  const maxAge = getProjectionEndAge(profile);
  const annualSpend = (profile.maximizedSpendConfig?.enabled ? profile.maximizedSpendConfig.targetAnnualIncome : undefined) ?? profile.targetRetirementIncomeAnnual ?? 30000;
  const isCouple = profile.isCouplePlanning ?? false;

  // Build accurate spending description when spending phases are active
  const activePhases = profile.maximizedSpendConfig?.enabled
    ? (profile.maximizedSpendConfig.spendingPhases || profile.spendingPhases)
    : profile.spendingPhases;
  let spendingPhrase = `a desired net annual expenditure of £${annualSpend.toLocaleString()} (in present-day terms)`;
  if (activePhases?.enabled) {
    if (activePhases.customRanges && activePhases.customRanges.length > 0) {
      const amounts = activePhases.customRanges.map((r) => r.annualTargetIncome || 0).filter((v) => v > 0);
      if (amounts.length > 0) {
        const minAmt = Math.min(...amounts);
        const maxAmt = Math.max(...amounts);
        spendingPhrase = minAmt === maxAmt
          ? `a phased net annual expenditure of £${minAmt.toLocaleString()} (in present-day terms)`
          : `a phased net annual expenditure ranging from £${minAmt.toLocaleString()} to £${maxAmt.toLocaleString()}/yr across ${activePhases.customRanges.length} spending phases (in present-day terms)`;
      }
    } else if (activePhases.goGoIncomeAnnual !== undefined) {
      const amounts = [activePhases.goGoIncomeAnnual, activePhases.slowGoIncomeAnnual, activePhases.noGoIncomeAnnual]
        .filter((v): v is number => typeof v === 'number' && v > 0);
      if (amounts.length > 0) {
        const minAmt = Math.min(...amounts);
        const maxAmt = Math.max(...amounts);
        spendingPhrase = `a phased net annual expenditure ranging from £${minAmt.toLocaleString()} to £${maxAmt.toLocaleString()}/yr (in present-day terms)`;
      }
    }
  }

  const retiredYears = (projections || []).filter((p) => p.isRetired && p.age <= maxAge);
  const shortfallYears = retiredYears.filter((p) => (p.incomeShortfall || 0) > 0);
  const isPlanFeasible = shortfallYears.length === 0;
  const firstShortfall = shortfallYears[0];

  // ---------------------------------------------------------------------------
  // 1. EXECUTIVE SUMMARY NARRATIVE
  // ---------------------------------------------------------------------------
  let execNarrative = '';
  const mcSuccessRate = mcResult ? Math.round(mcResult.successRate ?? mcResult.successRateTargetAge ?? 0) : 0;

  const gkSum = mcResult?.dynamicSpendingSummary;
  const gkDelPct =
    gkSum && gkSum.avgBaselineRealSpending > 0
      ? Math.round((gkSum.avgLifetimeRealSpendingP50 / gkSum.avgBaselineRealSpending) * 1000) / 10
      : 100;
  const hasGkLifestyleCuts = Boolean(
    profile.dynamicSpendingRules?.enabled &&
      gkSum &&
      gkSum.avgBaselineRealSpending > 0 &&
      (gkDelPct < 92 || gkSum.pctRunsWithAnyCut > 50)
  );

  if (isPlanFeasible) {
    if (hasGkLifestyleCuts && mcResult && gkSum) {
      const simCount = mcResult.params?.numSimulations ?? mcResult.simulationsRun ?? 10000;
      const gkCutPhrase =
        gkSum.pctRunsWithBelowTargetCut !== undefined
          ? `${Math.round(gkSum.pctRunsWithBelowTargetCut)}% dip below target; ${Math.round(gkSum.pctRunsWithMaterialCut ?? 0)}% >10% cut`
          : `${gkSum.pctRunsWithAnyCut.toFixed(0)}% of runs trigger cuts`;
      execNarrative = `On a deterministic (straight-line) basis, retiring at age ${retAge} with ${spendingPhrase} remains solvent through age ${maxAge}. However, under ${simCount.toLocaleString()} stochastic Monte Carlo paths, Guyton-Klinger guardrails preserve portfolio solvency in ${mcSuccessRate}% of runs by delivering a median ${gkDelPct}% of your headline spending target (${gkCutPhrase}) — portfolio survival and full-lifestyle delivery are distinct outcomes.`;
    } else {
      execNarrative = `Your financial plan demonstrates strong long-term sustainability. Based on retiring at age ${retAge} with ${spendingPhrase}, your portfolio is projected to fund your retirement through age ${maxAge} without income shortfalls.`;
      if (mcResult) {
        const simCount = mcResult.params?.numSimulations ?? mcResult.simulationsRun ?? 10000;
        execNarrative += ` Under stochastic stress-testing across ${simCount} randomized market paths, your plan achieves a ${mcSuccessRate}% probability of success.`;
      }
    }
  } else {
    const shortfallAge = firstShortfall ? firstShortfall.age : retAge;
    const totalShortfall = shortfallYears.reduce((sum, p) => sum + (p.incomeShortfall || 0), 0);
    execNarrative = `Your retirement plan projects a potential capital shortfall beginning at age ${shortfallAge}. While your portfolio successfully funds the initial ${Math.max(0, shortfallAge - retAge)} years of retirement, total cumulative income shortfalls of £${Math.round(totalShortfall).toLocaleString()} are anticipated between ages ${shortfallAge} and ${maxAge}.`;
    if (mcResult) {
      execNarrative += ` Under Monte Carlo market simulation, the plan achieves a ${mcSuccessRate}% probability of maintaining target spending without depletion.`;
    }
  }

  if (isCouple) {
    execNarrative += ` This evaluation incorporates joint income streams and combined tax allowances for both primary and partner profiles.`;
  }

  // ---------------------------------------------------------------------------
  // 2. DECUMULATION & TAX EFFICIENCY NARRATIVE
  // ---------------------------------------------------------------------------
  let decumNarrative = '';
  const strategyName = (drawdownStrategy || 'Tax-Optimised Waterfall').replace(/_/g, ' ');
  const partnerStratRaw = isCouple ? (profile.partnerDrawdownStrategy || drawdownStrategy) : undefined;
  const partnerStratName = partnerStratRaw ? partnerStratRaw.replace(/_/g, ' ') : undefined;

  if (isCouple && partnerStratName && partnerStratName !== strategyName) {
    const priLabel = profile.name || 'Primary';
    const partLabel = profile.partnerName || 'Partner';
    decumNarrative = `Your drawdown strategy is configured to '${strategyName}' (${priLabel}) and '${partnerStratName}' (${partLabel}). `;
  } else {
    decumNarrative = `Your drawdown strategy is configured to '${strategyName}'. `;
  }

  const activePrimaryTranches = profile.crystallisationMode === 'phased_tranches'
    ? (profile.crystallisationTranches || []).filter((t) => t.enabled !== false && t.owner !== 'partner')
    : [];
  const primaryDbLumpSum = (profile.dbPensions || [])
    .filter((db) => db.enabled !== false && (db.owner || 'primary') !== 'partner')
    .reduce((sum, db) => sum + (db.taxFreeLumpSum || 0), 0);
  const primaryLsaLimit = getLsaLimit(profile);

  const accessAge = getPensionAccessAge(profile);
  const pclsCheckAge = Math.max(retAge, accessAge);
  const retRow = (projections || []).find((p) => p.age === retAge);
  const pclsRow = (projections || []).find((p) => p.age === pclsCheckAge) || retRow;
  const isUpfrontMode = profile.crystallisationMode === 'upfront' || (!profile.crystallisationMode && Boolean(profile.takeLumpSumAtStart));
  const actualPclsAtCheckAge = pclsRow?.pclsTaxFreeDrawnThisYear || 0;
  const pclsTaken = actualPclsAtCheckAge > 0
    ? actualPclsAtCheckAge
    : (isUpfrontMode ? (pclsRow?.pensionPot || 0) * ((profile.pclsLumpSumPercent || 25) / 100) : 0);

  if (activePrimaryTranches.length > 0) {
    const executedPrimaryCrystRows = (projections || []).filter((p) => (p.primaryCrystallisedThisYear || 0) > 10);
    const hasExecutedProjCryst = executedPrimaryCrystRows.length > 0;
    const totalGrossTranches = hasExecutedProjCryst
      ? executedPrimaryCrystRows.reduce((sum, p) => sum + (p.primaryCrystallisedThisYear || 0), 0)
      : activePrimaryTranches.reduce((sum, t) => sum + (t.amount || 0), 0);
    const maxDcLsaRemaining = Math.max(0, primaryLsaLimit - primaryDbLumpSum);
    const rawPclsTranches = hasExecutedProjCryst
      ? executedPrimaryCrystRows.reduce((sum, p) => sum + Math.round((p.primaryCrystallisedThisYear || 0) * ((profile.pclsLumpSumPercent ?? 25) / 100)), 0)
      : activePrimaryTranches.reduce((sum, t) => sum + Math.round((t.amount || 0) * ((t.pclsPercent ?? 25) / 100)), 0);
    const totalPclsTranches = Math.min(rawPclsTranches, maxDcLsaRemaining);
    const latestPrimaryDbLumpSumAge = (profile.dbPensions || [])
      .filter((db) => db.enabled !== false && (db.owner || 'primary') !== 'partner' && (db.taxFreeLumpSum || 0) > 0)
      .reduce((maxA, db) => Math.max(maxA, db.startAge || 0), 0);
    const lastCrystRow = executedPrimaryCrystRows[executedPrimaryCrystRows.length - 1];
    const lsaEvalAge = lastCrystRow ? Math.max(lastCrystRow.age, latestPrimaryDbLumpSumAge) : 0;
    const lsaEvalRow = lsaEvalAge > 0
      ? ((projections || []).find((p) => p.age === lsaEvalAge) ?? lastCrystRow)
      : lastCrystRow;
    const remIndivLsa = lsaEvalRow?.primaryLsaRemaining !== undefined
      ? Math.max(0, Math.round(lsaEvalRow.primaryLsaRemaining))
      : Math.max(0, Math.round(primaryLsaLimit - totalPclsTranches - primaryDbLumpSum));
    const ages = activePrimaryTranches.map((t) => t.age).filter((a): a is number => typeof a === 'number');
    const ageRangeStr = ages.length > 0 ? `ages ${Math.min(...ages)}–${Math.max(...ages)}` : `retirement`;
    const dbSuffix = primaryDbLumpSum > 0
      ? ` alongside a £${Math.round(primaryDbLumpSum).toLocaleString()} DB tax-free lump sum`
      : '';
    const lsaRemSuffix = remIndivLsa > 0
      ? ` (£${remIndivLsa.toLocaleString()} individual LSA remaining out of £${Math.round(primaryLsaLimit).toLocaleString()})`
      : ` within the £${Math.round(primaryLsaLimit).toLocaleString()} LSA cap`;
    decumNarrative += `Phased crystallisation schedules ${activePrimaryTranches.length} tranches across ${ageRangeStr}, crystallising £${Math.round(totalGrossTranches).toLocaleString()} to extract £${Math.round(totalPclsTranches).toLocaleString()} in Tax-Free Cash (PCLS)${dbSuffix}${lsaRemSuffix}. `;
  } else if (pclsTaken > 0) {
    const cappedPcls = Math.min(Math.round(pclsTaken), Math.max(0, primaryLsaLimit - primaryDbLumpSum));
    const takeAgeLabel = isUpfrontMode ? pclsCheckAge : retAge;
    decumNarrative += `At retirement (age ${takeAgeLabel}), a Tax-Free Lump Sum (PCLS) of £${cappedPcls.toLocaleString()} is extracted, remaining within the UK lifetime Lump Sum Allowance (LSA) cap of £${Math.round(primaryLsaLimit).toLocaleString()}. `;
  } else {
    decumNarrative += `Uncrystallised funds remain invested to maximize compounding growth, taking tax-free cash dynamically alongside income drawdowns. `;
  }

  const regionLabel = profile.taxRegion === 'scotland' ? 'Scottish' : 'Rest of UK (RUK)';
  decumNarrative += `Tax computations apply ${regionLabel} tax bands, preserving the £12,570 Personal Allowance and optimizing withdrawals across Pension, ISA, and Cash/GIA wrappers to minimize income tax drag.`;

  // ---------------------------------------------------------------------------
  // 3. STOCHASTIC & SEQUENCE RISK NARRATIVE
  // ---------------------------------------------------------------------------
  let riskNarrative = '';

  if (mcResult) {
    const p50Final = Math.round(mcResult.medianEndPot ?? mcResult.medianFinalWealth ?? mcResult.p50EndBalance ?? 0);
    const p10Final = Math.round(mcResult.p10EndPot ?? mcResult.p10FinalWealth ?? mcResult.p10EndBalance ?? 0);
    const p90Final = Math.round(mcResult.p90EndPot ?? mcResult.p90EndBalance ?? 0);

    riskNarrative = `Stochastic modeling incorporates market volatility to evaluate sequence-of-returns risk. At age ${maxAge}, your median (p50) projected portfolio balance is £${p50Final.toLocaleString()}. `;

    if (p10Final <= 0) {
      riskNarrative += `In an adverse 10th percentile market downturn (p10), assets are depleted before age ${maxAge}. `;
    } else {
      riskNarrative += `Even in a conservative 10th percentile downturn scenario (p10), a residual portfolio balance of £${p10Final.toLocaleString()} is preserved. `;
    }

    if (p90Final <= 0) {
      riskNarrative += `Even under strong 90th percentile market performance (p90), assets are depleted before age ${maxAge}, indicating a structural funding gap rather than sequence risk alone.`;
    } else {
      riskNarrative += `Under strong market performance (p90), the portfolio grows to £${p90Final.toLocaleString()}. Maintaining a dedicated cash buffer strategy helps protect growth assets from forced liquidation during market corrections.`;
    }
  } else {
    riskNarrative = `Deterministic projections assume a steady investment return profile. Incorporating Monte Carlo simulation enables dynamic stress-testing against market corrections and inflation shocks during early decumulation.`;
  }

  // ---------------------------------------------------------------------------
  // 4. ESTATE & INHERITANCE TAX (IHT) NARRATIVE
  // ---------------------------------------------------------------------------
  let estateNarrative = '';

  const effIht = ihtState && 'includePensionsInEstate' in ihtState ? ihtState : (profile.ihtSettings || ihtState);
  if (effIht) {
    const primaryRes = effIht.primaryResidenceValue ?? ihtState?.propertyValue ?? 0;
    const baseNrb = isCouple ? 650000 : 325000;
    const annualGifting = effIht.annualGiftingStrategy || 0;

    estateNarrative = `Estate planning evaluation incorporates current UK Inheritance Tax rules, including ${isCouple ? 'a combined' : 'an individual'} Nil-Rate Band (NRB) of £${baseNrb.toLocaleString()}`;

    if (effIht.passMainResidenceToDescendants && primaryRes > 0) {
      const baseRnrb = isCouple ? 350000 : 175000;
      estateNarrative += ` and a Residence Nil-Rate Band (RNRB) of £${baseRnrb.toLocaleString()} for direct descendants. `;
    } else {
      estateNarrative += `. `;
    }

    if (annualGifting > 0) {
      estateNarrative += `Your active gifting strategy of £${annualGifting.toLocaleString()}/year utilizes the HMRC £3,000 annual exemption, reducing your taxable gross estate over time. `;
    }

    if (effIht.includePensionsInEstate) {
      estateNarrative += `Calculations reflect the budget proposal to include unspent pension funds within the taxable estate from April 2027.`;
    } else {
      estateNarrative += `Uncrystallised pensions are currently excluded from the taxable estate under existing trust exemptions.`;
    }
  } else {
    estateNarrative = `Inheritance tax analysis projects total estate wealth transfer to heirs after accounting for Nil-Rate Bands, spousal exemptions, and property growth assumptions.`;
  }

  return {
    executiveSummary: execNarrative,
    decumulationStrategy: decumNarrative,
    stochasticRisk: riskNarrative,
    estateTaxSummary: estateNarrative,
  };
}
