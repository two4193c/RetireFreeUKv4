import React, { useMemo, useState } from 'react';
import { ShieldCheck, AlertTriangle, XCircle, ChevronDown, ChevronUp, ExternalLink, Hash, Scale } from 'lucide-react';
import { InvestmentPots, UserProfile, YearProjection } from '../types';
import { buildModelValidationReport } from '../utils/planAuditAssertions';

interface PlanAuditDashboardCardProps {
  profile: UserProfile;
  pots: InvestmentPots;
  projections: YearProjection[];
  scenarioName?: string;
}

export const PlanAuditDashboardCard: React.FC<PlanAuditDashboardCardProps> = ({
  profile,
  pots,
  projections,
  scenarioName,
}) => {
  const [expanded, setExpanded] = useState(false);

  const report = useMemo(
    () => buildModelValidationReport(profile, pots, projections, scenarioName || profile.name || 'Active Plan'),
    [profile, pots, projections, scenarioName]
  );

  const overallStatus = report.failedCount > 0 ? 'FAIL' : report.warnCount > 0 ? 'WARN' : 'PASS';
  const taxCmp = report.taxThresholdComparison;

  return (
    <div className="bg-white dark:bg-slate-900 rounded-3xl p-5 sm:p-6 shadow-xl border border-slate-200 dark:border-slate-800 space-y-4 transition-colors">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-start sm:items-center gap-3">
          <div
            className={`w-10 h-10 rounded-2xl flex items-center justify-center shrink-0 border ${
              overallStatus === 'PASS'
                ? 'bg-emerald-50 dark:bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 border-emerald-200 dark:border-emerald-500/30'
                : overallStatus === 'WARN'
                ? 'bg-amber-50 dark:bg-amber-500/15 text-amber-600 dark:text-amber-400 border-amber-200 dark:border-amber-500/30'
                : 'bg-rose-50 dark:bg-rose-500/15 text-rose-600 dark:text-rose-400 border-rose-200 dark:border-rose-500/30'
            }`}
          >
            {overallStatus === 'PASS' ? (
              <ShieldCheck className="w-5 h-5" />
            ) : overallStatus === 'WARN' ? (
              <AlertTriangle className="w-5 h-5" />
            ) : (
              <XCircle className="w-5 h-5" />
            )}
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-sm sm:text-base font-black text-slate-900 dark:text-white">
                Automated Engineering Audit &amp; Model Validation
              </h3>
              <span
                className={`text-[11px] font-black px-2 py-0.5 rounded-full ${
                  overallStatus === 'PASS'
                    ? 'bg-emerald-100 dark:bg-emerald-500/20 text-emerald-700 dark:text-emerald-300'
                    : overallStatus === 'WARN'
                    ? 'bg-amber-100 dark:bg-amber-500/20 text-amber-700 dark:text-amber-300'
                    : 'bg-rose-100 dark:bg-rose-500/20 text-rose-700 dark:text-rose-300'
                }`}
              >
                {report.passedCount}/{report.assertions.length} PASS
                {report.warnCount > 0 ? ` · ${report.warnCount} WARN` : ''}
                {report.failedCount > 0 ? ` · ${report.failedCount} FAIL` : ''}
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              <span className="inline-flex items-center gap-1 font-mono">
                <Hash className="w-3 h-3" />
                {report.engineVersion} · {report.assumptionHash}
              </span>
              <span>·</span>
              <span>{report.untestedExternalCount} External Documentary Check(s)</span>
            </div>
          </div>
        </div>

        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          className="inline-flex items-center justify-center gap-1.5 text-xs font-bold px-3 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 transition-colors cursor-pointer"
        >
          <span>{expanded ? 'Hide Audit Ledger' : 'Inspect All Assertions'}</span>
          {expanded ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
        </button>
      </div>

      {/* Indexed vs Frozen Tax Threshold Summary Strip (FIX-16) */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/80 dark:border-slate-700/60 px-3.5 py-2.5 text-xs">
        <div className="flex items-center gap-2 text-slate-700 dark:text-slate-200 font-semibold">
          <Scale className="w-3.5 h-3.5 text-indigo-500 shrink-0" />
          <span>Tax-Threshold Policy ({taxCmp.activePolicyLabel}):</span>
        </div>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-slate-600 dark:text-slate-300">
          <span>
            CPI-Indexed: <strong>£{taxCmp.indexedLifetimeTaxNominal.toLocaleString()}</strong>
          </span>
          <span>·</span>
          <span>
            Prolonged-Frozen: <strong>£{taxCmp.frozenLifetimeTaxNominal.toLocaleString()}</strong>
          </span>
          <span>·</span>
          <span className="text-amber-700 dark:text-amber-400 font-bold">
            Fiscal-Drag Delta: {taxCmp.lifetimeTaxDeltaReal >= 0 ? '+' : '-'}£{Math.abs(taxCmp.lifetimeTaxDeltaReal).toLocaleString()} Today&apos;s £
          </span>
        </div>
      </div>

      {expanded && (
        <div className="space-y-4 pt-1">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
            {report.assertions.map((a) => (
              <div
                key={a.id}
                className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 p-3 text-xs space-y-1"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-bold text-slate-800 dark:text-slate-100">
                    [{a.id}] {a.check}
                  </span>
                  <span
                    className={`text-[10px] font-black px-2 py-0.5 rounded-full shrink-0 ${
                      a.status === 'PASS'
                        ? 'bg-emerald-100 dark:bg-emerald-500/20 text-emerald-700 dark:text-emerald-300'
                        : a.status === 'WARN'
                        ? 'bg-amber-100 dark:bg-amber-500/20 text-amber-700 dark:text-amber-300'
                        : 'bg-rose-100 dark:bg-rose-500/20 text-rose-700 dark:text-rose-300'
                    }`}
                  >
                    {a.status}
                  </span>
                </div>
                <p className="text-slate-600 dark:text-slate-400 leading-relaxed">{a.detail}</p>
              </div>
            ))}
          </div>

          {report.externalChecks.length > 0 && (
            <div className="rounded-2xl border border-amber-200 dark:border-amber-500/30 bg-amber-50/60 dark:bg-amber-500/10 p-3.5 space-y-2">
              <div className="flex items-center gap-1.5 text-xs font-black text-amber-800 dark:text-amber-300">
                <ExternalLink className="w-3.5 h-3.5" />
                <span>External Documentary Checks (Not Independently Established by Engine Alone)</span>
              </div>
              <ul className="space-y-1.5 text-xs text-amber-900/90 dark:text-amber-200/90">
                {report.externalChecks.map((ext) => (
                  <li key={ext.id}>
                    <strong>[{ext.id}] {ext.area}:</strong> {ext.requirement}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
