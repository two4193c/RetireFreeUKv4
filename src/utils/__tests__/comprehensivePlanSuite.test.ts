import fs from 'fs';
import path from 'path';
import ExcelJS from 'exceljs';
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import { PlannerScenario } from '../../types';
import { sanitizeProfile, sanitizePots, ZERO_POTS } from '../defaultData';
import {
  calculateUKTax,
  calculatePartnerUKTax,
  buildLsaAudit,
  getPensionAccessAge,
  getDrawdownStrategyForAge,
} from '../ukTaxEngine';
import { generateProjections, getProjectionEndAge } from '../projectionEngine';
import { solveContributionIncrease } from '../contributionSolver';
import { solveMaximizedSpend } from '../maximizedSpendSolver';
import { calculateTaxEfficientSavingsCrossover } from '../taxEfficientSavingsEngine';
import { calculateGiltLadder } from '../giltLadderEngine';
import { computeMortgageSchedule } from '../mortgageEngine';
import { runMonteCarloSimulation } from '../monteCarloEngine';
import { runHistoricModelingSimulation } from '../historicModelingEngine';
import { computePlanInsights } from '../planInsightsEngine';
import { computePlanStressPlaybookReport } from '../planStressPlaybookEngine';
import { calculateIhtAtAge } from '../ihtCalculator';
import { computeCashFlowSankeyData, computeSankeyLayout } from '../sankeyEngine';
import { generatePlanNarrative } from '../pdfNarrativeGenerator';
import { generateFormulaExcelWorkbook } from '../excelFormulaExporter';

const suitePath = path.resolve(__dirname, '../../../test-fixtures/RetireFree_UK_Comprehensive_Test_Suite.json');
const suitePayload = JSON.parse(fs.readFileSync(suitePath, 'utf8')) as {
  version: string;
  scenarios: PlannerScenario[];
};

describe('Comprehensive 15-Persona App & Output Audit Suite', () => {
  beforeAll(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-28T12:00:00Z'));
  });
  afterAll(() => {
    vi.useRealTimers();
  });
  it('loads all 15 test scenarios in valid v2 backup JSON schema', () => {
    expect(suitePayload.version).toBe('v2');
    expect(suitePayload.scenarios.length).toBe(15);
  });

  describe.each(suitePayload.scenarios.map((s) => [s.id, s.name, s] as const))(
    '%s — %s',
    (_id, _name, rawScenario) => {
      const profile = sanitizeProfile(rawScenario.profile);
      const pots = sanitizePots(rawScenario.pots, ZERO_POTS);

      it('passes UK Tax, Deterministic Projections, Insights, Stress/Playbook, IHT, Sankey, Monte Carlo, Historic, Narrative & 12-Tab Excel invariants', async () => {
        // 1. Sub-account sync invariant
        if (pots.subAccounts && pots.subAccounts.length > 0) {
          const wpSubs = pots.subAccounts.filter((a) => a.potType === 'workplace_pension');
          if (wpSubs.length > 0) {
            expect(pots.workplacePensionBalance).toBe(wpSubs.reduce((s, a) => s + a.balance, 0));
          }
        }

        // 2. UK Tax Engine
        const tax = calculateUKTax(profile, pots);
        expect(Number.isFinite(tax.totalIncomeTax)).toBe(true);
        expect(Number.isFinite(tax.totalNationalInsurance)).toBe(true);
        expect(Number.isFinite(tax.netTakeHomePay)).toBe(true);
        expect(tax.totalIncomeTax).toBeGreaterThanOrEqual(0);
        expect(tax.totalNationalInsurance).toBeGreaterThanOrEqual(0);
        expect(tax.netTakeHomePay).toBeGreaterThanOrEqual(0);

        if (profile.isCouplePlanning) {
          const pTax = calculatePartnerUKTax(profile, sanitizePots(profile.partnerPots, ZERO_POTS));
          expect(Number.isFinite(pTax.netTakeHomePay)).toBe(true);
          expect(pTax.netTakeHomePay).toBeGreaterThanOrEqual(0);
        }

        // 3. Deterministic Projections
        const projections = generateProjections(profile, pots, tax);
        const endAge = getProjectionEndAge(profile);
        expect(projections[0].age).toBe(profile.currentAge);
        expect(projections[projections.length - 1].age).toBeGreaterThanOrEqual(endAge);
        for (const row of projections) {
          expect(Number.isFinite(row.totalPot)).toBe(true);
          expect(row.totalPot).toBeGreaterThanOrEqual(-1);
          expect(Number.isFinite(row.netRetirementIncome)).toBe(true);
        }

        // 4. Shortfall Contribution Solver
        const contribRes = solveContributionIncrease(profile, pots, profile.adjustForInflation !== false);
        if (profile.currentAge >= profile.targetRetirementAge) {
          expect(contribRes.canContribute).toBe(false);
          expect(contribRes.bestSolution).toBeNull();
        } else {
          expect(contribRes.canContribute).toBe(true);
          if (contribRes.sippSolution) {
            const checkTax = calculateUKTax(
              {
                ...profile,
                oneOffContributions: [
                  ...(profile.oneOffContributions || []),
                  {
                    id: 'audit_sipp_check',
                    name: 'Bridging Check',
                    owner: 'primary',
                    targetPot: 'sipp',
                    frequency: 'regular_monthly',
                    grossAmount: contribRes.sippSolution.monthlyGross,
                    sippContributionType: 'gross',
                    startAge: profile.currentAge,
                    endAge: profile.targetRetirementAge,
                    enabled: true,
                  },
                ],
              },
              pots
            );
            expect(checkTax.exceedsEligibleIncome).toBe(false);
          }
        }

        // 5. Maximized Spend Solver
        const maxSpend = solveMaximizedSpend({ profile, pots });
        expect(Number.isFinite(maxSpend.maxAnnualIncome)).toBe(true);
        expect(maxSpend.maxAnnualIncome).toBeGreaterThanOrEqual(0);
        if (maxSpend.extraAnnualSpend < 0) {
          expect(maxSpend.extraLifetimeSpend).toBeLessThanOrEqual(0);
        } else if (maxSpend.extraAnnualSpend > 0) {
          expect(maxSpend.extraLifetimeSpend).toBeGreaterThanOrEqual(0);
        }

        // 6. Tax-Efficient Savings Crossover
        const crossover = calculateTaxEfficientSavingsCrossover(profile, pots, projections);
        expect(crossover.recommendedMonthlySplit.pensionPercent + crossover.recommendedMonthlySplit.isaPercent).toBe(100);
        if (profile.currentAge < profile.targetRetirementAge) {
          expect(crossover.crossoverAge).toBeLessThanOrEqual(profile.targetRetirementAge);
        } else {
          expect(crossover.crossoverAge).toBe(profile.targetRetirementAge);
        }

        // 7. Monte Carlo (Standard & Stressed) & Historic Backtesting
        const mcStandard = runMonteCarloSimulation(profile, pots, tax, {
          ...(profile.monteCarloParams || {}),
          marketScenario: 'standard',
          numSimulations: 150,
        });
        const mcStressed = runMonteCarloSimulation(profile, pots, tax, {
          ...(profile.monteCarloParams || {}),
          marketScenario: 'stressed',
          numSimulations: 150,
        });
        expect(mcStandard.successRate).toBeGreaterThanOrEqual(0);
        expect(mcStandard.successRate).toBeLessThanOrEqual(100);
        expect(mcStandard.successRate).toBeGreaterThanOrEqual(mcStressed.successRate - 2);

        const historic = runHistoricModelingSimulation(profile, pots, tax);
        expect(historic.totalRuns).toBeGreaterThan(10);
        expect(historic.successRate).toBeGreaterThanOrEqual(0);
        expect(historic.successRate).toBeLessThanOrEqual(100);

        // 8. Plan Insights & LSA Audit
        const insights = computePlanInsights(profile, pots, projections, tax, mcStandard);
        expect(insights.scorecard.retirementRunwayYears).toBeLessThanOrEqual(insights.scorecard.runwayYears);
        expect(insights.executiveSummary.length).toBeGreaterThan(30);
        const lsaAudit = buildLsaAudit(profile, pots, projections);
        expect(lsaAudit.primary.availableDcCap).toBeGreaterThanOrEqual(0);

        // 9. Plan Stress & Playbook Engine
        const stressReport = computePlanStressPlaybookReport(profile, pots, projections);
        const hasActiveFixedIncome = (profile.fixedIncomeStreams || []).some(
          (s) => s.enabled !== false && (s.annualAmount || 0) > 0
        );
        const expectedSensitivityCount =
          (profile.targetRetirementAge - 1 <= profile.currentAge ? 9 : 10) +
          (hasActiveFixedIncome ? 2 : 0);
        expect(stressReport.sensitivityRows.length).toBe(expectedSensitivityCount);
        expect(stressReport.sensitivityByAge.length).toBe(5);
        const expectedSurvivorCount = !profile.isCouplePlanning
          ? 0
          : (profile.targetRetirementAge < getPensionAccessAge(profile) && profile.targetRetirementAge + 2 < getPensionAccessAge(profile))
          ? 4
          : 3;
        expect(stressReport.survivorScenarios.length).toBe(expectedSurvivorCount);
        expect(stressReport.playbookItems.every((i) => /^\d{4}\/\d{2}$/.test(i.ukTaxYear))).toBe(true);
        // Insolvent (£0 pot + shortfall) rows must never be graded Strong
        for (const rw of stressReport.liquidityRunway) {
          const pRow = projections.find((p) => p.age === rw.age);
          if (pRow && pRow.totalPot <= 0 && (pRow.incomeShortfall || 0) > 25) {
            expect(rw.status).toBe('Tight');
            expect(rw.runwayYears).toBe(0);
          }
        }

        // 10. IHT Calculator
        const retAgeForIht = Math.max(profile.currentAge, profile.targetRetirementAge);
        const ihtRet = calculateIhtAtAge(profile, projections.find((p) => p.age === retAgeForIht), retAgeForIht);
        const ihtEnd = calculateIhtAtAge(profile, projections[projections.length - 1], endAge);
        expect(Number.isFinite(ihtRet.netIhtLiability)).toBe(true);
        expect(ihtRet.netIhtLiability).toBeGreaterThanOrEqual(0);
        expect(Number.isFinite(ihtEnd.netPassedToHeirs)).toBe(true);

        // 11. Sankey Cashflows & SVG Layout
        const sankeyAges = Array.from(new Set([profile.currentAge, retAgeForIht, Math.min(endAge, 68)]));
        const modes = profile.isCouplePlanning ? (['combined', 'split', 'primary', 'partner'] as const) : (['combined'] as const);
        for (const age of sankeyAges) {
          for (const mode of modes) {
            const sk = computeCashFlowSankeyData(profile, pots, projections, age, mode);
            expect(sk).not.toBeNull();
            for (const node of sk!.nodes) {
              expect(Number.isFinite(node.amount)).toBe(true);
            }
            for (const link of sk!.links) {
              expect(Number.isFinite(link.amount)).toBe(true);
            }
            if (sk!.nodes.length > 0 && sk!.links.length > 0) {
              const layout = computeSankeyLayout(sk!, 900, 420);
              expect(layout.nodePositions.length).toBeGreaterThan(0);
              expect(layout.linkPaths.every((lp) => !lp.path.includes('NaN'))).toBe(true);
            }
          }
        }

        // 12. PDF Narrative Generator
        const narrative = generatePlanNarrative({
          profile,
          projections,
          mcResult: mcStandard,
          ihtState: profile.ihtSettings,
          taxRegion: profile.taxRegion,
          drawdownStrategy: profile.drawdownStrategy,
        });
        expect(narrative.stochasticRisk).not.toContain('grows to £0');
        expect(narrative.executiveSummary.length).toBeGreaterThan(30);

        // 13. Full 14-Tab Excel Formula Workbook Verification
        const excelBlob = await generateFormulaExcelWorkbook(profile, pots, projections, rawScenario.name, { mcRunsOverride: 100 });
        const buf = Buffer.from(await excelBlob.arrayBuffer());
        const wb = new ExcelJS.Workbook();
        await wb.xlsx.load(buf as any);
        expect(wb.worksheets.length).toBe(14);
        expect(wb.getWorksheet('Ledger')).toBeDefined();
        expect(wb.getWorksheet('Action Playbook')).toBeDefined();
        expect(wb.getWorksheet('Reserve & Wrapper Audit')).toBeDefined();
        expect(wb.getWorksheet('Monte Carlo & Validation')).toBeDefined();

        wb.worksheets.forEach((ws) => {
          ws.eachRow((row) => {
            row.eachCell((cell) => {
              const s = JSON.stringify(cell.value);
              if (s && s !== 'null') {
                expect(s).not.toContain('NaN');
                expect(s).not.toContain('undefined');
                expect(s).not.toContain('#REF!');
                expect(s).not.toContain('#NAME?');
              }
            });
          });
        });
      }, 60_000);
    }
  );

  it('verifies persona-specific domain rules across [TS-01] through [TS-15]', () => {
    const byId = new Map(suitePayload.scenarios.map((s) => [s.id, s]));

    // TS-01: Glenn underfunded £0 SP
    {
      const s = byId.get('ts_01_underfunded_single_zero_sp')!;
      const p = sanitizeProfile(s.profile);
      const pots = sanitizePots(s.pots, ZERO_POTS);
      const solver = solveContributionIncrease(p, pots, true);
      expect(solver.workplaceSolution?.monthlyGross).toBe(2125);
      expect(solver.sippSolution?.monthlyGross).toBe(2000);
      expect(solver.isaSolution?.monthlyGross).toBe(1666);
      expect(solver.bestSolution?.isSuccessful).toBe(false);
      const rep = computePlanStressPlaybookReport(p, pots);
      expect(rep.playbookItems.some((i) => i.action.includes('State Pension'))).toBe(false);
    }

    // TS-02: Young FIRE 7-year ISA bridge & LISA bonus
    {
      const s = byId.get('ts_02_young_fire_lisa_bridge')!;
      const p = sanitizeProfile(s.profile);
      const pots = sanitizePots(s.pots, ZERO_POTS);
      const tax = calculateUKTax(p, pots);
      expect(tax.lisaGovernmentBonusAnnual).toBeCloseTo(333 * 12 * 0.25, 0);
      const cross = calculateTaxEfficientSavingsCrossover(p, pots, generateProjections(p, pots, tax));
      expect(cross.isaBridgeYears).toBe(7);
    }

    // TS-03: 60% PA taper trap, 50% employer NI rebate, 10 sub-accounts & split PCLS
    {
      const s = byId.get('ts_03_tax_trap_subaccounts_split_pcls')!;
      const p = sanitizeProfile(s.profile);
      const pots = sanitizePots(s.pots, ZERO_POTS);
      expect(pots.workplacePensionBalance).toBe(310000);
      expect(pots.sippBalance).toBe(130000);
      expect(pots.stocksAndSharesIsaBalance).toBe(110000);
      expect(pots.giaBalance).toBe(65000);
      expect(pots.cashSavingsBalance).toBe(30000);
      const tax = calculateUKTax(p, pots);
      expect(tax.is60PercentTaxTrap).toBe(true);
      // 5% employer match (£5,900) + 50% of 15% employer NI saved on £5,900 employee sacrifice (£442.50) = £6,342.50
      expect(tax.employerPensionContributionsAnnual).toBeCloseTo(6342.5, 1);
    }

    // TS-04: Tapered Annual Allowance, pre-1973 NMPA 55 & Fixed Protection 2016 (£312,500 LSA)
    {
      const s = byId.get('ts_04_tapered_aa_scheme_pays_fp2016')!;
      const p = sanitizeProfile(s.profile);
      const pots = sanitizePots(s.pots, ZERO_POTS);
      expect(getPensionAccessAge(p)).toBe(55);
      const tax = calculateUKTax(p, pots);
      expect(tax.isTaperedAnnualAllowance).toBe(true);
      const proj = generateProjections(p, pots, tax);
      expect(proj[0].estimatedInvestmentFees).toBeGreaterThan(0);
      const lsa = buildLsaAudit(p, pots, proj);
      expect(lsa.primary.pcls.lsaLimit).toBe(312500);
      expect(lsa.primary.pcls.isCappedByLsa).toBe(true);
    }

    // TS-05: Scottish Cross-Border Couple & Marriage Allowance
    {
      const s = byId.get('ts_05_scottish_cross_border_couple_ma')!;
      const p = sanitizeProfile(s.profile);
      const pots = sanitizePots(s.pots, ZERO_POTS);
      const tax = calculateUKTax(p, pots);
      expect(tax.marginalTaxRate).toBe(42);
    }

    // TS-06: Phased Tranches Couple, Guyton-Klinger Guardrails & Drawdown Phases
    {
      const s = byId.get('ts_06_phased_couple_gk_guardrails')!;
      const p = sanitizeProfile(s.profile);
      const pots = sanitizePots(s.pots, ZERO_POTS);
      expect(getDrawdownStrategyForAge(p, 55, false)).toBe('isa_first');
      expect(getDrawdownStrategyForAge(p, 60, false)).toBe('tax_optimizer');
      expect(getDrawdownStrategyForAge(p, 72, false)).toBe('basic_rate_bracket');
      const gkProj = generateProjections(p, pots);
      expect(gkProj.length).toBeGreaterThan(40);
      expect(gkProj.every((r) => Number.isFinite(r.netRetirementIncome))).toBe(true);
    }

    // TS-07: DB Pensions LSA Deduction & 3-Year Deferred State Pension
    {
      const s = byId.get('ts_07_db_pensions_deferred_sp_fixed_income')!;
      const p = sanitizeProfile(s.profile);
      const pots = sanitizePots(s.pots, ZERO_POTS);
      const proj = generateProjections(p, pots);
      const lsa = buildLsaAudit(p, pots, proj);
      // £268,275 standard LSA - £72,000 NHS DB tax-free lump sum = £196,275 remaining DC LSA cap
      expect(lsa.primary.availableDcCap).toBe(196275);
      // Primary deferred SP by 3 years (67 -> 70), so primaryStatePensionReceived is 0 at 68 and > 0 at 70
      expect(proj.find((r) => r.age === 68)?.primaryStatePensionReceived).toBe(0);
      expect(proj.find((r) => r.age === 70)?.primaryStatePensionReceived).toBeGreaterThan(14000);
    }

    // TS-08: Multi-Tranche Annuities & 7-Rung Low-Coupon UK Gilt Ladder
    {
      const s = byId.get('ts_08_hybrid_annuity_gilt_ladder')!;
      const p = sanitizeProfile(s.profile);
      const pots = sanitizePots(s.pots, ZERO_POTS);
      const gilt = calculateGiltLadder(p.giltLadderConfig!, p, pots);
      expect(gilt.rungs.length).toBe(7);
      expect(gilt.totalTaxFreeGain).toBeGreaterThan(0);
      const proj = generateProjections(p, pots);
      expect(proj.find((r) => r.age === 61)?.annuityIncomeReceived).toBeGreaterThan(0);
      expect(proj.find((r) => r.age === 61)?.giltLadderIncomeReceived).toBeGreaterThan(0);
    }

    // TS-09: Active Mortgage Overpayments/ERCs & Property Downsize @ Age 66
    {
      const s = byId.get('ts_09_mortgage_overpayments_downsize')!;
      const p = sanitizeProfile(s.profile);
      const pots = sanitizePots(s.pots, ZERO_POTS);
      const mort = computeMortgageSchedule(p);
      expect(mort.size).toBeGreaterThan(0);
      // Overpayments clear the 18.5-yr mortgage before the contractual end age (49 + 18.5 = 67.5)
      const noOverpay = computeMortgageSchedule({
        ...p,
        mortgage: { ...p.mortgage!, regularMonthlyOverpayment: 0, lumpSumOverpayments: [] },
      });
      expect(mort.size).toBeLessThan(noOverpay.size);
      const proj = generateProjections(p, pots);
      expect(proj.find((r) => r.age === 66)?.propertyDownsizeEquityReleased).toBeGreaterThan(100000);
      const iht65 = calculateIhtAtAge(p, proj.find((r) => r.age === 65), 65);
      const iht66 = calculateIhtAtAge(p, proj.find((r) => r.age === 66), 66);
      expect(iht66.grossPropertyValue).toBeLessThan(iht65.grossPropertyValue);
    }

    // TS-10: Already-Retired MPAA, £2m+ RNRB Taper, 36% Charity Rate, BPR, Trust Policy & 7-Yr PETs
    {
      const s = byId.get('ts_10_retired_mpaa_complex_iht_estate')!;
      const p = sanitizeProfile(s.profile);
      const pots = sanitizePots(s.pots, ZERO_POTS);
      const tax = calculateUKTax(p, pots);
      expect(tax.pensionAnnualAllowanceLimit).toBe(10000);
      const proj = generateProjections(p, pots, tax);
      const iht68 = calculateIhtAtAge(p, proj[0], 68);
      expect(iht68.grossEstateValuation).toBeGreaterThan(2500000);
      expect(iht68.baseRnrb).toBe(0); // Completely tapered away above £2.35m gross estate
      expect(iht68.bprExemptionDeduction).toBe(100000); // 50% of £200k BPR assets
      expect(iht68.isCharityRateUnlocked).toBe(true);
      expect(iht68.applicableIhtRate).toBe(0.36);
      expect(iht68.failedPetTaxLiability).toBeGreaterThan(0);
      expect(iht68.insurancePayout).toBe(150000);
    }

    // TS-11: PCLS Recycling Risk, Custom PCLS Age 62 & 100% Pure Annuity
    {
      const s = byId.get('ts_11_pcls_recycling_pure_annuity')!;
      const p = sanitizeProfile(s.profile);
      const pots = sanitizePots(s.pots, ZERO_POTS);
      const tax = calculateUKTax(p, pots);
      expect(tax.isPclsRecyclingRisk).toBe(true);
      const lsa = buildLsaAudit(p, pots);
      expect(lsa.primary.takeAge).toBe(62);
      const proj = generateProjections(p, pots, tax);
      expect(proj.find((r) => r.age === 63)?.annuityIncomeReceived).toBeGreaterThan(20000);
    }

    // TS-12: Interest-Only Mortgage PCLS Payoff, Spousal IHT Exemption & Fixed 2014 / Individual 2016 LSA
    {
      const s = byId.get('ts_12_interest_only_payoff_spousal_iht')!;
      const p = sanitizeProfile(s.profile);
      const pots = sanitizePots(s.pots, ZERO_POTS);
      const lsa = buildLsaAudit(p, pots);
      expect(lsa.primary.pcls.lsaLimit).toBe(375000);
      expect(lsa.partner?.pcls.lsaLimit).toBe(290000);
      const mort = computeMortgageSchedule(p);
      expect(mort.get(60)?.retirementPayoffAmount).toBe(140000);
      const proj = generateProjections(p, pots);
      const iht75 = calculateIhtAtAge(p, proj.find((r) => r.age === 75), 75);
      expect(iht75.isSpouseTransfer).toBe(true);
      expect(iht75.netIhtLiability).toBe(0);
    }

    // TS-13: 0% Inflation & 0% Return Nominal Stress + Excluded State Pension
    {
      const s = byId.get('ts_13_zero_inflation_zero_return_nominal')!;
      const p = sanitizeProfile(s.profile);
      const pots = sanitizePots(s.pots, ZERO_POTS);
      expect(p.expectedInflationRate).toBe(0);
      expect(p.expectedInvestmentReturn).toBe(0);
      expect(p.postRetirementReturn).toBe(0);
      const proj = generateProjections(p, pots);
      expect(proj.every((r) => (r.statePensionReceived || 0) === 0)).toBe(true);
      expect(proj[0].estimatedPotGrowth).toBe(0);
    }

    // TS-14: Pre-NMPA Bridge-Only Deficit (£900k Pension / £0 ISA) & Earnings Cap Breach
    {
      const s = byId.get('ts_14_pre_nmpa_bridge_only_and_earnings_cap')!;
      const p = sanitizeProfile(s.profile);
      const pots = sanitizePots(s.pots, ZERO_POTS);
      const tax = calculateUKTax(p, pots);
      expect(tax.exceedsEligibleIncome).toBe(true);
      const solver = solveContributionIncrease(p, pots, true);
      // Locked pension cannot solve pre-NMPA bridge deficit -> only ISA is offered
      expect(solver.sippSolution).toBeNull();
      expect(solver.workplaceSolution).toBeNull();
      expect(solver.isaSolution).not.toBeNull();
    }

    // TS-15: 14-Year Age-Gap Couple, Partner Gilt Ladder, Partner MPAA & Mixed IHT Split
    {
      const s = byId.get('ts_15_age_gap_couple_partner_gilt_mpaa_mixed_iht')!;
      const p = sanitizeProfile(s.profile);
      const pots = sanitizePots(s.pots, ZERO_POTS);
      const pTax = calculatePartnerUKTax(p, sanitizePots(p.partnerPots, ZERO_POTS));
      expect(pTax.pensionAnnualAllowanceLimit).toBe(10000);
      const pGilt = calculateGiltLadder(p.partnerGiltLadderConfig!, p, sanitizePots(p.partnerPots, ZERO_POTS));
      expect(pGilt.rungs.length).toBe(6);
      const proj = generateProjections(p, pots);
      const iht75 = calculateIhtAtAge(p, proj.find((r) => r.age === 75), 75);
      expect(iht75.isSpouseTransfer).toBe(false);
    }
  });
});
