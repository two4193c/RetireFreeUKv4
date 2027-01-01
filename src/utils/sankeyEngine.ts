import { UserProfile, InvestmentPots, YearProjection, UKTaxResult } from '../types';
import { calculateUKTax, calculatePartnerUKTax, getPensionAccessAge, getPartnerPensionAccessAge } from './ukTaxEngine';
import { getTargetIncomeForAge, getEssentialFloorForAge, isEssentialFloorInflationLinked } from './projectionEngine';
import { getEffectiveRetirementAge } from './dateAgeUtils';
import { DEFAULT_POTS, DEFAULT_PARTNER_POTS } from './defaultData';

export type CashFlowViewMode = 'combined' | 'split' | 'primary' | 'partner';

export interface FlowNode {
  id: string;
  label: string;
  sublabel?: string;
  amount: number;
  color: string;
  category: 'source' | 'hub' | 'deduction' | 'allocation';
  column: number; // 0: Gross Inflows, 1: Hubs, 2: Net Cash/Deductions, 3: Final Allocations
}

export interface FlowLink {
  sourceId: string;
  targetId: string;
  amount: number;
  color: string;
  label?: string;
}

export interface CashFlowSankeyData {
  age: number;
  year: number;
  isRetired: boolean;
  viewMode: CashFlowViewMode;
  totalGross: number;
  totalTaxes: number;
  totalNetIncome: number;
  totalAllocated: number;
  nodes: FlowNode[];
  links: FlowLink[];
  metrics: {
    taxRateEffective: number;
    savingsRate?: number;
    guaranteedFloor?: number;
    portfolioDrawdown?: number;
    netIncome: number;
    essentialSpend: number;
    discretionarySpend: number;
    reinvestedExcess?: number;
    mortgageSpend: number;
    shortfall?: number;
  };
}

export interface SvgLayoutData {
  width: number;
  height: number;
  nodePositions: { x: number; y: number; width: number; height: number; node: FlowNode }[];
  linkPaths: {
    id: string;
    sourceId: string;
    targetId: string;
    amount: number;
    color: string;
    path: string;
    sourceName: string;
    targetName: string;
    coords?: {
      x0: number;
      y0: number;
      x1: number;
      y3: number;
      y2: number;
      y1: number;
      dx: number;
    };
  }[];
}

// Calculate annual mortgage payment at a given age
export function calculateMortgagePaymentForAge(profile: UserProfile, age: number): number {
  const mortgage = profile.mortgage;
  if (!mortgage || mortgage.enabled === false) return 0;

  const startAge = profile.currentAge;
  const termYears = mortgage.remainingTermYears + (mortgage.remainingTermMonths || 0) / 12;
  const endAge = startAge + termYears;

  if (mortgage.payoffAtRetirement && age >= getEffectiveRetirementAge(profile, false)) {
    return 0; // Cleared at retirement
  }

  if (age >= startAge && age < endAge) {
    if (mortgage.customMonthlyPayment) {
      return (mortgage.customMonthlyPayment + (mortgage.regularMonthlyOverpayment || 0)) * 12;
    }
    const P = mortgage.currentBalance;
    const r = (mortgage.interestRatePercent / 100) / 12;
    const n = Math.max(1, mortgage.remainingTermYears * 12 + (mortgage.remainingTermMonths || 0));
    let pmt = 0;
    if (mortgage.repaymentType === 'interest_only') {
      pmt = P * r;
    } else if (r === 0) {
      pmt = P / n;
    } else {
      pmt = (P * r * Math.pow(1 + r, n)) / (Math.pow(1 + r, n) - 1);
    }
    return (pmt + (mortgage.regularMonthlyOverpayment || 0)) * 12;
  }
  return 0;
}

// Core Sankey Flow computation function
export function computeCashFlowSankeyData(
  profile: UserProfile,
  pots: InvestmentPots | undefined,
  projections: YearProjection[],
  age: number,
  viewMode: CashFlowViewMode = 'split',
  customEssentialFloor?: number
): CashFlowSankeyData | null {
  const selectedProjection = projections.find((p) => p.age === age) || projections[0];
  if (!selectedProjection) return null;

  const p = selectedProjection;
  const isCouple = Boolean(profile.isCouplePlanning);
  const activeViewMode: CashFlowViewMode = isCouple ? viewMode : 'combined';
  const primaryName = profile.name || 'Primary';
  const partnerName = profile.partnerName || 'Partner';

  const defaultCombinedEssentialFloor = getEssentialFloorForAge(profile, p.age);
  const combinedEssentialFloor = customEssentialFloor ?? defaultCombinedEssentialFloor;

  const inflationFactor = Math.pow(1 + (profile.expectedInflationRate ?? 2.5) / 100, p.age - profile.currentAge);
  const partnerAgeDiff = (profile.partnerCurrentAge ?? profile.currentAge) - profile.currentAge;
  const partnerAge = p.age + partnerAgeDiff;

  const adjustInflation = profile.adjustForInflation !== false;
  const formatGBP = (val: number) => `£${Math.round(val).toLocaleString()}`;
  const scale = adjustInflation ? 1 / inflationFactor : 1;
  const effectiveMortgageAnnual = p.mortgagePaymentThisYear !== undefined
    ? p.mortgagePaymentThisYear
    : calculateMortgagePaymentForAge(profile, p.age);
  const mortgagePaymentAnnual = effectiveMortgageAnnual * scale;

  if (!p.isRetired) {
    // ==========================================
    // ACCUMULATION PHASE CASH FLOW
    // ==========================================
    const accumScale = adjustInflation ? 1 : inflationFactor;
    const priSalary = (profile.grossAnnualSalary || 0) * accumScale;
    const partSalary = isCouple ? (profile.partnerGrossAnnualSalary || 0) * accumScale : 0;
    const totalSalary = priSalary + partSalary;

    const priTax = calculateUKTax(profile, pots || DEFAULT_POTS, false, p.age);
    const partTax = isCouple ? calculatePartnerUKTax(profile, profile.partnerPots || DEFAULT_PARTNER_POTS, partnerAge) : null;

    const priEmpPension = (priTax.employeePensionContributionsAnnual || 0) * accumScale;
    const priEmprPension = (priTax.employerPensionContributionsAnnual || 0) * accumScale;
    const priHmrcRelief = (priTax.pensionBasicRateTaxRelief || 0) * accumScale;
    const priSippTopUp = Math.min(
      Math.max(0, (priTax.totalPensionContributionsAnnual || 0) * accumScale - (priEmpPension + priEmprPension)),
      priHmrcRelief
    );
    const priPensionTotal = priEmpPension + priEmprPension + priSippTopUp;
    const priIsaContribs = (priTax.totalIsaContributionsAnnual || 0) * accumScale;
    const priCashGiaContribs = (priTax.totalCashGiaContributionsAnnual || 0) * accumScale;
    const priIncomeTax = (priTax.totalIncomeTax || 0) * accumScale;
    const priNI = (priTax.totalNationalInsurance || 0) * accumScale;
    // Note: ukTaxEngine.netTakeHomePay already deducts SIPP, ISA, GIA & Cash Savings contributions
    const priNetTakeHome = Math.max(0, priTax.netTakeHomePay || 0) * accumScale;

    const partEmpPension = (partTax?.employeePensionContributionsAnnual || 0) * accumScale;
    const partEmprPension = (partTax?.employerPensionContributionsAnnual || 0) * accumScale;
    const partHmrcRelief = (partTax?.pensionBasicRateTaxRelief || 0) * accumScale;
    const partSippTopUp = Math.min(
      Math.max(0, (partTax?.totalPensionContributionsAnnual || 0) * accumScale - (partEmpPension + partEmprPension)),
      partHmrcRelief
    );
    const partPensionTotal = partEmpPension + partEmprPension + partSippTopUp;
    const partIsaContribs = (partTax?.totalIsaContributionsAnnual || 0) * accumScale;
    const partCashGiaContribs = (partTax?.totalCashGiaContributionsAnnual || 0) * accumScale;
    const partIncomeTax = (partTax ? partTax.totalIncomeTax : 0) * accumScale;
    const partNI = (partTax ? partTax.totalNationalInsurance : 0) * accumScale;
    const partNetTakeHome = Math.max(0, partTax?.netTakeHomePay || 0) * accumScale;

    const isIndividualShare = isCouple && (activeViewMode === 'primary' || activeViewMode === 'partner');
    const effectiveEssentialFloor = isIndividualShare ? combinedEssentialFloor / 2 : combinedEssentialFloor;
    const essentialLinked = isEssentialFloorInflationLinked(profile);
    const inflatedEssentialTarget = essentialLinked
      ? (adjustInflation ? effectiveEssentialFloor : (effectiveEssentialFloor * inflationFactor))
      : (adjustInflation ? (effectiveEssentialFloor / Math.max(0.01, inflationFactor)) : effectiveEssentialFloor);

    const nodes: FlowNode[] = [];
    const links: FlowLink[] = [];

    if (activeViewMode === 'split' && isCouple) {
      // SPLIT VIEW MODE: COMBINED HOUSEHOLD DATA SPLIT BY PERSON
      const priNetSpendableHubAmount = priNetTakeHome + priIsaContribs + priCashGiaContribs;
      const partNetSpendableHubAmount = partNetTakeHome + partIsaContribs + partCashGiaContribs;
      const priOutflows = priIncomeTax + priNI + priPensionTotal + priNetSpendableHubAmount;
      const partOutflows = partIncomeTax + partNI + partPensionTotal + partNetSpendableHubAmount;
      const priHmrcTopUp = Math.min(
        Math.max(0, priOutflows - (priSalary + priEmprPension)),
        (priTax.pensionBasicRateTaxRelief || 0) * accumScale || Math.max(0, priOutflows - (priSalary + priEmprPension))
      );
      const priSpousalContrib = Math.max(0, priOutflows - (priSalary + priEmprPension + priHmrcTopUp));
      const partActualHmrc = (partTax?.pensionBasicRateTaxRelief || 0) * accumScale;
      const partRawGap = Math.max(0, partOutflows - (partSalary + partEmprPension));
      const partHmrcTopUp = partActualHmrc > 0 ? Math.min(partRawGap, partActualHmrc) : (partSalary > 0 ? partRawGap : 0);
      const partSpousalContrib = Math.max(0, partRawGap - partHmrcTopUp);
      const priOtherDed = Math.max(0, (priSalary + priEmprPension) - priOutflows);
      const partOtherDed = Math.max(0, (partSalary + partEmprPension) - partOutflows);
      const priGross = priSalary + priEmprPension + priHmrcTopUp + priSpousalContrib;
      const partGross = partSalary + partEmprPension + partHmrcTopUp + partSpousalContrib;
      const totalGrossIncome = priGross + partGross;
      const totalTaxAndNI = priIncomeTax + priNI + partIncomeTax + partNI;
      const totalSavingsInvested = priPensionTotal + partPensionTotal + priIsaContribs + partIsaContribs + priCashGiaContribs + partCashGiaContribs;

      const priMortgageShare = totalSalary > 0 ? (priSalary / totalSalary) * mortgagePaymentAnnual : mortgagePaymentAnnual * 0.5;
      const partMortgageShare = totalSalary > 0 ? (partSalary / totalSalary) * mortgagePaymentAnnual : mortgagePaymentAnnual * 0.5;
      const priMortgageAlloc = Math.min(priNetTakeHome, priMortgageShare);
      const partMortgageAlloc = Math.min(partNetTakeHome, partMortgageShare);
      const totalMortgageAlloc = priMortgageAlloc + partMortgageAlloc;

      const priRemaining = Math.max(0, priNetTakeHome - priMortgageAlloc);
      const partRemaining = Math.max(0, partNetTakeHome - partMortgageAlloc);
      const totalRemaining = priRemaining + partRemaining;

      const essentialLiving = Math.min(totalRemaining, inflatedEssentialTarget);
      const priEssential = totalRemaining > 0 ? (priRemaining / totalRemaining) * essentialLiving : 0;
      const partEssential = totalRemaining > 0 ? (partRemaining / totalRemaining) * essentialLiving : 0;

      const discretionaryLiving = Math.max(0, totalRemaining - essentialLiving);
      const priDiscretionary = totalRemaining > 0 ? (priRemaining / totalRemaining) * discretionaryLiving : 0;
      const partDiscretionary = totalRemaining > 0 ? (partRemaining / totalRemaining) * discretionaryLiving : 0;

      // Column 0: Sources
      if (priSalary > 0) {
        nodes.push({
          id: 'pri_salary',
          label: `${primaryName} Gross Salary`,
          sublabel: `PAYE (Age ${p.age})`,
          amount: priSalary,
          color: '#0284c7',
          category: 'source',
          column: 0,
        });
      }
      if (priEmprPension > 0) {
        nodes.push({
          id: 'pri_empr_pension',
          label: `${primaryName} Employer Match`,
          sublabel: 'Workplace Pension Top-up',
          amount: priEmprPension,
          color: '#10b981',
          category: 'source',
          column: 0,
        });
      }
      if (partSalary > 0) {
        nodes.push({
          id: 'part_salary',
          label: `${partnerName} Gross Salary`,
          sublabel: `PAYE (Age ${partnerAge})`,
          amount: partSalary,
          color: '#38bdf8',
          category: 'source',
          column: 0,
        });
      }
      if (partEmprPension > 0) {
        nodes.push({
          id: 'part_empr_pension',
          label: `${partnerName} Employer Match`,
          sublabel: 'Workplace Pension Top-up',
          amount: partEmprPension,
          color: '#34d399',
          category: 'source',
          column: 0,
        });
      }

      if (priHmrcTopUp > 0.5) {
        nodes.push({
          id: 'pri_hmrc_relief',
          label: `${primaryName} HMRC Tax Relief`,
          sublabel: '20% Relief at Source Top-up',
          amount: priHmrcTopUp,
          color: '#14b8a6',
          category: 'source',
          column: 0,
        });
      }
      if (partHmrcTopUp > 0.5) {
        nodes.push({
          id: 'part_hmrc_relief',
          label: `${partnerName} HMRC Tax Relief`,
          sublabel: '20% Relief at Source Top-up',
          amount: partHmrcTopUp,
          color: '#2dd4bf',
          category: 'source',
          column: 0,
        });
      }
      if (partSpousalContrib > 0.5) {
        nodes.push({
          id: 'part_spousal_contrib',
          label: `${partnerName} Spousal Transfer`,
          sublabel: 'Internal Transfer (Not External Income)',
          amount: partSpousalContrib,
          color: '#60a5fa',
          category: 'source',
          column: 0,
        });
      }
      if (priSpousalContrib > 0.5) {
        nodes.push({
          id: 'pri_spousal_contrib',
          label: `${primaryName} Internal Cash Top-Up`,
          sublabel: 'Internal Transfer (Not External Income)',
          amount: priSpousalContrib,
          color: '#60a5fa',
          category: 'source',
          column: 0,
        });
      }

      // Column 1: Gross Inflow Hubs
      nodes.push({
        id: 'pri_gross_hub',
        label: `${primaryName} Gross Inflows`,
        sublabel: 'Salary & Employer Top-up',
        amount: priGross,
        color: '#6366f1',
        category: 'hub',
        column: 1,
      });
      if (priSalary > 0) links.push({ sourceId: 'pri_salary', targetId: 'pri_gross_hub', amount: priSalary, color: '#0284c7' });
      if (priEmprPension > 0) links.push({ sourceId: 'pri_empr_pension', targetId: 'pri_gross_hub', amount: priEmprPension, color: '#10b981' });
      if (priHmrcTopUp > 0.5) links.push({ sourceId: 'pri_hmrc_relief', targetId: 'pri_gross_hub', amount: priHmrcTopUp, color: '#14b8a6' });
      if (priSpousalContrib > 0.5) links.push({ sourceId: 'pri_spousal_contrib', targetId: 'pri_gross_hub', amount: priSpousalContrib, color: '#60a5fa' });

      nodes.push({
        id: 'part_gross_hub',
        label: `${partnerName} Gross Inflows`,
        sublabel: 'Salary & Employer Top-up',
        amount: partGross,
        color: '#8b5cf6',
        category: 'hub',
        column: 1,
      });
      if (partSalary > 0) links.push({ sourceId: 'part_salary', targetId: 'part_gross_hub', amount: partSalary, color: '#38bdf8' });
      if (partEmprPension > 0) links.push({ sourceId: 'part_empr_pension', targetId: 'part_gross_hub', amount: partEmprPension, color: '#34d399' });
      if (partHmrcTopUp > 0.5) links.push({ sourceId: 'part_hmrc_relief', targetId: 'part_gross_hub', amount: partHmrcTopUp, color: '#2dd4bf' });
      if (partSpousalContrib > 0.5) links.push({ sourceId: 'part_spousal_contrib', targetId: 'part_gross_hub', amount: partSpousalContrib, color: '#60a5fa' });

      // Column 2: Tax Deductions & Net Take-Home
      if (priIncomeTax > 0) {
        nodes.push({
          id: 'pri_income_tax',
          label: `${primaryName} Income Tax`,
          sublabel: 'PAYE Income Tax',
          amount: priIncomeTax,
          color: '#ef4444',
          category: 'deduction',
          column: 2,
        });
        links.push({ sourceId: 'pri_gross_hub', targetId: 'pri_income_tax', amount: priIncomeTax, color: '#ef4444' });
      }
      if (priNI > 0) {
        nodes.push({
          id: 'pri_ni_tax',
          label: `${primaryName} National Insurance`,
          sublabel: 'Class 1 Contributions',
          amount: priNI,
          color: '#f97316',
          category: 'deduction',
          column: 2,
        });
        links.push({ sourceId: 'pri_gross_hub', targetId: 'pri_ni_tax', amount: priNI, color: '#f97316' });
      }
      if (priOtherDed > 0.5) {
        nodes.push({
          id: 'pri_other_deductions',
          label: `${primaryName} Other Deductions`,
          sublabel: 'Charges & Adjustments',
          amount: priOtherDed,
          color: '#94a3b8',
          category: 'deduction',
          column: 2,
        });
        links.push({ sourceId: 'pri_gross_hub', targetId: 'pri_other_deductions', amount: priOtherDed, color: '#94a3b8' });
      }
      if (partOtherDed > 0.5) {
        nodes.push({
          id: 'part_other_deductions',
          label: `${partnerName} Other Deductions`,
          sublabel: 'Charges & Adjustments',
          amount: partOtherDed,
          color: '#94a3b8',
          category: 'deduction',
          column: 2,
        });
        links.push({ sourceId: 'part_gross_hub', targetId: 'part_other_deductions', amount: partOtherDed, color: '#94a3b8' });
      }

      nodes.push({
        id: 'pri_net_hub',
        label: `${primaryName} Take-Home Pay`,
        sublabel: 'Net disposable salary',
        amount: priNetSpendableHubAmount,
        color: '#14b8a6',
        category: 'hub',
        column: 2,
      });
      links.push({ sourceId: 'pri_gross_hub', targetId: 'pri_net_hub', amount: priNetSpendableHubAmount, color: '#14b8a6' });

      if (partIncomeTax > 0) {
        nodes.push({
          id: 'part_income_tax',
          label: `${partnerName} Income Tax`,
          sublabel: 'PAYE Income Tax',
          amount: partIncomeTax,
          color: '#f43f5e',
          category: 'deduction',
          column: 2,
        });
        links.push({ sourceId: 'part_gross_hub', targetId: 'part_income_tax', amount: partIncomeTax, color: '#f43f5e' });
      }
      if (partNI > 0) {
        nodes.push({
          id: 'part_ni_tax',
          label: `${partnerName} National Insurance`,
          sublabel: 'Class 1 Contributions',
          amount: partNI,
          color: '#fb923c',
          category: 'deduction',
          column: 2,
        });
        links.push({ sourceId: 'part_gross_hub', targetId: 'part_ni_tax', amount: partNI, color: '#fb923c' });
      }

      nodes.push({
        id: 'part_net_hub',
        label: `${partnerName} Take-Home Pay`,
        sublabel: 'Net disposable salary',
        amount: partNetSpendableHubAmount,
        color: '#06b6d4',
        category: 'hub',
        column: 2,
      });
      links.push({ sourceId: 'part_gross_hub', targetId: 'part_net_hub', amount: partNetSpendableHubAmount, color: '#06b6d4' });

      // Column 3: Allocations
      if (priPensionTotal > 0) {
        nodes.push({
          id: 'pri_pension_savings',
          label: `${primaryName} Pension Savings`,
          sublabel: 'Workplace & SIPP Inflows',
          amount: priPensionTotal,
          color: '#10b981',
          category: 'allocation',
          column: 3,
        });
        links.push({ sourceId: 'pri_gross_hub', targetId: 'pri_pension_savings', amount: priPensionTotal, color: '#10b981' });
      }
      if (partPensionTotal > 0) {
        nodes.push({
          id: 'part_pension_savings',
          label: `${partnerName} Pension Savings`,
          sublabel: 'Workplace & SIPP Inflows',
          amount: partPensionTotal,
          color: '#34d399',
          category: 'allocation',
          column: 3,
        });
        links.push({ sourceId: 'part_gross_hub', targetId: 'part_pension_savings', amount: partPensionTotal, color: '#34d399' });
      }

      if (priIsaContribs > 0) {
        nodes.push({
          id: 'pri_isa_savings',
          label: `${primaryName} ISA / LISA`,
          sublabel: 'Stocks & Shares / Cash ISA',
          amount: priIsaContribs,
          color: '#8b5cf6',
          category: 'allocation',
          column: 3,
        });
        links.push({ sourceId: 'pri_net_hub', targetId: 'pri_isa_savings', amount: priIsaContribs, color: '#8b5cf6' });
      }
      if (priCashGiaContribs > 0) {
        nodes.push({
          id: 'pri_cash_gia_savings',
          label: `${primaryName} Cash / GIA`,
          sublabel: 'General Account & Cash',
          amount: priCashGiaContribs,
          color: '#f59e0b',
          category: 'allocation',
          column: 3,
        });
        links.push({ sourceId: 'pri_net_hub', targetId: 'pri_cash_gia_savings', amount: priCashGiaContribs, color: '#f59e0b' });
      }

      if (partIsaContribs > 0) {
        nodes.push({
          id: 'part_isa_savings',
          label: `${partnerName} ISA / LISA`,
          sublabel: 'Stocks & Shares / Cash ISA',
          amount: partIsaContribs,
          color: '#a855f7',
          category: 'allocation',
          column: 3,
        });
        links.push({ sourceId: 'part_net_hub', targetId: 'part_isa_savings', amount: partIsaContribs, color: '#a855f7' });
      }
      if (partCashGiaContribs > 0) {
        nodes.push({
          id: 'part_cash_gia_savings',
          label: `${partnerName} Cash / GIA`,
          sublabel: 'General Account & Cash',
          amount: partCashGiaContribs,
          color: '#fbbf24',
          category: 'allocation',
          column: 3,
        });
        links.push({ sourceId: 'part_net_hub', targetId: 'part_cash_gia_savings', amount: partCashGiaContribs, color: '#fbbf24' });
      }

      if (totalMortgageAlloc > 0) {
        nodes.push({
          id: 'household_mortgage',
          label: 'Household Mortgage Repayment',
          sublabel: 'Capital & Interest Debt Repayment',
          amount: totalMortgageAlloc,
          color: '#0ea5e9',
          category: 'allocation',
          column: 3,
        });
        if (priMortgageAlloc > 0) links.push({ sourceId: 'pri_net_hub', targetId: 'household_mortgage', amount: priMortgageAlloc, color: '#0ea5e9' });
        if (partMortgageAlloc > 0) links.push({ sourceId: 'part_net_hub', targetId: 'household_mortgage', amount: partMortgageAlloc, color: '#38bdf8' });
      }

      if (essentialLiving > 0) {
        const isFloorMet = totalRemaining >= inflatedEssentialTarget;
        nodes.push({
          id: 'household_essential_living',
          label: 'Household Essential Floor',
          sublabel: `Target: ${formatGBP(inflatedEssentialTarget)} (${isFloorMet ? '100% Met' : `${Math.round((totalRemaining / Math.max(1, inflatedEssentialTarget)) * 100)}% Met`})`,
          amount: essentialLiving,
          color: '#059669',
          category: 'allocation',
          column: 3,
        });
        if (priEssential > 0) links.push({ sourceId: 'pri_net_hub', targetId: 'household_essential_living', amount: priEssential, color: '#059669' });
        if (partEssential > 0) links.push({ sourceId: 'part_net_hub', targetId: 'household_essential_living', amount: partEssential, color: '#10b981' });
      }

      if (discretionaryLiving > 0) {
        nodes.push({
          id: 'household_discretionary_living',
          label: 'Household Discretionary Spend',
          sublabel: 'Surplus lifestyle (leisure, travel, dining)',
          amount: discretionaryLiving,
          color: '#ec4899',
          category: 'allocation',
          column: 3,
        });
        if (priDiscretionary > 0) links.push({ sourceId: 'pri_net_hub', targetId: 'household_discretionary_living', amount: priDiscretionary, color: '#ec4899' });
        if (partDiscretionary > 0) links.push({ sourceId: 'part_net_hub', targetId: 'household_discretionary_living', amount: partDiscretionary, color: '#f472b6' });
      }

      return {
        age: p.age,
        year: p.year,
        isRetired: false,
        viewMode: 'split',
        totalGross: totalGrossIncome,
        totalTaxes: totalTaxAndNI,
        totalNetIncome: priNetSpendableHubAmount + partNetSpendableHubAmount,
        totalAllocated: totalGrossIncome,
        nodes,
        links,
        metrics: {
          taxRateEffective: totalGrossIncome > 0 ? (totalTaxAndNI / totalGrossIncome) * 100 : 0,
          savingsRate: totalGrossIncome > 0 ? (totalSavingsInvested / totalGrossIncome) * 100 : 0,
          netIncome: priNetTakeHome + partNetTakeHome,
          essentialSpend: essentialLiving,
          discretionarySpend: discretionaryLiving,
          mortgageSpend: totalMortgageAlloc,
        },
      };
    }

    // Combined or Single accumulation
    const curSalary = activeViewMode === 'partner' ? partSalary : activeViewMode === 'primary' ? priSalary : totalSalary;
    const curEmprPension = activeViewMode === 'partner' ? partEmprPension : activeViewMode === 'primary' ? priEmprPension : (priEmprPension + partEmprPension);
    const curPensionContribs = activeViewMode === 'partner' ? partPensionTotal : activeViewMode === 'primary' ? priPensionTotal : (priPensionTotal + partPensionTotal);
    const curIsaContribs = activeViewMode === 'partner' ? partIsaContribs : activeViewMode === 'primary' ? priIsaContribs : (priIsaContribs + partIsaContribs);
    const curCashGiaContribs = activeViewMode === 'partner' ? partCashGiaContribs : activeViewMode === 'primary' ? priCashGiaContribs : (priCashGiaContribs + partCashGiaContribs);
    const curIncomeTax = activeViewMode === 'partner' ? partIncomeTax : activeViewMode === 'primary' ? priIncomeTax : (priIncomeTax + partIncomeTax);
    const curNI = activeViewMode === 'partner' ? partNI : activeViewMode === 'primary' ? priNI : (priNI + partNI);
    const curNetTakeHome = activeViewMode === 'partner' ? partNetTakeHome : activeViewMode === 'primary' ? priNetTakeHome : (priNetTakeHome + partNetTakeHome);

    const curNetPayHubAmount = curNetTakeHome + curIsaContribs + curCashGiaContribs;
    const curOutflows = curIncomeTax + curNI + curPensionContribs + curNetPayHubAmount;
    const curHmrcTopUp = Math.max(0, curOutflows - (curSalary + curEmprPension));
    const curOtherDed = Math.max(0, (curSalary + curEmprPension) - curOutflows);
    const totalGrossIncome = curSalary + curEmprPension + curHmrcTopUp;
    const totalTaxAndNI = curIncomeTax + curNI;
    const totalSavingsInvested = curPensionContribs + curIsaContribs + curCashGiaContribs;

    const personMortgageShare = (isCouple && (activeViewMode === 'primary' || activeViewMode === 'partner'))
      ? (totalSalary > 0 ? (curSalary / totalSalary) * mortgagePaymentAnnual : mortgagePaymentAnnual * 0.5)
      : mortgagePaymentAnnual;
    const mortgageAlloc = Math.min(curNetTakeHome, personMortgageShare);
    const remainingLifestyle = Math.max(0, curNetTakeHome - mortgageAlloc);
    const essentialLiving = Math.min(remainingLifestyle, inflatedEssentialTarget);
    const discretionaryLiving = Math.max(0, remainingLifestyle - essentialLiving);

    // Column 0: Sources
    if (curSalary > 0) {
      nodes.push({
        id: 'salary_income',
        label: isCouple && activeViewMode === 'combined' ? 'Combined Gross Salary' : activeViewMode === 'partner' ? `${partnerName} Gross Salary` : isCouple ? `${primaryName} Gross Salary` : 'Gross Employment Salary',
        sublabel: 'PAYE Taxable Employment Income',
        amount: curSalary,
        color: '#0284c7',
        category: 'source',
        column: 0,
      });
    }
    if (curEmprPension > 0) {
      nodes.push({
        id: 'empr_pension_inflow',
        label: isCouple && activeViewMode === 'combined' ? 'Employer Contributions (Both)' : 'Employer Pension Top-up',
        sublabel: 'Direct Company Workplace Contribution',
        amount: curEmprPension,
        color: '#10b981',
        category: 'source',
        column: 0,
      });
    }

    if (curHmrcTopUp > 0.5) {
      nodes.push({
        id: 'hmrc_tax_relief',
        label: 'HMRC Pension Tax Relief',
        sublabel: '20% Relief at Source Top-up',
        amount: curHmrcTopUp,
        color: '#14b8a6',
        category: 'source',
        column: 0,
      });
    }

    // Column 1 Hub: Gross Hub
    nodes.push({
      id: 'gross_hub',
      label: activeViewMode === 'combined' ? 'Total Gross Inflows' : `${activeViewMode === 'primary' ? primaryName : partnerName} Gross Inflows`,
      sublabel: 'Gross Salary & Employer Inflows',
      amount: totalGrossIncome,
      color: '#6366f1',
      category: 'hub',
      column: 1,
    });
    if (curSalary > 0) links.push({ sourceId: 'salary_income', targetId: 'gross_hub', amount: curSalary, color: '#0284c7' });
    if (curEmprPension > 0) links.push({ sourceId: 'empr_pension_inflow', targetId: 'gross_hub', amount: curEmprPension, color: '#10b981' });
    if (curHmrcTopUp > 0.5) links.push({ sourceId: 'hmrc_tax_relief', targetId: 'gross_hub', amount: curHmrcTopUp, color: '#14b8a6' });

    // Column 2: Tax Deductions
    if (curIncomeTax > 0) {
      nodes.push({
        id: 'income_tax',
        label: 'Income Tax (PAYE)',
        sublabel: 'HMRC Income Tax Liability',
        amount: curIncomeTax,
        color: '#ef4444',
        category: 'deduction',
        column: 2,
      });
      links.push({ sourceId: 'gross_hub', targetId: 'income_tax', amount: curIncomeTax, color: '#ef4444' });
    }
    if (curNI > 0) {
      nodes.push({
        id: 'ni_tax',
        label: 'National Insurance (Class 1)',
        sublabel: 'UK Social Security Contribution',
        amount: curNI,
        color: '#f97316',
        category: 'deduction',
        column: 2,
      });
      links.push({ sourceId: 'gross_hub', targetId: 'ni_tax', amount: curNI, color: '#f97316' });
    }

    if (curPensionContribs > 0) {
      nodes.push({
        id: 'pension_savings',
        label: activeViewMode === 'combined' && isCouple ? 'Pension Contributions (Both)' : 'Pension Investments',
        sublabel: 'Workplace & SIPP Inflows',
        amount: curPensionContribs,
        color: '#10b981',
        category: 'allocation',
        column: 3,
      });
      links.push({ sourceId: 'gross_hub', targetId: 'pension_savings', amount: curPensionContribs, color: '#10b981' });
    }

    if (curOtherDed > 0.5) {
      nodes.push({
        id: 'other_deductions',
        label: 'Other Deductions',
        sublabel: 'Charges & Adjustments',
        amount: curOtherDed,
        color: '#94a3b8',
        category: 'deduction',
        column: 2,
      });
      links.push({ sourceId: 'gross_hub', targetId: 'other_deductions', amount: curOtherDed, color: '#94a3b8' });
    }

    // Column 2 Hub: Net Disposable Pay
    nodes.push({
      id: 'net_pay_hub',
      label: activeViewMode === 'combined' ? 'Net Take-Home Cashflow' : `${activeViewMode === 'primary' ? primaryName : partnerName} Take-Home`,
      sublabel: 'After Tax & NI deductions',
      amount: curNetTakeHome + curIsaContribs + curCashGiaContribs,
      color: '#14b8a6',
      category: 'hub',
      column: 2,
    });
    links.push({
      sourceId: 'gross_hub',
      targetId: 'net_pay_hub',
      amount: curNetTakeHome + curIsaContribs + curCashGiaContribs,
      color: '#14b8a6',
    });

    // Column 3 Allocations
    if (curIsaContribs > 0) {
      nodes.push({
        id: 'isa_savings',
        label: 'ISA & LISA Contributions',
        sublabel: 'Stocks & Shares, Cash ISA, LISA',
        amount: curIsaContribs,
        color: '#8b5cf6',
        category: 'allocation',
        column: 3,
      });
      links.push({ sourceId: 'net_pay_hub', targetId: 'isa_savings', amount: curIsaContribs, color: '#8b5cf6' });
    }
    if (curCashGiaContribs > 0) {
      nodes.push({
        id: 'cash_gia_savings',
        label: 'GIA & Cash Savings',
        sublabel: 'High-Yield Cash & General Account',
        amount: curCashGiaContribs,
        color: '#f59e0b',
        category: 'allocation',
        column: 3,
      });
      links.push({ sourceId: 'net_pay_hub', targetId: 'cash_gia_savings', amount: curCashGiaContribs, color: '#f59e0b' });
    }
    if (mortgageAlloc > 0) {
      nodes.push({
        id: 'mortgage_pay',
        label: isCouple && activeViewMode !== 'combined' ? 'Mortgage Share Repayment' : 'Mortgage Repayment',
        sublabel: 'Capital & Interest Debt Clearance',
        amount: mortgageAlloc,
        color: '#0ea5e9',
        category: 'allocation',
        column: 3,
      });
      links.push({ sourceId: 'net_pay_hub', targetId: 'mortgage_pay', amount: mortgageAlloc, color: '#0ea5e9' });
    }
    if (essentialLiving > 0) {
      const isFloorMet = remainingLifestyle >= inflatedEssentialTarget;
      nodes.push({
        id: 'essential_living',
        label: isCouple && activeViewMode !== 'combined' ? 'Essential Living Share' : 'Essential Living Floor',
        sublabel: `Target: ${formatGBP(inflatedEssentialTarget)} (${isFloorMet ? '100% Met' : `${Math.round((remainingLifestyle / Math.max(1, inflatedEssentialTarget)) * 100)}% Met`})`,
        amount: essentialLiving,
        color: '#059669',
        category: 'allocation',
        column: 3,
      });
      links.push({ sourceId: 'net_pay_hub', targetId: 'essential_living', amount: essentialLiving, color: '#059669' });
    }
    if (discretionaryLiving > 0) {
      nodes.push({
        id: 'discretionary_living',
        label: isCouple && activeViewMode !== 'combined' ? 'Discretionary Lifestyle Share' : 'Discretionary Lifestyle',
        sublabel: 'Surplus above essential floor (leisure, travel)',
        amount: discretionaryLiving,
        color: '#ec4899',
        category: 'allocation',
        column: 3,
      });
      links.push({ sourceId: 'net_pay_hub', targetId: 'discretionary_living', amount: discretionaryLiving, color: '#ec4899' });
    }

    return {
      age: p.age,
      year: p.year,
      isRetired: false,
      viewMode: activeViewMode,
      totalGross: totalGrossIncome,
      totalTaxes: totalTaxAndNI,
      totalNetIncome: curNetTakeHome + curIsaContribs + curCashGiaContribs,
      totalAllocated: totalGrossIncome,
      nodes,
      links,
      metrics: {
        taxRateEffective: totalGrossIncome > 0 ? (totalTaxAndNI / totalGrossIncome) * 100 : 0,
        savingsRate: totalGrossIncome > 0 ? (totalSavingsInvested / totalGrossIncome) * 100 : 0,
        netIncome: curNetTakeHome,
        essentialSpend: essentialLiving,
        discretionarySpend: discretionaryLiving,
        mortgageSpend: mortgageAlloc,
      },
    };
  } else {
    // ==========================================
    // DECUMULATION PHASE CASH FLOW (RETIREMENT DRAWDOWN)
    // ==========================================
    const isIndividualShare = isCouple && (activeViewMode === 'primary' || activeViewMode === 'partner');
    const effectiveEssentialFloor = isIndividualShare ? combinedEssentialFloor / 2 : combinedEssentialFloor;
    const essentialLinked = isEssentialFloorInflationLinked(profile);
    const inflatedEssentialTarget = essentialLinked
      ? (adjustInflation ? effectiveEssentialFloor : (effectiveEssentialFloor * inflationFactor))
      : (adjustInflation ? (effectiveEssentialFloor / Math.max(0.01, inflationFactor)) : effectiveEssentialFloor);

    // Primary components
    const priStatePension = (p.primaryStatePensionReceived ?? p.statePensionReceived ?? 0) * scale;
    const priDbPension = (p.primaryDbPensionIncomeReceived ?? p.dbPensionIncomeReceived ?? 0) * scale;
    const priAnnuity = (p.primaryAnnuityIncomeReceived ?? p.annuityIncomeReceived ?? 0) * scale;
    const priGiltLadder = (p.primaryGiltLadderIncomeReceived ?? (isCouple ? ((p.giltLadderIncomeReceived || 0) * 0.5) : (p.giltLadderIncomeReceived || 0))) * scale;
    const priTaxableFixed = (p.primaryTaxableFixedIncomeReceived ?? (isCouple ? ((p.taxableFixedIncomeReceived || 0) * 0.5) : (p.taxableFixedIncomeReceived || 0))) * scale;
    const priTaxFreeFixed = (p.primaryTaxFreeFixedIncomeReceived ?? (isCouple ? ((p.taxFreeFixedIncomeReceived || 0) * 0.5) : (p.taxFreeFixedIncomeReceived || 0))) * scale;
    const priPensionDrawdownTaxable = (p.primaryPensionDrawdownTaxable ?? (isCouple ? ((p.pensionDrawdownTaxable || 0) * 0.5) : (p.pensionDrawdownTaxable || 0))) * scale;
    const priPensionDrawdownTaxFree = (p.primaryPensionDrawdownTaxFree ?? (isCouple ? ((p.pensionDrawdownTaxFree || 0) * 0.5) : (p.pensionDrawdownTaxFree || 0))) * scale;
    const priPensionDrawdownTotal = (p.primaryPensionDrawdown ?? (priPensionDrawdownTaxable + priPensionDrawdownTaxFree)) * scale;
    let priTaxableDrawdown = priPensionDrawdownTaxable;
    let priTaxFreeDrawdown = priPensionDrawdownTaxFree;
    if (priTaxableDrawdown === 0 && priTaxFreeDrawdown === 0 && priPensionDrawdownTotal > 0) {
      priTaxFreeDrawdown = Math.round(priPensionDrawdownTotal * 0.25);
      priTaxableDrawdown = priPensionDrawdownTotal - priTaxFreeDrawdown;
    }
    const priIsaDrawdown = (p.primaryIsaDrawdown ?? (isCouple ? ((p.isaDrawdown || 0) * 0.5) : (p.isaDrawdown || 0))) * scale;
    const priCashDrawdown = (p.primaryCashDrawdown ?? (isCouple ? ((p.cashDrawdown || 0) * 0.5) : (p.cashDrawdown || 0))) * scale;
    const priLifeEventsInc = (p.primaryLifeEventsIncome ?? (isCouple ? ((p.lifeEventsIncome || 0) * 0.5) : (p.lifeEventsIncome || 0))) * scale;
    const priDownsizeInc = (p.propertyDownsizeEquityReleased ? (isCouple ? p.propertyDownsizeEquityReleased * 0.5 : p.propertyDownsizeEquityReleased) : 0) * scale;
    const hasSplitYearEmp = Boolean(p.transitionWorkingFraction && p.transitionWorkingFraction > 0 && (p.transitionEmploymentGrossPay || 0) > 0);
    const priTransitionEmpPay = hasSplitYearEmp
      ? Math.max(0, (p.transitionEmploymentGrossPay || 0) - (p.transitionSalarySacrifice || 0)) * scale
      : (p.transitionWorkingLivingSpend || 0) * scale;
    const priTransitionH1Savings = hasSplitYearEmp
      ? Math.max(0, (p.transitionEmploymentNetPay || 0) - (p.transitionWorkingLivingSpend || 0)) * scale
      : 0;
    const priTaxPaid = (p.primaryTaxPaid ?? (isCouple ? ((p.totalTaxPaid || 0) * 0.5) : (p.totalTaxPaid || 0))) * scale;
    const totalPotSettledTaxRaw = Math.max(0, (p.totalTaxPaid || 0) - (p.taxOnWithdrawal || 0) - (p.transitionEmploymentTaxAndNi || 0));
    const priSavTaxRaw = p.primarySavingsInterestTax ?? (isCouple ? (p.savingsInterestTax || 0) * 0.5 : (p.savingsInterestTax || 0));
    const partSavTaxRaw = isCouple ? (p.partnerSavingsInterestTax ?? (p.savingsInterestTax || 0) * 0.5) : 0;
    const sumSavTaxRaw = priSavTaxRaw + partSavTaxRaw;
    const priPotTaxShare = !isCouple
      ? 1
      : sumSavTaxRaw > 0
      ? priSavTaxRaw / sumSavTaxRaw
      : (p.totalTaxPaid || 0) > 0 && p.primaryTaxPaid !== undefined
      ? Math.min(1, Math.max(0, p.primaryTaxPaid / (p.totalTaxPaid || 1)))
      : 0.5;
    const priPotTaxDraw = totalPotSettledTaxRaw * priPotTaxShare * scale;
    const partPotTaxDraw = isCouple ? totalPotSettledTaxRaw * (1 - priPotTaxShare) * scale : 0;

    const priGrossTotal =
      priStatePension +
      priDbPension +
      priAnnuity +
      priGiltLadder +
      priTaxableFixed +
      priTaxFreeFixed +
      priLifeEventsInc +
      priDownsizeInc +
      priTransitionEmpPay +
      priPensionDrawdownTotal +
      priIsaDrawdown +
      priCashDrawdown +
      priPotTaxDraw;
    const priNetTotal = Math.max(0, priGrossTotal - priTaxPaid);

    // Partner components
    const partStatePension = isCouple ? ((p.partnerStatePensionReceived || 0) * scale) : 0;
    const partDbPension = isCouple ? ((p.partnerDbPensionIncomeReceived || 0) * scale) : 0;
    const partAnnuity = isCouple ? ((p.partnerAnnuityIncomeReceived || 0) * scale) : 0;
    const partGiltLadder = isCouple ? ((p.partnerGiltLadderIncomeReceived || 0) * scale) : 0;
    const partTaxableFixed = isCouple ? ((p.partnerTaxableFixedIncomeReceived || 0) * scale) : 0;
    const partTaxFreeFixed = isCouple ? ((p.partnerTaxFreeFixedIncomeReceived || 0) * scale) : 0;
    const partPensionDrawdownTaxable = isCouple ? ((p.partnerPensionDrawdownTaxable || 0) * scale) : 0;
    const partPensionDrawdownTaxFree = isCouple ? ((p.partnerPensionDrawdownTaxFree || 0) * scale) : 0;
    const partPensionDrawdownTotal = isCouple ? ((p.partnerPensionDrawdown ?? (partPensionDrawdownTaxable + partPensionDrawdownTaxFree)) * scale) : 0;
    let partTaxableDrawdown = partPensionDrawdownTaxable;
    let partTaxFreeDrawdown = partPensionDrawdownTaxFree;
    if (partTaxableDrawdown === 0 && partTaxFreeDrawdown === 0 && partPensionDrawdownTotal > 0) {
      partTaxFreeDrawdown = Math.round(partPensionDrawdownTotal * 0.25);
      partTaxableDrawdown = partPensionDrawdownTotal - partTaxFreeDrawdown;
    }
    const partIsaDrawdown = isCouple ? ((p.partnerIsaDrawdown || 0) * scale) : 0;
    const partCashDrawdown = isCouple ? ((p.partnerCashDrawdown || 0) * scale) : 0;
    const partLifeEventsInc = isCouple ? ((p.partnerLifeEventsIncome ?? ((p.lifeEventsIncome || 0) * 0.5)) * scale) : 0;
    const partDownsizeInc = (isCouple && p.propertyDownsizeEquityReleased) ? p.propertyDownsizeEquityReleased * 0.5 * scale : 0;
    const partTaxPaid = isCouple ? ((p.partnerTaxPaid ?? ((p.totalTaxPaid || 0) * 0.5)) * scale) : 0;

    const partGrossTotal =
      partStatePension +
      partDbPension +
      partAnnuity +
      partGiltLadder +
      partTaxableFixed +
      partTaxFreeFixed +
      partLifeEventsInc +
      partDownsizeInc +
      partPensionDrawdownTotal +
      partIsaDrawdown +
      partCashDrawdown +
      partPotTaxDraw;
    const partNetTotal = Math.max(0, partGrossTotal - partTaxPaid);

    const nodes: FlowNode[] = [];
    const links: FlowLink[] = [];

    const getReinvestedPclsFraction = (
      targetPot?: string,
      splits?: { pot: string; mode: 'percentage' | 'amount'; value: number }[],
      totalPclsAmount: number = 0
    ): number => {
      if (splits && splits.length > 0) {
        const totalVal = splits.reduce((sum, s) => sum + (s.value || 0), 0);
        if (totalVal <= 0) return 0;
        const isAmtMode = splits.some((s) => s.mode === 'amount');
        if (isAmtMode && totalPclsAmount > 0) {
          const savedAmt = splits
            .filter((s) => s.pot !== 'spend_clear_debt')
            .reduce((sum, s) => sum + (s.mode === 'amount' ? (s.value || 0) : totalPclsAmount * ((s.value || 0) / 100)), 0);
          return Math.min(1, Math.max(0, savedAmt / totalPclsAmount));
        }
        const savedVal = splits
          .filter((s) => s.pot !== 'spend_clear_debt')
          .reduce((sum, s) => sum + (s.value || 0), 0);
        return Math.min(1, Math.max(0, savedVal / totalVal));
      }
      return (targetPot || 'isa') === 'spend_clear_debt' ? 0 : 1;
    };
    const totalPclsDrawnScaled = (p.pclsTaxFreeDrawnThisYear || 0) * scale;
    const priPclsReinvestFrac = getReinvestedPclsFraction(profile.lumpSumTargetPot, profile.lumpSumSplits, totalPclsDrawnScaled);
    const partPclsReinvestFrac = getReinvestedPclsFraction(
      profile.partnerLumpSumTargetPot ?? profile.lumpSumTargetPot,
      profile.partnerLumpSumSplits ?? profile.lumpSumSplits,
      totalPclsDrawnScaled
    );
    let priPclsReinvested = 0;
    let partPclsReinvested = 0;
    if (p.primaryPclsReinvestedToPots !== undefined || p.partnerPclsReinvestedToPots !== undefined) {
      priPclsReinvested = (p.primaryPclsReinvestedToPots || 0) * scale;
      partPclsReinvested = isCouple ? (p.partnerPclsReinvestedToPots || 0) * scale : 0;
    } else if (p.pclsReinvestedToPots !== undefined) {
      const totalPclsReinvestScaled = (p.pclsReinvestedToPots || 0) * scale;
      if (!isCouple) {
        priPclsReinvested = totalPclsReinvestScaled;
      } else {
        const priCryst = p.primaryCrystallisedThisYear || 0;
        const partCryst = p.partnerCrystallisedThisYear || 0;
        const totalCryst = priCryst + partCryst;
        const priShare = totalCryst > 0
          ? priCryst / totalCryst
          : (priTaxFreeDrawdown + partTaxFreeDrawdown > 0 ? priTaxFreeDrawdown / (priTaxFreeDrawdown + partTaxFreeDrawdown) : 0.5);
        priPclsReinvested = totalPclsReinvestScaled * priShare;
        partPclsReinvested = totalPclsReinvestScaled * (1 - priShare);
      }
    } else if (totalPclsDrawnScaled > 0) {
      if (!isCouple) {
        priPclsReinvested = totalPclsDrawnScaled * priPclsReinvestFrac;
      } else {
        const priCryst = p.primaryCrystallisedThisYear || 0;
        const partCryst = p.partnerCrystallisedThisYear || 0;
        const totalCryst = priCryst + partCryst;
        const priShare = totalCryst > 0
          ? priCryst / totalCryst
          : (priTaxFreeDrawdown + partTaxFreeDrawdown > 0 ? priTaxFreeDrawdown / (priTaxFreeDrawdown + partTaxFreeDrawdown) : 0.5);
        priPclsReinvested = totalPclsDrawnScaled * priShare * priPclsReinvestFrac;
        partPclsReinvested = totalPclsDrawnScaled * (1 - priShare) * partPclsReinvestFrac;
      }
    }

    if (activeViewMode === 'split' && isCouple) {
      // SPLIT RETIREMENT DECUMULATION
      const priMortgageShare = mortgagePaymentAnnual * 0.5;
      const partMortgageShare = mortgagePaymentAnnual * 0.5;
      const priMortgageAlloc = Math.min(priNetTotal, priMortgageShare);
      const partMortgageAlloc = Math.min(partNetTotal, partMortgageShare);
      const totalMortgageAlloc = priMortgageAlloc + partMortgageAlloc;

      let priSpendable = Math.max(0, priNetTotal - priMortgageAlloc);
      let partSpendable = Math.max(0, partNetTotal - partMortgageAlloc);
      let totalSpendable = priSpendable + partSpendable;

      // One-off decumulation life events (e.g. £200k house purchase) are funded directly from pot capital
      // IN ADDITION TO regular living income drawdown, so add the full capital draw to preserve living expenses.
      const rawLifeEventsExpense = (p.lifeEventsExpense || 0) * scale;
      const lifeEventCapitalShortfall = Math.max(0, rawLifeEventsExpense);
      let priLifeEventCapDraw = 0;
      let partLifeEventCapDraw = 0;
      if (lifeEventCapitalShortfall > 0.5) {
        const rawPriShare = (p.primaryLifeEventsExpense !== undefined && p.partnerLifeEventsExpense !== undefined && (p.primaryLifeEventsExpense + p.partnerLifeEventsExpense) > 0)
          ? p.primaryLifeEventsExpense / (p.primaryLifeEventsExpense + p.partnerLifeEventsExpense)
          : 0.5;
        priLifeEventCapDraw = lifeEventCapitalShortfall * rawPriShare;
        partLifeEventCapDraw = lifeEventCapitalShortfall * (1 - rawPriShare);
        priSpendable += priLifeEventCapDraw;
        partSpendable += partLifeEventCapDraw;
        totalSpendable += lifeEventCapitalShortfall;
      }

      const effPriGrossTotal = priGrossTotal + priLifeEventCapDraw;
      const effPartGrossTotal = partGrossTotal + partLifeEventCapDraw;
      const effPriNetTotal = priNetTotal + priLifeEventCapDraw;
      const effPartNetTotal = partNetTotal + partLifeEventCapDraw;
      const totalGrossRetire = effPriGrossTotal + effPartGrossTotal;
      const totalTaxPaid = priTaxPaid + partTaxPaid;
      const totalNetRetire = effPriNetTotal + effPartNetTotal;

      const lifeEventsExpense = Math.min(totalSpendable, rawLifeEventsExpense);
      const remainingAfterLifeEvents = Math.max(0, totalSpendable - lifeEventsExpense);

      // PCLS routed to cash/ISA that is immediately consumed by same-year life events capital outflow is not net reinvested
      const netPclsReinvested = Math.max(0, (priPclsReinvested + partPclsReinvested) - lifeEventsExpense);
      const annualExcess = ((p.annualIncomeExcess || 0) + (p.propertyDownsizeEquityReleased || 0)) * scale + netPclsReinvested + priTransitionH1Savings;
      const reinvestSurplus = Math.min(remainingAfterLifeEvents, annualExcess);
      const priReinvest = totalSpendable > 0 ? (priSpendable / totalSpendable) * reinvestSurplus : 0;
      const partReinvest = totalSpendable > 0 ? (partSpendable / totalSpendable) * reinvestSurplus : 0;

      const availableLiving = Math.max(0, remainingAfterLifeEvents - reinvestSurplus);
      const rawPriLifeExp = (p.primaryLifeEventsExpense !== undefined && p.partnerLifeEventsExpense !== undefined)
        ? (p.primaryLifeEventsExpense * scale)
        : (totalSpendable > 0 ? (priSpendable / totalSpendable) * lifeEventsExpense : 0);
      const rawPartLifeExp = (p.primaryLifeEventsExpense !== undefined && p.partnerLifeEventsExpense !== undefined)
        ? (p.partnerLifeEventsExpense * scale)
        : (totalSpendable > 0 ? (partSpendable / totalSpendable) * lifeEventsExpense : 0);
      const lifeExpScale = (rawPriLifeExp + rawPartLifeExp) > 0 ? Math.min(1, lifeEventsExpense / (rawPriLifeExp + rawPartLifeExp)) : 0;
      const priLifeEventsAlloc = rawPriLifeExp * lifeExpScale;
      const partLifeEventsAlloc = rawPartLifeExp * lifeExpScale;

      const essentialLiving = Math.min(availableLiving, inflatedEssentialTarget);
      const priEssential = availableLiving > 0 ? (priSpendable / totalSpendable) * essentialLiving : 0;
      const partEssential = availableLiving > 0 ? (partSpendable / totalSpendable) * essentialLiving : 0;

      const discretionaryLiving = Math.max(0, availableLiving - essentialLiving);
      const priDiscretionary = availableLiving > 0 ? (priSpendable / totalSpendable) * discretionaryLiving : 0;
      const partDiscretionary = availableLiving > 0 ? (partSpendable / totalSpendable) * discretionaryLiving : 0;

      // Column 0: Primary Retirement Sources
      if (priStatePension > 0) {
        nodes.push({
          id: 'pri_state_pension',
          label: `${primaryName} State Pension`,
          sublabel: 'CPI Triple-Lock',
          amount: priStatePension,
          color: '#8b5cf6',
          category: 'source',
          column: 0,
        });
      }
      if (priDbPension > 0) {
        nodes.push({
          id: 'pri_db_pension',
          label: `${primaryName} DB Pension`,
          sublabel: 'Guaranteed DB Scheme',
          amount: priDbPension,
          color: '#0284c7',
          category: 'source',
          column: 0,
        });
      }
      if (priAnnuity > 0) {
        nodes.push({
          id: 'pri_annuity',
          label: `${primaryName} Annuity`,
          sublabel: 'Lifetime Annuity Income',
          amount: priAnnuity,
          color: '#ec4899',
          category: 'source',
          column: 0,
        });
      }
      if (priGiltLadder > 0) {
        nodes.push({
          id: 'pri_gilt_ladder',
          label: `${primaryName} Gilt Ladder Maturity`,
          sublabel: 'Return of Invested Capital (Gilt Maturity)',
          amount: priGiltLadder,
          color: '#059669',
          category: 'source',
          column: 0,
        });
      }
      if (priTaxableFixed > 0) {
        nodes.push({
          id: 'pri_fixed_taxable',
          label: `${primaryName} Taxable Fixed Income`,
          sublabel: 'Contractual / Rental / Other Taxable',
          amount: priTaxableFixed,
          color: '#0d9488',
          category: 'source',
          column: 0,
        });
      }
      if (priTaxFreeFixed > 0) {
        const nomPriTf = p.primaryTaxFreeFixedIncomeReceived ?? (isCouple ? (p.taxFreeFixedIncomeReceived || 0) * 0.5 : (p.taxFreeFixedIncomeReceived || 0));
        nodes.push({
          id: 'pri_fixed_taxfree',
          label: `${primaryName} Reviewable Benefit (Tax-Free)`,
          sublabel: scale < 0.999 ? `Tax-Free Benefit (e.g. PIP — £${Math.round(nomPriTf).toLocaleString()} nom.)` : 'Tax-Free Benefit (e.g. PIP — Subject to Review)',
          amount: priTaxFreeFixed,
          color: '#14b8a6',
          category: 'source',
          column: 0,
        });
      }
      if (priTaxableDrawdown > 0) {
        nodes.push({
          id: 'pri_pension_dd_taxable',
          label: `${primaryName} Taxable Pension`,
          sublabel: 'Subject to UK Income Tax Bands',
          amount: priTaxableDrawdown,
          color: '#10b981',
          category: 'source',
          column: 0,
        });
      }
      if (priTaxFreeDrawdown > 0) {
        nodes.push({
          id: 'pri_pension_dd_taxfree',
          label: `${primaryName} Tax-Free Pension (PCLS)`,
          sublabel: '25% Tax-Free Lump Sum (0% Tax)',
          amount: priTaxFreeDrawdown,
          color: '#34d399',
          category: 'source',
          column: 0,
        });
      }
      if (priIsaDrawdown > 0) {
        nodes.push({
          id: 'pri_isa_dd',
          label: `${primaryName} ISA Drawdown`,
          sublabel: 'Tax-Free ISA Pot',
          amount: priIsaDrawdown,
          color: '#6366f1',
          category: 'source',
          column: 0,
        });
      }
      if (priCashDrawdown > 0) {
        nodes.push({
          id: 'pri_cash_dd',
          label: `${primaryName} Cash Drawdown`,
          sublabel: 'Cash & GIA Capital',
          amount: priCashDrawdown,
          color: '#f59e0b',
          category: 'source',
          column: 0,
        });
      }
      if (priLifeEventsInc > 0) {
        nodes.push({
          id: 'pri_life_events',
          label: `${primaryName} Life Event`,
          sublabel: p.decumulationLifeEventsSummary || 'Downsizing / Lump Sum',
          amount: priLifeEventsInc,
          color: '#06b6d4',
          category: 'source',
          column: 0,
        });
      }
      if (priDownsizeInc > 0) {
        nodes.push({
          id: 'pri_downsize',
          label: `${primaryName} Right-Sizing`,
          sublabel: 'Equity Released',
          amount: priDownsizeInc,
          color: '#d97706',
          category: 'source',
          column: 0,
        });
      }
      if (priPotTaxDraw > 0.5) {
        nodes.push({
          id: 'pri_pot_tax_draw',
          label: `${primaryName} Savings/GIA Tax Draw`,
          sublabel: 'Pot-settled savings / GIA tax (from Cash/GIA)',
          amount: priPotTaxDraw,
          color: '#f97316',
          category: 'source',
          column: 0,
        });
      }
      if (priTransitionEmpPay > 0) {
        nodes.push({
          id: 'pri_transition_work_pay',
          label: `${primaryName} Employment Income (H1)`,
          sublabel: hasSplitYearEmp
            ? `Gross ex-SalSac (Net Pay £${Math.round((p.transitionEmploymentNetPay || 0) * scale).toLocaleString()} + PAYE/NI)`
            : 'Split-year employment net pay funding living spend',
          amount: priTransitionEmpPay,
          color: '#3b82f6',
          category: 'source',
          column: 0,
        });
      }

      // Column 0: Partner Retirement Sources
      if (partStatePension > 0) {
        nodes.push({
          id: 'part_state_pension',
          label: `${partnerName} State Pension`,
          sublabel: 'CPI Triple-Lock',
          amount: partStatePension,
          color: '#a855f7',
          category: 'source',
          column: 0,
        });
      }
      if (partDbPension > 0) {
        nodes.push({
          id: 'part_db_pension',
          label: `${partnerName} DB Pension`,
          sublabel: 'Guaranteed DB Scheme',
          amount: partDbPension,
          color: '#38bdf8',
          category: 'source',
          column: 0,
        });
      }
      if (partAnnuity > 0) {
        nodes.push({
          id: 'part_annuity',
          label: `${partnerName} Annuity`,
          sublabel: 'Lifetime Annuity Income',
          amount: partAnnuity,
          color: '#f472b6',
          category: 'source',
          column: 0,
        });
      }
      if (partGiltLadder > 0) {
        nodes.push({
          id: 'part_gilt_ladder',
          label: `${partnerName} Gilt Ladder Maturity`,
          sublabel: 'Return of Invested Capital (Gilt Maturity)',
          amount: partGiltLadder,
          color: '#059669',
          category: 'source',
          column: 0,
        });
      }
      if (partTaxableFixed > 0) {
        nodes.push({
          id: 'part_fixed_taxable',
          label: `${partnerName} Taxable Fixed Income`,
          sublabel: 'Contractual / Rental / Other Taxable',
          amount: partTaxableFixed,
          color: '#0d9488',
          category: 'source',
          column: 0,
        });
      }
      if (partTaxFreeFixed > 0) {
        const nomPartTf = p.partnerTaxFreeFixedIncomeReceived || 0;
        nodes.push({
          id: 'part_fixed_taxfree',
          label: `${partnerName} Reviewable Benefit (Tax-Free)`,
          sublabel: scale < 0.999 ? `Tax-Free Benefit (e.g. PIP — £${Math.round(nomPartTf).toLocaleString()} nom.)` : 'Tax-Free Benefit (e.g. PIP — Subject to Review)',
          amount: partTaxFreeFixed,
          color: '#2dd4bf',
          category: 'source',
          column: 0,
        });
      }
      if (partTaxableDrawdown > 0) {
        nodes.push({
          id: 'part_pension_dd_taxable',
          label: `${partnerName} Taxable Pension`,
          sublabel: 'Subject to UK Income Tax Bands',
          amount: partTaxableDrawdown,
          color: '#059669',
          category: 'source',
          column: 0,
        });
      }
      if (partTaxFreeDrawdown > 0) {
        nodes.push({
          id: 'part_pension_dd_taxfree',
          label: `${partnerName} Tax-Free Pension (PCLS)`,
          sublabel: '25% Tax-Free Lump Sum (0% Tax)',
          amount: partTaxFreeDrawdown,
          color: '#6ee7b7',
          category: 'source',
          column: 0,
        });
      }
      if (partIsaDrawdown > 0) {
        nodes.push({
          id: 'part_isa_dd',
          label: `${partnerName} ISA Drawdown`,
          sublabel: 'Tax-Free ISA Pot',
          amount: partIsaDrawdown,
          color: '#818cf8',
          category: 'source',
          column: 0,
        });
      }
      if (partCashDrawdown > 0) {
        nodes.push({
          id: 'part_cash_dd',
          label: `${partnerName} Cash Drawdown`,
          sublabel: 'Cash & GIA Capital',
          amount: partCashDrawdown,
          color: '#fbbf24',
          category: 'source',
          column: 0,
        });
      }
      if (partLifeEventsInc > 0) {
        nodes.push({
          id: 'part_life_events',
          label: `${partnerName} Life Event`,
          sublabel: p.decumulationLifeEventsSummary || 'Downsizing / Lump Sum',
          amount: partLifeEventsInc,
          color: '#06b6d4',
          category: 'source',
          column: 0,
        });
      }
      if (partPotTaxDraw > 0.5) {
        nodes.push({
          id: 'part_pot_tax_draw',
          label: `${partnerName} Savings/GIA Tax Draw`,
          sublabel: 'Pot-settled savings / GIA tax (from Cash/GIA)',
          amount: partPotTaxDraw,
          color: '#fb923c',
          category: 'source',
          column: 0,
        });
      }
      if (partDownsizeInc > 0) {
        nodes.push({
          id: 'part_downsize',
          label: `${partnerName} Right-Sizing`,
          sublabel: 'Equity Released',
          amount: partDownsizeInc,
          color: '#d97706',
          category: 'source',
          column: 0,
        });
      }
      if (priLifeEventCapDraw > 0.5) {
        nodes.push({
          id: 'pri_life_event_capital',
          label: `${primaryName} Capital Draw`,
          sublabel: p.decumulationLifeEventsSummary || 'Direct Pot Withdrawal (Life Event)',
          amount: priLifeEventCapDraw,
          color: '#f59e0b',
          category: 'source',
          column: 0,
        });
      }
      if (partLifeEventCapDraw > 0.5) {
        nodes.push({
          id: 'part_life_event_capital',
          label: `${partnerName} Capital Draw`,
          sublabel: p.decumulationLifeEventsSummary || 'Direct Pot Withdrawal (Life Event)',
          amount: partLifeEventCapDraw,
          color: '#fbbf24',
          category: 'source',
          column: 0,
        });
      }

      // Column 1: Gross Inflow Hubs
      nodes.push({
        id: 'pri_retire_hub',
        label: `${primaryName} Gross Inflows`,
        sublabel: `Total Inflows (Age ${p.age})`,
        amount: effPriGrossTotal,
        color: '#3b82f6',
        category: 'hub',
        column: 1,
      });
      if (priStatePension > 0) links.push({ sourceId: 'pri_state_pension', targetId: 'pri_retire_hub', amount: priStatePension, color: '#8b5cf6' });
      if (priDbPension > 0) links.push({ sourceId: 'pri_db_pension', targetId: 'pri_retire_hub', amount: priDbPension, color: '#0284c7' });
      if (priAnnuity > 0) links.push({ sourceId: 'pri_annuity', targetId: 'pri_retire_hub', amount: priAnnuity, color: '#ec4899' });
      if (priGiltLadder > 0) links.push({ sourceId: 'pri_gilt_ladder', targetId: 'pri_retire_hub', amount: priGiltLadder, color: '#059669' });
      if (priTaxableFixed > 0) links.push({ sourceId: 'pri_fixed_taxable', targetId: 'pri_retire_hub', amount: priTaxableFixed, color: '#0d9488' });
      if (priTaxFreeFixed > 0) links.push({ sourceId: 'pri_fixed_taxfree', targetId: 'pri_retire_hub', amount: priTaxFreeFixed, color: '#14b8a6' });
      if (priTaxableDrawdown > 0) links.push({ sourceId: 'pri_pension_dd_taxable', targetId: 'pri_retire_hub', amount: priTaxableDrawdown, color: '#10b981' });
      if (priTaxFreeDrawdown > 0) links.push({ sourceId: 'pri_pension_dd_taxfree', targetId: 'pri_retire_hub', amount: priTaxFreeDrawdown, color: '#34d399' });
      if (priIsaDrawdown > 0) links.push({ sourceId: 'pri_isa_dd', targetId: 'pri_retire_hub', amount: priIsaDrawdown, color: '#6366f1' });
      if (priCashDrawdown > 0) links.push({ sourceId: 'pri_cash_dd', targetId: 'pri_retire_hub', amount: priCashDrawdown, color: '#f59e0b' });
      if (priLifeEventsInc > 0) links.push({ sourceId: 'pri_life_events', targetId: 'pri_retire_hub', amount: priLifeEventsInc, color: '#06b6d4' });
      if (priDownsizeInc > 0) links.push({ sourceId: 'pri_downsize', targetId: 'pri_retire_hub', amount: priDownsizeInc, color: '#d97706' });
      if (priPotTaxDraw > 0.5) links.push({ sourceId: 'pri_pot_tax_draw', targetId: 'pri_retire_hub', amount: priPotTaxDraw, color: '#f97316' });
      if (priTransitionEmpPay > 0) links.push({ sourceId: 'pri_transition_work_pay', targetId: 'pri_retire_hub', amount: priTransitionEmpPay, color: '#3b82f6' });
      if (priLifeEventCapDraw > 0.5) links.push({ sourceId: 'pri_life_event_capital', targetId: 'pri_retire_hub', amount: priLifeEventCapDraw, color: '#f59e0b' });

      nodes.push({
        id: 'part_retire_hub',
        label: `${partnerName} Gross Inflows`,
        sublabel: `Total Inflows (Age ${partnerAge})`,
        amount: effPartGrossTotal,
        color: '#6366f1',
        category: 'hub',
        column: 1,
      });
      if (partStatePension > 0) links.push({ sourceId: 'part_state_pension', targetId: 'part_retire_hub', amount: partStatePension, color: '#a855f7' });
      if (partDbPension > 0) links.push({ sourceId: 'part_db_pension', targetId: 'part_retire_hub', amount: partDbPension, color: '#38bdf8' });
      if (partAnnuity > 0) links.push({ sourceId: 'part_annuity', targetId: 'part_retire_hub', amount: partAnnuity, color: '#f472b6' });
      if (partGiltLadder > 0) links.push({ sourceId: 'part_gilt_ladder', targetId: 'part_retire_hub', amount: partGiltLadder, color: '#059669' });
      if (partTaxableFixed > 0) links.push({ sourceId: 'part_fixed_taxable', targetId: 'part_retire_hub', amount: partTaxableFixed, color: '#0d9488' });
      if (partTaxFreeFixed > 0) links.push({ sourceId: 'part_fixed_taxfree', targetId: 'part_retire_hub', amount: partTaxFreeFixed, color: '#2dd4bf' });
      if (partTaxableDrawdown > 0) links.push({ sourceId: 'part_pension_dd_taxable', targetId: 'part_retire_hub', amount: partTaxableDrawdown, color: '#059669' });
      if (partTaxFreeDrawdown > 0) links.push({ sourceId: 'part_pension_dd_taxfree', targetId: 'part_retire_hub', amount: partTaxFreeDrawdown, color: '#6ee7b7' });
      if (partIsaDrawdown > 0) links.push({ sourceId: 'part_isa_dd', targetId: 'part_retire_hub', amount: partIsaDrawdown, color: '#818cf8' });
      if (partCashDrawdown > 0) links.push({ sourceId: 'part_cash_dd', targetId: 'part_retire_hub', amount: partCashDrawdown, color: '#fbbf24' });
      if (partPotTaxDraw > 0.5) links.push({ sourceId: 'part_pot_tax_draw', targetId: 'part_retire_hub', amount: partPotTaxDraw, color: '#fb923c' });
      if (partLifeEventsInc > 0) links.push({ sourceId: 'part_life_events', targetId: 'part_retire_hub', amount: partLifeEventsInc, color: '#06b6d4' });
      if (partDownsizeInc > 0) links.push({ sourceId: 'part_downsize', targetId: 'part_retire_hub', amount: partDownsizeInc, color: '#d97706' });
      if (partLifeEventCapDraw > 0.5) links.push({ sourceId: 'part_life_event_capital', targetId: 'part_retire_hub', amount: partLifeEventCapDraw, color: '#fbbf24' });

      // Column 2: Tax Deductions & Spendable Hubs
      if (priTaxPaid > 0) {
        nodes.push({
          id: 'pri_income_tax_decum',
          label: `${primaryName} HMRC Tax`,
          sublabel: `${((priTaxPaid / Math.max(1, effPriGrossTotal)) * 100).toFixed(1)}% tax rate`,
          amount: priTaxPaid,
          color: '#ef4444',
          category: 'deduction',
          column: 2,
        });
        links.push({ sourceId: 'pri_retire_hub', targetId: 'pri_income_tax_decum', amount: priTaxPaid, color: '#ef4444' });
      }
      nodes.push({
        id: 'pri_net_spendable',
        label: `${primaryName} Net Spendable`,
        sublabel: 'Post-tax retirement cash',
        amount: effPriNetTotal,
        color: '#10b981',
        category: 'hub',
        column: 2,
      });
      links.push({ sourceId: 'pri_retire_hub', targetId: 'pri_net_spendable', amount: effPriNetTotal, color: '#10b981' });

      if (partTaxPaid > 0) {
        nodes.push({
          id: 'part_income_tax_decum',
          label: `${partnerName} HMRC Tax`,
          sublabel: `${((partTaxPaid / Math.max(1, effPartGrossTotal)) * 100).toFixed(1)}% tax rate`,
          amount: partTaxPaid,
          color: '#f43f5e',
          category: 'deduction',
          column: 2,
        });
        links.push({ sourceId: 'part_retire_hub', targetId: 'part_income_tax_decum', amount: partTaxPaid, color: '#f43f5e' });
      }
      nodes.push({
        id: 'part_net_spendable',
        label: `${partnerName} Net Spendable`,
        sublabel: 'Post-tax retirement cash',
        amount: effPartNetTotal,
        color: '#06b6d4',
        category: 'hub',
        column: 2,
      });
      links.push({ sourceId: 'part_retire_hub', targetId: 'part_net_spendable', amount: effPartNetTotal, color: '#06b6d4' });

      // Column 3: Outgoing Allocations
      if (totalMortgageAlloc > 0) {
        nodes.push({
          id: 'retirement_mortgage',
          label: 'Ongoing Mortgage Payment',
          sublabel: 'Active mortgage term in retirement',
          amount: totalMortgageAlloc,
          color: '#0ea5e9',
          category: 'allocation',
          column: 3,
        });
        if (priMortgageAlloc > 0) links.push({ sourceId: 'pri_net_spendable', targetId: 'retirement_mortgage', amount: priMortgageAlloc, color: '#0ea5e9' });
        if (partMortgageAlloc > 0) links.push({ sourceId: 'part_net_spendable', targetId: 'retirement_mortgage', amount: partMortgageAlloc, color: '#38bdf8' });
      }

      if (essentialLiving > 0) {
        const isFloorMet = totalSpendable >= inflatedEssentialTarget;
        nodes.push({
          id: 'essential_retirement_spend',
          label: 'Household Essential Floor',
          sublabel: `Target: ${formatGBP(inflatedEssentialTarget)} (${isFloorMet ? '100% Covered' : `${Math.round((totalSpendable / Math.max(1, inflatedEssentialTarget)) * 100)}% Covered`})`,
          amount: essentialLiving,
          color: '#059669',
          category: 'allocation',
          column: 3,
        });
        if (priEssential > 0) links.push({ sourceId: 'pri_net_spendable', targetId: 'essential_retirement_spend', amount: priEssential, color: '#059669' });
        if (partEssential > 0) links.push({ sourceId: 'part_net_spendable', targetId: 'essential_retirement_spend', amount: partEssential, color: '#10b981' });
      }

      if (lifeEventsExpense > 0) {
        nodes.push({
          id: 'life_events_expense',
          label: 'Life Events Capital',
          sublabel: p.decumulationLifeEventsSummary || 'One-off capital expenses',
          amount: lifeEventsExpense,
          color: '#f59e0b',
          category: 'allocation',
          column: 3,
        });
        if (priLifeEventsAlloc > 0) links.push({ sourceId: 'pri_net_spendable', targetId: 'life_events_expense', amount: priLifeEventsAlloc, color: '#f59e0b' });
        if (partLifeEventsAlloc > 0) links.push({ sourceId: 'part_net_spendable', targetId: 'life_events_expense', amount: partLifeEventsAlloc, color: '#fbbf24' });
      }

      if (discretionaryLiving > 0) {
        nodes.push({
          id: 'discretionary_retirement_spend',
          label: 'Household Discretionary Spend',
          sublabel: 'Leisure, dining, travel & gifting',
          amount: discretionaryLiving,
          color: '#ec4899',
          category: 'allocation',
          column: 3,
        });
        if (priDiscretionary > 0) links.push({ sourceId: 'pri_net_spendable', targetId: 'discretionary_retirement_spend', amount: priDiscretionary, color: '#ec4899' });
        if (partDiscretionary > 0) links.push({ sourceId: 'part_net_spendable', targetId: 'discretionary_retirement_spend', amount: partDiscretionary, color: '#f472b6' });
      }

      if (reinvestSurplus > 0) {
        nodes.push({
          id: 'reinvested_surplus',
          label: 'Re-invested Drawdown Surplus',
          sublabel: 'Surplus re-allocated to ISA / GIA portfolio',
          amount: reinvestSurplus,
          color: '#a855f7',
          category: 'allocation',
          column: 3,
        });
        if (priReinvest > 0) links.push({ sourceId: 'pri_net_spendable', targetId: 'reinvested_surplus', amount: priReinvest, color: '#a855f7' });
        if (partReinvest > 0) links.push({ sourceId: 'part_net_spendable', targetId: 'reinvested_surplus', amount: partReinvest, color: '#c084fc' });
      }

      return {
        age: p.age,
        year: p.year,
        isRetired: true,
        viewMode: 'split',
        totalGross: totalGrossRetire,
        totalTaxes: totalTaxPaid,
        totalNetIncome: totalNetRetire,
        totalAllocated: totalGrossRetire,
        nodes,
        links,
        metrics: {
          taxRateEffective: totalGrossRetire > 0 ? (totalTaxPaid / totalGrossRetire) * 100 : 0,
          guaranteedFloor: priStatePension + priDbPension + priAnnuity + partStatePension + partDbPension + partAnnuity,
          portfolioDrawdown: priPensionDrawdownTotal + priIsaDrawdown + priCashDrawdown + priGiltLadder + partPensionDrawdownTotal + partIsaDrawdown + partCashDrawdown + partGiltLadder,
          netIncome: totalNetRetire,
          essentialSpend: essentialLiving,
          discretionarySpend: discretionaryLiving,
          reinvestedExcess: reinvestSurplus,
          mortgageSpend: totalMortgageAlloc,
          shortfall: (p.incomeShortfall || 0) * scale,
        },
      };
    }

    // Default: Combined / Primary / Partner (scaled consistently by real/nominal preference)
    let statePension = (p.statePensionReceived || 0) * scale;
    let dbPension = (p.dbPensionIncomeReceived || 0) * scale;
    let annuity = (p.annuityIncomeReceived || 0) * scale;
    let giltLadder = (p.giltLadderIncomeReceived || 0) * scale;
    let taxableFixed = (p.taxableFixedIncomeReceived || 0) * scale;
    let taxFreeFixed = (p.taxFreeFixedIncomeReceived || 0) * scale;
    let pensionDrawdownTaxable = (p.pensionDrawdownTaxable || 0) * scale;
    let pensionDrawdownTaxFree = (p.pensionDrawdownTaxFree || 0) * scale;
    let pensionDrawdownTotal = (p.pensionDrawdown || ((p.pensionDrawdownTaxable || 0) + (p.pensionDrawdownTaxFree || 0))) * scale;
    let isaDrawdown = (p.isaDrawdown || 0) * scale;
    let cashDrawdown = (p.cashDrawdown || 0) * scale;
    let lifeEventsInc = (p.lifeEventsIncome || 0) * scale;
    let downsizeInc = (p.propertyDownsizeEquityReleased || 0) * scale;
    const transitionWorkPay = activeViewMode === 'partner' ? 0 : priTransitionEmpPay;
    const transitionH1SavingsForView = activeViewMode === 'partner' ? 0 : priTransitionH1Savings;
    const potTaxDraw = activeViewMode === 'primary'
      ? priPotTaxDraw
      : activeViewMode === 'partner'
      ? partPotTaxDraw
      : (priPotTaxDraw + partPotTaxDraw);
    let totalTaxPaid = (p.totalTaxPaid || 0) * scale;
    let netRetirementIncome = (p.netRetirementIncome || 0) * scale;
    let shortfall = (activeViewMode === 'combined'
      ? (p.incomeShortfall || 0)
      : (isCouple ? ((p.incomeShortfall || 0) * 0.5) : (p.incomeShortfall || 0))) * scale;

    if (isCouple) {
      if (activeViewMode === 'primary') {
        statePension = priStatePension;
        dbPension = priDbPension;
        annuity = priAnnuity;
        giltLadder = priGiltLadder;
        taxableFixed = priTaxableFixed;
        taxFreeFixed = priTaxFreeFixed;
        pensionDrawdownTaxable = priTaxableDrawdown;
        pensionDrawdownTaxFree = priTaxFreeDrawdown;
        pensionDrawdownTotal = priPensionDrawdownTotal;
        isaDrawdown = priIsaDrawdown;
        cashDrawdown = priCashDrawdown;
        lifeEventsInc = priLifeEventsInc;
        downsizeInc = priDownsizeInc;
        totalTaxPaid = priTaxPaid;
        netRetirementIncome = priNetTotal;
      } else if (activeViewMode === 'partner') {
        statePension = partStatePension;
        dbPension = partDbPension;
        annuity = partAnnuity;
        giltLadder = partGiltLadder;
        taxableFixed = partTaxableFixed;
        taxFreeFixed = partTaxFreeFixed;
        pensionDrawdownTaxable = partTaxableDrawdown;
        pensionDrawdownTaxFree = partTaxFreeDrawdown;
        pensionDrawdownTotal = partPensionDrawdownTotal;
        isaDrawdown = partIsaDrawdown;
        cashDrawdown = partCashDrawdown;
        lifeEventsInc = partLifeEventsInc;
        downsizeInc = partDownsizeInc;
        totalTaxPaid = partTaxPaid;
        netRetirementIncome = partNetTotal;
      }
    }

    let totalGrossRetirementInflows =
      statePension +
      dbPension +
      annuity +
      giltLadder +
      taxableFixed +
      taxFreeFixed +
      pensionDrawdownTotal +
      isaDrawdown +
      cashDrawdown +
      downsizeInc +
      lifeEventsInc +
      transitionWorkPay +
      potTaxDraw;

    if (activeViewMode === 'combined' || !isCouple) {
      netRetirementIncome = Math.max(0, totalGrossRetirementInflows - totalTaxPaid);
    }

    const personMortgageShare = (isCouple && (activeViewMode === 'primary' || activeViewMode === 'partner'))
      ? mortgagePaymentAnnual * 0.5
      : mortgagePaymentAnnual;
    const mortgageAlloc = Math.min(netRetirementIncome, personMortgageShare);
    let spendableAfterMortgage = Math.max(0, netRetirementIncome - mortgageAlloc);

    let rawLifeEventsExpense = (p.lifeEventsExpense || 0) * scale;
    if (activeViewMode === 'primary') rawLifeEventsExpense = (p.primaryLifeEventsExpense !== undefined ? p.primaryLifeEventsExpense * scale : (isCouple ? rawLifeEventsExpense * 0.5 : rawLifeEventsExpense));
    if (activeViewMode === 'partner') rawLifeEventsExpense = (p.partnerLifeEventsExpense !== undefined ? p.partnerLifeEventsExpense * scale : (isCouple ? rawLifeEventsExpense * 0.5 : 0));

    // One-off life events are funded directly from pot capital IN ADDITION TO regular living income drawdown,
    // so add the full capital draw to preserve Essential & Discretionary Living flows alongside Life Events Capital.
    const lifeEventCapitalDraw = Math.max(0, rawLifeEventsExpense);
    if (lifeEventCapitalDraw > 0.5) {
      totalGrossRetirementInflows += lifeEventCapitalDraw;
      netRetirementIncome += lifeEventCapitalDraw;
      spendableAfterMortgage += lifeEventCapitalDraw;
    }

    const lifeEventsExpense = Math.min(spendableAfterMortgage, rawLifeEventsExpense);
    const remainingAfterLifeEvents = Math.max(0, spendableAfterMortgage - lifeEventsExpense);

    const pclsReinvestForView = activeViewMode === 'primary'
      ? priPclsReinvested
      : activeViewMode === 'partner'
        ? partPclsReinvested
        : (priPclsReinvested + partPclsReinvested);
    const netPclsReinvestForView = Math.max(0, pclsReinvestForView - lifeEventsExpense);
    const baseExcessOnly = (p.annualIncomeExcess || 0) * scale;
    const annualExcess = (activeViewMode === 'combined'
      ? baseExcessOnly
      : (isCouple ? (baseExcessOnly * 0.5) : baseExcessOnly)) + downsizeInc + netPclsReinvestForView + transitionH1SavingsForView;
    const reinvestSurplus = Math.min(remainingAfterLifeEvents, annualExcess);
    const availableForLiving = Math.max(0, remainingAfterLifeEvents - reinvestSurplus);

    const essentialLiving = Math.min(availableForLiving, inflatedEssentialTarget);
    const discretionaryLiving = Math.max(0, availableForLiving - essentialLiving);
    const currentPersonName = activeViewMode === 'primary' ? primaryName : activeViewMode === 'partner' ? partnerName : 'Household';

    // Column 0: Gross Retirement Inflows
    if (statePension > 0) {
      nodes.push({
        id: 'state_pension',
        label: isCouple && activeViewMode === 'combined'
          ? 'State Pension (Household)'
          : activeViewMode === 'partner'
            ? `${partnerName} State Pension`
            : isCouple ? `${primaryName} State Pension` : 'UK State Pension',
        sublabel: 'CPI Triple-Lock Guaranteed',
        amount: statePension,
        color: '#8b5cf6',
        category: 'source',
        column: 0,
      });
    }
    if (dbPension > 0) {
      nodes.push({
        id: 'db_pension',
        label: activeViewMode !== 'combined' ? `${currentPersonName} DB Pension` : 'Defined Benefit (DB) Pension',
        sublabel: 'Final/Average Salary Scheme',
        amount: dbPension,
        color: '#0284c7',
        category: 'source',
        column: 0,
      });
    }
    if (annuity > 0) {
      nodes.push({
        id: 'annuity_income',
        label: activeViewMode !== 'combined' ? `${currentPersonName} Annuity` : 'Lifetime Annuity Income',
        sublabel: 'Guaranteed Lifetime Floor',
        amount: annuity,
        color: '#ec4899',
        category: 'source',
        column: 0,
      });
    }
    if (giltLadder > 0) {
      nodes.push({
        id: 'gilt_ladder_income',
        label: activeViewMode !== 'combined' ? `${currentPersonName} Gilt Ladder Maturity` : 'UK Gilt Ladder Maturity',
        sublabel: 'Return of Invested Capital (Gilt Maturity)',
        amount: giltLadder,
        color: '#059669',
        category: 'source',
        column: 0,
      });
    }
    if (taxableFixed > 0) {
      nodes.push({
        id: 'fixed_other_taxable',
        label: activeViewMode !== 'combined' ? `${currentPersonName} Taxable Fixed Income` : 'Taxable Fixed Incomes',
        sublabel: 'Contractual / Rental / Other Taxable',
        amount: taxableFixed,
        color: '#0d9488',
        category: 'source',
        column: 0,
      });
    }
    if (taxFreeFixed > 0) {
      const nomCombTf = p.taxFreeFixedIncomeReceived || 0;
      nodes.push({
        id: 'fixed_other_taxfree',
        label: activeViewMode !== 'combined' ? `${currentPersonName} Reviewable Benefit (Tax-Free)` : 'Reviewable Benefits (Tax-Free)',
        sublabel: scale < 0.999 ? `Tax-Free Benefit (e.g. PIP — £${Math.round(nomCombTf).toLocaleString()} nom.)` : 'Tax-Free Benefit (e.g. PIP — Subject to Review)',
        amount: taxFreeFixed,
        color: '#14b8a6',
        category: 'source',
        column: 0,
      });
    }
    let taxableDrawdown = pensionDrawdownTaxable;
    let taxFreeDrawdown = pensionDrawdownTaxFree;
    if (taxableDrawdown === 0 && taxFreeDrawdown === 0 && pensionDrawdownTotal > 0) {
      taxFreeDrawdown = Math.round(pensionDrawdownTotal * 0.25);
      taxableDrawdown = pensionDrawdownTotal - taxFreeDrawdown;
    }

    if (taxableDrawdown > 0) {
      nodes.push({
        id: 'pension_drawdown_taxable',
        label: activeViewMode !== 'combined' ? `${currentPersonName} Taxable Pension` : 'Taxable Pension / SIPP Drawdown',
        sublabel: 'Subject to UK Income Tax Bands',
        amount: taxableDrawdown,
        color: '#10b981',
        category: 'source',
        column: 0,
      });
    }

    if (taxFreeDrawdown > 0) {
      nodes.push({
        id: 'pension_drawdown_taxfree',
        label: activeViewMode !== 'combined' ? `${currentPersonName} Tax-Free Pension (PCLS)` : 'Tax-Free Pension Drawdown (PCLS / UFPLS)',
        sublabel: '25% Tax-Free Lump Sum (0% Tax)',
        amount: taxFreeDrawdown,
        color: '#34d399',
        category: 'source',
        column: 0,
      });
    }
    if (isaDrawdown > 0) {
      nodes.push({
        id: 'isa_drawdown',
        label: activeViewMode !== 'combined' ? `${currentPersonName} ISA Drawdown` : 'Tax-Free ISA Drawdown',
        sublabel: 'Stocks & Shares / Cash ISA',
        amount: isaDrawdown,
        color: '#6366f1',
        category: 'source',
        column: 0,
      });
    }
    if (cashDrawdown > 0) {
      nodes.push({
        id: 'cash_drawdown',
        label: activeViewMode !== 'combined' ? `${currentPersonName} Cash/GIA Drawdown` : 'Cash & GIA Capital Drawdown',
        sublabel: 'Cash Buffer & Unsheltered Pot',
        amount: cashDrawdown,
        color: '#f59e0b',
        category: 'source',
        column: 0,
      });
    }
    if (lifeEventsInc > 0) {
      nodes.push({
        id: 'life_events_inflow',
        label: 'Life Events & Capital Inflow',
        sublabel: p.decumulationLifeEventsSummary || 'Downsizing, Inheritance, Sale',
        amount: lifeEventsInc,
        color: '#06b6d4',
        category: 'source',
        column: 0,
      });
    }
    if (downsizeInc > 0) {
      nodes.push({
        id: 'downsize_equity',
        label: 'Right-Sizing Equity',
        sublabel: 'Equity released from home',
        amount: downsizeInc,
        color: '#d97706',
        category: 'source',
        column: 0,
      });
    }
    if (potTaxDraw > 0.5) {
      nodes.push({
        id: 'pot_tax_draw',
        label: activeViewMode !== 'combined' ? `${currentPersonName} Savings/GIA Tax Draw` : 'Savings & GIA Tax Draw',
        sublabel: 'Pot-settled savings / GIA tax (from Cash/GIA)',
        amount: potTaxDraw,
        color: '#f97316',
        category: 'source',
        column: 0,
      });
    }
    if (transitionWorkPay > 0) {
      nodes.push({
        id: 'transition_work_pay',
        label: activeViewMode === 'primary' ? `${primaryName} Employment Income (H1)` : 'Employment Income (H1)',
        sublabel: hasSplitYearEmp
          ? `Gross ex-SalSac (Net Pay £${Math.round((p.transitionEmploymentNetPay || 0) * scale).toLocaleString()} + PAYE/NI)`
          : 'Split-year net employment pay funding living spend',
        amount: transitionWorkPay,
        color: '#3b82f6',
        category: 'source',
        column: 0,
      });
    }
    if (lifeEventCapitalDraw > 0.5) {
      nodes.push({
        id: 'life_event_capital_draw',
        label: 'Capital Pot Draw (Life Event)',
        sublabel: p.decumulationLifeEventsSummary || 'Direct pot capital withdrawal',
        amount: lifeEventCapitalDraw,
        color: '#f59e0b',
        category: 'source',
        column: 0,
      });
    }

    // Column 1 Hub: Gross Hub
    nodes.push({
      id: 'gross_retire_hub',
      label: activeViewMode === 'combined' ? 'Total Gross Inflow' : `${currentPersonName} Gross Inflow`,
      sublabel: 'Sum of pensions, annuities & drawdowns',
      amount: totalGrossRetirementInflows,
      color: '#3b82f6',
      category: 'hub',
      column: 1,
    });
    if (statePension > 0) links.push({ sourceId: 'state_pension', targetId: 'gross_retire_hub', amount: statePension, color: '#8b5cf6' });
    if (dbPension > 0) links.push({ sourceId: 'db_pension', targetId: 'gross_retire_hub', amount: dbPension, color: '#0284c7' });
    if (annuity > 0) links.push({ sourceId: 'annuity_income', targetId: 'gross_retire_hub', amount: annuity, color: '#ec4899' });
    if (giltLadder > 0) links.push({ sourceId: 'gilt_ladder_income', targetId: 'gross_retire_hub', amount: giltLadder, color: '#059669' });
    if (taxableFixed > 0) links.push({ sourceId: 'fixed_other_taxable', targetId: 'gross_retire_hub', amount: taxableFixed, color: '#0d9488' });
    if (taxFreeFixed > 0) links.push({ sourceId: 'fixed_other_taxfree', targetId: 'gross_retire_hub', amount: taxFreeFixed, color: '#14b8a6' });
    if (taxableDrawdown > 0) links.push({ sourceId: 'pension_drawdown_taxable', targetId: 'gross_retire_hub', amount: taxableDrawdown, color: '#10b981' });
    if (taxFreeDrawdown > 0) links.push({ sourceId: 'pension_drawdown_taxfree', targetId: 'gross_retire_hub', amount: taxFreeDrawdown, color: '#34d399' });
    if (isaDrawdown > 0) links.push({ sourceId: 'isa_drawdown', targetId: 'gross_retire_hub', amount: isaDrawdown, color: '#6366f1' });
    if (cashDrawdown > 0) links.push({ sourceId: 'cash_drawdown', targetId: 'gross_retire_hub', amount: cashDrawdown, color: '#f59e0b' });
    if (lifeEventsInc > 0) links.push({ sourceId: 'life_events_inflow', targetId: 'gross_retire_hub', amount: lifeEventsInc, color: '#06b6d4' });
    if (downsizeInc > 0) links.push({ sourceId: 'downsize_equity', targetId: 'gross_retire_hub', amount: downsizeInc, color: '#d97706' });
    if (potTaxDraw > 0.5) links.push({ sourceId: 'pot_tax_draw', targetId: 'gross_retire_hub', amount: potTaxDraw, color: '#f97316' });
    if (transitionWorkPay > 0) links.push({ sourceId: 'transition_work_pay', targetId: 'gross_retire_hub', amount: transitionWorkPay, color: '#3b82f6' });
    if (lifeEventCapitalDraw > 0.5) links.push({ sourceId: 'life_event_capital_draw', targetId: 'gross_retire_hub', amount: lifeEventCapitalDraw, color: '#f59e0b' });

    // Column 2: Tax Deductions
    if (totalTaxPaid > 0) {
      nodes.push({
        id: 'tax_deduction',
        label: isCouple && activeViewMode === 'combined' ? 'HMRC Income Tax (Both)' : 'HMRC Income Tax',
        sublabel: `${((totalTaxPaid / Math.max(1, totalGrossRetirementInflows)) * 100).toFixed(1)}% effective tax rate`,
        amount: totalTaxPaid,
        color: '#ef4444',
        category: 'deduction',
        column: 2,
      });
      links.push({ sourceId: 'gross_retire_hub', targetId: 'tax_deduction', amount: totalTaxPaid, color: '#ef4444' });
    }

    // Column 2 Hub: Net Spendable
    nodes.push({
      id: 'net_spendable_hub',
      label: activeViewMode === 'combined' ? 'Net Spendable Income' : `${currentPersonName} Net Spendable`,
      sublabel: 'Post-tax usable retirement cashflow',
      amount: netRetirementIncome,
      color: '#10b981',
      category: 'hub',
      column: 2,
    });
    links.push({ sourceId: 'gross_retire_hub', targetId: 'net_spendable_hub', amount: netRetirementIncome, color: '#10b981' });

    // Column 3 Allocations
    if (mortgageAlloc > 0) {
      nodes.push({
        id: 'retirement_mortgage',
        label: isCouple && activeViewMode !== 'combined' ? 'Mortgage Share Payment' : 'Ongoing Mortgage Payment',
        sublabel: 'Active mortgage term in retirement',
        amount: mortgageAlloc,
        color: '#0ea5e9',
        category: 'allocation',
        column: 3,
      });
      links.push({ sourceId: 'net_spendable_hub', targetId: 'retirement_mortgage', amount: mortgageAlloc, color: '#0ea5e9' });
    }
    if (lifeEventsExpense > 0) {
      nodes.push({
        id: 'life_events_expense',
        label: 'Life Events Capital',
        sublabel: p.decumulationLifeEventsSummary || 'One-off capital expenses',
        amount: lifeEventsExpense,
        color: '#f59e0b',
        category: 'allocation',
        column: 3,
      });
      links.push({ sourceId: 'net_spendable_hub', targetId: 'life_events_expense', amount: lifeEventsExpense, color: '#f59e0b' });
    }
    if (essentialLiving > 0) {
      const isFloorMet = availableForLiving >= inflatedEssentialTarget;
      nodes.push({
        id: 'essential_retirement_spend',
        label: isCouple && activeViewMode !== 'combined' ? 'Essential Living Share' : 'Essential Living Floor',
        sublabel: `Target: ${formatGBP(inflatedEssentialTarget)} (${isFloorMet ? '100% Covered' : `${Math.round((availableForLiving / Math.max(1, inflatedEssentialTarget)) * 100)}% Covered`})`,
        amount: essentialLiving,
        color: '#059669',
        category: 'allocation',
        column: 3,
      });
      links.push({ sourceId: 'net_spendable_hub', targetId: 'essential_retirement_spend', amount: essentialLiving, color: '#059669' });
    }
    if (discretionaryLiving > 0) {
      nodes.push({
        id: 'discretionary_retirement_spend',
        label: isCouple && activeViewMode !== 'combined' ? 'Discretionary Lifestyle Share' : 'Discretionary Lifestyle Spend',
        sublabel: 'Surplus for leisure, dining, travel & gifts',
        amount: discretionaryLiving,
        color: '#ec4899',
        category: 'allocation',
        column: 3,
      });
      links.push({ sourceId: 'net_spendable_hub', targetId: 'discretionary_retirement_spend', amount: discretionaryLiving, color: '#ec4899' });
    }
    if (reinvestSurplus > 0) {
      nodes.push({
        id: 'reinvested_surplus',
        label: 'Re-invested Drawdown Surplus',
        sublabel: 'Surplus re-allocated to ISA / GIA portfolio',
        amount: reinvestSurplus,
        color: '#a855f7',
        category: 'allocation',
        column: 3,
      });
      links.push({ sourceId: 'net_spendable_hub', targetId: 'reinvested_surplus', amount: reinvestSurplus, color: '#a855f7' });
    }

    return {
      age: p.age,
      year: p.year,
      isRetired: true,
      viewMode: activeViewMode,
      totalGross: totalGrossRetirementInflows,
      totalTaxes: totalTaxPaid,
      totalNetIncome: netRetirementIncome,
      totalAllocated: totalGrossRetirementInflows,
      nodes,
      links,
      metrics: {
        taxRateEffective: totalGrossRetirementInflows > 0 ? (totalTaxPaid / totalGrossRetirementInflows) * 100 : 0,
        guaranteedFloor: statePension + dbPension + annuity,
        portfolioDrawdown: pensionDrawdownTotal + isaDrawdown + cashDrawdown + giltLadder,
        netIncome: netRetirementIncome,
        essentialSpend: essentialLiving,
        discretionarySpend: discretionaryLiving,
        reinvestedExcess: reinvestSurplus,
        mortgageSpend: mortgageAlloc,
        shortfall,
      },
    };
  }
}

// Compute 2D coordinate layout for PDF or SVG rendering
export function computeSankeyLayout(
  flowData: CashFlowSankeyData,
  boxWidth: number = 960,
  boxHeight: number = 480,
  paddingX: number = 40,
  paddingY: number = 30,
  nodeWidth: number = 24,
  customMinNodeHeight?: number,
  customGap?: number
): SvgLayoutData | null {
  if (!flowData || flowData.nodes.length === 0) return null;

  // Group nodes by column (0, 1, 2, 3)
  const columns: FlowNode[][] = [[], [], [], []];
  flowData.nodes.forEach((node) => {
    if (columns[node.column]) {
      columns[node.column].push(node);
    }
  });

  const colXPositions = [
    paddingX,
    paddingX + (boxWidth - 2 * paddingX) * 0.30,
    paddingX + (boxWidth - 2 * paddingX) * 0.62,
    boxWidth - paddingX - nodeWidth,
  ];

  // Compute max column total
  const colTotals = columns.map((col) => col.reduce((sum, n) => sum + n.amount, 0));
  const maxColTotal = Math.max(...colTotals, 1);

  const availableHeight = boxHeight - 2 * paddingY;
  const minNodeHeight = customMinNodeHeight ?? Math.max(4, Math.round(boxHeight * 0.035));
  const gap = customGap ?? Math.max(2.5, Math.round(boxHeight * 0.025));

  // Calculate Y positions for nodes in each column
  const nodePositions = new Map<string, { x: number; y: number; width: number; height: number; node: FlowNode }>();

  columns.forEach((col, colIdx) => {
    const colTotal = colTotals[colIdx];
    const gapCount = Math.max(0, col.length - 1);
    const totalGaps = gapCount * gap;
    const usableColHeight = availableHeight - totalGaps;

    let curY = paddingY + Math.max(0, (availableHeight - (usableColHeight * (colTotal / maxColTotal) + totalGaps)) / 2);

    col.forEach((node) => {
      const rawH = colTotal > 0 ? (node.amount / maxColTotal) * usableColHeight : minNodeHeight;
      const nodeH = Math.max(minNodeHeight, rawH);

      nodePositions.set(node.id, {
        x: colXPositions[colIdx],
        y: curY,
        width: nodeWidth,
        height: nodeH,
        node,
      });

      curY += nodeH + gap;
    });
  });

  // Calculate link ribbons with smooth cubic bezier curves
  const sourceOffsets = new Map<string, number>();
  const targetOffsets = new Map<string, number>();

  const linkPaths = flowData.links.map((link, idx) => {
    const srcPos = nodePositions.get(link.sourceId);
    const tgtPos = nodePositions.get(link.targetId);

    if (!srcPos || !tgtPos) return null;

    const srcCurOffset = sourceOffsets.get(link.sourceId) || 0;
    const tgtCurOffset = targetOffsets.get(link.targetId) || 0;

    const linkSrcH = srcPos.node.amount > 0 ? (link.amount / srcPos.node.amount) * srcPos.height : 2;
    const linkTgtH = tgtPos.node.amount > 0 ? (link.amount / tgtPos.node.amount) * tgtPos.height : 2;

    const y0 = srcPos.y + srcCurOffset;
    const y1 = srcPos.y + srcCurOffset + linkSrcH;
    const y2 = tgtPos.y + tgtCurOffset + linkTgtH;
    const y3 = tgtPos.y + tgtCurOffset;

    const x0 = srcPos.x + srcPos.width;
    const x1 = tgtPos.x;

    sourceOffsets.set(link.sourceId, srcCurOffset + linkSrcH);
    targetOffsets.set(link.targetId, tgtCurOffset + linkTgtH);

    const dx = (x1 - x0) * 0.5;

    const pathData = `
      M ${x0} ${y0}
      C ${x0 + dx} ${y0}, ${x1 - dx} ${y3}, ${x1} ${y3}
      L ${x1} ${y2}
      C ${x1 - dx} ${y2}, ${x0 + dx} ${y1}, ${x0} ${y1}
      Z
    `;

    return {
      id: `link-${link.sourceId}-${link.targetId}-${idx}`,
      sourceId: link.sourceId,
      targetId: link.targetId,
      amount: link.amount,
      color: link.color,
      path: pathData,
      sourceName: srcPos.node.label,
      targetName: tgtPos.node.label,
      coords: {
        x0,
        y0,
        x1,
        y3,
        y2,
        y1,
        dx,
      },
    };
  }).filter((item): item is NonNullable<typeof item> => item !== null);

  return {
    width: boxWidth,
    height: boxHeight,
    nodePositions: Array.from(nodePositions.values()),
    linkPaths,
  };
}

// Convert hex color to RGB tuple
export function hexToRgb(hex: string): [number, number, number] {
  let clean = hex.replace('#', '');
  if (clean.length === 3) {
    clean = clean.split('').map((c) => c + c).join('');
  }
  const num = parseInt(clean, 16);
  if (isNaN(num)) return [100, 116, 139];
  return [(num >> 16) & 255, (num >> 8) & 255, num & 255];
}
