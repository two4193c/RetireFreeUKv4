import React, { useState, useMemo } from 'react';
import { UserProfile, InvestmentPots, YearProjection, PetGift } from '../types';
import { DEFAULT_IHT_SETTINGS } from '../utils/defaultData';
import { calculateIhtAtAge, calculateSpaSurplusSpendingCheckpoint, computeIhtStrategyTradeoffs } from '../utils/ihtCalculator';
import {
  Building2,
  ShieldAlert,
  Heart,
  Coins,
  ArrowUpRight,
  Scale,
  Info,
  CheckCircle2,
  AlertTriangle,
  Sparkles,
  TrendingUp,
  Gift,
  LifeBuoy,
  Percent,
  FileText,
  Landmark,
  UserCheck,
  Plus,
  Trash2,
  HelpCircle,
  Award,
  Lock,
  RefreshCw,
  X,
  Edit2,
  Check,
} from 'lucide-react';

interface IhtEstatePlanningCardProps {
  isStudioMode?: boolean;
  profile: UserProfile;
  projections: YearProjection[];
  onChange: (updatedProfile: UserProfile) => void;
  hideInputs?: boolean;
}

export const IhtEstatePlanningCard: React.FC<IhtEstatePlanningCardProps> = ({
  isStudioMode,
  profile,
  projections,
  onChange,
  hideInputs = false,
}) => {
  const iht = profile.ihtSettings || DEFAULT_IHT_SETTINGS;
  const isCouple = profile.isCouplePlanning ?? false;

  // Popout modal state for adding / editing PET gifts
  const [isGiftModalOpen, setIsGiftModalOpen] = useState(false);
  const [editingGiftId, setEditingGiftId] = useState<string | null>(null);
  const [giftForm, setGiftForm] = useState<{
    recipient: string;
    amount: number;
    yearsAgo: number;
  }>({
    recipient: '',
    amount: 25000,
    yearsAgo: 2,
  });

  const handleUpdateIht = (field: keyof typeof iht, value: any) => {
    onChange({
      ...profile,
      ihtSettings: {
        ...iht,
        [field]: value,
      },
    });
  };

  const handleOpenAddGift = () => {
    setEditingGiftId(null);
    setGiftForm({
      recipient: '',
      amount: 25000,
      yearsAgo: 2,
    });
    setIsGiftModalOpen(true);
  };

  const handleOpenEditGift = (gift: PetGift) => {
    setEditingGiftId(gift.id);
    setGiftForm({
      recipient: gift.recipient,
      amount: gift.amount,
      yearsAgo: gift.yearsAgo,
    });
    setIsGiftModalOpen(true);
  };

  const handleSaveGift = (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    const recipientText = giftForm.recipient.trim() || 'Beneficiary / Child';
    const amountVal = Math.max(0, Number(giftForm.amount) || 0);
    const yearsAgoVal = Math.max(0, Math.min(10, Number(giftForm.yearsAgo) || 0));

    if (editingGiftId) {
      const updatedGifts = (iht.petGifts || []).map((g) =>
        g.id === editingGiftId
          ? { ...g, recipient: recipientText, amount: amountVal, yearsAgo: yearsAgoVal }
          : g
      );
      handleUpdateIht('petGifts', updatedGifts);
    } else {
      const newGift: PetGift = {
        id: Date.now().toString(),
        recipient: recipientText,
        amount: amountVal,
        yearsAgo: yearsAgoVal,
      };
      const updatedGifts = [...(iht.petGifts || []), newGift];
      handleUpdateIht('petGifts', updatedGifts);
    }
    setIsGiftModalOpen(false);
    setEditingGiftId(null);
  };

  const handleRemovePetGift = (id: string) => {
    const updatedGifts = (iht.petGifts || []).filter((g) => g.id !== id);
    handleUpdateIht('petGifts', updatedGifts);
  };

  const currentAge = profile.currentAge || 35;

  const spaCheckpoint = useMemo(
    () => calculateSpaSurplusSpendingCheckpoint(profile, projections),
    [profile, projections]
  );

  const strategyTradeoffs = useMemo(
    () => computeIhtStrategyTradeoffs(profile, projections),
    [profile, projections]
  );

  // Calculate estate valuation & IHT liability at milestone ages (80, 90, 100) via shared ihtCalculator
  const calculateMilestoneIht = (targetAge: number) => {
    const proj =
      projections.find((p) => p.age === targetAge) ||
      (projections.length > 0 && targetAge < projections[0].age
        ? projections[0]
        : projections[projections.length - 1]);
    return calculateIhtAtAge(profile, proj, targetAge);
  };

  const milestone80 = useMemo(() => calculateMilestoneIht(80), [profile, projections]);
  const milestone90 = useMemo(() => calculateMilestoneIht(90), [profile, projections]);
  const milestone100 = useMemo(() => calculateMilestoneIht(100), [profile, projections]);

  return (
    <div className="bg-white dark:bg-slate-900 rounded-3xl p-6 shadow-sm border border-slate-200/80 dark:border-slate-800 space-y-6 transition-colors">
      
      {/* Module Header */}
      <div className={`flex flex-col justify-between gap-4 pb-4 border-b border-slate-100 dark:border-slate-800 ${isStudioMode ? "" : "lg:flex-row lg:items-center"}`}>
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-2xl bg-indigo-50 dark:bg-indigo-950/80 text-indigo-600 dark:text-indigo-400 border border-indigo-200/50 dark:border-indigo-800/50 flex items-center justify-center shrink-0">
            <Scale className="w-5 h-5" />
          </div>
          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <h3 className="font-extrabold text-slate-900 dark:text-white text-base tracking-tight">
                Inheritance Tax (IHT) & Estate Planning Module
              </h3>
              {!isStudioMode && (
                <span className="bg-indigo-100 dark:bg-indigo-950/80 text-indigo-700 dark:text-indigo-300 text-[10px] font-black px-2 py-0.5 rounded-full border border-indigo-200 dark:border-indigo-800 uppercase tracking-wider">
                  Finance Act 2026 s.71 (From 6 April 2027) &amp; Non-Pension Rules
                </span>
              )}
            </div>
            {!isStudioMode && (
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Project gross estate valuation at Ages 80, 90 &amp; 100 under Finance Act 2026 s.71 (unused pensions in estate from 6 April 2027; IHT thresholds frozen through 2030/31), Nil-Rate Bands, RNRB £2m taper, Spousal APS, CGT uplift, and 40% IHT liabilities.
              </p>
            )}
          </div>
        </div>

        {/* Spousal Exemption Indicator */}
        <div className={`flex items-center gap-2 bg-slate-100 dark:bg-slate-800 px-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 text-xs shrink-0 self-start ${isStudioMode ? "" : "lg:self-center"}`}>
          <Heart className="w-4 h-4 text-rose-500 fill-rose-500" />
          <span className="font-bold text-slate-700 dark:text-slate-300">
            {isCouple ? 'Couple Planning (2x Allowances: £1,000,000)' : 'Single Planning (1x Allowance: £500,000)'}
          </span>
        </div>
      </div>

      {/* Estate Valuation & Milestone Comparison Section */}
      <div className="space-y-6">
        {/* Controls Bar for Beneficiary & Exemptions */}
          {!hideInputs && (
            <div className={`bg-slate-50 dark:bg-slate-800/60 p-4 rounded-2xl border border-slate-200/80 dark:border-slate-700 grid grid-cols-1 gap-4 text-xs ${isStudioMode ? "" : "sm:grid-cols-2 lg:grid-cols-3"}`}>
              
              {/* Primary Residence Current Value */}
              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <label className="font-bold text-slate-700 dark:text-slate-300 flex items-center gap-1.5">
                    <Building2 className="w-4 h-4 text-primary-600 dark:text-primary-400" />
                    <span>Primary Residence Value</span>
                  </label>
                  {profile.mortgage?.propertyValue ? (
                    <button
                      type="button"
                      onClick={() => handleUpdateIht('primaryResidenceValue', profile.mortgage?.propertyValue || 0)}
                      className="text-[10px] font-bold text-primary-600 dark:text-primary-400 hover:underline cursor-pointer flex items-center gap-0.5"
                      title="Sync value from Mortgage & Debt Manager"
                    >
                      <RefreshCw className="w-2.5 h-2.5" />
                      Sync (£{profile.mortgage.propertyValue.toLocaleString()})
                    </button>
                  ) : null}
                </div>
                <div className="relative">
                  <span className="absolute left-3 top-2 text-slate-400 font-bold text-xs">£</span>
                  <input
                    type="number"
                    step="10000"
                    min="0"
                    value={iht.primaryResidenceValue ?? (profile.mortgage?.propertyValue || 0)}
                    onChange={(e) => handleUpdateIht('primaryResidenceValue', Math.max(0, Number(e.target.value)))}
                    placeholder="e.g. 500000"
                    className="w-full pl-7 pr-3 py-2 bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-xl font-bold text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-primary-500/20"
                  />
                </div>
                <p className="text-[10px] text-slate-400">Current market valuation of your main residence.</p>
              </div>

              {/* Annual Property Growth Rate % */}
              <div className="space-y-1.5">
                <label className="font-bold text-slate-700 dark:text-slate-300 flex items-center justify-between">
                  <span className="flex items-center gap-1.5">
                    <TrendingUp className="w-4 h-4 text-indigo-500" />
                    <span>Property Growth Rate (% p.a.)</span>
                  </span>
                  <span className="font-extrabold text-indigo-600 dark:text-indigo-400">
                    {iht.annualPropertyGrowthPercent ?? 3.0}%
                  </span>
                </label>
                <div className="flex items-center gap-2">
                  <input
                    type="number"
                    step="0.1"
                    min="0"
                    max="15"
                    value={iht.annualPropertyGrowthPercent ?? 3.0}
                    onChange={(e) => handleUpdateIht('annualPropertyGrowthPercent', Math.max(0, Number(e.target.value)))}
                    className="w-20 px-2.5 py-1.5 bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-xl font-bold text-slate-900 dark:text-white text-xs"
                  />
                  <input
                    type="range"
                    min={0}
                    max={10}
                    step={0.5}
                    value={iht.annualPropertyGrowthPercent ?? 3.0}
                    onChange={(e) => handleUpdateIht('annualPropertyGrowthPercent', Number(e.target.value))}
                    className="flex-1 accent-indigo-600 cursor-pointer"
                  />
                </div>
                <p className="text-[10px] text-slate-400">Projected annual real estate capital appreciation.</p>
              </div>

              {/* Beneficiary Destination */}
              <div className="space-y-1.5">
                <label className="font-bold text-slate-700 dark:text-slate-300 flex items-center gap-1.5">
                  <UserCheck className="w-4 h-4 text-indigo-500" />
                  <span>Non-Pension & Estate Beneficiary</span>
                </label>
                <select
                  value={iht.nonPensionBeneficiary || (isCouple ? 'spouse' : 'descendants')}
                  onChange={(e) => handleUpdateIht('nonPensionBeneficiary', e.target.value)}
                  className="w-full px-3 py-2 bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-xl font-semibold text-slate-900 dark:text-white"
                >
                  {isCouple && <option value="spouse">Surviving Spouse (100% Spousal Exemption - 0% IHT)</option>}
                  <option value="descendants">Direct Descendants / Children (Subject to IHT)</option>
                  <option value="mixed">Mixed Beneficiaries / Split Estate</option>
                </select>
                <p className="text-[10px] text-slate-400">
                  {iht.nonPensionBeneficiary === 'spouse' && isCouple
                    ? '100% tax-free spousal transfer applies to non-pension wealth & property.'
                    : 'Standard IHT rules apply after Nil Rate Bands.'}
                </p>
              </div>

              {/* Charitable Legacy 10% Rule */}
              <div className="space-y-1.5">
                <label className="font-bold text-slate-700 dark:text-slate-300 flex items-center justify-between">
                  <span className="flex items-center gap-1.5">
                    <Heart className="w-4 h-4 text-rose-500" />
                    <span>Charitable Bequest (% Net Estate)</span>
                  </span>
                  <span className={`font-extrabold ${ (iht.charityGiftingPercent || 0) >= 10 ? 'text-primary-600 dark:text-primary-400' : 'text-slate-700 dark:text-slate-300' }`}>
                    {iht.charityGiftingPercent || 0}%
                  </span>
                </label>
                <input
                  type="range"
                  min={0}
                  max={25}
                  step={1}
                  value={iht.charityGiftingPercent || 0}
                  onChange={(e) => handleUpdateIht('charityGiftingPercent', Number(e.target.value))}
                  className="w-full accent-rose-500 cursor-pointer"
                />
                <div className="flex items-center justify-between text-[10px]">
                  <span className="text-slate-400">0% = Standard 40% Rate</span>
                  {(iht.charityGiftingPercent || 0) >= 10 ? (
                    <span className="font-extrabold text-primary-600 dark:text-primary-400 flex items-center gap-1">
                      <CheckCircle2 className="w-3 h-3" />
                      36% Reduced IHT Rate Unlocked!
                    </span>
                  ) : (
                    <span className="text-amber-600 dark:text-amber-400">Reach 10% to get 36% IHT rate</span>
                  )}
                </div>
              </div>

              {/* Pass Main Residence to Descendants RNRB */}
              <div className="space-y-1.5 flex flex-col justify-center">
                <label className="flex items-center justify-between cursor-pointer p-2.5 bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800">
                  <span className="font-bold text-slate-800 dark:text-slate-200 text-xs">
                    Pass Home to Descendants (RNRB)
                  </span>
                  <input
                    type="checkbox"
                    checked={iht.passMainResidenceToDescendants}
                    onChange={(e) => handleUpdateIht('passMainResidenceToDescendants', e.target.checked)}
                    className="w-4 h-4 accent-indigo-600 rounded cursor-pointer"
                  />
                </label>
                <p className="text-[10px] text-slate-400">
                  Unlocks £175k/£350k Residence Nil Rate Band.
                </p>
              </div>

              {/* Post-75 Beneficiary Income Tax Band */}
              <div className="space-y-1.5">
                <label className="font-bold text-slate-700 dark:text-slate-300 flex items-center gap-1.5">
                  <Percent className="w-4 h-4 text-amber-500" />
                  <span>Post-75 Beneficiary Income Tax Band</span>
                </label>
                <select
                  value={iht.post75BeneficiaryTaxRate ?? 0.20}
                  onChange={(e) =>
                    handleUpdateIht(
                      'post75BeneficiaryTaxRate',
                      Number(e.target.value) as 0.20 | 0.40 | 0.45
                    )
                  }
                  className="w-full px-3 py-2 bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-xl font-semibold text-slate-900 dark:text-white"
                >
                  <option value={0.20}>20% Basic — 52% combined</option>
                  <option value={0.40}>40% Higher — 64% combined</option>
                  <option value={0.45}>45% Additional — 67% combined</option>
                </select>
                <p className="text-[10px] text-slate-400">
                  Beneficiary marginal tax on post-75 inherited DC withdrawals after 40% IHT.
                </p>
              </div>

            </div>
          )}



          {/* Detailed Milestone Comparison Ledger Table */}
          {!isStudioMode && (
            <div className="overflow-x-auto rounded-2xl border border-slate-200/80 dark:border-slate-800">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-100 dark:bg-slate-800/90 text-slate-700 dark:text-slate-200 font-extrabold uppercase text-[10px] tracking-wider border-b border-slate-200 dark:border-slate-700">
                  <tr>
                    <th className="py-3 px-4">Estate Parameter</th>
                    <th className="py-3 px-4">Age 80 ({milestone80.year})</th>
                    <th className="py-3 px-4">Age 90 ({milestone90.year})</th>
                    <th className="py-3 px-4">Age 100 ({milestone100.year})</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-slate-700 dark:text-slate-300 font-medium">
                  <tr>
                    <td className="py-2.5 px-4 font-bold text-slate-800 dark:text-slate-200">Primary Residence Valuation</td>
                    <td className="py-2.5 px-4 font-semibold">£{milestone80.propertyValue.toLocaleString()}</td>
                    <td className="py-2.5 px-4 font-semibold">£{milestone90.propertyValue.toLocaleString()}</td>
                    <td className="py-2.5 px-4 font-semibold">£{milestone100.propertyValue.toLocaleString()}</td>
                  </tr>
                  <tr className="bg-slate-50/50 dark:bg-slate-800/30">
                    <td className="py-2.5 px-4 font-bold text-slate-800 dark:text-slate-200">Unused Pension Wealth (Workplace + SIPP)</td>
                    <td className="py-2.5 px-4 font-semibold">£{milestone80.pensionWealth.toLocaleString()}</td>
                    <td className="py-2.5 px-4 font-semibold">£{milestone90.pensionWealth.toLocaleString()}</td>
                    <td className="py-2.5 px-4 font-semibold">£{milestone100.pensionWealth.toLocaleString()}</td>
                  </tr>
                  <tr>
                    <td className="py-2.5 px-4 font-bold text-slate-800 dark:text-slate-200">Non-Pension Financial Wealth (ISA/Cash/GIA)</td>
                    <td className="py-2.5 px-4 font-semibold">£{milestone80.grossNonPensionWealth.toLocaleString()}</td>
                    <td className="py-2.5 px-4 font-semibold">£{milestone90.grossNonPensionWealth.toLocaleString()}</td>
                    <td className="py-2.5 px-4 font-semibold">£{milestone100.grossNonPensionWealth.toLocaleString()}</td>
                  </tr>
                  <tr className="bg-slate-50/50 dark:bg-slate-800/30">
                    <td className="py-2.5 px-4 font-bold text-slate-800 dark:text-slate-200">Nil-Rate Band (NRB)</td>
                    <td className="py-2.5 px-4 font-semibold text-indigo-600 dark:text-indigo-400">£{milestone80.baseNrb.toLocaleString()}</td>
                    <td className="py-2.5 px-4 font-semibold text-indigo-600 dark:text-indigo-400">£{milestone90.baseNrb.toLocaleString()}</td>
                    <td className="py-2.5 px-4 font-semibold text-indigo-600 dark:text-indigo-400">£{milestone100.baseNrb.toLocaleString()}</td>
                  </tr>
                  <tr>
                    <td className="py-2.5 px-4 font-bold text-slate-800 dark:text-slate-200">Residence NRB (After £2m Taper)</td>
                    {[milestone80, milestone90, milestone100].map((m) => (
                      <td key={`rnrb-${m.age}`} className="py-2.5 px-4">
                        <div className="font-semibold text-indigo-600 dark:text-indigo-400">
                          £{m.baseRnrb.toLocaleString()}
                        </div>
                        <div
                          className={`text-[10px] font-bold ${
                            m.rnrbTaperLoss > 0
                              ? 'text-amber-600 dark:text-amber-400'
                              : 'text-slate-500 dark:text-slate-400'
                          }`}
                        >
                          {m.rnrbStatusLabel}
                        </div>
                      </td>
                    ))}
                  </tr>
                  <tr className="bg-slate-50/50 dark:bg-slate-800/30">
                    <td className="py-2.5 px-4 font-bold text-slate-800 dark:text-slate-200">Total Available IHT Allowances (NRB + RNRB)</td>
                    <td className="py-2.5 px-4 font-bold text-indigo-600 dark:text-indigo-400">£{milestone80.totalAllowances.toLocaleString()}</td>
                    <td className="py-2.5 px-4 font-bold text-indigo-600 dark:text-indigo-400">£{milestone90.totalAllowances.toLocaleString()}</td>
                    <td className="py-2.5 px-4 font-bold text-indigo-600 dark:text-indigo-400">£{milestone100.totalAllowances.toLocaleString()}</td>
                  </tr>
                  <tr className="font-extrabold bg-slate-100/70 dark:bg-slate-800/60 text-slate-900 dark:text-white">
                    <td className="py-3 px-4">Estimated Inheritance Tax (IHT) Liability</td>
                    <td className="py-3 px-4 text-rose-600 dark:text-rose-400">£{milestone80.netIhtLiability.toLocaleString()} ({milestone80.effectiveIhtRate}%)</td>
                    <td className="py-3 px-4 text-rose-600 dark:text-rose-400">£{milestone90.netIhtLiability.toLocaleString()} ({milestone90.effectiveIhtRate}%)</td>
                    <td className="py-3 px-4 text-rose-600 dark:text-rose-400">£{milestone100.netIhtLiability.toLocaleString()} ({milestone100.effectiveIhtRate}%)</td>
                  </tr>
                  <tr className="font-extrabold bg-primary-500/10 text-primary-800 dark:text-primary-300">
                    <td className="py-3 px-4">Net Wealth Inherited by Beneficiaries</td>
                    <td className="py-3 px-4 text-primary-700 dark:text-primary-300">£{milestone80.netPassedToHeirs.toLocaleString()}</td>
                    <td className="py-3 px-4 text-primary-700 dark:text-primary-300">£{milestone90.netPassedToHeirs.toLocaleString()}</td>
                    <td className="py-3 px-4 text-primary-700 dark:text-primary-300">£{milestone100.netPassedToHeirs.toLocaleString()}</td>
                  </tr>
                </tbody>
              </table>
            </div>
          )}

          {/* Post-April 2027 IHT Strategy Trade-Off Table */}
          {!isStudioMode && strategyTradeoffs.length > 0 && (
            <div className="rounded-2xl border border-indigo-200/80 dark:border-indigo-900/60 bg-indigo-50/30 dark:bg-indigo-950/20 overflow-hidden">
              <div className="px-4 py-3 border-b border-indigo-200/70 dark:border-indigo-900/50 flex flex-col sm:flex-row sm:items-center justify-between gap-1.5">
                <div className="flex items-center gap-2">
                  <Scale className="w-4 h-4 text-indigo-600 dark:text-indigo-400 shrink-0" />
                  <h4 className="font-extrabold text-slate-900 dark:text-white text-xs">
                    Post-April 2027 IHT Strategy Trade-Off Comparison (Finance Act 2026 s.71)
                  </h4>
                </div>
                <span className="text-[10px] font-bold text-indigo-700 dark:text-indigo-300">
                  2nd-Death Descendants Basis · Thresholds Frozen Through 2030/31
                </span>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-100/90 dark:bg-slate-800/90 text-slate-700 dark:text-slate-200 font-extrabold uppercase text-[10px] tracking-wider border-b border-slate-200 dark:border-slate-700">
                    <tr>
                      <th className="py-2.5 px-4">Strategy</th>
                      <th className="py-2.5 px-4 text-right">Gross Estate</th>
                      <th className="py-2.5 px-4 text-right">Total Death Taxes</th>
                      <th className="py-2.5 px-4 text-right">Net Estate to Heirs</th>
                      <th className="py-2.5 px-4 text-right">Tax Saved vs Baseline</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800 bg-white dark:bg-slate-900/80">
                    {strategyTradeoffs.map((row) => (
                      <tr
                        key={row.id}
                        className={
                          row.id === 'baseline'
                            ? 'bg-slate-50/60 dark:bg-slate-800/30'
                            : 'hover:bg-indigo-50/40 dark:hover:bg-indigo-950/20 transition-colors'
                        }
                      >
                        <td className="py-2.5 px-4 font-bold text-slate-800 dark:text-slate-100">
                          {row.strategy}
                        </td>
                        <td className="py-2.5 px-4 text-right font-semibold text-slate-700 dark:text-slate-300">
                          £{row.grossEstate.toLocaleString()}
                        </td>
                        <td className="py-2.5 px-4 text-right">
                          <div className="font-bold text-rose-600 dark:text-rose-400">
                            £{row.totalDeathTaxes.toLocaleString()}
                          </div>
                          {row.post75PensionTax > 0 && (
                            <div className="text-[10px] text-slate-500 dark:text-slate-400">
                              IHT £{row.ihtLiability.toLocaleString()} + Post-75 £{row.post75PensionTax.toLocaleString()}
                            </div>
                          )}
                        </td>
                        <td className="py-2.5 px-4 text-right font-extrabold text-slate-900 dark:text-white">
                          £{row.netEstateToHeirs.toLocaleString()}
                        </td>
                        <td className="py-2.5 px-4 text-right font-extrabold">
                          {row.id === 'baseline' ? (
                            <span className="text-slate-400">—</span>
                          ) : row.taxSavedVsBaseline > 0 ? (
                            <span className="text-emerald-600 dark:text-emerald-400">
                              +£{row.taxSavedVsBaseline.toLocaleString()}
                            </span>
                          ) : (
                            <span className="text-slate-500 dark:text-slate-400">£0</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>

        {/* Non-Pension Assets Section */}
        <div className="space-y-6 pt-6 border-t border-slate-200/80 dark:border-slate-800">
          {!isStudioMode && (
            <div className="bg-primary-50/60 dark:bg-primary-950/30 p-4 rounded-2xl border border-primary-200/80 dark:border-primary-900/60 flex items-start gap-3 text-xs">
              <Coins className="w-5 h-5 text-primary-600 dark:text-primary-400 shrink-0 mt-0.5" />
              <div className="space-y-1">
                <h4 className="font-bold text-primary-900 dark:text-primary-200">
                  Non-Pension Asset Estate & Death Benefits Strategy
                </h4>
                <p className="text-primary-800/90 dark:text-primary-300/90 leading-relaxed">
                  Non-pension assets (ISAs, GIAs, and Cash) behave differently from pensions upon death. While ISAs benefit from Spousal Additional Permitted Subscriptions (APS), GIAs receive a valuable <strong>Death-Bed Capital Gains Tax (CGT) Uplift</strong>, wiping out unrealized gains. Business Property Relief (BPR) can also shelter qualifying AIM ISAs from 40% IHT.
                </p>
              </div>
            </div>
          )}

          {/* Non-Pension Asset Specific Controls */}
          {!hideInputs && (
            <div className={`grid grid-cols-1 gap-4 bg-slate-50 dark:bg-slate-800/60 p-4 rounded-2xl border border-slate-200/80 dark:border-slate-700 text-xs ${isStudioMode ? "" : "md:grid-cols-2 lg:grid-cols-3"}`}>
              
              {/* Business Relief / AIM ISA Amount */}
              <div className="space-y-1.5">
                <label className="font-bold text-slate-700 dark:text-slate-300 flex items-center justify-between">
                  <span>Business Relief (BPR / AIM ISA) Assets</span>
                  <span className="font-extrabold text-indigo-600 dark:text-indigo-400">
                    £{(iht.businessReliefAssets || 0).toLocaleString()}
                  </span>
                </label>
                <input
                  type="number"
                  min={0}
                  step={5000}
                  value={iht.businessReliefAssets || 0}
                  onChange={(e) => handleUpdateIht('businessReliefAssets', Number(e.target.value))}
                  className="w-full px-3 py-2 bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-xl text-xs font-bold text-slate-900 dark:text-white"
                />
                <p className="text-[10px] text-slate-400">AIM-listed ISA shares or qualifying unquoted business assets held 2+ yrs.</p>
              </div>

              {/* BPR Exemption Percentage (Post-6 April 2026 Reform) */}
              <div className="space-y-1.5">
                <label className="font-bold text-slate-700 dark:text-slate-300 flex items-center justify-between">
                  <span>BPR Relief Rate (Post-6 April 2026 Reform)</span>
                  <span className="font-extrabold text-indigo-600 dark:text-indigo-400">
                    {iht.businessReliefExemptionPercent ?? 50}% Relief
                  </span>
                </label>
                <select
                  value={iht.businessReliefExemptionPercent ?? 50}
                  onChange={(e) => handleUpdateIht('businessReliefExemptionPercent', Number(e.target.value))}
                  className="w-full px-3 py-2 bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-xl font-semibold text-slate-900 dark:text-white"
                >
                  <option value={50}>50% Relief (Flat 50% on AIM-Listed Shares Outside Cap / Excess Above £2.5m)</option>
                  <option value={100}>100% Relief (£2.5m Individual / £5m Couple BPR Cap; 50% Above Cap)</option>
                </select>
                <p className="text-[10px] text-slate-400">Post-6 April 2026 statutory BPR: £2.5m individual / £5m couple 100% BPR allowance (50% relief above cap; flat 50% on AIM-listed shares outside cap).</p>
              </div>

              {/* Whole of Life Insurance Policy in Trust */}
              <div className="space-y-1.5">
                <label className="font-bold text-slate-700 dark:text-slate-300 flex items-center justify-between">
                  <span>Life Insurance Written in Trust Payout</span>
                  <span className="font-extrabold text-indigo-600 dark:text-indigo-400">
                    £{(iht.lifeInsuranceInTrust || 0).toLocaleString()}
                  </span>
                </label>
                <input
                  type="number"
                  min={0}
                  step={10000}
                  value={iht.lifeInsuranceInTrust || 0}
                  onChange={(e) => handleUpdateIht('lifeInsuranceInTrust', Number(e.target.value))}
                  className="w-full px-3 py-2 bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-xl text-xs font-bold text-slate-900 dark:text-white"
                />
                <p className="text-[10px] text-slate-400">Sum assured outside estate written in trust to pay HMRC IHT bill.</p>
              </div>

            </div>
          )}

          {/* Asset-by-Asset Breakdown Cards */}
          {!isStudioMode && (
            <div className={`grid grid-cols-1 gap-4 ${isStudioMode ? "" : "md:grid-cols-3"}`}>
              
              {/* Stocks & Shares ISAs */}
              <div className="bg-white dark:bg-slate-900 p-4.5 rounded-2xl border border-slate-200/80 dark:border-slate-800 space-y-3">
                <div className="flex items-center justify-between pb-2 border-b border-slate-100 dark:border-slate-800">
                  <div className="flex items-center gap-2">
                    <Sparkles className="w-4 h-4 text-indigo-500" />
                    <h5 className="font-extrabold text-slate-900 dark:text-white text-xs">ISAs (S&S, Cash & LISA)</h5>
                  </div>
                  <span className="text-[10px] font-black uppercase bg-indigo-100 dark:bg-indigo-950 text-indigo-700 dark:text-indigo-300 px-2 py-0.5 rounded-full">
                    Spousal APS
                  </span>
                </div>
                <div className="space-y-2 text-xs">
                  <div className="flex justify-between text-slate-600 dark:text-slate-400">
                    <span>Valuation at Age 90:</span>
                    <span className="font-bold text-slate-900 dark:text-white">£{milestone90.totalIsaPot.toLocaleString()}</span>
                  </div>
                  <div className="flex justify-between text-slate-600 dark:text-slate-400">
                    <span>Spousal Transfer (APS):</span>
                    <span className="font-bold text-primary-600 dark:text-primary-400">100% Tax-Free</span>
                  </div>
                  <div className="flex justify-between text-slate-600 dark:text-slate-400">
                    <span>Non-Spouse Heirs IHT:</span>
                    <span className="font-bold text-rose-600 dark:text-rose-400">Subject to 40% IHT</span>
                  </div>
                  <div className="p-2.5 bg-slate-50 dark:bg-slate-800/60 rounded-xl text-[11px] text-slate-600 dark:text-slate-300 leading-relaxed">
                    Surviving spouse gets Additional Permitted Subscription (APS) allowance to maintain tax-free wrapper status indefinitely.
                  </div>
                </div>
              </div>

              {/* General Investment Accounts (GIAs) */}
              <div className="bg-white dark:bg-slate-900 p-4.5 rounded-2xl border border-slate-200/80 dark:border-slate-800 space-y-3">
                <div className="flex items-center justify-between pb-2 border-b border-slate-100 dark:border-slate-800">
                  <div className="flex items-center gap-2">
                    <TrendingUp className="w-4 h-4 text-primary-500" />
                    <h5 className="font-extrabold text-slate-900 dark:text-white text-xs">GIAs & Taxable Accounts</h5>
                  </div>
                  <span className="text-[10px] font-black uppercase bg-primary-100 dark:bg-primary-950 text-primary-700 dark:text-primary-300 px-2 py-0.5 rounded-full">
                    CGT Death Uplift
                  </span>
                </div>
                <div className="space-y-2 text-xs">
                  <div className="flex justify-between text-slate-600 dark:text-slate-400">
                    <span>Valuation at Age 90:</span>
                    <span className="font-bold text-slate-900 dark:text-white">£{milestone90.totalCashGiaPot.toLocaleString()}</span>
                  </div>
                  <div className="flex justify-between text-slate-600 dark:text-slate-400">
                    <span>CGT Wiped On Death:</span>
                    <span className="font-bold text-primary-600 dark:text-primary-400">100% Wiped (Death Uplift)</span>
                  </div>
                  <div className="flex justify-between text-slate-600 dark:text-slate-400">
                    <span>Estate IHT Status:</span>
                    <span className="font-bold text-rose-600 dark:text-rose-400">Included in Gross Estate</span>
                  </div>
                  <div className="p-2.5 bg-slate-50 dark:bg-slate-800/60 rounded-xl text-[11px] text-slate-600 dark:text-slate-300 leading-relaxed">
                    All accrued capital gains are wiped out on death under TCGA s62. Heirs inherit at current market value.
                  </div>
                </div>
              </div>

              {/* Cash Savings */}
              <div className="bg-white dark:bg-slate-900 p-4.5 rounded-2xl border border-slate-200/80 dark:border-slate-800 space-y-3">
                <div className="flex items-center justify-between pb-2 border-b border-slate-100 dark:border-slate-800">
                  <div className="flex items-center gap-2">
                    <Coins className="w-4 h-4 text-amber-500" />
                    <h5 className="font-extrabold text-slate-900 dark:text-white text-xs">Cash Savings & Deposits</h5>
                  </div>
                  <span className="text-[10px] font-black uppercase bg-amber-100 dark:bg-amber-950 text-amber-700 dark:text-amber-300 px-2 py-0.5 rounded-full">
                    Standard Asset
                  </span>
                </div>
                <div className="space-y-2 text-xs">
                  <div className="flex justify-between text-slate-600 dark:text-slate-400">
                    <span>Spousal Transfer:</span>
                    <span className="font-bold text-primary-600 dark:text-primary-400">100% Tax-Free</span>
                  </div>
                  <div className="flex justify-between text-slate-600 dark:text-slate-400">
                    <span>Non-Spouse Heirs IHT:</span>
                    <span className="font-bold text-rose-600 dark:text-rose-400">40% IHT (Above NRB)</span>
                  </div>
                  <div className="flex justify-between text-slate-600 dark:text-slate-400">
                    <span>Income Tax Post-Death:</span>
                    <span className="font-bold text-slate-900 dark:text-white">Taxable at Marginal Rate</span>
                  </div>
                  <div className="p-2.5 bg-slate-50 dark:bg-slate-800/60 rounded-xl text-[11px] text-slate-600 dark:text-slate-300 leading-relaxed">
                    Liquid cash forms part of probate. Non-spouse beneficiaries pay standard income tax on post-death interest.
                  </div>
                </div>
              </div>

            </div>
          )}
        </div>

        {/* 7-Year PET Gifts & Taper Relief Section */}
        <div className="space-y-6 pt-6 border-t border-slate-200/80 dark:border-slate-800">
          {!isStudioMode && (
            <div className="bg-indigo-50/60 dark:bg-indigo-950/30 p-4 rounded-2xl border border-indigo-200/80 dark:border-indigo-900/60 flex items-start gap-3 text-xs">
              <Gift className="w-5 h-5 text-indigo-600 dark:text-indigo-400 shrink-0 mt-0.5" />
              <div className="space-y-1">
                <h4 className="font-bold text-indigo-900 dark:text-indigo-200">
                  Potentially Exempt Transfers (PETs) & HMRC 7-Year Rule
                </h4>
                <p className="text-indigo-800/90 dark:text-indigo-300/90 leading-relaxed">
                  Outright gifts to individuals above the £3,000 annual exemption become Potentially Exempt Transfers (PETs). If you survive 7 years after making the gift, it becomes 100% tax-free. If death occurs between years 3 and 7, <strong>HMRC Taper Relief</strong> reduces the tax charged on the gift.
                </p>
              </div>
            </div>
          )}

          {/* PET Gifts Log & Calculator */}
          <div className="bg-white dark:bg-slate-900 p-5 rounded-2xl border border-slate-200/80 dark:border-slate-800 space-y-4">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100 dark:border-slate-800">
              <div>
                <h4 className="font-extrabold text-slate-900 dark:text-white text-sm">
                  Substantial Non-Pension Gifts Log (Last 7 Years)
                </h4>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Record major capital gifts made to children or beneficiaries to calculate remaining IHT taper relief.
                </p>
              </div>

              {!hideInputs && (
                <button
                  type="button"
                  onClick={handleOpenAddGift}
                  className="flex items-center gap-1.5 bg-indigo-600 hover:bg-indigo-700 active:scale-95 text-white text-xs font-bold px-3.5 py-2 rounded-xl transition-all shadow-sm shadow-indigo-600/20 cursor-pointer"
                >
                  <Plus className="w-4 h-4" />
                  <span>Add Gift</span>
                </button>
              )}
            </div>

            {(iht.petGifts || []).length === 0 ? (
              <div className="p-8 text-center bg-slate-50 dark:bg-slate-800/40 rounded-xl border border-dashed border-slate-200 dark:border-slate-700 text-slate-500 text-xs space-y-2">
                <Gift className="w-8 h-8 mx-auto text-slate-400 dark:text-slate-500" />
                <p className="font-semibold text-slate-700 dark:text-slate-300">No substantial gifts recorded</p>
                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  Click the <strong>Add Gift</strong> button to log a Potentially Exempt Transfer (PET) and calculate HMRC 7-year taper relief.
                </p>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 uppercase text-[10px] font-extrabold">
                    <tr>
                      <th className="p-2.5">Gift Recipient / Details</th>
                      <th className="p-2.5">Gift Amount (£)</th>
                      <th className="p-2.5">Years Elapsed</th>
                      <th className="p-2.5">HMRC Taper Relief %</th>
                      <th className="p-2.5">IHT Tax Status</th>
                      {!hideInputs && <th className="p-2.5 text-right">Actions</th>}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {(iht.petGifts || []).map((g) => {
                      let taperPct = '0% Relief (Full 40% Tax)';
                      let badgeColor = 'bg-rose-100 text-rose-700 dark:bg-rose-950 dark:text-rose-300';
                      const years = g.yearsAgo || 0;
                      const amt = g.amount || 0;

                      if (years >= 7) {
                        taperPct = '100% Relief (100% Tax-Free)';
                        badgeColor = 'bg-primary-100 text-primary-700 dark:bg-primary-950 dark:text-primary-300';
                      } else if (years >= 6) {
                        taperPct = '80% Taper Relief (8% Effective Tax)';
                        badgeColor = 'bg-teal-100 text-teal-700 dark:bg-teal-950 dark:text-teal-300';
                      } else if (years >= 5) {
                        taperPct = '60% Taper Relief (16% Effective Tax)';
                        badgeColor = 'bg-sky-100 text-sky-700 dark:bg-sky-950 dark:text-sky-300';
                      } else if (years >= 4) {
                        taperPct = '40% Taper Relief (24% Effective Tax)';
                        badgeColor = 'bg-indigo-100 text-indigo-700 dark:bg-indigo-950 dark:text-indigo-300';
                      } else if (years >= 3) {
                        taperPct = '20% Taper Relief (32% Effective Tax)';
                        badgeColor = 'bg-amber-100 text-amber-700 dark:bg-amber-950 dark:text-amber-300';
                      }

                      return (
                        <tr key={g.id} className="hover:bg-slate-50/60 dark:hover:bg-slate-800/40 transition-colors">
                          <td className="p-2.5 font-bold text-slate-800 dark:text-slate-200">
                            {g.recipient || 'Beneficiary'}
                          </td>
                          <td className="p-2.5 font-bold text-slate-900 dark:text-white">
                            £{amt.toLocaleString()}
                          </td>
                          <td className="p-2.5 font-semibold text-slate-700 dark:text-slate-300">
                            {years} {years === 1 ? 'Year' : 'Years'} Ago {years >= 7 ? '(Exempt)' : ''}
                          </td>
                          <td className="p-2.5">
                            <span className={`px-2 py-0.5 rounded-md font-bold text-[10px] ${badgeColor}`}>
                              {taperPct}
                            </span>
                          </td>
                          <td className="p-2.5 font-medium text-slate-600 dark:text-slate-400">
                            {g.yearsAgo >= 7 ? 'Fully Exempt from Estate' : 'Uses NRB Allowance First'}
                          </td>
                          {!hideInputs && (
                            <td className="p-2.5 text-right">
                              <div className="flex items-center justify-end gap-1">
                                <button
                                  type="button"
                                  onClick={() => handleOpenEditGift(g)}
                                  title="Edit gift details"
                                  className="p-1.5 text-slate-400 hover:text-indigo-600 dark:hover:text-indigo-400 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
                                >
                                  <Edit2 className="w-3.5 h-3.5" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => handleRemovePetGift(g.id)}
                                  title="Delete gift entry"
                                  className="p-1.5 text-slate-400 hover:text-rose-600 rounded-lg hover:bg-rose-50 dark:hover:bg-rose-950/40 transition-colors"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              </div>
                            </td>
                          )}
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>

        {/* Popout Modal Window: Add / Edit Gift */}
        {isGiftModalOpen && (
          <div className="fixed inset-0 z-[200] flex items-center justify-center p-4 bg-slate-950/75 backdrop-blur-xs animate-in fade-in duration-150">
            <div
              className="bg-white dark:bg-slate-900 rounded-2xl shadow-2xl border border-slate-200 dark:border-slate-800 max-w-lg w-full overflow-hidden animate-in zoom-in-95 duration-150"
              role="dialog"
              aria-modal="true"
            >
              {/* Modal Header */}
              <div className="flex items-center justify-between p-5 border-b border-slate-100 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-850/50">
                <div className="flex items-center gap-3">
                  <div className="w-9 h-9 rounded-xl bg-indigo-100 dark:bg-indigo-950 flex items-center justify-center text-indigo-600 dark:text-indigo-400">
                    <Gift className="w-5 h-5" />
                  </div>
                  <div>
                    <h3 className="text-base font-extrabold text-slate-900 dark:text-white">
                      {editingGiftId ? 'Edit Non-Pension Gift' : 'Add Non-Pension Capital Gift (PET)'}
                    </h3>
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      Record capital gifts made within the last 7 years
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setIsGiftModalOpen(false)}
                  className="p-2 rounded-xl text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              {/* Modal Body Form */}
              <form onSubmit={handleSaveGift} className="p-5 space-y-4">
                {/* Recipient Input */}
                <div className="space-y-1.5">
                  <label className="block text-xs font-bold text-slate-700 dark:text-slate-200">
                    Gift Recipient & Purpose
                  </label>
                  <input
                    type="text"
                    required
                    placeholder="e.g. Eldest daughter (house deposit), Son (wedding gift)"
                    value={giftForm.recipient}
                    onChange={(e) => setGiftForm({ ...giftForm, recipient: e.target.value })}
                    className="w-full px-3.5 py-2.5 text-xs bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl font-medium text-slate-900 dark:text-white focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                  />
                </div>

                {/* Gift Amount Input */}
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <label className="block text-xs font-bold text-slate-700 dark:text-slate-200">
                      Gift Amount (£)
                    </label>
                    <span className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                      Above £3k annual exemption
                    </span>
                  </div>
                  <div className="relative">
                    <span className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400 font-bold text-sm">
                      £
                    </span>
                    <input
                      type="number"
                      min={100}
                      step={1000}
                      required
                      value={giftForm.amount || ''}
                      onChange={(e) => setGiftForm({ ...giftForm, amount: Number(e.target.value) })}
                      className="w-full pl-8 pr-3.5 py-2.5 text-sm bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl font-extrabold text-slate-900 dark:text-white focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                    />
                  </div>

                  {/* Quick Preset Buttons */}
                  <div className="flex flex-wrap gap-1.5 pt-1">
                    {[10000, 25000, 50000, 100000, 250000].map((preset) => (
                      <button
                        key={preset}
                        type="button"
                        onClick={() => setGiftForm({ ...giftForm, amount: preset })}
                        className={`text-[10px] font-bold px-2 py-1 rounded-lg border transition-colors ${
                          giftForm.amount === preset
                            ? 'bg-indigo-50 dark:bg-indigo-950/80 border-indigo-300 dark:border-indigo-700 text-indigo-700 dark:text-indigo-300'
                            : 'bg-slate-100 dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-400 hover:bg-slate-200 dark:hover:bg-slate-700'
                        }`}
                      >
                        £{preset >= 1000 ? `${preset / 1000}k` : preset}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Years Elapsed Selector */}
                <div className="space-y-1.5">
                  <label className="block text-xs font-bold text-slate-700 dark:text-slate-200">
                    Time Elapsed Since Gift Made
                  </label>
                  <select
                    value={giftForm.yearsAgo}
                    onChange={(e) => setGiftForm({ ...giftForm, yearsAgo: Number(e.target.value) })}
                    className="w-full px-3.5 py-2.5 text-xs bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl font-semibold text-slate-900 dark:text-white focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                  >
                    <option value={0}>Within last 12 months (0 years ago — 0% Relief / 40% Full Tax)</option>
                    <option value={1}>1 Year Ago (0% Relief / 40% Full Tax)</option>
                    <option value={2}>2 Years Ago (0% Relief / 40% Full Tax)</option>
                    <option value={3}>3 Years Ago (20% Taper Relief — 32% Effective Tax)</option>
                    <option value={4}>4 Years Ago (40% Taper Relief — 24% Effective Tax)</option>
                    <option value={5}>5 Years Ago (60% Taper Relief — 16% Effective Tax)</option>
                    <option value={6}>6 Years Ago (80% Taper Relief — 8% Effective Tax)</option>
                    <option value={7}>7+ Years Ago (100% Relief — 100% Tax-Free Exempt)</option>
                  </select>
                </div>

                {/* Live Taper Relief Calculation Box */}
                {(() => {
                  let reliefText = '0% Taper Relief (40% Standard IHT Tax)';
                  let reliefClass = 'text-rose-600 dark:text-rose-400';
                  let desc = 'Gifts made within 0–3 years before death receive no taper relief and use up Nil Rate Band allowances first.';

                  if (giftForm.yearsAgo >= 7) {
                    reliefText = '100% Taper Relief (100% Tax-Free)';
                    reliefClass = 'text-primary-600 dark:text-primary-400';
                    desc = 'This gift has survived the full 7-year HMRC rule and is completely outside your taxable estate.';
                  } else if (giftForm.yearsAgo === 6) {
                    reliefText = '80% Taper Relief (8% Effective IHT Tax)';
                    reliefClass = 'text-teal-600 dark:text-teal-400';
                    desc = 'Year 6 gifts receive 80% HMRC taper relief, reducing IHT tax from 40% down to 8%.';
                  } else if (giftForm.yearsAgo === 5) {
                    reliefText = '60% Taper Relief (16% Effective IHT Tax)';
                    reliefClass = 'text-sky-600 dark:text-sky-400';
                    desc = 'Year 5 gifts receive 60% HMRC taper relief, reducing IHT tax from 40% down to 16%.';
                  } else if (giftForm.yearsAgo === 4) {
                    reliefText = '40% Taper Relief (24% Effective IHT Tax)';
                    reliefClass = 'text-indigo-600 dark:text-indigo-400';
                    desc = 'Year 4 gifts receive 40% HMRC taper relief, reducing IHT tax from 40% down to 24%.';
                  } else if (giftForm.yearsAgo === 3) {
                    reliefText = '20% Taper Relief (32% Effective IHT Tax)';
                    reliefClass = 'text-amber-600 dark:text-amber-400';
                    desc = 'Year 3 gifts receive 20% HMRC taper relief, reducing IHT tax from 40% down to 32%.';
                  }

                  return (
                    <div className="p-3.5 bg-slate-100 dark:bg-slate-800/80 rounded-xl border border-slate-200 dark:border-slate-700 space-y-1">
                      <div className="flex items-center justify-between text-xs">
                        <span className="text-slate-500 dark:text-slate-400 font-semibold">HMRC 7-Year Status:</span>
                        <span className={`font-extrabold ${reliefClass}`}>{reliefText}</span>
                      </div>
                      <p className="text-[11px] text-slate-600 dark:text-slate-400 leading-relaxed">
                        {desc}
                      </p>
                    </div>
                  );
                })()}

                {/* Modal Footer Buttons */}
                <div className="flex items-center justify-end gap-2.5 pt-3 border-t border-slate-100 dark:border-slate-800">
                  <button
                    type="button"
                    onClick={() => setIsGiftModalOpen(false)}
                    className="px-4 py-2 text-xs font-bold text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-xl transition-colors cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    className="flex items-center gap-1.5 px-5 py-2 bg-indigo-600 hover:bg-indigo-700 active:scale-95 text-white text-xs font-bold rounded-xl transition-all shadow-sm shadow-indigo-600/20 cursor-pointer"
                  >
                    <Check className="w-4 h-4" />
                    <span>{editingGiftId ? 'Save Gift Changes' : 'Add Gift to Log'}</span>
                  </button>
                </div>
              </form>
            </div>
          </div>
        )}

        {/* State Pension Age (SPA) Surplus Spending & IHT Reduction Checkpoint */}
        {spaCheckpoint && (
          <div className="rounded-2xl bg-gradient-to-br from-emerald-50/90 via-teal-50/70 to-indigo-50/60 dark:from-emerald-950/30 dark:via-teal-950/20 dark:to-indigo-950/30 border border-emerald-200 dark:border-emerald-800/70 p-4 sm:p-5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Sparkles className="w-5 h-5 text-emerald-600 dark:text-emerald-400 shrink-0" />
                <h4 className="font-extrabold text-slate-900 dark:text-white text-sm">
                  State Pension Age (SPA) Surplus Spending &amp; IHT Arbitrage Checkpoint
                </h4>
              </div>
              <span className="text-[10px] font-black uppercase px-2.5 py-0.5 rounded-full bg-emerald-100 dark:bg-emerald-900/70 text-emerald-800 dark:text-emerald-200">
                Conditional @ Age {spaCheckpoint.spaStartAge}
              </span>
            </div>

            <p className="text-xs text-slate-700 dark:text-slate-200 leading-relaxed">
              Your plan projects a {spaCheckpoint.isSecondDeathBasis ? '2nd-death' : 'final'} IHT bill of{' '}
              <strong>£{spaCheckpoint.finalIhtNominal.toLocaleString()}</strong> (<strong>£{spaCheckpoint.finalIhtReal.toLocaleString()}</strong> Today&apos;s £) by Age {spaCheckpoint.evalAge}, backed by{' '}
              <strong>£{spaCheckpoint.spendableIhtSurplusReal.toLocaleString()}</strong> (Today&apos;s £) of spendable liquid wealth above your tax-free allowances ({spaCheckpoint.pensionSharePct}% in DC pensions).
              Stay disciplined through early retirement (pre-SPA sequence-risk window), then review at <strong>Age {spaCheckpoint.spaStartAge}</strong> once State Pensions lock in:
            </p>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
              <div className="rounded-xl bg-white/85 dark:bg-slate-900/70 border border-emerald-200/70 dark:border-emerald-800/50 p-3">
                <div className="text-[10px] font-bold uppercase text-slate-500 dark:text-slate-400">
                  Extra Post-SPA Spending (Ages {spaCheckpoint.spaStartAge}–{spaCheckpoint.windowEndAge})
                </div>
                <div className="text-base font-black text-emerald-700 dark:text-emerald-400 mt-0.5">
                  +£{spaCheckpoint.netAnnualExtraSpendReal.toLocaleString()}/yr
                </div>
                <div className="text-[10px] text-slate-500 dark:text-slate-400">
                  Net Today&apos;s £ (PV-discounted for lost compounding{spaCheckpoint.wasBasicBandCapped ? ' & capped in 20% band' : ''})
                </div>
              </div>
              <div className="rounded-xl bg-white/85 dark:bg-slate-900/70 border border-emerald-200/70 dark:border-emerald-800/50 p-3">
                <div className="text-[10px] font-bold uppercase text-slate-500 dark:text-slate-400">
                  Est. HMRC Tax Arbitrage Saved
                </div>
                <div className="text-base font-black text-indigo-700 dark:text-indigo-400 mt-0.5">
                  £{spaCheckpoint.estTaxSavedReal.toLocaleString()}
                </div>
                <div className="text-[10px] text-slate-500 dark:text-slate-400">
                  Today&apos;s £ (20% drawdown vs 40%–67% death tax)
                </div>
              </div>
              <div className="rounded-xl bg-white/85 dark:bg-slate-900/70 border border-emerald-200/70 dark:border-emerald-800/50 p-3">
                <div className="text-[10px] font-bold uppercase text-slate-500 dark:text-slate-400">
                  Alternative Legacy Options
                </div>
                <div className="text-xs font-extrabold text-slate-800 dark:text-slate-100 mt-1">
                  Lifestyle Upgrades · Exempt Surplus Gifts{!spaCheckpoint.charityRateAlreadyUnlocked ? ' · 10% Charity (36% IHT)' : ''}
                </div>
              </div>
            </div>
          </div>
        )}

        {/* Death Benefits & Tax Rules Guide Section */}
        {!isStudioMode && (
          <div className="space-y-6 pt-6 border-t border-slate-200/80 dark:border-slate-800">
            <div className="bg-slate-50/90 dark:bg-slate-800/60 rounded-2xl p-5 border border-slate-200 dark:border-slate-700/80 space-y-4">
              <div className="flex items-center gap-2 pb-3 border-b border-slate-200 dark:border-slate-700/80">
                <Info className="w-5 h-5 text-indigo-600 dark:text-indigo-400 shrink-0" />
                <h4 className="font-extrabold text-slate-900 dark:text-white text-sm">
                  Master Guide: Income Tax & Death Benefits Across Asset Types
                </h4>
              </div>

              <div className={`grid grid-cols-1 gap-4 text-xs ${isStudioMode ? "" : "md:grid-cols-2"}`}>
                
                {/* Pensions Column */}
                <div className="bg-white dark:bg-slate-900 p-4 rounded-xl border border-slate-200 dark:border-slate-800 space-y-2.5">
                  <div className="flex items-center justify-between">
                    <span className="font-extrabold text-primary-600 dark:text-primary-400 text-sm flex items-center gap-1.5">
                      <Coins className="w-4 h-4" />
                      <span>Pensions (SIPP & DC)</span>
                    </span>
                    <span className="text-[10px] font-black uppercase bg-primary-100 dark:bg-primary-950 text-primary-700 dark:text-primary-300 px-2 py-0.5 rounded-full">
                      Age 75 Rule
                    </span>
                  </div>
                  
                  <ul className="space-y-2 text-slate-600 dark:text-slate-300 font-medium">
                    <li className="flex items-start gap-2">
                      <span className="text-primary-500 font-bold">•</span>
                      <span>
                        <strong className="text-slate-900 dark:text-white">Death Before Age 75 &amp; LSDBA (£1,073,100):</strong> Lump-sum death benefits are Income Tax-free up to remaining LSDBA (£1,073,100 standard cap reduced £1-for-£1 by lifetime tax-free lump sums). <strong className="text-primary-600 dark:text-primary-400">Designating pre-75 DC death benefits to Beneficiary Flexi-Access Drawdown (FAD) avoids LSDBA lump-sum tax testing.</strong>
                      </span>
                    </li>
                    <li className="flex items-start gap-2">
                      <span className="text-amber-500 font-bold">•</span>
                      <span>
                        <strong className="text-slate-900 dark:text-white">Death Age 75 or Older:</strong> Beneficiary withdrawals are taxed as <strong className="text-amber-600 dark:text-amber-400">Income Tax at the beneficiary's marginal rate</strong> (20%, 40%, or 45%).
                      </span>
                    </li>
                    <li className="flex items-start gap-2 text-[11px] text-slate-500 dark:text-slate-400 pt-1 border-t border-slate-100 dark:border-slate-800">
                      <span>
                        <em>Finance Act 2026 s.71 (from 6 April 2027):</em> Unused pension pots enter the estate for 40% IHT (IHT thresholds frozen through 2030/31), followed by marginal Income Tax if drawn post-75.
                      </span>
                    </li>
                  </ul>
                </div>

                {/* ISAs Column */}
                <div className="bg-white dark:bg-slate-900 p-4 rounded-xl border border-slate-200 dark:border-slate-800 space-y-2.5">
                  <div className="flex items-center justify-between">
                    <span className="font-extrabold text-indigo-600 dark:text-indigo-400 text-sm flex items-center gap-1.5">
                      <Sparkles className="w-4 h-4 text-indigo-500" />
                      <span>ISAs & Cash Savings</span>
                    </span>
                    <span className="text-[10px] font-black uppercase bg-indigo-100 dark:bg-indigo-950 text-indigo-700 dark:text-indigo-300 px-2 py-0.5 rounded-full">
                      Spousal APS
                    </span>
                  </div>

                  <ul className="space-y-2 text-slate-600 dark:text-slate-300 font-medium">
                    <li className="flex items-start gap-2">
                      <span className="text-indigo-500 font-bold">•</span>
                      <span>
                        <strong className="text-slate-900 dark:text-white">Spousal Transfer (APS):</strong> Surviving spouses receive an <strong className="text-indigo-600 dark:text-indigo-400">Additional Permitted Subscription</strong> allowance, keeping inherited ISAs 100% tax-free indefinitely.
                      </span>
                    </li>
                    <li className="flex items-start gap-2">
                      <span className="text-slate-500 font-bold">•</span>
                      <span>
                        <strong className="text-slate-900 dark:text-white">Non-Spouse Heirs:</strong> <strong className="text-primary-600 dark:text-primary-400">No Income Tax</strong> is charged on the inherited capital lump sum upon death, but ISA tax wrapper status ends.
                      </span>
                    </li>
                    <li className="flex items-start gap-2 text-[11px] text-slate-500 dark:text-slate-400 pt-1 border-t border-slate-100 dark:border-slate-800">
                      <span>
                        Subsequent growth, interest, and dividends earned post-distribution outside an ISA wrapper are subject to standard CGT and Income Tax.
                      </span>
                    </li>
                  </ul>
                </div>

              </div>
            </div>
          </div>
        )}

    </div>
  );
};
