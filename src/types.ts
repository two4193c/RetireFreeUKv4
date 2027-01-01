export type UKTaxRegion = 'england_ni_wales' | 'scotland';

export type AppMode = 'basic' | 'advanced' | 'studio';

export type ContributionMethod = 'salary_sacrifice' | 'relief_at_source' | 'net_pay';

export type LsaProtectionType =
  | 'standard'
  | 'fixed_2014'
  | 'fixed_2016'
  | 'individual_2014'
  | 'individual_2016'
  | 'custom';

export type IncomeProductOption = 'flexi_drawdown' | 'annuity' | 'hybrid';

export type AnnuityType =
  | 'level_single'
  | 'inflation_linked_single'
  | 'level_joint'
  | 'inflation_linked_joint'
  | 'fixed_increase_single_3'
  | 'fixed_increase_single_5'
  | 'fixed_increase_joint_3'
  | 'fixed_increase_joint_5';

export type AnnuityDurationOption = 'lifetime' | 'until_age';

export type GiltFundingSource = 'gia' | 'isa' | 'cash' | 'pension' | 'blended';
export type GiltLadderFundingSource = GiltFundingSource;
export type GiltSelectionType = 'low_coupon' | 'benchmark' | 'custom';
export type GiltTaxBracket = 'auto' | 'basic' | 'higher' | 'additional';

export interface GiltLadderRung {
  year: number;
  age: number;
  giltName: string;
  isin?: string;
  maturityDate: string;
  couponPercent: number;
  cleanPrice: number;
  nominalRequired: number;
  purchaseCost: number;
  redemptionValue: number;
  maturingPrincipal?: number;
  grossCouponIncome: number;
  netCouponIncome: number;
  annualCouponCashflow?: number;
  futureCouponsReceived?: number;
  totalNetPayout: number;
  taxFreeGain: number;
  taxFreeCapitalGain?: number;
  taxPaid: number;
}

export interface GiltLadderSummary {
  totalUpfrontCost: number;
  totalNominal: number;
  totalGuaranteedPayout: number;
  totalPayoutDelivered?: number;
  totalTaxFreeGain: number;
  totalTaxFreeCapitalGains?: number;
  totalTaxPaid: number;
  taxSavedVsCash: number;
  blendedNetYieldPercent: number;
  effectiveAnnualYieldPercent?: number;
  equivalentGrossYieldPercent: number;
  durationYears: number;
  isFundingSufficient?: boolean;
  rungs: GiltLadderRung[];
}

export interface GiltLadderConfig {
  enabled: boolean;
  owner?: ItemOwner; // 'primary' | 'partner'
  purchaseAge?: number;
  startAge?: number;
  endAge?: number;
  durationYears?: number;
  targetAnnualIncome: number; // £/year net income required
  fundingSource: GiltFundingSource;
  giltType?: GiltSelectionType;
  strategyMode?: 'low_coupon_cgt' | 'benchmark_yield' | 'custom_yield';
  customYieldPercent?: number; // e.g. 4.3%
  taxBracketOverride?: GiltTaxBracket;
  inflationLinked?: boolean;
  inflationAdjusted?: boolean;
  rungs?: GiltLadderRung[];
}

export type ExcessReinvestOption =
  | 'none'
  | 'cash'
  | 'isa'
  | 'stocks_and_shares_isa'
  | 'cash_isa'
  | 'gia'
  | 'cash_savings'
  | 'premium_bonds';

export interface AnnuityTranche {
  id: string;
  name?: string;
  owner?: ItemOwner; // 'primary' | 'partner'
  purchaseAge: number; // Age when annuity is bought (e.g. 60, 65, 70)
  allocationPercent: number; // % of remaining pension pot at purchase age
  annuityRatePercent: number; // e.g. 6.0%
  annuityType: AnnuityType;
  durationOption: AnnuityDurationOption; // 'lifetime' or 'until_age'
  durationUntilAge?: number; // e.g. 75
  enabled: boolean;
}

export type ItemOwner = 'primary' | 'partner';

export interface FixedIncomeStream {
  id: string;
  name: string;
  owner?: ItemOwner; // 'primary' | 'partner'
  type: 'taxable' | 'tax_free'; // taxable (e.g. rental/consulting) vs tax-free (e.g. PIP/disability)
  annualAmount: number; // £/year at start age
  startAge: number;
  endAge?: number; // Optional end age (e.g. age 75 or ongoing if empty/undefined)
  inflationLinked: boolean;
  enabled: boolean;
}

export type DbDurationOption = 'lifetime' | 'until_age';

export type DbPensionTargetPot = 'cash_savings' | 'premium_bonds' | 'cash_isa' | 'stocks_and_shares_isa' | 'gia' | 'lisa' | 'spend_clear_debt';

export type LumpSumTargetPot = 'stocks_and_shares_isa' | 'cash_isa' | 'cash_savings' | 'premium_bonds' | 'gia' | 'spend_clear_debt' | 'split';

export type CrystallisationMode = 'upfront' | 'ufpls' | 'phased_tranches';

export interface CrystallisationTranche {
  id: string;
  name?: string; // e.g. "Tranche 1 (Age 58)"
  owner?: ItemOwner; // 'primary' | 'partner'
  age: number; // Age when crystallisation occurs (e.g. 58, or start age if recurring)
  amount: number; // Gross amount crystallised (£) e.g. 100,000
  pclsPercent?: number; // % taken as tax-free cash (default 25%)
  targetPot?: LumpSumTargetPot; // Where the 25% tax-free goes (e.g. 'stocks_and_shares_isa', 'cash_savings', 'spend_clear_debt')
  splits?: LumpSumSplit[];
  enabled: boolean;
  frequency?: 'one_off' | 'recurring'; // 'one_off' (single year) or 'recurring' (annually between age and endAge)
  endAge?: number; // Optional ending age for recurring crystallisation tranches
}

export interface LumpSumSplit {
  id: string;
  pot: 'stocks_and_shares_isa' | 'cash_isa' | 'partner_stocks_and_shares_isa' | 'partner_cash_isa' | 'cash_savings' | 'premium_bonds' | 'gia' | 'spend_clear_debt';
  mode: 'percentage' | 'amount';
  value: number;
}

export interface DbPension {
  id: string;
  name: string;
  owner?: ItemOwner; // 'primary' | 'partner'
  startAge: number;
  durationOption?: DbDurationOption; // 'lifetime' (default) or 'until_age'
  endAge?: number; // Optional age when DB pension stops (if until_age selected)
  annualIncome: number; // £/year at start age
  taxFreeLumpSum: number; // £ tax-free cash paid at start age
  targetPot?: DbPensionTargetPot;
  inflationLinked: boolean;
  enabled: boolean;
}

export type InvestmentPotType = 
  | 'workplace_pension'
  | 'sipp'
  | 'stocks_and_shares_isa'
  | 'cash_isa'
  | 'lisa'
  | 'gia'
  | 'cash_savings'
  | 'premium_bonds';

export type ContributionFrequency = 'one_off' | 'regular_monthly';

export type SippContributionType = 'net' | 'gross' | 'employer';

export interface OneOffContribution {
  id: string;
  name: string; // e.g. "Workplace Pension", "SIPP Monthly", "Workplace Bonus", "Property Sale"
  owner?: ItemOwner; // 'primary' | 'partner'
  targetPot: InvestmentPotType;
  frequency?: ContributionFrequency; // 'one_off' (default) | 'regular_monthly'
  grossAmount: number; // Gross lump sum (£) or monthly amount (£/mo)
  date?: string; // Target date for one-off (e.g. '2028-06-15' or YYYY-MM-DD)
  
  // For Regular Monthly Contributions:
  startAge?: number; // e.g. 30
  endAge?: number;   // e.g. 60
  
  // For Workplace Pension Contributions (% vs £):
  workplaceContributionType?: 'percent' | 'fixed'; // 'percent' (default) or 'fixed' (£)
  employeePercent?: number; // e.g. 5 (%)
  employerPercent?: number; // e.g. 3 (%)
  employeeMonthlyAmount?: number; // e.g. £250
  employerMonthlyAmount?: number; // e.g. £150
  
  // For SIPP Pension Contributions:
  // 'net' (personal out-of-pocket + 25% RAS relief), 'gross' (personal gross incl. 20% RAS relief),
  // or 'employer' (Ltd Company / Employer direct gross: 0% personal RAS relief, exempt from 100% salary cap, counts toward £60k AA)
  sippContributionType?: SippContributionType;

  inflationLinked?: boolean;
  enabled: boolean;
  description?: string;
}

export type NonPensionPotType = InvestmentPotType;

export type DestinationPotType = InvestmentPotType;

export interface PotTransfer {
  id: string;
  name: string;
  owner?: ItemOwner; // 'primary' | 'partner' (Source pot owner)
  sourcePot: NonPensionPotType;
  destinationOwner?: ItemOwner; // 'primary' | 'partner' (Destination pot owner)
  destinationPot: DestinationPotType;
  amount: number; // £ transfer amount
  transferDate?: string; // Target date e.g. '2028-04-06' or YYYY-MM-DD / year '2028'
  transferAge?: number; // Target age for transfer e.g. 50
  enabled: boolean;
  description?: string;
}

export type DashboardTab = 'plan_management' | 'inputs' | 'accumulation_review' | 'strategy' | 'strategy_analysis' | 'projections' | 'risk' | 'estate' | 'overview' | 'output' | 'compare' | 'mortgage' | 'advanced_settings' | 'documentation';

export type LifeEventType = 'income' | 'expense';

export type LifeEventPotTarget = 'cash_savings' | 'premium_bonds' | 'stocks_and_shares_isa' | 'cash_isa' | 'sipp' | 'gia' | 'lisa' | 'isa';

export interface DecumulationLifeEvent {
  id: string;
  name: string; // e.g. "Property Downsizing Lump Sum", "Inheritance Received", "World Tour Trip", "New Car Purchase", "Home Renovation", "Gift to Children"
  owner?: ItemOwner; // 'primary' | 'partner'
  type: LifeEventType; // 'income' (+ cash added to pot) | 'expense' (- cash drawn from pot)
  amount: number; // £ in today's money
  age: number; // Age when event occurs (e.g. 68)
  targetPot?: LifeEventPotTarget; // Target pot for incoming cash or source pot to draw from
  inflationLinked?: boolean; // Scales with CPI inflation to target age (default true)
  enabled: boolean;
  description?: string;
  allowWaterfall?: boolean; // If true, allows drawing remaining shortfall from other liquid pots if target pot is exhausted
}

export type InvestmentContribution = OneOffContribution;

export interface SpendingAgeRange {
  id: string;
  name: string; // e.g. "Early Active Retirement", "Mortgage Paid Off", "Late Care / No-Go"
  startAge: number;
  endAge?: number; // undefined or null for ongoing (e.g. 85+)
  annualTargetIncome: number; // £/year in today's money
  essentialIncomeFloor?: number; // £/year in today's money for essential floor in this stage
  description?: string;
}

export interface SpendingPhasesConfig {
  enabled: boolean;
  // Legacy 3-phase fields for backward compatibility
  goGoEndAge?: number;
  goGoIncomeAnnual?: number;
  slowGoEndAge?: number;
  slowGoIncomeAnnual?: number;
  noGoIncomeAnnual?: number;

  // Flexible custom age ranges
  customRanges?: SpendingAgeRange[];
}

export interface ProtectedCashBufferRange {
  id: string;
  name: string;
  startAge: number;
  endAge?: number; // undefined or null for ongoing (e.g. 85+)
  amount: number; // £ reserve in Cash Savings (today's money if inflationLinked !== false)
  inflationLinked?: boolean;
}

export interface ProtectedCashBufferConfig {
  enabled: boolean;
  ranges: ProtectedCashBufferRange[];
}

export type CoupleMaxSpendScope = 'couple' | 'primary' | 'partner';

export interface MaximizedSpendConfig {
  enabled: boolean;
  coupleScope?: CoupleMaxSpendScope;
  targetAnnualIncome: number;
  bridgeAnnualIncome?: number;
  spendingPattern?: 'uniform' | 'proportional_phases' | 'front_loaded';
  targetEndAge?: number;
  targetLegacyBuffer?: number;
  spendingPhases?: SpendingPhasesConfig;
  phaseIncomes?: {
    goGoIncome?: number;
    slowGoIncome?: number;
    noGoIncome?: number;
  };
  baselineTargetAnnualIncome?: number;
  baselineSpendingPhases?: SpendingPhasesConfig;
  baselineDrawdownOptions?: {
    incomeProductOption?: IncomeProductOption;
    annuityAllocationPercent?: number;
    annuityPurchaseAge?: number;
    annuityRatePercent?: number;
    annuityType?: AnnuityType;
    annuityDurationOption?: AnnuityDurationOption;
    annuityDurationUntilAge?: number;
    reinvestExcessDrawdown?: boolean;
    actualSpendingTargetAnnual?: number;
    annuityExcessReinvestOption?: ExcessReinvestOption;
    reinvestDestinationPot?: 'isa' | 'gia' | 'cash';
  };
  reinvestExcessDrawdown?: boolean;
  actualSpendingTargetAnnual?: number;
  reinvestDestinationPot?: 'isa' | 'gia' | 'cash';

  // Persisted Annuity Floor settings
  annuityFloorMode?: 'none' | 'target_floor' | 'custom_percent';
  annuityFloorIncomeTarget?: number;
  annuityFloorPercent?: number;
  annuityFloorAge?: number;
  annuityRatePercent?: number;
  annuityType?: AnnuityType;
  annuityDurationOption?: AnnuityDurationOption;
  annuityDurationUntilAge?: number;
}

export type DrawdownStrategy =
  | 'tax_optimizer'
  | 'isa_first'
  | 'cash_first'
  | 'pension_first'
  | 'pro_rata'
  | 'tax_free_bracket'
  | 'basic_rate_bracket'
  | 'higher_rate_bracket'
  | 'annuity'
  | 'hybrid_annuity';

export interface DrawdownPhaseRule {
  id: string;
  startAge: number;
  endAge: number;
  strategy: DrawdownStrategy;
  label?: string;
  enabled?: boolean;
}

export interface DrawdownPhasesConfig {
  enabled: boolean;
  primaryPhases: DrawdownPhaseRule[];
  partnerPhases?: DrawdownPhaseRule[];
}

export interface CustomTaxBandOverrides {
  enabled: boolean;
  personalAllowance: number; // default 12570
  paTaperThreshold: number; // default 100000
  basicRatePercent: number; // default 20 (%)
  basicRateThreshold: number; // default 37700 (taxable band width)
  higherRatePercent: number; // default 40 (%)
  higherRateThreshold: number; // default 125140 (gross limit)
  additionalRatePercent: number; // default 45 (%)

  // Pension & ISA allowance overrides
  pensionAnnualAllowance?: number; // default 60000
  isaAnnualAllowance?: number; // default 20000
  lisaAnnualAllowance?: number; // default 4000

  // Optional Scottish tax band overrides
  scotStarterRatePercent?: number; // default 19 (%)
  scotStarterThreshold?: number; // default 2306
  scotBasicRatePercent?: number; // default 20 (%)
  scotBasicThreshold?: number; // default 13991
  scotIntermediateRatePercent?: number; // default 21 (%)
  scotIntermediateThreshold?: number; // default 31092
  scotHigherRatePercent?: number; // default 42 (%)
  scotHigherThreshold?: number; // default 62430
  scotAdvancedRatePercent?: number; // default 45 (%)
  scotAdvancedThreshold?: number; // default 125140
  scotTopRatePercent?: number; // default 48 (%)
}


export interface DynamicSpendingRules {
  enabled: boolean;
  capitalPreservationThresholdPercent: number; // e.g. 20 (withdraw rate rises 20% above initial)
  capitalPreservationCutPercent: number; // e.g. 10 (cut spending 10%)
  prosperityThresholdPercent: number; // e.g. 20 (withdraw rate drops 20% below initial)
  prosperityIncreasePercent: number; // e.g. 10 (increase spending 10%)
  skipInflationOnNegativeReturn: boolean;
  phaseAwareGuardrails?: boolean; // Anchors guardrails to planned spending phases to prevent false cuts on stepped lifestyle phases
  suspendCutsInLateRetirement?: boolean; // Jonathan Guyton's "Rule of 10-15 Years": suspends capital preservation cuts in final 10-12 years / age 80+
  /**
   * Optional absolute minimum SWR floor (e.g. `3.5`%) below which Guyton-Klinger
   * Capital Preservation cuts will not fire even if `currentNetRate > initialRate * (1 + threshold)`
   * — preventing false-alarm cuts when starting SWR is very low (e.g. 2.4%).
   */
  minSafeWithdrawalRateFloorPercent?: number;
  targetStartingWithdrawalRate?: number; // e.g. 5.2 (%)
  initialSpendingAmount?: number; // e.g. £52,000 (£/yr)
  swrBaselineSource?: 'plan' | 'calculator' | 'gk_optimal' | 'bengen' | 'conservative';
  // Snapshot of settings before "Apply to plan" enabled reinvestExcessDrawdown, restored on reset
  previousReinvestExcessDrawdown?: boolean;
  previousActualSpendingTargetAnnual?: number;
}

export type MarketScenario = 'standard' | 'stressed' | 'early_crash';

export interface MonteCarloParams {
  numSimulations?: number;
  accumulationVolatility?: number;
  decumulationVolatility?: number;
  maxAge?: number;
  marketScenario?: MarketScenario;
  stressedReturnDropPercent?: number;
  crashDepthPercent?: number;
  crashStartAge?: number;
  crashDurationYears?: number;
  crashYearDropsPercent?: number[];
  useCashBuffer?: boolean;
  cashBufferYears?: number;
  useFatTails?: boolean;
  iterationSeed?: number;
}

export interface UserProfile {
  name?: string;
  dateOfBirth: string; // e.g. '1988-05-15'
  currentAge: number;
  targetRetirementAge: number;
  targetRetirementDate?: string; // e.g. '2049-06-15'
  targetRetirementInputMode?: 'age' | 'date';
  lifeExpectancyAge?: number;
  statePensionAge: number;
  includeStatePension: boolean;
  statePensionDeferralYears?: number;
  enableTripleLock?: boolean;
  statePensionAmountAnnual: number;
  fullStatePensionAmount?: number;
  qualifyingYears?: number;
  grossAnnualSalary: number;
  hasTriggeredMpaa?: boolean;
  carryForwardAllowance?: number;
  capBracketFillToSpending?: boolean;

  // Couple / Joint Retirement Planning
  isCouplePlanning?: boolean;
  enableMarriageAllowance?: boolean;
  partnerName?: string;
  partnerDateOfBirth?: string;
  partnerCurrentAge?: number;
  partnerTargetRetirementAge?: number;
  /** @deprecated Legacy alias read only as a fallback; use partnerTargetRetirementAge. */
  partnerRetirementAge?: number;
  partnerTargetRetirementDate?: string;
  partnerTargetRetirementInputMode?: 'age' | 'date';
  partnerStatePensionAge?: number;
  partnerLifeExpectancyAge?: number;
  partnerIncludeStatePension?: boolean;
  partnerStatePensionDeferralYears?: number;
  partnerEnableTripleLock?: boolean;
  partnerStatePensionAmountAnnual?: number;
  partnerFullStatePensionAmount?: number;
  partnerQualifyingYears?: number;
  partnerGrossAnnualSalary?: number;
  partnerHasTriggeredMpaa?: boolean;
  partnerCarryForwardAllowance?: number;
  partnerTaxRegion?: UKTaxRegion;
  partnerPensionContributionMethod?: ContributionMethod;

  partnerPots?: InvestmentPots;
  partnerWorkplacePensionBalance?: number;
  partnerSippBalance?: number;
  partnerIsaBalance?: number;

  taxRegion: UKTaxRegion;
  customTaxBands?: CustomTaxBandOverrides;
  pensionContributionMethod: ContributionMethod;
  employerNiPassThroughPercent?: number; // Employer NI savings rebate percentage paid into pension (0 to 100, default 0)
  employerNiRate?: number; // Employer NI rate (e.g. 0.138 or 0.150, default 0.138)
  partnerEmployerNiPassThroughPercent?: number;
  partnerEmployerNiRate?: number;
  annualAllowanceSchemePays?: boolean; // Settle Annual Allowance tax charge from Pension pot (Scheme Pays) instead of Cash/GIA
  partnerAnnualAllowanceSchemePays?: boolean;
  /** @internal Preserves primary earner salary when evaluating partner tax for Marriage Allowance */
  _primaryGrossAnnualSalaryForMA?: number;
  /** @internal Preserves primary earner tax region when evaluating partner tax for Marriage Allowance */
  _primaryTaxRegionForMA?: UKTaxRegion;
  targetRetirementIncomeAnnual: number; // in today's money
  baselineIncomeRequirementAnnual?: number; // Preserved user input income requirement for comparison against SWR calculators & dynamic spending
  essentialRetirementIncomeAnnual?: number; // Essential spending floor (£/yr; in today's money when essentialFloorInflationLinked !== false, or flat nominal £/yr when false)
  essentialFloorInflationLinked?: boolean; // Whether the essential spending floor increases with CPI inflation (default true; false = fixed nominal £/yr)
  actualSpendingTargetAnnual?: number; // Actual spending requirement when max drawdown is enabled
  reinvestExcessDrawdown?: boolean; // Option to max drawdown while keeping actual spending requirement lower
  spendingPhases?: SpendingPhasesConfig; // Go-Go, Slow-Go, No-Go age-based spending requirements
  maximizedSpendConfig?: MaximizedSpendConfig; // Separate income requirement configuration calculated by Max Spend Solver
  expectedInflationRate: number; // percentage e.g. 2.5
  adjustForInflation?: boolean; // Global Real Terms (Today's £) vs Nominal Terms toggle (default true)
  incomeIncreaseMode?: 'inflation' | 'custom'; // Mode for retirement income increase
  customIncomeIncreasePercent?: number; // Custom percentage (e.g. 0, 1) when mode is custom
  indexTaxBands?: boolean; // Index Income Tax bands & Personal Allowance with CPI inflation (default true)
  taxBandFreezeMode?: 'indexed' | 'until_year' | 'frozen'; // 'indexed' = CPI from Year 0; 'until_year' = frozen until taxBandUnfreezeYear then CPI; 'frozen' = permanently frozen nominal
  taxBandUnfreezeYear?: number; // Calendar year CPI indexing resumes when taxBandFreezeMode === 'until_year' (default 2031 = UK current law)
  coupleTaxBandOptimisation?: boolean; // Dynamically balance couple drawdown across both partners' PA & Basic Rate bands and apply Marriage Allowance in decumulation
  enableSalaryContributionEscalation?: boolean; // Escalate working salary & fixed regular contributions annually (default false = flat nominal)
  salaryEscalationMode?: 'inflation' | 'custom'; // Escalate by CPI inflation or custom % p.a.
  customSalaryEscalationPercent?: number; // Custom escalation % p.a. when salaryEscalationMode === 'custom'
  expectedInvestmentReturn: number; // percentage pre-retirement e.g. 6.5
  postRetirementReturn: number; // percentage post-retirement e.g. 4.5
  
  // Defined Benefit (DB) Pensions
  dbPensions?: DbPension[];

  // Additional Fixed Income Streams (e.g. PIP, Rental Income, Annuities)
  fixedIncomeStreams?: FixedIncomeStream[];

  // One-Off Gross Lump Sum Contributions to Investment Pots
  oneOffContributions?: OneOffContribution[];

  // Investment Pot Transfers (e.g. ISA to SIPP, Bed & ISA, Cross-Spouse Transfers)
  potTransfers?: PotTransfer[];

  // Life Events in Decumulation (One-off planned post-retirement income/expenses e.g. property downsizing, inheritance, buying a car, world trip)
  decumulationLifeEvents?: DecumulationLifeEvent[];

  // Tax-Free Cash (PCLS) & Lump Sum Allowance (LSA)
  pclsLumpSumPercent: number; // Standard 25% or scheme protected %
  takeLumpSumAtStart: boolean; // Take tax-free lump sum upfront or drip feed via UFPLS
  crystallisationMode?: CrystallisationMode; // 'upfront' | 'ufpls' | 'phased_tranches'
  crystallisationTranches?: CrystallisationTranche[]; // Custom age-based partial crystallisation tranches
  preferUfplsFromUncrystallised?: boolean; // When true, ongoing pension drawdown uses uncrystallised UFPLS (25% tax-free) before crystallised pot
  lumpSumTiming?: 'access_age' | 'custom'; // Age timing option: age private pension is accessed vs custom
  lumpSumCustomAge?: number;
  lsaProtectionType: LsaProtectionType;
  customLsaAllowance?: number;
  // Private Pension Access Age (NMPA or Scheme / Protected Age e.g. 50, 55, 57, 58)
  pensionAccessAge?: number;
  protectedPensionAccessAge?: number; // e.g. protected age 50 or 55 override
  hasProtectedPensionAge55?: boolean; // Unqualified scheme right before 4 Nov 2021 (FA 2022 s.10)
  lumpSumTargetPot?: LumpSumTargetPot;
  lumpSumSplits?: LumpSumSplit[];

  // Partner Tax-Free Cash (PCLS) & Lump Sum Allowance (LSA)
  partnerPclsLumpSumPercent?: number;
  partnerTakeLumpSumAtStart?: boolean;
  partnerCrystallisationMode?: CrystallisationMode;
  partnerCrystallisationTranches?: CrystallisationTranche[];
  partnerLumpSumTiming?: 'access_age' | 'custom';
  partnerLumpSumCustomAge?: number;
  partnerLsaProtectionType?: LsaProtectionType;
  partnerCustomLsaAllowance?: number;
  partnerPensionAccessAge?: number;
  partnerProtectedPensionAccessAge?: number;
  partnerHasProtectedPensionAge55?: boolean;
  partnerLumpSumTargetPot?: LumpSumTargetPot;
  partnerLumpSumSplits?: LumpSumSplit[];
  
  // Drawdown & Income Options
  dynamicSpendingRules?: DynamicSpendingRules;
  drawdownStrategy: DrawdownStrategy;
  partnerDrawdownStrategy?: DrawdownStrategy;
  drawdownPhases?: DrawdownPhasesConfig;
  incomeProductOption: IncomeProductOption; // 'flexi_drawdown' | 'annuity' | 'hybrid'
  annuityAllocationPercent: number; // % of pension pot used to buy annuity (e.g. 50% or 100%)
  annuityPurchaseAge?: number; // Target age to purchase annuity (defaults to targetRetirementAge or pensionAccessAge)
  annuityType: AnnuityType;
  annuityRatePercent: number; // e.g. 6.0% for level single, 4.0% for inflation-linked
  annuityDurationOption?: AnnuityDurationOption; // 'lifetime' | 'until_age'
  annuityDurationUntilAge?: number; // e.g. 75
  annuityTranches?: AnnuityTranche[]; // Multiple annuity purchases at different ages
  annuityExcessReinvestOption?: ExcessReinvestOption; // 'none' | 'cash' | 'isa' | 'stocks_and_shares_isa' | 'cash_isa' | 'cash_savings' | 'gia'
  reinvestDestinationPot?: 'isa' | 'gia' | 'cash';
  protectedCashBuffer?: ProtectedCashBufferConfig;

  // Partner Income Product & Annuity Options
  partnerIncomeProductOption?: IncomeProductOption;
  partnerAnnuityAllocationPercent?: number;
  partnerAnnuityPurchaseAge?: number;
  partnerAnnuityType?: AnnuityType;
  partnerAnnuityRatePercent?: number;
  partnerAnnuityDurationOption?: AnnuityDurationOption;
  partnerAnnuityDurationUntilAge?: number;
  partnerAnnuityTranches?: AnnuityTranche[];
  partnerAnnuityExcessReinvestOption?: ExcessReinvestOption;
  partnerReinvestDestinationPot?: 'isa' | 'gia' | 'cash';

  // Inheritance Tax (IHT) & Estate Planning Module Settings
  ihtSettings?: IhtEstateSettings;

  // Pot-Specific Growth Rate Overrides (Custom Yield Per Account Type)
  potReturnOverrides?: PotReturnOverrides;

  // Mortgage & Property Debt Module Settings
  mortgage?: MortgageDebtConfig;

  // Property Downsizing & Equity Release Module Settings
  propertyDownsizePlan?: PropertyDownsizePlan;

  // Asset Allocation Split for Accumulation & Decumulation
  assetAllocationSplit?: AssetAllocationSplit;

  // Investment, Platform & Adviser Fees (Fee Drag Model)
  investmentFees?: InvestmentFeeConfig;

  // UK Gilt Ladder & Liability Matching Portfolio
  giltLadderConfig?: GiltLadderConfig;
  partnerGiltLadderConfig?: GiltLadderConfig;

  // Monte Carlo & Market Stress Settings
  monteCarloParams?: MonteCarloParams;
}

export interface SinglePotFeeConfig {
  platformFeePercent: number; // e.g. 0.25 (%)
  fundFeePercent: number;     // e.g. 0.40 (%) OCF / AMC
  advisorFeePercent: number;  // e.g. 0.00 (%)
}

export interface PerPersonPotFees {
  workplacePension?: SinglePotFeeConfig;
  sipp?: SinglePotFeeConfig;
  stocksAndSharesIsa?: SinglePotFeeConfig;
  cashIsa?: SinglePotFeeConfig;
  gia?: SinglePotFeeConfig;
}

export interface InvestmentFeeConfig {
  enabled: boolean;
  platformFeePercent: number; // e.g. 0.25 (%) global default
  fundFeePercent: number;     // e.g. 0.40 (%) global default OCF / AMC
  advisorFeePercent: number;  // e.g. 0.00 (%) global default

  // Per-pot & per-person granular fee overrides
  perPotFeesEnabled?: boolean;
  primaryPots?: PerPersonPotFees;
  partnerPots?: PerPersonPotFees;
}

export interface AssetAllocationConfig {
  equity: number; // e.g. 80 (%)
  bond: number;   // e.g. 15 (%)
  cash: number;   // e.g. 5 (%)
}

export interface AssetClassReturns {
  equityReturn: number; // e.g. 8.0 (% p.a.)
  bondReturn: number;   // e.g. 4.0 (% p.a.)
  cashReturn: number;   // e.g. 2.0 (% p.a.)
}

export interface PerPotPhaseAllocations {
  accumulation?: AssetAllocationConfig;
  decumulation?: AssetAllocationConfig;
}

export interface PerPersonPotAllocations {
  workplacePension?: PerPotPhaseAllocations;
  sipp?: PerPotPhaseAllocations;
  stocksAndSharesIsa?: PerPotPhaseAllocations;
  cashIsa?: PerPotPhaseAllocations;
  gia?: PerPotPhaseAllocations;
}

export interface AssetAllocationSplit {
  enabled: boolean;
  accumulation: AssetAllocationConfig;
  decumulation: AssetAllocationConfig;
  assetClassReturns: AssetClassReturns;

  // Per-pot granular allocation overrides (Pre & Post Retirement)
  perPotAllocationsEnabled?: boolean;
  primaryPots?: PerPersonPotAllocations;
  partnerPots?: PerPersonPotAllocations;
}

export type MortgageRepaymentType = 'repayment' | 'interest_only';

export interface LumpSumOverpayment {
  id: string;
  name: string;
  age: number; // Age when lump sum paid (e.g. 50 or 55)
  amount: number; // £ lump sum
  source?: 'cash_savings' | 'isa' | 'pension_lump_sum' | 'custom';
  enabled: boolean;
}

export interface PropertyDownsizePlan {
  enabled: boolean;
  currentPropertyValue: number; // e.g. 650000
  expectedAnnualGrowthRate: number; // e.g. 2.5 (%)
  downsizeAge: number; // Age at which they sell (must be >= currentAge)
  targetNewPropertyCostToday: number; // Cost of the new home in today's money
  sellingCostsPercent: number; // Estate agent and legal fees as % of gross sale (e.g. 1.5)
  stampDutySecondHomeSurcharge: boolean; // Toggle for applying the 3% additional rate SDLT
  destinationPot: 'isa' | 'gia' | 'cash' | 'cash_isa'; // Where the net equity is injected
}

export interface MortgageDebtConfig {
  enabled: boolean;
  propertyName: string; // e.g. "Primary Residence"
  propertyValue: number; // Current property market value (£)
  currentBalance: number; // Outstanding mortgage debt balance (£)
  interestRatePercent: number; // Annual interest rate APR (%)
  remainingTermYears: number; // Remaining mortgage term in years
  remainingTermMonths?: number; // Remaining mortgage term extra months
  repaymentType: MortgageRepaymentType; // 'repayment' | 'interest_only'
  customMonthlyPayment?: number; // Optional manual payment override (£/mo)

  // Overpayments & Early Payoff Strategy
  regularMonthlyOverpayment: number; // Regular extra overpayment (£/mo)
  lumpSumOverpayments?: LumpSumOverpayment[]; // Specific age lump sum overpayments
  
  // Early Repayment Charge (ERC)
  ercEnabled?: boolean;
  ercPercent?: number; // e.g. 1.0, 2.0, 5.0
  ercThresholdPercent?: number; // Allowable annual overpayment without charge (e.g. 10%)
  ercEndAge?: number; // Optional age when fixed-rate ERC period expires (no ERC charged after this age)

  // Retirement Lump Sum Payoff Strategy
  payoffAtRetirement: boolean; // Pay off remaining mortgage balance at target retirement age
  payoffSourcePot?: 'pension_lump_sum' | 'cash_savings' | 'stocks_and_shares_isa' | 'cash_isa';

  // Budget Integration
  deductFromRetirementIncome: boolean; // Deduct active mortgage payment from retirement net income if still active
}

export interface PotReturnOverrides {
  enabled: boolean; // Enable custom growth rates per pot
  workplacePensionReturn: number; // e.g. 7.0% p.a.
  sippReturn: number; // e.g. 7.5% p.a.
  stocksAndSharesIsaReturn: number; // e.g. 7.5% p.a.
  cashIsaReturn: number; // e.g. 4.2% p.a.
  lisaReturn: number; // e.g. 6.5% p.a.
  giaReturn: number; // e.g. 6.5% p.a.
  cashSavingsReturn: number; // e.g. 3.5% p.a. (High-Yield Cash Savings)
}

export interface PetGift {
  id: string;
  amount: number;
  yearsAgo: number; // 0 to 7 years
  recipient: string;
  isJointGift?: boolean; // True only if explicitly gifted 50/50 jointly by both spouses (two £325k NRBs)
}

export interface IhtEstateSettings {
  primaryResidenceValue: number; // Main home value e.g. £450,000
  annualPropertyGrowthPercent: number; // e.g. 3.0% p.a.
  otherTaxableAssets: number; // BTL, art, physical assets e.g. £50,000
  includePensionsInEstate: boolean; // Post-April 2027 UK Budget rule (default: true)
  passMainResidenceToDescendants: boolean; // Claim RNRB (£175k / £350k) toggle (default: true)
  annualGiftingStrategy: number; // Annual tax-free gifting e.g. £3,000/yr
  annualGiftingEnabled?: boolean; // Explicit toggle to apply annualGiftingStrategy in IHT calculation
  annualGiftingIsNormalExpenditure?: boolean; // IHTA 1984 s.21 normal expenditure out of income exemption

  // Non-Pension Estate & Death Benefits Enhancements
  nonPensionBeneficiary?: 'spouse' | 'descendants' | 'mixed';
  charityGiftingPercent?: number; // e.g. 0% to 20%. If >= 10% of net estate, IHT rate drops from 40% to 36%
  businessReliefAssets?: number; // Unlisted BPR qualifying shares / business assets (£2.5m/£5m 100% cap, 50% excess from Apr 2026)
  businessReliefExemptionPercent?: number; // Legacy override or 100% standard / 50% AIM
  businessReliefAimAssets?: number; // AIM-listed BPR shares (flat 50% relief outside £2.5m cap from Apr 2026)
  post75BeneficiaryTaxRate?: 0.20 | 0.40 | 0.45; // Beneficiary marginal income tax rate on post-75 inherited DC pension (default 0.20)
  lifeInsuranceInTrust?: number; // Whole of Life policy in trust payout to cover IHT
  petGifts?: PetGift[]; // Substantial gifts made in last 7 years
}

export interface PotSubAccount {
  id: string;
  potType: InvestmentPotType;
  name: string; // e.g. "Aviva Employer DC", "Vanguard SIPP", "Trading 212 GIA", "Chase Saver"
  balance: number;
}

export interface InvestmentPots {
  // Pension Pots
  workplacePensionBalance: number;
  workplacePensionMonthlyEmployee: number; // Employee % or £
  workplacePensionMonthlyEmployeeType: 'percent' | 'fixed';
  employerMatchPercentage: number; // Employer matching %
  sippBalance: number;
  sippMonthlyContribution: number;
  sippContributionType?: SippContributionType; // 'net' (personal +25% relief), 'gross' (personal gross), or 'employer' (Ltd Co direct gross)

  // ISA Pots
  stocksAndSharesIsaBalance: number;
  stocksAndSharesIsaMonthlyContribution: number;
  cashIsaBalance: number;
  cashIsaMonthlyContribution: number;
  lisaBalance: number;
  lisaMonthlyContribution: number;

  // GIA & Cash
  giaBalance: number;
  giaMonthlyContribution: number;
  cashSavingsBalance: number;
  cashSavingsMonthlyContribution: number;
  premiumBondsBalance?: number;
  premiumBondsMonthlyContribution?: number;

  // Optional itemized sub-accounts per pot type (automatically summed into the aggregate balances above)
  subAccounts?: PotSubAccount[];
}

export interface TaxCalculationResult {
  grossIncome: number;
  effectiveGrossIncomeAfterSacrifice: number;
  personalAllowance: number;
  adjustedNetIncome: number;
  
  // Tax & NI breakdown
  totalIncomeTax: number;
  totalNationalInsurance: number;
  netTakeHomePay: number;
  marginalTaxRate: number; // e.g. 20, 40, 45, 60 (tax trap)
  
  // Pension relief details
  totalPensionContributionsAnnual: number;
  regularPensionContributionsAnnual?: number;
  employeePensionContributionsAnnual: number;
  employerPensionContributionsAnnual: number;
  pensionBasicRateTaxRelief: number; // Automatically added in relief_at_source
  pensionHigherRateTaxReliefClaimable: number; // Extra relief via self assessment
  totalPensionTaxRelief: number;
  salarySacrificeNicSavedEmployee: number;
  annualAllowanceCharge?: number;
  salarySacrificeNicSavedEmployer: number;
  
  // ISA & Lisa details
  totalIsaContributionsAnnual: number;
  regularIsaContributionsAnnual?: number;
  regularSsIsaContributionsAnnual?: number;
  regularCashIsaContributionsAnnual?: number;
  regularLisaContributionsAnnual?: number;
  lisaGovernmentBonusAnnual: number;
  totalCashGiaContributionsAnnual?: number;
  regularCashGiaContributionsAnnual?: number;
  regularGiaContributionsAnnual?: number;
  regularCashSavingsContributionsAnnual?: number;
  
  // Warnings & Optimization
  is60PercentTaxTrap: boolean;
  taxTrapAmountInBracket: number;
  recommendedTaxTrapPensionContribution: number;
  
  // One-Off Contributions included in current tax year
  oneOffPensionContributionsGross?: number;
  oneOffIsaContributionsGross?: number;

  // Allowance checks
  eligibleEarnings: number;
  pensionAnnualAllowanceUsed: number;
  pensionAnnualAllowanceLimit: number; // standard £60,000 or tapered
  thresholdIncome: number; // For £200,000 threshold income test
  adjustedIncome: number; // For £260,000 adjusted income test
  isTaperedAnnualAllowance: boolean; // True if threshold > £200k AND adjusted > £260k
  taperedReduction: number; // Amount allowance reduced from £60,000
  actualPensionAllowance: number; // Income-adjusted allowance: Math.min(pensionAnnualAllowanceLimit, eligibleEarnings)
  pensionAnnualAllowanceRemaining: number;
  actualPensionAllowanceRemaining: number;
  exceedsEligibleIncome: boolean;
  exceedsAnnualAllowanceOnly: boolean;
  isaAllowanceUsed: number;
  isaAllowanceLimit: number; // £20,000
  isaAllowanceRemaining: number;
  isaAllowanceRemainingForOneOffs?: number;
  oneOffIsaOverflowToGiaAnnual?: number;
  lisaAllowanceUsed: number;
  lisaAllowanceLimit: number; // £4,000
  lisaAllowanceRemaining: number;

  // PCLS, LSA & LSDBA (Lump Sum & Death Benefit Allowance) details
  maxTaxFreeCashCurrentBalance: number;
  projectedPensionAtAccessAge: number;
  maxTaxFreeCashAtAccessAge: number;
  lsaLimit: number;
  lsdbaLimit?: number; // £1,073,100 standard cap (FA 2004 s.637R)
  pensionAccessAge: number; // 55 or 57 based on DOB / NMPA rules
  isNmpaRestricted: boolean; // Born on/after 6 April 1971 -> age 57 (or transitional lock-out from 6 Apr 2028)
  isRetirementBeforeAccessAge: boolean; // Warning if targetRetirementAge < pensionAccessAge
  nmpaTransitionalWarning?: string; // FA 2022 s.10 / HMRC PTM062205 lock-out notice for 6 Apr 1971 - 5 Apr 1973 cohort
  lisaOpeningAgeWarning?: string; // SI 2017/466 warning if age 40-49 with £0 LISA balance configures contributions

  // HMRC PCLS Recycling Rule Warning (Schedule 29 Finance Act 2004)
  isPclsRecyclingRisk: boolean;
  pclsRecyclingDetails?: {
    pclsAmount: number;
    annualContributions: number;
    threshold: number;
    recyclingReason: string;
  };

  // Personal Savings Allowance (PSA) & Savings Interest Tax
  savingsInterestEarned: number;
  personalSavingsAllowance: number; // £1,000 (Basic Rate), £500 (Higher Rate), £0 (Additional Rate)
  taxableSavingsInterest: number;
  savingsInterestTax: number;
  savingsInterestTaxRate: number; // e.g. 0.20, 0.40, 0.45
}

export type UKTaxResult = TaxCalculationResult;

export interface YearProjection {
  year: number;
  age: number;
  isRetired: boolean;
  pensionPot: number;
  isaPot: number;
  stocksAndSharesIsaPot?: number;
  cashIsaPot?: number;
  lisaPot?: number;
  cashGiaPot: number;
  giaPot?: number;
  cashSavingsPot?: number;
  premiumBondsPot?: number;
  giltLadderPot?: number;
  totalPot: number;

  // Crystallised vs Uncrystallised Pension Sub-Pots & LSA Tracking
  uncrystallisedPot?: number;
  crystallisedPot?: number;
  primaryUncrystallisedPot?: number;
  primaryCrystallisedPot?: number;
  partnerUncrystallisedPot?: number;
  partnerCrystallisedPot?: number;
  crystallisedThisYear?: number;
  primaryCrystallisedThisYear?: number;
  partnerCrystallisedThisYear?: number;
  pclsTaxFreeDrawnThisYear?: number;
  pclsReinvestedToPots?: number;
  primaryPclsReinvestedToPots?: number;
  partnerPclsReinvestedToPots?: number;
  netLivingIncome?: number;
  primaryLsaRemaining?: number;
  partnerLsaRemaining?: number;
  totalLsaRemaining?: number;
  primaryLsdbaRemaining?: number;
  partnerLsdbaRemaining?: number;
  totalLsdbaRemaining?: number;
  primaryTaxFreeInheritedPensionPot?: number; // Pre-75 Partner Death Beneficiary FAD (0% Income Tax per ITEPA 2003 s.579CZA)
  primaryMpaaAutoTriggered?: boolean;
  partnerMpaaAutoTriggered?: boolean;
  giltGrossCouponIncome?: number;
  giaTransferCgtPaid?: number;

  // Primary vs Partner Pot Breakdown
  primaryPensionPot?: number;
  primaryPensionPotBeforeAnnuity?: number;
  primaryPensionPotBeforePcls?: number;
  primaryIsaPot?: number;
  primaryStocksAndSharesIsaPot?: number;
  primaryCashIsaPot?: number;
  primaryLisaPot?: number;
  primaryCashGiaPot?: number;
  primaryGiaPot?: number;
  primaryCashSavingsPot?: number;
  primaryPremiumBondsPot?: number;
  primaryGiltLadderPot?: number;
  primaryTotalPot?: number;
  partnerPensionPot?: number;
  partnerPensionPotBeforeAnnuity?: number;
  partnerPensionPotBeforePcls?: number;
  partnerIsaPot?: number;
  partnerStocksAndSharesIsaPot?: number;
  partnerCashIsaPot?: number;
  partnerLisaPot?: number;
  partnerCashGiaPot?: number;
  partnerGiaPot?: number;
  partnerCashSavingsPot?: number;
  partnerPremiumBondsPot?: number;
  partnerGiltLadderPot?: number;
  partnerTotalPot?: number;
  // Primary vs Partner Income & Drawdown Breakdown
  primaryStatePensionReceived?: number;
  primaryDbPensionIncomeReceived?: number;
  primaryAnnuityIncomeReceived?: number;
  primaryGiltLadderIncomeReceived?: number;
  primaryGiltLadderCapitalAllocated?: number;
  primaryGiltLadderPurchasedThisYear?: boolean;
  primaryTaxableFixedIncomeReceived?: number;
  primaryTaxFreeFixedIncomeReceived?: number;
  primaryPensionDrawdown?: number;
  primaryPensionDrawdownTaxFree?: number;
  primaryPensionDrawdownTaxable?: number;
  primaryIsaDrawdown?: number;
  primaryCashDrawdown?: number;
  primaryNetRetirementIncome?: number;

  partnerStatePensionReceived?: number;
  partnerDbPensionIncomeReceived?: number;
  partnerAnnuityIncomeReceived?: number;
  partnerGiltLadderIncomeReceived?: number;
  partnerGiltLadderCapitalAllocated?: number;
  partnerGiltLadderPurchasedThisYear?: boolean;
  partnerTaxableFixedIncomeReceived?: number;
  partnerTaxFreeFixedIncomeReceived?: number;
  partnerPensionDrawdown?: number;
  partnerPensionDrawdownTaxFree?: number;
  partnerPensionDrawdownTaxable?: number;
  partnerIsaDrawdown?: number;
  partnerCashDrawdown?: number;
  partnerNetRetirementIncome?: number;

  estimatedPotGrowth: number;
  estimatedInvestmentFees?: number;
  annualContributionTotal: number;
  oneOffContributionsReceived?: number;
  lifeEventsIncome?: number;
  lifeEventsExpense?: number;
  primaryLifeEventsIncome?: number;
  primaryLifeEventsExpense?: number;
  partnerLifeEventsIncome?: number;
  partnerLifeEventsExpense?: number;
  propertyDownsizeEquityReleased?: number;
  mortgagePaymentThisYear?: number;
  remainingMortgageBalance?: number;
  decumulationLifeEventsSummary?: string;
  annualTaxReliefTotal: number;
  statePensionReceived: number;
  dbPensionIncomeReceived?: number;
  dbTaxFreeLumpSumReceived?: number;
  taxableFixedIncomeReceived?: number;
  taxFreeFixedIncomeReceived?: number;
  pensionDrawdown: number;
  pensionDrawdownTaxFree?: number;
  pensionDrawdownTaxable?: number;
  annuityIncomeReceived: number;
  annuityCapitalAllocated?: number;
  annuityPurchasedThisYear?: boolean;
  giltLadderIncomeReceived?: number;
  giltLadderCapitalAllocated?: number;
  giltLadderPurchasedThisYear?: boolean;
  isaDrawdown: number;
  cashDrawdown: number;
  totalWithdrawalAmount: number;
  taxOnWithdrawal: number;
  totalTaxPaid: number;
  primaryTaxPaid?: number;
  partnerTaxPaid?: number;
  primaryNetIncome?: number;
  partnerNetIncome?: number;
  savingsInterestTax?: number;
  primarySavingsInterestTax?: number;
  partnerSavingsInterestTax?: number;
  personalSavingsAllowanceUsed?: number;
  netRetirementIncome: number;
  purchasingPowerAdjustedIncome: number;
  targetRetirementIncome?: number;
  originalTargetRetirementIncome?: number; // Headline CPI-indexed target BEFORE Guyton-Klinger guardrails
  gkSpendingAdjustment?: number; // targetRetirementIncome - originalTargetRetirementIncome (negative = GK cut, positive = GK raise)
  incomeShortfall?: number;
  annualIncomeExcess?: number;
  cumulativeExcessIncome?: number;
  incomeRequirementMet?: boolean;
  potDepleted: boolean;
  depletionAge?: number;
  canAccessPension: boolean; // false if age < pensionAccessAge

  // Split-Year Employment -> Retirement Transition Telemetry (populated when targetRetirementInputMode === 'date' has a mid-year date)
  transitionWorkingFraction?: number;
  transitionEmploymentGrossPay?: number;
  transitionSalarySacrifice?: number;
  transitionEmploymentTaxAndNi?: number;
  transitionEmploymentNetPay?: number;
  transitionWorkingLivingSpend?: number;
  transitionEmploymentCashSurplus?: number;
  transitionPensionContributions?: number;
  // Transaction-level intra-year Bank Cash Savings bridge & reserve enforcement
  openingCashSavingsPot?: number;
  cashSavingsDepositsThisYear?: number;
  cashSavingsWithdrawalsThisYear?: number;
  intraYearMinCashSavingsPot?: number;
}

export interface PlannerScenario {
  id: string;
  name: string;
  updatedAt: string;
  profile: UserProfile;
  pots: InvestmentPots;
}

export interface GeminiAnalysisResponse {
  summary: string;
  taxEfficiencyScore: number; // 0 - 100
  keyOpportunities: string[];
  taxTrapAdvice: string;
  pensionVsIsaRecommendation: string;
  drawdownStrategyTips: string;
  nextSteps: string[];
}

declare global {
  interface Window {
    electronAPI?: {
      analyzeTaxPlan: (payload: {
        profile: UserProfile;
        pots: InvestmentPots;
        taxResult: TaxCalculationResult;
        apiKey?: string;
      }) => Promise<GeminiAnalysisResponse>;
    };
  }
}





