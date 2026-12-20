import { UserProfile, InvestmentPots, YearProjection } from '../types';
import { getProtectedCashBufferForAge } from './projectionEngine';
import { getPensionAccessAge, getPartnerPensionAccessAge, getLsaLimit, getPartnerLsaLimit, calculateUKTax } from './ukTaxEngine';
import { getEffectiveRetirementAge } from './dateAgeUtils';
import { ISA_ANNUAL_LIMIT } from '../config/ukTaxRates';

export type AuditStatus = 'PASS' | 'WARN' | 'FAIL';

export interface PlanAuditAssertion {
  id: string;
  check: string;
  status: AuditStatus;
  detail: string;
}

export interface PartialYearTransitionSummary {
  isMidYearDate: boolean;
  retirementDateStr: string;
  transitionYear: number;
  workingMonthsInYear: number;
  retiredMonthsInYear: number;
  omittedNetSalaryEst: number;
  omittedPensionContribEst: number;
  fullYearSpendingCharged: number;
  conservativeBufferTotal: number;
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
  // Conservative wealth headroom: omitted net take-home pay (covers working-month living costs + surplus) + omitted workplace/employer pension contributions
  const conservativeBufferTotal = omittedNetSalaryEst + omittedPensionContribEst;

  return {
    isMidYearDate: true,
    retirementDateStr: profile.targetRetirementDate.slice(0, 10),
    transitionYear: yr,
    workingMonthsInYear: workingMonths,
    retiredMonthsInYear: 12 - workingMonths,
    omittedNetSalaryEst,
    omittedPensionContribEst,
    fullYearSpendingCharged,
    conservativeBufferTotal,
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
    const sum = (r.pensionPot || 0) + (r.isaPot || 0) + (r.cashGiaPot || 0) + (r.premiumBondsPot || 0) + (r.giltLadderPot || 0);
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
      const cashSav = r.cashSavingsPot ?? 0;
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
      ? `Cash Savings >= CPI-indexed floor in all ${checkedYrs}/${checkedYrs} yrs (min headroom +£${Math.round(Math.max(0, minCashSavSurplus)).toLocaleString()}).`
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

  // 3. Individual £20k Annual ISA Allowance Compliance
  const isaUsage = new Map<string, number>();
  const addIsa = (ty: string, owner: string, amt: number) => {
    if (amt <= 0) return;
    const k = `${ty} (${owner})`;
    isaUsage.set(k, (isaUsage.get(k) || 0) + amt);
  };
  const baseYr = new Date().getFullYear();
  for (const c of (profile.oneOffContributions || []).filter((x) => x.enabled !== false)) {
    if (!['stocks_and_shares_isa', 'cash_isa', 'lisa'].includes(c.targetPot)) continue;
    const owner = c.owner === 'partner' ? 'Partner' : 'Primary';
    if (c.frequency === 'regular_monthly') {
      const oCur = c.owner === 'partner' ? partnerCurrentAge : currentAge;
      const oRet = getEffectiveRetirementAge(profile, c.owner === 'partner');
      const sAge = c.startAge ?? oCur;
      const eAge = Math.min(c.endAge ?? (oRet - 1), oRet - 1);
      for (let a = sAge; a <= eAge; a++) {
        const y = baseYr + Math.max(0, a - oCur);
        addIsa(`${y}/${String(y + 1).slice(-2)}`, owner, (c.grossAmount || 0) * 12);
      }
    } else if (c.date && /^\d{4}-\d{2}-\d{2}/.test(c.date)) {
      const [y, m, d] = c.date.slice(0, 10).split('-').map(Number);
      const tyStart = (m < 4 || (m === 4 && d < 6)) ? y - 1 : y;
      addIsa(`${tyStart}/${String(tyStart + 1).slice(-2)}`, owner, c.grossAmount || 0);
    }
  }
  for (const t of (profile.potTransfers || []).filter((x) => x.enabled !== false)) {
    if (!['stocks_and_shares_isa', 'cash_isa', 'lisa'].includes(t.destinationPot)) continue;
    if (['stocks_and_shares_isa', 'cash_isa', 'lisa'].includes(t.sourcePot)) continue;
    if (t.transferDate && /^\d{4}-\d{2}-\d{2}/.test(t.transferDate)) {
      const [y, m, d] = t.transferDate.slice(0, 10).split('-').map(Number);
      const tyStart = (m < 4 || (m === 4 && d < 6)) ? y - 1 : y;
      const owner = (t.destinationOwner || t.owner) === 'partner' ? 'Partner' : 'Primary';
      addIsa(`${tyStart}/${String(tyStart + 1).slice(-2)}`, owner, t.amount || 0);
    }
  }
  for (const tr of (profile.crystallisationTranches || []).filter((x) => x.enabled !== false)) {
    const r = rows.find((p) => p.age === tr.age);
    const actPcls = Math.round((r?.primaryCrystallisedThisYear ?? 0) * ((tr.pclsPercent ?? 25) / 100));
    if (actPcls <= 0) continue;
    const y = baseYr + Math.max(0, tr.age - currentAge);
    const ty = `${y}/${String(y + 1).slice(-2)}`;
    let rem = actPcls;
    for (const s of tr.splits || []) {
      const amt = Math.min(rem, s.mode === 'percentage' ? Math.round((s.value / 100) * actPcls) : s.value);
      rem -= amt;
      if (amt <= 0) continue;
      if (s.pot === 'stocks_and_shares_isa' || s.pot === 'cash_isa') addIsa(ty, 'Primary', amt);
      if (s.pot === 'partner_stocks_and_shares_isa' || s.pot === 'partner_cash_isa') addIsa(ty, 'Partner', amt);
    }
  }
  let maxIsaUsed = 0;
  let breachIsaKey = '';
  for (const [k, v] of isaUsage.entries()) {
    if (v > maxIsaUsed) maxIsaUsed = v;
    if (v > ISA_ANNUAL_LIMIT + 1 && !breachIsaKey) breachIsaKey = `${k}: £${Math.round(v).toLocaleString()}`;
  }
  assertions.push({
    id: 'A3',
    check: 'Individual £20,000 ISA Allowance Caps',
    status: breachIsaKey ? 'FAIL' : 'PASS',
    detail: breachIsaKey
      ? `Allowance exceeded in ${breachIsaKey} (limit £${ISA_ANNUAL_LIMIT.toLocaleString()}).`
      : `0 individual breaches across all tax years (peak single-person subscription £${Math.round(maxIsaUsed).toLocaleString()}).`,
  });

  // 4. Individual LSA Cap & Uncrystallised Funding Check
  const priLsaCap = getLsaLimit(profile);
  const partLsaCap = getPartnerLsaLimit(profile);
  const minPriLsaRem = rows.reduce((m, r) => Math.min(m, r.primaryLsaRemaining ?? priLsaCap), priLsaCap);
  const minPartLsaRem = profile.isCouplePlanning
    ? rows.reduce((m, r) => Math.min(m, r.partnerLsaRemaining ?? partLsaCap), partLsaCap)
    : partLsaCap;
  const minUncryst = rows.reduce((m, r) => Math.min(m, r.primaryUncrystallisedPot ?? 0, r.partnerUncrystallisedPot ?? 0), 0);
  const lsaOk = minPriLsaRem >= -1 && minPartLsaRem >= -1 && minUncryst >= -1;
  assertions.push({
    id: 'A4',
    check: 'HMRC Individual LSA & Crystallisation Cap',
    status: lsaOk ? 'PASS' : 'FAIL',
    detail: lsaOk
      ? `All tranches bounded by uncrystallised pot & LSA (Primary rem £${Math.round(Math.max(0, minPriLsaRem)).toLocaleString()}).`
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

  // 8. Mid-Year Retirement Transition Check (if dated)
  const partial = computePartialYearTransitionSummary(profile, pots, rows);
  if (partial) {
    assertions.push({
      id: 'A8',
      check: 'Mid-Year Retirement Timing Convention',
      status: 'PASS',
      detail: `Retiring ${partial.retirementDateStr} modelled conservatively as full-year ${partial.transitionYear} decumulation (~£${partial.conservativeBufferTotal.toLocaleString()} omitted pre-retirement pay/pension buffer).`,
    });
  }

  return assertions;
}
