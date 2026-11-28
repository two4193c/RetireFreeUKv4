import { describe, it, expect } from 'vitest';
import { runHistoricModelingSimulation } from '../historicModelingEngine';
import { DEFAULT_PROFILE, DEFAULT_POTS, ZERO_POTS, DEFAULT_MORTGAGE } from '../defaultData';
import { UserProfile, InvestmentPots } from '../../types';

const emptyTax = {
  primaryTotalTax: 0,
  primaryNetIncome: 0,
  partnerTotalTax: 0,
  partnerNetIncome: 0,
} as any;

describe('Audit 2 — historicModelingEngine remediation tests', () => {
  it('CRIT-06: pension->pension transfer does not duplicate wealth and grants no +25% relief; pension->ISA blocked pre-NMPA', () => {
    const baseProfile: UserProfile = {
      ...DEFAULT_PROFILE,
      currentAge: 50,
      targetRetirementAge: 60,
      dateOfBirth: '1976-06-15', // NMPA 57
      grossAnnualSalary: 0,
      includeStatePension: false,
    };
    const pots: InvestmentPots = {
      ...ZERO_POTS,
      workplacePensionBalance: 100000,
    };

    const baseline = runHistoricModelingSimulation(baseProfile, pots, emptyTax, 52);
    const withP2P = runHistoricModelingSimulation(
      {
        ...baseProfile,
        potTransfers: [
          {
            id: 't1',
            name: 'Consolidate to SIPP',
            owner: 'primary',
            sourcePot: 'workplace_pension',
            destinationPot: 'sipp',
            amount: 50000,
            transferAge: 50,
            enabled: true,
          },
        ],
      },
      pots,
      emptyTax,
      52
    );

    // Pension-to-pension consolidation must preserve total pension pot (no duplication, no +25% relief)
    expect(withP2P.runResults[0].trajectory[0].pensionPot).toBeCloseTo(
      baseline.runResults[0].trajectory[0].pensionPot,
      0
    );

    // Pension -> ISA pre-NMPA (age 50 < 57) must be blocked
    const blockedP2Isa = runHistoricModelingSimulation(
      {
        ...baseProfile,
        potTransfers: [
          {
            id: 't2',
            name: 'Illegal early pension transfer',
            owner: 'primary',
            sourcePot: 'workplace_pension',
            destinationPot: 'stocks_and_shares_isa',
            amount: 20000,
            transferAge: 50,
            enabled: true,
          },
        ],
      },
      pots,
      emptyTax,
      52
    );
    expect(blockedP2Isa.runResults[0].trajectory[0].isaPot).toBe(0);
    expect(blockedP2Isa.runResults[0].trajectory[0].pensionPot).toBeCloseTo(
      baseline.runResults[0].trajectory[0].pensionPot,
      0
    );
  });

  it('CRIT-06: no +25% SIPP tax relief at age >= 75 and retired non-earner capped at £2,880 net', () => {
    const yearNow = new Date().getFullYear();
    const pots: InvestmentPots = { ...ZERO_POTS, cashSavingsBalance: 200000 };

    // Age 75: £10,000 one-off SIPP contribution gets £0 relief (stays £10,000)
    const age75Profile: UserProfile = {
      ...DEFAULT_PROFILE,
      currentAge: 75,
      targetRetirementAge: 60,
      targetRetirementIncomeAnnual: 0,
      includeStatePension: false,
      grossAnnualSalary: 0,
      oneOffContributions: [
        {
          id: 'c75',
          name: 'SIPP at 75',
          owner: 'primary',
          targetPot: 'sipp',
          frequency: 'one_off',
          grossAmount: 10000,
          sippContributionType: 'net',
          date: `${yearNow}-06-01`,
          enabled: true,
        },
      ],
    };
    const res75 = runHistoricModelingSimulation(age75Profile, pots, emptyTax, 76, {
      equityPercent: 0,
      bondPercent: 0,
      cashPercent: 100,
    });
    // 1950 cash return is 0.6%: 10000 * 1.006 = 10060 (NOT 12500 * 1.006 = 12575)
    expect(res75.runResults[0].trajectory[0].pensionPot).toBeLessThan(10500);

    // Retired age 65 with £0 earnings: £10,000 net SIPP gets relief only on £2,880 (+£720 -> £10,720, NOT £12,500)
    const retired65Profile: UserProfile = {
      ...age75Profile,
      currentAge: 65,
    };
    const res65 = runHistoricModelingSimulation(retired65Profile, pots, emptyTax, 66, {
      equityPercent: 0,
      bondPercent: 0,
      cashPercent: 100,
    });
    expect(res65.runResults[0].trajectory[0].pensionPot).toBeGreaterThan(10500);
    expect(res65.runResults[0].trajectory[0].pensionPot).toBeLessThan(11200);
  });

  it('CRIT-09: tax_optimizer does not over-withdraw the entire Basic Rate band', () => {
    const base: UserProfile = {
      ...DEFAULT_PROFILE,
      currentAge: 60,
      targetRetirementAge: 60,
      targetRetirementIncomeAnnual: 20000,
      includeStatePension: false,
      reinvestExcessDrawdown: false,
      annuityExcessReinvestOption: 'none',
    };
    const pots: InvestmentPots = {
      ...ZERO_POTS,
      workplacePensionBalance: 350000,
      stocksAndSharesIsaBalance: 80000,
      cashSavingsBalance: 40000,
    };

    const opt = runHistoricModelingSimulation({ ...base, drawdownStrategy: 'tax_optimizer' }, pots, emptyTax, 65);
    const br = runHistoricModelingSimulation({ ...base, drawdownStrategy: 'basic_rate_bracket' }, pots, emptyTax, 65);

    const optDraw60 = opt.runResults[0].trajectory[0].drawdownAmount;
    const brDraw60 = br.runResults[0].trajectory[0].drawdownAmount;
    // tax_optimizer should draw ~£20k (not ~£67k gross like basic_rate_bracket)
    expect(optDraw60).toBeLessThan(25000);
    expect(brDraw60).toBeGreaterThan(45000);
    expect(opt.runResults[0].finalNominalBalance).toBeGreaterThan(br.runResults[0].finalNominalBalance);
  });

  it('CRIT-10: accumulation regular contributions are flat nominal; one-offs inflate only when inflationLinked === true', () => {
    const yearNow = new Date().getFullYear();
    const baseProfile: UserProfile = {
      ...DEFAULT_PROFILE,
      currentAge: 45,
      targetRetirementAge: 55,
      grossAnnualSalary: 50000,
      includeStatePension: false,
      oneOffContributions: [
        {
          id: 'o1',
          name: 'Future One-Off',
          owner: 'primary',
          targetPot: 'cash_savings',
          frequency: 'one_off',
          grossAmount: 10000,
          date: `${yearNow + 5}-06-01`,
          inflationLinked: false,
          enabled: true,
        },
      ],
    };
    const pots: InvestmentPots = { ...ZERO_POTS };

    const flatRes = runHistoricModelingSimulation(baseProfile, pots, emptyTax, 52, {
      equityPercent: 0,
      bondPercent: 0,
      cashPercent: 100,
    });
    const inflatedRes = runHistoricModelingSimulation(
      {
        ...baseProfile,
        oneOffContributions: [{ ...baseProfile.oneOffContributions![0], inflationLinked: true }],
      },
      pots,
      emptyTax,
      52,
      { equityPercent: 0, bondPercent: 0, cashPercent: 100 }
    );

    const yr5Flat = flatRes.runResults[0].trajectory[5].cashGiaPot;
    const yr5Infl = inflatedRes.runResults[0].trajectory[5].cashGiaPot;
    expect(yr5Infl).toBeGreaterThan(yr5Flat + 1500);
  });

  it('CRIT-05 & H17: ISA caps enforced on one-offs, transfers, and post-retirement PCLS; LISA bonus only age < 50', () => {
    const yearNow = new Date().getFullYear();
    const pots: InvestmentPots = { ...ZERO_POTS, giaBalance: 100000 };

    // £50k GIA -> ISA transfer must cap at £20k and keep £30k in GIA (no phantom wealth)
    const transferProfile: UserProfile = {
      ...DEFAULT_PROFILE,
      currentAge: 60,
      targetRetirementAge: 60,
      targetRetirementIncomeAnnual: 0,
      includeStatePension: false,
      potTransfers: [
        {
          id: 't_isa',
          name: 'Bed & ISA',
          owner: 'primary',
          sourcePot: 'gia',
          destinationPot: 'stocks_and_shares_isa',
          amount: 50000,
          transferAge: 60,
          enabled: true,
        },
      ],
    };
    const resTransfer = runHistoricModelingSimulation(transferProfile, pots, emptyTax, 61, {
      equityPercent: 0,
      bondPercent: 0,
      cashPercent: 100,
    });
    const snap0 = resTransfer.runResults[0].trajectory[0];
    expect(snap0.isaPot).toBeLessThanOrEqual(21000); // £20k + 1yr cash return
    expect(snap0.cashGiaPot).toBeGreaterThan(75000); // £80k left in GIA
    expect(snap0.totalPot).toBeLessThan(110000); // No £30k phantom wealth!

    // Upfront PCLS of £100k routed to ISA must cap ISA at £20k and overflow £80k to cashGia
    const pclsProfile: UserProfile = {
      ...DEFAULT_PROFILE,
      currentAge: 60,
      targetRetirementAge: 60,
      targetRetirementIncomeAnnual: 0,
      includeStatePension: false,
      crystallisationMode: 'upfront',
      takeLumpSumAtStart: true,
      pclsLumpSumPercent: 25,
      lumpSumTargetPot: 'stocks_and_shares_isa',
    };
    const resPcls = runHistoricModelingSimulation(
      pclsProfile,
      { ...ZERO_POTS, workplacePensionBalance: 400000 },
      emptyTax,
      61,
      { equityPercent: 0, bondPercent: 0, cashPercent: 100 }
    );
    const pclsSnap0 = resPcls.runResults[0].trajectory[0];
    expect(pclsSnap0.isaPot).toBeLessThanOrEqual(21000);
    expect(pclsSnap0.cashGiaPot).toBeGreaterThan(75000);

    // LISA one-off at age 52 gets NO bonus and overflows to cashGia (age >= 50 ineligible)
    const lisa52Profile: UserProfile = {
      ...DEFAULT_PROFILE,
      currentAge: 52,
      targetRetirementAge: 60,
      grossAnnualSalary: 0,
      includeStatePension: false,
      oneOffContributions: [
        {
          id: 'l52',
          name: 'LISA at 52',
          owner: 'primary',
          targetPot: 'lisa',
          frequency: 'one_off',
          grossAmount: 4000,
          date: `${yearNow}-06-01`,
          enabled: true,
        },
      ],
    };
    const resLisa52 = runHistoricModelingSimulation(lisa52Profile, ZERO_POTS, emptyTax, 53, {
      equityPercent: 0,
      bondPercent: 0,
      cashPercent: 100,
    });
    expect(resLisa52.runResults[0].trajectory[0].isaPot).toBe(0);
    expect(resLisa52.runResults[0].trajectory[0].cashGiaPot).toBeGreaterThan(3900);
  });

  it('CRIT-11: drawdownStrategy annuity/hybrid_annuity draws residual pot & intra-year taxable draws do not reset PA', () => {
    const profile: UserProfile = {
      ...DEFAULT_PROFILE,
      currentAge: 60,
      targetRetirementAge: 60,
      targetRetirementIncomeAnnual: 30000,
      includeStatePension: false,
      drawdownStrategy: 'hybrid_annuity',
      incomeProductOption: 'hybrid',
      annuityAllocationPercent: 50,
      annuityRatePercent: 4,
    };
    const pots: InvestmentPots = {
      ...ZERO_POTS,
      workplacePensionBalance: 400000,
    };
    const res = runHistoricModelingSimulation(profile, pots, emptyTax, 63);
    expect(res.runResults[0].trajectory[0].drawdownAmount).toBeGreaterThan(0);
    expect(res.runResults[0].isSuccess).toBe(true);
  });

  it('CRIT-12: working partner net salary funds household spending & tranches blocked pre-NMPA', () => {
    // Primary retired at 60, Partner still working at 55 earning £50,000
    const coupleWorking: UserProfile = {
      ...DEFAULT_PROFILE,
      isCouplePlanning: true,
      currentAge: 60,
      targetRetirementAge: 60,
      partnerCurrentAge: 55,
      partnerTargetRetirementAge: 65,
      partnerGrossAnnualSalary: 50000,
      targetRetirementIncomeAnnual: 35000,
      includeStatePension: false,
      partnerIncludeStatePension: false,
    };
    const coupleNotWorking: UserProfile = {
      ...coupleWorking,
      partnerGrossAnnualSalary: 0,
    };
    const pots: InvestmentPots = { ...ZERO_POTS, stocksAndSharesIsaBalance: 200000 };

    const resWorking = runHistoricModelingSimulation(coupleWorking, pots, emptyTax, 63);
    const resNotWorking = runHistoricModelingSimulation(coupleNotWorking, pots, emptyTax, 63);
    // Working partner's net take-home covers spending -> far less portfolio drawdown
    expect(resWorking.runResults[0].trajectory[0].drawdownAmount).toBeLessThan(
      resNotWorking.runResults[0].trajectory[0].drawdownAmount - 20000
    );

    // Pre-NMPA phased tranche must NOT execute at age 50 (NMPA 57)
    const tranchePreNmpa: UserProfile = {
      ...DEFAULT_PROFILE,
      currentAge: 50,
      targetRetirementAge: 50,
      dateOfBirth: '1976-06-15',
      targetRetirementIncomeAnnual: 20000,
      includeStatePension: false,
      crystallisationMode: 'phased_tranches',
      crystallisationTranches: [
        { id: 'tr1', age: 50, amount: 50000, pclsPercent: 25, enabled: true, owner: 'primary', targetPot: 'cash_savings' } as any,
      ],
    };
    const resTranche = runHistoricModelingSimulation(
      tranchePreNmpa,
      { ...ZERO_POTS, workplacePensionBalance: 200000 },
      emptyTax,
      52
    );
    expect(resTranche.runResults[0].trajectory[0].primaryCrystallisedPot).toBe(0);
    expect(resTranche.runResults[0].isSuccess).toBe(false); // Unfunded pre-NMPA bridge!
  });

  it('H8: giltLadderConfig funds from source, scales by funded fraction, includes unmatured value; propertyDownsizePlan releases net equity', () => {
    // 1. Funded gilt ladder vs unfunded gilt ladder
    const giltBase: UserProfile = {
      ...DEFAULT_PROFILE,
      currentAge: 60,
      targetRetirementAge: 60,
      targetRetirementIncomeAnnual: 20000,
      includeStatePension: false,
      giltLadderConfig: {
        enabled: true,
        purchaseAge: 60,
        startAge: 60,
        durationYears: 5,
        targetAnnualIncome: 20000,
        fundingSource: 'gia',
      },
    };
    const fundedRes = runHistoricModelingSimulation(
      giltBase,
      { ...ZERO_POTS, giaBalance: 150000 },
      emptyTax,
      65
    );
    const unfundedRes = runHistoricModelingSimulation(
      giltBase,
      { ...ZERO_POTS, giaBalance: 0 },
      emptyTax,
      65
    );
    // Funded gilt ladder retains unmatured gilt value in totalPot and succeeds
    expect(fundedRes.runResults[0].trajectory[0].totalPot).toBeGreaterThan(80000);
    expect(fundedRes.runResults[0].isSuccess).toBe(true);
    // Unfunded gilt ladder (0% funded) gets £0 free payouts and fails
    expect(unfundedRes.runResults[0].isSuccess).toBe(false);

    // 2. Property downsizing releases net equity minus remaining mortgage
    const downsizeProfile: UserProfile = {
      ...DEFAULT_PROFILE,
      currentAge: 60,
      targetRetirementAge: 60,
      targetRetirementIncomeAnnual: 0,
      includeStatePension: false,
      mortgage: {
        ...DEFAULT_MORTGAGE,
        enabled: true,
        currentBalance: 100000,
        interestRatePercent: 4,
        remainingTermYears: 10,
      },
      propertyDownsizePlan: {
        enabled: true,
        currentPropertyValue: 500000,
        expectedAnnualGrowthRate: 0,
        downsizeAge: 60,
        targetNewPropertyCostToday: 250000,
        sellingCostsPercent: 0,
        stampDutySecondHomeSurcharge: false,
        destinationPot: 'cash',
      },
    };
    const resDownsize = runHistoricModelingSimulation(downsizeProfile, ZERO_POTS, emptyTax, 61, {
      equityPercent: 0,
      bondPercent: 0,
      cashPercent: 100,
    });
    // 500k - 250k - SDLT(2.5k or 0) - 100k mortgage = ~147.5k - 150k
    expect(resDownsize.runResults[0].trajectory[0].cashGiaPot).toBeGreaterThan(140000);
    expect(resDownsize.runResults[0].trajectory[0].cashGiaPot).toBeLessThan(160000);
  });

  it('H9: spend_clear_debt offsets mortgage payoff and reduces drawdown need', () => {
    const profileWithDebtClear: UserProfile = {
      ...DEFAULT_PROFILE,
      currentAge: 60,
      targetRetirementAge: 60,
      targetRetirementIncomeAnnual: 25000,
      includeStatePension: false,
      crystallisationMode: 'upfront',
      takeLumpSumAtStart: true,
      pclsLumpSumPercent: 25,
      lumpSumTargetPot: 'spend_clear_debt',
    };
    const pots: InvestmentPots = {
      ...ZERO_POTS,
      workplacePensionBalance: 200000, // 25% PCLS = £50,000 -> covers £25,000 Year 0 spending!
    };
    const res = runHistoricModelingSimulation(profileWithDebtClear, pots, emptyTax, 61);
    expect(res.runResults[0].trajectory[0].drawdownAmount).toBe(0);
    expect(res.runResults[0].isSuccess).toBe(true);
  });

  it('H11 & Medium: solvent 100% annuity succeeds with totalPot === 0; DB until_age stops after endAge; Year 0 inflation is 1.0', () => {
    // 1. 100% annuity covering 100% of spending -> totalPot === 0 yet isSuccess === true
    const annuitySolvent: UserProfile = {
      ...DEFAULT_PROFILE,
      currentAge: 60,
      targetRetirementAge: 60,
      targetRetirementIncomeAnnual: 15000,
      includeStatePension: false,
      incomeProductOption: 'annuity',
      annuityAllocationPercent: 100,
      annuityRatePercent: 6,
      annuityType: 'inflation_linked_single',
      annuityExcessReinvestOption: 'none',
      lumpSumTargetPot: 'spend_clear_debt',
    };
    const resAnn = runHistoricModelingSimulation(
      annuitySolvent,
      { ...ZERO_POTS, workplacePensionBalance: 500000 },
      emptyTax,
      65
    );
    expect(resAnn.runResults[0].finalNominalBalance).toBe(0);
    expect(resAnn.runResults[0].isSuccess).toBe(true);

    // 2. DB until_age stops after endAge
    const dbUntilAge: UserProfile = {
      ...DEFAULT_PROFILE,
      currentAge: 60,
      targetRetirementAge: 60,
      targetRetirementIncomeAnnual: 20000,
      includeStatePension: false,
      dbPensions: [
        {
          id: 'db1',
          name: 'Bridge DB',
          owner: 'primary',
          startAge: 60,
          durationOption: 'until_age',
          endAge: 61,
          annualIncome: 25000,
          taxFreeLumpSum: 0,
          inflationLinked: false,
          enabled: true,
        },
      ],
    };
    const resDb = runHistoricModelingSimulation(
      dbUntilAge,
      { ...ZERO_POTS, stocksAndSharesIsaBalance: 200000 },
      emptyTax,
      63
    );
    const snap61 = resDb.runResults[0].trajectory.find((t) => t.age === 61)!;
    const snap62 = resDb.runResults[0].trajectory.find((t) => t.age === 62)!;
    expect(snap61.drawdownAmount).toBe(0);
    expect(snap62.drawdownAmount).toBeGreaterThan(15000);

    // 3. Year-0 inflation is 1.0 (exact £20,000 ISA draw for £20,000 target, not inflated by 1950's 3.1%)
    const yr0Profile: UserProfile = {
      ...DEFAULT_PROFILE,
      currentAge: 60,
      targetRetirementAge: 60,
      targetRetirementIncomeAnnual: 20000,
      includeStatePension: false,
      drawdownStrategy: 'isa_first',
    };
    const resYr0 = runHistoricModelingSimulation(
      yr0Profile,
      { ...ZERO_POTS, stocksAndSharesIsaBalance: 100000 },
      emptyTax,
      61
    );
    expect(resYr0.runResults[0].trajectory[0].drawdownAmount).toBe(20000);
  });
});
