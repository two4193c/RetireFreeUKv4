import React, { useState } from 'react';
import { UserProfile, InvestmentPots, CustomTaxBandOverrides } from '../types';
import { getPensionAccessAge, getPartnerPensionAccessAge } from '../utils/ukTaxEngine';
import { getProjectionEndAge } from '../utils/projectionEngine';
import { DEFAULT_CUSTOM_TAX_BANDS } from '../utils/defaultData';
import { RetirementTargetInput } from './RetirementTargetInput';
import { CurrencyInput } from './CurrencyInput';
import { calculateRetirementDateFromAge, calculateAgeFromRetirementDate } from '../utils/dateAgeUtils';
import { User, Heart, Users, HelpCircle, AlertTriangle, ShieldCheck, Sliders, RotateCcw, Receipt, Percent, Sparkles, CheckCircle2 } from 'lucide-react';

interface ProfileInputsProps {
  isStudioMode?: boolean;
  profile: UserProfile;
  onChange: (updatedProfile: UserProfile) => void;
  pots?: InvestmentPots;
}

export const ProfileInputs: React.FC<ProfileInputsProps> = ({ profile, onChange, pots, isStudioMode }) => {
  const isCouple = Boolean(profile.isCouplePlanning);

  const updateField = <K extends keyof UserProfile>(key: K, value: UserProfile[K]) => {
    onChange({
      ...profile,
      [key]: value,
    });
  };

  // Compute current age from DOB if DOB changes for Primary
  const handleDobChange = (dobStr: string) => {
    if (!dobStr) return;
    const dob = new Date(dobStr);
    if (isNaN(dob.getTime())) return;
    
    const today = new Date();
    let age = today.getFullYear() - dob.getFullYear();
    const m = today.getMonth() - dob.getMonth();
    if (m < 0 || (m === 0 && today.getDate() < dob.getDate())) {
      age--;
    }
    const computedAge = Math.max(18, age);

    let updatedRetAge = profile.targetRetirementAge;
    let updatedRetDate = profile.targetRetirementDate;
    if (profile.targetRetirementInputMode === 'date' && profile.targetRetirementDate) {
      const computed = calculateAgeFromRetirementDate(dobStr, computedAge, profile.targetRetirementDate);
      updatedRetAge = Math.min(95, Math.max(computedAge + 1, computed.targetAge));
    } else {
      updatedRetDate = calculateRetirementDateFromAge(dobStr, computedAge, profile.targetRetirementAge || 60);
    }

    onChange({
      ...profile,
      dateOfBirth: dobStr,
      currentAge: computedAge,
      targetRetirementAge: updatedRetAge,
      targetRetirementDate: updatedRetDate,
    });
  };

  // Compute partner current age from DOB if DOB changes for Partner
  const handlePartnerDobChange = (dobStr: string) => {
    if (!dobStr) return;
    const dob = new Date(dobStr);
    if (isNaN(dob.getTime())) return;
    
    const today = new Date();
    let age = today.getFullYear() - dob.getFullYear();
    const m = today.getMonth() - dob.getMonth();
    if (m < 0 || (m === 0 && today.getDate() < dob.getDate())) {
      age--;
    }
    const computedAge = Math.max(18, age);

    let updatedPartnerRetAge = profile.partnerTargetRetirementAge ?? 60;
    let updatedPartnerRetDate = profile.partnerTargetRetirementDate;
    if (profile.partnerTargetRetirementInputMode === 'date' && profile.partnerTargetRetirementDate) {
      const computed = calculateAgeFromRetirementDate(dobStr, computedAge, profile.partnerTargetRetirementDate);
      updatedPartnerRetAge = Math.min(95, Math.max(computedAge + 1, computed.targetAge));
    } else {
      updatedPartnerRetDate = calculateRetirementDateFromAge(dobStr, computedAge, updatedPartnerRetAge);
    }

    onChange({
      ...profile,
      partnerDateOfBirth: dobStr,
      partnerCurrentAge: computedAge,
      partnerTargetRetirementAge: updatedPartnerRetAge,
      partnerTargetRetirementDate: updatedPartnerRetDate,
    });
  };

  const primaryAccessAge = getPensionAccessAge(profile);
  const isPrimaryEarlyRetirement = profile.targetRetirementAge < primaryAccessAge;

  const partnerAccessAge = isCouple ? getPartnerPensionAccessAge(profile) : 57;
  const partnerAge = profile.partnerCurrentAge ?? 35;
  const partnerRetireAge = profile.partnerTargetRetirementAge ?? 60;
  const isPartnerEarlyRetirement = isCouple && partnerRetireAge < partnerAccessAge;

  const effectiveLifeExpectancy = profile.lifeExpectancyAge ?? 90;
  const isPrimaryHorizonInvalid = profile.targetRetirementAge >= effectiveLifeExpectancy;
  const isPartnerHorizonInvalid = isCouple && partnerRetireAge >= effectiveLifeExpectancy;

  const effectivePrimaryNmpa = profile.pensionAccessAge ?? profile.protectedPensionAccessAge ?? primaryAccessAge;
  const effectivePartnerNmpa = profile.partnerPensionAccessAge ?? profile.partnerProtectedPensionAccessAge ?? partnerAccessAge;

  const [primaryNmpaFocused, setPrimaryNmpaFocused] = useState(false);
  const [primaryNmpaDraft, setPrimaryNmpaDraft] = useState(String(effectivePrimaryNmpa));

  const [partnerNmpaFocused, setPartnerNmpaFocused] = useState(false);
  const [partnerNmpaDraft, setPartnerNmpaDraft] = useState(String(effectivePartnerNmpa));

  const [partnerSalaryFocused, setPartnerSalaryFocused] = useState(false);
  const [partnerSalaryDraft, setPartnerSalaryDraft] = useState(String(profile.partnerGrossAnnualSalary ?? 35000));

  const primaryNmpaNumeric = primaryNmpaFocused
    ? (primaryNmpaDraft.trim() === '' ? null : Number(primaryNmpaDraft))
    : effectivePrimaryNmpa;
  const isPrimaryNmpaOutOfRange =
    primaryNmpaNumeric !== null &&
    Number.isFinite(primaryNmpaNumeric) &&
    (primaryNmpaNumeric < 50 || primaryNmpaNumeric > 75);

  const partnerNmpaNumeric = partnerNmpaFocused
    ? (partnerNmpaDraft.trim() === '' ? null : Number(partnerNmpaDraft))
    : effectivePartnerNmpa;
  const isPartnerNmpaOutOfRange =
    isCouple &&
    partnerNmpaNumeric !== null &&
    Number.isFinite(partnerNmpaNumeric) &&
    (partnerNmpaNumeric < 50 || partnerNmpaNumeric > 75);

  const handlePrimaryNmpaChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const raw = e.target.value;
    setPrimaryNmpaDraft(raw);
    if (raw.trim() === '') return;
    const val = Number(raw);
    if (Number.isFinite(val) && val > 0) {
      onChange({
        ...profile,
        pensionAccessAge: val,
        protectedPensionAccessAge: val,
      });
    }
  };

  const handlePrimaryNmpaBlur = () => {
    setPrimaryNmpaFocused(false);
    const raw = primaryNmpaDraft.trim();
    if (raw === '') {
      setPrimaryNmpaDraft(String(primaryAccessAge));
      onChange({
        ...profile,
        pensionAccessAge: undefined,
        protectedPensionAccessAge: undefined,
      });
      return;
    }
    const parsed = Number(raw);
    if (Number.isFinite(parsed)) {
      const clamped = Math.min(75, Math.max(50, Math.round(parsed)));
      setPrimaryNmpaDraft(String(clamped));
      if (clamped !== effectivePrimaryNmpa || parsed !== clamped) {
        onChange({
          ...profile,
          pensionAccessAge: clamped,
          protectedPensionAccessAge: clamped,
        });
      }
    }
  };

  const handlePartnerNmpaChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const raw = e.target.value;
    setPartnerNmpaDraft(raw);
    if (raw.trim() === '') return;
    const val = Number(raw);
    if (Number.isFinite(val) && val > 0) {
      onChange({
        ...profile,
        partnerPensionAccessAge: val,
        partnerProtectedPensionAccessAge: val,
      });
    }
  };

  const handlePartnerNmpaBlur = () => {
    setPartnerNmpaFocused(false);
    const raw = partnerNmpaDraft.trim();
    if (raw === '') {
      setPartnerNmpaDraft(String(partnerAccessAge));
      onChange({
        ...profile,
        partnerPensionAccessAge: undefined,
        partnerProtectedPensionAccessAge: undefined,
      });
      return;
    }
    const parsed = Number(raw);
    if (Number.isFinite(parsed)) {
      const clamped = Math.min(75, Math.max(50, Math.round(parsed)));
      setPartnerNmpaDraft(String(clamped));
      if (clamped !== effectivePartnerNmpa || parsed !== clamped) {
        onChange({
          ...profile,
          partnerPensionAccessAge: clamped,
          protectedPensionAccessAge: profile.protectedPensionAccessAge,
          partnerProtectedPensionAccessAge: clamped,
        });
      }
    }
  };

  return (
    <div className={`bg-white dark:bg-slate-900 shadow-xs border border-slate-200 dark:border-slate-800 transition-colors ${
      isStudioMode ? 'rounded-2xl p-4 sm:p-5 space-y-4' : 'rounded-3xl p-6 space-y-6'
    }`}>
      {/* SECTION HEADER & NMPA BADGES */}
      <div className={`flex flex-col justify-between gap-3 pb-3 border-b border-slate-100 dark:border-slate-800 ${isStudioMode ? "" : "sm:flex-row sm:items-center"}`}>
        <div className="flex items-center gap-2.5">
          <div className="w-8 h-8 rounded-xl bg-primary-100 dark:bg-primary-950/80 text-primary-700 dark:text-primary-400 flex items-center justify-center border border-primary-200/50 dark:border-primary-800/50 shrink-0">
            <User className="w-4 h-4 text-primary-600 dark:text-primary-400" />
          </div>
          <div>
            <h2 className="font-bold text-slate-800 dark:text-slate-100 text-sm sm:text-base">
              Personal Profile & NMPA Timeline
            </h2>
            {!isStudioMode && (
              <p className="text-xs text-slate-400 dark:text-slate-500">
                {isCouple
                  ? 'Primary & Partner ages, earnings, NMPA pension access rules & tax parameters'
                  : 'Date of birth, salary, target retirement age, pension access & tax parameters'}
              </p>
            )}
          </div>
        </div>

        {/* NMPA Access Age Badges */}
        {isStudioMode ? (
          <div className="flex items-center gap-2 self-start sm:self-auto">
            <div className="flex items-center gap-1.5 bg-primary-50 dark:bg-primary-950/60 border border-primary-200/80 dark:border-primary-800/60 px-2.5 py-1 rounded-xl">
              <ShieldCheck className="w-3.5 h-3.5 text-primary-600 dark:text-primary-400 shrink-0" />
              <span className="text-[11px] text-slate-600 dark:text-slate-300 font-medium">
                {isCouple ? `${profile.name || 'Primary'}:` : 'NMPA Access:'}
              </span>
              <span className="text-[11px] font-extrabold text-primary-700 dark:text-primary-400">
                {profile.pensionAccessAge ?? profile.protectedPensionAccessAge ?? primaryAccessAge}
              </span>
            </div>
            {isCouple && (
              <div className="flex items-center gap-1.5 bg-indigo-50/80 dark:bg-indigo-950/60 border border-indigo-200/80 dark:border-indigo-800/60 px-2.5 py-1 rounded-xl">
                <Heart className="w-3 h-3 text-rose-500 fill-rose-500/20 shrink-0" />
                <span className="text-[11px] text-indigo-900 dark:text-indigo-300 font-medium">
                  {profile.partnerName || 'Partner'}:
                </span>
                <span className="text-[11px] font-extrabold text-indigo-700 dark:text-indigo-400">
                  {profile.partnerPensionAccessAge ?? profile.partnerProtectedPensionAccessAge ?? partnerAccessAge}
                </span>
              </div>
            )}
          </div>
        ) : (
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center gap-2 bg-slate-50 dark:bg-slate-800/60 border border-slate-200/80 dark:border-slate-700/60 px-3 py-1.5 rounded-2xl">
              <ShieldCheck className="w-4 h-4 text-primary-600 dark:text-primary-400" />
              <div className="text-xs">
                <span className="text-slate-500 dark:text-slate-400 font-medium">
                  {isCouple ? `${profile.name || 'Primary'}: ` : 'Pension Access Age: '}
                </span>
                <span className="font-extrabold text-primary-700 dark:text-primary-400">
                  {primaryAccessAge}
                </span>
                <span className="text-[10px] text-slate-400 dark:text-slate-500 ml-1">
                  ({primaryAccessAge === 57 ? 'Born ≥ 6 Apr 1973' : 'Born < 6 Apr 1973'})
                </span>
              </div>
            </div>

            {isCouple && (
              <div className="flex items-center gap-2 bg-indigo-50/80 dark:bg-indigo-950/60 border border-indigo-200/80 dark:border-indigo-800/60 px-3 py-1.5 rounded-2xl">
                <Heart className="w-3.5 h-3.5 text-rose-500 fill-rose-500/20" />
                <div className="text-xs">
                  <span className="text-indigo-900 dark:text-indigo-300 font-medium">
                    {profile.partnerName || 'Partner'}:{' '}
                  </span>
                  <span className="font-extrabold text-indigo-700 dark:text-indigo-400">
                    {partnerAccessAge}
                  </span>
                  <span className="text-[10px] text-indigo-400 dark:text-indigo-400/80 ml-1">
                    ({partnerAccessAge === 57 ? 'Born ≥ 6 Apr 1973' : 'Born < 6 Apr 1973'})
                  </span>
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {/* PRIMARY & PARTNER PROFILE INPUTS */}
      {isCouple ? (
        <div className={`grid grid-cols-1 gap-4 ${isStudioMode ? "" : "lg:grid-cols-2"}`}>
          {/* PRIMARY USER CARD */}
          <div className="bg-slate-50/70 dark:bg-slate-800/40 rounded-2xl p-4 sm:p-5 border border-slate-200/80 dark:border-slate-700/60 space-y-4">
            <div className="flex items-center justify-between pb-2 border-b border-slate-200/60 dark:border-slate-700/60">
              <div className="flex items-center gap-2">
                <User className="w-4 h-4 text-primary-600 dark:text-primary-400" />
                <h3 className="font-extrabold text-slate-800 dark:text-slate-100 text-sm">
                  Primary Profile & NMPA Timeline
                </h3>
              </div>
              <span className="text-[10px] font-black uppercase tracking-wider bg-primary-100 dark:bg-primary-950 text-primary-700 dark:text-primary-300 px-2 py-0.5 rounded-full">
                Primary
              </span>
            </div>

            <div className={`grid grid-cols-1 gap-4 sm:grid-cols-2`}>
              {/* Primary Name */}
              <div className="space-y-1.5">
                <label htmlFor="primary-name" className="text-xs font-bold text-slate-700 dark:text-slate-300">Primary Name</label>
                <input
                  id="primary-name"
                  type="text"
                  value={profile.name || ''}
                  onChange={(e) => updateField('name', e.target.value)}
                  placeholder="e.g. Alex"
                  className="w-full px-3 py-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl text-xs font-bold text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-primary-500/20 focus:border-primary-500"
                />
              </div>

              {/* Primary DOB */}
              <div className="space-y-1.5">
                <label htmlFor="primary-dob" className="text-xs font-bold text-slate-700 dark:text-slate-300 flex items-center justify-between">
                  <span>Date of Birth</span>
                  <span className="text-[10px] text-primary-600 dark:text-primary-400 font-bold uppercase bg-primary-50 dark:bg-primary-950/80 px-1.5 py-0.5 rounded-md border border-primary-200/60 dark:border-primary-800/60">Age {profile.currentAge}</span>
                </label>
                <input
                  id="primary-dob"
                  type="date"
                  value={profile.dateOfBirth || ''}
                  onChange={(e) => handleDobChange(e.target.value)}
                  className="w-full px-3 py-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl text-xs font-bold text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-primary-500/20 focus:border-primary-500"
                />
              </div>

              {/* Primary Gross Annual Salary */}
              <div className="space-y-1.5">
                <label htmlFor="primary-salary" className="text-xs font-bold text-slate-700 dark:text-slate-300 flex items-center justify-between">
                  <span>Gross Annual Salary</span>
                  <span className="text-[10px] text-slate-400 dark:text-slate-500 uppercase font-semibold">Pre-tax</span>
                </label>
                <div className="relative">
                  <span className="absolute left-3 top-2 text-slate-400 dark:text-slate-500 font-bold text-xs">£</span>
                  <CurrencyInput
                    id="primary-salary"
                    step={1000}
                    min={0}
                    value={profile.grossAnnualSalary}
                    onChange={(val) => updateField('grossAnnualSalary', val)}
                    className="w-full pl-7 pr-3 py-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl text-xs font-bold text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-primary-500/20 focus:border-primary-500"
                  />
                </div>
              </div>

              {/* Primary Target Retirement Age / Date */}
              <RetirementTargetInput
                id="primary-retire-target"
                label="Target Retirement"
                dob={profile.dateOfBirth}
                currentAge={profile.currentAge}
                targetAge={profile.targetRetirementAge}
                targetDate={profile.targetRetirementDate}
                initialMode={profile.targetRetirementInputMode || 'age'}
                accentColor="primary"
                onChange={(newAge, newDate, mode) => {
                  onChange({
                    ...profile,
                    targetRetirementAge: newAge,
                    targetRetirementDate: newDate,
                    targetRetirementInputMode: mode,
                  });
                }}
              />

              {/* Projection Horizon — single end age used by every chart and simulation */}
              <div className="space-y-1.5">
                <label htmlFor="projection-horizon-select" className="text-xs font-bold text-slate-700 dark:text-slate-300 flex items-center justify-between">
                  <span>Projection Horizon</span>
                  <span className="text-[10px] font-semibold text-slate-400">All charts</span>
                </label>
                <select
                  id="projection-horizon-select"
                  value={getProjectionEndAge(profile)}
                  onChange={(e) => {
                    const val = Number(e.target.value);
                    onChange({
                      ...profile,
                      lifeExpectancyAge: val,
                      monteCarloParams: { ...(profile.monteCarloParams || {}), maxAge: val } as UserProfile['monteCarloParams'],
                    });
                  }}
                  className="w-full px-3 py-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl text-xs font-bold text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-primary-500/20 focus:border-primary-500"
                >
                  {Array.from(new Set([85, 90, 95, 100, getProjectionEndAge(profile)])).sort((x, y) => x - y).map((a) => (
                    <option key={a} value={a}>To Age {a}</option>
                  ))}
                </select>
              </div>

              {/* Primary Private Pension Access Age Input */}
              <div className="space-y-1.5 sm:col-span-2">
                <div className="text-xs font-bold text-slate-700 dark:text-slate-300 flex items-center justify-between">
                  <label htmlFor="primary-nmpa-age">Private Pension Access Age (NMPA / Scheme Age)</label>
                  <div className="group relative">
                    <button
                      type="button"
                      aria-label="About Primary Private Pension Access Age (NMPA)"
                      className="flex items-center text-slate-400 hover:text-slate-600 dark:hover:text-slate-300 focus:outline-none focus:ring-2 focus:ring-primary-500/40 rounded-full cursor-pointer"
                    >
                      <HelpCircle className="w-3.5 h-3.5" />
                    </button>
                    <div role="tooltip" className="absolute right-0 top-5 hidden group-hover:block group-focus-within:block w-72 p-3 bg-slate-900 text-white text-[11px] rounded-xl shadow-xl z-20 font-normal leading-relaxed border border-slate-800">
                      Standard UK NMPA is <strong>55</strong> (born &lt; 6 Apr 1973) or <strong>57</strong> (born ≥ 6 Apr 1973).
                      You can enter any custom age if your scheme permits or if you hold a protected pension age (e.g. 50, 55, 56, 58, 60).
                    </div>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    id="primary-nmpa-age"
                    type="number"
                    min="50"
                    max="75"
                    value={primaryNmpaFocused ? primaryNmpaDraft : effectivePrimaryNmpa}
                    onFocus={() => {
                      setPrimaryNmpaFocused(true);
                      setPrimaryNmpaDraft(String(effectivePrimaryNmpa));
                    }}
                    onChange={handlePrimaryNmpaChange}
                    onBlur={handlePrimaryNmpaBlur}
                    onWheel={(e) => e.currentTarget.blur()}
                    placeholder={`e.g. ${primaryAccessAge}`}
                    aria-invalid={isPrimaryNmpaOutOfRange}
                    className={`w-24 px-3 py-2 bg-white dark:bg-slate-900 border rounded-xl text-xs font-extrabold text-primary-600 dark:text-primary-400 focus:outline-none focus:ring-2 ${
                      isPrimaryNmpaOutOfRange
                        ? 'border-rose-400 dark:border-rose-600 focus:ring-rose-500/20 focus:border-rose-500'
                        : 'border-slate-200 dark:border-slate-700 focus:ring-primary-500/20 focus:border-primary-500'
                    }`}
                  />
                  <div className="flex items-center gap-1">
                    {[55, 57, 58, 60].map((age) => (
                      <button
                        key={age}
                        type="button"
                        onClick={() => {
                          setPrimaryNmpaDraft(String(age));
                          onChange({
                            ...profile,
                            pensionAccessAge: age,
                            protectedPensionAccessAge: age,
                          });
                        }}
                        className={`px-2.5 py-1.5 text-xs font-bold rounded-lg border transition-all cursor-pointer ${
                          effectivePrimaryNmpa === age
                            ? 'bg-primary-600 text-white border-primary-600 shadow-xs'
                            : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800'
                        }`}
                      >
                        {age}
                      </button>
                    ))}
                  </div>
                  <span className="text-[10px] text-slate-400 dark:text-slate-500 font-medium">
                    (Standard NMPA: Age {primaryAccessAge})
                  </span>
                </div>
                {isPrimaryNmpaOutOfRange && (
                  <p role="alert" className="text-[11px] font-semibold text-rose-600 dark:text-rose-400 flex items-center gap-1.5">
                    <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                    <span>Custom pension access age must be between 50 and 75. Value will be clamped on blur.</span>
                  </p>
                )}
              </div>
            </div>

            {/* Primary Horizon Validation Warning */}
            {isPrimaryHorizonInvalid && (
              <div role="alert" className="bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800/60 rounded-2xl p-3.5 flex items-start gap-3 text-xs text-rose-900 dark:text-rose-200 mt-3">
                <AlertTriangle className="w-5 h-5 text-rose-600 dark:text-rose-400 shrink-0 mt-0.5" />
                <div>
                  <p className="font-bold">Target Retirement Age Exceeds Projection Horizon</p>
                  <p className="mt-0.5 text-rose-800 dark:text-rose-300 leading-relaxed">
                    Target retirement age (<strong>{profile.targetRetirementAge}</strong>) must be lower than the projection horizon (<strong>Age {effectiveLifeExpectancy}</strong>). Lower the target retirement age or increase the projection horizon.
                  </p>
                </div>
              </div>
            )}

            {/* Primary Early Retirement Access Notice */}
            {isPrimaryEarlyRetirement && (
              <div className="bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/60 rounded-2xl p-3.5 flex items-start gap-3 text-xs text-amber-900 dark:text-amber-200 mt-3">
                <AlertTriangle className="w-5 h-5 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                <div>
                  <p className="font-bold">Early Retirement Access Notice ({profile.name || 'Primary User'})</p>
                  <p className="mt-0.5 text-amber-800 dark:text-amber-300 leading-relaxed">
                    You plan to retire at age <strong>{profile.targetRetirementAge}</strong>, but under UK Normal Minimum Pension Age (NMPA) rules, private pensions cannot be drawn until age <strong>{primaryAccessAge}</strong>.
                    In years {profile.targetRetirementAge} to {primaryAccessAge - 1}, your income will be drawn exclusively from <strong>ISAs and Cash pots</strong>.
                  </p>
                </div>
              </div>
            )}
          </div>

          {/* PARTNER USER CARD */}
          <div className="bg-indigo-50/50 dark:bg-indigo-950/30 rounded-2xl p-4 sm:p-5 border border-indigo-100 dark:border-indigo-900/50 space-y-4">
            <div className="flex items-center justify-between pb-2 border-b border-indigo-100 dark:border-indigo-900/50">
              <div className="flex items-center gap-2">
                <Heart className="w-4 h-4 text-rose-500 fill-rose-500/20" />
                <h3 className="font-extrabold text-indigo-950 dark:text-indigo-100 text-sm">
                  Partner Profile & Earnings
                </h3>
              </div>
              <span className="text-[10px] font-black uppercase tracking-wider bg-rose-100 dark:bg-rose-950 text-rose-700 dark:text-rose-300 px-2 py-0.5 rounded-full">
                Partner
              </span>
            </div>

            <div className={`grid grid-cols-1 gap-4 sm:grid-cols-2`}>
              {/* Partner Name */}
              <div className="space-y-1.5">
                <label htmlFor="partner-name" className="text-xs font-bold text-slate-700 dark:text-slate-300">Partner Name</label>
                <input
                  id="partner-name"
                  type="text"
                  value={profile.partnerName || 'Partner'}
                  onChange={(e) => updateField('partnerName', e.target.value)}
                  placeholder="e.g. Sarah"
                  className="w-full px-3 py-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl text-xs font-bold text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500"
                />
              </div>

              {/* Partner Date of Birth */}
              <div className="space-y-1.5">
                <label htmlFor="partner-dob" className="text-xs font-bold text-slate-700 dark:text-slate-300 flex items-center justify-between">
                  <span>Partner Date of Birth</span>
                  <span className="text-[10px] text-indigo-600 dark:text-indigo-400 font-bold uppercase bg-indigo-50 dark:bg-indigo-950/80 px-1.5 py-0.5 rounded-md border border-indigo-200/60 dark:border-indigo-800/60">Age {partnerAge}</span>
                </label>
                <input
                  id="partner-dob"
                  type="date"
                  value={profile.partnerDateOfBirth || ''}
                  onChange={(e) => handlePartnerDobChange(e.target.value)}
                  className="w-full px-3 py-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl text-xs font-bold text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500"
                />
              </div>

              {/* Partner Gross Annual Salary */}
              <div className="space-y-1.5">
                <label htmlFor="partner-salary" className="text-xs font-bold text-slate-700 dark:text-slate-300 flex justify-between">
                  <span>Partner Annual Salary</span>
                  <span className="text-slate-400 dark:text-slate-500 text-[10px] uppercase font-semibold">Pre-tax</span>
                </label>
                <div className="relative">
                  <span className="absolute left-3 top-2 text-slate-400 dark:text-slate-500 font-bold text-xs">£</span>
                  <input
                    id="partner-salary"
                    type="number"
                    step="1000"
                    min="0"
                    value={partnerSalaryFocused ? partnerSalaryDraft : (profile.partnerGrossAnnualSalary ?? 35000)}
                    onFocus={() => {
                      const cur = profile.partnerGrossAnnualSalary ?? 35000;
                      setPartnerSalaryFocused(true);
                      setPartnerSalaryDraft(cur === 0 ? '' : String(cur));
                    }}
                    onBlur={() => setPartnerSalaryFocused(false)}
                    onChange={(e) => {
                      const raw = e.target.value;
                      setPartnerSalaryDraft(raw);
                      if (raw.trim() === '') {
                        updateField('partnerGrossAnnualSalary', 0);
                        return;
                      }
                      const parsed = Number(raw);
                      if (Number.isFinite(parsed)) {
                        updateField('partnerGrossAnnualSalary', Math.max(0, parsed));
                      }
                    }}
                    onWheel={(e) => e.currentTarget.blur()}
                    className="w-full pl-7 pr-3 py-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl text-xs font-bold text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500"
                  />
                </div>
              </div>

              {/* Partner Target Retirement Age / Date */}
              <RetirementTargetInput
                id="partner-retire-target"
                label="Partner Target Retirement"
                dob={profile.partnerDateOfBirth}
                currentAge={profile.partnerCurrentAge ?? 35}
                targetAge={profile.partnerTargetRetirementAge ?? 60}
                targetDate={profile.partnerTargetRetirementDate}
                initialMode={profile.partnerTargetRetirementInputMode || 'age'}
                accentColor="indigo"
                onChange={(newAge, newDate, mode) => {
                  onChange({
                    ...profile,
                    partnerTargetRetirementAge: newAge,
                    partnerTargetRetirementDate: newDate,
                    partnerTargetRetirementInputMode: mode,
                  });
                }}
              />

              {/* Partner Private Pension Access Age Input */}
              <div className="space-y-1.5 sm:col-span-2">
                <div className="text-xs font-bold text-slate-700 dark:text-slate-300 flex items-center justify-between">
                  <label htmlFor="partner-nmpa-age">Partner Private Pension Access Age (NMPA / Scheme Age)</label>
                  <div className="group relative">
                    <button
                      type="button"
                      aria-label="About Partner Private Pension Access Age (NMPA)"
                      className="flex items-center text-slate-400 hover:text-slate-600 dark:hover:text-slate-300 focus:outline-none focus:ring-2 focus:ring-indigo-500/40 rounded-full cursor-pointer"
                    >
                      <HelpCircle className="w-3.5 h-3.5" />
                    </button>
                    <div role="tooltip" className="absolute right-0 top-5 hidden group-hover:block group-focus-within:block w-72 p-3 bg-slate-900 text-white text-[11px] rounded-xl shadow-xl z-20 font-normal leading-relaxed border border-slate-800">
                      Standard UK NMPA is <strong>55</strong> or <strong>57</strong>.
                      Enter any custom age if partner holds a scheme protected age (e.g. 50, 55, 56, 58, 60).
                    </div>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    id="partner-nmpa-age"
                    type="number"
                    min="50"
                    max="75"
                    value={partnerNmpaFocused ? partnerNmpaDraft : effectivePartnerNmpa}
                    onFocus={() => {
                      setPartnerNmpaFocused(true);
                      setPartnerNmpaDraft(String(effectivePartnerNmpa));
                    }}
                    onChange={handlePartnerNmpaChange}
                    onBlur={handlePartnerNmpaBlur}
                    onWheel={(e) => e.currentTarget.blur()}
                    placeholder={`e.g. ${partnerAccessAge}`}
                    aria-invalid={isPartnerNmpaOutOfRange}
                    className={`w-24 px-3 py-2 bg-white dark:bg-slate-900 border rounded-xl text-xs font-extrabold text-indigo-600 dark:text-indigo-400 focus:outline-none focus:ring-2 ${
                      isPartnerNmpaOutOfRange
                        ? 'border-rose-400 dark:border-rose-600 focus:ring-rose-500/20 focus:border-rose-500'
                        : 'border-slate-200 dark:border-slate-700 focus:ring-indigo-500/20 focus:border-indigo-500'
                    }`}
                  />
                  <div className="flex items-center gap-1">
                    {[55, 57, 58, 60].map((age) => (
                      <button
                        key={age}
                        type="button"
                        onClick={() => {
                          setPartnerNmpaDraft(String(age));
                          onChange({
                            ...profile,
                            partnerPensionAccessAge: age,
                            partnerProtectedPensionAccessAge: age,
                          });
                        }}
                        className={`px-2.5 py-1.5 text-xs font-bold rounded-lg border transition-all cursor-pointer ${
                          effectivePartnerNmpa === age
                            ? 'bg-indigo-600 text-white border-indigo-600 shadow-xs'
                            : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800'
                        }`}
                      >
                        {age}
                      </button>
                    ))}
                  </div>
                  <span className="text-[10px] text-slate-400 dark:text-slate-500 font-medium">
                    (Standard NMPA: Age {partnerAccessAge})
                  </span>
                </div>
                {isPartnerNmpaOutOfRange && (
                  <p role="alert" className="text-[11px] font-semibold text-rose-600 dark:text-rose-400 flex items-center gap-1.5">
                    <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                    <span>Custom pension access age must be between 50 and 75. Value will be clamped on blur.</span>
                  </p>
                )}
              </div>
            </div>

            {/* Partner Horizon Validation Warning */}
            {isPartnerHorizonInvalid && (
              <div role="alert" className="bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800/60 rounded-2xl p-3.5 flex items-start gap-3 text-xs text-rose-900 dark:text-rose-200 mt-3">
                <AlertTriangle className="w-5 h-5 text-rose-600 dark:text-rose-400 shrink-0 mt-0.5" />
                <div>
                  <p className="font-bold">Partner Target Retirement Age Exceeds Projection Horizon</p>
                  <p className="mt-0.5 text-rose-800 dark:text-rose-300 leading-relaxed">
                    Partner target retirement age (<strong>{partnerRetireAge}</strong>) must be lower than the projection horizon (<strong>Age {effectiveLifeExpectancy}</strong>). Lower the target retirement age or increase the projection horizon.
                  </p>
                </div>
              </div>
            )}

            {/* Partner Early Retirement Access Notice */}
            {isPartnerEarlyRetirement && (
              <div className="bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800/60 rounded-2xl p-3.5 flex items-start gap-3 text-xs text-rose-900 dark:text-rose-200 mt-3">
                <AlertTriangle className="w-5 h-5 text-rose-600 dark:text-rose-400 shrink-0 mt-0.5" />
                <div>
                  <p className="font-bold">Partner Early Retirement Access Notice ({profile.partnerName || 'Partner'})</p>
                  <p className="mt-0.5 text-rose-800 dark:text-rose-300 leading-relaxed">
                    Partner plans to retire at age <strong>{partnerRetireAge}</strong>, but under UK NMPA rules, partner private pensions cannot be accessed until age <strong>{partnerAccessAge}</strong>.
                    In partner ages {partnerRetireAge} to {partnerAccessAge - 1}, partner income will rely on partner tax-free <strong>ISAs and Cash reserves</strong>.
                  </p>
                </div>
              </div>
            )}
          </div>
        </div>
      ) : (
        /* SINGLE PLANNER DEMOGRAPHICS */
        <div className="bg-slate-50/70 dark:bg-slate-800/40 rounded-2xl p-4 sm:p-5 border border-slate-200/80 dark:border-slate-700/60 space-y-4">
          <div className="flex items-center justify-between pb-2 border-b border-slate-200/60 dark:border-slate-700/60">
            <div className="flex items-center gap-2">
              <User className="w-4 h-4 text-primary-600 dark:text-primary-400" />
              <h3 className="font-extrabold text-slate-800 dark:text-slate-100 text-sm">
                Personal Profile & Demographics
              </h3>
            </div>
            <span className="text-[10px] font-black uppercase tracking-wider bg-primary-100 dark:bg-primary-950 text-primary-700 dark:text-primary-300 px-2 py-0.5 rounded-full">
              Single Planner
            </span>
          </div>

          <div className={`grid grid-cols-1 gap-4 sm:grid-cols-2`}>
            {/* Full Name */}
            <div className="space-y-1.5">
              <label htmlFor="single-name" className="text-xs font-bold text-slate-700 dark:text-slate-300">
                Full Name / Preferred Name
              </label>
              <input
                id="single-name"
                type="text"
                value={profile.name || ''}
                onChange={(e) => updateField('name', e.target.value)}
                placeholder="e.g. Alex"
                className="w-full px-3 py-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl text-xs font-bold text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-primary-500/20 focus:border-primary-500"
              />
            </div>

            {/* Date of Birth & Derived Age */}
            <div className="space-y-1.5">
              <label htmlFor="single-dob" className="text-xs font-bold text-slate-700 dark:text-slate-300 flex items-center justify-between">
                <span>Date of Birth</span>
                <span className="text-[10px] text-primary-600 dark:text-primary-400 font-bold uppercase bg-primary-50 dark:bg-primary-950/80 px-1.5 py-0.5 rounded-md border border-primary-200/60 dark:border-primary-800/60">
                  Age {profile.currentAge}
                </span>
              </label>
              <input
                id="single-dob"
                type="date"
                value={profile.dateOfBirth || ''}
                onChange={(e) => handleDobChange(e.target.value)}
                className="w-full px-3 py-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl text-xs font-bold text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-primary-500/20 focus:border-primary-500"
              />
            </div>

            {/* Gross Annual Salary */}
            <div className="space-y-1.5">
              <label htmlFor="single-salary" className="text-xs font-bold text-slate-700 dark:text-slate-300 flex items-center justify-between">
                <span>Gross Annual Salary</span>
                <span className="text-[10px] text-slate-400 dark:text-slate-500 uppercase font-semibold">Pre-tax</span>
              </label>
              <div className="relative">
                <span className="absolute left-3 top-2 text-slate-400 dark:text-slate-500 font-bold text-xs">£</span>
                <CurrencyInput
                  id="single-salary"
                  step={1000}
                  min={0}
                  value={profile.grossAnnualSalary}
                  onChange={(val) => updateField('grossAnnualSalary', val)}
                  className="w-full pl-7 pr-3 py-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl text-xs font-bold text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-primary-500/20 focus:border-primary-500"
                />
              </div>
            </div>

            {/* Target Retirement Age / Date */}
            <RetirementTargetInput
              id="single-retire-target"
              label="Target Retirement"
              dob={profile.dateOfBirth}
              currentAge={profile.currentAge}
              targetAge={profile.targetRetirementAge}
              targetDate={profile.targetRetirementDate}
              initialMode={profile.targetRetirementInputMode || 'age'}
              accentColor="primary"
              onChange={(newAge, newDate, mode) => {
                onChange({
                  ...profile,
                  targetRetirementAge: newAge,
                  targetRetirementDate: newDate,
                  targetRetirementInputMode: mode,
                });
              }}
            />

            {/* Projection Horizon — single end age used by every chart and simulation */}
            <div className="space-y-1.5 sm:col-span-2">
              <label htmlFor="projection-horizon-select" className="text-xs font-bold text-slate-700 dark:text-slate-300 flex items-center justify-between">
                <span>Projection Horizon</span>
                <span className="text-[10px] font-semibold text-slate-400">All charts</span>
              </label>
              <select
                id="projection-horizon-select"
                value={getProjectionEndAge(profile)}
                onChange={(e) => {
                  const val = Number(e.target.value);
                  onChange({
                    ...profile,
                    lifeExpectancyAge: val,
                    monteCarloParams: { ...(profile.monteCarloParams || {}), maxAge: val } as UserProfile['monteCarloParams'],
                  });
                }}
                className="w-full px-3 py-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl text-xs font-bold text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-primary-500/20 focus:border-primary-500"
              >
                {Array.from(new Set([85, 90, 95, 100, getProjectionEndAge(profile)])).sort((x, y) => x - y).map((a) => (
                  <option key={a} value={a}>To Age {a}</option>
                ))}
              </select>
            </div>

            {/* Private Pension Access Age Input */}
            <div className="space-y-1.5 sm:col-span-2">
              <div className="text-xs font-bold text-slate-700 dark:text-slate-300 flex items-center justify-between">
                <label htmlFor="single-nmpa-age">Private Pension Access Age (NMPA / Scheme Age)</label>
                <div className="group relative">
                  <button
                    type="button"
                    aria-label="About Private Pension Access Age (NMPA)"
                    className="flex items-center text-slate-400 hover:text-slate-600 dark:hover:text-slate-300 focus:outline-none focus:ring-2 focus:ring-primary-500/40 rounded-full cursor-pointer"
                  >
                    <HelpCircle className="w-3.5 h-3.5" />
                  </button>
                  <div role="tooltip" className="absolute right-0 top-5 hidden group-hover:block group-focus-within:block w-72 p-3 bg-slate-900 text-white text-[11px] rounded-xl shadow-xl z-20 font-normal leading-relaxed border border-slate-800">
                    Standard UK NMPA is <strong>55</strong> (born &lt; 6 Apr 1973) or <strong>57</strong> (born ≥ 6 Apr 1973).
                    You can enter any custom age if your scheme permits or if you hold a protected pension age (e.g. 50, 55, 56, 58, 60).
                  </div>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <input
                  id="single-nmpa-age"
                  type="number"
                  min="50"
                  max="75"
                  value={primaryNmpaFocused ? primaryNmpaDraft : effectivePrimaryNmpa}
                  onFocus={() => {
                    setPrimaryNmpaFocused(true);
                    setPrimaryNmpaDraft(String(effectivePrimaryNmpa));
                  }}
                  onChange={handlePrimaryNmpaChange}
                  onBlur={handlePrimaryNmpaBlur}
                  onWheel={(e) => e.currentTarget.blur()}
                  placeholder={`e.g. ${primaryAccessAge}`}
                  aria-invalid={isPrimaryNmpaOutOfRange}
                  className={`w-24 px-3 py-2 bg-white dark:bg-slate-900 border rounded-xl text-xs font-extrabold text-primary-600 dark:text-primary-400 focus:outline-none focus:ring-2 ${
                    isPrimaryNmpaOutOfRange
                      ? 'border-rose-400 dark:border-rose-600 focus:ring-rose-500/20 focus:border-rose-500'
                      : 'border-slate-200 dark:border-slate-700 focus:ring-primary-500/20 focus:border-primary-500'
                  }`}
                />
                <div className="flex items-center gap-1">
                  {[55, 57, 58, 60].map((age) => (
                    <button
                      key={age}
                      type="button"
                      onClick={() => {
                        setPrimaryNmpaDraft(String(age));
                        onChange({
                          ...profile,
                          pensionAccessAge: age,
                          protectedPensionAccessAge: age,
                        });
                      }}
                      className={`px-2.5 py-1.5 text-xs font-bold rounded-lg border transition-all cursor-pointer ${
                        effectivePrimaryNmpa === age
                          ? 'bg-primary-600 text-white border-primary-600 shadow-xs'
                          : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800'
                      }`}
                    >
                      {age}
                    </button>
                  ))}
                </div>
                <span className="text-[10px] text-slate-400 dark:text-slate-500 font-medium">
                  (Standard NMPA: Age {primaryAccessAge})
                </span>
              </div>
              {isPrimaryNmpaOutOfRange && (
                <p role="alert" className="text-[11px] font-semibold text-rose-600 dark:text-rose-400 flex items-center gap-1.5">
                  <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                  <span>Custom pension access age must be between 50 and 75. Value will be clamped on blur.</span>
                </p>
              )}
            </div>
          </div>

          {/* Primary Horizon Validation Warning for Single Mode */}
          {isPrimaryHorizonInvalid && (
            <div role="alert" className="bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800/60 rounded-2xl p-3.5 flex items-start gap-3 text-xs text-rose-900 dark:text-rose-200 mt-3">
              <AlertTriangle className="w-5 h-5 text-rose-600 dark:text-rose-400 shrink-0 mt-0.5" />
              <div>
                <p className="font-bold">Target Retirement Age Exceeds Projection Horizon</p>
                <p className="mt-0.5 text-rose-800 dark:text-rose-300 leading-relaxed">
                  Target retirement age (<strong>{profile.targetRetirementAge}</strong>) must be lower than the projection horizon (<strong>Age {effectiveLifeExpectancy}</strong>). Lower the target retirement age or increase the projection horizon.
                </p>
              </div>
            </div>
          )}

          {/* Primary Early Retirement Access Notice for Single Mode */}
          {isPrimaryEarlyRetirement && (
            <div className="bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/60 rounded-2xl p-3.5 flex items-start gap-3 text-xs text-amber-900 dark:text-amber-200 mt-3">
              <AlertTriangle className="w-5 h-5 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
              <div>
                <p className="font-bold">Early Retirement Access Notice ({profile.name || 'Primary User'})</p>
                <p className="mt-0.5 text-amber-800 dark:text-amber-300 leading-relaxed">
                  You plan to retire at age <strong>{profile.targetRetirementAge}</strong>, but under UK Normal Minimum Pension Age (NMPA) rules, private pensions cannot be drawn until age <strong>{primaryAccessAge}</strong>.
                  In years {profile.targetRetirementAge} to {primaryAccessAge - 1}, your income will be drawn exclusively from <strong>ISAs and Cash pots</strong>.
                </p>
              </div>
            </div>
          )}
        </div>
      )}

      {/* TAX REGION & TAX RELIEF METHOD */}
      <div className={`grid grid-cols-1 gap-4 pt-3 border-t border-slate-100 dark:border-slate-800 sm:grid-cols-2`}>
        {/* UK Tax Region */}
        <div className="space-y-1.5">
          <label htmlFor="profile-tax-region" className="text-xs font-bold text-slate-700 dark:text-slate-300 flex items-center justify-between">
            <span>UK Tax Region</span>
            <span className="text-[10px] text-primary-600 dark:text-primary-400 font-semibold uppercase">Rates</span>
          </label>
          <select
            id="profile-tax-region"
            value={profile.taxRegion}
            onChange={(e) => updateField('taxRegion', e.target.value as any)}
            className="w-full px-3 py-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl text-xs font-bold text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-primary-500/20 focus:border-primary-500 cursor-pointer"
          >
            <option value="england_ni_wales">England, NI & Wales (20/40/45%)</option>
            <option value="scotland">Scotland (19/20/21/42/45/48%)</option>
          </select>
        </div>

        {/* Tax Relief Method */}
        <div className="space-y-1.5">
          <div className="text-xs font-bold text-slate-700 dark:text-slate-300 flex items-center justify-between">
            <label htmlFor="profile-tax-relief-method">Tax Relief Method</label>
            <div className="group relative">
              <button
                type="button"
                aria-label="About Tax Relief Methods"
                className="flex items-center text-slate-400 hover:text-slate-600 dark:hover:text-slate-300 focus:outline-none focus:ring-2 focus:ring-primary-500/40 rounded-full cursor-pointer"
              >
                <HelpCircle className="w-3.5 h-3.5" />
              </button>
              <div role="tooltip" className="absolute right-0 top-5 hidden group-hover:block group-focus-within:block w-64 p-3 bg-slate-900 text-white text-[11px] rounded-xl shadow-xl z-20 font-normal leading-relaxed border border-slate-800">
                <strong>Salary Sacrifice:</strong> Deducted before Tax & NI (saves 8% or 2% NI!).
                <br />
                <strong>Relief at Source:</strong> Net pay after tax; basic 20% added automatically, higher rate claimed via HMRC.
              </div>
            </div>
          </div>
          <select
            id="profile-tax-relief-method"
            value={profile.pensionContributionMethod}
            onChange={(e) => updateField('pensionContributionMethod', e.target.value as any)}
            className="w-full px-3 py-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl text-xs font-bold text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-primary-500/20 focus:border-primary-500 cursor-pointer"
          >
            <option value="salary_sacrifice">Salary Sacrifice (Tax + NI Saved)</option>
            <option value="relief_at_source">Relief at Source (SIPP / Personal)</option>
            <option value="net_pay">Net Pay Arrangement</option>
          </select>
        </div>
      </div>
    </div>
  );
};


