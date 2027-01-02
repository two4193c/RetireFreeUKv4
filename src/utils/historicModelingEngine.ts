import { UserProfile, InvestmentPots, TaxCalculationResult } from '../types';
import { DEFAULT_PARTNER_POTS, DEFAULT_POTS, ZERO_POTS, sanitizePots } from './defaultData';
import { parseTransferYear } from './potTransferUtils';
import { getPensionAccessAge, getPartnerPensionAccessAge, getLsaLimit, getPartnerLsaLimit, getLumpSumTakeAge, getPartnerLumpSumTakeAge, calculateUKTax, calculatePartnerUKTax, allocateLumpSumToPots, computeIncomeTaxOnAmount, computeRegularEmployeePensionNetOutgoings, getTaxBandInflationMultiplier, calculateUKStampDuty, getDrawdownStrategyForAge } from './ukTaxEngine';
import { getTargetIncomeForAge, getActualSpendingTargetForAge, getEssentialFloorForAge, getProtectedCashBufferForAge, isEssentialFloorInflationLinked } from './projectionEngine';
import { SCOT_INTERMEDIATE_THRESHOLD, RUK_BASIC_THRESHOLD, SCOT_HIGHER_THRESHOLD, RUK_ADDITIONAL_THRESHOLD, STATE_PENSION_FULL_ANNUAL, TRIPLE_LOCK_MIN_FLOOR, LISA_PENALTY_FREE_AGE, LISA_EARLY_WITHDRAWAL_PENALTY } from '../config/ukTaxRates';
import { HISTORIC_MARKET_DATA, getHistoricSequence, HistoricYearData } from '../data/historicMarketData';
import { getPotFeePercent } from './assetAllocation';
import { computeMortgageSchedule } from './mortgageEngine';
import { buildEscalatedTaxInputs, evaluateGuytonKlingerStep, getReservedFutureCapitalForGk, hasMajorCapitalOutflowAtAge, getPrimaryTransitionWorkingFraction, getPrimaryTransitionBiologicalAge, computeLisaWithdrawalForNetNeed } from './simulationKernel';
import { calculateGiltLadder } from './giltLadderEngine';
import { getEffectiveRetirementAge } from './dateAgeUtils';

function normalizeAssetAllocation(
  raw: any,
  fallback: AssetAllocation = { equityPercent: 60, bondPercent: 30, cashPercent: 10 }
): AssetAllocation {
  if (!raw || typeof raw !== 'object') return { ...fallback };
  const eq = Number(raw.equityPercent ?? raw.equity ?? raw.stocks ?? fallback.equityPercent) || 0;
  const bd = Number(raw.bondPercent ?? raw.bond ?? raw.bonds ?? fallback.bondPercent) || 0;
  const cs = Number(raw.cashPercent ?? raw.cash ?? fallback.cashPercent) || 0;
  const total = eq + bd + cs;
  if (total <= 0) return { ...fallback };
  return {
    equityPercent: Math.round(((eq / total) * 100) * 100) / 100,
    bondPercent: Math.round(((bd / total) * 100) * 100) / 100,
    cashPercent: Math.round(((cs / total) * 100) * 100) / 100,
  };
}

export interface AssetAllocation {
  equityPercent: number; // e.g. 80
  bondPercent: number;   // e.g. 15
  cashPercent: number;   // e.g. 5
}

export interface HistoricYearSnapshot {
  yearIndex: number;
  calendarYear: number;
  age: number;
  partnerAge?: number;
  isRetired: boolean;
  histYear: number;
  histEvent: string;
  histEquityReturn: number;
  histBondReturn: number;
  histCashReturn: number;
  histInflation: number;
  blendedReturn: number;
  pensionPot: number;
  isaPot: number;
  cashGiaPot: number;
  totalPot: number;
  totalPotReal: number;
  drawdownAmount: number;
  primaryUncrystallisedPot?: number;
  primaryCrystallisedPot?: number;
  partnerUncrystallisedPot?: number;
  partnerCrystallisedPot?: number;
}

export interface HistoricRunResult {
  startYear: number;
  startIndex: number;
  startEvent: string;
  isSuccess: boolean;
  depletedAtAge: number | null;
  minPotBalance: number;
  minRealPotBalance?: number;
  retirementPotBalance: number;
  finalNominalBalance: number;
  finalRealBalance: number;
  trajectory: HistoricYearSnapshot[];
}

export interface HistoricAggregateYear {
  age: number;
  calendarYear: number;
  isRetired: boolean;
  p10TotalPot: number;
  p25TotalPot: number;
  p50TotalPot: number; // Median
  p75TotalPot: number;
  p90TotalPot: number;
  p10RealPot: number;
  p25RealPot?: number;
  p50RealPot: number;
  p75RealPot?: number;
  p90RealPot: number;
}

export interface HistoricSimulationSummary {
  totalRuns: number; // 50
  successfulRuns: number;
  successRate: number; // %
  worstStartYear: HistoricRunResult;
  bestStartYear: HistoricRunResult;
  medianFinalNominal: number;
  medianFinalReal: number;
  p10FinalReal: number;
  p90FinalReal: number;
  p10FinalNominal: number;
  p90FinalNominal: number;
  runResults: HistoricRunResult[];
  aggregateTrajectory: HistoricAggregateYear[];
  allocation: AssetAllocation;
  maxAge: number;
}

function getPercentile(sorted: number[], percentile: number): number {
  if (sorted.length === 0) return 0;
  const index = (percentile / 100) * (sorted.length - 1);
  const lower = Math.floor(index);
  const upper = Math.ceil(index);
  const weight = index - lower;
  if (upper >= sorted.length) return sorted[sorted.length - 1];
  return sorted[lower] * (1 - weight) + sorted[upper] * weight;
}

export function runHistoricModelingSimulation(
  profile: UserProfile,
  pots: InvestmentPots,
  taxResult: TaxCalculationResult,
  customMaxAge?: number,
  customAllocation?: AssetAllocation,
  reverseSequence: boolean = false
): HistoricSimulationSummary {
  const safeCurrentAge = Math.max(18, Math.min(100, Number(profile.currentAge) || 30));
  const maxAge = Math.max(safeCurrentAge + 1, Math.floor(Number(customMaxAge) || 95));
  const numYears = Math.max(1, maxAge - safeCurrentAge + 1);

  const pensionAccessAge = getPensionAccessAge(profile);
  const partnerPensionAccessAge = profile.isCouplePlanning ? getPartnerPensionAccessAge(profile) : 57;
  const lumpSumTakeAge = getLumpSumTakeAge(profile);
  const partnerLumpSumTakeAge = profile.isCouplePlanning ? getPartnerLumpSumTakeAge(profile) : 57;
  const maxLsa = getLsaLimit(profile);
  const partnerMaxLsa = profile.isCouplePlanning ? getPartnerLsaLimit(profile) : maxLsa;

  const cleanPots = sanitizePots(pots, pots ? ZERO_POTS : DEFAULT_POTS);
  const partnerFallback = profile.isCouplePlanning ? DEFAULT_PARTNER_POTS : ZERO_POTS;
  const partnerPots = sanitizePots(
    profile.partnerPots,
    profile.partnerPots
      ? ZERO_POTS
      : {
          ...partnerFallback,
          workplacePensionBalance: profile.partnerWorkplacePensionBalance ?? partnerFallback.workplacePensionBalance,
          sippBalance: profile.partnerSippBalance ?? partnerFallback.sippBalance,
          stocksAndSharesIsaBalance: profile.partnerIsaBalance ?? partnerFallback.stocksAndSharesIsaBalance,
        }
  );

  // Asset allocation dynamically applied in the year loop


  const runResults: HistoricRunResult[] = [];
  const mortgageSchedule = computeMortgageSchedule(profile, maxAge);

  const isaLimit = (profile.customTaxBands?.enabled && profile.customTaxBands.isaAnnualAllowance != null)
    ? profile.customTaxBands.isaAnnualAllowance
    : 20000;
  const lisaLimit = (profile.customTaxBands?.enabled && profile.customTaxBands.lisaAnnualAllowance != null)
    ? profile.customTaxBands.lisaAnnualAllowance
    : 4000;

  const isGiltLadderEnabled = Boolean(profile.giltLadderConfig?.enabled);
  const giltLadderSummary = isGiltLadderEnabled && profile.giltLadderConfig
    ? calculateGiltLadder(profile.giltLadderConfig, profile, cleanPots)
    : null;
  const isPartnerGiltLadderEnabled = Boolean(profile.isCouplePlanning && profile.partnerGiltLadderConfig?.enabled);
  const partnerGiltLadderSummary = isPartnerGiltLadderEnabled && profile.partnerGiltLadderConfig
    ? calculateGiltLadder({ ...profile.partnerGiltLadderConfig, owner: 'partner' }, profile, partnerPots)
    : null;

  // Run 75 historical starting year scenarios (index 0..74)
  for (let startIndex = 0; startIndex < HISTORIC_MARKET_DATA.length; startIndex++) {
    const startData = HISTORIC_MARKET_DATA[startIndex];
    const rawSequence = getHistoricSequence(startIndex, numYears);
    const sequence = reverseSequence ? [...rawSequence].reverse() : rawSequence;

    let gkMultiplier = 1.0;
    let initialWithdrawalRate = 0;
    let prevPhaseBaseTarget = -1;
    let prevRealNetNeed = -1;
    let hasUnfundedShortfall = false;
    let downsized = false;
    let giltLadderPurchased = false;
    let giltFundedFraction = 0;
    let partnerGiltLadderPurchased = false;
    let partnerGiltFundedFraction = 0;

    let primaryUncrystallisedPot = cleanPots.workplacePensionBalance + cleanPots.sippBalance;
    let primaryCrystallisedPot = 0;
    let primaryTaxFreeInheritedPensionPot = 0; // Pre-75 Partner Death Beneficiary FAD (0% Income Tax, ITEPA 2003 s.579CZA)
    let primaryPensionPot = primaryUncrystallisedPot + primaryCrystallisedPot + primaryTaxFreeInheritedPensionPot;
    let partnerUncrystallisedPot = profile.isCouplePlanning ? (partnerPots.workplacePensionBalance + partnerPots.sippBalance) : 0;
    let partnerCrystallisedPot = 0;
    let partnerPensionPot = partnerUncrystallisedPot + partnerCrystallisedPot;
    let primarySsIsaPot = cleanPots.stocksAndSharesIsaBalance;
    let primaryCashIsaPot = cleanPots.cashIsaBalance;
    let primaryLisaPot = cleanPots.lisaBalance;
    let primaryIsaPot = primarySsIsaPot + primaryCashIsaPot + primaryLisaPot;
    let partnerSsIsaPot = profile.isCouplePlanning ? partnerPots.stocksAndSharesIsaBalance : 0;
    let partnerCashIsaPot = profile.isCouplePlanning ? partnerPots.cashIsaBalance : 0;
    let partnerLisaPot = profile.isCouplePlanning ? partnerPots.lisaBalance : 0;
    let partnerIsaPot = partnerSsIsaPot + partnerCashIsaPot + partnerLisaPot;
    const syncIsaAggregates = () => {
      primarySsIsaPot = Math.max(0, primarySsIsaPot);
      primaryCashIsaPot = Math.max(0, primaryCashIsaPot);
      primaryLisaPot = Math.max(0, primaryLisaPot);
      partnerSsIsaPot = Math.max(0, partnerSsIsaPot);
      partnerCashIsaPot = Math.max(0, partnerCashIsaPot);
      partnerLisaPot = Math.max(0, partnerLisaPot);
      primaryIsaPot = primarySsIsaPot + primaryCashIsaPot + primaryLisaPot;
      partnerIsaPot = partnerSsIsaPot + partnerCashIsaPot + partnerLisaPot;
      isaPot = primaryIsaPot + partnerIsaPot;
    };
    let primaryGiaPot = cleanPots.giaBalance;
    let primaryCashSavingsPot = cleanPots.cashSavingsBalance;
    let primaryPremiumBondsPot = Math.min(50000, cleanPots.premiumBondsBalance ?? 0);
    if ((cleanPots.premiumBondsBalance ?? 0) > 50000) {
      primaryCashSavingsPot += (cleanPots.premiumBondsBalance ?? 0) - 50000;
    }
    let primaryCashGiaPot = primaryGiaPot + primaryCashSavingsPot + primaryPremiumBondsPot;

    let partnerGiaPot = profile.isCouplePlanning ? partnerPots.giaBalance : 0;
    let partnerCashSavingsPot = profile.isCouplePlanning ? partnerPots.cashSavingsBalance : 0;
    let partnerPremiumBondsPot = profile.isCouplePlanning ? Math.min(50000, partnerPots.premiumBondsBalance ?? 0) : 0;
    if (profile.isCouplePlanning && (partnerPots.premiumBondsBalance ?? 0) > 50000) {
      partnerCashSavingsPot += (partnerPots.premiumBondsBalance ?? 0) - 50000;
    }
    let partnerCashGiaPot = partnerGiaPot + partnerCashSavingsPot + partnerPremiumBondsPot;

    let pensionPot = primaryPensionPot + partnerPensionPot;
    let isaPot = primaryIsaPot + partnerIsaPot;
    let cashGiaPot = primaryCashGiaPot + partnerCashGiaPot;

    const syncCashGiaAggregates = () => {
      primaryGiaPot = Math.max(0, primaryGiaPot);
      primaryCashSavingsPot = Math.max(0, primaryCashSavingsPot);
      primaryPremiumBondsPot = Math.max(0, primaryPremiumBondsPot);
      partnerGiaPot = Math.max(0, partnerGiaPot);
      partnerCashSavingsPot = Math.max(0, partnerCashSavingsPot);
      partnerPremiumBondsPot = Math.max(0, partnerPremiumBondsPot);
      primaryCashGiaPot = primaryGiaPot + primaryCashSavingsPot + primaryPremiumBondsPot;
      partnerCashGiaPot = partnerGiaPot + partnerCashSavingsPot + partnerPremiumBondsPot;
      cashGiaPot = primaryCashGiaPot + partnerCashGiaPot;
    };

    const parseAnnuityTypeConfig = (typeStr = '') => {
      const isInflationLinked = typeStr.includes('inflation_linked');
      let fixedEscalationRate = undefined;
      if (typeStr.includes('_3')) fixedEscalationRate = 0.03;
      else if (typeStr.includes('_5')) fixedEscalationRate = 0.05;
      return { isInflationLinked, fixedEscalationRate };
    };
    let pclsTaken = false;
    let partnerPclsTaken = false;
    const priorPrimaryDbLumpSum = (profile.dbPensions || [])
      .filter((p) => p.enabled && (p.owner || 'primary') !== 'partner' && (p.startAge || 65) < profile.currentAge)
      .reduce((sum, p) => sum + (p.taxFreeLumpSum || 0), 0);
    const priorPartnerDbLumpSum = (profile.dbPensions || [])
      .filter((p) => p.enabled && p.owner === 'partner' && (p.startAge || 65) < (profile.partnerCurrentAge || profile.currentAge))
      .reduce((sum, p) => sum + (p.taxFreeLumpSum || 0), 0);

    let primaryCumulativeTaxFreeDrawn = priorPrimaryDbLumpSum;
    let partnerCumulativeTaxFreeDrawn = priorPartnerDbLumpSum;
    let depletedAtAge: number | null = null;
    let partnerDead = false;
    let minPotBalance = pensionPot + isaPot + cashGiaPot;
    let minRealPotBalance = Number.POSITIVE_INFINITY;
    let retirementPotBalance = 0;

    let annuityPurchased = false;
    let partnerAnnuityPurchased = false;
    const historicAnnuityStreams: Array<{
      baseNominal: number;
      isInflationLinked: boolean;
      fixedEscalationRate?: number;
      purchaseYearOffset: number;
      durationOption: string;
      durationUntilAge: number;
      owner: 'primary' | 'partner';
      purchaseInflationFactor: number;
    }> = [];

    let cumulativeInflationFactor = 1.0;
    let cumulativeTripleLockFactor = 1.0;
    const dbStartInflation: Record<string, number> = {};
    const trajectory: HistoricYearSnapshot[] = [];

    for (let yr = 0; yr < numYears; yr++) {
      const age = safeCurrentAge + yr;
      const partnerAge = age + ((profile.partnerCurrentAge ?? profile.currentAge) - profile.currentAge);

      // Partner Mortality Inheritance (start of year loop, matching projectionEngine.ts)
      if (profile.isCouplePlanning && !partnerDead && partnerAge >= (profile.partnerLifeExpectancyAge ?? profile.lifeExpectancyAge ?? 95)) {
        partnerDead = true;

        // Pre-75 vs Post-75 Partner Death Beneficiary FAD (ITEPA 2003 s.579CZA)
        if (partnerAge < 75) {
          primaryTaxFreeInheritedPensionPot += partnerPensionPot;
        } else {
          primaryCrystallisedPot += partnerPensionPot;
        }
        primaryPensionPot = primaryUncrystallisedPot + primaryCrystallisedPot + primaryTaxFreeInheritedPensionPot;

        partnerPensionPot = 0;
        partnerUncrystallisedPot = 0;
        partnerCrystallisedPot = 0;

        primarySsIsaPot += partnerSsIsaPot;
        primaryCashIsaPot += partnerCashIsaPot;
        primaryLisaPot += partnerLisaPot;
        partnerSsIsaPot = 0;
        partnerCashIsaPot = 0;
        partnerLisaPot = 0;
        primaryGiaPot += partnerGiaPot;
        primaryCashSavingsPot += partnerCashSavingsPot;
        const inheritedPb = partnerPremiumBondsPot;
        partnerGiaPot = 0;
        partnerCashSavingsPot = 0;
        partnerPremiumBondsPot = 0;
        if (inheritedPb > 0) {
          const pbHeadroom = Math.max(0, 50000 - primaryPremiumBondsPot);
          const toPb = Math.min(inheritedPb, pbHeadroom);
          primaryPremiumBondsPot += toPb;
          primaryCashSavingsPot += inheritedPb - toPb;
        }

        pensionPot = primaryPensionPot + partnerPensionPot;
        syncIsaAggregates();
        syncCashGiaAggregates();
      }

      const effRetAge = getEffectiveRetirementAge(profile, false);
      const isRetired = age >= effRetAge;
      const partnerRetireAge = profile.isCouplePlanning ? getEffectiveRetirementAge(profile, true) : effRetAge;
      const isPartnerRetired = profile.isCouplePlanning ? (partnerAge >= partnerRetireAge) : false;
      const isFullyRetired = profile.isCouplePlanning ? (isRetired && isPartnerRetired) : isRetired;
      const isPhasedPrimary = profile.crystallisationMode === 'phased_tranches';
      const isPhasedPartner = profile.partnerCrystallisationMode === 'phased_tranches';
      const canAccessPension = age >= pensionAccessAge;
      const partnerCanAccessPension = profile.isCouplePlanning && !partnerDead && partnerAge >= partnerPensionAccessAge;
      const calendarYear = new Date().getFullYear() + yr;

      const hData = sequence[yr];
      const hInf = hData.inflation / 100;
      const currentProtectedCashBuffer = getProtectedCashBufferForAge(profile, age, cumulativeInflationFactor);

      const getHouseholdCashBufferFloors = (): { priFloor: number; partFloor: number } => {
        if (currentProtectedCashBuffer <= 0) return { priFloor: 0, partFloor: 0 };
        const coupleActive = Boolean(profile.isCouplePlanning && !partnerDead);
        const totalCashSav = primaryCashSavingsPot + (coupleActive ? partnerCashSavingsPot : 0);
        if (totalCashSav <= currentProtectedCashBuffer) {
          return {
            priFloor: primaryCashSavingsPot,
            partFloor: coupleActive ? partnerCashSavingsPot : 0,
          };
        }
        if (!coupleActive || partnerCashSavingsPot <= 0) {
          return { priFloor: Math.min(primaryCashSavingsPot, currentProtectedCashBuffer), partFloor: 0 };
        }
        if (primaryCashSavingsPot <= 0) {
          return { priFloor: 0, partFloor: Math.min(partnerCashSavingsPot, currentProtectedCashBuffer) };
        }
        const priFloor = Math.min(primaryCashSavingsPot, currentProtectedCashBuffer * (primaryCashSavingsPot / totalCashSav));
        const partFloor = Math.min(partnerCashSavingsPot, Math.max(0, currentProtectedCashBuffer - priFloor));
        return { priFloor, partFloor };
      };

      const getSpendableCashGiaForOwner = (owner: 'primary' | 'partner'): number => {
        const { priFloor, partFloor } = getHouseholdCashBufferFloors();
        if (owner === 'primary') {
          return Math.max(0, primaryCashSavingsPot - priFloor) + primaryPremiumBondsPot + primaryGiaPot;
        }
        return Math.max(0, partnerCashSavingsPot - partFloor) + partnerPremiumBondsPot + partnerGiaPot;
      };

      // Intra-year trackers
      let primaryIsaSubscribedThisYear = 0;
      let partnerIsaSubscribedThisYear = 0;
      let primaryLisaSubscribedThisYear = 0;
      let partnerLisaSubscribedThisYear = 0;
      let primarySippNoEarningsNetUsedThisYear = 0;
      let partnerSippNoEarningsNetUsedThisYear = 0;
      let primaryTaxableDrawnThisYear = 0;
      let partnerTaxableDrawnThisYear = 0;
      let spentOrDebtThisYear = 0;

      // Precompute accumulation tax results for working person(s) (with optional salary & contribution escalation)
      const histCalendarYr = new Date().getFullYear() + yr;
      const primaryTransitionWorkFrac = isRetired
        ? getPrimaryTransitionWorkingFraction(profile, histCalendarYr, age, effRetAge)
        : 0;
      const priHistWorkScale = !isRetired ? 1 : primaryTransitionWorkFrac;
      const {
        evalProfile: taxEvalProfile,
        evalPrimaryPots: taxEvalPrimaryPots,
        evalPartnerPots: taxEvalPartnerPots,
      } = buildEscalatedTaxInputs(profile, cleanPots, partnerPots, yr);
      const priHistTaxProfile = primaryTransitionWorkFrac > 0
        ? { ...taxEvalProfile, targetRetirementInputMode: 'age' as const, targetRetirementAge: age + 1 }
        : taxEvalProfile;
      const priHistTaxEvalAge = primaryTransitionWorkFrac > 0
        ? getPrimaryTransitionBiologicalAge(profile, age)
        : age;
      const primaryTaxThisYr = priHistWorkScale > 0 ? calculateUKTax(priHistTaxProfile, taxEvalPrimaryPots, false, priHistTaxEvalAge) : null;
      const partnerTaxThisYr = (profile.isCouplePlanning && !partnerDead && !isPartnerRetired)
        ? calculatePartnerUKTax(taxEvalProfile, taxEvalPartnerPots, partnerAge)
        : null;

      let primaryRegularIsaAnnual = 0;
      let primaryRegularLisaAnnual = 0;
      let primaryRegularLisaBonus = 0;
      if (primaryTaxThisYr && priHistWorkScale > 0) {
        primaryRegularIsaAnnual = (primaryTaxThisYr.regularIsaContributionsAnnual ?? primaryTaxThisYr.totalIsaContributionsAnnual ?? 0) * priHistWorkScale;
        const activeRegLisa = ((cleanPots.lisaMonthlyContribution || 0) * 12
          + (profile.oneOffContributions || [])
            .filter((c) => c.enabled && c.frequency === 'regular_monthly' && (c.owner || 'primary') !== 'partner' && c.targetPot === 'lisa'
              && (c.startAge === undefined || age >= c.startAge) && (c.endAge === undefined || age <= c.endAge))
            .reduce((s, c) => s + (c.grossAmount || 0) * 12, 0)) * priHistWorkScale;
        primaryRegularLisaAnnual = age < 50 ? Math.min(activeRegLisa, lisaLimit, primaryRegularIsaAnnual) : 0;
        primaryRegularLisaBonus = primaryRegularLisaAnnual * 0.25;
        primaryIsaSubscribedThisYear = Math.min(isaLimit, primaryRegularIsaAnnual);
        primaryLisaSubscribedThisYear = primaryRegularLisaAnnual;
      }

      let partnerRegularIsaAnnual = 0;
      let partnerRegularLisaAnnual = 0;
      let partnerRegularLisaBonus = 0;
      if (partnerTaxThisYr) {
        partnerRegularIsaAnnual = partnerTaxThisYr.regularIsaContributionsAnnual ?? partnerTaxThisYr.totalIsaContributionsAnnual ?? 0;
        const activePartRegLisa = (partnerPots.lisaMonthlyContribution || 0) * 12
          + (profile.oneOffContributions || [])
            .filter((c) => c.enabled && c.frequency === 'regular_monthly' && c.owner === 'partner' && c.targetPot === 'lisa'
              && (c.startAge === undefined || partnerAge >= c.startAge) && (c.endAge === undefined || partnerAge <= c.endAge))
            .reduce((s, c) => s + (c.grossAmount || 0) * 12, 0);
        partnerRegularLisaAnnual = partnerAge < 50 ? Math.min(activePartRegLisa, lisaLimit, partnerRegularIsaAnnual) : 0;
        partnerRegularLisaBonus = partnerRegularLisaAnnual * 0.25;
        partnerIsaSubscribedThisYear = Math.min(isaLimit, partnerRegularIsaAnnual);
        partnerLisaSubscribedThisYear = partnerRegularLisaAnnual;
      }

      const partnerWorkingNetTakeHome = (isRetired && partnerTaxThisYr)
        ? Math.max(0, partnerTaxThisYr.netTakeHomePay ?? 0)
        : 0;
      const partnerWorkingGrossSalary = (isRetired && partnerTaxThisYr)
        ? Math.max(0, partnerTaxThisYr.adjustedNetIncome ?? profile.partnerGrossAnnualSalary ?? 0)
        : 0;

      const getAccessibleIsaNet = (owner: 'primary' | 'partner', includePenalisedLisa: boolean = false): number => {
        if (owner === 'partner') {
          const lisaNet = partnerAge >= LISA_PENALTY_FREE_AGE
            ? partnerLisaPot
            : (includePenalisedLisa ? partnerLisaPot * (1 - LISA_EARLY_WITHDRAWAL_PENALTY) : 0);
          return partnerSsIsaPot + partnerCashIsaPot + lisaNet;
        }
        const lisaNet = age >= LISA_PENALTY_FREE_AGE
          ? primaryLisaPot
          : (includePenalisedLisa ? primaryLisaPot * (1 - LISA_EARLY_WITHDRAWAL_PENALTY) : 0);
        return primarySsIsaPot + primaryCashIsaPot + lisaNet;
      };

      const getAccessiblePrimaryPensionPot = (): number =>
        canAccessPension ? primaryPensionPot : (primaryCrystallisedPot + primaryTaxFreeInheritedPensionPot);

      const deductProRata = (potType: 'pension' | 'isa' | 'cashGia', amount: number) => {
        if (potType === 'pension') {
          const priAvail = getAccessiblePrimaryPensionPot();
          const partAvail = partnerCanAccessPension ? partnerPensionPot : 0;
          const totalAvail = priAvail + partAvail;
          if (totalAvail > 0) {
            const priRatio = priAvail / totalAvail;
            const primaryDraw = amount * priRatio;
            const partnerDraw = amount * (1 - priRatio);
            const priTaxFreeInhDrawn = Math.min(primaryTaxFreeInheritedPensionPot, primaryDraw);
            primaryTaxFreeInheritedPensionPot -= priTaxFreeInhDrawn;
            const remPriDraw = Math.max(0, primaryDraw - priTaxFreeInhDrawn);
            const usePriUfplsFirst = Boolean(profile.preferUfplsFromUncrystallised) && canAccessPension;
            const priUncrystDrawn = canAccessPension
              ? (usePriUfplsFirst
                ? Math.min(primaryUncrystallisedPot, remPriDraw)
                : Math.min(primaryUncrystallisedPot, Math.max(0, remPriDraw - Math.min(primaryCrystallisedPot, remPriDraw))))
              : 0;
            const priCrystDrawn = usePriUfplsFirst
              ? Math.min(primaryCrystallisedPot, Math.max(0, remPriDraw - priUncrystDrawn))
              : Math.min(primaryCrystallisedPot, remPriDraw);
            primaryCrystallisedPot -= priCrystDrawn;
            primaryUncrystallisedPot -= priUncrystDrawn;
            primaryPensionPot = primaryCrystallisedPot + primaryUncrystallisedPot + primaryTaxFreeInheritedPensionPot;
            const priTf = Math.min(priUncrystDrawn * 0.25, Math.max(0, maxLsa - primaryCumulativeTaxFreeDrawn));
            primaryCumulativeTaxFreeDrawn += priTf;
            primaryTaxableDrawnThisYear += Math.max(0, (priCrystDrawn + priUncrystDrawn) - priTf);

            const partCrystDrawn = Math.min(partnerCrystallisedPot, partnerDraw);
            const partUncrystDrawn = Math.min(partnerUncrystallisedPot, Math.max(0, partnerDraw - partCrystDrawn));
            partnerCrystallisedPot -= partCrystDrawn;
            partnerUncrystallisedPot -= partUncrystDrawn;
            partnerPensionPot = partnerCrystallisedPot + partnerUncrystallisedPot;
            const partTf = Math.min(partUncrystDrawn * 0.25, Math.max(0, partnerMaxLsa - partnerCumulativeTaxFreeDrawn));
            partnerCumulativeTaxFreeDrawn += partTf;
            partnerTaxableDrawnThisYear += Math.max(0, (partCrystDrawn + partUncrystDrawn) - partTf);
            pensionPot = primaryPensionPot + partnerPensionPot;
          }
        } else if (potType === 'isa') {
          const priNet = getAccessibleIsaNet('primary');
          const partNet = (profile.isCouplePlanning && !partnerDead) ? getAccessibleIsaNet('partner') : 0;
          const totalNet = priNet + partNet;
          if (totalNet > 0) {
            const priRatio = priNet / totalNet;
            const priAmt = amount * priRatio;
            const partAmt = amount * (1 - priRatio);
            deductExplicit('isa', priAmt, 'primary');
            if (partAmt > 0) deductExplicit('isa', partAmt, 'partner');
          }
        } else if (potType === 'cashGia') {
          const priRatio = primaryCashGiaPot / (cashGiaPot || 1);
          const priAmt = amount * priRatio;
          const partAmt = amount * (1 - priRatio);
          const priBefore = primaryCashGiaPot;
          deductExplicit('cashGia', priAmt, 'primary', false);
          const priRem = Math.max(0, priAmt - (priBefore - primaryCashGiaPot));
          if (priRem > 0) deductExplicit('cashGia', priRem, 'primary', true);
          const partBefore = partnerCashGiaPot;
          deductExplicit('cashGia', partAmt, 'partner', false);
          const partRem = Math.max(0, partAmt - (partBefore - partnerCashGiaPot));
          if (partRem > 0) deductExplicit('cashGia', partRem, 'partner', true);
        }
      };
      const deductExplicit = (
        potType: 'pension' | 'isa' | 'cashGia',
        amount: number,
        owner: 'primary' | 'partner',
        allowDipProtectedBuffer: boolean = false,
        allowPenalisedLisa: boolean = false
      ): { grossDrawn: number; netReceived: number } => {
        if (amount <= 0) return { grossDrawn: 0, netReceived: 0 };
        if (potType === 'pension') {
          let actualDrawn = 0;
          if (owner === 'primary') {
            const priTaxFreeInhDrawn = Math.min(primaryTaxFreeInheritedPensionPot, amount);
            primaryTaxFreeInheritedPensionPot -= priTaxFreeInhDrawn;
            const remAfterInh = Math.max(0, amount - priTaxFreeInhDrawn);
            const usePriUfplsFirst = Boolean(profile.preferUfplsFromUncrystallised) && canAccessPension;
            const priUncrystDrawn = canAccessPension
              ? (usePriUfplsFirst
                ? Math.min(primaryUncrystallisedPot, remAfterInh)
                : Math.min(primaryUncrystallisedPot, Math.max(0, remAfterInh - Math.min(primaryCrystallisedPot, remAfterInh))))
              : 0;
            const priCrystDrawn = usePriUfplsFirst
              ? Math.min(primaryCrystallisedPot, Math.max(0, remAfterInh - priUncrystDrawn))
              : Math.min(primaryCrystallisedPot, remAfterInh);
            primaryCrystallisedPot -= priCrystDrawn;
            primaryUncrystallisedPot -= priUncrystDrawn;
            primaryPensionPot = primaryCrystallisedPot + primaryUncrystallisedPot + primaryTaxFreeInheritedPensionPot;
            actualDrawn = priTaxFreeInhDrawn + priCrystDrawn + priUncrystDrawn;
            const priTf = Math.min(priUncrystDrawn * 0.25, Math.max(0, maxLsa - primaryCumulativeTaxFreeDrawn));
            primaryCumulativeTaxFreeDrawn += priTf;
            primaryTaxableDrawnThisYear += Math.max(0, (priCrystDrawn + priUncrystDrawn) - priTf);
          } else {
            const partCrystDrawn = Math.min(partnerCrystallisedPot, amount);
            const partUncrystDrawn = Math.min(partnerUncrystallisedPot, Math.max(0, amount - partCrystDrawn));
            partnerCrystallisedPot -= partCrystDrawn;
            partnerUncrystallisedPot -= partUncrystDrawn;
            partnerPensionPot = partnerCrystallisedPot + partnerUncrystallisedPot;
            actualDrawn = partCrystDrawn + partUncrystDrawn;
            const partTf = Math.min(partUncrystDrawn * 0.25, Math.max(0, partnerMaxLsa - partnerCumulativeTaxFreeDrawn));
            partnerCumulativeTaxFreeDrawn += partTf;
            partnerTaxableDrawnThisYear += Math.max(0, actualDrawn - partTf);
          }
          pensionPot = primaryPensionPot + partnerPensionPot;
          return { grossDrawn: actualDrawn, netReceived: actualDrawn };
        } else if (potType === 'isa') {
          // Draw S&S ISA -> Cash ISA -> LISA (age >= 60 penalty-free; pre-60 LISA only when allowPenalisedLisa is true)
          const ownerAge = owner === 'partner' ? partnerAge : age;
          let remNet = amount;
          let grossDrawn = 0;
          let netReceived = 0;
          if (owner === 'primary') {
            const ssDraw = Math.min(primarySsIsaPot, remNet);
            primarySsIsaPot = Math.max(0, primarySsIsaPot - ssDraw);
            remNet -= ssDraw;
            grossDrawn += ssDraw;
            netReceived += ssDraw;
            const cashDraw = Math.min(primaryCashIsaPot, remNet);
            primaryCashIsaPot = Math.max(0, primaryCashIsaPot - cashDraw);
            remNet -= cashDraw;
            grossDrawn += cashDraw;
            netReceived += cashDraw;
            if (remNet > 0 && primaryLisaPot > 0 && (ownerAge >= LISA_PENALTY_FREE_AGE || allowPenalisedLisa)) {
              const lisaDraw = computeLisaWithdrawalForNetNeed(remNet, primaryLisaPot, ownerAge);
              primaryLisaPot = Math.max(0, primaryLisaPot - lisaDraw.grossDrawn);
              grossDrawn += lisaDraw.grossDrawn;
              netReceived += lisaDraw.netReceived;
            }
          } else {
            const ssDraw = Math.min(partnerSsIsaPot, remNet);
            partnerSsIsaPot = Math.max(0, partnerSsIsaPot - ssDraw);
            remNet -= ssDraw;
            grossDrawn += ssDraw;
            netReceived += ssDraw;
            const cashDraw = Math.min(partnerCashIsaPot, remNet);
            partnerCashIsaPot = Math.max(0, partnerCashIsaPot - cashDraw);
            remNet -= cashDraw;
            grossDrawn += cashDraw;
            netReceived += cashDraw;
            if (remNet > 0 && partnerLisaPot > 0 && (ownerAge >= LISA_PENALTY_FREE_AGE || allowPenalisedLisa)) {
              const lisaDraw = computeLisaWithdrawalForNetNeed(remNet, partnerLisaPot, ownerAge);
              partnerLisaPot = Math.max(0, partnerLisaPot - lisaDraw.grossDrawn);
              grossDrawn += lisaDraw.grossDrawn;
              netReceived += lisaDraw.netReceived;
            }
          }
          syncIsaAggregates();
          return { grossDrawn, netReceived };
        } else if (potType === 'cashGia') {
          const { priFloor, partFloor } = allowDipProtectedBuffer ? { priFloor: 0, partFloor: 0 } : getHouseholdCashBufferFloors();
          let rem = amount;
          if (owner === 'primary') {
            const availCash = Math.max(0, primaryCashSavingsPot - priFloor);
            if (availCash > 0 && rem > 0) {
              const d = Math.min(availCash, rem);
              primaryCashSavingsPot -= d;
              rem -= d;
            }
            if (primaryPremiumBondsPot > 0 && rem > 0) {
              const d = Math.min(primaryPremiumBondsPot, rem);
              primaryPremiumBondsPot -= d;
              rem -= d;
            }
            if (primaryGiaPot > 0 && rem > 0) {
              const d = Math.min(primaryGiaPot, rem);
              primaryGiaPot -= d;
              rem -= d;
            }
          } else {
            const availCash = Math.max(0, partnerCashSavingsPot - partFloor);
            if (availCash > 0 && rem > 0) {
              const d = Math.min(availCash, rem);
              partnerCashSavingsPot -= d;
              rem -= d;
            }
            if (partnerPremiumBondsPot > 0 && rem > 0) {
              const d = Math.min(partnerPremiumBondsPot, rem);
              partnerPremiumBondsPot -= d;
              rem -= d;
            }
            if (partnerGiaPot > 0 && rem > 0) {
              const d = Math.min(partnerGiaPot, rem);
              partnerGiaPot -= d;
              rem -= d;
            }
          }
          syncCashGiaAggregates();
          const drawn = Math.max(0, amount - rem);
          return { grossDrawn: drawn, netReceived: drawn };
        }
        return { grossDrawn: 0, netReceived: 0 };
      };
      const depositPremiumBondsWithCap = (amount: number, isPartner: boolean) => {
        if (amount <= 0) return;
        const PB_CAP = 50000;
        const canSpillToSpouse = Boolean(profile.isCouplePlanning && !partnerDead);
        if (isPartner) {
          const headroom = Math.max(0, PB_CAP - partnerPremiumBondsPot);
          const toPb = Math.min(amount, headroom);
          let overflow = Math.max(0, amount - toPb);
          partnerPremiumBondsPot += toPb;
          if (overflow > 0 && canSpillToSpouse) {
            const priHeadroom = Math.max(0, PB_CAP - primaryPremiumBondsPot);
            const toPriPb = Math.min(overflow, priHeadroom);
            primaryPremiumBondsPot += toPriPb;
            overflow = Math.max(0, overflow - toPriPb);
          }
          partnerCashSavingsPot += overflow;
        } else {
          const headroom = Math.max(0, PB_CAP - primaryPremiumBondsPot);
          const toPb = Math.min(amount, headroom);
          let overflow = Math.max(0, amount - toPb);
          primaryPremiumBondsPot += toPb;
          if (overflow > 0 && canSpillToSpouse) {
            const partHeadroom = Math.max(0, PB_CAP - partnerPremiumBondsPot);
            const toPartPb = Math.min(overflow, partHeadroom);
            partnerPremiumBondsPot += toPartPb;
            overflow = Math.max(0, overflow - toPartPb);
          }
          primaryCashSavingsPot += overflow;
        }
        syncCashGiaAggregates();
      };
      const addProRata = (
        potType: 'pension' | 'isa' | 'cashGia',
        amount: number,
        isPartner = false,
        subType: 'ss_isa' | 'cash_isa' | 'lisa' | 'gia' | 'cash_savings' | 'premium_bonds' = 'ss_isa'
      ) => {
        if (amount <= 0) return;
        if (potType === 'pension') {
          if (isPartner) {
            partnerUncrystallisedPot += amount;
            partnerPensionPot = partnerUncrystallisedPot + partnerCrystallisedPot;
          } else {
            primaryUncrystallisedPot += amount;
            primaryPensionPot = primaryUncrystallisedPot + primaryCrystallisedPot + primaryTaxFreeInheritedPensionPot;
          }
          pensionPot = primaryPensionPot + partnerPensionPot;
        } else if (potType === 'isa') {
          if (subType === 'cash_isa') {
            if (isPartner) partnerCashIsaPot += amount; else primaryCashIsaPot += amount;
          } else if (subType === 'lisa') {
            if (isPartner) partnerLisaPot += amount; else primaryLisaPot += amount;
          } else {
            if (isPartner) partnerSsIsaPot += amount; else primarySsIsaPot += amount;
          }
          syncIsaAggregates();
        } else if (potType === 'cashGia') {
          if (subType === 'premium_bonds') {
            depositPremiumBondsWithCap(amount, isPartner);
          } else if (subType === 'gia') {
            if (isPartner) partnerGiaPot += amount; else primaryGiaPot += amount;
            syncCashGiaAggregates();
          } else {
            if (isPartner) partnerCashSavingsPot += amount; else primaryCashSavingsPot += amount;
            syncCashGiaAggregates();
          }
        }
      };
      const depositToIsaWithCap = (
        amount: number,
        isPartner: boolean,
        isLisa: boolean = false,
        ownerAgeOverride?: number,
        bonusAllowed: boolean = true,
        isaSubType: 'ss_isa' | 'cash_isa' = 'ss_isa'
      ) => {
        if (amount <= 0) return;
        const evalAge = ownerAgeOverride ?? (isPartner ? partnerAge : age);
        const usedIsa = isPartner ? partnerIsaSubscribedThisYear : primaryIsaSubscribedThisYear;
        const remIsa = Math.max(0, isaLimit - usedIsa);
        if (isLisa) {
          const usedLisa = isPartner ? partnerLisaSubscribedThisYear : primaryLisaSubscribedThisYear;
          const remLisa = evalAge < 50 ? Math.max(0, Math.min(lisaLimit - usedLisa, remIsa)) : 0;
          const toLisa = Math.min(amount, remLisa);
          const overflow = Math.max(0, amount - toLisa);
          const bonus = (bonusAllowed && evalAge < 50 && toLisa > 0) ? toLisa * 0.25 : 0;
          if (toLisa > 0) {
            addProRata('isa', toLisa + bonus, isPartner, 'lisa');
            if (isPartner) {
              partnerIsaSubscribedThisYear += toLisa;
              partnerLisaSubscribedThisYear += toLisa;
            } else {
              primaryIsaSubscribedThisYear += toLisa;
              primaryLisaSubscribedThisYear += toLisa;
            }
          }
          if (overflow > 0) {
            addProRata('cashGia', overflow, isPartner, 'gia');
          }
        } else {
          const toIsa = Math.min(amount, remIsa);
          const overflow = Math.max(0, amount - toIsa);
          if (toIsa > 0) {
            addProRata('isa', toIsa, isPartner, isaSubType);
            if (isPartner) partnerIsaSubscribedThisYear += toIsa;
            else primaryIsaSubscribedThisYear += toIsa;
          }
          if (overflow > 0) {
            addProRata('cashGia', overflow, isPartner, isaSubType === 'cash_isa' ? 'cash_savings' : 'gia');
          }
        }
      };
      const allocatePclsToPots = (
        alloc: ReturnType<typeof allocateLumpSumToPots>,
        isPartner: boolean
      ) => {
        if (alloc.toSsIsa > 0) {
          depositToIsaWithCap(alloc.toSsIsa, isPartner, false, undefined, true, 'ss_isa');
        }
        if (alloc.toCashIsa > 0) {
          depositToIsaWithCap(alloc.toCashIsa, isPartner, false, undefined, true, 'cash_isa');
        }
        const otherPartner = profile.isCouplePlanning && !partnerDead ? !isPartner : isPartner;
        if ((alloc.toPartnerSsIsa ?? 0) > 0) {
          depositToIsaWithCap(alloc.toPartnerSsIsa!, otherPartner, false, undefined, true, 'ss_isa');
        }
        if ((alloc.toPartnerCashIsa ?? 0) > 0) {
          depositToIsaWithCap(alloc.toPartnerCashIsa!, otherPartner, false, undefined, true, 'cash_isa');
        }
        if ((alloc.toPremiumBonds ?? 0) > 0) {
          depositPremiumBondsWithCap(alloc.toPremiumBonds!, isPartner);
        }
        if (alloc.toGia > 0) {
          addProRata('cashGia', alloc.toGia, isPartner, 'gia');
        }
        if (alloc.toCashSavings > 0) {
          addProRata('cashGia', alloc.toCashSavings, isPartner, 'cash_savings');
        }
        spentOrDebtThisYear += alloc.spentOrDebt;
      };
      const computeSippGrossWithEligibility = (rawAmount: number, isPartner: boolean, isGrossInput: boolean): number => {
        if (rawAmount <= 0) return 0;
        if (isGrossInput) return rawAmount;
        const evalAge = isPartner ? partnerAge : age;
        if (evalAge >= 75) return rawAmount;
        const hasRelevantEarnings = isPartner
          ? (!isPartnerRetired && !partnerDead && (profile.partnerGrossAnnualSalary || 0) > 0)
          : (!isRetired && (profile.grossAnnualSalary || 0) > 0);
        if (hasRelevantEarnings) {
          return rawAmount * 1.25;
        }
        // Retired / no relevant UK earnings: HMRC basic-rate relief capped at £2,880 net (£3,600 gross) per tax year
        const usedNet = isPartner ? partnerSippNoEarningsNetUsedThisYear : primarySippNoEarningsNetUsedThisYear;
        const eligibleNet = Math.min(rawAmount, Math.max(0, 2880 - usedNet));
        if (isPartner) partnerSippNoEarningsNetUsedThisYear += eligibleNet;
        else primarySippNoEarningsNetUsedThisYear += eligibleNet;
        return rawAmount + eligibleNet * 0.25;
      };
      const growPots = (
        pensionReturn: number,
        isaReturn: number,
        giaReturn: number,
        cashIsaReturn: number = giaReturn,
        cashSavingsReturn: number = cashIsaReturn
      ) => {
        primaryUncrystallisedPot = Math.max(0, primaryUncrystallisedPot * (1 + pensionReturn));
        primaryCrystallisedPot = Math.max(0, primaryCrystallisedPot * (1 + pensionReturn));
        primaryTaxFreeInheritedPensionPot = Math.max(0, primaryTaxFreeInheritedPensionPot * (1 + pensionReturn));
        primaryPensionPot = primaryUncrystallisedPot + primaryCrystallisedPot + primaryTaxFreeInheritedPensionPot;
        partnerUncrystallisedPot = Math.max(0, partnerUncrystallisedPot * (1 + pensionReturn));
        partnerCrystallisedPot = Math.max(0, partnerCrystallisedPot * (1 + pensionReturn));
        partnerPensionPot = partnerUncrystallisedPot + partnerCrystallisedPot;
        pensionPot = primaryPensionPot + partnerPensionPot;
        primarySsIsaPot = Math.max(0, primarySsIsaPot * (1 + isaReturn));
        primaryCashIsaPot = Math.max(0, primaryCashIsaPot * (1 + cashIsaReturn));
        primaryLisaPot = Math.max(0, primaryLisaPot * (1 + isaReturn));
        partnerSsIsaPot = Math.max(0, partnerSsIsaPot * (1 + isaReturn));
        partnerCashIsaPot = Math.max(0, partnerCashIsaPot * (1 + cashIsaReturn));
        partnerLisaPot = Math.max(0, partnerLisaPot * (1 + isaReturn));
        syncIsaAggregates();
        primaryGiaPot = Math.max(0, primaryGiaPot * (1 + giaReturn));
        partnerGiaPot = Math.max(0, partnerGiaPot * (1 + giaReturn));
        primaryCashSavingsPot = Math.max(0, primaryCashSavingsPot * (1 + cashSavingsReturn));
        partnerCashSavingsPot = Math.max(0, partnerCashSavingsPot * (1 + cashSavingsReturn));
        const grownPriPb = Math.max(0, primaryPremiumBondsPot * (1 + cashSavingsReturn));
        if (grownPriPb > 50000) {
          primaryCashSavingsPot += grownPriPb - 50000;
          primaryPremiumBondsPot = 50000;
        } else {
          primaryPremiumBondsPot = grownPriPb;
        }
        const grownPartPb = Math.max(0, partnerPremiumBondsPot * (1 + cashSavingsReturn));
        if (grownPartPb > 50000) {
          partnerCashSavingsPot += grownPartPb - 50000;
          partnerPremiumBondsPot = 50000;
        } else {
          partnerPremiumBondsPot = grownPartPb;
        }
        syncCashGiaAggregates();
      };


      // Blended return based on dynamic asset allocation (default 40/50/10 retired matching defaultData.ts)
      const defaultPhaseAlloc: AssetAllocation = isFullyRetired
        ? { equityPercent: 40, bondPercent: 50, cashPercent: 10 }
        : { equityPercent: 80, bondPercent: 15, cashPercent: 5 };
      const rawPhaseAlloc = customAllocation || (profile.assetAllocationSplit?.enabled
        ? (isFullyRetired ? profile.assetAllocationSplit.decumulation : profile.assetAllocationSplit.accumulation)
        : defaultPhaseAlloc);
      const normalizedAlloc = normalizeAssetAllocation(rawPhaseAlloc, defaultPhaseAlloc);
      const eqRatio = normalizedAlloc.equityPercent / 100;
      const bondRatio = normalizedAlloc.bondPercent / 100;
      const cashRatio = normalizedAlloc.cashPercent / 100;
      
      const blendedGrossReturnRate = (
        eqRatio * (hData.equityReturn / 100) +
        bondRatio * (hData.bondReturn / 100) +
        cashRatio * (hData.cashReturn / 100)
      );

      // Compute pot-specific net returns by subtracting investment fees (Issue 1 fix)
      const fees = profile.investmentFees;
      const pensionFeePercent = getPotFeePercent(fees, 'primary', 'pension', {
        workplacePensionBalance: cleanPots.workplacePensionBalance,
        sippBalance: cleanPots.sippBalance,
      }) / 100;
      const isaFeePercent = getPotFeePercent(fees, 'primary', 'stocksAndSharesIsa') / 100;
      const cashIsaFeePercent = getPotFeePercent(fees, 'primary', 'cashIsa') / 100;
      const giaFeePercent = getPotFeePercent(fees, 'primary', 'gia') / 100;

      // Pot-specific returns: Pensions & S&S ISAs follow blended return; Cash ISA tracks historical Cash return; Cash/GIA leans defensive
      const cashGiaGrossReturnRate = 0.5 * (hData.cashReturn / 100) + 0.3 * (hData.bondReturn / 100) + 0.2 * (hData.equityReturn / 100);

      const pensionReturnRate = blendedGrossReturnRate - pensionFeePercent;
      const isaReturnRate = blendedGrossReturnRate - isaFeePercent;
      const cashIsaReturnRate = (hData.cashReturn / 100) - cashIsaFeePercent;
      const cashSavingsReturnRate = hData.cashReturn / 100;
      const cashGiaReturnRate = cashGiaGrossReturnRate - giaFeePercent;

      // Keep a blendedReturnRate for snapshot reporting (gross, for display purposes)
      const blendedReturnRate = blendedGrossReturnRate;

      if (age === effRetAge) {
        retirementPotBalance = pensionPot + isaPot + cashGiaPot;
      }

      const isUpfrontPrimary = (profile.crystallisationMode === 'upfront') || (!profile.crystallisationMode && profile.takeLumpSumAtStart);
      const isUpfrontPartner = (profile.partnerCrystallisationMode === 'upfront') || (!profile.partnerCrystallisationMode && (profile.partnerTakeLumpSumAtStart ?? profile.takeLumpSumAtStart));

      // Defined Benefit Pensions - evaluated before DC crystallisation so DB lump sum takes precedence & reserves LSA
      let primaryDbIncomeThisYr = 0;
      let partnerDbIncomeThisYr = 0;
      const activeDbPensions = (profile.dbPensions || []).filter((p) => p.enabled);
      activeDbPensions.forEach((db) => {
        const isPartner = db.owner === 'partner';
        if (isPartner && (!profile.isCouplePlanning || partnerDead)) return;
        const evalAge = isPartner ? partnerAge : age;
        const dbStartAge = db.startAge || 65;
        const dbEndOk = db.durationOption !== 'until_age' || db.endAge === undefined || evalAge <= db.endAge;
        if (evalAge >= dbStartAge && dbEndOk) {
          if (dbStartInflation[db.id] === undefined) {
            dbStartInflation[db.id] = cumulativeInflationFactor;
          }
          const startInflation = dbStartInflation[db.id] || 1;
          const dbInc = db.inflationLinked
            ? db.annualIncome * (cumulativeInflationFactor / startInflation)
            : db.annualIncome;
          if (isPartner) partnerDbIncomeThisYr += dbInc;
          else primaryDbIncomeThisYr += dbInc;
        }
        if (evalAge === dbStartAge && db.taxFreeLumpSum > 0) {
          const personMaxLsa = profile.isCouplePlanning && isPartner ? partnerMaxLsa : maxLsa;
          const cumTaxFree = profile.isCouplePlanning && isPartner ? partnerCumulativeTaxFreeDrawn : primaryCumulativeTaxFreeDrawn;
          const remLsa = Math.max(0, personMaxLsa - cumTaxFree);
          const lump = Math.min(db.taxFreeLumpSum, remLsa);
          if (isPartner) partnerCumulativeTaxFreeDrawn += lump;
          else primaryCumulativeTaxFreeDrawn += lump;
          if (db.targetPot === 'spend_clear_debt') {
            spentOrDebtThisYear += lump;
          } else if (db.targetPot === 'stocks_and_shares_isa' || db.targetPot === 'cash_isa') {
            depositToIsaWithCap(lump, isPartner, false, undefined, true, db.targetPot === 'cash_isa' ? 'cash_isa' : 'ss_isa');
          } else if (db.targetPot === 'lisa') {
            depositToIsaWithCap(lump, isPartner, true, evalAge, true);
          } else if (db.targetPot === 'premium_bonds') {
            depositPremiumBondsWithCap(lump, isPartner);
          } else if (db.targetPot === 'gia') {
            addProRata("cashGia", lump, isPartner, 'gia');
          } else {
            addProRata("cashGia", lump, isPartner, 'cash_savings');
          }
        }
      });
      const dbIncomeThisYr = primaryDbIncomeThisYr + partnerDbIncomeThisYr;

      // Phased Crystallisation Tranches - Primary (requires age >= pensionAccessAge)
      const primaryActiveTranches = (isPhasedPrimary && canAccessPension)
        ? (profile.crystallisationTranches || []).filter(
            (t) => t.enabled && (t.owner || 'primary') !== 'partner' && (
              t.frequency === 'recurring'
                ? (age >= t.age && (!t.endAge || age <= t.endAge))
                : (t.age === age)
            )
          )
        : [];
      if (primaryPensionPot > 0 && primaryActiveTranches.length > 0) {
        for (const tranche of primaryActiveTranches) {
          if (primaryPensionPot <= 0) break;
          const pclsPct = Math.min(25, Math.max(0, tranche.pclsPercent ?? 25)) / 100;
          const pendingPrimaryDbLumpSum = activeDbPensions
            .filter((db) => (db.owner || 'primary') !== 'partner' && (db.startAge || 65) > age && db.taxFreeLumpSum > 0)
            .reduce((sum, db) => sum + db.taxFreeLumpSum, 0);
          const remainingLsa = Math.max(0, maxLsa - primaryCumulativeTaxFreeDrawn - pendingPrimaryDbLumpSum);
          const maxGrossForLsa = pclsPct > 0 ? Math.floor(remainingLsa / pclsPct) : primaryUncrystallisedPot;
          const grossCrystallised = Math.min(primaryUncrystallisedPot, tranche.amount, maxGrossForLsa);
          if (grossCrystallised <= 0) continue;

          const pclsAmount = Math.min(grossCrystallised * pclsPct, remainingLsa);
          primaryUncrystallisedPot -= grossCrystallised;
          
          primaryCrystallisedPot += (grossCrystallised - pclsAmount);
          
          primaryPensionPot = primaryUncrystallisedPot + primaryCrystallisedPot + primaryTaxFreeInheritedPensionPot;
          primaryCumulativeTaxFreeDrawn += pclsAmount;
          const alloc = allocateLumpSumToPots(pclsAmount, tranche.targetPot || profile.lumpSumTargetPot, tranche.splits || profile.lumpSumSplits);
          allocatePclsToPots(alloc, false);
        }
        pensionPot = primaryPensionPot + partnerPensionPot;
        isaPot = primaryIsaPot + partnerIsaPot;
        cashGiaPot = primaryCashGiaPot + partnerCashGiaPot;
      }

      // Phased Crystallisation Tranches - Partner (requires partnerAge >= partnerPensionAccessAge)
      const partnerActiveTranches = (isPhasedPartner && partnerCanAccessPension)
        ? (profile.partnerCrystallisationTranches || profile.crystallisationTranches || []).filter(
            (t) => t.enabled && t.owner === 'partner' && (
              t.frequency === 'recurring'
                ? (partnerAge >= t.age && (!t.endAge || partnerAge <= t.endAge))
                : (t.age === partnerAge)
            )
          )
        : [];
      if (profile.isCouplePlanning && !partnerDead && partnerPensionPot > 0 && partnerActiveTranches.length > 0) {
        for (const tranche of partnerActiveTranches) {
          if (partnerPensionPot <= 0) break;
          const pclsPct = Math.min(25, Math.max(0, tranche.pclsPercent ?? 25)) / 100;
          const pendingPartnerDbLumpSum = activeDbPensions
            .filter((db) => db.owner === 'partner' && (db.startAge || 65) > partnerAge && db.taxFreeLumpSum > 0)
            .reduce((sum, db) => sum + db.taxFreeLumpSum, 0);
          const remainingLsa = Math.max(0, partnerMaxLsa - partnerCumulativeTaxFreeDrawn - pendingPartnerDbLumpSum);
          const maxGrossForLsa = pclsPct > 0 ? Math.floor(remainingLsa / pclsPct) : partnerUncrystallisedPot;
          const grossCrystallised = Math.min(partnerUncrystallisedPot, tranche.amount, maxGrossForLsa);
          if (grossCrystallised <= 0) continue;

          const pclsAmount = Math.min(grossCrystallised * pclsPct, remainingLsa);
          partnerUncrystallisedPot -= grossCrystallised;
          
          partnerCrystallisedPot += (grossCrystallised - pclsAmount);
          
          partnerPensionPot = partnerUncrystallisedPot + partnerCrystallisedPot;
          partnerCumulativeTaxFreeDrawn += pclsAmount;
          const alloc = allocateLumpSumToPots(pclsAmount, tranche.targetPot || profile.partnerLumpSumTargetPot || profile.lumpSumTargetPot, tranche.splits || profile.partnerLumpSumSplits || profile.lumpSumSplits);
          allocatePclsToPots(alloc, true);
        }
        pensionPot = primaryPensionPot + partnerPensionPot;
        isaPot = primaryIsaPot + partnerIsaPot;
        cashGiaPot = primaryCashGiaPot + partnerCashGiaPot;
      }

      // Upfront PCLS - Primary
      if (
        isUpfrontPrimary &&
        !pclsTaken &&
        age >= lumpSumTakeAge &&
        canAccessPension &&
        primaryUncrystallisedPot > 0 &&
        (profile.pclsLumpSumPercent ?? 25) > 0
      ) {
        const lumpSumPercent = Math.min(25, profile.pclsLumpSumPercent ?? 25) / 100;
        const pendingPrimaryDbLumpSum = activeDbPensions
          .filter((db) => (db.owner || 'primary') !== 'partner' && (db.startAge || 65) > age && db.taxFreeLumpSum > 0)
          .reduce((sum, db) => sum + db.taxFreeLumpSum, 0);
        const remainingLsa = Math.max(0, maxLsa - primaryCumulativeTaxFreeDrawn - pendingPrimaryDbLumpSum);
        const pclsAmount = Math.min(primaryUncrystallisedPot * lumpSumPercent, remainingLsa);
        const grossCrystallised = Math.min(primaryUncrystallisedPot, pclsAmount * 4);
        primaryUncrystallisedPot = Math.max(0, primaryUncrystallisedPot - grossCrystallised);
        primaryCrystallisedPot += Math.max(0, grossCrystallised - pclsAmount);
        
        primaryPensionPot = primaryUncrystallisedPot + primaryCrystallisedPot + primaryTaxFreeInheritedPensionPot;
        pensionPot = primaryPensionPot + partnerPensionPot;
        const alloc = allocateLumpSumToPots(pclsAmount, profile.lumpSumTargetPot, profile.lumpSumSplits);
        allocatePclsToPots(alloc, false);
        pclsTaken = true;
        primaryCumulativeTaxFreeDrawn += pclsAmount;
      }

      // Upfront PCLS - Partner
      if (
        profile.isCouplePlanning &&
        isUpfrontPartner &&
        !partnerDead && !partnerPclsTaken &&
        partnerAge >= partnerLumpSumTakeAge &&
        partnerCanAccessPension &&
        partnerUncrystallisedPot > 0 &&
        (profile.partnerPclsLumpSumPercent ?? 25) > 0
      ) {
        const lumpSumPercent = Math.min(25, profile.partnerPclsLumpSumPercent ?? 25) / 100;
        const pendingPartnerDbLumpSum = activeDbPensions
          .filter((db) => db.owner === 'partner' && (db.startAge || 65) > partnerAge && db.taxFreeLumpSum > 0)
          .reduce((sum, db) => sum + db.taxFreeLumpSum, 0);
        const remainingLsa = Math.max(0, partnerMaxLsa - partnerCumulativeTaxFreeDrawn - pendingPartnerDbLumpSum);
        const partnerPclsAmount = Math.min(partnerUncrystallisedPot * lumpSumPercent, remainingLsa);
        const grossCrystallised = Math.min(partnerUncrystallisedPot, partnerPclsAmount * 4);
        partnerUncrystallisedPot = Math.max(0, partnerUncrystallisedPot - grossCrystallised);
        partnerCrystallisedPot += Math.max(0, grossCrystallised - partnerPclsAmount);
        
        partnerPensionPot = partnerUncrystallisedPot + partnerCrystallisedPot;
        pensionPot = primaryPensionPot + partnerPensionPot;
        const alloc = allocateLumpSumToPots(partnerPclsAmount, profile.partnerLumpSumTargetPot || profile.lumpSumTargetPot, profile.partnerLumpSumSplits || profile.lumpSumSplits);
        allocatePclsToPots(alloc, true);
        partnerPclsTaken = true;
        partnerCumulativeTaxFreeDrawn += partnerPclsAmount;
      }

      // One-off lump sum contributions (flat nominal unless contrib.inflationLinked === true)
      (profile.oneOffContributions || []).filter((c) => c.enabled && c.frequency !== 'regular_monthly').forEach((contrib) => {
        const isPartner = contrib.owner === 'partner';
        if (isPartner && (!profile.isCouplePlanning || partnerDead)) return;
        let cYear: number | undefined;
        if (contrib.date) cYear = parseInt(contrib.date.split('-')[0], 10);
        if (cYear !== undefined && cYear === calendarYear) {
          const rawGross = contrib.grossAmount || 0;
          const gross = contrib.inflationLinked === true ? rawGross * cumulativeInflationFactor : rawGross;
          if (gross > 0) {
            const evalAge = isPartner ? partnerAge : age;
            if (contrib.targetPot === 'workplace_pension') {
              addProRata("pension", gross, isPartner);
            } else if (contrib.targetPot === 'sipp') {
              const sippGross = contrib.sippContributionType === 'employer'
                ? gross
                : computeSippGrossWithEligibility(gross, isPartner, contrib.sippContributionType === 'gross');
              addProRata("pension", sippGross, isPartner);
            } else if (contrib.targetPot === 'stocks_and_shares_isa' || contrib.targetPot === 'cash_isa') {
              depositToIsaWithCap(gross, isPartner, false, undefined, true, contrib.targetPot === 'cash_isa' ? 'cash_isa' : 'ss_isa');
            } else if (contrib.targetPot === 'lisa') {
              depositToIsaWithCap(gross, isPartner, true, evalAge, true);
            } else if ((contrib.targetPot as string) === 'premium_bonds') {
              depositPremiumBondsWithCap(gross, isPartner);
            } else if (contrib.targetPot === 'gia') {
              addProRata("cashGia", gross, isPartner, 'gia');
            } else {
              addProRata("cashGia", gross, isPartner, 'cash_savings');
            }
          }
        }
      });

      // Pot transfers
      (profile.potTransfers || []).filter((t) => t.enabled).forEach((transfer) => {
        const isSrcPartner = (transfer.owner || 'primary') === 'partner';
        const isDstPartner = (transfer.destinationOwner || transfer.owner || 'primary') === 'partner';
        if ((isSrcPartner || isDstPartner) && (!profile.isCouplePlanning || partnerDead)) return;

        let match = false;
        if (transfer.transferDate) {
          const transferYear = parseTransferYear(transfer.transferDate);
          if (transferYear !== undefined && transferYear === calendarYear) match = true;
        } else if (transfer.transferAge !== undefined && transfer.transferAge > 0) {
          const evalAge = isSrcPartner ? partnerAge : age;
          if (evalAge === transfer.transferAge) match = true;
        }

        if (match) {
          const srcIsPension = transfer.sourcePot === 'workplace_pension' || transfer.sourcePot === 'sipp';
          const srcIsIsa = transfer.sourcePot === 'stocks_and_shares_isa' || transfer.sourcePot === 'cash_isa' || transfer.sourcePot === 'lisa';
          const srcIsLisa = transfer.sourcePot === 'lisa';
          const srcIsGiaCash = transfer.sourcePot === 'gia' || transfer.sourcePot === 'cash_savings' || (transfer.sourcePot as string) === 'premium_bonds';

          const dstIsSipp = transfer.destinationPot === 'sipp';
          const dstIsWorkplace = transfer.destinationPot === 'workplace_pension';
          const dstIsPension = dstIsSipp || dstIsWorkplace;
          const dstIsIsa = transfer.destinationPot === 'stocks_and_shares_isa' || transfer.destinationPot === 'cash_isa';
          const dstIsLisa = transfer.destinationPot === 'lisa';
          const dstIsGiaCash = transfer.destinationPot === 'gia' || transfer.destinationPot === 'cash_savings' || (transfer.destinationPot as string) === 'premium_bonds';

          // CRIT-06: Block pension -> non-pension transfers before pension access age (NMPA)
          const srcCanAccess = isSrcPartner ? partnerCanAccessPension : canAccessPension;
          if (srcIsPension && !dstIsPension && !srcCanAccess) {
            return;
          }

          let availableSrc: number;
          if (isSrcPartner) {
            availableSrc = srcIsPension
              ? partnerPensionPot
              : srcIsIsa
              ? partnerIsaPot
              : srcIsGiaCash
              ? partnerCashGiaPot
              : 0;
          } else {
            availableSrc = srcIsPension
              ? primaryPensionPot
              : srcIsIsa
              ? primaryIsaPot
              : srcIsGiaCash
              ? primaryCashGiaPot
              : 0;
          }

          const requestedTransfer = (transfer.amount != null && transfer.amount > 0) ? transfer.amount : availableSrc;
          let actualTransfer = Math.min(requestedTransfer, Math.max(0, availableSrc));

          const dstOwnerAge = isDstPartner ? partnerAge : age;

          // CRIT-05: Non-ISA -> ISA/LISA transfer capped at remaining ISA/LISA allowance (overflow stays in source)
          if (!srcIsIsa && (dstIsIsa || dstIsLisa)) {
            const dstIsaUsed = isDstPartner ? partnerIsaSubscribedThisYear : primaryIsaSubscribedThisYear;
            const remIsa = Math.max(0, isaLimit - dstIsaUsed);
            if (dstIsLisa) {
              const dstLisaUsed = isDstPartner ? partnerLisaSubscribedThisYear : primaryLisaSubscribedThisYear;
              const remLisa = dstOwnerAge < 50 ? Math.max(0, Math.min(lisaLimit - dstLisaUsed, remIsa)) : 0;
              actualTransfer = Math.min(actualTransfer, remLisa);
            } else {
              actualTransfer = Math.min(actualTransfer, remIsa);
            }
          }

          if (actualTransfer > 0) {
            // Deduct from source pot (for pensions, deduct crystallised first then uncrystallised so growPots never duplicates)
            let crystMoved = 0;
            let uncrystMoved = 0;
            let taxFreeInhMoved = 0;
            const deductCashGiaSubpot = (amt: number, isPartnerSrc: boolean, pref: string) => {
              let rem = amt;
              if (isPartnerSrc) {
                if (pref === 'gia') {
                  const d = Math.min(partnerGiaPot, rem); partnerGiaPot -= d; rem -= d;
                } else if (pref === 'premium_bonds') {
                  const d = Math.min(partnerPremiumBondsPot, rem); partnerPremiumBondsPot -= d; rem -= d;
                } else {
                  const d = Math.min(partnerCashSavingsPot, rem); partnerCashSavingsPot -= d; rem -= d;
                }
                if (rem > 0) { const d = Math.min(partnerCashSavingsPot, rem); partnerCashSavingsPot -= d; rem -= d; }
                if (rem > 0) { const d = Math.min(partnerPremiumBondsPot, rem); partnerPremiumBondsPot -= d; rem -= d; }
                if (rem > 0) { const d = Math.min(partnerGiaPot, rem); partnerGiaPot -= d; rem -= d; }
              } else {
                if (pref === 'gia') {
                  const d = Math.min(primaryGiaPot, rem); primaryGiaPot -= d; rem -= d;
                } else if (pref === 'premium_bonds') {
                  const d = Math.min(primaryPremiumBondsPot, rem); primaryPremiumBondsPot -= d; rem -= d;
                } else {
                  const d = Math.min(primaryCashSavingsPot, rem); primaryCashSavingsPot -= d; rem -= d;
                }
                if (rem > 0) { const d = Math.min(primaryCashSavingsPot, rem); primaryCashSavingsPot -= d; rem -= d; }
                if (rem > 0) { const d = Math.min(primaryPremiumBondsPot, rem); primaryPremiumBondsPot -= d; rem -= d; }
                if (rem > 0) { const d = Math.min(primaryGiaPot, rem); primaryGiaPot -= d; rem -= d; }
              }
              syncCashGiaAggregates();
            };
            if (isSrcPartner) {
              if (srcIsPension) {
                crystMoved = Math.min(partnerCrystallisedPot, actualTransfer);
                uncrystMoved = Math.min(partnerUncrystallisedPot, Math.max(0, actualTransfer - crystMoved));
                partnerCrystallisedPot -= crystMoved;
                partnerUncrystallisedPot -= uncrystMoved;
                partnerPensionPot = partnerCrystallisedPot + partnerUncrystallisedPot;
              } else if (srcIsIsa) {
                if (transfer.sourcePot === 'cash_isa') {
                  const fromCash = Math.min(partnerCashIsaPot, actualTransfer);
                  partnerCashIsaPot = Math.max(0, partnerCashIsaPot - fromCash);
                  partnerSsIsaPot = Math.max(0, partnerSsIsaPot - Math.max(0, actualTransfer - fromCash));
                } else if (transfer.sourcePot === 'lisa') {
                  const fromLisa = Math.min(partnerLisaPot, actualTransfer);
                  partnerLisaPot = Math.max(0, partnerLisaPot - fromLisa);
                  partnerSsIsaPot = Math.max(0, partnerSsIsaPot - Math.max(0, actualTransfer - fromLisa));
                } else {
                  const fromSs = Math.min(partnerSsIsaPot, actualTransfer);
                  partnerSsIsaPot = Math.max(0, partnerSsIsaPot - fromSs);
                  partnerCashIsaPot = Math.max(0, partnerCashIsaPot - Math.max(0, actualTransfer - fromSs));
                }
              } else if (srcIsGiaCash) {
                deductCashGiaSubpot(actualTransfer, true, transfer.sourcePot);
              }
            } else {
              if (srcIsPension) {
                crystMoved = Math.min(primaryCrystallisedPot, actualTransfer);
                uncrystMoved = Math.min(primaryUncrystallisedPot, Math.max(0, actualTransfer - crystMoved));
                taxFreeInhMoved = Math.min(primaryTaxFreeInheritedPensionPot, Math.max(0, actualTransfer - crystMoved - uncrystMoved));
                primaryCrystallisedPot -= crystMoved;
                primaryUncrystallisedPot -= uncrystMoved;
                primaryTaxFreeInheritedPensionPot = Math.max(0, primaryTaxFreeInheritedPensionPot - taxFreeInhMoved);
                primaryPensionPot = primaryCrystallisedPot + primaryUncrystallisedPot + primaryTaxFreeInheritedPensionPot;
              } else if (srcIsIsa) {
                if (transfer.sourcePot === 'cash_isa') {
                  const fromCash = Math.min(primaryCashIsaPot, actualTransfer);
                  primaryCashIsaPot = Math.max(0, primaryCashIsaPot - fromCash);
                  primarySsIsaPot = Math.max(0, primarySsIsaPot - Math.max(0, actualTransfer - fromCash));
                } else if (transfer.sourcePot === 'lisa') {
                  const fromLisa = Math.min(primaryLisaPot, actualTransfer);
                  primaryLisaPot = Math.max(0, primaryLisaPot - fromLisa);
                  primarySsIsaPot = Math.max(0, primarySsIsaPot - Math.max(0, actualTransfer - fromLisa));
                } else {
                  const fromSs = Math.min(primarySsIsaPot, actualTransfer);
                  primarySsIsaPot = Math.max(0, primarySsIsaPot - fromSs);
                  primaryCashIsaPot = Math.max(0, primaryCashIsaPot - Math.max(0, actualTransfer - fromSs));
                }
              } else if (srcIsGiaCash) {
                deductCashGiaSubpot(actualTransfer, false, transfer.sourcePot);
              }
            }
            pensionPot = primaryPensionPot + partnerPensionPot;
            syncIsaAggregates();
            syncCashGiaAggregates();

            if (dstIsPension) {
              if (srcIsPension) {
                // Pension -> Pension: preserve crystallised / uncrystallised split, NO +25% relief
                if (isDstPartner) {
                  partnerCrystallisedPot += crystMoved + taxFreeInhMoved;
                  partnerUncrystallisedPot += uncrystMoved;
                  partnerPensionPot = partnerCrystallisedPot + partnerUncrystallisedPot;
                } else {
                  primaryCrystallisedPot += crystMoved;
                  primaryUncrystallisedPot += uncrystMoved;
                  primaryTaxFreeInheritedPensionPot += taxFreeInhMoved;
                  primaryPensionPot = primaryCrystallisedPot + primaryUncrystallisedPot + primaryTaxFreeInheritedPensionPot;
                }
                pensionPot = primaryPensionPot + partnerPensionPot;
              } else {
                const addedPension = dstIsSipp
                  ? computeSippGrossWithEligibility(actualTransfer, isDstPartner, false)
                  : actualTransfer;
                addProRata("pension", addedPension, isDstPartner);
              }
            } else if (dstIsIsa || dstIsLisa) {
              let addedIsa = actualTransfer;
              if (!srcIsIsa) {
                if (isDstPartner) partnerIsaSubscribedThisYear += actualTransfer;
                else primaryIsaSubscribedThisYear += actualTransfer;
              }
              if (dstIsLisa && dstOwnerAge < 50 && !srcIsLisa) {
                const dstLisaUsed = isDstPartner ? partnerLisaSubscribedThisYear : primaryLisaSubscribedThisYear;
                const eligibleForBonus = Math.min(actualTransfer, Math.max(0, lisaLimit - dstLisaUsed));
                addedIsa += eligibleForBonus * 0.25;
                if (isDstPartner) partnerLisaSubscribedThisYear += eligibleForBonus;
                else primaryLisaSubscribedThisYear += eligibleForBonus;
              }
              addProRata("isa", addedIsa, isDstPartner, dstIsLisa ? 'lisa' : (transfer.destinationPot === 'cash_isa' ? 'cash_isa' : 'ss_isa'));
            } else if (dstIsGiaCash) {
              if ((transfer.destinationPot as string) === 'premium_bonds') {
                depositPremiumBondsWithCap(actualTransfer, isDstPartner);
              } else if (transfer.destinationPot === 'gia') {
                addProRata("cashGia", actualTransfer, isDstPartner, 'gia');
              } else {
                addProRata("cashGia", actualTransfer, isDstPartner, 'cash_savings');
              }
            }
          }
        }
      });

      // Property Downsizing & Equity Release (net of remaining mortgage balance cleared at downsizeAge)
      const mortgageStep = mortgageSchedule.get(age);
      if (
        profile.propertyDownsizePlan?.enabled &&
        !downsized &&
        age === profile.propertyDownsizePlan.downsizeAge
      ) {
        const dp = profile.propertyDownsizePlan;
        const yearsToDownsize = Math.max(0, dp.downsizeAge - safeCurrentAge);
        const futurePropVal = (dp.currentPropertyValue || 0) * Math.pow(1 + (dp.expectedAnnualGrowthRate || 0) / 100, yearsToDownsize);
        const sellingCosts = futurePropVal * ((dp.sellingCostsPercent || 0) / 100);
        const futureNewCost = (dp.targetNewPropertyCostToday || 0) * cumulativeInflationFactor;
        const sdlt = calculateUKStampDuty(futureNewCost, Boolean(dp.stampDutySecondHomeSurcharge));
        const remainingMortgage = mortgageStep ? mortgageStep.openingBalance : 0;
        const netEquity = Math.max(0, futurePropVal - sellingCosts - futureNewCost - sdlt - remainingMortgage);
        if (netEquity > 0) {
          if (dp.destinationPot === 'isa' || dp.destinationPot === 'cash_isa') {
            depositToIsaWithCap(netEquity, false, false, undefined, true, dp.destinationPot === 'cash_isa' ? 'cash_isa' : 'ss_isa');
          } else if ((dp.destinationPot as string) === 'premium_bonds') {
            depositPremiumBondsWithCap(netEquity, false);
          } else if (dp.destinationPot === 'gia') {
            addProRata('cashGia', netEquity, false, 'gia');
          } else {
            addProRata('cashGia', netEquity, false, 'cash_savings');
          }
        }
        downsized = true;
      }

      // Mortgage scheduled lump sum overpayments & retirement lump-sum payoff (offset by spentOrDebt lump sums)
      if (mortgageStep) {
        const deductMortgageCapital = (amt: number, src: string) => {
          let rem = amt;
          if (rem <= 0) return;
          if (src === 'stocks_and_shares_isa' || src === 'cash_isa' || src === 'isa') {
            const dIsa = Math.min(isaPot, rem);
            if (dIsa > 0) { deductProRata('isa', dIsa); rem -= dIsa; }
            if (rem > 0 && cashGiaPot > 0) { const dC = Math.min(cashGiaPot, rem); deductProRata('cashGia', dC); rem -= dC; }
          } else if (src === 'pension_lump_sum' && (canAccessPension || partnerCanAccessPension) && pensionPot > 0) {
            const dP = Math.min(pensionPot, rem);
            if (dP > 0) { deductProRata('pension', dP); rem -= dP; }
            if (rem > 0 && cashGiaPot > 0) { const dC = Math.min(cashGiaPot, rem); deductProRata('cashGia', dC); rem -= dC; }
            if (rem > 0 && isaPot > 0) { const dI = Math.min(isaPot, rem); deductProRata('isa', dI); rem -= dI; }
          } else if (src !== 'custom') {
            const dC = Math.min(cashGiaPot, rem);
            if (dC > 0) { deductProRata('cashGia', dC); rem -= dC; }
            if (rem > 0 && isaPot > 0) { const dI = Math.min(isaPot, rem); deductProRata('isa', dI); rem -= dI; }
          }
        };
        for (const ls of mortgageStep.scheduledLumpSumSources) {
          deductMortgageCapital(ls.amount, ls.source);
        }
        const rawPayoff = mortgageStep.retirementPayoffAmount + mortgageStep.ercPenaltyPaid;
        if (rawPayoff > 0) {
          const debtOffset = Math.min(spentOrDebtThisYear, rawPayoff);
          spentOrDebtThisYear -= debtOffset;
          const remainingPayoff = rawPayoff - debtOffset;
          if (remainingPayoff > 0) {
            deductMortgageCapital(remainingPayoff, mortgageStep.payoffSourcePot);
          }
        }
      }

      // Gilt Ladder Purchase & Maturities (Primary & Partner)
      const fundGiltLadder = (
        upfrontCost: number,
        source: string,
        owner: 'primary' | 'partner'
      ): number => {
        if (upfrontCost <= 0) return 0;
        let rem = upfrontCost;
        const other: 'primary' | 'partner' = owner === 'primary' ? 'partner' : 'primary';
        const allowOther = profile.isCouplePlanning && !partnerDead;
        const drawFrom = (pot: 'cashGia' | 'isa' | 'pension', who: 'primary' | 'partner') => {
          if (rem <= 0) return;
          if (pot === 'pension') {
            const access = who === 'primary' ? canAccessPension : partnerCanAccessPension;
            if (!access) return;
            const avail = who === 'primary' ? primaryPensionPot : partnerPensionPot;
            const d = Math.min(avail, rem);
            if (d > 0) { deductExplicit('pension', d, who); rem -= d; }
          } else if (pot === 'isa') {
            const avail = who === 'primary' ? primaryIsaPot : partnerIsaPot;
            if (avail > 0 && rem > 0) {
              const { netReceived } = deductExplicit('isa', rem, who);
              rem = Math.max(0, rem - netReceived);
            }
          } else {
            const avail = who === 'primary' ? primaryCashGiaPot : partnerCashGiaPot;
            const d = Math.min(avail, rem);
            if (d > 0) { deductExplicit('cashGia', d, who); rem -= d; }
          }
        };

        if (source === 'gia' || source === 'cash') {
          drawFrom('cashGia', owner);
          if (allowOther) drawFrom('cashGia', other);
        } else if (source === 'isa') {
          drawFrom('isa', owner);
          if (allowOther) drawFrom('isa', other);
        } else if (source === 'pension') {
          drawFrom('pension', owner);
        } else {
          // blended
          drawFrom('cashGia', owner);
          drawFrom('isa', owner);
          if (allowOther) {
            drawFrom('cashGia', other);
            drawFrom('isa', other);
          }
        }
        const funded = upfrontCost - rem;
        return upfrontCost > 0 ? funded / upfrontCost : 0;
      };

      if (isGiltLadderEnabled && giltLadderSummary && !giltLadderPurchased) {
        const giltPurchaseAge = Math.max(
          safeCurrentAge,
          profile.giltLadderConfig!.purchaseAge || profile.giltLadderConfig!.startAge || effRetAge
        );
        if (age >= giltPurchaseAge) {
          giltFundedFraction = fundGiltLadder(
            giltLadderSummary.totalUpfrontCost,
            profile.giltLadderConfig!.fundingSource || 'gia',
            'primary'
          );
          giltLadderPurchased = true;
        }
      }

      if (isPartnerGiltLadderEnabled && partnerGiltLadderSummary && !partnerGiltLadderPurchased && !partnerDead) {
        const partnerGiltPurchaseAge = Math.max(
          profile.partnerCurrentAge ?? safeCurrentAge,
          profile.partnerGiltLadderConfig!.purchaseAge || profile.partnerGiltLadderConfig!.startAge || partnerRetireAge
        );
        if (partnerAge >= partnerGiltPurchaseAge) {
          partnerGiltFundedFraction = fundGiltLadder(
            partnerGiltLadderSummary.totalUpfrontCost,
            profile.partnerGiltLadderConfig!.fundingSource || 'gia',
            'partner'
          );
          partnerGiltLadderPurchased = true;
        }
      }

      let primaryGiltIncomeThisYear = 0;
      if (isGiltLadderEnabled && giltLadderSummary && giltLadderPurchased && giltFundedFraction > 0) {
        const activeRung = giltLadderSummary.rungs.find((r) => r.age === age);
        if (activeRung) {
          primaryGiltIncomeThisYear = activeRung.totalNetPayout * giltFundedFraction;
        }
      }
      let partnerGiltIncomeThisYear = 0;
      if (isPartnerGiltLadderEnabled && partnerGiltLadderSummary && partnerGiltLadderPurchased && partnerGiltFundedFraction > 0 && !partnerDead) {
        const activeRung = partnerGiltLadderSummary.rungs.find((r) => r.age === partnerAge);
        if (activeRung) {
          partnerGiltIncomeThisYear = activeRung.totalNetPayout * partnerGiltFundedFraction;
        }
      }
      const unmaturedGiltValue =
        (isGiltLadderEnabled && giltLadderSummary && giltLadderPurchased && giltFundedFraction > 0
          ? giltLadderSummary.rungs.filter((r) => r.age > age).reduce((s, r) => s + r.purchaseCost, 0) * giltFundedFraction
          : 0)
        + (isPartnerGiltLadderEnabled && partnerGiltLadderSummary && partnerGiltLadderPurchased && partnerGiltFundedFraction > 0 && !partnerDead
          ? partnerGiltLadderSummary.rungs.filter((r) => r.age > partnerAge).reduce((s, r) => s + r.purchaseCost, 0) * partnerGiltFundedFraction
          : 0);

      // Fixed Income Streams (Taxable vs Tax-Free e.g. PIP/Disability)
      let primaryTaxableFixedIncomeThisYr = 0;
      let partnerTaxableFixedIncomeThisYr = 0;
      let primaryTaxFreeFixedIncomeThisYr = 0;
      let partnerTaxFreeFixedIncomeThisYr = 0;
      (profile.fixedIncomeStreams || []).filter((s) => s.enabled).forEach((s) => {
        const isPartner = (s.owner || 'primary') === 'partner';
        if (isPartner && (!profile.isCouplePlanning || partnerDead)) return;
        const evalAge = isPartner ? partnerAge : age;
        if (evalAge >= s.startAge && (s.endAge === undefined || evalAge <= s.endAge)) {
          const inc = s.inflationLinked ? s.annualAmount * cumulativeInflationFactor : s.annualAmount;
          if (s.type === 'taxable') {
            if (isPartner) partnerTaxableFixedIncomeThisYr += inc;
            else primaryTaxableFixedIncomeThisYr += inc;
          } else {
            if (isPartner) partnerTaxFreeFixedIncomeThisYr += inc;
            else primaryTaxFreeFixedIncomeThisYr += inc;
          }
        }
      });

      // State Pensions (Primary + Partner if couple mode)
      let primaryStatePensionThisYr = 0;
      let partnerStatePensionThisYr = 0;
      const primaryDeferralYears = profile.statePensionDeferralYears || 0;
      const primaryDeferralBoost = 1 + (0.058 * primaryDeferralYears);
      if ((profile.includeStatePension ?? true) && age >= (profile.statePensionAge || 67) + primaryDeferralYears) {
        const primaryYears = Math.min(35, profile.qualifyingYears ?? 35);
        if (primaryYears >= 10) {
          const primaryFull = profile.fullStatePensionAmount ?? STATE_PENSION_FULL_ANNUAL;
          const primaryAnnualCalculated = Math.round((primaryYears / 35) * primaryFull * 100) / 100;
          const spAmount = profile.statePensionAmountAnnual ?? primaryAnnualCalculated;
          const primaryTripleLock = profile.enableTripleLock ?? true;
          primaryStatePensionThisYr += spAmount * (primaryTripleLock ? cumulativeTripleLockFactor : cumulativeInflationFactor) * primaryDeferralBoost;
        }
      }
      if (profile.isCouplePlanning && !partnerDead && (profile.partnerIncludeStatePension ?? true)) {
        const partnerDeferralYears = profile.partnerStatePensionDeferralYears || 0;
        const partnerDeferralBoost = 1 + (0.058 * partnerDeferralYears);
        if (partnerAge >= (profile.partnerStatePensionAge || 67) + partnerDeferralYears) {
          const partnerYears = Math.min(35, profile.partnerQualifyingYears ?? 35);
          if (partnerYears >= 10) {
            const partnerTripleLock = profile.partnerEnableTripleLock ?? true;
            const partnerFull = profile.partnerFullStatePensionAmount ?? STATE_PENSION_FULL_ANNUAL;
            const partnerAnnualCalculated = Math.round((partnerYears / 35) * partnerFull * 100) / 100;
            const pSpAmount = profile.partnerStatePensionAmountAnnual ?? partnerAnnualCalculated;
            partnerStatePensionThisYr += pSpAmount * (partnerTripleLock ? cumulativeTripleLockFactor : cumulativeInflationFactor) * partnerDeferralBoost;
          }
        }
      }
      const statePensionThisYr = primaryStatePensionThisYr + partnerStatePensionThisYr;

      let drawdownThisYr = 0;

      // Primary Single / Initial Hybrid Annuity Purchase
      const primaryTargetPurchaseAge = Math.max(pensionAccessAge, profile.annuityPurchaseAge || effRetAge);
      if (
        canAccessPension &&
        primaryPensionPot > 0 &&
        !annuityPurchased &&
        (profile.incomeProductOption === 'annuity' || profile.incomeProductOption === 'hybrid') &&
        age >= primaryTargetPurchaseAge
      ) {
        const allocPercent =
          profile.incomeProductOption === 'annuity'
            ? 100
            : Math.min(100, Math.max(1, profile.annuityAllocationPercent ?? 50));

        const grossPotForAnnuity = primaryPensionPot * (allocPercent / 100);

        // Fix Issue 2: PCLS only from uncrystallised portion; deduct proportionally across all 3 sub-pots (£0 PCLS on inherited)
        const uncrystFraction = primaryPensionPot > 0 ? primaryUncrystallisedPot / primaryPensionPot : 0;
        const crystFraction = primaryPensionPot > 0 ? primaryCrystallisedPot / primaryPensionPot : 0;
        const uncrystForAnnuity = Math.min(primaryUncrystallisedPot, grossPotForAnnuity * uncrystFraction);
        const crystForAnnuity = Math.min(primaryCrystallisedPot, grossPotForAnnuity * crystFraction);
        const taxFreeInhForAnnuity = Math.min(
          primaryTaxFreeInheritedPensionPot,
          Math.max(0, grossPotForAnnuity - uncrystForAnnuity - crystForAnnuity)
        );

        let pclsFromAnnuity = 0;
        if (primaryCumulativeTaxFreeDrawn < maxLsa && uncrystForAnnuity > 0) {
          pclsFromAnnuity = Math.min(uncrystForAnnuity * 0.25, Math.max(0, maxLsa - primaryCumulativeTaxFreeDrawn));
          const alloc = allocateLumpSumToPots(pclsFromAnnuity, profile.lumpSumTargetPot, profile.lumpSumSplits);
          allocatePclsToPots(alloc, false);
          primaryCumulativeTaxFreeDrawn += pclsFromAnnuity;
        }

        const actualCapitalToAnnuity = grossPotForAnnuity - pclsFromAnnuity;

        // Deduct from sub-pots correctly
        primaryUncrystallisedPot = Math.max(0, primaryUncrystallisedPot - uncrystForAnnuity);
        primaryCrystallisedPot = Math.max(0, primaryCrystallisedPot - crystForAnnuity);
        primaryTaxFreeInheritedPensionPot = Math.max(0, primaryTaxFreeInheritedPensionPot - taxFreeInhForAnnuity);
        primaryPensionPot = primaryUncrystallisedPot + primaryCrystallisedPot + primaryTaxFreeInheritedPensionPot;
        pensionPot = primaryPensionPot + partnerPensionPot;

        const rate = (profile.annuityRatePercent || 4.2) / 100;
        const baseNominal = actualCapitalToAnnuity * rate;
        annuityPurchased = true;

        const cfgPrimary = parseAnnuityTypeConfig(profile.annuityType);
        historicAnnuityStreams.push({
          baseNominal,
          isInflationLinked: cfgPrimary.isInflationLinked,
          fixedEscalationRate: cfgPrimary.fixedEscalationRate,
          durationOption: profile.annuityDurationOption || 'lifetime',
          durationUntilAge: profile.annuityDurationUntilAge || 75,
          owner: 'primary',
          purchaseInflationFactor: cumulativeInflationFactor,
          purchaseYearOffset: yr,
        });
      }

      // Partner Single Annuity Purchase
      const partnerOption = profile.partnerIncomeProductOption || profile.incomeProductOption;
      const partnerTargetPurchaseAge = Math.max(partnerPensionAccessAge, profile.partnerAnnuityPurchaseAge ?? partnerRetireAge);
      if (
        profile.isCouplePlanning &&
        partnerCanAccessPension &&
        partnerPensionPot > 0 &&
        !partnerAnnuityPurchased &&
        (partnerOption === 'annuity' || partnerOption === 'hybrid') &&
        partnerAge >= partnerTargetPurchaseAge
      ) {
        const allocPercent =
          partnerOption === 'annuity'
            ? 100
            : Math.min(100, Math.max(1, profile.partnerAnnuityAllocationPercent ?? 50));
        const grossPotForAnnuity = partnerPensionPot * (allocPercent / 100);

        // Fix Issue 2: PCLS only from uncrystallised portion of partner's pension
        const uncrystFraction = partnerPensionPot > 0 ? partnerUncrystallisedPot / partnerPensionPot : 0;
        const uncrystForAnnuity = grossPotForAnnuity * uncrystFraction;
        const crystForAnnuity = grossPotForAnnuity * (1 - uncrystFraction);

        let pclsFromAnnuity = 0;
        if (partnerCumulativeTaxFreeDrawn < partnerMaxLsa && uncrystForAnnuity > 0) {
          pclsFromAnnuity = Math.min(uncrystForAnnuity * 0.25, Math.max(0, partnerMaxLsa - partnerCumulativeTaxFreeDrawn));
          const alloc = allocateLumpSumToPots(pclsFromAnnuity, profile.partnerLumpSumTargetPot || profile.lumpSumTargetPot, profile.partnerLumpSumSplits || profile.lumpSumSplits);
          allocatePclsToPots(alloc, true);
          partnerCumulativeTaxFreeDrawn += pclsFromAnnuity;
        }

        const actualCapitalToAnnuity = grossPotForAnnuity - pclsFromAnnuity;

        // Deduct from sub-pots correctly
        partnerUncrystallisedPot = Math.max(0, partnerUncrystallisedPot - uncrystForAnnuity);
        partnerCrystallisedPot = Math.max(0, partnerCrystallisedPot - crystForAnnuity);
        partnerPensionPot = partnerUncrystallisedPot + partnerCrystallisedPot;
        pensionPot = primaryPensionPot + partnerPensionPot;

        const rate = (profile.partnerAnnuityRatePercent || profile.annuityRatePercent || 4.2) / 100;
        const baseNominal = actualCapitalToAnnuity * rate;
        partnerAnnuityPurchased = true;

        const cfgPartner = parseAnnuityTypeConfig(profile.partnerAnnuityType || profile.annuityType);
        historicAnnuityStreams.push({
          baseNominal,
          isInflationLinked: cfgPartner.isInflationLinked,
          fixedEscalationRate: cfgPartner.fixedEscalationRate,
          durationOption: profile.partnerAnnuityDurationOption || 'lifetime',
          durationUntilAge: profile.partnerAnnuityDurationUntilAge || 75,
          owner: 'partner',
          purchaseInflationFactor: cumulativeInflationFactor,
          purchaseYearOffset: yr,
        });
      }

      // Calculate Annuity Income for Current Year
      let primaryAnnuityIncomeThisYear = 0;
      let partnerAnnuityIncomeThisYear = 0;
      historicAnnuityStreams.forEach((stream) => {
        if (stream.owner === 'partner' && partnerDead) return;
        const streamOwnerAge = stream.owner === 'partner' ? partnerAge : age;
        if (stream.durationOption === 'until_age' && streamOwnerAge >= stream.durationUntilAge) {
          return;
        }
        let streamNominal = stream.baseNominal;
        if (stream.isInflationLinked) {
          streamNominal = stream.baseNominal * (cumulativeInflationFactor / (stream.purchaseInflationFactor || 1));
        } else if (stream.fixedEscalationRate) {
          const yearsSincePurchase = Math.max(0, yr - (stream.purchaseYearOffset || 0));
          streamNominal = stream.baseNominal * Math.pow(1 + stream.fixedEscalationRate, yearsSincePurchase);
        }
        if (stream.owner === 'partner') partnerAnnuityIncomeThisYear += streamNominal;
        else primaryAnnuityIncomeThisYear += streamNominal;
      });
      const annuityIncomeThisYear = primaryAnnuityIncomeThisYear + partnerAnnuityIncomeThisYear;

      if (!isRetired) {
        // Accumulation phase: Add ongoing flat nominal monthly savings (no inflation compounding)
        const primaryPensionContrib = primaryTaxThisYr
          ? (primaryTaxThisYr.regularPensionContributionsAnnual ?? primaryTaxThisYr.totalPensionContributionsAnnual)
          : 0;
        const primaryIsaContrib = primaryRegularIsaAnnual + primaryRegularLisaBonus;
        const primaryCashGiaContrib = primaryTaxThisYr
          ? (primaryTaxThisYr.regularCashGiaContributionsAnnual ?? primaryTaxThisYr.totalCashGiaContributionsAnnual ?? 0)
          : 0;

        let partnerPensionContrib = 0;
        let partnerIsaContrib = 0;
        let partnerCashGiaContrib = 0;

        if (profile.isCouplePlanning && !partnerDead && partnerTaxThisYr) {
          partnerPensionContrib = partnerTaxThisYr.regularPensionContributionsAnnual ?? partnerTaxThisYr.totalPensionContributionsAnnual;
          partnerIsaContrib = partnerRegularIsaAnnual + partnerRegularLisaBonus;
          partnerCashGiaContrib = partnerTaxThisYr.regularCashGiaContributionsAnnual ?? partnerTaxThisYr.totalCashGiaContributionsAnnual ?? 0;
        }

        growPots(pensionReturnRate, isaReturnRate, cashGiaReturnRate, cashIsaReturnRate, cashSavingsReturnRate);
        addProRata('pension', primaryPensionContrib * (1 + pensionReturnRate / 2), false);
        const priRegCashIsa = primaryTaxThisYr?.regularCashIsaContributionsAnnual ?? 0;
        const priRegLisaTotal = primaryRegularLisaAnnual + primaryRegularLisaBonus;
        const priRegSsIsa = Math.max(0, primaryIsaContrib - priRegCashIsa - priRegLisaTotal);
        if (priRegSsIsa > 0) addProRata('isa', priRegSsIsa * (1 + isaReturnRate / 2), false, 'ss_isa');
        if (priRegLisaTotal > 0) addProRata('isa', priRegLisaTotal * (1 + isaReturnRate / 2), false, 'lisa');
        if (priRegCashIsa > 0) addProRata('isa', priRegCashIsa * (1 + cashIsaReturnRate / 2), false, 'cash_isa');
        const priRegGia = primaryTaxThisYr?.regularGiaContributionsAnnual ?? Math.max(0, primaryCashGiaContrib - (primaryTaxThisYr?.regularCashSavingsContributionsAnnual ?? (cleanPots.cashSavingsMonthlyContribution * 12)));
        const priRegCashSav = Math.max(0, primaryCashGiaContrib - priRegGia);
        if (priRegGia > 0) addProRata('cashGia', priRegGia * (1 + cashGiaReturnRate / 2), false, 'gia');
        if (priRegCashSav > 0) addProRata('cashGia', priRegCashSav * (1 + cashSavingsReturnRate / 2), false, 'cash_savings');

        if (partnerPensionContrib > 0) addProRata('pension', partnerPensionContrib * (1 + pensionReturnRate / 2), true);
        if (partnerIsaContrib > 0) {
          const partRegCashIsa = partnerTaxThisYr?.regularCashIsaContributionsAnnual ?? 0;
          const partRegLisaTotal = partnerRegularLisaAnnual + partnerRegularLisaBonus;
          const partRegSsIsa = Math.max(0, partnerIsaContrib - partRegCashIsa - partRegLisaTotal);
          if (partRegSsIsa > 0) addProRata('isa', partRegSsIsa * (1 + isaReturnRate / 2), true, 'ss_isa');
          if (partRegLisaTotal > 0) addProRata('isa', partRegLisaTotal * (1 + isaReturnRate / 2), true, 'lisa');
          if (partRegCashIsa > 0) addProRata('isa', partRegCashIsa * (1 + cashIsaReturnRate / 2), true, 'cash_isa');
        }
        if (partnerCashGiaContrib > 0) {
          const partRegGia = partnerTaxThisYr?.regularGiaContributionsAnnual ?? Math.max(0, partnerCashGiaContrib - (partnerTaxThisYr?.regularCashSavingsContributionsAnnual ?? (partnerPots.cashSavingsMonthlyContribution * 12)));
          const partRegCashSav = Math.max(0, partnerCashGiaContrib - partRegGia);
          if (partRegGia > 0) addProRata('cashGia', partRegGia * (1 + cashGiaReturnRate / 2), true, 'gia');
          if (partRegCashSav > 0) addProRata('cashGia', partRegCashSav * (1 + cashSavingsReturnRate / 2), true, 'cash_savings');
        }

        // Credit any pre-retirement maturing gilt ladder payouts to cash/GIA
        if (primaryGiltIncomeThisYear > 0) addProRata('cashGia', primaryGiltIncomeThisYear, false, 'cash_savings');
        if (partnerGiltIncomeThisYear > 0) addProRata('cashGia', partnerGiltIncomeThisYear, true, 'cash_savings');

        // Process accumulation life events (income injections or capital expense deductions)
        const activeAccumEvents = (profile.decumulationLifeEvents || []).filter((e) => e.enabled);
        for (const event of activeAccumEvents) {
          const isPartnerEvent = event.owner === 'partner';
          if (isPartnerEvent && (!profile.isCouplePlanning || partnerDead)) continue;
          const targetAgeMatches = isPartnerEvent ? partnerAge === event.age : age === event.age;
          if (targetAgeMatches) {
            const rawAmount = Number(event.amount) || 0;
            if (rawAmount > 0) {
              const inflLinked = event.inflationLinked ?? true;
              const eventAmount = inflLinked ? rawAmount * cumulativeInflationFactor : rawAmount;
              if (event.type === 'income') {
                const potTarget = event.targetPot || 'cash_savings';
                const isPension = potTarget === 'sipp';
                const isLisa = (potTarget as string) === 'lisa';
                const isIsa = (potTarget as string) === 'stocks_and_shares_isa' || (potTarget as string) === 'cash_isa' || (potTarget as string) === 'isa';
                if (isPension) {
                  addProRata('pension', eventAmount, isPartnerEvent);
                } else if (isIsa || isLisa) {
                  depositToIsaWithCap(eventAmount, isPartnerEvent, isLisa, undefined, true, (potTarget as string) === 'cash_isa' ? 'cash_isa' : 'ss_isa');
                } else if ((potTarget as string) === 'premium_bonds') {
                  depositPremiumBondsWithCap(eventAmount, isPartnerEvent);
                } else if (potTarget === 'gia') {
                  addProRata('cashGia', eventAmount, isPartnerEvent, 'gia');
                } else {
                  addProRata('cashGia', eventAmount, isPartnerEvent, 'cash_savings');
                }
              } else {
                const potTarget = event.targetPot || 'cash_savings';
                const isPension = potTarget === 'sipp';
                const isIsa = (potTarget as string) === 'stocks_and_shares_isa' || (potTarget as string) === 'cash_isa' || (potTarget as string) === 'lisa' || (potTarget as string) === 'isa';
                const potName = isPension ? 'pension' : isIsa ? 'isa' : 'cashGia';

                const ownerCanAccess = isPartnerEvent ? partnerCanAccessPension : canAccessPension;
                const availTarget = potName === 'pension'
                  ? (ownerCanAccess ? (isPartnerEvent ? partnerPensionPot : primaryPensionPot) : 0)
                  : potName === 'isa'
                  ? isaPot
                  : cashGiaPot;
                const drawn = Math.min(availTarget, eventAmount);
                if (potName === 'pension') {
                  if (drawn > 0) deductExplicit('pension', drawn, isPartnerEvent ? 'partner' : 'primary');
                } else {
                  deductProRata(potName, drawn);
                }
                let remExpense = eventAmount - drawn;
                if ((event.allowWaterfall ?? false) && remExpense > 0) {
                  if (cashGiaPot > 0 && remExpense > 0) {
                    const d = Math.min(cashGiaPot, remExpense);
                    deductProRata('cashGia', d);
                    remExpense -= d;
                  }
                  if (isaPot > 0 && remExpense > 0) {
                    const d = Math.min(isaPot, remExpense);
                    deductProRata('isa', d);
                    remExpense -= d;
                  }
                }
              }
            }
          }
        }

        // Partner-First Asynchronous Retirement: Partner is retired while Primary is still working.
        if (profile.isCouplePlanning && !partnerDead && isPartnerRetired) {
          const targetNominal = getTargetIncomeForAge(profile, age) * cumulativeInflationFactor;
          const primaryWorkingNet = primaryTaxThisYr ? Math.max(0, primaryTaxThisYr.netTakeHomePay || 0) : 0;
          const partnerGuaranteed = partnerDbIncomeThisYr + partnerAnnuityIncomeThisYear + partnerTaxableFixedIncomeThisYr + partnerTaxFreeFixedIncomeThisYr + partnerGiltIncomeThisYear + spentOrDebtThisYear;
          let partnerRemNeed = Math.max(0, targetNominal - primaryWorkingNet - partnerGuaranteed);
          if (partnerRemNeed > 0 && partnerIsaPot > 0) {
            const { netReceived } = deductExplicit('isa', partnerRemNeed, 'partner');
            partnerRemNeed = Math.max(0, partnerRemNeed - netReceived);
          }
          if (partnerRemNeed > 0 && partnerCashGiaPot > 0) {
            const d = Math.min(partnerCashGiaPot, partnerRemNeed);
            deductExplicit('cashGia', d, 'partner');
            partnerRemNeed -= d;
          }
          if (partnerRemNeed > 0 && partnerCanAccessPension && partnerPensionPot > 0) {
            const grossNeeded = Math.min(partnerPensionPot, partnerRemNeed / 0.85);
            deductExplicit('pension', grossNeeded, 'partner');
          }
        }

      } else {
        // DECUMULATION PHASE (For Primary; partner might still be working)
        // 1. Apply investment growth BEFORE withdrawals (consistent with projectionEngine & monteCarloEngine)
        growPots(pensionReturnRate, isaReturnRate, cashGiaReturnRate, cashIsaReturnRate, cashSavingsReturnRate);

        // Add working partner's flat-nominal regular contributions (half-year growth)
        if (profile.isCouplePlanning && !partnerDead && partnerTaxThisYr) {
          const partnerWorkingPensionContrib = partnerTaxThisYr.regularPensionContributionsAnnual ?? partnerTaxThisYr.totalPensionContributionsAnnual;
          const partnerWorkingIsaContrib = partnerRegularIsaAnnual + partnerRegularLisaBonus;
          const partnerWorkingCashGiaContrib = partnerTaxThisYr.regularCashGiaContributionsAnnual ?? partnerTaxThisYr.totalCashGiaContributionsAnnual ?? 0;
          if (partnerWorkingPensionContrib > 0) addProRata('pension', partnerWorkingPensionContrib * (1 + pensionReturnRate / 2), true);
          if (partnerWorkingIsaContrib > 0) {
            const partWorkCashIsa = partnerTaxThisYr.regularCashIsaContributionsAnnual ?? 0;
            const partWorkLisaTotal = partnerRegularLisaAnnual + partnerRegularLisaBonus;
            const partWorkSsIsa = Math.max(0, partnerWorkingIsaContrib - partWorkCashIsa - partWorkLisaTotal);
            if (partWorkSsIsa > 0) addProRata('isa', partWorkSsIsa * (1 + isaReturnRate / 2), true, 'ss_isa');
            if (partWorkLisaTotal > 0) addProRata('isa', partWorkLisaTotal * (1 + isaReturnRate / 2), true, 'lisa');
            if (partWorkCashIsa > 0) addProRata('isa', partWorkCashIsa * (1 + cashIsaReturnRate / 2), true, 'cash_isa');
          }
          if (partnerWorkingCashGiaContrib > 0) {
            const partWorkGia = partnerTaxThisYr.regularGiaContributionsAnnual ?? Math.max(0, partnerWorkingCashGiaContrib - (partnerTaxThisYr.regularCashSavingsContributionsAnnual ?? (partnerPots.cashSavingsMonthlyContribution * 12)));
            const partWorkCashSav = Math.max(0, partnerWorkingCashGiaContrib - partWorkGia);
            if (partWorkGia > 0) addProRata('cashGia', partWorkGia * (1 + cashGiaReturnRate / 2), true, 'gia');
            if (partWorkCashSav > 0) addProRata('cashGia', partWorkCashSav * (1 + cashSavingsReturnRate / 2), true, 'cash_savings');
          }
        }

        let incomeIncreaseFactor = cumulativeInflationFactor;
        if (profile.incomeIncreaseMode === 'custom') {
          const customRate = (profile.customIncomeIncreasePercent ?? 0) / 100;
          incomeIncreaseFactor = Math.pow(1 + customRate, yr);
        }

        // Compute guaranteed income & net guaranteed income BEFORE GK guardrails so GK uses net portfolio withdrawal rate
        const primaryGuaranteedIncome = primaryStatePensionThisYr + primaryAnnuityIncomeThisYear + primaryDbIncomeThisYr + primaryTaxableFixedIncomeThisYr;
        const partnerGuaranteedIncome = (profile.isCouplePlanning && !partnerDead)
          ? (partnerStatePensionThisYr + partnerAnnuityIncomeThisYear + partnerDbIncomeThisYr + partnerTaxableFixedIncomeThisYr)
          : 0;
        const guaranteedTaxableTotal = primaryGuaranteedIncome + partnerGuaranteedIncome;
        const guaranteedTaxFreeTotal =
          primaryTaxFreeFixedIncomeThisYr
          + primaryGiltIncomeThisYear
          + ((profile.isCouplePlanning && !partnerDead) ? (partnerTaxFreeFixedIncomeThisYr + partnerGiltIncomeThisYear) : 0);
        const guaranteedIncome = guaranteedTaxableTotal + guaranteedTaxFreeTotal;

        const baseCalYrGI = new Date().getFullYear();
        const inflMultGI = getTaxBandInflationMultiplier(profile, baseCalYrGI + (age - safeCurrentAge), cumulativeInflationFactor, baseCalYrGI);
        const isScotPri = profile.taxRegion === 'scotland';
        const isScotPart = (profile.partnerTaxRegion || profile.taxRegion) === 'scotland';

        const transGrossPayHist = primaryTransitionWorkFrac > 0 ? (taxEvalProfile.grossAnnualSalary || 0) * primaryTransitionWorkFrac : 0;
        const transSalarySacHist = primaryTransitionWorkFrac > 0 && primaryTaxThisYr
          ? Math.max(0, (taxEvalProfile.grossAnnualSalary || 0) - (primaryTaxThisYr.effectiveGrossIncomeAfterSacrifice ?? (taxEvalProfile.grossAnnualSalary || 0))) * primaryTransitionWorkFrac
          : 0;
        const h1TaxablePayHist = primaryTransitionWorkFrac > 0 ? Math.max(0, transGrossPayHist - transSalarySacHist) : 0;

        const priGiTax = h1TaxablePayHist > 0
          ? Math.max(
              0,
              computeIncomeTaxOnAmount((h1TaxablePayHist + primaryGuaranteedIncome) / inflMultGI, isScotPri, profile.customTaxBands).tax -
              computeIncomeTaxOnAmount(h1TaxablePayHist / inflMultGI, isScotPri, profile.customTaxBands).tax
            )
          : computeIncomeTaxOnAmount(primaryGuaranteedIncome / inflMultGI, isScotPri, profile.customTaxBands).tax;
        let partGiTax = 0;
        if (profile.isCouplePlanning && !partnerDead && partnerGuaranteedIncome > 0) {
          const { tax: partTotalTax } = computeIncomeTaxOnAmount((partnerWorkingGrossSalary + partnerGuaranteedIncome) / inflMultGI, isScotPart, profile.customTaxBands);
          const { tax: partSalTax } = computeIncomeTaxOnAmount(partnerWorkingGrossSalary / inflMultGI, isScotPart, profile.customTaxBands);
          partGiTax = Math.max(0, partTotalTax - partSalTax);
        }
        const guaranteedTaxLiability = (priGiTax + partGiTax) * inflMultGI;
        const netGuaranteedIncome = Math.max(0, guaranteedIncome - guaranteedTaxLiability) + partnerWorkingNetTakeHome;

        // Target income calculations accounting for Guyton-Klinger guardrails (net portfolio withdrawal rate)
        const baseSpendingTarget = getActualSpendingTargetForAge(profile, age);
        if (profile.dynamicSpendingRules?.enabled) {
          const rules = profile.dynamicSpendingRules;
          const rawTotalWealth = pensionPot + isaPot + cashGiaPot + unmaturedGiltValue;
          // GK runs prior to deducting this year's lifeEventsExpenseThisYear, so includeCurrentAge is true.
          const reservedFutureCapital = getReservedFutureCapitalForGk(profile, age, cumulativeInflationFactor, true);
          const totalWealth = Math.max(0, rawTotalWealth - reservedFutureCapital);
          // Exclude finite gilt maturities from GK guaranteed income so the gilt ladder (already inside rawTotalWealth) is not double-counted
          const giltIncomeForGk = primaryGiltIncomeThisYear + ((profile.isCouplePlanning && !partnerDead) ? partnerGiltIncomeThisYear : 0);
          const netGuaranteedForGk = Math.max(0, netGuaranteedIncome - giltIncomeForGk);
          const nominalBaseTarget = baseSpendingTarget * incomeIncreaseFactor;
          const netBasePortfolioNeed = Math.max(0, nominalBaseTarget - netGuaranteedForGk);
          const currRealNetNeed = netBasePortfolioNeed / Math.max(0.01, incomeIncreaseFactor);
          if (
            rules.phaseAwareGuardrails &&
            prevRealNetNeed > 0 &&
            initialWithdrawalRate > 0
          ) {
            const needChangeRatio = Math.abs(currRealNetNeed - prevRealNetNeed) / Math.max(1000, prevRealNetNeed);
            if (needChangeRatio > 0.05 || (prevPhaseBaseTarget > 0 && Math.abs(baseSpendingTarget - prevPhaseBaseTarget) > 1)) {
              const structuralRatio = Math.max(0.15, Math.min(2.0, currRealNetNeed / prevRealNetNeed));
              initialWithdrawalRate = Math.max(0.005, Math.min(0.065, initialWithdrawalRate * structuralRatio));
            }
          }
          prevPhaseBaseTarget = baseSpendingTarget;
          prevRealNetNeed = currRealNetNeed;

          if (initialWithdrawalRate === 0 && rawTotalWealth > 0) {
            const anchorWealth = totalWealth > 0 ? totalWealth : rawTotalWealth;
            initialWithdrawalRate = rules.targetStartingWithdrawalRate && rules.targetStartingWithdrawalRate > 0
              ? rules.targetStartingWithdrawalRate / 100
              : (netBasePortfolioNeed / anchorWealth);
          } else if (initialWithdrawalRate > 0 && rawTotalWealth > 0) {
            const netCurrentPortfolioNeed = Math.max(0, (nominalBaseTarget * gkMultiplier) - netGuaranteedForGk);
            const rawFloorBase = getEssentialFloorForAge(profile, age);
            const rawFloor = isEssentialFloorInflationLinked(profile)
              ? rawFloorBase
              : rawFloorBase / Math.max(0.01, incomeIncreaseFactor);
            const essentialFloor = Math.min(rawFloor, baseSpendingTarget);
            const floorMultiplier = baseSpendingTarget > 0 ? Math.min(1, essentialFloor / baseSpendingTarget) : undefined;

            const gkStep = evaluateGuytonKlingerStep({
              currentMultiplier: gkMultiplier,
              initialNetWithdrawalRate: initialWithdrawalRate,
              currentNetPortfolioWithdrawal: netCurrentPortfolioNeed,
              currentPortfolioWealth: totalWealth,
              priorYearReturn: blendedReturnRate,
              inflationRate: hInf,
              age,
              horizonEndAge: maxAge,
              capitalPreservationThresholdPercent: rules.capitalPreservationThresholdPercent,
              capitalPreservationCutPercent: rules.capitalPreservationCutPercent,
              prosperityThresholdPercent: rules.prosperityThresholdPercent,
              prosperityIncreasePercent: rules.prosperityIncreasePercent,
              skipInflationOnNegativeReturn: Boolean(rules.skipInflationOnNegativeReturn),
              suspendCutsInLateRetirement: Boolean(rules.suspendCutsInLateRetirement),
              lateRetirementSuspensionYears: 12,
              minSafeWithdrawalRateFloorPercent: rules.minSafeWithdrawalRateFloorPercent,
              floorMultiplier,
              suppressProsperityRaise: hasMajorCapitalOutflowAtAge(profile, age) || !canAccessPension,
            });

            gkMultiplier = gkStep.nextMultiplier;
          }
        }

        // Essential Floor only cushions GK cuts; it must never lift spending above the plan target
        const baseIncomeTarget = getTargetIncomeForAge(profile, age);
        let maxDrawdownIncomeTarget = baseIncomeTarget * gkMultiplier;
        let actualSpendingBase = baseSpendingTarget * gkMultiplier;
        if (profile.dynamicSpendingRules?.enabled && gkMultiplier < 1) {
          const rawFloorBase = getEssentialFloorForAge(profile, age);
          const rawFloor = isEssentialFloorInflationLinked(profile)
            ? rawFloorBase
            : rawFloorBase / Math.max(0.01, incomeIncreaseFactor);
          const essentialFloor = Math.min(rawFloor, baseSpendingTarget);
          if (baseSpendingTarget > 0 && actualSpendingBase < essentialFloor) {
            // Safety clamp if essential floor changed due to spending phase step-down
            gkMultiplier = essentialFloor / baseSpendingTarget;
            actualSpendingBase = essentialFloor;
            maxDrawdownIncomeTarget = baseIncomeTarget * gkMultiplier;
          }
        }

        const isReinvestExcess = Boolean(
          profile.reinvestExcessDrawdown ||
          profile.maximizedSpendConfig?.reinvestExcessDrawdown
        );

        let lifeEventsExpenseThisYear = 0;
        const activeDecumEvents = (profile.decumulationLifeEvents || []).filter(e => e.enabled);
        for (const event of activeDecumEvents) {
          const isPartnerEvent = event.owner === 'partner';
          if (isPartnerEvent && (!profile.isCouplePlanning || partnerDead)) continue;
          const targetAgeMatches = isPartnerEvent ? partnerAge === event.age : age === event.age;
          if (targetAgeMatches) {
            const rawAmount = Number(event.amount) || 0;
            if (rawAmount > 0) {
              const inflLinked = event.inflationLinked ?? true;
              const eventAmount = inflLinked ? rawAmount * cumulativeInflationFactor : rawAmount;
              if (event.type === 'income') {
                const potTarget = event.targetPot || 'cash_savings';
                const isPension = potTarget === 'sipp';
                const isLisa = (potTarget as string) === 'lisa';
                const isIsa = (potTarget as string) === 'stocks_and_shares_isa' || (potTarget as string) === 'cash_isa' || (potTarget as string) === 'isa';
                if (isPension) {
                  addProRata('pension', eventAmount, isPartnerEvent);
                } else if (isIsa || isLisa) {
                  depositToIsaWithCap(eventAmount, isPartnerEvent, isLisa, undefined, true, (potTarget as string) === 'cash_isa' ? 'cash_isa' : 'ss_isa');
                } else if ((potTarget as string) === 'premium_bonds') {
                  depositPremiumBondsWithCap(eventAmount, isPartnerEvent);
                } else if (potTarget === 'gia') {
                  addProRata('cashGia', eventAmount, isPartnerEvent, 'gia');
                } else {
                  addProRata('cashGia', eventAmount, isPartnerEvent, 'cash_savings');
                }
              } else {
                lifeEventsExpenseThisYear += eventAmount;
              }
            }
          }
        }

        const histMortgageService =
          profile.mortgage?.enabled && (profile.mortgage.deductFromRetirementIncome ?? true) && mortgageStep
            ? mortgageStep.annualPaymentOutflow
            : 0;

        const fullRequiredNetIncomeTarget = actualSpendingBase * incomeIncreaseFactor + lifeEventsExpenseThisYear + histMortgageService;
        const isBracketStrategy = !profile.capBracketFillToSpending && (['tax_free_bracket', 'basic_rate_bracket', 'higher_rate_bracket'].includes(getDrawdownStrategyForAge(profile, age, false))
          || (profile.isCouplePlanning && ['tax_free_bracket', 'basic_rate_bracket', 'higher_rate_bracket'].includes(getDrawdownStrategyForAge(profile, partnerAge, true))));
        const effectiveReinvestExcess = isReinvestExcess || isBracketStrategy;
        const fullDrawdownNetTarget = effectiveReinvestExcess
          ? (maxDrawdownIncomeTarget * incomeIncreaseFactor + lifeEventsExpenseThisYear + histMortgageService)
          : fullRequiredNetIncomeTarget;

        let transLivingFundedHist = 0;
        if (primaryTransitionWorkFrac > 0 && primaryTaxThisYr) {
          const priPenC = (primaryTaxThisYr.regularPensionContributionsAnnual ?? primaryTaxThisYr.totalPensionContributionsAnnual) * primaryTransitionWorkFrac;
          const priCashIsaC = (primaryTaxThisYr.regularCashIsaContributionsAnnual ?? 0) * primaryTransitionWorkFrac;
          const priLisaTotalC = primaryRegularLisaAnnual + primaryRegularLisaBonus;
          const priSsIsaC = Math.max(0, primaryRegularIsaAnnual + primaryRegularLisaBonus - priCashIsaC - priLisaTotalC);
          const priCashGiaC = (primaryTaxThisYr.regularCashGiaContributionsAnnual ?? primaryTaxThisYr.totalCashGiaContributionsAnnual ?? 0) * primaryTransitionWorkFrac;
          const priGiaC = (primaryTaxThisYr.regularGiaContributionsAnnual ?? 0) * primaryTransitionWorkFrac;
          const priCashSavC = Math.max(0, priCashGiaC - priGiaC);
          if (priPenC > 0) addProRata('pension', priPenC * (1 + pensionReturnRate / 2), false);
          if (priSsIsaC > 0) addProRata('isa', priSsIsaC * (1 + isaReturnRate / 2), false, 'ss_isa');
          if (priLisaTotalC > 0) addProRata('isa', priLisaTotalC * (1 + isaReturnRate / 2), false, 'lisa');
          if (priCashIsaC > 0) addProRata('isa', priCashIsaC * (1 + cashIsaReturnRate / 2), false, 'cash_isa');
          if (priGiaC > 0) addProRata('cashGia', priGiaC * (1 + cashGiaReturnRate / 2), false, 'gia');
          if (priCashSavC > 0) addProRata('cashGia', priCashSavC * (1 + cashSavingsReturnRate / 2), false, 'cash_savings');

          const priPenNetOut = computeRegularEmployeePensionNetOutgoings(priHistTaxProfile, taxEvalPrimaryPots, priHistTaxEvalAge) * primaryTransitionWorkFrac;
          const trueAnnTakeHome = Math.max(
            0,
            (primaryTaxThisYr.effectiveGrossIncomeAfterSacrifice ?? (taxEvalProfile.grossAnnualSalary || 0)) -
              (primaryTaxThisYr.totalIncomeTax || 0) -
              (primaryTaxThisYr.totalNationalInsurance || 0)
          );
          const h1Disp = Math.max(0, trueAnnTakeHome * primaryTransitionWorkFrac - (primaryRegularIsaAnnual + priCashGiaC + priPenNetOut));
          transLivingFundedHist = Math.min(fullRequiredNetIncomeTarget * primaryTransitionWorkFrac, h1Disp);
          const h1CashSurp = Math.max(0, h1Disp - transLivingFundedHist);
          if (h1CashSurp > 0) {
            addProRata('cashGia', h1CashSurp * (1 + cashSavingsReturnRate / 2), false, 'cash_savings');
          }
        }
        const requiredNetIncomeTarget = Math.max(0, fullRequiredNetIncomeTarget - transLivingFundedHist);
        const drawdownNetTarget = Math.max(requiredNetIncomeTarget, fullDrawdownNetTarget - transLivingFundedHist);

        let remainingNeeded = Math.max(0, drawdownNetTarget - netGuaranteedIncome);
        const spendOffset = Math.min(spentOrDebtThisYear, remainingNeeded);
        remainingNeeded = Math.max(0, remainingNeeded - spendOffset);
        spentOrDebtThisYear -= spendOffset;

        const executeDeduct = (
          potType: 'pension' | 'isa' | 'cashGia',
          amount: number,
          owner: 'primary' | 'partner',
          allowDipProtectedBuffer: boolean = false,
          allowPenalisedLisa: boolean = false
        ): number => {
          if (amount <= 0) return 0;
          const { grossDrawn, netReceived } = deductExplicit(potType, amount, owner, allowDipProtectedBuffer, allowPenalisedLisa);
          drawdownThisYr += grossDrawn;
          return netReceived;
        };

        const approximateNetFromGrossForOwner = (grossDraw: number, owner: 'primary' | 'partner'): number => {
          let taxFree = 0;

          if (owner === 'primary') {
            const fromTaxFreeInh = Math.min(primaryTaxFreeInheritedPensionPot, grossDraw);
            const remAfterInh = Math.max(0, grossDraw - fromTaxFreeInh);
            let lsaTaxFree = 0;
            if (primaryCumulativeTaxFreeDrawn < maxLsa && canAccessPension) {
              const uncrystDrawn = profile.preferUfplsFromUncrystallised
                ? Math.min(primaryUncrystallisedPot, remAfterInh)
                : Math.min(primaryUncrystallisedPot, Math.max(0, remAfterInh - Math.min(primaryCrystallisedPot, remAfterInh)));
              lsaTaxFree = Math.min(uncrystDrawn * 0.25, Math.max(0, maxLsa - primaryCumulativeTaxFreeDrawn));
            }
            taxFree = fromTaxFreeInh + lsaTaxFree;
          } else {
            if (partnerCumulativeTaxFreeDrawn < partnerMaxLsa) {
              const crystDrawn = Math.min(partnerCrystallisedPot, grossDraw);
              const uncrystDrawn = Math.min(partnerUncrystallisedPot, Math.max(0, grossDraw - crystDrawn));
              taxFree = Math.min(uncrystDrawn * 0.25, Math.max(0, partnerMaxLsa - partnerCumulativeTaxFreeDrawn));
            }
          }

          const taxable = grossDraw - taxFree;

          const baseCalYrDraw = new Date().getFullYear();
          const inflMult = getTaxBandInflationMultiplier(profile, baseCalYrDraw + (age - safeCurrentAge), cumulativeInflationFactor, baseCalYrDraw);
          const isScottish = owner === 'primary' ? profile.taxRegion === 'scotland' : (profile.partnerTaxRegion || profile.taxRegion) === 'scotland';

          // Include intra-year cumulative taxable pension draws (and working partner salary) so tax bands never reset
          const alreadyTaxable = owner === 'primary'
            ? (h1TaxablePayHist + primaryGuaranteedIncome + primaryTaxableDrawnThisYear)
            : (partnerWorkingGrossSalary + partnerGuaranteedIncome + partnerTaxableDrawnThisYear);

          const { tax: totalTax } = computeIncomeTaxOnAmount((alreadyTaxable + taxable) / inflMult, isScottish, profile.customTaxBands);
          const { tax: baseTax } = computeIncomeTaxOnAmount(alreadyTaxable / inflMult, isScottish, profile.customTaxBands);
          const taxOnDraw = (totalTax - baseTax) * inflMult;

          return grossDraw - Math.max(0, taxOnDraw);
        };

        const getGrossPensionNeededForNetForOwner = (netNeeded: number, potAvailable: number, owner: 'primary' | 'partner'): number => {
          if (netNeeded <= 0 || potAvailable <= 0) return 0;
          let low = netNeeded;
          let high = netNeeded * 5.0;
          let bestGross = high;
          for (let i = 0; i < 25; i++) {
            const mid = (low + high) / 2;
            const net = approximateNetFromGrossForOwner(mid, owner);
            if (net < netNeeded) { low = mid; } else { high = mid; bestGross = mid; }
          }
          return Math.min(potAvailable, bestGross);
        };

        let netDrawdownAchieved = 0;

        const executeStrategyForOwner = (rawStrategy: string, owner: 'primary' | 'partner', targetNetNeeded: number): number => {
          if (targetNetNeeded <= 0) return 0;

          // Map annuity / hybrid_annuity to pension-led flexi drawdown on residual pot
          const strategy = (rawStrategy === 'annuity' || rawStrategy === 'hybrid_annuity') ? 'pension_first' : rawStrategy;

          const isPrimary = owner === 'primary';
          const pPot = isPrimary ? getAccessiblePrimaryPensionPot() : partnerPensionPot;
          const iPot = getAccessibleIsaNet(owner);
          const cPot = getSpendableCashGiaForOwner(owner);
          const hasAccess = isPrimary ? (canAccessPension || pPot > 0) : (profile.isCouplePlanning && partnerCanAccessPension && !partnerDead);

          let remaining = targetNetNeeded;
          let netAchieved = 0;

          if (isReinvestExcess) {
            if (hasAccess && pPot > 0) {
              const grossDrawNeeded = getGrossPensionNeededForNetForOwner(remaining, pPot, owner);
              const draw = Math.min(pPot, grossDrawNeeded);
              const netDraw = approximateNetFromGrossForOwner(draw, owner);
              executeDeduct('pension', draw, owner);
              remaining = Math.max(0, remaining - netDraw);
              netAchieved += netDraw;
            }
            const curI = isPrimary ? primaryIsaPot : partnerIsaPot;
            if (curI > 0 && remaining > 0) {
              const netDrawn = executeDeduct('isa', remaining, owner);
              remaining = Math.max(0, remaining - netDrawn);
              netAchieved += netDrawn;
            }
            if (cPot > 0 && remaining > 0) {
              const draw = Math.min(cPot, remaining);
              executeDeduct('cashGia', draw, owner);
              remaining -= draw;
              netAchieved += draw;
            }
          } else if (strategy === 'isa_first' || strategy === 'cash_first' || strategy === 'pension_first') {
            const order = strategy === 'cash_first'
              ? ['cashGia', 'isa', 'pension']
              : strategy === 'pension_first'
              ? ['pension', 'isa', 'cashGia']
              : ['isa', 'cashGia', 'pension'];

            for (const potType of order) {
              if (remaining <= 0) break;
              if (potType === 'isa' && (isPrimary ? primaryIsaPot : partnerIsaPot) > 0) {
                const netDrawn = executeDeduct('isa', remaining, owner);
                remaining = Math.max(0, remaining - netDrawn);
                netAchieved += netDrawn;
              } else if (potType === 'cashGia' && cPot > 0) {
                const draw = Math.min(cPot, remaining);
                executeDeduct('cashGia', draw, owner);
                remaining -= draw;
                netAchieved += draw;
              } else if (potType === 'pension' && hasAccess && pPot > 0) {
                const grossDrawNeeded = getGrossPensionNeededForNetForOwner(remaining, pPot, owner);
                const draw = Math.min(pPot, grossDrawNeeded);
                const netDraw = approximateNetFromGrossForOwner(draw, owner);
                executeDeduct('pension', draw, owner);
                remaining = Math.max(0, remaining - netDraw);
                netAchieved += netDraw;
              }
            }
          } else if (strategy === 'tax_optimizer') {
            // Unified 5-step decumulation order matching projectionEngine.ts / taxOptimizerSolver.ts (P0-1 & CRIT-09)
            const isScot = isPrimary ? profile.taxRegion === 'scotland' : (profile.partnerTaxRegion || profile.taxRegion) === 'scotland';
            const baseCalYrOpt = new Date().getFullYear();
            const inflMult = getTaxBandInflationMultiplier(profile, baseCalYrOpt + (age - safeCurrentAge), cumulativeInflationFactor, baseCalYrOpt);
            const cb = profile.customTaxBands;
            const cEnabled = cb?.enabled;
            const paBase = cEnabled ? (cb.personalAllowance ?? 12570) : 12570;
            const singlePersonalAllowance = paBase * inflMult;
            const rukBasicThresh = cEnabled && cb.basicRateThreshold != null ? cb.basicRateThreshold : RUK_BASIC_THRESHOLD;
            const scotIntThresh = cEnabled && cb.scotIntermediateThreshold != null ? cb.scotIntermediateThreshold : SCOT_INTERMEDIATE_THRESHOLD;

            const incomeAlready = isPrimary
              ? (h1TaxablePayHist + primaryGuaranteedIncome + primaryTaxableDrawnThisYear)
              : (partnerWorkingGrossSalary + partnerGuaranteedIncome + partnerTaxableDrawnThisYear);
            const paRoom = Math.max(0, singlePersonalAllowance - incomeAlready);

            const getGrossForTaxableTarget = (
              taxableTarget: number,
              crystPot: number,
              uncrystPot: number,
              remainingLsa: number,
              preferUfplsFirst: boolean
            ): number => {
              if (taxableTarget <= 0) return 0;
              const uncrystWithPcls = Math.min(Math.max(0, uncrystPot), Math.max(0, remainingLsa) * 4);
              const maxTaxableWithPcls = uncrystWithPcls * 0.75;
              if (preferUfplsFirst) {
                if (taxableTarget <= maxTaxableWithPcls) {
                  return taxableTarget / 0.75;
                }
                return uncrystWithPcls + (taxableTarget - maxTaxableWithPcls);
              }
              if (taxableTarget <= crystPot) return taxableTarget;
              const remTaxable = taxableTarget - crystPot;
              if (remTaxable <= maxTaxableWithPcls) {
                return crystPot + (remTaxable / 0.75);
              }
              return crystPot + uncrystWithPcls + (remTaxable - maxTaxableWithPcls);
            };

            const preferUfplsFirst = Boolean(isPrimary && profile.preferUfplsFromUncrystallised && canAccessPension);

            // Pre-75 Partner Death Beneficiary FAD: 0% tax, £0 LSA, accessible pre-NMPA — draw first before taxable pension
            if (isPrimary && primaryTaxFreeInheritedPensionPot > 0 && remaining > 0) {
              const inhDraw = Math.min(primaryTaxFreeInheritedPensionPot, remaining);
              const netDraw = approximateNetFromGrossForOwner(inhDraw, owner);
              executeDeduct('pension', inhDraw, owner);
              remaining = Math.max(0, remaining - netDraw);
              netAchieved += netDraw;
            }

            // Step 1: 0% Personal Allowance pension room, capped strictly at `remaining`
            const curP1 = isPrimary ? getAccessiblePrimaryPensionPot() : partnerPensionPot;
            if (hasAccess && curP1 > 0 && paRoom > 0 && remaining > 0) {
              const crystPot = isPrimary ? primaryCrystallisedPot : partnerCrystallisedPot;
              const uncrystPot = isPrimary ? (canAccessPension ? primaryUncrystallisedPot : 0) : partnerUncrystallisedPot;
              const remLsa = Math.max(0, (isPrimary ? maxLsa : partnerMaxLsa) - (isPrimary ? primaryCumulativeTaxFreeDrawn : partnerCumulativeTaxFreeDrawn));
              const maxGrossForPA = getGrossForTaxableTarget(paRoom, crystPot, uncrystPot, remLsa, preferUfplsFirst);
              const grossNeeded = getGrossPensionNeededForNetForOwner(remaining, curP1, owner);
              const draw = Math.min(curP1, maxGrossForPA, grossNeeded);
              if (draw > 0) {
                const netDraw = approximateNetFromGrossForOwner(draw, owner);
                executeDeduct('pension', draw, owner);
                remaining = Math.max(0, remaining - netDraw);
                netAchieved += netDraw;
              }
            }
            // Step 2: 20% Basic Rate pension room (rUK or Scottish intermediate ceiling), capped strictly at `remaining`
            const curPBr = isPrimary ? getAccessiblePrimaryPensionPot() : partnerPensionPot;
            if (hasAccess && curPBr > 0 && remaining > 0) {
              const basicRateLimit = singlePersonalAllowance + ((isScot ? scotIntThresh : rukBasicThresh) * inflMult);
              const incomeAlready2 = isPrimary
                ? (h1TaxablePayHist + primaryGuaranteedIncome + primaryTaxableDrawnThisYear)
                : (partnerWorkingGrossSalary + partnerGuaranteedIncome + partnerTaxableDrawnThisYear);
              const brRoom = Math.max(0, basicRateLimit - incomeAlready2);
              if (brRoom > 0) {
                const crystPot2 = isPrimary ? primaryCrystallisedPot : partnerCrystallisedPot;
                const uncrystPot2 = isPrimary ? (canAccessPension ? primaryUncrystallisedPot : 0) : partnerUncrystallisedPot;
                const remLsa2 = Math.max(0, (isPrimary ? maxLsa : partnerMaxLsa) - (isPrimary ? primaryCumulativeTaxFreeDrawn : partnerCumulativeTaxFreeDrawn));
                const maxGrossForBR = getGrossForTaxableTarget(brRoom, crystPot2, uncrystPot2, remLsa2, preferUfplsFirst);
                const grossNeeded = getGrossPensionNeededForNetForOwner(remaining, curPBr, owner);
                const draw = Math.min(curPBr, maxGrossForBR, grossNeeded);
                if (draw > 0) {
                  const netDraw = approximateNetFromGrossForOwner(draw, owner);
                  executeDeduct('pension', draw, owner);
                  remaining = Math.max(0, remaining - netDraw);
                  netAchieved += netDraw;
                }
              }
            }
            // Step 3: Spendable Cash/GIA above protected cash reserve floor, capped at `remaining`
            const currentCPot = getSpendableCashGiaForOwner(owner);
            if (currentCPot > 0 && remaining > 0) {
              const draw = Math.min(currentCPot, remaining);
              executeDeduct('cashGia', draw, owner);
              remaining -= draw;
              netAchieved += draw;
            }
            // Step 4: Tax-free ISA (S&S ISA -> Cash ISA -> LISA >=60 -> LISA <60 with 25% penalty), capped at `remaining`
            const currentIPot = isPrimary ? primaryIsaPot : partnerIsaPot;
            if (currentIPot > 0 && remaining > 0) {
              const netDrawn = executeDeduct('isa', remaining, owner);
              remaining = Math.max(0, remaining - netDrawn);
              netAchieved += netDrawn;
            }
            // Step 5: Remaining shortfall from Pension into Higher Rate, capped strictly at `remaining`
            if (hasAccess && remaining > 0) {
              const currentPPot = isPrimary ? getAccessiblePrimaryPensionPot() : partnerPensionPot;
              if (currentPPot > 0) {
                const grossDrawNeeded = getGrossPensionNeededForNetForOwner(remaining, currentPPot, owner);
                const draw = Math.min(currentPPot, grossDrawNeeded);
                if (draw > 0) {
                  const netDraw = approximateNetFromGrossForOwner(draw, owner);
                  executeDeduct('pension', draw, owner);
                  remaining = Math.max(0, remaining - netDraw);
                  netAchieved += netDraw;
                }
              }
            }
          } else if (strategy === 'tax_free_bracket' || strategy === 'basic_rate_bracket' || strategy === 'higher_rate_bracket') {
            const isScot = isPrimary ? profile.taxRegion === 'scotland' : (profile.partnerTaxRegion || profile.taxRegion) === 'scotland';
            const baseCalYrOpt = new Date().getFullYear();
            const inflMult = getTaxBandInflationMultiplier(profile, baseCalYrOpt + (age - safeCurrentAge), cumulativeInflationFactor, baseCalYrOpt);

            const cb = profile.customTaxBands;
            const cEnabled = cb?.enabled;
            const paBase = cEnabled ? (cb.personalAllowance ?? 12570) : 12570;
            const singlePersonalAllowance = paBase * inflMult;

            const rukBasicThresh = cEnabled && cb.basicRateThreshold != null ? cb.basicRateThreshold : RUK_BASIC_THRESHOLD;
            const rukAddThresh = cEnabled && cb.higherRateThreshold != null ? cb.higherRateThreshold : RUK_ADDITIONAL_THRESHOLD;
            const scotIntThresh = cEnabled && cb.scotIntermediateThreshold != null ? cb.scotIntermediateThreshold : SCOT_INTERMEDIATE_THRESHOLD;
            const scotHigherThresh = cEnabled && cb.scotHigherThreshold != null ? cb.scotHigherThreshold : SCOT_HIGHER_THRESHOLD;

            let thresholdGross = singlePersonalAllowance;
            if (strategy === 'basic_rate_bracket') {
              thresholdGross = singlePersonalAllowance + ((isScot ? scotIntThresh : rukBasicThresh) * inflMult);
            } else if (strategy === 'higher_rate_bracket') {
              thresholdGross = (isScot ? (singlePersonalAllowance + (scotHigherThresh * inflMult)) : (rukAddThresh * inflMult));
            }

            const incomeAlready = isPrimary
              ? (h1TaxablePayHist + primaryGuaranteedIncome + primaryTaxableDrawnThisYear)
              : (partnerWorkingGrossSalary + partnerGuaranteedIncome + partnerTaxableDrawnThisYear);
            const room = Math.max(0, thresholdGross - incomeAlready);

            const getGrossForTaxableTarget = (
              taxableTarget: number,
              crystPot: number,
              uncrystPot: number,
              remainingLsa: number,
              preferUfplsFirst: boolean
            ): number => {
              if (taxableTarget <= 0) return 0;
              const uncrystWithPcls = Math.min(Math.max(0, uncrystPot), Math.max(0, remainingLsa) * 4);
              const maxTaxableWithPcls = uncrystWithPcls * 0.75;
              if (preferUfplsFirst) {
                if (taxableTarget <= maxTaxableWithPcls) {
                  return taxableTarget / 0.75;
                }
                return uncrystWithPcls + (taxableTarget - maxTaxableWithPcls);
              }
              if (taxableTarget <= crystPot) return taxableTarget;
              const remTaxable = taxableTarget - crystPot;
              if (remTaxable <= maxTaxableWithPcls) {
                return crystPot + (remTaxable / 0.75);
              }
              return crystPot + uncrystWithPcls + (remTaxable - maxTaxableWithPcls);
            };

            // Pre-75 Partner Death Beneficiary FAD: 0% tax, £0 LSA, accessible pre-NMPA — draw first before taxable pension
            if (isPrimary && primaryTaxFreeInheritedPensionPot > 0 && remaining > 0) {
              const inhDraw = Math.min(primaryTaxFreeInheritedPensionPot, remaining);
              const netDraw = approximateNetFromGrossForOwner(inhDraw, owner);
              executeDeduct('pension', inhDraw, owner);
              remaining = Math.max(0, remaining - netDraw);
              netAchieved += netDraw;
            }

            const crystPot = isPrimary ? primaryCrystallisedPot : partnerCrystallisedPot;
            const uncrystPot = isPrimary ? (canAccessPension ? primaryUncrystallisedPot : 0) : partnerUncrystallisedPot;
            const remLsa = Math.max(0, (isPrimary ? maxLsa : partnerMaxLsa) - (isPrimary ? primaryCumulativeTaxFreeDrawn : partnerCumulativeTaxFreeDrawn));
            const preferUfplsFirst = Boolean(isPrimary && profile.preferUfplsFromUncrystallised && canAccessPension);

            const curPBracket = isPrimary ? getAccessiblePrimaryPensionPot() : partnerPensionPot;
            const maxGrossForBracket = hasAccess ? getGrossForTaxableTarget(room, crystPot, uncrystPot, remLsa, preferUfplsFirst) : 0;
            let targetGross = Math.min(hasAccess ? curPBracket : 0, maxGrossForBracket);
            if (profile.capBracketFillToSpending && targetGross > 0) {
              const maxNet = approximateNetFromGrossForOwner(targetGross, owner);
              if (maxNet > remaining) targetGross = getGrossPensionNeededForNetForOwner(remaining, curPBracket, owner);
            }

            if (targetGross > 0) {
              const netDraw = approximateNetFromGrossForOwner(targetGross, owner);
              executeDeduct('pension', targetGross, owner);
              netAchieved += netDraw;
              remaining = Math.max(0, remaining - netDraw);
            }
            const currentIPot = isPrimary ? primaryIsaPot : partnerIsaPot;
            if (currentIPot > 0 && remaining > 0) {
              const netDrawn = executeDeduct('isa', remaining, owner);
              remaining = Math.max(0, remaining - netDrawn);
              netAchieved += netDrawn;
            }
            const currentCPot = getSpendableCashGiaForOwner(owner);
            if (currentCPot > 0 && remaining > 0) {
              const draw = Math.min(currentCPot, remaining);
              executeDeduct('cashGia', draw, owner);
              remaining -= draw;
              netAchieved += draw;
            }
            // If spending need still remains after bracket, ISA, and Cash are drawn, draw remaining shortfall from pension
            if (hasAccess && remaining > 0) {
              const currentPPot = isPrimary ? getAccessiblePrimaryPensionPot() : partnerPensionPot;
              if (currentPPot > 0) {
                const grossDrawNeeded = getGrossPensionNeededForNetForOwner(remaining, currentPPot, owner);
                const draw = Math.min(currentPPot, grossDrawNeeded);
                if (draw > 0) {
                  const netDraw = approximateNetFromGrossForOwner(draw, owner);
                  executeDeduct('pension', draw, owner);
                  remaining = Math.max(0, remaining - netDraw);
                  netAchieved += netDraw;
                }
              }
            }
          } else if (strategy === 'pro_rata') {
            const totalAccessible = cPot + iPot + (hasAccess ? pPot : 0);
            if (totalAccessible > 0 && remaining > 0) {
              if (hasAccess && pPot > 0) {
                const portion = pPot / totalAccessible;
                const netToDraw = remaining * portion;
                const grossDrawNeeded = getGrossPensionNeededForNetForOwner(netToDraw, pPot, owner);
                const draw = Math.min(pPot, grossDrawNeeded);
                const netDraw = approximateNetFromGrossForOwner(draw, owner);
                executeDeduct('pension', draw, owner);
                remaining = Math.max(0, remaining - netDraw);
                netAchieved += netDraw;
              }
              const curINet = getAccessibleIsaNet(owner);
              const nonPensionAccessible = curINet + cPot;
              if (nonPensionAccessible > 0 && remaining > 0) {
                if (curINet > 0) {
                  const portion = curINet / nonPensionAccessible;
                  const netDrawn = executeDeduct('isa', Math.min(curINet, remaining * portion), owner);
                  remaining = Math.max(0, remaining - netDrawn);
                  netAchieved += netDrawn;
                }
                if (cPot > 0 && remaining > 0) {
                  const draw = Math.min(cPot, remaining);
                  executeDeduct('cashGia', draw, owner);
                  remaining -= draw;
                  netAchieved += draw;
                }
              }
            }
          }
          return netAchieved;
        };

        const primaryStrategy = getDrawdownStrategyForAge(profile, age, false);
        const partnerStrategy = profile.isCouplePlanning ? getDrawdownStrategyForAge(profile, partnerAge, true) : primaryStrategy;

        let priAchieved = 0;
        let partAchieved = 0;

        if (
          profile.isCouplePlanning &&
          !partnerDead &&
          primaryStrategy === 'tax_optimizer' &&
          partnerStrategy === 'tax_optimizer' &&
          !isReinvestExcess &&
          remainingNeeded > 0
        ) {
          // ENG-10: Joint 5-step household tax-band equalization matching taxOptimizerSolver.ts
          const isPriScotJoint = profile.taxRegion === 'scotland';
          const isPartScotJoint = (profile.partnerTaxRegion || profile.taxRegion) === 'scotland';
          const baseCalYrJoint = new Date().getFullYear();
          const inflMultJoint = getTaxBandInflationMultiplier(profile, baseCalYrJoint + (age - safeCurrentAge), cumulativeInflationFactor, baseCalYrJoint);
          const cbJoint = profile.customTaxBands;
          const cEnabledJoint = cbJoint?.enabled;
          const paBaseJoint = cEnabledJoint ? (cbJoint.personalAllowance ?? 12570) : 12570;
          const singlePAJoint = paBaseJoint * inflMultJoint;
          const rukBasicJoint = cEnabledJoint && cbJoint.basicRateThreshold != null ? cbJoint.basicRateThreshold : RUK_BASIC_THRESHOLD;
          const scotIntJoint = cEnabledJoint && cbJoint.scotIntermediateThreshold != null ? cbJoint.scotIntermediateThreshold : SCOT_INTERMEDIATE_THRESHOLD;
          const priBasicLimit = singlePAJoint + ((isPriScotJoint ? scotIntJoint : rukBasicJoint) * inflMultJoint);
          const partBasicLimit = singlePAJoint + ((isPartScotJoint ? scotIntJoint : rukBasicJoint) * inflMultJoint);

          const getGrossForTaxableTargetJoint = (
            taxableTarget: number,
            crystPot: number,
            uncrystPot: number,
            remainingLsa: number,
            preferUfplsFirst: boolean
          ): number => {
            if (taxableTarget <= 0) return 0;
            const uncrystWithPcls = Math.min(Math.max(0, uncrystPot), Math.max(0, remainingLsa) * 4);
            const maxTaxableWithPcls = uncrystWithPcls * 0.75;
            if (preferUfplsFirst) {
              if (taxableTarget <= maxTaxableWithPcls) return taxableTarget / 0.75;
              return uncrystWithPcls + (taxableTarget - maxTaxableWithPcls);
            }
            if (taxableTarget <= crystPot) return taxableTarget;
            const remTaxable = taxableTarget - crystPot;
            if (remTaxable <= maxTaxableWithPcls) return crystPot + (remTaxable / 0.75);
            return crystPot + uncrystWithPcls + (remTaxable - maxTaxableWithPcls);
          };

          const drawPensionJoint = (grossNeeded: number, owner: 'primary' | 'partner'): { netDraw: number; actualDraw: number } => {
            const avail = owner === 'primary' ? primaryPensionPot : partnerPensionPot;
            const draw = Math.min(avail, grossNeeded);
            if (draw <= 0) return { netDraw: 0, actualDraw: 0 };
            const netDraw = approximateNetFromGrossForOwner(draw, owner);
            executeDeduct('pension', draw, owner);
            return { netDraw, actualDraw: draw };
          };

          let jointRem = remainingNeeded;
          const priPreferUfpls = Boolean(profile.preferUfplsFromUncrystallised && canAccessPension);

          const drawJointPensionBand = (priMaxGross: number, partMaxGross: number) => {
            if (jointRem <= 0) return;
            const priMaxNet = priMaxGross > 0 ? approximateNetFromGrossForOwner(priMaxGross, 'primary') : 0;
            const partMaxNet = partMaxGross > 0 ? approximateNetFromGrossForOwner(partMaxGross, 'partner') : 0;
            const totalBandNet = priMaxNet + partMaxNet;
            if (totalBandNet <= 0) return;

            if (totalBandNet <= jointRem) {
              if (priMaxGross > 0) {
                const { netDraw } = drawPensionJoint(priMaxGross, 'primary');
                jointRem = Math.max(0, jointRem - netDraw);
                priAchieved += netDraw;
              }
              if (partMaxGross > 0 && jointRem > 0) {
                const { netDraw } = drawPensionJoint(partMaxGross, 'partner');
                jointRem = Math.max(0, jointRem - netDraw);
                partAchieved += netDraw;
              }
            } else {
              let priDrawnGross = 0;
              const priTargetNet = Math.min(priMaxNet, jointRem * (priMaxNet / totalBandNet));
              if (priTargetNet > 0 && primaryPensionPot > 0) {
                const g = Math.min(priMaxGross, getGrossPensionNeededForNetForOwner(priTargetNet, primaryPensionPot, 'primary'));
                const { netDraw, actualDraw } = drawPensionJoint(g, 'primary');
                priDrawnGross = actualDraw;
                jointRem = Math.max(0, jointRem - netDraw);
                priAchieved += netDraw;
              }
              if (partMaxGross > 0 && jointRem > 0 && partnerPensionPot > 0) {
                const partTargetNet = Math.min(partMaxNet, jointRem);
                const g = Math.min(partMaxGross, getGrossPensionNeededForNetForOwner(partTargetNet, partnerPensionPot, 'partner'));
                const { netDraw } = drawPensionJoint(g, 'partner');
                jointRem = Math.max(0, jointRem - netDraw);
                partAchieved += netDraw;
              }
              const priLeftGross = Math.max(0, priMaxGross - priDrawnGross);
              if (jointRem > 0.5 && priLeftGross > 0 && primaryPensionPot > 0) {
                const g = Math.min(priLeftGross, getGrossPensionNeededForNetForOwner(jointRem, primaryPensionPot, 'primary'));
                const { netDraw } = drawPensionJoint(g, 'primary');
                jointRem = Math.max(0, jointRem - netDraw);
                priAchieved += netDraw;
              }
            }
          };

          // Step 1: Both spouses' 0% Personal Allowance pension rooms (equalized, capped at remainingNeeded)
          const priPaRoom = Math.max(0, singlePAJoint - (h1TaxablePayHist + primaryGuaranteedIncome + primaryTaxableDrawnThisYear));
          const partPaRoom = Math.max(0, singlePAJoint - (partnerWorkingGrossSalary + partnerGuaranteedIncome + partnerTaxableDrawnThisYear));
          const priRemLsa1 = Math.max(0, maxLsa - primaryCumulativeTaxFreeDrawn);
          const partRemLsa1 = Math.max(0, partnerMaxLsa - partnerCumulativeTaxFreeDrawn);
          const priMaxGrossPA = canAccessPension && primaryPensionPot > 0 && priPaRoom > 0
            ? Math.min(primaryPensionPot, getGrossForTaxableTargetJoint(priPaRoom, primaryCrystallisedPot, primaryUncrystallisedPot, priRemLsa1, priPreferUfpls))
            : 0;
          const partMaxGrossPA = partnerCanAccessPension && partnerPensionPot > 0 && partPaRoom > 0
            ? Math.min(partnerPensionPot, getGrossForTaxableTargetJoint(partPaRoom, partnerCrystallisedPot, partnerUncrystallisedPot, partRemLsa1, false))
            : 0;
          drawJointPensionBand(priMaxGrossPA, partMaxGrossPA);

          // Step 2: Both spouses' 20% Basic Rate pension ceilings (equalized before either hits 40% Higher Rate)
          if (jointRem > 0) {
            const priBrRoom = Math.max(0, priBasicLimit - (h1TaxablePayHist + primaryGuaranteedIncome + primaryTaxableDrawnThisYear));
            const partBrRoom = Math.max(0, partBasicLimit - (partnerWorkingGrossSalary + partnerGuaranteedIncome + partnerTaxableDrawnThisYear));
            const priRemLsa2 = Math.max(0, maxLsa - primaryCumulativeTaxFreeDrawn);
            const partRemLsa2 = Math.max(0, partnerMaxLsa - partnerCumulativeTaxFreeDrawn);
            const priMaxGrossBR = canAccessPension && primaryPensionPot > 0 && priBrRoom > 0
              ? Math.min(primaryPensionPot, getGrossForTaxableTargetJoint(priBrRoom, primaryCrystallisedPot, primaryUncrystallisedPot, priRemLsa2, priPreferUfpls))
              : 0;
            const partMaxGrossBR = partnerCanAccessPension && partnerPensionPot > 0 && partBrRoom > 0
              ? Math.min(partnerPensionPot, getGrossForTaxableTargetJoint(partBrRoom, partnerCrystallisedPot, partnerUncrystallisedPot, partRemLsa2, false))
              : 0;
            drawJointPensionBand(priMaxGrossBR, partMaxGrossBR);
          }

          // Step 3: Both spouses' spendable Cash/GIA (above protected reserve), capped at remainingNeeded
          if (jointRem > 0) {
            const priCash = getSpendableCashGiaForOwner('primary');
            const partCash = getSpendableCashGiaForOwner('partner');
            const totalCash = priCash + partCash;
            if (totalCash > 0) {
              if (priCash > 0 && jointRem > 0) {
                const draw = Math.min(priCash, jointRem * (priCash / totalCash));
                executeDeduct('cashGia', draw, 'primary');
                jointRem = Math.max(0, jointRem - draw);
                priAchieved += draw;
              }
              if (partCash > 0 && jointRem > 0) {
                const draw = Math.min(partCash, jointRem);
                executeDeduct('cashGia', draw, 'partner');
                jointRem = Math.max(0, jointRem - draw);
                partAchieved += draw;
              }
              const priCashRem = getSpendableCashGiaForOwner('primary');
              if (priCashRem > 0 && jointRem > 0) {
                const draw = Math.min(priCashRem, jointRem);
                executeDeduct('cashGia', draw, 'primary');
                jointRem = Math.max(0, jointRem - draw);
                priAchieved += draw;
              }
            }
          }

          // Step 4: Both spouses' penalty-free ISAs (S&S ISA + Cash ISA + LISA age >= 60), capped at remainingNeeded
          if (jointRem > 0) {
            const priIsaPf = getAccessibleIsaNet('primary', false);
            const partIsaPf = getAccessibleIsaNet('partner', false);
            const totalIsaPf = priIsaPf + partIsaPf;
            if (totalIsaPf > 0) {
              if (priIsaPf > 0 && jointRem > 0) {
                const netDrawn = executeDeduct('isa', Math.min(priIsaPf, jointRem * (priIsaPf / totalIsaPf)), 'primary', false, false);
                jointRem = Math.max(0, jointRem - netDrawn);
                priAchieved += netDrawn;
              }
              if (partIsaPf > 0 && jointRem > 0) {
                const netDrawn = executeDeduct('isa', Math.min(partIsaPf, jointRem), 'partner', false, false);
                jointRem = Math.max(0, jointRem - netDrawn);
                partAchieved += netDrawn;
              }
              const priIsaPfRem = getAccessibleIsaNet('primary', false);
              if (priIsaPfRem > 0 && jointRem > 0) {
                const netDrawn = executeDeduct('isa', Math.min(priIsaPfRem, jointRem), 'primary', false, false);
                jointRem = Math.max(0, jointRem - netDrawn);
                priAchieved += netDrawn;
              }
            }
          }

          // Step 5: Both spouses' Higher-Rate pension overflow (equalized 50/50 where possible)
          if (jointRem > 0) {
            const priHasP = canAccessPension && primaryPensionPot > 0;
            const partHasP = partnerCanAccessPension && partnerPensionPot > 0;
            if (priHasP && partHasP) {
              const halfTarget = jointRem * 0.5;
              const g1 = getGrossPensionNeededForNetForOwner(halfTarget, primaryPensionPot, 'primary');
              const { netDraw: n1 } = drawPensionJoint(g1, 'primary');
              jointRem = Math.max(0, jointRem - n1);
              priAchieved += n1;
              if (jointRem > 0 && partnerPensionPot > 0) {
                const g2 = getGrossPensionNeededForNetForOwner(jointRem, partnerPensionPot, 'partner');
                const { netDraw: n2 } = drawPensionJoint(g2, 'partner');
                jointRem = Math.max(0, jointRem - n2);
                partAchieved += n2;
              }
              if (jointRem > 0.5 && primaryPensionPot > 0) {
                const g3 = getGrossPensionNeededForNetForOwner(jointRem, primaryPensionPot, 'primary');
                const { netDraw: n3 } = drawPensionJoint(g3, 'primary');
                jointRem = Math.max(0, jointRem - n3);
                priAchieved += n3;
              }
            } else if (priHasP) {
              const g = getGrossPensionNeededForNetForOwner(jointRem, primaryPensionPot, 'primary');
              const { netDraw } = drawPensionJoint(g, 'primary');
              jointRem = Math.max(0, jointRem - netDraw);
              priAchieved += netDraw;
            } else if (partHasP) {
              const g = getGrossPensionNeededForNetForOwner(jointRem, partnerPensionPot, 'partner');
              const { netDraw } = drawPensionJoint(g, 'partner');
              jointRem = Math.max(0, jointRem - netDraw);
              partAchieved += netDraw;
            }
          }
        } else {
          let priAvailTotal = getAccessibleIsaNet('primary') + getSpendableCashGiaForOwner('primary') + getAccessiblePrimaryPensionPot();
          let partAvailTotal = 0;
          if (profile.isCouplePlanning && !partnerDead) {
            partAvailTotal = getAccessibleIsaNet('partner') + getSpendableCashGiaForOwner('partner') + (partnerCanAccessPension ? partnerPensionPot : 0);
          }

          const totalAvail = priAvailTotal + partAvailTotal;
          let priRatio = 1;
          let partRatio = 0;
          if (totalAvail > 0) {
            priRatio = priAvailTotal / totalAvail;
            partRatio = partAvailTotal / totalAvail;
          }

          let primaryNetNeeded = remainingNeeded * priRatio;
          let partnerNetNeeded = remainingNeeded * partRatio;

          priAchieved = executeStrategyForOwner(primaryStrategy, 'primary', primaryNetNeeded);

          let primaryShortfall = primaryNetNeeded - priAchieved;
          if (profile.isCouplePlanning && !partnerDead) {
            partnerNetNeeded += Math.max(0, primaryShortfall);
            partAchieved = executeStrategyForOwner(partnerStrategy, 'partner', partnerNetNeeded);

            let partnerShortfall = partnerNetNeeded - partAchieved;
            if (partnerShortfall > 0) {
              priAchieved += executeStrategyForOwner(primaryStrategy, 'primary', partnerShortfall);
            }
          }
        }

        netDrawdownAchieved = priAchieved + partAchieved;
        let householdShortfall = remainingNeeded - netDrawdownAchieved;

        // Household safety fallback: sweep penalty-free ISAs, spendable Cash/GIA, accessible pensions, protected Cash reserve, then last-resort penalised pre-60 LISA
        if (householdShortfall > 0) {
          if (primaryIsaPot > 0 && householdShortfall > 0) {
            const netDrawn = executeDeduct('isa', householdShortfall, 'primary', false, false);
            householdShortfall = Math.max(0, householdShortfall - netDrawn);
            priAchieved += netDrawn;
          }
          if (profile.isCouplePlanning && !partnerDead && partnerIsaPot > 0 && householdShortfall > 0) {
            const netDrawn = executeDeduct('isa', householdShortfall, 'partner', false, false);
            householdShortfall = Math.max(0, householdShortfall - netDrawn);
            partAchieved += netDrawn;
          }
          const priSpendCash = getSpendableCashGiaForOwner('primary');
          if (priSpendCash > 0 && householdShortfall > 0) {
            const draw = Math.min(priSpendCash, householdShortfall);
            executeDeduct('cashGia', draw, 'primary');
            householdShortfall -= draw;
            priAchieved += draw;
          }
          const partSpendCash = (profile.isCouplePlanning && !partnerDead) ? getSpendableCashGiaForOwner('partner') : 0;
          if (partSpendCash > 0 && householdShortfall > 0) {
            const draw = Math.min(partSpendCash, householdShortfall);
            executeDeduct('cashGia', draw, 'partner');
            householdShortfall -= draw;
            partAchieved += draw;
          }
          const priAvailPenFb = getAccessiblePrimaryPensionPot();
          if (priAvailPenFb > 0 && householdShortfall > 0) {
            const grossNeeded = getGrossPensionNeededForNetForOwner(householdShortfall, priAvailPenFb, 'primary');
            const draw = Math.min(priAvailPenFb, grossNeeded);
            if (draw > 0) {
              const netDraw = approximateNetFromGrossForOwner(draw, 'primary');
              executeDeduct('pension', draw, 'primary');
              householdShortfall = Math.max(0, householdShortfall - netDraw);
              priAchieved += netDraw;
            }
          }
          if (profile.isCouplePlanning && !partnerDead && partnerCanAccessPension && partnerPensionPot > 0 && householdShortfall > 0) {
            const grossNeeded = getGrossPensionNeededForNetForOwner(householdShortfall, partnerPensionPot, 'partner');
            const draw = Math.min(partnerPensionPot, grossNeeded);
            if (draw > 0) {
              const netDraw = approximateNetFromGrossForOwner(draw, 'partner');
              executeDeduct('pension', draw, 'partner');
              householdShortfall = Math.max(0, householdShortfall - netDraw);
              partAchieved += netDraw;
            }
          }
          // Last-resort dip into protected Cash reserve only after penalty-free ISAs and accessible pensions are exhausted
          if (householdShortfall > 0 && primaryCashGiaPot > 0) {
            const draw = Math.min(primaryCashGiaPot, householdShortfall);
            executeDeduct('cashGia', draw, 'primary', true);
            householdShortfall -= draw;
            priAchieved += draw;
          }
          if (householdShortfall > 0 && profile.isCouplePlanning && !partnerDead && partnerCashGiaPot > 0) {
            const draw = Math.min(partnerCashGiaPot, householdShortfall);
            executeDeduct('cashGia', draw, 'partner', true);
            householdShortfall -= draw;
            partAchieved += draw;
          }
          // Final last-resort: penalised pre-60 LISA withdrawal (25% HMRC penalty) only if all penalty-free sources are exhausted
          if (householdShortfall > 0 && primaryLisaPot > 0 && age < LISA_PENALTY_FREE_AGE) {
            const netDrawn = executeDeduct('isa', householdShortfall, 'primary', false, true);
            householdShortfall = Math.max(0, householdShortfall - netDrawn);
            priAchieved += netDrawn;
          }
          if (householdShortfall > 0 && profile.isCouplePlanning && !partnerDead && partnerLisaPot > 0 && partnerAge < LISA_PENALTY_FREE_AGE) {
            const netDrawn = executeDeduct('isa', householdShortfall, 'partner', false, true);
            householdShortfall = Math.max(0, householdShortfall - netDrawn);
            partAchieved += netDrawn;
          }
        }
        netDrawdownAchieved = priAchieved + partAchieved;

        // Check for unfunded spending shortfall (catches pre-NMPA unfunded bridges & mid-retirement exhaustion)
        const totalNetAchieved = netGuaranteedIncome + netDrawdownAchieved + spendOffset;
        if (totalNetAchieved < requiredNetIncomeTarget - 1) {
          hasUnfundedShortfall = true;
          if (depletedAtAge === null) {
            depletedAtAge = age;
          }
        }

        // Reinvest surplus income when net achieved exceeds living expenses spending target (capped at annual ISA limit)
        if (totalNetAchieved > requiredNetIncomeTarget) {
          const surplus = totalNetAchieved - requiredNetIncomeTarget;
          const priReinvestOpt =
            profile.annuityExcessReinvestOption ||
            profile.reinvestDestinationPot ||
            profile.maximizedSpendConfig?.reinvestDestinationPot ||
            'stocks_and_shares_isa';
          const partReinvestOpt =
            profile.partnerAnnuityExcessReinvestOption ||
            profile.partnerReinvestDestinationPot ||
            priReinvestOpt;

          const depositSurplus = (amt: number, opt: string, isPartner: boolean) => {
            if (amt <= 0 || opt === 'none') return;
            if (opt === 'isa' || opt === 'stocks_and_shares_isa' || opt === 'cash_isa') {
              const isCashIsaDest = opt === 'cash_isa';
              const usedIsa = isPartner ? partnerIsaSubscribedThisYear : primaryIsaSubscribedThisYear;
              const remIsa = Math.max(0, isaLimit - usedIsa);
              const toIsa = Math.min(amt, remIsa);
              const overflow = Math.max(0, amt - toIsa);
              if (toIsa > 0) {
                const isaRate = isCashIsaDest ? cashIsaReturnRate : isaReturnRate;
                addProRata('isa', toIsa * (1 + isaRate / 2), isPartner, isCashIsaDest ? 'cash_isa' : 'ss_isa');
                if (isPartner) partnerIsaSubscribedThisYear += toIsa;
                else primaryIsaSubscribedThisYear += toIsa;
              }
              if (overflow > 0) {
                const ovRate = isCashIsaDest ? cashSavingsReturnRate : cashGiaReturnRate;
                addProRata('cashGia', overflow * (1 + ovRate / 2), isPartner, isCashIsaDest ? 'cash_savings' : 'gia');
              }
            } else if (opt === 'premium_bonds') {
              depositPremiumBondsWithCap(amt * (1 + cashSavingsReturnRate / 2), isPartner);
            } else if (opt === 'gia') {
              addProRata('cashGia', amt * (1 + cashGiaReturnRate / 2), isPartner, 'gia');
            } else {
              addProRata('cashGia', amt * (1 + cashSavingsReturnRate / 2), isPartner, 'cash_savings');
            }
          };

          if (profile.isCouplePlanning && !partnerDead && (profile.partnerAnnuityExcessReinvestOption || profile.partnerReinvestDestinationPot)) {
            const halfSurplus = surplus / 2;
            depositSurplus(halfSurplus, priReinvestOpt, false);
            depositSurplus(halfSurplus, partReinvestOpt, true);
          } else {
            depositSurplus(surplus, priReinvestOpt, false);
          }
        }
      }

      const totalPot = pensionPot + isaPot + cashGiaPot + unmaturedGiltValue;
      const totalPotReal = totalPot / cumulativeInflationFactor;

      if (totalPot < minPotBalance) minPotBalance = totalPot;
      if (totalPotReal < minRealPotBalance) minRealPotBalance = totalPotReal;

      trajectory.push({
        yearIndex: yr,
        calendarYear,
        age,
        partnerAge: profile.isCouplePlanning ? partnerAge : undefined,
        isRetired,
        histYear: hData.year,
        histEvent: hData.event,
        histEquityReturn: hData.equityReturn,
        histBondReturn: hData.bondReturn,
        histCashReturn: hData.cashReturn,
        histInflation: hData.inflation,
        blendedReturn: Math.round(blendedReturnRate * 1000) / 10,
        pensionPot: Math.round(pensionPot),
        isaPot: Math.round(isaPot),
        cashGiaPot: Math.round(cashGiaPot),
        totalPot: Math.round(totalPot),
        totalPotReal: Math.round(totalPotReal),
        drawdownAmount: Math.round(drawdownThisYr),
        primaryUncrystallisedPot: Math.round(primaryUncrystallisedPot),
        primaryCrystallisedPot: Math.round(primaryCrystallisedPot),
        partnerUncrystallisedPot: Math.round(partnerUncrystallisedPot),
        partnerCrystallisedPot: Math.round(partnerCrystallisedPot),
      });

      // Escalate inflation at end of year so Year 0 uses cumulativeInflationFactor = 1.0
      cumulativeInflationFactor *= (1 + hInf);
      cumulativeTripleLockFactor *= (1 + Math.max(TRIPLE_LOCK_MIN_FLOOR, hInf));
    }

    const lastSnap = trajectory[trajectory.length - 1];
    const isSuccess = !hasUnfundedShortfall && depletedAtAge === null;

    runResults.push({
      startYear: startData.year,
      startIndex,
      startEvent: startData.event,
      isSuccess,
      depletedAtAge,
      minPotBalance: Math.round(minPotBalance),
      minRealPotBalance: Math.round(minRealPotBalance === Number.POSITIVE_INFINITY ? lastSnap.totalPotReal : minRealPotBalance),
      retirementPotBalance: Math.round(retirementPotBalance),
      finalNominalBalance: lastSnap.totalPot,
      finalRealBalance: lastSnap.totalPotReal,
      trajectory,
    });
  }

  // Calculate Aggregates (1-decimal precision so 71/75 reports 94.7% rather than rounding to 95.0%)
  const successfulRuns = runResults.filter((r) => r.isSuccess).length;
  const successRate = Math.round((successfulRuns / runResults.length) * 1000) / 10;

  // Sort runs by final real balance to find percentiles, best, worst
  const sortedByRealWealth = [...runResults].sort((a, b) => {
    if (a.finalRealBalance !== b.finalRealBalance) return a.finalRealBalance - b.finalRealBalance;
    if (a.depletedAtAge !== null && b.depletedAtAge !== null) return a.depletedAtAge - b.depletedAtAge;
    if (a.depletedAtAge !== null) return -1;
    if (b.depletedAtAge !== null) return 1;
    return 0;
  });
  
  const sortedByNominalWealth = [...runResults].sort((a, b) => {
    if (a.finalNominalBalance !== b.finalNominalBalance) return a.finalNominalBalance - b.finalNominalBalance;
    if (a.depletedAtAge !== null && b.depletedAtAge !== null) return a.depletedAtAge - b.depletedAtAge;
    if (a.depletedAtAge !== null) return -1;
    if (b.depletedAtAge !== null) return 1;
    return 0;
  });

  // Worst start year: earliest depletion age, or lowest final real balance
  const sortedByWorst = [...runResults].sort((a, b) => {
    if (a.depletedAtAge !== null && b.depletedAtAge !== null) {
      return a.depletedAtAge - b.depletedAtAge;
    }
    if (a.depletedAtAge !== null) return -1;
    if (b.depletedAtAge !== null) return 1;
    return a.finalRealBalance - b.finalRealBalance;
  });

  const worstStartYear = sortedByWorst[0];
  const bestStartYear = sortedByRealWealth[sortedByRealWealth.length - 1];

  const medianFinalReal = Math.round(getPercentile(sortedByRealWealth.map((r) => r.finalRealBalance), 50));
  const p10FinalReal = Math.round(getPercentile(sortedByRealWealth.map((r) => r.finalRealBalance), 10));
  const p90FinalReal = Math.round(getPercentile(sortedByRealWealth.map((r) => r.finalRealBalance), 90));

  const medianFinalNominal = Math.round(getPercentile(sortedByNominalWealth.map((r) => r.finalNominalBalance), 50));
  const p10FinalNominal = Math.round(getPercentile(sortedByNominalWealth.map((r) => r.finalNominalBalance), 10));
  const p90FinalNominal = Math.round(getPercentile(sortedByNominalWealth.map((r) => r.finalNominalBalance), 90));

  // Build aggregate trajectory percentiles by year Index
  const effRetAgeAgg = getEffectiveRetirementAge(profile, false);
  const aggregateTrajectory: HistoricAggregateYear[] = [];
  for (let yr = 0; yr < numYears; yr++) {
    const age = safeCurrentAge + yr;
    const calendarYear = new Date().getFullYear() + yr;
    const isRetired = age >= effRetAgeAgg;

    const nominalPotsAtYr = runResults.map((r) => r.trajectory[yr]?.totalPot || 0).sort((a, b) => a - b);
    const realPotsAtYr = runResults.map((r) => r.trajectory[yr]?.totalPotReal || 0).sort((a, b) => a - b);

    aggregateTrajectory.push({
      age,
      calendarYear,
      isRetired,
      p10TotalPot: Math.round(getPercentile(nominalPotsAtYr, 10)),
      p25TotalPot: Math.round(getPercentile(nominalPotsAtYr, 25)),
      p50TotalPot: Math.round(getPercentile(nominalPotsAtYr, 50)),
      p75TotalPot: Math.round(getPercentile(nominalPotsAtYr, 75)),
      p90TotalPot: Math.round(getPercentile(nominalPotsAtYr, 90)),
      p10RealPot: Math.round(getPercentile(realPotsAtYr, 10)),
      p25RealPot: Math.round(getPercentile(realPotsAtYr, 25)),
      p50RealPot: Math.round(getPercentile(realPotsAtYr, 50)),
      p75RealPot: Math.round(getPercentile(realPotsAtYr, 75)),
      p90RealPot: Math.round(getPercentile(realPotsAtYr, 90)),
    });
  }

  return {
    totalRuns: runResults.length,
    successfulRuns,
    successRate,
    worstStartYear,
    bestStartYear,
    medianFinalNominal,
    medianFinalReal,
    p10FinalReal,
    p90FinalReal,
    p10FinalNominal,
    p90FinalNominal,
    runResults,
    aggregateTrajectory,
    allocation: normalizeAssetAllocation(
      customAllocation || (
        profile.assetAllocationSplit?.enabled
          ? (safeCurrentAge >= effRetAgeAgg
              ? profile.assetAllocationSplit.decumulation
              : profile.assetAllocationSplit.accumulation)
          : undefined
      ),
      safeCurrentAge >= effRetAgeAgg
        ? { equityPercent: 40, bondPercent: 50, cashPercent: 10 }
        : { equityPercent: 80, bondPercent: 15, cashPercent: 5 }
    ),
    maxAge,
  };
}

export const runHistoricSimulation = runHistoricModelingSimulation;
