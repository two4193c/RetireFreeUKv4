import { UserProfile, InvestmentPots, InvestmentPotType, PotSubAccount, PlannerScenario, PotReturnOverrides, MortgageDebtConfig, InvestmentFeeConfig } from '../types';

export const DEFAULT_PARTNER_POTS: InvestmentPots = {
  // Pension
  workplacePensionBalance: 25000,
  workplacePensionMonthlyEmployee: 0,
  workplacePensionMonthlyEmployeeType: 'percent',
  employerMatchPercentage: 0,
  sippBalance: 10000,
  sippMonthlyContribution: 0,

  // ISA
  stocksAndSharesIsaBalance: 15000,
  stocksAndSharesIsaMonthlyContribution: 0,
  cashIsaBalance: 5000,
  cashIsaMonthlyContribution: 0,
  lisaBalance: 0,
  lisaMonthlyContribution: 0,

  // GIA & Cash
  giaBalance: 0,
  giaMonthlyContribution: 0,
  cashSavingsBalance: 5000,
  cashSavingsMonthlyContribution: 0,
  premiumBondsBalance: 0,
  premiumBondsMonthlyContribution: 0,
};

export const DEFAULT_IHT_SETTINGS = {
  primaryResidenceValue: 450000,
  annualPropertyGrowthPercent: 3.0,
  otherTaxableAssets: 50000,
  includePensionsInEstate: true,
  passMainResidenceToDescendants: true,
  annualGiftingStrategy: 0,
  annualGiftingEnabled: false,
  nonPensionBeneficiary: 'spouse' as const,
  charityGiftingPercent: 0,
  businessReliefAssets: 0,
  businessReliefExemptionPercent: 50,
  businessReliefAimAssets: 0,
  post75BeneficiaryTaxRate: 0.20 as 0.20 | 0.40 | 0.45,
  annualGiftingIsNormalExpenditure: false,
  lifeInsuranceInTrust: 0,
  petGifts: [],
};

export const DEFAULT_CUSTOM_TAX_BANDS = {
  enabled: false,
  personalAllowance: 12570,
  paTaperThreshold: 100000,
  basicRatePercent: 20,
  basicRateThreshold: 37700,
  higherRatePercent: 40,
  higherRateThreshold: 125140,
  additionalRatePercent: 45,

  pensionAnnualAllowance: 60000,
  isaAnnualAllowance: 20000,
  lisaAnnualAllowance: 4000,

  scotStarterRatePercent: 19,
  scotStarterThreshold: 3967,
  scotBasicRatePercent: 20,
  scotBasicThreshold: 16956,
  scotIntermediateRatePercent: 21,
  scotIntermediateThreshold: 31092,
  scotHigherRatePercent: 42,
  scotHigherThreshold: 62430,
  scotAdvancedRatePercent: 45,
  scotAdvancedThreshold: 125140,
  scotTopRatePercent: 48,
};

export const DEFAULT_POT_RETURN_OVERRIDES: PotReturnOverrides = {
  enabled: false,
  workplacePensionReturn: 7.0,
  sippReturn: 7.5,
  stocksAndSharesIsaReturn: 7.5,
  cashIsaReturn: 4.2,
  lisaReturn: 6.5,
  giaReturn: 6.5,
  cashSavingsReturn: 3.5,
};

export const DEFAULT_ASSET_ALLOCATION_SPLIT = {
  enabled: false,
  accumulation: { equity: 80, bond: 15, cash: 5 },
  decumulation: { equity: 40, bond: 50, cash: 10 },
  assetClassReturns: { equityReturn: 8.0, bondReturn: 4.0, cashReturn: 2.0 },
};

export const DEFAULT_MORTGAGE: MortgageDebtConfig = {
  enabled: false,
  propertyName: 'Primary Residence',
  propertyValue: 450000,
  currentBalance: 220000,
  interestRatePercent: 4.5,
  remainingTermYears: 20,
  remainingTermMonths: 0,
  repaymentType: 'repayment',
  regularMonthlyOverpayment: 150,
  lumpSumOverpayments: [],
  payoffAtRetirement: false,
  payoffSourcePot: 'pension_lump_sum',
  deductFromRetirementIncome: true,
};

export const DEFAULT_SINGLE_POT_FEE = {
  platformFeePercent: 0.25,
  fundFeePercent: 0.40,
  advisorFeePercent: 0.00,
};

export const DEFAULT_INVESTMENT_FEES: InvestmentFeeConfig = {
  enabled: false,
  platformFeePercent: 0.25,
  fundFeePercent: 0.40,
  advisorFeePercent: 0.00,
  perPotFeesEnabled: false,
  primaryPots: {
    workplacePension: { platformFeePercent: 0.20, fundFeePercent: 0.20, advisorFeePercent: 0.00 },
    sipp: { platformFeePercent: 0.25, fundFeePercent: 0.40, advisorFeePercent: 0.00 },
    stocksAndSharesIsa: { platformFeePercent: 0.25, fundFeePercent: 0.40, advisorFeePercent: 0.00 },
    cashIsa: { platformFeePercent: 0.00, fundFeePercent: 0.00, advisorFeePercent: 0.00 },
    gia: { platformFeePercent: 0.25, fundFeePercent: 0.40, advisorFeePercent: 0.00 },
  },
  partnerPots: {
    workplacePension: { platformFeePercent: 0.20, fundFeePercent: 0.20, advisorFeePercent: 0.00 },
    sipp: { platformFeePercent: 0.25, fundFeePercent: 0.40, advisorFeePercent: 0.00 },
    stocksAndSharesIsa: { platformFeePercent: 0.25, fundFeePercent: 0.40, advisorFeePercent: 0.00 },
    cashIsa: { platformFeePercent: 0.00, fundFeePercent: 0.00, advisorFeePercent: 0.00 },
    gia: { platformFeePercent: 0.25, fundFeePercent: 0.40, advisorFeePercent: 0.00 },
  },
};

export const DEFAULT_PROFILE: UserProfile = {
  dateOfBirth: '1989-06-15', // Currently ~35 years old
  currentAge: 35,
  targetRetirementAge: 60,
  targetRetirementDate: '2049-06-15',
  targetRetirementInputMode: 'age',
  lifeExpectancyAge: 90,
  statePensionAge: 67,
  includeStatePension: true,
  enableTripleLock: true,
  statePensionAmountAnnual: 12547.6,
  fullStatePensionAmount: 12547.6,
  qualifyingYears: 35, // 2026/27 full new State Pension (£241.30/wk) // 2024/25 full new State Pension
  grossAnnualSalary: 65000,

  // Couple Planning Defaults
  isCouplePlanning: false,
  partnerName: 'Partner',
  partnerDateOfBirth: '1989-06-15',
  partnerCurrentAge: 35,
  partnerTargetRetirementAge: 60,
  partnerTargetRetirementDate: '2049-06-15',
  partnerTargetRetirementInputMode: 'age',
  partnerStatePensionAge: 67,
  partnerIncludeStatePension: true,
  partnerEnableTripleLock: true,
  partnerStatePensionAmountAnnual: 12547.6,
  partnerFullStatePensionAmount: 12547.6,
  partnerQualifyingYears: 35,
  partnerGrossAnnualSalary: 35000,
  partnerPots: DEFAULT_PARTNER_POTS,

  taxRegion: 'england_ni_wales',
  customTaxBands: DEFAULT_CUSTOM_TAX_BANDS,
  pensionContributionMethod: 'salary_sacrifice',
  employerNiPassThroughPercent: 0,
  employerNiRate: 0.15,
  annualAllowanceSchemePays: false,
  partnerAnnualAllowanceSchemePays: false,
  targetRetirementIncomeAnnual: 32000, // in today's money
  essentialRetirementIncomeAnnual: 20800, // Essential spending floor (65% of target)
  essentialFloorInflationLinked: true,
  spendingPhases: {
    enabled: false,
    goGoEndAge: 74,
    goGoIncomeAnnual: 35000,
    slowGoEndAge: 84,
    slowGoIncomeAnnual: 28000,
    noGoIncomeAnnual: 22000,
  },
  expectedInflationRate: 2.5,
  adjustForInflation: true,
  indexTaxBands: true,
  enableSalaryContributionEscalation: false,
  salaryEscalationMode: 'inflation',
  customSalaryEscalationPercent: 2.5,
  expectedInvestmentReturn: 6.5,
  postRetirementReturn: 4.5,
  pclsLumpSumPercent: 25,
  takeLumpSumAtStart: false,
  crystallisationMode: 'ufpls',
  crystallisationTranches: [],
  partnerCrystallisationMode: 'ufpls',
  partnerCrystallisationTranches: [],
  lumpSumTiming: 'access_age',
  lsaProtectionType: 'standard',
  customLsaAllowance: 268275,
  protectedPensionAccessAge: undefined,
  drawdownStrategy: 'isa_first',
  incomeProductOption: 'flexi_drawdown',
  annuityAllocationPercent: 50,
  annuityType: 'inflation_linked_single',
  annuityRatePercent: 4.2,
  annuityDurationOption: 'lifetime',
  annuityDurationUntilAge: 75,
  annuityTranches: [],
  partnerIncomeProductOption: 'flexi_drawdown',
  partnerAnnuityAllocationPercent: 50,
  partnerAnnuityType: 'inflation_linked_single',
  partnerAnnuityRatePercent: 4.2,
  partnerAnnuityDurationOption: 'lifetime',
  partnerAnnuityDurationUntilAge: 75,
  partnerAnnuityTranches: [],
  dbPensions: [],
  fixedIncomeStreams: [],
  oneOffContributions: [],
  decumulationLifeEvents: [],
  ihtSettings: DEFAULT_IHT_SETTINGS,
  potReturnOverrides: DEFAULT_POT_RETURN_OVERRIDES,
  mortgage: DEFAULT_MORTGAGE,
  assetAllocationSplit: DEFAULT_ASSET_ALLOCATION_SPLIT,
  investmentFees: DEFAULT_INVESTMENT_FEES,
  monteCarloParams: {
    numSimulations: 10000,
    accumulationVolatility: 12.0,
    decumulationVolatility: 8.0,
    marketScenario: 'standard',
    stressedReturnDropPercent: 2.0,
    crashDurationYears: 2,
    crashYearDropsPercent: [30, 15],
    useCashBuffer: false,
    cashBufferYears: 2,
  },
};

export const DEFAULT_POTS: InvestmentPots = {
  // Pension
  workplacePensionBalance: 45000,
  workplacePensionMonthlyEmployee: 0,
  workplacePensionMonthlyEmployeeType: 'percent',
  employerMatchPercentage: 0,
  sippBalance: 15000,
  sippMonthlyContribution: 0,

  // ISA
  stocksAndSharesIsaBalance: 25000,
  stocksAndSharesIsaMonthlyContribution: 0,
  cashIsaBalance: 8000,
  cashIsaMonthlyContribution: 0,
  lisaBalance: 4000,
  lisaMonthlyContribution: 0,

  // GIA & Cash
  giaBalance: 0,
  giaMonthlyContribution: 0,
  cashSavingsBalance: 12000,
  cashSavingsMonthlyContribution: 0,
};

export const PRESET_SCENARIOS: PlannerScenario[] = [
  {
    id: 'preset_standard',
    name: 'Balanced Mid-Career (£65k Salary)',
    updatedAt: new Date().toISOString(),
    profile: sanitizeProfile(),
    pots: { ...DEFAULT_POTS },
  },
  {
    id: 'preset_tax_trap',
    name: 'High Earner (£115k Tax Trap Escape)',
    updatedAt: new Date().toISOString(),
    profile: sanitizeProfile({
      dateOfBirth: '1982-03-20',
      currentAge: 42,
      targetRetirementAge: 57,
      grossAnnualSalary: 115000,
      pensionContributionMethod: 'salary_sacrifice',
      targetRetirementIncomeAnnual: 48000,
      lsaProtectionType: 'standard',
    }),
    pots: {
      ...DEFAULT_POTS,
      workplacePensionBalance: 120000,
      workplacePensionMonthlyEmployee: 0,
      employerMatchPercentage: 0,
      sippBalance: 35000,
      sippMonthlyContribution: 0,
      stocksAndSharesIsaBalance: 65000,
      stocksAndSharesIsaMonthlyContribution: 0,
      cashSavingsBalance: 25000,
    },
  },
  {
    id: 'preset_young_starter',
    name: 'Early Career Starter (£38k Salary)',
    updatedAt: new Date().toISOString(),
    profile: sanitizeProfile({
      dateOfBirth: '1998-11-10',
      currentAge: 26,
      targetRetirementAge: 62,
      grossAnnualSalary: 38000,
      targetRetirementIncomeAnnual: 26000,
    }),
    pots: {
      ...DEFAULT_POTS,
      workplacePensionBalance: 12000,
      workplacePensionMonthlyEmployee: 0,
      employerMatchPercentage: 0,
      sippBalance: 0,
      sippMonthlyContribution: 0,
      stocksAndSharesIsaBalance: 8000,
      stocksAndSharesIsaMonthlyContribution: 0,
      cashIsaBalance: 3000,
      cashIsaMonthlyContribution: 0,
      lisaBalance: 4000,
      lisaMonthlyContribution: 0,
      cashSavingsBalance: 6000,
    },
  },
];

function deepCloneDefaultProfile(overrides?: Partial<UserProfile>): UserProfile {
  return sanitizeProfile(overrides);
}

export const POT_TYPE_TO_BALANCE_FIELD: Record<InvestmentPotType, keyof InvestmentPots> = {
  workplace_pension: 'workplacePensionBalance',
  sipp: 'sippBalance',
  stocks_and_shares_isa: 'stocksAndSharesIsaBalance',
  cash_isa: 'cashIsaBalance',
  lisa: 'lisaBalance',
  gia: 'giaBalance',
  cash_savings: 'cashSavingsBalance',
  premium_bonds: 'premiumBondsBalance',
};

export function syncPotTotalsFromSubAccounts(pots: InvestmentPots): InvestmentPots {
  if (!Array.isArray(pots.subAccounts) || pots.subAccounts.length === 0) {
    const { subAccounts: _omit, ...rest } = pots;
    return rest;
  }
  const next: InvestmentPots = { ...pots };
  const grouped = new Map<InvestmentPotType, number>();
  for (const sub of pots.subAccounts) {
    if (!sub || !(sub.potType in POT_TYPE_TO_BALANCE_FIELD)) continue;
    const bal = Number.isFinite(Number(sub.balance)) ? Math.max(0, Number(sub.balance)) : 0;
    grouped.set(sub.potType, (grouped.get(sub.potType) || 0) + bal);
  }
  grouped.forEach((total, potType) => {
    const field = POT_TYPE_TO_BALANCE_FIELD[potType];
    const clamped = potType === 'premium_bonds' ? Math.min(50000, total) : total;
    (next as unknown as Record<string, unknown>)[field] = clamped;
  });
  return next;
}

export function getPotTotals(pots: Partial<InvestmentPots> | undefined): {
  pension: number;
  isa: number;
  cashGia: number;
  total: number;
} {
  if (!pots) return { pension: 0, isa: 0, cashGia: 0, total: 0 };
  const pension = (pots.workplacePensionBalance || 0) + (pots.sippBalance || 0);
  const isa = (pots.stocksAndSharesIsaBalance || 0) + (pots.cashIsaBalance || 0) + (pots.lisaBalance || 0);
  const cashGia = (pots.giaBalance || 0) + (pots.cashSavingsBalance || 0) + (pots.premiumBondsBalance || 0);
  return {
    pension,
    isa,
    cashGia,
    total: pension + isa + cashGia,
  };
}

export function sanitizePots(
  pots?: Partial<InvestmentPots> | null,
  defaultFallback: InvestmentPots = DEFAULT_POTS
): InvestmentPots {
  if (!pots || typeof pots !== 'object') return { ...defaultFallback };
  const safeNum = (val: unknown, fb: number): number => {
    const raw = val ?? fb;
    const n = Number(raw);
    return Number.isFinite(n) ? n : 0;
  };
  const sippType = pots.sippContributionType ?? defaultFallback.sippContributionType;
  const rawSubs = Array.isArray(pots.subAccounts)
    ? pots.subAccounts
        .filter((s): s is PotSubAccount => Boolean(s && typeof s === 'object' && s.potType in POT_TYPE_TO_BALANCE_FIELD))
        .map((s, idx) => ({
          id: typeof s.id === 'string' && s.id.trim() ? s.id : `sub_${s.potType}_${idx}`,
          potType: s.potType,
          name: typeof s.name === 'string' && s.name.trim() ? s.name : `Account ${idx + 1}`,
          balance: Math.max(0, safeNum(s.balance, 0)),
        }))
    : undefined;

  const basePots: InvestmentPots = {
    workplacePensionBalance: safeNum(pots.workplacePensionBalance, defaultFallback.workplacePensionBalance),
    workplacePensionMonthlyEmployee: safeNum(pots.workplacePensionMonthlyEmployee, defaultFallback.workplacePensionMonthlyEmployee),
    workplacePensionMonthlyEmployeeType: pots.workplacePensionMonthlyEmployeeType || defaultFallback.workplacePensionMonthlyEmployeeType || 'percent',
    employerMatchPercentage: safeNum(pots.employerMatchPercentage, defaultFallback.employerMatchPercentage),
    sippBalance: safeNum(pots.sippBalance, defaultFallback.sippBalance),
    sippMonthlyContribution: safeNum(pots.sippMonthlyContribution, defaultFallback.sippMonthlyContribution),
    ...(sippType ? { sippContributionType: sippType } : {}),
    stocksAndSharesIsaBalance: safeNum(pots.stocksAndSharesIsaBalance, defaultFallback.stocksAndSharesIsaBalance),
    stocksAndSharesIsaMonthlyContribution: safeNum(pots.stocksAndSharesIsaMonthlyContribution, defaultFallback.stocksAndSharesIsaMonthlyContribution),
    cashIsaBalance: safeNum(pots.cashIsaBalance, defaultFallback.cashIsaBalance),
    cashIsaMonthlyContribution: safeNum(pots.cashIsaMonthlyContribution, defaultFallback.cashIsaMonthlyContribution),
    lisaBalance: safeNum(pots.lisaBalance, defaultFallback.lisaBalance),
    lisaMonthlyContribution: safeNum(pots.lisaMonthlyContribution, defaultFallback.lisaMonthlyContribution),
    giaBalance: safeNum(pots.giaBalance, defaultFallback.giaBalance),
    giaMonthlyContribution: safeNum(pots.giaMonthlyContribution, defaultFallback.giaMonthlyContribution),
    cashSavingsBalance: safeNum(pots.cashSavingsBalance, defaultFallback.cashSavingsBalance),
    cashSavingsMonthlyContribution: safeNum(pots.cashSavingsMonthlyContribution, defaultFallback.cashSavingsMonthlyContribution),
    premiumBondsBalance: safeNum(pots.premiumBondsBalance, defaultFallback.premiumBondsBalance ?? 0),
    premiumBondsMonthlyContribution: safeNum(pots.premiumBondsMonthlyContribution, defaultFallback.premiumBondsMonthlyContribution ?? 0),
    ...(rawSubs && rawSubs.length > 0 ? { subAccounts: rawSubs } : {}),
  };
  return syncPotTotalsFromSubAccounts(basePots);
}

export function sanitizeProfile(profile?: Partial<UserProfile> | null): UserProfile {
  const base = { ...DEFAULT_PROFILE, ...(profile || {}) };

  // Migrate legacy partnerRetirementAge -> partnerTargetRetirementAge
  const partnerTargetRetirementAge =
    profile?.partnerTargetRetirementAge ??
    profile?.partnerRetirementAge ??
    DEFAULT_PROFILE.partnerTargetRetirementAge;

  // Calculate State Pension dynamically from qualifying years (max 35 years = £12,547.60, min 10 years required)
  const fullSpPrimary = base.fullStatePensionAmount ?? 12547.60;
  const qYears = base.qualifyingYears ?? 35;
  const computedSp = qYears >= 10 ? Math.round((Math.min(35, Math.max(0, qYears)) / 35) * fullSpPrimary * 100) / 100 : 0;

  const fullSpPartner = base.partnerFullStatePensionAmount ?? 12547.60;
  const partnerQYears = base.partnerQualifyingYears ?? 35;
  const computedPartnerSp = partnerQYears >= 10 ? Math.round((Math.min(35, Math.max(0, partnerQYears)) / 35) * fullSpPartner * 100) / 100 : 0;

  const tripleLockVal = base.enableTripleLock ?? true;
  const safeCurrentAge = Number.isFinite(Number(base.currentAge)) ? Number(base.currentAge) : DEFAULT_PROFILE.currentAge;
  const rawLifeExp = Number.isFinite(Number(base.lifeExpectancyAge)) ? Number(base.lifeExpectancyAge) : (DEFAULT_PROFILE.lifeExpectancyAge ?? 95);
  const clampedLifeExpectancyAge = Math.max(safeCurrentAge + 1, Math.min(115, rawLifeExp));

  const rawMcSims =
    base.monteCarloParams?.numSimulations && base.monteCarloParams.numSimulations !== 500
      ? Number(base.monteCarloParams.numSimulations)
      : (DEFAULT_PROFILE.monteCarloParams?.numSimulations ?? 10000);
  const clampedMcSims = Number.isFinite(rawMcSims)
    ? Math.max(100, Math.min(25000, Math.round(rawMcSims)))
    : 10000;

  return {
    ...base,
    lifeExpectancyAge: clampedLifeExpectancyAge,
    partnerTargetRetirementAge,
    enableTripleLock: tripleLockVal,
    partnerEnableTripleLock: base.partnerEnableTripleLock ?? tripleLockVal,
    qualifyingYears: qYears,
    fullStatePensionAmount: fullSpPrimary,
    statePensionAmountAnnual: qYears < 10 ? 0 : (profile?.statePensionAmountAnnual !== undefined ? profile.statePensionAmountAnnual : computedSp),
    partnerQualifyingYears: partnerQYears,
    partnerFullStatePensionAmount: fullSpPartner,
    partnerStatePensionAmountAnnual: partnerQYears < 10 ? 0 : (profile?.partnerStatePensionAmountAnnual !== undefined ? profile.partnerStatePensionAmountAnnual : computedPartnerSp),
    partnerPots: sanitizePots(base.partnerPots, DEFAULT_PARTNER_POTS),
    partnerWorkplacePensionBalance: base.partnerWorkplacePensionBalance ?? (base.partnerPots?.workplacePensionBalance ?? 0),
    partnerSippBalance: base.partnerSippBalance ?? (base.partnerPots?.sippBalance ?? 0),
    partnerIsaBalance: base.partnerIsaBalance ?? (base.partnerPots?.stocksAndSharesIsaBalance ?? 0),
    essentialRetirementIncomeAnnual: base.essentialRetirementIncomeAnnual !== undefined && base.essentialRetirementIncomeAnnual !== null && !isNaN(base.essentialRetirementIncomeAnnual)
      ? base.essentialRetirementIncomeAnnual
      : Math.round(((base.targetRetirementIncomeAnnual || 0) * 0.65) / 500) * 500,
    essentialFloorInflationLinked: base.essentialFloorInflationLinked !== false,
    customTaxBands: {
      ...DEFAULT_CUSTOM_TAX_BANDS,
      ...(base.customTaxBands || {}),
    },
    spendingPhases: base.spendingPhases
      ? {
          ...DEFAULT_PROFILE.spendingPhases,
          ...base.spendingPhases,
          customRanges: Array.isArray(base.spendingPhases.customRanges)
            ? base.spendingPhases.customRanges.map((r) => ({ ...r }))
            : undefined,
        }
      : { ...DEFAULT_PROFILE.spendingPhases! },
    hasProtectedPensionAge55: base.hasProtectedPensionAge55 !== undefined ? Boolean(base.hasProtectedPensionAge55) : undefined,
    partnerHasProtectedPensionAge55: base.partnerHasProtectedPensionAge55 !== undefined ? Boolean(base.partnerHasProtectedPensionAge55) : undefined,
    ihtSettings: {
      ...DEFAULT_IHT_SETTINGS,
      ...(base.ihtSettings || {}),
      businessReliefAimAssets: Math.max(0, Number.isFinite(Number(base.ihtSettings?.businessReliefAimAssets)) ? Number(base.ihtSettings?.businessReliefAimAssets) : 0),
      post75BeneficiaryTaxRate: ([0.20, 0.40, 0.45] as const).includes(Number(base.ihtSettings?.post75BeneficiaryTaxRate) as 0.20 | 0.40 | 0.45)
        ? (Number(base.ihtSettings?.post75BeneficiaryTaxRate) as 0.20 | 0.40 | 0.45)
        : 0.20,
      annualGiftingIsNormalExpenditure: Boolean(base.ihtSettings?.annualGiftingIsNormalExpenditure),
      petGifts: Array.isArray(base.ihtSettings?.petGifts)
        ? base.ihtSettings.petGifts.map((g) => ({ ...g, isJointGift: Boolean(g.isJointGift) }))
        : [],
    },
    potReturnOverrides: {
      ...DEFAULT_POT_RETURN_OVERRIDES,
      ...(base.potReturnOverrides || {}),
    },
    assetAllocationSplit: {
      ...DEFAULT_ASSET_ALLOCATION_SPLIT,
      ...(base.assetAllocationSplit || {}),
      accumulation: {
        ...DEFAULT_ASSET_ALLOCATION_SPLIT.accumulation,
        ...(base.assetAllocationSplit?.accumulation || {}),
      },
      decumulation: {
        ...DEFAULT_ASSET_ALLOCATION_SPLIT.decumulation,
        ...(base.assetAllocationSplit?.decumulation || {}),
      },
      assetClassReturns: {
        ...DEFAULT_ASSET_ALLOCATION_SPLIT.assetClassReturns,
        ...(base.assetAllocationSplit?.assetClassReturns || {}),
      },
    },
    investmentFees: {
      ...DEFAULT_INVESTMENT_FEES,
      ...(base.investmentFees || {}),
      primaryPots: {
        ...DEFAULT_INVESTMENT_FEES.primaryPots,
        ...(base.investmentFees?.primaryPots || {}),
      },
      partnerPots: {
        ...DEFAULT_INVESTMENT_FEES.partnerPots,
        ...(base.investmentFees?.partnerPots || {}),
      },
    },
    dbPensions: Array.isArray(base.dbPensions) ? base.dbPensions.map((d) => ({ ...d })) : [],
    fixedIncomeStreams: Array.isArray(base.fixedIncomeStreams) ? base.fixedIncomeStreams.map((f) => ({ ...f })) : [],
    oneOffContributions: Array.isArray(base.oneOffContributions) ? base.oneOffContributions.map((c) => ({ ...c })) : [],
    potTransfers: Array.isArray(base.potTransfers) ? base.potTransfers.map((t) => ({ ...t })) : undefined,
    decumulationLifeEvents: Array.isArray(base.decumulationLifeEvents) ? base.decumulationLifeEvents.map((e) => ({ ...e })) : [],
    crystallisationTranches: Array.isArray(base.crystallisationTranches) ? base.crystallisationTranches.map((t) => ({ ...t })) : [],
    partnerCrystallisationTranches: Array.isArray(base.partnerCrystallisationTranches) ? base.partnerCrystallisationTranches.map((t) => ({ ...t })) : [],
    annuityTranches: Array.isArray(base.annuityTranches) ? base.annuityTranches.map((t) => ({ ...t })) : [],
    partnerAnnuityTranches: Array.isArray(base.partnerAnnuityTranches) ? base.partnerAnnuityTranches.map((t) => ({ ...t })) : [],
    mortgage: {
      ...DEFAULT_MORTGAGE,
      ...(base.mortgage || {}),
      lumpSumOverpayments: Array.isArray(base.mortgage?.lumpSumOverpayments) ? base.mortgage.lumpSumOverpayments.map((ls) => ({ ...ls })) : [],
    },
    monteCarloParams: {
      ...DEFAULT_PROFILE.monteCarloParams,
      ...(base.monteCarloParams || {}),
      numSimulations: clampedMcSims,
      crashYearDropsPercent: Array.isArray(base.monteCarloParams?.crashYearDropsPercent)
        ? [...base.monteCarloParams.crashYearDropsPercent]
        : [...(DEFAULT_PROFILE.monteCarloParams?.crashYearDropsPercent || [30, 15])],
    },
    dynamicSpendingRules: base.dynamicSpendingRules
      ? {
          ...base.dynamicSpendingRules,
          enabled: base.dynamicSpendingRules.enabled ?? false,
          capitalPreservationThresholdPercent: base.dynamicSpendingRules.capitalPreservationThresholdPercent ?? 20,
          capitalPreservationCutPercent: base.dynamicSpendingRules.capitalPreservationCutPercent ?? 10,
          prosperityThresholdPercent: base.dynamicSpendingRules.prosperityThresholdPercent ?? 20,
          prosperityIncreasePercent: base.dynamicSpendingRules.prosperityIncreasePercent ?? 10,
          skipInflationOnNegativeReturn: base.dynamicSpendingRules.skipInflationOnNegativeReturn ?? true,
          ...(base.dynamicSpendingRules.minSafeWithdrawalRateFloorPercent !== undefined
            ? {
                minSafeWithdrawalRateFloorPercent: Math.min(
                  15,
                  Math.max(0, Number.isFinite(Number(base.dynamicSpendingRules.minSafeWithdrawalRateFloorPercent)) ? Number(base.dynamicSpendingRules.minSafeWithdrawalRateFloorPercent) : 0)
                ),
              }
            : {}),
        }
      : undefined,
  };
}


export const ZERO_POTS: InvestmentPots = {
  workplacePensionBalance: 0,
  workplacePensionMonthlyEmployee: 0,
  workplacePensionMonthlyEmployeeType: 'percent',
  employerMatchPercentage: 0,
  sippBalance: 0,
  sippMonthlyContribution: 0,
  stocksAndSharesIsaBalance: 0,
  stocksAndSharesIsaMonthlyContribution: 0,
  cashIsaBalance: 0,
  cashIsaMonthlyContribution: 0,
  lisaBalance: 0,
  lisaMonthlyContribution: 0,
  giaBalance: 0,
  giaMonthlyContribution: 0,
  cashSavingsBalance: 0,
  cashSavingsMonthlyContribution: 0,
  premiumBondsBalance: 0,
  premiumBondsMonthlyContribution: 0,
};

export function createBlankScenario(id: string, name: string): PlannerScenario {
  return {
    id,
    name,
    updatedAt: new Date().toISOString(),
    profile: sanitizeProfile({
      grossAnnualSalary: 0,
      targetRetirementIncomeAnnual: 0,
      essentialRetirementIncomeAnnual: 0,
      qualifyingYears: 0,
      statePensionAmountAnnual: 0,
      partnerGrossAnnualSalary: 0,
      partnerQualifyingYears: 0,
      partnerStatePensionAmountAnnual: 0,
      partnerPots: { ...ZERO_POTS },
      partnerWorkplacePensionBalance: 0,
      partnerSippBalance: 0,
      partnerIsaBalance: 0,
      dbPensions: [],
      fixedIncomeStreams: [],
      oneOffContributions: [],
      potTransfers: [],
      mortgage: {
        ...DEFAULT_MORTGAGE,
        enabled: false,
        currentBalance: 0,
        regularMonthlyOverpayment: 0,
        lumpSumOverpayments: [],
      },
      ihtSettings: {
        ...DEFAULT_IHT_SETTINGS,
        otherTaxableAssets: 0,
        annualGiftingStrategy: 0,
        businessReliefAssets: 0,
        lifeInsuranceInTrust: 0,
        petGifts: [],
      },
    }),
    pots: { ...ZERO_POTS },
  };
}














