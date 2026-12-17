import React, { useState } from 'react';
import { UserProfile, InvestmentPots, PerPersonPotAllocations, PotReturnOverrides, AssetAllocationSplit } from '../types';
import { DEFAULT_POT_RETURN_OVERRIDES, DEFAULT_ASSET_ALLOCATION_SPLIT } from '../utils/defaultData';
import { calculateWeightedAssetReturn } from '../utils/assetAllocation';
import { TrendingUp, Percent, Flame, Sparkles, Shield, RotateCcw, Sliders, Layers, Coins, Building2, PieChart, BarChart3, Receipt } from 'lucide-react';

interface MacroSettingsCardProps {
  isStudioMode?: boolean;
  profile: UserProfile;
  pots?: InvestmentPots;
  onChange: (updatedProfile: UserProfile) => void;
}

export const MacroSettingsCard: React.FC<MacroSettingsCardProps> = ({ profile, pots, onChange ,
  isStudioMode}) => {
  const preReturn = profile.expectedInvestmentReturn ?? 6.5;
  const postReturn = profile.postRetirementReturn ?? 4.5;
  const inflation = profile.expectedInflationRate ?? 2.5;

  const overrides = profile.potReturnOverrides || DEFAULT_POT_RETURN_OVERRIDES;
  const aaSplit = profile.assetAllocationSplit || DEFAULT_ASSET_ALLOCATION_SPLIT;

  const realPreReturn = (((1 + preReturn / 100) / (1 + inflation / 100) - 1) * 100).toFixed(1);
  const realPostReturn = (((1 + postReturn / 100) / (1 + inflation / 100) - 1) * 100).toFixed(1);

  const [returnDrafts, setReturnDrafts] = useState<Partial<Record<'equityReturn' | 'bondReturn' | 'cashReturn', string>>>({});

  const updateField = (key: keyof UserProfile, val: any) => {
    if (typeof val === 'number' && !Number.isFinite(val)) return;
    onChange({
      ...profile,
      [key]: val,
    });
  };

  const updateOverrideField = (field: keyof PotReturnOverrides, val: any) => {
    if (typeof val === 'number' && !Number.isFinite(val)) return;
    onChange({
      ...profile,
      potReturnOverrides: {
        ...overrides,
        [field]: val,
      },
    });
  };

  const updateAaSplit = (updated: AssetAllocationSplit) => {
    let newPre = preReturn;
    let newPost = postReturn;

    if (updated.enabled) {
      newPre = calculateWeightedAssetReturn(updated.accumulation, updated.assetClassReturns);
      newPost = calculateWeightedAssetReturn(updated.decumulation, updated.assetClassReturns);
    }

    onChange({
      ...profile,
      expectedInvestmentReturn: newPre,
      postRetirementReturn: newPost,
      assetAllocationSplit: updated,
    });
  };

  const applyAaPreset = (accumEq: number, accumBd: number, accumCs: number, decumEq: number, decumBd: number, decumCs: number) => {
    const updated: AssetAllocationSplit = {
      ...aaSplit,
      enabled: true,
      accumulation: { equity: accumEq, bond: accumBd, cash: accumCs },
      decumulation: { equity: decumEq, bond: decumBd, cash: decumCs },
    };
    updateAaSplit(updated);
  };

  const applyPreset = (pre: number, post: number, inf: number) => {
    onChange({
      ...profile,
      expectedInvestmentReturn: pre,
      postRetirementReturn: post,
      expectedInflationRate: inf,
    });
  };

  return (
    <div className="bg-white dark:bg-slate-900 rounded-3xl p-6 shadow-xs border border-slate-200 dark:border-slate-800 space-y-6 transition-colors">
      
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-slate-100 dark:border-slate-800">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-2xl bg-indigo-50 dark:bg-indigo-950/80 text-indigo-600 dark:text-indigo-400 flex items-center justify-center border border-indigo-200/50 dark:border-indigo-800/50">
            <TrendingUp className="w-5 h-5" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h2 className="font-bold text-slate-900 dark:text-slate-100 text-base">
                Investment Returns & Macroeconomic Settings
              </h2>
              {!isStudioMode && (
                <span className="text-[10px] font-extrabold uppercase px-2 py-0.5 rounded-md bg-indigo-100 dark:bg-indigo-950 text-indigo-800 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800">
                  Growth Assumptions
                </span>
              )}
            </div>
            {!isStudioMode && (
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Adjust pre-retirement return, post-retirement return, CPI inflation, and pot-specific growth overrides
              </p>
            )}
          </div>
        </div>

        {/* Real Growth Summary Indicator Badges */}
        <div className="flex flex-wrap items-center gap-2">
          <div className="px-3 py-1.5 bg-primary-50 dark:bg-primary-950/60 border border-primary-200 dark:border-primary-800 rounded-2xl text-xs font-bold text-primary-700 dark:text-primary-300">
            Real Pre-Retire: <span className="font-extrabold">{Number(realPreReturn) >= 0 ? `+${realPreReturn}%` : `${realPreReturn}%`}</span> p.a.
          </div>
          <div className="px-3 py-1.5 bg-indigo-50 dark:bg-indigo-950/60 border border-indigo-200 dark:border-indigo-800 rounded-2xl text-xs font-bold text-indigo-700 dark:text-indigo-300">
            Real Post-Retire: <span className="font-extrabold">{Number(realPostReturn) >= 0 ? `+${realPostReturn}%` : `${realPostReturn}%`}</span> p.a.
          </div>
        </div>
      </div>

      {/* Preset Buttons */}
      {!isStudioMode && (
        <div className="space-y-2">
          <span className="text-[11px] font-bold text-slate-500 dark:text-slate-400 block uppercase tracking-wider">
            Quick Macroeconomic Presets:
          </span>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => applyPreset(5.0, 3.5, 2.5)}
              className="px-3 py-1.5 rounded-xl text-xs font-bold bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700 transition-colors border border-slate-200/80 dark:border-slate-700/80 cursor-pointer"
            >
              🛡️ Conservative (5.0% Pre / 3.5% Post / 2.5% Inf)
            </button>
            <button
              type="button"
              onClick={() => applyPreset(6.5, 4.5, 2.5)}
              className="px-3 py-1.5 rounded-xl text-xs font-bold bg-indigo-50 dark:bg-indigo-950 text-indigo-700 dark:text-indigo-300 hover:bg-indigo-100 dark:hover:bg-indigo-900 transition-colors border border-indigo-200 dark:border-indigo-800 cursor-pointer"
            >
              ⚖️ Balanced Baseline (6.5% Pre / 4.5% Post / 2.5% Inf)
            </button>
            <button
              type="button"
              onClick={() => applyPreset(8.0, 5.5, 2.0)}
              className="px-3 py-1.5 rounded-xl text-xs font-bold bg-primary-50 dark:bg-primary-950 text-primary-700 dark:text-primary-300 hover:bg-primary-100 dark:hover:bg-primary-900 transition-colors border border-primary-200 dark:border-primary-800 cursor-pointer"
            >
              🚀 Growth / Optimistic (8.0% Pre / 5.5% Post / 2.0% Inf)
            </button>
            <button
              type="button"
              onClick={() => applyPreset(7.0, 5.0, 4.0)}
              className="px-3 py-1.5 rounded-xl text-xs font-bold bg-amber-50 dark:bg-amber-950 text-amber-700 dark:text-amber-300 hover:bg-amber-100 dark:hover:bg-amber-900 transition-colors border border-amber-200 dark:border-amber-800 cursor-pointer"
            >
              🔥 High Inflation Scenario (7.0% Pre / 5.0% Post / 4.0% Inf)
            </button>
          </div>
        </div>
      )}

      {/* Baseline Macro Settings Grid */}
      <div className={`grid grid-cols-1 ${isStudioMode ? "" : "md:grid-cols-3"} gap-4 pt-1`}>
        
        {/* Pre-Retirement Return Rate */}
        <div className="p-4 bg-slate-50 dark:bg-slate-800/60 rounded-2xl border border-slate-200/80 dark:border-slate-700/80 space-y-2.5">
          <div className="flex items-center justify-between">
            <label htmlFor="macro-pre-return" className="text-xs font-bold text-slate-800 dark:text-slate-200 flex items-center gap-1.5 cursor-pointer">
              <TrendingUp className="w-4 h-4 text-primary-600 dark:text-primary-400" />
              <span>Pre-Retirement Return</span>
            </label>
            <span className="text-[11px] font-bold text-primary-700 dark:text-primary-300 bg-primary-100/80 dark:bg-primary-950/80 px-2 py-0.5 rounded-md">
              Real: {realPreReturn}%
            </span>
          </div>

          <div className="relative flex items-center">
            <input
              id="macro-pre-return"
              type="number"
              step="0.1"
              min="0"
              max="25"
              value={preReturn}
              onChange={(e) => updateField('expectedInvestmentReturn', e.target.value === '' ? 0 : Number(e.target.value))}
              onBlur={(e) => {
                let val = Number(e.target.value);
                if (isNaN(val) || e.target.value === '') val = 0;
                val = Math.max(-5, Math.min(25, val));
                updateField('expectedInvestmentReturn', val);
              }}
              className="w-full h-11 pl-3.5 pr-14 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl text-sm font-extrabold text-slate-900 dark:text-white focus:ring-2 focus:ring-primary-500/20 focus:border-primary-500 focus:outline-none transition-all shadow-xs"
            />
            <span className="absolute right-3.5 text-xs font-bold text-slate-400 dark:text-slate-500 pointer-events-none select-none">
              % p.a.
            </span>
          </div>

          {!isStudioMode && (
            <>
              <input
                type="range"
                min="0"
                max="15"
                step="0.1"
                value={preReturn}
                onChange={(e) => updateField('expectedInvestmentReturn', Number(e.target.value))}
                className="w-full h-2 bg-slate-200 dark:bg-slate-700 rounded-lg appearance-none cursor-pointer accent-primary-600"
              />
              <div className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
                Compound annual growth rate during working accumulation years.
              </div>
            </>
          )}
        </div>

        {/* Post-Retirement Return Rate */}
        <div className="p-4 bg-slate-50 dark:bg-slate-800/60 rounded-2xl border border-slate-200 dark:border-slate-700/80 space-y-2.5">
          <div className="flex items-center justify-between">
            <label htmlFor="macro-post-return" className="text-xs font-bold text-slate-800 dark:text-slate-200 flex items-center gap-1.5 cursor-pointer">
              <Shield className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
              <span>Post-Retirement Return</span>
            </label>
            <span className="text-[11px] font-bold text-indigo-700 dark:text-indigo-300 bg-indigo-100/80 dark:bg-indigo-950/80 px-2 py-0.5 rounded-md">
              Real: {realPostReturn}%
            </span>
          </div>

          <div className="relative flex items-center">
            <input
              id="macro-post-return"
              type="number"
              step="0.1"
              min="0"
              max="25"
              value={postReturn}
              onChange={(e) => updateField('postRetirementReturn', e.target.value === '' ? 0 : Number(e.target.value))}
              onBlur={(e) => {
                let val = Number(e.target.value);
                if (isNaN(val) || e.target.value === '') val = 0;
                val = Math.max(-5, Math.min(25, val));
                updateField('postRetirementReturn', val);
              }}
              className="w-full h-11 pl-3.5 pr-14 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl text-sm font-extrabold text-slate-900 dark:text-white focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500 focus:outline-none transition-all shadow-xs"
            />
            <span className="absolute right-3.5 text-xs font-bold text-slate-400 dark:text-slate-500 pointer-events-none select-none">
              % p.a.
            </span>
          </div>

          {!isStudioMode && (
            <>
              <input
                type="range"
                min="0"
                max="12"
                step="0.1"
                value={postReturn}
                onChange={(e) => updateField('postRetirementReturn', Number(e.target.value))}
                className="w-full h-2 bg-slate-200 dark:bg-slate-700 rounded-lg appearance-none cursor-pointer accent-indigo-600"
              />
              <div className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
                Compound annual growth rate during drawdown decumulation years (usually lower risk).
              </div>
            </>
          )}
        </div>

        {/* Expected Inflation Rate */}
        <div className="p-4 bg-slate-50 dark:bg-slate-800/60 rounded-2xl border border-slate-200 dark:border-slate-700/80 space-y-2.5">
          <div className="flex items-center justify-between">
            <label htmlFor="macro-inflation" className="text-xs font-bold text-slate-800 dark:text-slate-200 flex items-center gap-1.5 cursor-pointer">
              <Flame className="w-4 h-4 text-amber-500 dark:text-amber-400" />
              <span>Expected Annual Inflation</span>
            </label>
            <span className="text-[11px] font-bold text-amber-700 dark:text-amber-300 bg-amber-100/80 dark:bg-amber-950/80 px-2 py-0.5 rounded-md">
              BoE Target: 2.0%
            </span>
          </div>

          <div className="relative flex items-center">
            <input
              id="macro-inflation"
              type="number"
              step="0.1"
              min="0"
              max="15"
              value={inflation}
              onChange={(e) => updateField('expectedInflationRate', e.target.value === '' ? 0 : Number(e.target.value))}
              onBlur={(e) => {
                let val = Number(e.target.value);
                if (isNaN(val) || e.target.value === '') val = 0;
                val = Math.max(-2, Math.min(15, val));
                updateField('expectedInflationRate', val);
              }}
              className="w-full h-11 pl-3.5 pr-14 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl text-sm font-extrabold text-slate-900 dark:text-white focus:ring-2 focus:ring-amber-500/20 focus:border-amber-500 focus:outline-none transition-all shadow-xs"
            />
            <span className="absolute right-3.5 text-xs font-bold text-slate-400 dark:text-slate-500 pointer-events-none select-none">
              % p.a.
            </span>
          </div>

          {!isStudioMode && (
            <>
              <input
                type="range"
                min="0"
                max="10"
                step="0.1"
                value={inflation}
                onChange={(e) => updateField('expectedInflationRate', Number(e.target.value))}
                className="w-full h-2 bg-slate-200 dark:bg-slate-700 rounded-lg appearance-none cursor-pointer accent-amber-500"
              />
              <div className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
                Expected annual CPI inflation rate used to index spending and state pensions.
              </div>
            </>
          )}
        </div>
      </div>

      {/* SALARY & CONTRIBUTION ESCALATION TOGGLE */}
      <div className="pt-4 border-t border-slate-100 dark:border-slate-800 space-y-3">
        <div className={`flex flex-col justify-between gap-3 bg-slate-50 dark:bg-slate-800/60 p-4 rounded-2xl border border-slate-200 dark:border-slate-700/80 ${isStudioMode ? '' : 'sm:flex-row sm:items-center'}`}>
          <div className="space-y-1">
            <div className="flex items-center gap-2 flex-wrap">
              <TrendingUp className="w-4 h-4 text-primary-600 dark:text-primary-400 shrink-0" />
              <h3 className="font-extrabold text-slate-900 dark:text-white text-xs sm:text-sm">
                Salary &amp; Regular Contribution Escalation
              </h3>
              <span className="text-[10px] font-bold px-2 py-0.5 rounded-md bg-slate-200/80 dark:bg-slate-700 text-slate-700 dark:text-slate-300">
                {profile.enableSalaryContributionEscalation
                  ? (profile.salaryEscalationMode === 'custom'
                      ? `${profile.customSalaryEscalationPercent ?? 2.5}% p.a.`
                      : `CPI (${inflation}% p.a.)`)
                  : 'Flat Nominal'}
              </span>
            </div>
            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              Off (default) keeps working salary and monthly savings flat in nominal £. Turn on to escalate earnings and regular contributions each year while still enforcing statutory ISA (£20k), LISA (£4k), and Annual Allowance (£60k) limits.
            </p>
          </div>

          <label className="relative inline-flex items-center cursor-pointer shrink-0">
            <input
              type="checkbox"
              aria-label="Enable salary and contribution escalation"
              checked={Boolean(profile.enableSalaryContributionEscalation)}
              onChange={(e) => onChange({ ...profile, enableSalaryContributionEscalation: e.target.checked })}
              className="sr-only peer"
            />
            <div className="w-11 h-6 bg-slate-300 peer-focus:outline-none rounded-full peer dark:bg-slate-700 peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-slate-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all dark:after:border-slate-600 peer-checked:bg-primary-600"></div>
          </label>
        </div>

        {profile.enableSalaryContributionEscalation && (
          <div className="flex flex-wrap items-center gap-3 px-4 py-3 bg-primary-50/50 dark:bg-primary-950/30 rounded-xl border border-primary-200/60 dark:border-primary-800/60 text-xs">
            <span className="font-bold text-slate-700 dark:text-slate-300">Escalation Rate:</span>
            <button
              type="button"
              onClick={() => onChange({ ...profile, salaryEscalationMode: 'inflation' })}
              className={`px-3 py-1.5 rounded-lg font-bold transition-colors cursor-pointer ${
                (profile.salaryEscalationMode || 'inflation') === 'inflation'
                  ? 'bg-primary-600 text-white'
                  : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-slate-700'
              }`}
            >
              Match CPI Inflation ({inflation}%)
            </button>
            <button
              type="button"
              onClick={() => onChange({ ...profile, salaryEscalationMode: 'custom' })}
              className={`px-3 py-1.5 rounded-lg font-bold transition-colors cursor-pointer ${
                profile.salaryEscalationMode === 'custom'
                  ? 'bg-primary-600 text-white'
                  : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-slate-700'
              }`}
            >
              Custom % p.a.
            </button>
            {profile.salaryEscalationMode === 'custom' && (
              <div className="flex items-center gap-1.5">
                <input
                  type="number"
                  step="0.1"
                  min="-5"
                  max="15"
                  aria-label="Custom salary escalation percent"
                  value={profile.customSalaryEscalationPercent ?? 2.5}
                  onChange={(e) => {
                    const v = Number(e.target.value);
                    if (Number.isFinite(v)) {
                      onChange({ ...profile, customSalaryEscalationPercent: Math.max(-5, Math.min(15, v)) });
                    }
                  }}
                  className="w-20 px-2.5 py-1.5 bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-lg font-bold text-slate-900 dark:text-white"
                />
                <span className="font-bold text-slate-500">% p.a.</span>
              </div>
            )}
          </div>
        )}
      </div>

      {/* ASSET ALLOCATION SPLIT (ACCUMULATION VS DECUMULATION) SECTION */}
      <div className="pt-4 border-t border-slate-100 dark:border-slate-800 space-y-4">
        
        {/* Toggle Header */}
        <div className={`flex flex-col justify-between gap-3 bg-primary-50/70 dark:bg-primary-950/40 p-4 rounded-2xl border border-primary-200/60 dark:border-primary-800/60 ${isStudioMode ? "" : "sm:flex-row sm:items-center"}`}>
          <div className="flex items-center gap-3">
            <PieChart className="w-5 h-5 text-primary-600 dark:text-primary-400 shrink-0" />
            <div>
              <div className="flex items-center gap-2">
                <h3 className="font-extrabold text-slate-900 dark:text-white text-xs sm:text-sm">
                  Asset Allocation Split (Accumulation vs Decumulation)
                </h3>
                {!isStudioMode && (
                  <span className="bg-primary-200 dark:bg-primary-900 text-primary-900 dark:text-primary-200 text-[10px] font-black px-2 py-0.5 rounded-md uppercase">
                    Multi-Asset Portfolio
                  </span>
                )}
              </div>
              {!isStudioMode && (
                <p className="text-[11px] text-slate-600 dark:text-slate-300">
                  Model separate Equities, Bonds, and Cash allocations during working accumulation vs drawdown decumulation years.
                </p>
              )}
            </div>
          </div>

          <label className="relative inline-flex items-center cursor-pointer shrink-0">
            <input
              type="checkbox"
              checked={aaSplit.enabled}
              onChange={(e) => updateAaSplit({ ...aaSplit, enabled: e.target.checked })}
              className="sr-only peer"
            />
            <div className="w-11 h-6 bg-slate-300 peer-focus:outline-none rounded-full peer dark:bg-slate-700 peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-slate-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all dark:after:border-slate-600 peer-checked:bg-primary-600"></div>
          </label>
        </div>

        {/* Asset Allocation Split Configuration */}
        {aaSplit.enabled && (
          <div className="space-y-4 bg-slate-50 dark:bg-slate-800/40 p-4 rounded-2xl border border-slate-200 dark:border-slate-700">
            
            {/* Quick Strategy Presets */}
            <div className="space-y-1.5">
              <span className="text-[10px] font-bold uppercase text-slate-500 dark:text-slate-400 tracking-wider">
                Asset Allocation Presets:
              </span>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => applyAaPreset(85, 10, 5, 30, 50, 20)}
                  className="px-2.5 py-1 rounded-lg text-xs font-bold bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-primary-50 dark:hover:bg-primary-950/50 hover:border-primary-300 transition-colors cursor-pointer"
                >
                  🚀 Aggressive Accumulation (85/10/5) → Capital Preservation (30/50/20)
                </button>
                <button
                  type="button"
                  onClick={() => applyAaPreset(70, 20, 10, 40, 45, 15)}
                  className="px-2.5 py-1 rounded-lg text-xs font-bold bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-primary-50 dark:hover:bg-primary-950/50 hover:border-primary-300 transition-colors cursor-pointer"
                >
                  ⚖️ Balanced Growth (70/20/10) → Income Drawdown (40/45/15)
                </button>
                <button
                  type="button"
                  onClick={() => applyAaPreset(100, 0, 0, 60, 30, 10)}
                  className="px-2.5 py-1 rounded-lg text-xs font-bold bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-primary-50 dark:hover:bg-primary-950/50 hover:border-primary-300 transition-colors cursor-pointer"
                >
                  ⚡ 100% Equity → Classic 60/40 Portfolio (60/30/10)
                </button>
              </div>
            </div>

            {/* Side-by-Side Dual Allocation Cards */}
            <div className={`grid grid-cols-1 gap-4 ${isStudioMode ? "" : "md:grid-cols-2"}`}>
              
              {/* CARD A: ACCUMULATION PHASE (PRE-RETIREMENT) */}
              <div className="p-4 bg-white dark:bg-slate-900 rounded-2xl border border-primary-200 dark:border-primary-900/50 space-y-3 shadow-xs">
                <div className="flex items-center justify-between pb-2 border-b border-slate-100 dark:border-slate-800">
                  <div className="flex items-center gap-2">
                    <TrendingUp className="w-4 h-4 text-primary-600 dark:text-primary-400" />
                    <span className="font-extrabold text-xs text-slate-900 dark:text-white uppercase tracking-wider">
                      Accumulation Phase
                    </span>
                  </div>
                  <span className="text-xs font-black text-primary-600 dark:text-primary-400 bg-primary-50 dark:bg-primary-950 px-2 py-0.5 rounded-md">
                    +{calculateWeightedAssetReturn(aaSplit.accumulation, aaSplit.assetClassReturns)}% p.a.
                  </span>
                </div>

                {/* Stacked Visual Bar */}
                <div className="w-full h-3 bg-slate-100 dark:bg-slate-800 rounded-full overflow-hidden flex">
                  <div style={{ width: `${aaSplit.accumulation.equity}%` }} className="bg-primary-500 h-full transition-all" title={`Equities ${aaSplit.accumulation.equity}%`} />
                  <div style={{ width: `${aaSplit.accumulation.bond}%` }} className="bg-indigo-500 h-full transition-all" title={`Bonds ${aaSplit.accumulation.bond}%`} />
                  <div style={{ width: `${aaSplit.accumulation.cash}%` }} className="bg-amber-400 h-full transition-all" title={`Cash ${aaSplit.accumulation.cash}%`} />
                </div>

                {/* Sliders */}
                <div className="space-y-2.5 pt-1">
                  {/* Equity slider */}
                  <div className="space-y-1">
                    <div className="flex justify-between text-xs font-bold">
                      <span className="text-primary-600 dark:text-primary-400">Equities:</span>
                      <span className="text-slate-900 dark:text-white">{aaSplit.accumulation.equity}%</span>
                    </div>
                    <input
                      type="range" min="0" max="100" step="5"
                      value={aaSplit.accumulation.equity}
                      onChange={(e) => {
                        const eq = Number(e.target.value);
                        const rem = 100 - eq;
                        const bd = Math.round(rem * 0.75);
                        const cs = rem - bd;
                        updateAaSplit({
                          ...aaSplit,
                          accumulation: { equity: eq, bond: bd, cash: cs },
                        });
                      }}
                      className="w-full h-1.5 bg-slate-200 dark:bg-slate-700 rounded-lg appearance-none cursor-pointer accent-primary-500"
                    />
                  </div>

                  {/* Bond slider */}
                  <div className="space-y-1">
                    <div className="flex justify-between text-xs font-bold">
                      <span className="text-indigo-600 dark:text-indigo-400">Bonds / Fixed Income:</span>
                      <span className="text-slate-900 dark:text-white">{aaSplit.accumulation.bond}%</span>
                    </div>
                    <input
                      type="range" min="0" max="100" step="5"
                      value={aaSplit.accumulation.bond}
                      onChange={(e) => {
                        const bd = Number(e.target.value);
                        const rem = 100 - bd;
                        const eq = Math.min(rem, aaSplit.accumulation.equity);
                        const cs = rem - eq;
                        updateAaSplit({
                          ...aaSplit,
                          accumulation: { equity: eq, bond: bd, cash: cs },
                        });
                      }}
                      className="w-full h-1.5 bg-slate-200 dark:bg-slate-700 rounded-lg appearance-none cursor-pointer accent-indigo-500"
                    />
                  </div>

                  {/* Cash slider */}
                  <div className="space-y-1">
                    <div className="flex justify-between text-xs font-bold">
                      <span className="text-amber-600 dark:text-amber-400">Cash / Short-Term:</span>
                      <span className="text-slate-900 dark:text-white">{aaSplit.accumulation.cash}%</span>
                    </div>
                    <input
                      type="range" min="0" max="100" step="5"
                      value={aaSplit.accumulation.cash}
                      onChange={(e) => {
                        const cs = Number(e.target.value);
                        const rem = 100 - cs;
                        const eq = Math.round(rem * 0.85);
                        const bd = rem - eq;
                        updateAaSplit({
                          ...aaSplit,
                          accumulation: { equity: eq, bond: bd, cash: cs },
                        });
                      }}
                      className="w-full h-1.5 bg-slate-200 dark:bg-slate-700 rounded-lg appearance-none cursor-pointer accent-amber-500"
                    />
                  </div>
                </div>
              </div>

              {/* CARD B: DECUMULATION PHASE (POST-RETIREMENT) */}
              <div className="p-4 bg-white dark:bg-slate-900 rounded-2xl border border-indigo-200 dark:border-indigo-900/50 space-y-3 shadow-xs">
                <div className="flex items-center justify-between pb-2 border-b border-slate-100 dark:border-slate-800">
                  <div className="flex items-center gap-2">
                    <Shield className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
                    <span className="font-extrabold text-xs text-slate-900 dark:text-white uppercase tracking-wider">
                      Decumulation Phase
                    </span>
                  </div>
                  <span className="text-xs font-black text-indigo-600 dark:text-indigo-400 bg-indigo-50 dark:bg-indigo-950 px-2 py-0.5 rounded-md">
                    +{calculateWeightedAssetReturn(aaSplit.decumulation, aaSplit.assetClassReturns)}% p.a.
                  </span>
                </div>

                {/* Stacked Visual Bar */}
                <div className="w-full h-3 bg-slate-100 dark:bg-slate-800 rounded-full overflow-hidden flex">
                  <div style={{ width: `${aaSplit.decumulation.equity}%` }} className="bg-primary-500 h-full transition-all" title={`Equities ${aaSplit.decumulation.equity}%`} />
                  <div style={{ width: `${aaSplit.decumulation.bond}%` }} className="bg-indigo-500 h-full transition-all" title={`Bonds ${aaSplit.decumulation.bond}%`} />
                  <div style={{ width: `${aaSplit.decumulation.cash}%` }} className="bg-amber-400 h-full transition-all" title={`Cash ${aaSplit.decumulation.cash}%`} />
                </div>

                {/* Sliders */}
                <div className="space-y-2.5 pt-1">
                  {/* Equity slider */}
                  <div className="space-y-1">
                    <div className="flex justify-between text-xs font-bold">
                      <span className="text-primary-600 dark:text-primary-400">Equities:</span>
                      <span className="text-slate-900 dark:text-white">{aaSplit.decumulation.equity}%</span>
                    </div>
                    <input
                      type="range" min="0" max="100" step="5"
                      value={aaSplit.decumulation.equity}
                      onChange={(e) => {
                        const eq = Number(e.target.value);
                        const rem = 100 - eq;
                        const bd = Math.round(rem * 0.80);
                        const cs = rem - bd;
                        updateAaSplit({
                          ...aaSplit,
                          decumulation: { equity: eq, bond: bd, cash: cs },
                        });
                      }}
                      className="w-full h-1.5 bg-slate-200 dark:bg-slate-700 rounded-lg appearance-none cursor-pointer accent-primary-500"
                    />
                  </div>

                  {/* Bond slider */}
                  <div className="space-y-1">
                    <div className="flex justify-between text-xs font-bold">
                      <span className="text-indigo-600 dark:text-indigo-400">Bonds / Fixed Income:</span>
                      <span className="text-slate-900 dark:text-white">{aaSplit.decumulation.bond}%</span>
                    </div>
                    <input
                      type="range" min="0" max="100" step="5"
                      value={aaSplit.decumulation.bond}
                      onChange={(e) => {
                        const bd = Number(e.target.value);
                        const rem = 100 - bd;
                        const eq = Math.min(rem, aaSplit.decumulation.equity);
                        const cs = rem - eq;
                        updateAaSplit({
                          ...aaSplit,
                          decumulation: { equity: eq, bond: bd, cash: cs },
                        });
                      }}
                      className="w-full h-1.5 bg-slate-200 dark:bg-slate-700 rounded-lg appearance-none cursor-pointer accent-indigo-500"
                    />
                  </div>

                  {/* Cash slider */}
                  <div className="space-y-1">
                    <div className="flex justify-between text-xs font-bold">
                      <span className="text-amber-600 dark:text-amber-400">Cash / Short-Term:</span>
                      <span className="text-slate-900 dark:text-white">{aaSplit.decumulation.cash}%</span>
                    </div>
                    <input
                      type="range" min="0" max="100" step="5"
                      value={aaSplit.decumulation.cash}
                      onChange={(e) => {
                        const cs = Number(e.target.value);
                        const rem = 100 - cs;
                        const eq = Math.round(rem * 0.50);
                        const bd = rem - eq;
                        updateAaSplit({
                          ...aaSplit,
                          decumulation: { equity: eq, bond: bd, cash: cs },
                        });
                      }}
                      className="w-full h-1.5 bg-slate-200 dark:bg-slate-700 rounded-lg appearance-none cursor-pointer accent-amber-500"
                    />
                  </div>
                </div>
              </div>

            </div>

            {/* Asset Class Baseline Yield Inputs */}
            <div className="p-3 bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 space-y-2">
              <span className="text-[11px] font-extrabold text-slate-800 dark:text-slate-200 block uppercase tracking-wider">
                Asset Class Return Rate Assumptions (% p.a.)
              </span>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="space-y-1">
                  <label className="text-[11px] font-bold text-slate-600 dark:text-slate-400">Equity Return:</label>
                  <div className="flex items-center gap-1">
                    <input
                      type="number" step="0.1" min="0" max="25"
                      value={returnDrafts.equityReturn ?? aaSplit.assetClassReturns.equityReturn}
                      onChange={(e) => {
                        const raw = e.target.value;
                        setReturnDrafts((prev) => ({ ...prev, equityReturn: raw }));
                        const num = Number(raw);
                        if (raw !== '' && Number.isFinite(num)) {
                          updateAaSplit({ ...aaSplit, assetClassReturns: { ...aaSplit.assetClassReturns, equityReturn: num } });
                        }
                      }}
                      onBlur={(e) => {
                        setReturnDrafts((prev) => { const next = { ...prev }; delete next.equityReturn; return next; });
                        const num = Number(e.target.value);
                        updateAaSplit({ ...aaSplit, assetClassReturns: { ...aaSplit.assetClassReturns, equityReturn: Math.max(0, Math.min(25, Number.isFinite(num) ? num : 0)) } });
                      }}
                      className="w-full px-2 py-1 bg-slate-50 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-lg text-xs font-bold text-slate-900 dark:text-white"
                    />
                    <span className="text-xs text-slate-400 font-bold">%</span>
                  </div>
                </div>

                <div className="space-y-1">
                  <label className="text-[11px] font-bold text-slate-600 dark:text-slate-400">Bond Return:</label>
                  <div className="flex items-center gap-1">
                    <input
                      type="number" step="0.1" min="0" max="25"
                      value={returnDrafts.bondReturn ?? aaSplit.assetClassReturns.bondReturn}
                      onChange={(e) => {
                        const raw = e.target.value;
                        setReturnDrafts((prev) => ({ ...prev, bondReturn: raw }));
                        const num = Number(raw);
                        if (raw !== '' && Number.isFinite(num)) {
                          updateAaSplit({ ...aaSplit, assetClassReturns: { ...aaSplit.assetClassReturns, bondReturn: num } });
                        }
                      }}
                      onBlur={(e) => {
                        setReturnDrafts((prev) => { const next = { ...prev }; delete next.bondReturn; return next; });
                        const num = Number(e.target.value);
                        updateAaSplit({ ...aaSplit, assetClassReturns: { ...aaSplit.assetClassReturns, bondReturn: Math.max(0, Math.min(25, Number.isFinite(num) ? num : 0)) } });
                      }}
                      className="w-full px-2 py-1 bg-slate-50 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-lg text-xs font-bold text-slate-900 dark:text-white"
                    />
                    <span className="text-xs text-slate-400 font-bold">%</span>
                  </div>
                </div>

                <div className="space-y-1">
                  <label className="text-[11px] font-bold text-slate-600 dark:text-slate-400">Cash Return:</label>
                  <div className="flex items-center gap-1">
                    <input
                      type="number" step="0.1" min="0" max="25"
                      value={returnDrafts.cashReturn ?? aaSplit.assetClassReturns.cashReturn}
                      onChange={(e) => {
                        const raw = e.target.value;
                        setReturnDrafts((prev) => ({ ...prev, cashReturn: raw }));
                        const num = Number(raw);
                        if (raw !== '' && Number.isFinite(num)) {
                          updateAaSplit({ ...aaSplit, assetClassReturns: { ...aaSplit.assetClassReturns, cashReturn: num } });
                        }
                      }}
                      onBlur={(e) => {
                        setReturnDrafts((prev) => { const next = { ...prev }; delete next.cashReturn; return next; });
                        const num = Number(e.target.value);
                        updateAaSplit({ ...aaSplit, assetClassReturns: { ...aaSplit.assetClassReturns, cashReturn: Math.max(0, Math.min(25, Number.isFinite(num) ? num : 0)) } });
                      }}
                      className="w-full px-2 py-1 bg-slate-50 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-lg text-xs font-bold text-slate-900 dark:text-white"
                    />
                    <span className="text-xs text-slate-400 font-bold">%</span>
                  </div>
                </div>
              </div>
            </div>

            {/* PER-POT GRANULAR ASSET ALLOCATION OVERRIDES */}
            <div className="pt-4 border-t border-slate-200 dark:border-slate-800 space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-indigo-50/60 dark:bg-indigo-950/30 p-3.5 rounded-2xl border border-indigo-200/60 dark:border-indigo-800/60">
                <div className="flex items-center gap-2.5">
                  <div className="p-2 rounded-xl bg-indigo-100 dark:bg-indigo-900/80 text-indigo-600 dark:text-indigo-300 shrink-0">
                    <Sliders className="w-4 h-4" />
                  </div>
                  <div>
                    <span className="text-xs font-extrabold text-slate-900 dark:text-slate-100 block">
                      Per-Pot Granular Asset Allocations (Pre & Post Retirement)
                    </span>
                    <span className="text-[11px] text-slate-500 dark:text-slate-400">
                      Customize stock/bond/cash ratios individually for Workplace Pension, SIPP, ISAs & GIA
                    </span>
                  </div>
                </div>

                <label className="relative inline-flex items-center cursor-pointer shrink-0">
                  <input
                    type="checkbox"
                    checked={Boolean(aaSplit.perPotAllocationsEnabled)}
                    onChange={(e) => updateAaSplit({ ...aaSplit, perPotAllocationsEnabled: e.target.checked })}
                    className="sr-only peer"
                  />
                  <div className="w-11 h-6 bg-slate-300 dark:bg-slate-700 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-slate-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-indigo-600"></div>
                </label>
              </div>

              {aaSplit.perPotAllocationsEnabled && (
                <div className="space-y-4 bg-slate-50 dark:bg-slate-900/50 p-4 rounded-2xl border border-slate-200/80 dark:border-slate-800">
                  {/* Presets Bar */}
                  <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-200 dark:border-slate-800">
                    <span className="text-[11px] font-bold text-slate-700 dark:text-slate-300 flex items-center gap-1.5">
                      <Sparkles className="w-3.5 h-3.5 text-indigo-500" />
                      Asset Location Presets:
                    </span>
                    <div className="flex flex-wrap gap-1.5">
                      <button
                        type="button"
                        onClick={() => {
                          const primaryPots = {
                            workplacePension: { accumulation: { equity: 80, bond: 20, cash: 0 }, decumulation: { equity: 40, bond: 50, cash: 10 } },
                            sipp: { accumulation: { equity: 100, bond: 0, cash: 0 }, decumulation: { equity: 100, bond: 0, cash: 0 } },
                            stocksAndSharesIsa: { accumulation: { equity: 100, bond: 0, cash: 0 }, decumulation: { equity: 100, bond: 0, cash: 0 } },
                            cashIsa: { accumulation: { equity: 0, bond: 0, cash: 100 }, decumulation: { equity: 0, bond: 0, cash: 100 } },
                            gia: { accumulation: { equity: 70, bond: 30, cash: 0 }, decumulation: { equity: 50, bond: 50, cash: 0 } },
                          };
                          updateAaSplit({
                            ...aaSplit,
                            perPotAllocationsEnabled: true,
                            primaryPots,
                            partnerPots: profile.isCouplePlanning ? primaryPots : undefined,
                          });
                        }}
                        className="text-[10px] font-bold px-2.5 py-1 rounded-lg bg-indigo-100 dark:bg-indigo-950 text-indigo-800 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800 hover:bg-indigo-200 transition-colors cursor-pointer"
                      >
                        ⚡ 100% Equity ISAs & SIPP (Tax Arbitrage)
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          const primaryPots = {
                            workplacePension: { accumulation: { equity: 80, bond: 15, cash: 5 }, decumulation: { equity: 40, bond: 40, cash: 20 } },
                            sipp: { accumulation: { equity: 90, bond: 10, cash: 0 }, decumulation: { equity: 60, bond: 30, cash: 10 } },
                            stocksAndSharesIsa: { accumulation: { equity: 100, bond: 0, cash: 0 }, decumulation: { equity: 90, bond: 10, cash: 0 } },
                            cashIsa: { accumulation: { equity: 0, bond: 0, cash: 100 }, decumulation: { equity: 0, bond: 0, cash: 100 } },
                            gia: { accumulation: { equity: 60, bond: 40, cash: 0 }, decumulation: { equity: 40, bond: 40, cash: 20 } },
                          };
                          updateAaSplit({
                            ...aaSplit,
                            perPotAllocationsEnabled: true,
                            primaryPots,
                            partnerPots: profile.isCouplePlanning ? primaryPots : undefined,
                          });
                        }}
                        className="text-[10px] font-bold px-2.5 py-1 rounded-lg bg-slate-200 dark:bg-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-300 transition-colors cursor-pointer"
                      >
                        🛡️ 3-Year Cash Buffer
                      </button>
                    </div>
                  </div>

                  {/* Account Types Cards */}
                  {[
                    { key: 'workplacePension', label: 'Workplace Pension', defaultAccum: { equity: 80, bond: 15, cash: 5 }, defaultDecum: { equity: 40, bond: 50, cash: 10 } },
                    { key: 'sipp', label: 'SIPP Pension', defaultAccum: { equity: 80, bond: 15, cash: 5 }, defaultDecum: { equity: 40, bond: 50, cash: 10 } },
                    { key: 'stocksAndSharesIsa', label: 'Stocks & Shares ISA', defaultAccum: { equity: 100, bond: 0, cash: 0 }, defaultDecum: { equity: 100, bond: 0, cash: 0 } },
                    { key: 'cashIsa', label: 'Cash ISA', defaultAccum: { equity: 0, bond: 0, cash: 100 }, defaultDecum: { equity: 0, bond: 0, cash: 100 } },
                    { key: 'gia', label: 'General Investment Account (GIA)', defaultAccum: { equity: 70, bond: 25, cash: 5 }, defaultDecum: { equity: 50, bond: 40, cash: 10 } },
                  ].map((pot) => {
                    const potKey = pot.key as keyof PerPersonPotAllocations;
                    const primaryConfig = aaSplit.primaryPots?.[potKey];
                    const accum = primaryConfig?.accumulation || aaSplit.accumulation || pot.defaultAccum;
                    const decum = primaryConfig?.decumulation || aaSplit.decumulation || pot.defaultDecum;

                    const accumReturn = calculateWeightedAssetReturn(accum, aaSplit.assetClassReturns);
                    const decumReturn = calculateWeightedAssetReturn(decum, aaSplit.assetClassReturns);

                    const updatePotPhase = (phase: 'accumulation' | 'decumulation', updatedAlloc: { equity: number; bond: number; cash: number }) => {
                      const currentPrimaryPots = aaSplit.primaryPots || {};
                      const currentPotObj = currentPrimaryPots[potKey] || {};
                      const newPrimaryPots = {
                        ...currentPrimaryPots,
                        [potKey]: {
                          ...currentPotObj,
                          [phase]: updatedAlloc,
                        },
                      };
                      updateAaSplit({
                        ...aaSplit,
                        primaryPots: newPrimaryPots,
                      });
                    };

                    return (
                      <div key={pot.key} className="bg-white dark:bg-slate-900 rounded-xl p-3.5 border border-slate-200 dark:border-slate-800 space-y-3">
                        <div className="flex items-center justify-between">
                          <span className="font-extrabold text-xs text-slate-900 dark:text-slate-100 flex items-center gap-2">
                            <Building2 className="w-3.5 h-3.5 text-indigo-500" />
                            {pot.label}
                          </span>
                          <div className="flex items-center gap-2 text-[11px] font-bold">
                            <span className="text-primary-600 dark:text-primary-400 bg-primary-50 dark:bg-primary-950 px-2 py-0.5 rounded-md">
                              Pre: +{accumReturn}% p.a.
                            </span>
                            <span className="text-indigo-600 dark:text-indigo-400 bg-indigo-50 dark:bg-indigo-950 px-2 py-0.5 rounded-md">
                              Post: +{decumReturn}% p.a.
                            </span>
                          </div>
                        </div>

                        <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-1">
                          {/* Pre-Retirement (Accumulation) */}
                          <div className="p-3 bg-slate-50 dark:bg-slate-800/60 rounded-xl border border-slate-200/80 dark:border-slate-800 space-y-2">
                            <div className="flex items-center justify-between text-[11px] font-extrabold text-slate-700 dark:text-slate-300">
                              <span>Pre-Retirement (Accumulation)</span>
                              <span className="text-primary-600 dark:text-primary-400">{accum.equity}% Eq / {accum.bond}% Bd / {accum.cash}% Cs</span>
                            </div>
                            <div className="w-full h-2 bg-slate-200 dark:bg-slate-700 rounded-full overflow-hidden flex">
                              <div style={{ width: `${accum.equity}%` }} className="bg-primary-500 h-full" />
                              <div style={{ width: `${accum.bond}%` }} className="bg-indigo-500 h-full" />
                              <div style={{ width: `${accum.cash}%` }} className="bg-amber-400 h-full" />
                            </div>
                            <div className="space-y-1.5 pt-1">
                              <div className="flex items-center justify-between text-[10px] font-bold text-slate-600 dark:text-slate-400">
                                <span>Equity: {accum.equity}%</span>
                                <input
                                  type="range" min="0" max="100" step="5"
                                  value={accum.equity}
                                  onChange={(e) => {
                                    const eq = Number(e.target.value);
                                    const rem = 100 - eq;
                                    const bd = Math.round(rem * 0.80);
                                    const cs = rem - bd;
                                    updatePotPhase('accumulation', { equity: eq, bond: bd, cash: cs });
                                  }}
                                  className="w-28 h-1 bg-slate-200 dark:bg-slate-700 rounded-lg appearance-none cursor-pointer accent-primary-500"
                                />
                              </div>
                              <div className="flex items-center justify-between text-[10px] font-bold text-slate-600 dark:text-slate-400">
                                <span>Bonds: {accum.bond}%</span>
                                <input
                                  type="range" min="0" max="100" step="5"
                                  value={accum.bond}
                                  onChange={(e) => {
                                    const bd = Number(e.target.value);
                                    const rem = 100 - bd;
                                    const eq = Math.min(rem, accum.equity);
                                    const cs = rem - eq;
                                    updatePotPhase('accumulation', { equity: eq, bond: bd, cash: cs });
                                  }}
                                  className="w-28 h-1 bg-slate-200 dark:bg-slate-700 rounded-lg appearance-none cursor-pointer accent-indigo-500"
                                />
                              </div>
                            </div>
                          </div>

                          {/* Post-Retirement (Decumulation) */}
                          <div className="p-3 bg-slate-50 dark:bg-slate-800/60 rounded-xl border border-slate-200/80 dark:border-slate-800 space-y-2">
                            <div className="flex items-center justify-between text-[11px] font-extrabold text-slate-700 dark:text-slate-300">
                              <span>Post-Retirement (Decumulation)</span>
                              <span className="text-indigo-600 dark:text-indigo-400">{decum.equity}% Eq / {decum.bond}% Bd / {decum.cash}% Cs</span>
                            </div>
                            <div className="w-full h-2 bg-slate-200 dark:bg-slate-700 rounded-full overflow-hidden flex">
                              <div style={{ width: `${decum.equity}%` }} className="bg-primary-500 h-full" />
                              <div style={{ width: `${decum.bond}%` }} className="bg-indigo-500 h-full" />
                              <div style={{ width: `${decum.cash}%` }} className="bg-amber-400 h-full" />
                            </div>
                            <div className="space-y-1.5 pt-1">
                              <div className="flex items-center justify-between text-[10px] font-bold text-slate-600 dark:text-slate-400">
                                <span>Equity: {decum.equity}%</span>
                                <input
                                  type="range" min="0" max="100" step="5"
                                  value={decum.equity}
                                  onChange={(e) => {
                                    const eq = Number(e.target.value);
                                    const rem = 100 - eq;
                                    const bd = Math.round(rem * 0.80);
                                    const cs = rem - bd;
                                    updatePotPhase('decumulation', { equity: eq, bond: bd, cash: cs });
                                  }}
                                  className="w-28 h-1 bg-slate-200 dark:bg-slate-700 rounded-lg appearance-none cursor-pointer accent-primary-500"
                                />
                              </div>
                              <div className="flex items-center justify-between text-[10px] font-bold text-slate-600 dark:text-slate-400">
                                <span>Bonds: {decum.bond}%</span>
                                <input
                                  type="range" min="0" max="100" step="5"
                                  value={decum.bond}
                                  onChange={(e) => {
                                    const bd = Number(e.target.value);
                                    const rem = 100 - bd;
                                    const eq = Math.min(rem, decum.equity);
                                    const cs = rem - eq;
                                    updatePotPhase('decumulation', { equity: eq, bond: bd, cash: cs });
                                  }}
                                  className="w-28 h-1 bg-slate-200 dark:bg-slate-700 rounded-lg appearance-none cursor-pointer accent-indigo-500"
                                />
                              </div>
                            </div>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

          </div>
        )}

      </div>

    </div>
  );
};
