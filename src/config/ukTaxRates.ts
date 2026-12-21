// UK Tax Year 2026/27 Parameters
export const PERSONAL_ALLOWANCE = 12_570;
export const PA_TAPER_THRESHOLD = 100_000;
export const PA_TAPER_CEILING = 125_140;

// rUK Income Tax Bands
export const RUK_BASIC_RATE = 0.20;
export const RUK_BASIC_THRESHOLD = 37_700;
export const RUK_HIGHER_RATE = 0.40;
export const RUK_ADDITIONAL_THRESHOLD = 125_140; // PA + basic band
export const RUK_ADDITIONAL_RATE = 0.45;

// Scottish Income Tax Bands
export const SCOT_STARTER_RATE = 0.19;
export const SCOT_STARTER_THRESHOLD = 3_967;
export const SCOT_BASIC_RATE = 0.20;
export const SCOT_BASIC_THRESHOLD = 16_956; // cumulative
export const SCOT_INTERMEDIATE_RATE = 0.21;
export const SCOT_INTERMEDIATE_THRESHOLD = 31_092;
export const SCOT_HIGHER_RATE = 0.42;
export const SCOT_HIGHER_THRESHOLD = 62_430;
export const SCOT_ADVANCED_RATE = 0.45;
export const SCOT_ADVANCED_THRESHOLD = 125_140;
export const SCOT_TOP_RATE = 0.48;

// National Insurance
export const EMPLOYER_NI_RATE = 0.15; // 15% from April 2025 (was 13.8%)
export const EMPLOYEE_NI_RATE = 0.08;
export const NI_PRIMARY_THRESHOLD = 12_570;
export const NI_UPPER_EARNINGS_LIMIT = 50_270;
export const NI_ABOVE_UEL_RATE = 0.02;

// Pension Allowances
export const PENSION_ANNUAL_ALLOWANCE = 60_000;
export const MPAA_LIMIT = 10_000; // Money Purchase Annual Allowance (FA 2004 s.227ZA)
export const ISA_ANNUAL_LIMIT = 20_000;
export const LISA_ANNUAL_LIMIT = 4_000;
export const LISA_MAX_OPENING_AGE = 40; // Must open LISA before age 40 (SI 2017/466)
export const LISA_MAX_CONTRIBUTION_AGE = 50; // Cannot contribute from age 50
export const LISA_PENALTY_FREE_AGE = 60;
export const LISA_EARLY_WITHDRAWAL_PENALTY = 0.25; // 25% HMRC withdrawal charge before age 60
export const PCLS_PERCENTAGE = 0.25;
export const LSA_STANDARD_LIMIT = 268_275;
export const LSDBA_STANDARD_LIMIT = 1_073_100; // Lump Sum & Death Benefit Allowance (FA 2004 s.637R)
export const PCLS_RECYCLING_THRESHOLD = 7_500;
export const PCLS_RECYCLING_PERCENTAGE = 0.30;

// State Pension & Voluntary NI (2026/27)
export const STATE_PENSION_FULL_ANNUAL = 12_547.60; // 2026/27 full new State Pension (£241.30/wk)
export const TRIPLE_LOCK_MIN_FLOOR = 0.025; // UK Triple Lock minimum 2.5% annual floor
export const CLASS3_NI_WEEKLY_RATE = 18.40; // 2026/27 Class 3 voluntary NI weekly rate
export const CLASS3_NI_ANNUAL_RATE = 956.80; // 52 * £18.40/wk

// Business Property Relief (Post-6 April 2026 Statutory Cap)
export const BPR_STANDARD_CAP_INDIVIDUAL = 2_500_000; // £2.5m 100% BPR allowance per individual
export const BPR_STANDARD_CAP_COUPLE = 5_000_000; // £5m transferable combined couple BPR allowance
export const BPR_EXCESS_RELIEF_RATE = 0.50; // 50% relief above BPR cap
export const BPR_AIM_RELIEF_RATE = 0.50; // Flat 50% relief on AIM-listed shares (outside £2.5m cap)

// NMPA
export const NMPA_CURRENT = 55;
export const NMPA_FROM_2028 = 57;
