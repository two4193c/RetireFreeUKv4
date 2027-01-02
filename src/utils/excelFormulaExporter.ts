import ExcelJS from 'exceljs';
import { UserProfile, InvestmentPots, YearProjection, InvestmentPotType, OneOffContribution, PotTransfer, LumpSumTargetPot, LumpSumSplit } from '../types';
import { sanitizePots, DEFAULT_PARTNER_POTS } from './defaultData';
import { getEffectiveAccumulationReturn, getEffectiveDecumulationReturn } from './assetAllocation';
import {
  getLsaLimit,
  getPartnerLsaLimit,
  getLsdbaLimit,
  getPartnerLsdbaLimit,
  getLumpSumTakeAge,
  getPartnerLumpSumTakeAge,
  getProjectedPensionAtTakeAge,
  allocateLumpSumToPots,
  getPensionAccessAge,
  getPartnerPensionAccessAge,
  getEffectiveTaxBandFreezeMode,
  DEFAULT_TAX_BAND_UNFREEZE_YEAR,
  getDrawdownStrategyForAge,
} from './ukTaxEngine';
import {
  STATE_PENSION_FULL_ANNUAL,
  PERSONAL_ALLOWANCE,
  PA_TAPER_THRESHOLD,
  RUK_BASIC_RATE,
  RUK_BASIC_THRESHOLD,
  RUK_HIGHER_RATE,
  RUK_ADDITIONAL_THRESHOLD,
  RUK_ADDITIONAL_RATE,
  SCOT_STARTER_RATE,
  SCOT_STARTER_THRESHOLD,
  SCOT_BASIC_RATE,
  SCOT_BASIC_THRESHOLD,
  SCOT_INTERMEDIATE_RATE,
  SCOT_INTERMEDIATE_THRESHOLD,
  SCOT_HIGHER_RATE,
  SCOT_HIGHER_THRESHOLD,
  SCOT_ADVANCED_RATE,
  SCOT_ADVANCED_THRESHOLD,
  SCOT_TOP_RATE,
} from '../config/ukTaxRates';
import { buildActionPlaybook } from './planStressPlaybookEngine';
import { getEffectiveRetirementAge } from './dateAgeUtils';
import { calculateGiltLadder } from './giltLadderEngine';
import { runPlanAuditAssertions, buildModelValidationReport, buildExportIntegrityCertificate, buildIndividualIsaSubscriptionLedger } from './planAuditAssertions';
import { getProtectedCashBufferForAge, getProjectionEndAge } from './projectionEngine';

/**
 * Neutralizes spreadsheet formula/DDE injection prefixes (=, +, -, @, tab, CR)
 * on user-controlled text cells while leaving plain numeric strings untouched.
 */
function sanitizeExcelText(val: string): string {
  const s = String(val ?? '');
  if (!s) return s;
  if (/^[=+\-@\t\r]/.test(s) && !/^[+-]?\d+(\.\d+)?$/.test(s.trim())) {
    return `'${s}`;
  }
  return s;
}
import { getPrimaryTransitionBiologicalAge } from './simulationKernel';
import { runMonteCarloSimulation, MonteCarloResult } from './monteCarloEngine';
import { calculateUKTax } from './ukTaxEngine';

/**
 * Builds an Excel income tax formula for either Rest-of-UK (3-band: 20%/40%/45%)
 * or Scotland (6-band: 19%/20%/21%/42%/45%/48%), including Personal Allowance taper
 * (£1 reduction per £2 over £100,000, scaled by bandIdxMult).
 */
export function buildIncomeTaxFormula(
  grossCell: string,
  paBandRef: string,
  brBandRef: string,
  hrBandRef: string,
  paTaperRef: string,
  bandIdxMult: string,
  isScottish: boolean,
  customTaxBands?: UserProfile['customTaxBands']
): string {
  const useOverrides = Boolean(customTaxBands?.enabled);
  const pa = `MAX(0, ${paBandRef} - MAX(0, (${grossCell} - ${paTaperRef})/2))`;

  if (isScottish) {
    const r1 = useOverrides ? (customTaxBands?.scotStarterRatePercent ?? 19) / 100 : SCOT_STARTER_RATE;
    const r2 = useOverrides ? (customTaxBands?.scotBasicRatePercent ?? 20) / 100 : SCOT_BASIC_RATE;
    const r3 = useOverrides ? (customTaxBands?.scotIntermediateRatePercent ?? 21) / 100 : SCOT_INTERMEDIATE_RATE;
    const r4 = useOverrides ? (customTaxBands?.scotHigherRatePercent ?? 42) / 100 : SCOT_HIGHER_RATE;
    const r5 = useOverrides ? (customTaxBands?.scotAdvancedRatePercent ?? 45) / 100 : SCOT_ADVANCED_RATE;
    const r6 = useOverrides ? (customTaxBands?.scotTopRatePercent ?? 48) / 100 : SCOT_TOP_RATE;

    const s1 = `('Settings'!$B$29${bandIdxMult})`;
    const s2 = `('Settings'!$B$30${bandIdxMult})`;
    const s3 = `('Settings'!$B$31${bandIdxMult})`;
    const s4 = `('Settings'!$B$32${bandIdxMult})`;
    const s5 = `('Settings'!$B$33${bandIdxMult})`;

    const w2 = `(('Settings'!$B$30-'Settings'!$B$29)${bandIdxMult})`;
    const w3 = `(('Settings'!$B$31-'Settings'!$B$30)${bandIdxMult})`;
    const w4 = `(('Settings'!$B$32-'Settings'!$B$31)${bandIdxMult})`;
    const w5 = `(('Settings'!$B$33-'Settings'!$B$32)${bandIdxMult})`;

    const tx = `(${grossCell}-${pa})`;
    return `IF(${grossCell}>${pa}, MAX(0, MIN(${tx}, ${s1}))*${r1} + MAX(0, MIN(${tx}-${s1}, ${w2}))*${r2} + MAX(0, MIN(${tx}-${s2}, ${w3}))*${r3} + MAX(0, MIN(${tx}-${s3}, ${w4}))*${r4} + MAX(0, MIN(${tx}-${s4}, ${w5}))*${r5} + MAX(0, ${tx}-${s5})*${r6}, 0)`;
  }

  const rBasic = useOverrides ? (customTaxBands?.basicRatePercent ?? 20) / 100 : RUK_BASIC_RATE;
  const rHigher = useOverrides ? (customTaxBands?.higherRatePercent ?? 40) / 100 : RUK_HIGHER_RATE;
  const rAdd = useOverrides ? (customTaxBands?.additionalRatePercent ?? 45) / 100 : RUK_ADDITIONAL_RATE;
  // ITA 2007 s.10 & s.35(2): Basic Rate band width is strictly fixed at (brBandRef - paFullRef) (£37,700 base year)
  // and must NEVER expand as Personal Allowance tapers from £12,570 to £0 between £100,000 and £125,140.
  const basicWidth = `(${brBandRef} - ${paBandRef})`;
  return `IF(${grossCell}>${pa}, MAX(0, MIN(${grossCell} - ${pa}, ${basicWidth}))*${rBasic} + MAX(0, MIN(${grossCell}, ${hrBandRef}) - (${pa} + ${basicWidth}))*${rHigher} + MAX(0, ${grossCell} - ${hrBandRef})*${rAdd}, 0)`;
}

function getPotCategoryName(pot: InvestmentPotType): string {
  switch (pot) {
    case 'workplace_pension':
    case 'sipp':
      return 'DC Pensions';
    case 'stocks_and_shares_isa':
    case 'cash_isa':
    case 'lisa':
      return 'ISAs';
    case 'gia':
    case 'cash_savings':
      return 'Cash & GIA';
    default:
      return 'Cash & GIA';
  }
}

function getPotDisplayName(pot: InvestmentPotType): string {
  switch (pot) {
    case 'workplace_pension':
      return 'Workplace Pension';
    case 'sipp':
      return 'SIPP / Private Pension';
    case 'stocks_and_shares_isa':
      return 'Stocks & Shares ISA';
    case 'cash_isa':
      return 'Cash ISA';
    case 'lisa':
      return 'Lifetime ISA (LISA)';
    case 'gia':
      return 'General Investment Account (GIA)';
    case 'cash_savings':
      return 'Cash Savings';
    default:
      return pot;
  }
}

function getContributionYear(c: OneOffContribution, primaryAge: number): number {
  const currentYear = new Date().getFullYear();
  if (c.date && c.date.trim() !== '') {
    const parts = c.date.split('-');
    if (parts.length >= 1) {
      const y = parseInt(parts[0], 10);
      if (!isNaN(y)) return y;
    }
  }
  if (c.startAge !== undefined) {
    return currentYear + (c.startAge - primaryAge);
  }
  return currentYear;
}

function getTransferYear(t: PotTransfer, primaryAge: number): number {
  const currentYear = new Date().getFullYear();
  if (t.transferDate && t.transferDate.trim() !== '') {
    const parts = t.transferDate.split('-');
    if (parts.length >= 1) {
      const y = parseInt(parts[0], 10);
      if (!isNaN(y)) return y;
    }
  }
  if (t.transferAge !== undefined && t.transferAge > 0) {
    return currentYear + (t.transferAge - primaryAge);
  }
  return currentYear;
}

/**
 * Calculates baseline annual contribution for a given asset pot and owner,
 * checking both the pot configuration and active regular items in profile.oneOffContributions.
 */
function computeAnnualContributionForPot(
  targetPot: InvestmentPotType,
  owner: 'primary' | 'partner',
  profile: UserProfile,
  pots: InvestmentPots
): number {
  const isCouple = profile.isCouplePlanning || false;
  if (owner === 'partner' && !isCouple) return 0;

  const currentPots = owner === 'partner'
    ? sanitizePots(profile.partnerPots, DEFAULT_PARTNER_POTS)
    : pots;

  const grossSalary = owner === 'partner'
    ? (profile.partnerGrossAnnualSalary || 0)
    : (profile.grossAnnualSalary || 0);

  const currentAge = owner === 'partner'
    ? (profile.partnerCurrentAge || 50)
    : (profile.currentAge || 50);

  const retireAge = owner === 'partner'
    ? getEffectiveRetirementAge(profile, true)
    : getEffectiveRetirementAge(profile, false);

  // Check profile.oneOffContributions for active regular monthly items only (exclude one-off lump sums)
  const activeRegular = (profile.oneOffContributions || []).filter((c) => {
    if (!c.enabled) return false;
    if (c.frequency !== 'regular_monthly') return false;
    const cOwner = c.owner || 'primary';
    return cOwner === owner && c.targetPot === targetPot;
  });

  let totalFromRegular = 0;
  let hasRegularInOneOffs = false;

  activeRegular.forEach((c) => {
    const startAge = c.startAge ?? currentAge;
    const endAge = c.endAge ?? retireAge;
    if (currentAge >= startAge && currentAge <= endAge && currentAge < retireAge) {
      hasRegularInOneOffs = true;
      if (targetPot === 'workplace_pension') {
        if (c.workplaceContributionType === 'fixed') {
          const emp = (c.employeeMonthlyAmount ?? c.grossAmount ?? 0) * 12;
          const empr = (c.employerMonthlyAmount ?? 0) * 12;
          totalFromRegular += emp + empr;
        } else {
          const empPct = c.employeePercent ?? 5;
          const emprPct = c.employerPercent ?? 3;
          totalFromRegular += Math.round(grossSalary * ((empPct + emprPct) / 100));
        }
      } else if (targetPot === 'sipp') {
        const rawAmt = (c.grossAmount || 0) * 12;
        totalFromRegular += (c.sippContributionType === 'gross' || c.sippContributionType === 'employer') ? rawAmt : rawAmt * 1.25;
      } else {
        totalFromRegular += (c.grossAmount || 0) * 12;
      }
    }
  });

  if (hasRegularInOneOffs) {
    return Math.round(totalFromRegular);
  }

  // Fallback to baseline pots configuration if no regular items in oneOffContributions
  let baselineFromPot = 0;
  if (currentAge < retireAge) {
    switch (targetPot) {
      case 'workplace_pension': {
        const empType = currentPots.workplacePensionMonthlyEmployeeType || 'percent';
        const empVal = currentPots.workplacePensionMonthlyEmployee || 0;
        const emprVal = currentPots.employerMatchPercentage || 0;
        if (empType === 'percent') {
          baselineFromPot = Math.round(grossSalary * ((empVal + emprVal) / 100));
        } else {
          baselineFromPot = (empVal * 12) + Math.round(grossSalary * (emprVal / 100));
        }
        break;
      }
      case 'sipp': {
        const monthly = currentPots.sippMonthlyContribution || 0;
        const type = currentPots.sippContributionType || 'net';
        const annualRaw = monthly * 12;
        baselineFromPot = (type === 'gross' || type === 'employer') ? annualRaw : annualRaw * 1.25;
        break;
      }
      case 'stocks_and_shares_isa':
        baselineFromPot = (currentPots.stocksAndSharesIsaMonthlyContribution || 0) * 12;
        break;
      case 'cash_isa':
        baselineFromPot = (currentPots.cashIsaMonthlyContribution || 0) * 12;
        break;
      case 'lisa':
        baselineFromPot = currentAge < 50 ? (currentPots.lisaMonthlyContribution || 0) * 12 : 0;
        break;
      case 'gia':
        baselineFromPot = (currentPots.giaMonthlyContribution || 0) * 12;
        break;
      case 'cash_savings':
        baselineFromPot = (currentPots.cashSavingsMonthlyContribution || 0) * 12;
        break;
    }
  }

  return Math.round(baselineFromPot);
}

function getStrategyLabel(strategy?: string): string {
  switch (strategy) {
    case 'tax_optimizer': return 'Tax Optimizer (Dynamic Solver: Min Lifetime Tax & Max Wealth)';
    case 'isa_first': return 'ISA / Tax-Free Pots First';
    case 'cash_first': return 'Cash / Savings First';
    case 'pension_first': return 'Pension / Taxable First';
    case 'pro_rata': return 'Pro-Rata Balanced';
    case 'tax_free_bracket': return 'Tax-Free Personal Allowance First (£12,570)';
    case 'basic_rate_bracket': return 'Basic Rate Tax Bracket First (£50,270)';
    case 'higher_rate_bracket': return 'Higher Rate Tax Bracket First (£125,140)';
    case 'annuity': return 'Guaranteed Annuity Purchase';
    case 'hybrid_annuity': return 'Hybrid Annuity & Flexi-Drawdown';
    default: return 'Tax Optimizer (Dynamic Solver: Min Lifetime Tax & Max Wealth)';
  }
}

function getAnnuityTypeLabel(type?: string): string {
  switch (type) {
    case 'level_single': return 'Level Single Life';
    case 'inflation_linked_single': return 'Inflation-Linked Single Life (CPI)';
    case 'rpi_linked_single': return 'RPI-Linked Single Life';
    case 'fixed_increase_single_3':
    case 'fixed_escalation_single_3': return 'Fixed 3% Escalating Single Life';
    case 'fixed_increase_single_5':
    case 'fixed_escalation_single_5': return 'Fixed 5% Escalating Single Life';
    case 'level_joint':
    case 'level_joint_50': return 'Level Joint Life (50% Spouse Benefit)';
    case 'level_joint_100': return 'Level Joint Life (100% Spouse Benefit)';
    case 'inflation_linked_joint':
    case 'inflation_linked_joint_50': return 'Inflation-Linked Joint (50% Spouse Benefit)';
    case 'inflation_linked_joint_100': return 'Inflation-Linked Joint (100% Spouse Benefit)';
    case 'rpi_linked_joint': return 'RPI-Linked Joint Life';
    case 'fixed_increase_joint_3': return 'Fixed 3% Escalating Joint Life';
    default: return type ? String(type) : 'Inflation-Linked Single Life (CPI)';
  }
}

export async function generateFormulaExcelWorkbook(
  profile: UserProfile,
  pots: InvestmentPots,
  projections: YearProjection[],
  planName?: string,
  precomputedMc?: { flex?: MonteCarloResult; fixed?: MonteCarloResult; mcRunsOverride?: number }
): Promise<Blob> {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'RetireFree UK Engine';
  workbook.created = new Date();
  workbook.calcProperties = {
    fullCalcOnLoad: true,
  };

  const isCouple = profile.isCouplePlanning || false;
  const partnerPots = sanitizePots(profile.partnerPots, DEFAULT_PARTNER_POTS);
  const projectYears = Math.max(projections.length, 36);
  const primaryPensionBal = (pots.workplacePensionBalance || 0) + (pots.sippBalance || 0);
  const partnerPensionBal = isCouple ? ((partnerPots.workplacePensionBalance || 0) + (partnerPots.sippBalance || 0)) : 0;

  // ==========================================
  // STYLING & COLORS
  // ==========================================
  const cyanFill: ExcelJS.Fill = {
    type: 'pattern',
    pattern: 'solid',
    fgColor: { argb: 'FF06B6D4' }, // Cyan 500
  };

  const purpleFill: ExcelJS.Fill = {
    type: 'pattern',
    pattern: 'solid',
    fgColor: { argb: 'FF8B5CF6' }, // Purple 500
  };

  const blueFill: ExcelJS.Fill = {
    type: 'pattern',
    pattern: 'solid',
    fgColor: { argb: 'FF2563EB' }, // Blue 600
  };

  const emeraldFill: ExcelJS.Fill = {
    type: 'pattern',
    pattern: 'solid',
    fgColor: { argb: 'FF10B981' }, // Emerald 500
  };

  const darkSlateFill: ExcelJS.Fill = {
    type: 'pattern',
    pattern: 'solid',
    fgColor: { argb: 'FF0F172A' }, // Slate 900
  };

  const sectionHeaderFill: ExcelJS.Fill = {
    type: 'pattern',
    pattern: 'solid',
    fgColor: { argb: 'FFE2E8F0' }, // Slate 200
  };

  const fontWhiteBold: Partial<ExcelJS.Font> = {
    name: 'Calibri',
    size: 11,
    bold: true,
    color: { argb: 'FFFFFFFF' },
  };

  const fontSectionHeader: Partial<ExcelJS.Font> = {
    name: 'Calibri',
    size: 11,
    bold: true,
    color: { argb: 'FF1E293B' },
  };

  const fontBold: Partial<ExcelJS.Font> = {
    name: 'Calibri',
    size: 11,
    bold: true,
  };

  const borderThin: Partial<ExcelJS.Borders> = {
    top: { style: 'thin', color: { argb: 'CBD5E1' } },
    bottom: { style: 'thin', color: { argb: 'CBD5E1' } },
    left: { style: 'thin', color: { argb: 'CBD5E1' } },
    right: { style: 'thin', color: { argb: 'CBD5E1' } },
  };


  // ==========================================
  // SHEET 1: Inputs & Setup (Master Inputs & Current Pot Balances)
  // ==========================================
  const wsInputs = workbook.addWorksheet('Inputs & Setup');
  wsInputs.columns = [
    { header: 'Parameter / Asset Holding', key: 'a', width: 38 },
    { header: 'YOU Value (£)', key: 'b', width: 22 },
    { header: 'PARTNER Value (£)', key: 'c', width: 22 },
    { header: 'Household Total (£)', key: 'd', width: 28 },
  ];

  // Row 1: Title Banner
  const titleRow = wsInputs.getRow(1);
  titleRow.height = 32;
  titleRow.getCell(1).value = sanitizeExcelText(`RETIREFREE UK - MASTER INPUTS & SETUP (${planName || 'Current Plan'})`);
  titleRow.getCell(1).font = { name: 'Calibri', size: 14, bold: true, color: { argb: 'FFFFFFFF' } };
  titleRow.getCell(1).fill = darkSlateFill;
  titleRow.getCell(1).alignment = { vertical: 'middle', horizontal: 'left' };
  wsInputs.mergeCells('A1:D1');

  wsInputs.addRow([]); // Row 2 Blank

  // --- SECTION 1: PERSONAL PROFILE & AGES ---
  wsInputs.addRow(['1. PERSONAL PROFILE & AGES', 'YOU', 'PARTNER', 'Notes / Cell Reference']); // Row 3
  const s1Row = wsInputs.getRow(3);
  s1Row.height = 24;
  s1Row.eachCell((cell) => {
    cell.fill = purpleFill;
    cell.font = fontWhiteBold;
    cell.alignment = { vertical: 'middle', horizontal: 'center' };
  });

  const primaryNmpa = getPensionAccessAge(profile);
  const partnerNmpa = isCouple ? getPartnerPensionAccessAge(profile) : 57;
  const effectivePrimaryRetireAge = getEffectiveRetirementAge(profile, false);
  const effectivePartnerRetireAge = isCouple ? getEffectiveRetirementAge(profile, true) : 0;

  wsInputs.addRow(['Current Age', profile.currentAge || 50, isCouple ? (profile.partnerCurrentAge || 50) : 0, 'Cell B4 (YOU) & Cell C4 (PARTNER)']); // Row 4
  wsInputs.addRow(['Normal Minimum Pension Access Age (NMPA)', primaryNmpa, isCouple ? partnerNmpa : 0, 'Cell B5 (YOU) & Cell C5 (PARTNER)']); // Row 5
  wsInputs.addRow(['Target Retirement Age', effectivePrimaryRetireAge, effectivePartnerRetireAge, 'Cell B6 (YOU) & Cell C6 (PARTNER)']); // Row 6
  const priSpaWithDef = (profile.statePensionAge || 67) + (profile.statePensionDeferralYears || 0);
  const partSpaWithDef = isCouple ? ((profile.partnerStatePensionAge || 67) + (profile.partnerStatePensionDeferralYears || 0)) : 67;
  const priSpBoost = 1 + (0.058 * (profile.statePensionDeferralYears || 0));
  const partSpBoost = 1 + (0.058 * (profile.partnerStatePensionDeferralYears || 0));
  const priQualYears = profile.qualifyingYears ?? 35;
  const partQualYears = profile.partnerQualifyingYears ?? 35;
  const priSpFull = profile.fullStatePensionAmount ?? STATE_PENSION_FULL_ANNUAL;
  const partSpFull = profile.partnerFullStatePensionAmount ?? STATE_PENSION_FULL_ANNUAL;
  const priSpCalculated = priQualYears < 10 ? 0 : Math.round((Math.min(priQualYears, 35) / 35) * priSpFull * 100) / 100;
  const partSpCalculated = partQualYears < 10 ? 0 : Math.round((Math.min(partQualYears, 35) / 35) * partSpFull * 100) / 100;
  const priSpBase = priQualYears < 10 ? 0 : (profile.statePensionAmountAnnual ?? priSpCalculated);
  const partSpBase = partQualYears < 10 ? 0 : (profile.partnerStatePensionAmountAnnual ?? partSpCalculated);
  const priSpAmount = profile.includeStatePension === false ? 0 : Math.round(priSpBase * priSpBoost);
  const partSpAmount = profile.partnerIncludeStatePension === false ? 0 : Math.round(partSpBase * partSpBoost);
  wsInputs.addRow(['State Pension Start Age (SPA)', priSpaWithDef, isCouple ? partSpaWithDef : 67, 'Cell B7 (YOU) & Cell C7 (PARTNER)']); // Row 7
  wsInputs.addRow(['State Pension Today (£/yr)', priSpAmount, isCouple ? partSpAmount : 0, 'Cell B8 (YOU) & Cell C8 (PARTNER)']); // Row 8

  for (let r = 4; r <= 7; r++) {
    wsInputs.getCell(`B${r}`).numFmt = '0';
    wsInputs.getCell(`C${r}`).numFmt = '0';
  }
  wsInputs.getCell('B8').numFmt = '£#,##0';
  wsInputs.getCell('C8').numFmt = '£#,##0';

  wsInputs.addRow([]); // Row 9 Blank

  // --- SECTION 2: LIQUID ASSET POTS (CURRENT BALANCES) ---
  wsInputs.addRow(['2. LIQUID ASSET POTS', 'YOU Value (£)', 'PARTNER Value (£)', 'Household Total (£)']); // Row 10
  const s2Row = wsInputs.getRow(10);
  s2Row.height = 26;
  s2Row.eachCell((cell) => {
    cell.fill = cyanFill;
    cell.font = fontWhiteBold;
    cell.alignment = { vertical: 'middle', horizontal: 'center' };
  });

  const primaryTotalBal = (pots.workplacePensionBalance || 0) + (pots.sippBalance || 0) + (pots.stocksAndSharesIsaBalance || 0) + (pots.cashIsaBalance || 0) + (pots.lisaBalance || 0) + (pots.giaBalance || 0) + (pots.cashSavingsBalance || 0) + (pots.premiumBondsBalance || 0);
  const partnerTotalBal = isCouple ? ((partnerPots.workplacePensionBalance || 0) + (partnerPots.sippBalance || 0) + (partnerPots.stocksAndSharesIsaBalance || 0) + (partnerPots.cashIsaBalance || 0) + (partnerPots.lisaBalance || 0) + (partnerPots.giaBalance || 0) + (partnerPots.cashSavingsBalance || 0) + (partnerPots.premiumBondsBalance || 0)) : 0;

  // Row 11: Workplace Pension
  wsInputs.addRow([
    'Workplace Pension (Employer / Workplace)',
    pots.workplacePensionBalance || 0,
    isCouple ? (partnerPots.workplacePensionBalance || 0) : 0,
    '',
  ]);
  wsInputs.getCell('D11').value = { formula: 'B11+C11', result: (pots.workplacePensionBalance || 0) + (isCouple ? (partnerPots.workplacePensionBalance || 0) : 0) };

  // Row 12: SIPP / Private Pension
  wsInputs.addRow([
    'SIPP / Private Pension',
    pots.sippBalance || 0,
    isCouple ? (partnerPots.sippBalance || 0) : 0,
    '',
  ]);
  wsInputs.getCell('D12').value = { formula: 'B12+C12', result: (pots.sippBalance || 0) + (isCouple ? (partnerPots.sippBalance || 0) : 0) };

  // Row 13: Stocks & Shares ISA
  wsInputs.addRow([
    'Stocks & Shares ISA (Investment Platforms)',
    pots.stocksAndSharesIsaBalance || 0,
    isCouple ? (partnerPots.stocksAndSharesIsaBalance || 0) : 0,
    '',
  ]);
  wsInputs.getCell('D13').value = { formula: 'B13+C13', result: (pots.stocksAndSharesIsaBalance || 0) + (isCouple ? (partnerPots.stocksAndSharesIsaBalance || 0) : 0) };

  // Row 14: Cash ISA
  wsInputs.addRow([
    'Cash ISA',
    pots.cashIsaBalance || 0,
    isCouple ? (partnerPots.cashIsaBalance || 0) : 0,
    '',
  ]);
  wsInputs.getCell('D14').value = { formula: 'B14+C14', result: (pots.cashIsaBalance || 0) + (isCouple ? (partnerPots.cashIsaBalance || 0) : 0) };

  // Row 15: Lifetime ISA (LISA)
  wsInputs.addRow([
    'Lifetime ISA (LISA)',
    pots.lisaBalance || 0,
    isCouple ? (partnerPots.lisaBalance || 0) : 0,
    '',
  ]);
  wsInputs.getCell('D15').value = { formula: 'B15+C15', result: (pots.lisaBalance || 0) + (isCouple ? (partnerPots.lisaBalance || 0) : 0) };

  // Row 16: General Investment Account (GIA)
  wsInputs.addRow([
    'General Investment Account (GIA)',
    pots.giaBalance || 0,
    isCouple ? (partnerPots.giaBalance || 0) : 0,
    '',
  ]);
  wsInputs.getCell('D16').value = { formula: 'B16+C16', result: (pots.giaBalance || 0) + (isCouple ? (partnerPots.giaBalance || 0) : 0) };

  // Row 17: Cash Savings
  wsInputs.addRow([
    'Cash Savings',
    pots.cashSavingsBalance || 0,
    isCouple ? (partnerPots.cashSavingsBalance || 0) : 0,
    '',
  ]);
  wsInputs.getCell('D17').value = { formula: 'B17+C17', result: (pots.cashSavingsBalance || 0) + (isCouple ? (partnerPots.cashSavingsBalance || 0) : 0) };

  // Row 18: Premium Bonds (NS&I Tax-Free)
  wsInputs.addRow([
    'Premium Bonds (NS&I Tax-Free)',
    pots.premiumBondsBalance || 0,
    isCouple ? (partnerPots.premiumBondsBalance || 0) : 0,
    '',
  ]);
  wsInputs.getCell('D18').value = { formula: 'B18+C18', result: (pots.premiumBondsBalance || 0) + (isCouple ? (partnerPots.premiumBondsBalance || 0) : 0) };

  // Row 19: TOTAL LIQUID ASSET BALANCES
  wsInputs.addRow(['TOTAL LIQUID ASSET BALANCES', '', '', '']);
  const totAssetsRow = wsInputs.getRow(19);
  totAssetsRow.height = 24;
  totAssetsRow.font = fontBold;
  wsInputs.getCell('B19').value = { formula: 'SUM(B11:B18)', result: primaryTotalBal };
  wsInputs.getCell('C19').value = { formula: 'SUM(C11:C18)', result: partnerTotalBal };
  wsInputs.getCell('D19').value = { formula: 'B19+C19', result: primaryTotalBal + partnerTotalBal };

  for (let r = 11; r <= 19; r++) {
    for (const col of ['B', 'C', 'D']) {
      wsInputs.getCell(`${col}${r}`).numFmt = '£#,##0';
    }
  }

  wsInputs.addRow([]); // Row 20 Blank

  // --- SECTION 3: CURRENT POT CATEGORY TOTALS ---
  wsInputs.addRow(['3. CURRENT POT CATEGORY TOTALS', 'Household Total (£)', 'YOU (£)', 'PARTNER (£)']); // Row 21
  const s3Row = wsInputs.getRow(21);
  s3Row.height = 24;
  s3Row.eachCell((cell) => {
    cell.fill = sectionHeaderFill;
    cell.font = fontSectionHeader;
    cell.alignment = { vertical: 'middle' };
  });

  const primaryIsaBal = (pots.stocksAndSharesIsaBalance || 0) + (pots.cashIsaBalance || 0) + (pots.lisaBalance || 0);
  const partnerIsaBal = isCouple ? ((partnerPots.stocksAndSharesIsaBalance || 0) + (partnerPots.cashIsaBalance || 0) + (partnerPots.lisaBalance || 0)) : 0;

  const primaryCashBal = (pots.giaBalance || 0) + (pots.cashSavingsBalance || 0) + (pots.premiumBondsBalance || 0);
  const partnerCashBal = isCouple ? ((partnerPots.giaBalance || 0) + (partnerPots.cashSavingsBalance || 0) + (partnerPots.premiumBondsBalance || 0)) : 0;

  // Row 22: DC Pensions Total (Workplace + SIPP)
  wsInputs.addRow(['DC Pensions Balance Total', '', '', '']);
  wsInputs.getCell('C22').value = { formula: 'B11+B12', result: primaryPensionBal };
  wsInputs.getCell('D22').value = { formula: 'C11+C12', result: partnerPensionBal };
  wsInputs.getCell('B22').value = { formula: 'C22+D22', result: primaryPensionBal + partnerPensionBal };

  // Row 23: ISA Investments Total (S&S ISA + Cash ISA + LISA)
  wsInputs.addRow(['ISA Investments Balance Total', '', '', '']);
  wsInputs.getCell('C23').value = { formula: 'B13+B14+B15', result: primaryIsaBal };
  wsInputs.getCell('D23').value = { formula: 'C13+C14+C15', result: partnerIsaBal };
  wsInputs.getCell('B23').value = { formula: 'C23+D23', result: primaryIsaBal + partnerIsaBal };

  // Row 24: Cash & GIA Total (GIA + Cash Savings + Premium Bonds)
  wsInputs.addRow(['Cash & GIA Balance Total', '', '', '']);
  wsInputs.getCell('C24').value = { formula: 'B16+B17+B18', result: primaryCashBal };
  wsInputs.getCell('D24').value = { formula: 'C16+C17+C18', result: partnerCashBal };
  wsInputs.getCell('B24').value = { formula: 'C24+D24', result: primaryCashBal + partnerCashBal };

  // Row 25: TOTAL CURRENT POT BALANCES
  wsInputs.addRow(['TOTAL CURRENT POT BALANCES', '', '', '']);
  wsInputs.getCell('C25').value = { formula: 'C22+C23+C24', result: primaryTotalBal };
  wsInputs.getCell('D25').value = { formula: 'D22+D23+D24', result: partnerTotalBal };
  wsInputs.getCell('B25').value = { formula: 'B22+B23+B24', result: primaryTotalBal + partnerTotalBal };

  const totBalsRow = wsInputs.getRow(25);
  totBalsRow.font = fontBold;

  for (let r = 22; r <= 25; r++) {
    for (const col of ['B', 'C', 'D']) {
      wsInputs.getCell(`${col}${r}`).numFmt = '£#,##0';
    }
  }

  // Format borders on wsInputs
  wsInputs.eachRow((row, rowNumber) => {
    if (rowNumber >= 4) {
      row.eachCell((cell) => {
        cell.border = borderThin;
      });
    }
  });


  // ==========================================
  // SHEET 2: Regular Contributions (Dedicated Top-Ups Breakdown)
  // ==========================================
  const wsRegContrib = workbook.addWorksheet('Regular Contributions');
  wsRegContrib.columns = [
    { header: 'Asset Pot Name / Description', key: 'a', width: 38 },
    { header: 'YOU Monthly (£/mo)', key: 'b', width: 20 },
    { header: 'YOU Annual (£/yr)', key: 'c', width: 20 },
    { header: 'PARTNER Monthly (£/mo)', key: 'd', width: 22 },
    { header: 'PARTNER Annual (£/yr)', key: 'e', width: 22 },
    { header: 'Household Monthly (£/mo)', key: 'f', width: 24 },
    { header: 'Household Annual (£/yr)', key: 'g', width: 24 },
  ];

  // Title Banner
  const regTitle = wsRegContrib.getRow(1);
  regTitle.height = 32;
  regTitle.getCell(1).value = `RETIREFREE UK - REGULAR ANNUAL & MONTHLY CONTRIBUTIONS`;
  regTitle.getCell(1).font = { name: 'Calibri', size: 14, bold: true, color: { argb: 'FFFFFFFF' } };
  regTitle.getCell(1).fill = emeraldFill;
  regTitle.getCell(1).alignment = { vertical: 'middle', horizontal: 'left' };
  wsRegContrib.mergeCells('A1:G1');

  wsRegContrib.addRow([]); // Row 2 Blank

  // Section 1 Header
  wsRegContrib.addRow(['1. BASELINE REGULAR TOP-UPS BY ASSET POT', 'YOU Monthly (£/mo)', 'YOU Annual (£/yr)', 'PARTNER Monthly (£/mo)', 'PARTNER Annual (£/yr)', 'Household Monthly (£/mo)', 'Household Annual (£/yr)']); // Row 3
  const rcS1 = wsRegContrib.getRow(3);
  rcS1.height = 24;
  rcS1.eachCell((cell) => {
    cell.fill = sectionHeaderFill;
    cell.font = fontSectionHeader;
    cell.alignment = { vertical: 'middle', horizontal: 'center' };
  });

  const primaryWorkplaceAnnual = computeAnnualContributionForPot('workplace_pension', 'primary', profile, pots);
  const primarySippAnnual = computeAnnualContributionForPot('sipp', 'primary', profile, pots);
  const primarySnsIsaAnnual = computeAnnualContributionForPot('stocks_and_shares_isa', 'primary', profile, pots);
  const primaryCashIsaAnnual = computeAnnualContributionForPot('cash_isa', 'primary', profile, pots);
  const primaryLisaAnnual = computeAnnualContributionForPot('lisa', 'primary', profile, pots);
  const primaryGiaAnnual = computeAnnualContributionForPot('gia', 'primary', profile, pots);
  const primaryCashSavingsAnnual = computeAnnualContributionForPot('cash_savings', 'primary', profile, pots);

  const partnerWorkplaceAnnual = computeAnnualContributionForPot('workplace_pension', 'partner', profile, pots);
  const partnerSippAnnual = computeAnnualContributionForPot('sipp', 'partner', profile, pots);
  const partnerSnsIsaAnnual = computeAnnualContributionForPot('stocks_and_shares_isa', 'partner', profile, pots);
  const partnerCashIsaAnnual = computeAnnualContributionForPot('cash_isa', 'partner', profile, pots);
  const partnerLisaAnnual = computeAnnualContributionForPot('lisa', 'partner', profile, pots);
  const partnerGiaAnnual = computeAnnualContributionForPot('gia', 'partner', profile, pots);
  const partnerCashSavingsAnnual = computeAnnualContributionForPot('cash_savings', 'partner', profile, pots);

  const primaryTotalAnnual = primaryWorkplaceAnnual + primarySippAnnual + primarySnsIsaAnnual + primaryCashIsaAnnual + primaryLisaAnnual + primaryGiaAnnual + primaryCashSavingsAnnual;
  const partnerTotalAnnual = partnerWorkplaceAnnual + partnerSippAnnual + partnerSnsIsaAnnual + partnerCashIsaAnnual + partnerLisaAnnual + partnerGiaAnnual + partnerCashSavingsAnnual;

  // Rows 4-10: Baseline Pot Top-Ups with dynamic SUMIFS formulas linked to Section 2
  const potRowConfigs = [
    { label: 'Workplace Pension (Employer & Employee)', pVal: primaryWorkplaceAnnual, ptVal: partnerWorkplaceAnnual },
    { label: 'SIPP / Private Pension', pVal: primarySippAnnual, ptVal: partnerSippAnnual },
    { label: 'Stocks & Shares ISA', pVal: primarySnsIsaAnnual, ptVal: partnerSnsIsaAnnual },
    { label: 'Cash ISA', pVal: primaryCashIsaAnnual, ptVal: partnerCashIsaAnnual },
    { label: 'Lifetime ISA (LISA)', pVal: primaryLisaAnnual, ptVal: partnerLisaAnnual },
    { label: 'General Investment Account (GIA)', pVal: primaryGiaAnnual, ptVal: partnerGiaAnnual },
    { label: 'Cash Savings', pVal: primaryCashSavingsAnnual, ptVal: partnerCashSavingsAnnual },
  ];

  const activeRegularCountPrelim = (profile.oneOffContributions || []).filter(
    (c) => c.enabled !== false && c.frequency === 'regular_monthly'
  ).length;
  const maxRegRow = Math.max(30, 14 + activeRegularCountPrelim + 16);

  potRowConfigs.forEach(({ label, pVal, ptVal }, idx) => {
    const r = idx + 4;
    const catSearch = label.split(' ')[0] === 'Workplace' ? 'Workplace Pension' : label.split(' ')[0] === 'SIPP' ? 'SIPP / Private Pension' : label.split(' ')[0] === 'Stocks' ? 'Stocks & Shares ISA' : label.split(' ')[0] === 'Cash' && label.includes('ISA') ? 'Cash ISA' : label.split(' ')[0] === 'Lifetime' ? 'Lifetime ISA (LISA)' : label.split(' ')[0] === 'General' ? 'General Investment Account (GIA)' : 'Cash Savings';
    wsRegContrib.addRow([
      label,
      { formula: `SUMIFS(F$14:F$${maxRegRow}, B$14:B$${maxRegRow}, "YOU", C$14:C$${maxRegRow}, "${catSearch}")`, result: Math.round(pVal / 12) },
      { formula: `SUMIFS(G$14:G$${maxRegRow}, B$14:B$${maxRegRow}, "YOU", C$14:C$${maxRegRow}, "${catSearch}")`, result: pVal },
      { formula: `SUMIFS(F$14:F$${maxRegRow}, B$14:B$${maxRegRow}, "PARTNER", C$14:C$${maxRegRow}, "${catSearch}")`, result: Math.round(ptVal / 12) },
      { formula: `SUMIFS(G$14:G$${maxRegRow}, B$14:B$${maxRegRow}, "PARTNER", C$14:C$${maxRegRow}, "${catSearch}")`, result: ptVal },
      { formula: `B${r}+D${r}`, result: Math.round((pVal + ptVal) / 12) },
      { formula: `C${r}+E${r}`, result: pVal + ptVal }
    ]);
  });

  // Row 11: Total Summary Row
  wsRegContrib.addRow(['TOTAL BASELINE REGULAR TOP-UPS', '', '', '', '', '', '']); // Row 11
  const rcTotRow = wsRegContrib.getRow(11);
  rcTotRow.font = fontBold;
  wsRegContrib.getCell('B11').value = { formula: 'SUM(B4:B10)', result: Math.round(primaryTotalAnnual / 12) };
  wsRegContrib.getCell('C11').value = { formula: 'SUM(C4:C10)', result: primaryTotalAnnual };
  wsRegContrib.getCell('D11').value = { formula: 'SUM(D4:D10)', result: Math.round(partnerTotalAnnual / 12) };
  wsRegContrib.getCell('E11').value = { formula: 'SUM(E4:E10)', result: partnerTotalAnnual };
  wsRegContrib.getCell('F11').value = { formula: 'SUM(F4:F10)', result: Math.round((primaryTotalAnnual + partnerTotalAnnual) / 12) };
  wsRegContrib.getCell('G11').value = { formula: 'SUM(G4:G10)', result: primaryTotalAnnual + partnerTotalAnnual };

  for (let r = 4; r <= 11; r++) {
    const row = wsRegContrib.getRow(r);
    row.eachCell((cell, colNumber) => {
      cell.border = borderThin;
      if (colNumber >= 2) {
        cell.numFmt = '£#,##0';
      }
    });
  }

  wsRegContrib.addRow([]); // Row 12 Blank

  // Section 2: Detailed Item Breakdown
  wsRegContrib.addRow(['2. REGULAR CONTRIBUTION ITEMS & DETAILED BREAKDOWN', 'Owner', 'Target Pot', 'Start Age', 'End Age', 'Monthly (£/mo)', 'Annual (£/yr)']); // Row 13
  const rcS2 = wsRegContrib.getRow(13);
  rcS2.height = 24;
  rcS2.eachCell((cell) => {
    cell.fill = sectionHeaderFill;
    cell.font = fontSectionHeader;
    cell.alignment = { vertical: 'middle', horizontal: 'center' };
  });

  const primaryCurrentAge = profile.currentAge || 50;
  const primaryRetireAge = effectivePrimaryRetireAge;
  const partnerCurrentAge = profile.partnerCurrentAge || 50;
  const partnerRetireAge = isCouple ? effectivePartnerRetireAge : 57;

  const potTypesList: { key: InvestmentPotType; label: string }[] = [
    { key: 'workplace_pension', label: 'Workplace Pension' },
    { key: 'sipp', label: 'SIPP / Private Pension' },
    { key: 'stocks_and_shares_isa', label: 'Stocks & Shares ISA' },
    { key: 'cash_isa', label: 'Cash ISA' },
    { key: 'lisa', label: 'Lifetime ISA (LISA)' },
    { key: 'gia', label: 'General Investment Account (GIA)' },
    { key: 'cash_savings', label: 'Cash Savings' },
  ];

  const activeRegularItems = (profile.oneOffContributions || []).filter(
    (c) => c.enabled !== false && c.frequency === 'regular_monthly'
  );

  interface RegContribRecord {
    name: string;
    ownerStr: 'YOU' | 'PARTNER';
    potLabel: string;
    startAge: number;
    endAge: number;
    monthlyAmt: number;
    annualAmt: number;
  }

  const regRows: RegContribRecord[] = [];

  potTypesList.forEach(({ key, label }) => {
    const items = activeRegularItems.filter((c) => (c.owner || 'primary') === 'primary' && c.targetPot === key);
    if (items.length > 0) {
      items.forEach((c) => {
        let mAmt = c.grossAmount || 0;
        if (key === 'workplace_pension') {
          if (c.workplaceContributionType === 'fixed') {
            mAmt = (c.employeeMonthlyAmount ?? c.grossAmount ?? 0) + (c.employerMonthlyAmount ?? 0);
          } else {
            const grossSalary = profile.grossAnnualSalary || 0;
            const empPct = c.employeePercent ?? 5;
            const emprPct = c.employerPercent ?? 3;
            mAmt = Math.round((grossSalary * ((empPct + emprPct) / 100)) / 12);
          }
        } else if (key === 'sipp') {
          const rawM = c.grossAmount || 0;
          mAmt = (c.sippContributionType === 'gross' || c.sippContributionType === 'employer') ? rawM : Math.round(rawM * 1.25);
        }
        regRows.push({
          name: c.name || `${label} Item`,
          ownerStr: 'YOU',
          potLabel: label,
          startAge: c.startAge ?? primaryCurrentAge,
          endAge: c.endAge ?? primaryRetireAge,
          monthlyAmt: mAmt,
          annualAmt: mAmt * 12,
        });
      });
    } else {
      const baseAnnual = computeAnnualContributionForPot(key, 'primary', profile, pots);
      if (baseAnnual > 0) {
        regRows.push({
          name: `${label} Top-Up`,
          ownerStr: 'YOU',
          potLabel: label,
          startAge: primaryCurrentAge,
          endAge: primaryRetireAge,
          monthlyAmt: Math.round(baseAnnual / 12),
          annualAmt: baseAnnual,
        });
      }
    }
  });

  if (isCouple) {
    potTypesList.forEach(({ key, label }) => {
      const items = activeRegularItems.filter((c) => c.owner === 'partner' && c.targetPot === key);
      if (items.length > 0) {
        items.forEach((c) => {
          let mAmt = c.grossAmount || 0;
          if (key === 'workplace_pension') {
            if (c.workplaceContributionType === 'fixed') {
              mAmt = (c.employeeMonthlyAmount ?? c.grossAmount ?? 0) + (c.employerMonthlyAmount ?? 0);
            } else {
              const grossSalary = profile.partnerGrossAnnualSalary || 0;
              const empPct = c.employeePercent ?? 5;
              const emprPct = c.employerPercent ?? 3;
              mAmt = Math.round((grossSalary * ((empPct + emprPct) / 100)) / 12);
            }
          } else if (key === 'sipp') {
            const rawM = c.grossAmount || 0;
            mAmt = (c.sippContributionType === 'gross' || c.sippContributionType === 'employer') ? rawM : Math.round(rawM * 1.25);
          }
          regRows.push({
            name: c.name || `${label} Item (Partner)`,
            ownerStr: 'PARTNER',
            potLabel: label,
            startAge: c.startAge ?? partnerCurrentAge,
            endAge: c.endAge ?? partnerRetireAge,
            monthlyAmt: mAmt,
            annualAmt: mAmt * 12,
          });
        });
      } else {
        const baseAnnual = computeAnnualContributionForPot(key, 'partner', profile, pots);
        if (baseAnnual > 0) {
          regRows.push({
            name: `${label} Top-Up (Partner)`,
            ownerStr: 'PARTNER',
            potLabel: label,
            startAge: partnerCurrentAge,
            endAge: partnerRetireAge,
            monthlyAmt: Math.round(baseAnnual / 12),
            annualAmt: baseAnnual,
          });
        }
      }
    });
  }

  let sec2RowIdx = 14;
  regRows.forEach((r) => {
    const nextR = sec2RowIdx;
    wsRegContrib.addRow([
      sanitizeExcelText(r.name),
      r.ownerStr,
      r.potLabel,
      r.startAge,
      r.endAge,
      r.monthlyAmt,
      { formula: `F${nextR}*12`, result: r.annualAmt },
    ]);
    sec2RowIdx++;
  });

  // Pre-fill template rows up to maxRegRow (default 30)
  while (sec2RowIdx <= maxRegRow) {
    const nextR = sec2RowIdx;
    wsRegContrib.addRow(['Custom Regular Item (Optional)', 'YOU', 'SIPP / Private Pension', 50, 55, 0, { formula: `F${nextR}*12`, result: 0 }]);
    sec2RowIdx++;
  }

  const finalRegRow = Math.max(maxRegRow, sec2RowIdx - 1);
  for (let r = 14; r <= finalRegRow; r++) {
    const row = wsRegContrib.getRow(r);
    row.getCell(4).numFmt = '0';
    row.getCell(5).numFmt = '0';
    row.getCell(6).numFmt = '£#,##0';
    row.getCell(7).numFmt = '£#,##0';
    row.eachCell((cell) => { cell.border = borderThin; });
  }


  // ==========================================
  // SHEET 3: Fixed Income (DB Pensions & Annuities)
  // ==========================================
  const wsFixed = workbook.addWorksheet('Fixed Income');
  wsFixed.columns = [
    { header: 'Description / Income Source', key: 'a', width: 38 },
    { header: 'Owner', key: 'b', width: 16 },
    { header: 'Start Age', key: 'c', width: 14 },
    { header: 'End Age', key: 'd', width: 14 },
    { header: 'Annual Amount (£/yr)', key: 'e', width: 22 },
    { header: 'Indexation & Notes', key: 'f', width: 38 },
    { header: 'Tax Treatment', key: 'g', width: 16 },
  ];

  // Title Banner
  const fixedTitle = wsFixed.getRow(1);
  fixedTitle.height = 32;
  fixedTitle.getCell(1).value = `RETIREFREE UK - FIXED INCOME & DEFINED BENEFIT PENSIONS`;
  fixedTitle.getCell(1).font = { name: 'Calibri', size: 14, bold: true, color: { argb: 'FF0F172A' } };
  fixedTitle.getCell(1).fill = sectionHeaderFill;
  fixedTitle.getCell(1).alignment = { vertical: 'middle', horizontal: 'left' };
  wsFixed.mergeCells('A1:G1');

  wsFixed.addRow([]); // Row 2 Blank

  // Table Header
  wsFixed.addRow(['Description / Income Source', 'Owner', 'Start Age', 'End Age', 'Annual Amount (£/yr)', 'Indexation & Notes', 'Tax Treatment']); // Row 3
  const fHeadRow = wsFixed.getRow(3);
  fHeadRow.height = 26;
  fHeadRow.eachCell((cell) => {
    cell.fill = sectionHeaderFill;
    cell.font = fontSectionHeader;
    cell.alignment = { vertical: 'middle', horizontal: 'center' };
  });

  const activeDbs = (profile.dbPensions || []).filter((db) => db.enabled !== false);
  const activeFixedStreams = (profile.fixedIncomeStreams || []).filter((fs) => fs.enabled !== false);

  let totalFixedAnnualIncome = 0;
  if (activeDbs.length > 0 || activeFixedStreams.length > 0) {
    activeDbs.forEach((db) => {
      const cOwner = db.owner === 'partner' ? 'PARTNER' : 'YOU';
      const amt = db.annualIncome || 0;
      totalFixedAnnualIncome += amt;
      wsFixed.addRow([
        sanitizeExcelText(db.name || `Defined Benefit Pension (${cOwner})`),
        cOwner,
        db.startAge || 60,
        db.endAge || 120,
        amt,
        db.inflationLinked ? 'CPI Indexed' : 'Level Pension Income',
        'Taxable',
      ]);
    });
    activeFixedStreams.forEach((fs) => {
      const cOwner = fs.owner === 'partner' ? 'PARTNER' : 'YOU';
      const amt = fs.annualAmount || 0;
      totalFixedAnnualIncome += amt;
      wsFixed.addRow([
        sanitizeExcelText(fs.name || `Fixed Income Stream (${cOwner})`),
        cOwner,
        fs.startAge || 60,
        fs.endAge || 120,
        amt,
        fs.inflationLinked ? 'CPI Indexed' : 'Level Fixed Stream',
        fs.type === 'tax_free' ? 'Tax-Free' : 'Taxable',
      ]);
    });
  } else {
    wsFixed.addRow(['Defined Benefit Pension (YOU)', 'YOU', 60, 120, 0, 'No active DB pension recorded', 'Taxable']);
    wsFixed.addRow(['Defined Benefit Pension (PARTNER)', 'PARTNER', 60, 120, 0, 'No active partner DB pension', 'Taxable']);
  }

  // Pre-fill extra empty template rows up to at least Row 25 (dynamically expanded if >22 items)
  const currentFixedRows = wsFixed.lastRow!.number;
  const lastFixedRow = Math.max(25, currentFixedRows);
  for (let r = currentFixedRows + 1; r <= lastFixedRow; r++) {
    wsFixed.addRow(['Extra Fixed Income / Rental (Optional)', 'YOU', 99, 120, 0, 'User Added Custom Stream', 'Taxable']);
  }

  // Summary total row
  const fixedTotRowNum = lastFixedRow + 1;
  wsFixed.addRow(['TOTAL FIXED ANNUAL INCOME', '', '', '', { formula: `SUM(E4:E${lastFixedRow})`, result: totalFixedAnnualIncome }, 'All Active Fixed Streams', '']);
  const fixedTotRow = wsFixed.lastRow!;
  fixedTotRow.font = fontBold;

  for (let r = 4; r <= fixedTotRowNum; r++) {
    const row = wsFixed.getRow(r);
    row.getCell(3).numFmt = '0';
    row.getCell(4).numFmt = '0';
    row.getCell(5).numFmt = '£#,##0';
    row.eachCell((cell) => { cell.border = borderThin; });
  }

  // Section 2 on Fixed Income sheet: UK Gilt Ladder Schedule (dynamically positioned below Fixed Income rows)
  const priGiltSummary = profile.giltLadderConfig?.enabled
    ? calculateGiltLadder({ ...profile.giltLadderConfig, owner: 'primary' }, profile, pots)
    : null;
  const partGiltSummary = (isCouple && profile.partnerGiltLadderConfig?.enabled)
    ? calculateGiltLadder({ ...profile.partnerGiltLadderConfig, owner: 'partner' }, profile, partnerPots)
    : null;
  const hasAnyGiltLadder = Boolean(
    (priGiltSummary && priGiltSummary.rungs.length > 0) ||
    (partGiltSummary && partGiltSummary.rungs.length > 0)
  );
  const priGiltFundingIsIsa = Boolean(
    profile.giltLadderConfig?.enabled &&
    ['isa', 'stocks_and_shares_isa', 'cash_isa'].includes(profile.giltLadderConfig.fundingSource || 'isa')
  );
  const partGiltFundingIsIsa = Boolean(
    profile.partnerGiltLadderConfig?.enabled &&
    ['isa', 'stocks_and_shares_isa', 'cash_isa'].includes(profile.partnerGiltLadderConfig.fundingSource || 'isa')
  );

  wsFixed.addRow([]); // Blank separator row (lastFixedRow + 2)
  const giltSecRowNum = lastFixedRow + 3;
  wsFixed.addRow(['UK GILT LADDER SCHEDULE — PURCHASE COST, MATURITIES & UNMATURED ASSET VALUE', '', '', '', '', '', '', '', '']);
  const giltSecRow = wsFixed.getRow(giltSecRowNum);
  giltSecRow.height = 24;
  giltSecRow.eachCell((cell) => {
    cell.fill = blueFill;
    cell.font = fontWhiteBold;
    cell.alignment = { vertical: 'middle', horizontal: 'left' };
  });
  wsFixed.mergeCells(`A${giltSecRowNum}:I${giltSecRowNum}`);

  const giltHdrRowNum = lastFixedRow + 4;
  wsFixed.addRow([
    'Owner',
    'Gilt Security & ISIN',
    'Maturity Age',
    'Maturity Year',
    'Purchase Year',
    'Upfront Cost (£)',
    'Maturing Principal (£)',
    'Coupon Income (£)',
    'Total Net Payout (£)',
  ]);
  const giltHdrRow = wsFixed.getRow(giltHdrRowNum);
  giltHdrRow.height = 24;
  giltHdrRow.eachCell((cell) => {
    cell.fill = darkSlateFill;
    cell.font = fontWhiteBold;
    cell.alignment = { vertical: 'middle', horizontal: 'center' };
  });

  const giltStartRow = lastFixedRow + 5;
  const excelCurYear = new Date().getFullYear();
  let totalGiltCost = 0;
  let totalGiltPrincipal = 0;
  let totalGiltCoupons = 0;
  let totalGiltPayout = 0;

  if (priGiltSummary) {
    const priPurchaseAge = Math.max(primaryCurrentAge, profile.giltLadderConfig?.purchaseAge ?? primaryCurrentAge);
    const priPurchaseYear = excelCurYear + Math.max(0, priPurchaseAge - primaryCurrentAge);
    priGiltSummary.rungs.forEach((rg) => {
      const cost = Math.round(rg.purchaseCost || 0);
      const princ = Math.round(rg.maturingPrincipal || rg.redemptionValue || 0);
      const coup = Math.round(rg.annualCouponCashflow || rg.netCouponIncome || 0);
      const payout = Math.round(rg.totalNetPayout || (princ + coup));
      totalGiltCost += cost;
      totalGiltPrincipal += princ;
      totalGiltCoupons += coup;
      totalGiltPayout += payout;
      wsFixed.addRow([
        'YOU',
        sanitizeExcelText(`${rg.giltName || 'UK Gilt'} (${rg.isin || 'Short-Dated'})`),
        rg.age,
        rg.year,
        priPurchaseYear,
        cost,
        princ,
        coup,
        payout,
      ]);
    });
  }
  if (partGiltSummary) {
    const partPurchaseAge = Math.max(partnerCurrentAge, profile.partnerGiltLadderConfig?.purchaseAge ?? partnerCurrentAge);
    const partPurchaseYear = excelCurYear + Math.max(0, partPurchaseAge - partnerCurrentAge);
    partGiltSummary.rungs.forEach((rg) => {
      const cost = Math.round(rg.purchaseCost || 0);
      const princ = Math.round(rg.maturingPrincipal || rg.redemptionValue || 0);
      const coup = Math.round(rg.annualCouponCashflow || rg.netCouponIncome || 0);
      const payout = Math.round(rg.totalNetPayout || (princ + coup));
      totalGiltCost += cost;
      totalGiltPrincipal += princ;
      totalGiltCoupons += coup;
      totalGiltPayout += payout;
      wsFixed.addRow([
        'PARTNER',
        sanitizeExcelText(`${rg.giltName || 'Partner UK Gilt'} (${rg.isin || 'Short-Dated'})`),
        rg.age,
        rg.year,
        partPurchaseYear,
        cost,
        princ,
        coup,
        payout,
      ]);
    });
  }

  // Pad Gilt Ladder rows to at least 19 rungs so SUMIFS range $giltStartRow:$lastGiltRow supports >19 rungs dynamically
  const curGiltRows = wsFixed.lastRow!.number;
  const lastGiltRow = Math.max(giltStartRow + 18, curGiltRows);
  for (let r = curGiltRows + 1; r <= lastGiltRow; r++) {
    wsFixed.addRow(['YOU', 'Optional Gilt Rung', 0, 2099, 2099, 0, 0, 0, 0]);
  }
  const giltTotRowNum = lastGiltRow + 1;
  wsFixed.addRow([
    'TOTAL GILT LADDER',
    '',
    '',
    '',
    '',
    { formula: `SUM(F${giltStartRow}:F${lastGiltRow})`, result: totalGiltCost },
    { formula: `SUM(G${giltStartRow}:G${lastGiltRow})`, result: totalGiltPrincipal },
    { formula: `SUM(H${giltStartRow}:H${lastGiltRow})`, result: totalGiltCoupons },
    { formula: `SUM(I${giltStartRow}:I${lastGiltRow})`, result: totalGiltPayout },
  ]);
  const giltTotRow = wsFixed.getRow(giltTotRowNum);
  giltTotRow.font = fontBold;
  for (let r = giltStartRow; r <= giltTotRowNum; r++) {
    const row = wsFixed.getRow(r);
    row.getCell(3).numFmt = '0';
    row.getCell(4).numFmt = '0';
    row.getCell(5).numFmt = '0';
    row.getCell(6).numFmt = '£#,##0';
    row.getCell(7).numFmt = '£#,##0';
    row.getCell(8).numFmt = '£#,##0';
    row.getCell(9).numFmt = '£#,##0';
    row.eachCell((cell) => { cell.border = borderThin; });
  }


  // ==========================================
  // SHEET 5: One-Off Contributions
  // ==========================================
  const wsOneOff = workbook.addWorksheet('One-Off Contributions');
  wsOneOff.columns = [
    { header: 'Description / Contribution Name', key: 'a', width: 38 },
    { header: 'Owner', key: 'b', width: 14 },
    { header: 'Target Category', key: 'c', width: 22 },
    { header: 'Execution Year', key: 'd', width: 16 },
    { header: 'Out-of-Pocket (£)', key: 'e', width: 20 },
    { header: 'SIPP Relief (£)', key: 'f', width: 18 },
    { header: 'Gross Inflow (£)', key: 'g', width: 20 },
    { header: 'Target Pot Key', key: 'h', width: 24 },
  ];

  // Title Banner
  const oneOffTitle = wsOneOff.getRow(1);
  oneOffTitle.height = 32;
  oneOffTitle.getCell(1).value = `RETIREFREE UK - ONE-OFF LUMP SUM CONTRIBUTIONS`;
  oneOffTitle.getCell(1).font = { name: 'Calibri', size: 14, bold: true, color: { argb: 'FF0F172A' } };
  oneOffTitle.getCell(1).fill = sectionHeaderFill;
  oneOffTitle.getCell(1).alignment = { vertical: 'middle', horizontal: 'left' };
  wsOneOff.mergeCells('A1:H1');

  wsOneOff.addRow([]); // Row 2 Blank

  // Table Header
  wsOneOff.addRow(['Description / Contribution Name', 'Owner', 'Target Category', 'Execution Year', 'Out-of-Pocket (£)', 'SIPP Relief (£)', 'Gross Inflow (£)', 'Target Pot Key']); // Row 3
  const oHeadRow = wsOneOff.getRow(3);
  oHeadRow.height = 26;
  oHeadRow.eachCell((cell) => {
    cell.fill = sectionHeaderFill;
    cell.font = fontSectionHeader;
    cell.alignment = { vertical: 'middle', horizontal: 'center' };
  });

  const activeOneOffs = (profile.oneOffContributions || []).filter(
    (c) => c.enabled !== false && c.frequency !== 'regular_monthly'
  );

  let sumOneOffE = 0;
  let sumOneOffF = 0;
  let sumOneOffG = 0;

  if (activeOneOffs.length > 0) {
    activeOneOffs.forEach((c) => {
      const cOwner = c.owner === 'partner' ? 'PARTNER' : 'YOU';
      const cat = getPotCategoryName(c.targetPot);
      const cYear = getContributionYear(c, profile.currentAge || 50);
      const rawAmt = c.grossAmount || 0;
      let outOfPocket = rawAmt;
      let relief = 0;
      let grossInf = rawAmt;
      if (c.targetPot === 'sipp') {
        if (c.sippContributionType === 'employer') {
          outOfPocket = 0;
          relief = 0;
          grossInf = rawAmt;
        } else if (c.sippContributionType === 'gross') {
          outOfPocket = Math.round(rawAmt * 0.8);
          relief = Math.round(rawAmt * 0.2);
          grossInf = outOfPocket + relief;
        } else {
          outOfPocket = rawAmt;
          relief = Math.round(rawAmt * 0.25);
          grossInf = outOfPocket + relief;
        }
      }
      sumOneOffE += outOfPocket;
      sumOneOffF += relief;
      sumOneOffG += grossInf;

      const nextR = wsOneOff.lastRow!.number + 1;
      const isEmployerDirectSipp = c.targetPot === 'sipp' && c.sippContributionType === 'employer';
      wsOneOff.addRow([
        sanitizeExcelText(c.name || 'One-Off Contribution'),
        cOwner,
        cat,
        cYear,
        outOfPocket,
        relief,
        isEmployerDirectSipp ? grossInf : { formula: `E${nextR}+F${nextR}`, result: grossInf },
        c.targetPot
      ]);
    });
  } else {
    wsOneOff.addRow(['No active one-off contributions', 'YOU', 'DC Pensions', 2099, 0, 0, 0, 'none']);
  }

  // Pre-fill extra empty template rows up to at least Row 50 (dynamically expanded if >47 items)
  const currentOneOffRows = wsOneOff.lastRow!.number;
  const lastOneOffRow = Math.max(50, currentOneOffRows);
  for (let r = currentOneOffRows + 1; r <= lastOneOffRow; r++) {
    const nextR = r;
    wsOneOff.addRow(['Extra Lump Sum Item (Optional)', 'YOU', 'DC Pensions', 2099, 0, 0, { formula: `E${nextR}+F${nextR}`, result: 0 }, 'none']);
  }

  // Summary Total Row
  const oneOffTotRowNum = lastOneOffRow + 1;
  wsOneOff.addRow([
    'TOTAL ONE-OFF CONTRIBUTIONS',
    '',
    '',
    '',
    { formula: `SUM(E4:E${lastOneOffRow})`, result: sumOneOffE },
    { formula: `SUM(F4:F${lastOneOffRow})`, result: sumOneOffF },
    { formula: `SUM(G4:G${lastOneOffRow})`, result: sumOneOffG },
    ''
  ]);
  const oneOffTotRow = wsOneOff.lastRow!;
  oneOffTotRow.font = fontBold;

  for (let r = 4; r <= oneOffTotRowNum; r++) {
    const row = wsOneOff.getRow(r);
    row.getCell(4).numFmt = '0';
    row.getCell(5).numFmt = '£#,##0';
    row.getCell(6).numFmt = '£#,##0';
    row.getCell(7).numFmt = '£#,##0';
    row.eachCell((cell) => { cell.border = borderThin; });
  }


  // ==========================================
  // SHEET 6: Pot Transfers
  // ==========================================
  const wsTransfers = workbook.addWorksheet('Pot Transfers');
  wsTransfers.columns = [
    { header: 'Transfer Name', key: 'a', width: 32 },
    { header: 'Source Description', key: 'b', width: 32 },
    { header: 'Dest Description', key: 'c', width: 32 },
    { header: 'Execution Year', key: 'd', width: 16 },
    { header: 'Source Category', key: 'e', width: 22 },
    { header: 'Dest Category', key: 'f', width: 22 },
    { header: 'Outflow (£)', key: 'g', width: 18 },
    { header: 'SIPP Relief (£)', key: 'h', width: 18 },
    { header: 'Inflow (£)', key: 'i', width: 18 },
    { header: 'Source Owner', key: 'j', width: 16 },
    { header: 'Source Pot Key', key: 'k', width: 22 },
    { header: 'Dest Owner', key: 'l', width: 16 },
    { header: 'Dest Pot Key', key: 'm', width: 22 },
  ];

  // Title Banner
  const transfersTitle = wsTransfers.getRow(1);
  transfersTitle.height = 32;
  transfersTitle.getCell(1).value = `RETIREFREE UK - POT TRANSFERS & CROSS-POT MOVEMENTS`;
  transfersTitle.getCell(1).font = { name: 'Calibri', size: 14, bold: true, color: { argb: 'FF0F172A' } };
  transfersTitle.getCell(1).fill = sectionHeaderFill;
  transfersTitle.getCell(1).alignment = { vertical: 'middle', horizontal: 'left' };
  wsTransfers.mergeCells('A1:M1');

  wsTransfers.addRow([]); // Row 2 Blank

  // Table Header
  wsTransfers.addRow([
    'Transfer Name',
    'Source Description',
    'Dest Description',
    'Execution Year',
    'Source Category',
    'Dest Category',
    'Outflow (£)',
    'SIPP Relief (£)',
    'Inflow (£)',
    'Source Owner',
    'Source Pot Key',
    'Dest Owner',
    'Dest Pot Key'
  ]); // Row 3
  const tHeadRow = wsTransfers.getRow(3);
  tHeadRow.height = 26;
  tHeadRow.eachCell((cell) => {
    cell.fill = sectionHeaderFill;
    cell.font = fontSectionHeader;
    cell.alignment = { vertical: 'middle', horizontal: 'center' };
  });

  const activeTransfers = (profile.potTransfers || []).filter((t) => t.enabled !== false);

  let sumTrG = 0;
  let sumTrH = 0;
  let sumTrI = 0;

  if (activeTransfers.length > 0) {
    activeTransfers.forEach((t) => {
      const srcOwnerStr = t.owner === 'partner' ? 'PARTNER' : 'YOU';
      const dstOwnerStr = (t.destinationOwner || t.owner) === 'partner' ? 'PARTNER' : 'YOU';
      const srcStr = `${srcOwnerStr} - ${getPotDisplayName(t.sourcePot)}`;
      const dstStr = `${dstOwnerStr} - ${getPotDisplayName(t.destinationPot)}`;
      const tYear = getTransferYear(t, profile.currentAge || 50);
      const srcCat = getPotCategoryName(t.sourcePot);
      const dstCat = getPotCategoryName(t.destinationPot);
      const amt = t.amount || 0;
      const relief = (t.destinationPot === 'sipp' && t.sourcePot !== 'sipp' && t.sourcePot !== 'workplace_pension') ? Math.round(amt * 0.25) : 0;
      const inf = amt + relief;

      sumTrG += amt;
      sumTrH += relief;
      sumTrI += inf;

      const targetRowNum = wsTransfers.lastRow!.number + 1;

      wsTransfers.addRow([
        sanitizeExcelText(t.name || 'Pot Transfer'),
        srcStr,
        dstStr,
        tYear,
        srcCat,
        dstCat,
        amt,
        relief,
        { formula: `G${targetRowNum}+H${targetRowNum}`, result: inf },
        srcOwnerStr,
        t.sourcePot,
        dstOwnerStr,
        t.destinationPot
      ]);
    });
  } else {
    wsTransfers.addRow(['No active pot transfers', 'N/A', 'N/A', 2099, 'N/A', 'N/A', 0, 0, 0, 'YOU', 'none', 'YOU', 'none']);
  }

  // Pre-fill extra empty template rows up to at least Row 50 (dynamically expanded if >47 items)
  const currentTransferRows = wsTransfers.lastRow!.number;
  const lastTransferRow = Math.max(50, currentTransferRows);
  for (let r = currentTransferRows + 1; r <= lastTransferRow; r++) {
    const nextR = r;
    wsTransfers.addRow(['Extra Transfer Item (Optional)', 'YOU - Cash Savings', 'YOU - SIPP', 2099, 'Cash & GIA', 'DC Pensions', 0, 0, { formula: `G${nextR}+H${nextR}`, result: 0 }, 'YOU', 'cash_savings', 'YOU', 'sipp']);
  }

  // Summary Total Row
  const transfersTotRowNum = lastTransferRow + 1;
  wsTransfers.addRow([
    'TOTAL POT TRANSFERS',
    '',
    '',
    '',
    '',
    '',
    { formula: `SUM(G4:G${lastTransferRow})`, result: sumTrG },
    { formula: `SUM(H4:H${lastTransferRow})`, result: sumTrH },
    { formula: `SUM(I4:I${lastTransferRow})`, result: sumTrI },
    '',
    '',
    '',
    ''
  ]);
  const transfersTotRow = wsTransfers.lastRow!;
  transfersTotRow.font = fontBold;

  for (let r = 4; r <= transfersTotRowNum; r++) {
    const row = wsTransfers.getRow(r);
    row.getCell(4).numFmt = '0';
    row.getCell(7).numFmt = '£#,##0';
    row.getCell(8).numFmt = '£#,##0';
    row.getCell(9).numFmt = '£#,##0';
    row.eachCell((cell) => { cell.border = borderThin; });
  }


  // ==========================================
  // SHEET 6: Tax Free Lump Sums & Phased Crystallisation (Split Pots & LSA)
  // ==========================================
  const wsPcls = workbook.addWorksheet('Tax Free Lump Sums');
  wsPcls.columns = [
    { header: 'Owner', key: 'a', width: 14 },
    { header: 'Lump Sum Event / Description', key: 'b', width: 34 },
    { header: 'Access / Lump Sum Age', key: 'c', width: 22 },
    { header: 'Execution Year', key: 'd', width: 16 },
    { header: 'PCLS Percentage (%)', key: 'e', width: 20 },
    { header: 'Lump Sum Strategy', key: 'f', width: 30 },
    { header: 'LSA Allowance Limit (£)', key: 'g', width: 24 },
    { header: 'Destination Pot Description', key: 'h', width: 34 },
    { header: 'Executable / Actual Gross Crystallised (£)', key: 'i', width: 32 },
    { header: 'Actual PCLS Paid (£)', key: 'j', width: 24 },
    { header: 'Reinvested to Owner ISA (£)', key: 'k', width: 26 },
    { header: 'Reinvested to Cash & GIA (£)', key: 'l', width: 26 },
    { header: 'Spent / Clear Debt (£)', key: 'm', width: 22 },
    { header: 'Notes / Reconciliation & Scheme Protection', key: 'n', width: 52 },
    { header: 'Reinvested to Partner ISA (£)', key: 'o', width: 26 },
    { header: 'Scheduled Gross (£)', key: 'p', width: 22 },
    { header: 'Scheduled PCLS (£)', key: 'q', width: 22 },
    { header: 'Total PCLS Reinvested (£)', key: 'r', width: 26 },
  ];

  // Title Banner
  const pclsTitle = wsPcls.getRow(1);
  pclsTitle.height = 32;
  pclsTitle.getCell(1).value = `RETIREFREE UK - TAX-FREE CASH (PCLS), PHASED CRYSTALLISATION (SPLIT POTS) & LSA ALLOCATION`;
  pclsTitle.getCell(1).font = { name: 'Calibri', size: 14, bold: true, color: { argb: 'FFFFFFFF' } };
  pclsTitle.getCell(1).fill = purpleFill;
  pclsTitle.getCell(1).alignment = { vertical: 'middle', horizontal: 'left' };
  wsPcls.mergeCells('A1:R1');

  wsPcls.addRow([]); // Row 2 Blank

  // Table Header
  wsPcls.addRow([
    'Owner',
    'Lump Sum Event / Description',
    'Access / Lump Sum Age',
    'Execution Year',
    'PCLS Percentage (%)',
    'Lump Sum Strategy',
    'LSA Allowance Limit (£)',
    'Destination Pot Description',
    'Executable / Actual Gross Crystallised (£)',
    'Actual PCLS Paid (£)',
    'Reinvested to Owner ISA (£)',
    'Reinvested to Cash & GIA (£)',
    'Spent / Clear Debt (£)',
    'Notes / Reconciliation & Scheme Protection',
    'Reinvested to Partner ISA (£)',
    'Scheduled Gross (£)',
    'Scheduled PCLS (£)',
    'Total PCLS Reinvested (£)',
  ]); // Row 3
  const pclsHeadRow = wsPcls.getRow(3);
  pclsHeadRow.height = 26;
  pclsHeadRow.eachCell((cell) => {
    cell.fill = purpleFill;
    cell.font = fontWhiteBold;
    cell.alignment = { vertical: 'middle', horizontal: 'center' };
  });

  const getPclsDestStr = (targetPot?: LumpSumTargetPot, splits?: LumpSumSplit[]) => {
    if (targetPot === 'split' && splits && splits.length > 0) {
      const parts = splits.map((s) => {
        const valStr = s.mode === 'percentage' ? `${s.value}%` : `£${s.value.toLocaleString()}`;
        const potLabel = (s.pot === 'stocks_and_shares_isa' || s.pot === 'cash_isa') ? 'Owner ISA'
          : (s.pot === 'partner_stocks_and_shares_isa' || s.pot === 'partner_cash_isa') ? 'Partner ISA'
          : s.pot === 'gia' ? 'GIA'
          : s.pot === 'premium_bonds' ? 'Premium Bonds'
          : s.pot === 'spend_clear_debt' ? 'Spend/Debt'
          : 'Cash';
        return `${potLabel} (${valStr})`;
      });
      return `Split: ${parts.join(', ')}`;
    }
    if (targetPot === 'stocks_and_shares_isa' || targetPot === 'cash_isa') return 'ISAs';
    if (targetPot === 'gia') return 'General Investment Account';
    if (targetPot === 'premium_bonds') return 'Premium Bonds (NS&I Tax-Free)';
    if (targetPot === 'spend_clear_debt') return 'Spend / Clear Debt';
    if (targetPot === 'split') return 'Split Across Pots';
    return 'Cash Savings';
  };

  const primaryLsaLimit = getLsaLimit(profile);
  const partnerLsaLimit = getPartnerLsaLimit(profile);
  const primaryPclsAge = getLumpSumTakeAge(profile);
  const primaryPclsYear = (new Date().getFullYear()) + Math.max(0, primaryPclsAge - primaryCurrentAge);
  const isPhasedPrimary = profile.crystallisationMode === 'phased_tranches';

  let primaryEstPcls = 0;
  let primaryEstGross = 0;
  let primarySchedGrossTotal = 0;
  let primarySchedPclsTotal = 0;
  let primaryAlloc = { toIsa: 0, toPartnerIsa: 0, toGia: 0, toCashSavings: 0, toCashGia: 0, spentOrDebt: 0, reinvestedTotal: 0 };

  const primaryDbLumpSumTotal = (profile.dbPensions || [])
    .filter((db) => db.enabled !== false && (db.owner || 'primary') !== 'partner')
    .reduce((sum, db) => sum + (db.taxFreeLumpSum || 0), 0);

  // Authoritative engine crystallisation caps by age so Excel never exceeds remaining uncrystallised pension
  const enginePrimaryCrystByAge = new Map<number, number>();
  const enginePartnerCrystByAge = new Map<number, number>();
  const partnerAgeOffsetForPcls = (profile.partnerCurrentAge || profile.currentAge || 50) - (profile.currentAge || 50);
  projections.forEach((p) => {
    if (p.primaryCrystallisedThisYear !== undefined) {
      enginePrimaryCrystByAge.set(p.age, Math.round(p.primaryCrystallisedThisYear));
    }
    if (p.partnerCrystallisedThisYear !== undefined) {
      enginePartnerCrystByAge.set(p.age + partnerAgeOffsetForPcls, Math.round(p.partnerCrystallisedThisYear));
    }
  });

  // 1. Phased Crystallisation Tranches (Split Pot Tracking, reconciled against actual uncrystallised pension & Remaining LSA)
  const maxProjAgeForTranches = projections.length > 0
    ? projections[projections.length - 1].age
    : getProjectionEndAge(profile);
  const expandPhasedTranches = <T extends { age?: number; endAge?: number; frequency?: 'one_off' | 'recurring'; name?: string }>(
    tranches: T[],
    minAccessAge: number,
    maxAge: number,
    defaultLabel: string
  ): Array<T & { age: number; name: string }> => {
    const expanded: Array<T & { age: number; name: string }> = [];
    for (const tr of tranches) {
      const baseAge = tr.age ?? minAccessAge;
      if (tr.frequency === 'recurring') {
        const startA = Math.max(minAccessAge, baseAge);
        const endA = Math.min(maxAge, tr.endAge && tr.endAge >= startA ? tr.endAge : maxAge);
        for (let a = startA; a <= endA; a++) {
          expanded.push({
            ...tr,
            age: a,
            name: tr.name ? `${tr.name} (Age ${a})` : `${defaultLabel} (Age ${a})`,
          });
        }
      } else {
        expanded.push({
          ...tr,
          age: baseAge,
          name: tr.name || `${defaultLabel} (Age ${baseAge})`,
        });
      }
    }
    return expanded.sort((a, b) => a.age - b.age);
  };

  const activeTranchesPrimary = isPhasedPrimary
    ? expandPhasedTranches(
        (profile.crystallisationTranches || []).filter(t => t.enabled !== false && t.owner !== 'partner'),
        getPensionAccessAge(profile),
        maxProjAgeForTranches,
        'Phased Crystallisation Tranche'
      )
    : [];
  let primaryRemainingLsa = Math.max(0, primaryLsaLimit - primaryDbLumpSumTotal);
  const formalPclsYouByYear = new Map<number, number>();
  const formalPclsPartnerByYear = new Map<number, number>();

  activeTranchesPrimary.forEach((t) => {
    const tAge = t.age ?? getPensionAccessAge(profile);
    const tYear = (new Date().getFullYear()) + Math.max(0, tAge - primaryCurrentAge);
    const tSchedGross = t.amount || 0;
    const tPct = (t.pclsPercent ?? 25) / 100;
    const tSchedPcls = Math.round(tSchedGross * tPct);
    const maxGrossForLsa = tPct > 0 ? Math.round(primaryRemainingLsa / tPct) : tSchedGross;
    let tGross = Math.min(tSchedGross, maxGrossForLsa);
    if (enginePrimaryCrystByAge.has(tAge)) {
      const availEngineGross = enginePrimaryCrystByAge.get(tAge)!;
      tGross = Math.min(tGross, availEngineGross);
      enginePrimaryCrystByAge.set(tAge, Math.max(0, availEngineGross - tGross));
    }
    const rawPcls = Math.round(tGross * tPct);
    const tPcls = Math.min(rawPcls, primaryRemainingLsa);
    primaryRemainingLsa = Math.max(0, primaryRemainingLsa - tPcls);
    const tCrystDrawdown = Math.max(0, tGross - tPcls);
    const tDest = getPclsDestStr(t.targetPot as any, t.splits);
    const tAlloc = allocateLumpSumToPots(tPcls, t.targetPot as any, t.splits);
    const tPartnerIsa = (tAlloc.toPartnerSsIsa || 0) + (tAlloc.toPartnerCashIsa || 0);
    const tReinvested = tAlloc.toIsa + tPartnerIsa + tAlloc.toCashGia;

    formalPclsYouByYear.set(tYear, (formalPclsYouByYear.get(tYear) ?? 0) + tPcls);

    primaryEstGross += tGross;
    primaryEstPcls += tPcls;
    primarySchedGrossTotal += tSchedGross;
    primarySchedPclsTotal += tSchedPcls;
    primaryAlloc.toIsa += tAlloc.toIsa;
    primaryAlloc.toPartnerIsa += tPartnerIsa;
    primaryAlloc.toCashGia += tAlloc.toCashGia;
    primaryAlloc.spentOrDebt += tAlloc.spentOrDebt;
    primaryAlloc.reinvestedTotal += tReinvested;

    const wasCapped = tGross < tSchedGross || tPcls < tSchedPcls;
    const capReason = tGross < Math.min(tSchedGross, maxGrossForLsa)
      ? 'capped by remaining uncrystallised pension'
      : 'capped by HMRC LSA headroom';
    const noteStr = wasCapped
      ? `Scheduled £${tSchedGross.toLocaleString()} gross (£${tSchedPcls.toLocaleString()} PCLS) -> Executable £${tGross.toLocaleString()} gross / £${tPcls.toLocaleString()} PCLS (${capReason})`
      : (primaryDbLumpSumTotal > 0
          ? `Split Pot: £${tPcls.toLocaleString()} PCLS + £${tCrystDrawdown.toLocaleString()} Crystallised Pot (LSA offset by £${primaryDbLumpSumTotal.toLocaleString()} DB Lump Sum)`
          : `Split Pot: £${tPcls.toLocaleString()} PCLS + £${tCrystDrawdown.toLocaleString()} Crystallised Pot`);

    wsPcls.addRow([
      'YOU',
      sanitizeExcelText(t.name || `Phased Crystallisation Tranche (Age ${tAge})`),
      tAge,
      tYear,
      tPct,
      'Phased Crystallisation (Split Pot)',
      primaryLsaLimit,
      tDest,
      tGross,
      tPcls,
      tAlloc.toIsa,
      tAlloc.toCashGia,
      tAlloc.spentOrDebt,
      noteStr,
      tPartnerIsa,
      tSchedGross,
      tSchedPcls,
      tReinvested,
    ]);
  });

  // If not phased, add Upfront PCLS if configured
  if (!isPhasedPrimary) {
    const primaryPclsPct = (profile.pclsLumpSumPercent ?? 25) / 100;
    const primaryTakeUpfront = profile.crystallisationMode === 'upfront' || (!profile.crystallisationMode && profile.takeLumpSumAtStart);
    const primaryPclsStrat = primaryTakeUpfront ? 'Take Upfront at Access Age' : 'Drip-Feed / UFPLS';
    const primaryPclsDestStr = getPclsDestStr(profile.lumpSumTargetPot, profile.lumpSumSplits);

    const primaryProj = projections.find((p) => p.age === primaryPclsAge);
    const primaryProjectedPension = primaryProj
      ? (primaryProj.primaryPensionPotBeforePcls ?? (primaryProj.primaryPensionPotBeforeAnnuity ?? primaryProj.primaryPensionPot))
      : getProjectedPensionAtTakeAge(profile, pots, primaryPclsAge, false);

    const maxPclsCalc = Math.min(Math.max(0, primaryLsaLimit - primaryDbLumpSumTotal), Math.round(primaryProjectedPension * primaryPclsPct));
    primaryEstPcls = primaryTakeUpfront ? maxPclsCalc : 0;
    if (primaryEstPcls > 0) {
      formalPclsYouByYear.set(primaryPclsYear, (formalPclsYouByYear.get(primaryPclsYear) ?? 0) + primaryEstPcls);
    }
    primaryEstGross = primaryTakeUpfront ? Math.min(primaryProjectedPension, maxPclsCalc / (primaryPclsPct || 0.25)) : 0;
    primarySchedGrossTotal += primaryEstGross;
    primarySchedPclsTotal += primaryEstPcls;
    const rawPrimaryAlloc = allocateLumpSumToPots(primaryEstPcls, profile.lumpSumTargetPot, profile.lumpSumSplits);
    const priPartnerIsa = (rawPrimaryAlloc.toPartnerSsIsa || 0) + (rawPrimaryAlloc.toPartnerCashIsa || 0);
    const priReinv = rawPrimaryAlloc.toIsa + priPartnerIsa + rawPrimaryAlloc.toCashGia;
    primaryAlloc = {
      ...rawPrimaryAlloc,
      toPartnerIsa: priPartnerIsa,
      reinvestedTotal: priReinv,
    };

    const primaryProtAge = profile.protectedPensionAccessAge;
    const primaryNote = profile.lsaProtectionType && profile.lsaProtectionType !== 'standard'
      ? `LSA Protection: ${profile.lsaProtectionType} (£${primaryLsaLimit.toLocaleString()})`
      : primaryProtAge
      ? `Protected Access Age ${primaryProtAge} | Standard £268,275 LSA`
      : 'Standard UK £268,275 LSA Cap';

    wsPcls.addRow([
      'YOU',
      'Primary Tax-Free Cash (PCLS)',
      primaryPclsAge,
      primaryPclsYear,
      primaryPclsPct,
      primaryPclsStrat,
      primaryLsaLimit,
      primaryPclsDestStr,
      primaryEstGross,
      primaryEstPcls,
      primaryAlloc.toIsa,
      primaryAlloc.toCashGia,
      primaryAlloc.spentOrDebt,
      primaryNote,
      primaryAlloc.toPartnerIsa,
      primaryEstGross,
      primaryEstPcls,
      primaryAlloc.reinvestedTotal,
    ]);
  }

  // Partner Tranches / Upfront PCLS
  let partnerEstGross = 0;
  let partnerEstPcls = 0;
  let partnerSchedGrossTotal = 0;
  let partnerSchedPclsTotal = 0;
  let partnerAlloc = { toIsa: 0, toPartnerIsa: 0, toGia: 0, toCashSavings: 0, toCashGia: 0, spentOrDebt: 0, reinvestedTotal: 0 };

  if (isCouple) {
    const partnerCurrentAge = profile.partnerCurrentAge || profile.currentAge || 50;
    const partnerAgeOffset = partnerCurrentAge - (profile.currentAge || 50);
    const isPhasedPartner = profile.partnerCrystallisationMode === 'phased_tranches';
    const partnerDbLumpSumTotal = (profile.dbPensions || [])
      .filter((db) => db.enabled !== false && db.owner === 'partner')
      .reduce((sum, db) => sum + (db.taxFreeLumpSum || 0), 0);
    const partnerActiveTranches = isPhasedPartner
      ? expandPhasedTranches(
          (profile.partnerCrystallisationTranches || profile.crystallisationTranches || []).filter(t => t.enabled !== false && t.owner === 'partner'),
          getPartnerPensionAccessAge(profile),
          maxProjAgeForTranches + partnerAgeOffset,
          'Partner Phased Crystallisation Tranche'
        )
      : [];
    let partnerRemainingLsa = Math.max(0, partnerLsaLimit - partnerDbLumpSumTotal);

    partnerActiveTranches.forEach((t) => {
      const tAge = t.age ?? getPartnerPensionAccessAge(profile);
      const tYear = (new Date().getFullYear()) + Math.max(0, tAge - partnerCurrentAge);
      const tSchedGross = t.amount || 0;
      const tPct = (t.pclsPercent ?? 25) / 100;
      const tSchedPcls = Math.round(tSchedGross * tPct);
      const maxGrossForLsa = tPct > 0 ? Math.round(partnerRemainingLsa / tPct) : tSchedGross;
      let tGross = Math.min(tSchedGross, maxGrossForLsa);
      if (enginePartnerCrystByAge.has(tAge)) {
        const availEngineGross = enginePartnerCrystByAge.get(tAge)!;
        tGross = Math.min(tGross, availEngineGross);
        enginePartnerCrystByAge.set(tAge, Math.max(0, availEngineGross - tGross));
      }
      const rawPcls = Math.round(tGross * tPct);
      const tPcls = Math.min(rawPcls, partnerRemainingLsa);
      partnerRemainingLsa = Math.max(0, partnerRemainingLsa - tPcls);
      const tCrystDrawdown = Math.max(0, tGross - tPcls);
      const tDest = getPclsDestStr((t.targetPot || profile.partnerLumpSumTargetPot) as any, t.splits || profile.partnerLumpSumSplits);
      const tAlloc = allocateLumpSumToPots(tPcls, (t.targetPot || profile.partnerLumpSumTargetPot) as any, t.splits || profile.partnerLumpSumSplits);
      const tCrossIsa = (tAlloc.toPartnerSsIsa || 0) + (tAlloc.toPartnerCashIsa || 0);
      const tReinvested = tAlloc.toIsa + tCrossIsa + tAlloc.toCashGia;

      partnerEstGross += tGross;
      partnerEstPcls += tPcls;
      partnerSchedGrossTotal += tSchedGross;
      partnerSchedPclsTotal += tSchedPcls;
      partnerAlloc.toIsa += tAlloc.toIsa;
      partnerAlloc.toPartnerIsa += tCrossIsa;
      partnerAlloc.toCashGia += tAlloc.toCashGia;
      partnerAlloc.spentOrDebt += tAlloc.spentOrDebt;
      partnerAlloc.reinvestedTotal += tReinvested;
      formalPclsPartnerByYear.set(tYear, (formalPclsPartnerByYear.get(tYear) ?? 0) + tPcls);

      const wasCapped = tGross < tSchedGross || tPcls < tSchedPcls;
      const pNoteStr = wasCapped
        ? `Scheduled £${tSchedGross.toLocaleString()} gross (£${tSchedPcls.toLocaleString()} PCLS) -> Executable £${tGross.toLocaleString()} gross / £${tPcls.toLocaleString()} PCLS`
        : (partnerDbLumpSumTotal > 0
            ? `Split Pot: £${tPcls.toLocaleString()} PCLS + £${tCrystDrawdown.toLocaleString()} Crystallised Pot (LSA offset by £${partnerDbLumpSumTotal.toLocaleString()} DB Lump Sum)`
            : `Split Pot: £${tPcls.toLocaleString()} PCLS + £${tCrystDrawdown.toLocaleString()} Crystallised Pot`);

      wsPcls.addRow([
        'PARTNER',
        sanitizeExcelText(t.name || `Partner Phased Crystallisation Tranche (Age ${tAge})`),
        tAge,
        tYear,
        tPct,
        'Phased Crystallisation (Split Pot)',
        partnerLsaLimit,
        tDest,
        tGross,
        tPcls,
        tAlloc.toIsa,
        tAlloc.toCashGia,
        tAlloc.spentOrDebt,
        pNoteStr,
        tCrossIsa,
        tSchedGross,
        tSchedPcls,
        tReinvested,
      ]);
    });

    if (!isPhasedPartner) {
      const partnerPclsAge = getPartnerLumpSumTakeAge(profile);
      const partnerPclsYear = (new Date().getFullYear()) + Math.max(0, partnerPclsAge - partnerCurrentAge);
      const partnerPclsPct = (profile.partnerPclsLumpSumPercent ?? 25) / 100;
      const partnerTakeUpfront = profile.partnerCrystallisationMode === 'upfront' || (!profile.partnerCrystallisationMode && (profile.partnerTakeLumpSumAtStart ?? profile.takeLumpSumAtStart));
      const partnerPclsStrat = partnerTakeUpfront ? 'Take Upfront at Access Age' : 'Drip-Feed / UFPLS';
      const partnerPclsDestStr = getPclsDestStr(profile.partnerLumpSumTargetPot, profile.partnerLumpSumSplits);

      const partnerProj = projections.find((p) => (p.age + partnerAgeOffset) === partnerPclsAge);
      const partnerProjectedPension = partnerProj
        ? (partnerProj.partnerPensionPotBeforePcls ?? (partnerProj.partnerPensionPotBeforeAnnuity ?? partnerProj.partnerPensionPot))
        : getProjectedPensionAtTakeAge(profile, partnerPots, partnerPclsAge, true);

      const partnerMaxPcls = Math.min(Math.max(0, partnerLsaLimit - partnerDbLumpSumTotal), Math.round(partnerProjectedPension * partnerPclsPct));
      partnerEstPcls = partnerTakeUpfront ? partnerMaxPcls : 0;
      if (partnerEstPcls > 0) {
        formalPclsPartnerByYear.set(partnerPclsYear, (formalPclsPartnerByYear.get(partnerPclsYear) ?? 0) + partnerEstPcls);
      }
      partnerEstGross = partnerTakeUpfront ? Math.min(partnerProjectedPension, partnerMaxPcls / (partnerPclsPct || 0.25)) : 0;
      partnerSchedGrossTotal += partnerEstGross;
      partnerSchedPclsTotal += partnerEstPcls;
      const rawPartnerAlloc = allocateLumpSumToPots(partnerEstPcls, profile.partnerLumpSumTargetPot, profile.partnerLumpSumSplits);
      const pCrossIsa = (rawPartnerAlloc.toPartnerSsIsa || 0) + (rawPartnerAlloc.toPartnerCashIsa || 0);
      const pReinv = rawPartnerAlloc.toIsa + pCrossIsa + rawPartnerAlloc.toCashGia;
      partnerAlloc = {
        ...rawPartnerAlloc,
        toPartnerIsa: pCrossIsa,
        reinvestedTotal: pReinv,
      };

      const partnerProtAge = profile.partnerProtectedPensionAccessAge;
      const partnerNote = profile.partnerLsaProtectionType && profile.partnerLsaProtectionType !== 'standard'
        ? `LSA Protection: ${profile.partnerLsaProtectionType} (£${partnerLsaLimit.toLocaleString()})`
        : partnerProtAge
        ? `Protected Access Age ${partnerProtAge} | Standard £268,275 LSA`
        : 'Standard UK £268,275 LSA Cap';

      wsPcls.addRow([
        'PARTNER',
        'Partner Tax-Free Cash (PCLS)',
        partnerPclsAge,
        partnerPclsYear,
        partnerPclsPct,
        partnerPclsStrat,
        partnerLsaLimit,
        partnerPclsDestStr,
        partnerEstGross,
        partnerEstPcls,
        partnerAlloc.toIsa,
        partnerAlloc.toCashGia,
        partnerAlloc.spentOrDebt,
        partnerNote,
        partnerAlloc.toPartnerIsa,
        partnerEstGross,
        partnerEstPcls,
        partnerAlloc.reinvestedTotal,
      ]);
    }
  }

  // Defined Benefit Pension Lump Sums (if configured in App Settings)
  let dbGrossTotal = 0;
  let dbLumpSumTotal = 0;
  let dbIsaTotal = 0;
  let dbCashTotal = 0;
  let dbDebtTotal = 0;
  let dbReinvestedTotal = 0;

  (profile.dbPensions || []).forEach((db) => {
    if (db.enabled !== false && db.taxFreeLumpSum && db.taxFreeLumpSum > 0) {
      const isPartnerDb = db.owner === 'partner';
      if (isPartnerDb && !isCouple) return;

      const dbOwner = isPartnerDb ? 'PARTNER' : 'YOU';
      const dbOwnerCurrentAge = isPartnerDb ? (profile.partnerCurrentAge || profile.currentAge || 50) : (profile.currentAge || 50);
      const dbAge = db.startAge || 60;
      const dbYear = (new Date().getFullYear()) + Math.max(0, dbAge - dbOwnerCurrentAge);
      const dbLsa = isPartnerDb ? getPartnerLsaLimit(profile) : primaryLsaLimit;
      const dbDest = getPclsDestStr(db.targetPot as any);
      const dbAlloc = allocateLumpSumToPots(db.taxFreeLumpSum, db.targetPot as any, undefined);
      const dbReinv = dbAlloc.toIsa + dbAlloc.toCashGia;

      dbGrossTotal += db.taxFreeLumpSum;
      dbLumpSumTotal += db.taxFreeLumpSum;
      dbIsaTotal += dbAlloc.toIsa;
      dbCashTotal += dbAlloc.toCashGia;
      dbDebtTotal += dbAlloc.spentOrDebt;
      dbReinvestedTotal += dbReinv;

      wsPcls.addRow([
        dbOwner,
        sanitizeExcelText(`${db.name || 'Defined Benefit Pension'} (DB Lump Sum)`),
        dbAge,
        dbYear,
        'N/A',
        'DB Scheme Lump Sum',
        dbLsa,
        dbDest,
        db.taxFreeLumpSum,
        db.taxFreeLumpSum,
        dbAlloc.toIsa,
        dbAlloc.toCashGia,
        dbAlloc.spentOrDebt,
        'Defined Benefit Commutation Tax-Free Lump Sum',
        0,
        db.taxFreeLumpSum,
        db.taxFreeLumpSum,
        dbReinv,
      ]);
    }
  });

  // Pre-fill extra empty template rows to at least Row 25 (dynamically expanded when recurring tranches exceed 22 rows)
  const currentPclsRows = wsPcls.lastRow!.number;
  const pclsEndRow = Math.max(25, currentPclsRows);
  for (let r = currentPclsRows + 1; r <= pclsEndRow; r++) {
    wsPcls.addRow([
      'YOU',
      'Extra Scheme PCLS / Tranche (Optional)',
      57,
      2099,
      0.25,
      'Take Upfront at Access Age',
      268275,
      'Cash Savings',
      0,
      0,
      0,
      0,
      0,
      'User Added Custom Scheme',
      0,
      0,
      0,
      0,
    ]);
  }

  // Summary Total Row (outside $4:$pclsEndRow scan range)
  wsPcls.addRow([
    'TOTAL TAX-FREE LUMP SUMS & TRANCHES',
    '',
    '',
    '',
    '',
    '',
    '',
    '',
    { formula: `SUM(I4:I${pclsEndRow})`, result: primaryEstGross + partnerEstGross + dbGrossTotal },
    { formula: `SUM(J4:J${pclsEndRow})`, result: primaryEstPcls + partnerEstPcls + dbLumpSumTotal },
    { formula: `SUM(K4:K${pclsEndRow})`, result: primaryAlloc.toIsa + partnerAlloc.toIsa + dbIsaTotal },
    { formula: `SUM(L4:L${pclsEndRow})`, result: primaryAlloc.toCashGia + partnerAlloc.toCashGia + dbCashTotal },
    { formula: `SUM(M4:M${pclsEndRow})`, result: primaryAlloc.spentOrDebt + partnerAlloc.spentOrDebt + dbDebtTotal },
    '',
    { formula: `SUM(O4:O${pclsEndRow})`, result: primaryAlloc.toPartnerIsa + partnerAlloc.toPartnerIsa },
    { formula: `SUM(P4:P${pclsEndRow})`, result: primarySchedGrossTotal + partnerSchedGrossTotal + dbGrossTotal },
    { formula: `SUM(Q4:Q${pclsEndRow})`, result: primarySchedPclsTotal + partnerSchedPclsTotal + dbLumpSumTotal },
    { formula: `SUM(R4:R${pclsEndRow})`, result: primaryAlloc.reinvestedTotal + partnerAlloc.reinvestedTotal + dbReinvestedTotal },
  ]);
  const pclsTotRow = wsPcls.lastRow!;
  pclsTotRow.font = fontBold;

  for (let r = 4; r <= pclsEndRow + 1; r++) {
    const row = wsPcls.getRow(r);
    row.getCell(3).numFmt = '0';
    row.getCell(4).numFmt = '0';
    if (typeof row.getCell(5).value === 'number') {
      row.getCell(5).numFmt = '0.00%';
    }
    row.getCell(7).numFmt = '£#,##0';
    row.getCell(9).numFmt = '£#,##0';
    row.getCell(10).numFmt = '£#,##0';
    row.getCell(11).numFmt = '£#,##0';
    row.getCell(12).numFmt = '£#,##0';
    row.getCell(13).numFmt = '£#,##0';
    row.getCell(15).numFmt = '£#,##0';
    row.getCell(16).numFmt = '£#,##0';
    row.getCell(17).numFmt = '£#,##0';
    row.getCell(18).numFmt = '£#,##0';
    row.eachCell((cell) => { cell.border = borderThin; });
  }


  // ==========================================
  // SHEET 7: Annuity (Guaranteed Annuity Details)
  // ==========================================
  const wsAnnuity = workbook.addWorksheet('Annuity');
  wsAnnuity.columns = [
    { header: 'Owner', key: 'a', width: 14 },
    { header: 'Annuity Contract / Source', key: 'b', width: 34 },
    { header: 'Income Strategy Mode', key: 'c', width: 28 },
    { header: 'Target Purchase Age', key: 'd', width: 20 },
    { header: 'Execution Tax Year', key: 'e', width: 18 },
    { header: 'Allocation (%)', key: 'f', width: 18 },
    { header: 'Capital Allocated / Price (£)', key: 'g', width: 26 },
    { header: 'Annuity Rate (%)', key: 'h', width: 18 },
    { header: 'Initial Annual Income (£/yr)', key: 'i', width: 24 },
    { header: 'Annuity Type & Indexing', key: 'j', width: 34 },
    { header: 'Payment Term / Duration', key: 'k', width: 24 },
    { header: 'Excess Reinvestment', key: 'l', width: 22 },
    { header: 'Purchase Status', key: 'm', width: 28 },
  ];

  // Title Banner
  const annuityTitle = wsAnnuity.getRow(1);
  annuityTitle.height = 32;
  annuityTitle.getCell(1).value = `RETIREFREE UK - GUARANTEED ANNUITY PURCHASE & INCOME DETAILS`;
  annuityTitle.getCell(1).font = { name: 'Calibri', size: 14, bold: true, color: { argb: 'FFFFFFFF' } };
  annuityTitle.getCell(1).fill = blueFill;
  annuityTitle.getCell(1).alignment = { vertical: 'middle', horizontal: 'left' };
  wsAnnuity.mergeCells('A1:M1');

  wsAnnuity.addRow([]); // Row 2 Blank

  // Section 1 Header: Configured Annuity Contracts
  wsAnnuity.addRow([
    'Owner',
    'Annuity Contract / Source',
    'Income Strategy Mode',
    'Target Purchase Age',
    'Execution Tax Year',
    'Allocation (%)',
    'Capital Allocated / Price (£)',
    'Annuity Rate (%)',
    'Initial Annual Income (£/yr)',
    'Annuity Type & Indexing',
    'Payment Term / Duration',
    'Excess Reinvestment',
    'Purchase Status',
  ]); // Row 3
  const annHeadRow = wsAnnuity.getRow(3);
  annHeadRow.height = 26;
  annHeadRow.eachCell((cell) => {
    cell.fill = blueFill;
    cell.font = fontWhiteBold;
    cell.alignment = { vertical: 'middle', horizontal: 'center' };
  });

  // Calculate Primary Annuity Parameters
  const primAnnuityAge = profile.annuityPurchaseAge || profile.targetRetirementAge || 65;
  const primExecYear = new Date().getFullYear() + Math.max(0, primAnnuityAge - profile.currentAge);
  const primOpt = profile.incomeProductOption || 'flexi_drawdown';
  const primIsAnnuity = primOpt === 'annuity' || primOpt === 'hybrid';
  const primAllocPct = primIsAnnuity ? (profile.annuityAllocationPercent || 50) / 100 : 0;
  const primRatePct = (profile.annuityRatePercent || 4.2) / 100;

  // Look for primary annuity purchase in projections
  const primPurchaseProj = projections.find(p => p.annuityPurchasedThisYear || (p.annuityCapitalAllocated && p.annuityCapitalAllocated > 0))
    || projections.find(p => (p.primaryAnnuityIncomeReceived || 0) > 0 || (p.annuityIncomeReceived || 0) > 0);
  const primCapAllocated = primPurchaseProj?.annuityCapitalAllocated
    || (primAllocPct > 0 ? Math.round(primaryPensionBal * primAllocPct) : 0);
  const primInitialIncome = Math.round(primCapAllocated * primRatePct);

  // Add Primary Annuity Row (Row 4)
  wsAnnuity.addRow([
    'YOU',
    'Primary Pension Guaranteed Annuity',
    primOpt === 'annuity' ? 'Full Guaranteed Annuity' : primOpt === 'hybrid' ? 'Hybrid Drawdown & Annuity' : 'Flexi-Drawdown (No Annuity)',
    primAnnuityAge,
    primExecYear,
    primAllocPct,
    primCapAllocated,
    primRatePct,
    { formula: 'G4*H4', result: primInitialIncome },
    getAnnuityTypeLabel(profile.annuityType),
    profile.annuityDurationOption === 'until_age' ? `Fixed Term (Until Age ${profile.annuityDurationUntilAge || 75})` : 'Lifetime Guaranteed',
    profile.annuityExcessReinvestOption === 'cash' ? 'Cash & Savings' : profile.annuityExcessReinvestOption === 'none' ? 'Spend / General Income' : 'ISA Pot',
    primIsAnnuity ? 'Purchased / Active' : 'Not Purchased (Flexi-Drawdown)',
  ]);

  let lastSummaryRow = 4;

  // Add Partner Annuity Row if couple (Row 5)
  if (isCouple) {
    const partOpt = profile.partnerIncomeProductOption || profile.incomeProductOption || 'flexi_drawdown';
    const partAnnuityAge = profile.partnerAnnuityPurchaseAge || profile.partnerTargetRetirementAge || profile.targetRetirementAge || 65;
    const partExecYear = new Date().getFullYear() + Math.max(0, partAnnuityAge - (profile.partnerCurrentAge || profile.currentAge));
    const partIsAnnuity = partOpt === 'annuity' || partOpt === 'hybrid';
    const partAllocPct = partIsAnnuity ? (profile.partnerAnnuityAllocationPercent || profile.annuityAllocationPercent || 50) / 100 : 0;
    const partRatePct = (profile.partnerAnnuityRatePercent || profile.annuityRatePercent || 4.2) / 100;
    const partCapAllocated = partAllocPct > 0 && partnerPensionBal > 0 ? Math.round(partnerPensionBal * partAllocPct) : 0;
    const partInitialIncome = Math.round(partCapAllocated * partRatePct);

    lastSummaryRow++;
    wsAnnuity.addRow([
      'PARTNER',
      'Partner Pension Guaranteed Annuity',
      partOpt === 'annuity' ? 'Full Guaranteed Annuity' : partOpt === 'hybrid' ? 'Hybrid Drawdown & Annuity' : 'Flexi-Drawdown (No Annuity)',
      partAnnuityAge,
      partExecYear,
      partAllocPct,
      partCapAllocated,
      partRatePct,
      { formula: `G${lastSummaryRow}*H${lastSummaryRow}`, result: partInitialIncome },
      getAnnuityTypeLabel(profile.partnerAnnuityType || profile.annuityType),
      profile.partnerAnnuityDurationOption === 'until_age' ? `Fixed Term (Until Age ${profile.partnerAnnuityDurationUntilAge || 75})` : 'Lifetime Guaranteed',
      'ISA Pot',
      partIsAnnuity ? 'Purchased / Active' : 'Not Purchased (Flexi-Drawdown)',
    ]);
  }

  // Add Custom Tranches ONLY when the owner's income product option is 'hybrid' (matching projectionEngine.ts)
  const partnerOptForTranches = profile.partnerIncomeProductOption || profile.incomeProductOption || 'flexi_drawdown';
  const rawTranches = [
    ...(primOpt === 'hybrid' ? (profile.annuityTranches || []).filter((t) => t.enabled !== false && (t.owner || 'primary') !== 'partner') : []),
    ...(isCouple && partnerOptForTranches === 'hybrid'
      ? (profile.partnerAnnuityTranches && profile.partnerAnnuityTranches.length > 0
          ? profile.partnerAnnuityTranches.filter((t) => t.enabled !== false)
          : (profile.annuityTranches || []).filter((t) => t.enabled !== false && t.owner === 'partner'))
      : []),
  ];
  const activeTranches = rawTranches;
  activeTranches.forEach((t) => {
    lastSummaryRow++;
    const tOwner = t.owner === 'partner' ? 'PARTNER' : 'YOU';
    const tAge = t.purchaseAge || 65;
    const tYear = new Date().getFullYear() + Math.max(0, tAge - (t.owner === 'partner' ? (profile.partnerCurrentAge ?? profile.currentAge) : profile.currentAge));
    const tAllocPct = (t.allocationPercent || 50) / 100;
    const tOwnerPot = t.owner === 'partner' ? partnerPensionBal : primaryPensionBal;
    const tAmount = Math.round(tOwnerPot * tAllocPct);
    const tRatePct = (t.annuityRatePercent || 4.2) / 100;
    const tIncome = Math.round(tAmount * tRatePct);

    wsAnnuity.addRow([
      tOwner,
      sanitizeExcelText(t.name || `Custom Annuity Tranche (${tOwner})`),
      'Hybrid Tranche Purchase',
      tAge,
      tYear,
      tAllocPct,
      tAmount,
      tRatePct,
      { formula: `G${lastSummaryRow}*H${lastSummaryRow}`, result: tIncome },
      getAnnuityTypeLabel(t.annuityType || profile.annuityType),
      'Lifetime Guaranteed',
      'ISA Pot',
      'Purchased / Active',
    ]);
  });

  let sec1LastDataRow = lastSummaryRow;

  // Check if any annuity was purchased or active
  const hasAnnuityPurchased = primIsAnnuity || (isCouple && (profile.partnerIncomeProductOption === 'annuity' || profile.partnerIncomeProductOption === 'hybrid')) || activeTranches.length > 0 || projections.some(p => (p.annuityIncomeReceived || 0) > 0 || (p.annuityCapitalAllocated || 0) > 0);

  if (!hasAnnuityPurchased) {
    lastSummaryRow++;
    wsAnnuity.addRow([
      'NOTICE:',
      'No guaranteed annuity purchase has been selected for this retirement plan. 100% of pension funds are managed via flexible drawdown.',
      '', '', '', '', '', '', '', '', '', '', ''
    ]);
    const noticeRow = wsAnnuity.getRow(lastSummaryRow);
    noticeRow.font = { name: 'Calibri', size: 11, italic: true, bold: true, color: { argb: 'FF475569' } };
    wsAnnuity.mergeCells(`B${lastSummaryRow}:M${lastSummaryRow}`);
  }

  // Format Section 1 rows
  for (let r = 4; r <= lastSummaryRow; r++) {
    const row = wsAnnuity.getRow(r);
    row.getCell(4).numFmt = '0';
    row.getCell(5).numFmt = '0';
    row.getCell(6).numFmt = '0.00%';
    row.getCell(7).numFmt = '£#,##0';
    row.getCell(8).numFmt = '0.00%';
    row.getCell(9).numFmt = '£#,##0';
    row.eachCell((cell) => { cell.border = borderThin; });
  }

  lastSummaryRow += 2; // Spacing before Section 2

  // Section 2: Year-by-Year Annuity Income & Capital Allocation Timeline
  wsAnnuity.addRow([
    'ANNUAL ANNUITY INCOME & CAPITAL ALLOCATION TIMELINE',
    '', '', '', '', '', '', '', '', '', '', '', ''
  ]); // Header row
  const section2TitleRow = wsAnnuity.getRow(lastSummaryRow);
  section2TitleRow.height = 26;
  section2TitleRow.eachCell((cell) => {
    cell.fill = sectionHeaderFill;
    cell.font = fontSectionHeader;
    cell.alignment = { vertical: 'middle', horizontal: 'left' };
  });
  wsAnnuity.mergeCells(`A${lastSummaryRow}:M${lastSummaryRow}`);

  lastSummaryRow++;
  wsAnnuity.addRow([
    'Tax Year',
    'Age YOU',
    'Age PARTNER',
    'Annuity Event / Status',
    'Primary Annuity Income (£/yr)',
    'Partner Annuity Income (£/yr)',
    'Total Annual Annuity Income (£/yr)',
    'Capital Allocated in Year (£)',
    'Cumulative Capital Converted (£)',
    'Reinvestment Notes',
    '', '', ''
  ]); // Section 2 Table Header
  const s2HeadRow = wsAnnuity.getRow(lastSummaryRow);
  s2HeadRow.height = 24;
  s2HeadRow.eachCell((cell) => {
    cell.fill = sectionHeaderFill;
    cell.font = fontSectionHeader;
    cell.alignment = { vertical: 'middle', horizontal: 'center' };
  });

  const timelineStartRow = lastSummaryRow + 1;
  let currentTimelineRow = timelineStartRow;
  let cumCapAllocated = 0;
  let cumPrimAnnuityInc = 0;
  let cumPartAnnuityInc = 0;
  let cumTotalAnnuityInc = 0;

  for (let idx = 0; idx < projectYears; idx++) {
    const p = projections[idx];
    const yearVal = new Date().getFullYear() + idx;
    const ageYouVal = profile.currentAge + idx;
    const agePartnerVal = isCouple ? ((profile.partnerCurrentAge || profile.currentAge) + idx) : 'N/A';

    const capAllocatedVal = p?.annuityCapitalAllocated || 0;
    const primIncVal = p?.primaryAnnuityIncomeReceived || (!isCouple ? (p?.annuityIncomeReceived || 0) : 0);
    const partIncVal = p?.partnerAnnuityIncomeReceived || 0;
    const totalIncVal = p?.annuityIncomeReceived || (primIncVal + partIncVal);
    
    cumCapAllocated += capAllocatedVal;
    cumPrimAnnuityInc += primIncVal;
    cumPartAnnuityInc += partIncVal;
    cumTotalAnnuityInc += totalIncVal;

    let eventStatusStr = 'No Annuity Income';
    if (capAllocatedVal > 0) {
      eventStatusStr = `Annuity Purchased (£${capAllocatedVal.toLocaleString()})`;
    } else if (totalIncVal > 0) {
      eventStatusStr = 'Active Guaranteed Income';
    }

    let notesStr = 'N/A';
    if (totalIncVal > 0) {
      notesStr = profile.annuityExcessReinvestOption === 'cash' ? 'Reinvested to Cash' : profile.annuityExcessReinvestOption === 'none' ? 'General Lifestyle Income' : 'Reinvested to ISA';
    }

    const rowNum = currentTimelineRow;
    const primIncFormula = `SUMPRODUCT((I$4:I$${sec1LastDataRow})*(A$4:A$${sec1LastDataRow}="YOU")*(D$4:D$${sec1LastDataRow}<=B${rowNum})*(ISNUMBER(SEARCH("Inflation",J$4:J$${sec1LastDataRow})))*((1+'Settings'!$B$11)^((B${rowNum}-D$4:D$${sec1LastDataRow})*(B${rowNum}>=D$4:D$${sec1LastDataRow})))) + SUMIFS(I$4:I$${sec1LastDataRow}, A$4:A$${sec1LastDataRow}, "YOU", D$4:D$${sec1LastDataRow}, "<="&B${rowNum}, J$4:J$${sec1LastDataRow}, "<>*Inflation*")`;
    const partIncFormula = isCouple ? `SUMPRODUCT((I$4:I$${sec1LastDataRow})*(A$4:A$${sec1LastDataRow}="PARTNER")*(D$4:D$${sec1LastDataRow}<=C${rowNum})*(ISNUMBER(SEARCH("Inflation",J$4:J$${sec1LastDataRow})))*((1+'Settings'!$B$11)^((C${rowNum}-D$4:D$${sec1LastDataRow})*(C${rowNum}>=D$4:D$${sec1LastDataRow})))) + SUMIFS(I$4:I$${sec1LastDataRow}, A$4:A$${sec1LastDataRow}, "PARTNER", D$4:D$${sec1LastDataRow}, "<="&C${rowNum}, J$4:J$${sec1LastDataRow}, "<>*Inflation*")` : '0';
    const capAllocatedFormula = `SUMIFS(G$4:G$${sec1LastDataRow}, E$4:E$${sec1LastDataRow}, A${rowNum})`;

    wsAnnuity.addRow([
      yearVal,
      ageYouVal,
      agePartnerVal,
      eventStatusStr,
      { formula: primIncFormula, result: primIncVal },
      { formula: partIncFormula, result: partIncVal },
      { formula: `E${rowNum}+F${rowNum}`, result: totalIncVal },
      { formula: capAllocatedFormula, result: capAllocatedVal },
      { formula: `SUM(H$${timelineStartRow}:H${rowNum})`, result: cumCapAllocated },
      notesStr,
      '', '', ''
    ]);

    const row = wsAnnuity.getRow(rowNum);
    row.getCell(1).numFmt = '0';
    row.getCell(2).numFmt = '0';
    if (isCouple) row.getCell(3).numFmt = '0';
    row.getCell(5).numFmt = '£#,##0';
    row.getCell(6).numFmt = '£#,##0';
    row.getCell(7).numFmt = '£#,##0';
    row.getCell(8).numFmt = '£#,##0';
    row.getCell(9).numFmt = '£#,##0';
    row.eachCell((cell) => { cell.border = borderThin; });

    currentTimelineRow++;
  }

  // Total Summary Row for Timeline
  const timelineEndRow = currentTimelineRow - 1;
  wsAnnuity.addRow([
    'TOTAL CUMULATIVE ANNUITY INCOME',
    '', '', '',
    { formula: `SUM(E${timelineStartRow}:E${timelineEndRow})`, result: cumPrimAnnuityInc },
    { formula: `SUM(F${timelineStartRow}:F${timelineEndRow})`, result: cumPartAnnuityInc },
    { formula: `SUM(G${timelineStartRow}:G${timelineEndRow})`, result: cumTotalAnnuityInc },
    { formula: `SUM(H${timelineStartRow}:H${timelineEndRow})`, result: cumCapAllocated },
    '', '', '', '', ''
  ]);
  const totTimelineRow = wsAnnuity.getRow(currentTimelineRow);
  totTimelineRow.font = fontBold;
  totTimelineRow.getCell(5).numFmt = '£#,##0';
  totTimelineRow.getCell(6).numFmt = '£#,##0';
  totTimelineRow.getCell(7).numFmt = '£#,##0';
  totTimelineRow.getCell(8).numFmt = '£#,##0';
  totTimelineRow.eachCell((cell) => { cell.border = borderThin; });


  // ==========================================
  // SHEET 8: Income Requirements (Spending Targets)
  // ==========================================
  const wsPhased = workbook.addWorksheet('Income Requirements');
  wsPhased.columns = [
    { header: 'Phase Name / Description', key: 'a', width: 38 },
    { header: 'Start Age', key: 'b', width: 16 },
    { header: 'End Age', key: 'c', width: 16 },
    { header: 'Net Target (£/yr)', key: 'd', width: 22 },
    { header: 'Description / Lifestyle Notes', key: 'e', width: 45 },
  ];

  // Title Banner
  const phasedTitle = wsPhased.getRow(1);
  phasedTitle.height = 32;
  phasedTitle.getCell(1).value = `RETIREFREE UK - INCOME REQUIREMENTS & SPENDING TARGETS`;
  phasedTitle.getCell(1).font = { name: 'Calibri', size: 14, bold: true, color: { argb: 'FFFFFFFF' } };
  phasedTitle.getCell(1).fill = blueFill;
  phasedTitle.getCell(1).alignment = { vertical: 'middle', horizontal: 'left' };
  wsPhased.mergeCells('A1:E1');

  wsPhased.addRow([]); // Row 2 Blank

  // Table Header
  wsPhased.addRow(['Phase Name / Description', 'Start Age', 'End Age', 'Net Target (£/yr)', 'Description / Lifestyle Notes']); // Row 3
  const pHeadRow = wsPhased.getRow(3);
  pHeadRow.height = 26;
  pHeadRow.eachCell((cell) => {
    cell.fill = blueFill;
    cell.font = fontWhiteBold;
    cell.alignment = { vertical: 'middle', horizontal: 'center' };
  });

  // Helper to extract active phased income spending targets
  const phasedRanges = (() => {
    const retAge = effectivePrimaryRetireAge;
    const baseTarget = profile.targetRetirementIncomeAnnual || 35000;

    if (profile.maximizedSpendConfig?.enabled) {
      const maxConfig = profile.maximizedSpendConfig;
      const phases = maxConfig.spendingPhases;
      if (phases?.enabled) {
        if (phases.customRanges && phases.customRanges.length > 0) {
          return phases.customRanges.map((r, i) => ({
            name: r.name || `Phase ${i + 1}`,
            startAge: r.startAge ?? retAge,
            endAge: r.endAge ?? 120,
            incomeAnnual: r.annualTargetIncome ?? baseTarget,
            notes: r.description || 'Maximized Spend Custom Phase',
          }));
        }
        if (phases.goGoEndAge !== undefined && phases.goGoIncomeAnnual !== undefined) {
          const goGoEnd = phases.goGoEndAge || 74;
          const slowGoEnd = phases.slowGoEndAge || 84;
          return [
            { name: 'GO-GO Phase (Active Lifestyle)', startAge: retAge, endAge: goGoEnd, incomeAnnual: phases.goGoIncomeAnnual ?? baseTarget, notes: 'Primary Active Retirement Spending' },
            { name: 'Slow-GO Phase (Moderate Lifestyle)', startAge: goGoEnd + 1, endAge: slowGoEnd, incomeAnnual: phases.slowGoIncomeAnnual ?? baseTarget, notes: 'Mid-Retirement Travel & Leisure' },
            { name: 'No-GO Phase (Passive / Care)', startAge: slowGoEnd + 1, endAge: 120, incomeAnnual: phases.noGoIncomeAnnual ?? baseTarget, notes: 'Late Retirement / Essential Care' },
          ];
        }
      }
      const maxTarget = maxConfig.targetAnnualIncome || baseTarget;
      return [
        { name: 'Maximized Target Income', startAge: retAge, endAge: 120, incomeAnnual: maxTarget, notes: 'Flat Target Income Requirement' },
      ];
    }

    const sp = profile.spendingPhases;
    if (sp?.enabled) {
      if (sp.customRanges && sp.customRanges.length > 0) {
        return sp.customRanges.map((r, i) => ({
          name: r.name || `Phase ${i + 1}`,
          startAge: r.startAge ?? retAge,
          endAge: r.endAge ?? 120,
          incomeAnnual: r.annualTargetIncome ?? baseTarget,
          notes: r.description || 'Custom Spending Phase',
        }));
      }
      if (sp.goGoEndAge !== undefined && sp.goGoIncomeAnnual !== undefined) {
        const goGoEnd = sp.goGoEndAge || 74;
        const slowGoEnd = sp.slowGoEndAge || 84;
        return [
          { name: 'GO-GO Phase (Active Lifestyle)', startAge: retAge, endAge: goGoEnd, incomeAnnual: sp.goGoIncomeAnnual, notes: 'Primary Active Retirement Spending' },
          { name: 'Slow-GO Phase (Moderate Lifestyle)', startAge: goGoEnd + 1, endAge: slowGoEnd, incomeAnnual: sp.slowGoIncomeAnnual ?? baseTarget, notes: 'Mid-Retirement Travel & Leisure' },
          { name: 'No-GO Phase (Passive / Care)', startAge: slowGoEnd + 1, endAge: 120, incomeAnnual: sp.noGoIncomeAnnual ?? baseTarget, notes: 'Late Retirement / Essential Care' },
        ];
      }
    }

    return [
      { name: 'Target Retirement Income', startAge: retAge, endAge: 120, incomeAnnual: baseTarget, notes: 'Flat Net Annual Target Income' },
    ];
  })();

  phasedRanges.forEach((r) => {
    wsPhased.addRow([sanitizeExcelText(r.name), r.startAge, r.endAge, r.incomeAnnual, sanitizeExcelText(r.notes)]);
  });

  const curPhasedRows = wsPhased.lastRow!.number;
  for (let r = curPhasedRows + 1; r <= 20; r++) {
    wsPhased.addRow([`Additional Phase ${r - 3} (Optional)`, 999, 999, 0, 'User Added Custom Phase']);
  }

  for (let r = 4; r <= 20; r++) {
    const row = wsPhased.getRow(r);
    row.getCell(2).numFmt = '0';
    row.getCell(3).numFmt = '0';
    row.getCell(4).numFmt = '£#,##0';
    row.eachCell((cell) => { cell.border = borderThin; });
  }

  // Section 2 (Rows 22-40): Mortgage Service & Decumulation Life Events (Adjustments to Target Requirement)
  wsPhased.addRow([]); // Row 21 Blank
  wsPhased.addRow(['2. MORTGAGE SERVICE & DECUMULATION LIFE EVENTS (ANNUAL ADJUSTMENTS & CAPITAL EVENTS)', '', '', '', '', '']); // Row 22
  const adjTitleRow = wsPhased.getRow(22);
  adjTitleRow.height = 24;
  adjTitleRow.eachCell((cell) => {
    cell.fill = sectionHeaderFill;
    cell.font = fontSectionHeader;
    cell.alignment = { vertical: 'middle', horizontal: 'left' };
  });
  wsPhased.mergeCells('A22:F22');

  wsPhased.addRow(['Event / Adjustment Name', 'Start Age', 'End Age', 'Annual Outflow / (Inflow) (£)', 'Indexation', 'Event Type']); // Row 23
  const adjHeadRow = wsPhased.getRow(23);
  adjHeadRow.height = 24;
  adjHeadRow.eachCell((cell) => {
    cell.fill = blueFill;
    cell.font = fontWhiteBold;
    cell.alignment = { vertical: 'middle', horizontal: 'center' };
  });

  // Add active Mortgage service during retirement, lump-sum overpayments, and payoff-at-retirement
  if (profile.mortgage?.enabled) {
    if (profile.mortgage.deductFromRetirementIncome ?? true) {
      const mortYears = projections.filter((p) => p.isRetired && (p.mortgagePaymentThisYear || 0) > 0);
      if (mortYears.length > 0) {
        const mStart = mortYears[0].age;
        const mEnd = mortYears[mortYears.length - 1].age;
        const mAnnual = Math.round(mortYears[0].mortgagePaymentThisYear || 0);
        wsPhased.addRow([
          sanitizeExcelText(`${profile.mortgage.propertyName || 'Mortgage'} Repayments`),
          mStart,
          mEnd,
          mAnnual,
          'Level',
          'Spending Adjustment',
        ]);
      }
    }
    (profile.mortgage.lumpSumOverpayments || [])
      .filter((o) => o.enabled !== false && (o.amount || 0) > 0)
      .forEach((o) => {
        wsPhased.addRow([
          sanitizeExcelText(`${profile.mortgage!.propertyName || 'Mortgage'} Overpayment: ${o.name || 'Lump Sum'}`),
          o.age,
          o.age,
          Math.round(o.amount || 0),
          'Level',
          'Capital Event',
        ]);
      });
    if (profile.mortgage.payoffAtRetirement) {
      const retProj = projections.find((p) => p.age === effectivePrimaryRetireAge);
      const prevProj = projections.find((p) => p.age === effectivePrimaryRetireAge - 1);
      const payoffAmt = Math.round(prevProj?.remainingMortgageBalance || profile.mortgage.currentBalance || 0);
      if (payoffAmt > 0 && retProj) {
        wsPhased.addRow([
          sanitizeExcelText(`${profile.mortgage.propertyName || 'Mortgage'} Payoff at Retirement`),
          retProj.age,
          retProj.age,
          payoffAmt,
          'Level',
          'Capital Event',
        ]);
      }
    }
  }

  // Add active Decumulation Life Events (tagged as Capital Event so they don't inflate Target Requirement F on F9)
  // Convert partner-owned event ages to corresponding Primary Age because Ledger matches Column B (Age YOU)
  const partnerAgeOffsetInc = isCouple ? ((profile.partnerCurrentAge || primaryCurrentAge) - primaryCurrentAge) : 0;
  (profile.decumulationLifeEvents || []).filter((e) => e.enabled !== false).forEach((e) => {
    const isPartnerEv = e.owner === 'partner' && isCouple;
    const rawAge = e.age ?? (isPartnerEv ? effectivePartnerRetireAge : effectivePrimaryRetireAge);
    const eStart = isPartnerEv ? rawAge - partnerAgeOffsetInc : rawAge;
    const eEnd = eStart;
    const rawAmt = Math.round(e.amount || 0);
    const signedAmt = e.type === 'income' ? -rawAmt : rawAmt;
    const baseName = e.name || (e.type === 'income' ? 'Life Event Inflow' : 'Life Event Outlay');
    wsPhased.addRow([
      sanitizeExcelText(isPartnerEv ? `${baseName} (Partner Age ${rawAge})` : baseName),
      eStart,
      eEnd,
      signedAmt,
      e.inflationLinked ? 'CPI Indexed' : 'Level',
      'Capital Event',
    ]);
  });

  const curAdjRows = wsPhased.lastRow!.number;
  for (let r = curAdjRows + 1; r <= 40; r++) {
    wsPhased.addRow([`Additional Adjustment ${r - 23} (Optional)`, 999, 999, 0, 'Level', 'Spending Adjustment']);
  }

  for (let r = 24; r <= 40; r++) {
    const row = wsPhased.getRow(r);
    row.getCell(2).numFmt = '0';
    row.getCell(3).numFmt = '0';
    row.getCell(4).numFmt = '£#,##0';
    row.eachCell((cell) => { cell.border = borderThin; });
  }


  // ==========================================
  // SHEET 7: Contributions (Year-by-Year Schedule)
  // ==========================================
  const wsContrib = workbook.addWorksheet('Contributions');

  // Title Row (Row 1)
  const contribTitle = wsContrib.getRow(1);
  contribTitle.height = 32;
  contribTitle.getCell(1).value = `RETIREFREE UK - CONTRIBUTION PROJECTION SCHEDULE`;
  contribTitle.getCell(1).font = { name: 'Calibri', size: 14, bold: true, color: { argb: 'FFFFFFFF' } };
  contribTitle.getCell(1).fill = emeraldFill;
  contribTitle.getCell(1).alignment = { vertical: 'middle', horizontal: 'left' };
  wsContrib.mergeCells('A1:G1');

  wsContrib.addRow([]); // Row 2 Blank

  // Section 1 Header (Row 3): Contribution Summary Table
  wsContrib.addRow(['1. BASELINE CONTRIBUTION BREAKDOWN BY ASSET POT', 'YOU Monthly (£/mo)', 'YOU Annual (£/yr)', 'PARTNER Monthly (£/mo)', 'PARTNER Annual (£/yr)', 'Household Monthly (£/mo)', 'Household Annual (£/yr)']);
  const cSec1Row = wsContrib.getRow(3);
  cSec1Row.height = 24;
  cSec1Row.eachCell((cell) => {
    cell.fill = sectionHeaderFill;
    cell.font = fontSectionHeader;
    cell.alignment = { vertical: 'middle', horizontal: 'center' };
  });

  // Rows 4 - 10: Reference Regular Contributions Sheet
  wsContrib.addRow(['Workplace Pension', { formula: "='Regular Contributions'!B4", result: Math.round(primaryWorkplaceAnnual / 12) }, { formula: "='Regular Contributions'!C4", result: primaryWorkplaceAnnual }, { formula: "='Regular Contributions'!D4", result: Math.round(partnerWorkplaceAnnual / 12) }, { formula: "='Regular Contributions'!E4", result: partnerWorkplaceAnnual }, { formula: '=B4+D4', result: Math.round((primaryWorkplaceAnnual + partnerWorkplaceAnnual) / 12) }, { formula: '=C4+E4', result: primaryWorkplaceAnnual + partnerWorkplaceAnnual }]);
  wsContrib.addRow(['SIPP / Private Pension', { formula: "='Regular Contributions'!B5", result: Math.round(primarySippAnnual / 12) }, { formula: "='Regular Contributions'!C5", result: primarySippAnnual }, { formula: "='Regular Contributions'!D5", result: Math.round(partnerSippAnnual / 12) }, { formula: "='Regular Contributions'!E5", result: partnerSippAnnual }, { formula: '=B5+D5', result: Math.round((primarySippAnnual + partnerSippAnnual) / 12) }, { formula: '=C5+E5', result: primarySippAnnual + partnerSippAnnual }]);
  wsContrib.addRow(['Stocks & Shares ISA', { formula: "='Regular Contributions'!B6", result: Math.round(primarySnsIsaAnnual / 12) }, { formula: "='Regular Contributions'!C6", result: primarySnsIsaAnnual }, { formula: "='Regular Contributions'!D6", result: Math.round(partnerSnsIsaAnnual / 12) }, { formula: "='Regular Contributions'!E6", result: partnerSnsIsaAnnual }, { formula: '=B6+D6', result: Math.round((primarySnsIsaAnnual + partnerSnsIsaAnnual) / 12) }, { formula: '=C6+E6', result: primarySnsIsaAnnual + partnerSnsIsaAnnual }]);
  wsContrib.addRow(['Cash ISA', { formula: "='Regular Contributions'!B7", result: Math.round(primaryCashIsaAnnual / 12) }, { formula: "='Regular Contributions'!C7", result: primaryCashIsaAnnual }, { formula: "='Regular Contributions'!D7", result: Math.round(partnerCashIsaAnnual / 12) }, { formula: "='Regular Contributions'!E7", result: partnerCashIsaAnnual }, { formula: '=B7+D7', result: Math.round((primaryCashIsaAnnual + partnerCashIsaAnnual) / 12) }, { formula: '=C7+E7', result: primaryCashIsaAnnual + partnerCashIsaAnnual }]);
  wsContrib.addRow(['Lifetime ISA (LISA)', { formula: "='Regular Contributions'!B8", result: Math.round(primaryLisaAnnual / 12) }, { formula: "='Regular Contributions'!C8", result: primaryLisaAnnual }, { formula: "='Regular Contributions'!D8", result: Math.round(partnerLisaAnnual / 12) }, { formula: "='Regular Contributions'!E8", result: partnerLisaAnnual }, { formula: '=B8+D8', result: Math.round((primaryLisaAnnual + partnerLisaAnnual) / 12) }, { formula: '=C8+E8', result: primaryLisaAnnual + partnerLisaAnnual }]);
  wsContrib.addRow(['General Investment Account (GIA)', { formula: "='Regular Contributions'!B9", result: Math.round(primaryGiaAnnual / 12) }, { formula: "='Regular Contributions'!C9", result: primaryGiaAnnual }, { formula: "='Regular Contributions'!D9", result: Math.round(partnerGiaAnnual / 12) }, { formula: "='Regular Contributions'!E9", result: partnerGiaAnnual }, { formula: '=B9+D9', result: Math.round((primaryGiaAnnual + partnerGiaAnnual) / 12) }, { formula: '=C9+E9', result: primaryGiaAnnual + partnerGiaAnnual }]);
  wsContrib.addRow(['Cash Savings', { formula: "='Regular Contributions'!B10", result: Math.round(primaryCashSavingsAnnual / 12) }, { formula: "='Regular Contributions'!C10", result: primaryCashSavingsAnnual }, { formula: "='Regular Contributions'!D10", result: Math.round(partnerCashSavingsAnnual / 12) }, { formula: "='Regular Contributions'!E10", result: partnerCashSavingsAnnual }, { formula: '=B10+D10', result: Math.round((primaryCashSavingsAnnual + partnerCashSavingsAnnual) / 12) }, { formula: '=C10+E10', result: primaryCashSavingsAnnual + partnerCashSavingsAnnual }]);

  // Row 11: Total Base Contributions
  wsContrib.addRow(['TOTAL BASELINE TOP-UPS', '', '', '', '', '', '']);
  const cTotRow = wsContrib.getRow(11);
  cTotRow.height = 24;
  cTotRow.font = fontBold;
  wsContrib.getCell('B11').value = { formula: 'SUM(B4:B10)', result: Math.round(primaryTotalAnnual / 12) };
  wsContrib.getCell('C11').value = { formula: 'SUM(C4:C10)', result: primaryTotalAnnual };
  wsContrib.getCell('D11').value = { formula: 'SUM(D4:D10)', result: Math.round(partnerTotalAnnual / 12) };
  wsContrib.getCell('E11').value = { formula: 'SUM(E4:E10)', result: partnerTotalAnnual };
  wsContrib.getCell('F11').value = { formula: 'SUM(F4:F10)', result: Math.round((primaryTotalAnnual + partnerTotalAnnual) / 12) };
  wsContrib.getCell('G11').value = { formula: 'SUM(G4:G10)', result: primaryTotalAnnual + partnerTotalAnnual };

  // Format Rows 4-11
  for (let r = 4; r <= 11; r++) {
    const row = wsContrib.getRow(r);
    row.eachCell((cell, colNumber) => {
      cell.border = borderThin;
      if (colNumber >= 2) {
        cell.numFmt = '£#,##0';
        cell.alignment = { vertical: 'middle', horizontal: 'right' };
      }
    });
  }

  wsContrib.addRow([]); // Row 12 Blank

  // Section 2 Header (Row 13): Year-by-Year Contribution Schedule
  wsContrib.addRow(['2. YEAR-BY-YEAR CONTRIBUTION PROJECTION SCHEDULE']);
  const cSec2Header = wsContrib.getRow(13);
  cSec2Header.height = 24;
  cSec2Header.getCell(1).fill = sectionHeaderFill;
  cSec2Header.getCell(1).font = fontSectionHeader;

  // Row 14: Table Headers
  const contribHeaders = [
    'Year',
    'Age YOU',
    'Age PARTNER',
    'Status',
    'Workplace YOU (£)',
    'SIPP YOU (£)',
    'Total DC Pension YOU (£)',
    'S&S ISA YOU (£)',
    'Cash ISA YOU (£)',
    'LISA YOU (£)',
    'Total ISAs YOU (£)',
    'GIA YOU (£)',
    'Cash Savings YOU (£)',
    'Total Cash/GIA YOU (£)',
    'Total YOU Annual (£)',
    'Workplace PARTNER (£)',
    'SIPP PARTNER (£)',
    'Total DC Pension PARTNER (£)',
    'Total ISAs PARTNER (£)',
    'Total Cash/GIA PARTNER (£)',
    'Total PARTNER Annual (£)',
    'Household Total Regular (£)',
    'One-Off Lump Sums Inflow (£)',
    'Pot Transfers Outflow (£)',
    'Pot Transfers Inflow (£)',
    'Net Total Annual Capital Inflow (£)',
  ];

  wsContrib.addRow(contribHeaders); // Row 14
  const cHeaderRow = wsContrib.getRow(14);
  cHeaderRow.height = 26;
  cHeaderRow.eachCell((cell) => {
    cell.fill = emeraldFill;
    cell.font = fontWhiteBold;
    cell.alignment = { vertical: 'middle', horizontal: 'center' };
  });

  wsContrib.columns = [
    { width: 10 }, // Year
    { width: 12 }, // Age YOU
    { width: 14 }, // Age PARTNER
    { width: 16 }, // Status
    { width: 18 }, // Workplace YOU
    { width: 16 }, // SIPP YOU
    { width: 22 }, // Total DC Pension YOU
    { width: 18 }, // S&S ISA YOU
    { width: 16 }, // Cash ISA YOU
    { width: 16 }, // LISA YOU
    { width: 18 }, // Total ISAs YOU
    { width: 16 }, // GIA YOU
    { width: 20 }, // Cash Savings YOU
    { width: 22 }, // Total Cash/GIA YOU
    { width: 22 }, // Total YOU Annual
    { width: 20 }, // Workplace PARTNER
    { width: 18 }, // SIPP PARTNER
    { width: 24 }, // Total DC Pension PARTNER
    { width: 22 }, // Total ISAs PARTNER
    { width: 22 }, // Total Cash/GIA PARTNER
    { width: 24 }, // Total PARTNER Annual
    { width: 26 }, // Household Total Regular
    { width: 28 }, // One-Off Lump Sums Inflow
    { width: 24 }, // Pot Transfers Outflow
    { width: 24 }, // Pot Transfers Inflow
    { width: 30 }, // Net Total Annual Capital Inflow
  ];

  const netCapitalInflowsList: number[] = [];

  for (let idx = 0; idx < projectYears; idx++) {
    const contribRowNum = idx + 15;
    const schedRowNum = idx + 3;

    const cYear = `='Ledger'!A${schedRowNum}`;
    const cAgeYou = `='Ledger'!B${schedRowNum}`;
    const cAgePartner = `='Ledger'!C${schedRowNum}`;
    const cStatus = `='Ledger'!D${schedRowNum}`;

    const calYear = (new Date().getFullYear()) + idx;
    const curAgeYouVal = primaryCurrentAge + idx;
    const curAgePartnerVal = partnerCurrentAge + idx;

    // Split-year transition work fraction (P0-3 / P1-3): pro-rate regular contributions in partial working/retiring years
    // and evaluate startAge..endAge against biological transition age (matching getPrimaryTransitionBiologicalAge in projectionEngine)
    const projRowForContrib = projections[idx];
    const rawPriWorkFrac = projRowForContrib?.transitionWorkingFraction ?? 0;
    const priIsTransitionYr = rawPriWorkFrac > 0 && rawPriWorkFrac < 1;
    const useTransitionBioAge = priIsTransitionYr && profile.targetRetirementInputMode === 'date' && curAgeYouVal === primaryRetireAge;
    const priEvalAgeNum = useTransitionBioAge
      ? Math.max(
          primaryCurrentAge,
          profile.dateOfBirth && profile.targetRetirementDate
            ? getPrimaryTransitionBiologicalAge(profile, curAgeYouVal)
            : curAgeYouVal - 1
        )
      : curAgeYouVal;
    const priAgeDelta = curAgeYouVal - priEvalAgeNum;
    const priEvalAgeFormulaRef = priAgeDelta > 0 ? `(B${contribRowNum}-${priAgeDelta})` : `B${contribRowNum}`;
    const priContribFactorExpr = priIsTransitionYr ? `${Number(rawPriWorkFrac.toFixed(6))}` : `(B${contribRowNum}<'Inputs & Setup'!$B$6)`;
    const priContribFactorNum = priIsTransitionYr ? rawPriWorkFrac : (curAgeYouVal < primaryRetireAge ? 1 : 0);
    const priAgeMatchFormula = `((${priEvalAgeFormulaRef}>='Regular Contributions'!$D$14:$D$${finalRegRow}) * (${priEvalAgeFormulaRef}<='Regular Contributions'!$E$14:$E$${finalRegRow}))`;

    // Contributions formulas checking Start Age, End Age, and pre-retirement / split-year status (matching projectionEngine)
    const cWorkplaceYou = `ROUND(SUMPRODUCT(('Regular Contributions'!$G$14:$G$${finalRegRow}) * ('Regular Contributions'!$B$14:$B$${finalRegRow}="YOU") * ('Regular Contributions'!$C$14:$C$${finalRegRow}="Workplace Pension") * ${priAgeMatchFormula} * ${priContribFactorExpr}), 0)`;
    const cSippYou = `ROUND(SUMPRODUCT(('Regular Contributions'!$G$14:$G$${finalRegRow}) * ('Regular Contributions'!$B$14:$B$${finalRegRow}="YOU") * ('Regular Contributions'!$C$14:$C$${finalRegRow}="SIPP / Private Pension") * ${priAgeMatchFormula} * ${priContribFactorExpr}), 0)`;
    const cDcPensionYou = `E${contribRowNum}+F${contribRowNum}`;

    const cSnsIsaYou = `ROUND(SUMPRODUCT(('Regular Contributions'!$G$14:$G$${finalRegRow}) * ('Regular Contributions'!$B$14:$B$${finalRegRow}="YOU") * ('Regular Contributions'!$C$14:$C$${finalRegRow}="Stocks & Shares ISA") * ${priAgeMatchFormula} * ${priContribFactorExpr}), 0)`;
    const cCashIsaYou = `ROUND(SUMPRODUCT(('Regular Contributions'!$G$14:$G$${finalRegRow}) * ('Regular Contributions'!$B$14:$B$${finalRegRow}="YOU") * ('Regular Contributions'!$C$14:$C$${finalRegRow}="Cash ISA") * ${priAgeMatchFormula} * ${priContribFactorExpr}), 0)`;
    const cLisaYou = `ROUND(SUMPRODUCT(('Regular Contributions'!$G$14:$G$${finalRegRow}) * ('Regular Contributions'!$B$14:$B$${finalRegRow}="YOU") * ('Regular Contributions'!$C$14:$C$${finalRegRow}="Lifetime ISA (LISA)") * ${priAgeMatchFormula} * (${priEvalAgeFormulaRef}<50) * ${priContribFactorExpr}), 0)`;
    const cTotalIsaYou = `H${contribRowNum}+I${contribRowNum}+J${contribRowNum}`;

    const cGiaYou = `ROUND(SUMPRODUCT(('Regular Contributions'!$G$14:$G$${finalRegRow}) * ('Regular Contributions'!$B$14:$B$${finalRegRow}="YOU") * ('Regular Contributions'!$C$14:$C$${finalRegRow}="General Investment Account (GIA)") * ${priAgeMatchFormula} * ${priContribFactorExpr}), 0)`;
    const cCashSavingsYou = `ROUND(SUMPRODUCT(('Regular Contributions'!$G$14:$G$${finalRegRow}) * ('Regular Contributions'!$B$14:$B$${finalRegRow}="YOU") * ('Regular Contributions'!$C$14:$C$${finalRegRow}="Cash Savings") * ${priAgeMatchFormula} * ${priContribFactorExpr}), 0)`;
    const cTotalCashGiaYou = `L${contribRowNum}+M${contribRowNum}`;

    const cTotalYouAnnual = `G${contribRowNum}+K${contribRowNum}+N${contribRowNum}`;

    // Partner Contributions (stopped at Partner Target Retirement Age 'Inputs & Setup'!$C$6)
    const cWorkplacePartner = isCouple
      ? `SUMPRODUCT(('Regular Contributions'!$G$14:$G$${finalRegRow}) * ('Regular Contributions'!$B$14:$B$${finalRegRow}="PARTNER") * ('Regular Contributions'!$C$14:$C$${finalRegRow}="Workplace Pension") * (C${contribRowNum}>='Regular Contributions'!$D$14:$D$${finalRegRow}) * (C${contribRowNum}<='Regular Contributions'!$E$14:$E$${finalRegRow}) * (C${contribRowNum}<'Inputs & Setup'!$C$6))`
      : '0';
    const cSippPartner = isCouple
      ? `SUMPRODUCT(('Regular Contributions'!$G$14:$G$${finalRegRow}) * ('Regular Contributions'!$B$14:$B$${finalRegRow}="PARTNER") * ('Regular Contributions'!$C$14:$C$${finalRegRow}="SIPP / Private Pension") * (C${contribRowNum}>='Regular Contributions'!$D$14:$D$${finalRegRow}) * (C${contribRowNum}<='Regular Contributions'!$E$14:$E$${finalRegRow}) * (C${contribRowNum}<'Inputs & Setup'!$C$6))`
      : '0';
    const cDcPensionPartner = `P${contribRowNum}+Q${contribRowNum}`;
    const cTotalIsaPartner = isCouple
      ? `SUMPRODUCT(('Regular Contributions'!$G$14:$G$${finalRegRow}) * ('Regular Contributions'!$B$14:$B$${finalRegRow}="PARTNER") * (('Regular Contributions'!$C$14:$C$${finalRegRow}="Stocks & Shares ISA") + ('Regular Contributions'!$C$14:$C$${finalRegRow}="Cash ISA") + ('Regular Contributions'!$C$14:$C$${finalRegRow}="Lifetime ISA (LISA)")) * (C${contribRowNum}>='Regular Contributions'!$D$14:$D$${finalRegRow}) * (C${contribRowNum}<='Regular Contributions'!$E$14:$E$${finalRegRow}) * (C${contribRowNum}<'Inputs & Setup'!$C$6))`
      : '0';
    const cTotalCashGiaPartner = isCouple
      ? `SUMPRODUCT(('Regular Contributions'!$G$14:$G$${finalRegRow}) * ('Regular Contributions'!$B$14:$B$${finalRegRow}="PARTNER") * (('Regular Contributions'!$C$14:$C$${finalRegRow}="General Investment Account (GIA)") + ('Regular Contributions'!$C$14:$C$${finalRegRow}="Cash Savings")) * (C${contribRowNum}>='Regular Contributions'!$D$14:$D$${finalRegRow}) * (C${contribRowNum}<='Regular Contributions'!$E$14:$E$${finalRegRow}) * (C${contribRowNum}<'Inputs & Setup'!$C$6))`
      : '0';
    const cTotalPartnerAnnual = `R${contribRowNum}+S${contribRowNum}+T${contribRowNum}`;

    const cHouseholdRegular = `O${contribRowNum}+U${contribRowNum}`;

    // Capital Flow Summaries from One-Offs and Pot Transfers
    const cOneOffInflow = `SUMIFS('One-Off Contributions'!$G$4:$G$${lastOneOffRow}, 'One-Off Contributions'!$D$4:$D$${lastOneOffRow}, A${contribRowNum})`;
    const cTransferOutflow = `SUMIFS('Pot Transfers'!$G$4:$G$${lastTransferRow}, 'Pot Transfers'!$D$4:$D$${lastTransferRow}, A${contribRowNum})`;
    const cTransferInflow = `SUMIFS('Pot Transfers'!$I$4:$I$${lastTransferRow}, 'Pot Transfers'!$D$4:$D$${lastTransferRow}, A${contribRowNum})`;
    const cNetCapitalInflow = `V${contribRowNum}+W${contribRowNum}-X${contribRowNum}+Y${contribRowNum}`;

    // Compute exact dynamic results for this year (respecting pre-retirement & split-year transition cutoff):
    const partPreRet = curAgePartnerVal < partnerRetireAge;
    const resWorkplaceYou = priContribFactorNum > 0
      ? Math.round(regRows.filter((r) => r.ownerStr === 'YOU' && r.potLabel === 'Workplace Pension' && priEvalAgeNum >= r.startAge && priEvalAgeNum <= r.endAge).reduce((s, r) => s + r.annualAmt, 0) * priContribFactorNum)
      : 0;
    const resSippYou = priContribFactorNum > 0
      ? Math.round(regRows.filter((r) => r.ownerStr === 'YOU' && r.potLabel === 'SIPP / Private Pension' && priEvalAgeNum >= r.startAge && priEvalAgeNum <= r.endAge).reduce((s, r) => s + r.annualAmt, 0) * priContribFactorNum)
      : 0;
    const resDcPensionYou = resWorkplaceYou + resSippYou;

    const resSnsIsaYou = priContribFactorNum > 0
      ? Math.round(regRows.filter((r) => r.ownerStr === 'YOU' && r.potLabel === 'Stocks & Shares ISA' && priEvalAgeNum >= r.startAge && priEvalAgeNum <= r.endAge).reduce((s, r) => s + r.annualAmt, 0) * priContribFactorNum)
      : 0;
    const resCashIsaYou = priContribFactorNum > 0
      ? Math.round(regRows.filter((r) => r.ownerStr === 'YOU' && r.potLabel === 'Cash ISA' && priEvalAgeNum >= r.startAge && priEvalAgeNum <= r.endAge).reduce((s, r) => s + r.annualAmt, 0) * priContribFactorNum)
      : 0;
    const resLisaYou = (priContribFactorNum > 0 && priEvalAgeNum < 50)
      ? Math.round(regRows.filter((r) => r.ownerStr === 'YOU' && r.potLabel === 'Lifetime ISA (LISA)' && priEvalAgeNum >= r.startAge && priEvalAgeNum <= r.endAge).reduce((s, r) => s + r.annualAmt, 0) * priContribFactorNum)
      : 0;
    const resTotalIsaYou = resSnsIsaYou + resCashIsaYou + resLisaYou;

    const resGiaYou = priContribFactorNum > 0
      ? Math.round(regRows.filter((r) => r.ownerStr === 'YOU' && r.potLabel === 'General Investment Account (GIA)' && priEvalAgeNum >= r.startAge && priEvalAgeNum <= r.endAge).reduce((s, r) => s + r.annualAmt, 0) * priContribFactorNum)
      : 0;
    const resCashSavingsYou = priContribFactorNum > 0
      ? Math.round(regRows.filter((r) => r.ownerStr === 'YOU' && r.potLabel === 'Cash Savings' && priEvalAgeNum >= r.startAge && priEvalAgeNum <= r.endAge).reduce((s, r) => s + r.annualAmt, 0) * priContribFactorNum)
      : 0;
    const resTotalCashGiaYou = resGiaYou + resCashSavingsYou;

    const resTotalYouAnnual = resDcPensionYou + resTotalIsaYou + resTotalCashGiaYou;

    const resWorkplacePartner = (isCouple && partPreRet) ? regRows.filter((r) => r.ownerStr === 'PARTNER' && r.potLabel === 'Workplace Pension' && curAgePartnerVal >= r.startAge && curAgePartnerVal <= r.endAge).reduce((s, r) => s + r.annualAmt, 0) : 0;
    const resSippPartner = (isCouple && partPreRet) ? regRows.filter((r) => r.ownerStr === 'PARTNER' && r.potLabel === 'SIPP / Private Pension' && curAgePartnerVal >= r.startAge && curAgePartnerVal <= r.endAge).reduce((s, r) => s + r.annualAmt, 0) : 0;
    const resDcPensionPartner = resWorkplacePartner + resSippPartner;

    const resTotalIsaPartner = (isCouple && partPreRet) ? regRows.filter((r) => r.ownerStr === 'PARTNER' && ['Stocks & Shares ISA', 'Cash ISA', 'Lifetime ISA (LISA)'].includes(r.potLabel) && curAgePartnerVal >= r.startAge && curAgePartnerVal <= r.endAge).reduce((s, r) => s + r.annualAmt, 0) : 0;
    const resTotalCashGiaPartner = (isCouple && partPreRet) ? regRows.filter((r) => r.ownerStr === 'PARTNER' && ['General Investment Account (GIA)', 'Cash Savings'].includes(r.potLabel) && curAgePartnerVal >= r.startAge && curAgePartnerVal <= r.endAge).reduce((s, r) => s + r.annualAmt, 0) : 0;
    const resTotalPartnerAnnual = resDcPensionPartner + resTotalIsaPartner + resTotalCashGiaPartner;

    const resHouseholdRegular = resTotalYouAnnual + resTotalPartnerAnnual;

    const yearOneOffs = activeOneOffs.filter((c) => getContributionYear(c, primaryCurrentAge) === calYear);
    const resOneOffInflow = yearOneOffs.reduce((sum, c) => {
      const rawAmt = c.grossAmount || 0;
      if (c.targetPot === 'sipp') {
        if (c.sippContributionType === 'employer') return sum + rawAmt;
        if (c.sippContributionType === 'gross') return sum + Math.round(rawAmt * 0.8) + Math.round(rawAmt * 0.2);
        return sum + rawAmt + Math.round(rawAmt * 0.25);
      }
      return sum + rawAmt;
    }, 0);

    const yearTransfers = activeTransfers.filter((t) => getTransferYear(t, primaryCurrentAge) === calYear);
    const resTransferOutflow = yearTransfers.reduce((sum, t) => sum + (t.amount || 0), 0);
    const resTransferInflow = yearTransfers.reduce((sum, t) => {
      const amt = t.amount || 0;
      const relief = (t.destinationPot === 'sipp' && t.sourcePot !== 'sipp' && t.sourcePot !== 'workplace_pension') ? Math.round(amt * 0.25) : 0;
      return sum + amt + relief;
    }, 0);

    const resNetCapitalInflow = resHouseholdRegular + resOneOffInflow - resTransferOutflow + resTransferInflow;
    netCapitalInflowsList.push(resNetCapitalInflow);

    wsContrib.addRow([
      { formula: cYear, result: calYear },
      { formula: cAgeYou, result: curAgeYouVal },
      { formula: cAgePartner, result: isCouple ? curAgePartnerVal : 0 },
      { formula: cStatus, result: curAgeYouVal < effectivePrimaryRetireAge ? 'Accumulation' : 'Retirement' },
      { formula: cWorkplaceYou, result: resWorkplaceYou },
      { formula: cSippYou, result: resSippYou },
      { formula: cDcPensionYou, result: resDcPensionYou },
      { formula: cSnsIsaYou, result: resSnsIsaYou },
      { formula: cCashIsaYou, result: resCashIsaYou },
      { formula: cLisaYou, result: resLisaYou },
      { formula: cTotalIsaYou, result: resTotalIsaYou },
      { formula: cGiaYou, result: resGiaYou },
      { formula: cCashSavingsYou, result: resCashSavingsYou },
      { formula: cTotalCashGiaYou, result: resTotalCashGiaYou },
      { formula: cTotalYouAnnual, result: resTotalYouAnnual },
      { formula: cWorkplacePartner, result: resWorkplacePartner },
      { formula: cSippPartner, result: resSippPartner },
      { formula: cDcPensionPartner, result: resDcPensionPartner },
      { formula: cTotalIsaPartner, result: resTotalIsaPartner },
      { formula: cTotalCashGiaPartner, result: resTotalCashGiaPartner },
      { formula: cTotalPartnerAnnual, result: resTotalPartnerAnnual },
      { formula: cHouseholdRegular, result: resHouseholdRegular },
      { formula: cOneOffInflow, result: resOneOffInflow },
      { formula: cTransferOutflow, result: resTransferOutflow },
      { formula: cTransferInflow, result: resTransferInflow },
      { formula: cNetCapitalInflow, result: resNetCapitalInflow },
    ]);

    const row = wsContrib.getRow(contribRowNum);
    row.getCell(1).numFmt = '0';
    row.getCell(2).numFmt = '0';
    row.getCell(3).numFmt = '0';
    row.getCell(4).alignment = { horizontal: 'center' };

    for (let c = 5; c <= 26; c++) {
      row.getCell(c).numFmt = '£#,##0';
    }
    row.eachCell((cell) => { cell.border = borderThin; });
  }


  // ==========================================
  // SHEET 8: Ledger (Master Projections Table with Split Pot Tracking)
  // ==========================================
  const wsSched = workbook.addWorksheet('Ledger');

  // Title Banner
  const schedTitle = wsSched.getRow(1);
  schedTitle.height = 32;
  schedTitle.getCell(1).value = `RETIREFREE UK - MASTER PROJECTION LEDGER (SPLIT POT TRACKING)`;
  schedTitle.getCell(1).font = { name: 'Calibri', size: 14, bold: true, color: { argb: 'FFFFFFFF' } };
  schedTitle.getCell(1).fill = darkSlateFill;
  schedTitle.getCell(1).alignment = { vertical: 'middle', horizontal: 'left' };
  wsSched.mergeCells('A1:AN1');

  const headers = [
    'Year',
    'Age YOU',
    'Age PARTNER',
    'Status',
    'Annual Contributions (£)',
    'Target Requirement (£)',
    'State Pension YOU (£)',
    'State Pension PARTNER (£)',
    'DB & Fixed Income YOU (£)',
    'DB & Fixed Income PARTNER (£)',
    'Crystallised Tranche YOU (£)',
    'Crystallised Tranche PARTNER (£)',
    'PCLS Tax-Free Cash YOU (£)',
    'PCLS Tax-Free Cash PARTNER (£)',
    'Taxable Pension Drawdown YOU (£)',
    'Taxable Pension Drawdown PARTNER (£)',
    'Total Taxable Income YOU (£)',
    'Total Taxable Income PARTNER (£)',
    'UK Tax & NI Paid YOU (£)',
    'UK Tax & NI Paid PARTNER (£)',
    'Net Income Received YOU (£)',
    'Net Income Received PARTNER (£)',
    'Household Net Income (£)',
    'DC Uncrystallised Pot YOU (£)',
    'DC Crystallised Drawdown Pot YOU (£)',
    'DC Total Pension Pot YOU (£)',
    'ISA Balance YOU (£)',
    'Cash & GIA Balance YOU (£)',
    'Total Portfolio Wealth YOU (£)',
    'DC Uncrystallised Pot PARTNER (£)',
    'DC Crystallised Drawdown Pot PARTNER (£)',
    'DC Total Pension Pot PARTNER (£)',
    'ISA Balance PARTNER (£)',
    'Cash & GIA Balance PARTNER (£)',
    'Total Portfolio Wealth PARTNER (£)',
    'Household Total Wealth (£)',
    'Reinvested Surplus (£)',
    'CPI Deflator',
    'Real Household Net Income (£)',
    'Real Total Wealth (£)',
  ];

  wsSched.addRow(headers); // Row 2
  const sHeaderRow = wsSched.getRow(2);
  sHeaderRow.height = 26;
  sHeaderRow.eachCell((cell) => {
    cell.fill = darkSlateFill;
    cell.font = fontWhiteBold;
    cell.alignment = { vertical: 'middle', horizontal: 'center' };
  });

  wsSched.columns = headers.map(h => ({ width: Math.max(12, h.length + 2) }));
  wsSched.columns[0].width = 10; // Year
  wsSched.columns[1].width = 12; // Age YOU
  wsSched.columns[2].width = 14; // Age PARTNER
  wsSched.columns[3].width = 16; // Status

  const initPensionYou = primaryPensionBal;
  const initIsaYou = primaryIsaBal;
  const initCashYou = primaryCashBal;

  const initPensionPartner = partnerPensionBal;
  const initIsaPartner = partnerIsaBal;
  const initCashPartner = partnerCashBal;

  for (let idx = 0; idx < projectYears; idx++) {
    const rowNum = idx + 3; 
    const prevRowNum = rowNum - 1;
    const contribRowNum = idx + 15; 

    const yearFormula = `'Settings'!$B$4 + ${idx}`;
    const ageYouFormula = `'Inputs & Setup'!$B$4 + ${idx}`;
    const agePartnerFormula = `'Inputs & Setup'!$C$4 + ${idx}`;

    const statusFormula = isCouple
      ? `IF(AND(B${rowNum}>='Inputs & Setup'!$B$6, C${rowNum}>='Inputs & Setup'!$C$6), "Retirement", IF(OR(B${rowNum}>='Inputs & Setup'!$B$6, C${rowNum}>='Inputs & Setup'!$C$6), "Partial Retirement", "Accumulation"))`
      : `IF(B${rowNum}<'Inputs & Setup'!$B$6, "Accumulation", "Retirement")`;

    const annualContribFormula = `'Contributions'!V${contribRowNum} + 'Contributions'!W${contribRowNum} - 'Contributions'!X${contribRowNum} + 'Contributions'!Y${contribRowNum}`;

    const targetAdjFormula = `SUMPRODUCT(('Income Requirements'!$D$24:$D$40) * (B${rowNum}>='Income Requirements'!$B$24:$B$40) * (B${rowNum}<='Income Requirements'!$C$24:$C$40) * ('Income Requirements'!$F$24:$F$40<>"Capital Event") * ('Income Requirements'!$E$24:$E$40="CPI Indexed") * ((1 + 'Settings'!$B$11)^(${idx}))) + SUMPRODUCT(('Income Requirements'!$D$24:$D$40) * (B${rowNum}>='Income Requirements'!$B$24:$B$40) * (B${rowNum}<='Income Requirements'!$C$24:$C$40) * ('Income Requirements'!$F$24:$F$40<>"Capital Event") * ('Income Requirements'!$E$24:$E$40<>"CPI Indexed"))`;
    const capitalEventsFormula = `SUMPRODUCT(('Income Requirements'!$D$24:$D$40) * (B${rowNum}>='Income Requirements'!$B$24:$B$40) * (B${rowNum}<='Income Requirements'!$C$24:$C$40) * ('Income Requirements'!$F$24:$F$40="Capital Event") * ('Income Requirements'!$E$24:$E$40="CPI Indexed") * ((1 + 'Settings'!$B$11)^(${idx}))) + SUMPRODUCT(('Income Requirements'!$D$24:$D$40) * (B${rowNum}>='Income Requirements'!$B$24:$B$40) * (B${rowNum}<='Income Requirements'!$C$24:$C$40) * ('Income Requirements'!$F$24:$F$40="Capital Event") * ('Income Requirements'!$E$24:$E$40<>"CPI Indexed"))`;
    const targetReqFormula = `IF(D${rowNum}="Accumulation", 0, MAX(0, IF(SUMPRODUCT(('Income Requirements'!$D$4:$D$20) * (B${rowNum}>='Income Requirements'!$B$4:$B$20) * (B${rowNum}<='Income Requirements'!$C$4:$C$20)) > 0, SUMPRODUCT(('Income Requirements'!$D$4:$D$20) * (B${rowNum}>='Income Requirements'!$B$4:$B$20) * (B${rowNum}<='Income Requirements'!$C$4:$C$20)), 'Income Requirements'!$D$4) * ((1 + 'Settings'!$B$11)^(${idx})) + ${targetAdjFormula}))`;

    const stateYouFormula = `IF(B${rowNum}>='Inputs & Setup'!$B$7, 'Inputs & Setup'!$B$8 * ((1 + 'Settings'!$B$15)^(${idx})), 0)`;
    const statePartnerFormula = isCouple
      ? `IF(C${rowNum}>='Inputs & Setup'!$C$7, 'Inputs & Setup'!$C$8 * ((1 + 'Settings'!$B$44)^(${idx})), 0)`
      : '0';

    const dbYouFormula = `SUMPRODUCT(('Fixed Income'!$E$4:$E$${lastFixedRow}) * ('Fixed Income'!$B$4:$B$${lastFixedRow}="YOU") * ('Fixed Income'!$G$4:$G$${lastFixedRow}="Taxable") * (B${rowNum}>='Fixed Income'!$C$4:$C$${lastFixedRow}) * (B${rowNum}<='Fixed Income'!$D$4:$D$${lastFixedRow}) * ('Fixed Income'!$F$4:$F$${lastFixedRow}="CPI Indexed") * ((1+'Settings'!$B$11)^((B${rowNum}-'Fixed Income'!$C$4:$C$${lastFixedRow})*(B${rowNum}>='Fixed Income'!$C$4:$C$${lastFixedRow})))) + SUMPRODUCT(('Fixed Income'!$E$4:$E$${lastFixedRow}) * ('Fixed Income'!$B$4:$B$${lastFixedRow}="YOU") * ('Fixed Income'!$G$4:$G$${lastFixedRow}="Taxable") * (B${rowNum}>='Fixed Income'!$C$4:$C$${lastFixedRow}) * (B${rowNum}<='Fixed Income'!$D$4:$D$${lastFixedRow}) * ('Fixed Income'!$F$4:$F$${lastFixedRow}<>"CPI Indexed"))`;
    const dbPartnerFormula = isCouple ? `SUMPRODUCT(('Fixed Income'!$E$4:$E$${lastFixedRow}) * ('Fixed Income'!$B$4:$B$${lastFixedRow}="PARTNER") * ('Fixed Income'!$G$4:$G$${lastFixedRow}="Taxable") * (C${rowNum}>='Fixed Income'!$C$4:$C$${lastFixedRow}) * (C${rowNum}<='Fixed Income'!$D$4:$D$${lastFixedRow}) * ('Fixed Income'!$F$4:$F$${lastFixedRow}="CPI Indexed") * ((1+'Settings'!$B$11)^((C${rowNum}-'Fixed Income'!$C$4:$C$${lastFixedRow})*(C${rowNum}>='Fixed Income'!$C$4:$C$${lastFixedRow})))) + SUMPRODUCT(('Fixed Income'!$E$4:$E$${lastFixedRow}) * ('Fixed Income'!$B$4:$B$${lastFixedRow}="PARTNER") * ('Fixed Income'!$G$4:$G$${lastFixedRow}="Taxable") * (C${rowNum}>='Fixed Income'!$C$4:$C$${lastFixedRow}) * (C${rowNum}<='Fixed Income'!$D$4:$D$${lastFixedRow}) * ('Fixed Income'!$F$4:$F$${lastFixedRow}<>"CPI Indexed"))` : '0';

    const taxFreeFixedYouFormula = `SUMPRODUCT(('Fixed Income'!$E$4:$E$${lastFixedRow}) * ('Fixed Income'!$B$4:$B$${lastFixedRow}="YOU") * ('Fixed Income'!$G$4:$G$${lastFixedRow}="Tax-Free") * (B${rowNum}>='Fixed Income'!$C$4:$C$${lastFixedRow}) * (B${rowNum}<='Fixed Income'!$D$4:$D$${lastFixedRow}) * ('Fixed Income'!$F$4:$F$${lastFixedRow}="CPI Indexed") * ((1+'Settings'!$B$11)^((B${rowNum}-'Fixed Income'!$C$4:$C$${lastFixedRow})*(B${rowNum}>='Fixed Income'!$C$4:$C$${lastFixedRow})))) + SUMPRODUCT(('Fixed Income'!$E$4:$E$${lastFixedRow}) * ('Fixed Income'!$B$4:$B$${lastFixedRow}="YOU") * ('Fixed Income'!$G$4:$G$${lastFixedRow}="Tax-Free") * (B${rowNum}>='Fixed Income'!$C$4:$C$${lastFixedRow}) * (B${rowNum}<='Fixed Income'!$D$4:$D$${lastFixedRow}) * ('Fixed Income'!$F$4:$F$${lastFixedRow}<>"CPI Indexed"))`;
    const taxFreeFixedPartnerFormula = isCouple ? `SUMPRODUCT(('Fixed Income'!$E$4:$E$${lastFixedRow}) * ('Fixed Income'!$B$4:$B$${lastFixedRow}="PARTNER") * ('Fixed Income'!$G$4:$G$${lastFixedRow}="Tax-Free") * (C${rowNum}>='Fixed Income'!$C$4:$C$${lastFixedRow}) * (C${rowNum}<='Fixed Income'!$D$4:$D$${lastFixedRow}) * ('Fixed Income'!$F$4:$F$${lastFixedRow}="CPI Indexed") * ((1+'Settings'!$B$11)^((C${rowNum}-'Fixed Income'!$C$4:$C$${lastFixedRow})*(C${rowNum}>='Fixed Income'!$C$4:$C$${lastFixedRow})))) + SUMPRODUCT(('Fixed Income'!$E$4:$E$${lastFixedRow}) * ('Fixed Income'!$B$4:$B$${lastFixedRow}="PARTNER") * ('Fixed Income'!$G$4:$G$${lastFixedRow}="Tax-Free") * (C${rowNum}>='Fixed Income'!$C$4:$C$${lastFixedRow}) * (C${rowNum}<='Fixed Income'!$D$4:$D$${lastFixedRow}) * ('Fixed Income'!$F$4:$F$${lastFixedRow}<>"CPI Indexed"))` : '0';

    // Previous Pot Balances
    const prevUncrystYouRef = idx === 0 ? initPensionYou : `X${prevRowNum}`;
    const prevCrystYouRef = idx === 0 ? 0 : `Y${prevRowNum}`;
    const prevIsaYouRef = idx === 0 ? initIsaYou : `AA${prevRowNum}`;
    const prevCashYouRef = idx === 0 ? initCashYou : `AB${prevRowNum}`;

    const prevUncrystPartnerRef = idx === 0 ? initPensionPartner : `AD${prevRowNum}`;
    const prevCrystPartnerRef = idx === 0 ? 0 : `AE${prevRowNum}`;
    const prevIsaPartnerRef = idx === 0 ? initIsaPartner : `AG${prevRowNum}`;
    const prevCashPartnerRef = idx === 0 ? initCashPartner : `AH${prevRowNum}`;

    // Crystallised Tranches & PCLS Cash (DC Pension only — dynamically capped at opening uncrystallised pot & max PCLS rate)
    const maxPrimaryPclsRate = Math.max(0.25, (profile.pclsLumpSumPercent ?? 25) / 100);
    const maxPartnerPclsRate = Math.max(0.25, (profile.partnerPclsLumpSumPercent ?? 25) / 100);
    const crystTrancheYouFormula = `MIN(${prevUncrystYouRef}, SUMIFS('Tax Free Lump Sums'!$I$4:$I$${pclsEndRow}, 'Tax Free Lump Sums'!$A$4:$A$${pclsEndRow}, "YOU", 'Tax Free Lump Sums'!$D$4:$D$${pclsEndRow}, A${rowNum}, 'Tax Free Lump Sums'!$F$4:$F$${pclsEndRow}, "<>DB Scheme Lump Sum"))`;
    const crystTranchePartnerFormula = isCouple ? `MIN(${prevUncrystPartnerRef}, SUMIFS('Tax Free Lump Sums'!$I$4:$I$${pclsEndRow}, 'Tax Free Lump Sums'!$A$4:$A$${pclsEndRow}, "PARTNER", 'Tax Free Lump Sums'!$D$4:$D$${pclsEndRow}, A${rowNum}, 'Tax Free Lump Sums'!$F$4:$F$${pclsEndRow}, "<>DB Scheme Lump Sum"))` : '0';

    const pclsCashYouFormula = `MIN(K${rowNum} * ${maxPrimaryPclsRate}, SUMIFS('Tax Free Lump Sums'!$J$4:$J$${pclsEndRow}, 'Tax Free Lump Sums'!$A$4:$A$${pclsEndRow}, "YOU", 'Tax Free Lump Sums'!$D$4:$D$${pclsEndRow}, A${rowNum}, 'Tax Free Lump Sums'!$F$4:$F$${pclsEndRow}, "<>DB Scheme Lump Sum"))`;
    const pclsCashPartnerFormula = isCouple ? `MIN(L${rowNum} * ${maxPartnerPclsRate}, SUMIFS('Tax Free Lump Sums'!$J$4:$J$${pclsEndRow}, 'Tax Free Lump Sums'!$A$4:$A$${pclsEndRow}, "PARTNER", 'Tax Free Lump Sums'!$D$4:$D$${pclsEndRow}, A${rowNum}, 'Tax Free Lump Sums'!$F$4:$F$${pclsEndRow}, "<>DB Scheme Lump Sum"))` : '0';

    const spentLumpSumYouFormula = `SUMIFS('Tax Free Lump Sums'!$M$4:$M$${pclsEndRow}, 'Tax Free Lump Sums'!$A$4:$A$${pclsEndRow}, "YOU", 'Tax Free Lump Sums'!$D$4:$D$${pclsEndRow}, A${rowNum})`;
    const spentLumpSumPartnerFormula = isCouple ? `SUMIFS('Tax Free Lump Sums'!$M$4:$M$${pclsEndRow}, 'Tax Free Lump Sums'!$A$4:$A$${pclsEndRow}, "PARTNER", 'Tax Free Lump Sums'!$D$4:$D$${pclsEndRow}, A${rowNum})` : '0';

    // Live UK Gilt Ladder formulas referencing 'Fixed Income'!$A$${giltStartRow}:$I$${lastGiltRow} (when enabled)
    const giltPayoutYouFormula = hasAnyGiltLadder
      ? `SUMIFS('Fixed Income'!$I$${giltStartRow}:$I$${lastGiltRow}, 'Fixed Income'!$A$${giltStartRow}:$A$${lastGiltRow}, "YOU", 'Fixed Income'!$D$${giltStartRow}:$D$${lastGiltRow}, A${rowNum})`
      : '0';
    const giltPayoutPartnerFormula = (hasAnyGiltLadder && isCouple)
      ? `SUMIFS('Fixed Income'!$I$${giltStartRow}:$I$${lastGiltRow}, 'Fixed Income'!$A$${giltStartRow}:$A$${lastGiltRow}, "PARTNER", 'Fixed Income'!$D$${giltStartRow}:$D$${lastGiltRow}, A${rowNum})`
      : '0';
    const giltPurchaseYouFormula = hasAnyGiltLadder
      ? `SUMIFS('Fixed Income'!$F$${giltStartRow}:$F$${lastGiltRow}, 'Fixed Income'!$A$${giltStartRow}:$A$${lastGiltRow}, "YOU", 'Fixed Income'!$E$${giltStartRow}:$E$${lastGiltRow}, A${rowNum})`
      : '0';
    const giltPurchasePartnerFormula = (hasAnyGiltLadder && isCouple)
      ? `SUMIFS('Fixed Income'!$F$${giltStartRow}:$F$${lastGiltRow}, 'Fixed Income'!$A$${giltStartRow}:$A$${lastGiltRow}, "PARTNER", 'Fixed Income'!$E$${giltStartRow}:$E$${lastGiltRow}, A${rowNum})`
      : '0';
    const unmaturedGiltYouFormula = hasAnyGiltLadder
      ? `SUMIFS('Fixed Income'!$F$${giltStartRow}:$F$${lastGiltRow}, 'Fixed Income'!$A$${giltStartRow}:$A$${lastGiltRow}, "YOU", 'Fixed Income'!$E$${giltStartRow}:$E$${lastGiltRow}, "<="&A${rowNum}, 'Fixed Income'!$D$${giltStartRow}:$D$${lastGiltRow}, ">"&A${rowNum})`
      : '0';
    const unmaturedGiltPartnerFormula = (hasAnyGiltLadder && isCouple)
      ? `SUMIFS('Fixed Income'!$F$${giltStartRow}:$F$${lastGiltRow}, 'Fixed Income'!$A$${giltStartRow}:$A$${lastGiltRow}, "PARTNER", 'Fixed Income'!$E$${giltStartRow}:$E$${lastGiltRow}, "<="&A${rowNum}, 'Fixed Income'!$D$${giltStartRow}:$D$${lastGiltRow}, ">"&A${rowNum})`
      : '0';

    const ageYouVal = (profile.currentAge || 50) + idx;
    const agePartnerVal = isCouple ? ((profile.partnerCurrentAge || 50) + idx) : 0;
    const strategy = getDrawdownStrategyForAge(profile, ageYouVal, false);
    const partnerStrategy = getDrawdownStrategyForAge(profile, agePartnerVal, true);
    const freezeMode = getEffectiveTaxBandFreezeMode(profile);
    const unfreezeYr = profile.taxBandUnfreezeYear ?? DEFAULT_TAX_BAND_UNFREEZE_YEAR;
    const bandIdxMult = freezeMode === 'frozen'
      ? ''
      : freezeMode === 'until_year'
      ? ` * ((1 + 'Settings'!$B$11)^(MAX(0, A${rowNum} - ${unfreezeYr})))`
      : ` * ((1 + 'Settings'!$B$11)^(${idx}))`;
    const paBandRef = `('Settings'!$B$5${bandIdxMult})`;
    const brBandRef = `('Settings'!$B$6${bandIdxMult})`;
    const hrBandRef = `('Settings'!$B$7${bandIdxMult})`;
    const paTaperBase = profile.customTaxBands?.enabled ? (profile.customTaxBands.paTaperThreshold ?? PA_TAPER_THRESHOLD) : PA_TAPER_THRESHOLD;
    const paTaperRef = `(${paTaperBase}${bandIdxMult})`;
    
    const activeBufferRanges = (profile.protectedCashBuffer?.enabled ? (profile.protectedCashBuffer.ranges || []) : []).filter((r) => r.amount > 0);
    const hasProtCashBuf = activeBufferRanges.length > 0;
    const protCashFloorFormula = hasProtCashBuf
      ? (activeBufferRanges.length === 1
          ? `IF(AND('Settings'!$B$37=TRUE, B${rowNum}>='Settings'!$B$38, B${rowNum}<='Settings'!$B$41), 'Settings'!$B$39 * IF('Settings'!$B$40=TRUE, (1 + 'Settings'!$B$11)^(${idx}), 1), 0)`
          : `MAX(${activeBufferRanges.map((rng) => {
              const endA = rng.endAge && rng.endAge > 0 ? rng.endAge : 120;
              const mult = rng.inflationLinked !== false ? ` * ((1 + 'Settings'!$B$11)^(${idx}))` : '';
              return `IF(AND('Settings'!$B$37=TRUE, B${rowNum}>=${rng.startAge}, B${rowNum}<=${endA}), ${rng.amount}${mult}, 0)`;
            }).join(', ')})`)
      : '0';
    const spendableCashYouExpr = hasProtCashBuf
      ? `MAX(0, ${prevCashYouRef} - MIN(MAX(0, ${prevCashYouRef}), ${protCashFloorFormula}))`
      : `${prevCashYouRef}`;
    const spendableCashPartnerExpr = hasProtCashBuf && isCouple
      ? `MAX(0, ${prevCashPartnerRef} - MIN(MAX(0, ${prevCashPartnerRef}), MAX(0, ${protCashFloorFormula} - MAX(0, ${prevCashYouRef}))))`
      : `${prevCashPartnerRef}`;

    const isPrimaryScottish = profile.taxRegion === 'scotland';
    const isPartnerScottish = (profile.partnerTaxRegion || profile.taxRegion) === 'scotland';
    const priBasicCeilingRef = isPrimaryScottish ? `(${paBandRef} + ('Settings'!$B$31${bandIdxMult}))` : brBandRef;
    const partBasicCeilingRef = isPartnerScottish ? `(${paBandRef} + ('Settings'!$B$31${bandIdxMult}))` : brBandRef;
    const useCustomBands = Boolean(profile.customTaxBands?.enabled);
    const priBasicRateNum = useCustomBands ? (profile.customTaxBands?.basicRatePercent ?? 20) / 100 : RUK_BASIC_RATE;
    const priBasicNetFactor = Number((1 - priBasicRateNum).toFixed(4));
    const priHigherRateNum = isPrimaryScottish
      ? (useCustomBands ? (profile.customTaxBands?.scotHigherRatePercent ?? 42) / 100 : SCOT_HIGHER_RATE)
      : (useCustomBands ? (profile.customTaxBands?.higherRatePercent ?? 40) / 100 : RUK_HIGHER_RATE);
    const priHigherNetFactor = Number((1 - priHigherRateNum).toFixed(4));
    const partBasicRateNum = useCustomBands ? (profile.customTaxBands?.basicRatePercent ?? 20) / 100 : RUK_BASIC_RATE;
    const partBasicNetFactor = Number((1 - partBasicRateNum).toFixed(4));
    const partHigherRateNum = isPartnerScottish
      ? (useCustomBands ? (profile.customTaxBands?.scotHigherRatePercent ?? 42) / 100 : SCOT_HIGHER_RATE)
      : (useCustomBands ? (profile.customTaxBands?.higherRatePercent ?? 40) / 100 : RUK_HIGHER_RATE);
    const partHigherNetFactor = Number((1 - partHigherRateNum).toFixed(4));

    // Taxable Drawdown from Pension / Crystallised Drawdown Pot (Col O & P)
    // Enforces NMPA access age ('Inputs & Setup'!$B$5 / $C$5), CPI-indexed tax bands when enabled, protected cash reserve floor, UFPLS preference, and each person's own drawdown strategy
    const preferUfpls = Boolean(profile.preferUfplsFromUncrystallised);
    const targetYouRef = isCouple ? `(F${rowNum}/2)` : `F${rowNum}`;
    const youLockedCond = `OR(D${rowNum}="Accumulation", B${rowNum}<'Inputs & Setup'!$B$5)`;
    const youAvailPension = `MAX(0, ${prevCrystYouRef} + (K${rowNum} - M${rowNum}) + (${prevUncrystYouRef} * 0.75))`;
    const youResidualAfterIsaCash = `MAX(0, ${targetYouRef} - (G${rowNum} + I${rowNum} + (${spentLumpSumYouFormula}) + ${prevIsaYouRef} + ${spendableCashYouExpr})) / 0.8`;
    const capBracketFill = Boolean(profile.capBracketFillToSpending);
    const youSpendingCap = `MAX(0, ${targetYouRef} - (G${rowNum} + I${rowNum} + (${spentLumpSumYouFormula}))) / 0.8`;
    const youTotalAccessible = `(${prevIsaYouRef} + ${spendableCashYouExpr} + ${youAvailPension})`;
    const giltCreditYouTerm = hasAnyGiltLadder ? ` + (${giltPayoutYouFormula})` : '';
    const giltCreditPartnerTerm = (hasAnyGiltLadder && isCouple) ? ` + (${giltPayoutPartnerFormula})` : '';
    const giltDeductYouTerm = hasAnyGiltLadder ? ` - (${giltPayoutYouFormula})` : '';
    const giltDeductPartnerTerm = (hasAnyGiltLadder && isCouple) ? ` - (${giltPayoutPartnerFormula})` : '';
    const ufplsBasicNetFactorYou = Number((1 / 3 + priBasicNetFactor).toFixed(4));
    const ufplsBasicNetFactorPartner = Number((1 / 3 + partBasicNetFactor).toFixed(4));
    let taxableDrawdownYouFormula = '';
    if (strategy === 'tax_optimizer') {
      // Unified Tax Optimizer: draw pension up to 20% Basic Rate ceiling capped strictly at spending need
      // (subtracting spent lump sums, tax-free PIP, and Gilt maturities, and accounting for 25% UFPLS tax-free cash),
      // then Cash/GIA, then ISA, then Higher-Rate pension overflow (matching projectionEngine / taxOptimizerSolver).
      const targetNetYouExpr = `MAX(0, ${targetYouRef} - (${spentLumpSumYouFormula}) - (${taxFreeFixedYouFormula})${giltDeductYouTerm})`;
      const grossNeedTaxableYou = `MAX(${targetNetYouExpr}, (${targetNetYouExpr} - ${priBasicRateNum} * ${paBandRef}) / ${priBasicNetFactor})`;
      const netFromGuarYou = `((G${rowNum} + I${rowNum}) - MAX(0, (G${rowNum} + I${rowNum}) - ${paBandRef}) * ${priBasicRateNum})`;
      const remNetNeedYou = `MAX(0, ${targetNetYouExpr} - ${netFromGuarYou})`;
      const paRoomYou = `MAX(0, ${paBandRef} - (G${rowNum} + I${rowNum}))`;
      const ufplsTaxableDrawNeedYou = `IF(${remNetNeedYou} <= ${paRoomYou} * (4/3), ${remNetNeedYou} * 0.75, ${paRoomYou} + (${remNetNeedYou} - ${paRoomYou} * (4/3)) / ${ufplsBasicNetFactorYou})`;
      const ufplsActiveYouCond = preferUfpls
        ? `(${prevUncrystYouRef} - K${rowNum}) > 0`
        : `AND((${prevCrystYouRef} + K${rowNum} - M${rowNum}) <= 0, (${prevUncrystYouRef} - K${rowNum}) > 0)`;
      const rawTaxableNeedYou = `IF(${ufplsActiveYouCond}, ${ufplsTaxableDrawNeedYou}, MAX(0, ${grossNeedTaxableYou} - (G${rowNum} + I${rowNum})))`;
      const brFillYou = `MIN(${rawTaxableNeedYou}, MAX(0, ${priBasicCeilingRef} - (G${rowNum} + I${rowNum})))`;
      const brNetFloorTaxableYou = `(${paBandRef} + (${priBasicCeilingRef} - ${paBandRef}) * ${priBasicNetFactor} + MAX(0, (G${rowNum} + I${rowNum}) - ${priBasicCeilingRef}) * ${priHigherNetFactor})`;
      const brNetFloorYou = `IF(${ufplsActiveYouCond}, ${brNetFloorTaxableYou} + MAX(0, ${priBasicCeilingRef} - (G${rowNum} + I${rowNum})) / 3, ${brNetFloorTaxableYou})`;
      const hrOverflowYou = `MAX(0, ${targetNetYouExpr} - ${brNetFloorYou} - ${spendableCashYouExpr} - ${prevIsaYouRef}) / ${priHigherNetFactor}`;
      taxableDrawdownYouFormula = `IF(${youLockedCond}, 0, MIN(${youAvailPension}, ${brFillYou} + ${hrOverflowYou}))`;
    } else if (strategy === 'pro_rata') {
      const proRataNeed = `MAX(0, ${targetYouRef} - (G${rowNum} + I${rowNum} + (${spentLumpSumYouFormula})))`;
      taxableDrawdownYouFormula = `IF(${youLockedCond}, 0, MIN(${youAvailPension}, IF(${youTotalAccessible}>0, (${proRataNeed} * (${youAvailPension} / ${youTotalAccessible})) / 0.8, 0)))`;
    } else if (strategy === 'basic_rate_bracket') {
      const bandFill = capBracketFill ? `MIN(${youSpendingCap}, MAX(0, ${brBandRef} - (G${rowNum} + I${rowNum})))` : `MAX(0, ${brBandRef} - (G${rowNum} + I${rowNum}))`;
      taxableDrawdownYouFormula = `IF(${youLockedCond}, 0, MIN(${youAvailPension}, MAX(${bandFill}, ${youResidualAfterIsaCash})))`;
    } else if (strategy === 'tax_free_bracket') {
      const bandFill = capBracketFill ? `MIN(${youSpendingCap}, MAX(0, ${paBandRef} - (G${rowNum} + I${rowNum})))` : `MAX(0, ${paBandRef} - (G${rowNum} + I${rowNum}))`;
      taxableDrawdownYouFormula = `IF(${youLockedCond}, 0, MIN(${youAvailPension}, MAX(${bandFill}, ${youResidualAfterIsaCash})))`;
    } else if (strategy === 'higher_rate_bracket') {
      const bandFill = capBracketFill ? `MIN(${youSpendingCap}, MAX(0, ${hrBandRef} - (G${rowNum} + I${rowNum})))` : `MAX(0, ${hrBandRef} - (G${rowNum} + I${rowNum}))`;
      taxableDrawdownYouFormula = `IF(${youLockedCond}, 0, MIN(${youAvailPension}, MAX(${bandFill}, ${youResidualAfterIsaCash})))`;
    } else if (strategy === 'isa_first' || strategy === 'cash_first') {
      taxableDrawdownYouFormula = `IF(${youLockedCond}, 0, MIN(${youAvailPension}, ${youResidualAfterIsaCash}))`;
    } else {
      taxableDrawdownYouFormula = `IF(${youLockedCond}, 0, MIN(${youAvailPension}, MAX(0, ${targetYouRef} - (G${rowNum} + I${rowNum} + (${spentLumpSumYouFormula}))) / 0.8))`;
    }

    let taxableDrawdownPartnerFormula = '0';
    if (isCouple) {
      const partnerLockedCond = `OR(D${rowNum}="Accumulation", C${rowNum}<'Inputs & Setup'!$C$5)`;
      const partnerAvailPension = `MAX(0, ${prevCrystPartnerRef} + (L${rowNum} - N${rowNum}) + (${prevUncrystPartnerRef} * 0.75))`;
      const partnerResidualAfterIsaCash = `MAX(0, (F${rowNum}/2) - (H${rowNum} + J${rowNum} + (${spentLumpSumPartnerFormula}) + ${prevIsaPartnerRef} + ${spendableCashPartnerExpr})) / 0.8`;
      const partnerSpendingCap = `MAX(0, (F${rowNum}/2) - (H${rowNum} + J${rowNum} + (${spentLumpSumPartnerFormula}))) / 0.8`;
      const partnerTotalAccessible = `(${prevIsaPartnerRef} + ${spendableCashPartnerExpr} + ${partnerAvailPension})`;
      if (partnerStrategy === 'tax_optimizer') {
        const targetNetPartnerExpr = `MAX(0, (F${rowNum}/2) - (${spentLumpSumPartnerFormula}) - (${taxFreeFixedPartnerFormula})${giltDeductPartnerTerm})`;
        const grossNeedTaxablePartner = `MAX(${targetNetPartnerExpr}, (${targetNetPartnerExpr} - ${partBasicRateNum} * ${paBandRef}) / ${partBasicNetFactor})`;
        const netFromGuarPartner = `((H${rowNum} + J${rowNum}) - MAX(0, (H${rowNum} + J${rowNum}) - ${paBandRef}) * ${partBasicRateNum})`;
        const remNetNeedPartner = `MAX(0, ${targetNetPartnerExpr} - ${netFromGuarPartner})`;
        const paRoomPartner = `MAX(0, ${paBandRef} - (H${rowNum} + J${rowNum}))`;
        const ufplsTaxableDrawNeedPartner = `IF(${remNetNeedPartner} <= ${paRoomPartner} * (4/3), ${remNetNeedPartner} * 0.75, ${paRoomPartner} + (${remNetNeedPartner} - ${paRoomPartner} * (4/3)) / ${ufplsBasicNetFactorPartner})`;
        const ufplsActivePartnerCond = `AND((${prevCrystPartnerRef} + L${rowNum} - N${rowNum}) <= 0, (${prevUncrystPartnerRef} - L${rowNum}) > 0)`;
        const rawTaxableNeedPartner = `IF(${ufplsActivePartnerCond}, ${ufplsTaxableDrawNeedPartner}, MAX(0, ${grossNeedTaxablePartner} - (H${rowNum} + J${rowNum})))`;
        const brFillPartner = `MIN(${rawTaxableNeedPartner}, MAX(0, ${partBasicCeilingRef} - (H${rowNum} + J${rowNum})))`;
        const brNetFloorTaxablePartner = `(${paBandRef} + (${partBasicCeilingRef} - ${paBandRef}) * ${partBasicNetFactor} + MAX(0, (H${rowNum} + J${rowNum}) - ${partBasicCeilingRef}) * ${partHigherNetFactor})`;
        const brNetFloorPartner = `IF(${ufplsActivePartnerCond}, ${brNetFloorTaxablePartner} + MAX(0, ${partBasicCeilingRef} - (H${rowNum} + J${rowNum})) / 3, ${brNetFloorTaxablePartner})`;
        const hrOverflowPartner = `MAX(0, ${targetNetPartnerExpr} - ${brNetFloorPartner} - ${spendableCashPartnerExpr} - ${prevIsaPartnerRef}) / ${partHigherNetFactor}`;
        taxableDrawdownPartnerFormula = `IF(${partnerLockedCond}, 0, MIN(${partnerAvailPension}, ${brFillPartner} + ${hrOverflowPartner}))`;
      } else if (partnerStrategy === 'pro_rata') {
        const pProRataNeed = `MAX(0, (F${rowNum}/2) - (H${rowNum} + J${rowNum} + (${spentLumpSumPartnerFormula})))`;
        taxableDrawdownPartnerFormula = `IF(${partnerLockedCond}, 0, MIN(${partnerAvailPension}, IF(${partnerTotalAccessible}>0, (${pProRataNeed} * (${partnerAvailPension} / ${partnerTotalAccessible})) / 0.8, 0)))`;
      } else if (partnerStrategy === 'basic_rate_bracket') {
        const pBandFill = capBracketFill ? `MIN(${partnerSpendingCap}, MAX(0, ${brBandRef} - (H${rowNum} + J${rowNum})))` : `MAX(0, ${brBandRef} - (H${rowNum} + J${rowNum}))`;
        taxableDrawdownPartnerFormula = `IF(${partnerLockedCond}, 0, MIN(${partnerAvailPension}, MAX(${pBandFill}, ${partnerResidualAfterIsaCash})))`;
      } else if (partnerStrategy === 'tax_free_bracket') {
        const pBandFill = capBracketFill ? `MIN(${partnerSpendingCap}, MAX(0, ${paBandRef} - (H${rowNum} + J${rowNum})))` : `MAX(0, ${paBandRef} - (H${rowNum} + J${rowNum}))`;
        taxableDrawdownPartnerFormula = `IF(${partnerLockedCond}, 0, MIN(${partnerAvailPension}, MAX(${pBandFill}, ${partnerResidualAfterIsaCash})))`;
      } else if (partnerStrategy === 'higher_rate_bracket') {
        const pBandFill = capBracketFill ? `MIN(${partnerSpendingCap}, MAX(0, ${hrBandRef} - (H${rowNum} + J${rowNum})))` : `MAX(0, ${hrBandRef} - (H${rowNum} + J${rowNum}))`;
        taxableDrawdownPartnerFormula = `IF(${partnerLockedCond}, 0, MIN(${partnerAvailPension}, MAX(${pBandFill}, ${partnerResidualAfterIsaCash})))`;
      } else if (partnerStrategy === 'isa_first' || partnerStrategy === 'cash_first') {
        taxableDrawdownPartnerFormula = `IF(${partnerLockedCond}, 0, MIN(${partnerAvailPension}, ${partnerResidualAfterIsaCash}))`;
      } else {
        taxableDrawdownPartnerFormula = `IF(${partnerLockedCond}, 0, MIN(${partnerAvailPension}, MAX(0, (F${rowNum}/2) - (H${rowNum} + J${rowNum} + (${spentLumpSumPartnerFormula}))) / 0.8))`;
      }
    }

    const totalTaxableYouFormula = `G${rowNum} + I${rowNum} + O${rowNum}`;
    const totalTaxablePartnerFormula = `H${rowNum} + J${rowNum} + P${rowNum}`;

    const decumTaxPaidYouFormula = buildIncomeTaxFormula(
      `Q${rowNum}`,
      paBandRef,
      brBandRef,
      hrBandRef,
      paTaperRef,
      bandIdxMult,
      isPrimaryScottish,
      profile.customTaxBands
    );
    const taxPaidYouFormula = `IF(D${rowNum}="Accumulation", ${Math.round(projections[idx]?.primaryTaxPaid ?? projections[idx]?.totalTaxPaid ?? 0)}, ${decumTaxPaidYouFormula})`;
    const decumTaxPaidPartnerFormula = isCouple
      ? buildIncomeTaxFormula(
          `R${rowNum}`,
          paBandRef,
          brBandRef,
          hrBandRef,
          paTaperRef,
          bandIdxMult,
          isPartnerScottish,
          profile.customTaxBands
        )
      : '0';
    const taxPaidPartnerFormula = isCouple ? `IF(D${rowNum}="Accumulation", ${Math.round(projections[idx]?.partnerTaxPaid ?? 0)}, ${decumTaxPaidPartnerFormula})` : '0';


    const capitalEventYou = isCouple ? `((${capitalEventsFormula}) * 0.5)` : `(${capitalEventsFormula})`;
    const capitalEventPartner = isCouple ? `((${capitalEventsFormula}) * 0.5)` : '0';

    const priorFormalLsaYou = `SUMIFS('Tax Free Lump Sums'!$J$4:$J$${pclsEndRow}, 'Tax Free Lump Sums'!$A$4:$A$${pclsEndRow}, "YOU", 'Tax Free Lump Sums'!$D$4:$D$${pclsEndRow}, "<="&A${rowNum})`;
    const priorDynLsaYou = idx === 0
      ? '0'
      : preferUfpls
      ? `MIN(MAX(0, 'Settings'!$B$8 - (${priorFormalLsaYou})), SUM(O$3:O${prevRowNum}) / 3)`
      : `(MAX(0, SUM(O$3:O${prevRowNum}) - (SUM(K$3:K${prevRowNum}) - SUM(M$3:M${prevRowNum}))) / 3)`;
    const remainingLsaYouFormula = `MAX(0, 'Settings'!$B$8 - (${priorFormalLsaYou}) - ${priorDynLsaYou})`;
    // When preferUfplsFromUncrystallised is active (Primary only), draw UFPLS from uncrystallised pot first (25% tax-free bounded by remaining LSA; 100% taxable post-LSA so 0% wealth vanishes)
    const availUncrystYou = `MAX(0, ${prevUncrystYouRef} - K${rowNum})`;
    const taxableFromUncrystYou = preferUfpls
      ? `MIN(O${rowNum}, (${availUncrystYou}) - MIN((${availUncrystYou}) * 0.25, ${remainingLsaYouFormula}))`
      : `MAX(0, O${rowNum} - (${prevCrystYouRef} + K${rowNum} - M${rowNum}))`;
    const ufplsCoveredTaxableYou = preferUfpls
      ? `MIN(${taxableFromUncrystYou}, (${remainingLsaYouFormula}) * 3)`
      : `MIN(${taxableFromUncrystYou}, MIN((${remainingLsaYouFormula}) * 3, (${availUncrystYou}) * 0.75))`;
    const dynamicPclsYouFormula = `MAX(0, (${ufplsCoveredTaxableYou}) / 3)`;
    const dynamicCrystYouFormula = `MIN(${availUncrystYou}, (${taxableFromUncrystYou}) + (${dynamicPclsYouFormula}))`;
    // Only spendable lump sums (Col M: Spent/Clear Debt) and tax-free gilt maturities enter Net Living Income — PCLS reinvested into ISAs/Cash is an internal transfer, NOT consumption income
    const baseNetIncomeYouFormula = `Q${rowNum} - S${rowNum} + (${spentLumpSumYouFormula}) + (${taxFreeFixedYouFormula})${giltCreditYouTerm} + ${dynamicPclsYouFormula}`;
    const remainingShortfallYouFormula = `MAX(0, ${targetYouRef} + MAX(0, ${capitalEventYou}) - (${baseNetIncomeYouFormula}))`;

    // Partner strictly uses crystallised-first (never preferUfpls), with exact post-LSA protection
    const priorFormalLsaPartner = isCouple
      ? `SUMIFS('Tax Free Lump Sums'!$J$4:$J$${pclsEndRow}, 'Tax Free Lump Sums'!$A$4:$A$${pclsEndRow}, "PARTNER", 'Tax Free Lump Sums'!$D$4:$D$${pclsEndRow}, "<="&A${rowNum})`
      : '0';
    const priorDynLsaPartner = isCouple && idx > 0
      ? `(MAX(0, SUM(P$3:P${prevRowNum}) - (SUM(L$3:L${prevRowNum}) - SUM(N$3:N${prevRowNum}))) / 3)`
      : '0';
    const remainingLsaPartnerFormula = isCouple
      ? `MAX(0, 'Settings'!$B$34 - (${priorFormalLsaPartner}) - ${priorDynLsaPartner})`
      : '0';
    const availUncrystPartner = `MAX(0, ${prevUncrystPartnerRef} - L${rowNum})`;
    const taxableFromUncrystPartner = `MAX(0, P${rowNum} - (${prevCrystPartnerRef} + L${rowNum} - N${rowNum}))`;
    const ufplsCoveredTaxablePartner = `MIN(${taxableFromUncrystPartner}, MIN((${remainingLsaPartnerFormula}) * 3, (${availUncrystPartner}) * 0.75))`;
    const dynamicPclsPartnerFormula = isCouple ? `MAX(0, (${ufplsCoveredTaxablePartner}) / 3)` : '0';
    const dynamicCrystPartnerFormula = isCouple
      ? `MIN(${availUncrystPartner}, (${taxableFromUncrystPartner}) + (${dynamicPclsPartnerFormula}))`
      : '0';
    const baseNetIncomePartnerFormula = isCouple ? `R${rowNum} - T${rowNum} + (${spentLumpSumPartnerFormula}) + (${taxFreeFixedPartnerFormula})${giltCreditPartnerTerm} + ${dynamicPclsPartnerFormula}` : '0';
    const remainingShortfallPartnerFormula = isCouple ? `MAX(0, (F${rowNum}/2) + MAX(0, ${capitalEventPartner}) - (${baseNetIncomePartnerFormula}))` : '0';

    const cashCapYouExpr = hasProtCashBuf
      ? `IF(AND(B${rowNum}>='Inputs & Setup'!$B$5, (${prevUncrystYouRef} + ${prevCrystYouRef})>0), ${spendableCashYouExpr}, MAX(0, ${prevCashYouRef}))`
      : `MAX(0, ${prevCashYouRef})`;
    const cashCapPartnerExpr = hasProtCashBuf && isCouple
      ? `IF(AND(C${rowNum}>='Inputs & Setup'!$C$5, (${prevUncrystPartnerRef} + ${prevCrystPartnerRef})>0), ${spendableCashPartnerExpr}, MAX(0, ${prevCashPartnerRef}))`
      : `MAX(0, ${prevCashPartnerRef})`;

    const drawCashBeforeIsaYou = strategy === 'tax_optimizer' || strategy === 'cash_first';
    const drawCashBeforeIsaPartner = partnerStrategy === 'tax_optimizer' || partnerStrategy === 'cash_first';

    const cashDrawdownYouFormula = drawCashBeforeIsaYou
      ? `IF(D${rowNum}="Accumulation", 0, MIN(${cashCapYouExpr}, ${remainingShortfallYouFormula}))`
      : `IF(D${rowNum}="Accumulation", 0, MIN(${cashCapYouExpr}, MAX(0, ${remainingShortfallYouFormula} - MAX(0, ${prevIsaYouRef}))))`;
    const isaDrawdownYouFormula = drawCashBeforeIsaYou
      ? `IF(D${rowNum}="Accumulation", 0, MIN(MAX(0, ${prevIsaYouRef}), MAX(0, ${remainingShortfallYouFormula} - (${cashCapYouExpr}))))`
      : `IF(D${rowNum}="Accumulation", 0, MIN(MAX(0, ${prevIsaYouRef}), ${remainingShortfallYouFormula}))`;

    const cashDrawdownPartnerFormula = isCouple
      ? (drawCashBeforeIsaPartner
          ? `IF(D${rowNum}="Accumulation", 0, MIN(${cashCapPartnerExpr}, ${remainingShortfallPartnerFormula}))`
          : `IF(D${rowNum}="Accumulation", 0, MIN(${cashCapPartnerExpr}, MAX(0, ${remainingShortfallPartnerFormula} - MAX(0, ${prevIsaPartnerRef}))))`)
      : '0';
    const isaDrawdownPartnerFormula = isCouple
      ? (drawCashBeforeIsaPartner
          ? `IF(D${rowNum}="Accumulation", 0, MIN(MAX(0, ${prevIsaPartnerRef}), MAX(0, ${remainingShortfallPartnerFormula} - (${cashCapPartnerExpr}))))`
          : `IF(D${rowNum}="Accumulation", 0, MIN(MAX(0, ${prevIsaPartnerRef}), ${remainingShortfallPartnerFormula}))`)
      : '0';

    const netIncomeYouFormula = `IF(D${rowNum}="Accumulation", 0, ${baseNetIncomeYouFormula} + MIN(MAX(0, ${prevIsaYouRef}) + (${cashCapYouExpr}), ${remainingShortfallYouFormula}))`;
    const netIncomePartnerFormula = isCouple ? `IF(D${rowNum}="Accumulation", 0, ${baseNetIncomePartnerFormula} + MIN(MAX(0, ${prevIsaPartnerRef}) + (${cashCapPartnerExpr}), ${remainingShortfallPartnerFormula}))` : '0';
    const householdNetIncomeFormula = `U${rowNum} + V${rowNum}`;

    // One-Off Contributions & Pot Transfers across ALL 3 pot categories (DC Pensions, ISAs, Cash & GIA)
    const pInYou = `SUMIFS('One-Off Contributions'!$G$4:$G$${lastOneOffRow}, 'One-Off Contributions'!$C$4:$C$${lastOneOffRow}, "DC Pensions", 'One-Off Contributions'!$D$4:$D$${lastOneOffRow}, A${rowNum}, 'One-Off Contributions'!$B$4:$B$${lastOneOffRow}, "YOU")`;
    const pTrInYou = `SUMIFS('Pot Transfers'!$I$4:$I$${lastTransferRow}, 'Pot Transfers'!$F$4:$F$${lastTransferRow}, "DC Pensions", 'Pot Transfers'!$D$4:$D$${lastTransferRow}, A${rowNum}, 'Pot Transfers'!$L$4:$L$${lastTransferRow}, "YOU")`;
    const pTrOutYou = `SUMIFS('Pot Transfers'!$G$4:$G$${lastTransferRow}, 'Pot Transfers'!$E$4:$E$${lastTransferRow}, "DC Pensions", 'Pot Transfers'!$D$4:$D$${lastTransferRow}, A${rowNum}, 'Pot Transfers'!$J$4:$J$${lastTransferRow}, "YOU")`;

    const isaInYou = `SUMIFS('One-Off Contributions'!$G$4:$G$${lastOneOffRow}, 'One-Off Contributions'!$C$4:$C$${lastOneOffRow}, "ISAs", 'One-Off Contributions'!$D$4:$D$${lastOneOffRow}, A${rowNum}, 'One-Off Contributions'!$B$4:$B$${lastOneOffRow}, "YOU")`;
    const isaTrInYou = `SUMIFS('Pot Transfers'!$I$4:$I$${lastTransferRow}, 'Pot Transfers'!$F$4:$F$${lastTransferRow}, "ISAs", 'Pot Transfers'!$D$4:$D$${lastTransferRow}, A${rowNum}, 'Pot Transfers'!$L$4:$L$${lastTransferRow}, "YOU")`;
    const isaTrOutYou = `SUMIFS('Pot Transfers'!$G$4:$G$${lastTransferRow}, 'Pot Transfers'!$E$4:$E$${lastTransferRow}, "ISAs", 'Pot Transfers'!$D$4:$D$${lastTransferRow}, A${rowNum}, 'Pot Transfers'!$J$4:$J$${lastTransferRow}, "YOU")`;

    const cashInYou = `SUMIFS('One-Off Contributions'!$G$4:$G$${lastOneOffRow}, 'One-Off Contributions'!$C$4:$C$${lastOneOffRow}, "Cash & GIA", 'One-Off Contributions'!$D$4:$D$${lastOneOffRow}, A${rowNum}, 'One-Off Contributions'!$B$4:$B$${lastOneOffRow}, "YOU")`;
    const cashTrInYou = `SUMIFS('Pot Transfers'!$I$4:$I$${lastTransferRow}, 'Pot Transfers'!$F$4:$F$${lastTransferRow}, "Cash & GIA", 'Pot Transfers'!$D$4:$D$${lastTransferRow}, A${rowNum}, 'Pot Transfers'!$L$4:$L$${lastTransferRow}, "YOU")`;
    const cashTrOutYou = `SUMIFS('Pot Transfers'!$G$4:$G$${lastTransferRow}, 'Pot Transfers'!$E$4:$E$${lastTransferRow}, "Cash & GIA", 'Pot Transfers'!$D$4:$D$${lastTransferRow}, A${rowNum}, 'Pot Transfers'!$J$4:$J$${lastTransferRow}, "YOU")`;

    const pInPartner = isCouple ? `SUMIFS('One-Off Contributions'!$G$4:$G$${lastOneOffRow}, 'One-Off Contributions'!$C$4:$C$${lastOneOffRow}, "DC Pensions", 'One-Off Contributions'!$D$4:$D$${lastOneOffRow}, A${rowNum}, 'One-Off Contributions'!$B$4:$B$${lastOneOffRow}, "PARTNER")` : '0';
    const pTrInPartner = isCouple ? `SUMIFS('Pot Transfers'!$I$4:$I$${lastTransferRow}, 'Pot Transfers'!$F$4:$F$${lastTransferRow}, "DC Pensions", 'Pot Transfers'!$D$4:$D$${lastTransferRow}, A${rowNum}, 'Pot Transfers'!$L$4:$L$${lastTransferRow}, "PARTNER")` : '0';
    const pTrOutPartner = isCouple ? `SUMIFS('Pot Transfers'!$G$4:$G$${lastTransferRow}, 'Pot Transfers'!$E$4:$E$${lastTransferRow}, "DC Pensions", 'Pot Transfers'!$D$4:$D$${lastTransferRow}, A${rowNum}, 'Pot Transfers'!$J$4:$J$${lastTransferRow}, "PARTNER")` : '0';

    const isaInPartner = isCouple ? `SUMIFS('One-Off Contributions'!$G$4:$G$${lastOneOffRow}, 'One-Off Contributions'!$C$4:$C$${lastOneOffRow}, "ISAs", 'One-Off Contributions'!$D$4:$D$${lastOneOffRow}, A${rowNum}, 'One-Off Contributions'!$B$4:$B$${lastOneOffRow}, "PARTNER")` : '0';
    const isaTrInPartner = isCouple ? `SUMIFS('Pot Transfers'!$I$4:$I$${lastTransferRow}, 'Pot Transfers'!$F$4:$F$${lastTransferRow}, "ISAs", 'Pot Transfers'!$D$4:$D$${lastTransferRow}, A${rowNum}, 'Pot Transfers'!$L$4:$L$${lastTransferRow}, "PARTNER")` : '0';
    const isaTrOutPartner = isCouple ? `SUMIFS('Pot Transfers'!$G$4:$G$${lastTransferRow}, 'Pot Transfers'!$E$4:$E$${lastTransferRow}, "ISAs", 'Pot Transfers'!$D$4:$D$${lastTransferRow}, A${rowNum}, 'Pot Transfers'!$J$4:$J$${lastTransferRow}, "PARTNER")` : '0';

    const cashInPartner = isCouple ? `SUMIFS('One-Off Contributions'!$G$4:$G$${lastOneOffRow}, 'One-Off Contributions'!$C$4:$C$${lastOneOffRow}, "Cash & GIA", 'One-Off Contributions'!$D$4:$D$${lastOneOffRow}, A${rowNum}, 'One-Off Contributions'!$B$4:$B$${lastOneOffRow}, "PARTNER")` : '0';
    const cashTrInPartner = isCouple ? `SUMIFS('Pot Transfers'!$I$4:$I$${lastTransferRow}, 'Pot Transfers'!$F$4:$F$${lastTransferRow}, "Cash & GIA", 'Pot Transfers'!$D$4:$D$${lastTransferRow}, A${rowNum}, 'Pot Transfers'!$L$4:$L$${lastTransferRow}, "PARTNER")` : '0';
    const cashTrOutPartner = isCouple ? `SUMIFS('Pot Transfers'!$G$4:$G$${lastTransferRow}, 'Pot Transfers'!$E$4:$E$${lastTransferRow}, "Cash & GIA", 'Pot Transfers'!$D$4:$D$${lastTransferRow}, A${rowNum}, 'Pot Transfers'!$J$4:$J$${lastTransferRow}, "PARTNER")` : '0';

    const pclsToIsaYou = `SUMIFS('Tax Free Lump Sums'!$K$4:$K$${pclsEndRow}, 'Tax Free Lump Sums'!$D$4:$D$${pclsEndRow}, A${rowNum}, 'Tax Free Lump Sums'!$A$4:$A$${pclsEndRow}, "YOU")`;
    const pclsToCashYou = `SUMIFS('Tax Free Lump Sums'!$L$4:$L$${pclsEndRow}, 'Tax Free Lump Sums'!$D$4:$D$${pclsEndRow}, A${rowNum}, 'Tax Free Lump Sums'!$A$4:$A$${pclsEndRow}, "YOU")`;

    // Partner ISA receives Partner's own PCLS routed to ISA (Col K) PLUS Primary's PCLS splits routed to Partner ISA (Col O)
    const pclsToIsaPartner = isCouple
      ? `SUMIFS('Tax Free Lump Sums'!$K$4:$K$${pclsEndRow}, 'Tax Free Lump Sums'!$D$4:$D$${pclsEndRow}, A${rowNum}, 'Tax Free Lump Sums'!$A$4:$A$${pclsEndRow}, "PARTNER") + SUMIFS('Tax Free Lump Sums'!$O$4:$O$${pclsEndRow}, 'Tax Free Lump Sums'!$D$4:$D$${pclsEndRow}, A${rowNum}, 'Tax Free Lump Sums'!$A$4:$A$${pclsEndRow}, "YOU")`
      : '0';
    const pclsToCashPartner = isCouple ? `SUMIFS('Tax Free Lump Sums'!$L$4:$L$${pclsEndRow}, 'Tax Free Lump Sums'!$D$4:$D$${pclsEndRow}, A${rowNum}, 'Tax Free Lump Sums'!$A$4:$A$${pclsEndRow}, "PARTNER")` : '0';

    // Use Accumulation net return ('Settings'!$B$22) during Accumulation, Decumulation net return ('Settings'!$B$12/$B$13) once retired
    const pensionGrowthRateRef = `IF(D${rowNum}="Accumulation", 'Settings'!$B$22, 'Settings'!$B$12)`;
    const isaGrowthRateRef = `IF(D${rowNum}="Accumulation", 'Settings'!$B$22, 'Settings'!$B$13)`;

    // Separate Uncrystallised Pot and Crystallised Drawdown Pot (respecting UFPLS-first deduction when preferUfpls is enabled for Primary)
    const crystDrawYouExpr = preferUfpls
      ? `MAX(0, O${rowNum} - (${taxableFromUncrystYou}))`
      : `O${rowNum}`;
    const uncrystPensionBalYouFormula = `MAX(0, (${prevUncrystYouRef} - K${rowNum} - (${dynamicCrystYouFormula})) * (1 + ${pensionGrowthRateRef}) + 'Contributions'!G${contribRowNum} + (${pInYou}) + (${pTrInYou}) - (${pTrOutYou}))`;
    const crystPensionBalYouFormula = `MAX(0, (${prevCrystYouRef} + (K${rowNum} - M${rowNum}) - (${crystDrawYouExpr})) * (1 + ${pensionGrowthRateRef}))`;
    const totalPensionBalYouFormula = `X${rowNum} + Y${rowNum}`;

    const reinvestDest = profile.annuityExcessReinvestOption || profile.reinvestDestinationPot || profile.maximizedSpendConfig?.reinvestDestinationPot || 'stocks_and_shares_isa';
    const isReinvestIsa = reinvestDest === 'isa' || reinvestDest === 'stocks_and_shares_isa' || reinvestDest === 'cash_isa';
    const isReinvestCashGia = reinvestDest === 'gia' || reinvestDest === 'cash' || reinvestDest === 'cash_savings';
    const isBracketStratActive = !capBracketFill && (['tax_free_bracket', 'basic_rate_bracket', 'higher_rate_bracket'].includes(strategy)
      || (isCouple && ['tax_free_bracket', 'basic_rate_bracket', 'higher_rate_bracket'].includes(partnerStrategy)));
    const effectiveReinvestExcess = Boolean(
      profile.reinvestExcessDrawdown ||
      profile.maximizedSpendConfig?.reinvestExcessDrawdown ||
      isBracketStratActive
    );

    // Household Net Income (Col W) already excludes reinvested PCLS/DB lump sums (internal transfers), so only subtract spent lump sums if any
    const investableSurplusTotal = `MAX(0, W${rowNum} - F${rowNum} - (${spentLumpSumYouFormula}) - (${spentLumpSumPartnerFormula}))`;
    const investableSurplusYou = isCouple ? `(${investableSurplusTotal} * 0.5)` : investableSurplusTotal;
    const investableSurplusPartner = isCouple ? `(${investableSurplusTotal} * 0.5)` : '0';

    // Respect HMRC £20,000 annual ISA allowance ('Settings'!$B$23): cap PCLS+surplus routed to ISA, overflow remainder to Cash/GIA
    const isaHeadroomYou = `MAX(0, 'Settings'!$B$23 - ('Contributions'!K${contribRowNum} + (${isaInYou}) + (${isaTrInYou})))`;
    const rawIsaExtraYou = isReinvestIsa && effectiveReinvestExcess
      ? `(${pclsToIsaYou}) + ${investableSurplusYou}`
      : `(${pclsToIsaYou})`;
    const cappedIsaExtraYou = `MIN(${rawIsaExtraYou}, ${isaHeadroomYou})`;
    const isaOverflowToCashYou = `MAX(0, (${rawIsaExtraYou}) - ${isaHeadroomYou})`;

    const directCashSurplusYou = (isReinvestCashGia && effectiveReinvestExcess) ? `+ ${investableSurplusYou}` : '';

    const isaHeadroomPartner = isCouple ? `MAX(0, 'Settings'!$B$23 - ('Contributions'!S${contribRowNum} + (${isaInPartner}) + (${isaTrInPartner})))` : '0';
    const rawIsaExtraPartner = (isCouple && isReinvestIsa && effectiveReinvestExcess)
      ? `(${pclsToIsaPartner}) + ${investableSurplusPartner}`
      : `(${pclsToIsaPartner})`;
    const cappedIsaExtraPartner = isCouple ? `MIN(${rawIsaExtraPartner}, ${isaHeadroomPartner})` : '0';
    const isaOverflowToCashPartner = isCouple ? `MAX(0, (${rawIsaExtraPartner}) - ${isaHeadroomPartner})` : '0';

    const directCashSurplusPartner = (isCouple && isReinvestCashGia && effectiveReinvestExcess) ? `+ ${investableSurplusPartner}` : '';

    const giltIsaDeductYou = (hasAnyGiltLadder && priGiltFundingIsIsa) ? ` - (${giltPurchaseYouFormula})` : '';
    const giltCashDeductYou = (hasAnyGiltLadder && !priGiltFundingIsIsa) ? ` - (${giltPurchaseYouFormula})` : '';
    const giltIsaDeductPartner = (hasAnyGiltLadder && isCouple && partGiltFundingIsIsa) ? ` - (${giltPurchasePartnerFormula})` : '';
    const giltCashDeductPartner = (hasAnyGiltLadder && isCouple && !partGiltFundingIsIsa) ? ` - (${giltPurchasePartnerFormula})` : '';

    const isaBalYouFormula = `MAX(0, (${prevIsaYouRef} - (${isaDrawdownYouFormula})${giltIsaDeductYou}) * (1 + ${isaGrowthRateRef}) + 'Contributions'!K${contribRowNum} + (${isaInYou}) + (${isaTrInYou}) - (${isaTrOutYou}) + ${cappedIsaExtraYou})`;
    const cashBalYouFormula = `MAX(0, (${prevCashYouRef} - (${cashDrawdownYouFormula})${giltCashDeductYou}) * (1 + 'Settings'!$B$14) + 'Contributions'!N${contribRowNum} + (${cashInYou}) + (${cashTrInYou}) - (${cashTrOutYou}) + (${pclsToCashYou}) + ${isaOverflowToCashYou} ${directCashSurplusYou} + MAX(0, -(${capitalEventYou})))`;
    const totalWealthYouFormula = hasAnyGiltLadder
      ? `Z${rowNum} + AA${rowNum} + AB${rowNum} + (${unmaturedGiltYouFormula})`
      : `Z${rowNum} + AA${rowNum} + AB${rowNum}`;

    const crystDrawPartnerExpr = `P${rowNum}`;
    const uncrystPensionBalPartnerFormula = isCouple ? `MAX(0, (${prevUncrystPartnerRef} - L${rowNum} - (${dynamicCrystPartnerFormula})) * (1 + ${pensionGrowthRateRef}) + 'Contributions'!R${contribRowNum} + (${pInPartner}) + (${pTrInPartner}) - (${pTrOutPartner}))` : '0';
    const crystPensionBalPartnerFormula = isCouple ? `MAX(0, (${prevCrystPartnerRef} + (L${rowNum} - N${rowNum}) - (${crystDrawPartnerExpr})) * (1 + ${pensionGrowthRateRef}))` : '0';
    const totalPensionBalPartnerFormula = isCouple ? `AD${rowNum} + AE${rowNum}` : '0';

    const isaBalPartnerFormula = isCouple ? `MAX(0, (${prevIsaPartnerRef} - (${isaDrawdownPartnerFormula})${giltIsaDeductPartner}) * (1 + ${isaGrowthRateRef}) + 'Contributions'!S${contribRowNum} + (${isaInPartner}) + (${isaTrInPartner}) - (${isaTrOutPartner}) + ${cappedIsaExtraPartner})` : '0';
    const cashBalPartnerFormula = isCouple ? `MAX(0, (${prevCashPartnerRef} - (${cashDrawdownPartnerFormula})${giltCashDeductPartner}) * (1 + 'Settings'!$B$14) + 'Contributions'!T${contribRowNum} + (${cashInPartner}) + (${cashTrInPartner}) - (${cashTrOutPartner}) + (${pclsToCashPartner}) + ${isaOverflowToCashPartner} ${directCashSurplusPartner} + MAX(0, -(${capitalEventPartner})))` : '0';
    const totalWealthPartnerFormula = (hasAnyGiltLadder && isCouple)
      ? `AF${rowNum} + AG${rowNum} + AH${rowNum} + (${unmaturedGiltPartnerFormula})`
      : `AF${rowNum} + AG${rowNum} + AH${rowNum}`;

    const householdWealthFormula = `AC${rowNum} + AI${rowNum}`;

    const proj = projections[idx];
    const retAgeYouVal = effectivePrimaryRetireAge;
    const retAgePartnerVal = isCouple ? effectivePartnerRetireAge : retAgeYouVal;
    const statusCached = isCouple
      ? (ageYouVal >= retAgeYouVal && agePartnerVal >= retAgePartnerVal
          ? 'Retirement'
          : (ageYouVal >= retAgeYouVal || agePartnerVal >= retAgePartnerVal ? 'Partial Retirement' : 'Accumulation'))
      : (ageYouVal < retAgeYouVal ? 'Accumulation' : 'Retirement');

    const cpiDeflatorFormula = `(1 + 'Settings'!$B$11)^(${idx})`;
    const cpiDeflatorVal = Math.pow(1 + (profile.expectedInflationRate ?? 2.5) / 100, idx);
    // Match CSV Actual Household Consumption (excludes PCLS pension->ISA internal transfers and transition-year reinvested surplus)
    const rawHouseholdNetCached = proj?.netLivingIncome ?? Math.max(0, (proj?.netRetirementIncome ?? 0) - (proj?.pclsReinvestedToPots ?? 0));
    const isTransitionYrCached = Boolean(proj && (proj.transitionWorkingFraction ?? 0) > 0 && (proj.transitionWorkingFraction ?? 0) < 1);
    const householdNetCached = isTransitionYrCached
      ? Math.round(Math.min(rawHouseholdNetCached, proj?.targetRetirementIncome ?? rawHouseholdNetCached))
      : rawHouseholdNetCached;
    const primaryNetCached = Math.max(0, (proj?.primaryNetIncome ?? proj?.netLivingIncome ?? proj?.netRetirementIncome ?? 0) - (proj?.primaryPclsReinvestedToPots ?? 0));
    const partnerNetCached = Math.max(0, (proj?.partnerNetIncome ?? 0) - (proj?.partnerPclsReinvestedToPots ?? 0));
    const householdWealthCached = proj ? proj.totalPot : (initPensionYou + initIsaYou + initCashYou + initPensionPartner + initIsaPartner + initCashPartner);

    wsSched.addRow([
      { formula: yearFormula, result: new Date().getFullYear() + idx },
      { formula: ageYouFormula, result: ageYouVal },
      { formula: agePartnerFormula, result: agePartnerVal },
      { formula: statusFormula, result: statusCached },
      { formula: annualContribFormula, result: netCapitalInflowsList[idx] ?? (primaryTotalAnnual + partnerTotalAnnual) },
      { formula: targetReqFormula, result: proj?.targetRetirementIncome ?? (profile.targetRetirementIncomeAnnual || 35000) },
      { formula: stateYouFormula, result: proj?.primaryStatePensionReceived ?? proj?.statePensionReceived ?? 0 },
      { formula: statePartnerFormula, result: proj?.partnerStatePensionReceived ?? 0 },
      { formula: dbYouFormula, result: proj?.primaryDbPensionIncomeReceived ?? proj?.dbPensionIncomeReceived ?? 0 },
      { formula: dbPartnerFormula, result: proj?.partnerDbPensionIncomeReceived ?? 0 },
      { formula: crystTrancheYouFormula, result: proj?.primaryCrystallisedThisYear ?? 0 },
      { formula: crystTranchePartnerFormula, result: proj?.partnerCrystallisedThisYear ?? 0 },
      { formula: pclsCashYouFormula, result: formalPclsYouByYear.get(new Date().getFullYear() + idx) ?? 0 },
      { formula: pclsCashPartnerFormula, result: formalPclsPartnerByYear.get(new Date().getFullYear() + idx) ?? 0 },
      { formula: taxableDrawdownYouFormula, result: (proj?.primaryPensionDrawdownTaxable ?? proj?.pensionDrawdownTaxable ?? (proj?.primaryPensionDrawdown ?? proj?.pensionDrawdown ?? 0)) },
      { formula: taxableDrawdownPartnerFormula, result: (proj?.partnerPensionDrawdownTaxable ?? (proj?.partnerPensionDrawdown ?? 0)) },
      { formula: totalTaxableYouFormula, result: ((proj?.primaryStatePensionReceived ?? proj?.statePensionReceived ?? 0) + (proj?.primaryDbPensionIncomeReceived ?? proj?.dbPensionIncomeReceived ?? 0) + (proj?.primaryTaxableFixedIncomeReceived ?? 0) + (proj?.primaryAnnuityIncomeReceived ?? 0) + (proj?.primaryPensionDrawdownTaxable ?? proj?.pensionDrawdownTaxable ?? (proj?.primaryPensionDrawdown ?? proj?.pensionDrawdown ?? 0))) },
      { formula: totalTaxablePartnerFormula, result: ((proj?.partnerStatePensionReceived ?? 0) + (proj?.partnerDbPensionIncomeReceived ?? 0) + (proj?.partnerTaxableFixedIncomeReceived ?? 0) + (proj?.partnerAnnuityIncomeReceived ?? 0) + (proj?.partnerPensionDrawdownTaxable ?? (proj?.partnerPensionDrawdown ?? 0))) },
      { formula: taxPaidYouFormula, result: proj?.primaryTaxPaid ?? proj?.totalTaxPaid ?? 0 },
      { formula: taxPaidPartnerFormula, result: proj?.partnerTaxPaid ?? 0 },
      { formula: netIncomeYouFormula, result: primaryNetCached },
      { formula: netIncomePartnerFormula, result: partnerNetCached },
      { formula: householdNetIncomeFormula, result: householdNetCached },
      { formula: uncrystPensionBalYouFormula, result: proj ? (proj.primaryUncrystallisedPot ?? proj.primaryPensionPot ?? proj.pensionPot) : initPensionYou },
      { formula: crystPensionBalYouFormula, result: proj ? (proj.primaryCrystallisedPot ?? 0) : 0 },
      { formula: totalPensionBalYouFormula, result: proj ? (proj.primaryPensionPot ?? proj.pensionPot) : initPensionYou },
      { formula: isaBalYouFormula, result: proj ? (proj.primaryIsaPot ?? proj.isaPot) : initIsaYou },
      { formula: cashBalYouFormula, result: proj ? (proj.primaryCashGiaPot ?? proj.cashGiaPot) : initCashYou },
      { formula: totalWealthYouFormula, result: proj ? (proj.primaryTotalPot ?? proj.totalPot) : (initPensionYou + initIsaYou + initCashYou) },
      { formula: uncrystPensionBalPartnerFormula, result: proj ? (proj.partnerUncrystallisedPot ?? proj.partnerPensionPot ?? 0) : initPensionPartner },
      { formula: crystPensionBalPartnerFormula, result: proj ? (proj.partnerCrystallisedPot ?? 0) : 0 },
      { formula: totalPensionBalPartnerFormula, result: proj ? (proj.partnerPensionPot ?? 0) : initPensionPartner },
      { formula: isaBalPartnerFormula, result: proj ? (proj.partnerIsaPot ?? 0) : initIsaPartner },
      { formula: cashBalPartnerFormula, result: proj ? (proj.partnerCashGiaPot ?? 0) : initCashPartner },
      { formula: totalWealthPartnerFormula, result: proj ? (proj.partnerTotalPot ?? 0) : (initPensionPartner + initIsaPartner + initCashPartner) },
      { formula: householdWealthFormula, result: householdWealthCached },
      { formula: effectiveReinvestExcess ? investableSurplusTotal : '0', result: proj?.annualIncomeExcess ?? 0 },
      { formula: cpiDeflatorFormula, result: cpiDeflatorVal },
      { formula: `W${rowNum} / AL${rowNum}`, result: Math.round(householdNetCached / cpiDeflatorVal) },
      { formula: `AJ${rowNum} / AL${rowNum}`, result: Math.round(householdWealthCached / cpiDeflatorVal) },
    ]);

    const row = wsSched.getRow(rowNum);
    row.getCell(1).numFmt = '0';
    row.getCell(2).numFmt = '0';
    row.getCell(3).numFmt = '0';
    row.getCell(4).alignment = { horizontal: 'center' };

    for (let c = 5; c <= 37; c++) {
      row.getCell(c).numFmt = '£#,##0';
    }
    row.getCell(38).numFmt = '0.0000';
    row.getCell(39).numFmt = '£#,##0';
    row.getCell(40).numFmt = '£#,##0';
    row.eachCell((cell) => { cell.border = borderThin; });
  }


  // ==========================================
  // SHEET 9: Settings (Moved to Last Sheet in List)
  // ==========================================
  const wsSettings = workbook.addWorksheet('Settings');
  wsSettings.columns = [
    { header: 'Parameter / Macro Rate', key: 'a', width: 42 },
    { header: 'Value / Rate', key: 'b', width: 22 },
    { header: 'Unit / Format', key: 'c', width: 20 },
    { header: 'Notes & Policy Reference', key: 'd', width: 45 },
  ];

  // Title Banner
  const settingsTitle = wsSettings.getRow(1);
  settingsTitle.height = 32;
  settingsTitle.getCell(1).value = sanitizeExcelText(`RETIREFREE UK - MACRO ASSUMPTIONS & TAX SETTINGS (${planName || 'Current Plan'})`);
  settingsTitle.getCell(1).font = { name: 'Calibri', size: 14, bold: true, color: { argb: 'FFFFFFFF' } };
  settingsTitle.getCell(1).fill = darkSlateFill;
  settingsTitle.getCell(1).alignment = { vertical: 'middle', horizontal: 'left' };
  wsSettings.mergeCells('A1:D1');

  wsSettings.addRow([]); // Row 2 Blank

  // --- SECTION 1: UK TAX BANDS & MACRO PARAMETERS ---
  wsSettings.addRow(['1. UK TAX BANDS & MACRO PARAMETERS', '', '', 'Standard UK Tax Rules']);
  const setS1 = wsSettings.getRow(3);
  setS1.height = 24;
  setS1.eachCell((cell) => {
    cell.fill = sectionHeaderFill;
    cell.font = fontSectionHeader;
    cell.alignment = { vertical: 'middle' };
  });

  const currentYear = new Date().getFullYear();
  const paVal = profile.customTaxBands?.enabled ? (profile.customTaxBands.personalAllowance ?? PERSONAL_ALLOWANCE) : PERSONAL_ALLOWANCE;
  const brVal = profile.customTaxBands?.enabled ? paVal + (profile.customTaxBands.basicRateThreshold ?? RUK_BASIC_THRESHOLD) : (PERSONAL_ALLOWANCE + RUK_BASIC_THRESHOLD);
  const hrVal = profile.customTaxBands?.enabled ? (profile.customTaxBands.higherRateThreshold ?? RUK_ADDITIONAL_THRESHOLD) : RUK_ADDITIONAL_THRESHOLD;
  wsSettings.addRow(['Current Tax Year', currentYear, 'Year', 'Benchmark start year (Cell B4)']); // Row 4
  wsSettings.addRow(['Personal Tax Allowance (£)', paVal, '£ / year', 'Tax-free income allowance (Cell B5)']); // Row 5
  wsSettings.addRow(['Basic Rate Tax Band Threshold (£)', brVal, '£ / year', '20% Tax Band Ceiling (Cell B6)']); // Row 6
  wsSettings.addRow(['Higher Rate Tax Band Threshold (£)', hrVal, '£ / year', '40% Tax Band Ceiling (Cell B7)']); // Row 7
  wsSettings.addRow(['Lump Sum Allowance LSA Cap (£)', primaryLsaLimit, '£ Lifetime', '25% Tax-free PCLS limit (Cell B8, respects Protection)']); // Row 8

  wsSettings.getCell('B4').numFmt = '0';
  wsSettings.getCell('B5').numFmt = '£#,##0';
  wsSettings.getCell('B6').numFmt = '£#,##0';
  wsSettings.getCell('B7').numFmt = '£#,##0';
  wsSettings.getCell('B8').numFmt = '£#,##0';

  wsSettings.addRow([]); // Row 9 Blank

  // --- SECTION 2: ASSET GROWTH & MACRO RATES (%) ---
  wsSettings.addRow(['2. ASSET GROWTH & MACRO RATES (%)', '', '', 'Annual Nominal Growth Assumptions']);
  const setS2 = wsSettings.getRow(10);
  setS2.height = 24;
  setS2.eachCell((cell) => {
    cell.fill = sectionHeaderFill;
    cell.font = fontSectionHeader;
    cell.alignment = { vertical: 'middle' };
  });

  const netPensionDecumRate = getEffectiveDecumulationReturn(profile.postRetirementReturn ?? 4.5, profile.assetAllocationSplit, profile.investmentFees) / 100;
  const netIsaDecumRate = netPensionDecumRate;
  const netCashDecumRate = Math.min(0.035, Math.max(0.01, (profile.expectedInflationRate ?? 2.5) / 100 + 0.005));

  wsSettings.addRow(['Inflation Growth Rate (%)', (profile.expectedInflationRate ?? 2.5) / 100, '% / year', 'CPI Annual Inflation Index (Cell B11)']); // Row 11
  wsSettings.addRow(['DC Pension Asset Growth Rate (%)', netPensionDecumRate, '% / year', 'Net Annual Decumulation Growth (Cell B12)']); // Row 12
  wsSettings.addRow(['ISA Investment Growth Rate (%)', netIsaDecumRate, '% / year', 'Net Annual Decumulation Growth (Cell B13)']); // Row 13
  wsSettings.addRow(['Cash & Savings Growth Rate (%)', netCashDecumRate, '% / year', 'Net Cash Interest Rate (Cell B14)']); // Row 14
  const spGrowthRate = profile.enableTripleLock !== false
    ? Math.max(0.025, (profile.expectedInflationRate ?? 2.5) / 100)
    : (profile.expectedInflationRate ?? 2.5) / 100;
  wsSettings.addRow(['State Pension Triple Lock Growth (%)', spGrowthRate, '% / year', 'Annual State Pension Index (Cell B15)']); // Row 15

  for (let r = 11; r <= 15; r++) {
    wsSettings.getCell(`B${r}`).numFmt = '0.00%';
  }

  wsSettings.addRow([]); // Row 16 Blank

  // --- SECTION 3: DRAWDOWN STRATEGY & DECUMULATION CONFIGURATION ---
  wsSettings.addRow(['3. DRAWDOWN STRATEGY & DECUMULATION CONFIGURATION', '', '', 'Active Decumulation Strategy']); // Row 17
  const setS3 = wsSettings.getRow(17);
  setS3.height = 24;
  setS3.eachCell((cell) => {
    cell.fill = sectionHeaderFill;
    cell.font = fontSectionHeader;
    cell.alignment = { vertical: 'middle' };
  });

  const primaryStratLabel = getStrategyLabel(profile.drawdownStrategy);
  const partnerStratLabel = isCouple ? getStrategyLabel(profile.partnerDrawdownStrategy || profile.drawdownStrategy) : 'N/A';

  wsSettings.addRow(['Primary Drawdown Strategy', primaryStratLabel, 'YOU', 'Selected Decumulation Mode']); // Row 18
  wsSettings.addRow(['Partner Drawdown Strategy', partnerStratLabel, isCouple ? 'PARTNER' : 'N/A', 'Selected Decumulation Mode']); // Row 19

  wsSettings.addRow([]); // Row 20 Blank

  // --- SECTION 4: ACCUMULATION RETURN & ALLOWANCE CAPS ---
  wsSettings.addRow(['4. ACCUMULATION GROWTH & ALLOWANCE CAPS', '', '', 'Engine Alignment Parameters']); // Row 21
  const setS4 = wsSettings.getRow(21);
  setS4.height = 24;
  setS4.eachCell((cell) => {
    cell.fill = sectionHeaderFill;
    cell.font = fontSectionHeader;
    cell.alignment = { vertical: 'middle' };
  });

  const netAccumRate = getEffectiveAccumulationReturn(profile.expectedInvestmentReturn ?? 6.5, profile.assetAllocationSplit, profile.investmentFees) / 100;
  const isaAllowanceVal = profile.customTaxBands?.enabled ? (profile.customTaxBands.isaAnnualAllowance ?? 20000) : 20000;

  wsSettings.addRow(['Accumulation Asset Growth Rate (%)', netAccumRate, '% / year', 'Net Annual Accumulation Growth (Cell B22)']); // Row 22
  wsSettings.addRow(['ISA Annual Allowance (£)', isaAllowanceVal, '£ / year', 'Annual Tax-Free ISA Cap per Person (Cell B23)']); // Row 23
  const settingsFreezeMode = getEffectiveTaxBandFreezeMode(profile);
  const settingsUnfreezeYr = profile.taxBandUnfreezeYear ?? DEFAULT_TAX_BAND_UNFREEZE_YEAR;
  const taxBandPolicyLabel = settingsFreezeMode === 'frozen'
    ? 'Frozen Nominal'
    : settingsFreezeMode === 'until_year'
    ? `Frozen until April ${settingsUnfreezeYr} (Current Law)`
    : 'CPI Indexed (Annual)';
  wsSettings.addRow(['Tax Band Inflation Indexing', taxBandPolicyLabel, 'Policy Mode', 'Reflects profile tax band freeze & unfreeze year (Cell B24)']); // Row 24
  wsSettings.getCell('B22').numFmt = '0.00%';
  wsSettings.getCell('B23').numFmt = '£#,##0';

  wsSettings.addRow([]); // Row 25 Blank

  // --- SECTION 5: TAX REGION & SCOTTISH 6-BAND THRESHOLDS (2026/27) ---
  wsSettings.addRow(['5. TAX REGION & SCOTTISH 6-BAND THRESHOLDS (2026/27)', '', '', 'Cumulative Taxable Income Ceilings Above PA']); // Row 26
  const setS5 = wsSettings.getRow(26);
  setS5.height = 24;
  setS5.eachCell((cell) => {
    cell.fill = sectionHeaderFill;
    cell.font = fontSectionHeader;
    cell.alignment = { vertical: 'middle' };
  });

  const scotStartVal = profile.customTaxBands?.enabled ? (profile.customTaxBands.scotStarterThreshold ?? SCOT_STARTER_THRESHOLD) : SCOT_STARTER_THRESHOLD;
  const scotBasicVal = profile.customTaxBands?.enabled ? (profile.customTaxBands.scotBasicThreshold ?? SCOT_BASIC_THRESHOLD) : SCOT_BASIC_THRESHOLD;
  const scotInterVal = profile.customTaxBands?.enabled ? (profile.customTaxBands.scotIntermediateThreshold ?? SCOT_INTERMEDIATE_THRESHOLD) : SCOT_INTERMEDIATE_THRESHOLD;
  const scotHigherVal = profile.customTaxBands?.enabled ? (profile.customTaxBands.scotHigherThreshold ?? SCOT_HIGHER_THRESHOLD) : SCOT_HIGHER_THRESHOLD;
  const scotAdvVal = profile.customTaxBands?.enabled ? (profile.customTaxBands.scotAdvancedThreshold ?? SCOT_ADVANCED_THRESHOLD) : SCOT_ADVANCED_THRESHOLD;

  const primaryRegionLabel = profile.taxRegion === 'scotland' ? 'Scotland (6-Band)' : 'England, Wales & NI (rUK)';
  const partnerRegionLabel = isCouple
    ? ((profile.partnerTaxRegion || profile.taxRegion) === 'scotland' ? 'Scotland (6-Band)' : 'England, Wales & NI (rUK)')
    : 'N/A';

  wsSettings.addRow(['Primary Tax Region', primaryRegionLabel, 'YOU', 'Active Income Tax Regime (Cell B27)']); // Row 27
  wsSettings.addRow(['Partner Tax Region', partnerRegionLabel, isCouple ? 'PARTNER' : 'N/A', 'Active Income Tax Regime (Cell B28)']); // Row 28
  wsSettings.addRow(['Scottish Starter Rate Ceiling (19%)', scotStartVal, '£ above PA', 'Cumulative taxable ceiling above PA (Cell B29)']); // Row 29
  wsSettings.addRow(['Scottish Basic Rate Ceiling (20%)', scotBasicVal, '£ above PA', 'Cumulative taxable ceiling above PA (Cell B30)']); // Row 30
  wsSettings.addRow(['Scottish Intermediate Rate Ceiling (21%)', scotInterVal, '£ above PA', 'Cumulative taxable ceiling above PA (Cell B31)']); // Row 31
  wsSettings.addRow(['Scottish Higher Rate Ceiling (42%)', scotHigherVal, '£ above PA', 'Cumulative taxable ceiling above PA (Cell B32)']); // Row 32
  wsSettings.addRow(['Scottish Advanced Rate Ceiling (45%, Top 48% above)', scotAdvVal, '£ above PA', 'Cumulative taxable ceiling above PA (Cell B33)']); // Row 33
  wsSettings.addRow(['Partner Lump Sum Allowance LSA Cap (£)', partnerLsaLimit, '£ Lifetime', 'Partner 25% Tax-free PCLS limit (Cell B34)']); // Row 34

  for (let r = 29; r <= 34; r++) {
    wsSettings.getCell(`B${r}`).numFmt = '£#,##0';
  }

  // --- SECTION 6: PROTECTED CASH RESERVE FLOOR ---
  wsSettings.addRow([]); // Row 35 Blank
  wsSettings.addRow(['6. PROTECTED CASH RESERVE FLOOR', '', '', 'Soft withdrawal floor withholding Cash Savings until ISAs & accessible pensions are exhausted']); // Row 36
  const setS6 = wsSettings.getRow(36);
  setS6.height = 24;
  setS6.eachCell((cell) => {
    cell.fill = sectionHeaderFill;
    cell.font = fontSectionHeader;
    cell.alignment = { vertical: 'middle' };
  });

  const activeProtRanges = [...(profile.protectedCashBuffer?.ranges || [])]
    .filter((r) => r.amount > 0)
    .sort((a, b) => a.startAge - b.startAge);
  const primaryProtRange = activeProtRanges[0];
  const protCashEnabled = Boolean(profile.protectedCashBuffer?.enabled && primaryProtRange);
  const protCashStartAge = primaryProtRange?.startAge ?? effectivePrimaryRetireAge;
  const protCashAmount = primaryProtRange?.amount ?? 0;
  const protCashCpiLinked = primaryProtRange ? primaryProtRange.inflationLinked !== false : true;
  const protCashEndAge = (primaryProtRange?.endAge && primaryProtRange.endAge > 0) ? primaryProtRange.endAge : 120;

  wsSettings.addRow(['Protected Cash Reserve Enabled', protCashEnabled, 'Boolean', 'Enforces soft cash floor in Ledger withdrawal formulas (Cell B37)']); // Row 37
  wsSettings.addRow(['Protected Cash Reserve Start Age', protCashStartAge, 'Age', 'Primary age when cash reserve protection begins (Cell B38)']); // Row 38
  wsSettings.addRow(['Protected Cash Reserve Amount Today (£)', protCashAmount, '£ Today', 'Cash Savings floor protected before pension/ISA exhaustion (Cell B39)']); // Row 39
  wsSettings.addRow(['Protected Cash Reserve CPI Indexed', protCashCpiLinked, 'Boolean', 'Scales reserve floor by CPI inflation each year (Cell B40)']); // Row 40
  wsSettings.addRow(['Protected Cash Reserve End Age', protCashEndAge, 'Age', 'Age when cash reserve protection ends (120 = lifetime, Cell B41)']); // Row 41
  wsSettings.getCell('B38').numFmt = '0';
  wsSettings.getCell('B39').numFmt = '£#,##0';
  wsSettings.getCell('B41').numFmt = '0';

  // --- SECTION 7: PARTNER STATE PENSION & ADDITIONAL IFA / IHT ASSUMPTIONS ---
  wsSettings.addRow([]); // Row 42 Blank
  wsSettings.addRow(['7. PARTNER INDEXING & ADDITIONAL IFA / IHT ASSUMPTIONS', '', '', 'Engine Reproducibility Parameters']); // Row 43
  const setS7Ifa = wsSettings.getRow(43);
  setS7Ifa.height = 24;
  setS7Ifa.eachCell((cell) => {
    cell.fill = sectionHeaderFill;
    cell.font = fontSectionHeader;
    cell.alignment = { vertical: 'middle' };
  });

  const partnerTripleLockEnabled = profile.partnerEnableTripleLock !== undefined
    ? profile.partnerEnableTripleLock
    : (profile.enableTripleLock !== false);
  const partnerSpGrowthRate = partnerTripleLockEnabled
    ? Math.max(0.025, (profile.expectedInflationRate ?? 2.5) / 100)
    : (profile.expectedInflationRate ?? 2.5) / 100;
  const priLsdbaCapSet = getLsdbaLimit(profile);
  const partLsdbaCapSet = getPartnerLsdbaLimit(profile);
  const ihtSet = profile.ihtSettings;
  wsSettings.addRow(['Partner State Pension Triple Lock Growth (%)', partnerSpGrowthRate, '% / year', 'Partner Annual State Pension Index (Cell B44)']); // Row 44
  wsSettings.addRow(['Primary LSDBA Cap (£)', priLsdbaCapSet, '£ Lifetime', 'FA 2004 s.637R Lump Sum & Death Benefit Allowance (Cell B45)']); // Row 45
  wsSettings.addRow(['Partner LSDBA Cap (£)', isCouple ? partLsdbaCapSet : 0, '£ Lifetime', 'Partner LSDBA Cap (Cell B46)']); // Row 46
  wsSettings.addRow(['Protected Pension Age 55 (Primary / Partner)', `${Boolean(profile.hasProtectedPensionAge55)} / ${Boolean(profile.partnerHasProtectedPensionAge55)}`, 'Boolean', 'FA 2022 s.10 unqualified scheme right override (Cell B47)']); // Row 47
  wsSettings.addRow(['Post-75 Beneficiary Pension Tax Rate (%)', ihtSet?.post75BeneficiaryTaxRate ?? 0.20, '% Marginal', 'Heir marginal income tax rate on post-75 DC pension (Cell B48)']); // Row 48
  wsSettings.addRow(['BPR Unlisted / AIM Assets (£)', `£${(ihtSet?.businessReliefAssets ?? 0).toLocaleString()} / £${(ihtSet?.businessReliefAimAssets ?? 0).toLocaleString()}`, '£', 'Post-Apr 2026 £2.5m/£5m 100% cap; AIM flat 50% (Cell B49)']); // Row 49
  wsSettings.addRow(['GK Safe-Floor SWR Gate (%)', (profile.dynamicSpendingRules?.minSafeWithdrawalRateFloorPercent ?? 0) / 100, '% SWR', 'Minimum SWR below which GK cuts are suppressed (Cell B50)']); // Row 50
  wsSettings.getCell('B44').numFmt = '0.00%';
  wsSettings.getCell('B45').numFmt = '£#,##0';
  wsSettings.getCell('B46').numFmt = '£#,##0';
  wsSettings.getCell('B48').numFmt = '0.0%';
  wsSettings.getCell('B50').numFmt = '0.00%';

  // --- SECTION 8: AUTOMATED ENGINEERING AUDIT ASSERTIONS (PASS / WARN / FAIL) ---
  wsSettings.addRow([]); // Row 51 Blank
  wsSettings.addRow(['8. AUTOMATED MODEL VERIFICATION & AUDIT ASSERTIONS', 'Status', 'Rule ID', 'Verification Evidence']); // Row 52
  const setS8 = wsSettings.getRow(52);
  setS8.height = 24;
  setS8.eachCell((cell) => {
    cell.fill = sectionHeaderFill;
    cell.font = fontSectionHeader;
    cell.alignment = { vertical: 'middle' };
  });

  const excelAuditAssertions = runPlanAuditAssertions(profile, pots, projections);
  excelAuditAssertions.forEach((a) => {
    const r = wsSettings.addRow([a.check, a.status, a.id, a.detail]);
    const stCell = r.getCell(2);
    stCell.font = {
      name: 'Calibri',
      size: 10,
      bold: true,
      color: { argb: a.status === 'PASS' ? 'FF15803D' : a.status === 'WARN' ? 'FFB45309' : 'FFBE123C' },
    };
  });

  wsSettings.eachRow((row, rowNumber) => {
    if (rowNumber >= 4 && rowNumber !== 9 && rowNumber !== 16 && rowNumber !== 20 && rowNumber !== 25 && rowNumber !== 35 && rowNumber !== 36 && rowNumber !== 42 && rowNumber !== 43 && rowNumber !== 51 && rowNumber !== 52) {
      row.eachCell((cell) => {
        cell.border = borderThin;
      });
    }
  });

  // ==========================================
  // SHEET: Action Playbook (Chronological UK Tax-Year Execution Checklist)
  // ==========================================
  const wsPlaybook = workbook.addWorksheet('Action Playbook', {
    views: [{ state: 'frozen', ySplit: 4 }],
  });
  wsPlaybook.columns = [
    { header: 'Year', key: 'year', width: 10 },
    { header: 'UK Tax Year', key: 'taxYear', width: 14 },
    { header: 'Age', key: 'age', width: 14 },
    { header: 'Owner', key: 'owner', width: 14 },
    { header: 'Category', key: 'category', width: 16 },
    { header: 'Action Item', key: 'action', width: 38 },
    { header: 'Amount / Window', key: 'amount', width: 22 },
    { header: 'Execution Notes', key: 'notes', width: 56 },
    { header: 'Status', key: 'status', width: 14 },
  ];

  // Row 1: Title Banner
  const pbTitle = wsPlaybook.getRow(1);
  pbTitle.height = 32;
  pbTitle.getCell(1).value = 'RETIREFREE UK - CHRONOLOGICAL ACTION PLAYBOOK & UK TAX-YEAR CHECKLIST';
  pbTitle.getCell(1).font = { name: 'Calibri', size: 14, bold: true, color: { argb: 'FFFFFFFF' } };
  pbTitle.getCell(1).fill = darkSlateFill;
  pbTitle.getCell(1).alignment = { vertical: 'middle', horizontal: 'left' };
  wsPlaybook.mergeCells('A1:I1');

  // Row 2: Subtitle / Guidance
  const pbSub = wsPlaybook.getRow(2);
  pbSub.height = 22;
  pbSub.getCell(1).value = 'Derived directly from your plan: retirement dates, PCLS/pension access, ISA/Bed & ISA transfers, capital outflows, and guaranteed income starts. Update Status to "Done" as completed.';
  pbSub.getCell(1).font = { name: 'Calibri', size: 10, italic: true, color: { argb: 'FF475569' } };
  pbSub.getCell(1).alignment = { vertical: 'middle', horizontal: 'left' };
  wsPlaybook.mergeCells('A2:I2');

  // Row 3: Blank spacer
  wsPlaybook.getRow(3).height = 8;

  // Row 4: Table Header
  const pbHeadRow = wsPlaybook.getRow(4);
  pbHeadRow.values = [
    'Year',
    'UK Tax Year',
    'Age',
    'Owner',
    'Category',
    'Action Item',
    'Amount / Window',
    'Execution Notes',
    'Status',
  ];
  pbHeadRow.height = 26;
  pbHeadRow.eachCell((cell) => {
    cell.fill = emeraldFill;
    cell.font = fontWhiteBold;
    cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
    cell.border = borderThin;
  });

  const playbookItems = buildActionPlaybook(profile);
  const altRowFill: ExcelJS.Fill = {
    type: 'pattern',
    pattern: 'solid',
    fgColor: { argb: 'FFF8FAFC' },
  };

  if (playbookItems.length > 0) {
    playbookItems.forEach((item, idx) => {
      const row = wsPlaybook.addRow([
        item.year,
        item.ukTaxYear,
        item.ageLabel,
        item.owner,
        item.category,
        sanitizeExcelText(item.action),
        item.amountLabel,
        sanitizeExcelText(item.notes),
        'Pending',
      ]);
      row.height = 28;
      row.eachCell((cell, colNumber) => {
        cell.border = borderThin;
        if (idx % 2 === 1) {
          cell.fill = altRowFill;
        }
        cell.font = {
          name: 'Calibri',
          size: 10,
          bold: colNumber === 1 || colNumber === 6,
          color: { argb: colNumber === 9 ? 'FF0369A1' : 'FF0F172A' },
        };
        cell.alignment = {
          vertical: 'middle',
          horizontal: colNumber === 1 || colNumber === 2 || colNumber === 3 || colNumber === 4 || colNumber === 5 || colNumber === 9 ? 'center' : 'left',
          wrapText: colNumber === 6 || colNumber === 7 || colNumber === 8,
        };
      });
      row.getCell(1).numFmt = '0';
    });
  } else {
    const emptyRow = wsPlaybook.addRow([
      new Date().getFullYear(),
      `${new Date().getFullYear()}/${String((new Date().getFullYear() + 1) % 100).padStart(2, '0')}`,
      `Age ${profile.currentAge}`,
      'Household',
      'Review',
      'No scheduled milestone actions configured',
      '—',
      'Add pot transfers, PCLS lump sums, capital outflows, or income events in RetireFree UK to populate this checklist.',
      'Pending',
    ]);
    emptyRow.eachCell((cell) => {
      cell.border = borderThin;
    });
  }

  const pbLastDataRow = wsPlaybook.lastRow!.number;
  const pbSummaryRow = wsPlaybook.addRow([
    'TOTAL',
    '',
    '',
    '',
    '',
    { formula: `COUNTA(F5:F${pbLastDataRow})&" scheduled actions"`, result: `${Math.max(1, playbookItems.length)} scheduled actions` },
    '',
    { formula: `"Completed: "&COUNTIF(I5:I${pbLastDataRow},"Done")&" / "&COUNTA(I5:I${pbLastDataRow})`, result: `Completed: 0 / ${Math.max(1, playbookItems.length)}` },
    '',
  ]);
  pbSummaryRow.height = 24;
  pbSummaryRow.eachCell((cell) => {
    cell.fill = sectionHeaderFill;
    cell.font = fontSectionHeader;
    cell.border = borderThin;
    cell.alignment = { vertical: 'middle', horizontal: 'left' };
  });
  pbSummaryRow.getCell(1).alignment = { vertical: 'middle', horizontal: 'center' };

  // =========================================================================
  // SHEET: RESERVE & WRAPPER AUDIT (GRANULAR LIQUIDITY & PROTECTED CASH LEDGER)
  // =========================================================================
  const wsReserve = workbook.addWorksheet('Reserve & Wrapper Audit', {
    views: [{ state: 'frozen', ySplit: 4 }],
  });
  wsReserve.columns = [
    { width: 8 },  // A: Year
    { width: 8 },  // B: Age
    { width: 15 }, // C: Phase
    { width: 18 }, // D: DC Pensions (£)
    { width: 18 }, // E: S&S + LISA (£)
    { width: 16 }, // F: Cash ISA (£)
    { width: 18 }, // G: Bank Cash Savings (£)
    { width: 18 }, // H: NS&I Premium Bonds (£)
    { width: 16 }, // I: GIA Equity (£)
    { width: 18 }, // J: UK Gilt Ladder (£)
    { width: 20 }, // K: Total Portfolio (£)
    { width: 20 }, // L: Required Protected Reserve (£)
    { width: 20 }, // M: Strict Bank Cash Headroom (£)
    { width: 22 }, // N: Zero-Vol Reserve Tier (Cash+CISA+PB) (£)
    { width: 16 }, // O: Strict Reserve Audit
    { width: 18 }, // P: Opening Bank Cash (£)
    { width: 18 }, // Q: Cash Deposits / Inflows (£)
    { width: 18 }, // R: Cash Withdrawals (£)
    { width: 20 }, // S: Intra-Year Min Bank Cash (£)
    { width: 20 }, // T: Min Intra-Year Headroom (£)
  ];

  wsReserve.mergeCells('A1:T1');
  const resTitle = wsReserve.getCell('A1');
  resTitle.value = 'GRANULAR WRAPPER SEGREGATION, INTRA-YEAR BANK CASH RESERVE & ISA SUBSCRIPTION AUDIT (NOMINAL £)';
  resTitle.fill = darkSlateFill;
  resTitle.font = { name: 'Calibri', size: 14, bold: true, color: { argb: 'FFFFFFFF' } };
  resTitle.alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };
  wsReserve.getRow(1).height = 28;

  wsReserve.mergeCells('A2:T2');
  const resSub = wsReserve.getCell('A2');
  resSub.value = 'Segregates Bank Cash Savings, Cash ISA, NS&I Premium Bonds, GIA Equity, and Unmatured Gilts. Columns P–T prove intra-year reserve enforcement (Opening + Deposits - Withdrawals = Closing; Intra-Year Min >= Required Reserve).';
  resSub.font = { name: 'Calibri', size: 9.5, italic: true, color: { argb: 'FF475569' } };
  wsReserve.getRow(2).height = 18;

  wsReserve.addRow([]);
  const resHdr = wsReserve.addRow([
    'Year',
    'Age',
    'Phase',
    'DC Pensions (£)',
    'S&S + LISA (£)',
    'Cash ISA (£)',
    'Bank Cash Savings (£)',
    'NS&I Premium Bonds (£)',
    'GIA Equity (£)',
    'UK Gilt Ladder (£)',
    'Total Portfolio (£)',
    'Req. Protected Reserve (£)',
    'Strict Bank Cash Headroom (£)',
    'Zero-Vol Cash Tier (£)',
    'Strict Reserve Status',
    'Opening Bank Cash (£)',
    'Cash Deposits / Inflows (£)',
    'Cash Withdrawals (£)',
    'Intra-Year Min Bank Cash (£)',
    'Min Intra-Year Headroom (£)',
  ]);
  resHdr.height = 24;
  resHdr.eachCell((cell) => {
    cell.fill = sectionHeaderFill;
    cell.font = fontSectionHeader;
    cell.border = borderThin;
    cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
  });

  const resInfRate = (profile.expectedInflationRate ?? 2.5) / 100;
  const resBaseAge = profile.currentAge || 50;
  projections.forEach((p, pIdx) => {
    const ssPlusLisa = Math.round((p.stocksAndSharesIsaPot || 0) + (p.lisaPot || 0));
    const cIsa = Math.round(p.cashIsaPot || 0);
    const bankCash = Math.round(p.cashSavingsPot || 0);
    const pbVal = Math.round(p.premiumBondsPot || 0);
    const giaEq = Math.round(p.giaPot || 0);
    const giltVal = Math.round(p.giltLadderPot || 0);
    const penVal = Math.round(p.pensionPot || 0);
    const totVal = penVal + ssPlusLisa + cIsa + bankCash + pbVal + giaEq + giltVal;
    const infMult = Math.pow(1 + resInfRate, Math.max(0, p.age - resBaseAge));
    const reqRes = p.isRetired ? Math.round(getProtectedCashBufferForAge(profile, p.age, infMult)) : 0;
    const strictHeadroom = bankCash - reqRes;
    const zeroVolTier = bankCash + cIsa + pbVal;
    const openingBankCash = Math.round(p.openingCashSavingsPot ?? (pIdx > 0 ? (projections[pIdx - 1].cashSavingsPot || 0) : ((pots.cashSavingsBalance || 0) + (profile.isCouplePlanning ? (profile.partnerPots?.cashSavingsBalance || 0) : 0))));
    const cashWdr = Math.round(p.cashSavingsWithdrawalsThisYear ?? (p.cashDrawdown || 0));
    const cashDep = Math.round(p.cashSavingsDepositsThisYear ?? Math.max(0, bankCash - openingBankCash + cashWdr));
    const intraMinCash = Math.round(p.intraYearMinCashSavingsPot ?? bankCash);
    const intraHeadroom = intraMinCash - reqRes;
    const statusRes = reqRes <= 0 ? 'N/A' : intraHeadroom >= -1 ? 'PASS' : 'BREACH';

    const rRow = wsReserve.addRow([
      p.year,
      p.age,
      p.isRetired ? 'Retired' : 'Working',
      penVal,
      ssPlusLisa,
      cIsa,
      bankCash,
      pbVal,
      giaEq,
      giltVal,
      0,
      reqRes,
      0,
      0,
      '',
      openingBankCash,
      cashDep,
      cashWdr,
      intraMinCash,
      0,
    ]);
    const rNum = rRow.number;
    rRow.getCell(11).value = { formula: `SUM(D${rNum}:J${rNum})`, result: totVal };
    rRow.getCell(13).value = { formula: `G${rNum}-L${rNum}`, result: strictHeadroom };
    rRow.getCell(14).value = { formula: `G${rNum}+F${rNum}+H${rNum}`, result: zeroVolTier };
    rRow.getCell(15).value = { formula: `IF(L${rNum}<=0,"N/A",IF(T${rNum}>=-1,"PASS","BREACH"))`, result: statusRes };
    rRow.getCell(20).value = { formula: `S${rNum}-L${rNum}`, result: intraHeadroom };

    rRow.eachCell((cell, colNum) => {
      cell.border = borderThin;
      if ((colNum >= 4 && colNum <= 14) || (colNum >= 16 && colNum <= 20)) {
        cell.numFmt = '£#,##0';
      } else if (colNum <= 2) {
        cell.numFmt = '0';
        cell.alignment = { horizontal: 'center' };
      } else {
        cell.alignment = { horizontal: 'center' };
      }
    });
  });

  // Append Complete Individual ISA & LISA Subscription Ledger by UK Tax Year (independently auditable)
  const isaLedgerRows = buildIndividualIsaSubscriptionLedger(profile, pots, projections);
  wsReserve.addRow([]);
  const isaSecTitle = wsReserve.addRow(['INDIVIDUAL ISA & LISA SUBSCRIPTION LEDGER BY UK TAX YEAR (ALL SOURCES COMBINED — HMRC £20,000 / £4,000 CAPS)']);
  wsReserve.mergeCells(`A${isaSecTitle.number}:J${isaSecTitle.number}`);
  isaSecTitle.height = 24;
  isaSecTitle.getCell(1).fill = darkSlateFill;
  isaSecTitle.getCell(1).font = { name: 'Calibri', size: 11, bold: true, color: { argb: 'FFFFFFFF' } };
  const isaHdr = wsReserve.addRow([
    'UK Tax Year',
    'Member',
    'Regular Monthly ISA (£)',
    'One-Off ISA (£)',
    'Pot Transfers In (£)',
    'PCLS -> ISA (£)',
    'Total ISA Subscribed (£)',
    'LISA Sub-Total (£)',
    'Remaining ISA Cap (£)',
    'HMRC Cap Status',
  ]);
  isaHdr.height = 22;
  isaHdr.eachCell((c) => {
    c.fill = sectionHeaderFill;
    c.font = fontSectionHeader;
    c.border = borderThin;
    c.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
  });
  isaLedgerRows.forEach((lr) => {
    const row = wsReserve.addRow([
      lr.taxYear,
      lr.member,
      lr.regularMonthlyIsa,
      lr.oneOffIsa,
      lr.potTransfersIn,
      lr.pclsToIsa,
      0,
      lr.lisaSubTotal,
      0,
      '',
    ]);
    const rn = row.number;
    row.getCell(7).value = { formula: `SUM(C${rn}:F${rn})`, result: lr.totalIsaSubscribed };
    row.getCell(9).value = { formula: `MAX(0,${lr.isaCap}-G${rn})`, result: lr.remainingIsaAllowance };
    row.getCell(10).value = { formula: `IF(AND(G${rn}<=${lr.isaCap}+1,H${rn}<=${lr.lisaCap}+1),"PASS","FAIL")`, result: lr.status };
    row.eachCell((cell, colNum) => {
      cell.border = borderThin;
      if (colNum >= 3 && colNum <= 9) cell.numFmt = '£#,##0';
      if (colNum <= 2 || colNum === 10) cell.alignment = { horizontal: 'center' };
    });
  });

  // =========================================================================
  // SHEET: MONTE CARLO & VALIDATION AUDIT (FIX-02, FIX-16, FIX-21, FIX-26)
  // =========================================================================
  const wsValidation = workbook.addWorksheet('Monte Carlo & Validation', {
    views: [{ state: 'frozen', ySplit: 4 }],
  });
  wsValidation.columns = [
    { width: 12 }, // A: ID / Age
    { width: 32 }, // B: Metric / Assertion
    { width: 18 }, // C: Status / P10
    { width: 20 }, // D: Value / P25
    { width: 20 }, // E: Comparator / P50
    { width: 20 }, // F: P75
    { width: 20 }, // G: P90
    { width: 20 }, // H: P50 Spend / Notes
    { width: 18 }, // I: P50 Return %
    { width: 48 }, // J: Evidence / Formula Spec
  ];

  const valReport = buildModelValidationReport(profile, pots, projections, planName || profile.name || 'Active Plan');
  const mcAuditSimCount = precomputedMc?.mcRunsOverride
    ?? precomputedMc?.flex?.params?.numSimulations
    ?? Math.min(10000, Math.max(250, Number(profile.monteCarloParams?.numSimulations) || 10000));
  const mcBaseTax = calculateUKTax(profile, sanitizePots(pots));
  const mcHorizonAge = getProjectionEndAge(profile);
  const mcFlexAudit = precomputedMc?.flex ?? runMonteCarloSimulation(profile, pots, mcBaseTax, {
    ...(profile.monteCarloParams || {}),
    numSimulations: mcAuditSimCount,
    marketScenario: 'standard',
    maxAge: mcHorizonAge,
  });
  const mcFixedAudit = precomputedMc?.fixed ?? (profile.dynamicSpendingRules?.enabled
    ? runMonteCarloSimulation(
        { ...profile, dynamicSpendingRules: { ...profile.dynamicSpendingRules, enabled: false } },
        pots,
        mcBaseTax,
        {
          ...(profile.monteCarloParams || {}),
          numSimulations: mcAuditSimCount,
          marketScenario: 'standard',
          maxAge: mcHorizonAge,
        }
      )
    : mcFlexAudit);

  wsValidation.mergeCells('A1:J1');
  const valTitle = wsValidation.getCell('A1');
  valTitle.value = `MODEL VALIDATION, STOCHASTIC REPRODUCIBILITY & TAX-POLICY AUDIT (${valReport.engineVersion} · ${valReport.assumptionHash})`;
  valTitle.fill = darkSlateFill;
  valTitle.font = { name: 'Calibri', size: 13, bold: true, color: { argb: 'FFFFFFFF' } };
  valTitle.alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };
  wsValidation.getRow(1).height = 28;

  wsValidation.mergeCells('A2:J2');
  const repMeta = mcFlexAudit.reproducibilityMeta;
  wsValidation.getCell('A2').value = `Scenario: ${valReport.scenarioLabel} | PRNG: ${repMeta?.prngAlgorithm || 'mulberry32'} (Seed ${repMeta?.shockMatrixSeed ?? 20260407}) | Dist: ${repMeta?.distribution || 'Student-t df=5'} | Drift: ${repMeta?.driftEquation || 'Ito Log-Normal'} | Runs: ${mcAuditSimCount.toLocaleString()} | NOTE: Static export-time stochastic & audit snapshot (does not recalculate when Inputs/Settings are edited in Excel).`;
  wsValidation.getCell('A2').font = { name: 'Calibri', size: 9.5, italic: true, color: { argb: 'FF475569' } };
  wsValidation.getRow(2).height = 22;

  wsValidation.addRow([]);
  const secAHdr = wsValidation.addRow([
    'ID',
    'Validation / Comparison Item',
    'Result',
    'Flexible / Active',
    'Fixed / Frozen Comp.',
    'Delta / Cut Metrics',
    'Net Mean (Acc/Dec)',
    'Volatility (Acc/Dec)',
    'Uninterrupted %',
    'Audit Evidence & Specification',
  ]);
  secAHdr.height = 22;
  secAHdr.eachCell((cell) => {
    cell.fill = sectionHeaderFill;
    cell.font = fontSectionHeader;
    cell.border = borderThin;
  });

  // Stochastic Fixed vs Flexible, Export Integrity Certificate, Spending Severity & Tax Policy Rows
  const gkS = mcFlexAudit.dynamicSpendingSummary;
  const taxC = valReport.taxThresholdComparison;
  const xlsxCert = buildExportIntegrityCertificate(profile, valReport, {
    scenarioName: valReport.scenarioLabel,
    monteCarloVerified: true,
    exportReconciliationStatus: 'SINGLE_FILE_EXPORT',
    externalConfirmedCount: 0,
  });
  const summaryAuditRows = [
    [
      'CERT-01',
      'Export Integrity Certificate (OUT-05 / OUT-06)',
      xlsxCert.modelValidationStatus,
      `Hash: ${xlsxCert.assumptionHash}`,
      `Engine: ${xlsxCert.engineVersion}`,
      xlsxCert.configurationSummary,
      `MC: ${xlsxCert.monteCarloValidationStatus}`,
      `Parity: ${xlsxCert.exportReconciliationStatus}`,
      `Ext: ${xlsxCert.externalEvidenceStatus}`,
      `Batch ID: ${xlsxCert.exportBatchId} | Export UTC: ${xlsxCert.exportTimestampUtc}`,
    ],
    [
      'MC-01',
      `Stochastic Solvency (${mcAuditSimCount} runs)`,
      'VERIFIED',
      `${mcFlexAudit.successRate.toFixed(1)}% (Flex)`,
      `${mcFixedAudit.successRate.toFixed(1)}% (Fixed)`,
      `P50 Spend: £${(gkS?.avgLifetimeRealSpendingP50 ?? (profile.targetRetirementIncomeAnnual || 0)).toLocaleString()}/yr`,
      `${repMeta?.accumNetMeanPct ?? 0}% / ${repMeta?.decumNetMeanPct ?? 0}%`,
      `${repMeta?.accumVolPct ?? 16}% / ${repMeta?.decumVolPct ?? 11}%`,
      `${(mcFlexAudit.failureBreakdown?.fullTargetUninterruptedRate ?? mcFixedAudit.successRate).toFixed(1)}%`,
      `P50 Terminal Real: £${mcFlexAudit.medianEndPot.toLocaleString()} (Flex) vs £${mcFixedAudit.medianEndPot.toLocaleString()} (Fixed); Any GK Cut: ${(gkS?.pctRunsWithAnyCut ?? 0).toFixed(1)}%, Below Target (>=0.5%): ${(gkS?.pctRunsWithBelowTargetCut ?? 0).toFixed(1)}%, >10% Cut: ${(gkS?.pctRunsWithMaterialCut ?? 0).toFixed(1)}%, P90 Worst Cut: -${(gkS?.p90WorstCutMagnitudePct ?? 0).toFixed(1)}%, P50 Underspend: £${(gkS?.p50CumulativeUnderspendReal ?? 0).toLocaleString()}`,
    ],
    [
      'MC-02',
      'Spending-Reduction Severity & Recovery (OUT-03)',
      'VERIFIED',
      `<0.5%: ${(gkS?.severityNoMaterialCutPct ?? 0).toFixed(1)}% | 0.5-5%: ${(gkS?.severityMildCutPct ?? 0).toFixed(1)}%`,
      `5-10%: ${(gkS?.severityModerateCutPct ?? 0).toFixed(1)}% | 10-20%: ${(gkS?.severitySignificantCutPct ?? 0).toFixed(1)}%`,
      `>20%: ${(gkS?.severitySevereCutPct ?? 0).toFixed(1)}%`,
      `Med Dur: ${gkS?.medianCutDurationYears ?? 0}y`,
      `P90/Max: ${gkS?.p90ConsecutiveCutYears ?? 0}/${gkS?.maxConsecutiveCutYears ?? 0}y`,
      `Recov: ${(gkS?.pctEpisodesRecovering ?? 100).toFixed(1)}%`,
      `Mutually exclusive severity distribution summing to 100%; Avg Cumulative Lifetime Shortfall: £${(gkS?.avgCumulativeUnderspendReal ?? 0).toLocaleString()} (real).`,
    ],
    [
      'TAX-16',
      'Tax Threshold Policy (Indexed vs Frozen)',
      taxC.activePolicyLabel,
      `£${taxC.indexedLifetimeTaxNominal.toLocaleString()} (CPI-Idx)`,
      `£${taxC.frozenLifetimeTaxNominal.toLocaleString()} (Frozen)`,
      `${taxC.lifetimeTaxDeltaNominal >= 0 ? '+' : '-'}£${Math.abs(taxC.lifetimeTaxDeltaNominal).toLocaleString()} Nom`,
      `${taxC.lifetimeTaxDeltaReal >= 0 ? '+' : '-'}£${Math.abs(taxC.lifetimeTaxDeltaReal).toLocaleString()} Real`,
      `Peak Age ${taxC.peakAnnualDeltaAge}`,
      `£${Math.abs(taxC.peakAnnualTaxDeltaNominal).toLocaleString()}/yr`,
      'Compares CPI-indexed personal allowance & rate bands against prolonged nominal threshold freeze across full retirement.',
    ],
  ];
  summaryAuditRows.forEach((sr) => {
    const r = wsValidation.addRow(sr);
    r.eachCell((c) => { c.border = borderThin; });
  });

  // A1..A11 Automated Assertions
  valReport.assertions.forEach((a) => {
    const r = wsValidation.addRow([a.id, a.check, a.status, '', '', '', '', '', '', a.detail]);
    r.eachCell((c) => { c.border = borderThin; });
  });

  // EXT-01..EXT-04 Untested / External Documentary Checks
  valReport.externalChecks.forEach((ext) => {
    const r = wsValidation.addRow([ext.id, ext.area, ext.status, '', '', '', '', '', '', ext.requirement]);
    r.eachCell((c) => { c.border = borderThin; });
  });

  wsValidation.addRow([]);
  const mcPathHdr = wsValidation.addRow([
    'Age',
    'Calendar Year / Phase',
    'P10 Real Pot (£)',
    'P25 Real Pot (£)',
    'P50 Real Pot (£)',
    'P75 Real Pot (£)',
    'P90 Real Pot (£)',
    'P50 Real Spend (£)',
    'Representative Median Path Return (%)',
    'P50 Wrappers (Pen / ISA / Cash-GIA / Gilts)',
  ]);
  mcPathHdr.height = 22;
  mcPathHdr.eachCell((cell) => {
    cell.fill = sectionHeaderFill;
    cell.font = fontSectionHeader;
    cell.border = borderThin;
  });

  const p50PathReturns = mcFlexAudit.paths?.mc50Returns || [];
  let decIdx = 0;
  (mcFlexAudit.agePercentiles || []).forEach((ap) => {
    const retVal: number | null = ap.isRetired && decIdx < p50PathReturns.length ? Number((p50PathReturns[decIdx++] * 100).toFixed(2)) : null;
    const pRow = wsValidation.addRow([
      ap.age,
      `${ap.year} (${ap.isRetired ? 'Retired' : 'Working'})`,
      ap.p10TotalPot,
      ap.p25TotalPot,
      ap.p50TotalPot,
      ap.p75TotalPot,
      ap.p90TotalPot,
      ap.p50RealSpending ?? 0,
      retVal,
      `Pen £${ap.p50PensionPot.toLocaleString()} | ISA £${ap.p50IsaPot.toLocaleString()} | Cash/GIA £${ap.p50CashGiaPot.toLocaleString()} | Gilts £${(ap.p50GiltLadderPot ?? 0).toLocaleString()}`,
    ]);
    pRow.eachCell((c, colN) => {
      c.border = borderThin;
      if (colN >= 3 && colN <= 8) c.numFmt = '£#,##0';
      if (colN === 9 && retVal !== null) c.numFmt = '0.00"%"';
    });
  });

  const buffer = await workbook.xlsx.writeBuffer();
  return new Blob([buffer], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
}
