import { describe, it, expect } from 'vitest';
import { computeMortgageSchedule } from '../mortgageEngine';
import { DEFAULT_PROFILE } from '../defaultData';
import { UserProfile } from '../../types';
import { MAX_IMPORT_FILE_BYTES, parseAndValidateImportJson } from '../importValidation';

describe('mortgageEngine ERC expiry (ercEndAge)', () => {
  const baseMortgageProfile: UserProfile = {
    ...DEFAULT_PROFILE,
    currentAge: 50,
    targetRetirementAge: 60,
    mortgage: {
      enabled: true,
      propertyName: 'Primary Residence',
      propertyValue: 450000,
      currentBalance: 200000,
      interestRatePercent: 4.5,
      remainingTermYears: 20,
      repaymentType: 'repayment',
      regularMonthlyOverpayment: 0,
      ercEnabled: true,
      ercPercent: 3,
      ercThresholdPercent: 10,
      payoffAtRetirement: true,
      payoffSourcePot: 'pension_lump_sum',
      deductFromRetirementIncome: true,
    },
  };

  it('applies ERC on payoffAtRetirement when ercEndAge is undefined or age <= ercEndAge', () => {
    const scheduleNoExpiry = computeMortgageSchedule(baseMortgageProfile, 70);
    const stepAt60NoExpiry = scheduleNoExpiry.get(60);
    expect(stepAt60NoExpiry).toBeDefined();
    expect(stepAt60NoExpiry!.retirementPayoffAmount).toBeGreaterThan(0);
    expect(stepAt60NoExpiry!.ercPenaltyPaid).toBeGreaterThan(0);

    const profileAtBoundary: UserProfile = {
      ...baseMortgageProfile,
      mortgage: {
        ...baseMortgageProfile.mortgage!,
        ercEndAge: 60,
      },
    };
    const scheduleBoundary = computeMortgageSchedule(profileAtBoundary, 70);
    expect(scheduleBoundary.get(60)!.ercPenaltyPaid).toBeGreaterThan(0);
  });

  it('waives ERC on payoffAtRetirement when age > ercEndAge', () => {
    const profileExpired: UserProfile = {
      ...baseMortgageProfile,
      mortgage: {
        ...baseMortgageProfile.mortgage!,
        ercEndAge: 55,
      },
    };
    const schedule = computeMortgageSchedule(profileExpired, 70);
    const stepAt60 = schedule.get(60);
    expect(stepAt60).toBeDefined();
    expect(stepAt60!.retirementPayoffAmount).toBeGreaterThan(0);
    expect(stepAt60!.ercPenaltyPaid).toBe(0);
  });

  it('applies ERC on lump-sum overpayments up to ercEndAge and waives it after ercEndAge', () => {
    const profileLumpSums: UserProfile = {
      ...baseMortgageProfile,
      mortgage: {
        ...baseMortgageProfile.mortgage!,
        payoffAtRetirement: false,
        ercEndAge: 54,
        lumpSumOverpayments: [
          { id: 'ls1', name: 'During fix', age: 52, amount: 50000, source: 'cash_savings', enabled: true },
          { id: 'ls2', name: 'After fix', age: 56, amount: 50000, source: 'cash_savings', enabled: true },
        ],
      },
    };

    const schedule = computeMortgageSchedule(profileLumpSums, 70);
    expect(schedule.get(52)!.ercPenaltyPaid).toBeGreaterThan(0);
    expect(schedule.get(56)!.ercPenaltyPaid).toBe(0);
  });
});

describe('importValidation (parseAndValidateImportJson)', () => {
  it('accepts valid scenarios wrapper, single scenario object, and scenario array', () => {
    expect(parseAndValidateImportJson(JSON.stringify({ scenarios: [{ profile: {} }] })).ok).toBe(true);
    expect(parseAndValidateImportJson(JSON.stringify({ profile: { currentAge: 40 }, pots: {} })).ok).toBe(true);
    expect(parseAndValidateImportJson(JSON.stringify([{ profile: { currentAge: 40 }, pots: {} }])).ok).toBe(true);
  });

  it('rejects oversized payloads exceeding 5 MB', () => {
    const res = parseAndValidateImportJson('{"scenarios":[]}', MAX_IMPORT_FILE_BYTES + 1);
    expect(res.ok).toBe(false);
  });

  it('rejects invalid JSON, non-objects, missing required keys, and prototype pollution keys', () => {
    expect(parseAndValidateImportJson('{bad json').ok).toBe(false);
    expect(parseAndValidateImportJson('null').ok).toBe(false);
    expect(parseAndValidateImportJson('"string"').ok).toBe(false);
    expect(parseAndValidateImportJson('123').ok).toBe(false);
    expect(parseAndValidateImportJson('{"foo":"bar"}').ok).toBe(false);
    expect(parseAndValidateImportJson('{"scenarios":[],"__proto__":{"polluted":true}}').ok).toBe(false);
    expect(parseAndValidateImportJson('{"profile":{"constructor":{"prototype":{}}}}').ok).toBe(false);
  });
});
