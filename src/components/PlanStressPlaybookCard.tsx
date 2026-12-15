import React, { useMemo, useState } from 'react';
import { InvestmentPots, UserProfile, YearProjection } from '../types';
import { computePlanStressPlaybookReport } from '../utils/planStressPlaybookEngine';
import { getProjectionEndAge } from '../utils/projectionEngine';
import {
  Activity,
  ShieldAlert,
  Droplets,
  ClipboardCheck,
  CheckCircle2,
  AlertTriangle,
  XCircle,
} from 'lucide-react';

interface PlanStressPlaybookCardProps {
  profile: UserProfile;
  pots: InvestmentPots;
  projections: YearProjection[];
}

export const PlanStressPlaybookCard: React.FC<PlanStressPlaybookCardProps> = ({
  profile,
  pots,
  projections,
}) => {
  const [activeTab, setActiveTab] = useState<'sensitivity' | 'survivor' | 'runway' | 'playbook'>('sensitivity');
  const [selectedSensAge, setSelectedSensAge] = useState<number | 'all'>(100);

  const report = useMemo(
    () => computePlanStressPlaybookReport(profile, pots, projections),
    [profile, pots, projections]
  );

  const horizonAge = getProjectionEndAge(profile);
  const horizonBaselineReal =
    report.sensitivityByAge.find((t) => t.age === horizonAge)?.baselineRealWealth ??
    report.baselineFinalRealWealth;

  const tabs = [
    { id: 'sensitivity' as const, label: 'Sensitivity Matrix', icon: Activity, count: report.sensitivityRows.length },
    ...(profile.isCouplePlanning
      ? [{ id: 'survivor' as const, label: 'Survivor Stress Test', icon: ShieldAlert, count: report.survivorScenarios.length }]
      : []),
    { id: 'runway' as const, label: 'Liquidity Runway', icon: Droplets, count: report.liquidityRunway.length },
    { id: 'playbook' as const, label: 'Action Playbook', icon: ClipboardCheck, count: report.playbookItems.length },
  ];

  return (
    <div className="bg-white dark:bg-slate-900 rounded-3xl p-4 sm:p-6 shadow-xs border border-slate-200 dark:border-slate-800 space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-slate-100 dark:border-slate-800">
        <div>
          <h2 className="font-extrabold text-slate-900 dark:text-white text-base sm:text-lg flex items-center gap-2">
            <Activity className="w-5 h-5 text-indigo-600 dark:text-indigo-400 shrink-0" />
            <span>Stress Sensitivity, Survivor Resilience, Runway &amp; Action Playbook</span>
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            Decision-grade stress testing ("what breaks this plan?"), couple survivor resilience, low-risk crash runway, and your chronological UK tax-year execution checklist.
          </p>
        </div>
        <div className="flex items-center gap-2 text-xs">
          <span className="px-2.5 py-1 rounded-full bg-slate-100 dark:bg-slate-800 font-bold text-slate-700 dark:text-slate-200">
            Baseline Real @ {horizonAge}: £{horizonBaselineReal.toLocaleString()}
          </span>
          <span
            className={`px-2.5 py-1 rounded-full font-bold ${
              report.minRunwayYears >= 2
                ? 'bg-emerald-100 dark:bg-emerald-950 text-emerald-700 dark:text-emerald-300'
                : report.minRunwayYears >= 1
                ? 'bg-amber-100 dark:bg-amber-950 text-amber-700 dark:text-amber-300'
                : 'bg-rose-100 dark:bg-rose-950 text-rose-700 dark:text-rose-300'
            }`}
          >
            Min Runway: {report.minRunwayYears} yrs (Age {report.minRunwayAge})
          </span>
        </div>
      </div>

      {/* Category Tabs */}
      <div className="flex flex-wrap gap-2 bg-slate-100 dark:bg-slate-800/80 p-1.5 rounded-2xl border border-slate-200/70 dark:border-slate-700/70">
        {tabs.map((tab) => {
          const Icon = tab.icon;
          const isActive = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id)}
              className={`flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-extrabold transition-all cursor-pointer ${
                isActive
                  ? 'bg-slate-900 dark:bg-indigo-600 text-white shadow-xs'
                  : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              <Icon className="w-3.5 h-3.5 shrink-0" />
              <span>{tab.label}</span>
              <span
                className={`text-[10px] px-1.5 py-0.5 rounded-md ${
                  isActive
                    ? 'bg-white/20 text-white'
                    : 'bg-slate-200 dark:bg-slate-700 text-slate-600 dark:text-slate-300'
                }`}
              >
                {tab.count}
              </span>
            </button>
          );
        })}
      </div>

      {/* TAB 1: SENSITIVITY MATRIX */}
      {activeTab === 'sensitivity' && (
        <div className="space-y-4">
          {report.evaluatedWithoutGuardrails && (
            <div className="rounded-xl bg-indigo-50/80 dark:bg-indigo-950/30 border border-indigo-200 dark:border-indigo-800/70 px-3.5 py-2.5 text-xs text-indigo-900 dark:text-indigo-200 flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 text-indigo-600 dark:text-indigo-400 shrink-0 mt-0.5" />
              <span>
                <strong>Constant-Spending Stress Evaluation:</strong> Guyton-Klinger dynamic spending guardrails are temporarily suspended during these stress runs so negative shocks (e.g., State Pension cuts or delays) reflect their true capital impact rather than masking losses via hidden lifestyle cuts.
              </span>
            </div>
          )}
          {report.sensitivityByAge.length > 1 && (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-bold text-slate-500 dark:text-slate-400">
                Horizon Milestone:
              </span>
              <div className="flex flex-wrap gap-1.5">
                {report.sensitivityByAge.map((tbl) => (
                  <button
                    key={tbl.age}
                    type="button"
                    onClick={() => setSelectedSensAge(tbl.age)}
                    className={`px-2.5 py-1 rounded-lg text-xs font-extrabold transition-all cursor-pointer ${
                      selectedSensAge === tbl.age
                        ? 'bg-indigo-600 text-white shadow-xs'
                        : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
                    }`}
                  >
                    Age {tbl.age}
                  </button>
                ))}
                <button
                  type="button"
                  onClick={() => setSelectedSensAge('all')}
                  className={`px-2.5 py-1 rounded-lg text-xs font-extrabold transition-all cursor-pointer ${
                    selectedSensAge === 'all'
                      ? 'bg-indigo-600 text-white shadow-xs'
                      : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
                  }`}
                >
                  All Ages
                </button>
              </div>
            </div>
          )}

          {(selectedSensAge === 'all'
            ? report.sensitivityByAge
            : report.sensitivityByAge.filter((t) => t.age === selectedSensAge).length > 0
            ? report.sensitivityByAge.filter((t) => t.age === selectedSensAge)
            : report.sensitivityByAge.slice(0, 1)
          ).map((tbl) => (
            <div key={tbl.age} className="space-y-1.5">
              <div className="flex items-center justify-between text-xs px-1">
                <span className="font-extrabold text-slate-800 dark:text-slate-100">
                  Horizon: Age {tbl.age}
                </span>
                <span className="font-semibold text-slate-500 dark:text-slate-400">
                  Baseline Real Wealth: £{tbl.baselineRealWealth.toLocaleString()} (Today&apos;s £)
                </span>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-xs text-left border-collapse">
                  <thead>
                    <tr className="bg-slate-900 text-white">
                      <th className="py-2.5 px-3 rounded-tl-xl font-bold">Stress Scenario</th>
                      <th className="py-2.5 px-3 font-bold">Category</th>
                      <th className="py-2.5 px-3 font-bold text-right">Real Wealth @ {tbl.age}</th>
                      <th className="py-2.5 px-3 font-bold text-right">Impact vs Baseline</th>
                      <th className="py-2.5 px-3 font-bold text-right">1st Shortfall Age</th>
                      <th className="py-2.5 px-3 rounded-tr-xl font-bold text-right">Verdict</th>
                    </tr>
                  </thead>
                  <tbody>
                    {tbl.rows.map((row, idx) => (
                      <tr
                        key={`${tbl.age}-${row.id}`}
                        className={idx % 2 === 1 ? 'bg-slate-50 dark:bg-slate-800/40' : 'bg-white dark:bg-slate-900'}
                      >
                        <td className="py-2.5 px-3 font-bold text-slate-800 dark:text-slate-100">{row.label}</td>
                        <td className="py-2.5 px-3 text-slate-500 dark:text-slate-400">{row.category}</td>
                        <td className="py-2.5 px-3 text-right font-bold text-slate-800 dark:text-slate-100">
                          £{row.finalRealWealth.toLocaleString()}
                        </td>
                        <td
                          className={`py-2.5 px-3 text-right font-bold ${
                            row.deltaRealWealth >= 0
                              ? 'text-emerald-600 dark:text-emerald-400'
                              : 'text-rose-600 dark:text-rose-400'
                          }`}
                        >
                          {row.deltaRealWealth >= 0 ? '+' : '-'}£{Math.abs(row.deltaRealWealth).toLocaleString()}
                        </td>
                        <td className="py-2.5 px-3 text-right text-slate-600 dark:text-slate-300">
                          {row.firstShortfallAge ? `Age ${row.firstShortfallAge}` : 'None'}
                        </td>
                        <td className="py-2.5 px-3 text-right">
                          <span
                            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-extrabold ${
                              row.status === 'Resilient'
                                ? 'bg-emerald-100 dark:bg-emerald-950 text-emerald-700 dark:text-emerald-300'
                                : row.status === 'Watch'
                                ? 'bg-amber-100 dark:bg-amber-950 text-amber-700 dark:text-amber-300'
                                : 'bg-rose-100 dark:bg-rose-950 text-rose-700 dark:text-rose-300'
                            }`}
                          >
                            {row.status === 'Resilient' && <CheckCircle2 className="w-3 h-3" />}
                            {row.status === 'Watch' && <AlertTriangle className="w-3 h-3" />}
                            {row.status === 'At Risk' && <XCircle className="w-3 h-3" />}
                            {row.status}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* TAB 2: SURVIVOR STRESS TEST */}
      {activeTab === 'survivor' && profile.isCouplePlanning && (
        <div className="space-y-3">
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Models early first-death scenarios assuming the surviving spouse retains <strong>75%</strong> of household spending, loses <strong>1 × State Pension</strong> &amp; <strong>1 × £12,570 Personal Allowance</strong> (the "Widow's Tax Trap"), and retains <strong>50%</strong> of the deceased's DB pension.
          </p>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            {report.survivorScenarios.map((sc) => (
              <div
                key={sc.id}
                className={`p-4 rounded-2xl border space-y-2 ${
                  sc.isSolvent
                    ? 'bg-emerald-50/50 dark:bg-emerald-950/20 border-emerald-200 dark:border-emerald-800/70'
                    : 'bg-rose-50/50 dark:bg-rose-950/20 border-rose-200 dark:border-rose-800/70'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-extrabold text-slate-900 dark:text-white">{sc.label}</span>
                  <span
                    className={`text-[10px] font-extrabold px-2 py-0.5 rounded-full shrink-0 ${
                      sc.isSolvent
                        ? 'bg-emerald-100 dark:bg-emerald-900 text-emerald-700 dark:text-emerald-300'
                        : 'bg-rose-100 dark:bg-rose-900 text-rose-700 dark:text-rose-300'
                    }`}
                  >
                    {sc.isSolvent ? 'Solvent' : `Shortfall @ ${sc.firstShortfallAge}`}
                  </span>
                </div>
                <div className="grid grid-cols-2 gap-2 text-[11px] pt-1">
                  <div className="bg-white/80 dark:bg-slate-900/70 rounded-xl p-2">
                    <span className="text-slate-400 block text-[10px]">Survivor Final Real</span>
                    <span className="font-extrabold text-slate-900 dark:text-white">£{sc.finalRealWealth.toLocaleString()}</span>
                  </div>
                  <div className="bg-white/80 dark:bg-slate-900/70 rounded-xl p-2">
                    <span className="text-slate-400 block text-[10px]">Lost Guaranteed Inc.</span>
                    <span className="font-extrabold text-rose-600 dark:text-rose-400">-£{sc.lostGuaranteedIncomeAnnual.toLocaleString()}/yr</span>
                  </div>
                </div>
                <p className="text-[11px] text-slate-600 dark:text-slate-300 leading-relaxed">{sc.summaryNote}</p>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* TAB 3: LIQUIDITY & CRASH RUNWAY */}
      {activeTab === 'runway' && (
        <div className="space-y-5">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
            <div className="rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 p-3">
              <div className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">Min Full-Need Runway</div>
              <div className="text-sm font-extrabold text-slate-900 dark:text-white mt-0.5">
                {report.minRunwayYears} yrs <span className="text-xs font-semibold text-slate-500">(Age {report.minRunwayAge})</span>
              </div>
            </div>
            <div className="rounded-xl bg-emerald-50/70 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800/60 p-3">
              <div className="text-[11px] font-semibold text-emerald-700 dark:text-emerald-300">Min Essential-Floor Runway</div>
              <div className="text-sm font-extrabold text-emerald-800 dark:text-emerald-200 mt-0.5">
                {report.minEssentialRunwayYears >= 25 ? '25+ yrs (Covered)' : `${report.minEssentialRunwayYears} yrs`}{' '}
                <span className="text-xs font-semibold text-emerald-600 dark:text-emerald-400">(Age {report.minEssentialRunwayAge})</span>
              </div>
            </div>
            <div className="rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 p-3">
              <div className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">Essential Spending Floor</div>
              <div className="text-sm font-extrabold text-slate-900 dark:text-white mt-0.5">
                £{report.essentialFloorReal.toLocaleString()}/yr <span className="text-xs font-semibold text-slate-500">(Today&apos;s £)</span>
              </div>
            </div>
          </div>

          {report.recommendedBufferTopUp > 0 && (
            <div className="rounded-xl bg-amber-50/90 dark:bg-amber-950/30 border border-amber-300 dark:border-amber-800/70 px-3.5 py-2.5 text-xs text-amber-900 dark:text-amber-200 flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
              <span>
                <strong>3-Year Cash/Gilt Crash Buffer Recommendation:</strong> Your retirement-start low-risk runway is below 2.5 years. Consider shifting approx.{' '}
                <strong>£{report.recommendedBufferTopUp.toLocaleString()}</strong> from equities (e.g., S&amp;S ISA) into a Cash ISA, short-dated UK Gilt ladder, or Premium Bonds before retiring at Age {profile.targetRetirementAge} to establish a full 3-year sequence-of-returns crash buffer.
              </span>
            </div>
          )}

          <div className="overflow-x-auto">
            <table className="w-full text-xs text-left border-collapse">
            <thead>
              <tr className="bg-slate-900 text-white">
                <th className="py-2.5 px-3 rounded-tl-xl font-bold">Age (Year)</th>
                <th className="py-2.5 px-3 font-bold text-right">Cash Savings</th>
                <th className="py-2.5 px-3 font-bold text-right">Premium Bonds</th>
                <th className="py-2.5 px-3 font-bold text-right">Cash ISA / Gilts</th>
                <th className="py-2.5 px-3 font-bold text-right">Total Low-Risk</th>
                <th className="py-2.5 px-3 font-bold text-right">Annual Cash Need</th>
                <th className="py-2.5 px-3 font-bold text-right">Crash Runway</th>
                <th className="py-2.5 px-3 rounded-tr-xl font-bold text-right">Essential Runway</th>
              </tr>
            </thead>
            <tbody>
              {report.liquidityRunway.map((row, idx) => (
                <tr
                  key={row.age}
                  className={idx % 2 === 1 ? 'bg-slate-50 dark:bg-slate-800/40' : 'bg-white dark:bg-slate-900'}
                >
                  <td className="py-2 px-3 font-bold text-slate-800 dark:text-slate-100">
                    Age {row.age} ({row.year})
                  </td>
                  <td className="py-2 px-3 text-right text-slate-600 dark:text-slate-300">£{row.cashSavings.toLocaleString()}</td>
                  <td className="py-2 px-3 text-right font-semibold text-emerald-700 dark:text-emerald-400">£{row.premiumBonds.toLocaleString()}</td>
                  <td className="py-2 px-3 text-right text-slate-600 dark:text-slate-300">£{(row.cashIsa + row.giltLadder).toLocaleString()}</td>
                  <td className="py-2 px-3 text-right font-bold text-slate-900 dark:text-white">£{row.totalLowRiskLiquid.toLocaleString()}</td>
                  <td className="py-2 px-3 text-right text-slate-700 dark:text-slate-200">
                    £{row.totalAnnualCashNeed.toLocaleString()}
                    {row.plannedCapitalOutflow > 0 && (
                      <span className="text-[10px] text-rose-500 block">(incl. £{row.plannedCapitalOutflow.toLocaleString()} cap.)</span>
                    )}
                  </td>
                  <td className="py-2 px-3 text-right">
                    <span
                      className={`px-2 py-0.5 rounded-full text-[10px] font-extrabold ${
                        row.status === 'Strong'
                          ? 'bg-emerald-100 dark:bg-emerald-950 text-emerald-700 dark:text-emerald-300'
                          : row.status === 'Adequate'
                          ? 'bg-amber-100 dark:bg-amber-950 text-amber-700 dark:text-amber-300'
                          : 'bg-rose-100 dark:bg-rose-950 text-rose-700 dark:text-rose-300'
                      }`}
                    >
                      {row.runwayYears} yrs ({row.status})
                    </span>
                  </td>
                  <td className="py-2 px-3 text-right">
                    <span
                      className={`px-2 py-0.5 rounded-full text-[10px] font-extrabold ${
                        row.essentialStatus === 'Strong'
                          ? 'bg-emerald-100 dark:bg-emerald-950 text-emerald-700 dark:text-emerald-300'
                          : row.essentialStatus === 'Adequate'
                          ? 'bg-amber-100 dark:bg-amber-950 text-amber-700 dark:text-amber-300'
                          : 'bg-rose-100 dark:bg-rose-950 text-rose-700 dark:text-rose-300'
                      }`}
                      title={
                        row.essentialCoveredByGuaranteed
                          ? 'Guaranteed income (SP/DB/Annuity) covers 100% of essential spending'
                          : `Essential portfolio draw: £${row.essentialCashNeed.toLocaleString()}/yr`
                      }
                    >
                      {row.essentialCoveredByGuaranteed
                        ? 'Covered'
                        : `${row.essentialRunwayYears >= 25 ? '25+' : row.essentialRunwayYears} yrs`}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          </div>

          <div className="space-y-2">
            <h3 className="text-xs font-extrabold text-slate-800 dark:text-slate-100">
              Essential Floor Crash Breakdown (Net of State Pension, DB &amp; Guaranteed Income)
            </h3>
            <div className="overflow-x-auto">
              <table className="w-full text-xs text-left border-collapse">
                <thead>
                  <tr className="bg-slate-900 text-white">
                    <th className="py-2 px-3 rounded-tl-xl font-bold">Age (Year)</th>
                    <th className="py-2 px-3 font-bold text-right">Total Low-Risk</th>
                    <th className="py-2 px-3 font-bold text-right">Essential Floor (Nom.)</th>
                    <th className="py-2 px-3 font-bold text-right">Guaranteed Income</th>
                    <th className="py-2 px-3 font-bold text-right">Net Essential Draw</th>
                    <th className="py-2 px-3 rounded-tr-xl font-bold text-right">Essential Runway</th>
                  </tr>
                </thead>
                <tbody>
                  {report.liquidityRunway.map((row, idx) => (
                    <tr
                      key={`ess-${row.age}`}
                      className={idx % 2 === 1 ? 'bg-slate-50 dark:bg-slate-800/40' : 'bg-white dark:bg-slate-900'}
                    >
                      <td className="py-2 px-3 font-bold text-slate-800 dark:text-slate-100">
                        Age {row.age} ({row.year})
                      </td>
                      <td className="py-2 px-3 text-right font-bold text-slate-900 dark:text-white">
                        £{row.totalLowRiskLiquid.toLocaleString()}
                      </td>
                      <td className="py-2 px-3 text-right text-slate-700 dark:text-slate-200">
                        £{row.essentialTargetNominal.toLocaleString()}
                      </td>
                      <td className="py-2 px-3 text-right font-semibold text-emerald-700 dark:text-emerald-400">
                        £{row.guaranteedIncome.toLocaleString()}
                      </td>
                      <td className="py-2 px-3 text-right text-slate-700 dark:text-slate-200">
                        £{row.essentialCashNeed.toLocaleString()}
                      </td>
                      <td className="py-2 px-3 text-right">
                        <span
                          className={`px-2 py-0.5 rounded-full text-[10px] font-extrabold ${
                            row.essentialStatus === 'Strong'
                              ? 'bg-emerald-100 dark:bg-emerald-950 text-emerald-700 dark:text-emerald-300'
                              : row.essentialStatus === 'Adequate'
                              ? 'bg-amber-100 dark:bg-amber-950 text-amber-700 dark:text-amber-300'
                              : 'bg-rose-100 dark:bg-rose-950 text-rose-700 dark:text-rose-300'
                          }`}
                        >
                          {row.essentialCoveredByGuaranteed
                            ? 'Covered'
                            : `${row.essentialRunwayYears >= 25 ? '25+' : row.essentialRunwayYears} yrs (${row.essentialStatus})`}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* TAB 4: CHRONOLOGICAL ACTION PLAYBOOK */}
      {activeTab === 'playbook' && (
        <div className="overflow-x-auto">
          <table className="w-full text-xs text-left border-collapse">
            <thead>
              <tr className="bg-slate-900 text-white">
                <th className="py-2.5 px-3 rounded-tl-xl font-bold">Year / Tax Yr</th>
                <th className="py-2.5 px-3 font-bold">Age</th>
                <th className="py-2.5 px-3 font-bold">Owner</th>
                <th className="py-2.5 px-3 font-bold">Category</th>
                <th className="py-2.5 px-3 font-bold">Action Item</th>
                <th className="py-2.5 px-3 font-bold text-right">Amount / Window</th>
                <th className="py-2.5 px-3 rounded-tr-xl font-bold">Execution Notes</th>
              </tr>
            </thead>
            <tbody>
              {report.playbookItems.map((item, idx) => (
                <tr
                  key={`${item.sortKey}-${idx}`}
                  className={idx % 2 === 1 ? 'bg-slate-50 dark:bg-slate-800/40' : 'bg-white dark:bg-slate-900'}
                >
                  <td className="py-2 px-3 font-bold text-slate-800 dark:text-slate-100 whitespace-nowrap">
                    {item.year} <span className="text-[10px] text-slate-400">({item.ukTaxYear})</span>
                  </td>
                  <td className="py-2 px-3 text-slate-600 dark:text-slate-300 whitespace-nowrap">{item.ageLabel}</td>
                  <td className="py-2 px-3 text-slate-600 dark:text-slate-300 whitespace-nowrap">{item.owner}</td>
                  <td className="py-2 px-3 whitespace-nowrap">
                    <span className="px-2 py-0.5 rounded-full bg-indigo-50 dark:bg-indigo-950 text-indigo-700 dark:text-indigo-300 text-[10px] font-bold">
                      {item.category}
                    </span>
                  </td>
                  <td className="py-2 px-3 font-bold text-slate-800 dark:text-slate-100">{item.action}</td>
                  <td className="py-2 px-3 text-right font-extrabold text-emerald-700 dark:text-emerald-400 whitespace-nowrap">
                    {item.amountLabel}
                  </td>
                  <td className="py-2 px-3 text-[11px] text-slate-500 dark:text-slate-400">{item.notes}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
};
