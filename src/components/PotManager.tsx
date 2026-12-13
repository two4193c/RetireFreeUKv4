import React, { useState } from 'react';
import { UserProfile, InvestmentPots, InvestmentPotType, PotSubAccount, UKTaxResult } from '../types';
import { POT_TYPE_TO_BALANCE_FIELD, syncPotTotalsFromSubAccounts } from '../utils/defaultData';
import {
  Landmark,
  PiggyBank,
  Coins,
  User,
  Heart,
  Users,
  ArrowRight,
  Briefcase,
  Plus,
  Trash2,
  Combine,
} from 'lucide-react';

interface PotManagerProps {
  isStudioMode?: boolean;
  profile: UserProfile;
  pots: InvestmentPots;
  onChange: (updatedPots: InvestmentPots) => void;
  taxResult?: UKTaxResult;
  partnerPots?: InvestmentPots;
  onPartnerPotsChange?: (updatedPartnerPots: InvestmentPots) => void;
  onProfileChange?: (updatedProfile: UserProfile) => void;
}

export const PotManager: React.FC<PotManagerProps> = ({
  isStudioMode,
  profile,
  pots,
  onChange,
  partnerPots,
  onPartnerPotsChange,
  onProfileChange,
}) => {
  const [activePerson, setActivePerson] = useState<'primary' | 'partner'>('primary');
  const [activeTab, setActiveTab] = useState<'pension' | 'isa' | 'cash_gia'>('pension');

  const isCouple = Boolean(profile.isCouplePlanning);

  // Fallback partner pots structure
  const fallbackPartnerPots: InvestmentPots = partnerPots || profile.partnerPots || {
    workplacePensionBalance: profile.partnerWorkplacePensionBalance ?? 0,
    workplacePensionMonthlyEmployee: 0,
    workplacePensionMonthlyEmployeeType: 'percent',
    employerMatchPercentage: 0,
    sippBalance: profile.partnerSippBalance ?? 0,
    sippMonthlyContribution: 0,
    stocksAndSharesIsaBalance: profile.partnerIsaBalance ?? 0,
    stocksAndSharesIsaMonthlyContribution: 0,
    cashIsaBalance: 0,
    cashIsaMonthlyContribution: 0,
    lisaBalance: 0,
    lisaMonthlyContribution: 0,
    giaBalance: 0,
    giaMonthlyContribution: 0,
    cashSavingsBalance: 0,
    cashSavingsMonthlyContribution: 0,
  };

  // Currently viewed pots based on active person
  const currentPots = activePerson === 'partner' ? fallbackPartnerPots : pots;

  const commitPots = (newPots: InvestmentPots) => {
    if (activePerson === 'partner') {
      if (onPartnerPotsChange) {
        onPartnerPotsChange(newPots);
      } else if (onProfileChange) {
        onProfileChange({
          ...profile,
          partnerPots: newPots,
          partnerWorkplacePensionBalance: newPots.workplacePensionBalance,
          partnerSippBalance: newPots.sippBalance,
          partnerIsaBalance: newPots.stocksAndSharesIsaBalance,
        });
      }
    } else {
      onChange(newPots);
    }
  };

  const updateField = (field: keyof InvestmentPots, value: unknown) => {
    commitPots({
      ...currentPots,
      [field]: value,
    });
  };

  // Multi-pot sub-account helpers
  const getSubAccountsForType = (potType: InvestmentPotType): PotSubAccount[] =>
    (currentPots.subAccounts || []).filter((s) => s.potType === potType);

  const handleAddSubAccount = (potType: InvestmentPotType, defaultItemName: string) => {
    const existingAll = currentPots.subAccounts || [];
    const existingForType = existingAll.filter((s) => s.potType === potType);
    const balField = POT_TYPE_TO_BALANCE_FIELD[potType];
    const currentAggregate = Number(currentPots[balField] ?? 0) || 0;
    const nowId = `${potType}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;

    let nextSubs: PotSubAccount[];
    if (existingForType.length === 0) {
      nextSubs = [
        ...existingAll,
        {
          id: `${nowId}_1`,
          potType,
          name: `${defaultItemName} 1`,
          balance: currentAggregate,
        },
        {
          id: `${nowId}_2`,
          potType,
          name: `${defaultItemName} 2`,
          balance: 0,
        },
      ];
    } else {
      nextSubs = [
        ...existingAll,
        {
          id: nowId,
          potType,
          name: `${defaultItemName} ${existingForType.length + 1}`,
          balance: 0,
        },
      ];
    }

    commitPots(syncPotTotalsFromSubAccounts({ ...currentPots, subAccounts: nextSubs }));
  };

  const handleUpdateSubAccount = (id: string, patch: Partial<Pick<PotSubAccount, 'name' | 'balance'>>) => {
    const nextSubs = (currentPots.subAccounts || []).map((s) =>
      s.id === id ? { ...s, ...patch } : s
    );
    commitPots(syncPotTotalsFromSubAccounts({ ...currentPots, subAccounts: nextSubs }));
  };

  const handleRemoveSubAccount = (potType: InvestmentPotType, id: string) => {
    const existingAll = currentPots.subAccounts || [];
    const remainingAll = existingAll.filter((s) => s.id !== id);
    const remainingForType = remainingAll.filter((s) => s.potType === potType);
    const balField = POT_TYPE_TO_BALANCE_FIELD[potType];

    const updatedBase: InvestmentPots = {
      ...currentPots,
      ...(remainingForType.length === 0 ? { [balField]: 0 } : {}),
      subAccounts: remainingAll.length > 0 ? remainingAll : undefined,
    };
    commitPots(syncPotTotalsFromSubAccounts(updatedBase));
  };

  const handleMergeSubAccounts = (potType: InvestmentPotType) => {
    const existingAll = currentPots.subAccounts || [];
    const forType = existingAll.filter((s) => s.potType === potType);
    const mergedSum = forType.reduce((acc, s) => acc + (Number(s.balance) || 0), 0);
    const clampedSum = potType === 'premium_bonds' ? Math.min(50000, mergedSum) : mergedSum;
    const remainingAll = existingAll.filter((s) => s.potType !== potType);
    const balField = POT_TYPE_TO_BALANCE_FIELD[potType];

    commitPots(
      syncPotTotalsFromSubAccounts({
        ...currentPots,
        [balField]: clampedSum,
        subAccounts: remainingAll.length > 0 ? remainingAll : undefined,
      })
    );
  };

  // Primary Pot Balances
  const primaryPensionBal = pots.workplacePensionBalance + pots.sippBalance;
  const primaryIsaBal = pots.stocksAndSharesIsaBalance + pots.cashIsaBalance + pots.lisaBalance;
  const primaryCashGiaBal = pots.giaBalance + pots.cashSavingsBalance + (pots.premiumBondsBalance ?? 0);
  const primaryTotalBal = primaryPensionBal + primaryIsaBal + primaryCashGiaBal;

  // Partner Pot Balances
  const partnerPensionBal = fallbackPartnerPots.workplacePensionBalance + fallbackPartnerPots.sippBalance;
  const partnerIsaBal = fallbackPartnerPots.stocksAndSharesIsaBalance + fallbackPartnerPots.cashIsaBalance + fallbackPartnerPots.lisaBalance;
  const partnerCashGiaBal = fallbackPartnerPots.giaBalance + fallbackPartnerPots.cashSavingsBalance + (fallbackPartnerPots.premiumBondsBalance ?? 0);
  const partnerTotalBal = partnerPensionBal + partnerIsaBal + partnerCashGiaBal;

  // Combined Totals
  const combinedTotalBal = isCouple ? primaryTotalBal + partnerTotalBal : primaryTotalBal;

  // Currently viewed person stats (for tabs)
  const totalPensionBalance = currentPots.workplacePensionBalance + currentPots.sippBalance;
  const totalIsaBalance = currentPots.stocksAndSharesIsaBalance + currentPots.cashIsaBalance + currentPots.lisaBalance;
  const totalCashGiaBalance = currentPots.giaBalance + currentPots.cashSavingsBalance + (currentPots.premiumBondsBalance ?? 0);

  const renderMultiAccountControls = (
    potType: InvestmentPotType,
    defaultItemName: string,
    addButtonLabel: string,
    placeholderHint: string
  ) => {
    const subs = getSubAccountsForType(potType);
    if (subs.length === 0) {
      return (
        <button
          type="button"
          onClick={() => handleAddSubAccount(potType, defaultItemName)}
          className="w-full flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-xl border border-dashed border-slate-300 dark:border-slate-600 text-[11px] font-bold text-indigo-600 dark:text-indigo-400 hover:bg-indigo-50/70 dark:hover:bg-indigo-950/40 hover:border-indigo-400 transition-colors cursor-pointer"
        >
          <Plus className="w-3.5 h-3.5 shrink-0" />
          <span>{addButtonLabel}</span>
        </button>
      );
    }

    const rawSum = subs.reduce((acc, s) => acc + (Number(s.balance) || 0), 0);
    const isPbOverCap = potType === 'premium_bonds' && rawSum > 50000;
    const effectiveSum = potType === 'premium_bonds' ? Math.min(50000, rawSum) : rawSum;

    return (
      <div className="space-y-2.5">
        <div className="flex items-center justify-between gap-2 bg-white/80 dark:bg-slate-900/70 px-2.5 py-1.5 rounded-xl border border-slate-200/80 dark:border-slate-700/80">
          <span className="text-[11px] font-bold text-slate-600 dark:text-slate-300">
            Combined ({subs.length} {subs.length === 1 ? 'account' : 'accounts'}):{' '}
            <span className="font-extrabold text-slate-900 dark:text-white">
              £{effectiveSum.toLocaleString()}
            </span>
          </span>
          <button
            type="button"
            onClick={() => handleMergeSubAccounts(potType)}
            title="Merge sub-accounts back into a single combined balance"
            className="inline-flex items-center gap-1 text-[10px] font-bold text-slate-500 dark:text-slate-400 hover:text-indigo-600 dark:hover:text-indigo-400 cursor-pointer"
          >
            <Combine className="w-3 h-3" />
            <span>Merge</span>
          </button>
        </div>

        <div className="space-y-2">
          {subs.map((sub, idx) => (
            <div
              key={sub.id}
              className="grid grid-cols-12 gap-2 items-center bg-white dark:bg-slate-900 p-2 rounded-xl border border-slate-200 dark:border-slate-700"
            >
              <div className="col-span-6 sm:col-span-7">
                <input
                  type="text"
                  aria-label={`${defaultItemName} ${idx + 1} name`}
                  value={sub.name}
                  onChange={(e) => handleUpdateSubAccount(sub.id, { name: e.target.value })}
                  placeholder={placeholderHint}
                  className="w-full px-2.5 py-1.5 bg-slate-50 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700 rounded-lg text-xs font-semibold text-slate-800 dark:text-slate-100 focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500"
                />
              </div>
              <div className="col-span-5 sm:col-span-4 relative">
                <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-[11px] font-bold text-slate-400 pointer-events-none">
                  £
                </span>
                <input
                  type="number"
                  min={0}
                  aria-label={`${defaultItemName} ${idx + 1} balance`}
                  value={sub.balance ?? ''}
                  onFocus={(e) => {
                    if (e.target.value === '0') e.target.select();
                  }}
                  onWheel={(e) => e.currentTarget.blur()}
                  onChange={(e) =>
                    handleUpdateSubAccount(sub.id, {
                      balance: e.target.value === '' ? 0 : Math.max(0, Number(e.target.value)),
                    })
                  }
                  placeholder="0"
                  className="w-full pl-6 pr-2 py-1.5 bg-slate-50 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700 rounded-lg text-xs font-bold text-slate-800 dark:text-slate-100 focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500"
                />
              </div>
              <div className="col-span-1 flex justify-end">
                <button
                  type="button"
                  aria-label={`Remove ${sub.name}`}
                  onClick={() => handleRemoveSubAccount(potType, sub.id)}
                  className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40 transition-colors cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          ))}
        </div>

        {isPbOverCap && (
          <p className="text-[10px] font-semibold text-amber-700 dark:text-amber-400">
            Combined holdings (£{rawSum.toLocaleString()}) exceed the £50,000/person NS&amp;I limit; capped at £50,000.
          </p>
        )}

        <button
          type="button"
          onClick={() => handleAddSubAccount(potType, defaultItemName)}
          className="w-full flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-xl border border-dashed border-indigo-300 dark:border-indigo-700 text-[11px] font-bold text-indigo-600 dark:text-indigo-400 hover:bg-indigo-50/70 dark:hover:bg-indigo-950/40 transition-colors cursor-pointer"
        >
          <Plus className="w-3.5 h-3.5 shrink-0" />
          <span>{addButtonLabel}</span>
        </button>
      </div>
    );
  };

  return (
    <div className="bg-white dark:bg-slate-900 rounded-3xl p-4 sm:p-6 shadow-xs border border-slate-200 dark:border-slate-800 space-y-6 transition-colors">
      
      {/* Header & Title */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 sm:gap-4 pb-4 border-b border-slate-100 dark:border-slate-800">
        <div>
          <h2 className="font-bold text-slate-800 dark:text-slate-100 text-base flex items-center gap-2">
            <Coins className="w-5 h-5 text-primary-600 dark:text-primary-400 shrink-0" />
            <span>Investment Pots Balance</span>
          </h2>
          {!isStudioMode && (
            <p className="text-xs text-slate-400 dark:text-slate-500 mt-0.5">
              {isCouple 
                ? 'Enter starting balances for household pension, ISA, and investment accounts (add multiple accounts per wrapper if needed)'
                : 'Enter current starting balances for your UK pension and investment tax shelters (add multiple accounts per wrapper if needed)'}
            </p>
          )}
        </div>

        {/* Quick Person Switcher */}
        {isCouple && (
          <div className="flex items-center gap-1.5 sm:gap-2 bg-slate-100 dark:bg-slate-800/80 p-1 rounded-2xl border border-slate-200 dark:border-slate-700 self-start sm:self-auto max-w-full overflow-x-auto">
            {!isStudioMode && <span className="text-[11px] font-bold text-slate-500 dark:text-slate-400 pl-2 shrink-0">Editing:</span>}
            <button
              type="button"
              onClick={() => setActivePerson('primary')}
              className={`flex items-center gap-1.5 px-3 py-1.5 font-bold text-xs rounded-xl transition-all cursor-pointer shrink-0 ${
                activePerson === 'primary'
                  ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs border border-slate-200 dark:border-slate-700'
                  : 'text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200'
              }`}
            >
              <User className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400 shrink-0" />
              <span className="truncate max-w-[100px] sm:max-w-none">{isStudioMode ? "P1" : (profile?.name || 'Primary')}</span>
            </button>
            <button
              type="button"
              onClick={() => setActivePerson('partner')}
              className={`flex items-center gap-1.5 px-3 py-1.5 font-bold text-xs rounded-xl transition-all cursor-pointer shrink-0 ${
                activePerson === 'partner'
                  ? 'bg-rose-500 text-white shadow-xs font-extrabold'
                  : 'text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200'
              }`}
            >
              <Heart className={`w-3.5 h-3.5 shrink-0 ${activePerson === 'partner' ? 'fill-white' : 'text-rose-500 fill-rose-500'}`} />
              <span className="truncate max-w-[100px] sm:max-w-none">{isStudioMode ? "P2" : (profile?.partnerName || 'Partner')}</span>
            </button>
          </div>
        )}
      </div>

      {/* PORTFOLIO SUMMARY CARDS: COMBINED, PRIMARY, & PARTNER */}
      {isCouple ? (
        <div className={`grid grid-cols-1 gap-3 sm:gap-4 ${isStudioMode ? "" : "md:grid-cols-3"}`}>
          {/* Card 1: Household Portfolio */}
          <div className="p-3.5 sm:p-4 rounded-2xl bg-primary-50/80 dark:bg-slate-950 text-slate-900 dark:text-white border border-primary-200 dark:border-slate-800 shadow-md space-y-2 relative overflow-hidden transition-colors">
            <div className="flex items-center justify-between gap-2 text-xs">
              <span className="font-bold text-slate-700 dark:text-slate-300 flex items-center gap-1.5 uppercase tracking-wider text-[10px] min-w-0">
                <Users className="w-3.5 h-3.5 text-primary-600 dark:text-primary-400 shrink-0" />
                <span className="truncate">Household Starting Balance</span>
              </span>
              <span className="bg-primary-100 dark:bg-primary-500/20 text-primary-800 dark:text-primary-300 border border-primary-300 dark:border-primary-500/30 text-[10px] font-bold px-2 py-0.5 rounded-full shrink-0">
                Joint Total
              </span>
            </div>
            <div>
              <div className="text-xl sm:text-2xl font-black text-slate-900 dark:text-white">
                £{(combinedTotalBal || 0).toLocaleString()}
              </div>
            </div>
            <div className="pt-2 border-t border-primary-200/60 dark:border-slate-800 grid grid-cols-3 gap-1 text-[10px] sm:text-xs text-slate-600 dark:text-slate-400 font-medium">
              <div className="truncate">Pensions: <span className="font-bold text-slate-800 dark:text-slate-200">£{(primaryPensionBal + partnerPensionBal || 0).toLocaleString()}</span></div>
              <div className="truncate text-center">ISAs: <span className="font-bold text-slate-800 dark:text-slate-200">£{(primaryIsaBal + partnerIsaBal || 0).toLocaleString()}</span></div>
              <div className="truncate text-right">Cash/GIA: <span className="font-bold text-slate-800 dark:text-slate-200">£{(primaryCashGiaBal + partnerCashGiaBal || 0).toLocaleString()}</span></div>
            </div>
          </div>

          {/* Card 2: Primary Portfolio */}
          <div
            role="button"
            tabIndex={0}
            aria-pressed={activePerson === 'primary'}
            aria-label="Edit primary portfolio"
            onClick={() => setActivePerson('primary')}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                setActivePerson('primary');
              }
            }}
            className={`p-3.5 sm:p-4 rounded-2xl transition-all cursor-pointer border space-y-2 relative focus:outline-none focus:ring-2 focus:ring-indigo-500/50 ${
              activePerson === 'primary'
                ? 'bg-indigo-50/90 dark:bg-indigo-950/40 border-indigo-300 dark:border-indigo-700 ring-2 ring-indigo-500/30 shadow-xs'
                : 'bg-slate-50/80 dark:bg-slate-800/40 border-slate-200 dark:border-slate-700 hover:border-indigo-300'
            }`}
          >
            <div className="flex items-center justify-between gap-2 text-xs">
              <span className="font-bold text-slate-700 dark:text-slate-300 flex items-center gap-1.5 min-w-0">
                <User className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400 shrink-0" />
                <span className="truncate">{profile?.name || 'Primary Portfolio'}</span>
              </span>
              {activePerson === 'primary' ? (
                <span className="bg-indigo-600 text-white text-[10px] font-bold px-2 py-0.5 rounded-full shrink-0">
                  Editing Now
                </span>
              ) : (
                <span className="text-[10px] text-indigo-600 dark:text-indigo-400 font-semibold hover:underline flex items-center gap-0.5 shrink-0">
                  Edit <ArrowRight className="w-2.5 h-2.5" />
                </span>
              )}
            </div>
            <div>
              <div className="text-xl font-extrabold text-slate-900 dark:text-white">
                £{(primaryTotalBal || 0).toLocaleString()}
              </div>
            </div>
            <div className="pt-2 border-t border-slate-200 dark:border-slate-700/80 grid grid-cols-3 gap-1 text-[10px] text-slate-500 dark:text-slate-400">
              <div className="truncate">Pension: <span className="font-semibold text-slate-700 dark:text-slate-300">£{(primaryPensionBal || 0).toLocaleString()}</span></div>
              <div className="truncate text-center">ISA: <span className="font-semibold text-slate-700 dark:text-slate-300">£{(primaryIsaBal || 0).toLocaleString()}</span></div>
              <div className="truncate text-right">Cash/GIA: <span className="font-semibold text-slate-700 dark:text-slate-300">£{(primaryCashGiaBal || 0).toLocaleString()}</span></div>
            </div>
          </div>

          {/* Card 3: Partner Portfolio */}
          <div
            role="button"
            tabIndex={0}
            aria-pressed={activePerson === 'partner'}
            aria-label="Edit partner portfolio"
            onClick={() => setActivePerson('partner')}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                setActivePerson('partner');
              }
            }}
            className={`p-3.5 sm:p-4 rounded-2xl transition-all cursor-pointer border space-y-2 relative focus:outline-none focus:ring-2 focus:ring-rose-500/50 ${
              activePerson === 'partner'
                ? 'bg-rose-50/90 dark:bg-rose-950/40 border-rose-300 dark:border-rose-700 ring-2 ring-rose-500/30 shadow-xs'
                : 'bg-slate-50/80 dark:bg-slate-800/40 border-slate-200 dark:border-slate-700 hover:border-rose-300'
            }`}
          >
            <div className="flex items-center justify-between gap-2 text-xs">
              <span className="font-bold text-slate-700 dark:text-slate-300 flex items-center gap-1.5 min-w-0">
                <Heart className="w-3.5 h-3.5 text-rose-500 fill-rose-500 shrink-0" />
                <span className="truncate">{profile?.partnerName || 'Partner Portfolio'}</span>
              </span>
              {activePerson === 'partner' ? (
                <span className="bg-rose-600 text-white text-[10px] font-bold px-2 py-0.5 rounded-full shrink-0">
                  Editing Now
                </span>
              ) : (
                <span className="text-[10px] text-rose-600 dark:text-rose-400 font-semibold hover:underline flex items-center gap-0.5 shrink-0">
                  Edit <ArrowRight className="w-2.5 h-2.5" />
                </span>
              )}
            </div>
            <div>
              <div className="text-xl font-extrabold text-slate-900 dark:text-white">
                £{(partnerTotalBal || 0).toLocaleString()}
              </div>
            </div>
            <div className="pt-2 border-t border-slate-200 dark:border-slate-700/80 grid grid-cols-3 gap-1 text-[10px] text-slate-500 dark:text-slate-400">
              <div className="truncate">Pension: <span className="font-semibold text-slate-700 dark:text-slate-300">£{(partnerPensionBal || 0).toLocaleString()}</span></div>
              <div className="truncate text-center">ISA: <span className="font-semibold text-slate-700 dark:text-slate-300">£{(partnerIsaBal || 0).toLocaleString()}</span></div>
              <div className="truncate text-right">Cash/GIA: <span className="font-semibold text-slate-700 dark:text-slate-300">£{(partnerCashGiaBal || 0).toLocaleString()}</span></div>
            </div>
          </div>
        </div>
      ) : (
        /* Single User Portfolio Summary Bar */
        <div className={`grid grid-cols-1 gap-3 bg-slate-50 dark:bg-slate-800/50 p-3.5 sm:p-4 rounded-2xl border border-slate-200/80 dark:border-slate-700/80 ${isStudioMode ? "" : "sm:grid-cols-3"}`}>
          <div>
            <div className="text-[10px] font-bold text-slate-400 dark:text-slate-500 uppercase tracking-wider">Total Portfolio Balance</div>
            <div className="text-xl font-black text-slate-900 dark:text-white">
              £{(primaryTotalBal || 0).toLocaleString()}
            </div>
          </div>
          <div>
            <div className="text-[10px] font-bold text-slate-400 dark:text-slate-500 uppercase tracking-wider">Pension Pots Total</div>
            <div className="text-lg font-extrabold text-indigo-600 dark:text-indigo-400">
              £{(primaryPensionBal || 0).toLocaleString()}
            </div>
          </div>
          <div>
            <div className="text-[10px] font-bold text-slate-400 dark:text-slate-500 uppercase tracking-wider">ISA & Cash Total</div>
            <div className="text-lg font-extrabold text-teal-600 dark:text-teal-400">
              £{(primaryIsaBal + primaryCashGiaBal || 0).toLocaleString()}
            </div>
          </div>
        </div>
      )}

      {!isStudioMode && (
      <div className="tab-nav-wrapper">
        {/* Pot Category Tabs */}
      <div className="w-full overflow-x-auto pb-1 no-scrollbar">
        <div className="flex items-center gap-1.5 sm:gap-2 bg-slate-100 dark:bg-slate-800 p-1 rounded-2xl border border-slate-200/50 dark:border-slate-700/50 w-max min-w-full">
          <button
            type="button"
            onClick={() => setActiveTab('pension')}
            className={`flex items-center gap-1.5 sm:gap-2 px-3 sm:px-4 py-2 font-bold text-xs rounded-xl transition-all cursor-pointer shrink-0 ${
              activeTab === 'pension'
                ? 'bg-slate-900 dark:bg-primary-600 text-white shadow-xs'
                : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            <Landmark className="w-3.5 h-3.5 sm:w-4 sm:h-4 shrink-0" />
            <span>Workplace & SIPP Balances</span>
            <span className={`font-bold text-[10px] px-2 py-0.5 rounded-md shrink-0 ${activeTab === 'pension' ? 'bg-primary-500 dark:bg-primary-950 text-slate-950 dark:text-primary-200' : 'bg-slate-200 dark:bg-slate-700 text-slate-700 dark:text-slate-300'}`}>
              £{(totalPensionBalance || 0).toLocaleString()}
            </span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('isa')}
            className={`flex items-center gap-1.5 sm:gap-2 px-3 sm:px-4 py-2 font-bold text-xs rounded-xl transition-all cursor-pointer shrink-0 ${
              activeTab === 'isa'
                ? 'bg-slate-900 dark:bg-indigo-600 text-white shadow-xs'
                : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            <PiggyBank className="w-3.5 h-3.5 sm:w-4 sm:h-4 shrink-0" />
            <span>Tax-Free ISA Balances</span>
            <span className={`font-bold text-[10px] px-2 py-0.5 rounded-md shrink-0 ${activeTab === 'isa' ? 'bg-indigo-500 dark:bg-indigo-950 text-white dark:text-indigo-200' : 'bg-slate-200 dark:bg-slate-700 text-slate-700 dark:text-slate-300'}`}>
              £{(totalIsaBalance || 0).toLocaleString()}
            </span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('cash_gia')}
            className={`flex items-center gap-1.5 sm:gap-2 px-3 sm:px-4 py-2 font-bold text-xs rounded-xl transition-all cursor-pointer shrink-0 ${
              activeTab === 'cash_gia'
                ? 'bg-slate-900 dark:bg-amber-600 text-white shadow-xs'
                : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            <Coins className="w-3.5 h-3.5 sm:w-4 sm:h-4 shrink-0" />
            <span>Cash, Premium Bonds &amp; GIA</span>
            <span className={`font-bold text-[10px] px-2 py-0.5 rounded-md shrink-0 ${activeTab === 'cash_gia' ? 'bg-amber-500 dark:bg-amber-950 text-slate-950 dark:text-amber-200' : 'bg-slate-200 dark:bg-slate-700 text-slate-700 dark:text-slate-300'}`}>
              £{(totalCashGiaBalance || 0).toLocaleString()}
            </span>
          </button>
        </div>
      </div>
      </div>
    )}
      {/* TAB CONTENT: PENSIONS */}
      {(isStudioMode || activeTab === 'pension') && (
        <div className="space-y-4 pt-1">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 sm:gap-5">
            {/* Workplace Pension Balance */}
            <div className="p-4 sm:p-5 bg-slate-50/80 dark:bg-slate-800/50 rounded-2xl border border-slate-200 dark:border-slate-700 space-y-3">
              <div className="flex items-center justify-between">
                <span className="font-bold text-xs text-slate-800 dark:text-slate-100 flex items-center gap-2">
                  <Briefcase className="w-4 h-4 text-indigo-600 dark:text-indigo-400 shrink-0" />
                  Workplace Pension Starting Balance
                </span>
              </div>

              {getSubAccountsForType('workplace_pension').length === 0 && (
                <div>
                  <label htmlFor="pot-workplace-pension-balance" className="text-[11px] font-bold text-slate-600 dark:text-slate-300">Starting Balance (£)</label>
                  <input
                    id="pot-workplace-pension-balance"
                    type="number"
                    value={currentPots.workplacePensionBalance ?? ''}
                    onFocus={(e) => { if (e.target.value === '0') e.target.select(); }}
                    onWheel={(e) => e.currentTarget.blur()}
                    onChange={(e) => updateField('workplacePensionBalance', e.target.value === '' ? 0 : Math.max(0, Number(e.target.value)))}
                    className="w-full mt-1 px-3 py-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl text-sm sm:text-xs font-bold text-slate-800 dark:text-slate-100 focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500"
                    placeholder="0"
                  />
                </div>
              )}

              {renderMultiAccountControls(
                'workplace_pension',
                'Workplace DC Pot',
                'Add Additional DC Pot',
                'e.g. Aviva Employer DC, Scottish Widows'
              )}
            </div>

            {/* SIPP / Personal Pension Starting Balance */}
            <div className="p-4 sm:p-5 bg-slate-50/80 dark:bg-slate-800/50 rounded-2xl border border-slate-200 dark:border-slate-700 space-y-3">
              <div className="flex items-center justify-between">
                <span className="font-bold text-xs text-slate-800 dark:text-slate-100 flex items-center gap-2">
                  <Landmark className="w-4 h-4 text-indigo-600 dark:text-indigo-400 shrink-0" />
                  SIPP / Personal Pension Starting Balance
                </span>
              </div>

              {getSubAccountsForType('sipp').length === 0 && (
                <div>
                  <label htmlFor="pot-sipp-balance" className="text-[11px] font-bold text-slate-600 dark:text-slate-300">Starting Balance (£)</label>
                  <input
                    id="pot-sipp-balance"
                    type="number"
                    value={currentPots.sippBalance ?? ''}
                    onFocus={(e) => { if (e.target.value === '0') e.target.select(); }}
                    onWheel={(e) => e.currentTarget.blur()}
                    onChange={(e) => updateField('sippBalance', e.target.value === '' ? 0 : Math.max(0, Number(e.target.value)))}
                    className="w-full mt-1 px-3 py-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl text-sm sm:text-xs font-bold text-slate-800 dark:text-slate-100 focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500"
                    placeholder="0"
                  />
                </div>
              )}

              {renderMultiAccountControls(
                'sipp',
                'SIPP Account',
                'Add Additional SIPP',
                'e.g. Vanguard SIPP, AJ Bell SIPP'
              )}
            </div>
          </div>
        </div>
      )}

      {/* TAB CONTENT: ISAs */}
      {(isStudioMode || activeTab === 'isa') && (
        <div className="space-y-4 pt-1">
          <div className={`grid grid-cols-1 gap-4 ${isStudioMode ? "" : "md:grid-cols-3"}`}>
            {/* Stocks & Shares ISA */}
            <div className="p-4 sm:p-5 bg-slate-50/80 dark:bg-slate-800/50 rounded-2xl border border-slate-200 dark:border-slate-700 space-y-3">
              <span className="font-bold text-xs text-slate-800 dark:text-slate-100 block">Stocks & Shares ISA Starting Balance</span>
              {getSubAccountsForType('stocks_and_shares_isa').length === 0 && (
                <div>
                  <label htmlFor="pot-stocks-shares-isa-balance" className="text-[11px] font-bold text-slate-600 dark:text-slate-300">Starting Balance (£)</label>
                  <input
                    id="pot-stocks-shares-isa-balance"
                    type="number"
                    value={currentPots.stocksAndSharesIsaBalance ?? ''}
                    onFocus={(e) => { if (e.target.value === '0') e.target.select(); }}
                    onWheel={(e) => e.currentTarget.blur()}
                    onChange={(e) => updateField('stocksAndSharesIsaBalance', e.target.value === '' ? 0 : Math.max(0, Number(e.target.value)))}
                    className="w-full mt-1 px-3 py-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl text-sm sm:text-xs font-bold text-slate-800 dark:text-slate-100 focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500"
                    placeholder="0"
                  />
                </div>
              )}
              {renderMultiAccountControls(
                'stocks_and_shares_isa',
                'S&S ISA',
                'Add Additional S&S ISA',
                'e.g. Vanguard ISA, Trading 212 ISA'
              )}
            </div>

            {/* Cash ISA */}
            <div className="p-4 sm:p-5 bg-slate-50/80 dark:bg-slate-800/50 rounded-2xl border border-slate-200 dark:border-slate-700 space-y-3">
              <span className="font-bold text-xs text-slate-800 dark:text-slate-100 block">Cash ISA Starting Balance</span>
              {getSubAccountsForType('cash_isa').length === 0 && (
                <div>
                  <label htmlFor="pot-cash-isa-balance" className="text-[11px] font-bold text-slate-600 dark:text-slate-300">Starting Balance (£)</label>
                  <input
                    id="pot-cash-isa-balance"
                    type="number"
                    value={currentPots.cashIsaBalance ?? ''}
                    onFocus={(e) => { if (e.target.value === '0') e.target.select(); }}
                    onWheel={(e) => e.currentTarget.blur()}
                    onChange={(e) => updateField('cashIsaBalance', e.target.value === '' ? 0 : Math.max(0, Number(e.target.value)))}
                    className="w-full mt-1 px-3 py-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl text-sm sm:text-xs font-bold text-slate-800 dark:text-slate-100 focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500"
                    placeholder="0"
                  />
                </div>
              )}
              {renderMultiAccountControls(
                'cash_isa',
                'Cash ISA',
                'Add Additional Cash ISA',
                'e.g. Trading 212 Cash ISA, Nationwide'
              )}
            </div>

            {/* Lifetime ISA (LISA) */}
            <div className="p-4 sm:p-5 bg-indigo-50/40 dark:bg-indigo-950/40 rounded-2xl border border-indigo-200 dark:border-indigo-800/60 space-y-3">
              <div className="flex items-center justify-between">
                <span className="font-bold text-xs text-slate-800 dark:text-slate-100">Lifetime ISA (LISA) Starting Balance</span>
              </div>
              {getSubAccountsForType('lisa').length === 0 && (
                <div>
                  <label htmlFor="pot-lisa-balance" className="text-[11px] font-bold text-slate-600 dark:text-slate-300">Starting Balance (£)</label>
                  <input
                    id="pot-lisa-balance"
                    type="number"
                    value={currentPots.lisaBalance ?? ''}
                    onFocus={(e) => { if (e.target.value === '0') e.target.select(); }}
                    onWheel={(e) => e.currentTarget.blur()}
                    onChange={(e) => updateField('lisaBalance', e.target.value === '' ? 0 : Math.max(0, Number(e.target.value)))}
                    className="w-full mt-1 px-3 py-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl text-sm sm:text-xs font-bold text-slate-800 dark:text-slate-100 focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500"
                    placeholder="0"
                  />
                </div>
              )}
              {renderMultiAccountControls(
                'lisa',
                'LISA Account',
                'Add Additional LISA',
                'e.g. Dodl LISA, Moneybox LISA'
              )}
            </div>
          </div>
        </div>
      )}

      {/* TAB CONTENT: CASH & GIA */}
      {(isStudioMode || activeTab === 'cash_gia') && (
        <div className="space-y-4 pt-1">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {/* General Investment Account (GIA) */}
            <div className="p-4 sm:p-5 bg-slate-50/80 dark:bg-slate-800/50 rounded-2xl border border-slate-200 dark:border-slate-700 space-y-3">
              <span className="font-bold text-xs text-slate-800 dark:text-slate-100 block">General Investment Account (GIA) Starting Balance</span>
              {getSubAccountsForType('gia').length === 0 && (
                <div>
                  <label htmlFor="pot-gia-balance" className="text-[11px] font-bold text-slate-600 dark:text-slate-300">Starting Balance (£)</label>
                  <input
                    id="pot-gia-balance"
                    type="number"
                    value={currentPots.giaBalance ?? ''}
                    onFocus={(e) => { if (e.target.value === '0') e.target.select(); }}
                    onWheel={(e) => e.currentTarget.blur()}
                    onChange={(e) => updateField('giaBalance', e.target.value === '' ? 0 : Math.max(0, Number(e.target.value)))}
                    className="w-full mt-1 px-3 py-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl text-sm sm:text-xs font-bold text-slate-800 dark:text-slate-100 focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500"
                    placeholder="0"
                  />
                </div>
              )}
              {renderMultiAccountControls(
                'gia',
                'GIA Account',
                'Add Additional GIA Account',
                'e.g. NatWest BAYE Shares, IBKR GIA'
              )}
            </div>

            {/* Emergency Cash Savings */}
            <div className="p-4 sm:p-5 bg-slate-50/80 dark:bg-slate-800/50 rounded-2xl border border-slate-200 dark:border-slate-700 space-y-3">
              <span className="font-bold text-xs text-slate-800 dark:text-slate-100 block">Cash Savings Starting Balance</span>
              {getSubAccountsForType('cash_savings').length === 0 && (
                <div>
                  <label htmlFor="pot-cash-savings-balance" className="text-[11px] font-bold text-slate-600 dark:text-slate-300">Starting Balance (£)</label>
                  <input
                    id="pot-cash-savings-balance"
                    type="number"
                    value={currentPots.cashSavingsBalance ?? ''}
                    onFocus={(e) => { if (e.target.value === '0') e.target.select(); }}
                    onWheel={(e) => e.currentTarget.blur()}
                    onChange={(e) => updateField('cashSavingsBalance', e.target.value === '' ? 0 : Math.max(0, Number(e.target.value)))}
                    className="w-full mt-1 px-3 py-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl text-sm sm:text-xs font-bold text-slate-800 dark:text-slate-100 focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500"
                    placeholder="0"
                  />
                </div>
              )}
              {renderMultiAccountControls(
                'cash_savings',
                'Savings Account',
                'Add Additional Savings Account',
                'e.g. HSBC Bonus Saver, Chase Saver'
              )}
            </div>

            {/* NS&I Premium Bonds (£50,000 Tax-Free Cap per Person) */}
            <div className="p-4 sm:p-5 bg-emerald-50/60 dark:bg-emerald-950/25 rounded-2xl border border-emerald-200/80 dark:border-emerald-800/60 space-y-3">
              <div className="flex items-center justify-between">
                <span className="font-bold text-xs text-slate-800 dark:text-slate-100">NS&amp;I Premium Bonds</span>
                <span className="text-[10px] font-extrabold px-2 py-0.5 rounded-full bg-emerald-100 dark:bg-emerald-900/60 text-emerald-700 dark:text-emerald-300">
                  Tax-Free £50k Cap
                </span>
              </div>
              {getSubAccountsForType('premium_bonds').length === 0 && (
                <div>
                  <label htmlFor="pot-premium-bonds-balance" className="text-[11px] font-bold text-slate-600 dark:text-slate-300">Starting Balance (£, max £50,000/person)</label>
                  <input
                    id="pot-premium-bonds-balance"
                    type="number"
                    min={0}
                    max={50000}
                    value={currentPots.premiumBondsBalance ?? ''}
                    onFocus={(e) => { if (e.target.value === '0') e.target.select(); }}
                    onWheel={(e) => e.currentTarget.blur()}
                    onChange={(e) => updateField('premiumBondsBalance', e.target.value === '' ? 0 : Math.min(50000, Math.max(0, Number(e.target.value))))}
                    className="w-full mt-1 px-3 py-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl text-sm sm:text-xs font-bold text-slate-800 dark:text-slate-100 focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-500"
                    placeholder="0"
                  />
                </div>
              )}
              {renderMultiAccountControls(
                'premium_bonds',
                'NS&I Holding',
                'Add Additional Holding',
                'e.g. NS&I Batch 1, Prize Reinvestment'
              )}
              <p className="text-[10px] text-slate-500 dark:text-slate-400">
                Prizes are 100% tax-free and do not use ISA allowance. Excess above £50,000/person overflows to taxable Cash Savings.
              </p>
            </div>
          </div>
        </div>
      )}

    </div>
  );
};
