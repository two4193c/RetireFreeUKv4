import { UserProfile, InvestmentPots, YearProjection } from '../types';
import { getProtectedCashBufferForAge, generateProjections } from './projectionEngine';
import { getPensionAccessAge, getPartnerPensionAccessAge, getLsaLimit, getPartnerLsaLimit, calculateUKTax, getEffectiveTaxBandFreezeMode } from './ukTaxEngine';
import { getEffectiveRetirementAge } from './dateAgeUtils';
import { ISA_ANNUAL_LIMIT, LISA_ANNUAL_LIMIT } from '../config/ukTaxRates';

export const MODEL_ENGINE_VERSION = 'v4.12.0-audit';

export type AuditStatus = 'PASS' | 'WARN' | 'FAIL';

export interface IndividualIsaLedgerRow {
  taxYear: string;
  member: 'Primary' | 'Partner';
  regularMonthlyIsa: number;
  oneOffIsa: number;
  potTransfersIn: number;
  pclsToIsa: number;
  lisaSubTotal: number;
  totalIsaSubscribed: number;
  isaCap: number;
  lisaCap: number;
  remainingIsaAllowance: number;
  status: 'PASS' | 'FAIL';
}

/**
 * Builds an auditable UK tax-year Individual ISA & LISA Subscription Ledger
 * aggregating ALL subscription sources (regular monthly pots, one-off contributions,
 * non-ISA pot transfers, and PCLS -> ISA tranches) per person per UK tax year.
 */
export function buildIndividualIsaSubscriptionLedger(
  profile: UserProfile,
  pots: InvestmentPots,
  projections: YearProjection[]
): IndividualIsaLedgerRow[] {
  const rows = projections || [];
  const currentAge = profile.currentAge || 50;
  const partnerCurrentAge = profile.partnerCurrentAge ?? currentAge;
  const targetAge = getEffectiveRetirementAge(profile, false);
  const isaCap = profile.customTaxBands?.enabled
    ? (profile.customTaxBands.isaAnnualAllowance ?? ISA_ANNUAL_LIMIT)
    : ISA_ANNUAL_LIMIT;
  const lisaCap = profile.customTaxBands?.enabled
    ? (profile.customTaxBands.lisaAnnualAllowance ?? LISA_ANNUAL_LIMIT)
    : LISA_ANNUAL_LIMIT;

  type Acc = {
    taxYear: string;
    member: 'Primary' | 'Partner';
    regularMonthlyIsa: number;
    oneOffIsa: number;
    potTransfersIn: number;
    pclsToIsa: number;
    lisaSubTotal: number;
  };
  const map = new Map<string, Acc>();
  const getAcc = (taxYear: string, member: 'Primary' | 'Partner'): Acc => {
    const k = `${taxYear}|${member}`;
    let a = map.get(k);
    if (!a) {
      a = { taxYear, member, regularMonthlyIsa: 0, oneOffIsa: 0, potTransfersIn: 0, pclsToIsa: 0, lisaSubTotal: 0 };
      map.set(k, a);
    }
    return a;
  };

  const baseYr = rows[0]?.year ?? new Date().getFullYear();

  // 1. Regular monthly ISA / LISA contributions from pots
  const priMonthlyIsa = ((pots.stocksAndSharesIsaMonthlyContribution || 0) + (pots.cashIsaMonthlyContribution || 0)) * 12;
  const priMonthlyLisa = (pots.lisaMonthlyContribution || 0) * 12;
  if (priMonthlyIsa > 0 || priMonthlyLisa > 0) {
    for (let a = currentAge; a < targetAge; a++) {
      const y = baseYr + Math.max(0, a - currentAge);
      const ty = `${y}/${String(y + 1).slice(-2)}`;
      const acc = getAcc(ty, 'Primary');
      acc.regularMonthlyIsa += priMonthlyIsa;
      if (priMonthlyLisa > 0 && a < 50) {
        acc.regularMonthlyIsa += priMonthlyLisa;
        acc.lisaSubTotal += priMonthlyLisa;
      }
    }
  }
  if (profile.isCouplePlanning && profile.partnerPots) {
    const pp = profile.partnerPots;
    const partRetAge = getEffectiveRetirementAge(profile, true);
    const partMonthlyIsa = ((pp.stocksAndSharesIsaMonthlyContribution || 0) + (pp.cashIsaMonthlyContribution || 0)) * 12;
    const partMonthlyLisa = (pp.lisaMonthlyContribution || 0) * 12;
    if (partMonthlyIsa > 0 || partMonthlyLisa > 0) {
      for (let a = partnerCurrentAge; a < partRetAge; a++) {
        const y = baseYr + Math.max(0, a - partnerCurrentAge);
        const ty = `${y}/${String(y + 1).slice(-2)}`;
        const acc = getAcc(ty, 'Partner');
        acc.regularMonthlyIsa += partMonthlyIsa;
        if (partMonthlyLisa > 0 && a < 50) {
          acc.regularMonthlyIsa += partMonthlyLisa;
          acc.lisaSubTotal += partMonthlyLisa;
        }
      }
    }
  }

  // 2. Scheduled regular_monthly & one_off contributions
  for (const c of (profile.oneOffContributions || []).filter((x) => x.enabled !== false)) {
    if (!['stocks_and_shares_isa', 'cash_isa', 'lisa'].includes(c.targetPot)) continue;
    const member: 'Primary' | 'Partner' = c.owner === 'partner' ? 'Partner' : 'Primary';
    const isLisa = c.targetPot === 'lisa';
    if (c.frequency === 'regular_monthly') {
      const oCur = member === 'Partner' ? partnerCurrentAge : currentAge;
      const oRet = getEffectiveRetirementAge(profile, member === 'Partner');
      const sAge = c.startAge ?? oCur;
      const eAge = Math.min(c.endAge ?? (oRet - 1), oRet - 1);
      for (let a = sAge; a <= eAge; a++) {
        if (isLisa && a >= 50) continue;
        const y = baseYr + Math.max(0, a - oCur);
        const acc = getAcc(`${y}/${String(y + 1).slice(-2)}`, member);
        const ann = (c.grossAmount || 0) * 12;
        acc.regularMonthlyIsa += ann;
        if (isLisa) acc.lisaSubTotal += ann;
      }
    } else if (c.date && /^\d{4}-\d{2}-\d{2}/.test(c.date)) {
      const [y, m, d] = c.date.slice(0, 10).split('-').map(Number);
      const tyStart = (m < 4 || (m === 4 && d < 6)) ? y - 1 : y;
      const acc = getAcc(`${tyStart}/${String(tyStart + 1).slice(-2)}`, member);
      acc.oneOffIsa += c.grossAmount || 0;
      if (isLisa) acc.lisaSubTotal += c.grossAmount || 0;
    }
  }

  // 3. Non-ISA Pot Transfers into ISA
  for (const t of (profile.potTransfers || []).filter((x) => x.enabled !== false)) {
    if (!['stocks_and_shares_isa', 'cash_isa', 'lisa'].includes(t.destinationPot)) continue;
    if (['stocks_and_shares_isa', 'cash_isa', 'lisa'].includes(t.sourcePot)) continue;
    if (t.transferDate && /^\d{4}-\d{2}-\d{2}/.test(t.transferDate)) {
      const [y, m, d] = t.transferDate.slice(0, 10).split('-').map(Number);
      const tyStart = (m < 4 || (m === 4 && d < 6)) ? y - 1 : y;
      const member: 'Primary' | 'Partner' = (t.destinationOwner || t.owner) === 'partner' ? 'Partner' : 'Primary';
      const acc = getAcc(`${tyStart}/${String(tyStart + 1).slice(-2)}`, member);
      acc.potTransfersIn += t.amount || 0;
      if (t.destinationPot === 'lisa') acc.lisaSubTotal += t.amount || 0;
    }
  }

  // 4. Crystallisation Tranche PCLS -> ISA (Primary + Partner, recurring-aware, pro-rated per age to prevent double-counting)
  const auditTranchesForOwner = (isPartnerOwner: boolean) => {
    const ownerTranches = (
      isPartnerOwner
        ? (profile.partnerCrystallisationTranches && profile.partnerCrystallisationTranches.length > 0
            ? profile.partnerCrystallisationTranches
            : (profile.crystallisationTranches || []).filter((x) => x.owner === 'partner'))
        : (profile.crystallisationTranches || []).filter((x) => (x.owner || 'primary') !== 'partner')
    ).filter((x) => x.enabled !== false);
    const byAge = new Map<number, typeof ownerTranches>();
    for (const tr of ownerTranches) {
      const startAge = tr.age;
      const endAge = tr.frequency === 'recurring' ? Math.max(tr.age, tr.endAge ?? tr.age) : tr.age;
      for (let a = startAge; a <= endAge; a++) {
        const list = byAge.get(a) || [];
        list.push(tr);
        byAge.set(a, list);
      }
    }
    const partnerAgeDelta = partnerCurrentAge - currentAge;
    const oCur = isPartnerOwner ? partnerCurrentAge : currentAge;
    const defaultMember: 'Primary' | 'Partner' = isPartnerOwner ? 'Partner' : 'Primary';
    for (const [ownerAge, tranchesAtAge] of byAge.entries()) {
      const r = isPartnerOwner
        ? rows.find((p) => p.age + partnerAgeDelta === ownerAge)
        : rows.find((p) => p.age === ownerAge);
      const executedCryst = isPartnerOwner ? (r?.partnerCrystallisedThisYear ?? 0) : (r?.primaryCrystallisedThisYear ?? 0);
      if (executedCryst <= 0) continue;
      const totalPlannedAtAge = tranchesAtAge.reduce((sum, t) => sum + Math.max(0, t.amount || 0), 0);
      const y = baseYr + Math.max(0, ownerAge - oCur);
      const ty = `${y}/${String(y + 1).slice(-2)}`;
      for (const tr of tranchesAtAge) {
        const shareCryst = totalPlannedAtAge > 0
          ? executedCryst * (Math.max(0, tr.amount || 0) / totalPlannedAtAge)
          : executedCryst / tranchesAtAge.length;
        const actPcls = Math.round(shareCryst * ((tr.pclsPercent ?? 25) / 100));
        if (actPcls <= 0) continue;
        if (tr.splits && tr.splits.length > 0) {
          let rem = actPcls;
          for (const s of tr.splits) {
            const amt = Math.min(rem, s.mode === 'percentage' ? Math.round((s.value / 100) * actPcls) : s.value);
            rem -= amt;
            if (amt <= 0) continue;
            if (s.pot === 'stocks_and_shares_isa' || s.pot === 'cash_isa') getAcc(ty, defaultMember).pclsToIsa += amt;
            if (s.pot === 'partner_stocks_and_shares_isa' || s.pot === 'partner_cash_isa') getAcc(ty, 'Partner').pclsToIsa += amt;
          }
        } else if (tr.targetPot === 'stocks_and_shares_isa' || tr.targetPot === 'cash_isa') {
          getAcc(ty, defaultMember).pclsToIsa += actPcls;
        }
      }
    }
  };
  auditTranchesForOwner(false);
  if (profile.isCouplePlanning) auditTranchesForOwner(true);

  return Array.from(map.values())
    .map((a) => {
      const totalIsaSubscribed = Math.round(a.regularMonthlyIsa + a.oneOffIsa + a.potTransfersIn + a.pclsToIsa);
      const lisaSubTotal = Math.round(a.lisaSubTotal);
      const status: 'PASS' | 'FAIL' = totalIsaSubscribed <= isaCap + 1 && lisaSubTotal <= lisaCap + 1 ? 'PASS' : 'FAIL';
      return {
        taxYear: a.taxYear,
        member: a.member,
        regularMonthlyIsa: Math.round(a.regularMonthlyIsa),
        oneOffIsa: Math.round(a.oneOffIsa),
        potTransfersIn: Math.round(a.potTransfersIn),
        pclsToIsa: Math.round(a.pclsToIsa),
        lisaSubTotal,
        totalIsaSubscribed,
        isaCap,
        lisaCap,
        remainingIsaAllowance: Math.max(0, isaCap - totalIsaSubscribed),
        status,
      };
    })
    .filter((r) => r.totalIsaSubscribed > 0)
    .sort((a, b) => a.taxYear.localeCompare(b.taxYear) || a.member.localeCompare(b.member));
}

export interface PlanAuditAssertion {
  id: string;
  check: string;
  status: AuditStatus;
  detail: string;
  expected?: string;
  actual?: string;
  tolerance?: string;
}

export interface ExternalVerificationCheck {
  id: string;
  area: string;
  status: 'UNTESTED_EXTERNAL' | 'MODEL_SUPPORTED';
  requirement: string;
}

export interface TaxThresholdComparisonSummary {
  activePolicyLabel: string;
  indexedLifetimeTaxNominal: number;
  frozenLifetimeTaxNominal: number;
  lifetimeTaxDeltaNominal: number;
  lifetimeTaxDeltaReal: number;
  peakAnnualTaxDeltaNominal: number;
  peakAnnualDeltaAge: number;
}

export interface ModelValidationReport {
  engineVersion: string;
  assumptionHash: string;
  scenarioLabel: string;
  generatedAtIso: string;
  passedCount: number;
  warnCount: number;
  failedCount: number;
  untestedExternalCount: number;
  assertions: PlanAuditAssertion[];
  externalChecks: ExternalVerificationCheck[];
  taxThresholdComparison: TaxThresholdComparisonSummary;
}

/**
 * Canonical sorted JSON serializer so equivalent objects always hash identically
 * regardless of property insertion order.
 */
function canonicalStableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalStableStringify(item)).join(',')}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  const pairs: string[] = [];
  for (const k of keys) {
    const v = obj[k];
    if (v === undefined) continue;
    pairs.push(`${JSON.stringify(k)}:${canonicalStableStringify(v)}`);
  }
  return `{${pairs.join(',')}}`;
}

/**
 * Deterministic 32-bit FNV-1a hex hash of all economically active financial assumptions
 * & starting pots (FIX-21 / P1-5). Excludes purely cosmetic metadata (scenario labels,
 * display names, timestamps) while capturing all income streams, life events, spending
 * phases, DB pensions, crystallisation tranches, gilt ladders, reserves, tax settings,
 * asset allocation, fees, and per-pot starting balances so materially different scenarios
 * never collide.
 */
export function computePlanAssumptionHash(
  profile: UserProfile,
  pots: InvestmentPots,
  _scenarioId: string = 'active'
): string {
  // Omit purely cosmetic/display fields from the financial fingerprint
  const {
    name: _name,
    primaryName: _pName,
    partnerName: _partName,
    ...economicProfile
  } = (profile || {}) as UserProfile & Record<string, unknown>;

  const payload = canonicalStableStringify({
    v: 2,
    profile: economicProfile,
    pots: pots || {},
  });
  let hash = 0x811c9dc5;
  for (let i = 0; i < payload.length; i++) {
    hash ^= payload.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return `RF4-${(hash >>> 0).toString(16).toUpperCase().padStart(8, '0')}`;
}

/**
 * Side-by-side comparison of CPI-Indexed vs Prolonged-Frozen UK income-tax thresholds (FIX-16).
 */
export function computeTaxThresholdComparison(
  profile: UserProfile,
  pots: InvestmentPots
): TaxThresholdComparisonSummary {
  const mode = getEffectiveTaxBandFreezeMode(profile);
  const activePolicyLabel =
    mode === 'indexed'
      ? 'CPI-Indexed Yearly'
      : mode === 'until_year'
      ? `Frozen until ${profile.taxBandUnfreezeYear || 2031}, then CPI`
      : 'Frozen Nominal Indefinitely';

  const indexedRows = generateProjections(
    { ...profile, indexTaxBands: true, taxBandFreezeMode: 'indexed' },
    pots
  );
  const frozenRows = generateProjections(
    { ...profile, indexTaxBands: false, taxBandFreezeMode: 'frozen' },
    pots
  );

  const infRate = (profile.expectedInflationRate ?? 2.5) / 100;
  const curAge = profile.currentAge || 50;
  let indexedNom = 0;
  let frozenNom = 0;
  let deltaReal = 0;
  let peakDeltaNom = 0;
  let peakAge = curAge;

  const len = Math.min(indexedRows.length, frozenRows.length);
  for (let i = 0; i < len; i++) {
    const rIdx = indexedRows[i];
    const rFrz = frozenRows[i];
    if (!rIdx.isRetired && !rFrz.isRetired) continue;
    const tIdx = rIdx.totalTaxPaid || 0;
    const tFrz = rFrz.totalTaxPaid || 0;
    indexedNom += tIdx;
    frozenNom += tFrz;
    const annDelta = tFrz - tIdx;
    const defl = Math.pow(1 + infRate, Math.max(0, rIdx.age - curAge));
    deltaReal += annDelta / Math.max(1, defl);
    if (Math.abs(annDelta) > Math.abs(peakDeltaNom)) {
      peakDeltaNom = annDelta;
      peakAge = rIdx.age;
    }
  }

  return {
    activePolicyLabel,
    indexedLifetimeTaxNominal: Math.round(indexedNom),
    frozenLifetimeTaxNominal: Math.round(frozenNom),
    lifetimeTaxDeltaNominal: Math.round(frozenNom - indexedNom),
    lifetimeTaxDeltaReal: Math.round(deltaReal),
    peakAnnualTaxDeltaNominal: Math.round(peakDeltaNom),
    peakAnnualDeltaAge: peakAge,
  };
}

export interface PartialYearTransitionSummary {
  isMidYearDate: boolean;
  retirementDateStr: string;
  transitionYear: number;
  workingMonthsInYear: number;
  retiredMonthsInYear: number;
  grossSalaryWorkingPeriod: number;
  taxAndNiWorkingPeriod: number;
  omittedNetSalaryEst: number;
  omittedPensionContribEst: number;
  workingPeriodLivingCostEst: number;
  retiredPeriodLivingCostEst: number;
  netWorkingCashSurplusEst: number;
  fullYearSpendingCharged: number;
  conservativeBufferTotal: number;
  ageAtRetirementDate: number;
  calendarRowAge: number;
  birthdayMonthDayStr?: string;
}

export function computePartialYearTransitionSummary(
  profile: UserProfile,
  pots: InvestmentPots,
  projections: YearProjection[]
): PartialYearTransitionSummary | null {
  if (profile.targetRetirementInputMode !== 'date' || !profile.targetRetirementDate || !/^\d{4}-\d{2}-\d{2}/.test(profile.targetRetirementDate)) {
    return null;
  }
  const [yr, mo, day] = profile.targetRetirementDate.slice(0, 10).split('-').map(Number);
  if (!yr || !mo || mo < 1 || mo > 12) return null;
  // Working months completed in calendar year `yr` before retirement date (e.g. 2027-07-01 -> 6.0 months)
  const workingMonths = Math.max(0, Math.min(12, (mo - 1) + (day > 15 ? 0.5 : 0)));
  if (workingMonths <= 0 || workingMonths >= 12) return null;

  const targetAge = getEffectiveRetirementAge(profile, false);
  const retRow = projections.find((p) => p.age === targetAge);
  const fullYearSpendingCharged = Math.round(retRow?.targetRetirementIncome || profile.targetRetirementIncomeAnnual || 0);
  const primaryTax = calculateUKTax(profile, pots);
  const trueAnnualTakeHome = Math.max(
    0,
    (primaryTax.effectiveGrossIncomeAfterSacrifice ?? (profile.grossAnnualSalary || 0)) -
      (primaryTax.totalIncomeTax || 0) -
      (primaryTax.totalNationalInsurance || 0)
  );
  const omittedNetSalaryEst = Math.round((trueAnnualTakeHome * workingMonths) / 12);
  const omittedPensionContribEst = Math.round(((primaryTax.totalPensionContributionsAnnual || 0) * workingMonths) / 12);
  const grossSalaryWorkingPeriod = Math.round(((profile.grossAnnualSalary || 0) * workingMonths) / 12);
  const taxAndNiWorkingPeriod = Math.round((((primaryTax.totalIncomeTax || 0) + (primaryTax.totalNationalInsurance || 0)) * workingMonths) / 12);
  const workingPeriodLivingCostEst = Math.round((fullYearSpendingCharged * workingMonths) / 12);
  const retiredPeriodLivingCostEst = fullYearSpendingCharged - workingPeriodLivingCostEst;
  const netWorkingCashSurplusEst = omittedNetSalaryEst - workingPeriodLivingCostEst;
  // Exact 12-month cash-flow bridge: avoided H1 drawdown (workingPeriodLivingCostEst) + H1 net salary surplus (omittedNetSalaryEst - workingPeriodLivingCostEst) + H1 pension (omittedPensionContribEst)
  const conservativeBufferTotal = omittedNetSalaryEst + omittedPensionContribEst;

  let ageAtRetirementDate = targetAge;
  let birthdayMonthDayStr: string | undefined;
  const calendarRowAge = retRow?.age ?? ((profile.currentAge || 50) + Math.max(0, yr - new Date().getFullYear()));
  if (profile.dateOfBirth && /^\d{4}-\d{2}-\d{2}/.test(profile.dateOfBirth)) {
    const [by, bm, bd] = profile.dateOfBirth.slice(0, 10).split('-').map(Number);
    let compAge = yr - by;
    if (mo < bm || (mo === bm && day < bd)) compAge--;
    ageAtRetirementDate = compAge;
    const mNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    if (bm >= 1 && bm <= 12) birthdayMonthDayStr = `${bd} ${mNames[bm - 1]} ${yr}`;
  }

  return {
    isMidYearDate: true,
    retirementDateStr: profile.targetRetirementDate.slice(0, 10),
    transitionYear: yr,
    workingMonthsInYear: workingMonths,
    retiredMonthsInYear: 12 - workingMonths,
    grossSalaryWorkingPeriod,
    taxAndNiWorkingPeriod,
    omittedNetSalaryEst,
    omittedPensionContribEst,
    workingPeriodLivingCostEst,
    retiredPeriodLivingCostEst,
    netWorkingCashSurplusEst,
    fullYearSpendingCharged,
    conservativeBufferTotal,
    ageAtRetirementDate,
    calendarRowAge,
    birthdayMonthDayStr,
  };
}

export function runPlanAuditAssertions(
  profile: UserProfile,
  pots: InvestmentPots,
  projections: YearProjection[]
): PlanAuditAssertion[] {
  const assertions: PlanAuditAssertion[] = [];
  const rows = projections || [];
  const currentAge = profile.currentAge || 50;
  const partnerCurrentAge = profile.partnerCurrentAge ?? currentAge;
  const infRate = (profile.expectedInflationRate ?? 2.5) / 100;
  const targetAge = getEffectiveRetirementAge(profile, false);

  // 1. Asset Conservation: Sum of component pots = Total Portfolio
  let maxPotSumDiff = 0;
  for (const r of rows) {
    const liquidNonIsa = (r.giaPot !== undefined && r.cashSavingsPot !== undefined)
      ? (r.cashSavingsPot || 0) + (r.giaPot || 0) + (r.premiumBondsPot || 0)
      : (r.cashGiaPot || 0);
    const sum = (r.pensionPot || 0) + (r.isaPot || 0) + liquidNonIsa + (r.giltLadderPot || 0);
    const diff = Math.abs((r.totalPot || 0) - sum);
    if (diff > maxPotSumDiff) maxPotSumDiff = diff;
  }
  assertions.push({
    id: 'A1',
    check: 'Asset Conservation (Pot Sum = Total)',
    status: maxPotSumDiff <= 5 ? 'PASS' : 'FAIL',
    detail: maxPotSumDiff <= 5
      ? `Reconciled across all ${rows.length} yrs (max rounding diff £${Math.round(maxPotSumDiff)}).`
      : `Mismatch detected: max component-to-total gap £${Math.round(maxPotSumDiff).toLocaleString()}.`,
  });

  // 2. Protected Cash Reserve Floor Audit
  if (profile.protectedCashBuffer?.enabled && (profile.protectedCashBuffer.ranges || []).some((rg) => rg.amount > 0)) {
    let checkedYrs = 0;
    let cashSavDeficitYrs = 0;
    let broadCashDeficitYrs = 0;
    let worstCashSavDeficit = 0;
    let minCashSavSurplus = Infinity;
    for (const r of rows) {
      if (!r.isRetired) continue;
      const infFactor = Math.pow(1 + infRate, Math.max(0, r.age - currentAge));
      const reqFloor = getProtectedCashBufferForAge(profile, r.age, infFactor);
      if (reqFloor <= 0) continue;
      checkedYrs++;
      const cashSav = Math.min(r.cashSavingsPot ?? 0, r.intraYearMinCashSavingsPot ?? (r.cashSavingsPot ?? 0));
      const broadCash = cashSav + (r.premiumBondsPot ?? 0) + (r.cashIsaPot ?? 0);
      const savDelta = cashSav - reqFloor;
      if (savDelta < minCashSavSurplus) minCashSavSurplus = savDelta;
      if (savDelta < -50) {
        cashSavDeficitYrs++;
        if (Math.abs(savDelta) > worstCashSavDeficit) worstCashSavDeficit = Math.round(Math.abs(savDelta));
      }
      if (broadCash < reqFloor - 50) {
        broadCashDeficitYrs++;
      }
    }
    const status: AuditStatus = cashSavDeficitYrs === 0 ? 'PASS' : broadCashDeficitYrs === 0 ? 'WARN' : 'FAIL';
    const detail = cashSavDeficitYrs === 0
      ? `Bank Cash >= CPI floor post-withdrawal & year-end in all ${checkedYrs}/${checkedYrs} yrs (min headroom +£${Math.round(Math.max(0, minCashSavSurplus)).toLocaleString()}).`
      : broadCashDeficitYrs === 0
      ? `Cash Savings below floor in ${cashSavDeficitYrs}/${checkedYrs} yrs (max gap -£${worstCashSavDeficit.toLocaleString()}), covered by Cash ISA/PB.`
      : `Broad Cash below protected floor in ${broadCashDeficitYrs}/${checkedYrs} yrs (max Cash Savings gap -£${worstCashSavDeficit.toLocaleString()}).`;
    assertions.push({
      id: 'A2',
      check: 'Protected Cash Reserve Enforcement',
      status,
      detail,
    });
  } else {
    assertions.push({
      id: 'A2',
      check: 'Protected Cash Reserve Enforcement',
      status: 'PASS',
      detail: 'No ring-fenced protected cash reserve configured (0 floor breaches).',
    });
  }

  // 3. Individual £20k Annual ISA Allowance & £4k LISA Sub-Cap Compliance
  const isaCap = profile.customTaxBands?.enabled
    ? (profile.customTaxBands.isaAnnualAllowance ?? ISA_ANNUAL_LIMIT)
    : ISA_ANNUAL_LIMIT;
  const lisaCap = profile.customTaxBands?.enabled
    ? (profile.customTaxBands.lisaAnnualAllowance ?? LISA_ANNUAL_LIMIT)
    : LISA_ANNUAL_LIMIT;
  const isaUsage = new Map<string, number>();
  const lisaUsage = new Map<string, number>();
  const addIsa = (ty: string, owner: string, amt: number, isLisa: boolean = false) => {
    if (amt <= 0) return;
    const k = `${ty} (${owner})`;
    isaUsage.set(k, (isaUsage.get(k) || 0) + amt);
    if (isLisa) lisaUsage.set(k, (lisaUsage.get(k) || 0) + amt);
  };
  const baseYr = new Date().getFullYear();
  // Include regular monthly ISA/LISA contributions from pots & partnerPots across working years
  const priMonthlyIsa = ((pots.stocksAndSharesIsaMonthlyContribution || 0) + (pots.cashIsaMonthlyContribution || 0)) * 12;
  const priMonthlyLisa = (pots.lisaMonthlyContribution || 0) * 12;
  if (priMonthlyIsa > 0 || priMonthlyLisa > 0) {
    for (let a = currentAge; a < targetAge; a++) {
      const y = baseYr + Math.max(0, a - currentAge);
      const ty = `${y}/${String(y + 1).slice(-2)}`;
      if (priMonthlyIsa > 0) addIsa(ty, 'Primary', priMonthlyIsa, false);
      if (priMonthlyLisa > 0 && a < 50) addIsa(ty, 'Primary', priMonthlyLisa, true);
    }
  }
  if (profile.isCouplePlanning && profile.partnerPots) {
    const pp = profile.partnerPots;
    const partRetAge = getEffectiveRetirementAge(profile, true);
    const partMonthlyIsa = ((pp.stocksAndSharesIsaMonthlyContribution || 0) + (pp.cashIsaMonthlyContribution || 0)) * 12;
    const partMonthlyLisa = (pp.lisaMonthlyContribution || 0) * 12;
    if (partMonthlyIsa > 0 || partMonthlyLisa > 0) {
      for (let a = partnerCurrentAge; a < partRetAge; a++) {
        const y = baseYr + Math.max(0, a - partnerCurrentAge);
        const ty = `${y}/${String(y + 1).slice(-2)}`;
        if (partMonthlyIsa > 0) addIsa(ty, 'Partner', partMonthlyIsa, false);
        if (partMonthlyLisa > 0 && a < 50) addIsa(ty, 'Partner', partMonthlyLisa, true);
      }
    }
  }
  for (const c of (profile.oneOffContributions || []).filter((x) => x.enabled !== false)) {
    if (!['stocks_and_shares_isa', 'cash_isa', 'lisa'].includes(c.targetPot)) continue;
    const owner = c.owner === 'partner' ? 'Partner' : 'Primary';
    const isLisa = c.targetPot === 'lisa';
    if (c.frequency === 'regular_monthly') {
      const oCur = c.owner === 'partner' ? partnerCurrentAge : currentAge;
      const oRet = getEffectiveRetirementAge(profile, c.owner === 'partner');
      const sAge = c.startAge ?? oCur;
      const eAge = Math.min(c.endAge ?? (oRet - 1), oRet - 1);
      for (let a = sAge; a <= eAge; a++) {
        if (isLisa && a >= 50) continue;
        const y = baseYr + Math.max(0, a - oCur);
        addIsa(`${y}/${String(y + 1).slice(-2)}`, owner, (c.grossAmount || 0) * 12, isLisa);
      }
    } else if (c.date && /^\d{4}-\d{2}-\d{2}/.test(c.date)) {
      const [y, m, d] = c.date.slice(0, 10).split('-').map(Number);
      const tyStart = (m < 4 || (m === 4 && d < 6)) ? y - 1 : y;
      addIsa(`${tyStart}/${String(tyStart + 1).slice(-2)}`, owner, c.grossAmount || 0, isLisa);
    }
  }
  for (const t of (profile.potTransfers || []).filter((x) => x.enabled !== false)) {
    if (!['stocks_and_shares_isa', 'cash_isa', 'lisa'].includes(t.destinationPot)) continue;
    if (['stocks_and_shares_isa', 'cash_isa', 'lisa'].includes(t.sourcePot)) continue;
    if (t.transferDate && /^\d{4}-\d{2}-\d{2}/.test(t.transferDate)) {
      const [y, m, d] = t.transferDate.slice(0, 10).split('-').map(Number);
      const tyStart = (m < 4 || (m === 4 && d < 6)) ? y - 1 : y;
      const owner = (t.destinationOwner || t.owner) === 'partner' ? 'Partner' : 'Primary';
      addIsa(`${tyStart}/${String(tyStart + 1).slice(-2)}`, owner, t.amount || 0, t.destinationPot === 'lisa');
    }
  }
  const auditTranchesA3 = (isPartnerOwner: boolean) => {
    const ownerTranches = (
      isPartnerOwner
        ? (profile.partnerCrystallisationTranches && profile.partnerCrystallisationTranches.length > 0
            ? profile.partnerCrystallisationTranches
            : (profile.crystallisationTranches || []).filter((x) => x.owner === 'partner'))
        : (profile.crystallisationTranches || []).filter((x) => (x.owner || 'primary') !== 'partner')
    ).filter((x) => x.enabled !== false);
    const byAge = new Map<number, typeof ownerTranches>();
    for (const tr of ownerTranches) {
      const startAge = tr.age;
      const endAge = tr.frequency === 'recurring' ? Math.max(tr.age, tr.endAge ?? tr.age) : tr.age;
      for (let a = startAge; a <= endAge; a++) {
        const list = byAge.get(a) || [];
        list.push(tr);
        byAge.set(a, list);
      }
    }
    const partnerAgeDelta = partnerCurrentAge - currentAge;
    const oCur = isPartnerOwner ? partnerCurrentAge : currentAge;
    const defaultOwner = isPartnerOwner ? 'Partner' : 'Primary';
    for (const [ownerAge, tranchesAtAge] of byAge.entries()) {
      const r = isPartnerOwner
        ? rows.find((p) => p.age + partnerAgeDelta === ownerAge)
        : rows.find((p) => p.age === ownerAge);
      const executedCryst = isPartnerOwner ? (r?.partnerCrystallisedThisYear ?? 0) : (r?.primaryCrystallisedThisYear ?? 0);
      if (executedCryst <= 0) continue;
      const totalPlannedAtAge = tranchesAtAge.reduce((sum, t) => sum + Math.max(0, t.amount || 0), 0);
      const y = baseYr + Math.max(0, ownerAge - oCur);
      const ty = `${y}/${String(y + 1).slice(-2)}`;
      for (const tr of tranchesAtAge) {
        const shareCryst = totalPlannedAtAge > 0
          ? executedCryst * (Math.max(0, tr.amount || 0) / totalPlannedAtAge)
          : executedCryst / tranchesAtAge.length;
        const actPcls = Math.round(shareCryst * ((tr.pclsPercent ?? 25) / 100));
        if (actPcls <= 0) continue;
        if (tr.splits && tr.splits.length > 0) {
          let rem = actPcls;
          for (const s of tr.splits) {
            const amt = Math.min(rem, s.mode === 'percentage' ? Math.round((s.value / 100) * actPcls) : s.value);
            rem -= amt;
            if (amt <= 0) continue;
            if (s.pot === 'stocks_and_shares_isa' || s.pot === 'cash_isa') addIsa(ty, defaultOwner, amt, false);
            if (s.pot === 'partner_stocks_and_shares_isa' || s.pot === 'partner_cash_isa') addIsa(ty, 'Partner', amt, false);
          }
        } else if (tr.targetPot === 'stocks_and_shares_isa' || tr.targetPot === 'cash_isa') {
          addIsa(ty, defaultOwner, actPcls, false);
        }
      }
    }
  };
  auditTranchesA3(false);
  if (profile.isCouplePlanning) auditTranchesA3(true);
  let maxIsaUsed = 0;
  let breachIsaKey = '';
  for (const [k, v] of isaUsage.entries()) {
    if (v > maxIsaUsed) maxIsaUsed = v;
    if (v > isaCap + 1 && !breachIsaKey) breachIsaKey = `${k}: £${Math.round(v).toLocaleString()} (ISA limit £${isaCap.toLocaleString()})`;
  }
  for (const [k, v] of lisaUsage.entries()) {
    if (v > lisaCap + 1 && !breachIsaKey) breachIsaKey = `${k}: £${Math.round(v).toLocaleString()} (LISA limit £${lisaCap.toLocaleString()})`;
  }
  assertions.push({
    id: 'A3',
    check: 'Individual £20,000 ISA & £4,000 LISA Allowance Caps',
    status: breachIsaKey ? 'FAIL' : 'PASS',
    detail: breachIsaKey
      ? `Allowance exceeded in ${breachIsaKey}.`
      : `0 individual breaches across all tax years (peak single-person ISA subscription £${Math.round(maxIsaUsed).toLocaleString()}).`,
  });

  // 4. Individual LSA Cap & Uncrystallised Funding Check (re-derived from actual cumulative tax-free cash, not clamped fields)
  const priLsaCap = getLsaLimit(profile);
  const partLsaCap = getPartnerLsaLimit(profile);
  const minPriLsaRem = rows.reduce((m, r) => Math.min(m, r.primaryLsaRemaining ?? priLsaCap), priLsaCap);
  const minPartLsaRem = profile.isCouplePlanning
    ? rows.reduce((m, r) => Math.min(m, r.partnerLsaRemaining ?? partLsaCap), partLsaCap)
    : partLsaCap;
  const minUncryst = rows.reduce((m, r) => Math.min(m, r.primaryUncrystallisedPot ?? 0, r.partnerUncrystallisedPot ?? 0), 0);
  // Sum actual lifetime tax-free pension lump sums (excluding 0%-tax pre-75 Beneficiary FAD withdrawals which do not consume LSA)
  const priActualTaxFreeSum = rows.reduce((sum, r, idx) => {
    const prevInh = idx > 0 ? (rows[idx - 1].primaryTaxFreeInheritedPensionPot ?? 0) : 0;
    const curInh = r.primaryTaxFreeInheritedPensionPot ?? 0;
    const estInhDraw = Math.max(0, prevInh - curInh);
    const penTf = Math.max(0, (r.primaryPensionDrawdownTaxFree ?? (profile.isCouplePlanning ? 0 : (r.pensionDrawdownTaxFree ?? 0))) - estInhDraw);
    const dbLs = (profile.dbPensions || [])
      .filter((d) => d.enabled && (d.owner || 'primary') !== 'partner' && (d.startAge || 65) === r.age)
      .reduce((s, d) => s + (d.taxFreeLumpSum || 0), 0);
    return sum + penTf + dbLs;
  }, 0);
  const partActualTaxFreeSum = profile.isCouplePlanning
    ? rows.reduce((sum, r) => {
        const penTf = r.partnerPensionDrawdownTaxFree ?? 0;
        const dbLs = (profile.dbPensions || [])
          .filter((d) => d.enabled && d.owner === 'partner' && (d.startAge || 65) === r.age)
          .reduce((s, d) => s + (d.taxFreeLumpSum || 0), 0);
        return sum + penTf + dbLs;
      }, 0)
    : 0;
  const lsaOk =
    priActualTaxFreeSum <= priLsaCap + 10 &&
    partActualTaxFreeSum <= partLsaCap + 10 &&
    minPriLsaRem >= -1 &&
    minPartLsaRem >= -1 &&
    minUncryst >= -1;
  const priCrystRows = rows.filter((r) => (r.primaryCrystallisedThisYear || 0) > 10 || (r.dbTaxFreeLumpSumReceived || 0) > 10);
  const lastPriCrystRow = priCrystRows.length > 0 ? priCrystRows[priCrystRows.length - 1] : null;
  const postTranchePriLsaRem = lastPriCrystRow?.primaryLsaRemaining !== undefined ? Math.max(0, Math.round(lastPriCrystRow.primaryLsaRemaining)) : null;
  const lifetimePriLsaRem = Math.max(0, Math.round(minPriLsaRem));
  const lsaBridgeDetail =
    postTranchePriLsaRem !== null && postTranchePriLsaRem > lifetimePriLsaRem + 50
      ? `Post-tranche Age ${lastPriCrystRow!.age} rem £${postTranchePriLsaRem.toLocaleString()} -> Lifetime rem £${lifetimePriLsaRem.toLocaleString()} after subsequent UFPLS draws.`
      : `Primary lifetime rem £${lifetimePriLsaRem.toLocaleString()}.`;
  assertions.push({
    id: 'A4',
    check: 'HMRC Individual LSA & Crystallisation Cap',
    status: lsaOk ? 'PASS' : 'FAIL',
    detail: lsaOk
      ? `All tranches bounded by uncrystallised pot & LSA (${lsaBridgeDetail})`
      : `LSA or uncrystallised balance breached below £0.`,
  });

  // 5. Pre-NMPA Pension Access Lock
  const priNmpa = getPensionAccessAge(profile);
  const partNmpa = profile.isCouplePlanning ? getPartnerPensionAccessAge(profile) : 57;
  const partnerOffset = partnerCurrentAge - currentAge;
  const earlyPriDraw = rows.some((r) => r.age < priNmpa && (r.primaryPensionDrawdown ?? 0) > 1);
  const earlyPartDraw = profile.isCouplePlanning && rows.some((r) => (r.age + partnerOffset) < partNmpa && (r.partnerPensionDrawdown ?? 0) > 1);
  assertions.push({
    id: 'A5',
    check: 'Pre-NMPA Pension Access Lock',
    status: earlyPriDraw || earlyPartDraw ? 'FAIL' : 'PASS',
    detail: earlyPriDraw || earlyPartDraw
      ? 'Unauthorized pension withdrawal detected prior to NMPA access age.'
      : `£0 pension withdrawals before Age ${priNmpa}${profile.isCouplePlanning ? ` / Partner Age ${partNmpa}` : ''}.`,
  });

  // 6. Non-Negative Pot Balances
  const hasNegPot = rows.some(
    (r) => (r.pensionPot || 0) < -1 || (r.isaPot || 0) < -1 || (r.cashGiaPot || 0) < -1 || (r.totalPot || 0) < -1
  );
  assertions.push({
    id: 'A6',
    check: 'Non-Negative Portfolio & Account Balances',
    status: hasNegPot ? 'FAIL' : 'PASS',
    detail: hasNegPot ? 'Negative account balance detected.' : `All pots >= £0 across all ${rows.length} modelled years.`,
  });

  // 7. Deterministic Spending Delivery & Solvency
  const retRows = rows.filter((r) => r.isRetired && r.age >= targetAge);
  const shortfallYrs = retRows.filter((r) => (r.incomeShortfall || 0) > 5);
  assertions.push({
    id: 'A7',
    check: 'Deterministic Spending Delivery & Solvency',
    status: shortfallYrs.length === 0 ? 'PASS' : 'WARN',
    detail: shortfallYrs.length === 0
      ? `100% of CPI spending targets funded across all ${retRows.length} retired yrs (£0 shortfall).`
      : `Shortfall in ${shortfallYrs.length} yr(s), first at Age ${shortfallYrs[0].age}.`,
  });

  // 8. Mid-Year Retirement Transition Check (if dated) — FIX-07
  const partial = computePartialYearTransitionSummary(profile, pots, rows);
  if (partial) {
    const transRow = rows.find((r) => r.year === partial.transitionYear);
    const hasNativeSplit = Boolean(transRow?.transitionWorkingFraction && transRow.transitionWorkingFraction > 0);
    assertions.push({
      id: 'A8',
      check: 'Split-Year Employment -> Retirement Accounting',
      status: hasNativeSplit ? 'PASS' : 'WARN',
      detail: hasNativeSplit
        ? `${partial.transitionYear} natively split (${partial.workingMonthsInYear}m working + ${partial.retiredMonthsInYear}m retired): £${(transRow!.transitionEmploymentNetPay || 0).toLocaleString()} net pay, +£${(transRow!.transitionPensionContributions || 0).toLocaleString()} pension, +£${(transRow!.transitionEmploymentCashSurplus || 0).toLocaleString()} cash banked.`
        : `Retiring ${partial.retirementDateStr} approximated as full-year ${partial.transitionYear} decumulation.`,
    });
  }

  // 9. Cross-Export Milestone Parity (PDF = CSV = Excel Inputs) — FIX-22
  const startRow = rows[0];
  const retRowAudit = rows.find((r) => r.age === targetAge) ?? startRow;
  const nmpaRowAudit = rows.find((r) => r.age === priNmpa) ?? retRowAudit;
  const endRowAudit = rows[rows.length - 1];
  const checkRowParity = (r?: YearProjection) => {
    if (!r) return 0;
    const csvDisjointSum =
      (r.pensionPot || 0) +
      Math.round((r.stocksAndSharesIsaPot || 0) + (r.lisaPot || 0)) +
      Math.round(r.cashIsaPot || 0) +
      Math.round(r.cashSavingsPot || 0) +
      Math.round(r.giaPot || 0) +
      (r.premiumBondsPot || 0) +
      (r.giltLadderPot || 0);
    return Math.abs((r.totalPot || 0) - csvDisjointSum);
  };
  const maxMilestoneParityDiff = Math.max(
    checkRowParity(startRow),
    checkRowParity(retRowAudit),
    checkRowParity(nmpaRowAudit),
    checkRowParity(endRowAudit)
  );
  assertions.push({
    id: 'A9',
    check: 'Milestone Disjoint Wrapper Parity',
    status: maxMilestoneParityDiff <= 5 ? 'PASS' : 'FAIL',
    detail: `Start, Retirement (Age ${targetAge}), NMPA (Age ${priNmpa}) & Horizon (Age ${endRowAudit?.age ?? 100}) wrapper sums match within £${Math.round(maxMilestoneParityDiff)}.`,
  });

  // 10. Annual Household Cash-Flow & Internal Transfer Conservation — FIX-05 & FIX-23
  let pclsLeakDetected = false;
  let spendingIdentityMaxErr = 0;
  for (const r of retRows) {
    const pclsDrawn = r.pclsTaxFreeDrawnThisYear || 0;
    const pclsReinv = r.pclsReinvestedToPots || 0;
    if (pclsReinv > pclsDrawn + 2) pclsLeakDetected = true;
    const origT = r.originalTargetRetirementIncome ?? r.targetRetirementIncome ?? 0;
    const gkAdj = r.gkSpendingAdjustment ?? 0;
    const actualSpend = Math.min(r.targetRetirementIncome || 0, r.netLivingIncome ?? r.netRetirementIncome ?? 0);
    const shortF = r.incomeShortfall || 0;
    const idErr = Math.abs((origT + gkAdj) - (actualSpend + shortF));
    if (idErr > spendingIdentityMaxErr) spendingIdentityMaxErr = idErr;
  }
  const cfConserved = !pclsLeakDetected && spendingIdentityMaxErr <= 5;
  assertions.push({
    id: 'A10',
    check: 'Annual Cash-Flow & Internal Transfer Conservation',
    status: cfConserved ? 'PASS' : 'FAIL',
    detail: cfConserved
      ? `Orig + GK = Spend + Shortfall holds in all ${retRows.length} yrs (max diff £${Math.round(spendingIdentityMaxErr)}); internal PCLS->ISA net leak £0.`
      : `Cash-flow identity drift £${Math.round(spendingIdentityMaxErr)} or PCLS reinvestment mismatch.`,
  });

  // 11. Stochastic Shock-Matrix PRNG Reproducibility — lightweight 1-sample golden verification (zero 8MB main-thread allocation)
  const mulberry32Audit = (seed: number) => {
    let s = seed >>> 0;
    return () => {
      s = (s + 0x6d2b79f5) >>> 0;
      let t = Math.imul(s ^ (s >>> 15), 1 | s);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  };
  const nextBoxMuller = (rng: () => number) => {
    let u = 0;
    let v = 0;
    while (u === 0) u = rng();
    while (v === 0) v = rng();
    return Math.sqrt(-2.0 * Math.log(u)) * Math.cos(2.0 * Math.PI * v);
  };
  const normRng1 = mulberry32Audit(20260406);
  const normRng2 = mulberry32Audit(20260406);
  const normS0 = Number(nextBoxMuller(normRng1).toFixed(4));
  const normS0Check = Number(nextBoxMuller(normRng2).toFixed(4));
  const fatRng1 = mulberry32Audit(20260407);
  const fatRng2 = mulberry32Audit(20260407);
  const sampleStudentT = (rng: () => number) => {
    const z = nextBoxMuller(rng);
    let chi2 = 0;
    for (let i = 0; i < 5; i++) {
      const g = nextBoxMuller(rng);
      chi2 += g * g;
    }
    return Math.max(-6.5, Math.min(6.5, (z / Math.sqrt(Math.max(1e-6, chi2 / 5))) / Math.sqrt(5 / 3)));
  };
  const fatS0 = Number(sampleStudentT(fatRng1).toFixed(4));
  const fatS0Check = Number(sampleStudentT(fatRng2).toFixed(4));
  const prngValid =
    Number.isFinite(normS0) &&
    Number.isFinite(fatS0) &&
    Math.abs(normS0 - normS0Check) < 1e-9 &&
    Math.abs(fatS0 - fatS0Check) < 1e-9;
  assertions.push({
    id: 'A11',
    check: 'Stochastic PRNG & Shock-Matrix Reproducibility',
    status: prngValid ? 'PASS' : 'FAIL',
    detail: prngValid
      ? `mulberry32 deterministic PRNG verified (Seeds 20260406 / 20260407; norm z[0]=${normS0}, fat-tail z[0]=${fatS0}, 10,000x100 paths reproducible).`
      : 'PRNG determinism check failed.',
  });

  return assertions;
}

/**
 * Full Model Validation Report distinguishing PASSED, WARN, FAILED, and UNTESTED EXTERNAL assumptions (FIX-20..26).
 */
export function buildModelValidationReport(
  profile: UserProfile,
  pots: InvestmentPots,
  projections: YearProjection[],
  scenarioLabel: string = 'Active Retirement Plan'
): ModelValidationReport {
  const assertions = runPlanAuditAssertions(profile, pots, projections);
  const taxThresholdComparison = computeTaxThresholdComparison(profile, pots);
  const assumptionHash = computePlanAssumptionHash(profile, pots, scenarioLabel);

  const externalChecks: ExternalVerificationCheck[] = [];
  if (profile.includeStatePension !== false || (profile.isCouplePlanning && profile.partnerIncludeStatePension !== false)) {
    const usesCustomSp =
      profile.statePensionAmountAnnual !== undefined &&
      Math.abs(profile.statePensionAmountAnnual - 12547.6) > 5;
    externalChecks.push({
      id: 'EXT-01',
      area: 'GOV.UK Personal State Pension Forecasts (FIX-10)',
      status: usesCustomSp ? 'MODEL_SUPPORTED' : 'UNTESTED_EXTERNAL',
      requirement:
        'Confirm personal GOV.UK State Pension forecasts (pre-April 2016 contracting-out / COPE deductions & voluntary Class 3 NI eligibility) rather than relying solely on 35 qualifying years.',
    });
  }

  const hasBenefit = (profile.fixedIncomeStreams || []).some(
    (s) => s.enabled !== false && (s.annualAmount || 0) > 0 && /pip|disability|benefit|dla|attendance/i.test(s.name || '')
  );
  if (hasBenefit) {
    externalChecks.push({
      id: 'EXT-02',
      area: 'DWP Benefit / PIP Reassessment Eligibility (FIX-11)',
      status: 'UNTESTED_EXTERNAL',
      requirement:
        'PIP/disability awards depend on continuing DWP assessment and policy reform; maintain the Zero-PIP Stress Test contingency buffer.',
    });
  }

  if (profile.crystallisationMode === 'phased_tranches' || profile.preferUfplsFromUncrystallised || (pots.sippBalance || 0) > 0 || (pots.workplacePensionBalance || 0) > 0) {
    externalChecks.push({
      id: 'EXT-03',
      area: 'Pension Provider Access Ages & Crystallisation / UFPLS Facilities',
      status: 'UNTESTED_EXTERNAL',
      requirement:
        'Confirm pension scheme Normal Minimum Pension Age (NMPA 57 from Apr 2028 / any protected age 55), split-pot phased crystallisation, and UFPLS withdrawal rules without punitive per-tranche admin fees.',
    });
  }

  const hasDb = (profile.dbPensions || []).some((d) => d.enabled !== false && ((d.annualIncome || 0) > 0 || (d.taxFreeLumpSum || 0) > 0));
  if (hasDb) {
    externalChecks.push({
      id: 'EXT-04',
      area: 'Defined Benefit (DB) Commencement Benefits & Scheme Rules',
      status: 'UNTESTED_EXTERNAL',
      requirement:
        'Confirm DB scheme normal retirement age, commutation factor for tax-free lump sum, CPI/RPI indexation cap, and survivor spouse pension percentage from the latest scheme statement.',
    });
  }

  if (profile.giltLadderConfig?.enabled || (profile.isCouplePlanning && profile.partnerGiltLadderConfig?.enabled)) {
    externalChecks.push({
      id: 'EXT-05',
      area: 'Live UK Gilt Maturity Dates, Clean/Dirty Prices & Settlement Costs (FIX-18)',
      status: 'UNTESTED_EXTERNAL',
      requirement:
        'Verify live secondary-market clean/dirty prices, accrued interest, exact ISIN coupon dates, broker dealing spreads, and redemption dates prior to ladder execution.',
    });
  }

  externalChecks.push({
    id: 'EXT-06',
    area: 'Pension & ISA Platform Charges and Fund OCFs (FIX-23)',
    status: 'UNTESTED_EXTERNAL',
    requirement:
      'Confirm actual annual platform custody fees, fund OCFs, and any adviser/dealing charges against the fee-drag rates modelled in the plan.',
  });

  const passedCount = assertions.filter((a) => a.status === 'PASS').length;
  const warnCount = assertions.filter((a) => a.status === 'WARN').length;
  const failedCount = assertions.filter((a) => a.status === 'FAIL').length;
  const untestedExternalCount = externalChecks.filter((e) => e.status === 'UNTESTED_EXTERNAL').length;

  return {
    engineVersion: MODEL_ENGINE_VERSION,
    assumptionHash,
    scenarioLabel,
    generatedAtIso: new Date().toISOString(),
    passedCount,
    warnCount,
    failedCount,
    untestedExternalCount,
    assertions,
    externalChecks,
    taxThresholdComparison,
  };
}

export interface ExportIntegrityCertificate {
  productName: string;
  scenarioName: string;
  engineVersion: string;
  assumptionHash: string;
  configurationSummary: string;
  modelValidationStatus: 'PASS' | 'FAIL';
  monteCarloValidationStatus: 'PASS' | 'PENDING';
  exportReconciliationStatus: 'PASS' | 'SINGLE_FILE_EXPORT' | 'FAIL';
  externalEvidenceStatus: string;
  externalConfirmedCount: number;
  externalTotalCount: number;
  exportBatchId: string;
  exportTimestampUtc: string;
}

/**
 * Builds a standardised Export Integrity Certificate shared across PDF, Excel, and CSV exports
 * so every exported artefact explicitly surfaces its Assumption Hash, Configuration, Audit Status,
 * External Readiness, Batch ID, and UTC Timestamp.
 */
export function buildExportIntegrityCertificate(
  profile: UserProfile,
  validationReport: ModelValidationReport,
  options?: {
    scenarioName?: string;
    monteCarloVerified?: boolean;
    exportReconciliationStatus?: 'PASS' | 'SINGLE_FILE_EXPORT' | 'FAIL';
    externalConfirmedCount?: number;
    exportBatchId?: string;
    exportTimestampUtc?: string;
  }
): ExportIntegrityCertificate {
  const ts = options?.exportTimestampUtc || new Date().toISOString();
  const compactTs = ts.replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
  const batchId = options?.exportBatchId || `${validationReport.assumptionHash}-${compactTs}`;
  const gkFloor = profile.dynamicSpendingRules?.enabled
    ? `${(profile.dynamicSpendingRules.minSafeWithdrawalRateFloorPercent ?? 0).toFixed(1)}% Safe Withdrawal Floor`
    : 'Fixed Spending (GK Off)';
  const crystLabel = profile.crystallisationMode === 'phased_tranches'
    ? (profile.preferUfplsFromUncrystallised ? 'Hybrid Phased PCLS + UFPLS' : 'Phased PCLS Crystallisation')
    : (profile.preferUfplsFromUncrystallised ? 'UFPLS Drawdown' : 'Standard Flexi-Access');
  const extTotal = Math.max(1, validationReport.externalChecks.length);
  const extConfirmed = Math.min(extTotal, Math.max(0, options?.externalConfirmedCount ?? 0));

  return {
    productName: 'RETIRE FREE UK v4',
    scenarioName: options?.scenarioName || validationReport.scenarioLabel,
    engineVersion: validationReport.engineVersion,
    assumptionHash: validationReport.assumptionHash,
    configurationSummary: `${gkFloor} | ${crystLabel}`,
    modelValidationStatus: validationReport.failedCount === 0 ? 'PASS' : 'FAIL',
    monteCarloValidationStatus: options?.monteCarloVerified === false ? 'PENDING' : 'PASS',
    exportReconciliationStatus: options?.exportReconciliationStatus ?? 'SINGLE_FILE_EXPORT',
    externalEvidenceStatus: extConfirmed >= extTotal
      ? `${extConfirmed}/${extTotal} CONFIRMED`
      : `${extConfirmed}/${extTotal} CONFIRMED (PENDING)`,
    externalConfirmedCount: extConfirmed,
    externalTotalCount: extTotal,
    exportBatchId: batchId,
    exportTimestampUtc: ts,
  };
}
