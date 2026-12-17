import React from 'react';
import {
  ResponsiveContainer,
  ComposedChart,
  Line,
  XAxis,
  YAxis,
  Tooltip,
  Legend,
  CartesianGrid,
  ReferenceLine,
} from 'recharts';
import { LineChart, AlertTriangle, ShieldCheck, Info } from 'lucide-react';
import { YearProjection, UserProfile } from '../types';

interface SwrTrajectoryChartProps {
  projections: YearProjection[];
  profile: UserProfile;
}

export const SwrTrajectoryChart: React.FC<SwrTrajectoryChartProps> = ({ projections, profile }) => {
  // Transform projections into year-by-year effective SWR trajectory data
  const chartData = projections
    .filter((p) => p.isRetired)
    .map((p) => {
      // Use totalPot (the correct field from YearProjection)
      const totalPortfolio = p.totalPot || 0;

      // Use totalWithdrawalAmount (the authoritative engine-computed drawdown figure),
      // excluding internal PCLS->ISA/pot transfers (not a drawdown) and one-off PCLS / reinvested excess surplus
      const grossDrawdown = p.totalWithdrawalAmount > 0
        ? p.totalWithdrawalAmount
        : (p.pensionDrawdown || 0) + (p.isaDrawdown || 0) + (p.cashDrawdown || 0);
      const pclsReinvested = p.pclsReinvestedToPots || 0;
      // Include maturing gilt ladder proceeds (portfolio capital consumed to fund spending) so economic SWR is not artificially understated
      const giltCapitalConsumed = p.giltLadderIncomeReceived || 0;
      const actualPortfolioOutflow = Math.max(0, grossDrawdown - pclsReinvested) + giltCapitalConsumed;
      const recurringDrawdown = Math.max(
        0,
        grossDrawdown - Math.max(p.pclsTaxFreeDrawnThisYear || 0, pclsReinvested) - (p.annualIncomeExcess || 0)
      ) + giltCapitalConsumed;

      // Reinvested PCLS stays inside totalPortfolio (wrapper transfer from Pension to ISA/pots),
      // so only actual net portfolio outflow is added back to reconstruct starting wealth.
      const startingPortfolio = totalPortfolio + actualPortfolioOutflow;
      const effectiveSwr = startingPortfolio > 0 ? Math.min(30, Math.max(0, (recurringDrawdown / startingPortfolio) * 100)) : 0;
      const potGrowth = p.estimatedPotGrowth || 0;
      const netWealthChangeAmt = potGrowth - actualPortfolioOutflow;
      const netWealthChangePct = startingPortfolio > 0
        ? Math.max(-25, Math.min(25, (netWealthChangeAmt / startingPortfolio) * 100))
        : 0;

      return {
        age: p.age,
        year: p.year,
        effectiveSwr: Number(effectiveSwr.toFixed(2)),
        netWealthChangePct: Number(netWealthChangePct.toFixed(2)),
        netWealthChangeAmt: Math.round(netWealthChangeAmt),
        potGrowth: Math.round(potGrowth),
        totalPortfolio: Math.round(totalPortfolio),
        totalDrawdown: Math.round(recurringDrawdown),
      };
    });

  // Calculate peak SWR age
  const peakSwrItem = chartData.reduce(
    (max, item) => (item.effectiveSwr > max.effectiveSwr ? item : max),
    { age: 0, effectiveSwr: 0 }
  );

  // Net wealth change summary (how many retired years the pot grows vs shrinks + longest negative streak)
  const totalRetiredYears = chartData.length;
  const growingYearsCount = chartData.filter((d) => d.netWealthChangePct >= 0).length;
  const negativeYearsCount = totalRetiredYears - growingYearsCount;
  const avgNetWealthChangePct = totalRetiredYears > 0
    ? Number((chartData.reduce((sum, d) => sum + d.netWealthChangePct, 0) / totalRetiredYears).toFixed(2))
    : 0;
  let longestNegativeStreak = 0;
  let currentNegStreak = 0;
  for (const d of chartData) {
    if (d.netWealthChangePct < 0) {
      currentNegStreak += 1;
      if (currentNegStreak > longestNegativeStreak) longestNegativeStreak = currentNegStreak;
    } else {
      currentNegStreak = 0;
    }
  }
  const minNetChangePct = chartData.reduce((min, d) => Math.min(min, d.netWealthChangePct), 0);
  const maxNetChangePct = chartData.reduce((max, d) => Math.max(max, d.netWealthChangePct), 0);

  // Compute sensible Y-axis bounds to show both SWR % and Net Wealth Change % cleanly
  const yAxisMax = Math.min(30, Math.max(10, Math.ceil((Math.max(peakSwrItem.effectiveSwr, maxNetChangePct) * 1.25) / 2) * 2));
  const yAxisMin = minNetChangePct < 0 ? Math.max(-25, Math.floor((minNetChangePct * 1.2) / 2) * 2) : 0;

  return (
    <div id="card-swr-trajectory-chart" className="bg-white dark:bg-slate-900 rounded-3xl p-6 sm:p-8 border border-slate-200 dark:border-slate-800 shadow-xl space-y-6 transition-colors">
      
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-slate-100 dark:border-slate-800">
        <div className="flex items-center gap-3.5">
          <div className="p-3 bg-indigo-50 dark:bg-indigo-950 text-indigo-600 dark:text-indigo-400 rounded-2xl border border-indigo-200/60 dark:border-indigo-800/60">
            <LineChart className="w-6 h-6" />
          </div>
          <div>
            <h3 className="text-lg font-extrabold text-slate-900 dark:text-white flex items-center gap-2">
              <span>Effective Withdrawal Rate Trajectory Chart</span>
              <span className="text-[10px] font-bold uppercase tracking-wider bg-indigo-100 dark:bg-indigo-950 text-indigo-800 dark:text-indigo-300 px-2.5 py-1 rounded-full border border-indigo-200 dark:border-indigo-800">
                SWR &amp; Portfolio Change %
              </span>
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Compares portfolio withdrawal demand (SWR %) against net portfolio change after spending (%)
            </p>
          </div>
        </div>
      </div>

      {/* Chart */}
      <div className="h-72 w-full pt-2">
        <ResponsiveContainer width="100%" height="100%">
          <ComposedChart data={chartData} margin={{ top: 10, right: 10, left: -20, bottom: 0 }}>
            <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" opacity={0.6} />
            <XAxis dataKey="age" tickLine={false} tick={{ fontSize: 11, fill: '#64748b' }} />
            <YAxis
              unit="%"
              domain={[yAxisMin, yAxisMax]}
              tickLine={false}
              tick={{ fontSize: 11, fill: '#64748b' }}
            />
            <Tooltip
              content={({ active, payload }) => {
                if (active && payload && payload.length) {
                  const data = payload[0].payload;
                  const isGrowing = data.netWealthChangePct >= 0;
                  return (
                    <div className="bg-slate-900 text-white p-3 rounded-2xl shadow-xl text-xs space-y-1.5 border border-slate-700">
                      <p className="font-bold border-b border-slate-700 pb-1">Age {data.age} ({data.year})</p>
                      <p className="text-indigo-400 font-extrabold">Effective SWR: {data.effectiveSwr}%</p>
                      <p className={`font-extrabold ${isGrowing ? 'text-teal-400' : 'text-rose-400'}`}>
                        Net Portfolio Change After Spending: {isGrowing ? '+' : ''}{data.netWealthChangePct}% ({isGrowing ? '+' : '-'}£{Math.abs(data.netWealthChangeAmt).toLocaleString()})
                      </p>
                      <p className="text-slate-300">Investment Growth: +£{data.potGrowth.toLocaleString()}</p>
                      <p className="text-slate-300">Annual Drawdown: £{data.totalDrawdown.toLocaleString()}</p>
                      <p className="text-slate-300">Ending Portfolio: £{data.totalPortfolio.toLocaleString()}</p>
                    </div>
                  );
                }
                return null;
              }}
            />
            <Legend wrapperStyle={{ fontSize: '11px', paddingTop: '10px' }} />

            {/* 0% Growth vs Depletion Baseline */}
            {yAxisMin < 0 && (
              <ReferenceLine y={0} stroke="#94a3b8" strokeWidth={1.5} />
            )}
            
            {/* UK FIRE Reference Line (2.8%) */}
            <ReferenceLine y={2.8} label={{ value: '2.8% UK FIRE', fill: '#6366f1', fontSize: 10, position: 'right' }} stroke="#6366f1" strokeDasharray="4 4" />

            {/* UK Standard SWR Reference Line (3.5%) */}
            <ReferenceLine y={3.5} label={{ value: '3.5% UK Standard', fill: '#10b981', fontSize: 10, position: 'right' }} stroke="#10b981" strokeDasharray="5 5" />
            
            {/* 5% Danger Reference Line */}
            <ReferenceLine y={5.0} label={{ value: '5% Danger Zone', fill: '#f43f5e', fontSize: 10, position: 'right' }} stroke="#f43f5e" strokeDasharray="5 5" />

            <Line
              type="monotone"
              dataKey="effectiveSwr"
              name="Effective Withdrawal Rate (%)"
              stroke="#6366f1"
              strokeWidth={3}
              dot={false}
              activeDot={{ r: 6 }}
            />
            <Line
              type="monotone"
              dataKey="netWealthChangePct"
              name="Net Portfolio Change After Spending (%)"
              stroke="#0d9488"
              strokeWidth={2.5}
              strokeDasharray="6 3"
              dot={false}
              activeDot={{ r: 5 }}
            />
          </ComposedChart>
        </ResponsiveContainer>
      </div>

      {/* Net Portfolio Change After Spending Dashboard (4 KPI Tiles) */}
      <div className="space-y-2.5">
        <div className="flex items-center justify-between">
          <h4 className="text-xs font-extrabold uppercase tracking-wider text-slate-500 dark:text-slate-400">
            Net Portfolio Change After Spending Dashboard
          </h4>
          <span className={`text-[11px] font-bold px-2.5 py-0.5 rounded-full ${peakSwrItem.effectiveSwr > 6 ? 'bg-rose-100 text-rose-800 dark:bg-rose-950 dark:text-rose-300' : 'bg-indigo-100 text-indigo-800 dark:bg-indigo-950 dark:text-indigo-300'}`}>
            Peak SWR: {peakSwrItem.effectiveSwr}% at Age {peakSwrItem.age}
          </span>
        </div>
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          <div className="p-3.5 rounded-2xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/70 dark:border-slate-700/70">
            <p className="text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              Avg Portfolio Change / Yr
            </p>
            <p className={`text-lg font-black mt-1 ${avgNetWealthChangePct >= 0 ? 'text-teal-600 dark:text-teal-400' : 'text-rose-600 dark:text-rose-400'}`}>
              {avgNetWealthChangePct >= 0 ? '+' : ''}{avgNetWealthChangePct}%/yr
            </p>
          </div>
          <div className="p-3.5 rounded-2xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/70 dark:border-slate-700/70">
            <p className="text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              Positive Growth Years
            </p>
            <p className="text-lg font-black mt-1 text-emerald-600 dark:text-emerald-400">
              {growingYearsCount} / {totalRetiredYears}
            </p>
          </div>
          <div className="p-3.5 rounded-2xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/70 dark:border-slate-700/70">
            <p className="text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              Negative Growth Years
            </p>
            <p className={`text-lg font-black mt-1 ${negativeYearsCount === 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-amber-600 dark:text-amber-400'}`}>
              {negativeYearsCount} / {totalRetiredYears}
            </p>
          </div>
          <div className="p-3.5 rounded-2xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/70 dark:border-slate-700/70">
            <p className="text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              Longest Negative Streak
            </p>
            <p className={`text-lg font-black mt-1 ${longestNegativeStreak === 0 ? 'text-emerald-600 dark:text-emerald-400' : longestNegativeStreak <= 3 ? 'text-amber-600 dark:text-amber-400' : 'text-rose-600 dark:text-rose-400'}`}>
              {longestNegativeStreak} {longestNegativeStreak === 1 ? 'year' : 'years'}
            </p>
          </div>
        </div>
      </div>

    </div>
  );
};
