import { GiltLadderConfig, GiltLadderRung, GiltLadderSummary, UserProfile, InvestmentPots } from '../types';
import { PERSONAL_ALLOWANCE, RUK_BASIC_THRESHOLD, RUK_ADDITIONAL_THRESHOLD } from '../config/ukTaxRates';
import { getTaxBandInflationMultiplier } from './ukTaxEngine';

export interface GiltLadderRungWithGross extends GiltLadderRung {
  /** Total gross coupon cashflow received in this rung's year (own coupon + gross coupons from longer-dated rungs). */
  annualGrossCouponCashflow: number;
  /** Gross coupons received in this rung's year from longer-dated unmatured rungs (before tax). */
  futureGrossCouponsReceived: number;
}

export interface GiltReferenceData {
  isin: string;
  name: string;
  shortCode: string;
  maturityYear: number;
  maturityDate: string;
  couponPercent: number;
  benchmarkPrice: number; // Clean price per £100 nominal
  category: 'low_coupon' | 'benchmark';
}

/**
 * Curated list of UK Government Gilts (DMO issues) commonly used for low-coupon tax arbitrage and liability matching.
 */
export const UK_GILT_DATABASE: GiltReferenceData[] = [
  // 2026
  { isin: 'GB00BL68HJ04', name: 'Treasury 0.125% 2026', shortCode: 'TN26', maturityYear: 2026, maturityDate: '31/01/2026', couponPercent: 0.125, benchmarkPrice: 97.40, category: 'low_coupon' },
  { isin: 'GB00BYYW2V44', name: 'Treasury 1.500% 2026', shortCode: 'T26', maturityYear: 2026, maturityDate: '22/07/2026', couponPercent: 1.500, benchmarkPrice: 96.80, category: 'benchmark' },
  { isin: 'GB00BYZNBH56', name: 'Treasury 0.375% 2026', shortCode: 'TG26', maturityYear: 2026, maturityDate: '22/10/2026', couponPercent: 0.375, benchmarkPrice: 95.20, category: 'low_coupon' },

  // 2027
  { isin: 'GB00BDRHNP05', name: 'Treasury 1.250% 2027', shortCode: 'TR27', maturityYear: 2027, maturityDate: '22/07/2027', couponPercent: 1.250, benchmarkPrice: 93.60, category: 'low_coupon' },
  { isin: 'GB00B16NNR78', name: 'Treasury 4.250% 2027', shortCode: 'T27', maturityYear: 2027, maturityDate: '07/12/2027', couponPercent: 4.250, benchmarkPrice: 99.80, category: 'benchmark' },

  // 2028
  { isin: 'GB00BMBL1D56', name: 'Treasury 0.125% 2028', shortCode: 'TG28', maturityYear: 2028, maturityDate: '31/01/2028', couponPercent: 0.125, benchmarkPrice: 89.10, category: 'low_coupon' },
  { isin: 'GB00BFX0RH92', name: 'Treasury 1.625% 2028', shortCode: 'T28', maturityYear: 2028, maturityDate: '22/10/2028', couponPercent: 1.625, benchmarkPrice: 91.20, category: 'benchmark' },

  // 2029
  { isin: 'GB00BJL47801', name: 'Treasury 0.500% 2029', shortCode: 'T29', maturityYear: 2029, maturityDate: '22/10/2029', couponPercent: 0.500, benchmarkPrice: 84.80, category: 'low_coupon' },
  { isin: 'GB00BJMHB534', name: 'Treasury 0.875% 2029', shortCode: 'T29B', maturityYear: 2029, maturityDate: '22/10/2029', couponPercent: 0.875, benchmarkPrice: 86.10, category: 'benchmark' },

  // 2030
  { isin: 'GB00BL68HH89', name: 'Treasury 0.375% 2030', shortCode: 'T30', maturityYear: 2030, maturityDate: '22/10/2030', couponPercent: 0.375, benchmarkPrice: 80.50, category: 'low_coupon' },
  { isin: 'GB00B24FF097', name: 'Treasury 4.750% 2030', shortCode: 'T30B', maturityYear: 2030, maturityDate: '07/12/2030', couponPercent: 4.750, benchmarkPrice: 101.40, category: 'benchmark' },

  // 2031
  { isin: 'GB00BMBL1G87', name: 'Treasury 0.250% 2031', shortCode: 'T31', maturityYear: 2031, maturityDate: '31/07/2031', couponPercent: 0.250, benchmarkPrice: 76.80, category: 'low_coupon' },
  { isin: 'GB00BN65R300', name: 'Treasury 1.000% 2031', shortCode: 'T31B', maturityYear: 2031, maturityDate: '22/04/2031', couponPercent: 1.000, benchmarkPrice: 80.20, category: 'benchmark' },

  // 2032
  { isin: 'GB00BM8Z2T38', name: 'Treasury 1.000% 2032', shortCode: 'T32', maturityYear: 2032, maturityDate: '22/04/2032', couponPercent: 1.000, benchmarkPrice: 76.50, category: 'low_coupon' },
  { isin: 'GB0004893086', name: 'Treasury 4.250% 2032', shortCode: 'T32B', maturityYear: 2032, maturityDate: '07/06/2032', couponPercent: 4.250, benchmarkPrice: 98.60, category: 'benchmark' },

  // 2033
  { isin: 'GB00BM8Z2S21', name: 'Treasury 0.625% 2033', shortCode: 'T33', maturityYear: 2033, maturityDate: '07/06/2033', couponPercent: 0.625, benchmarkPrice: 72.10, category: 'low_coupon' },
  { isin: 'GB00BMV7TC44', name: 'Treasury 3.250% 2033', shortCode: 'T33B', maturityYear: 2033, maturityDate: '22/01/2033', couponPercent: 3.250, benchmarkPrice: 91.80, category: 'benchmark' },

  // 2034
  { isin: 'GB00BLPK5R68', name: 'Treasury 0.625% 2034', shortCode: 'T34', maturityYear: 2034, maturityDate: '22/10/2034', couponPercent: 0.625, benchmarkPrice: 68.40, category: 'low_coupon' },
  { isin: 'GB00BPS9DL19', name: 'Treasury 4.625% 2034', shortCode: 'T34B', maturityYear: 2034, maturityDate: '31/01/2034', couponPercent: 4.625, benchmarkPrice: 100.20, category: 'benchmark' },

  // 2035
  { isin: 'GB00BMBL1H94', name: 'Treasury 0.625% 2035', shortCode: 'T35', maturityYear: 2035, maturityDate: '22/10/2035', couponPercent: 0.625, benchmarkPrice: 64.90, category: 'low_coupon' },
  { isin: 'GB00B06YGN05', name: 'Treasury 4.250% 2035', shortCode: 'T35B', maturityYear: 2035, maturityDate: '07/03/2035', couponPercent: 4.250, benchmarkPrice: 97.50, category: 'benchmark' },

  // 2036
  { isin: 'GB00BYY5F144', name: 'Treasury 1.250% 2036', shortCode: 'T36', maturityYear: 2036, maturityDate: '22/10/2036', couponPercent: 1.250, benchmarkPrice: 66.80, category: 'low_coupon' },

  // 2037
  { isin: 'GB00BZB26Y51', name: 'Treasury 1.750% 2037', shortCode: 'T37', maturityYear: 2037, maturityDate: '07/09/2037', couponPercent: 1.750, benchmarkPrice: 68.20, category: 'low_coupon' },

  // 2038
  { isin: 'GB00BF537038', name: 'Treasury 1.625% 2038', shortCode: 'T38', maturityYear: 2038, maturityDate: '22/10/2038', couponPercent: 1.625, benchmarkPrice: 64.50, category: 'low_coupon' },

  // 2039
  { isin: 'GB00B3KJDS62', name: 'Treasury 1.125% 2039', shortCode: 'T39', maturityYear: 2039, maturityDate: '22/10/2039', couponPercent: 1.125, benchmarkPrice: 59.80, category: 'low_coupon' },

  // 2040
  { isin: 'GB00B6460505', name: 'Treasury 1.250% 2040', shortCode: 'T40', maturityYear: 2040, maturityDate: '22/10/2040', couponPercent: 1.250, benchmarkPrice: 57.60, category: 'low_coupon' },
];

/**
 * Estimates clean price for a gilt with given maturity year, coupon, and target yield to maturity (YTM).
 */
export function estimateGiltPrice(
  currentYear: number,
  maturityYear: number,
  couponPercent: number,
  ytmPercent: number = 4.35
): number {
  const yearsToMaturity = Math.max(1, maturityYear - currentYear);
  const safeYtmPercent = Math.max(-99, Number.isFinite(ytmPercent) ? ytmPercent : 4.35);
  const r = safeYtmPercent / 100;
  const c = couponPercent;

  let presentValue = 0;
  for (let t = 1; t <= yearsToMaturity; t++) {
    presentValue += c / Math.pow(1 + r, t);
  }
  presentValue += 100 / Math.pow(1 + r, yearsToMaturity);

  return Math.round(presentValue * 100) / 100;
}

/**
 * Finds the most suitable UK Gilt from the database for a target calendar year and style,
 * or synthesizes an accurate synthetic bond if beyond the curated range.
 */
export function getGiltForYear(
  currentYear: number,
  targetCalendarYear: number,
  giltType: 'low_coupon' | 'benchmark' | 'custom' = 'low_coupon',
  customYieldPercent: number = 4.35
): { isin: string; name: string; couponPercent: number; cleanPrice: number; maturityDate: string } {
  const matches = UK_GILT_DATABASE.filter((g) => {
    if (g.maturityYear !== targetCalendarYear) return false;
    if (g.maturityYear < currentYear) return false;
    // Exclude gilts maturing in January if purchasing in the same calendar year
    if (g.maturityYear === currentYear) {
      const parts = g.maturityDate.split('/');
      const month = parts.length === 3 ? parseInt(parts[1], 10) : 12;
      if (month <= 6) return false;
    }
    return true;
  });

  if (matches.length > 0) {
    if (giltType === 'low_coupon') {
      const lowCoupon = matches.filter((m) => m.category === 'low_coupon').sort((a, b) => a.couponPercent - b.couponPercent)[0];
      if (lowCoupon) {
        return {
          isin: lowCoupon.isin,
          name: lowCoupon.name,
          couponPercent: lowCoupon.couponPercent,
          cleanPrice: lowCoupon.benchmarkPrice,
          maturityDate: lowCoupon.maturityDate,
        };
      }
    } else if (giltType === 'benchmark') {
      const benchmark = matches.filter((m) => m.category === 'benchmark').sort((a, b) => b.couponPercent - a.couponPercent)[0];
      if (benchmark) {
        return {
          isin: benchmark.isin,
          name: benchmark.name,
          couponPercent: benchmark.couponPercent,
          cleanPrice: benchmark.benchmarkPrice,
          maturityDate: benchmark.maturityDate,
        };
      }
    }
    // Fallback to first available match (or custom yield pricing)
    const first = matches[0];
    return {
      isin: first.isin,
      name: first.name,
      couponPercent: first.couponPercent,
      cleanPrice: giltType === 'custom'
        ? estimateGiltPrice(currentYear, targetCalendarYear, first.couponPercent, customYieldPercent)
        : first.benchmarkPrice,
      maturityDate: first.maturityDate,
    };
  }

  // Synthesize for future years beyond database
  const syntheticCoupon = giltType === 'low_coupon' ? 0.75 : 4.0;
  const synthPrice = estimateGiltPrice(currentYear, targetCalendarYear, syntheticCoupon, customYieldPercent);
  return {
    isin: `GB00SYNTH${targetCalendarYear}`,
    name: `UK Treasury ${syntheticCoupon.toFixed(3)}% ${targetCalendarYear}`,
    couponPercent: syntheticCoupon,
    cleanPrice: synthPrice,
    maturityDate: `22/10/${targetCalendarYear}`,
  };
}

export interface CouponTaxRateOptions {
  /** True when the gilt ladder is purchased at or after retirement age. */
  isRetired?: boolean;
  /** Estimated post-retirement taxable income (used instead of pre-retirement salary when retired). */
  estimatedRetirementIncome?: number;
  /** Estimated annual gross gilt coupon/savings interest (£) to apply UK Personal Savings Allowance (PSA) & Starting Rate for Savings. */
  estimatedAnnualCouponIncome?: number;
  /** Inflation multiplier applied to UK Personal Allowance & Income Tax band thresholds when purchaseAge > currentAge. */
  taxBandInflationMultiplier?: number;
}

/**
 * Determines the effective marginal income tax rate on Gilt coupons based on funding source,
 * investor tax bracket, retirement status, £5,000 Starting Rate for Savings (ITA 2007 s.12B),
 * UK Personal Savings Allowance (£1,000 basic / £500 higher / £0 additional),
 * and inflation-scaled income tax thresholds when purchased in a future tax year.
 */
export function getCouponTaxRate(
  fundingSource: GiltLadderConfig['fundingSource'],
  taxBracketOverride?: GiltLadderConfig['taxBracketOverride'],
  profileGrossSalary: number = 50000,
  options?: CouponTaxRateOptions
): number {
  // ISA and Pension are 100% tax sheltered
  if (fundingSource === 'isa' || fundingSource === 'pension') {
    return 0.0;
  }

  const bandMult = Math.max(1, options?.taxBandInflationMultiplier ?? 1);
  const paThreshold = PERSONAL_ALLOWANCE * bandMult;
  const basicCeiling = (PERSONAL_ALLOWANCE + RUK_BASIC_THRESHOLD) * bandMult;
  const additionalThreshold = RUK_ADDITIONAL_THRESHOLD * bandMult;
  const STARTING_RATE_SAVINGS_MAX = 5_000;

  let marginalRate: number;
  let personalSavingsAllowance: number;
  let startingRateAllowance = 0;
  let unusedPersonalAllowance = 0;

  if (taxBracketOverride && taxBracketOverride !== 'auto') {
    switch (taxBracketOverride) {
      case 'basic':
        marginalRate = 0.20;
        personalSavingsAllowance = 1000;
        break;
      case 'higher':
        marginalRate = 0.40;
        personalSavingsAllowance = 500;
        break;
      case 'additional':
        marginalRate = 0.45;
        personalSavingsAllowance = 0;
        break;
      default:
        marginalRate = 0.20;
        personalSavingsAllowance = 1000;
        break;
    }
  } else {
    // When retired (purchaseAge >= personRetireAge), do not tax coupons at pre-retirement salary;
    // use post-retirement estimated income (defaulting to basic-rate band).
    const effectiveIncome = options?.isRetired
      ? (options.estimatedRetirementIncome ?? 30000)
      : profileGrossSalary;

    const nonSavingsAbovePa = Math.max(0, effectiveIncome - paThreshold);
    unusedPersonalAllowance = Math.max(0, paThreshold - effectiveIncome);
    startingRateAllowance = Math.max(0, STARTING_RATE_SAVINGS_MAX - nonSavingsAbovePa);

    if (effectiveIncome > additionalThreshold) {
      marginalRate = 0.45;
      personalSavingsAllowance = 0;
    } else if (effectiveIncome > basicCeiling) {
      marginalRate = 0.40;
      personalSavingsAllowance = 500;
    } else if (effectiveIncome <= paThreshold) {
      // Below PA: 0% marginal rate on initial savings; if coupon income is supplied and exceeds
      // unused PA + £5,000 Starting Rate for Savings + £1,000 PSA, excess is taxed at 20% basic rate.
      marginalRate = options?.estimatedAnnualCouponIncome !== undefined ? 0.20 : 0.0;
      personalSavingsAllowance = 1000;
    } else if (effectiveIncome < paThreshold + STARTING_RATE_SAVINGS_MAX && options?.estimatedAnnualCouponIncome === undefined) {
      // Within £5,000 Starting Rate for Savings band when coupon size is not specified
      marginalRate = 0.0;
      personalSavingsAllowance = 1000;
    } else {
      marginalRate = 0.20;
      personalSavingsAllowance = 1000;
    }
  }

  // Factor in unused PA, £5,000 Starting Rate for Savings (ITA 2007 s.12B), and UK PSA when annual coupon income is provided
  if (
    marginalRate > 0 &&
    options?.estimatedAnnualCouponIncome !== undefined &&
    options.estimatedAnnualCouponIncome > 0
  ) {
    const totalZeroRateHeadroom = unusedPersonalAllowance + startingRateAllowance + personalSavingsAllowance;
    const taxableCoupon = Math.max(0, options.estimatedAnnualCouponIncome - totalZeroRateHeadroom);
    return marginalRate * (taxableCoupon / options.estimatedAnnualCouponIncome);
  }

  return marginalRate;
}

/**
 * Solves exact annual Internal Rate of Return (IRR) for a series of cashflows:
 * -upfrontCost at t = 0, and annualCashflows[t - 1] at t = 1..N.
 * Uses bisection on the strictly monotonic NPV function; returns 0 when cost <= 0 or profit <= 0.
 */
export function solveGiltLadderIRR(upfrontCost: number, annualCashflows: number[]): number {
  if (upfrontCost <= 0 || annualCashflows.length === 0) return 0;
  const totalInflows = annualCashflows.reduce((sum, cf) => sum + cf, 0);
  if (totalInflows <= upfrontCost) return 0;

  const npv = (rate: number): number => {
    let total = -upfrontCost;
    for (let i = 0; i < annualCashflows.length; i++) {
      total += annualCashflows[i] / Math.pow(1 + rate, i + 1);
    }
    return total;
  };

  let low = 0;
  let high = 1.0; // 100% p.a.
  while (npv(high) > 0 && high < 100) {
    high *= 2;
  }
  if (npv(high) > 0) return high;

  for (let iter = 0; iter < 64; iter++) {
    const mid = (low + high) / 2;
    const val = npv(mid);
    if (Math.abs(val) < 1e-7) {
      return mid;
    }
    if (val > 0) {
      low = mid;
    } else {
      high = mid;
    }
  }

  return (low + high) / 2;
}

/**
 * Core UK Gilt Ladder matching and pricing engine.
 * Computes exact nominal bond requirements, cashflow deliveries, coupon cascades, and tax arbitrage savings.
 */
export function calculateGiltLadder(
  config: GiltLadderConfig,
  profile: UserProfile,
  pots?: InvestmentPots
): GiltLadderSummary {
  const isPartner = config.owner === 'partner';
  const personCurrentAge = isPartner ? (profile.partnerCurrentAge ?? profile.currentAge) : profile.currentAge;
  const personRetireAge = isPartner ? (profile.partnerTargetRetirementAge ?? profile.targetRetirementAge ?? 60) : profile.targetRetirementAge;
  const personStatePensionAge = isPartner
    ? ((profile.partnerStatePensionAge ?? profile.statePensionAge ?? 67) + (profile.partnerStatePensionDeferralYears || 0))
    : ((profile.statePensionAge || 67) + (profile.statePensionDeferralYears || 0));
  const personSalary = isPartner ? (profile.partnerGrossAnnualSalary ?? 0) : (profile.grossAnnualSalary ?? 50000);
  const personDOB = isPartner ? profile.partnerDateOfBirth : profile.dateOfBirth;

  const purchaseAge = Math.max(personCurrentAge, config.purchaseAge || config.startAge || personRetireAge);
  const durationYears = config.durationYears !== undefined
    ? config.durationYears
    : config.endAge
      ? Math.max(1, config.endAge - purchaseAge)
      : Math.max(1, Math.min(10, personStatePensionAge - purchaseAge));

  if (durationYears <= 0 || !config.targetAnnualIncome || config.targetAnnualIncome <= 0) {
    return {
      totalUpfrontCost: 0,
      totalNominal: 0,
      totalGuaranteedPayout: 0,
      totalPayoutDelivered: 0,
      totalTaxFreeGain: 0,
      totalTaxFreeCapitalGains: 0,
      totalTaxPaid: 0,
      taxSavedVsCash: 0,
      blendedNetYieldPercent: 0,
      effectiveAnnualYieldPercent: 0,
      equivalentGrossYieldPercent: 0,
      durationYears: 0,
      isFundingSufficient: true,
      rungs: [],
    };
  }

  const currentYear = new Date().getFullYear();
  const birthYear = personDOB
    ? new Date(personDOB).getFullYear()
    : currentYear - personCurrentAge;

  const inflationRate = (profile.expectedInflationRate ?? 2.5) / 100;
  const yearsUntilPurchase = Math.max(0, purchaseAge - personCurrentAge);
  const purchaseCalendarYear = currentYear + yearsUntilPurchase;
  const cumulativeInflationToPurchase = Math.pow(1 + inflationRate, yearsUntilPurchase);
  const taxBandInflationMultiplier = yearsUntilPurchase > 0
    ? getTaxBandInflationMultiplier(profile, purchaseCalendarYear, cumulativeInflationToPurchase, currentYear)
    : 1;

  const isRetiredAtPurchase = purchaseAge >= personRetireAge;
  const baseRetirementIncome = profile.isCouplePlanning
    ? (profile.targetRetirementIncomeAnnual || 30000) / 2
    : (profile.targetRetirementIncomeAnnual || 30000);
  const estimatedRetirementIncome = yearsUntilPurchase > 0
    ? baseRetirementIncome * cumulativeInflationToPurchase
    : baseRetirementIncome;
  const isInflationLinked = Boolean(config.inflationLinked || config.inflationAdjusted);
  const defaultYtm = Math.max(-99, Number.isFinite(config.customYieldPercent ?? 4.35) ? (config.customYieldPercent ?? 4.35) : 4.35);
  const resolvedGiltType: 'low_coupon' | 'benchmark' | 'custom' = config.giltType
    ? config.giltType
    : config.strategyMode === 'benchmark_yield'
      ? 'benchmark'
      : config.strategyMode === 'custom_yield'
        ? 'custom'
        : 'low_coupon';
  const purchaseYear = birthYear + purchaseAge;

  // Initialize rungs structure
  interface RawRung {
    index: number;
    year: number;
    age: number;
    targetNetCashflow: number;
    giltName: string;
    isin: string;
    maturityDate: string;
    couponPercent: number;
    cleanPrice: number;
    nominal: number;
    purchaseCost: number;
    redemptionValue: number;
    grossCouponIncome: number;
    netCouponIncome: number;
    futureCouponsReceived: number;
    futureGrossCouponsReceived: number;
    totalNetPayout: number;
    taxFreeGain: number;
    taxPaid: number;
  }

  const rawRungs: RawRung[] = [];

  // Each rung i matures in consecutive years following purchase (purchaseAge + 1 + i)
  for (let i = 0; i < durationYears; i++) {
    const age = purchaseAge + 1 + i;
    const year = birthYear + age;
    const targetNetCashflow = isInflationLinked
      ? Math.round(config.targetAnnualIncome * Math.pow(1 + inflationRate, i + 1))
      : config.targetAnnualIncome;

    const giltInfo = getGiltForYear(purchaseYear, year, resolvedGiltType, defaultYtm);
    const cleanPrice = (purchaseYear > currentYear || resolvedGiltType === 'custom')
      ? estimateGiltPrice(purchaseYear, year, giltInfo.couponPercent, defaultYtm)
      : giltInfo.cleanPrice;

    rawRungs.push({
      index: i,
      year,
      age,
      targetNetCashflow,
      giltName: giltInfo.name,
      isin: giltInfo.isin,
      maturityDate: giltInfo.maturityDate,
      couponPercent: giltInfo.couponPercent,
      cleanPrice,
      nominal: 0,
      purchaseCost: 0,
      redemptionValue: 0,
      grossCouponIncome: 0,
      netCouponIncome: 0,
      futureCouponsReceived: 0,
      futureGrossCouponsReceived: 0,
      totalNetPayout: 0,
      taxFreeGain: 0,
      taxPaid: 0,
    });
  }

  // Estimate average annual gross coupon income across the ladder for Personal Savings Allowance relief
  const avgAnnualGrossCoupon =
    rawRungs.reduce((sum, r, idx) => sum + r.targetNetCashflow * (r.couponPercent / 100) * (idx + 1), 0) /
    Math.max(1, durationYears);

  const couponTaxRate = getCouponTaxRate(
    config.fundingSource,
    config.taxBracketOverride,
    personSalary,
    {
      isRetired: isRetiredAtPurchase,
      estimatedRetirementIncome,
      estimatedAnnualCouponIncome: avgAnnualGrossCoupon,
      taxBandInflationMultiplier,
    }
  );

  // Cascading Coupon Matching Algorithm (working backwards from final maturity rung)
  for (let i = durationYears - 1; i >= 0; i--) {
    const current = rawRungs[i];
    const netCouponPerPound = (current.couponPercent / 100) * (1 - couponTaxRate);

    // Sum gross and net coupons coming in year `i` from all longer-dated gilts (j > i)
    let couponsFromFutureRungs = 0;
    let grossCouponsFromFutureRungs = 0;
    let couponsTaxFromFutureRungs = 0;
    for (let j = i + 1; j < durationYears; j++) {
      const futureRung = rawRungs[j];
      const futureGrossCoupon = futureRung.nominal * (futureRung.couponPercent / 100);
      const futureNetCoupon = futureGrossCoupon * (1 - couponTaxRate);
      grossCouponsFromFutureRungs += futureGrossCoupon;
      couponsFromFutureRungs += futureNetCoupon;
      couponsTaxFromFutureRungs += (futureGrossCoupon - futureNetCoupon);
    }
    current.futureCouponsReceived = Math.round(couponsFromFutureRungs);
    current.futureGrossCouponsReceived = Math.round(grossCouponsFromFutureRungs);

    // Remaining cash needed from rung `i` at maturity
    const netCashNeeded = Math.max(0, current.targetNetCashflow - couponsFromFutureRungs);

    // Each £1 nominal of rung `i` delivers £1.00 principal at par + £(netCouponPerPound) coupon
    const cashDeliveredPerNominal = 1.0 + netCouponPerPound;
    const nominalRequired = Math.ceil(netCashNeeded / cashDeliveredPerNominal);

    current.nominal = nominalRequired;
    current.purchaseCost = Math.round(nominalRequired * (current.cleanPrice / 100));
    current.redemptionValue = nominalRequired;

    const grossCoupon = Math.round(nominalRequired * (current.couponPercent / 100));
    const netCoupon = Math.round(grossCoupon * (1 - couponTaxRate));
    const taxOnThisRungCoupon = grossCoupon - netCoupon;

    current.grossCouponIncome = grossCoupon;
    current.netCouponIncome = netCoupon;
    current.taxPaid = Math.round(taxOnThisRungCoupon + couponsTaxFromFutureRungs);
    current.totalNetPayout = current.redemptionValue + current.netCouponIncome + current.futureCouponsReceived;
    current.taxFreeGain = Math.max(0, current.redemptionValue - current.purchaseCost);
  }

  // Aggregate summary metrics
  const totalUpfrontCost = rawRungs.reduce((acc, r) => acc + r.purchaseCost, 0);
  const totalNominal = rawRungs.reduce((acc, r) => acc + r.nominal, 0);
  const totalGuaranteedPayout = rawRungs.reduce((acc, r) => acc + r.totalNetPayout, 0);
  const totalTaxFreeGain = rawRungs.reduce((acc, r) => acc + r.taxFreeGain, 0);
  const totalTaxPaid = rawRungs.reduce((acc, r) => acc + r.taxPaid, 0);

  // Calculate Tax Arbitrage vs Taxable Bank Cash Deposit:
  // In a taxable bank deposit, interest above the Personal Savings Allowance is taxed at the user's marginal rate.
  const bankGrossYield = defaultYtm / 100;
  const estAnnualBankInterest = totalUpfrontCost * bankGrossYield;
  const bankInterestTaxRate = getCouponTaxRate(
    config.fundingSource,
    config.taxBracketOverride,
    personSalary,
    {
      isRetired: isRetiredAtPurchase,
      estimatedRetirementIncome,
      estimatedAnnualCouponIncome: estAnnualBankInterest,
      taxBandInflationMultiplier,
    }
  );
  const bankNetYield = Math.max(-0.99, bankGrossYield * (1 - bankInterestTaxRate));
  let taxableCashUpfrontCost = 0;
  for (let i = 0; i < durationYears; i++) {
    const cashflow = rawRungs[i].targetNetCashflow;
    taxableCashUpfrontCost += cashflow / Math.pow(1 + bankNetYield, i + 1);
  }
  const taxSavedVsCash = Math.max(0, Math.round(taxableCashUpfrontCost - totalUpfrontCost));

  // Exact Blended Net Internal Rate of Return (IRR) via bisection solver
  const irr = solveGiltLadderIRR(
    totalUpfrontCost,
    rawRungs.map((r) => r.totalNetPayout)
  );
  const blendedNetYieldPercent = Math.round(irr * 1000) / 10;

  const equivalentGrossYieldPercent = bankInterestTaxRate > 0 && bankInterestTaxRate < 1
    ? Math.round((blendedNetYieldPercent / (1 - bankInterestTaxRate)) * 10) / 10
    : blendedNetYieldPercent;

  // Check funding sufficiency if pots provided (use partnerPots for partner ladders when available)
  let isFundingSufficient = true;
  const effectivePots = isPartner ? (profile.partnerPots ?? pots) : pots;
  if (effectivePots) {
    let available = 0;
    const source = config.fundingSource || 'gia';
    if (source === 'gia') {
      available = (effectivePots.giaBalance || 0) + (effectivePots.cashSavingsBalance || 0) + (effectivePots.premiumBondsBalance || 0);
    } else if (source === 'isa') {
      available = (effectivePots.stocksAndSharesIsaBalance || 0) + (effectivePots.cashIsaBalance || 0) + (effectivePots.lisaBalance || 0);
    } else if (source === 'cash') {
      available = (effectivePots.cashSavingsBalance || 0) + (effectivePots.cashIsaBalance || 0) + (effectivePots.premiumBondsBalance || 0);
    } else if (source === 'pension') {
      available = (effectivePots.workplacePensionBalance || 0) + (effectivePots.sippBalance || 0);
    } else {
      // blended
      available = (effectivePots.giaBalance || 0) + (effectivePots.stocksAndSharesIsaBalance || 0) + (effectivePots.cashIsaBalance || 0) + (effectivePots.cashSavingsBalance || 0) + (effectivePots.premiumBondsBalance || 0) + (effectivePots.lisaBalance || 0);
    }
    isFundingSufficient = available >= totalUpfrontCost;
  }

  const finalRungs: GiltLadderRungWithGross[] = rawRungs.map((r) => ({
    year: r.year,
    age: r.age,
    giltName: r.giltName,
    isin: r.isin,
    maturityDate: r.maturityDate,
    couponPercent: r.couponPercent,
    cleanPrice: r.cleanPrice,
    nominalRequired: r.nominal,
    purchaseCost: r.purchaseCost,
    redemptionValue: r.redemptionValue,
    maturingPrincipal: r.redemptionValue,
    grossCouponIncome: r.grossCouponIncome,
    netCouponIncome: r.netCouponIncome,
    annualCouponCashflow: r.netCouponIncome + (r.futureCouponsReceived || 0),
    annualGrossCouponCashflow: r.grossCouponIncome + (r.futureGrossCouponsReceived || 0),
    futureCouponsReceived: r.futureCouponsReceived,
    futureGrossCouponsReceived: r.futureGrossCouponsReceived,
    totalNetPayout: r.totalNetPayout,
    taxFreeGain: r.taxFreeGain,
    taxFreeCapitalGain: r.taxFreeGain,
    taxPaid: r.taxPaid,
  }));

  return {
    totalUpfrontCost,
    totalNominal,
    totalGuaranteedPayout,
    totalPayoutDelivered: totalGuaranteedPayout,
    totalTaxFreeGain,
    totalTaxFreeCapitalGains: totalTaxFreeGain,
    totalTaxPaid,
    taxSavedVsCash,
    blendedNetYieldPercent,
    effectiveAnnualYieldPercent: blendedNetYieldPercent,
    equivalentGrossYieldPercent,
    durationYears,
    isFundingSufficient,
    rungs: finalRungs,
  };
}

/**
 * Creates default Gilt Ladder configuration tailored to user profile.
 */
export function getDefaultGiltLadderConfig(profile: UserProfile): GiltLadderConfig {
  const startAge = profile.targetRetirementAge || 60;
  const endAge = Math.max(startAge + 1, Math.min(startAge + 8, (profile.statePensionAge || 67) + (profile.statePensionDeferralYears || 0)));
  const bridgeGap = Math.max(15000, profile.targetRetirementIncomeAnnual || 25000);

  return {
    enabled: false,
    startAge,
    endAge,
    targetAnnualIncome: bridgeGap,
    fundingSource: 'gia',
    giltType: 'low_coupon',
    customYieldPercent: 4.35,
    taxBracketOverride: 'auto',
    inflationLinked: false,
  };
}
