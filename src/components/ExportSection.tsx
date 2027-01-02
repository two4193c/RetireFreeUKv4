import React, { useState, useRef, useEffect } from 'react';
import { motion } from 'motion/react';
import { UserProfile, InvestmentPots, YearProjection, UKTaxResult, PlannerScenario, CrystallisationTranche, LumpSumSplit } from '../types';
import { DEFAULT_PARTNER_POTS, DEFAULT_POTS, DEFAULT_MORTGAGE, DEFAULT_INVESTMENT_FEES, DEFAULT_SINGLE_POT_FEE, sanitizePots } from '../utils/defaultData';
import { calculateGiltLadder } from '../utils/giltLadderEngine';
import { STATE_PENSION_FULL_ANNUAL } from '../config/ukTaxRates';
import { FileText, Download, Printer, CheckCircle2, Sparkles, ShieldCheck, ArrowUpRight, Table, PieChart, Image as ImageIcon, BarChart3, Upload, FileJson, FileSpreadsheet, RefreshCw, AlertTriangle, X, Film, Square, Volume2, Eye, Trash2, Copy } from 'lucide-react';
import { getProjectedPensionAtTakeAge, getPensionAccessAge, getPartnerPensionAccessAge, calculateUKTax, calculatePartnerUKTax, calculateMaxPcls, calculatePartnerMaxPcls, getLumpSumTakeAge, getPartnerLumpSumTakeAge, getTaxBandInflationMultiplier, buildLsaAudit, getLsdbaLimit, getPartnerLsdbaLimit } from '../utils/ukTaxEngine';
import { calculateWeightedAssetReturn, getEffectiveAccumulationReturn, getEffectiveDecumulationReturn } from '../utils/assetAllocation';
import { runMonteCarloAsync, runHistoricAsync } from '../utils/simulationWorkerClient';
import { getRecommendedAllocationVolatility } from '../utils/monteCarloEngine';
import { getTargetIncomeForAge, generateProjections, getProjectionEndAge, getProtectedCashBufferForAge } from '../utils/projectionEngine';
import { getEffectiveRetirementAge } from '../utils/dateAgeUtils';
import { runPlanAuditAssertions, computePartialYearTransitionSummary, buildModelValidationReport, buildExportIntegrityCertificate, MODEL_ENGINE_VERSION, computePlanAssumptionHash } from '../utils/planAuditAssertions';
import { HISTORIC_MARKET_DATA } from '../data/historicMarketData';
import { generatePlanNarrative } from '../utils/pdfNarrativeGenerator';
import { calculateIhtAtAge, calculateSpaSurplusSpendingCheckpoint, computeIhtStrategyTradeoffs } from '../utils/ihtCalculator';
import { computePlanInsights, computeCanonicalDecumulationTaxMetrics } from '../utils/planInsightsEngine';
import { computePlanStressPlaybookReport } from '../utils/planStressPlaybookEngine';
import { parseAndValidateImportJson, MAX_IMPORT_FILE_BYTES } from '../utils/importValidation';
import { formatCsvRow } from '../utils/csvUtils';
import {
  DOCUMENTARY_CHAPTER_CATALOG,
  DOCUMENTARY_LEAD_VOICES,
  DOCUMENTARY_ANALYST_VOICES,
  type DocumentaryLeadVoiceId,
  type DocumentaryAnalystVoiceId,
} from '../utils/documentaryCatalog';
import type { PrecomputedRetirementAgeLever, RetirementAgeLeverRow } from '../utils/documentaryScriptEngine';
import {
  computeCashFlowSankeyData,
  computeSankeyLayout,
  hexToRgb,
  CashFlowSankeyData,
  SvgLayoutData,
} from '../utils/sankeyEngine';

interface ExportSectionProps {
  profile: UserProfile;
  pots: InvestmentPots;
  projections: YearProjection[];
  taxResult?: UKTaxResult;
  planName?: string;
  scenarios?: PlannerScenario[];
  onImportScenarios?: (scenarios: PlannerScenario[]) => void;
  variant?: 'all' | 'pdf_only' | 'data_only';
  appName?: string;
  autoExportPdfNonce?: number;
  onAutoExportPdfHandled?: () => void;
}

export const ExportSection: React.FC<ExportSectionProps> = ({
  profile,
  pots,
  projections,
  taxResult,
  planName,
  scenarios = [],
  onImportScenarios,
  variant = 'all',
  appName = 'RetireFree UK',
  autoExportPdfNonce = 0,
  onAutoExportPdfHandled,
}) => {
  const [isExportingPdf, setIsExportingPdf] = useState(false);
  const lastAutoExportNonceRef = useRef(0);
  const [isExportingExcel, setIsExportingExcel] = useState(false);
  const [isExportingVideo, setIsExportingVideo] = useState(false);
  const [videoMode, setVideoMode] = useState<'executive' | 'full'>('executive');
  const [videoQualityPreset, setVideoQualityPreset] = useState<'share' | '720p' | '1080p'>('1080p');
  const [videoCustomTitle, setVideoCustomTitle] = useState('');
  const [lastVideoVtt, setLastVideoVtt] = useState<string | null>(null);
  const [lastVideoChaptersTxt, setLastVideoChaptersTxt] = useState<string | null>(null);
  const [lastVideoDownload, setLastVideoDownload] = useState<{ url: string; filename: string } | null>(null);
  const lastVideoUrlRef = useRef<string | null>(null);
  const [auditioningVoiceRole, setAuditioningVoiceRole] = useState<'lead' | 'analyst' | null>(null);
  const [chapterPreviewModal, setChapterPreviewModal] = useState<{
    chapterId: string;
    label: string;
    dataUrl: string | null;
    loading: boolean;
    error?: string;
  } | null>(null);
  const [selectedVideoChapters, setSelectedVideoChapters] = useState<string[]>(() =>
    DOCUMENTARY_CHAPTER_CATALOG.filter((c) => c.inExecutive).map((c) => c.id)
  );
  const [showChapterPicker, setShowChapterPicker] = useState(false);
  const [videoSubtitles, setVideoSubtitles] = useState(true);
  const [videoAmbientScore, setVideoAmbientScore] = useState(true);
  const [videoVoiceCommentary, setVideoVoiceCommentary] = useState(true);
  const [videoLeadVoice, setVideoLeadVoice] = useState<DocumentaryLeadVoiceId>('en_US-hfc_male-medium');
  const [videoAnalystVoice, setVideoAnalystVoice] = useState<DocumentaryAnalystVoiceId>('en_GB-cori-medium');
  const [videoProgress, setVideoProgress] = useState<{
    chapterIndex: number;
    totalChapters: number;
    chapterTitle: string;
    percent: number;
    stage?: 'telemetry' | 'voice' | 'encoding';
    currentFrame?: number;
    totalFrames?: number;
    etaSeconds?: number;
  } | null>(null);
  const videoAbortRef = useRef<AbortController | null>(null);
  const videoTelemetryCacheRef = useRef<{
    key: string;
    mcFlex: Awaited<ReturnType<typeof runMonteCarloAsync>>;
    mcFixed: Awaited<ReturnType<typeof runMonteCarloAsync>>;
    mcFixedLow: Awaited<ReturnType<typeof runMonteCarloAsync>>;
    historicFlex: Awaited<ReturnType<typeof runHistoricAsync>>;
    historicFixed: Awaited<ReturnType<typeof runHistoricAsync>>;
    precomputedLever?: PrecomputedRetirementAgeLever;
  } | null>(null);
  const [exportSuccessMsg, setExportSuccessMsg] = useState<string | null>(null);
  const [exportErrorMsg, setExportErrorMsg] = useState<string | null>(null);
  const successTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const errorTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const showExportSuccess = (msg: string, durationMs = 4000) => {
    setExportSuccessMsg(msg);
    if (successTimerRef.current) clearTimeout(successTimerRef.current);
    successTimerRef.current = setTimeout(() => {
      setExportSuccessMsg(null);
      successTimerRef.current = null;
    }, durationMs);
  };

  const showExportError = (msg: string) => {
    setExportErrorMsg(msg);
    if (errorTimerRef.current) clearTimeout(errorTimerRef.current);
    errorTimerRef.current = setTimeout(() => setExportErrorMsg(null), 6000);
  };

  useEffect(() => {
    return () => {
      if (successTimerRef.current) clearTimeout(successTimerRef.current);
      if (errorTimerRef.current) clearTimeout(errorTimerRef.current);
      if (videoAbortRef.current) videoAbortRef.current.abort();
      if (lastVideoUrlRef.current) {
        URL.revokeObjectURL(lastVideoUrlRef.current);
        lastVideoUrlRef.current = null;
      }
    };
  }, []);

  const handleAuditionVoice = async (voiceId: string, role: 'lead' | 'analyst') => {
    if (auditioningVoiceRole) return;
    setAuditioningVoiceRole(role);
    try {
      const { auditionDocumentaryVoice } = await import('../utils/browserVideoExporter');
      await auditionDocumentaryVoice(voiceId, role);
    } catch (err) {
      showExportError(err instanceof Error ? err.message : 'Unable to audition voice in this browser.');
    } finally {
      setAuditioningVoiceRole(null);
    }
  };

  const handleClearVoiceCache = async () => {
    try {
      const { clearDocumentaryTtsCache } = await import('../utils/browserVideoExporter');
      clearDocumentaryTtsCache();
      showExportSuccess('Cleared cached voiceover audio.', 2800);
    } catch {
      // ignore
    }
  };

  const handlePreviewChapter = async (chapterId: string, label: string) => {
    setChapterPreviewModal({ chapterId, label, dataUrl: null, loading: true });
    try {
      const [{ buildDocumentaryPlan }, { renderChapterPreviewDataUrl }] = await Promise.all([
        import('../utils/documentaryScriptEngine'),
        import('../utils/browserVideoExporter'),
      ]);
      const vidTax = taxResult || calculateUKTax(profile, pots);
      const vidProj = projections && projections.length > 0 ? projections : generateProjections(profile, pots, vidTax);
      const horizonAgeVid = getProjectionEndAge(profile);
      const mcRunsVid = Math.min(2000, Math.max(500, Number(profile.monteCarloParams?.numSimulations) || 2000));
      const valReportVid = buildModelValidationReport(profile, pots, vidProj, effectivePlanName);
      const fullTelemetryKey = `${valReportVid.assumptionHash}:${horizonAgeVid}:${Math.min(10000, Math.max(1000, Number(profile.monteCarloParams?.numSimulations) || 10000))}`;

      let mcFlexVid: Awaited<ReturnType<typeof runMonteCarloAsync>>;
      let mcFixVid: Awaited<ReturnType<typeof runMonteCarloAsync>>;
      let mcFixLowVid: Awaited<ReturnType<typeof runMonteCarloAsync>>;
      let histFlexVid: Awaited<ReturnType<typeof runHistoricAsync>>;
      let histFixVid: Awaited<ReturnType<typeof runHistoricAsync>>;
      let cachedLever: PrecomputedRetirementAgeLever | undefined;

      if (videoTelemetryCacheRef.current?.key === fullTelemetryKey) {
        ({
          mcFlex: mcFlexVid,
          mcFixed: mcFixVid,
          mcFixedLow: mcFixLowVid,
          historicFlex: histFlexVid,
          historicFixed: histFixVid,
          precomputedLever: cachedLever,
        } = videoTelemetryCacheRef.current);
      } else {
        const fixedProfVid: UserProfile = {
          ...profile,
          dynamicSpendingRules: profile.dynamicSpendingRules
            ? { ...profile.dynamicSpendingRules, enabled: false }
            : undefined,
        };
        [mcFlexVid, mcFixVid, mcFixLowVid, histFlexVid, histFixVid] = await Promise.all([
          runMonteCarloAsync(profile, pots, vidTax, { ...(profile.monteCarloParams || {}), numSimulations: mcRunsVid, marketScenario: 'standard', maxAge: horizonAgeVid }),
          runMonteCarloAsync(fixedProfVid, pots, vidTax, { ...(profile.monteCarloParams || {}), numSimulations: mcRunsVid, marketScenario: 'standard', maxAge: horizonAgeVid }),
          runMonteCarloAsync(fixedProfVid, pots, vidTax, { ...(profile.monteCarloParams || {}), numSimulations: mcRunsVid, marketScenario: 'stressed', maxAge: horizonAgeVid }),
          runHistoricAsync(profile, pots, vidTax, horizonAgeVid),
          runHistoricAsync(fixedProfVid, pots, vidTax, horizonAgeVid),
        ]);
      }

      const previewChapters = selectedVideoChapters.includes(chapterId)
        ? selectedVideoChapters
        : [...selectedVideoChapters, chapterId];

      const docPlan = buildDocumentaryPlan({
        profile,
        pots,
        projections: vidProj,
        mcFlex: mcFlexVid,
        mcFixed: mcFixVid,
        mcFixedLow: mcFixLowVid,
        historicFlex: histFlexVid,
        historicFixed: histFixVid,
        validationReport: valReportVid,
        mode: videoMode,
        includedChapterIds: previewChapters,
        customTitle: videoCustomTitle.trim() || undefined,
        precomputedLever: cachedLever,
      });

      const dataUrl = await renderChapterPreviewDataUrl(docPlan, chapterId, videoSubtitles);
      setChapterPreviewModal({ chapterId, label, dataUrl, loading: false });
    } catch (err) {
      setChapterPreviewModal({
        chapterId,
        label,
        dataUrl: null,
        loading: false,
        error: err instanceof Error ? err.message : 'Unable to render chapter preview.',
      });
    }
  };

  const handleCancelVideoExport = () => {
    if (videoAbortRef.current) {
      videoAbortRef.current.abort();
      videoAbortRef.current = null;
    }
  };

  const applyVideoModePreset = (nextMode: 'executive' | 'full') => {
    setVideoMode(nextMode);
    setSelectedVideoChapters(
      nextMode === 'executive'
        ? DOCUMENTARY_CHAPTER_CATALOG.filter((c) => c.inExecutive).map((c) => c.id)
        : DOCUMENTARY_CHAPTER_CATALOG.map((c) => c.id)
    );
  };

  const toggleVideoChapter = (chapterId: string) => {
    setSelectedVideoChapters((prev) =>
      prev.includes(chapterId) ? prev.filter((id) => id !== chapterId) : [...prev, chapterId]
    );
  };

  const selectedCatalogItems = DOCUMENTARY_CHAPTER_CATALOG.filter((c) => selectedVideoChapters.includes(c.id));
  const estVideoDurationSec = selectedCatalogItems.reduce(
    (s, c) => s + Math.round(c.estDurationSec * (videoVoiceCommentary ? 1 : 0.72)),
    0
  );
  const estVideoMbps = videoQualityPreset === 'share' ? 2.15 : videoQualityPreset === '720p' ? 3.65 : 5.65;
  const estVideoSizeMb = Math.max(1, Math.round((estVideoDurationSec * estVideoMbps) / 8));
  const estRenderFactor = videoQualityPreset === 'share' ? 0.10 : videoQualityPreset === '720p' ? 0.13 : 0.28;
  const estRenderSec = Math.max(4, Math.round(estVideoDurationSec * estRenderFactor + (videoVoiceCommentary ? selectedCatalogItems.length * 0.45 : 0)));
  const fmtDurShort = (sec: number) => {
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return m > 0 ? `${m}m ${String(s).padStart(2, '0')}s` : `${s}s`;
  };
  const executiveChapterIds = DOCUMENTARY_CHAPTER_CATALOG.filter((c) => c.inExecutive).map((c) => c.id);
  const isExactExecutiveSelection =
    selectedVideoChapters.length === executiveChapterIds.length &&
    executiveChapterIds.every((id) => selectedVideoChapters.includes(id));
  const isExactFullSelection =
    selectedVideoChapters.length === DOCUMENTARY_CHAPTER_CATALOG.length &&
    DOCUMENTARY_CHAPTER_CATALOG.every((c) => selectedVideoChapters.includes(c.id));
  const videoSelectionSlug = isExactFullSelection
    ? 'full'
    : isExactExecutiveSelection
      ? 'executive'
      : `custom_${selectedVideoChapters.length}ch`;

  const CHAPTER_GROUPS: Array<'Overview' | 'Bridge & Cash' | 'Tax & Cash Flows' | 'Risk & History' | 'Horizon'> = [
    'Overview',
    'Bridge & Cash',
    'Tax & Cash Flows',
    'Risk & History',
    'Horizon',
  ];

  const renderVideoChapterPicker = () => {
    if (!showChapterPicker) return null;
    return (
      <div className="mt-2 p-3.5 rounded-xl bg-slate-950/75 border border-slate-700/80 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
          <span className="font-bold text-slate-200">
            Select Chapters ({selectedVideoChapters.length} / {DOCUMENTARY_CHAPTER_CATALOG.length})
          </span>
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              disabled={isExportingVideo}
              onClick={() => setSelectedVideoChapters(DOCUMENTARY_CHAPTER_CATALOG.map((c) => c.id))}
              className="px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-amber-300 font-semibold border border-slate-700 cursor-pointer"
            >
              All ({DOCUMENTARY_CHAPTER_CATALOG.length})
            </button>
            <button
              type="button"
              disabled={isExportingVideo}
              onClick={() => setSelectedVideoChapters(DOCUMENTARY_CHAPTER_CATALOG.filter((c) => c.inExecutive).map((c) => c.id))}
              className="px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-sky-300 font-semibold border border-slate-700 cursor-pointer"
            >
              Executive ({DOCUMENTARY_CHAPTER_CATALOG.filter((c) => c.inExecutive).length})
            </button>
            <button
              type="button"
              disabled={isExportingVideo}
              onClick={() =>
                setSelectedVideoChapters([
                  '01_opening_sunrise',
                  '05b_dynamic_optimiser',
                  '05c_withdrawal_streamgraph',
                  '05d_consumption_mix',
                  '05e_sankey_animation',
                  '05f_pot_balances',
                  '06_swr_chart',
                  '12_disclaimer',
                ])
              }
              className="px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-indigo-300 font-semibold border border-slate-700 cursor-pointer"
            >
              Tax & Cash-Flow (8)
            </button>
            <button
              type="button"
              disabled={isExportingVideo}
              onClick={() =>
                setSelectedVideoChapters([
                  '02_exec_dashboard',
                  '04_bridge_chart',
                  '07b_p50_real_spending',
                  '08_severity_chart',
                  '09_historic_chart',
                  '10_wealth_fan',
                  '10b_survivor_iht',
                  '12_disclaimer',
                ])
              }
              className="px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-violet-300 font-semibold border border-slate-700 cursor-pointer"
            >
              Stress & Risk (8)
            </button>
            <button
              type="button"
              disabled={isExportingVideo}
              onClick={() => setSelectedVideoChapters(DOCUMENTARY_CHAPTER_CATALOG.filter((c) => c.isChart).map((c) => c.id))}
              className="px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-emerald-300 font-semibold border border-slate-700 cursor-pointer"
            >
              Charts Only ({DOCUMENTARY_CHAPTER_CATALOG.filter((c) => c.isChart).length})
            </button>
            <button
              type="button"
              disabled={isExportingVideo}
              onClick={() => setSelectedVideoChapters([])}
              className="px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-rose-300 font-semibold border border-slate-700 cursor-pointer"
            >
              Clear
            </button>
          </div>
        </div>
        <div className="space-y-2.5">
          {CHAPTER_GROUPS.map((grp) => {
            const items = DOCUMENTARY_CHAPTER_CATALOG.filter((c) => c.group === grp);
            return (
              <div key={grp} className="space-y-1">
                <div className="text-[10px] font-bold uppercase tracking-wider text-slate-400 px-0.5">{grp}</div>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-1.5 text-[11px]">
                  {items.map((ch) => {
                    const checked = selectedVideoChapters.includes(ch.id);
                    return (
                      <div
                        key={ch.id}
                        className={`flex items-center gap-1.5 px-2 py-1.5 rounded-lg border transition-colors ${
                          checked
                            ? 'bg-slate-800/90 border-amber-500/40 text-slate-100'
                            : 'bg-slate-900/50 border-slate-800 text-slate-400 hover:text-slate-200'
                        }`}
                      >
                        <label className="flex items-center gap-2 flex-1 min-w-0 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={checked}
                            disabled={isExportingVideo}
                            onChange={() => toggleVideoChapter(ch.id)}
                            className="rounded border-slate-600 text-amber-500 focus:ring-amber-500"
                          />
                          <span className="truncate flex-1">{ch.label}</span>
                        </label>
                        <span className="text-[10px] font-mono text-slate-400 shrink-0">~{ch.estDurationSec}s</span>
                        <button
                          type="button"
                          disabled={isExportingVideo}
                          onClick={() => handlePreviewChapter(ch.id, ch.label)}
                          title={`Preview "${ch.label}" slide`}
                          className="p-1 rounded hover:bg-slate-700 text-slate-400 hover:text-amber-300 transition-colors cursor-pointer shrink-0"
                        >
                          <Eye className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    );
  };

  const renderDocumentaryVideoCard = () => {
    const activeStage = videoProgress?.stage || 'telemetry';
    const stages: Array<{ id: 'telemetry' | 'voice' | 'encoding'; label: string }> = [
      { id: 'telemetry', label: '1. Telemetry' },
      { id: 'voice', label: '2. Voiceover' },
      { id: 'encoding', label: '3. Encoding MP4' },
    ];
    const stageOrder = { telemetry: 0, voice: 1, encoding: 2 } as const;
    const curStageIdx = stageOrder[activeStage];

    return (
      <div className="bg-slate-900 text-slate-100 p-5 rounded-2xl border border-amber-500/40 shadow-lg space-y-3.5 relative overflow-hidden">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-start gap-3">
            <div className="w-10 h-10 rounded-xl bg-amber-500/15 border border-amber-500/40 flex items-center justify-center shrink-0">
              <Film className="w-5 h-5 text-amber-400" />
            </div>
            <div className="space-y-1">
              <div className="flex items-center gap-2 flex-wrap">
                <h4 className="font-extrabold text-sm text-white">Cinematic Plan Documentary (In-Browser Video)</h4>
                <span className="bg-amber-500 text-slate-950 font-black text-[9px] px-2 py-0.5 rounded-full uppercase tracking-wider">
                  100% Local · Dynamic Script
                </span>
              </div>
              <p className="text-[11px] text-slate-300 leading-relaxed max-w-2xl">
                Renders a bespoke MP4 documentary directly in your browser with dynamically scripted Neural Voiceover, illustrated Ken Burns scenes, independently animated charts, and ducked ambient stereo score.
              </p>
              {/* Live Estimated Duration, File Size & Render Time Badge */}
              <div className="flex flex-wrap items-center gap-2 pt-0.5 text-[10px] font-mono">
                <span className="px-2 py-0.5 rounded-md bg-slate-800 border border-slate-700 text-amber-300 font-bold">
                  {selectedVideoChapters.length} chapters · ~{fmtDurShort(estVideoDurationSec)} video
                </span>
                <span className="px-2 py-0.5 rounded-md bg-slate-800 border border-slate-700 text-sky-300 font-bold">
                  Est. size ~{estVideoSizeMb} MB
                </span>
                <span className="px-2 py-0.5 rounded-md bg-slate-800 border border-slate-700 text-emerald-300 font-bold">
                  Est. render ~{fmtDurShort(estRenderSec)}
                </span>
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {isExportingVideo ? (
              <button
                type="button"
                onClick={handleCancelVideoExport}
                className="flex items-center gap-1.5 bg-rose-600 hover:bg-rose-500 text-white font-bold text-xs px-4 py-2.5 rounded-xl transition-all cursor-pointer"
              >
                <Square className="w-3.5 h-3.5" />
                <span>Cancel</span>
              </button>
            ) : (
              <button
                type="button"
                disabled={selectedVideoChapters.length === 0}
                onClick={handleExportDocumentaryVideo}
                className="flex items-center gap-2 bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-slate-950 font-black text-xs px-4 py-2.5 rounded-xl transition-all shadow-md active:scale-95 cursor-pointer whitespace-nowrap"
              >
                <Film className="w-4 h-4" />
                <span>Export Documentary Video</span>
              </button>
            )}
          </div>
        </div>

        {/* Row 1: Structure, Chapter Picker & Quality Presets */}
        <div className="flex flex-wrap items-center gap-2.5 pt-1 text-[11px] text-slate-300">
          <div className="inline-flex rounded-lg bg-slate-800 p-0.5 border border-slate-700">
            <button
              type="button"
              disabled={isExportingVideo}
              onClick={() => applyVideoModePreset('executive')}
              className={`px-2.5 py-1 rounded-md font-bold transition-colors cursor-pointer ${videoMode === 'executive' ? 'bg-amber-500 text-slate-950' : 'text-slate-300 hover:text-white'}`}
            >
              Executive ({DOCUMENTARY_CHAPTER_CATALOG.filter((c) => c.inExecutive).length} ch)
            </button>
            <button
              type="button"
              disabled={isExportingVideo}
              onClick={() => applyVideoModePreset('full')}
              className={`px-2.5 py-1 rounded-md font-bold transition-colors cursor-pointer ${videoMode === 'full' ? 'bg-amber-500 text-slate-950' : 'text-slate-300 hover:text-white'}`}
            >
              Full ({DOCUMENTARY_CHAPTER_CATALOG.length} ch)
            </button>
          </div>
          <button
            type="button"
            disabled={isExportingVideo}
            onClick={() => setShowChapterPicker((v) => !v)}
            className={`px-2.5 py-1 rounded-lg font-bold border transition-colors cursor-pointer ${showChapterPicker ? 'bg-sky-500/20 border-sky-400 text-sky-200' : 'bg-slate-800 border-slate-700 text-slate-200 hover:text-white'}`}
          >
            Chapters ({selectedVideoChapters.length}/{DOCUMENTARY_CHAPTER_CATALOG.length}) {showChapterPicker ? '▲' : '▼'}
          </button>
          <div className="inline-flex rounded-lg bg-slate-800 p-0.5 border border-slate-700">
            <button
              type="button"
              disabled={isExportingVideo}
              onClick={() => setVideoQualityPreset('share')}
              className={`px-2.5 py-1 rounded-md font-bold transition-colors cursor-pointer ${videoQualityPreset === 'share' ? 'bg-emerald-500 text-slate-950' : 'text-slate-300 hover:text-white'}`}
            >
              Share (2.0 Mbps)
            </button>
            <button
              type="button"
              disabled={isExportingVideo}
              onClick={() => setVideoQualityPreset('720p')}
              className={`px-2.5 py-1 rounded-md font-bold transition-colors cursor-pointer ${videoQualityPreset === '720p' ? 'bg-emerald-500 text-slate-950' : 'text-slate-300 hover:text-white'}`}
            >
              720p Fast (3.5 Mbps)
            </button>
            <button
              type="button"
              disabled={isExportingVideo}
              onClick={() => setVideoQualityPreset('1080p')}
              className={`px-2.5 py-1 rounded-md font-bold transition-colors cursor-pointer ${videoQualityPreset === '1080p' ? 'bg-emerald-500 text-slate-950' : 'text-slate-300 hover:text-white'}`}
            >
              1080p HQ (5.5 Mbps)
            </button>
          </div>
          {lastVideoDownload && (
            <a
              href={lastVideoDownload.url}
              download={lastVideoDownload.filename}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg font-bold border bg-amber-500/15 border-amber-400/60 text-amber-300 hover:bg-amber-500/25 cursor-pointer"
            >
              <Download className="w-3 h-3" />
              <span>Download MP4 Again</span>
            </a>
          )}
          {lastVideoVtt && (
            <button
              type="button"
              onClick={() => {
                const blob = new Blob([lastVideoVtt], { type: 'text/vtt;charset=utf-8' });
                const url = URL.createObjectURL(blob);
                const a = document.createElement('a');
                a.href = url;
                a.download = `${appName.replace(/\s+/g, '_')}_${fileNameSlug}_Subtitles.vtt`;
                document.body.appendChild(a);
                a.click();
                a.remove();
                URL.revokeObjectURL(url);
              }}
              className="px-2.5 py-1 rounded-lg font-bold border bg-slate-800 border-emerald-500/50 text-emerald-300 hover:bg-slate-700 cursor-pointer"
            >
              Download .VTT
            </button>
          )}
          {lastVideoChaptersTxt && (
            <>
              <button
                type="button"
                onClick={() => {
                  navigator.clipboard?.writeText(lastVideoChaptersTxt).then(
                    () => showExportSuccess('Copied YouTube/VLC chapter timestamps to clipboard.', 2800),
                    () => showExportError('Could not copy timestamps to clipboard.')
                  );
                }}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg font-bold border bg-slate-800 border-sky-500/50 text-sky-300 hover:bg-slate-700 cursor-pointer"
                title="Copy chapter timestamps for YouTube descriptions"
              >
                <Copy className="w-3 h-3" />
                <span>Copy Chapters</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  const blob = new Blob([lastVideoChaptersTxt], { type: 'text/plain;charset=utf-8' });
                  const url = URL.createObjectURL(blob);
                  const a = document.createElement('a');
                  a.href = url;
                  a.download = `${appName.replace(/\s+/g, '_')}_${fileNameSlug}_Chapters.txt`;
                  document.body.appendChild(a);
                  a.click();
                  a.remove();
                  URL.revokeObjectURL(url);
                }}
                className="px-2.5 py-1 rounded-lg font-bold border bg-slate-800 border-sky-500/50 text-sky-300 hover:bg-slate-700 cursor-pointer"
              >
                Chapters .TXT
              </button>
            </>
          )}
        </div>

        {/* Row 2: Audio, Subtitles & Optional Custom Spoken Title */}
        <div className="flex flex-wrap items-center gap-4 pt-1 border-t border-slate-800 text-[11px] text-slate-300">
          <label className="inline-flex items-center gap-1.5 cursor-pointer">
            <input
              type="checkbox"
              checked={videoSubtitles}
              disabled={isExportingVideo}
              onChange={(e) => setVideoSubtitles(e.target.checked)}
              className="rounded border-slate-600 text-amber-500 focus:ring-amber-500"
            />
            <span>Dynamic Subtitles</span>
          </label>
          <label className="inline-flex items-center gap-1.5 cursor-pointer">
            <input
              type="checkbox"
              checked={videoAmbientScore}
              disabled={isExportingVideo}
              onChange={(e) => setVideoAmbientScore(e.target.checked)}
              className="rounded border-slate-600 text-amber-500 focus:ring-amber-500"
            />
            <span>Ambient Stereo Score</span>
          </label>
          <label className="inline-flex items-center gap-1.5 cursor-pointer">
            <input
              type="checkbox"
              checked={videoVoiceCommentary}
              disabled={isExportingVideo}
              onChange={(e) => setVideoVoiceCommentary(e.target.checked)}
              className="rounded border-slate-600 text-amber-500 focus:ring-amber-500"
            />
            <span>Voice Commentary</span>
          </label>
          {videoVoiceCommentary && (
            <>
              <div className="flex items-center gap-1.5">
                <span className="text-slate-400 text-[10px] font-semibold uppercase tracking-wider">Male Voice:</span>
                <select
                  value={videoLeadVoice}
                  disabled={isExportingVideo}
                  onChange={(e) => setVideoLeadVoice(e.target.value as DocumentaryLeadVoiceId)}
                  className="px-2 py-1 rounded-md bg-slate-800 border border-slate-700 text-slate-100 text-[11px] font-medium focus:outline-none focus:border-amber-500 cursor-pointer"
                  title="Choose the neural voice used for the male host narration"
                >
                  {DOCUMENTARY_LEAD_VOICES.map((v) => (
                    <option key={v.id} value={v.id}>{v.label}</option>
                  ))}
                </select>
                <button
                  type="button"
                  disabled={isExportingVideo || auditioningVoiceRole !== null}
                  onClick={() => handleAuditionVoice(videoLeadVoice, 'lead')}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-slate-800 hover:bg-slate-700 disabled:opacity-50 border border-slate-700 text-amber-300 text-[10px] font-bold cursor-pointer"
                  title="Play a 1-sentence sample of this male voice"
                >
                  <Volume2 className="w-3 h-3" />
                  <span>{auditioningVoiceRole === 'lead' ? 'Playing…' : 'Test'}</span>
                </button>
              </div>
              <div className="flex items-center gap-1.5">
                <span className="text-slate-400 text-[10px] font-semibold uppercase tracking-wider">Female Voice:</span>
                <select
                  value={videoAnalystVoice}
                  disabled={isExportingVideo}
                  onChange={(e) => setVideoAnalystVoice(e.target.value as DocumentaryAnalystVoiceId)}
                  className="px-2 py-1 rounded-md bg-slate-800 border border-slate-700 text-slate-100 text-[11px] font-medium focus:outline-none focus:border-amber-500 cursor-pointer"
                  title="Choose the neural voice used for the female analyst narration"
                >
                  {DOCUMENTARY_ANALYST_VOICES.map((v) => (
                    <option key={v.id} value={v.id}>{v.label}</option>
                  ))}
                </select>
                <button
                  type="button"
                  disabled={isExportingVideo || auditioningVoiceRole !== null}
                  onClick={() => handleAuditionVoice(videoAnalystVoice, 'analyst')}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-slate-800 hover:bg-slate-700 disabled:opacity-50 border border-slate-700 text-sky-300 text-[10px] font-bold cursor-pointer"
                  title="Play a 1-sentence sample of this female voice"
                >
                  <Volume2 className="w-3 h-3" />
                  <span>{auditioningVoiceRole === 'analyst' ? 'Playing…' : 'Test'}</span>
                </button>
              </div>
              <button
                type="button"
                disabled={isExportingVideo}
                onClick={handleClearVoiceCache}
                className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-slate-800/70 hover:bg-slate-700 border border-slate-700 text-slate-400 hover:text-slate-200 text-[10px] font-semibold cursor-pointer"
                title="Clear cached neural voiceover clips from memory"
              >
                <Trash2 className="w-3 h-3" />
                <span>Clear Voice Cache</span>
              </button>
            </>
          )}
          <div className="flex items-center gap-1.5 ml-auto">
            <span className="text-slate-400 text-[10px] font-semibold uppercase tracking-wider">Title:</span>
            <input
              type="text"
              value={videoCustomTitle}
              disabled={isExportingVideo}
              onChange={(e) => setVideoCustomTitle(e.target.value)}
              placeholder="Auto short title"
              className="w-40 sm:w-48 px-2 py-1 rounded-md bg-slate-800 border border-slate-700 text-slate-100 placeholder-slate-500 text-[11px] focus:outline-none focus:border-amber-500"
            />
          </div>
        </div>

        {renderVideoChapterPicker()}

        {chapterPreviewModal && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 backdrop-blur-sm p-4">
            <div className="w-full max-w-4xl rounded-2xl bg-slate-900 border border-amber-500/40 shadow-2xl overflow-hidden">
              <div className="flex items-center justify-between px-4 py-3 border-b border-slate-800">
                <div className="flex items-center gap-2">
                  <Eye className="w-4 h-4 text-amber-400" />
                  <span className="text-sm font-bold text-white">Chapter Preview: {chapterPreviewModal.label}</span>
                </div>
                <button
                  type="button"
                  onClick={() => setChapterPreviewModal(null)}
                  className="p-1 rounded-lg hover:bg-slate-800 text-slate-400 hover:text-white cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <div className="p-4 bg-slate-950 flex items-center justify-center min-h-[260px]">
                {chapterPreviewModal.loading ? (
                  <div className="flex items-center gap-2 text-xs text-amber-300 font-semibold">
                    <RefreshCw className="w-4 h-4 animate-spin" />
                    <span>Rendering 16:9 chapter preview frame…</span>
                  </div>
                ) : chapterPreviewModal.error ? (
                  <div className="text-xs text-rose-400 font-semibold">{chapterPreviewModal.error}</div>
                ) : chapterPreviewModal.dataUrl ? (
                  <img
                    src={chapterPreviewModal.dataUrl}
                    alt={`Preview of ${chapterPreviewModal.label}`}
                    className="w-full rounded-xl border border-slate-800 shadow-lg"
                  />
                ) : null}
              </div>
            </div>
          </div>
        )}

        {/* Multi-Stage Render Progress & Live ETA */}
        {isExportingVideo && videoProgress && (
          <div className="space-y-2 pt-2 border-t border-slate-800">
            <div className="flex flex-wrap items-center gap-2 text-[10px] font-bold">
              {stages.map((st, idx) => {
                const done = idx < curStageIdx;
                const active = idx === curStageIdx;
                return (
                  <span
                    key={st.id}
                    className={`px-2 py-0.5 rounded-full border ${
                      done
                        ? 'bg-emerald-500/15 border-emerald-500/50 text-emerald-300'
                        : active
                          ? 'bg-amber-500/20 border-amber-400 text-amber-200'
                          : 'bg-slate-800 border-slate-700 text-slate-500'
                    }`}
                  >
                    {done ? '✓ ' : ''}{st.label}
                  </span>
                );
              })}
              {videoProgress.currentFrame && videoProgress.totalFrames && (
                <span className="ml-auto font-mono text-slate-400">
                  Frame {videoProgress.currentFrame.toLocaleString()} / {videoProgress.totalFrames.toLocaleString()}
                </span>
              )}
              {videoProgress.etaSeconds !== undefined && (
                <span className="font-mono text-emerald-300">
                  ~{fmtDurShort(videoProgress.etaSeconds)} left
                </span>
              )}
            </div>
            <div className="flex items-center justify-between text-[11px]">
              <span className="font-semibold text-amber-300 truncate pr-2">
                {videoProgress.chapterIndex > 0
                  ? `Chapter ${videoProgress.chapterIndex}/${videoProgress.totalChapters}: ${videoProgress.chapterTitle}`
                  : videoProgress.chapterTitle}
              </span>
              <span className="font-mono font-bold text-white shrink-0">{videoProgress.percent}%</span>
            </div>
            <div className="w-full h-2 bg-slate-800 rounded-full overflow-hidden">
              <div
                className="h-full bg-amber-500 transition-all duration-200"
                style={{ width: `${Math.max(3, videoProgress.percent)}%` }}
              />
            </div>
          </div>
        )}
      </div>
    );
  };

  const handleExportDocumentaryVideo = async () => {
    if (isExportingVideo) return;
    if (selectedVideoChapters.length === 0) {
      showExportError('Select at least one chapter to include in the video export.');
      return;
    }
    // Create & unlock AudioContext synchronously inside user click gesture so voiceover + music always record cleanly
    const AudioCtxCtor = typeof window !== 'undefined'
      ? (window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext)
      : undefined;
    const unlockedAudioCtx = AudioCtxCtor && (videoAmbientScore || videoVoiceCommentary) ? new AudioCtxCtor() : null;
    if (unlockedAudioCtx && unlockedAudioCtx.state === 'suspended') {
      unlockedAudioCtx.resume().catch(() => {});
    }
    let handedOffAudioCtx = false;
    setIsExportingVideo(true);
    setVideoProgress({ chapterIndex: 0, totalChapters: selectedVideoChapters.length, chapterTitle: 'Running stochastic & historic telemetry…', percent: 2, stage: 'telemetry' });
    const controller = new AbortController();
    videoAbortRef.current = controller;
    try {
      const [{ buildDocumentaryPlan, getRetirementAgeLeverShiftedSpecs }, { exportDocumentaryVideoInBrowser, warmDocumentaryAssets }] = await Promise.all([
        import('../utils/documentaryScriptEngine'),
        import('../utils/browserVideoExporter'),
      ]);
      // Overlap Stage 1 telemetry with scene image + WASM TTS module preloading
      warmDocumentaryAssets(videoVoiceCommentary);
      const vidTax = taxResult || calculateUKTax(profile, pots);
      const vidProj = projections && projections.length > 0 ? projections : generateProjections(profile, pots, vidTax);
      const horizonAgeVid = getProjectionEndAge(profile);
      const mcRunsVid = Math.min(10000, Math.max(1000, Number(profile.monteCarloParams?.numSimulations) || 10000));
      const valReportVid = buildModelValidationReport(profile, pots, vidProj, effectivePlanName);
      const telemetryCacheKey = `${valReportVid.assumptionHash}:${horizonAgeVid}:${mcRunsVid}`;
      const needsLeverChapter =
        vidProj.length > 0 &&
        (videoMode === 'full' || selectedVideoChapters.includes('09c_retirement_age_lever'));

      let mcFlexVid: Awaited<ReturnType<typeof runMonteCarloAsync>>;
      let mcFixVid: Awaited<ReturnType<typeof runMonteCarloAsync>>;
      let mcFixLowVid: Awaited<ReturnType<typeof runMonteCarloAsync>>;
      let histFlexVid: Awaited<ReturnType<typeof runHistoricAsync>>;
      let histFixVid: Awaited<ReturnType<typeof runHistoricAsync>>;
      let precomputedLeverVid: PrecomputedRetirementAgeLever | undefined;

      if (videoTelemetryCacheRef.current?.key === telemetryCacheKey) {
        ({
          mcFlex: mcFlexVid,
          mcFixed: mcFixVid,
          mcFixedLow: mcFixLowVid,
          historicFlex: histFlexVid,
          historicFixed: histFixVid,
          precomputedLever: precomputedLeverVid,
        } = videoTelemetryCacheRef.current);
      } else {
        const fixedProfVid: UserProfile = {
          ...profile,
          dynamicSpendingRules: profile.dynamicSpendingRules
            ? { ...profile.dynamicSpendingRules, enabled: false }
            : undefined,
        };
        [mcFlexVid, mcFixVid, mcFixLowVid, histFlexVid, histFixVid] = await Promise.all([
          runMonteCarloAsync(profile, pots, vidTax, { ...(profile.monteCarloParams || {}), numSimulations: mcRunsVid, marketScenario: 'standard', maxAge: horizonAgeVid }),
          runMonteCarloAsync(fixedProfVid, pots, vidTax, { ...(profile.monteCarloParams || {}), numSimulations: mcRunsVid, marketScenario: 'standard', maxAge: horizonAgeVid }),
          runMonteCarloAsync(fixedProfVid, pots, vidTax, { ...(profile.monteCarloParams || {}), numSimulations: mcRunsVid, marketScenario: 'stressed', maxAge: horizonAgeVid }),
          runHistoricAsync(profile, pots, vidTax, horizonAgeVid),
          runHistoricAsync(fixedProfVid, pots, vidTax, horizonAgeVid),
        ]);
        videoTelemetryCacheRef.current = {
          key: telemetryCacheKey,
          mcFlex: mcFlexVid,
          mcFixed: mcFixVid,
          mcFixedLow: mcFixLowVid,
          historicFlex: histFlexVid,
          historicFixed: histFixVid,
        };
      }
      if (controller.signal.aborted) return;

      // Offload 09c_retirement_age_lever shifted Monte Carlo runs to Web Worker so the UI stays responsive
      if (needsLeverChapter && !precomputedLeverVid) {
        setVideoProgress({
          chapterIndex: 0,
          totalChapters: selectedVideoChapters.length,
          chapterTitle: 'Running retirement age lever stress scenarios…',
          percent: 6,
          stage: 'telemetry',
        });
        const specs = getRetirementAgeLeverShiftedSpecs(profile, pots, vidTax);
        const baseInfRate = (profile.inflationRate ?? 2.5) / 100;
        const baseStartAge = vidProj[0]?.age ?? profile.currentAge ?? 50;
        const baseLast = vidProj[vidProj.length - 1];
        const baseEndRealDet = baseLast
          ? Math.round((baseLast.totalPot || 0) / Math.pow(1 + baseInfRate, Math.max(0, baseLast.age - baseStartAge)))
          : 0;
        const baseFlexPct = Number((mcFlexVid.successRate ?? 0).toFixed(1));
        const baseFixedPct = Number((mcFixVid.successRate ?? 0).toFixed(1));
        const baseP50Spend = Math.round(mcFlexVid.dynamicSpendingSummary?.avgLifetimeRealSpendingP50 ?? 0);
        const basePcts = mcFlexVid.agePercentiles || [];
        const baseEndMcP50 = Math.round(basePcts[basePcts.length - 1]?.p50TotalPot ?? mcFlexVid.medianEndPot ?? baseEndRealDet);

        const leverRows = await Promise.all(
          specs.map(async (spec): Promise<RetirementAgeLeverRow | null> => {
            if (spec.offset === 0) {
              return {
                offsetYears: 0,
                label: spec.colLabel,
                retirementAge: spec.targetRetAge,
                isBaseline: true,
                bridgeYears: spec.colBridgeYrs,
                flexSurvivalPct: baseFlexPct,
                fixedSurvivalPct: baseFixedPct,
                p50RealSpend: baseP50Spend,
                endRealDeterministic: baseEndRealDet,
                endRealMcP50: baseEndMcP50,
                deltaFlexPct: 0,
                deltaEndReal: 0,
              };
            }
            try {
              const shiftedMcParams = {
                ...(spec.shiftedProfile.monteCarloParams || {}),
                numSimulations: 1000,
                maxAge: horizonAgeVid,
              };
              const [sMcFlex, sMcFixed] = await Promise.all([
                runMonteCarloAsync(spec.shiftedProfile, pots, spec.shiftedTax, shiftedMcParams),
                runMonteCarloAsync(spec.shiftedFixedProfile, pots, spec.shiftedTax, shiftedMcParams),
              ]);
              const sFlexPct = Number((sMcFlex.successRate ?? 0).toFixed(1));
              const sFixedPct = Number((sMcFixed.successRate ?? 0).toFixed(1));
              const sP50Spend = Math.round(sMcFlex.dynamicSpendingSummary?.avgLifetimeRealSpendingP50 ?? baseP50Spend);
              const sPcts = sMcFlex.agePercentiles || [];
              const sEndMcP50 = Math.round(sPcts[sPcts.length - 1]?.p50TotalPot ?? sMcFlex.medianEndPot ?? spec.shiftedEndRealDet);
              return {
                offsetYears: spec.offset,
                label: spec.colLabel,
                retirementAge: spec.targetRetAge,
                isBaseline: false,
                bridgeYears: spec.colBridgeYrs,
                flexSurvivalPct: sFlexPct,
                fixedSurvivalPct: sFixedPct,
                p50RealSpend: sP50Spend,
                endRealDeterministic: spec.shiftedEndRealDet,
                endRealMcP50: sEndMcP50,
                deltaFlexPct: Number((sFlexPct - baseFlexPct).toFixed(1)),
                deltaEndReal: spec.shiftedEndRealDet - baseEndRealDet,
              };
            } catch {
              return null;
            }
          })
        );
        const validLeverRows = leverRows.filter((r): r is RetirementAgeLeverRow => r !== null);
        if (validLeverRows.length > 0) {
          precomputedLeverVid = {
            rows: validLeverRows,
            coupleShiftedTogether: specs[0]?.coupleShiftedTogether ?? false,
          };
          if (videoTelemetryCacheRef.current?.key === telemetryCacheKey) {
            videoTelemetryCacheRef.current.precomputedLever = precomputedLeverVid;
          }
        }
      }
      if (controller.signal.aborted) return;

      const docPlan = buildDocumentaryPlan({
        profile,
        pots,
        projections: vidProj,
        mcFlex: mcFlexVid,
        mcFixed: mcFixVid,
        mcFixedLow: mcFixLowVid,
        historicFlex: histFlexVid,
        historicFixed: histFixVid,
        validationReport: valReportVid,
        mode: videoMode,
        includedChapterIds: selectedVideoChapters,
        customTitle: videoCustomTitle.trim() || undefined,
        precomputedLever: precomputedLeverVid,
      });

      handedOffAudioCtx = true;
      const result = await exportDocumentaryVideoInBrowser(docPlan, {
        resolution: videoQualityPreset === '1080p' ? '1080p' : '720p',
        fps: videoQualityPreset === '1080p' ? 30 : 24,
        bitrateMbps: videoQualityPreset === 'share' ? 2.0 : videoQualityPreset === '720p' ? 3.5 : 5.5,
        includeSubtitles: videoSubtitles,
        includeAmbientScore: videoAmbientScore,
        includeVoiceCommentary: videoVoiceCommentary,
        leadVoiceId: videoLeadVoice,
        analystVoiceId: videoAnalystVoice,
        audioContext: unlockedAudioCtx,
        signal: controller.signal,
        onProgress: (info) => setVideoProgress(info),
      });

      if (lastVideoUrlRef.current) {
        URL.revokeObjectURL(lastVideoUrlRef.current);
      }
      const url = URL.createObjectURL(result.blob);
      lastVideoUrlRef.current = url;
      const downloadFilename = `${appName.replace(/\s+/g, '_')}_${fileNameSlug}_Documentary_${videoSelectionSlug}.${result.extension}`;
      setLastVideoDownload({ url, filename: downloadFilename });
      const a = document.createElement('a');
      a.href = url;
      a.download = downloadFilename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      if (result.vttSubtitles) setLastVideoVtt(result.vttSubtitles);
      if (result.chapterTimestampsTxt) setLastVideoChaptersTxt(result.chapterTimestampsTxt);
      const sizeMb = (result.blob.size / (1024 * 1024)).toFixed(1);
      const voiceNote = videoVoiceCommentary
        ? (result.voiceChaptersCount > 0 ? `with Neural Voiceover (${result.voiceChaptersCount} chapters)` : 'ambient score only — TTS unavailable')
        : 'ambient score only';
      const encLabel = result.encoderUsed === 'webcodecs'
        ? `${result.resolutionUsed} ${result.fpsUsed}fps CFR (${sizeMb} MB)`
        : `MediaRecorder fallback${result.webCodecsError ? ` (${result.webCodecsError})` : ''}`;
      showExportSuccess(`Documentary video (.${result.extension}, ${encLabel}, ${Math.round(result.durationSec)}s, ${voiceNote}) exported!`, 6500);
    } catch (err) {
      if ((err as Error)?.name !== 'AbortError') {
        console.error('Video Export Error:', err);
        showExportError(err instanceof Error ? err.message : 'Unable to export documentary video in this browser.');
      }
    } finally {
      if (unlockedAudioCtx && !handedOffAudioCtx && unlockedAudioCtx.state !== 'closed') {
        unlockedAudioCtx.close().catch(() => {});
      }
      setIsExportingVideo(false);
      setVideoProgress(null);
      videoAbortRef.current = null;
    }
  };

  const effectivePlanName = (planName && planName.trim()) ? planName.trim() : (profile.name && profile.name.trim()) ? profile.name.trim() : 'Retirement_Plan';
  const fileNameSlug = effectivePlanName.replace(/[^a-zA-Z0-9_-]/g, '_');

  const effRetAgeTop = getEffectiveRetirementAge(profile, false);
  const retirementYear = (projections && projections.length > 0)
    ? (projections.find((p) => p.age === effRetAgeTop) || projections[0])
    : { totalPot: 0, pensionPot: 0, isaPot: 0, cashGiaPot: 0, targetRetirementIncome: 0, age: effRetAgeTop, year: 2024 };

  const endingYear = (projections && projections.length > 0)
    ? projections[projections.length - 1]
    : retirementYear;

  // CSV Export Handler
  const handleExportCsv = () => {
    try {
      const csvInfRate = (profile.expectedInflationRate ?? 2.5) / 100;
      const csvBaseAge = profile.currentAge || 50;
      const csvValReport = buildModelValidationReport(profile, pots, projections || [], profile.name || 'Active Plan');
      const csvCert = buildExportIntegrityCertificate(profile, csvValReport, {
        scenarioName: profile.name || 'Active Plan',
        monteCarloVerified: true,
        exportReconciliationStatus: 'SINGLE_FILE_EXPORT',
        externalConfirmedCount: 0,
      });
      const csvAssumptionHash = csvCert.assumptionHash;
      const headers = [
        'Model Version',
        'Assumption Hash',
        'Export Batch ID',
        'Export Timestamp (UTC)',
        'Model Validation Status',
        'External Checks Status',
        'Year',
        'Age',
        'Phase',
        'Pension Pot (Nominal £)',
        'S&S + LISA Pot (Nominal £)',
        'Cash ISA Pot (Nominal £)',
        'ISA Pot Total (Nominal £)',
        'Bank Cash Savings Pot (Nominal £)',
        'GIA Equity Pot (Nominal £)',
        'Premium Bonds Pot (Nominal £)',
        'Cash/GIA/PB Combined (Nominal £)',
        'UK Gilt Ladder Balance (Nominal £)',
        'Total Portfolio (Nominal £)',
        'Required Protected Cash Reserve (Nominal £)',
        'Strict Bank Cash Reserve Headroom (Nominal £)',
        'Estimated Investment & Adviser Fees (Nominal £)',
        'State Pension (Nominal £)',
        'DB Pension (Nominal £)',
        'Annuity Payout (Nominal £)',
        'Taxable Fixed Income (Nominal £)',
        'Tax-Free Fixed Income / PIP (Nominal £)',
        'UK Gilt Ladder Payout (Nominal £)',
        'Gross Pension Crystallised (Nominal £)',
        'Tax-Free PCLS Extracted (Nominal £)',
        'Tax-Free UFPLS Cash (Nominal £)',
        'Taxable Pension Withdrawals (Nominal £)',
        'Pension Drawdown Total (Nominal £)',
        'Internal PCLS->ISA/Pot Transfers (Nominal £)',
        'Actual External Portfolio Withdrawals (Nominal £)',
        'Total Tax Paid (Nominal £)',
        'Transition Employment Net Pay (Nominal £)',
        'Transition H1 Living Spend (Nominal £)',
        'Retirement Cash Inflows Excl. PCLS (Nominal £)',
        'Actual Household Consumption (Nominal £)',
        'Target Requirement (Nominal £)',
        'Shortfall Deficit (Nominal £)',
        'Reinvested Surplus (Nominal £)',
        'Cumulative Reinvested Surplus (Nominal £)',
        'Opening Bank Cash Savings (Nominal £)',
        'Bank Cash Deposits / Inflows (Nominal £)',
        'Bank Cash Withdrawals / Outflows (Nominal £)',
        'Intra-Year Min Bank Cash (Nominal £)',
        'Min Intra-Year Reserve Headroom (Nominal £)',
        'Total Portfolio (Real £)',
        'Gross Pension Withdrawal Rate (%)',
        'Net Consumption Funding Rate (%)',
      ];

      const rows = (projections || []).map((p, pIdx) => {
        const infMult = Math.pow(1 + csvInfRate, Math.max(0, p.age - csvBaseAge));
        const reqReserveNom = p.isRetired ? Math.round(getProtectedCashBufferForAge(profile, p.age, infMult)) : 0;
        const bankCashNom = Math.round(p.cashSavingsPot || 0);
        const strictReserveHeadroomNom = p.isRetired && reqReserveNom > 0 ? bankCashNom - reqReserveNom : bankCashNom;
        const openingBankCashNom = Math.round(
          p.openingCashSavingsPot ??
            (pIdx > 0
              ? (projections[pIdx - 1].cashSavingsPot || 0)
              : (pots.cashSavingsBalance || 0) + (profile.isCouplePlanning ? (profile.partnerPots?.cashSavingsBalance || 0) : 0))
        );
        const cashWdrNom = Math.round(p.cashSavingsWithdrawalsThisYear ?? (p.cashDrawdown || 0));
        const cashDepNom = Math.round(p.cashSavingsDepositsThisYear ?? Math.max(0, bankCashNom - openingBankCashNom + cashWdrNom));
        const intraMinBankCashNom = Math.round(p.intraYearMinCashSavingsPot ?? bankCashNom);
        const intraMinHeadroomNom = p.isRetired && reqReserveNom > 0 ? intraMinBankCashNom - reqReserveNom : intraMinBankCashNom;
        const totalNetInflowsExclPcls = p.netLivingIncome ?? p.netRetirementIncome ?? 0;
        const transWorkSpend = p.transitionWorkingLivingSpend || 0;
        const retInflowsExclPcls = Math.max(0, totalNetInflowsExclPcls - transWorkSpend);
        const actualConsumption = p.isRetired
          ? Math.min(p.targetRetirementIncome || 0, totalNetInflowsExclPcls)
          : 0;
        const openingTotalPotCsv = pIdx > 0 ? (projections[pIdx - 1].totalPot || 0) : (p.totalPot || 0);
        const grossPensionWrCsv = openingTotalPotCsv > 0 && p.isRetired
          ? Number(((( (p.pensionDrawdown || 0) + (p.pclsReinvestedToPots || 0) ) / openingTotalPotCsv) * 100).toFixed(2))
          : 0;
        const guaranteedCsv = (p.statePensionReceived || 0) + (p.dbPensionIncomeReceived || 0) + (p.annuityIncomeReceived || 0) + (p.fixedIncomeReceived || 0);
        const netConsumpFundCsv = openingTotalPotCsv > 0 && p.isRetired
          ? Number(((Math.max(0, actualConsumption - guaranteedCsv) / openingTotalPotCsv) * 100).toFixed(2))
          : 0;
        const totalPotRealCsv = Math.round((p.totalPot || 0) / infMult);
        return [
          MODEL_ENGINE_VERSION,
          csvAssumptionHash,
          csvCert.exportBatchId,
          csvCert.exportTimestampUtc,
          csvCert.modelValidationStatus,
          csvCert.externalEvidenceStatus,
          p.year,
          p.age,
          p.isRetired ? 'Retirement (Decumulation)' : 'Working (Accumulation)',
          p.pensionPot || 0,
          Math.round((p.stocksAndSharesIsaPot || 0) + (p.lisaPot || 0)),
          Math.round(p.cashIsaPot || 0),
          p.isaPot || 0,
          bankCashNom,
          Math.round(p.giaPot || 0),
          p.premiumBondsPot || 0,
          p.cashGiaPot || 0,
          p.giltLadderPot || 0,
          p.totalPot || 0,
          reqReserveNom,
          strictReserveHeadroomNom,
          p.estimatedInvestmentFees || 0,
          p.statePensionReceived || 0,
          p.dbPensionIncomeReceived || 0,
          p.annuityIncomeReceived || 0,
          p.taxableFixedIncomeReceived || 0,
          p.taxFreeFixedIncomeReceived || 0,
          p.giltLadderIncomeReceived || 0,
          p.crystallisedThisYear || 0,
          p.pclsTaxFreeDrawnThisYear || 0,
          Math.max(0, (p.pensionDrawdownTaxFree || 0) - (p.pclsTaxFreeDrawnThisYear || 0)),
          p.pensionDrawdownTaxable || 0,
          p.pensionDrawdown || 0,
          p.pclsReinvestedToPots || 0,
          Math.max(0, (p.totalWithdrawalAmount || 0) - (p.pclsReinvestedToPots || 0)) + (p.giltLadderIncomeReceived || 0),
          p.totalTaxPaid || 0,
          p.transitionEmploymentNetPay || 0,
          transWorkSpend,
          retInflowsExclPcls,
          actualConsumption,
          p.targetRetirementIncome || 0,
          p.incomeShortfall || 0,
          p.annualIncomeExcess || 0,
          p.cumulativeExcessIncome || 0,
          openingBankCashNom,
          cashDepNom,
          cashWdrNom,
          intraMinBankCashNom,
          intraMinHeadroomNom,
          totalPotRealCsv,
          grossPensionWrCsv,
          netConsumpFundCsv,
        ];
      });

      const csvStr = [formatCsvRow(headers), ...rows.map((e) => formatCsvRow(e))].join('\n');
      const blob = new Blob(['\uFEFF' + csvStr], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);

      const link = document.createElement('a');
      link.setAttribute('href', url);
      link.setAttribute('download', `${appName.replace(/\s+/g, '_')}_Projections_${fileNameSlug}.csv`);
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);

      showExportSuccess('Projections exported to CSV successfully!', 4000);
    } catch (err) {
      console.error('CSV Export Error:', err);
      showExportError('Error exporting CSV data.');
    }
  };

  // Formula Excel (.xlsx) Export Handler
  const handleExportFormulaExcel = async () => {
    setIsExportingExcel(true);
    try {
      setExportSuccessMsg('Generating Formula Spreadsheet (.xlsx) with full Monte Carlo audit...');
      const { generateFormulaExcelWorkbook } = await import('../utils/excelFormulaExporter');
      const excelTax = taxResult || calculateUKTax(profile, pots);
      const mcSimCount = Math.min(10000, Math.max(250, Number(profile.monteCarloParams?.numSimulations) || 10000));
      const mcExcelFlex = await runMonteCarloAsync(profile, pots, excelTax, {
        ...(profile.monteCarloParams || {}),
        numSimulations: mcSimCount,
        marketScenario: 'standard',
        maxAge: getProjectionEndAge(profile),
      });
      const mcExcelFixed = profile.dynamicSpendingRules?.enabled
        ? await runMonteCarloAsync(
            { ...profile, dynamicSpendingRules: { ...profile.dynamicSpendingRules, enabled: false } },
            pots,
            excelTax,
            {
              ...(profile.monteCarloParams || {}),
              numSimulations: mcSimCount,
              marketScenario: 'standard',
              maxAge: getProjectionEndAge(profile),
            }
          )
        : mcExcelFlex;
      const blob = await generateFormulaExcelWorkbook(
        profile,
        pots,
        projections || [],
        effectivePlanName,
        { flex: mcExcelFlex, fixed: mcExcelFixed }
      );
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.setAttribute('href', url);
      link.setAttribute('download', `${appName.replace(/\s+/g, '_')}_Formula_Model_${fileNameSlug}.xlsx`);
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);

      showExportSuccess('Formula Spreadsheet (.xlsx) exported successfully!', 4000);
    } catch (err) {
      console.error('Excel Formula Export Error:', err);
      showExportError('Failed to generate Excel formula spreadsheet.');
      if (successTimerRef.current) clearTimeout(successTimerRef.current);
      setExportSuccessMsg(null);
    } finally {
      setIsExportingExcel(false);
    }
  };

  // Ultra-Professional Multi-Page PDF Report Export Handler
  const handleExportPdfReport = async () => {
    if (!projections || projections.length === 0) {
      showExportSuccess('No projections available to export.', 3000);
      return;
    }

    const exportTaxResult = taxResult || calculateUKTax(profile, pots);
    setIsExportingPdf(true);
    try {
      const { jsPDF } = await import('jspdf');
      const doc = new jsPDF({
        orientation: 'portrait',
        unit: 'mm',
        format: 'a4',
      });

      const primaryName = profile.name || 'Primary';
      const partnerName = profile.isCouplePlanning ? (profile.partnerName || 'Partner') : null;
      const peopleLabel = partnerName ? `${primaryName} & ${partnerName}` : primaryName;
      const safeProfileName = profile.name || 'Retirement Plan';
      const activePlanName = planName || safeProfileName;
      const reportFullTitle = `${peopleLabel} - ${activePlanName}`;

      const targetAge = getEffectiveRetirementAge(profile, false);
      const currentAge = profile.currentAge || 30;
      const horizonAge = getProjectionEndAge(profile);

      // Color Tokens
      const emeraldColor = [16, 185, 129];
      const slateDark = [15, 23, 42];
      const slateMuted = [100, 116, 139];
      const slateLight = [248, 250, 252];
      const indigoColor = [99, 102, 241];
      const amberColor = [245, 158, 11];
      const roseColor = [225, 29, 72];
      const tealColor = [13, 148, 136];

      const rowsPerPage = 50;
      const totalDecumPages = Math.ceil((projections || []).length / rowsPerPage) || 1;

      // Accumulation Ledger helper for PDF export
      const formatPotNamePDF = (pot?: string) => {
        if (!pot) return '—';
        switch (pot) {
          case 'workplace_pension': return 'Workplace Pension';
          case 'sipp': return 'SIPP';
          case 'stocks_and_shares_isa': return 'S&S ISA';
          case 'cash_isa': return 'Cash ISA';
          case 'lisa': return 'LISA';
          case 'gia': return 'GIA';
          case 'cash_savings': return 'Cash Savings';
          default: return pot.replace(/_/g, ' ').toUpperCase();
        }
      };

      const getGroupedAccumulationItems = () => {
        const items: any[] = [];
        const currentYear = new Date().getFullYear();
        const primaryName = profile.name || 'Primary';
        const partnerName = profile.partnerName || 'Partner';
        const primaryCurrentAge = profile.currentAge || 35;
        const primaryRetireAge = profile.targetRetirementAge || 60;
        const partnerCurrentAge = profile.partnerCurrentAge || primaryCurrentAge;
        const partnerRetireAge = profile.partnerTargetRetirementAge || primaryRetireAge;
        const isCouple = Boolean(profile.isCouplePlanning);

        // 1. One-off & Custom Regular Contributions
        (profile.oneOffContributions || []).filter(c => c.enabled !== false).forEach((c) => {
          const isPartnerOwner = c.owner === 'partner';
          const ownerName = isPartnerOwner ? partnerName : primaryName;
          const curAge = isPartnerOwner ? partnerCurrentAge : primaryCurrentAge;
          const retAge = isPartnerOwner ? partnerRetireAge : primaryRetireAge;
          const isMonthly = c.frequency === 'regular_monthly';

          let startYear: number;
          let endYear: number;
          let dateSortKey: string;
          let scheduleDisplay: string;

          if (c.date && c.date.trim() !== '') {
            let cleanDateStr = c.date.trim();
            if (/^00\d{2}/.test(cleanDateStr)) {
              cleanDateStr = '20' + cleanDateStr.slice(2);
            }
            const parts = cleanDateStr.split('-');
            startYear = parseInt(parts[0], 10) || currentYear;
            endYear = startYear;
            dateSortKey = cleanDateStr;
            const dateObj = new Date(cleanDateStr);
            scheduleDisplay = !isNaN(dateObj.getTime())
              ? dateObj.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })
              : cleanDateStr;
          } else if (c.startAge !== undefined) {
            startYear = currentYear + Math.max(0, c.startAge - curAge);
            endYear = c.endAge ? currentYear + Math.max(0, c.endAge - curAge) : currentYear + Math.max(0, retAge - curAge);
            if (endYear < startYear) endYear = startYear;
            dateSortKey = `${startYear}-04-06`;
            if (isMonthly) {
              scheduleDisplay = startYear === endYear
                ? `${startYear} (1 yr)`
                : `${startYear}–${endYear} (${endYear - startYear + 1} yrs)`;
            } else {
              scheduleDisplay = `Tax Year ${startYear}/${(startYear + 1).toString().slice(2)} (Age ${c.startAge})`;
            }
          } else {
            startYear = currentYear;
            endYear = isMonthly ? currentYear + Math.max(0, retAge - curAge) : currentYear;
            if (endYear < startYear) endYear = startYear;
            dateSortKey = `${startYear}-04-06`;
            scheduleDisplay = isMonthly ? `Ongoing (${startYear}–${endYear})` : `Tax Year ${startYear}/${(startYear + 1).toString().slice(2)}`;
          }

          let grossAnnual = c.grossAmount || 0;
          let monthlyAmt: number | undefined = undefined;

          if (isMonthly) {
            if (c.targetPot === 'workplace_pension' && c.workplaceContributionType === 'percent') {
              const salary = isPartnerOwner ? (profile.partnerGrossAnnualSalary || 0) : (profile.grossAnnualSalary || 0);
              const empMo = (salary * ((c.employeePercent || 0) / 100)) / 12;
              const emprMo = (salary * ((c.employerPercent || 0) / 100)) / 12;
              monthlyAmt = empMo + emprMo;
              grossAnnual = monthlyAmt * 12;
            } else {
              monthlyAmt = c.grossAmount || 0;
              grossAnnual = monthlyAmt * 12;
            }
          }

          items.push({
            name: c.name || (isMonthly ? 'Regular Contribution' : 'One-off Lump Sum'),
            category: isMonthly ? 'Monthly Savings' : 'One-off Lump Sum',
            ownerName,
            sourcePot: c.sourcePot,
            targetPot: c.targetPot,
            grossAnnual,
            monthlyAmt,
            isMonthly,
            startYear,
            endYear,
            scheduleDisplay,
            dateSortKey,
            description: c.description || '',
          });
        });

        // 0. Initial Starting Pot Balances
        const addStartingPot = (name: string, potKey: string, balance: number, owner: string) => {
          if (balance > 0) {
            items.push({
              name: `${name} (Starting Balance)`,
              category: 'Starting Balance',
              ownerName: owner,
              targetPot: potKey,
              grossAnnual: balance,
              isMonthly: false,
              startYear: currentYear,
              endYear: currentYear,
              scheduleDisplay: `Start Year (${currentYear})`,
              dateSortKey: `${currentYear}-01-01-A-${potKey}`,
              description: `Initial baseline capital balance`,
            });
          }
        };

        addStartingPot(`${primaryName} Workplace Pension`, 'workplace_pension', pots.workplacePensionBalance || 0, primaryName);
        addStartingPot(`${primaryName} SIPP`, 'sipp', pots.sippBalance || 0, primaryName);
        addStartingPot(`${primaryName} Stocks & Shares ISA`, 'stocks_and_shares_isa', pots.stocksAndSharesIsaBalance || 0, primaryName);
        addStartingPot(`${primaryName} Cash ISA`, 'cash_isa', pots.cashIsaBalance || 0, primaryName);
        addStartingPot(`${primaryName} LISA`, 'lisa', pots.lisaBalance || 0, primaryName);
        addStartingPot(`${primaryName} GIA`, 'gia', pots.giaBalance || 0, primaryName);
        addStartingPot(`${primaryName} Cash Savings`, 'cash_savings', pots.cashSavingsBalance || 0, primaryName);
        addStartingPot(`${primaryName} NS&I Premium Bonds`, 'premium_bonds', pots.premiumBondsBalance || 0, primaryName);

        if (isCouple && profile.partnerPots) {
          const pPots = profile.partnerPots;
          addStartingPot(`${partnerName} Workplace Pension`, 'workplace_pension', pPots.workplacePensionBalance || 0, partnerName);
          addStartingPot(`${partnerName} SIPP`, 'sipp', pPots.sippBalance || 0, partnerName);
          addStartingPot(`${partnerName} Stocks & Shares ISA`, 'stocks_and_shares_isa', pPots.stocksAndSharesIsaBalance || 0, partnerName);
          addStartingPot(`${partnerName} Cash ISA`, 'cash_isa', pPots.cashIsaBalance || 0, partnerName);
          addStartingPot(`${partnerName} LISA`, 'lisa', pPots.lisaBalance || 0, partnerName);
          addStartingPot(`${partnerName} GIA`, 'gia', pPots.giaBalance || 0, partnerName);
          addStartingPot(`${partnerName} Cash Savings`, 'cash_savings', pPots.cashSavingsBalance || 0, partnerName);
          addStartingPot(`${partnerName} NS&I Premium Bonds`, 'premium_bonds', pPots.premiumBondsBalance || 0, partnerName);
        }

        // 2. Base Workplace Pension & Monthly Contributions into pots
        const primaryPots = pots;
        const salary = profile.grossAnnualSalary || 0;
        const hasPrimaryWorkplaceInOneOff = (profile.oneOffContributions || []).some(
          (c) => (c.owner || 'primary') === 'primary' && c.targetPot === 'workplace_pension' && c.frequency === 'regular_monthly'
        );

        if (!hasPrimaryWorkplaceInOneOff) {
          let pEmpPensionMo = primaryPots.workplacePensionMonthlyEmployeeType === 'percent'
            ? (salary * ((primaryPots.workplacePensionMonthlyEmployee || 0) / 100)) / 12
            : (primaryPots.workplacePensionMonthlyEmployee || 0);
          let pEmprPensionMo = (salary * ((primaryPots.employerMatchPercentage || 0) / 100)) / 12;
          let pTotalWorkplaceMo = pEmpPensionMo + pEmprPensionMo;
          if (pTotalWorkplaceMo > 0) {
            const endYr = currentYear + Math.max(0, primaryRetireAge - primaryCurrentAge);
            items.push({
              name: `${primaryName} Workplace Pension (Salary Sacrifice)`,
              category: 'Monthly Savings',
              ownerName: primaryName,
              targetPot: 'workplace_pension',
              grossAnnual: pTotalWorkplaceMo * 12,
              monthlyAmt: pTotalWorkplaceMo,
              isMonthly: true,
              startYear: currentYear,
              endYear: endYr,
              scheduleDisplay: `Ongoing (${currentYear}–${endYr})`,
              dateSortKey: `${currentYear}-01-02-workplace`,
              description: `Employee: £${Math.round(pEmpPensionMo).toLocaleString()}/mo | Employer match: £${Math.round(pEmprPensionMo).toLocaleString()}/mo`,
            });
          }
        }

        const addMonthlyPotContrib = (potName: string, potKey: string, monthlyAmt: number, owner: string, endAge: number, curAge: number) => {
          if (monthlyAmt > 0) {
            const endYr = currentYear + Math.max(0, endAge - curAge);
            items.push({
              name: `${owner} ${potName} Monthly Savings`,
              category: 'Monthly Savings',
              ownerName: owner,
              targetPot: potKey,
              grossAnnual: monthlyAmt * 12,
              monthlyAmt: monthlyAmt,
              isMonthly: true,
              startYear: currentYear,
              endYear: endYr,
              scheduleDisplay: `Ongoing (${currentYear}–${endYr})`,
              dateSortKey: `${currentYear}-01-02-${potKey}`,
              description: `Regular monthly savings of £${Math.round(monthlyAmt).toLocaleString()}/mo`,
            });
          }
        };

        addMonthlyPotContrib('SIPP', 'sipp', pots.sippMonthlyContribution || 0, primaryName, primaryRetireAge, primaryCurrentAge);
        addMonthlyPotContrib('S&S ISA', 'stocks_and_shares_isa', pots.stocksAndSharesIsaMonthlyContribution || 0, primaryName, primaryRetireAge, primaryCurrentAge);
        addMonthlyPotContrib('Cash ISA', 'cash_isa', pots.cashIsaMonthlyContribution || 0, primaryName, primaryRetireAge, primaryCurrentAge);
        addMonthlyPotContrib('LISA', 'lisa', pots.lisaMonthlyContribution || 0, primaryName, primaryRetireAge, primaryCurrentAge);
        addMonthlyPotContrib('GIA', 'gia', pots.giaMonthlyContribution || 0, primaryName, primaryRetireAge, primaryCurrentAge);
        addMonthlyPotContrib('Cash Savings', 'cash_savings', pots.cashSavingsMonthlyContribution || 0, primaryName, primaryRetireAge, primaryCurrentAge);

        if (isCouple && profile.partnerPots) {
          const hasPartnerWorkplaceInOneOff = (profile.oneOffContributions || []).some(
            (c) => c.owner === 'partner' && c.targetPot === 'workplace_pension' && c.frequency === 'regular_monthly'
          );

          if (!hasPartnerWorkplaceInOneOff) {
            const partPots = profile.partnerPots;
            const partSalary = profile.partnerGrossAnnualSalary || 0;
            let partEmpPensionMo = partPots.workplacePensionMonthlyEmployeeType === 'percent'
              ? (partSalary * ((partPots.workplacePensionMonthlyEmployee || 0) / 100)) / 12
              : (partPots.workplacePensionMonthlyEmployee || 0);
            let partEmprPensionMo = (partSalary * ((partPots.employerMatchPercentage || 0) / 100)) / 12;
            let partTotalWorkplaceMo = partEmpPensionMo + partEmprPensionMo;
            if (partTotalWorkplaceMo > 0) {
              const endYr = currentYear + Math.max(0, partnerRetireAge - partnerCurrentAge);
              items.push({
                name: `${partnerName} Workplace Pension (Salary Sacrifice)`,
                category: 'Monthly Savings',
                ownerName: partnerName,
                targetPot: 'workplace_pension',
                grossAnnual: partTotalWorkplaceMo * 12,
                monthlyAmt: partTotalWorkplaceMo,
                isMonthly: true,
                startYear: currentYear,
                endYear: endYr,
                scheduleDisplay: `Ongoing (${currentYear}–${endYr})`,
                dateSortKey: `${currentYear}-01-02-partner-workplace`,
                description: `Employee: £${Math.round(partEmpPensionMo).toLocaleString()}/mo | Employer match: £${Math.round(partEmprPensionMo).toLocaleString()}/mo`,
              });
            }
          }

          const partPots = profile.partnerPots;
          addMonthlyPotContrib('SIPP', 'sipp', partPots.sippMonthlyContribution || 0, partnerName, partnerRetireAge, partnerCurrentAge);
          addMonthlyPotContrib('S&S ISA', 'stocks_and_shares_isa', partPots.stocksAndSharesIsaMonthlyContribution || 0, partnerName, partnerRetireAge, partnerCurrentAge);
          addMonthlyPotContrib('Cash ISA', 'cash_isa', partPots.cashIsaMonthlyContribution || 0, partnerName, partnerRetireAge, partnerCurrentAge);
          addMonthlyPotContrib('LISA', 'lisa', partPots.lisaMonthlyContribution || 0, partnerName, partnerRetireAge, partnerCurrentAge);
          addMonthlyPotContrib('GIA', 'gia', partPots.giaMonthlyContribution || 0, partnerName, partnerRetireAge, partnerCurrentAge);
          addMonthlyPotContrib('Cash Savings', 'cash_savings', partPots.cashSavingsMonthlyContribution || 0, partnerName, partnerRetireAge, partnerCurrentAge);
        }

        // 3. Pot Transfers
        (profile.potTransfers || []).filter(t => t.enabled !== false).forEach((t) => {
          const isSrcPartner = t.owner === 'partner';
          const ownerName = isSrcPartner ? partnerName : primaryName;
          const curAge = isSrcPartner ? partnerCurrentAge : primaryCurrentAge;

          let year: number;
          let dateSortKey: string;
          let scheduleDisplay: string;

          if (t.transferDate && t.transferDate.trim() !== '') {
            const parts = t.transferDate.split('-');
            year = parseInt(parts[0], 10) || currentYear;
            dateSortKey = t.transferDate;
            const dateObj = new Date(t.transferDate);
            scheduleDisplay = !isNaN(dateObj.getTime())
              ? dateObj.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })
              : t.transferDate;
          } else if (t.transferAge !== undefined) {
            year = currentYear + Math.max(0, t.transferAge - curAge);
            dateSortKey = `${year}-04-06`;
            scheduleDisplay = `Tax Year ${year}/${(year + 1).toString().slice(2)} (Age ${t.transferAge})`;
          } else {
            year = currentYear + 2;
            dateSortKey = `${year}-04-06`;
            scheduleDisplay = `Tax Year ${year}/${(year + 1).toString().slice(2)}`;
          }

          const isIsaDst =
            t.destinationPot === 'stocks_and_shares_isa' ||
            t.destinationPot === 'cash_isa' ||
            t.destinationPot === 'lisa';
          const hasStalePensionCopy =
            isIsaDst && Boolean(t.description && /\b(gross|tax relief|annual allowance)\b/i.test(t.description));

          items.push({
            name: t.name || 'Pot Transfer',
            category: 'Pot Transfer',
            ownerName,
            sourcePot: t.sourcePot,
            targetPot: t.destinationPot,
            grossAnnual: t.amount || 0,
            isMonthly: false,
            startYear: year,
            endYear: year,
            scheduleDisplay,
            dateSortKey,
            description: hasStalePensionCopy
              ? `ISA subscription: £${Math.round(t.amount || 0).toLocaleString()} invested net (no pension tax-relief gross-up).`
              : (t.description || ''),
          });
        });

        // 3b. UK Gilt Ladder Purchases (explicitly logged in Appendix 1 so accumulation cash flows match milestones)
        if (profile.giltLadderConfig?.enabled) {
          const gConf = profile.giltLadderConfig;
          const gSum = calculateGiltLadder(gConf, profile, pots);
          if (gSum.totalUpfrontCost > 0) {
            const gPurAge = gConf.purchaseAge || gConf.startAge || profile.targetRetirementAge || 60;
            const gYear = currentYear + Math.max(0, gPurAge - primaryCurrentAge);
            const gSrc = gConf.fundingSource === 'isa' ? 'stocks_and_shares_isa' : (gConf.fundingSource || 'gia');
            items.push({
              name: `UK Gilt Ladder Purchase (${gConf.durationYears || 3}-Yr, Ages ${gPurAge + 1}–${gPurAge + (gConf.durationYears || 3)})`,
              category: 'Gilt Purchase',
              ownerName: primaryName,
              sourcePot: gSrc,
              targetPot: 'gilt_ladder',
              grossAnnual: Math.round(gSum.totalUpfrontCost),
              isMonthly: false,
              startYear: gYear,
              endYear: gYear,
              scheduleDisplay: `Tax Year ${gYear}/${(gYear + 1).toString().slice(2)} (Age ${gPurAge})`,
              dateSortKey: `${gYear}-04-06`,
              description: `Purchases £${Math.round(gSum.totalUpfrontCost).toLocaleString()} of short-dated UK Gilts inside ${gSrc.replace(/_/g, ' ').toUpperCase()} -> £${Math.round(gSum.totalGuaranteedPayout).toLocaleString()} guaranteed payout.`,
            });
          }
        }
        if (isCouple && profile.partnerGiltLadderConfig?.enabled) {
          const pgConf = { ...profile.partnerGiltLadderConfig, owner: 'partner' as const };
          const pgSum = calculateGiltLadder(pgConf, profile, sanitizePots(profile.partnerPots, DEFAULT_PARTNER_POTS));
          if (pgSum.totalUpfrontCost > 0) {
            const pgPurAge = pgConf.purchaseAge || pgConf.startAge || profile.partnerTargetRetirementAge || 60;
            const pgYear = currentYear + Math.max(0, pgPurAge - partnerCurrentAge);
            const pgSrc = pgConf.fundingSource === 'isa' ? 'stocks_and_shares_isa' : (pgConf.fundingSource || 'gia');
            items.push({
              name: `Partner UK Gilt Ladder Purchase (${pgConf.durationYears || 3}-Yr)`,
              category: 'Gilt Purchase',
              ownerName: partnerName,
              sourcePot: pgSrc,
              targetPot: 'gilt_ladder',
              grossAnnual: Math.round(pgSum.totalUpfrontCost),
              isMonthly: false,
              startYear: pgYear,
              endYear: pgYear,
              scheduleDisplay: `Tax Year ${pgYear}/${(pgYear + 1).toString().slice(2)} (Age ${pgPurAge})`,
              dateSortKey: `${pgYear}-04-06`,
              description: `Purchases £${Math.round(pgSum.totalUpfrontCost).toLocaleString()} of short-dated UK Gilts inside ${pgSrc.replace(/_/g, ' ').toUpperCase()}.`,
            });
          }
        }

        // 4. DB Pension Tax-Free Lump Sum Payouts
        (profile.dbPensions || []).filter(db => db.enabled !== false && db.taxFreeLumpSum && db.taxFreeLumpSum > 0).forEach((db) => {
          const isPartnerOwner = db.owner === 'partner';
          const ownerName = isPartnerOwner ? partnerName : primaryName;
          const curAge = isPartnerOwner ? partnerCurrentAge : primaryCurrentAge;
          const startAge = db.startAge || 60;
          const year = currentYear + Math.max(0, startAge - curAge);

          items.push({
            name: `${db.name} (DB Tax-Free Lump Sum)`,
            category: 'DB Lump Sum',
            ownerName,
            targetPot: db.targetPot || 'cash_savings',
            grossAnnual: db.taxFreeLumpSum,
            isMonthly: false,
            startYear: year,
            endYear: year,
            scheduleDisplay: `Age ${startAge} (${year})`,
            dateSortKey: `${year}-04-06`,
            description: `DB pension lump sum payout`,
          });
        });

        return items.sort((a, b) => (a.dateSortKey || '').localeCompare(b.dateSortKey || ''));
      };

      const getAccumulationLedgerItems = () => {
        const grouped = getGroupedAccumulationItems();
        return grouped.map((g) => ({
          ...g,
          dateDisplay: g.scheduleDisplay,
        })).sort((a, b) => (a.dateSortKey || '').localeCompare(b.dateSortKey || ''));
      };

      const accumLedgerItems = getAccumulationLedgerItems();
      const accumRowsPerPage = 38;
      const totalAccumPages = Math.ceil(accumLedgerItems.length / accumRowsPerPage) || 1;

      // Determine Sankey Milestones for Appendix 5
      const isCouple = Boolean(profile.isCouplePlanning);
      const priName = profile.name || 'Primary';
      const partName = profile.partnerName || 'Partner';
      const partnerOffset = isCouple ? ((profile.partnerCurrentAge ?? profile.currentAge) - profile.currentAge) : 0;
      const targetRetireAgeVal = targetAge;
      const primaryAccessAgeVal = getPensionAccessAge(profile);
      const partnerAccessAgeVal = isCouple ? getPartnerPensionAccessAge(profile) : primaryAccessAgeVal;
      const primarySpaVal = (profile.statePensionAge || 67) + (profile.statePensionDeferralYears || 0);
      const partnerSpaVal = isCouple ? ((profile.partnerStatePensionAge || 67) + (profile.partnerStatePensionDeferralYears || 0)) : primarySpaVal;

      interface RawMilestoneEvent {
        primaryAge: number;
        title: string;
        subtitle: string;
        phaseLabel: string;
        priority: number;
      }

      const rawEvents: RawMilestoneEvent[] = [];

      // 1. Accumulation Phase at Current Age
      if (profile.currentAge < targetRetireAgeVal) {
        rawEvents.push({
          primaryAge: profile.currentAge,
          title: `Accumulation Cash Flow — Current Age (${profile.currentAge})`,
          subtitle: isCouple
            ? 'Household earned income split by earner, statutory UK taxes, workplace pensions & ISA savings'
            : 'Earned income, income tax, National Insurance, pension contributions & net living allocation',
          phaseLabel: `Accumulation Phase (Age ${profile.currentAge})`,
          priority: 1,
        });
      }

      // 2. Primary Target Retirement
      rawEvents.push({
        primaryAge: targetRetireAgeVal,
        title: `${isCouple ? `${priName} ` : ''}Target Retirement (Age ${targetRetireAgeVal})`,
        subtitle: isCouple
          ? `${priName} reaches target retirement age; initial decumulation drawdown, pot sequencing & tax deductions`
          : 'Initial retirement drawdown, flexi-access pot withdrawals, income tax & living allocation',
        phaseLabel: `Retirement Phase (Age ${targetRetireAgeVal})`,
        priority: 2,
      });

      // 3. Partner Target Retirement (if couple and different primary age)
      if (isCouple && profile.partnerTargetRetirementAge) {
        const pAgeAtPartRet = profile.partnerTargetRetirementAge - partnerOffset;
        const isPartnerWorking = (profile.partnerGrossAnnualSalary || 0) > 0;
        if (pAgeAtPartRet >= profile.currentAge && pAgeAtPartRet <= horizonAge) {
          rawEvents.push({
            primaryAge: pAgeAtPartRet,
            title: isPartnerWorking
              ? `${partName} Target Retirement (${partName} Age ${profile.partnerTargetRetirementAge})`
              : `${partName} SIPP / Target Age (${partName} Age ${profile.partnerTargetRetirementAge})`,
            subtitle: isPartnerWorking
              ? `${partName} reaches target retirement age; dual household decumulation & joint tax optimization`
              : `${partName} (non-working) reaches SIPP drawdown / target age; joint household tax optimization`,
            phaseLabel: `${isPartnerWorking ? 'Partner Retirement' : 'Partner SIPP Access'} (${partName} Age ${profile.partnerTargetRetirementAge})`,
            priority: 3,
          });
        }
      }

      // 4. Primary Pension Access (NMPA)
      if (primaryAccessAgeVal !== targetRetireAgeVal && primaryAccessAgeVal !== profile.currentAge && primaryAccessAgeVal <= horizonAge) {
        rawEvents.push({
          primaryAge: primaryAccessAgeVal,
          title: `${isCouple ? `${priName} ` : ''}Private Pension Access (NMPA Age ${primaryAccessAgeVal})`,
          subtitle: `Earliest private pension access milestone — DC pension pot access & 25% PCLS liquidity`,
          phaseLabel: `Private Pension Access (Age ${primaryAccessAgeVal})`,
          priority: 4,
        });
      }

      // 5. Partner Pension Access (NMPA)
      if (isCouple) {
        const pAgeAtPartNmpa = partnerAccessAgeVal - partnerOffset;
        if (pAgeAtPartNmpa !== primaryAccessAgeVal && pAgeAtPartNmpa >= profile.currentAge && pAgeAtPartNmpa <= horizonAge) {
          rawEvents.push({
            primaryAge: pAgeAtPartNmpa,
            title: `${partName} Private Pension Access (${partName} Age ${partnerAccessAgeVal})`,
            subtitle: `${partName} reaches private pension access — Partner DC pot liquidity & tax-free cash extraction`,
            phaseLabel: `Partner Pension Access (${partName} Age ${partnerAccessAgeVal})`,
            priority: 5,
          });
        }
      }

      // 6. Primary State Pension Start Age
      if (profile.includeStatePension ?? true) {
        if (primarySpaVal >= profile.currentAge && primarySpaVal <= horizonAge) {
          rawEvents.push({
            primaryAge: primarySpaVal,
            title: `${isCouple ? `${priName} ` : ''}State Pension Start (Age ${primarySpaVal})`,
            subtitle: `Guaranteed DWP State Pension commencement (£${Math.round(profile.statePensionAmountAnnual ?? profile.fullStatePensionAmount ?? STATE_PENSION_FULL_ANNUAL).toLocaleString()}/yr Triple-Lock floor)`,
            phaseLabel: `State Pension Age (${primarySpaVal})`,
            priority: 6,
          });
        }
      }

      // 7. Partner State Pension Start Age
      if (isCouple && (profile.partnerIncludeStatePension ?? true)) {
        const pAgeAtPartSpa = partnerSpaVal - partnerOffset;
        if (pAgeAtPartSpa >= profile.currentAge && pAgeAtPartSpa <= horizonAge) {
          rawEvents.push({
            primaryAge: pAgeAtPartSpa,
            title: `${partName} State Pension Start (${partName} Age ${partnerSpaVal})`,
            subtitle: `${partName} DWP State Pension commencement (£${Math.round(profile.partnerStatePensionAmountAnnual ?? profile.partnerFullStatePensionAmount ?? profile.fullStatePensionAmount ?? STATE_PENSION_FULL_ANNUAL).toLocaleString()}/yr guaranteed floor)`,
            phaseLabel: `Partner State Pension (${partName} Age ${partnerSpaVal})`,
            priority: 7,
          });
        }
      }

      // 8. Primary UK Gilt Ladder Execution
      if (profile.giltLadderConfig?.enabled) {
        const priGiltAge = Math.max(profile.currentAge, profile.giltLadderConfig.purchaseAge ?? profile.giltLadderConfig.startAge ?? targetRetireAgeVal);
        if (priGiltAge <= horizonAge) {
          rawEvents.push({
            primaryAge: priGiltAge,
            title: `${isCouple ? `${priName} ` : ''}UK Gilt Ladder Purchase (Age ${priGiltAge})`,
            subtitle: `Capital deployed to purchase a ${profile.giltLadderConfig.durationYears || 5}-year UK Gilt ladder delivering £${Math.round(profile.giltLadderConfig.targetAnnualIncome || 25000).toLocaleString()}/yr fixed income`,
            phaseLabel: `Gilt Ladder Execution (Age ${priGiltAge})`,
            priority: 8,
          });
        }
      }

      // 9. Partner UK Gilt Ladder Execution
      if (isCouple && profile.partnerGiltLadderConfig?.enabled) {
        const partGiltAge = Math.max(profile.partnerCurrentAge ?? profile.currentAge, profile.partnerGiltLadderConfig.purchaseAge ?? profile.partnerGiltLadderConfig.startAge ?? (profile.partnerTargetRetirementAge ?? 60));
        const pAgeAtPartGilt = partGiltAge - partnerOffset;
        if (pAgeAtPartGilt >= profile.currentAge && pAgeAtPartGilt <= horizonAge) {
          rawEvents.push({
            primaryAge: pAgeAtPartGilt,
            title: `${partName} UK Gilt Ladder Purchase (${partName} Age ${partGiltAge})`,
            subtitle: `Capital deployed for ${partName}'s ${profile.partnerGiltLadderConfig.durationYears || 5}-year UK Gilt ladder delivering £${Math.round(profile.partnerGiltLadderConfig.targetAnnualIncome || 25000).toLocaleString()}/yr fixed income`,
            phaseLabel: `Partner Gilt Ladder (${partName} Age ${partGiltAge})`,
            priority: 9,
          });
        }
      }

      // 10. Property Right-Sizing
      if (profile.propertyDownsizePlan?.enabled) {
        const dsAge = profile.propertyDownsizePlan.downsizeAge || 68;
        if (dsAge >= profile.currentAge && dsAge <= horizonAge) {
          const dsProj = projections.find((p) => p.age === dsAge);
          const releasedAmt = dsProj?.propertyDownsizeEquityReleased || 0;
          rawEvents.push({
            primaryAge: dsAge,
            title: `Property Right-Sizing Event (Age ${dsAge})`,
            subtitle: `Equity released (£${Math.round(releasedAmt).toLocaleString()}) from property downsizing injected into liquid retirement pots`,
            phaseLabel: `Right-Sizing Event (Age ${dsAge})`,
            priority: 10,
          });
        }
      }

      // 11. Custom Decumulation Life Events (Major items)
      (profile.decumulationLifeEvents || []).filter(e => e.enabled && e.amount > 0).forEach((ev, evIdx) => {
        const isPart = ev.owner === 'partner';
        const pAgeAtEv = isPart ? ev.age - partnerOffset : ev.age;
        if (pAgeAtEv >= profile.currentAge && pAgeAtEv <= horizonAge) {
          rawEvents.push({
            primaryAge: pAgeAtEv,
            title: `${isPart ? `${partName} ` : ''}Life Event: ${ev.name} (${isPart ? `${partName} Age ${ev.age}` : `Age ${ev.age}`})`,
            subtitle: `${ev.type === 'income' ? 'Lump sum inflow' : 'Major capital expenditure'} of £${Math.round(ev.amount).toLocaleString()} (${ev.targetPot || 'General'} pot)`,
            phaseLabel: `Life Event (Age ${pAgeAtEv})`,
            priority: 11 + evIdx,
          });
        }
      });

      // Group raw events by unique primaryAge
      const groupedByAge = new Map<number, RawMilestoneEvent[]>();
      rawEvents.forEach((ev) => {
        const existing = groupedByAge.get(ev.primaryAge) || [];
        existing.push(ev);
        groupedByAge.set(ev.primaryAge, existing);
      });

      // Sort ages ascending
      const sortedAges = Array.from(groupedByAge.keys()).sort((a, b) => a - b);

      const sankeyMilestones: {
        title: string;
        subtitle: string;
        age: number;
        viewMode: 'combined' | 'split' | 'primary' | 'partner';
        phaseLabel: string;
      }[] = sortedAges.map((age, idx) => {
        const events = groupedByAge.get(age)!;
        const milestoneNum = idx + 1;

        let title = `Milestone ${milestoneNum}: `;
        if (events.length === 1) {
          title += events[0].title;
        } else {
          // Multi-event combined title
          const mainTitles = events.map(e => e.title.replace(/\s*\(.*?\)\s*/g, '').trim());
          title += `${mainTitles.join(' & ')} (Age ${age})`;
        }

        const subtitle = events.map(e => e.subtitle).join(' • ');
        const phaseLabel = events[0].phaseLabel;

        return {
          title,
          subtitle,
          age,
          viewMode: isCouple ? 'split' : 'combined',
          phaseLabel,
        };
      });

      const totalSankeyPages = sankeyMilestones.length;

      // Helper function for header bar (exact "Page X of Y" footers are stamped in the final two-pass loop)
      const renderPageHeader = (title: string, _pageNum?: number) => {
        doc.setFillColor(slateDark[0], slateDark[1], slateDark[2]);
        doc.rect(0, 0, 210, 14, 'F');
        doc.setFillColor(emeraldColor[0], emeraldColor[1], emeraldColor[2]);
        doc.rect(0, 12, 210, 2, 'F');

        doc.setTextColor(255, 255, 255);
        doc.setFont('helvetica', 'bold');
        const leftHeaderRaw = `${appName} • ${reportFullTitle}`;
        doc.setFontSize(leftHeaderRaw.length > 52 ? 7.4 : 8.5);
        let leftHeader = leftHeaderRaw;
        if (leftHeader.length > 62) {
          const cutIdx = leftHeader.lastIndexOf(' ', 60);
          leftHeader = `${leftHeader.slice(0, cutIdx > 30 ? cutIdx : 58).trim()}...`;
        }
        doc.text(leftHeader, 14, 8.5);

        doc.setFontSize(title.length > 44 ? 7.2 : 8);
        doc.setFont('helvetica', 'normal');
        const rightTitle = title.length > 54 ? `${title.slice(0, 52)}...` : title;
        doc.text(rightTitle, 196, 8.5, { align: 'right' });
      };

      // Two-pass TOC page registry (exact actual page numbers stamped onto Page 2 at the end)
      const tocPageMap: Record<string, number> = {};
      const recordTocPage = (id: string) => {
        if (tocPageMap[id] === undefined) {
          tocPageMap[id] = doc.getNumberOfPages();
        }
      };

      // Milestone Projections
      const primaryAccessAge = getPensionAccessAge(profile);
      const primarySpaAge = (profile.statePensionAge || 67) + (profile.statePensionDeferralYears || 0);

      const getSnapshotForAge = (targetAgeVal: number) => {
        if (!projections || projections.length === 0) {
          return { totalPot: 0, pensionPot: 0, isaPot: 0, cashGiaPot: 0, targetRetirementIncome: 0, age: targetAgeVal, year: new Date().getFullYear() };
        }
        const match = projections.find((p) => p.age === targetAgeVal);
        if (match) return match;
        if (targetAgeVal < projections[0].age) return projections[0];
        return projections[projections.length - 1];
      };

      const privateAccessYear = getSnapshotForAge(primaryAccessAge);
      const retirementYear = getSnapshotForAge(targetAge);
      const statePensionYear = getSnapshotForAge(primarySpaAge);

      // Calculate totals for cover page & summary
      const isCouplePrelim = Boolean(profile.isCouplePlanning);
      const potRowsPrelim = [
        { name: 'Workplace Pension', primary: pots?.workplacePensionBalance || 0, partner: isCouplePrelim ? (profile.partnerPots?.workplacePensionBalance || profile.partnerWorkplacePensionBalance || 0) : 0 },
        { name: 'SIPP / Personal Pension', primary: pots?.sippBalance || 0, partner: isCouplePrelim ? (profile.partnerPots?.sippBalance || profile.partnerSippBalance || 0) : 0 },
        { name: 'Stocks & Shares ISA', primary: pots?.stocksAndSharesIsaBalance || 0, partner: isCouplePrelim ? (profile.partnerPots?.stocksAndSharesIsaBalance || profile.partnerIsaBalance || 0) : 0 },
        { name: 'Cash ISA', primary: pots?.cashIsaBalance || 0, partner: isCouplePrelim ? (profile.partnerPots?.cashIsaBalance || 0) : 0 },
        { name: 'Lifetime ISA (LISA)', primary: pots?.lisaBalance || 0, partner: isCouplePrelim ? (profile.partnerPots?.lisaBalance || 0) : 0 },
        { name: 'General Investment Account (GIA)', primary: pots?.giaBalance || 0, partner: isCouplePrelim ? (profile.partnerPots?.giaBalance || 0) : 0 },
        { name: 'Cash Savings & Emergency Fund', primary: pots?.cashSavingsBalance || 0, partner: isCouplePrelim ? (profile.partnerPots?.cashSavingsBalance || 0) : 0 },
        { name: 'NS&I Premium Bonds (Tax-Free)', primary: pots?.premiumBondsBalance || 0, partner: isCouplePrelim ? (profile.partnerPots?.premiumBondsBalance || 0) : 0 },
      ];
      let totalCurrentPrimary = 0;
      let totalCurrentPartner = 0;
      potRowsPrelim.forEach((row) => {
        totalCurrentPrimary += row.primary;
        totalCurrentPartner += row.partner;
      });
      if (!isCouplePrelim) {
        totalCurrentPartner = 0;
      }

      const shortfallYears = (projections || []).filter((p) => p.isRetired && p.age <= horizonAge && (p.incomeShortfall || 0) > 25);
      const isPlanFeasible = shortfallYears.length === 0;

      // Yield main UI thread to update button state & render spinner
      await new Promise((r) => setTimeout(r, 0));

      // Run Monte Carlo simulations asynchronously via Web Worker (with main-thread fallback)
      const pdfMcRuns = (profile.monteCarloParams?.numSimulations && profile.monteCarloParams.numSimulations !== 500)
        ? profile.monteCarloParams.numSimulations
        : 10000;
      const mcBaseParams = {
        ...(profile.monteCarloParams || {}),
        numSimulations: pdfMcRuns,
        accumulationVolatility: profile.monteCarloParams?.accumulationVolatility ?? 12.0,
        decumulationVolatility: profile.monteCarloParams?.decumulationVolatility ?? 8.0,
        maxAge: horizonAge,
        useCashBuffer: profile.monteCarloParams?.useCashBuffer ?? false,
        cashBufferYears: profile.monteCarloParams?.cashBufferYears ?? 2,
        crashStartAge: profile.monteCarloParams?.crashStartAge ?? profile.targetRetirementAge,
        crashDurationYears: profile.monteCarloParams?.crashDurationYears ?? 2,
        crashYearDropsPercent: profile.monteCarloParams?.crashYearDropsPercent ?? [30, 15],
        stressedReturnDropPercent: profile.monteCarloParams?.stressedReturnDropPercent ?? 2.0,
      };
      const [mcNormalPrelim, mcStressed, mcCrash, historicSim, mcFixedPlan, historicFixedSim, mcFixedStressedPlan] = await Promise.all([
        runMonteCarloAsync(profile, pots, exportTaxResult as any, {
          ...mcBaseParams,
          marketScenario: 'standard',
        }),
        runMonteCarloAsync(profile, pots, exportTaxResult as any, {
          ...mcBaseParams,
          marketScenario: 'stressed',
        }),
        runMonteCarloAsync(profile, pots, exportTaxResult as any, {
          ...mcBaseParams,
          marketScenario: 'early_crash',
        }),
        runHistoricAsync(profile, pots, exportTaxResult as any, horizonAge),
        profile.dynamicSpendingRules?.enabled
          ? runMonteCarloAsync(
              { ...profile, dynamicSpendingRules: { ...profile.dynamicSpendingRules, enabled: false } },
              pots,
              exportTaxResult as any,
              {
                ...mcBaseParams,
                numSimulations: pdfMcRuns,
                marketScenario: 'standard',
              }
            )
          : Promise.resolve(null),
        profile.dynamicSpendingRules?.enabled
          ? runHistoricAsync(
              { ...profile, dynamicSpendingRules: { ...profile.dynamicSpendingRules, enabled: false } },
              pots,
              exportTaxResult as any,
              horizonAge
            )
          : Promise.resolve(null),
        profile.dynamicSpendingRules?.enabled
          ? runMonteCarloAsync(
              { ...profile, dynamicSpendingRules: { ...profile.dynamicSpendingRules, enabled: false } },
              pots,
              exportTaxResult as any,
              {
                ...mcBaseParams,
                numSimulations: pdfMcRuns,
                marketScenario: 'stressed',
              }
            )
          : Promise.resolve(null),
      ]);
      const mcNormalSuccessRate = mcNormalPrelim?.successRate ?? mcNormalPrelim?.successRateTargetAge ?? 0;
      const mcFixedSuccessRate = mcFixedPlan
        ? (mcFixedPlan.successRate ?? mcFixedPlan.successRateTargetAge ?? 0)
        : null;
      const mcFixedStressedSuccessRate = mcFixedStressedPlan
        ? (mcFixedStressedPlan.successRate ?? mcFixedStressedPlan.successRateTargetAge ?? 0)
        : null;
      const classifyHistoricRuns = (sim: typeof historicSim | null) => {
        const runs = sim?.runResults || [];
        const failed = runs.filter((r) => !r.isSuccess);
        const isBridgeGapRun = (r: typeof runs[number]) =>
          (r.depletedAtAge !== null && r.depletedAtAge < primaryAccessAge) || r.minPotBalance > 1000;
        const bridgeGaps = failed.filter(isBridgeGapRun);
        const postNmpaDepletions = failed.filter((r) => !isBridgeGapRun(r));
        const lastHistCalYr = HISTORIC_MARKET_DATA[HISTORIC_MARKET_DATA.length - 1]?.year ?? 2024;
        const observedRuns = runs.filter((r) => r.startYear + Math.max(1, r.trajectory.length) - 1 <= lastHistCalYr);
        const wrappedRuns = runs.filter((r) => r.startYear + Math.max(1, r.trajectory.length) - 1 > lastHistCalYr);
        const observedSuccessRate =
          observedRuns.length > 0
            ? Number(((observedRuns.filter((r) => r.isSuccess).length / observedRuns.length) * 100).toFixed(1))
            : null;
        return {
          total: runs.length || 75,
          passed: runs.length - failed.length,
          failedCount: failed.length,
          bridgeGapCount: bridgeGaps.length,
          postNmpaDepleteCount: postNmpaDepletions.length,
          bridgeGapRuns: bridgeGaps,
          postNmpaDepleteRuns: postNmpaDepletions,
          failedRuns: failed,
          observedCount: observedRuns.length,
          wrappedCount: wrappedRuns.length,
          observedSuccessRate,
        };
      };
      const histStats = classifyHistoricRuns(historicSim);
      const histFixedStats = historicFixedSim ? classifyHistoricRuns(historicFixedSim) : null;
      const histFixedSuccessRate = historicFixedSim ? historicFixedSim.successRate : null;
      const histFixedDepletedCount = histFixedStats ? histFixedStats.failedCount : null;
      const mcStressedSuccessRate = mcStressed?.successRate ?? mcStressed?.successRateTargetAge ?? mcNormalSuccessRate;
      const mcCrashSuccessRate = mcCrash?.successRate ?? mcCrash?.successRateTargetAge ?? mcNormalSuccessRate;
      const histSuccessRate = historicSim?.successRate ?? mcNormalSuccessRate;
      const histDepletedCount = histStats.failedCount;
      const riskRates = [mcNormalSuccessRate, mcStressedSuccessRate, mcCrashSuccessRate, histSuccessRate];
      const decisionGradeMin = Math.min(...riskRates);
      const decisionGradeMax = Math.max(...riskRates);
      const decisionGradeRangeStr = `${Math.round(decisionGradeMin)}%–${Math.round(decisionGradeMax)}%`;

      // Pre-compute executive caveats (low volatility assumption vs allocation, and GK spending cuts)
      // so Cover (Page 1), Executive Summary (Page 3), and MC Section 15 never sedate the reader.
      const coverRecVol = getRecommendedAllocationVolatility(profile);
      const hasLowVolCaveat = (mcBaseParams.decumulationVolatility ?? 8.0) < coverRecVol.decVol - 2.0;
      const coverGkSum = mcNormalPrelim?.dynamicSpendingSummary;
      const coverGkDeliveryPct =
        coverGkSum && coverGkSum.avgBaselineRealSpending > 0
          ? Math.round((coverGkSum.avgLifetimeRealSpendingP50 / coverGkSum.avgBaselineRealSpending) * 1000) / 10
          : 100;
      const coverBelowTargetCutPct = coverGkSum?.pctRunsWithBelowTargetCut;
      const coverMaterialCutPct = coverGkSum?.pctRunsWithMaterialCut ?? 0;
      const hasGkCutCaveat = Boolean(
        profile.dynamicSpendingRules?.enabled &&
          coverGkSum &&
          (coverGkDeliveryPct < 90 ||
            (coverBelowTargetCutPct ?? coverGkSum.pctRunsWithAnyCut) > 50 ||
            coverMaterialCutPct > 25)
      );
      const hasHeadlineCaveats = hasLowVolCaveat || hasGkCutCaveat;
      const headlineCaveatParts: string[] = [];
      if (hasLowVolCaveat) {
        headlineCaveatParts.push(
          `MC vol ${mcBaseParams.decumulationVolatility.toFixed(1)}% vs ~${coverRecVol.decVol.toFixed(1)}% implied (${coverRecVol.equityPctDecum}% eq)`
        );
      }
      if (hasGkCutCaveat && coverGkSum) {
        const noCutParts: string[] = [];
        if (mcFixedSuccessRate !== null) noCutParts.push(`MC ${mcFixedSuccessRate.toFixed(1)}%`);
        if (histFixedSuccessRate !== null) noCutParts.push(`Hist ${histFixedSuccessRate.toFixed(1)}%`);
        const noCutSuffix = noCutParts.length > 0 ? ` | No-Cut Fixed: ${noCutParts.join(' / ')}` : '';
        const coverCutPhrase =
          coverBelowTargetCutPct !== undefined
            ? `${Math.round(coverBelowTargetCutPct)}% below target, ${Math.round(coverMaterialCutPct)}% >10% cut`
            : `${coverGkSum.pctRunsWithAnyCut.toFixed(0)}% cut`;
        headlineCaveatParts.push(
          `GK delivers ${coverGkDeliveryPct}% spend (${coverCutPhrase})${noCutSuffix}`
        );
      }
      const headlineCaveatLine = headlineCaveatParts.join('  |  ');

      // Generate dynamic auto-narrative text
      const autoNarrative = generatePlanNarrative({
        profile,
        projections,
        mcResult: mcNormalPrelim,
        ihtState: profile.ihtSettings,
        taxRegion: profile.taxRegion,
        drawdownStrategy: profile.drawdownStrategy || 'Tax-Optimised Waterfall',
      });

      // =========================================================================
      // PAGE 1: COVER PAGE
      // =========================================================================
      // Full Bleed Dark Header
      doc.setFillColor(slateDark[0], slateDark[1], slateDark[2]);
      doc.rect(0, 0, 210, 58, 'F');
      doc.setFillColor(emeraldColor[0], emeraldColor[1], emeraldColor[2]);
      doc.rect(0, 56, 210, 2, 'F');

      doc.setTextColor(16, 185, 129);
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(9);
      doc.text(`${appName.toUpperCase()} • WEALTH & DECUMULATION MODEL`, 14, 16);

      doc.setTextColor(255, 255, 255);
      doc.setFontSize(17);
      doc.text('UK RETIREMENT PLAN & FINANCIAL REPORT', 14, 26);

      doc.setFontSize(10.5);
      doc.setFont('helvetica', 'normal');
      doc.setTextColor(203, 213, 225);
      doc.text(`Prepared for: ${peopleLabel}`, 14, 36);
      const safeCoverPlanName = String(activePlanName || '')
        .replace(/→/g, '->')
        .replace(/←/g, '<-');
      doc.setFontSize(8.5);
      const coverScenarioLines: string[] = doc.splitTextToSize(`Scenario: ${safeCoverPlanName}`, 182).slice(0, 2);
      doc.text(coverScenarioLines, 14, 42);
      doc.text(`Generated: ${new Date().toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' })}`, 14, 42 + coverScenarioLines.length * 4.2 + 1.5);

      let covY = 64;

      // Card 1: Household Details Box
      doc.setFillColor(248, 250, 252);
      doc.roundedRect(14, covY, 182, 34, 3, 3, 'F');
      doc.setDrawColor(226, 232, 240);
      doc.roundedRect(14, covY, 182, 34, 3, 3, 'D');

      doc.setTextColor(slateDark[0], slateDark[1], slateDark[2]);
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(9.5);
      doc.text('Client Household Parameters & Scope', 18, covY + 6.5);

      doc.setFont('helvetica', 'normal');
      doc.setFontSize(8);
      doc.setTextColor(51, 65, 85);
      doc.text(`• Primary Member: ${primaryName} (Age ${currentAge})`, 18, covY + 14);
      const modelledRetCalYrCov = (projections[0]?.year ?? new Date().getFullYear()) + Math.max(0, targetAge - currentAge);
      const rawRetAgeCov = profile.targetRetirementAge || targetAge;
      const hasDatedRetireCov = profile.targetRetirementInputMode === 'date' && Boolean(profile.targetRetirementDate && /^\d{4}-\d{2}-\d{2}/.test(profile.targetRetirementDate));
      const retTimingCovStr = hasDatedRetireCov
        ? `Age ${rawRetAgeCov} (${profile.targetRetirementDate}; ${modelledRetCalYrCov}/${String((modelledRetCalYrCov + 1) % 100).padStart(2, '0')} Tax Yr)`
        : `Age ${targetAge} (${modelledRetCalYrCov})`;
      doc.text(`• Target Retirement Age: ${retTimingCovStr}`, 18, covY + 20);
      doc.text(`• Private Pension Access Age: Age ${primaryAccessAge}`, 18, covY + 26);

      if (profile.isCouplePlanning) {
        const partRetLabel = (profile.partnerGrossAnnualSalary || 0) > 0 ? 'Partner Retirement Age' : 'Partner Target / SIPP Age';
        doc.text(`• Partner Member: ${partnerName} (Age ${profile.partnerCurrentAge || currentAge})`, 108, covY + 14);
        doc.text(`• ${partRetLabel}: Age ${profile.partnerTargetRetirementAge || targetAge}`, 108, covY + 20);
        doc.text(`• Planning Horizon: Age ${horizonAge}`, 108, covY + 26);
      } else {
        doc.text(`• Household Structure: Single Member Planning`, 108, covY + 14);
        doc.text(`• Planning Horizon: Age ${horizonAge}`, 108, covY + 20);
        doc.text(`• Tax Region: ${(profile.taxRegion || 'england_ni_wales').replace(/_/g, ' ').toUpperCase()}`, 108, covY + 26);
      }

      covY += 38;

      // Card 2: Key Executive Metrics Overview (Grid of 6 KPIs)
      const card2H = hasHeadlineCaveats ? 66 : 60;
      doc.setFillColor(248, 250, 252);
      doc.roundedRect(14, covY, 182, card2H, 3, 3, 'F');
      doc.setDrawColor(226, 232, 240);
      doc.roundedRect(14, covY, 182, card2H, 3, 3, 'D');

      doc.setTextColor(slateDark[0], slateDark[1], slateDark[2]);
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(9.5);
      doc.text('Key Executive Metrics Overview', 18, covY + 7);

      // Grid Row 1
      // KPI 1
      doc.setFillColor(255, 255, 255);
      doc.roundedRect(18, covY + 11, 85, 14, 2, 2, 'F');
      doc.setFontSize(6.5);
      doc.setTextColor(100, 116, 139);
      doc.text('CURRENT COMBINED PORTFOLIO WEALTH', 22, covY + 15.5);
      doc.setFontSize(9);
      doc.setFont('helvetica', 'bold');
      doc.setTextColor(13, 148, 136);
      doc.text(`£${Math.round(totalCurrentPrimary + totalCurrentPartner).toLocaleString()}`, 22, covY + 21.5);

      // KPI 2 (First milestone age)
      const isAdjusted = profile.adjustForInflation !== false;
      const getScaledPot = (snap: any) => {
        const ageVal = snap?.age || profile.targetRetirementAge;
        const off = Math.max(0, ageVal - profile.currentAge);
        const f = Math.pow(1 + (profile.expectedInflationRate ?? 2.5) / 100, off);
        const s = (isAdjusted && f > 0) ? (1 / f) : 1;
        return Math.round((snap?.totalPot || 0) * s);
      };

      const kpi2Obj = targetAge <= primaryAccessAge ? retirementYear : privateAccessYear;
      const kpi2Title = targetAge <= primaryAccessAge
        ? `PROJECTED WEALTH AT RETIREMENT AGE (${targetAge})${isAdjusted ? ' (REAL)' : ''}`
        : `PROJECTED WEALTH AT PRIVATE PENSION AGE (${primaryAccessAge})${isAdjusted ? ' (REAL)' : ''}`;
      doc.setFillColor(255, 255, 255);
      doc.roundedRect(107, covY + 11, 85, 14, 2, 2, 'F');
      doc.setFontSize(6.5);
      doc.setTextColor(100, 116, 139);
      doc.text(kpi2Title, 111, covY + 15.5);
      doc.setFontSize(9);
      doc.setFont('helvetica', 'bold');
      doc.setTextColor(16, 185, 129);
      doc.text(`£${getScaledPot(kpi2Obj).toLocaleString()}`, 111, covY + 21.5);

      // Grid Row 2
      // KPI 3 (Second milestone age)
      const kpi3Obj = targetAge <= primaryAccessAge ? privateAccessYear : retirementYear;
      const kpi3Title = targetAge <= primaryAccessAge
        ? `PROJECTED WEALTH AT PRIVATE PENSION AGE (${primaryAccessAge})${isAdjusted ? ' (REAL)' : ''}`
        : `PROJECTED WEALTH AT RETIREMENT AGE (${targetAge})${isAdjusted ? ' (REAL)' : ''}`;
      doc.setFillColor(255, 255, 255);
      doc.roundedRect(18, covY + 27, 85, 14, 2, 2, 'F');
      doc.setFontSize(6.5);
      doc.setTextColor(100, 116, 139);
      doc.text(kpi3Title, 22, covY + 31.5);
      doc.setFontSize(9);
      doc.setFont('helvetica', 'bold');
      doc.setTextColor(120, 53, 15);
      doc.text(`£${getScaledPot(kpi3Obj).toLocaleString()}`, 22, covY + 37.5);

      // KPI 4
      doc.setFillColor(255, 255, 255);
      doc.roundedRect(107, covY + 27, 85, 14, 2, 2, 'F');
      doc.setFontSize(6.5);
      doc.setTextColor(100, 116, 139);
      doc.text(`PROJECTED WEALTH AT STATE PENSION AGE (${primarySpaAge})${isAdjusted ? ' (REAL)' : ''}`, 111, covY + 31.5);
      doc.setFontSize(9);
      doc.setFont('helvetica', 'bold');
      doc.setTextColor(79, 70, 229);
      doc.text(`£${getScaledPot(statePensionYear).toLocaleString()}`, 111, covY + 37.5);

      // Grid Row 3
      // KPI 5: Plan Feasibility & Stochastic Status (Full Width)
      doc.setFillColor(255, 255, 255);
      doc.roundedRect(18, covY + 43, 174, hasHeadlineCaveats ? 20 : 14, 2, 2, 'F');
      doc.setFontSize(6.5);
      doc.setTextColor(100, 116, 139);
      doc.text('PLAN FEASIBILITY & STOCHASTIC STATUS', 22, covY + 47.5);
      doc.setFontSize(8);
      doc.setFont('helvetica', 'bold');
      const uninterruptedPctCover = mcNormalPrelim?.failureBreakdown?.fullTargetUninterruptedRate;
      const fixedStressedStr = mcFixedStressedSuccessRate !== null ? ` / -2% Return: ${mcFixedStressedSuccessRate.toFixed(1)}%` : '';
      const dualMcHeadlineStr =
        mcFixedSuccessRate !== null
          ? `Fixed (No-Cut): ${mcFixedSuccessRate.toFixed(1)}%${fixedStressedStr}${uninterruptedPctCover !== undefined ? ` | Uninterrupted: ${uninterruptedPctCover.toFixed(1)}%` : ''} | Flex (GK): ${mcNormalSuccessRate.toFixed(1)}%`
          : `Survival Range: ${decisionGradeRangeStr} (Std MC: ${mcNormalSuccessRate.toFixed(1)}%)`;
      if (isPlanFeasible) {
        doc.setTextColor(hasHeadlineCaveats ? 180 : 22, hasHeadlineCaveats ? 83 : 101, hasHeadlineCaveats ? 9 : 52);
        const covStatusLabel = hasHeadlineCaveats ? 'On Track (With Caveats)' : 'On Track';
        const covHeadlineFull = `Deterministic: ${covStatusLabel} | ${dualMcHeadlineStr}`;
        doc.setFontSize(covHeadlineFull.length > 96 ? 6.6 : 7.6);
        doc.text(covHeadlineFull, 22, covY + 53.5);
      } else {
        doc.setTextColor(225, 29, 72);
        const covHeadlineFull = `Deterministic: Deficit | ${dualMcHeadlineStr}`;
        doc.setFontSize(covHeadlineFull.length > 96 ? 6.6 : 7.6);
        doc.text(covHeadlineFull, 22, covY + 53.5);
      }
      if (hasHeadlineCaveats) {
        const covCaveatText = `Key Caveats: ${headlineCaveatLine}`;
        doc.setFontSize(covCaveatText.length > 115 ? 5.9 : 6.7);
        doc.setFont('helvetica', 'bold');
        doc.setTextColor(180, 83, 9);
        doc.text(covCaveatText, 22, covY + 59.5);
      }

      covY += hasHeadlineCaveats ? 70 : 64;

      // Card 3: Executive Guidance & Document Purpose Box
      doc.setFillColor(240, 244, 255);
      doc.roundedRect(14, covY, 182, 34, 3, 3, 'F');
      doc.setDrawColor(199, 210, 254);
      doc.roundedRect(14, covY, 182, 34, 3, 3, 'D');

      doc.setTextColor(79, 70, 229);
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(9.5);
      doc.text('Document Scope & Strategic Purpose', 18, covY + 6.5);

      doc.setFont('helvetica', 'normal');
      doc.setFontSize(7.5);
      doc.setTextColor(51, 65, 85);
      doc.text('This comprehensive report models your entire financial trajectory from current pre-retirement accumulation', 18, covY + 13);
      doc.text('through full post-retirement decumulation. It incorporates current UK tax laws, allowances (PCLS, LSA, Personal Allowance),', 18, covY + 18);
      doc.text('State Pension rules (including Triple Lock indexing), defined benefit pensions, annuity structures, and spending phases.', 18, covY + 23);
      const pdfAssumptionHash = computePlanAssumptionHash(profile, pots, fileNameSlug);
      doc.text(`Furthermore, it includes Monte Carlo stochastic volatility analysis (${pdfMcRuns} iterations) and 75-year (1950–2024) historic sequence stress testing.`, 18, covY + 28);
      doc.setFontSize(6.6);
      doc.setFont('helvetica', 'bold');
      doc.setTextColor(79, 70, 229);
      doc.text(`Engine Version: ${MODEL_ENGINE_VERSION}  |  Deterministic Assumption Hash: ${pdfAssumptionHash}  |  Scenario: ${profile.name || 'Active Plan'}`, 18, covY + 32.2);

      covY += 38;

      // Card 4: Important UK Financial Planning Guidance Notice & Legal Disclaimer
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(6.6);
      const covCobsLines: string[] = doc.splitTextToSize(
        '• FCA COBS 19.1 & Open Market Option: Transferring safeguarded Defined Benefit (DB) rights >£30,000 legally requires regulated Pension Transfer Specialist advice. Before buying an annuity, exercise your Open Market Option (and check enhanced/impaired-life rates) rather than accepting an incumbent provider\'s default quote.',
        174
      );
      const covCard4H = 39 + covCobsLines.length * 3.2 + 3;
      doc.setFillColor(255, 251, 235);
      doc.roundedRect(14, covY, 182, covCard4H, 3, 3, 'F');
      doc.setDrawColor(252, 211, 77);
      doc.roundedRect(14, covY, 182, covCard4H, 3, 3, 'D');

      doc.setTextColor(180, 83, 9);
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(9);
      doc.text('Important UK Financial Planning Guidance Notice & Legal Disclaimer', 18, covY + 6.5);

      doc.setFont('helvetica', 'normal');
      doc.setFontSize(6.6);
      doc.setTextColor(51, 65, 85);
      doc.text('• Non-Regulated Financial Guidance: This document is produced strictly for illustrative and educational financial modeling purposes.', 18, covY + 12.5);
      doc.text('  It does not constitute formal regulated financial, legal, tax, or accounting advice under the Financial Services and Markets Act 2000 (FSMA).', 18, covY + 16.2);
      doc.text('• UK Tax Legislation & Allowances: Projections reflect 2026/27 HMRC rules, Personal Allowances, PCLS, LSA (£268,275), LSDBA (£1,073,100),', 18, covY + 20.8);
      doc.text('  MPAA (£10,000), Capital Gains Tax thresholds, and Finance Act 2026 s.71 (unused pensions in estate for IHT from 6 April 2027).', 18, covY + 24.5);
      doc.text('• Projections & Market Risk: Deterministic return paths assume smooth annual growth and do not account for short-term market crashes.', 18, covY + 29.1);
      doc.text(`  Stochastic Monte Carlo stress testing (${pdfMcRuns} iterations) and 75-year (1950–2024) historic sequence analysis model sequence-of-returns risk.`, 18, covY + 32.8);
      doc.text(covCobsLines, 18, covY + 37.4);

      // Cover page footer is stamped in the final two-pass loop with exact page totals

      // =========================================================================
      // PAGE 2: TABLE OF CONTENTS & REPORT INDEX
      // =========================================================================
      doc.addPage();
      renderPageHeader('Table of Contents & Index', 2);

      let tocY = 24;

      doc.setTextColor(slateDark[0], slateDark[1], slateDark[2]);
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(12);
      doc.text('Table of Contents & Report Structure', 14, tocY);

      tocY += 8;

      const hasActiveMortgageForPdf = Boolean(profile.mortgage?.enabled && (profile.mortgage.currentBalance || 0) > 0);
      const tocItems = [
        { id: 's1', section: '1. Executive Summary, Strategic Narrative & Plan Insights', desc: 'Overall feasibility verdict, strategic narrative analysis, health scorecard, and actionable tax opportunities.' },
        { id: 's2', section: '2. Detailed Household Income & Personal Profile', desc: 'Current salaries, access ages, State Pension inclusion & Triple Lock details.' },
        { id: 's3', section: '3. Current Investment Pot Assets Breakdown', desc: 'Baseline asset breakdown across Pensions, ISAs, GIAs, and Cash Savings.' },
        { id: 's4', section: '4. Accumulation Summary & Pre-Retirement Savings Strategy', desc: 'Summary of monthly savings, lump sums, and pot transfers (full schedule in Appendix 1).' },
        { id: 's4a', section: '4a. Year-by-Year Tax Relief & Allowances Breakdown', desc: 'Annual tax relief gained, savings interest tax, pension allowance, and ISA allowance.' },
        { id: 's5', section: '5. Projected Assets Breakdown at Target Retirement Age', desc: `Projected capital balances at target retirement age (Age ${targetAge}).` },
        { id: 's6', section: '6. Projected Assets Breakdown at Private Pension Access Age', desc: `Capital balances at private pension access age (Age ${primaryAccessAge}).` },
        { id: 's6a', section: '6a. Potential Tax-Free Lump Sum (PCLS & LSA Allowance) Analysis', desc: 'Tax-free cash entitlement (PCLS), LSA allowance caps, and lump sum extraction strategy.' },
        { id: 's7', section: '7. Projected Assets Breakdown at State Pension Access Age', desc: `Capital balances at state pension access age (Age ${primarySpaAge}).` },
        { id: 's8', section: '8. Investment Growth, Platform/Adviser Fees & Macro Assumptions', desc: 'Pre and post-retirement returns, CPI inflation, platform & adviser fee drag model and pot-level fee breakdown.' },
        { id: 's9', section: '9. Spending Phase Profile & Target Income Amounts', desc: 'Age-based spending requirements (Go-Go, Slow-Go, No-Go) and monthly targets.' },
        { id: 's10', section: '10. Retirement Income Product Structure & Drawdown Strategy', desc: 'Flexi-access drawdown, lifetime annuities, PCLS tax-free cash, MPAA trigger analysis & destination strategy.' },
        { id: 's10a', section: '10a. Dynamic Optimiser & Multi-Variable Tax Matrix', desc: 'Tax-smoothing engine, 0% PA capture, 20% basic rate smoothing, and spousal equalisation.' },
        { id: 's10b', section: '10b. Effective Withdrawal Rate Trajectory Chart (SWR %)', desc: 'Year-by-year effective SWR % overlay, Bengen 3.5% UK benchmark, 5% danger threshold & peak rate analysis.' },
        { id: 's11', section: '11. Key Milestone Schedule, Gilt Ladder & Annuity Details', desc: 'Milestone timeline table, State Pension execution, UK Gilt Ladder portfolio details & Annuity purchase rates.' },
        { id: 's12', section: '12. Visual Diagram Models — Portfolio Allocation & Trajectories', desc: 'Charts of initial asset distribution and multi-year portfolio wealth trajectory curves.' },
        { id: 's13', section: '13. Visual Diagram Models — Drawdown Income Breakdown', desc: 'Charts of net annual drawdown income sources in both Nominal and Real Today\'s £.' },
        { id: 's14', section: '14. Visual Diagram Models — Deficit Risk & Legal Guidance Notice', desc: 'Shortfall/surplus analysis and regulatory financial planning guidance disclaimers.' },
        { id: 's15', section: '15. Monte Carlo Volatility & Risk Simulation Analysis', desc: `Stochastic sequence-of-returns stress testing (${pdfMcRuns} runs), fan bands, and survival rates.` },
        ...(profile.dynamicSpendingRules?.enabled
          ? [{ id: 's15a', section: '15a. Flexible Spending & Guyton-Klinger Guardrails Analysis', desc: 'Spending corridor, trigger rates, separate P90–P10 charts, yearly trigger schedule & P50 median budget schedule.' }]
          : []),
        { id: 's15b', section: '15b. Sensitivity Stress Matrix & Survivor Resilience Test', desc: 'What-breaks-this-plan stress matrix & couple first-death ("Widow\'s Tax Trap") test.' },
        { id: 's15c', section: '15c. Liquidity Crash Runway & Chronological Action Playbook', desc: 'Low-risk cash/PB runway vs outflows & chronological UK tax-year execution checklist.' },
        { id: 's16', section: '16. Inheritance Tax (IHT) & Estate Planning Analysis', desc: 'Post-April 2027 pension IHT rules, main residence RNRB, gifting, and estate valuations.' },
        { id: 's17', section: '17. Appendix 1: Monthly Accumulation Ledger', desc: 'Detailed schedule of all monthly contributions, employer matches, and transfers.' },
        { id: 's18', section: '18. Appendix 2: Full Decumulation Schedule Output', desc: 'Year-by-year decumulation ledger detailing pot balances, withdrawals, and tax paid.' },
        { id: 's19', section: '19. Appendix 3: Historic Market Performance Simulation', desc: '75-sequence flex & fixed stress test, bridge vs depletion split, 75-year matrix & 1950–2024 annual dataset.' },
        ...(hasActiveMortgageForPdf
          ? [{ id: 's20', section: '20. Appendix 4: Mortgage Payoff Projection & Debt Amortization', desc: 'Mortgage balance amortization chart, overpayment savings & milestone debt balances.' }]
          : []),
        { id: 's21', section: `${hasActiveMortgageForPdf ? '21' : '20'}. Appendix ${hasActiveMortgageForPdf ? 5 : 4}: Cash Flow Sankey Waterfall Diagrams`, desc: 'Detailed Sankey cash flow models across accumulation, retirement, pension access & state pension ages.' },
        { id: 's22', section: `${hasActiveMortgageForPdf ? '22' : '21'}. Appendix ${hasActiveMortgageForPdf ? 6 : 5}: Visual Milestone Timeline & Lifecycle Roadmap`, desc: 'Chronological life roadmap, key financial milestones (Retirement, State Pension, NMPA, Downsizing), and phase analysis.' },
      ];

      const tocRowPositions: Array<{ id: string; y: number }> = [];
      const tocRowH = Math.min(9.2, Math.floor((244 / Math.max(1, tocItems.length)) * 10) / 10);
      tocItems.forEach((item, idx) => {
        if (idx % 2 === 1) {
          doc.setFillColor(slateLight[0], slateLight[1], slateLight[2]);
          doc.rect(14, tocY, 182, tocRowH, 'F');
        }

        doc.setTextColor(slateDark[0], slateDark[1], slateDark[2]);
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(tocRowH < 8.5 ? 7.3 : 7.8);
        doc.text(item.section, 18, tocY + 3.4);
        tocRowPositions.push({ id: item.id, y: tocY + 3.4 });

        doc.setFont('helvetica', 'normal');
        doc.setFontSize(tocRowH < 8.5 ? 6.1 : 6.5);
        doc.setTextColor(100, 116, 139);
        doc.text(item.desc, 18, tocY + Math.min(7.0, tocRowH - 1.6));

        tocY += tocRowH;
      });

      // =========================================================================
      // PAGE 3: EXECUTIVE SUMMARY, HOUSEHOLD PROFILE & CURRENT ASSETS
      // =========================================================================
      doc.addPage();
      recordTocPage('s1');
      let curPageNum = 3;
      renderPageHeader('Executive Summary & Current Assets', curPageNum);

      let y = 24;

      const safeReportFullTitle = String(reportFullTitle || '')
        .replace(/→/g, '->')
        .replace(/←/g, '<-');
      doc.setTextColor(slateDark[0], slateDark[1], slateDark[2]);
      doc.setFont('helvetica', 'bold');
      const fullTitleStr = `Retirement Plan: ${safeReportFullTitle}`;
      doc.setFontSize(fullTitleStr.length > 72 ? 10.5 : 13);
      const wrappedP3Title: string[] = doc.splitTextToSize(fullTitleStr, 182).slice(0, 2);
      doc.text(wrappedP3Title, 14, y);

      y += wrappedP3Title.length > 1 ? 10.5 : 8;

      // SECTION 1: SUMMARY & PLAN FEASIBILITY STATUS
      if (isPlanFeasible) {
        const mortgageNote = !hasActiveMortgageForPdf ? ' | Debt: £0' : '';
        const obsHistLabel =
          histStats.observedCount > 0 && histStats.observedSuccessRate !== null
            ? `Observed (${histStats.observedCount} Complete Yrs): Flex ${histStats.observedSuccessRate.toFixed(1)}%${histFixedStats?.observedSuccessRate != null ? ` / Fixed ${histFixedStats.observedSuccessRate.toFixed(1)}%` : ''}`
            : '';
        const histExecLabel =
          histFixedSuccessRate !== null
            ? `Historic (All 75 Yrs, ${histStats.wrappedCount} Wrapped): Flex ${histSuccessRate.toFixed(1)}% / Fixed ${histFixedSuccessRate.toFixed(1)}%`
            : `Historic (75 Yrs): ${histSuccessRate.toFixed(1)}%`;
        const fixedNoCutLine =
          mcFixedSuccessRate !== null
            ? `Fixed No-Cut MC (${pdfMcRuns} Runs): Std ${mcFixedSuccessRate.toFixed(1)}%${mcFixedStressedSuccessRate !== null ? ` / Lower-Return (-2%) ${mcFixedStressedSuccessRate.toFixed(1)}%` : ''} | Uninterrupted Lifestyle: ${(uninterruptedPctCover ?? 0).toFixed(1)}% | Flex (GK) Solvency: ${mcNormalSuccessRate.toFixed(1)}% (Stressed -2%: ${mcStressedSuccessRate.toFixed(1)}%, Crash -30%: ${mcCrashSuccessRate.toFixed(1)}%)`
            : `Standard MC (${pdfMcRuns} Runs): ${mcNormalSuccessRate.toFixed(1)}% | Stressed (-2%): ${mcStressedSuccessRate.toFixed(1)}% | Early Crash (-30%): ${mcCrashSuccessRate.toFixed(1)}%`;
        const s1MetricsLine = `${fixedNoCutLine} | ${obsHistLabel ? `${obsHistLabel} | ` : ''}${histExecLabel}${mortgageNote}`;
        const histFixedNotePart =
          histFixedSuccessRate !== null && histFixedStats
            ? ` Non-Flexible (Fixed) Historic: ${histFixedSuccessRate.toFixed(1)}% (${histFixedStats.failedCount}/${histFixedStats.total} fail: ${histFixedStats.bridgeGapCount} bridge, ${histFixedStats.postNmpaDepleteCount} post-NMPA).`
            : '';
        const confidenceDistinctionNote =
          mcFixedSuccessRate !== null
            ? ` Retirement Confidence Note: ${mcNormalSuccessRate.toFixed(0)}% flexible solvency avoids depletion ONLY by cutting spending in ${(coverGkSum?.pctRunsWithAnyCut ?? 0).toFixed(1)}% of paths — it is NOT a 100% probability of maintaining your full intended lifestyle.`
            : '';
        const s1NoteStr = `Note: Practical survival range ${decisionGradeRangeStr}. Historic Flex: ${histDepletedCount}/${histStats.total} fail (${histStats.bridgeGapCount} bridge, ${histStats.postNmpaDepleteCount} post-NMPA).${histFixedNotePart}${confidenceDistinctionNote}`;
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(7.0);
        const s1MetricLines: string[] = doc.splitTextToSize(s1MetricsLine, 174);
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(6.8);
        const s1NoteLines: string[] = doc.splitTextToSize(s1NoteStr, 174);
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(6.8);
        const s1CaveatLines: string[] = hasHeadlineCaveats
          ? doc.splitTextToSize(`Executive Caveats: ${headlineCaveatLine}`, 174)
          : [];
        const s1BoxH =
          9.5 +
          s1MetricLines.length * 3.6 +
          1.5 +
          s1NoteLines.length * 3.4 +
          (s1CaveatLines.length > 0 ? 1.8 + s1CaveatLines.length * 3.4 : 0) +
          2.5;

        doc.setFillColor(hasHeadlineCaveats ? 255 : 240, hasHeadlineCaveats ? 251 : 253, hasHeadlineCaveats ? 235 : 244);
        doc.roundedRect(14, y, 182, s1BoxH, 3, 3, 'F');
        doc.setDrawColor(hasHeadlineCaveats ? 245 : 187, hasHeadlineCaveats ? 158 : 247, hasHeadlineCaveats ? 11 : 208);
        doc.roundedRect(14, y, 182, s1BoxH, 3, 3, 'D');

        doc.setTextColor(slateDark[0], slateDark[1], slateDark[2]);
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(9.5);
        const execStatusText = hasHeadlineCaveats ? 'ON TRACK (WITH CAVEATS)' : 'ON TRACK';
        doc.text(`1. Plan Feasibility Status — Deterministic: ${execStatusText} | Survival Range: ${decisionGradeRangeStr}`, 18, y + 6.5);

        let s1CurY = y + 11.8;
        doc.setTextColor(22, 101, 52);
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(7.0);
        doc.text(s1MetricLines, 18, s1CurY);
        s1CurY += s1MetricLines.length * 3.6 + 1.5;

        doc.setFont('helvetica', 'normal');
        doc.setFontSize(6.8);
        doc.setTextColor(51, 65, 85);
        doc.text(s1NoteLines, 18, s1CurY);
        s1CurY += s1NoteLines.length * 3.4;

        if (s1CaveatLines.length > 0) {
          s1CurY += 1.8;
          doc.setFont('helvetica', 'bold');
          doc.setFontSize(6.8);
          doc.setTextColor(180, 83, 9);
          doc.text(s1CaveatLines, 18, s1CurY);
        }

        y += s1BoxH + 5;
      } else {
        const firstItem = shortfallYears[0];
        const firstAge = firstItem?.age || targetAge;
        const firstYear = firstItem?.year || (new Date().getFullYear() + (firstAge - currentAge));
        const firstVal = Math.round(firstItem?.incomeShortfall || 0);

        const maxItem = shortfallYears.reduce((max, curr) => (curr.incomeShortfall || 0) > (max.incomeShortfall || 0) ? curr : max, shortfallYears[0]);
        const maxVal = Math.round(maxItem?.incomeShortfall || 0);
        const maxAge = maxItem?.age || firstAge;
        const maxYear = maxItem?.year || firstYear;

        const totalCumShortfall = Math.round(shortfallYears.reduce((sum, p) => sum + (p.incomeShortfall || 0), 0));
        const totalDeficitYears = shortfallYears.length;

        const boxH = 50;
        doc.setFillColor(254, 242, 242);
        doc.roundedRect(14, y, 182, boxH, 3, 3, 'F');
        doc.setDrawColor(254, 205, 205);
        doc.roundedRect(14, y, 182, boxH, 3, 3, 'D');

        doc.setTextColor(159, 18, 57);
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(10);
        doc.text(`1. Plan Feasibility Status — Deterministic: DEFICIT DETECTED | Monte Carlo Success: ${mcNormalSuccessRate.toFixed(1)}%`, 18, y + 7);

        doc.setFont('helvetica', 'bold');
        doc.setFontSize(8);
        doc.text(`CRITICAL ALERT: Deterministic Shortfall at Age ${firstAge} (${firstYear}) | Monte Carlo Standard Success: ${mcNormalSuccessRate.toFixed(1)}% (${pdfMcRuns} Runs)`, 18, y + 13);

        doc.setFont('helvetica', 'bold');
        doc.setFontSize(8);
        doc.setTextColor(slateDark[0], slateDark[1], slateDark[2]);
        doc.text('Points of Failure & Risk Breakdown:', 18, y + 19);

        doc.setFont('helvetica', 'normal');
        doc.setFontSize(7.5);
        doc.setTextColor(51, 65, 85);

        doc.text(`1. Initial Capital Failure: Liquid asset pots fully deplete at Age ${firstAge} (${firstYear}), leaving an initial annual shortfall of £${(firstVal || 0).toLocaleString()}/yr.`, 18, y + 25);
        doc.text(`2. Shortfall Duration: Net income deficit persists for ${totalDeficitYears} consecutive years (from Age ${firstAge} through Horizon Age ${horizonAge}).`, 18, y + 31);
        doc.text(`3. Peak Annual Shortfall: Maximum annual net income deficit reaches £${(maxVal || 0).toLocaleString()}/yr at Age ${maxAge} (${maxYear}).`, 18, y + 37);
        doc.text(`4. Cumulative Lifetime Deficit: Total aggregate capital shortfall across the retirement horizon equals £${(totalCumShortfall || 0).toLocaleString()}.`, 18, y + 43);

        y += boxH + 6;
      }

      // SECTION 1a-DASH: EXECUTIVE RETIREMENT DECISION DASHBOARD & AUTOMATED EXPORT INTEGRITY CERTIFICATE (OUT-01, OUT-02, OUT-05, OUT-06)
      {
        const earlyValReport = buildModelValidationReport(profile, pots, projections || [], profile.name || 'Active Plan');
        const execCert = buildExportIntegrityCertificate(profile, earlyValReport, {
          scenarioName: profile.name || 'Active Plan',
          monteCarloVerified: Boolean(mcNormalPrelim),
          exportReconciliationStatus: 'SINGLE_FILE_EXPORT',
          externalConfirmedCount: 0,
        });
        const gkDash = mcNormalPrelim?.dynamicSpendingSummary;
        const fbDash = mcNormalPrelim?.failureBreakdown;
        const dashH = 56;
        if (y + dashH > 272) {
          doc.addPage();
          curPageNum++;
          renderPageHeader('Executive Retirement Decision Dashboard', curPageNum);
          y = 24;
        }
        // Left Card (106mm): Structured Retirement Decision Dashboard
        const leftW = 106;
        const rightX = 14 + leftW + 4;
        const rightW = 182 - leftW - 4;
        doc.setFillColor(255, 255, 255);
        doc.roundedRect(14, y, leftW, dashH, 2.5, 2.5, 'F');
        doc.setDrawColor(148, 163, 184);
        doc.roundedRect(14, y, leftW, dashH, 2.5, 2.5, 'D');
        doc.setFillColor(30, 41, 59);
        doc.roundedRect(14, y, leftW, 7, 2.5, 2.5, 'F');
        doc.rect(14, y + 4, leftW, 3, 'F');
        doc.setTextColor(255, 255, 255);
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(7.2);
        doc.text('EXECUTIVE RETIREMENT DECISION DASHBOARD (OUT-01 / OUT-02)', 17, y + 4.8);

        const retDateLabel = profile.retirementDate || `Age ${targetAge}`;
        const dashRows: Array<[string, string, [number, number, number]]> = [
          ['Retirement Date / Age', `${retDateLabel} (Age ${targetAge})`, [30, 41, 59]],
          ['Fixed-Spending Survival (Standard)', mcFixedSuccessRate !== null ? `${mcFixedSuccessRate.toFixed(1)}%` : `${mcNormalSuccessRate.toFixed(1)}%`, (mcFixedSuccessRate ?? mcNormalSuccessRate) >= 90 ? [21, 128, 61] : [180, 83, 9]],
          ['Fixed-Spending Survival (-2% Returns)', mcFixedStressedSuccessRate !== null ? `${mcFixedStressedSuccessRate.toFixed(1)}%` : 'N/A', (mcFixedStressedSuccessRate ?? 0) >= 85 ? [21, 128, 61] : [180, 83, 9]],
          ['Flexible-Spending Survival (GK)', `${mcNormalSuccessRate.toFixed(1)}%`, mcNormalSuccessRate >= 95 ? [21, 128, 61] : [180, 83, 9]],
          ['Full-Target Spending Reliability (0 cuts/dips)', fbDash ? `${fbDash.fullTargetUninterruptedRate.toFixed(1)}%` : 'N/A', [13, 148, 136]],
          ['Prob. of Falling Below Target (>=0.5%)', gkDash?.pctRunsWithBelowTargetCut !== undefined ? `${gkDash.pctRunsWithBelowTargetCut.toFixed(1)}%` : 'N/A', [180, 83, 9]],
          ['Prob. of >10% Spending Reduction', gkDash?.pctRunsWithMaterialCut !== undefined ? `${gkDash.pctRunsWithMaterialCut.toFixed(1)}%` : 'N/A', [185, 28, 28]],
          ['Median Annual Real Spending (P50)', `£${(gkDash?.avgLifetimeRealSpendingP50 ?? Math.round(profile.targetRetirementIncomeAnnual || 0)).toLocaleString()}/yr`, [30, 64, 175]],
          ['External Documentary Checks', execCert.externalEvidenceStatus, [180, 83, 9]],
        ];
        dashRows.forEach(([lbl, val, col], idx) => {
          const ry = y + 11.4 + idx * 4.8;
          if (idx % 2 === 1) {
            doc.setFillColor(248, 250, 252);
            doc.rect(14.5, ry - 3.3, leftW - 1, 4.6, 'F');
          }
          doc.setFont('helvetica', 'normal');
          doc.setFontSize(6.2);
          doc.setTextColor(51, 65, 85);
          doc.text(lbl, 17, ry);
          doc.setFont('helvetica', 'bold');
          doc.setTextColor(col[0], col[1], col[2]);
          doc.text(val, 14 + leftW - 3, ry, { align: 'right' });
        });

        // Right Card (72mm): Automated Export Integrity Certificate (OUT-05, OUT-06)
        doc.setFillColor(248, 250, 252);
        doc.roundedRect(rightX, y, rightW, dashH, 2.5, 2.5, 'F');
        doc.setDrawColor(79, 70, 229);
        doc.roundedRect(rightX, y, rightW, dashH, 2.5, 2.5, 'D');
        doc.setFillColor(79, 70, 229);
        doc.roundedRect(rightX, y, rightW, 7, 2.5, 2.5, 'F');
        doc.rect(rightX, y + 4, rightW, 3, 'F');
        doc.setTextColor(255, 255, 255);
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(6.8);
        doc.text('EXPORT INTEGRITY CERTIFICATE', rightX + 3, y + 4.8);

        const certLines: Array<[string, string]> = [
          ['Engine:', execCert.engineVersion],
          ['Scenario:', execCert.scenarioName.slice(0, 24)],
          ['Assumption Hash:', execCert.assumptionHash],
          ['Config:', execCert.configurationSummary.slice(0, 28)],
          ['Model Validation:', execCert.modelValidationStatus],
          ['MC Validation:', execCert.monteCarloValidationStatus],
          ['Export Parity:', execCert.exportReconciliationStatus],
          ['External Evidence:', execCert.externalEvidenceStatus],
          ['Batch ID:', execCert.exportBatchId.slice(0, 24)],
          ['Export UTC:', execCert.exportTimestampUtc.replace('T', ' ').slice(0, 19) + 'Z'],
        ];
        certLines.forEach(([k, v], idx) => {
          const cy = y + 11.2 + idx * 4.35;
          doc.setFont('helvetica', 'bold');
          doc.setFontSize(5.7);
          doc.setTextColor(71, 85, 105);
          doc.text(k, rightX + 2.5, cy);
          doc.setFont('helvetica', k === 'Assumption Hash:' || k === 'Model Validation:' ? 'bold' : 'normal');
          if (v === 'PASS') doc.setTextColor(21, 128, 61);
          else if (v === 'FAIL') doc.setTextColor(185, 28, 28);
          else if (k === 'Assumption Hash:') doc.setTextColor(79, 70, 229);
          else doc.setTextColor(30, 41, 59);
          doc.text(v, rightX + rightW - 2.5, cy, { align: 'right' });
        });

        y += dashH + 4.5;
      }

      // SECTION 1b: AUTOMATED STRATEGIC NARRATIVE ANALYSIS
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(7.5);
      const execLines = doc.splitTextToSize(`• Executive Summary: ${autoNarrative.executiveSummary}`, 174);
      const decumLines = doc.splitTextToSize(`• Decumulation & Tax Strategy: ${autoNarrative.decumulationStrategy}`, 174);
      
      const lineHeight = 3.5;
      const execHeight = execLines.length * lineHeight;
      const decumHeight = decumLines.length * lineHeight;
      const narrativeBoxH = 12.5 + execHeight + 2.5 + decumHeight + 3.5;

      doc.setFillColor(248, 250, 252);
      doc.roundedRect(14, y, 182, narrativeBoxH, 3, 3, 'F');
      doc.setDrawColor(226, 232, 240);
      doc.roundedRect(14, y, 182, narrativeBoxH, 3, 3, 'D');

      doc.setTextColor(slateDark[0], slateDark[1], slateDark[2]);
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(9.5);
      doc.text('Automated Strategic Narrative Analysis', 18, y + 6.5);

      doc.setFont('helvetica', 'normal');
      doc.setFontSize(7.5);
      doc.setTextColor(51, 65, 85);
      doc.text(execLines, 18, y + 12.5);
      doc.text(decumLines, 18, y + 12.5 + execHeight + 2.5);

      y += narrativeBoxH + 5;

      // =========================================================================
      // SECTION 1c: PLAN INSIGHTS & STRATEGIC OPPORTUNITIES (MIRRORING APP)
      // =========================================================================
      const planInsights = computePlanInsights(profile, pots, projections, exportTaxResult as any, mcNormalPrelim);

      // Helper for pagination checks inside Section 1c
      const checkInsightsPageBreak = (neededH: number) => {
        if (y + neededH > 265) {
          doc.addPage();
          curPageNum++;
          renderPageHeader('Plan Insights & Strategic Opportunities', curPageNum);
          y = 24;
        }
      };

      checkInsightsPageBreak(50);

      // Header Bar with status badge
      doc.setTextColor(slateDark[0], slateDark[1], slateDark[2]);
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(11);
      doc.text('Plan Insights & Strategic Opportunities', 14, y + 4);

      const isFundedWithCaveats = planInsights.scorecard.isFullyFunded && hasHeadlineCaveats;
      const statusBadgeText = !planInsights.scorecard.isFullyFunded
        ? `SHORTFALL ALERT (AGE ${planInsights.scorecard.depletionAge})`
        : isFundedWithCaveats
        ? 'ON TRACK (SEE CAVEATS)'
        : '100% FUNDED ON TRACK';
      const badgeW = !planInsights.scorecard.isFullyFunded ? 52 : isFundedWithCaveats ? 48 : 44;
      doc.setFillColor(
        !planInsights.scorecard.isFullyFunded ? 254 : isFundedWithCaveats ? 254 : 240,
        !planInsights.scorecard.isFullyFunded ? 242 : isFundedWithCaveats ? 243 : 253,
        !planInsights.scorecard.isFullyFunded ? 242 : isFundedWithCaveats ? 199 : 244
      );
      doc.roundedRect(196 - badgeW, y - 1, badgeW, 6.5, 2, 2, 'F');
      doc.setDrawColor(
        !planInsights.scorecard.isFullyFunded ? 254 : isFundedWithCaveats ? 245 : 187,
        !planInsights.scorecard.isFullyFunded ? 205 : isFundedWithCaveats ? 158 : 247,
        !planInsights.scorecard.isFullyFunded ? 205 : isFundedWithCaveats ? 11 : 208
      );
      doc.roundedRect(196 - badgeW, y - 1, badgeW, 6.5, 2, 2, 'D');
      doc.setFontSize(6.5);
      doc.setFont('helvetica', 'bold');
      doc.setTextColor(
        !planInsights.scorecard.isFullyFunded ? 159 : isFundedWithCaveats ? 146 : 22,
        !planInsights.scorecard.isFullyFunded ? 18 : isFundedWithCaveats ? 64 : 101,
        !planInsights.scorecard.isFullyFunded ? 57 : isFundedWithCaveats ? 14 : 52
      );
      doc.text(statusBadgeText, 196 - badgeW + 3, y + 3.8);

      y += 8;

      // Executive Health Verdict Callout Box
      doc.setFillColor(248, 250, 252);
      doc.roundedRect(14, y, 182, 24, 2.5, 2.5, 'F');
      doc.setDrawColor(226, 232, 240);
      doc.roundedRect(14, y, 182, 24, 2.5, 2.5, 'D');

      doc.setFontSize(7.5);
      doc.setFont('helvetica', 'bold');
      doc.setTextColor(79, 70, 229);
      doc.text('Executive Overview & Health Verdict', 18, y + 5);

      doc.setFont('helvetica', 'normal');
      doc.setFontSize(6.8);
      doc.setTextColor(51, 65, 85);
      const execSummaryLines = doc.splitTextToSize(planInsights.executiveSummary, 174);
      doc.text(execSummaryLines.slice(0, 4), 18, y + 9.5);

      y += 27.5;

      // 1a. Plan Health Scorecard (5 KPI Tiles)
      doc.setTextColor(slateDark[0], slateDark[1], slateDark[2]);
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(8.5);
      doc.text('1a. Plan Longevity & Health Scorecard', 14, y + 2);
      y += 4.5;

      const kpiW = 34.4;
      const kpiH = 14;
      const kpis = [
        {
          label: 'Portfolio Runway',
          val: planInsights.scorecard.isFullyFunded ? `Age ${getProjectionEndAge(profile)}+` : `Age ${planInsights.scorecard.depletionAge}`,
          sub: (() => {
            if (!planInsights.scorecard.isFullyFunded) return `${planInsights.scorecard.retirementRunwayYears ?? planInsights.scorecard.runwayYears} yrs retired runway`;
            const endAge = getProjectionEndAge(profile);
            const terminalAge = projections[projections.length - 1]?.age || endAge;
            const nomBal = planInsights.scorecard.finalPotBalance || 0;
            if (profile.adjustForInflation !== false) {
              const yrs = Math.max(0, terminalAge - (profile.currentAge || 50));
              const infRate = (profile.expectedInflationRate ?? 2.5) / 100;
              const realBal = Math.round(nomBal / Math.pow(1 + infRate, yrs));
              return `+£${realBal.toLocaleString()} (Today's £)`;
            }
            return `+£${nomBal.toLocaleString()} at ${terminalAge} (Nom.)`;
          })(),
          color: planInsights.scorecard.isFullyFunded ? [16, 185, 129] : [225, 29, 72],
        },
        {
          label: 'Initial Economic SWR',
          val: (() => {
            const firstRet = (projections || []).find((p) => p.isRetired);
            if (!firstRet) return `${planInsights.scorecard.initialSwr}%`;
            const grossD = firstRet.totalWithdrawalAmount > 0
              ? firstRet.totalWithdrawalAmount
              : (firstRet.pensionDrawdown || 0) + (firstRet.isaDrawdown || 0) + (firstRet.cashDrawdown || 0);
            const pclsReinv = firstRet.pclsReinvestedToPots || 0;
            const giltConsumed = firstRet.giltLadderIncomeReceived || 0;
            const actualOut = Math.max(0, grossD - pclsReinv) + giltConsumed;
            const recDraw = Math.max(0, grossD - Math.max(firstRet.pclsTaxFreeDrawnThisYear || 0, pclsReinv) - (firstRet.annualIncomeExcess || 0)) + giltConsumed;
            const openPot = (firstRet.totalPot || 0) + actualOut;
            const econSwr = openPot > 0 ? Number(((recDraw / openPot) * 100).toFixed(2)) : planInsights.scorecard.initialSwr;
            return `${econSwr.toFixed(2)}%`;
          })(),
          sub: (planInsights.scorecard.grossInitialSwr ?? 0) > planInsights.scorecard.initialSwr + 0.05
            ? `Incl. gilt principal (${planInsights.scorecard.grossInitialSwr}% gross)`
            : planInsights.scorecard.swrStatus === 'conservative' ? 'Conservative (<3.4%)' : planInsights.scorecard.swrStatus === 'moderate' ? 'Balanced (3.4%-4.2%)' : 'Elevated (>4.2%)',
          color: planInsights.scorecard.swrStatus === 'conservative' ? [16, 185, 129] : [79, 70, 229],
        },
        {
          label: 'Guaranteed Floor',
          val: `${planInsights.scorecard.guaranteedFloorCoveragePct}%`,
          sub: (() => {
            const statFloorAmt = Math.round(planInsights.scorecard.guaranteedFloorAmount || 0);
            const revBenAmt = Math.round(planInsights.scorecard.reviewableBenefitsAmount || 0);
            const revBenCompact = revBenAmt >= 1000
              ? `£${Math.round(revBenAmt / 1000)}k`
              : `£${revBenAmt.toLocaleString()}`;
            return revBenAmt > 0
              ? `£${statFloorAmt.toLocaleString()}/yr Statutory (+${revBenCompact} PIP*)`
              : `£${statFloorAmt.toLocaleString()}/yr Statutory`;
          })(),
          color: [59, 130, 246],
        },
        {
          label: 'Effective Tax Rate',
          val: `${planInsights.scorecard.effectiveTaxRate}%`,
          sub: planInsights.scorecard.taxEfficiencyStatus === 'optimal' ? 'Tax Optimal (PA & 20%)' : 'Moderate Tax Drag',
          color: [217, 119, 6],
        },
        {
          label: 'Stochastic Score',
          val:
            mcFixedSuccessRate !== null && mcFixedSuccessRate < planInsights.scorecard.monteCarloEstimatedSuccess - 5
              ? `${planInsights.scorecard.monteCarloEstimatedSuccess}% / ${mcFixedSuccessRate.toFixed(0)}%`
              : `${planInsights.scorecard.monteCarloEstimatedSuccess}%`,
          sub:
            mcFixedSuccessRate !== null && mcFixedSuccessRate < 75
              ? `Flex (GK) / Fixed (No-Cut)`
              : mcFixedSuccessRate !== null && mcFixedSuccessRate < planInsights.scorecard.monteCarloEstimatedSuccess - 5
              ? `Flex (GK) / Fixed (No-Cut)`
              : planInsights.scorecard.monteCarloEstimatedSuccess >= 85
              ? 'High Resilience'
              : 'Review Guardrails',
          color: mcFixedSuccessRate !== null && mcFixedSuccessRate < 75 ? [180, 83, 9] : [147, 51, 234],
        },
      ];

      kpis.forEach((kpi, idx) => {
        const kX = 14 + idx * (kpiW + 2.5);
        doc.setFillColor(255, 255, 255);
        doc.roundedRect(kX, y, kpiW, kpiH, 1.5, 1.5, 'F');
        doc.setDrawColor(226, 232, 240);
        doc.roundedRect(kX, y, kpiW, kpiH, 1.5, 1.5, 'D');

        doc.setFontSize(5.5);
        doc.setFont('helvetica', 'bold');
        doc.setTextColor(100, 116, 139);
        doc.text(kpi.label, kX + 2.5, y + 3.5);

        doc.setFontSize(8);
        doc.setTextColor(slateDark[0], slateDark[1], slateDark[2]);
        doc.text(kpi.val, kX + 2.5, y + 8);

        doc.setFontSize(4.8);
        doc.setFont('helvetica', 'bold');
        doc.setTextColor(kpi.color[0], kpi.color[1], kpi.color[2]);
        doc.text(kpi.sub, kX + 2.5, y + 11.8);
      });

      y += kpiH + 4;

      // 1a-ii. Five-Pillar Lifestyle & Risk Decision Matrix (Balanced Solvency vs Lifestyle Delivery)
      if (mcNormalPrelim) {
        const dSum = mcNormalPrelim.dynamicSpendingSummary;
        const fixedSolvPct = mcFixedSuccessRate !== null ? mcFixedSuccessRate : (mcNormalPrelim.successRate ?? 100);
        const belowTargetRate = dSum?.pctRunsWithBelowTargetCut;
        const materialCutRate = dSum?.pctRunsWithMaterialCut ?? 0;
        const unintPct = dSum
          ? Math.max(0, 100 - (belowTargetRate ?? dSum.pctRunsWithAnyCut))
          : fixedSolvPct;
        const medSpendReal = dSum ? Math.round(dSum.avgLifetimeRealSpendingP50) : Math.round(profile.targetRetirementIncomeAnnual || 0);
        const p10SpendReal = dSum?.avgLifetimeRealSpendingP10 !== undefined && dSum.avgLifetimeRealSpendingP10 > 0
          ? Math.round(dSum.avgLifetimeRealSpendingP10)
          : null;
        const medDelivPct = dSum && dSum.avgBaselineRealSpending > 0
          ? ((dSum.avgLifetimeRealSpendingP50 / dSum.avgBaselineRealSpending) * 100).toFixed(1)
          : '100.0';
        const worstCutP90 = dSum?.p90WorstCutMagnitudePct ?? 0;
        const avgCutStreak = dSum?.avgConsecutiveCutYears ?? 0;
        const mcTermP50Real = Math.round(mcNormalPrelim.agePercentiles?.[mcNormalPrelim.agePercentiles.length - 1]?.p50TotalPot ?? 0);
        const detLastRow = projections[projections.length - 1];
        const detTermReal = detLastRow
          ? Math.round((detLastRow.totalPot || 0) / Math.pow(1 + ((profile.expectedInflationRate ?? 2.5) / 100), Math.max(0, detLastRow.age - currentAge)))
          : 0;
        const execEssFloorReal = (profile.essentialRetirementIncomeAnnual !== undefined && profile.essentialRetirementIncomeAnnual !== null && profile.essentialRetirementIncomeAnnual > 0)
          ? Math.round(profile.essentialRetirementIncomeAnnual)
          : Math.round((dSum?.avgBaselineRealSpending || profile.targetRetirementIncomeAnnual || 36000) * 0.65);
        const fmtCompactGbp = (v: number) => (v >= 1_000_000 ? `£${(v / 1_000_000).toFixed(2)}m` : `£${Math.round(v / 1000)}k`);

        doc.setTextColor(slateDark[0], slateDark[1], slateDark[2]);
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(8.0);
        doc.text('1a-ii. Five-Pillar Lifestyle & Risk Decision Matrix (10,000 Stochastic Runs)', 14, y + 1.8);
        y += 3.8;

        const decH = 13.5;
        const decisionPillars = [
          {
            label: 'Essential Security',
            val: `${(mcNormalPrelim.successRate ?? 100).toFixed(1)}%`,
            sub: `Floor £${Math.round(execEssFloorReal / 1000)}k/yr Today's £`,
            color: (mcNormalPrelim.successRate ?? 100) >= 95 ? [16, 185, 129] : [180, 83, 9],
          },
          {
            label: 'Full-Target Success',
            val: `${fixedSolvPct.toFixed(1)}% Fixed`,
            sub: dSum
              ? belowTargetRate !== undefined
                ? `${unintPct.toFixed(0)}% never <target`
                : `${unintPct.toFixed(1)}% zero-cut runs`
              : 'No spending cuts req.',
            color: fixedSolvPct >= 85 ? [16, 185, 129] : [180, 83, 9],
          },
          {
            label: 'Median Spend (P50)',
            val: `£${medSpendReal.toLocaleString()}/yr`,
            sub: p10SpendReal !== null
              ? `1-in-10 (P10) £${p10SpendReal.toLocaleString()}/yr`
              : `${medDelivPct}% of target (Real)`,
            color: Number(medDelivPct) >= 95 ? [13, 148, 136] : [180, 83, 9],
          },
          {
            label: 'Worst Cut & Streak',
            val: dSum && worstCutP90 > 0
              ? `-${worstCutP90.toFixed(1)}% P90 (${avgCutStreak.toFixed(1)}y)`
              : '0.0% Cut',
            sub: dSum && belowTargetRate !== undefined
              ? `${Math.round(belowTargetRate)}% <target | ${Math.round(materialCutRate)}% >10% cut`
              : dSum && avgCutStreak > 0
              ? `Avg streak ${avgCutStreak.toFixed(1)} yrs`
              : 'Fixed spending plan',
            color: worstCutP90 <= 15 ? [59, 130, 246] : [180, 83, 9],
          },
          {
            label: 'Real Residual Wealth',
            val: `${fmtCompactGbp(mcTermP50Real)} P50`,
            sub: `Det. ${fmtCompactGbp(detTermReal)} (Today's £)`,
            color: [79, 70, 229],
          },
        ];

        decisionPillars.forEach((pil, idx) => {
          const pX = 14 + idx * (kpiW + 2.5);
          doc.setFillColor(248, 250, 252);
          doc.roundedRect(pX, y, kpiW, decH, 1.5, 1.5, 'F');
          doc.setDrawColor(203, 213, 225);
          doc.roundedRect(pX, y, kpiW, decH, 1.5, 1.5, 'D');

          doc.setFontSize(5.3);
          doc.setFont('helvetica', 'bold');
          doc.setTextColor(100, 116, 139);
          doc.text(pil.label, pX + 2.2, y + 3.4);

          doc.setFontSize(7.6);
          doc.setTextColor(slateDark[0], slateDark[1], slateDark[2]);
          doc.text(pil.val, pX + 2.2, y + 7.8);

          doc.setFontSize(4.7);
          doc.setFont('helvetica', 'bold');
          doc.setTextColor(pil.color[0], pil.color[1], pil.color[2]);
          doc.text(pil.sub, pX + 2.2, y + 11.4);
        });

        y += decH + 4.5;
      } else {
        y += 2;
      }

      // 1b. Strategic Milestones & Inflection Timeline
      if (planInsights.milestones.length > 0) {
        checkInsightsPageBreak(35);
        doc.setTextColor(slateDark[0], slateDark[1], slateDark[2]);
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(8.5);
        doc.text('1b. Strategic Milestones & Inflection Points', 14, y + 2);
        y += 4.5;

        planInsights.milestones.forEach((m) => {
          checkInsightsPageBreak(17);
          doc.setFillColor(248, 250, 252);
          doc.roundedRect(14, y, 182, 15, 2, 2, 'F');
          doc.setDrawColor(226, 232, 240);
          doc.roundedRect(14, y, 182, 15, 2, 2, 'D');

          doc.setFontSize(7);
          doc.setFont('helvetica', 'bold');
          doc.setTextColor(slateDark[0], slateDark[1], slateDark[2]);
          doc.text(`• ${m.title}`, 18, y + 4.2);

          doc.setFillColor(238, 242, 255);
          doc.roundedRect(145, y + 1.2, 47, 4.5, 1, 1, 'F');
          doc.setFontSize(5.2);
          doc.setFont('helvetica', 'bold');
          doc.setTextColor(79, 70, 229);
          doc.text(m.badge, 147, y + 4.2);

          doc.setFont('helvetica', 'bold');
          doc.setFontSize(6.2);
          doc.setTextColor(51, 65, 85);
          doc.text(m.summary, 18, y + 8.2);

          doc.setFont('helvetica', 'normal');
          doc.setFontSize(5.8);
          doc.setTextColor(100, 116, 139);
          const detailLines = doc.splitTextToSize(m.detail, 174);
          doc.text(detailLines.slice(0, 1), 18, y + 12);

          y += 17;
        });
        y += 2;
      }

      // 1c. Actionable Tax & Decumulation Opportunities
      if (planInsights.opportunities.length > 0) {
        checkInsightsPageBreak(40);
        doc.setTextColor(slateDark[0], slateDark[1], slateDark[2]);
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(8.5);
        doc.text(`1c. Actionable Tax & Decumulation Opportunities (${planInsights.opportunities.length})`, 14, y + 2);
        y += 4.5;

        planInsights.opportunities.forEach((opp) => {
          const boxW = 86;
          doc.setFont('helvetica', 'normal');
          doc.setFontSize(5.5);
          const obsLines = doc.splitTextToSize(opp.observation, boxW - 5);
          const actLines = doc.splitTextToSize(opp.actionableStep, boxW - 5);
          doc.setFont('helvetica', 'bold');
          const benLines = doc.splitTextToSize(`Projected Financial Benefit: ${opp.projectedBenefit}`, 171);

          const maxTextLines = Math.max(2, obsLines.length, actLines.length);
          const boxH = 5.5 + maxTextLines * 2.7 + 1.8;
          const benH = Math.max(5.5, benLines.length * 2.7 + 2.8);
          const cardH = 6.5 + boxH + 1.5 + benH + 2.2;

          checkInsightsPageBreak(cardH + 4);

          doc.setFillColor(248, 250, 252);
          doc.roundedRect(14, y, 182, cardH, 2.5, 2.5, 'F');
          doc.setDrawColor(226, 232, 240);
          doc.roundedRect(14, y, 182, cardH, 2.5, 2.5, 'D');

          // Card Header Bar
          doc.setFontSize(7.2);
          doc.setFont('helvetica', 'bold');
          doc.setTextColor(slateDark[0], slateDark[1], slateDark[2]);
          const pdfTitle = (opp.owner && profile.isCouplePlanning) ? `[${opp.owner}] ${opp.title}` : opp.title;
          doc.text(pdfTitle, 18, y + 4.5);

          // Category tag
          doc.setFontSize(5.5);
          doc.setTextColor(100, 116, 139);
          doc.text(`[${opp.category}]`, 120, y + 4.5);

          // Status Badge
          const isOpt = opp.status === 'already_optimised';
          const isRec = opp.status === 'recommended';
          doc.setFillColor(isOpt ? 209 : isRec ? 254 : 241, isOpt ? 250 : isRec ? 243 : 245, isOpt ? 229 : isRec ? 199 : 249);
          doc.roundedRect(154, y + 1.2, 38, 4.5, 1, 1, 'F');
          doc.setFontSize(5.2);
          doc.setFont('helvetica', 'bold');
          doc.setTextColor(isOpt ? 6 : isRec ? 180 : 71, isOpt ? 95 : isRec ? 83 : 85, isOpt ? 70 : isRec ? 9 : 105);
          doc.text(isOpt ? 'ALREADY OPTIMISED' : isRec ? 'ACTION RECOMMENDED' : 'REVIEW SUGGESTED', 156, y + 4.2);

          // Box 1: Observation
          doc.setFillColor(255, 255, 255);
          doc.roundedRect(18, y + 6.5, boxW, boxH, 1.5, 1.5, 'F');
          doc.setDrawColor(226, 232, 240);
          doc.roundedRect(18, y + 6.5, boxW, boxH, 1.5, 1.5, 'D');
          doc.setFontSize(4.8);
          doc.setFont('helvetica', 'bold');
          doc.setTextColor(100, 116, 139);
          doc.text('OBSERVATION', 20, y + 9.2);
          doc.setFont('helvetica', 'normal');
          doc.setFontSize(5.5);
          doc.setTextColor(51, 65, 85);
          doc.text(obsLines, 20, y + 12.6);

          // Box 2: Recommended Action
          doc.setFillColor(255, 255, 255);
          doc.roundedRect(107, y + 6.5, boxW, boxH, 1.5, 1.5, 'F');
          doc.setDrawColor(226, 232, 240);
          doc.roundedRect(107, y + 6.5, boxW, boxH, 1.5, 1.5, 'D');
          doc.setFontSize(4.8);
          doc.setFont('helvetica', 'bold');
          doc.setTextColor(79, 70, 229);
          doc.text('RECOMMENDED ACTION', 109, y + 9.2);
          doc.setFont('helvetica', 'normal');
          doc.setFontSize(5.5);
          doc.setTextColor(51, 65, 85);
          doc.text(actLines, 109, y + 12.6);

          // Projected Financial Benefit Banner
          const benY = y + 6.5 + boxH + 1.5;
          doc.setFillColor(236, 253, 245);
          doc.roundedRect(18, benY, 175, benH, 1, 1, 'F');
          doc.setDrawColor(167, 243, 208);
          doc.roundedRect(18, benY, 175, benH, 1, 1, 'D');
          doc.setFontSize(5.5);
          doc.setFont('helvetica', 'bold');
          doc.setTextColor(6, 95, 70);
          doc.text(benLines, 21, benY + 3.6);

          y += cardH + 3.5;
        });
      }

      y += 6;

      if (y > 160) {
        doc.addPage();
        curPageNum++;
        renderPageHeader('Detailed Household Profile & Current Assets', curPageNum);
        y = 24;
      }

      // SECTION 2: DETAILED HOUSEHOLD INCOME & PERSONAL PROFILE (WITH TRIPLE LOCK DETAIL)
      const macroPre = profile.assetAllocationSplit?.enabled
        ? calculateWeightedAssetReturn(profile.assetAllocationSplit.accumulation, profile.assetAllocationSplit.assetClassReturns)
        : Number(profile.expectedInvestmentReturn || 0);
      const macroPost = profile.assetAllocationSplit?.enabled
        ? calculateWeightedAssetReturn(profile.assetAllocationSplit.decumulation, profile.assetAllocationSplit.assetClassReturns)
        : Number(profile.postRetirementReturn || 0);
      const macroPreNet = getEffectiveAccumulationReturn(profile.expectedInvestmentReturn ?? 6.5, profile.assetAllocationSplit, profile.investmentFees);
      const macroPostNet = getEffectiveDecumulationReturn(profile.postRetirementReturn ?? 4.5, profile.assetAllocationSplit, profile.investmentFees);
      const macroInf = Number(profile.expectedInflationRate || 0);

      // Shared weighted TER & net return calculation so Section 2 (Page 6) and Section 8/8a (Page 8) reconcile 1:1
      const feeConfig = profile.investmentFees || DEFAULT_INVESTMENT_FEES;
      const isFeeEnabled = Boolean(feeConfig.enabled);
      const isPerPotFees = Boolean(feeConfig.perPotFeesEnabled);
      const globalPlatformFee = feeConfig.platformFeePercent ?? 0.25;
      const globalFundFee = feeConfig.fundFeePercent ?? 0.40;
      const globalAdvisorFee = feeConfig.advisorFeePercent ?? 0.00;
      const globalTotalFee = globalPlatformFee + globalFundFee + globalAdvisorFee;

      interface PdfPotFeeRow {
        name: string;
        owner: string;
        balance: number;
        platform: number;
        fund: number;
        advisor: number;
        total: number;
        dragPounds: number;
      }

      const feePots: PdfPotFeeRow[] = [];
      const addFeePotRow = (
        potName: string,
        ownerName: string,
        balance: number,
        ownerKey: 'primary' | 'partner',
        potKey: 'workplacePension' | 'sipp' | 'stocksAndSharesIsa' | 'cashIsa' | 'gia' | 'lisa' | 'cashSavings'
      ) => {
        if (balance <= 0) return;
        const mappedPotKey = potKey === 'lisa' ? 'stocksAndSharesIsa' : potKey === 'cashSavings' ? 'cashIsa' : potKey;
        const potOverride = (isPerPotFees && feeConfig[ownerKey === 'partner' ? 'partnerPots' : 'primaryPots']?.[mappedPotKey]);
        const plat = potOverride?.platformFeePercent !== undefined ? potOverride.platformFeePercent : globalPlatformFee;
        const fnd = potOverride?.fundFeePercent !== undefined ? potOverride.fundFeePercent : globalFundFee;
        const adv = potOverride?.advisorFeePercent !== undefined ? potOverride.advisorFeePercent : globalAdvisorFee;
        const tot = isFeeEnabled ? (plat + fnd + adv) : 0;
        const drag = Math.round(balance * (tot / 100));
        feePots.push({ name: potName, owner: ownerName, balance, platform: plat, fund: fnd, advisor: adv, total: tot, dragPounds: drag });
      };

      addFeePotRow('Workplace Pension', primaryName, pots?.workplacePensionBalance ?? profile.workplacePensionBalance ?? 0, 'primary', 'workplacePension');
      addFeePotRow('SIPP (Personal Pension)', primaryName, pots?.sippBalance ?? profile.sippBalance ?? 0, 'primary', 'sipp');
      addFeePotRow('Stocks & Shares ISA', primaryName, pots?.stocksAndSharesIsaBalance ?? profile.stocksAndSharesIsaBalance ?? 0, 'primary', 'stocksAndSharesIsa');
      addFeePotRow('Lifetime ISA (LISA)', primaryName, pots?.lisaBalance ?? profile.lisaBalance ?? 0, 'primary', 'lisa');
      addFeePotRow('Cash ISA', primaryName, pots?.cashIsaBalance ?? profile.cashIsaBalance ?? 0, 'primary', 'cashIsa');
      addFeePotRow('GIA (General Inv.)', primaryName, pots?.giaBalance ?? profile.giaBalance ?? 0, 'primary', 'gia');
      addFeePotRow('Cash Savings', primaryName, pots?.cashSavingsBalance ?? profile.cashSavingsBalance ?? 0, 'primary', 'cashSavings');

      if (profile.isCouplePlanning) {
        addFeePotRow('Workplace Pension', partnerName || 'Partner', profile.partnerPots?.workplacePensionBalance ?? profile.partnerWorkplacePensionBalance ?? 0, 'partner', 'workplacePension');
        addFeePotRow('SIPP (Personal Pension)', partnerName || 'Partner', profile.partnerPots?.sippBalance ?? profile.partnerSippBalance ?? 0, 'partner', 'sipp');
        addFeePotRow('Stocks & Shares ISA', partnerName || 'Partner', profile.partnerPots?.stocksAndSharesIsaBalance ?? profile.partnerIsaBalance ?? 0, 'partner', 'stocksAndSharesIsa');
        addFeePotRow('Lifetime ISA (LISA)', partnerName || 'Partner', profile.partnerPots?.lisaBalance ?? 0, 'partner', 'lisa');
        addFeePotRow('Cash ISA', partnerName || 'Partner', profile.partnerPots?.cashIsaBalance ?? profile.partnerCashIsaBalance ?? 0, 'partner', 'cashIsa');
        addFeePotRow('GIA (General Inv.)', partnerName || 'Partner', profile.partnerPots?.giaBalance ?? profile.partnerGiaBalance ?? 0, 'partner', 'gia');
        addFeePotRow('Cash Savings', partnerName || 'Partner', profile.partnerPots?.cashSavingsBalance ?? 0, 'partner', 'cashSavings');
      }

      const totalFeeInvestedPots = feePots.reduce((sum, p) => sum + p.balance, 0);
      const totalAnnualFeeDragPounds = feePots.reduce((sum, p) => sum + p.dragPounds, 0);
      const weightedAvgFeePercent = totalFeeInvestedPots > 0 ? (totalAnnualFeeDragPounds / totalFeeInvestedPots) * 100 : (isFeeEnabled ? globalTotalFee : 0);
      const effMacroPreNet = isFeeEnabled && isPerPotFees ? (macroPre - weightedAvgFeePercent) : macroPreNet;
      const effMacroPostNet = isFeeEnabled && isPerPotFees ? (macroPost - weightedAvgFeePercent) : macroPostNet;

      const priTripleLockStr = (profile.enableTripleLock !== false) ? 'Triple Lock (max 2.5%/CPI)' : 'CPI';
      const partTripleLockStr = (profile.partnerEnableTripleLock !== false) ? 'Triple Lock (max 2.5%/CPI)' : 'CPI';

      interface ProfileCardRow {
        label: string;
        value: string;
        subValue?: string;
        accentColor?: [number, number, number];
      }

      const primaryProfileSpAnnual = Math.round(
        profile.statePensionAmountAnnual ?? profile.fullStatePensionAmount ?? STATE_PENSION_FULL_ANNUAL
      );
      const priDefYrs = profile.statePensionDeferralYears || 0;
      const priSpaEff = (profile.statePensionAge || 67) + priDefYrs;
      const modelledRetCalYrSec1 = (projections[0]?.year ?? new Date().getFullYear()) + Math.max(0, targetAge - currentAge);
      const rawRetAgeSec1 = profile.targetRetirementAge || targetAge;
      const hasDatedRetireSec1 =
        profile.targetRetirementInputMode === 'date' &&
        Boolean(profile.targetRetirementDate && /^\d{4}-\d{2}-\d{2}/.test(profile.targetRetirementDate));
      const retTimingSec1Str = hasDatedRetireSec1
        ? `Age ${rawRetAgeSec1} (${profile.targetRetirementDate})`
        : `Age ${targetAge} (${modelledRetCalYrSec1})`;
      const retTimingSec1Sub = hasDatedRetireSec1
        ? `Modelled Decumulation: ${modelledRetCalYrSec1}/${String((modelledRetCalYrSec1 + 1) % 100).padStart(2, '0')} Tax Year`
        : undefined;

      const primaryCardRows: ProfileCardRow[] = [
        { label: 'Gross Annual Salary', value: `£${(profile.grossAnnualSalary || 0).toLocaleString()}/yr` },
        { label: 'Current Age / NMPA Access', value: `Age ${currentAge}  |  Access Age ${primaryAccessAge}` },
        { label: 'Target Retirement', value: retTimingSec1Str, subValue: retTimingSec1Sub },
        {
          label: 'State Pension Age',
          value: `Age ${priSpaEff}${priDefYrs > 0 ? ` (+${priDefYrs}y deferral)` : ''}`,
        },
        {
          label: 'State Pension',
          value: profile.includeStatePension ? `Included — £${primaryProfileSpAnnual.toLocaleString()}/yr` : 'Excluded',
          subValue: profile.includeStatePension
            ? `${priTripleLockStr}${priDefYrs > 0 ? ` (+${(priDefYrs * 5.8).toFixed(1)}% boost)` : ''}`
            : undefined,
          accentColor: profile.includeStatePension ? [15, 118, 110] : [100, 116, 139],
        },
      ];

      let rightCardTitle = 'Planning Assumptions';
      let rightCardBadge = `Horizon ${horizonAge}`;
      let rightCardAccent: [number, number, number] = [71, 85, 105];
      let rightCardRows: ProfileCardRow[] = [];

      if (profile.isCouplePlanning) {
        const partDefYrs = profile.partnerStatePensionDeferralYears || 0;
        const partSpaEff = (profile.partnerStatePensionAge || 67) + partDefYrs;
        const partnerAccessAgeResolved = getPartnerPensionAccessAge(profile);
        const partnerProfileSpAnnual = Math.round(
          profile.partnerStatePensionAmountAnnual ?? profile.partnerFullStatePensionAmount ?? STATE_PENSION_FULL_ANNUAL
        );
        const partAgeLbl = (profile.partnerGrossAnnualSalary || 0) > 0 ? 'Target Retirement Age' : 'SIPP / Target Age';
        const partCurAgeVal = profile.partnerCurrentAge || currentAge;
        const partRetAgeVal = profile.partnerTargetRetirementAge || targetAge;
        const partRetCalYr = (projections[0]?.year ?? new Date().getFullYear()) + Math.max(0, partRetAgeVal - partCurAgeVal);

        rightCardTitle = `Partner: ${partnerName}`;
        rightCardBadge = `Age ${partCurAgeVal}`;
        rightCardAccent = [79, 70, 229];
        rightCardRows = [
          { label: 'Gross Annual Salary', value: `£${(profile.partnerGrossAnnualSalary || 0).toLocaleString()}/yr` },
          { label: 'Current Age / NMPA Access', value: `Age ${partCurAgeVal}  |  Access Age ${partnerAccessAgeResolved}` },
          { label: partAgeLbl, value: `Age ${partRetAgeVal} (${partRetCalYr})` },
          {
            label: 'State Pension Age',
            value: `Age ${partSpaEff}${partDefYrs > 0 ? ` (+${partDefYrs}y deferral)` : ''}`,
          },
          {
            label: 'State Pension',
            value: profile.partnerIncludeStatePension !== false ? `Included — £${partnerProfileSpAnnual.toLocaleString()}/yr` : 'Excluded',
            subValue:
              profile.partnerIncludeStatePension !== false
                ? `${partTripleLockStr}${partDefYrs > 0 ? ` (+${(partDefYrs * 5.8).toFixed(1)}% boost)` : ''}`
                : undefined,
            accentColor: profile.partnerIncludeStatePension !== false ? [79, 70, 229] : [100, 116, 139],
          },
        ];
      } else {
        rightCardRows = [
          { label: 'Planning Horizon', value: `Age ${horizonAge}` },
          { label: 'CPI Inflation Rate', value: `${macroInf.toFixed(2)}% p.a.` },
          { label: 'Pre-Retirement Return', value: `${macroPre.toFixed(2)}% gross (${effMacroPreNet.toFixed(2)}% net)` },
          { label: 'Post-Retirement Return', value: `${macroPost.toFixed(2)}% gross (${effMacroPostNet.toFixed(2)}% net)` },
          {
            label: 'Tax Jurisdiction',
            value: profile.taxRegion === 'scotland' ? 'Scotland' : 'Rest of UK (rUK)',
          },
        ];
      }

      const measureProfileCardH = (rowsList: ProfileCardRow[]) =>
        10.5 + rowsList.reduce((acc, row) => acc + (row.subValue ? 9.2 : 6.4), 0) + 2.5;
      const subCardH = Math.max(measureProfileCardH(primaryCardRows), measureProfileCardH(rightCardRows));
      const s2BoxH = 12 + subCardH + 3.5;

      // Outer container card
      doc.setFillColor(248, 250, 252);
      doc.roundedRect(14, y, 182, s2BoxH, 3, 3, 'F');
      doc.setDrawColor(203, 213, 225);
      doc.roundedRect(14, y, 182, s2BoxH, 3, 3, 'D');

      // Section 2 Header Strip
      doc.setTextColor(slateDark[0], slateDark[1], slateDark[2]);
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(9.8);
      recordTocPage('s2');
      doc.text('2. Detailed Household Income & Personal Profile', 17.5, y + 7.2);

      doc.setFont('helvetica', 'normal');
      doc.setFontSize(6.6);
      doc.setTextColor(100, 116, 139);
      doc.text(
        `Horizon: Age ${horizonAge}  |  CPI: ${macroInf.toFixed(1)}%  |  Net Growth: ${effMacroPreNet.toFixed(2)}% / ${effMacroPostNet.toFixed(2)}%`,
        192.5,
        y + 7.2,
        { align: 'right' }
      );

      const drawProfileSubCard = (
        cx: number,
        cy: number,
        cw: number,
        ch: number,
        title: string,
        badge: string,
        accent: [number, number, number],
        rowsList: ProfileCardRow[]
      ) => {
        doc.setFillColor(255, 255, 255);
        doc.roundedRect(cx, cy, cw, ch, 2, 2, 'F');
        doc.setDrawColor(226, 232, 240);
        doc.roundedRect(cx, cy, cw, ch, 2, 2, 'D');
        // Accent top stripe
        doc.setFillColor(accent[0], accent[1], accent[2]);
        doc.rect(cx + 1, cy, cw - 2, 1.3, 'F');

        // Sub-card header
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(8.0);
        doc.setTextColor(accent[0], accent[1], accent[2]);
        const truncTitle = title.length > 34 ? `${title.slice(0, 32)}...` : title;
        doc.text(truncTitle, cx + 3.5, cy + 6.4);

        // Compact right-aligned pill badge
        doc.setFontSize(6.3);
        const badgeW = Math.min(22, Math.max(13, doc.getTextWidth(badge) + 4));
        doc.setFillColor(241, 245, 249);
        doc.roundedRect(cx + cw - badgeW - 3, cy + 2.6, badgeW, 4.6, 1.2, 1.2, 'F');
        doc.setTextColor(51, 65, 85);
        doc.text(badge, cx + cw - badgeW / 2 - 3, cy + 5.8, { align: 'center' });

        // Header divider
        doc.setDrawColor(226, 232, 240);
        doc.setLineWidth(0.2);
        doc.line(cx + 3, cy + 8.6, cx + cw - 3, cy + 8.6);

        let ry = cy + 12.6;
        rowsList.forEach((row, idx) => {
          if (idx > 0) {
            doc.setDrawColor(241, 245, 249);
            doc.line(cx + 3.5, ry - 4.0, cx + cw - 3.5, ry - 4.0);
          }
          doc.setFont('helvetica', 'normal');
          doc.setFontSize(6.9);
          doc.setTextColor(100, 116, 139);
          doc.text(row.label, cx + 3.5, ry);

          doc.setFont('helvetica', 'bold');
          doc.setFontSize(7.1);
          const vCol = row.accentColor || [30, 41, 59];
          doc.setTextColor(vCol[0], vCol[1], vCol[2]);
          doc.text(row.value, cx + cw - 3.5, ry, { align: 'right' });

          if (row.subValue) {
            doc.setFont('helvetica', 'italic');
            doc.setFontSize(6.1);
            doc.setTextColor(100, 116, 139);
            doc.text(row.subValue, cx + cw - 3.5, ry + 3.2, { align: 'right' });
            ry += 9.2;
          } else {
            ry += 6.4;
          }
        });
      };

      const subCardY = y + 10.5;
      drawProfileSubCard(17, subCardY, 86, subCardH, `Primary: ${primaryName}`, `Age ${currentAge}`, [13, 148, 136], primaryCardRows);
      drawProfileSubCard(107, subCardY, 86, subCardH, rightCardTitle, rightCardBadge, rightCardAccent, rightCardRows);

      // SECTION 3: CURRENT INVESTMENT POT ASSETS BREAKDOWN
      y += s2BoxH + 6;
      const activePotRowsCount = potRowsPrelim.filter((row) => Math.round(row.primary) > 0 || Math.round(row.partner) > 0).length;
      const estSec3H = 22 + activePotRowsCount * 5.5;
      if (y + estSec3H > 278) {
        doc.addPage();
        curPageNum++;
        renderPageHeader('Current Investment Pot Assets Breakdown', curPageNum);
        y = 24;
      }
      doc.setTextColor(slateDark[0], slateDark[1], slateDark[2]);
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(10);
      recordTocPage('s3');
      doc.text('3. Current Investment Pot Assets Breakdown', 14, y);
      doc.setFontSize(7.5);
      doc.setFont('helvetica', 'italic');
      doc.setTextColor(100, 116, 139);
      doc.text('(Baseline starting balances at start of Plan Year 1, prior to annual contributions & investment returns)', 14, y + 4.5);

      y += 6.5;
      doc.setFillColor(30, 41, 59);
      doc.rect(14, y, 182, 6.5, 'F');
      doc.setTextColor(255, 255, 255);
      doc.setFontSize(8.5);
      doc.setFont('helvetica', 'bold');
      doc.text('Asset Class / Account Type', 18, y + 4.5);
      doc.text('Primary Balance (£)', 114, y + 4.5, { align: 'right' });
      doc.text('Partner Balance (£)', 154, y + 4.5, { align: 'right' });
      doc.text('Combined Total (£)', 192, y + 4.5, { align: 'right' });

      y += 6.5;
      doc.setFont('helvetica', 'normal');
      doc.setTextColor(51, 65, 85);
      doc.setFontSize(8);

      potRowsPrelim.filter((row) => Math.round(row.primary) > 0 || Math.round(row.partner) > 0).forEach((row, idx) => {
        const rowTotal = row.primary + row.partner;

        if (idx % 2 === 1) {
          doc.setFillColor(slateLight[0], slateLight[1], slateLight[2]);
          doc.rect(14, y, 182, 5.5, 'F');
        }
        doc.text(row.name, 18, y + 4);
        doc.text(`£${(row.primary || 0).toLocaleString()}`, 114, y + 4, { align: 'right' });
        doc.text(profile.isCouplePlanning ? `£${(row.partner || 0).toLocaleString()}` : '—', 154, y + 4, { align: 'right' });
        doc.text(`£${(rowTotal || 0).toLocaleString()}`, 192, y + 4, { align: 'right' });
        y += 5.5;
      });

      // Total Row
      doc.setFillColor(241, 245, 249);
      doc.rect(14, y, 182, 6.5, 'F');
      doc.setFont('helvetica', 'bold');
      doc.setTextColor(slateDark[0], slateDark[1], slateDark[2]);
      doc.text('TOTAL CURRENT ASSETS', 18, y + 4.5);
      doc.text(`£${(totalCurrentPrimary || 0).toLocaleString()}`, 114, y + 4.5, { align: 'right' });
      doc.text(profile.isCouplePlanning ? `£${(totalCurrentPartner || 0).toLocaleString()}` : '—', 154, y + 4.5, { align: 'right' });
      doc.text(`£${(totalCurrentPrimary + totalCurrentPartner || 0).toLocaleString()}`, 192, y + 4.5, { align: 'right' });

      y += 10;

      // =========================================================================
      // PAGE 4: ACCUMULATION SUMMARY, PROJECTED ASSETS & MACRO ASSUMPTIONS
      // =========================================================================
      doc.addPage();
      curPageNum++;
      renderPageHeader('Accumulation Summary & Projected Assets', curPageNum);

      let p2Y = 24;

      // SECTION 4: ACCUMULATION SUMMARY & PRE-RETIREMENT SAVINGS STRATEGY (CONCISE SUMMARY; FULL LEDGER IN APPENDIX 1)
      doc.setTextColor(slateDark[0], slateDark[1], slateDark[2]);
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(10);
      recordTocPage('s4');
      doc.text('4. Accumulation Summary & Pre-Retirement Savings Strategy', 14, p2Y);

      p2Y += 4.5;
      doc.setFont('helvetica', 'italic');
      doc.setFontSize(7);
      doc.setTextColor(100, 116, 139);
      doc.text('High-level summary of accumulation flows (full item-by-item schedule is in Appendix 1).', 14, p2Y);
      p2Y += 3.5;

      const groupedItemsList = getGroupedAccumulationItems();
      const catSummaryOrder = [
        { cat: 'Starting Balance', label: 'Starting Balances (Baseline Assets)' },
        { cat: 'Monthly Savings', label: 'Regular Monthly Savings & Contributions' },
        { cat: 'One-off Lump Sum', label: 'Scheduled One-Off Lump Sums (e.g. SAYE)' },
        { cat: 'Pot Transfer', label: 'Scheduled Pot Transfers & Spousal Gifts' },
        { cat: 'DB Lump Sum', label: 'Defined Benefit Tax-Free Lump Sums' },
      ];
      const summaryRows = catSummaryOrder
        .map((c) => {
          const matching = groupedItemsList.filter((i) => i.category === c.cat);
          if (matching.length === 0) return null;
          const isMo = c.cat === 'Monthly Savings';
          const totalVal = matching.reduce((s, i) => s + (isMo ? (i.monthlyAmt || 0) : (i.grossAnnual || 0)), 0);
          return {
            label: c.label,
            count: matching.length,
            amountStr: isMo ? `£${Math.round(totalVal).toLocaleString()}/mo` : `£${Math.round(totalVal).toLocaleString()}`,
          };
        })
        .filter((r): r is { label: string; count: number; amountStr: string } => r !== null);

      doc.setFillColor(30, 41, 59);
      doc.rect(14, p2Y, 182, 5.5, 'F');
      doc.setTextColor(255, 255, 255);
      doc.setFontSize(7.5);
      doc.setFont('helvetica', 'bold');
      doc.text('Accumulation Category', 16, p2Y + 3.8);
      doc.text('Active Items', 120, p2Y + 3.8);
      doc.text('Combined Amount', 194, p2Y + 3.8, { align: 'right' });
      p2Y += 5.5;

      doc.setFontSize(7);
      summaryRows.forEach((sr, idx) => {
        if (idx % 2 === 1) {
          doc.setFillColor(slateLight[0], slateLight[1], slateLight[2]);
          doc.rect(14, p2Y, 182, 5.2, 'F');
        }
        doc.setFont('helvetica', 'bold');
        doc.setTextColor(51, 65, 85);
        doc.text(sr.label, 16, p2Y + 3.7);
        doc.setFont('helvetica', 'normal');
        doc.setTextColor(100, 116, 139);
        doc.text(`${sr.count} ${sr.count === 1 ? 'item' : 'items'}`, 120, p2Y + 3.7);
        doc.setFont('helvetica', 'bold');
        doc.setTextColor(13, 148, 136);
        doc.text(sr.amountStr, 194, p2Y + 3.7, { align: 'right' });
        p2Y += 5.2;
      });

      p2Y += 6;

      // SECTION 4a: YEAR-BY-YEAR TAX RELIEF & ALLOWANCES BREAKDOWN
      if (p2Y > 215) {
        doc.addPage();
        curPageNum++;
        renderPageHeader('Accumulation Tax Optimizer & Relief Breakdown', curPageNum);
        p2Y = 24;
      }

      doc.setTextColor(slateDark[0], slateDark[1], slateDark[2]);
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(10);
      recordTocPage('s4a');
      doc.text('4a. Year-by-Year Tax Relief & Allowances Breakdown', 14, p2Y);
      p2Y += 5;

      const accumProjections = (projections || []).filter(p => !p.isRetired && p.age < targetAge);

      const drawTaxReliefTable = (startY: number): number => {
        let tY = startY;

        const drawHeader = () => {
          doc.setFillColor(30, 41, 59);
          doc.rect(14, tY, 182, 5.5, 'F');
          doc.setTextColor(255, 255, 255);
          doc.setFontSize(7);
          doc.setFont('helvetica', 'bold');
          doc.text('Tax Year', 16, tY + 3.8);
          doc.text('Age(s)', 34, tY + 3.8);
          doc.text('Tax Relief Gained', 58, tY + 3.8);
          doc.text('Savings Tax', 88, tY + 3.8);
          doc.text('Pension Allowance (Used / Limit)', 112, tY + 3.8);
          doc.text('ISA Allowance', 155, tY + 3.8);
          doc.text('Tax Status', 178, tY + 3.8);
          tY += 5.5;
        };

        drawHeader();

        doc.setFont('helvetica', 'normal');
        doc.setFontSize(6.5);

        const currentYear = new Date().getFullYear();
        const primaryAge = Math.max(18, profile.currentAge || 40);
        const partnerAge = profile.isCouplePlanning ? Math.max(18, profile.partnerCurrentAge || profile.currentAge || 38) : 0;
        const pPots = sanitizePots(pots, DEFAULT_POTS);
        const partnerPots = sanitizePots(profile.partnerPots, DEFAULT_PARTNER_POTS);

        accumProjections.forEach((p, idx) => {
          if (tY > 265) {
            doc.addPage();
            curPageNum++;
            renderPageHeader('Year-by-Year Tax Relief & Allowances Breakdown', curPageNum);
            tY = 24;
            drawHeader();
          }

          const yearNum = p.year;
          const pAgeAtYear = p.age;
          const partAgeAtYear = profile.isCouplePlanning ? partnerAge + (yearNum - currentYear) : 0;

          const pPotsThisYear = {
            ...pPots,
            cashSavingsBalance: p.primaryCashSavingsPot ?? pPots.cashSavingsBalance,
            giaBalance: p.primaryGiaPot ?? pPots.giaBalance,
          };
          const partnerPotsThisYear = {
            ...partnerPots,
            cashSavingsBalance: p.partnerCashSavingsPot ?? partnerPots.cashSavingsBalance,
            giaBalance: p.partnerGiaPot ?? partnerPots.giaBalance,
          };

          const pTaxYr = calculateUKTax(profile, pPotsThisYear, false, pAgeAtYear);
          const partTaxYr = profile.isCouplePlanning ? calculatePartnerUKTax(profile, partnerPotsThisYear, partAgeAtYear) : null;

          const taxRelief = (p.annualTaxReliefTotal !== undefined && p.annualTaxReliefTotal > 0)
            ? p.annualTaxReliefTotal
            : ((pTaxYr.totalPensionTaxRelief || 0) + (profile.isCouplePlanning ? (partTaxYr?.totalPensionTaxRelief || 0) : 0));
          const savingsTax = p.savingsInterestTax ?? ((pTaxYr.savingsInterestTax || 0) + (partTaxYr?.savingsInterestTax || 0));

          const priPenUsed = pTaxYr.totalPensionContributionsAnnual || 0;
          const partPenUsed = profile.isCouplePlanning ? (partTaxYr?.totalPensionContributionsAnnual || 0) : 0;
          const pensionUsed = priPenUsed + partPenUsed;
          const priPenLimit = pTaxYr.actualPensionAllowance || 60000;
          const partRelievableCap = Math.max(3600, profile.partnerGrossAnnualSalary || 0);
          const partPenLimit = profile.isCouplePlanning ? Math.min(partTaxYr?.actualPensionAllowance || 60000, partRelievableCap) : 0;
          const pensionLimit = priPenLimit + partPenLimit;

          const isaUsed = (pTaxYr.totalIsaContributionsAnnual || 0) + (profile.isCouplePlanning ? (partTaxYr?.totalIsaContributionsAnnual || 0) : 0);
          const isaLimit = profile.isCouplePlanning ? 40000 : 20000;

          const isTaxTrap = pTaxYr.is60PercentTaxTrap || (profile.isCouplePlanning && (partTaxYr?.is60PercentTaxTrap || false));

          if (idx % 2 === 1) {
            doc.setFillColor(248, 250, 252);
            doc.rect(14, tY, 182, 4.8, 'F');
          }

          doc.setTextColor(51, 65, 85);
          doc.setFont('helvetica', 'bold');
          doc.text(`${yearNum}/${(yearNum + 1).toString().slice(2)}`, 16, tY + 3.5);

          doc.setFont('helvetica', 'normal');
          doc.text(profile.isCouplePlanning ? `P:${pAgeAtYear}|Part:${partAgeAtYear}` : `Age ${pAgeAtYear}`, 34, tY + 3.5);

          doc.setFont('helvetica', 'bold');
          doc.setTextColor(13, 148, 136); // emerald green
          doc.text(`+£${Math.round(taxRelief).toLocaleString()}`, 58, tY + 3.5);

          if (savingsTax > 0) {
            doc.setTextColor(217, 119, 6); // amber
            doc.text(`-£${Math.round(savingsTax).toLocaleString()}`, 88, tY + 3.5);
          } else {
            doc.setTextColor(100, 116, 139);
            doc.text('£0', 88, tY + 3.5);
          }

          doc.setTextColor(51, 65, 85);
          doc.setFont('helvetica', 'normal');
          const pLimStr = pensionLimit >= 10000 && pensionLimit % 1000 === 0
            ? `£${(pensionLimit / 1000).toFixed(0)}k`
            : pensionLimit >= 10000
              ? `£${(pensionLimit / 1000).toFixed(1)}k`
              : `£${Math.round(pensionLimit).toLocaleString()}`;
          const pPct = pensionLimit > 0 ? Math.min(100, Math.round((pensionUsed / pensionLimit) * 100)) : 0;
          doc.text(`£${Math.round(pensionUsed).toLocaleString()} / ${pLimStr} (${pPct}%)`, 112, tY + 3.5);

          const iLimLabel = profile.isCouplePlanning ? '£40k' : '£20k';
          const iPct = Math.min(100, Math.round((isaUsed / isaLimit) * 100));
          doc.text(`£${Math.round(isaUsed).toLocaleString()}/${iLimLabel} (${iPct}%)`, 151, tY + 3.5);

          const exceedsEarnings = Boolean(
            pTaxYr.exceedsEligibleIncome || (profile.isCouplePlanning && partTaxYr?.exceedsEligibleIncome)
          );
          const exceedsAa = Boolean(
            (pTaxYr.annualAllowanceCharge || 0) > 0 || (profile.isCouplePlanning && (partTaxYr?.annualAllowanceCharge || 0) > 0)
          );
          if (exceedsEarnings) {
            doc.setTextColor(190, 18, 60); // rose earnings cap breach
            doc.setFont('helvetica', 'bold');
            doc.text('Earnings Cap', 176, tY + 3.5);
          } else if (exceedsAa) {
            doc.setTextColor(190, 18, 60); // rose AA charge
            doc.setFont('helvetica', 'bold');
            doc.text('AA Breach', 178, tY + 3.5);
          } else if (isTaxTrap) {
            doc.setTextColor(180, 83, 9); // amber 60% tax trap
            doc.setFont('helvetica', 'bold');
            doc.text('60% Trap', 178, tY + 3.5);
          } else {
            doc.setTextColor(16, 185, 129); // emerald
            doc.setFont('helvetica', 'bold');
            doc.text('Efficient', 178, tY + 3.5);
          }

          tY += 4.8;
        });

        return tY + 6;
      };

      p2Y = drawTaxReliefTable(p2Y);

      // Mid-Year Retirement Transition Reconciliation Card (when retiring on a specific mid-year date)
      const partialTransition = computePartialYearTransitionSummary(profile, pots, projections || []);
      if (partialTransition) {
        if (p2Y > 246) {
          doc.addPage();
          curPageNum++;
          renderPageHeader('Sec. 4a — Mid-Year Retirement Reconciliation', curPageNum);
          p2Y = 24;
        }
        const transRowPdf = (projections || []).find((p) => p.year === partialTransition.transitionYear);
        const ageAlignStr = partialTransition.ageAtRetirementDate !== partialTransition.calendarRowAge
          ? ` (${primaryName} is Age ${partialTransition.ageAtRetirementDate} on ${partialTransition.retirementDateStr}; calendar-year ${partialTransition.transitionYear} is labelled Age ${partialTransition.calendarRowAge}${partialTransition.birthdayMonthDayStr ? ` as birthday falls on ${partialTransition.birthdayMonthDayStr}` : ''})`
          : ` (Age ${partialTransition.calendarRowAge})`;
        const effGross = transRowPdf?.transitionEmploymentGrossPay ?? partialTransition.grossSalaryWorkingPeriod;
        const effSalSac = transRowPdf?.transitionSalarySacrifice ?? 0;
        const effTaxNi = transRowPdf?.transitionEmploymentTaxAndNi ?? partialTransition.taxAndNiWorkingPeriod;
        const effNetPay = transRowPdf?.transitionEmploymentNetPay ?? partialTransition.omittedNetSalaryEst;
        const effWorkSpend = transRowPdf?.transitionWorkingLivingSpend ?? partialTransition.workingPeriodLivingCostEst;
        const effCashSurp = transRowPdf?.transitionEmploymentCashSurplus ?? Math.max(0, effNetPay - effWorkSpend);
        const effPenC = transRowPdf?.transitionPensionContributions ?? partialTransition.omittedPensionContribEst;
        const effRetSpend = Math.max(0, (transRowPdf?.targetRetirementIncome ?? partialTransition.fullYearSpendingCharged) - effWorkSpend);
        const effRegSavings = Math.max(0, effNetPay - effWorkSpend - effCashSurp);
        const regSavingsLabel = effRegSavings > 5 ? ` + £${effRegSavings.toLocaleString()} H1 regular ISA/Cash/GIA savings` : '';
        const ptText1 = `Date & Age Alignment: Retiring ${partialTransition.retirementDateStr}${ageAlignStr}. Calendar year ${partialTransition.transitionYear} is natively pro-rated in the engine into ${partialTransition.workingMonthsInYear} working month(s) and ${partialTransition.retiredMonthsInYear} retired month(s) — no approximate external buffer required.`;
        const sacLabel = effSalSac > 0 ? ` - £${effSalSac.toLocaleString()} salary sacrifice` : '';
        const ptText2 = `Jan–Jun Working Period (${partialTransition.workingMonthsInYear}m): £${effGross.toLocaleString()} gross pay${sacLabel} - £${effTaxNi.toLocaleString()} PAYE Tax & NI = £${effNetPay.toLocaleString()} net pay -> funds £${effWorkSpend.toLocaleString()} H1 living costs${regSavingsLabel} + banks +£${effCashSurp.toLocaleString()} cash surplus (+£${effPenC.toLocaleString()} workplace pension credited).`;
        const ptText3 = `Jul–Dec Retired Period (${partialTransition.retiredMonthsInYear}m): £${effRetSpend.toLocaleString()} retired living expenditure funded via scheduled fixed income / gilt maturity / drawdown (Total ${partialTransition.transitionYear} living spend funded: £${(effWorkSpend + effRetSpend).toLocaleString()}, £0 shortfall).`;
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(6.3);
        const ptLines1 = doc.splitTextToSize(ptText1, 174);
        const ptLines2 = doc.splitTextToSize(ptText2, 174);
        const ptLines3 = doc.splitTextToSize(ptText3, 174);
        const ptBoxH = (ptLines1.length + ptLines2.length + ptLines3.length) * 3.25 + 9.5;
        doc.setFillColor(240, 253, 244);
        doc.setDrawColor(16, 185, 129);
        doc.roundedRect(14, p2Y, 182, ptBoxH, 2, 2, 'FD');
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(7.1);
        doc.setTextColor(6, 95, 70);
        doc.text(`Split-Year Transition Cash-Flow Ledger (${partialTransition.transitionYear}: ${partialTransition.workingMonthsInYear}m Employment + ${partialTransition.retiredMonthsInYear}m Retirement — Natively Reconciled)`, 17, p2Y + 4.4);
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(6.3);
        doc.setTextColor(21, 94, 117);
        const yL1 = p2Y + 8.4;
        const yL2 = yL1 + ptLines1.length * 3.25 + 0.8;
        const yL3 = yL2 + ptLines2.length * 3.25 + 0.8;
        doc.text(ptLines1, 17, yL1);
        doc.text(ptLines2, 17, yL2);
        doc.setFont('helvetica', 'bold');
        doc.setTextColor(6, 95, 70);
        doc.text(ptLines3, 17, yL3);
        doc.setFont('helvetica', 'normal');
        p2Y += ptBoxH + 5;
      }

      // Primary Current Ratios
      const priWp = pots?.workplacePensionBalance || 0;
      const priSipp = pots?.sippBalance || 0;
      const priTotPenCurr = priWp + priSipp;
      const priWpRatio = priTotPenCurr > 0 ? priWp / priTotPenCurr : (priSipp > 0 ? 0 : 0.7);
      const priSippRatio = priTotPenCurr > 0 ? priSipp / priTotPenCurr : (priWp > 0 ? 0 : 0.3);

      const priSsIsa = pots?.stocksAndSharesIsaBalance || 0;
      const priCashIsa = pots?.cashIsaBalance || 0;
      const priLisa = pots?.lisaBalance || 0;
      const priTotIsaCurr = priSsIsa + priCashIsa + priLisa;
      const priSsIsaRatio = priTotIsaCurr > 0 ? priSsIsa / priTotIsaCurr : (priCashIsa > 0 ? 0 : 1.0);
      const priCashIsaRatio = priTotIsaCurr > 0 ? priCashIsa / priTotIsaCurr : (priCashIsa > 0 ? 1.0 : 0);
      const priLisaRatio = priTotIsaCurr > 0 ? priLisa / priTotIsaCurr : 0;

      const priGia = pots?.giaBalance || 0;
      const priCashSav = pots?.cashSavingsBalance || 0;
      const priTotCashCurr = priGia + priCashSav;
      const priGiaRatio = priTotCashCurr > 0 ? priGia / priTotCashCurr : 0.5;
      const priCashSavRatio = priTotCashCurr > 0 ? priCashSav / priTotCashCurr : 0.5;

      // Partner Current Ratios
      const partWp = profile.partnerPots?.workplacePensionBalance || profile.partnerWorkplacePensionBalance || 0;
      const partSipp = profile.partnerPots?.sippBalance || profile.partnerSippBalance || 0;
      const partTotPenCurr = partWp + partSipp;
      const partWpRatio = partTotPenCurr > 0 ? partWp / partTotPenCurr : (partSipp > 0 ? 0 : 0.7);
      const partSippRatio = partTotPenCurr > 0 ? partSipp / partTotPenCurr : (partWp > 0 ? 0 : 0.3);

      const partSsIsa = profile.partnerPots?.stocksAndSharesIsaBalance || profile.partnerIsaBalance || 0;
      const partCashIsa = profile.partnerPots?.cashIsaBalance || 0;
      const partLisa = profile.partnerPots?.lisaBalance || 0;
      const partTotIsaCurr = partSsIsa + partCashIsa + partLisa;
      const partSsIsaRatio = partTotIsaCurr > 0 ? partSsIsa / partTotIsaCurr : (partCashIsa > 0 ? 0 : 1.0);
      const partCashIsaRatio = partTotIsaCurr > 0 ? partCashIsa / partTotIsaCurr : (partCashIsa > 0 ? 1.0 : 0);
      const partLisaRatio = partTotIsaCurr > 0 ? partLisa / partTotIsaCurr : 0;

      const partGia = profile.partnerPots?.giaBalance || 0;
      const partCashSav = profile.partnerPots?.cashSavingsBalance || 0;
      const partTotCashCurr = partGia + partCashSav;
      const partGiaRatio = partTotCashCurr > 0 ? partGia / partTotCashCurr : 0.5;
      const partCashSavRatio = partTotCashCurr > 0 ? partCashSav / partTotCashCurr : 0.5;

      // Helper function to render Asset Breakdown table for any snapshot year
      const drawAssetBreakdownTable = (sectionNum: number, titleText: string, snapshot: any, startY: number): number => {
        let tableY = startY;
        if (tableY > 235) {
          doc.addPage();
          curPageNum++;
          renderPageHeader('Projected Asset Breakdowns at Key Milestones', curPageNum);
          tableY = 24;
        }
        recordTocPage(`s${sectionNum}`);

        const isAdjusted = profile.adjustForInflation !== false;
        const snapAge = snapshot?.age || profile.targetRetirementAge;
        const snapOffset = Math.max(0, snapAge - profile.currentAge);
        const snapInflFact = Math.pow(1 + (profile.expectedInflationRate ?? 2.5) / 100, snapOffset);
        const snapScale = (isAdjusted && snapInflFact > 0) ? (1 / snapInflFact) : 1;

        doc.setTextColor(slateDark[0], slateDark[1], slateDark[2]);
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(9.5);
        doc.text(`${sectionNum}. ${titleText}${isAdjusted ? " (Real Terms - Today's £)" : " (Nominal £)"}`, 14, tableY);

        tableY += 4;
        doc.setFillColor(30, 41, 59);
        doc.rect(14, tableY, 182, 5.5, 'F');
        doc.setTextColor(255, 255, 255);
        doc.setFontSize(7.5);
        doc.setFont('helvetica', 'bold');
        doc.text('Asset Class / Account Type', 18, tableY + 3.8);
        doc.text('Primary Balance (£)', 114, tableY + 3.8, { align: 'right' });
        doc.text('Partner Balance (£)', 154, tableY + 3.8, { align: 'right' });
        doc.text('Combined Total (£)', 192, tableY + 3.8, { align: 'right' });

        tableY += 5.5;
        doc.setFont('helvetica', 'normal');
        doc.setTextColor(51, 65, 85);
        doc.setFontSize(7.5);

        const isCouple = Boolean(profile.isCouplePlanning);

        const penPri = (isCouple
          ? (snapshot.primaryPensionPot ?? ((snapshot.pensionPot || 0) * 0.7))
          : (snapshot.primaryPensionPot ?? (snapshot.pensionPot || 0))) * snapScale;
        const penPart = (isCouple
          ? (snapshot.partnerPensionPot ?? ((snapshot.pensionPot || 0) * 0.3))
          : 0) * snapScale;

        const isaPri = (isCouple
          ? (snapshot.primaryIsaPot ?? ((snapshot.isaPot || 0) * 0.8))
          : (snapshot.primaryIsaPot ?? (snapshot.isaPot || 0))) * snapScale;
        const isaPart = (isCouple
          ? (snapshot.partnerIsaPot ?? ((snapshot.isaPot || 0) * 0.2))
          : 0) * snapScale;

        const cashPri = (isCouple
          ? (snapshot.primaryCashGiaPot ?? ((snapshot.cashGiaPot || 0) * 0.5))
          : (snapshot.primaryCashGiaPot ?? (snapshot.cashGiaPot || 0))) * snapScale;
        const cashPart = (isCouple
          ? (snapshot.partnerCashGiaPot ?? ((snapshot.cashGiaPot || 0) * 0.5))
          : 0) * snapScale;

        const wpPri = penPri * priWpRatio;
        const sippPri = penPri * priSippRatio;
        const wpPart = isCouple ? (penPart * partWpRatio) : 0;
        const sippPart = isCouple ? (penPart * partSippRatio) : 0;

        const ssIsaPri = (snapshot.primaryStocksAndSharesIsaPot !== undefined
          ? snapshot.primaryStocksAndSharesIsaPot * snapScale
          : isaPri * priSsIsaRatio);
        const cashIsaPri = (snapshot.primaryCashIsaPot !== undefined
          ? snapshot.primaryCashIsaPot * snapScale
          : isaPri * priCashIsaRatio);
        const lisaPri = (snapshot.primaryLisaPot !== undefined
          ? snapshot.primaryLisaPot * snapScale
          : isaPri * priLisaRatio);

        const ssIsaPart = isCouple ? (snapshot.partnerStocksAndSharesIsaPot !== undefined
          ? snapshot.partnerStocksAndSharesIsaPot * snapScale
          : isaPart * partSsIsaRatio) : 0;
        const cashIsaPart = isCouple ? (snapshot.partnerCashIsaPot !== undefined
          ? snapshot.partnerCashIsaPot * snapScale
          : isaPart * partCashIsaRatio) : 0;
        const lisaPart = isCouple ? (snapshot.partnerLisaPot !== undefined
          ? snapshot.partnerLisaPot * snapScale
          : isaPart * partLisaRatio) : 0;

        const giaPri = (snapshot.primaryGiaPot !== undefined
          ? snapshot.primaryGiaPot * snapScale
          : cashPri * priGiaRatio);
        const cashSavPri = (snapshot.primaryCashSavingsPot !== undefined
          ? snapshot.primaryCashSavingsPot * snapScale
          : cashPri * priCashSavRatio);

        const giaPart = isCouple ? (snapshot.partnerGiaPot !== undefined
          ? snapshot.partnerGiaPot * snapScale
          : cashPart * partGiaRatio) : 0;
        const cashSavPart = isCouple ? (snapshot.partnerCashSavingsPot !== undefined
          ? snapshot.partnerCashSavingsPot * snapScale
          : cashPart * partCashSavRatio) : 0;

        const pbPri = (snapshot.primaryPremiumBondsPot ?? 0) * snapScale;
        const pbPart = isCouple ? (snapshot.partnerPremiumBondsPot ?? 0) * snapScale : 0;

        const giltPri = (snapshot.primaryGiltLadderPot !== undefined
          ? snapshot.primaryGiltLadderPot
          : (!isCouple ? (snapshot.giltLadderPot || 0) : (snapshot.giltLadderPot || 0) - (snapshot.partnerGiltLadderPot || 0))) * snapScale;
        const giltPart = isCouple ? (snapshot.partnerGiltLadderPot || 0) * snapScale : 0;

        const potRows = [
          { name: 'Workplace Pension', primary: wpPri, partner: wpPart, total: wpPri + wpPart },
          { name: 'SIPP / Personal Pension', primary: sippPri, partner: sippPart, total: sippPri + sippPart },
          { name: 'Stocks & Shares ISA', primary: ssIsaPri, partner: ssIsaPart, total: ssIsaPri + ssIsaPart },
          { name: 'Cash ISA', primary: cashIsaPri, partner: cashIsaPart, total: cashIsaPri + cashIsaPart },
          { name: 'Lifetime ISA (LISA)', primary: lisaPri, partner: lisaPart, total: lisaPri + lisaPart },
          { name: 'General Investment Account (GIA)', primary: giaPri, partner: giaPart, total: giaPri + giaPart },
          { name: 'Cash Savings & Emergency Fund', primary: cashSavPri, partner: cashSavPart, total: cashSavPri + cashSavPart },
          { name: 'NS&I Premium Bonds (Tax-Free)', primary: pbPri, partner: pbPart, total: pbPri + pbPart },
          { name: 'UK Gilt Ladder', primary: giltPri, partner: giltPart, total: giltPri + giltPart },
        ];

        let totPri = 0;
        let totPart = 0;

        potRows.filter((row) => Math.round(row.primary) > 0 || Math.round(row.partner) > 0 || Math.round(row.total) > 0).forEach((row, idx) => {
          totPri += row.primary;
          totPart += row.partner;
          if (idx % 2 === 1) {
            doc.setFillColor(slateLight[0], slateLight[1], slateLight[2]);
            doc.rect(14, tableY, 182, 4.5, 'F');
          }
          doc.text(row.name, 18, tableY + 3.2);
          doc.text(`£${Math.round(row.primary).toLocaleString()}`, 114, tableY + 3.2, { align: 'right' });
          doc.text(profile.isCouplePlanning ? `£${Math.round(row.partner).toLocaleString()}` : '—', 154, tableY + 3.2, { align: 'right' });
          doc.text(`£${Math.round(row.total).toLocaleString()}`, 192, tableY + 3.2, { align: 'right' });
          tableY += 4.5;
        });

        // Total Row
        doc.setFillColor(241, 245, 249);
        doc.rect(14, tableY, 182, 5.2, 'F');
        doc.setFont('helvetica', 'bold');
        doc.setTextColor(slateDark[0], slateDark[1], slateDark[2]);
        doc.text('TOTAL ASSETS', 18, tableY + 3.8);
        doc.text(`£${Math.round(totPri).toLocaleString()}`, 114, tableY + 3.8, { align: 'right' });
        doc.text(profile.isCouplePlanning ? `£${Math.round(totPart).toLocaleString()}` : '—', 154, tableY + 3.8, { align: 'right' });
        doc.text(`£${Math.round((snapshot.totalPot || 0) * snapScale).toLocaleString()}`, 192, tableY + 3.8, { align: 'right' });

        let endTableY = tableY + 11;
        if (sectionNum === 5 && Math.round(giltPri + giltPart) > 0 && profile.giltLadderConfig?.enabled) {
          const gConfS5 = profile.giltLadderConfig;
          const gPurAgeS5 = gConfS5.purchaseAge ?? gConfS5.startAge ?? targetAge;
          const gSumS5 = calculateGiltLadder(gConfS5, profile, sanitizePots(pots, DEFAULT_POTS));
          const maturedCountS5 = gSumS5.rungs.filter((_r, idx) => (gPurAgeS5 + idx + 1) <= snapshot.age).length;
          const remCountS5 = Math.max(0, gSumS5.rungs.length - maturedCountS5);
          const s5BasisTag = profile.adjustForInflation !== false ? "Today's £ Real" : 'Nominal £';
          const upfCostS5 = Math.round(gSumS5.totalUpfrontCost || 0);
          const totPayS5 = Math.round(gSumS5.totalPayoutDelivered ?? gSumS5.totalGuaranteedPayout ?? 0);
          const giltNoteS5 = `Gilt Ladder Reconciliation: £${Math.round(giltPri + giltPart).toLocaleString()} (${s5BasisTag}) reflects ${remCountS5} unmatured rung(s) remaining at end of Age ${snapshot.age}${maturedCountS5 > 0 ? ` after ${maturedCountS5} rung(s) matured to fund early spending` : ''} (Sec. 11 purchase cost: £${upfCostS5.toLocaleString()} @ Age ${gPurAgeS5}; total payout: £${totPayS5.toLocaleString()}). Sec. 15c liquid runway combines Cash + Cash ISA + Unmatured Gilts.`;
          doc.setFont('helvetica', 'italic');
          doc.setFontSize(6.2);
          doc.setTextColor(100, 116, 139);
          const giltNoteLines: string[] = doc.splitTextToSize(giltNoteS5, 182);
          doc.text(giltNoteLines, 14, tableY + 8.5);
          endTableY = tableY + 8.5 + giltNoteLines.length * 3.0 + 3.5;
        }

        return endTableY;
      };

      // SECTION 5: PROJECTED INVESTMENT POT ASSETS BREAKDOWN AT TARGET RETIREMENT AGE
      p2Y = drawAssetBreakdownTable(5, `Projected Investment Pot Assets Breakdown at Target Retirement Age (Age ${targetAge})`, retirementYear, p2Y);

      // SECTION 6: PROJECTED INVESTMENT POT ASSETS BREAKDOWN AT PRIVATE PENSION ACCESS AGE
      p2Y = drawAssetBreakdownTable(6, `Projected Investment Pot Assets Breakdown at Private Pension Access Age (Age ${primaryAccessAge})`, privateAccessYear, p2Y);

      // SECTION 6a: POTENTIAL TAX-FREE LUMP SUM (PCLS & LSA ALLOWANCE) ANALYSIS
      const isCoupleForPcls = Boolean(profile.isCouplePlanning || profile.maritalStatus === 'couple');
      const boxH = isCoupleForPcls ? 44 : 26;

      if (p2Y + boxH > 275) {
        doc.addPage();
        curPageNum++;
        renderPageHeader('Projected Asset Breakdowns at Key Milestones', curPageNum);
        p2Y = 24;
      }

      const formatPclsTargetPot = (pot?: string, splits?: LumpSumSplit[]) => {
        if (pot === 'split' && splits && splits.length > 0) {
          const splitDescs = splits.map((s) => {
            const pLabel = s.pot === 'stocks_and_shares_isa' ? 'S&S ISA'
              : s.pot === 'cash_isa' ? 'Cash ISA'
              : s.pot === 'partner_stocks_and_shares_isa' ? 'Partner S&S ISA'
              : s.pot === 'partner_cash_isa' ? 'Partner Cash ISA'
              : s.pot === 'cash_savings' ? 'Cash'
              : s.pot === 'premium_bonds' ? 'Premium Bonds'
              : s.pot === 'gia' ? 'GIA'
              : 'Spend/Debt';
            return s.mode === 'percentage' ? `${pLabel} ${s.value}%` : `${pLabel} £${Math.round(s.value).toLocaleString()}`;
          });
          return `Split: ${splitDescs.join(', ')}`;
        }
        if (pot === 'reinvest_isa' || pot === 'stocks_and_shares_isa') return 'Reinvest S&S ISA';
        if (pot === 'cash_isa') return 'Reinvest Cash ISA';
        if (pot === 'cash_savings' || pot === 'cash') return 'Cash Savings Reserve';
        if (pot === 'premium_bonds') return 'NS&I Premium Bonds (Tax-Free £50k Cap)';
        if (pot === 'clear_mortgage') return 'Clear Mortgage';
        if (pot === 'spend_clear_debt') return 'Spend / Clear Debt';
        if (pot === 'lifestyle_spend' || pot === 'lifestyle') return 'Lifestyle Expenditure';
        return 'Reinvest into ISA';
      };

      const formatCrystModeLabel6a = (mode?: string, takeAtStart?: boolean) => {
        if (mode === 'phased_tranches') return 'Phased Crystallisation (Split-Pot)';
        if (mode === 'upfront' || (!mode && takeAtStart)) return 'Upfront PCLS';
        return 'UFPLS Drip-Feed';
      };

      const lsaAuditPdf = buildLsaAudit(profile, pots, projections || []);
      const primaryTakeAgePcls = lsaAuditPdf.primary.takeAge;
      const primaryPensionAtTakePcls = lsaAuditPdf.primary.pensionAtTake;
      const primaryMaxPcls = lsaAuditPdf.primary.pcls;
      const primaryCrystMode = formatCrystModeLabel6a(profile.crystallisationMode, profile.takeLumpSumAtStart);
      const primaryDestStr = formatPclsTargetPot(profile.lumpSumTargetPot, profile.lumpSumSplits);

      const partnerTakeAgePcls = lsaAuditPdf.partner?.takeAge ?? primaryTakeAgePcls;
      const partnerAgeDelta = (profile.partnerCurrentAge ?? currentAge) - currentAge;
      const partnerPensionAtTakePcls = lsaAuditPdf.partner?.pensionAtTake ?? 0;
      const partnerMaxPcls = lsaAuditPdf.partner?.pcls ?? { maxTaxFreeCash: 0, maxDcPcls: 0, dbLumpSum: 0, remainingLsaForDc: 268275, lsaLimit: 268275, pclsPercent: 25, isCappedByLsa: false };
      const partnerCrystMode = formatCrystModeLabel6a(
        profile.partnerCrystallisationMode || profile.crystallisationMode,
        profile.partnerTakeLumpSumAtStart ?? profile.takeLumpSumAtStart
      );
      const partnerDestStr = formatPclsTargetPot(profile.partnerLumpSumTargetPot || profile.lumpSumTargetPot, profile.partnerLumpSumSplits || profile.lumpSumSplits);

      doc.setFillColor(254, 243, 199);
      doc.roundedRect(14, p2Y, 182, boxH, 3, 3, 'F');
      doc.setDrawColor(245, 158, 11);
      doc.roundedRect(14, p2Y, 182, boxH, 3, 3, 'D');

      doc.setTextColor(146, 64, 14);
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(8.5);
      recordTocPage('s6a');
      doc.text('6a. Potential Tax-Free Lump Sum (PCLS & LSA Allowance) Analysis', 18, p2Y + 5);

      if (isCoupleForPcls) {
        // Dual column sub-cards
        const colW = 85;
        const subBoxH = 24.5;
        const subY = p2Y + 7;

        // Primary Column Box
        doc.setFillColor(255, 255, 255);
        doc.roundedRect(18, subY, colW, subBoxH, 2, 2, 'F');
        doc.setDrawColor(251, 191, 36);
        doc.roundedRect(18, subY, colW, subBoxH, 2, 2, 'D');

        doc.setFontSize(7.5);
        doc.setFont('helvetica', 'bold');
        doc.setTextColor(30, 41, 59);
        doc.text(`Primary: ${profile.name || 'Primary'} (Age ${primaryTakeAgePcls})`, 21, subY + 4.5);

        const priCpiAtTake = Math.pow(1 + ((profile.expectedInflationRate ?? 2.5) / 100), Math.max(0, primaryTakeAgePcls - currentAge));
        const priPotRealAtTake = Math.round(primaryPensionAtTakePcls / Math.max(1, priCpiAtTake));
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(6.2);
        doc.setTextColor(71, 85, 105);
        doc.text(`• Pot @ Age ${primaryTakeAgePcls}: £${Math.round(primaryPensionAtTakePcls).toLocaleString()} Nom. (£${priPotRealAtTake.toLocaleString()} Real)`, 21, subY + 8.5);
        doc.setFontSize(6.5);
        doc.text(`• Strategy: ${primaryCrystMode} (${primaryMaxPcls.pclsPercent}%)`, 21, subY + 12.5);

        doc.setFont('helvetica', 'bold');
        doc.setTextColor(13, 148, 136);
        const priHasDbLump = (primaryMaxPcls.dbLumpSum || 0) > 0;
        const priMaxCashLabel = priHasDbLump
          ? `• Max DC PCLS: £${Math.round(primaryMaxPcls.maxDcPcls).toLocaleString()} (+ £${Math.round(primaryMaxPcls.dbLumpSum / 1000)}k DB)`
          : `• Max Tax-Free Cash: £${Math.round(primaryMaxPcls.maxTaxFreeCash).toLocaleString()}`;
        doc.text(priMaxCashLabel, 21, subY + 16.5);

        doc.setFont('helvetica', 'normal');
        doc.setTextColor(71, 85, 105);
        const execPriCrystRows6a = (projections || []).filter((p) => (p.primaryCrystallisedThisYear || 0) > 10);
        const latestPriDbLumpAge6a = (profile.dbPensions || [])
          .filter((db) => db.enabled !== false && (db.owner || 'primary') !== 'partner' && (db.taxFreeLumpSum || 0) > 0)
          .reduce((maxA, db) => Math.max(maxA, db.startAge || 0), 0);
        const lastPriCryst6a = execPriCrystRows6a[execPriCrystRows6a.length - 1];
        const priLsaEvalAge6a = lastPriCryst6a ? Math.max(lastPriCryst6a.age, latestPriDbLumpAge6a) : 0;
        const priLsaEvalRow6a = priLsaEvalAge6a > 0
          ? ((projections || []).find((p) => p.age === priLsaEvalAge6a) ?? lastPriCryst6a)
          : lastPriCryst6a;
        const priUnusedLsaHeadroom6a =
          lsaAuditPdf.primary.isPhased && priLsaEvalRow6a?.primaryLsaRemaining !== undefined
            ? Math.max(0, Math.round(priLsaEvalRow6a.primaryLsaRemaining))
            : lsaAuditPdf.primary.remainingUnusedHeadroom;
        const priUnusedSuffix = lsaAuditPdf.primary.isPhased
          ? ` | Unused: £${(priUnusedLsaHeadroom6a / 1000).toFixed(1)}k`
          : '';
        const priLsaCapText = priHasDbLump
          ? `• DC LSA Cap: £${(primaryMaxPcls.remainingLsaForDc / 1000).toFixed(1)}k (£${(primaryMaxPcls.lsaLimit / 1000).toFixed(1)}k - £${Math.round(primaryMaxPcls.dbLumpSum / 1000)}k DB)${priUnusedSuffix}`
          : (primaryMaxPcls.isCappedByLsa
              ? `• LSA: Capped at £${(primaryMaxPcls.lsaLimit / 1000).toFixed(1)}k${priUnusedSuffix}`
              : `• LSA Cap: £${(primaryMaxPcls.lsaLimit / 1000).toFixed(1)}k (Uncapped)${priUnusedSuffix}`);
        doc.text(priLsaCapText, 21, subY + 20.5);

        // Partner Column Box
        const partColX = 18 + colW + 4;
        doc.setFillColor(255, 255, 255);
        doc.roundedRect(partColX, subY, colW, subBoxH, 2, 2, 'F');
        doc.setDrawColor(251, 191, 36);
        doc.roundedRect(partColX, subY, colW, subBoxH, 2, 2, 'D');

        doc.setFontSize(7.5);
        doc.setFont('helvetica', 'bold');
        doc.setTextColor(30, 41, 59);
        const partnerTakePrimaryAge = partnerTakeAgePcls - partnerAgeDelta;
        const partnerTakeLabel = partnerAgeDelta !== 0
          ? `Partner: ${profile.partnerName || 'Partner'} (Age ${partnerTakeAgePcls} / ${profile.name || 'Primary'} ${partnerTakePrimaryAge})`
          : `Partner: ${profile.partnerName || 'Partner'} (Age ${partnerTakeAgePcls})`;
        doc.text(partnerTakeLabel, partColX + 3, subY + 4.5);

        const partCpiAtTake = Math.pow(1 + ((profile.expectedInflationRate ?? 2.5) / 100), Math.max(0, partnerTakePrimaryAge - currentAge));
        const partPotRealAtTake = Math.round(partnerPensionAtTakePcls / Math.max(1, partCpiAtTake));
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(6.2);
        doc.setTextColor(71, 85, 105);
        doc.text(`• Pot @ Age ${partnerTakeAgePcls}: £${Math.round(partnerPensionAtTakePcls).toLocaleString()} Nom. (£${partPotRealAtTake.toLocaleString()} Real)`, partColX + 3, subY + 8.5);
        doc.setFontSize(6.5);
        doc.text(`• Strategy: ${partnerCrystMode} (${partnerMaxPcls.pclsPercent}%)`, partColX + 3, subY + 12.5);

        doc.setFont('helvetica', 'bold');
        doc.setTextColor(13, 148, 136);
        doc.text(`• Max Tax-Free Cash: £${Math.round(partnerMaxPcls.maxTaxFreeCash).toLocaleString()}`, partColX + 3, subY + 16.5);

        doc.setFont('helvetica', 'normal');
        doc.setTextColor(71, 85, 105);
        const partLsaCapText = partnerMaxPcls.isCappedByLsa
          ? `• LSA: Capped at £${(partnerMaxPcls.lsaLimit / 1000).toFixed(1)}k`
          : `• LSA Cap: £${(partnerMaxPcls.lsaLimit / 1000).toFixed(1)}k (Uncapped)`;
        doc.text(partLsaCapText, partColX + 3, subY + 20.5);

        // Household Strip at bottom of box
        const combY = p2Y + 33.5;
        doc.setFillColor(254, 240, 138);
        doc.roundedRect(18, combY, 174, 6.5, 1, 1, 'F');
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(7);
        doc.setTextColor(4, 120, 87);
        const execPriCrystSum = (projections || []).reduce((s, p) => s + Math.round((p.primaryCrystallisedThisYear || 0) * ((profile.pclsLumpSumPercent ?? 25) / 100)), 0);
        const priDbLumpSumSec6 = (profile.dbPensions || [])
          .filter((db) => db.enabled !== false && (db.owner || 'primary') !== 'partner')
          .reduce((s, db) => s + (db.taxFreeLumpSum || 0), 0);
        const execPriTotalTaxFree = execPriCrystSum > 0
          ? Math.min(primaryMaxPcls.lsaLimit, execPriCrystSum + priDbLumpSumSec6)
          : Math.round(primaryMaxPcls.maxTaxFreeCash);
        const partProjMaxTaxFree = Math.round(partnerMaxPcls.maxTaxFreeCash);
        const totalLsa = primaryMaxPcls.lsaLimit + partnerMaxPcls.lsaLimit;
        doc.setFontSize(6.4);
        doc.text(
          execPriCrystSum > 0
            ? `• Executed ${primaryName} PCLS+DB: £${execPriTotalTaxFree.toLocaleString()} | ${partnerName} Proj. Max Entitlement: £${partProjMaxTaxFree.toLocaleString()} | Combined LSA: £${totalLsa.toLocaleString()}`
            : `• Household Potential Max Tax-Free Cash: £${Math.round(primaryMaxPcls.maxTaxFreeCash + partnerMaxPcls.maxTaxFreeCash).toLocaleString()} | Combined LSA Cap: £${totalLsa.toLocaleString()}`,
          21,
          combY + 4.2
        );

      } else {
        // Single member full width
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(7.5);
        doc.setTextColor(51, 65, 85);
        const priPclsStr = `• Primary Member (@ Age ${primaryTakeAgePcls}): Projected Pension Pot £${Math.round(primaryPensionAtTakePcls).toLocaleString()} | Max Tax-Free Cash: £${Math.round(primaryMaxPcls.maxTaxFreeCash).toLocaleString()} ${primaryMaxPcls.isCappedByLsa ? `(Capped by £${(primaryMaxPcls.lsaLimit / 1000).toFixed(1)}k LSA)` : `(${primaryMaxPcls.pclsPercent}% Uncapped)`}`;
        doc.text(priPclsStr, 18, p2Y + 10);

        doc.setFontSize(7);
        doc.text(`• Strategy Mode: ${primaryCrystMode} | Destination: ${primaryDestStr}`, 18, p2Y + 15);

        doc.setFont('helvetica', 'bold');
        doc.setTextColor(4, 120, 87);
        doc.text(`• Total Liquid Tax-Free Capital Available: £${Math.round(primaryMaxPcls.maxTaxFreeCash).toLocaleString()} (Personal LSA Allowance: £${primaryMaxPcls.lsaLimit.toLocaleString()})`, 18, p2Y + 20.5);
      }

      p2Y += boxH + 1.5;
      // Complete Valuation Bridge (links Sec. 6a Opening Pre-PCLS Nominal/Real, Sec. 10 Tranche + Net Growth, and Sec. 6 End-of-Year Balance Sheet)
      const priTakeIdxRec = (projections || []).findIndex((p) => p.age === primaryTakeAgePcls);
      const priTakeRowRec = priTakeIdxRec >= 0 ? projections[priTakeIdxRec] : undefined;
      const priPrevRowRec = priTakeIdxRec > 0 ? projections[priTakeIdxRec - 1] : undefined;
      if (priTakeRowRec && primaryPensionAtTakePcls > 0) {
        const recCpi = Math.pow(1 + ((profile.expectedInflationRate ?? 2.5) / 100), Math.max(0, primaryTakeAgePcls - currentAge));
        const openNom = Math.round(primaryPensionAtTakePcls);
        const openReal = Math.round(openNom / Math.max(1, recCpi));
        const prevCrystNom = Math.round(priPrevRowRec?.primaryCrystallisedPot || 0);
        const pclsOutNom = Math.round((priTakeRowRec.primaryCrystallisedThisYear || 0) * ((profile.pclsLumpSumPercent ?? 25) / 100));
        const taxableDrawNom = Math.max(0, Math.round((priTakeRowRec.primaryPensionDrawdown || 0) - pclsOutNom));
        const endNom = Math.round(priTakeRowRec.primaryPensionPot || 0);
        const endReal = Math.round(endNom / Math.max(1, recCpi));
        const netGrowthNom = endNom - openNom + pclsOutNom + taxableDrawNom;
        const growthSign = netGrowthNom >= 0 ? '+' : '-';
        doc.setFont('helvetica', 'italic');
        doc.setFontSize(5.3);
        doc.setTextColor(71, 85, 105);
        doc.text(
          `${primaryName} Age ${primaryTakeAgePcls} (${priTakeRowRec.year}) Valuation Bridge: Opening Pre-PCLS £${openNom.toLocaleString()} Nom. (£${openReal.toLocaleString()} Real; Prior Cryst. £${prevCrystNom.toLocaleString()}, Contribs £0)`,
          14,
          p2Y + 2.0
        );
        doc.text(
          `  ${growthSign} Net Growth £${Math.abs(netGrowthNom).toLocaleString()} - PCLS to ISA/Cash £${pclsOutNom.toLocaleString()} - Taxable Draw £${taxableDrawNom.toLocaleString()} = End-of-Yr (Sec. 6) £${endNom.toLocaleString()} Nom. (£${endReal.toLocaleString()} Real).`,
          14,
          p2Y + 4.8
        );
        p2Y += 7.2;
      } else {
        p2Y += 4.5;
      }

      // SECTION 7: PROJECTED INVESTMENT POT ASSETS BREAKDOWN AT STATE PENSION ACCESS AGE
      p2Y = drawAssetBreakdownTable(7, `Projected Investment Pot Assets Breakdown at State Pension Access Age (Age ${primarySpaAge})`, statePensionYear, p2Y);

      // SECTION 8: INVESTMENT RETURNS & MACROECONOMIC GROWTH ASSUMPTIONS (uses weighted TER & net returns computed above for Section 2 & 8a parity)
      p2Y += 10;
      if (p2Y > 195) {
        doc.addPage();
        curPageNum++;
        renderPageHeader('Investment Returns, Fees & Macro Assumptions', curPageNum);
        p2Y = 24;
      }

      // Exact Fisher real return conversion: ((1 + nominal_net) / (1 + inflation)) - 1
      const realPre = (((1 + effMacroPreNet / 100) / (1 + macroInf / 100) - 1) * 100).toFixed(2);
      const realPost = (((1 + effMacroPostNet / 100) / (1 + macroInf / 100) - 1) * 100).toFixed(2);
      const feeSuffixPre = profile.investmentFees?.enabled ? ` (${effMacroPreNet.toFixed(2)}% net)` : '';
      const feeSuffixPost = profile.investmentFees?.enabled ? ` (${effMacroPostNet.toFixed(2)}% net)` : '';

      doc.setFillColor(248, 250, 252);
      doc.roundedRect(14, p2Y, 182, 23, 3, 3, 'F');
      doc.setDrawColor(226, 232, 240);
      doc.roundedRect(14, p2Y, 182, 23, 3, 3, 'D');

      doc.setTextColor(slateDark[0], slateDark[1], slateDark[2]);
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(9.5);
      recordTocPage('s8');
      doc.text(`8. Investment Returns & Macroeconomic Growth Assumptions${profile.assetAllocationSplit?.enabled ? ' (Asset Allocation Split)' : ''}`, 18, p2Y + 6.5);

      doc.setFont('helvetica', 'normal');
      doc.setFontSize(7.5);
      doc.setTextColor(51, 65, 85);

      doc.setFont('helvetica', 'bold');
      doc.text('Pre-Retirement Return:', 18, p2Y + 13);
      doc.setFont('helvetica', 'normal');
      doc.text(`${macroPre.toFixed(2)}%${feeSuffixPre} (+${realPre}% real)`, 56, p2Y + 13);

      doc.setFont('helvetica', 'bold');
      doc.text('Post-Retirement Return:', 18, p2Y + 18.5);
      doc.setFont('helvetica', 'normal');
      doc.text(`${macroPost.toFixed(2)}%${feeSuffixPost} (+${realPost}% real)`, 56, p2Y + 18.5);

      doc.setFont('helvetica', 'bold');
      doc.text('Expected Annual Inflation:', 112, p2Y + 13);
      doc.setFont('helvetica', 'normal');
      doc.text(`${macroInf}% p.a. CPI`, 154, p2Y + 13);

      doc.setFont('helvetica', 'bold');
      doc.text('Spending & Pension Indexing:', 112, p2Y + 18.5);
      doc.setFont('helvetica', 'normal');
      doc.text(`CPI Indexed @ ${macroInf}%/yr`, 154, p2Y + 18.5);

      p2Y += 26;

      // SECTION 8a: INVESTMENT, PLATFORM & ADVISER FEES & LIFETIME FEE DRAG ANALYSIS (uses feePots & weightedAvgFeePercent computed above)

      // Estimate 30-year compounded fee drag impact
      const rPre = (macroPre / 100);
      const rNet = Math.max(0, rPre - (weightedAvgFeePercent / 100));
      const yearsDrag = Math.min(40, Math.max(15, horizonAge - currentAge));
      const compGrossMult = Math.pow(1 + rPre, yearsDrag);
      const compNetMult = Math.pow(1 + rNet, yearsDrag);
      const estimatedCompoundedDragPounds = Math.round(totalFeeInvestedPots * Math.max(0, compGrossMult - compNetMult));

      // Calculate baseline (0% fees) and active projections trajectory for the visual chart
      const baselineProfile: UserProfile = {
        ...profile,
        investmentFees: {
          ...feeConfig,
          enabled: false,
        },
      };
      const baselineProjs = generateProjections(baselineProfile, pots);
      const activeProjs = isFeeEnabled ? (projections && projections.length > 0 ? projections : generateProjections(profile, pots)) : baselineProjs;

      const feeTrajectory = (activeProjs || []).map((p, idx) => {
        const baseP = baselineProjs[idx] || p;
        const grossPot = Math.max(0, Math.round(baseP.totalPot || 0));
        const netPot = Math.max(0, Math.round(p.totalPot || 0));
        const dragGap = Math.max(0, grossPot - netPot);
        const annualFee = Math.max(0, Math.round(p.estimatedInvestmentFees || 0));
        return {
          age: p.age,
          grossPot,
          netPot,
          dragGap,
          annualFee,
        };
      });

      const retPoint = feeTrajectory.find((t) => t.age === targetAge) || feeTrajectory[0];
      const endPoint = feeTrajectory[feeTrajectory.length - 1] || retPoint;
      const cumulativeFeesPaid = feeTrajectory.reduce((sum, t) => sum + t.annualFee, 0);

      const terminalGross = endPoint?.grossPot || 0;
      const terminalNet = endPoint?.netPot || 0;
      const terminalDragPounds = Math.max(0, terminalGross - terminalNet);
      const terminalDragPct = terminalGross > 0 ? (terminalDragPounds / terminalGross) * 100 : 0;

      const retirementGross = retPoint?.grossPot || 0;
      const retirementNet = retPoint?.netPot || 0;
      const retirementDragPounds = Math.max(0, retirementGross - retirementNet);
      const retirementDragPct = retirementGross > 0 ? (retirementDragPounds / retirementGross) * 100 : 0;

      const feeTableBoxH = 22 + (Math.max(1, feePots.length) * 4.8) + 9;
      const feeChartH = 58;
      const totalSection8aH = feeTableBoxH + feeChartH + 4;

      if (p2Y + totalSection8aH > 275) {
        doc.addPage();
        curPageNum++;
        renderPageHeader('Investment Returns, Fees & Macro Assumptions', curPageNum);
        p2Y = 24;
      }

      doc.setFillColor(248, 250, 252);
      doc.roundedRect(14, p2Y, 182, feeTableBoxH, 2.5, 2.5, 'F');
      doc.setDrawColor(226, 232, 240);
      doc.roundedRect(14, p2Y, 182, feeTableBoxH, 2.5, 2.5, 'D');

      // Title & Status
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(9.5);
      doc.setTextColor(slateDark[0], slateDark[1], slateDark[2]);
      doc.text('8a. Investment, Platform & Ongoing Adviser Fees Drag Analysis', 18, p2Y + 6.5);

      // Status pill
      const feePillBg = isFeeEnabled ? [240, 253, 244] : [241, 245, 249];
      const feePillBorder = isFeeEnabled ? [187, 247, 208] : [203, 213, 225];
      const feePillText = isFeeEnabled ? [22, 101, 52] : [100, 116, 139];
      const feeStatusLabel = isFeeEnabled
        ? (isPerPotFees ? 'Active (Granular Per-Pot Overrides)' : 'Active (Global Fee Drag Applied)')
        : 'Inactive (0.00% Baseline Model)';

      doc.setFillColor(feePillBg[0], feePillBg[1], feePillBg[2]);
      doc.roundedRect(130, p2Y + 2.5, 62, 5, 1, 1, 'F');
      doc.setDrawColor(feePillBorder[0], feePillBorder[1], feePillBorder[2]);
      doc.roundedRect(130, p2Y + 2.5, 62, 5, 1, 1, 'D');
      doc.setFontSize(6.2);
      doc.setTextColor(feePillText[0], feePillText[1], feePillText[2]);
      doc.text(feeStatusLabel, 132, p2Y + 5.8);

      // Fee Global Rates KPI Strip
      let fBoxY = p2Y + 8.5;
      doc.setFillColor(255, 255, 255);
      doc.roundedRect(18, fBoxY, 174, 7.5, 1.5, 1.5, 'F');
      doc.setDrawColor(226, 232, 240);
      doc.roundedRect(18, fBoxY, 174, 7.5, 1.5, 1.5, 'D');

      doc.setFontSize(6.8);
      doc.setFont('helvetica', 'normal');
      doc.setTextColor(51, 65, 85);
      doc.text(`Platform Fee: ${globalPlatformFee.toFixed(2)}%`, 21, fBoxY + 4.8);
      doc.text(`Fund OCF / AMC: ${globalFundFee.toFixed(2)}%`, 58, fBoxY + 4.8);
      doc.text(`Adviser Fee: ${globalAdvisorFee.toFixed(2)}%`, 100, fBoxY + 4.8);
      doc.setFont('helvetica', 'bold');
      doc.setTextColor(185, 28, 28);
      doc.text(`Total Baseline TER: ${globalTotalFee.toFixed(2)}% p.a.`, 138, fBoxY + 4.8);

      // Pot-by-Pot Fee Table
      fBoxY += 9.5;
      doc.setFillColor(30, 41, 59);
      doc.rect(18, fBoxY, 174, 5, 'F');
      doc.setTextColor(255, 255, 255);
      doc.setFontSize(6.8);
      doc.setFont('helvetica', 'bold');
      doc.text('Pot / Account Wrapper', 21, fBoxY + 3.5);
      doc.text('Member', 66, fBoxY + 3.5);
      doc.text('Platform %', 92, fBoxY + 3.5);
      doc.text('Fund %', 110, fBoxY + 3.5);
      doc.text('Adviser %', 126, fBoxY + 3.5);
      doc.text('Total Fee %', 144, fBoxY + 3.5);
      doc.text('Annual Drag (£/yr)', 166, fBoxY + 3.5);

      fBoxY += 5;
      doc.setFont('helvetica', 'normal');
      doc.setTextColor(51, 65, 85);
      doc.setFontSize(6.8);

      if (feePots.length === 0) {
        doc.text('No active investment pots configured.', 21, fBoxY + 3.5);
        fBoxY += 4.8;
      } else {
        feePots.forEach((pot, pIdx) => {
          if (pIdx % 2 === 1) {
            doc.setFillColor(241, 245, 249);
            doc.rect(18, fBoxY, 174, 4.8, 'F');
          }
          doc.text(pot.name, 21, fBoxY + 3.5);
          doc.text(pot.owner, 66, fBoxY + 3.5);
          doc.text(`${pot.platform.toFixed(2)}%`, 92, fBoxY + 3.5);
          doc.text(`${pot.fund.toFixed(2)}%`, 110, fBoxY + 3.5);
          doc.text(`${pot.advisor.toFixed(2)}%`, 126, fBoxY + 3.5);
          doc.setFont('helvetica', 'bold');
          doc.text(`${pot.total.toFixed(2)}%`, 144, fBoxY + 3.5);
          doc.setTextColor(185, 28, 28);
          doc.text(pot.dragPounds > 0 ? `£${pot.dragPounds.toLocaleString()}/yr` : '£0/yr', 166, fBoxY + 3.5);
          doc.setFont('helvetica', 'normal');
          doc.setTextColor(51, 65, 85);
          fBoxY += 4.8;
        });
      }

      // Summary Drag & Compound Impact Footnote — explicitly separate Direct Cash Fees Paid vs Foregone Compounding (Opportunity Cost)
      const totalWealthFeeImpact = Math.round(terminalDragPounds > 0 ? terminalDragPounds : estimatedCompoundedDragPounds);
      const foregoneCompoundingPounds = Math.max(0, totalWealthFeeImpact - Math.round(cumulativeFeesPaid));
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(6.6);
      doc.setTextColor(185, 28, 28);
      doc.text(`• Initial Annual Fee: £${totalAnnualFeeDragPounds.toLocaleString()}/yr (${weightedAvgFeePercent.toFixed(2)}% avg) | Direct Cash Fees Paid: £${Math.round(cumulativeFeesPaid).toLocaleString()} | Foregone Growth: ~£${foregoneCompoundingPounds.toLocaleString()}`, 18, fBoxY + 3.5);
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(6.0);
      doc.setTextColor(100, 116, 139);
      doc.text(`  Total Compounded Wealth Impact (~£${totalWealthFeeImpact.toLocaleString()} over ${yearsDrag}y) = Direct Cash Fees Paid + Opportunity Cost of Foregone Compounding (not cash paid to providers).`, 18, fBoxY + 7);

      // =========================================================================
      // VECTOR CHART: COMPOUNDED WEALTH TRAJECTORY (GROSS VS NET OF FEES)
      // =========================================================================
      let fChartY = p2Y + feeTableBoxH + 4;
      if (fChartY + feeChartH > 275) {
        doc.addPage();
        curPageNum++;
        renderPageHeader('Investment Returns, Fees & Macro Assumptions', curPageNum);
        fChartY = 24;
      }
      doc.setFillColor(248, 250, 252);
      doc.roundedRect(14, fChartY, 182, feeChartH, 2.5, 2.5, 'F');
      doc.setDrawColor(226, 232, 240);
      doc.roundedRect(14, fChartY, 182, feeChartH, 2.5, 2.5, 'D');

      // Chart Header
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(8.5);
      doc.setTextColor(slateDark[0], slateDark[1], slateDark[2]);
      doc.text('Visual Model: Compounded Wealth Trajectory (Gross 0.00% Baseline vs Net of All Fees)', 18, fChartY + 6);

      // Mini KPI badges strip inside chart
      const cKpiW = 56;
      const terminalKpi = terminalDragPounds > 0
        ? { label: 'Impact (Fees+Growth)', val: `-£${Math.round(terminalDragPounds).toLocaleString()} (-${terminalDragPct.toFixed(1)}%)`, col: [79, 70, 229] }
        : { label: 'Direct Fees Paid', val: `£${Math.round(cumulativeFeesPaid).toLocaleString()}`, col: [79, 70, 229] };
      const chartKpis = [
        { label: 'Initial Annual Drag', val: `£${totalAnnualFeeDragPounds.toLocaleString()}/yr`, col: [225, 29, 72] },
        { label: `Retirement Gap (Age ${targetAge})`, val: `-£${Math.round(retirementDragPounds).toLocaleString()} (-${retirementDragPct.toFixed(1)}%)`, col: [217, 119, 6] },
        terminalKpi,
      ];

      chartKpis.forEach((kp, i) => {
        const kx = 18 + i * (cKpiW + 3);
        doc.setFillColor(255, 255, 255);
        doc.roundedRect(kx, fChartY + 8, cKpiW, 6, 1, 1, 'F');
        doc.setDrawColor(226, 232, 240);
        doc.roundedRect(kx, fChartY + 8, cKpiW, 6, 1, 1, 'D');
        doc.setFontSize(5.2);
        doc.setFont('helvetica', 'bold');
        doc.setTextColor(100, 116, 139);
        doc.text(kp.label + ':', kx + 2, fChartY + 11.8);
        doc.setFontSize(6.2);
        doc.setTextColor(kp.col[0], kp.col[1], kp.col[2]);
        doc.text(kp.val, kx + 26, fChartY + 11.8);
      });

      // Chart Plotting Metrics
      const cLeft = 32;
      const cRight = 188;
      const cWidth = cRight - cLeft;
      const cTop = fChartY + 17;
      const cBottom = fChartY + 45;
      const cHeight = cBottom - cTop;

      const maxPotVal = Math.max(1, ...feeTrajectory.map((t) => Math.max(t.grossPot, t.netPot)));

      // Y-axis gridlines & scale labels
      doc.setDrawColor(226, 232, 240);
      doc.setFontSize(6);
      doc.setFont('helvetica', 'normal');
      doc.setTextColor(100, 116, 139);

      const fYSteps = [1.0, 0.66, 0.33, 0];
      fYSteps.forEach((sPct) => {
        const sy = cTop + (1 - sPct) * cHeight;
        doc.line(cLeft, sy, cRight, sy);
        const sVal = maxPotVal * sPct;
        const fmtVal = sVal >= 1000000 ? `£${(sVal / 1000000).toFixed(1)}M` : `£${Math.round(sVal / 1000)}k`;
        doc.text(fmtVal, 16, sy + 1.5);
      });

      // X-axis age progression mapping
      const minAge = feeTrajectory[0]?.age || currentAge;
      const maxAge = feeTrajectory[feeTrajectory.length - 1]?.age || horizonAge;
      const ageSpan = Math.max(1, maxAge - minAge);

      const getTrajectoryX = (age: number) => {
        const pct = Math.max(0, Math.min(1, (age - minAge) / ageSpan));
        return cLeft + pct * cWidth;
      };

      const getTrajectoryY = (val: number) => {
        const pct = Math.max(0, Math.min(1, val / maxPotVal));
        return cBottom - pct * cHeight;
      };

      // X-Axis Milestone Ticks (with collision guard so close ages don't overlap)
      const fMilestones = [minAge, profile.pensionAccessAge || 57, targetAge, profile.statePensionAge || 67, 75, maxAge];
      const uniqueFMilestones = Array.from(new Set(fMilestones)).filter((a) => a >= minAge && a <= maxAge).sort((a, b) => a - b);
      let lastFeeLabelX = -999;
      uniqueFMilestones.forEach((mAge) => {
        const tx = getTrajectoryX(mAge);
        doc.line(tx, cBottom, tx, cBottom + 1.8);
        if (tx - lastFeeLabelX >= 14 || mAge === maxAge) {
          doc.text(`Age ${mAge}`, tx - 4.5, cBottom + 4.5);
          lastFeeLabelX = tx;
        }
      });

      // Vertical dashed line for Retirement Age
      if (targetAge >= minAge && targetAge <= maxAge) {
        const retX = getTrajectoryX(targetAge);
        doc.setDrawColor(245, 158, 11);
        doc.setLineWidth(0.3);
        for (let dy = cTop; dy < cBottom; dy += 2.5) {
          doc.line(retX, dy, retX, Math.min(dy + 1.5, cBottom));
        }
        doc.setFontSize(5);
        doc.setTextColor(217, 119, 6);
        doc.setFont('helvetica', 'bold');
        doc.text(`Retirement (Age ${targetAge})`, retX - 9, cTop - 1.2);
      }

      // Draw Trajectory Curves & Shading
      if (feeTrajectory.length > 1) {
        // Draw Shaded Gap between Gross and Net
        doc.setFillColor(254, 226, 226); // Soft rose tint
        for (let i = 0; i < feeTrajectory.length - 1; i++) {
          const pt1 = feeTrajectory[i];
          const pt2 = feeTrajectory[i + 1];
          const x1 = getTrajectoryX(pt1.age);
          const x2 = getTrajectoryX(pt2.age);
          const yg1 = getTrajectoryY(pt1.grossPot);
          const yn1 = getTrajectoryY(pt1.netPot);
          const yg2 = getTrajectoryY(pt2.grossPot);
          const yn2 = getTrajectoryY(pt2.netPot);

          if (yn1 > yg1 || yn2 > yg2) {
            doc.triangle(x1, yg1, x2, yg2, x2, yn2, 'F');
            doc.triangle(x1, yg1, x2, yn2, x1, yn1, 'F');
          }
        }

        // Draw Gross Wealth Line (Emerald)
        doc.setDrawColor(16, 185, 129);
        doc.setLineWidth(0.65);
        for (let i = 0; i < feeTrajectory.length - 1; i++) {
          const pt1 = feeTrajectory[i];
          const pt2 = feeTrajectory[i + 1];
          doc.line(getTrajectoryX(pt1.age), getTrajectoryY(pt1.grossPot), getTrajectoryX(pt2.age), getTrajectoryY(pt2.grossPot));
        }

        // Draw Net Wealth Line (Indigo)
        doc.setDrawColor(79, 70, 229);
        doc.setLineWidth(0.85);
        for (let i = 0; i < feeTrajectory.length - 1; i++) {
          const pt1 = feeTrajectory[i];
          const pt2 = feeTrajectory[i + 1];
          doc.line(getTrajectoryX(pt1.age), getTrajectoryY(pt1.netPot), getTrajectoryX(pt2.age), getTrajectoryY(pt2.netPot));
        }

        // Milestone point circles
        [retPoint, endPoint].forEach((pt) => {
          if (pt) {
            const px = getTrajectoryX(pt.age);
            doc.setFillColor(16, 185, 129);
            doc.circle(px, getTrajectoryY(pt.grossPot), 0.7, 'F');
            doc.setFillColor(79, 70, 229);
            doc.circle(px, getTrajectoryY(pt.netPot), 0.7, 'F');
          }
        });
      }

      // Legend Strip at Bottom of Chart
      const lgY = fChartY + 51.5;
      doc.setFontSize(6.2);
      doc.setFont('helvetica', 'bold');

      // Gross legend
      doc.setDrawColor(16, 185, 129);
      doc.setLineWidth(0.8);
      doc.line(20, lgY + 1.2, 26, lgY + 1.2);
      doc.setFillColor(16, 185, 129);
      doc.circle(23, lgY + 1.2, 0.6, 'F');
      doc.setTextColor(16, 185, 129);
      doc.text('Gross Wealth (0.00% Fees Baseline)', 28, lgY + 2.2);

      // Net legend
      doc.setDrawColor(79, 70, 229);
      doc.setLineWidth(1.0);
      doc.line(82, lgY + 1.2, 88, lgY + 1.2);
      doc.setFillColor(79, 70, 229);
      doc.circle(85, lgY + 1.2, 0.6, 'F');
      doc.setTextColor(79, 70, 229);
      doc.text('Net Wealth (With Platform, Fund & Adviser Charges)', 90, lgY + 2.2);

      // Shaded Drag legend
      doc.setFillColor(254, 226, 226);
      doc.rect(156, lgY, 3.5, 2.5, 'F');
      doc.setDrawColor(225, 29, 72);
      doc.rect(156, lgY, 3.5, 2.5, 'D');
      doc.setTextColor(225, 29, 72);
      doc.text('Compounded Fee Drag Area', 161, lgY + 2.2);

      // Advance p2Y past the fee chart
      p2Y = fChartY + feeChartH;

      // =========================================================================
      // PAGE 5: SPENDING PHASES, RETIREMENT INCOME PRODUCTS & MILESTONES
      // =========================================================================
      curPageNum++;
      doc.addPage();
      renderPageHeader('Retirement Strategy & Milestone Schedule', curPageNum);

      let p3Y = 24;

      // SECTION 9: SPENDING PHASE PROFILE & TARGET INCOME AMOUNTS (MOVED ABOVE PRODUCT STRUCTURE!)
      doc.setTextColor(slateDark[0], slateDark[1], slateDark[2]);
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(10.5);
      recordTocPage('s9');
      doc.text('9. Spending Phase Profile & Target Income Amounts', 14, p3Y);

      p3Y += 5;
      const isMaxSpend = Boolean(profile.maximizedSpendConfig?.enabled);
      const maxConfig = profile.maximizedSpendConfig;
      const phases = isMaxSpend ? (maxConfig?.spendingPhases || profile.spendingPhases) : profile.spendingPhases;
      const hasCustomRanges = phases?.enabled && phases.customRanges && phases.customRanges.length > 0;
      const hasLegacyPhases = phases?.enabled && phases.goGoEndAge !== undefined;

      if (isMaxSpend) {
        const solvedIncome = maxConfig?.targetAnnualIncome || profile.targetRetirementIncomeAnnual || 0;
        const isReinvest = maxConfig?.reinvestExcessDrawdown;
        const actualTarget = maxConfig?.actualSpendingTargetAnnual || profile.actualSpendingTargetAnnual || 0;
        const destPot = (maxConfig?.reinvestDestinationPot || 'isa').toUpperCase();
        
        doc.setFillColor(245, 243, 255);
        doc.roundedRect(14, p3Y, 182, 10, 3, 3, 'F');
        doc.setDrawColor(196, 181, 253);
        doc.roundedRect(14, p3Y, 182, 10, 3, 3, 'D');
        doc.setTextColor(109, 40, 217);
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(8);
        const textStr = isReinvest
          ? `* MAX DRAWDOWN MODE ACTIVE: Max Drawdown: £${(solvedIncome || 0).toLocaleString()}/yr | Actual Spending Target: £${(actualTarget || 0).toLocaleString()}/yr (Surplus reinvested into ${destPot})`
          : `* MAXIMIZED SPEND SOLVER MODE ACTIVE: Solved Sustainable Income Target: £${(solvedIncome || 0).toLocaleString()}/yr (£${Math.round((solvedIncome || 0) / 12).toLocaleString()}/mo)`;
        doc.text(textStr, 18, p3Y + 6.5);
        p3Y += 13;
      }

      if (hasCustomRanges) {
        doc.setFillColor(30, 41, 59);
        doc.rect(14, p3Y, 182, 6.5, 'F');
        doc.setTextColor(255, 255, 255);
        doc.setFontSize(8);
        doc.setFont('helvetica', 'bold');
        doc.text('Phase Name / Range', 18, p3Y + 4.5);
        doc.text('Start Age', 75, p3Y + 4.5);
        doc.text('End Age', 105, p3Y + 4.5);
        doc.text('Annual Target (£/yr)', 135, p3Y + 4.5);
        doc.text('Monthly (£/mo)', 165, p3Y + 4.5);

        p3Y += 6.5;
        doc.setFont('helvetica', 'normal');
        doc.setTextColor(51, 65, 85);
        doc.setFontSize(8);

        phases.customRanges!.forEach((r, idx) => {
          if (idx % 2 === 1) {
            doc.setFillColor(slateLight[0], slateLight[1], slateLight[2]);
            doc.rect(14, p3Y, 182, 5.5, 'F');
          }
          doc.text(r.name || `Phase #${idx + 1}`, 18, p3Y + 4);
          doc.text(`Age ${r.startAge}`, 75, p3Y + 4);
          doc.text(r.endAge ? `Age ${r.endAge}` : 'Ongoing', 105, p3Y + 4);
          doc.text(`£${(r.annualTargetIncome || 0).toLocaleString()}`, 135, p3Y + 4);
          doc.text(`£${Math.round((r.annualTargetIncome || 0) / 12).toLocaleString()}`, 165, p3Y + 4);
          p3Y += 5.5;
        });
        p3Y += 6;
      } else if (hasLegacyPhases) {
        doc.setFillColor(slateLight[0], slateLight[1], slateLight[2]);
        doc.roundedRect(14, p3Y, 182, 26, 3, 3, 'F');
        doc.setDrawColor(226, 232, 240);
        doc.roundedRect(14, p3Y, 182, 26, 3, 3, 'D');

        doc.setFont('helvetica', 'normal');
        doc.setFontSize(8.5);
        doc.setTextColor(51, 65, 85);

        doc.text(`- Go-Go Active Phase: Age ${targetAge} to Age ${phases.goGoEndAge} @ £${(phases.goGoIncomeAnnual || 0).toLocaleString()}/yr (£${Math.round((phases.goGoIncomeAnnual || 0) / 12).toLocaleString()}/mo)`, 18, p3Y + 7);
        doc.text(`- Slow-Go Transition Phase: Age ${(phases.goGoEndAge || targetAge) + 1} to Age ${phases.slowGoEndAge} @ £${(phases.slowGoIncomeAnnual || 0).toLocaleString()}/yr (£${Math.round((phases.slowGoIncomeAnnual || 0) / 12).toLocaleString()}/mo)`, 18, p3Y + 14);
        doc.text(`- No-Go Later Years: Age ${(phases.slowGoEndAge || 75) + 1}+ @ £${(phases.noGoIncomeAnnual || 0).toLocaleString()}/yr (£${Math.round((phases.noGoIncomeAnnual || 0) / 12).toLocaleString()}/mo)`, 18, p3Y + 21);
        p3Y += 32;
      } else {
        doc.setFillColor(slateLight[0], slateLight[1], slateLight[2]);
        doc.roundedRect(14, p3Y, 182, 12, 3, 3, 'F');
        doc.setDrawColor(226, 232, 240);
        doc.roundedRect(14, p3Y, 182, 12, 3, 3, 'D');
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(8.5);
        doc.setTextColor(51, 65, 85);
        const flatTarget = isMaxSpend ? (maxConfig?.targetAnnualIncome || profile.targetRetirementIncomeAnnual || 0) : (profile.targetRetirementIncomeAnnual || 0);
        doc.text(`• Single Flat Target Income Profile: £${(flatTarget || 0).toLocaleString()}/yr (£${Math.round((flatTarget || 0) / 12).toLocaleString()}/mo) from Age ${targetAge} onwards.`, 18, p3Y + 8);
        p3Y += 18;
      }

      if (profile.dynamicSpendingRules?.enabled) {
        const dsr = profile.dynamicSpendingRules;
        doc.setFont('helvetica', 'italic');
        doc.setFontSize(7.2);
        doc.setTextColor(79, 70, 229);
        doc.text(
          `* Dynamic Spending Guardrails Active (Guyton-Klinger): +${dsr.prosperityIncreasePercent ?? 10}% prosperity increase (if SWR < -${dsr.prosperityThresholdPercent ?? 20}%) | -${dsr.capitalPreservationCutPercent ?? 5}% cut (if SWR > +${dsr.capitalPreservationThresholdPercent ?? 20}%)${dsr.skipInflationOnNegativeReturn ? ' | Skip CPI on negative years' : ''}.`,
          14,
          p3Y - 1.5
        );
        p3Y += 4.5;
      }

      // SECTION 9a: PLANNED LIFE EVENTS IN DECUMULATION (ONE-OFF CAPITAL INFLOWS & OUTLAYS)
      const decumEvents = profile.decumulationLifeEvents || [];
      const activeDecumEvents = decumEvents.filter((e) => e.enabled);

      doc.setTextColor(slateDark[0], slateDark[1], slateDark[2]);
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(10.5);
      doc.text('9a. Planned Life Events in Decumulation (One-Off Capital Inflows & Outlays)', 14, p3Y);

      p3Y += 5;

      if (activeDecumEvents.length > 0) {
        doc.setFillColor(30, 41, 59);
        doc.rect(14, p3Y, 182, 6.5, 'F');
        doc.setTextColor(255, 255, 255);
        doc.setFontSize(7.5);
        doc.setFont('helvetica', 'bold');
        doc.text('Event Name', 18, p3Y + 4.5);
        doc.text('Member', 68, p3Y + 4.5);
        doc.text('Age (Year)', 92, p3Y + 4.5);
        doc.text('Type', 118, p3Y + 4.5);
        doc.text('Amount (£)', 140, p3Y + 4.5);
        doc.text('Target/Source Pot', 165, p3Y + 4.5);

        p3Y += 6.5;
        doc.setFont('helvetica', 'normal');
        doc.setTextColor(51, 65, 85);
        doc.setFontSize(7.5);

        const currentYearVal = new Date().getFullYear();
        const partCurAgeVal = profile.partnerCurrentAge ?? currentAge;

        activeDecumEvents.forEach((ev, idx) => {
          const isPartner = ev.owner === 'partner';
          const memberLabel = isPartner ? (partnerName || 'Partner') : primaryName;
          const evYear = isPartner
            ? currentYearVal + Math.max(0, ev.age - partCurAgeVal)
            : currentYearVal + Math.max(0, ev.age - currentAge);

          const isIncome = ev.type === 'income';
          const potNameMap: Record<string, string> = {
            cash_savings: 'Cash Savings',
            stocks_and_shares_isa: 'S&S ISA',
            cash_isa: 'Cash ISA',
            sipp: 'SIPP',
            gia: 'GIA',
          };
          const basePotLabel = potNameMap[ev.targetPot || 'cash_savings'] || 'Cash';
          const potLabel = (!isIncome && ev.allowWaterfall) ? `${basePotLabel} (Waterfall)` : basePotLabel;

          const evNameLines = doc.splitTextToSize(ev.name || '', 48);
          const rowH = Math.max(5.5, evNameLines.length * 3.4 + 2.2);

          if (idx % 2 === 1) {
            doc.setFillColor(slateLight[0], slateLight[1], slateLight[2]);
            doc.rect(14, p3Y, 182, rowH, 'F');
          }

          doc.setFont('helvetica', 'normal');
          doc.setTextColor(51, 65, 85);
          doc.setFontSize(7.5);
          doc.text(evNameLines, 18, p3Y + 3.8);
          doc.text(memberLabel.length > 14 ? memberLabel.substring(0, 12) + '.' : memberLabel, 68, p3Y + 3.8);
          doc.text(`Age ${ev.age} (${evYear})`, 92, p3Y + 3.8);

          if (isIncome) {
            doc.setTextColor(16, 185, 129);
            doc.setFont('helvetica', 'bold');
            doc.text('+Inflow', 118, p3Y + 3.8);
            doc.text(`+£${Math.round(ev.amount || 0).toLocaleString()}`, 140, p3Y + 3.8);
          } else {
            doc.setTextColor(225, 29, 72);
            doc.setFont('helvetica', 'bold');
            doc.text('-Expense', 118, p3Y + 3.8);
            doc.text(`-£${Math.round(ev.amount || 0).toLocaleString()}`, 140, p3Y + 3.8);
          }

          doc.setFont('helvetica', 'normal');
          doc.setTextColor(51, 65, 85);
          if (potLabel.length > 16) doc.setFontSize(6.5);
          doc.text(potLabel, 165, p3Y + 3.8);
          if (potLabel.length > 16) doc.setFontSize(7.5);

          p3Y += rowH;
        });

        p3Y += 6;
      } else {
        doc.setFillColor(slateLight[0], slateLight[1], slateLight[2]);
        doc.roundedRect(14, p3Y, 182, 11, 3, 3, 'F');
        doc.setDrawColor(226, 232, 240);
        doc.roundedRect(14, p3Y, 182, 11, 3, 3, 'D');
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(8);
        doc.setTextColor(100, 116, 139);
        doc.text('• No active one-off planned life events (downsizing lump sum, inheritance, car purchase, world trip, etc.) configured in decumulation.', 18, p3Y + 7);
        p3Y += 16;
      }

      if (profile.protectedCashBuffer?.enabled && (profile.protectedCashBuffer.ranges || []).length > 0) {
        const bufText = (profile.protectedCashBuffer.ranges || [])
          .slice()
          .sort((a, b) => a.startAge - b.startAge)
          .map((r) => `${r.name || 'Reserve'} (Age ${r.startAge}${r.endAge ? `–${r.endAge}` : '+'}: £${Math.round(r.amount || 0).toLocaleString()}${r.inflationLinked !== false ? ' CPI' : ''})`)
          .join(' | ');
        const retRowForRes = (projections || []).find((p) => p.age >= targetAge);
        let resAuditSuffix = '';
        if (retRowForRes) {
          const resDefl = Math.pow(1 + ((profile.expectedInflationRate ?? 2.5) / 100), Math.max(0, retRowForRes.age - currentAge));
          const cashSavR = Math.round((retRowForRes.cashSavingsPot ?? 0) / Math.max(1, resDefl));
          const eligCashR = Math.round(((retRowForRes.cashSavingsPot ?? 0) + (retRowForRes.premiumBondsPot ?? 0) + (retRowForRes.cashIsaPot ?? 0)) / Math.max(1, resDefl));
          resAuditSuffix = ` | Age ${retRowForRes.age} Audit (Today's £): Cash Savings £${cashSavR.toLocaleString()}, Total Cash/ISA £${eligCashR.toLocaleString()}`;
        }
        const fullLine = `Protected Cash Reserve: ${bufText}${resAuditSuffix}`;
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(6.6);
        const resLines = doc.splitTextToSize(fullLine, 174);
        const resBoxH = Math.max(7.5, resLines.length * 3.6 + 3.8);
        doc.setFillColor(236, 253, 245);
        doc.roundedRect(14, p3Y - 2, 182, resBoxH, 2, 2, 'F');
        doc.setDrawColor(167, 243, 208);
        doc.roundedRect(14, p3Y - 2, 182, resBoxH, 2, 2, 'D');
        doc.setTextColor(6, 95, 70);
        doc.text(resLines, 17, p3Y + 2.4);
        p3Y += resBoxH + 1.8;
      }

      // SECTION 10: RETIREMENT INCOME PRODUCT STRUCTURE & DRAWDOWN STRATEGY
      const priOpt = profile.incomeProductOption || 'flexi_drawdown';
      const partOpt = profile.partnerIncomeProductOption || profile.incomeProductOption || 'flexi_drawdown';
      const isPriAnnuity = priOpt === 'annuity' || priOpt === 'hybrid';
      const isPartAnnuity = partOpt === 'annuity' || partOpt === 'hybrid';

      const priTranchesList = (profile.annuityTranches || []).filter((t) => t.enabled && (t.owner || 'primary') === 'primary');
      const partTranchesList = profile.isCouplePlanning
        ? (profile.partnerAnnuityTranches || (profile.annuityTranches || []).filter((t) => t.enabled && t.owner === 'partner'))
        : [];

      const isPhasedPrimary = profile.crystallisationMode === 'phased_tranches';
      const priActivePhased: CrystallisationTranche[] = (profile.crystallisationTranches || []).filter((t) => t.enabled !== false && t.owner !== 'partner');

      const isPhasedPartner = Boolean(profile.isCouplePlanning && profile.partnerCrystallisationMode === 'phased_tranches');
      const partActivePhased: CrystallisationTranche[] = profile.isCouplePlanning
        ? (profile.partnerCrystallisationTranches || profile.crystallisationTranches || []).filter((t) => t.enabled !== false && t.owner === 'partner')
        : [];

      const formatDestPotLabel = (pot?: string, splits?: LumpSumSplit[], actualPclsAmt?: number) => {
        if (pot === 'split' && splits && splits.length > 0) {
          let remainingToAllocate = actualPclsAmt !== undefined ? Math.max(0, Math.round(actualPclsAmt)) : Infinity;
          const splitDescs: string[] = [];
          splits.forEach((s) => {
            const pLabel = s.pot === 'stocks_and_shares_isa' ? 'S&S ISA'
              : s.pot === 'cash_isa' ? 'Cash ISA'
              : s.pot === 'partner_stocks_and_shares_isa' ? 'Partner S&S ISA'
              : s.pot === 'partner_cash_isa' ? 'Partner Cash ISA'
              : s.pot === 'cash_savings' ? 'Cash'
              : s.pot === 'premium_bonds' ? 'Premium Bonds'
              : s.pot === 'gia' ? 'GIA'
              : 'Spend/Debt';
            if (actualPclsAmt !== undefined) {
              const desired = s.mode === 'percentage'
                ? Math.round(actualPclsAmt * (s.value / 100))
                : Math.round(s.value);
              const allocated = Math.min(desired, remainingToAllocate);
              remainingToAllocate = Math.max(0, remainingToAllocate - allocated);
              if (allocated > 0) {
                splitDescs.push(`${pLabel} £${allocated.toLocaleString()}`);
              }
            } else {
              splitDescs.push(s.mode === 'percentage' ? `${pLabel} ${s.value}%` : `${pLabel} £${Math.round(s.value).toLocaleString()}`);
            }
          });
          return splitDescs.length > 0 ? `Split: ${splitDescs.join(', ')}` : 'No PCLS allocated';
        }
        if (pot === 'stocks_and_shares_isa') return 'S&S ISA (Tax-Free)';
        if (pot === 'cash_isa') return 'Cash ISA (Tax-Free)';
        if (pot === 'cash_savings') return 'Cash Savings';
        if (pot === 'premium_bonds') return 'NS&I Premium Bonds (£50k Cap)';
        if (pot === 'gia') return 'GIA (General Inv.)';
        if (pot === 'spend_clear_debt') return 'Spend / Clear Debt';
        if (pot === 'split') return 'Split across Multiple Pots';
        return 'S&S ISA (Tax-Free)';
      };

      const formatDrawdownPhaseSuffix = (isPartner: boolean) => {
        if (!profile.drawdownPhases?.enabled) return '';
        const rules = (isPartner ? profile.drawdownPhases.partnerPhases : profile.drawdownPhases.primaryPhases) || [];
        const activeRules = rules.filter((r) => r.enabled !== false);
        if (activeRules.length === 0) return '';
        return ` | Age Phases: ${activeRules.map((r) => `Ages ${r.startAge}-${r.endAge}: ${r.strategy.replace(/_/g, ' ').toUpperCase()}`).join('; ')}`;
      };
      const capSuffix = profile.capBracketFillToSpending ? ' [Capped to Spending Need]' : '';
      const priHierarchy = (profile.drawdownStrategy === 'tax_optimizer'
        ? 'TAX OPTIMIZER (Dynamic solver: 0% PA & 20% band smoothing, ISA shielding, spousal equalization)'
        : profile.drawdownStrategy === 'basic_rate_bracket'
        ? `BASIC RATE BRACKET (Target £50,270 ceiling minus taxable fixed income${capSuffix})`
        : profile.drawdownStrategy === 'tax_free_bracket'
        ? `PERSONAL ALLOWANCE BRACKET (Target £12,570 ceiling minus taxable fixed income${capSuffix})`
        : profile.drawdownStrategy === 'higher_rate_bracket'
        ? `HIGHER RATE BRACKET (Target £125,140 ceiling minus taxable fixed income${capSuffix})`
        : (profile.drawdownStrategy || 'pro_rata').replace(/_/g, ' ').toUpperCase()) + formatDrawdownPhaseSuffix(false);

      const partHierarchy = ((profile.partnerDrawdownStrategy || profile.drawdownStrategy) === 'tax_optimizer'
        ? 'TAX OPTIMIZER (Dynamic solver: 0% PA & 20% band smoothing, ISA shielding, spousal equalization)'
        : (profile.partnerDrawdownStrategy || profile.drawdownStrategy) === 'basic_rate_bracket'
        ? `BASIC RATE BRACKET (Target £50,270 ceiling minus taxable fixed income${capSuffix})`
        : (profile.partnerDrawdownStrategy || profile.drawdownStrategy) === 'tax_free_bracket'
        ? `PERSONAL ALLOWANCE BRACKET (Target £12,570 ceiling minus taxable fixed income${capSuffix})`
        : (profile.partnerDrawdownStrategy || profile.drawdownStrategy) === 'higher_rate_bracket'
        ? `HIGHER RATE BRACKET (Target £125,140 ceiling minus taxable fixed income${capSuffix})`
        : (profile.partnerDrawdownStrategy || profile.drawdownStrategy || 'pro_rata').replace(/_/g, ' ').toUpperCase()) + formatDrawdownPhaseSuffix(true);

      doc.setTextColor(slateDark[0], slateDark[1], slateDark[2]);
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(10.5);
      recordTocPage('s10');
      doc.text('10. Retirement Income Product Structure & Drawdown Strategy (Per Person)', 14, p3Y);
      p3Y += 5;

      const renderMemberStrategyCard = (
        isPartner: boolean,
        memberName: string,
        productOpt: string,
        hierarchyText: string,
        crystMode: string | undefined,
        activePhasedTranches: CrystallisationTranche[],
        pclsPercent: number,
        takeLumpSumAtStart: boolean,
        lumpSumTargetPot?: string,
        lumpSumSplits?: LumpSumSplit[],
        annAllocPercent: number = 50,
        annRatePercent: number = 4.2,
        annTypeStr?: string,
        annPurAge?: number,
        annTranchesList: any[] = [],
        basePensionPot: number = 0,
        lsaLimitVal: number = 268275,
        takeAgeVal: number = 57,
        maxPclsObj?: { maxTaxFreeCash: number; lsaLimit: number; pclsPercent: number; isCappedByLsa: boolean }
      ) => {
        const isPhased = crystMode === 'phased_tranches' && activePhasedTranches.length > 0;
        const isAnnuity = productOpt === 'annuity' || productOpt === 'hybrid';
        const hasAnnTranches = productOpt === 'hybrid' && annTranchesList.length > 0;

        const crystModeLabel = isPhased
          ? `Phased Crystallisation (${activePhasedTranches.length} Scheduled Age Tranches)`
          : (crystMode === 'upfront' || (!crystMode && takeLumpSumAtStart))
          ? `Upfront PCLS Lump Sum (${pclsPercent}% at Age ${takeAgeVal})`
          : 'UFPLS Drip-Feed (25% Tax-Free per withdrawal)';

        doc.setFont('helvetica', 'normal');
        doc.setFontSize(7.5);
        const wrappedHierarchy: string[] = doc.splitTextToSize(hierarchyText, 138);
        const wrappedCrystMode: string[] = doc.splitTextToSize(crystModeLabel, 129);
        const extraBulletLinesHeight =
          Math.max(0, wrappedHierarchy.length - 1) * 3.6 +
          Math.max(0, wrappedCrystMode.length - 1) * 3.6;

        // Calculate card height dynamically
        let mCardHeight = 25 + extraBulletLinesHeight; // Base header & product/hierarchy/mode lines
        if (isPhased) {
          mCardHeight += 9.5; // Explanatory note (2 lines)
          mCardHeight += 6.5; // Table header + gap
          doc.setFontSize(6.2);
          const phasedRowsH = activePhasedTranches.reduce((sum, t, idx) => {
            const tName = t.name || `Tranche #${idx + 1}`;
            const destLbl = formatDestPotLabel(t.targetPot, t.splits);
            const nLines = doc.splitTextToSize(tName, 30).length;
            const dLines = doc.splitTextToSize(destLbl, 26).length;
            return sum + Math.max(5.4, Math.max(nLines, dLines) * 3.0 + 2.2);
          }, 0);
          mCardHeight += phasedRowsH; // Dynamic table rows
          mCardHeight += 12.5; // Summary KPI strip + bottom breathing room
        } else {
          mCardHeight += 10; // Upfront or UFPLS detailed bullets
        }
        if (isAnnuity) {
          mCardHeight += 8.5; // Annuity baseline details
          if (hasAnnTranches) {
            mCardHeight += annTranchesList.length * 4.5;
          }
        }

        // Draw card container
        doc.setFillColor(slateLight[0], slateLight[1], slateLight[2]);
        doc.roundedRect(14, p3Y, 182, mCardHeight, 2.5, 2.5, 'F');
        doc.setDrawColor(226, 232, 240);
        doc.roundedRect(14, p3Y, 182, mCardHeight, 2.5, 2.5, 'D');

        // Header pill
        const pillBg = isPartner ? [238, 242, 255] : [240, 253, 244];
        const pillBorder = isPartner ? [199, 210, 254] : [187, 247, 208];
        const pillText = isPartner ? [79, 70, 229] : [5, 150, 105];

        doc.setFillColor(pillBg[0], pillBg[1], pillBg[2]);
        doc.roundedRect(18, p3Y + 3, 174, 5.5, 1.5, 1.5, 'F');
        doc.setDrawColor(pillBorder[0], pillBorder[1], pillBorder[2]);
        doc.roundedRect(18, p3Y + 3, 174, 5.5, 1.5, 1.5, 'D');

        doc.setFont('helvetica', 'bold');
        doc.setFontSize(8);
        doc.setTextColor(pillText[0], pillText[1], pillText[2]);
        doc.text(`${isPartner ? 'Partner Member' : 'Primary Member'}: ${memberName}`, 22, p3Y + 6.8);

        const prodLabel = productOpt === 'annuity'
          ? 'Guaranteed Lifetime Annuity (100% Capital)'
          : productOpt === 'hybrid'
          ? `Hybrid / Tranche Strategy (${annAllocPercent}% Baseline Annuity)`
          : 'Flexi-Access Drawdown (100% Market Invested)';

        doc.setFontSize(7);
        doc.text(prodLabel, 190 - doc.getTextWidth(prodLabel), p3Y + 6.8);

        let curY = p3Y + 12;
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(7.5);
        doc.setTextColor(51, 65, 85);

        // Core strategy bullets
        doc.setFont('helvetica', 'bold');
        doc.text('• Withdrawal Hierarchy:', 18, curY);
        doc.setFont('helvetica', 'normal');
        wrappedHierarchy.forEach((hLine: string, hIdx: number) => {
          doc.text(hLine, 53, curY + hIdx * 3.6);
        });
        curY += 4.5 + Math.max(0, wrappedHierarchy.length - 1) * 3.6;

        doc.setFont('helvetica', 'bold');
        doc.text('• PCLS / Crystallisation Mode:', 18, curY);
        doc.setFont('helvetica', 'normal');
        wrappedCrystMode.forEach((cLine: string, cIdx: number) => {
          doc.text(cLine, 62, curY + cIdx * 3.6);
        });
        curY += 5 + Math.max(0, wrappedCrystMode.length - 1) * 3.6;

        if (isPhased) {
          // Explanatory note
          doc.setFont('helvetica', 'italic');
          doc.setFontSize(6.8);
          doc.setTextColor(71, 85, 105);
          const noteText = 'Crystallises pension capital in planned age tranches. Each tranche releases 25% tax-free cash (PCLS) into designated tax shelters, transferring 75% into Crystallised Flexi-Access Drawdown. Remaining uncrystallised funds stay invested to compound tax-sheltered with future 25% tax-free growth potential.';
          const wrappedNote = doc.splitTextToSize(noteText, 174);
          wrappedNote.forEach((line: string) => {
            doc.text(line, 18, curY);
            curY += 3.4;
          });
          curY += 1;

          // Table Header
          doc.setFillColor(30, 41, 59);
          doc.rect(18, curY, 174, 5, 'F');
          doc.setTextColor(255, 255, 255);
          doc.setFontSize(6.8);
          doc.setFont('helvetica', 'bold');
          doc.text('Tranche Name', 21, curY + 3.5);
          doc.text('Age (Year)', 52, curY + 3.5);
          doc.text('Gross Cryst. (£)', 78, curY + 3.5);
          doc.text('Tax-Free PCLS (25%)', 106, curY + 3.5);
          doc.text('Drawdown Pot (75%)', 136, curY + 3.5);
          doc.text('PCLS Destination Pot', 164, curY + 3.5);

          curY += 5;
          doc.setFont('helvetica', 'normal');
          doc.setTextColor(51, 65, 85);
          doc.setFontSize(6.8);

          const curYear = new Date().getFullYear();
          const memberCurAge = isPartner ? (profile.partnerCurrentAge ?? currentAge) : currentAge;

          let totalGross = 0;
          let totalPcls = 0;
          let totalDrawdown = 0;
          const memberDbLumpSumForTable = (profile.dbPensions || [])
            .filter((db) => db.enabled !== false && (isPartner ? db.owner === 'partner' : (db.owner || 'primary') !== 'partner'))
            .reduce((sum, db) => sum + (db.taxFreeLumpSum || 0), 0);
          let remLsaRunning = Math.max(0, lsaLimitVal - memberDbLumpSumForTable);

          let lastExecutedTrProj: YearProjection | undefined;
          activePhasedTranches.forEach((t, idx) => {
            const trAge = t.age;
            const trYear = curYear + Math.max(0, trAge - memberCurAge);
            const trProj = (projections || []).find((p) => (isPartner ? (p.partnerAge ?? p.age) : p.age) === trAge);
            const projCrystAmt = trProj
              ? (isPartner ? (trProj.partnerCrystallisedThisYear ?? 0) : (trProj.primaryCrystallisedThisYear ?? 0))
              : undefined;
            const scheduledAmt = t.amount || 0;
            const grossAmt = projCrystAmt !== undefined ? projCrystAmt : scheduledAmt;
            if (trProj) lastExecutedTrProj = trProj;
            const pclsPctVal = t.pclsPercent ?? 25;
            const rawPclsCash = Math.round(grossAmt * (pclsPctVal / 100));
            const pclsCash = Math.min(rawPclsCash, remLsaRunning);
            remLsaRunning = Math.max(0, remLsaRunning - pclsCash);
            const ddPot = Math.max(0, grossAmt - pclsCash);
            const destLabel = formatDestPotLabel(t.targetPot, t.splits, pclsCash);

            totalGross += grossAmt;
            totalPcls += pclsCash;
            totalDrawdown += ddPot;

            const wasCapped = projCrystAmt !== undefined && scheduledAmt > 0 && projCrystAmt < scheduledAmt - 10;
            const tName = (t.name || `Tranche #${idx + 1}`) + (wasCapped ? ' [LSA/Pot Cap]' : '');
            const tNameLines = doc.splitTextToSize(tName, 30);
            const destLines = doc.splitTextToSize(destLabel, 26);
            const trRowH = Math.max(5.4, Math.max(tNameLines.length, destLines.length) * 3.0 + 2.2);
            if (idx % 2 === 1) {
              doc.setFillColor(241, 245, 249);
              doc.rect(18, curY, 174, trRowH, 'F');
            }
            doc.setFont('helvetica', 'normal');
            doc.setTextColor(51, 65, 85);
            doc.setFontSize(6.2);
            doc.text(tNameLines, 21, curY + 3.4);
            doc.setFontSize(6.8);
            doc.text(`Age ${trAge} (${trYear})`, 53, curY + 3.7);
            doc.text(`£${Math.round(grossAmt).toLocaleString()}`, 78, curY + 3.7);

            doc.setFont('helvetica', 'bold');
            doc.setTextColor(16, 185, 129); // Emerald for tax-free cash
            doc.text(`£${Math.round(pclsCash).toLocaleString()} (${pclsPctVal}%)`, 106, curY + 3.7);

            doc.setFont('helvetica', 'normal');
            doc.setTextColor(51, 65, 85);
            doc.text(`£${Math.round(ddPot).toLocaleString()}`, 136, curY + 3.7);
            doc.setFontSize(6.2);
            doc.text(destLines, 164, curY + 3.4);
            doc.setFontSize(6.8);

            curY += trRowH;
          });

          // Summary Metrics Strip (synchronised with actual executed projection & individual member balances)
          curY += 1;
          const uncrystPot = lastExecutedTrProj
            ? Math.max(0, Math.round(isPartner ? (lastExecutedTrProj.partnerUncrystallisedPot ?? 0) : (lastExecutedTrProj.primaryUncrystallisedPot ?? 0)))
            : Math.max(0, basePensionPot - totalGross);
          const memberDbPensions = (profile.dbPensions || []).filter(
            (db) => db.enabled !== false && (isPartner ? db.owner === 'partner' : (db.owner || 'primary') !== 'partner')
          );
          const memberDbLumpSum = memberDbPensions.reduce((sum, db) => sum + (db.taxFreeLumpSum || 0), 0);
          const latestMemberDbLumpSumAge = memberDbPensions
            .filter((db) => (db.taxFreeLumpSum || 0) > 0)
            .reduce((maxA, db) => Math.max(maxA, db.startAge || 0), 0);
          const memberAgeDeltaSec10 = isPartner ? ((profile.partnerCurrentAge ?? currentAge) - currentAge) : 0;
          const lastTrancheMemberAge = lastExecutedTrProj
            ? (lastExecutedTrProj.age + memberAgeDeltaSec10)
            : 0;
          const postTrancheAndDbAge = Math.max(lastTrancheMemberAge, latestMemberDbLumpSumAge);
          const postTrancheAndDbProj = postTrancheAndDbAge > 0
            ? ((projections || []).find((p) => (p.age + memberAgeDeltaSec10) === postTrancheAndDbAge) ?? lastExecutedTrProj)
            : lastExecutedTrProj;
          const remLsa = postTrancheAndDbProj && (isPartner ? postTrancheAndDbProj.partnerLsaRemaining : postTrancheAndDbProj.primaryLsaRemaining) !== undefined
            ? Math.max(0, Math.round((isPartner ? postTrancheAndDbProj.partnerLsaRemaining : postTrancheAndDbProj.primaryLsaRemaining) || 0))
            : Math.max(0, lsaLimitVal - totalPcls - memberDbLumpSum);

          doc.setFillColor(248, 250, 252);
          doc.roundedRect(18, curY, 174, 7.5, 1.5, 1.5, 'F');
          doc.setDrawColor(203, 213, 225);
          doc.roundedRect(18, curY, 174, 7.5, 1.5, 1.5, 'D');

          doc.setFontSize(5.8);
          doc.setFont('helvetica', 'bold');
          doc.setTextColor(15, 23, 42);

          doc.text(`Total Cryst.: £${Math.round(totalGross).toLocaleString()}`, 20, curY + 4.8);
          doc.setTextColor(5, 150, 105);
          doc.text(`Total PCLS: £${Math.round(totalPcls).toLocaleString()}`, 54, curY + 4.8);
          doc.setTextColor(79, 70, 229);
          doc.text(`In Drawdown: £${Math.round(totalDrawdown).toLocaleString()}`, 88, curY + 4.8);
          doc.setTextColor(51, 65, 85);
          doc.text(`Uncryst. Rem.: £${Math.round(uncrystPot).toLocaleString()}`, 123, curY + 4.8);
          doc.setTextColor(180, 83, 9);
          doc.text(`Indiv. LSA Rem.: £${Math.round(remLsa).toLocaleString()}`, 158, curY + 4.8);

          curY += 8.5;
        } else if (crystMode === 'upfront' || (!crystMode && takeLumpSumAtStart)) {
          const maxTaxFree = maxPclsObj?.maxTaxFreeCash || (basePensionPot * (pclsPercent / 100));
          const destStr = formatDestPotLabel(lumpSumTargetPot, lumpSumSplits);
          const remLsa = Math.max(0, lsaLimitVal - maxTaxFree);

          doc.setFont('helvetica', 'normal');
          doc.setFontSize(7.2);
          doc.setTextColor(51, 65, 85);
          doc.text(`• Upfront Extraction: £${Math.round(maxTaxFree).toLocaleString()} (${pclsPercent}% taken at Age ${takeAgeVal}) transferred directly into ${destStr}`, 18, curY);
          curY += 4.2;
          doc.text(`• Statutory Allowance: £${Math.round(remLsa).toLocaleString()} Remaining Lump Sum Allowance (LSA) out of £${Math.round(lsaLimitVal).toLocaleString()} standard ceiling`, 18, curY);
          curY += 4.8;
        } else {
          // UFPLS
          doc.setFont('helvetica', 'normal');
          doc.setFontSize(7.2);
          doc.setTextColor(51, 65, 85);
          doc.text('• UFPLS Mechanism: 25% of every flexible drawdown withdrawal is paid tax-free; remaining 75% is taxable income under PAYE.', 18, curY);
          curY += 4.2;
          doc.text(`• Compounding Advantage: 100% of un-drawn capital remains inside uncrystallised pension to compound tax-sheltered (Subject to £${Math.round(lsaLimitVal).toLocaleString()} LSA limit).`, 18, curY);
          curY += 4.8;
        }

        // Annuity details
        if (isAnnuity) {
          const purAge = annPurAge || takeAgeVal;
          doc.setFont('helvetica', 'bold');
          doc.setFontSize(7.2);
          doc.setTextColor(109, 40, 217);
          doc.text(`• Lifetime Annuity Baseline: Purchase Age ${purAge} @ ${annRatePercent}% rate (${annTypeStr || 'Standard Single Life'})`, 18, curY);
          curY += 4.2;

          if (hasAnnTranches) {
            annTranchesList.forEach((t, i) => {
              const tType = (t.annuityType || '').includes('inflation') ? 'Inflation-Linked' : 'Level';
              doc.setFont('helvetica', 'normal');
              doc.setTextColor(51, 65, 85);
              doc.text(`  - Tranche ${i + 1}: Purchase Age ${t.purchaseAge} (${t.allocationPercent}% Pension Capital @ ${t.annuityRatePercent || annRatePercent}%, ${tType})`, 18, curY);
              curY += 4.2;
            });
          }
        }

        p3Y = Math.max(p3Y + mCardHeight, curY + 2) + 3.5;
      };

      // 1. Primary Strategy Card
      renderMemberStrategyCard(
        false,
        primaryName,
        priOpt,
        priHierarchy,
        profile.crystallisationMode,
        priActivePhased,
        profile.pclsLumpSumPercent ?? 25,
        Boolean(profile.takeLumpSumAtStart),
        profile.lumpSumTargetPot,
        profile.lumpSumSplits,
        profile.annuityAllocationPercent || 50,
        profile.annuityRatePercent || 4.2,
        profile.annuityType,
        Math.max(profile.pensionAccessAge || 57, profile.annuityPurchaseAge || (profile.targetRetirementAge || 60)),
        priTranchesList,
        primaryPensionAtTakePcls || (pots.workplacePensionBalance + pots.sippBalance) || 0,
        primaryMaxPcls.lsaLimit || 268275,
        primaryTakeAgePcls,
        primaryMaxPcls
      );

      // 2. Partner Strategy Card (if couple)
      if (profile.isCouplePlanning) {
        const partnerPotsObj: InvestmentPots = sanitizePots(profile.partnerPots, DEFAULT_PARTNER_POTS);
        renderMemberStrategyCard(
          true,
          partnerName || 'Partner',
          partOpt,
          partHierarchy,
          profile.partnerCrystallisationMode || profile.crystallisationMode,
          partActivePhased,
          profile.partnerPclsLumpSumPercent ?? profile.pclsLumpSumPercent ?? 25,
          Boolean(profile.partnerTakeLumpSumAtStart ?? profile.takeLumpSumAtStart),
          profile.partnerLumpSumTargetPot || profile.lumpSumTargetPot,
          profile.partnerLumpSumSplits || profile.lumpSumSplits,
          profile.partnerAnnuityAllocationPercent || profile.annuityAllocationPercent || 50,
          profile.partnerAnnuityRatePercent || profile.annuityRatePercent || 4.2,
          profile.partnerAnnuityType || profile.annuityType,
          Math.max(profile.partnerPensionAccessAge || 57, profile.partnerAnnuityPurchaseAge || (profile.partnerTargetRetirementAge || targetAge)),
          partTranchesList,
          partnerPensionAtTakePcls || (partnerPotsObj.workplacePensionBalance + partnerPotsObj.sippBalance) || 0,
          partnerMaxPcls.lsaLimit || 268275,
          partnerTakeAgePcls,
          partnerMaxPcls
        );
      }

      // Year-by-Year Individual Member Pension Crystallisation & LSA Balance Reconciliation Ledger
      const renderMemberCrystAuditTable = (isPartnerMember: boolean) => {
        const mName = isPartnerMember ? (partnerName || 'Partner') : primaryName;
        const mLsaCap = isPartnerMember ? (partnerMaxPcls.lsaLimit || 268275) : (primaryMaxPcls.lsaLimit || 268275);
        const mCrystEvents = (projections || []).filter((p) =>
          isPartnerMember
            ? (p.partnerCrystallisedThisYear || 0) > 10
            : (p.primaryCrystallisedThisYear || 0) > 10 || (p.dbTaxFreeLumpSumReceived || 0) > 10
        );
        if (mCrystEvents.length === 0) return;

        const displayCrystRows = mCrystEvents.slice(0, 14);
        const ledgerNeededH = 22 + displayCrystRows.length * 4.8 + 8;
        if (p3Y + ledgerNeededH > 272) {
          doc.addPage();
          curPageNum++;
          renderPageHeader(`Sec. 10 — ${mName} Crystallisation & LSA Audit`, curPageNum);
          p3Y = 24;
        } else {
          p3Y += 2;
        }

        doc.setFontSize(8.0);
        doc.setFont('helvetica', 'bold');
        doc.setTextColor(15, 23, 42);
        doc.text(`${mName} — Individual Uncrystallised Pension & LSA Reconciliation (Nominal £, Indiv. Cap £${Math.round(mLsaCap).toLocaleString()})`, 14, p3Y + 3);
        p3Y += 5.2;

        doc.setFillColor(30, 41, 59);
        doc.rect(14, p3Y, 182, 5.8, 'F');
        doc.setFontSize(5.4);
        doc.setFont('helvetica', 'bold');
        doc.setTextColor(255, 255, 255);
        doc.text('Age (Yr)', 15.5, p3Y + 4);
        doc.text('Open Uncryst.', 48.5, p3Y + 4, { align: 'right' });
        doc.text('Crystallised', 69, p3Y + 4, { align: 'right' });
        doc.text('PCLS (Tax-Free)', 93, p3Y + 4, { align: 'right' });
        doc.text('To Drawdown', 113.5, p3Y + 4, { align: 'right' });
        doc.text('Net Growth', 133.5, p3Y + 4, { align: 'right' });
        doc.text('Close Uncryst.', 156, p3Y + 4, { align: 'right' });
        doc.text('LSA Used', 175.5, p3Y + 4, { align: 'right' });
        doc.text('LSA Rem.', 194.5, p3Y + 4, { align: 'right' });
        p3Y += 5.8;

        let sumCryst = 0;
        let sumPcls = 0;
        let sumDbLump = 0;
        let sumDraw = 0;
        let sumGrowth = 0;
        let lastClosingUncryst = 0;
        let lastIndivLsaRem = mLsaCap;

        displayCrystRows.forEach((ev, idx) => {
          if (idx % 2 === 1) {
            doc.setFillColor(248, 250, 252);
            doc.rect(14, p3Y, 182, 4.8, 'F');
          }
          const crystAmt = Math.round(isPartnerMember ? (ev.partnerCrystallisedThisYear || 0) : (ev.primaryCrystallisedThisYear || 0));
          const pclsPctM = isPartnerMember ? (profile.partnerPclsLumpSumPercent ?? profile.pclsLumpSumPercent ?? 25) : (profile.pclsLumpSumPercent ?? 25);
          const indivLsaRemRaw = isPartnerMember ? ev.partnerLsaRemaining : ev.primaryLsaRemaining;
          const indivLsaRem = indivLsaRemRaw !== undefined ? Math.max(0, Math.round(indivLsaRemRaw)) : Math.max(0, Math.round(lastIndivLsaRem - Math.round(crystAmt * (pclsPctM / 100))));
          const pclsAmt = Math.min(Math.round(crystAmt * (pclsPctM / 100)), Math.max(0, Math.round(mLsaCap - indivLsaRem)));
          const dbLumpThisYr = !isPartnerMember ? Math.round(ev.dbTaxFreeLumpSumReceived || 0) : 0;
          const toDrawdown = Math.max(0, crystAmt - pclsAmt);
          const closingUncryst = Math.max(0, Math.round(isPartnerMember ? (ev.partnerUncrystallisedPot ?? 0) : (ev.primaryUncrystallisedPot ?? 0)));
          const evIdxInProj = (projections || []).findIndex((p) => p.age === ev.age);
          const prevEvRow = evIdxInProj > 0 ? projections[evIdxInProj - 1] : null;
          const openingUncryst = prevEvRow
            ? Math.max(0, Math.round(isPartnerMember ? (prevEvRow.partnerUncrystallisedPot ?? prevEvRow.partnerPensionPot ?? 0) : (prevEvRow.primaryUncrystallisedPot ?? prevEvRow.primaryPensionPot ?? 0)))
            : closingUncryst + crystAmt;
          const uncrystNetGrowth = closingUncryst - (openingUncryst - crystAmt);
          const indivLsaUsed = Math.max(0, Math.round(mLsaCap - indivLsaRem));

          sumCryst += crystAmt;
          sumPcls += pclsAmt;
          sumDbLump += dbLumpThisYr;
          sumDraw += toDrawdown;
          sumGrowth += uncrystNetGrowth;
          lastClosingUncryst = closingUncryst;
          lastIndivLsaRem = indivLsaRem;

          doc.setFontSize(5.4);
          doc.setFont('helvetica', 'normal');
          doc.setTextColor(51, 65, 85);
          doc.text(`Age ${isPartnerMember ? (ev.partnerAge ?? ev.age) : ev.age} (${ev.year})`, 15.5, p3Y + 3.4);
          doc.text(`£${openingUncryst.toLocaleString()}`, 48.5, p3Y + 3.4, { align: 'right' });
          doc.setFont('helvetica', 'bold');
          doc.setTextColor(15, 23, 42);
          doc.text(`£${crystAmt.toLocaleString()}`, 69, p3Y + 3.4, { align: 'right' });
          doc.setTextColor(5, 150, 105);
          doc.text(
            dbLumpThisYr > 0 ? `£${pclsAmt.toLocaleString()} (+£${Math.round(dbLumpThisYr / 1000)}k DB)` : `£${pclsAmt.toLocaleString()}`,
            93,
            p3Y + 3.4,
            { align: 'right' }
          );
          doc.setFont('helvetica', 'normal');
          doc.setTextColor(79, 70, 229);
          doc.text(`£${toDrawdown.toLocaleString()}`, 113.5, p3Y + 3.4, { align: 'right' });
          doc.setTextColor(uncrystNetGrowth >= 0 ? 5 : 185, uncrystNetGrowth >= 0 ? 122 : 28, uncrystNetGrowth >= 0 ? 85 : 28);
          doc.text(`${uncrystNetGrowth >= 0 ? '+' : '-'}£${Math.abs(uncrystNetGrowth).toLocaleString()}`, 133.5, p3Y + 3.4, { align: 'right' });
          doc.setTextColor(51, 65, 85);
          doc.text(`£${closingUncryst.toLocaleString()}`, 156, p3Y + 3.4, { align: 'right' });
          doc.text(`£${indivLsaUsed.toLocaleString()}`, 175.5, p3Y + 3.4, { align: 'right' });
          doc.setTextColor(180, 83, 9);
          doc.text(`£${indivLsaRem.toLocaleString()}`, 194.5, p3Y + 3.4, { align: 'right' });
          p3Y += 4.8;
        });

        // Authoritative Totals Row (reconciles 1:1 with Page 9 member strategy card)
        doc.setFillColor(241, 245, 249);
        doc.rect(14, p3Y, 182, 5.2, 'F');
        doc.setFontSize(5.4);
        doc.setFont('helvetica', 'bold');
        doc.setTextColor(15, 23, 42);
        doc.text('Total Executed', 15.5, p3Y + 3.6);
        doc.text(`£${sumCryst.toLocaleString()}`, 69, p3Y + 3.6, { align: 'right' });
        doc.setTextColor(5, 150, 105);
        doc.text(`£${sumPcls.toLocaleString()}`, 93, p3Y + 3.6, { align: 'right' });
        doc.setTextColor(79, 70, 229);
        doc.text(`£${sumDraw.toLocaleString()}`, 113.5, p3Y + 3.6, { align: 'right' });
        doc.setTextColor(5, 122, 85);
        doc.text(`${sumGrowth >= 0 ? '+' : '-'}£${Math.abs(sumGrowth).toLocaleString()}`, 133.5, p3Y + 3.6, { align: 'right' });
        doc.setTextColor(51, 65, 85);
        doc.text(`£${lastClosingUncryst.toLocaleString()}`, 156, p3Y + 3.6, { align: 'right' });
        doc.text(`£${Math.max(0, Math.round(mLsaCap - lastIndivLsaRem)).toLocaleString()}`, 175.5, p3Y + 3.6, { align: 'right' });
        doc.setTextColor(180, 83, 9);
        doc.text(`£${lastIndivLsaRem.toLocaleString()}`, 194.5, p3Y + 3.6, { align: 'right' });
        p3Y += 5.4;

        doc.setFontSize(5.2);
        doc.setFont('helvetica', 'italic');
        doc.setTextColor(100, 116, 139);
        const totalLsaUsedFinal = Math.max(0, Math.round(mLsaCap - lastIndivLsaRem));
        const ufplsOtherLsa = Math.max(0, totalLsaUsedFinal - sumPcls - sumDbLump);
        const lifetimeMinLsaRem = Math.max(
          0,
          Math.round(
            (projections || []).reduce(
              (m, r) => Math.min(m, isPartnerMember ? (r.partnerLsaRemaining ?? mLsaCap) : (r.primaryLsaRemaining ?? mLsaCap)),
              mLsaCap
            )
          )
        );
        const postTableUfplsNote =
          lastIndivLsaRem > lifetimeMinLsaRem + 50
            ? ` Subsequent UFPLS draws use £${(lastIndivLsaRem - lifetimeMinLsaRem).toLocaleString()}, leaving £${lifetimeMinLsaRem.toLocaleString()} lifetime LSA at Age ${horizonAge}.`
            : '';
        const lsaReconNote = (ufplsOtherLsa > 50 || sumDbLump > 0)
          ? `LSA Reconciliation: Scheduled DC PCLS (£${sumPcls.toLocaleString()})${sumDbLump > 0 ? ` + DB Lump Sum (£${sumDbLump.toLocaleString()})` : ''}${ufplsOtherLsa > 50 ? ` + UFPLS 25% Tax-Free Cash (£${ufplsOtherLsa.toLocaleString()})` : ''} = £${totalLsaUsedFinal.toLocaleString()} LSA Used | £${lastIndivLsaRem.toLocaleString()} LSA Rem. (Cap £${Math.round(mLsaCap).toLocaleString()}).${postTableUfplsNote}`
          : `Identity: Open Uncryst. - Crystallised + Net Growth = Close Uncryst. Balances strictly reflect ${mName}'s own uncrystallised Workplace + SIPP pots & individual £${Math.round(mLsaCap).toLocaleString()} LSA.${postTableUfplsNote}`;
        const lsaNoteLines: string[] = doc.splitTextToSize(lsaReconNote, 182);
        doc.text(lsaNoteLines, 14, p3Y + 2.6);
        p3Y += 5.5 + Math.max(0, (lsaNoteLines.length - 1) * 2.6);
      };

      renderMemberCrystAuditTable(false);
      if (profile.isCouplePlanning) {
        renderMemberCrystAuditTable(true);
      }

      // LSDBA (FA 2004 s.637R) Death Benefit Allowance Disclosure Box (Section 10)
      {
        const priLsdbaCap = getLsdbaLimit(profile);
        const priLsaCapSec10 = primaryMaxPcls.lsaLimit || 268275;
        const priMinLsaRem = Math.max(
          0,
          Math.round(
            (projections || []).reduce((m, r) => Math.min(m, r.primaryLsaRemaining ?? priLsaCapSec10), priLsaCapSec10)
          )
        );
        const priLifetimeTaxFreeUsed = Math.max(0, Math.round(priLsaCapSec10 - priMinLsaRem));
        const terminalRowSec10 = projections[projections.length - 1];
        const priLsdbaRem =
          terminalRowSec10?.primaryLsdbaRemaining !== undefined
            ? Math.max(0, Math.round(terminalRowSec10.primaryLsdbaRemaining))
            : Math.max(0, priLsdbaCap - priLifetimeTaxFreeUsed);

        let lsdbaMemberSummary = `${primaryName}: Est. Remaining LSDBA £${priLsdbaRem.toLocaleString()} (Cap £${priLsdbaCap.toLocaleString()} less £${priLifetimeTaxFreeUsed.toLocaleString()} lifetime tax-free lump sums).`;
        if (profile.isCouplePlanning) {
          const partLsdbaCap = getPartnerLsdbaLimit(profile);
          const partLsaCapSec10 = partnerMaxPcls.lsaLimit || 268275;
          const partMinLsaRem = Math.max(
            0,
            Math.round(
              (projections || []).reduce((m, r) => Math.min(m, r.partnerLsaRemaining ?? partLsaCapSec10), partLsaCapSec10)
            )
          );
          const partLifetimeTaxFreeUsed = Math.max(0, Math.round(partLsaCapSec10 - partMinLsaRem));
          const partLsdbaRem =
            terminalRowSec10?.partnerLsdbaRemaining !== undefined
              ? Math.max(0, Math.round(terminalRowSec10.partnerLsdbaRemaining))
              : Math.max(0, partLsdbaCap - partLifetimeTaxFreeUsed);
          lsdbaMemberSummary += `  |  ${partnerName || 'Partner'}: Est. Remaining LSDBA £${partLsdbaRem.toLocaleString()} (Cap £${partLsdbaCap.toLocaleString()} less £${partLifetimeTaxFreeUsed.toLocaleString()} tax-free lump sums).`;
        }

        const lsdbaText = `Lump Sum & Death Benefit Allowance (LSDBA — Statutory Cap): ${lsdbaMemberSummary} Lifetime tax-free lump sums (PCLS, DB lump sums & UFPLS tax-free cash) reduce LSDBA £1-for-£1. Crucially, designating pre-75 DC death benefits to Beneficiary Flexi-Access Drawdown (FAD) avoids LSDBA lump-sum tax testing (whereas pre-75 lump sums exceeding remaining LSDBA are taxed at the beneficiary's marginal income tax rate).`;
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(6.7);
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(6.5);
        const lsdbaLines: string[] = doc.splitTextToSize(lsdbaText, 174);
        const lsdbaBoxH = lsdbaLines.length * 3.2 + 5.5;
        if (p3Y + lsdbaBoxH > 274) {
          doc.addPage();
          curPageNum++;
          renderPageHeader('Sec. 10 — LSDBA & Crystallisation Compliance', curPageNum);
          p3Y = 24;
        } else {
          p3Y += 2;
        }
        doc.setFillColor(245, 243, 255);
        doc.roundedRect(14, p3Y, 182, lsdbaBoxH, 2, 2, 'F');
        doc.setDrawColor(196, 181, 253);
        doc.roundedRect(14, p3Y, 182, lsdbaBoxH, 2, 2, 'D');
        doc.setTextColor(76, 29, 149);
        doc.text(lsdbaLines, 18, p3Y + 4.0);
        p3Y += lsdbaBoxH + 2.5;
      }

      // Check PCLS Recycling Risk
      const primaryTax = exportTaxResult;
      const partnerPotsObj: InvestmentPots = sanitizePots(profile.partnerPots, DEFAULT_PARTNER_POTS);
      const partnerTax = profile.isCouplePlanning ? calculatePartnerUKTax(profile, partnerPotsObj) : undefined;

      const hasPriRecycling = primaryTax?.isPclsRecyclingRisk;
      const hasPartRecycling = partnerTax?.isPclsRecyclingRisk;
      const hasRecyclingRisk = hasPriRecycling || hasPartRecycling;

      if (hasRecyclingRisk) {
        p3Y += 2;
        const details = hasPriRecycling ? primaryTax?.pclsRecyclingDetails : partnerTax?.pclsRecyclingDetails;
        const memberName = hasPriRecycling ? primaryName : (partnerName || 'Partner');

        const pclsAmt = details?.pclsAmount || 0;
        const annContrib = details?.annualContributions || 0;
        const thresh = details?.threshold || 7500;

        const titleText = `WARNING: HMRC PCLS RECYCLING RULE RISK (Schedule 29) - ${memberName}`;
        const line1 = `• Upfront PCLS Extracted: £${(pclsAmt || 0).toLocaleString()} | Ongoing Pension Contributions: £${(annContrib || 0).toLocaleString()}/yr (HMRC Limit: £${(thresh || 0).toLocaleString()}/yr)`;
        const line2 = `• Schedule 29 Violation: Ongoing pension contributions exceed 30% of PCLS (or >£7,500/yr) during the PCLS window, triggering a potential 40%-55% unauthorized payment tax charge.`;
        const line3 = `• Action Required: Pause or reduce ongoing pension contributions below £${(thresh || 0).toLocaleString()}/yr during the 2-year recycling window, or redirect savings to ISAs or GIAs.`;

        doc.setFont('helvetica', 'normal');
        doc.setFontSize(7.5);
        const wrappedLine1: string[] = doc.splitTextToSize(line1, 174);
        const wrappedLine2: string[] = doc.splitTextToSize(line2, 174);
        const wrappedLine3: string[] = doc.splitTextToSize(line3, 174);

        const totalLinesCount = wrappedLine1.length + wrappedLine2.length + wrappedLine3.length;
        const warnBoxH = 11 + (totalLinesCount * 4.5);

        doc.setFillColor(254, 242, 242);
        doc.roundedRect(14, p3Y, 182, warnBoxH, 2.5, 2.5, 'F');
        doc.setDrawColor(248, 113, 113);
        doc.roundedRect(14, p3Y, 182, warnBoxH, 2.5, 2.5, 'D');

        doc.setFont('helvetica', 'bold');
        doc.setFontSize(8.5);
        doc.setTextColor(185, 28, 28);
        doc.text(titleText, 18, p3Y + 5.5);

        doc.setFont('helvetica', 'normal');
        doc.setFontSize(7.5);
        doc.setTextColor(153, 27, 27);

        let textY = p3Y + 10.5;
        [wrappedLine1, wrappedLine2, wrappedLine3].forEach((lines) => {
          lines.forEach((l) => {
            doc.text(l, 18, textY);
            textY += 4.5;
          });
        });

        p3Y += warnBoxH + 5;
      } else {
        p3Y += 3;
      }

      // MPAA (Money Purchase Annual Allowance) Trigger Concern & Protection Analysis
      const priMpaaTriggered = Boolean(profile.hasTriggeredMpaa);
      const partMpaaTriggered = Boolean(profile.partnerHasTriggeredMpaa);
      const priPensionContribNow = primaryTax?.totalPensionContributionsAnnual || 0;
      const partPensionContribNow = partnerTax?.totalPensionContributionsAnnual || 0;

      const priFirstTaxableRow = (projections || []).find((r) => (r.primaryPensionDrawdownTaxable || 0) > 0);
      const partFirstTaxableRow = profile.isCouplePlanning
        ? (projections || []).find((r) => (r.partnerPensionDrawdownTaxable || 0) > 0)
        : undefined;

      const priFirstTaxableAge = priFirstTaxableRow?.age;
      const partFirstTaxableAge = partFirstTaxableRow
        ? (partFirstTaxableRow.partnerAge ?? (partFirstTaxableRow.age + ((profile.partnerCurrentAge ?? currentAge) - currentAge)))
        : undefined;

      const priPreRetTaxable = priFirstTaxableAge !== undefined && priFirstTaxableAge < targetAge;
      const partTargetAgeVal = profile.partnerTargetRetirementAge ?? targetAge;
      const partPreRetTaxable = partFirstTaxableAge !== undefined && partFirstTaxableAge < partTargetAgeVal;
      const priMpaaExcessNow = priMpaaTriggered && priPensionContribNow > 10000;
      const partMpaaExcessNow = Boolean(profile.isCouplePlanning && partMpaaTriggered && partPensionContribNow > 10000);
      const hasMpaaHighRisk = priMpaaExcessNow || partMpaaExcessNow || priPreRetTaxable || partPreRetTaxable;

      const mpaaTitle = hasMpaaHighRisk
        ? 'MPAA TRIGGER CONCERN: £10,000/yr PENSION CONTRIBUTION RESTRICTION RISK'
        : 'MPAA (Money Purchase Annual Allowance) Trigger Analysis & Protection';

      const getPostTriggerSippTransferGross = (isPartner: boolean, triggerAge: number | undefined): number => {
        if (triggerAge === undefined) return 0;
        const baseCalYr = new Date().getFullYear();
        const ownerCurAge = isPartner ? (profile.partnerCurrentAge || currentAge) : currentAge;
        const triggerCalYr = baseCalYr + Math.max(0, triggerAge - ownerCurAge);
        let maxGross = 0;
        (profile.potTransfers || [])
          .filter((t) => t.enabled !== false && t.destinationPot === 'sipp' && (isPartner ? (t.destinationOwner || t.owner) === 'partner' : (t.destinationOwner || t.owner || 'primary') !== 'partner'))
          .forEach((t) => {
            const yr = t.transferDate ? Number(t.transferDate.slice(0, 4)) : (baseCalYr + Math.max(0, (t.transferAge ?? ownerCurAge) - ownerCurAge));
            if (yr >= triggerCalYr) {
              const gross = Math.round((t.amount || 0) * 1.25);
              if (gross > maxGross) maxGross = gross;
            }
          });
        return maxGross;
      };

      const priPostTriggerSippGross = getPostTriggerSippTransferGross(false, priFirstTaxableAge);
      const priPostTriggerSuffix = priPreRetTaxable
        ? ` — BEFORE Age ${targetAge} retirement!`
        : priPostTriggerSippGross > 0
        ? (priPostTriggerSippGross <= 10000
            ? `; planned £${priPostTriggerSippGross.toLocaleString()}/yr SIPP transfers remain within £10k cap`
            : `; WARNING: planned £${priPostTriggerSippGross.toLocaleString()}/yr SIPP transfers exceed £10k cap`)
        : '; regular contributions ceased';

      const priStatusStr = priMpaaTriggered
        ? `Triggered Today (£10,000/yr cap active; current contribs £${Math.round(priPensionContribNow).toLocaleString()}/yr)`
        : priFirstTaxableAge !== undefined
        ? `Not Triggered Today -> Triggered at Age ${priFirstTaxableAge} (1st taxable DC drawdown / UFPLS; £10k/yr cap applies thereafter${priPostTriggerSuffix})`
        : 'Not Triggered Today | No taxable DC drawdown projected';

      const mpaaLines: string[] = [
        `• ${primaryName}: ${priStatusStr}`,
      ];

      if (profile.isCouplePlanning) {
        const partFirstTaxablePrimaryAge = partFirstTaxableRow?.age;
        const partAgeNote = partFirstTaxablePrimaryAge !== undefined && partFirstTaxablePrimaryAge !== partFirstTaxableAge
          ? ` (${primaryName} Age ${partFirstTaxablePrimaryAge})`
          : '';
        const partPostTriggerSippGross = getPostTriggerSippTransferGross(true, partFirstTaxableAge);
        const partPostTriggerSuffix = partPreRetTaxable
          ? ` — BEFORE Age ${partTargetAgeVal} retirement!`
          : partPostTriggerSippGross > 0
          ? (partPostTriggerSippGross <= 10000
              ? `; planned £${partPostTriggerSippGross.toLocaleString()}/yr SIPP transfers remain within £10k cap`
              : `; WARNING: planned £${partPostTriggerSippGross.toLocaleString()}/yr SIPP transfers exceed £10k cap`)
          : '; regular contributions ceased';
        const partStatusStr = partMpaaTriggered
          ? `Triggered Today (£10,000/yr cap active; current contribs £${Math.round(partPensionContribNow).toLocaleString()}/yr)`
          : partFirstTaxableAge !== undefined
          ? `Not Triggered Today -> Triggered at Age ${partFirstTaxableAge}${partAgeNote} (1st taxable DC drawdown / UFPLS; £10k/yr cap applies thereafter${partPostTriggerSuffix})`
          : 'Not Triggered Today | No taxable DC drawdown projected';
        mpaaLines.push(`• ${partnerName || 'Partner'}: ${partStatusStr}`);
      }

      mpaaLines.push(
        '• Trigger Rule (Finance Act 2004): Taking just £1 of taxable flexible pension income (Flexi-Access Drawdown income or UFPLS) permanently triggers the £10,000/yr MPAA (down from £60,000/yr) with NO 3-year carry-forward permitted for future DC contributions.'
      );
      mpaaLines.push(
        '• Safe Non-Triggering Actions: Taking 25% Tax-Free PCLS alone (leaving 75% untouched in drawdown with £0 taxable withdrawal), Small Pots encashments (<=£10,000 per pot, max 3 personal pots), Lifetime Annuities, DB Pensions, and ISA/GIA/Cash withdrawals do NOT trigger MPAA.'
      );
      if (hasMpaaHighRisk) {
        mpaaLines.push(
          '• Action Required: Avoid taxable DC drawdown/UFPLS while earning or receiving >£10,000/yr in employer/personal pension contributions. Bridge pre-retirement years using ISAs, Cash, PCLS-only tranches, or Small Pots to preserve the £60,000/yr allowance.'
        );
      }

      doc.setFont('helvetica', 'normal');
      doc.setFontSize(7.2);
      const wrappedMpaaLines = mpaaLines.map((ln) => doc.splitTextToSize(ln, 174) as string[]);
      const totalMpaaLineCount = wrappedMpaaLines.reduce((sum, arr) => sum + arr.length, 0);
      const mpaaBoxH = 11 + totalMpaaLineCount * 3.8;

      if (p3Y + mpaaBoxH > 278) {
        doc.addPage();
        curPageNum++;
        renderPageHeader('Sec. 10 — MPAA Trigger & Pension Recycling', curPageNum);
        p3Y = 24;
      }

      if (hasMpaaHighRisk) {
        doc.setFillColor(255, 251, 235); // Amber-50
        doc.setDrawColor(245, 158, 11);  // Amber-500
      } else {
        doc.setFillColor(248, 250, 252); // Slate-50
        doc.setDrawColor(203, 213, 225); // Slate-300
      }
      doc.roundedRect(14, p3Y, 182, mpaaBoxH, 2.5, 2.5, 'FD');

      doc.setFont('helvetica', 'bold');
      doc.setFontSize(8.2);
      doc.setTextColor(hasMpaaHighRisk ? 180 : 30, hasMpaaHighRisk ? 83 : 41, hasMpaaHighRisk ? 9 : 59);
      doc.text(mpaaTitle, 18, p3Y + 5.5);

      doc.setFont('helvetica', 'normal');
      doc.setFontSize(7.2);
      doc.setTextColor(hasMpaaHighRisk ? 146 : 51, hasMpaaHighRisk ? 64 : 65, hasMpaaHighRisk ? 14 : 85);

      let mpaaY = p3Y + 10.5;
      wrappedMpaaLines.forEach((lines) => {
        lines.forEach((l) => {
          doc.text(l, 18, mpaaY);
          mpaaY += 3.8;
        });
      });

      p3Y += mpaaBoxH + 4;      // -------------------------------------------------------------------------
      // SECTION 10a: DYNAMIC OPTIMISER & MULTI-VARIABLE TAX MATRIX
      // -------------------------------------------------------------------------
      // Section 10a dedicated page for clean cockpit presentation
      doc.addPage();
      curPageNum++;
      renderPageHeader('Dynamic Optimiser — Multi-Variable Tax Cockpit', curPageNum);
      p3Y = 24;

      const optRetRows = (projections || []).filter((p) => p.isRetired && p.age <= horizonAge);
      const canonicalOptTaxMetrics = computeCanonicalDecumulationTaxMetrics(
        projections || [],
        Boolean(profile.isCouplePlanning),
        horizonAge
      );
      const optTotalGross = canonicalOptTaxMetrics.totalGross;
      const optTotalTax = canonicalOptTaxMetrics.totalTax;
      const optAvgRate = canonicalOptTaxMetrics.effectiveTaxRate;
      let optPaYears = 0;
      const baseCalYrOpt = new Date().getFullYear();
      optRetRows.forEach(r => {
        const yrsFromNowKpi = Math.max(0, r.age - currentAge);
        const inflFKpi = Math.pow(1 + (profile.expectedInflationRate || 2.5) / 100, yrsFromNowKpi);
        const effPaKpi = 12570 * getTaxBandInflationMultiplier(profile, baseCalYrOpt + yrsFromNowKpi, inflFKpi, baseCalYrOpt);
        const pGross = (r.primaryStatePensionReceived || 0) + (r.primaryDbPensionIncomeReceived || 0) + (r.primaryTaxableFixedIncomeReceived || 0) + (r.primaryAnnuityIncomeReceived || 0) + (r.primaryPensionDrawdownTaxable || 0);
        const qGross = (r.partnerStatePensionReceived || 0) + (r.partnerDbPensionIncomeReceived || 0) + (r.partnerTaxableFixedIncomeReceived || 0) + (r.partnerAnnuityIncomeReceived || 0) + (r.partnerPensionDrawdownTaxable || 0);
        if (pGross >= effPaKpi || (profile.isCouplePlanning && qGross >= effPaKpi)) optPaYears++;
      });
      const optPaRate = optRetRows.length > 0 ? (optPaYears / optRetRows.length) * 100 : 0;
      const optTaxSaved = Math.max(0, optTotalGross * 0.2 - optTotalTax);

      let optCoupleBalance: number | null = null;
      if (profile.isCouplePlanning) {
        const devs = optRetRows.map((r) => {
          const p = r.primaryNetIncome || 0, q = r.partnerNetIncome || 0, t = p + q;
          return t === 0 ? 0 : Math.abs(p / t - 0.5) * 100;
        });
        optCoupleBalance = devs.length > 0 ? devs.reduce((a, b) => a + b, 0) / devs.length : null;
      }

      const optMcSuccess = mcNormalPrelim?.successRate ?? 85;

      // Section 10a Title & Description
      doc.setTextColor(slateDark[0], slateDark[1], slateDark[2]);
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(10.5);
      recordTocPage('s10a');
      doc.text('10a. Dynamic Optimiser — Multi-Variable Tax Matrix & Cockpit (Nominal £)', 14, p3Y);

      doc.setFont('helvetica', 'normal');
      doc.setFontSize(7.5);
      doc.setTextColor(100, 116, 139);
      doc.text('Optimal withdrawal sequencing, 0% PA utilization, 20% basic rate smoothing, and spousal equalisation audit.', 14, p3Y + 4.5);

      p3Y += 7.5;

      // 1. KPI Strip (5 Pill Boxes)
      const kpiPaBase = profile.customTaxBands?.enabled ? (profile.customTaxBands.personalAllowance ?? 12570) : 12570;
      const kpiPaHousehold = Math.round(kpiPaBase * (profile.isCouplePlanning ? 2 : 1));
      const optKpis = [
        { label: 'Lifetime Tax Saved', val: `£${Math.round(optTaxSaved).toLocaleString()}`, sub: 'vs naive 20% flat gross*', color: [245, 158, 11] },
        { label: 'Avg Effective Tax Rate', val: `${optAvgRate.toFixed(1)}%`, sub: 'across retirement', color: [14, 165, 233] },
        { label: 'PA Capture Rate', val: `${optPaRate.toFixed(1)}%`, sub: `£${kpiPaHousehold.toLocaleString()} utilized`, color: [16, 185, 129] },
        { label: profile.isCouplePlanning ? 'Couple Income Balance' : 'Tax Bracket Smoothing', val: profile.isCouplePlanning ? `±${(optCoupleBalance ?? 0).toFixed(1)}%` : 'Optimized', sub: profile.isCouplePlanning ? 'deviation from 50/50' : '40% cliff bypass', color: [139, 92, 246] },
        { label: `MC Success Rate (${pdfMcRuns})`, val: `${optMcSuccess}%`, sub: 'solvency probability', color: [99, 102, 241] },
      ];

      const kpiPillW = 34.8;
      const kpiPillH = 14;
      optKpis.forEach((kp, kIdx) => {
        const kx = 14 + kIdx * (kpiPillW + 2);
        doc.setFillColor(slateLight[0], slateLight[1], slateLight[2]);
        doc.roundedRect(kx, p3Y, kpiPillW, kpiPillH, 2, 2, 'F');
        doc.setDrawColor(226, 232, 240);
        doc.roundedRect(kx, p3Y, kpiPillW, kpiPillH, 2, 2, 'D');

        doc.setFillColor(kp.color[0], kp.color[1], kp.color[2]);
        doc.circle(kx + 4, p3Y + 4.5, 1.5, 'F');

        doc.setFont('helvetica', 'bold');
        doc.setFontSize(5.5);
        doc.setTextColor(100, 116, 139);
        doc.text(kp.label, kx + 7.5, p3Y + 5);

        doc.setFont('helvetica', 'bold');
        doc.setFontSize(8.5);
        doc.setTextColor(slateDark[0], slateDark[1], slateDark[2]);
        doc.text(kp.val, kx + 4, p3Y + 9.5);

        doc.setFont('helvetica', 'normal');
        doc.setFontSize(5);
        doc.setTextColor(148, 163, 184);
        doc.text(kp.sub, kx + 4, p3Y + 12.5);
      });

      p3Y += kpiPillH + 4;

      // 2. Scorecard & Visual 5-Axis Spider Radar Chart Box
      const optBoxH = 70;
      doc.setFillColor(248, 250, 252);
      doc.roundedRect(14, p3Y, 182, optBoxH, 2.5, 2.5, 'F');
      doc.setDrawColor(203, 213, 225);
      doc.roundedRect(14, p3Y, 182, optBoxH, 2.5, 2.5, 'D');

      // Left Column: Multi-Objective Plan Scorecard (Width 84mm)
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(7.5);
      doc.setTextColor(slateDark[0], slateDark[1], slateDark[2]);
      doc.text('Multi-Objective Plan Scorecard (0–100)', 18, p3Y + 5.5);

      const taxEffScore = optTotalGross > 0 ? Math.min(100, Math.max(0, Math.round((1 - optTotalTax / optTotalGross) * 100))) : 80;
      const longevityScore = optMcSuccess;
      const ihtEndRow = optRetRows[optRetRows.length - 1];
      const ihtEndAge = ihtEndRow?.age ?? horizonAge;
      const ihtEvalRaw = calculateIhtAtAge(profile, ihtEndRow, ihtEndAge);
      const ihtEvalFinal = ihtEvalRaw.isSpouseTransfer
        ? calculateIhtAtAge(
            { ...profile, ihtSettings: { ...(profile.ihtSettings || {}), nonPensionBeneficiary: 'descendants' } as any },
            ihtEndRow,
            ihtEndAge
          )
        : ihtEvalRaw;
      const effIhtSharePct =
        ihtEvalFinal.grossEstateValuation > 0
          ? (ihtEvalFinal.netIhtLiability / ihtEvalFinal.grossEstateValuation) * 100
          : 0;
      const ihtScore = Math.min(100, Math.max(0, Math.round(100 - effIhtSharePct * 2.5)));
      const firstRetActualOutflow = Math.max(0, (optRetRows[0]?.totalWithdrawalAmount || 0) - (optRetRows[0]?.pclsReinvestedToPots || 0));
      const volScore = Math.min(100, Math.max(0, Math.round((3.5 / Math.max(firstRetActualOutflow / (optRetRows[0]?.totalPot || 1) * 100, 0.1)) * 70)));
      const guaranteedFloor = planInsights.scorecard.guaranteedFloorAmount;
      const floorScore = Math.min(100, Math.max(0, Math.round((guaranteedFloor / Math.max(profile.targetRetirementIncomeAnnual || 30000, 1)) * 100)));

      const radarItems = [
        { label: 'Tax Efficiency', score: taxEffScore, desc: 'Minimizes higher rate leakage' },
        { label: 'Longevity Safety', score: longevityScore, desc: `${pdfMcRuns.toLocaleString()}-sim Monte Carlo survival` },
        { label: 'IHT Preservation', score: ihtScore, desc: 'Estate value vs Nil-Rate Band' },
        { label: 'Volatility Resilience', score: volScore, desc: 'Safety margin vs 3.5% UK SWR' },
        { label: 'Guaranteed Floor', score: floorScore, desc: 'Statutory State + DB + Annuity' },
      ];

      radarItems.forEach((ri, rIdx) => {
        const ry = p3Y + 9 + rIdx * 11.4;
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(6.5);
        doc.setTextColor(51, 65, 85);
        doc.text(ri.label, 18, ry + 2.5);

        const scoreColor = ri.score >= 70 ? [16, 185, 129] : ri.score >= 45 ? [245, 158, 11] : [239, 68, 68];
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(6.5);
        doc.setTextColor(scoreColor[0], scoreColor[1], scoreColor[2]);
        doc.text(`${ri.score}/100`, 88, ry + 2.5);

        // Progress Bar
        doc.setFillColor(226, 232, 240);
        doc.roundedRect(18, ry + 4, 76, 2.5, 1, 1, 'F');
        doc.setFillColor(scoreColor[0], scoreColor[1], scoreColor[2]);
        doc.roundedRect(18, ry + 4, Math.max(1, (76 * ri.score) / 100), 2.5, 1, 1, 'F');

        doc.setFont('helvetica', 'normal');
        doc.setFontSize(5);
        doc.setTextColor(148, 163, 184);
        doc.text(ri.desc, 18, ry + 9.2);
      });

      // Divider Line between Scorecard and Radar Chart
      doc.setDrawColor(226, 232, 240);
      doc.line(99, p3Y + 4, 99, p3Y + optBoxH - 4);

      // Right Column: Visual 5-Axis Spider Radar Chart (Width 97mm)
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(7.5);
      doc.setTextColor(slateDark[0], slateDark[1], slateDark[2]);
      doc.text('Plan Optimization Radar Chart', 103, p3Y + 5.5);

      const radarCx = 146;
      const radarCy = p3Y + 36.5;
      const radarR = 21; // Radius in mm

      // 5 Angles (in degrees): 0: -90 (Top), 1: -18 (Top-Right), 2: 54 (Bottom-Right), 3: 126 (Bottom-Left), 4: 198 (Top-Left)
      const radarAngles = [-90, -18, 54, 126, 198];
      const radarScores = [taxEffScore, longevityScore, ihtScore, volScore, floorScore];

      // Draw concentric pentagon grid rings (25%, 50%, 75%, 100%)
      const gridLevels = [0.25, 0.5, 0.75, 1.0];
      doc.setDrawColor(226, 232, 240);
      doc.setLineWidth(0.25);
      gridLevels.forEach((gl) => {
        for (let a = 0; a < 5; a++) {
          const a1 = (radarAngles[a] * Math.PI) / 180;
          const a2 = (radarAngles[(a + 1) % 5] * Math.PI) / 180;
          const x1 = radarCx + gl * radarR * Math.cos(a1);
          const y1 = radarCy + gl * radarR * Math.sin(a1);
          const x2 = radarCx + gl * radarR * Math.cos(a2);
          const y2 = radarCy + gl * radarR * Math.sin(a2);
          doc.line(x1, y1, x2, y2);
        }
      });

      // Draw 5 spoke lines from center to outer ring
      doc.setDrawColor(203, 213, 225);
      doc.setLineWidth(0.3);
      for (let a = 0; a < 5; a++) {
        const rad = (radarAngles[a] * Math.PI) / 180;
        const xOuter = radarCx + radarR * Math.cos(rad);
        const yOuter = radarCy + radarR * Math.sin(rad);
        doc.line(radarCx, radarCy, xOuter, yOuter);
      }

      // Calculate user score vertices
      const scoreVertices = radarScores.map((sc, sIdx) => {
        const rad = (radarAngles[sIdx] * Math.PI) / 180;
        const rDist = (radarR * Math.max(5, Math.min(100, sc))) / 100;
        return {
          x: radarCx + rDist * Math.cos(rad),
          y: radarCy + rDist * Math.sin(rad),
        };
      });

      // Draw filled radar polygon (using 5 filled triangles from center)
      doc.setFillColor(224, 231, 255); // Indigo light fill
      for (let v = 0; v < 5; v++) {
        const v1 = scoreVertices[v];
        const v2 = scoreVertices[(v + 1) % 5];
        doc.triangle(radarCx, radarCy, v1.x, v1.y, v2.x, v2.y, 'F');
      }

      // Draw radar boundary outline
      doc.setDrawColor(99, 102, 241);
      doc.setLineWidth(0.8);
      for (let v = 0; v < 5; v++) {
        const v1 = scoreVertices[v];
        const v2 = scoreVertices[(v + 1) % 5];
        doc.line(v1.x, v1.y, v2.x, v2.y);
      }

      // Draw vertex marker dots
      scoreVertices.forEach((sv) => {
        doc.setFillColor(99, 102, 241);
        doc.circle(sv.x, sv.y, 0.9, 'F');
      });

      // Axis labels & scores around the radar
      const axisLabels = [
        { name: 'Tax Efficiency', score: taxEffScore, x: radarCx - 14, y: radarCy - radarR - 2.5 },
        { name: 'Longevity', score: longevityScore, x: radarCx + radarR + 2, y: radarCy - 6 },
        { name: 'IHT Pres.', score: ihtScore, x: radarCx + 9, y: radarCy + radarR + 4.5 },
        { name: 'Volatility', score: volScore, x: radarCx - 26, y: radarCy + radarR + 4.5 },
        { name: 'Floor', score: floorScore, x: radarCx - radarR - 16, y: radarCy - 6 },
      ];

      doc.setFont('helvetica', 'bold');
      doc.setFontSize(5.5);
      axisLabels.forEach((al) => {
        doc.setTextColor(71, 85, 105);
        doc.text(al.name, al.x, al.y);
        doc.setTextColor(99, 102, 241);
        doc.text(`(${al.score})`, al.x + doc.getTextWidth(al.name) + 1, al.y);
      });

      p3Y += optBoxH + 4;

      // 3. Milestone Tax Matrix Audit Table Container
      const matBoxH = 46;
      doc.setFillColor(248, 250, 252);
      doc.roundedRect(14, p3Y, 182, matBoxH, 2.5, 2.5, 'F');
      doc.setDrawColor(203, 213, 225);
      doc.roundedRect(14, p3Y, 182, matBoxH, 2.5, 2.5, 'D');

      doc.setFont('helvetica', 'bold');
      doc.setFontSize(7.5);
      doc.setTextColor(slateDark[0], slateDark[1], slateDark[2]);
      doc.text('Key Milestone Annual Tax Matrix Audit', 18, p3Y + 5.5);

      // Table Header
      const matThY = p3Y + 8;
      doc.setFillColor(241, 245, 249);
      doc.rect(18, matThY, 174, 5, 'F');
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(5.8);
      doc.setTextColor(71, 85, 105);
      doc.text('Age (Year)', 22, matThY + 3.5);
      doc.text('Fixed Inc', 54, matThY + 3.5, { align: 'right' });
      doc.text('Gross Draw', 76, matThY + 3.5, { align: 'right' });
      doc.text('0% PA (Free)', 104, matThY + 3.5, { align: 'right' });
      doc.text('20% Basic', 132, matThY + 3.5, { align: 'right' });
      doc.text('40% Higher', 162, matThY + 3.5, { align: 'right' });
      doc.text('Tax Paid', 188, matThY + 3.5, { align: 'right' });

      const auditAges = [
        targetAge,
        Math.min(horizonAge, targetAge + 5),
        profile.statePensionAge || 67,
        Math.min(horizonAge, 75),
        horizonAge,
      ].filter((a, idx, arr) => arr.indexOf(a) === idx && a >= targetAge && a <= horizonAge);

      auditAges.forEach((aAge, aIdx) => {
        const aRow = optRetRows.find((r) => r.age === aAge) || optRetRows[Math.min(optRetRows.length - 1, aIdx)];
        if (!aRow) return;
        const rY = matThY + 5 + aIdx * 6;
        if (aIdx % 2 === 1) {
          doc.setFillColor(248, 250, 252);
          doc.rect(18, rY - 0.8, 174, 5.8, 'F');
        }

        const fixedIncD =
          (aRow.primaryStatePensionReceived || 0) +
          (aRow.partnerStatePensionReceived || 0) +
          (aRow.primaryDbPensionIncomeReceived || 0) +
          (aRow.partnerDbPensionIncomeReceived || 0) +
          (aRow.primaryTaxableFixedIncomeReceived || 0) +
          (aRow.partnerTaxableFixedIncomeReceived || 0) +
          (aRow.primaryTaxFreeFixedIncomeReceived || 0) +
          (aRow.partnerTaxFreeFixedIncomeReceived || 0) +
          (aRow.primaryAnnuityIncomeReceived || 0) +
          (aRow.partnerAnnuityIncomeReceived || 0);
        const grossD = Math.max(0, (aRow.totalWithdrawalAmount || 0) - (aRow.pclsReinvestedToPots || 0));
        const taxableIncomeD =
          (aRow.primaryStatePensionReceived || 0) +
          (aRow.partnerStatePensionReceived || 0) +
          (aRow.primaryDbPensionIncomeReceived || 0) +
          (aRow.partnerDbPensionIncomeReceived || 0) +
          (aRow.primaryTaxableFixedIncomeReceived || 0) +
          (aRow.partnerTaxableFixedIncomeReceived || 0) +
          (aRow.primaryAnnuityIncomeReceived || 0) +
          (aRow.partnerAnnuityIncomeReceived || 0) +
          (aRow.primaryPensionDrawdownTaxable || 0) +
          (aRow.partnerPensionDrawdownTaxable || 0);
        const yrsFromNowD = Math.max(0, aRow.age - currentAge);
        const inflFD = Math.pow(1 + (profile.expectedInflationRate || 2.5) / 100, yrsFromNowD);
        const bandIndexMult = getTaxBandInflationMultiplier(profile, baseCalYrOpt + yrsFromNowD, inflFD, baseCalYrOpt);
        const coupleMult = profile.isCouplePlanning ? 2 : 1;
        const paBaseD = profile.customTaxBands?.enabled ? (profile.customTaxBands.personalAllowance ?? 12570) : 12570;
        const isScotOpt = profile.taxRegion === 'scotland';
        const basicWidthD = profile.customTaxBands?.enabled
          ? (isScotOpt ? (profile.customTaxBands.scotIntermediateThreshold ?? 31092) : (profile.customTaxBands.basicRateThreshold ?? 37700))
          : (isScotOpt ? 31092 : 37700);
        const effPaCap = paBaseD * bandIndexMult * coupleMult;
        const effBasicCeil = (paBaseD + basicWidthD) * bandIndexMult * coupleMult;
        const paD = Math.min(taxableIncomeD, effPaCap);
        const basicD = Math.min(Math.max(0, taxableIncomeD - effPaCap), effBasicCeil - effPaCap);
        const highD = Math.max(0, taxableIncomeD - effBasicCeil);
        const taxPaidD = aRow.totalTaxPaid || 0;

        doc.setFont('helvetica', 'bold');
        doc.setFontSize(5.8);
        doc.setTextColor(30, 41, 59);
        doc.text(`Age ${aRow.age} (${aRow.year})`, 22, rY + 3.5);

        doc.setFont('helvetica', 'normal');
        doc.setFontSize(5.8);
        doc.setTextColor(71, 85, 105);
        doc.text(`£${Math.round(fixedIncD).toLocaleString()}`, 54, rY + 3.5, { align: 'right' });
        doc.text(`£${Math.round(grossD).toLocaleString()}`, 76, rY + 3.5, { align: 'right' });

        doc.setTextColor(16, 185, 129);
        doc.text(`£${Math.round(paD).toLocaleString()}`, 104, rY + 3.5, { align: 'right' });

        doc.setTextColor(14, 165, 233);
        doc.text(basicD > 0 ? `£${Math.round(basicD).toLocaleString()}` : '—', 132, rY + 3.5, { align: 'right' });

        doc.setTextColor(highD > 0 ? 225 : 148, highD > 0 ? 29 : 163, highD > 0 ? 72 : 184);
        doc.text(highD > 0 ? `£${Math.round(highD).toLocaleString()}` : '£0', 162, rY + 3.5, { align: 'right' });

        doc.setFont('helvetica', 'bold');
        doc.setTextColor(taxPaidD > 0 ? 51 : 16, taxPaidD > 0 ? 65 : 185, taxPaidD > 0 ? 85 : 129);
        doc.text(`£${Math.round(taxPaidD).toLocaleString()}`, 188, rY + 3.5, { align: 'right' });
      });

      p3Y += matBoxH + 4;

      // 4. Optimal Withdrawal Streamgraph (Bar Chart)
      const streamBoxH = 48;
      doc.setFillColor(248, 250, 252);
      doc.roundedRect(14, p3Y, 182, streamBoxH, 2.5, 2.5, 'F');
      doc.setDrawColor(203, 213, 225);
      doc.roundedRect(14, p3Y, 182, streamBoxH, 2.5, 2.5, 'D');

      doc.setFont('helvetica', 'bold');
      doc.setFontSize(7.5);
      doc.setTextColor(slateDark[0], slateDark[1], slateDark[2]);
      doc.text('Optimal Withdrawal Streamgraph', 18, p3Y + 5.5);

      const PA = 12570;
      const BASIC_CEIL = 50270;
      
      const streamData = optRetRows.map(r => {
        let sp = (r.primaryStatePensionReceived || 0) + (r.partnerStatePensionReceived || 0);
        let isaDrawdown = (r.primaryIsaDrawdown || 0) + (r.partnerIsaDrawdown || 0);
        let cashWithdrawal = (r.primaryCashDrawdown || 0) + (r.partnerCashDrawdown || 0) + (r.primaryTaxFreeFixedIncomeReceived || 0) + (r.partnerTaxFreeFixedIncomeReceived || 0) + (r.primaryGiltLadderIncomeReceived || 0) + (r.partnerGiltLadderIncomeReceived || 0);
        let pensionTaxFree = Math.max(0, ((r.primaryPensionDrawdownTaxFree || 0) + (r.partnerPensionDrawdownTaxFree || 0)) - (r.pclsReinvestedToPots || 0));
        const yrsFromNowS = Math.max(0, r.age - currentAge);
        const inflFS = Math.pow(1 + (profile.expectedInflationRate || 2.5) / 100, yrsFromNowS);
        const bandIndexMultS = getTaxBandInflationMultiplier(profile, baseCalYrOpt + yrsFromNowS, inflFS, baseCalYrOpt);
        let paCap = (profile.isCouplePlanning ? PA * 2 : PA) * bandIndexMultS;
        let basicCap = (profile.isCouplePlanning ? BASIC_CEIL * 2 : BASIC_CEIL) * bandIndexMultS;
        let taxableRemaining = (r.primaryDbPensionIncomeReceived || 0) + (r.partnerDbPensionIncomeReceived || 0) + (r.primaryTaxableFixedIncomeReceived || 0) + (r.partnerTaxableFixedIncomeReceived || 0) + (r.primaryAnnuityIncomeReceived || 0) + (r.partnerAnnuityIncomeReceived || 0) + (r.primaryPensionDrawdownTaxable || 0) + (r.partnerPensionDrawdownTaxable || 0);
        
        let paAlloc = Math.min(sp + taxableRemaining, paCap);
        let basicAlloc = Math.min(Math.max(0, sp + taxableRemaining - paCap), basicCap - paCap);
        let higherAlloc = Math.max(0, sp + taxableRemaining - basicCap);
        let taxFreeAlloc = isaDrawdown + cashWithdrawal + pensionTaxFree;
        
        return {
          age: r.age,
          pa: paAlloc,
          basic: basicAlloc,
          higher: higherAlloc,
          taxFree: taxFreeAlloc,
          total: paAlloc + basicAlloc + higherAlloc + taxFreeAlloc
        };
      });

      const maxStreamVal = Math.max(...streamData.map(d => d.total), 1);
      const chartW = 167;
      const chartH = 26;
      const chartX = 25;
      const chartY = p3Y + 12;
      const streamBarW = chartW / Math.max(1, streamData.length);

      // Draw Grid Lines
      doc.setDrawColor(226, 232, 240);
      doc.setLineWidth(0.2);
      [0, 0.5, 1].forEach(tick => {
        const lineY = chartY + chartH - (tick * chartH);
        doc.line(chartX, lineY, chartX + chartW, lineY);
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(4.5);
        doc.setTextColor(148, 163, 184);
        doc.text(`£${Math.round(maxStreamVal * tick).toLocaleString()}`, chartX - 1, lineY + 1.5, { align: 'right' });
      });

      streamData.forEach((d, i) => {
        const bx = chartX + i * streamBarW;
        let currentY = chartY + chartH;

        // Draw PA (Green)
        if (d.pa > 0) {
          const bh = (d.pa / maxStreamVal) * chartH;
          currentY -= bh;
          doc.setFillColor(16, 185, 129); // emerald-500
          doc.rect(bx, currentY, Math.max(0.5, streamBarW - 0.2), bh, 'F');
        }

        // Draw Basic (Blue)
        if (d.basic > 0) {
          const bh = (d.basic / maxStreamVal) * chartH;
          currentY -= bh;
          doc.setFillColor(14, 165, 233); // sky-500
          doc.rect(bx, currentY, Math.max(0.5, streamBarW - 0.2), bh, 'F');
        }

        // Draw Higher (Red)
        if (d.higher > 0) {
          const bh = (d.higher / maxStreamVal) * chartH;
          currentY -= bh;
          doc.setFillColor(239, 68, 68); // red-500
          doc.rect(bx, currentY, Math.max(0.5, streamBarW - 0.2), bh, 'F');
        }

        // Draw TaxFree (Indigo)
        if (d.taxFree > 0) {
          const bh = (d.taxFree / maxStreamVal) * chartH;
          currentY -= bh;
          doc.setFillColor(99, 102, 241); // indigo-500
          doc.rect(bx, currentY, Math.max(0.5, streamBarW - 0.2), bh, 'F');
        }

        if (i % 5 === 0 || i === streamData.length - 1) {
          doc.setFont('helvetica', 'normal');
          doc.setFontSize(4.5);
          doc.setTextColor(100, 116, 139);
          doc.text(`${d.age}`, bx + (streamBarW/2), chartY + chartH + 3, { align: 'center' });
        }
      });

      // Streamgraph Color Legend (bottom)
      const matLegY = p3Y + streamBoxH - 5.5;
      doc.setFontSize(5.2);
      doc.setFont('helvetica', 'bold');

      doc.setFillColor(16, 185, 129);
      doc.rect(22, matLegY, 3.5, 1.8, 'F');
      doc.setTextColor(71, 85, 105);
      doc.text('0% PA Capture', 27, matLegY + 1.5);

      doc.setFillColor(14, 165, 233);
      doc.rect(68, matLegY, 3.5, 1.8, 'F');
      doc.text('20% Basic Rate', 73, matLegY + 1.5);

      doc.setFillColor(239, 68, 68);
      doc.rect(114, matLegY, 3.5, 1.8, 'F');
      doc.text('40% Leakage (£0 Goal)', 119, matLegY + 1.5);

      doc.setFillColor(99, 102, 241);
      doc.rect(156, matLegY, 3.5, 1.8, 'F');
      doc.text('Tax-Free ISA Shielding', 161, matLegY + 1.5);

      p3Y += matBoxH + 3.5;

      // Indexed vs Prolonged-Frozen UK Tax Threshold Sensitivity (FIX-16)
      const pdfValidationReport = buildModelValidationReport(profile, pots, projections || [], profile.name || 'Active Plan');
      const taxCmpPdf = pdfValidationReport.taxThresholdComparison;
      if (p3Y + 13 <= 274) {
        doc.setFillColor(248, 250, 252);
        doc.setDrawColor(203, 213, 225);
        doc.roundedRect(14, p3Y, 182, 11, 2, 2, 'FD');
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(6.4);
        doc.setTextColor(30, 41, 59);
        doc.text(`Tax-Threshold Fiscal-Drag Comparison (Active Policy: ${taxCmpPdf.activePolicyLabel}):`, 17, p3Y + 4.2);
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(6.0);
        doc.setTextColor(71, 85, 105);
        doc.text(
          `CPI-Indexed Thresholds: £${taxCmpPdf.indexedLifetimeTaxNominal.toLocaleString()} Nom.  |  Prolonged-Frozen Thresholds: £${taxCmpPdf.frozenLifetimeTaxNominal.toLocaleString()} Nom.  |  Lifetime Fiscal-Drag Delta: ${taxCmpPdf.lifetimeTaxDeltaNominal >= 0 ? '+' : '-'}£${Math.abs(taxCmpPdf.lifetimeTaxDeltaNominal).toLocaleString()} Nom. (${taxCmpPdf.lifetimeTaxDeltaReal >= 0 ? '+' : '-'}£${Math.abs(taxCmpPdf.lifetimeTaxDeltaReal).toLocaleString()} Today's £; Peak Age ${taxCmpPdf.peakAnnualDeltaAge}: £${Math.abs(taxCmpPdf.peakAnnualTaxDeltaNominal).toLocaleString()}/yr).`,
          17,
          p3Y + 8.3
        );
        p3Y += 13;
      }

      // 4. Tax-Smoothing & 60% Trap Mitigation Insight Pill
      doc.setFillColor(240, 253, 244);
      doc.roundedRect(14, p3Y, 182, 8.5, 2, 2, 'F');
      doc.setDrawColor(187, 247, 208);
      doc.roundedRect(14, p3Y, 182, 8.5, 2, 2, 'D');

      doc.setFont('helvetica', 'bold');
      doc.setFontSize(7);
      doc.setTextColor(5, 150, 105);
      doc.text('[OK] Multi-Band Drawdown Smoothing & Tax Trap Shielding Active', 18, p3Y + 3.5);

      doc.setFont('helvetica', 'normal');
      doc.setFontSize(6.2);
      doc.text('Drawdowns capture the £12,570 Personal Allowance, smooth across the 20% basic rate band, and preserve tax-free ISAs for discretionary spending.', 18, p3Y + 6.8);

      p3Y += 12.5;

      // -------------------------------------------------------------------------
      // SECTION 10b: EFFECTIVE WITHDRAWAL RATE TRAJECTORY CHART (SWR & GUARDRAILS)
      // -------------------------------------------------------------------------
      // Check if Section 10b needs a fresh page
      if (p3Y > 175) {
        doc.addPage();
        curPageNum++;
        renderPageHeader('Retirement Strategy & Withdrawal Rate Trajectory', curPageNum);
        p3Y = 24;
      } else {
        p3Y += 2;
      }

      const swrRetiredYears = (projections || []).filter((p) => p.isRetired);
      const swrInfRateDecimal = (profile.expectedInflationRate ?? 2.5) / 100;
      const swrChartData = swrRetiredYears.map((p) => {
        const totalPortfolio = p.totalPot || 0;
        const grossDrawdown = p.totalWithdrawalAmount > 0
          ? p.totalWithdrawalAmount
          : (p.pensionDrawdown || 0) + (p.isaDrawdown || 0) + (p.cashDrawdown || 0);
        // Exclude internal PCLS->ISA/pot transfers (not a drawdown), but INCLUDE maturing gilt ladder capital consumed
        const pclsReinvested = p.pclsReinvestedToPots || 0;
        const giltCapitalConsumed = p.giltLadderIncomeReceived || 0;
        const actualPortfolioOutflow = Math.max(0, grossDrawdown - pclsReinvested) + giltCapitalConsumed;
        const recurringDrawdown = Math.max(
          0,
          grossDrawdown - Math.max(p.pclsTaxFreeDrawnThisYear || 0, pclsReinvested) - (p.annualIncomeExcess || 0)
        ) + giltCapitalConsumed;
        // Reinvested PCLS remains inside totalPortfolio (moved from Pension to ISA/pots), so add back only actual outflow
        const startingPortfolio = totalPortfolio + actualPortfolioOutflow;
        const effectiveSwr = startingPortfolio > 0
          ? Math.min(30, Math.max(0, (recurringDrawdown / startingPortfolio) * 100))
          : 0;
        // OUT-08: Separate Gross Pension Withdrawal Rate (incl. internal PCLS->ISA transfers) & Net Consumption Funding Rate
        const grossPensionOutflow = (p.pensionDrawdown || 0) + (p.pclsReinvestedToPots || 0);
        const grossPensionWrPct = startingPortfolio > 0
          ? Math.min(30, Math.max(0, (grossPensionOutflow / startingPortfolio) * 100))
          : 0;
        const guaranteedAndOtherInc = (p.statePensionReceived || 0) + (p.dbPensionIncomeReceived || 0) + (p.annuityIncomeReceived || 0) + (p.fixedIncomeReceived || 0);
        const netConsumptionFundedByPortfolio = Math.max(0, Math.min(p.targetRetirementIncome || 0, p.netLivingIncome ?? p.netRetirementIncome ?? 0) - guaranteedAndOtherInc);
        const netConsumptionFundingPct = startingPortfolio > 0
          ? Math.min(30, Math.max(0, (netConsumptionFundedByPortfolio / startingPortfolio) * 100))
          : 0;
        // Measure annual Nominal & Real portfolio wealth change directly from the authoritative year-on-year ledger (W_t / W_{t-1} - 1)
        // so positive/negative year counts and consecutive real-decline streaks reconcile 1:1 with the exported CSV/Excel balances.
        const fullIdx = (projections || []).findIndex((row) => row.age === p.age);
        const prevPot = fullIdx > 0 ? (projections[fullIdx - 1].totalPot || 0) : startingPortfolio;
        const rawLedgerNomPct = prevPot > 0
          ? ((totalPortfolio - prevPot) / prevPot) * 100
          : (startingPortfolio > 0 ? (((p.estimatedPotGrowth || 0) - actualPortfolioOutflow) / startingPortfolio) * 100 : 0);
        const rawLedgerRealPct = (((1 + rawLedgerNomPct / 100) / (1 + swrInfRateDecimal)) - 1) * 100;
        const netWealthChangePct = Math.max(-25, Math.min(25, rawLedgerNomPct));
        return {
          age: p.age,
          year: p.year,
          effectiveSwr: Number(effectiveSwr.toFixed(2)),
          grossPensionWrPct: Number(grossPensionWrPct.toFixed(2)),
          netConsumptionFundingPct: Number(netConsumptionFundingPct.toFixed(2)),
          netWealthChangePct: Number(netWealthChangePct.toFixed(2)),
          rawNomChangePct: rawLedgerNomPct,
          rawRealChangePct: rawLedgerRealPct,
          totalPortfolio: Math.round(totalPortfolio),
          totalDrawdown: Math.round(recurringDrawdown),
        };
      });

      const peakSwrItem = swrChartData.reduce(
        (max, item) => (item.effectiveSwr > max.effectiveSwr ? item : max),
        { age: targetAge, effectiveSwr: 0, year: new Date().getFullYear() }
      );

      const swrTotalRetiredYears = swrChartData.length;
      const swrRealChanges = swrChartData.map((d) => d.rawRealChangePct);
      const swrGrowingYears = swrChartData.filter((d) => d.rawNomChangePct >= 0).length;
      const swrNegativeYears = swrTotalRetiredYears - swrGrowingYears;
      const swrRealGrowingYears = swrRealChanges.filter((r) => r >= 0).length;
      const swrRealNegativeYears = swrTotalRetiredYears - swrRealGrowingYears;
      const swrAvgNetChange = swrTotalRetiredYears > 0
        ? Number((swrChartData.reduce((s, d) => s + d.rawNomChangePct, 0) / swrTotalRetiredYears).toFixed(2))
        : 0;
      const swrAvgRealChange = swrTotalRetiredYears > 0
        ? Number((swrRealChanges.reduce((s, r) => s + r, 0) / swrTotalRetiredYears).toFixed(2))
        : 0;
      let swrLongestNegStreak = 0;
      let swrCurNegStreak = 0;
      for (const d of swrChartData) {
        if (d.rawNomChangePct < 0) {
          swrCurNegStreak += 1;
          if (swrCurNegStreak > swrLongestNegStreak) swrLongestNegStreak = swrCurNegStreak;
        } else {
          swrCurNegStreak = 0;
        }
      }
      let swrLongestRealNegStreak = 0;
      let swrCurRealNegStreak = 0;
      for (const r of swrRealChanges) {
        if (r < 0) {
          swrCurRealNegStreak += 1;
          if (swrCurRealNegStreak > swrLongestRealNegStreak) swrLongestRealNegStreak = swrCurRealNegStreak;
        } else {
          swrCurRealNegStreak = 0;
        }
      }
      const minNetChangePctPdf = swrChartData.reduce((m, d) => Math.min(m, d.netWealthChangePct), 0);
      const maxNetChangePctPdf = swrChartData.reduce((m, d) => Math.max(m, d.netWealthChangePct), 0);
      const maxGrossPensionWrPdf = swrChartData.reduce((m, d) => Math.max(m, d.grossPensionWrPct), 0);

      const rawSwrPeakY = Math.max(peakSwrItem.effectiveSwr, maxNetChangePctPdf, Math.min(20, maxGrossPensionWrPdf));
      const swrYMax = Math.min(24, Math.max(8, Math.ceil((rawSwrPeakY * 1.18) / 2) * 2));
      const swrYMin = minNetChangePctPdf < 0 ? Math.max(-16, Math.floor((minNetChangePctPdf * 1.15) / 2) * 2) : 0;

      doc.setTextColor(slateDark[0], slateDark[1], slateDark[2]);
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(10.5);
      recordTocPage('s10b');
      doc.text('10b. Effective Withdrawal Rate & Net Portfolio Change After Spending (%)', 14, p3Y);

      doc.setFont('helvetica', 'normal');
      doc.setFontSize(7.2);
      const firstRetRowSwr = swrRetiredYears[0];
      const firstRetGiltAmt = firstRetRowSwr?.giltLadderIncomeReceived || 0;
      const firstRetEconSwr = swrChartData[0]?.effectiveSwr ?? 0;
      let residualSwrSuffix = '';
      if (firstRetRowSwr && firstRetGiltAmt > 100) {
        const firstGrossD = firstRetRowSwr.totalWithdrawalAmount > 0
          ? firstRetRowSwr.totalWithdrawalAmount
          : (firstRetRowSwr.pensionDrawdown || 0) + (firstRetRowSwr.isaDrawdown || 0) + (firstRetRowSwr.cashDrawdown || 0);
        const firstPclsReinv = firstRetRowSwr.pclsReinvestedToPots || 0;
        const firstNonGiltDraw = Math.max(0, firstGrossD - Math.max(firstRetRowSwr.pclsTaxFreeDrawnThisYear || 0, firstPclsReinv) - (firstRetRowSwr.annualIncomeExcess || 0));
        const firstStartPot = (firstRetRowSwr.totalPot || 0) + Math.max(0, firstGrossD - firstPclsReinv) + firstRetGiltAmt;
        const firstResidualSwr = firstStartPot > 0 ? ((firstNonGiltDraw / firstStartPot) * 100).toFixed(2) : '0.00';
        residualSwrSuffix = ` | Age ${firstRetRowSwr.age} Economic SWR: ${firstRetEconSwr.toFixed(2)}% (Residual non-gilt draw: ${firstResidualSwr}%)`;
      }
      doc.setTextColor(100, 116, 139);
      const swrSubStr = `Economic SWR (incl. gilt principal, excl. PCLS->ISA) & Portfolio Change (Nom ${swrAvgNetChange >= 0 ? '+' : ''}${swrAvgNetChange}% | Real ${swrAvgRealChange >= 0 ? '+' : ''}${swrAvgRealChange}%/yr)${residualSwrSuffix}.`;
      const totCrystSwr = swrRetiredYears.reduce((s, r) => s + (r.crystallisedThisYear || 0), 0);
      const totPclsSwr = swrRetiredYears.reduce((s, r) => s + (r.pclsTaxFreeDrawnThisYear || 0), 0);
      const totPclsReinvSwr = swrRetiredYears.reduce((s, r) => s + (r.pclsReinvestedToPots || 0), 0);
      const totTaxablePenSwr = swrRetiredYears.reduce((s, r) => s + (r.pensionDrawdownTaxable || 0), 0);
      const totActualSpendSwr = swrRetiredYears.reduce((s, r) => s + Math.min(r.targetRetirementIncome || 0, r.netLivingIncome ?? r.netRetirementIncome ?? 0), 0);
      const swr5WayStr = totCrystSwr > 0
        ? ` Lifetime 5-Way Cash-Flow Separation (Nom.): Gross Crystallised £${Math.round(totCrystSwr).toLocaleString()} | PCLS Extracted £${Math.round(totPclsSwr).toLocaleString()} | Internal PCLS->ISA Transfers £${Math.round(totPclsReinvSwr).toLocaleString()} (£0 wealth impact) | Taxable Pension Draws £${Math.round(totTaxablePenSwr).toLocaleString()} | Actual Consumption £${Math.round(totActualSpendSwr).toLocaleString()}.`
        : '';
      const swrSubLines: string[] = doc.splitTextToSize(`${swrSubStr}${swr5WayStr}`, 182);
      doc.text(swrSubLines, 14, p3Y + 4.5);

      p3Y += 4.5 + swrSubLines.length * 3.4;

      const swrBoxH = 84;
      if (p3Y + swrBoxH > 272) {
        doc.addPage();
        curPageNum++;
        renderPageHeader('Retirement Strategy & Withdrawal Rate Trajectory', curPageNum);
        p3Y = 24;
      }
      const swrBoxY = p3Y;
      doc.setFillColor(248, 250, 252);
      doc.roundedRect(14, swrBoxY, 182, swrBoxH, 3, 3, 'F');
      doc.setDrawColor(203, 213, 225);
      doc.roundedRect(14, swrBoxY, 182, swrBoxH, 3, 3, 'D');

      const chartLeft = 30;
      const chartRight = 191;
      const chartWidth = chartRight - chartLeft;
      const chartTop = swrBoxY + 10;
      const chartBottom = swrBoxY + 57;
      const chartHeight = chartBottom - chartTop;

      // White inner plot canvas for crisp contrast
      doc.setFillColor(255, 255, 255);
      doc.rect(chartLeft, chartTop, chartWidth, chartHeight, 'F');
      doc.setDrawColor(226, 232, 240);
      doc.setLineWidth(0.25);
      doc.rect(chartLeft, chartTop, chartWidth, chartHeight, 'D');

      const swrYRange = Math.max(1, swrYMax - swrYMin);
      const getSwrY = (val: number) => {
        const clamped = Math.max(swrYMin, Math.min(swrYMax, val));
        const norm = (clamped - swrYMin) / swrYRange;
        return chartBottom - norm * chartHeight;
      };

      // Clean evenly-spaced horizontal gridlines & right-aligned Y-axis numeric labels (zero collision)
      const yStep = swrYRange > 14 ? 4 : 2;
      doc.setFontSize(5.8);
      doc.setFont('helvetica', 'normal');
      for (let yTick = Math.ceil(swrYMin / yStep) * yStep; yTick <= swrYMax; yTick += yStep) {
        const ty = getSwrY(yTick);
        doc.setDrawColor(yTick === 0 ? 148 : 241, yTick === 0 ? 163 : 245, yTick === 0 ? 184 : 249);
        doc.setLineWidth(yTick === 0 ? 0.35 : 0.25);
        doc.line(chartLeft, ty, chartRight, ty);
        doc.setTextColor(100, 116, 139);
        doc.text(`${yTick.toFixed(0)}%`, chartLeft - 2, ty + 1.4, { align: 'right' });
      }

      // Benchmark reference lines (right-aligned inline tags so left Y-axis stays uncluttered)
      if (3.5 <= swrYMax) {
        const y35 = getSwrY(3.5);
        doc.setDrawColor(16, 185, 129);
        doc.setLineWidth(0.32);
        for (let dx = chartLeft; dx < chartRight; dx += 3.5) {
          doc.line(dx, y35, Math.min(dx + 2.0, chartRight), y35);
        }
        doc.setTextColor(5, 150, 105);
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(5.2);
        doc.text('3.5% UK Safe', chartRight - 1.2, y35 - 0.9, { align: 'right' });
      }

      if (5.0 <= swrYMax) {
        const y50 = getSwrY(5.0);
        doc.setDrawColor(244, 63, 94);
        doc.setLineWidth(0.32);
        for (let dx = chartLeft; dx < chartRight; dx += 3.5) {
          doc.line(dx, y50, Math.min(dx + 2.0, chartRight), y50);
        }
        doc.setTextColor(225, 29, 72);
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(5.2);
        doc.text('5.0% Risk', chartRight - 1.2, y50 - 0.9, { align: 'right' });
      }

      // X-Axis Age Ticks & Milestone Vertical Guides (OUT-16)
      const minSwrAge = swrChartData.length > 0 ? swrChartData[0].age : targetAge;
      const maxSwrAge = swrChartData.length > 0 ? swrChartData[swrChartData.length - 1].age : horizonAge;
      const swrAgeSpan = Math.max(1, maxSwrAge - minSwrAge);

      const getAgeX = (age: number) => {
        const pct = Math.max(0, Math.min(1, (age - minSwrAge) / swrAgeSpan));
        return chartLeft + pct * chartWidth;
      };

      const milestonesSwr = [
        { age: primaryAccessAge, label: `NMPA ${primaryAccessAge}` },
        { age: profile.statePensionAge || 67, label: `SPA ${profile.statePensionAge || 67}` },
      ].filter((m) => m.age > minSwrAge && m.age < maxSwrAge);
      milestonesSwr.forEach((m) => {
        const mx = getAgeX(m.age);
        doc.setDrawColor(203, 213, 225);
        doc.setLineWidth(0.25);
        for (let dy = chartTop; dy < chartBottom; dy += 2.8) {
          doc.line(mx, dy, mx, Math.min(dy + 1.5, chartBottom));
        }
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(5.0);
        doc.setTextColor(100, 116, 139);
        doc.text(m.label, mx, chartTop - 1.6, { align: 'center' });
      });

      const tickAges = [
        minSwrAge,
        Math.min(maxSwrAge, minSwrAge + 5),
        profile.statePensionAge || 67,
        75,
        85,
        maxSwrAge,
      ].filter((a, idx, arr) => a >= minSwrAge && a <= maxSwrAge && arr.indexOf(a) === idx).sort((a, b) => a - b);

      doc.setDrawColor(203, 213, 225);
      doc.setFontSize(5.8);
      doc.setTextColor(100, 116, 139);
      doc.setFont('helvetica', 'normal');
      tickAges.forEach((tAge) => {
        const tx = getAgeX(tAge);
        doc.line(tx, chartBottom, tx, chartBottom + 2.0);
        doc.text(`Age ${tAge}`, tx, chartBottom + 4.8, { align: 'center' });
      });

      // Plot Trajectory Curve Lines & Points
      if (swrChartData.length > 1) {
        // 1. Net Wealth Change % (Growth - Drawdown) Curve (Teal)
        doc.setDrawColor(13, 148, 136);
        doc.setLineWidth(0.65);
        for (let i = 0; i < swrChartData.length - 1; i++) {
          const p1 = swrChartData[i];
          const p2 = swrChartData[i + 1];
          doc.line(getAgeX(p1.age), getSwrY(p1.netWealthChangePct), getAgeX(p2.age), getSwrY(p2.netWealthChangePct));
        }

        // 2. Gross Pension Withdrawal Rate % (Amber dashed, incl. internal PCLS->ISA transfers) — OUT-08
        doc.setDrawColor(217, 119, 6);
        doc.setLineWidth(0.5);
        for (let i = 0; i < swrChartData.length - 1; i++) {
          const x1 = getAgeX(swrChartData[i].age);
          const y1 = getSwrY(swrChartData[i].grossPensionWrPct);
          const x2 = getAgeX(swrChartData[i + 1].age);
          const y2 = getSwrY(swrChartData[i + 1].grossPensionWrPct);
          doc.line(x1, y1, (x1 + x2) / 2, (y1 + y2) / 2);
        }

        // 3. Net Consumption Funding Rate % (Violet thin line, excl. transfers & tax) — OUT-08
        doc.setDrawColor(124, 58, 237);
        doc.setLineWidth(0.45);
        for (let i = 0; i < swrChartData.length - 1; i++) {
          const x1 = getAgeX(swrChartData[i].age);
          const y1 = getSwrY(swrChartData[i].netConsumptionFundingPct);
          const x2 = getAgeX(swrChartData[i + 1].age);
          const y2 = getSwrY(swrChartData[i + 1].netConsumptionFundingPct);
          doc.line(x1, y1, x2, y2);
        }

        // 4. Economic Withdrawal Rate (SWR %) Primary Curve (Indigo bold)
        doc.setDrawColor(79, 70, 229);
        doc.setLineWidth(0.95);
        for (let i = 0; i < swrChartData.length - 1; i++) {
          const p1 = swrChartData[i];
          const p2 = swrChartData[i + 1];
          doc.line(getAgeX(p1.age), getSwrY(p1.effectiveSwr), getAgeX(p2.age), getSwrY(p2.effectiveSwr));
        }
        swrChartData.forEach((pt, idx) => {
          if (idx % 2 === 0 || pt.age === peakSwrItem.age) {
            doc.setFillColor(79, 70, 229);
            doc.circle(getAgeX(pt.age), getSwrY(pt.effectiveSwr), pt.age === peakSwrItem.age ? 0.95 : 0.55, 'F');
          }
        });

        // Clean Top-Right Peak Badge inside plot header (never collides with curves)
        if (peakSwrItem.effectiveSwr > 0) {
          const badgeW = 44;
          const badgeX = chartRight - badgeW;
          const badgeY = swrBoxY + 2.6;
          doc.setFillColor(238, 242, 255);
          doc.setDrawColor(99, 102, 241);
          doc.setLineWidth(0.35);
          doc.roundedRect(badgeX, badgeY, badgeW, 5.2, 1.2, 1.2, 'FD');
          doc.setTextColor(67, 56, 202);
          doc.setFont('helvetica', 'bold');
          doc.setFontSize(5.5);
          doc.text(`Peak Econ. SWR: ${peakSwrItem.effectiveSwr}% (Age ${peakSwrItem.age})`, badgeX + badgeW / 2, badgeY + 3.6, { align: 'center' });
        }
      }

      // Spacious Legend Strip (Row 1: 4 plotted curves; Row 2: concise definitions)
      const legY = swrBoxY + 67;
      doc.setFontSize(5.8);
      doc.setFont('helvetica', 'bold');
      doc.setTextColor(51, 65, 85);

      const swrLegendItems: Array<{ label: string; color: [number, number, number]; x: number }> = [
        { label: 'Economic SWR % (Excl. PCLS->ISA)', color: [79, 70, 229], x: 17 },
        { label: 'Gross Pension WR % (Incl. PCLS)', color: [217, 119, 6], x: 70 },
        { label: 'Net Consump. Funding %', color: [124, 58, 237], x: 121 },
        { label: 'Net Portf. Change %', color: [13, 148, 136], x: 160 },
      ];
      swrLegendItems.forEach((item) => {
        doc.setFillColor(item.color[0], item.color[1], item.color[2]);
        doc.rect(item.x, legY, 3.8, 1.4, 'F');
        doc.text(item.label, item.x + 4.8, legY + 1.4);
      });

      doc.setFont('helvetica', 'normal');
      doc.setFontSize(5.2);
      doc.setTextColor(100, 116, 139);
      const swrDefLines = doc.splitTextToSize(
        'Definitions: Economic SWR = external portfolio outflows (excl. PCLS->ISA transfers, incl. gilt principal) / opening pot; Gross Pension WR = all pension outflows incl. internal PCLS transfers; Net Consumption Funding = portfolio-funded spending excl. tax & transfers.',
        174
      );
      doc.text(swrDefLines, 17, legY + 5.6);

      p3Y += swrBoxH + 4;

      // OUT-10: Compact Annual Tax-Efficiency Dashboard (Milestone Retirement Years)
      {
        const taxDashRows = (projections || [])
          .filter((r) => r.isRetired)
          .filter((r, idx) =>
            idx < 5 || (r.primaryCrystallisedThisYear || 0) > 0 || r.age === (profile.statePensionAge || 67) || (r.age >= 70 && r.age % 5 === 0)
          )
          .slice(0, 14);
        if (taxDashRows.length > 0) {
          const rowH = 4.6;
          const hdrH = 5.6;
          const tblH = hdrH + taxDashRows.length * rowH;
          if (p3Y + 8 + tblH > 272) {
            doc.addPage();
            curPageNum++;
            renderPageHeader('Annual Tax-Efficiency Dashboard (OUT-10)', curPageNum);
            p3Y = 24;
          }
          doc.setFont('helvetica', 'bold');
          doc.setFontSize(8.2);
          doc.setTextColor(slateDark[0], slateDark[1], slateDark[2]);
          doc.text('Annual Tax-Efficiency Dashboard — Withdrawals, Allowances & Effective Rate (Nominal £)', 14, p3Y + 3);
          p3Y += 5.5;

          const cols = [
            { label: 'Age (Yr)', x: 14, w: 21, align: 'left' as const },
            { label: 'Taxable Pen.', x: 35, w: 24, align: 'right' as const },
            { label: 'PCLS (TF)', x: 59, w: 22, align: 'right' as const },
            { label: 'UFPLS (TF)', x: 81, w: 22, align: 'right' as const },
            { label: 'Income Tax', x: 103, w: 23, align: 'right' as const },
            { label: 'ISA Subs', x: 126, w: 22, align: 'right' as const },
            { label: 'Rem. LSA', x: 148, w: 25, align: 'right' as const },
            { label: 'Eff. Tax', x: 173, w: 23, align: 'right' as const },
          ];
          doc.setFillColor(30, 41, 59);
          doc.rect(14, p3Y, 182, hdrH, 'F');
          doc.setFont('helvetica', 'bold');
          doc.setFontSize(6.0);
          doc.setTextColor(255, 255, 255);
          cols.forEach((c) => {
            const tx = c.align === 'right' ? c.x + c.w - 1.5 : c.x + 1.5;
            doc.text(c.label, tx, p3Y + 3.9, { align: c.align });
          });
          p3Y += hdrH;

          taxDashRows.forEach((r, idx) => {
            const pclsTf = Math.round((r.pclsReinvestedToPots || 0) + (r.dbTaxFreeLumpSumReceived || 0));
            const ufplsTf = Math.round(r.ufplsTaxFreePortion || 0);
            const taxPen = Math.round(r.taxablePensionDrawdown ?? Math.max(0, (r.pensionDrawdown || 0) - ufplsTf));
            const incTax = Math.round(r.totalTaxPaid || 0);
            const isaSubs = Math.round(r.pclsReinvestedToPots || 0);
            const remLsa = Math.round(r.primaryLsaRemaining ?? 0);
            const grossLiving = Math.max(1, (r.netLivingIncome ?? r.netRetirementIncome ?? 0) + incTax);
            const effRate = ((incTax / grossLiving) * 100).toFixed(1);
            if (idx % 2 === 1) {
              doc.setFillColor(248, 250, 252);
              doc.rect(14, p3Y, 182, rowH, 'F');
            }
            doc.setDrawColor(226, 232, 240);
            doc.setLineWidth(0.2);
            doc.line(14, p3Y + rowH, 196, p3Y + rowH);
            const vals = [
              `${r.age} (${r.year})`,
              `£${taxPen.toLocaleString()}`,
              `£${pclsTf.toLocaleString()}`,
              `£${ufplsTf.toLocaleString()}`,
              `£${incTax.toLocaleString()}`,
              `£${isaSubs.toLocaleString()}`,
              `£${remLsa.toLocaleString()}`,
              `${effRate}%`,
            ];
            vals.forEach((v, cIdx) => {
              const c = cols[cIdx];
              const tx = c.align === 'right' ? c.x + c.w - 1.5 : c.x + 1.5;
              doc.setFont('helvetica', cIdx === 0 || cIdx === 7 ? 'bold' : 'normal');
              doc.setFontSize(5.9);
              doc.setTextColor(30, 41, 59);
              doc.text(v, tx, p3Y + 3.2, { align: c.align });
            });
            p3Y += rowH;
          });
          doc.setDrawColor(148, 163, 184);
          doc.setLineWidth(0.3);
          doc.rect(14, p3Y - tblH, 182, tblH, 'D');
          p3Y += 5;
        }
      }

      // Net Wealth Change Dashboard (4 KPI Tiles)
      if (p3Y > 248) {
        doc.addPage();
        curPageNum++;
        renderPageHeader('Retirement Strategy & Withdrawal Rate Trajectory', curPageNum);
        p3Y = 24;
      }

      const nwcKpiW = 43.25;
      const nwcKpiGap = 3;
      const nwcKpiH = 15.5;
      const netChangeKpis = [
        {
          label: 'AVG CHANGE (NOM / REAL)',
          val: `${swrAvgNetChange >= 0 ? '+' : ''}${swrAvgNetChange.toFixed(2)}% / ${swrAvgRealChange >= 0 ? '+' : ''}${swrAvgRealChange.toFixed(2)}%`,
          sub: 'Nominal vs CPI-adjusted p.a.',
          color: swrAvgRealChange >= 0 ? [13, 148, 136] : [180, 83, 9],
        },
        {
          label: 'POSITIVE YEARS (NOM / REAL)',
          val: `${swrGrowingYears} / ${swrRealGrowingYears} of ${swrTotalRetiredYears}`,
          sub: 'Nominal vs Real growth yrs',
          color: [5, 150, 105],
        },
        {
          label: 'NEGATIVE YEARS (NOM / REAL)',
          val: `${swrNegativeYears} / ${swrRealNegativeYears} of ${swrTotalRetiredYears}`,
          sub: 'Years portfolio shrinks after spend',
          color: swrRealNegativeYears === 0 ? [5, 150, 105] : [180, 83, 9],
        },
        {
          label: 'LONGEST NEG. STREAK (NOM/REAL)',
          val: `${swrLongestNegStreak}y / ${swrLongestRealNegStreak}y`,
          sub: 'Consecutive drawdown yrs',
          color: swrLongestRealNegStreak <= 3 ? [5, 150, 105] : [180, 83, 9],
        },
      ];

      netChangeKpis.forEach((kpi, kIdx) => {
        const kx = 14 + kIdx * (nwcKpiW + nwcKpiGap);
        doc.setFillColor(248, 250, 252);
        doc.roundedRect(kx, p3Y, nwcKpiW, nwcKpiH, 2, 2, 'F');
        doc.setDrawColor(203, 213, 225);
        doc.setLineWidth(0.3);
        doc.roundedRect(kx, p3Y, nwcKpiW, nwcKpiH, 2, 2, 'D');

        doc.setFont('helvetica', 'bold');
        doc.setFontSize(5.2);
        doc.setTextColor(100, 116, 139);
        doc.text(kpi.label, kx + 2.5, p3Y + 4.2);

        doc.setFont('helvetica', 'bold');
        doc.setFontSize(8.3);
        doc.setTextColor(kpi.color[0], kpi.color[1], kpi.color[2]);
        doc.text(kpi.val, kx + 2.5, p3Y + 9.8);

        doc.setFont('helvetica', 'normal');
        doc.setFontSize(5.0);
        doc.setTextColor(100, 116, 139);
        doc.text(kpi.sub, kx + 2.5, p3Y + 13.8);
      });

      p3Y += nwcKpiH + 3.5;

      // Peak Trajectory Risk Verdict Pill (Growth-Aware)
      const earlyDangerCutoffAge = Math.max(primarySpaAge, targetAge + 15);
      const earlyDangerPoints = swrChartData.filter(
        (pt) => pt.age < earlyDangerCutoffAge && pt.effectiveSwr > 5.0
      );
      const hasEarlyDangerBreach = earlyDangerPoints.length > 0;
      const earlyPeakItem = hasEarlyDangerBreach
        ? earlyDangerPoints.reduce((max, curr) => (curr.effectiveSwr > max.effectiveSwr ? curr : max), earlyDangerPoints[0])
        : null;
      const earlyPeakStillGrowing = !!earlyPeakItem && earlyPeakItem.netWealthChangePct >= 0;

      const isPeakSafe = peakSwrItem.effectiveSwr <= 3.5;
      const isPeakModerate = peakSwrItem.effectiveSwr > 3.5 && peakSwrItem.effectiveSwr <= 5.0;
      const useAmberForEarlyGrowth = hasEarlyDangerBreach && earlyPeakStillGrowing;
      const vBg = isPeakSafe
        ? [240, 253, 244]
        : (isPeakModerate && !hasEarlyDangerBreach) || useAmberForEarlyGrowth
        ? [254, 243, 199]
        : [254, 242, 242];
      const vBorder = isPeakSafe
        ? [187, 247, 208]
        : (isPeakModerate && !hasEarlyDangerBreach) || useAmberForEarlyGrowth
        ? [253, 230, 138]
        : [254, 202, 202];
      const vText = isPeakSafe
        ? [5, 150, 105]
        : (isPeakModerate && !hasEarlyDangerBreach) || useAmberForEarlyGrowth
        ? [180, 83, 9]
        : [185, 28, 28];

      const isLateLifePeak = peakSwrItem.age > targetAge + 10 && !hasEarlyDangerBreach;
      const verdictTitle = isPeakSafe
        ? `[OK] SWR Resilient: Peak withdrawal rate is ${peakSwrItem.effectiveSwr}% at Age ${peakSwrItem.age}`
        : hasEarlyDangerBreach && earlyPeakItem && earlyPeakStillGrowing
        ? `[!] Sequence-Risk Watch (Net Growing in Base Case): Early Peak ${earlyPeakItem.effectiveSwr}% @ Age ${earlyPeakItem.age} (Net +${earlyPeakItem.netWealthChangePct}%/yr)`
        : hasEarlyDangerBreach && earlyPeakItem
        ? `[!] Elevated Early-Retirement Sequence Risk: Early Peak ${earlyPeakItem.effectiveSwr}% @ Age ${earlyPeakItem.age} (Net ${earlyPeakItem.netWealthChangePct}%/yr)`
        : isPeakModerate
        ? `[!] Moderate Peak SWR: Peak withdrawal rate reaches ${peakSwrItem.effectiveSwr}% at Age ${peakSwrItem.age}`
        : isLateLifePeak
        ? `[i] Late-Life Peak SWR: Withdrawal rate reaches ${peakSwrItem.effectiveSwr}% at Age ${peakSwrItem.age}`
        : `[!] Elevated Sequence Risk: Peak withdrawal rate exceeds 5.0% (${peakSwrItem.effectiveSwr}% at Age ${peakSwrItem.age})`;

      const verdictDesc = isPeakSafe
        ? `Drawdown demand remains sustainably within the 3.5% UK safe corridor throughout retirement (avg net wealth change ${swrAvgNetChange >= 0 ? '+' : ''}${swrAvgNetChange}%/yr; ${swrGrowingYears}/${swrTotalRetiredYears} yrs growing).`
        : hasEarlyDangerBreach && earlyPeakItem && earlyPeakStillGrowing
        ? `Gross withdrawal rates exceed 5.0% in ${earlyDangerPoints.length} yr(s) before Age ${earlyDangerCutoffAge} (peak ${earlyPeakItem.effectiveSwr}% @ Age ${earlyPeakItem.age}), but expected portfolio growth still keeps net wealth positive (+${earlyPeakItem.netWealthChangePct}%/yr at peak; avg ${swrAvgNetChange >= 0 ? '+' : ''}${swrAvgNetChange}%/yr across ${swrGrowingYears}/${swrTotalRetiredYears} growing yrs). Risk is market-crash sequence risk rather than base-case depletion — maintain cash/gilt buffers or guardrails.`
        : hasEarlyDangerBreach && earlyPeakItem
        ? `Withdrawal rates exceed 5.0% in ${earlyDangerPoints.length} yr(s) before Age ${earlyDangerCutoffAge} (peak ${earlyPeakItem.effectiveSwr}% @ Age ${earlyPeakItem.age}, net wealth change ${earlyPeakItem.netWealthChangePct}%/yr after growth). Across retirement, net wealth averages ${swrAvgNetChange >= 0 ? '+' : ''}${swrAvgNetChange}%/yr (${swrNegativeYears} negative yr(s), max streak ${swrLongestNegStreak} yr(s)) — use cash/gilt buffers or guardrails to protect net-depletion years.`
        : isPeakModerate
        ? peakSwrItem.age < primarySpaAge
          ? `Higher withdrawal intensity occurs prior to State Pension access, then steps down safely (avg net wealth change ${swrAvgNetChange >= 0 ? '+' : ''}${swrAvgNetChange}%/yr; ${swrGrowingYears}/${swrTotalRetiredYears} yrs growing).`
          : `Peak withdrawal intensity (${peakSwrItem.effectiveSwr}%) occurs post-State Pension (Age ${peakSwrItem.age}) as the portfolio naturally decumulates (avg net wealth change ${swrAvgNetChange >= 0 ? '+' : ''}${swrAvgNetChange}%/yr).`
        : isLateLifePeak
        ? `Peak withdrawal rate occurs late in retirement (Age ${peakSwrItem.age}) as the portfolio naturally decumulates (avg net wealth change ${swrAvgNetChange >= 0 ? '+' : ''}${swrAvgNetChange}%/yr).`
        : `Peak rate exceeds 5.0% early in retirement (avg net wealth change ${swrAvgNetChange >= 0 ? '+' : ''}${swrAvgNetChange}%/yr). Recommend utilizing cash buffers or dynamic guardrails to mitigate sequence risk.`;

      doc.setFont('helvetica', 'normal');
      doc.setFontSize(6.4);
      const verdictDescLines = doc.splitTextToSize(verdictDesc, 174);
      const verdictBoxH = Math.max(10.5, 6.2 + verdictDescLines.length * 3.1);

      if (p3Y + verdictBoxH > 276) {
        doc.addPage();
        curPageNum++;
        renderPageHeader('Retirement Strategy & Withdrawal Rate Trajectory', curPageNum);
        p3Y = 24;
      }

      doc.setFillColor(vBg[0], vBg[1], vBg[2]);
      doc.roundedRect(14, p3Y, 182, verdictBoxH, 2, 2, 'F');
      doc.setDrawColor(vBorder[0], vBorder[1], vBorder[2]);
      doc.roundedRect(14, p3Y, 182, verdictBoxH, 2, 2, 'D');

      doc.setFont('helvetica', 'bold');
      doc.setFontSize(7.2);
      doc.setTextColor(vText[0], vText[1], vText[2]);
      doc.text(verdictTitle, 18, p3Y + 4.0);

      doc.setFont('helvetica', 'normal');
      doc.setFontSize(6.4);
      doc.text(verdictDescLines, 18, p3Y + 7.4);

      p3Y += verdictBoxH + 3.5;

      // Check if Section 11 needs a page break to prevent table/box clipping
      if (p3Y > 215) {
        doc.addPage();
        curPageNum++;
        renderPageHeader('Key Milestone Schedule & Execution Details', curPageNum);
        p3Y = 24;
      }

      // SECTION 11: KEY MILESTONE SCHEDULE
      doc.setTextColor(slateDark[0], slateDark[1], slateDark[2]);
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(10.5);
      recordTocPage('s11');
      doc.text('11. Key Milestone Schedule (Nominal £)', 14, p3Y);
      doc.setFontSize(7.5);
      doc.setFont('helvetica', 'italic');
      doc.setTextColor(100, 116, 139);
      doc.text('(Projected end-of-year balances including annual contributions, growth, and tax relief accrued throughout each year)', 14, p3Y + 4.5);

      p3Y += 6.5;
      doc.setFillColor(30, 41, 59);
      doc.rect(14, p3Y, 182, 7, 'F');
      doc.setTextColor(255, 255, 255);
      doc.setFontSize(7.5);
      doc.setFont('helvetica', 'bold');
      doc.text('Age (Year)', 17, p3Y + 5);
      doc.text('Phase', 40, p3Y + 5);
      doc.text('Pension Pot', 89, p3Y + 5, { align: 'right' });
      doc.text('ISA Pot', 115, p3Y + 5, { align: 'right' });
      doc.text('Total Pot', 143, p3Y + 5, { align: 'right' });
      doc.text('Annuity (£)', 167, p3Y + 5, { align: 'right' });
      doc.text('Actual Spend', 193, p3Y + 5, { align: 'right' });

      p3Y += 7;
      doc.setFont('helvetica', 'normal');
      doc.setTextColor(51, 65, 85);
      doc.setFontSize(7.5);

      const partCurAge = profile.partnerCurrentAge ?? currentAge;
      const priPurAge = isPriAnnuity ? Math.max(profile.pensionAccessAge || 57, profile.annuityPurchaseAge || (profile.targetRetirementAge || 60)) : undefined;
      const partPurAge = (profile.isCouplePlanning && isPartAnnuity) ? Math.max(profile.partnerPensionAccessAge || 57, profile.partnerAnnuityPurchaseAge || (profile.partnerTargetRetirementAge || targetAge)) : undefined;
      const priStateAge = profile.statePensionAge || 67;
      const partStateAge = profile.isCouplePlanning ? (profile.partnerStatePensionAge || profile.statePensionAge || 67) : undefined;
      const priAccessAge = profile.pensionAccessAge || 57;
      const partAccessAge = profile.isCouplePlanning ? (profile.partnerPensionAccessAge || 57) : undefined;
      const partRetAge = profile.isCouplePlanning ? (profile.partnerTargetRetirementAge || targetAge) : undefined;

      // Map partner milestone ages to primary projection ages so partner milestones appear accurately
      const priAgeAtPartState = partStateAge !== undefined ? currentAge + (partStateAge - partCurAge) : undefined;
      const priAgeAtPartPur = partPurAge !== undefined ? currentAge + (partPurAge - partCurAge) : undefined;
      const priAgeAtPartAccess = partAccessAge !== undefined ? currentAge + (partAccessAge - partCurAge) : undefined;
      const priAgeAtPartRet = partRetAge !== undefined ? currentAge + (partRetAge - partCurAge) : undefined;

      const milestoneAgesSet = new Set([
        currentAge,
        priAccessAge,
        targetAge,
        priStateAge,
        ...(priAgeAtPartAccess !== undefined ? [priAgeAtPartAccess] : []),
        ...(priAgeAtPartRet !== undefined ? [priAgeAtPartRet] : []),
        ...(priAgeAtPartState !== undefined ? [priAgeAtPartState] : []),
        ...(priPurAge !== undefined ? [priPurAge] : []),
        ...(priAgeAtPartPur !== undefined ? [priAgeAtPartPur] : []),
        75,
        horizonAge
      ]);

      const milestoneYears = (projections || [])
        .filter((p) => milestoneAgesSet.has(p.age))
        .sort((a, b) => a.age - b.age);

      milestoneYears.forEach((p, idx) => {
        if (idx % 2 === 1) {
          doc.setFillColor(slateLight[0], slateLight[1], slateLight[2]);
          doc.rect(14, p3Y, 182, 6, 'F');
        }
        const hasAnnuityIncome = (p.annuityIncomeReceived || 0) > 0;
        const isPurchaseYear = (priPurAge && p.age === priPurAge) || (partPurAge && p.age === partPurAge);

        const pPartnerAge = partCurAge + (p.age - currentAge);
        const phaseLabel = !p.isRetired
          ? 'Accumulation'
          : (profile.isCouplePlanning && partRetAge !== undefined && (p.age < targetAge || pPartnerAge < partRetAge))
          ? 'Partial Retirement'
          : 'Retirement';

        doc.text(`Age ${p.age} (${p.year})`, 17, p3Y + 4);
        doc.text(phaseLabel, 40, p3Y + 4);
        doc.text(`£${Math.round(p.pensionPot || 0).toLocaleString()}`, 89, p3Y + 4, { align: 'right' });
        doc.text(`£${Math.round(p.isaPot || 0).toLocaleString()}`, 115, p3Y + 4, { align: 'right' });
        doc.text(`£${Math.round(p.totalPot || 0).toLocaleString()}`, 143, p3Y + 4, { align: 'right' });

        if (hasAnnuityIncome) {
          doc.setTextColor(109, 40, 217);
          doc.setFont('helvetica', 'bold');
          doc.text(`£${Math.round(p.annuityIncomeReceived || 0).toLocaleString()}${isPurchaseYear ? '*' : ''}`, 167, p3Y + 4, { align: 'right' });
          doc.setFont('helvetica', 'normal');
          doc.setTextColor(51, 65, 85);
        } else {
          doc.text(`£0`, 167, p3Y + 4, { align: 'right' });
        }

        doc.setFont('helvetica', 'bold');
        const milestoneLivingNet = p.netLivingIncome !== undefined
          ? p.netLivingIncome
          : Math.max(0, (p.netRetirementIncome || 0) - (p.pclsReinvestedToPots || 0));
        const milestoneActualSpend = p.isRetired && (p.targetRetirementIncome || 0) > 0
          ? Math.min(p.targetRetirementIncome || 0, milestoneLivingNet)
          : milestoneLivingNet;
        doc.text(`£${Math.round(milestoneActualSpend).toLocaleString()}`, 193, p3Y + 4, { align: 'right' });
        doc.setFont('helvetica', 'normal');

        p3Y += 6;
      });

      // Footnote clarifying starting balance (Section 3) vs end-of-year balance (Section 11)
      doc.setFontSize(6.5);
      doc.setFont('helvetica', 'italic');
      doc.setTextColor(100, 116, 139);
      doc.text(`* Note: Age ${currentAge} (${new Date().getFullYear()}) displays projected end-of-year balances after 1st year contributions & growth, whereas Section 3 displays baseline starting balances.`, 14, p3Y + 3);
      p3Y += 5;

      // STATE PENSION EXECUTION DETAILS SUMMARY CALLOUT BOX
      p3Y += 4;
      const spBoxH = profile.isCouplePlanning ? 27 : 21;
      doc.setFillColor(240, 244, 255); // Indigo tint box
      doc.roundedRect(14, p3Y, 182, spBoxH, 2, 2, 'F');
      doc.setDrawColor(199, 210, 254);
      doc.roundedRect(14, p3Y, 182, spBoxH, 2, 2, 'D');

      doc.setFont('helvetica', 'bold');
      doc.setFontSize(8.5);
      doc.setTextColor(79, 70, 229);
      doc.text('Key Milestone State Pension Execution Details', 18, p3Y + 5.5);

      let spBoxY = p3Y + 8.5;
      doc.setFillColor(79, 70, 229);
      doc.rect(18, spBoxY, 174, 5, 'F');
      doc.setTextColor(255, 255, 255);
      doc.setFontSize(7);
      doc.setFont('helvetica', 'bold');
      doc.text('Who (Member)', 20, spBoxY + 3.5);
      doc.text('State Pension Start Age', 55, spBoxY + 3.5);
      doc.text('Weekly Amount', 105, spBoxY + 3.5);
      doc.text('Starting Annual Income', 145, spBoxY + 3.5);

      spBoxY += 5;
      doc.setFont('helvetica', 'normal');
      doc.setTextColor(51, 65, 85);
      doc.setFontSize(7);

      const priStateYear = projections.find((p) => p.age === priStateAge)?.year || (new Date().getFullYear() + Math.max(0, priStateAge - currentAge));
      const priSpAnnual = profile.statePensionAmountAnnual ?? profile.fullStatePensionAmount ?? 12548;
      const priSpWeekly = Math.round(priSpAnnual / 52);

      doc.text(primaryName, 20, spBoxY + 4);
      doc.text(`Age ${priStateAge} (${priStateYear})`, 55, spBoxY + 4);
      doc.text(`£${priSpWeekly}/wk`, 105, spBoxY + 4);
      doc.setFont('helvetica', 'bold');
      doc.setTextColor(79, 70, 229);
      doc.text(`£${Math.round((priSpAnnual) || 0).toLocaleString()}/yr`, 145, spBoxY + 4);
      doc.setFont('helvetica', 'normal');
      doc.setTextColor(51, 65, 85);

      if (profile.isCouplePlanning) {
        spBoxY += 5.5;
        const partCurAge = profile.partnerCurrentAge ?? currentAge;
        const partStateAgeVal = partStateAge || 67;
        const priAgeAtPartState = currentAge + (partStateAgeVal - partCurAge);
        const partStateYear = projections.find((p) => p.age === priAgeAtPartState)?.year || (new Date().getFullYear() + Math.max(0, partStateAgeVal - partCurAge));
        const partSpAnnual = profile.partnerStatePensionAmountAnnual ?? profile.partnerFullStatePensionAmount ?? profile.fullStatePensionAmount ?? 12548;
        const partSpWeekly = Math.round(partSpAnnual / 52);

        doc.text(partnerName || 'Partner', 20, spBoxY + 4);
        doc.text(`Age ${partStateAgeVal} (${partStateYear})`, 55, spBoxY + 4);
        doc.text(`£${partSpWeekly}/wk`, 105, spBoxY + 4);
        doc.setFont('helvetica', 'bold');
        doc.setTextColor(79, 70, 229);
        doc.text(`£${Math.round((partSpAnnual) || 0).toLocaleString()}/yr`, 145, spBoxY + 4);
        doc.setFont('helvetica', 'normal');
        doc.setTextColor(51, 65, 85);
      }

      p3Y += spBoxH;

      // ANNUITY DETAILS SUMMARY CALLOUT TABLE BELOW SECTION 9 TABLE (IF ANNUITY PURCHASED)
      if (isPriAnnuity || isPartAnnuity) {
        const formatAnnuityType = (type?: string) => {
          if (!type) return 'Standard Single Life';
          if (type === 'level_single') return 'Level Single Life';
          if (type === 'inflation_linked_single') return 'Inflation-Linked Single';
          if (type === 'level_joint') return 'Level Joint Life';
          if (type === 'inflation_linked_joint') return 'Inflation-Linked Joint';
          return type.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
        };

        interface PdfAnnuityRow {
          who: string;
          age: number;
          year: number;
          capCost: number;
          rate: number;
          startIncome: number;
          annuityType: string;
        }

        const pdfAnnuityRows: PdfAnnuityRow[] = [];

        // 1. Primary Baseline Annuity
        if (isPriAnnuity) {
          const priAccessAge = getPensionAccessAge(profile);
          const priSafePurAge = Math.max(priAccessAge, profile.annuityPurchaseAge || profile.targetRetirementAge);
          const priPurProj = (projections || []).find((p) => p.age === priSafePurAge) || retirementYear;
          const priPurYear = priPurProj.year || (new Date().getFullYear() + (priSafePurAge - currentAge));

          const priProjectedPension = (priPurProj.primaryPensionPotBeforeAnnuity) ?? getProjectedPensionAtTakeAge(profile, pots, priSafePurAge, false);
          const priPclsPct = profile.pclsLumpSumPercent ?? 25;
          const priPclsVal = priProjectedPension * (priPclsPct / 100);
          const priPostPclsPension = profile.takeLumpSumAtStart ? Math.max(0, priProjectedPension - priPclsVal) : priProjectedPension;

          const priSingleAlloc = priOpt === 'annuity' ? 100 : (profile.annuityAllocationPercent ?? 50);
          const priCapCost = priPostPclsPension * (priSingleAlloc / 100);
          const priRate = profile.annuityRatePercent ?? 4.2;
          const priStartIncome = priCapCost * (priRate / 100);

          if (priCapCost > 0 || priSingleAlloc > 0) {
            pdfAnnuityRows.push({
              who: primaryName,
              age: priSafePurAge,
              year: priPurYear,
              capCost: priCapCost,
              rate: priRate,
              startIncome: priStartIncome,
              annuityType: formatAnnuityType(profile.annuityType),
            });
          }
        }

        // 2. Primary Tranches
        if (priOpt === 'hybrid') {
          (profile.annuityTranches || []).forEach((t, i) => {
            if (!t.enabled || (t.owner || 'primary') !== 'primary') return;
            const purAge = t.purchaseAge;
            const proj = (projections || []).find((p) => p.age === purAge);
            const yr = proj ? proj.year : (new Date().getFullYear() + Math.max(0, purAge - currentAge));
            const potVal = (proj?.primaryPensionPotBeforeAnnuity) ?? getProjectedPensionAtTakeAge(profile, pots, purAge, false);
            const allocPct = Math.min(100, Math.max(1, t.allocationPercent ?? 25));
            const capCost = potVal * (allocPct / 100);
            const rate = t.annuityRatePercent ?? 5.5;
            const startIncome = capCost * (rate / 100);
            pdfAnnuityRows.push({
              who: `${primaryName} (T${i + 1})`,
              age: purAge,
              year: yr,
              capCost,
              rate,
              startIncome,
              annuityType: formatAnnuityType(t.annuityType),
            });
          });
        }

        // 3. Partner Baseline Annuity
        if (profile.isCouplePlanning && isPartAnnuity) {
          const partnerPotsObj: InvestmentPots = sanitizePots(profile.partnerPots, DEFAULT_PARTNER_POTS);

          const partAccessAge = getPartnerPensionAccessAge(profile);
          const partSafePurAge = Math.max(partAccessAge, profile.partnerAnnuityPurchaseAge || (profile.partnerTargetRetirementAge || targetAge));
          const partCurAge = profile.partnerCurrentAge ?? currentAge;
          const priAgeAtPartAnnuity = currentAge + (partSafePurAge - partCurAge);
          const partPurProj = (projections || []).find((p) => p.age === priAgeAtPartAnnuity);
          const partPurYear = partPurProj ? partPurProj.year : (new Date().getFullYear() + Math.max(0, partSafePurAge - partCurAge));

          const partProjectedPension = (partPurProj?.partnerPensionPotBeforeAnnuity) ?? getProjectedPensionAtTakeAge(profile, partnerPotsObj, partSafePurAge, true);
          const partPclsPct = profile.partnerPclsLumpSumPercent ?? 25;
          const partPclsVal = partProjectedPension * (partPclsPct / 100);
          const partPostPclsPension = profile.partnerTakeLumpSumAtStart ? Math.max(0, partProjectedPension - partPclsVal) : partProjectedPension;

          const partSingleAlloc = partOpt === 'annuity' ? 100 : (profile.partnerAnnuityAllocationPercent ?? profile.annuityAllocationPercent ?? 50);
          const partCapCost = partPostPclsPension * (partSingleAlloc / 100);
          const partRate = profile.partnerAnnuityRatePercent ?? profile.annuityRatePercent ?? 4.2;
          const partStartIncome = partCapCost * (partRate / 100);

          if (partCapCost > 0 || partSingleAlloc > 0) {
            pdfAnnuityRows.push({
              who: partnerName || 'Partner',
              age: partSafePurAge,
              year: partPurYear,
              capCost: partCapCost,
              rate: partRate,
              startIncome: partStartIncome,
              annuityType: formatAnnuityType(profile.partnerAnnuityType || profile.annuityType),
            });
          }
        }

        // 4. Partner Tranches
        if (profile.isCouplePlanning && partOpt === 'hybrid') {
          const partnerTranches = profile.partnerAnnuityTranches || (profile.annuityTranches || []).filter((t) => t.owner === 'partner');
          partnerTranches.forEach((t, i) => {
            if (!t.enabled) return;
            const purAge = t.purchaseAge;
            const partCurAge = profile.partnerCurrentAge ?? currentAge;
            const priAge = currentAge + (purAge - partCurAge);
            const proj = (projections || []).find((p) => p.age === priAge);
            const yr = proj ? proj.year : (new Date().getFullYear() + Math.max(0, purAge - partCurAge));

            const partnerPotsObj: InvestmentPots = sanitizePots(profile.partnerPots, DEFAULT_PARTNER_POTS);
            const potVal = (proj?.partnerPensionPotBeforeAnnuity) ?? getProjectedPensionAtTakeAge(profile, partnerPotsObj, purAge, true);
            const allocPct = Math.min(100, Math.max(1, t.allocationPercent ?? 25));
            const capCost = potVal * (allocPct / 100);
            const rate = t.annuityRatePercent ?? 5.5;
            const startIncome = capCost * (rate / 100);
            pdfAnnuityRows.push({
              who: `${partnerName || 'Partner'} (T${i + 1})`,
              age: purAge,
              year: yr,
              capCost,
              rate,
              startIncome,
              annuityType: formatAnnuityType(t.annuityType),
            });
          });
        }

        if (pdfAnnuityRows.length > 0) {
          p3Y += 4;
          doc.setFont('helvetica', 'italic');
          doc.setFontSize(6.2);
          const annNoteLines: string[] = doc.splitTextToSize(
            '• Income Tax & PCLS Note: 100% of annuity payments are taxable income under PAYE. Extracting 25% PCLS tax-free upfront reduces annuity size & income tax exposure.  • Open Market Option (OMO): Always compare whole-of-market quotes and check enhanced / impaired-life underwriting rates rather than accepting an incumbent provider\'s default annuity offer.',
            174
          );
          const boxH = 17 + (pdfAnnuityRows.length * 5.5) + annNoteLines.length * 3.0 + 2;
          if (p3Y + boxH > 275) {
            doc.addPage();
            curPageNum++;
            renderPageHeader('Key Milestone Annuity Purchase & Execution Details', curPageNum);
            p3Y = 24;
          }
          doc.setFillColor(245, 243, 255); // Purple tint box
          doc.roundedRect(14, p3Y, 182, boxH, 2, 2, 'F');
          doc.setDrawColor(221, 214, 254);
          doc.roundedRect(14, p3Y, 182, boxH, 2, 2, 'D');

          doc.setFont('helvetica', 'bold');
          doc.setFontSize(8.5);
          doc.setTextColor(109, 40, 217);
          doc.text('Key Milestone Annuity Purchase & Execution Details', 18, p3Y + 5.5);

          // Table Header inside Box
          let boxY = p3Y + 8.5;
          doc.setFillColor(109, 40, 217);
          doc.rect(18, boxY, 174, 5, 'F');
          doc.setTextColor(255, 255, 255);
          doc.setFontSize(7);
          doc.setFont('helvetica', 'bold');
          doc.text('Who (Member)', 20, boxY + 3.5);
          doc.text('Purchase Age', 52, boxY + 3.5);
          doc.text('Capital Cost (£)', 78, boxY + 3.5);
          doc.text('Rate', 104, boxY + 3.5);
          doc.text('Starting Income', 118, boxY + 3.5);
          doc.text('Annuity Type', 148, boxY + 3.5);

          boxY += 5;
          doc.setFont('helvetica', 'normal');
          doc.setTextColor(51, 65, 85);
          doc.setFontSize(7);

          pdfAnnuityRows.forEach((row) => {
            doc.text(row.who, 20, boxY + 4);
            doc.text(`Age ${row.age} (${row.year})`, 52, boxY + 4);
            doc.text(`£${Math.round((row.capCost) || 0).toLocaleString()}`, 78, boxY + 4);
            doc.text(`${row.rate}%`, 104, boxY + 4);
            doc.setFont('helvetica', 'bold');
            doc.setTextColor(109, 40, 217);
            doc.text(`£${Math.round((row.startIncome) || 0).toLocaleString()}/yr`, 118, boxY + 4);
            doc.setFont('helvetica', 'normal');
            doc.setTextColor(51, 65, 85);
            doc.text(row.annuityType, 148, boxY + 4);
            boxY += 5.5;
          });

          // PCLS, Income Tax & Open Market Option Advice Note inside Annuity Box
          doc.setFont('helvetica', 'italic');
          doc.setFontSize(6.2);
          doc.setTextColor(100, 116, 139);
          doc.text(annNoteLines, 18, boxY + 3);

          p3Y += boxH + 8;
        }
      }

      // SECTION 11a: UNIFIED FIXED-INCOME, DB PENSION & BENEFIT SCHEDULE
      const unifiedIncomeRows: Array<{
        name: string;
        classification: 'Statutory (Gov.)' | 'Contractual DB' | 'Reviewable Benefit' | 'Fixed Income';
        owner: string;
        ages: string;
        annualToday: number;
        lumpSum: number;
        taxIndex: string;
        isReviewable: boolean;
      }> = [];

      if (profile.includeStatePension !== false) {
        const priSpDef = profile.statePensionDeferralYears || 0;
        const priSpEffAge = (profile.statePensionAge || 67) + priSpDef;
        const priSpAmt = Math.round(
          (profile.statePensionAmountAnnual ?? profile.fullStatePensionAmount ?? STATE_PENSION_FULL_ANNUAL) *
            (1 + priSpDef * 0.058)
        );
        if (priSpAmt > 0) {
          unifiedIncomeRows.push({
            name: 'UK State Pension (Primary)',
            classification: 'Statutory (Gov.)',
            owner: primaryName,
            ages: `${priSpEffAge}–Life`,
            annualToday: priSpAmt,
            lumpSum: 0,
            taxIndex: `Taxable / ${profile.enableTripleLock !== false ? 'Triple Lock' : 'CPI'}`,
            isReviewable: false,
          });
        }
      }
      if (profile.isCouplePlanning && profile.partnerIncludeStatePension !== false) {
        const partSpDef = profile.partnerStatePensionDeferralYears || 0;
        const partSpEffAge = (profile.partnerStatePensionAge || 67) + partSpDef;
        const partSpAmt = Math.round(
          (profile.partnerStatePensionAmountAnnual ?? profile.partnerFullStatePensionAmount ?? STATE_PENSION_FULL_ANNUAL) *
            (1 + partSpDef * 0.058)
        );
        if (partSpAmt > 0) {
          unifiedIncomeRows.push({
            name: 'UK State Pension (Partner)',
            classification: 'Statutory (Gov.)',
            owner: partnerName,
            ages: `${partSpEffAge}–Life`,
            annualToday: partSpAmt,
            lumpSum: 0,
            taxIndex: `Taxable / ${profile.partnerEnableTripleLock !== false ? 'Triple Lock' : 'CPI'}`,
            isReviewable: false,
          });
        }
      }
      for (const db of (profile.dbPensions || []).filter((d) => d.enabled && ((d.annualIncome || 0) > 0 || (d.taxFreeLumpSum || 0) > 0))) {
        const isPartDb = db.owner === 'partner';
        unifiedIncomeRows.push({
          name: db.name || 'Defined Benefit Pension',
          classification: 'Contractual DB',
          owner: isPartDb ? partnerName : primaryName,
          ages: `${db.startAge}–${db.endAge ? db.endAge : 'Life'}`,
          annualToday: Math.round(db.annualIncome || 0),
          lumpSum: Math.round(db.taxFreeLumpSum || 0),
          taxIndex: `Taxable / ${db.inflationLinked !== false ? 'CPI' : 'Fixed'}`,
          isReviewable: false,
        });
      }
      for (const fi of (profile.fixedIncomeStreams || []).filter((f) => f.enabled !== false && (f.annualAmount || 0) > 0)) {
        const isPartFi = fi.owner === 'partner';
        const isBenefitFi = /pip|benefit|disability|dla|attendance/i.test(fi.name || '');
        unifiedIncomeRows.push({
          name: fi.name || 'Fixed Income Stream',
          classification: isBenefitFi ? 'Reviewable Benefit' : 'Fixed Income',
          owner: isPartFi ? partnerName : primaryName,
          ages: `${fi.startAge}–${fi.endAge ? fi.endAge : 'Life'}`,
          annualToday: Math.round(fi.annualAmount || 0),
          lumpSum: 0,
          taxIndex: `${fi.type === 'tax_free' ? 'Tax-Free' : 'Taxable'} / ${fi.inflationLinked !== false ? 'CPI' : 'Fixed'}`,
          isReviewable: isBenefitFi,
        });
      }

      if (unifiedIncomeRows.length > 0) {
        const hasReviewableBenefit = unifiedIncomeRows.some((r) => r.isReviewable);
        const unifiedBlockH = 12 + 6 + unifiedIncomeRows.length * 5.2 + 12 + (hasReviewableBenefit ? 5 : 0);
        if (p3Y + unifiedBlockH > 276) {
          doc.addPage();
          curPageNum++;
          renderPageHeader('Sec. 11a — Unified Fixed-Income & Benefit Schedule', curPageNum);
          p3Y = 23;
        }

        doc.setTextColor(slateDark[0], slateDark[1], slateDark[2]);
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(9.2);
        doc.text("11a. Unified Fixed-Income, DB Pension & Benefit Schedule (Today's £)", 14, p3Y + 3);
        p3Y += 5.5;

        // Header Bar
        doc.setFillColor(30, 41, 59);
        doc.rect(14, p3Y, 182, 5.8, 'F');
        doc.setTextColor(255, 255, 255);
        doc.setFontSize(6.2);
        doc.setFont('helvetica', 'bold');
        doc.text('Income Stream', 15.5, p3Y + 3.9);
        doc.text('Classification', 66, p3Y + 3.9);
        doc.text('Owner', 96, p3Y + 3.9);
        doc.text('Ages', 117, p3Y + 3.9);
        doc.text('Annual (£)', 146, p3Y + 3.9, { align: 'right' });
        doc.text('Lump Sum', 164, p3Y + 3.9, { align: 'right' });
        doc.text('Tax / Indexing', 194.5, p3Y + 3.9, { align: 'right' });
        p3Y += 5.8;

        doc.setFontSize(6.1);
        unifiedIncomeRows.forEach((row, idx) => {
          if (idx % 2 === 1) {
            doc.setFillColor(slateLight[0], slateLight[1], slateLight[2]);
            doc.rect(14, p3Y, 182, 5.2, 'F');
          }
          doc.setFont('helvetica', 'bold');
          doc.setTextColor(30, 41, 59);
          const cleanNm = row.name.length > 30 ? `${row.name.slice(0, 28)}...` : row.name;
          doc.text(cleanNm, 15.5, p3Y + 3.6);

          doc.setFont('helvetica', 'bold');
          if (row.isReviewable) {
            doc.setTextColor(180, 83, 9);
          } else if (row.classification === 'Contractual DB') {
            doc.setTextColor(37, 99, 235);
          } else {
            doc.setTextColor(15, 118, 110);
          }
          doc.text(row.classification, 66, p3Y + 3.6);

          doc.setFont('helvetica', 'normal');
          doc.setTextColor(51, 65, 85);
          const cleanOwn = row.owner.length > 12 ? `${row.owner.slice(0, 10)}..` : row.owner;
          doc.text(cleanOwn, 96, p3Y + 3.6);
          doc.text(row.ages, 117, p3Y + 3.6);

          doc.setFont('helvetica', 'bold');
          doc.setTextColor(30, 41, 59);
          doc.text(`£${row.annualToday.toLocaleString()}/yr`, 146, p3Y + 3.6, { align: 'right' });

          doc.setFont('helvetica', 'normal');
          doc.setTextColor(row.lumpSum > 0 ? 15 : 148, row.lumpSum > 0 ? 118 : 163, row.lumpSum > 0 ? 110 : 184);
          doc.text(row.lumpSum > 0 ? `£${row.lumpSum.toLocaleString()}` : '—', 164, p3Y + 3.6, { align: 'right' });

          doc.setTextColor(71, 85, 105);
          doc.text(row.taxIndex, 194.5, p3Y + 3.6, { align: 'right' });
          p3Y += 5.2;
        });

        const guaranteedSum = unifiedIncomeRows.filter((r) => !r.isReviewable).reduce((s, r) => s + r.annualToday, 0);
        const reviewableSum = unifiedIncomeRows.filter((r) => r.isReviewable).reduce((s, r) => s + r.annualToday, 0);
        const lumpSumTot = unifiedIncomeRows.reduce((s, r) => s + r.lumpSum, 0);

        doc.setFillColor(241, 245, 249);
        doc.rect(14, p3Y, 182, 6.0, 'F');
        doc.setDrawColor(203, 213, 225);
        doc.rect(14, p3Y, 182, 6.0, 'D');
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(6.2);
        doc.setTextColor(slateDark[0], slateDark[1], slateDark[2]);
        doc.text(
          `Legally Guaranteed (State + DB): £${guaranteedSum.toLocaleString()}/yr${reviewableSum > 0 ? `  |  Reviewable Benefits: £${reviewableSum.toLocaleString()}/yr` : ''}  |  Combined: £${(guaranteedSum + reviewableSum).toLocaleString()}/yr`,
          16,
          p3Y + 4.1
        );
        if (lumpSumTot > 0) {
          doc.setTextColor(15, 118, 110);
          doc.text(`DB Cash: £${lumpSumTot.toLocaleString()}`, 194.5, p3Y + 4.1, { align: 'right' });
        }
        p3Y += 7.5;

        if (hasReviewableBenefit) {
          doc.setFont('helvetica', 'italic');
          doc.setFontSize(6.1);
          doc.setTextColor(146, 64, 14);
          const pipNoteLines: string[] = doc.splitTextToSize(
            'Benefit Certainty Note: UK PIP is health/eligibility-assessed (not means-tested) and subject to periodic DWP review. It is separated above from statutory/contractual pensions; see Section 15b for Zero-PIP stress results.',
            182
          );
          doc.text(pipNoteLines, 14, p3Y + 1.5);
          p3Y += pipNoteLines.length * 3.1 + 3;
        } else {
          p3Y += 2;
        }

        const hasContractualDb = unifiedIncomeRows.some((r) => r.classification === 'Contractual DB');
        if (hasContractualDb) {
          doc.setFont('helvetica', 'italic');
          doc.setFontSize(6.0);
          doc.setTextColor(51, 65, 85);
          const cobsDbLines: string[] = doc.splitTextToSize(
            'FCA COBS 19.1 Safeguarded Benefits Notice: Transferring safeguarded Defined Benefit (DB) pension rights with a Cash Equivalent Transfer Value (CETV) >£30,000 legally requires regulated advice from an FCA-authorised Pension Transfer Specialist (PTS).',
            182
          );
          if (p3Y + cobsDbLines.length * 3.0 + 2 > 276) {
            doc.addPage();
            curPageNum++;
            renderPageHeader('Sec. 11a — Fixed-Income Regulatory Notice', curPageNum);
            p3Y = 23;
          }
          doc.text(cobsDbLines, 14, p3Y + 1.0);
          p3Y += cobsDbLines.length * 3.0 + 2.5;
        }
      }

      // UK GILT LADDER DETAILS SUMMARY CALLOUT BOX & TABLE (IF GILT LADDER PURCHASED)
      if (profile.giltLadderConfig?.enabled) {
        const gConf = profile.giltLadderConfig;
        const gPurAge = gConf.purchaseAge ?? gConf.startAge ?? targetAge;
        const gPurProj = (projections || []).find((p) => p.age === gPurAge) || retirementYear;
        const gPurYear = gPurProj.year || (new Date().getFullYear() + Math.max(0, gPurAge - currentAge));
        const gPotsObj = sanitizePots(pots, DEFAULT_POTS);
        const gSummary = calculateGiltLadder(gConf, profile, gPotsObj);

        // Check if Gilt Ladder box fits on current page
        const numRungs = Math.min(gSummary.rungs.length, 12);
        doc.setFont('helvetica', 'italic');
        doc.setFontSize(6.0);
        const giltFooterNoteLines: string[] = doc.splitTextToSize(
          '• TCGA 1992 s.115 Statutory Exemption: Capital gains on UK Gilts are 100% exempt from CGT. Low-coupon gilts purchased below par yield tax-free gains.  • Pricing & Execution Disclosure: Quoted gilt prices are clean prices excluding accrued interest (dirty price) and broker dealing spreads (~5–15 bps), which must be verified at execution.',
          174
        );
        const giltBoxH = 25 + (numRungs * 5.2) + 3 + giltFooterNoteLines.length * 2.9;
        if (p3Y + giltBoxH > 275) {
          doc.addPage();
          curPageNum++;
          renderPageHeader('Key Milestone UK Gilt Ladder Portfolio Schedule', curPageNum);
          p3Y = 24;
        }

        // Draw Emerald Themed Container Box
        doc.setFillColor(236, 253, 245); // Emerald-50 tint
        doc.roundedRect(14, p3Y, 182, giltBoxH, 2.5, 2.5, 'F');
        doc.setDrawColor(167, 243, 208); // Emerald-200 border
        doc.roundedRect(14, p3Y, 182, giltBoxH, 2.5, 2.5, 'D');

        // Header Title & Badges
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(8.5);
        doc.setTextColor(5, 150, 105);
        doc.text('Key Milestone UK Gilt Ladder Strategy (0% CGT Liability Matching Portfolio)', 18, p3Y + 5.5);

        // Summary KPI Strip inside box
        let gBoxY = p3Y + 8.5;
        doc.setFillColor(255, 255, 255);
        doc.roundedRect(18, gBoxY, 174, 8.5, 1.5, 1.5, 'F');
        doc.setDrawColor(209, 250, 229);
        doc.roundedRect(18, gBoxY, 174, 8.5, 1.5, 1.5, 'D');

        doc.setFontSize(6.8);
        doc.setTextColor(51, 65, 85);
        doc.setFont('helvetica', 'normal');
        doc.text(`Purchase Age: Age ${gPurAge} (${gPurYear})`, 21, gBoxY + 3.8);
        doc.text(`Duration: ${gConf.durationYears || 5} Years (Ages ${gPurAge + 1} - ${gPurAge + (gConf.durationYears || 5)})`, 68, gBoxY + 3.8);
        const fundSrcLabel = gConf.fundingSource === 'gia' ? 'GIA (Max 0% CGT Benefit)' : (gConf.fundingSource || 'GIA').toUpperCase();
        doc.text(`Funding Pot: ${fundSrcLabel}`, 130, gBoxY + 3.8);

        doc.setFont('helvetica', 'bold');
        doc.setFontSize(6.5);
        doc.setTextColor(5, 150, 105);
        const upfCost = Math.round(gSummary.totalUpfrontCost);
        const totPayout = Math.round(gSummary.totalPayoutDelivered ?? gSummary.totalGuaranteedPayout ?? 0);
        const totTaxFreeGain = Math.round(gSummary.totalTaxFreeCapitalGains ?? gSummary.totalTaxFreeGain ?? 0);
        const netCoupons = Math.max(0, totPayout - upfCost - totTaxFreeGain);
        doc.text(`Principal: £${upfCost.toLocaleString()}`, 21, gBoxY + 7.2);
        doc.setTextColor(126, 34, 206);
        doc.text(`0% CGT Gain: £${totTaxFreeGain.toLocaleString()}`, 55, gBoxY + 7.2);
        doc.setTextColor(180, 83, 9);
        doc.text(`Net Coupons: £${netCoupons.toLocaleString()}`, 94, gBoxY + 7.2);
        doc.setTextColor(30, 64, 175);
        doc.text(`Total Payout: £${totPayout.toLocaleString()}`, 129, gBoxY + 7.2);
        doc.setTextColor(51, 65, 85);
        const effYield = gSummary.effectiveAnnualYieldPercent ?? gSummary.blendedNetYieldPercent ?? 0;
        doc.text(`IRR: ${effYield.toFixed(2)}%`, 169, gBoxY + 7.2);
        doc.setFontSize(7.2);

        // Table Header
        gBoxY += 10.5;
        doc.setFillColor(5, 150, 105);
        doc.rect(18, gBoxY, 174, 5, 'F');
        doc.setTextColor(255, 255, 255);
        doc.setFontSize(6.5);
        doc.setFont('helvetica', 'bold');
        doc.text('Maturity Age (Year)', 20, gBoxY + 3.5);
        doc.text('Gilt Issue & Coupon', 55, gBoxY + 3.5);
        doc.text('Benchmark Price', 101, gBoxY + 3.5);
        doc.text('Upfront Cost (£)', 126, gBoxY + 3.5);
        doc.text('Nominal (£)', 151, gBoxY + 3.5);
        doc.text('Tax-Free Gain (£)', 171, gBoxY + 3.5);

        gBoxY += 5;
        doc.setFont('helvetica', 'normal');
        doc.setTextColor(51, 65, 85);
        doc.setFontSize(6.8);

        gSummary.rungs.slice(0, 12).forEach((rung, rIdx) => {
          if (rIdx % 2 === 1) {
            doc.setFillColor(240, 253, 244);
            doc.rect(18, gBoxY, 174, 5.2, 'F');
          }
          doc.text(`Age ${rung.age} (${rung.year})`, 20, gBoxY + 3.6);
          const gName = rung.giltName.length > 24 ? rung.giltName.substring(0, 22) + '..' : rung.giltName;
          doc.text(gName, 55, gBoxY + 3.6);
          doc.text(`£${rung.cleanPrice.toFixed(2)} / £100`, 101, gBoxY + 3.6);
          doc.text(`£${Math.round(rung.purchaseCost).toLocaleString()}`, 126, gBoxY + 3.6);
          doc.setFont('helvetica', 'bold');
          doc.setTextColor(5, 150, 105);
          doc.text(`£${Math.round(rung.totalNetPayout).toLocaleString()}`, 151, gBoxY + 3.6);
          doc.setTextColor(126, 34, 206);
          const rungGain = rung.taxFreeCapitalGain ?? rung.taxFreeGain ?? 0;
          doc.text(`+£${Math.round(rungGain).toLocaleString()}`, 171, gBoxY + 3.6);
          doc.setFont('helvetica', 'normal');
          doc.setTextColor(51, 65, 85);
          gBoxY += 5.2;
        });

        // Statutory & execution pricing disclosure note at bottom of box
        doc.setFont('helvetica', 'italic');
        doc.setFontSize(6.0);
        doc.setTextColor(100, 116, 139);
        doc.text(giltFooterNoteLines, 18, gBoxY + 3.2);

        p3Y += giltBoxH + 6;
      }

      // =========================================================================
      // VISUAL DIAGRAM MODELS 1 & 2 (SHOWING INDIVIDUAL POT SIZES)
      // =========================================================================
      doc.addPage();
      curPageNum++;
      renderPageHeader('Visual Diagram Models — Capital & Trajectory Analysis', curPageNum);

      let p4Y = 24;

      // DIAGRAM ILLUSTRATION 1: Pot Capital Allocation Stacked Bar
      doc.setFillColor(241, 245, 249);
      doc.roundedRect(14, p4Y, 182, 45, 3, 3, 'F');
      doc.setDrawColor(203, 213, 225);
      doc.roundedRect(14, p4Y, 182, 45, 3, 3, 'D');

      doc.setTextColor(slateDark[0], slateDark[1], slateDark[2]);
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(10);

      const isAdjustedDiagram = profile.adjustForInflation !== false;
      const retOffset = Math.max(0, targetAge - currentAge);
      const retInflFact = Math.pow(1 + (profile.expectedInflationRate ?? 2.5) / 100, retOffset);
      const retScale = (isAdjustedDiagram && retInflFact > 0) ? (1 / retInflFact) : 1;

      recordTocPage('s12');
      doc.text(`Diagram 1: Portfolio Asset Distribution at Retirement Start (Age ${targetAge})${isAdjustedDiagram ? " (Real Terms - Today's £)" : " (Nominal £)"}`, 18, p4Y + 8);

      const totalPotRet = (retirementYear.totalPot || 1) * retScale;
      const penValRet = (retirementYear.pensionPot || 0) * retScale;
      const isaValRet = (retirementYear.isaPot || 0) * retScale;
      const cashValRet = (retirementYear.cashGiaPot || 0) * retScale;
      const giltValRet = (retirementYear.giltLadderPot || 0) * retScale;
      const hasGiltSlice = giltValRet > 10;

      const pPct = Math.round((penValRet / (totalPotRet || 1)) * 100);
      const iPct = Math.round((isaValRet / (totalPotRet || 1)) * 100);
      const gPct = hasGiltSlice ? Math.max(1, Math.round((giltValRet / (totalPotRet || 1)) * 100)) : 0;
      const cPct = Math.max(0, 100 - pPct - iPct - gPct);

      const dBarX = 18;
      const dBarY = p4Y + 14;
      const dBarW = 174;
      const dBarH = 10;

      const pW = (dBarW * pPct) / 100;
      const iW = (dBarW * iPct) / 100;
      const gW = hasGiltSlice ? (dBarW * gPct) / 100 : 0;
      const cW = Math.max(0, dBarW - pW - iW - gW);

      doc.setFillColor(16, 185, 129);
      doc.rect(dBarX, dBarY, Math.max(1, pW), dBarH, 'F');

      if (iW > 0) {
        doc.setFillColor(99, 102, 241);
        doc.rect(dBarX + pW, dBarY, iW, dBarH, 'F');
      }

      if (cW > 0) {
        doc.setFillColor(245, 158, 11);
        doc.rect(dBarX + pW + iW, dBarY, cW, dBarH, 'F');
      }

      if (gW > 0) {
        doc.setFillColor(14, 165, 233);
        doc.rect(dBarX + pW + iW + cW, dBarY, gW, dBarH, 'F');
      }

      let dLgY = dBarY + 16;
      doc.setFontSize(hasGiltSlice ? 7.2 : 8);
      doc.setFont('helvetica', 'bold');

      doc.setFillColor(16, 185, 129);
      doc.rect(18, dLgY, 3.5, 3.5, 'F');
      doc.setTextColor(slateDark[0], slateDark[1], slateDark[2]);
      doc.text(`Pensions: £${Math.round(penValRet).toLocaleString()} (${pPct}%)`, 23, dLgY + 3.2);

      doc.setFillColor(99, 102, 241);
      doc.rect(hasGiltSlice ? 66 : 80, dLgY, 3.5, 3.5, 'F');
      doc.text(`ISAs: £${Math.round(isaValRet).toLocaleString()} (${iPct}%)`, hasGiltSlice ? 71 : 85, dLgY + 3.2);

      doc.setFillColor(245, 158, 11);
      doc.rect(hasGiltSlice ? 108 : 140, dLgY, 3.5, 3.5, 'F');
      doc.text(`Cash/GIA: £${Math.round(cashValRet).toLocaleString()} (${cPct}%)`, hasGiltSlice ? 113 : 145, dLgY + 3.2);

      if (hasGiltSlice) {
        doc.setFillColor(14, 165, 233);
        doc.rect(152, dLgY, 3.5, 3.5, 'F');
        doc.text(`Gilts: £${Math.round(giltValRet).toLocaleString()} (${gPct}%)`, 157, dLgY + 3.2);
      }

      // DIAGRAM ILLUSTRATION 2: Projected Portfolio Wealth Trajectory Curve (SHOWING INDIVIDUAL POT SIZES)
      p4Y += 54;
      doc.setTextColor(slateDark[0], slateDark[1], slateDark[2]);
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(10.5);
      doc.text('Diagram 2: Projected Portfolio Wealth & Individual Pot Trajectory Curves (Nominal £)', 14, p4Y);

      const graphBoxY = p4Y + 4;
      doc.setFillColor(248, 250, 252);
      doc.roundedRect(14, graphBoxY, 182, 85, 3, 3, 'F');
      doc.setDrawColor(203, 213, 225);
      doc.roundedRect(14, graphBoxY, 182, 85, 3, 3, 'D');

      // Y-Axis Grid Lines & Numerical Scale Labels (£0 to £1M+)
      const maxVal = Math.max(1, ...(projections || []).map((p) => p.totalPot || 0));
      doc.setDrawColor(226, 232, 240);
      doc.setFontSize(7);
      doc.setTextColor(100, 116, 139);

      const ySteps = [1.0, 0.75, 0.5, 0.25, 0];
      ySteps.forEach((stepPct) => {
        const stepY = graphBoxY + 14 + (1 - stepPct) * 52;
        doc.line(32, stepY, 186, stepY);
        const lblVal = maxVal * stepPct;
        const fmtVal = lblVal >= 1000000 ? `£${(lblVal / 1000000).toFixed(1)}M` : `£${Math.round(lblVal / 1000)}k`;
        doc.text(fmtVal, 16, stepY + 1.5);
      });

      // X-Axis Milestone Ticks (aligned to full plotted projection span so ticks match curves pixel-for-pixel)
      const diag2EndAge = (projections && projections.length > 0) ? projections[projections.length - 1].age : horizonAge;
      const diag2Span = Math.max(1, diag2EndAge - currentAge);
      const milestoneAges = Array.from(
        new Set([currentAge, profile.pensionAccessAge || 57, targetAge, profile.statePensionAge || 67, 75, horizonAge, diag2EndAge])
      )
        .filter((a) => a >= currentAge && a <= diag2EndAge)
        .sort((a, b) => a - b);
      let lastDiag2LabelX = -999;
      milestoneAges.forEach((mAge) => {
        const pct = Math.max(0, Math.min(1, (mAge - currentAge) / diag2Span));
        const tickX = 32 + pct * 154;
        doc.line(tickX, graphBoxY + 66, tickX, graphBoxY + 68);
        if (tickX - lastDiag2LabelX >= 14 || mAge === diag2EndAge) {
          doc.text(`Age ${mAge}`, tickX - 5, graphBoxY + 72);
          lastDiag2LabelX = tickX;
        }
      });

      // Plot Actual Step-by-Step Trajectory Curves from projections array
      if (projections && projections.length > 0) {
        const totalSteps = projections.length - 1 || 1;

        // 1. Pension Pot Trajectory Curve (Teal [13, 148, 136] - 0.8mm)
        doc.setDrawColor(13, 148, 136);
        doc.setLineWidth(0.8);
        for (let i = 1; i < projections.length; i++) {
          const x1 = 32 + ((i - 1) / totalSteps) * 154;
          const y1 = graphBoxY + 14 + (1 - Math.max(0, projections[i - 1].pensionPot || 0) / maxVal) * 52;
          const x2 = 32 + (i / totalSteps) * 154;
          const y2 = graphBoxY + 14 + (1 - Math.max(0, projections[i].pensionPot || 0) / maxVal) * 52;
          doc.line(x1, y1, x2, y2);
        }

        // 2. ISA Pot Trajectory Curve (Indigo [99, 102, 241] - 0.8mm)
        doc.setDrawColor(99, 102, 241);
        doc.setLineWidth(0.8);
        for (let i = 1; i < projections.length; i++) {
          const x1 = 32 + ((i - 1) / totalSteps) * 154;
          const y1 = graphBoxY + 14 + (1 - Math.max(0, projections[i - 1].isaPot || 0) / maxVal) * 52;
          const x2 = 32 + (i / totalSteps) * 154;
          const y2 = graphBoxY + 14 + (1 - Math.max(0, projections[i].isaPot || 0) / maxVal) * 52;
          doc.line(x1, y1, x2, y2);
        }

        // 3. Cash / GIA Pot Trajectory Curve (Amber [245, 158, 11] - 0.8mm)
        doc.setDrawColor(245, 158, 11);
        doc.setLineWidth(0.8);
        for (let i = 1; i < projections.length; i++) {
          const x1 = 32 + ((i - 1) / totalSteps) * 154;
          const y1 = graphBoxY + 14 + (1 - Math.max(0, projections[i - 1].cashGiaPot || 0) / maxVal) * 52;
          const x2 = 32 + (i / totalSteps) * 154;
          const y2 = graphBoxY + 14 + (1 - Math.max(0, projections[i].cashGiaPot || 0) / maxVal) * 52;
          doc.line(x1, y1, x2, y2);
        }

        // 4. Total Wealth Trajectory Curve (Emerald [16, 185, 129] - Thick 1.3mm)
        doc.setDrawColor(16, 185, 129);
        doc.setLineWidth(1.3);
        for (let i = 1; i < projections.length; i++) {
          const x1 = 32 + ((i - 1) / totalSteps) * 154;
          const y1 = graphBoxY + 14 + (1 - Math.max(0, projections[i - 1].totalPot || 0) / maxVal) * 52;
          const x2 = 32 + (i / totalSteps) * 154;
          const y2 = graphBoxY + 14 + (1 - Math.max(0, projections[i].totalPot || 0) / maxVal) * 52;
          doc.line(x1, y1, x2, y2);
        }

        // Highlight Retirement Start Peak Circle
        const retIdx = projections.findIndex((p) => p.age === targetAge);
        if (retIdx >= 0) {
          const retX = 32 + (retIdx / totalSteps) * 154;
          const retY = graphBoxY + 14 + (1 - Math.max(0, projections[retIdx].totalPot || 0) / maxVal) * 52;
          doc.setFillColor(16, 185, 129);
          doc.circle(retX, retY, 2.5, 'F');
        }
      }

      // Legend for Pot Sizes Inside Box
      let d2LgY = graphBoxY + 77;
      doc.setFontSize(7);
      doc.setFont('helvetica', 'bold');

      doc.setFillColor(16, 185, 129);
      doc.rect(20, d2LgY, 3, 3, 'F');
      doc.setTextColor(15, 23, 42);
      doc.text('Total Wealth', 24, d2LgY + 2.5);

      doc.setFillColor(13, 148, 136);
      doc.rect(65, d2LgY, 3, 3, 'F');
      doc.text('Pension Pot', 69, d2LgY + 2.5);

      doc.setFillColor(99, 102, 241);
      doc.rect(110, d2LgY, 3, 3, 'F');
      doc.text('ISA Pot', 114, d2LgY + 2.5);

      doc.setFillColor(245, 158, 11);
      doc.rect(145, d2LgY, 3, 3, 'F');
      doc.text('Cash/GIA Pot', 149, d2LgY + 2.5);

      // =========================================================================
      // PAGE 5: DIAGRAM 3 (WITH YEAR LABELS) & DIAGRAM 4 (LEGEND INSIDE BOX) & LEGAL NOTICE
      // =========================================================================
      // =========================================================================
      // PAGE 5: DIAGRAM 3 (NOMINAL £) & DIAGRAM 4 (TODAY'S £ REAL TERMS)
      // =========================================================================
      doc.addPage();
      curPageNum++;
      renderPageHeader('Section 13 — Drawdown Income Charts (Nom. & Real)', curPageNum);

      let p5Y = 24;

      // DIAGRAM ILLUSTRATION 3: Annual Drawdown Income & Source Breakdown (NOMINAL £)
      const d3BoxHeight = 80;
      doc.setFillColor(248, 250, 252);
      doc.roundedRect(14, p5Y, 182, d3BoxHeight, 3, 3, 'F');
      doc.setDrawColor(203, 213, 225);
      doc.roundedRect(14, p5Y, 182, d3BoxHeight, 3, 3, 'D');

      doc.setTextColor(slateDark[0], slateDark[1], slateDark[2]);
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(9.5);
      recordTocPage('s13');
      doc.text('Diagram 3: Actual Household Consumption by Funding Source (Nominal £, Excl. PCLS->ISA & Surplus)', 18, p5Y + 8);

      const d3BoxY = p5Y + 14;

      const d3Ages = [
        { age: targetAge, x: 38 },
        { age: Math.min(horizonAge, targetAge + 5), x: 67 },
        { age: Math.min(horizonAge, profile.statePensionAge || 67), x: 96 },
        { age: Math.min(horizonAge, 75), x: 125 },
        { age: Math.min(horizonAge, 80), x: 154 },
        { age: horizonAge, x: 180 },
      ];

      // Y-Axis Grid Lines & Scales for Nominal Consumption Chart — exclude PCLS wrapper transfers & reinvested surplus
      const getNominalTarget = (p: YearProjection | undefined, age: number) => {
        let nominal = p?.targetRetirementIncome;
        if (!nominal) {
          const infFact = Math.pow(1 + (profile.expectedInflationRate ?? 2.5) / 100, Math.max(0, age - profile.currentAge));
          let increaseFact = infFact;
          if (profile.incomeIncreaseMode === 'custom') {
            increaseFact = Math.pow(1 + (profile.customIncomeIncreasePercent ?? 0)/100, Math.max(0, age - profile.currentAge));
          }
          nominal = getTargetIncomeForAge(profile, age) * increaseFact;
        }
        return nominal;
      };

      const nomIncomes = (projections || []).filter((p) => p.isRetired).map((p) => {
        const spendable = p.netLivingIncome ?? Math.max(0, (p.netRetirementIncome || 0) - (p.pclsReinvestedToPots || 0));
        return Math.min(getNominalTarget(p, p.age), spendable);
      });

      const nomTargets = (projections || []).filter((p) => p.isRetired).map((p) => getNominalTarget(p, p.age));
      const maxRetIncNom = Math.max(40000, ...nomIncomes, ...nomTargets);

      doc.setDrawColor(226, 232, 240);
      doc.setFontSize(6.5);
      doc.setTextColor(100, 116, 139);

      const incYSteps = [1.0, 0.75, 0.5, 0.25, 0];
      incYSteps.forEach((stepPct) => {
        const stepY = d3BoxY + 6 + (1 - stepPct) * 40;
        doc.line(32, stepY, 186, stepY);
        const fmtVal = `£${Math.round((maxRetIncNom * stepPct) / 1000)}k`;
        doc.text(fmtVal, 16, stepY + 1.5);
      });

      // Target Requirement Line & Markers per age bar (Rose)
      const targetPointsNom = d3Ages.map((item) => {
        const p = (projections || []).find((proj) => proj.age === item.age) || retirementYear;
        const targetVal = getNominalTarget(p, item.age);
        const y = d3BoxY + 6 + (1 - Math.min(1, targetVal / (maxRetIncNom || 1))) * 40;
        return { x: item.x, y, targetVal };
      });

      doc.setDrawColor(225, 29, 72);
      doc.setLineWidth(0.9);
      for (let i = 0; i < targetPointsNom.length - 1; i++) {
        doc.line(targetPointsNom[i].x, targetPointsNom[i].y, targetPointsNom[i + 1].x, targetPointsNom[i + 1].y);
      }
      targetPointsNom.forEach((pt) => {
        doc.setFillColor(225, 29, 72);
        doc.circle(pt.x, pt.y, 1.2, 'F');
      });

      const firstNomTarget = targetPointsNom[0]?.targetVal || 0;
      const allNomTargetsEqual = targetPointsNom.every((pt) => Math.abs(pt.targetVal - firstNomTarget) < 1);

      // Stacked Consumption Layer Bars in Nominal £ (strictly scaled to Actual Household Consumption, excluding PCLS->ISA & reinvested surplus)
      d3Ages.forEach((item) => {
        const p = (projections || []).find((proj) => proj.age === item.age) || retirementYear;
        const pYear = p.year || (new Date().getFullYear() + (item.age - currentAge));

        const stateIncNom = p.statePensionReceived || 0;
        const dbIncNom = (p.dbPensionIncomeReceived || 0) + (p.taxableFixedIncomeReceived || 0) + (p.taxFreeFixedIncomeReceived || 0) + (p.transitionWorkingLivingSpend || 0);
        const annIncNom = p.annuityIncomeReceived || 0;
        const penDrawdownNom = Math.max(0, (p.pensionDrawdown || 0) - (p.pclsReinvestedToPots || 0));
        const isaCashDrawdownNom = (p.isaDrawdown || 0) + (p.cashDrawdown || 0) + (p.giltLadderIncomeReceived || 0);
        const grossBarSum = stateIncNom + dbIncNom + annIncNom + penDrawdownNom + isaCashDrawdownNom;
        const spendableNom = p.netLivingIncome ?? Math.max(0, (p.netRetirementIncome || 0) - (p.pclsReinvestedToPots || 0));
        const actualConsumptionNom = Math.min(getNominalTarget(p, item.age), spendableNom);
        const netScale = grossBarSum > 0 && actualConsumptionNom > 0 ? Math.min(1, actualConsumptionNom / grossBarSum) : 1;

        const hState = Math.min(40, ((stateIncNom * netScale) / (maxRetIncNom || 1)) * 40);
        const hDb = Math.min(40, ((dbIncNom * netScale) / (maxRetIncNom || 1)) * 40);
        const hAnn = Math.min(40, ((annIncNom * netScale) / (maxRetIncNom || 1)) * 40);
        const hPenDrawdown = Math.min(40, ((penDrawdownNom * netScale) / (maxRetIncNom || 1)) * 40);
        const hIsaDrawdown = Math.min(40, ((isaCashDrawdownNom * netScale) / (maxRetIncNom || 1)) * 40);

        const barBottomY = d3BoxY + 46;
        let currentY = barBottomY;
        const barW = 12;

        if (hState > 0) {
          currentY -= hState;
          doc.setFillColor(99, 102, 241);
          doc.rect(item.x - barW / 2, currentY, barW, hState, 'F');
        }
        if (hDb > 0) {
          currentY -= hDb;
          doc.setFillColor(245, 158, 11);
          doc.rect(item.x - barW / 2, currentY, barW, hDb, 'F');
        }
        if (hAnn > 0) {
          currentY -= hAnn;
          doc.setFillColor(109, 40, 217);
          doc.rect(item.x - barW / 2, currentY, barW, hAnn, 'F');
        }
        if (hPenDrawdown > 0) {
          currentY -= hPenDrawdown;
          doc.setFillColor(16, 185, 129);
          doc.rect(item.x - barW / 2, currentY, barW, hPenDrawdown, 'F');
        }
        if (hIsaDrawdown > 0) {
          currentY -= hIsaDrawdown;
          doc.setFillColor(6, 182, 212); // Cyan for ISA/Cash Drawdown
          doc.rect(item.x - barW / 2, currentY, barW, hIsaDrawdown, 'F');
        }

        doc.setFontSize(6.5);
        doc.setTextColor(51, 65, 85);
        doc.setFont('helvetica', 'bold');
        doc.text(`Age ${item.age}`, item.x - 5, d3BoxY + 49);
        doc.setFont('helvetica', 'normal');
        doc.text(`(${pYear})`, item.x - 6, d3BoxY + 53);
      });

      // Draw Target Requirement Line & White-Pill Label ON TOP of bars
      doc.setDrawColor(225, 29, 72);
      doc.setLineWidth(0.9);
      for (let i = 0; i < targetPointsNom.length - 1; i++) {
        doc.line(targetPointsNom[i].x, targetPointsNom[i].y, targetPointsNom[i + 1].x, targetPointsNom[i + 1].y);
      }
      targetPointsNom.forEach((pt) => {
        doc.setFillColor(225, 29, 72);
        doc.circle(pt.x, pt.y, 1.2, 'F');
      });
      const d3LblText = allNomTargetsEqual
        ? `Target Net £${Math.round(firstNomTarget).toLocaleString()}/yr`
        : 'Target Net (Age-Phased Nominal)';
      doc.setFillColor(255, 255, 255);
      doc.roundedRect(126, d3BoxY + 0.5, 62, 5, 1, 1, 'F');
      doc.setTextColor(225, 29, 72);
      doc.setFontSize(6.5);
      doc.setFont('helvetica', 'bold');
      doc.text(d3LblText, 128, d3BoxY + 4);

      // Legend Inside Box 3
      let d3LgY = d3BoxY + 58;
      doc.setFontSize(6.5);
      doc.setFont('helvetica', 'bold');

      doc.setFillColor(6, 182, 212);
      doc.rect(16, d3LgY, 3, 3, 'F');
      doc.setTextColor(slateDark[0], slateDark[1], slateDark[2]);
      doc.text('ISA/Cash Drawdown', 20, d3LgY + 2.5);

      doc.setFillColor(16, 185, 129);
      doc.rect(55, d3LgY, 3, 3, 'F');
      doc.text('Pension Drawdown', 59, d3LgY + 2.5);

      doc.setFillColor(109, 40, 217);
      doc.rect(94, d3LgY, 3, 3, 'F');
      doc.text('Annuity Income', 98, d3LgY + 2.5);

      doc.setFillColor(99, 102, 241);
      doc.rect(126, d3LgY, 3, 3, 'F');
      doc.text('State Pension', 130, d3LgY + 2.5);

      doc.setFillColor(245, 158, 11);
      doc.rect(156, d3LgY, 3, 3, 'F');
      doc.text('DB & Fixed', 160, d3LgY + 2.5);

      // -------------------------------------------------------------------------
      // DIAGRAM ILLUSTRATION 4: Annual Drawdown Income & Source Breakdown (TODAY'S £ REAL TERMS)
      // -------------------------------------------------------------------------
      p5Y += 84;
      const d4BoxHeight = 80;
      doc.setFillColor(248, 250, 252);
      doc.roundedRect(14, p5Y, 182, d4BoxHeight, 3, 3, 'F');
      doc.setDrawColor(203, 213, 225);
      doc.roundedRect(14, p5Y, 182, d4BoxHeight, 3, 3, 'D');

      doc.setTextColor(slateDark[0], slateDark[1], slateDark[2]);
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(9.5);
      doc.text("Diagram 4: Actual Household Consumption by Funding Source (Today's £ Real, Excl. PCLS->ISA & Surplus)", 18, p5Y + 8);

      const d4BoxY = p5Y + 14;

      const realIncomes = (projections || []).filter((p) => p.isRetired).map((p) => {
        const infFact = Math.pow(1 + (profile.expectedInflationRate ?? 2.5) / 100, p.age - currentAge);
        const spendableNom = p.netLivingIncome ?? Math.max(0, (p.netRetirementIncome || 0) - (p.pclsReinvestedToPots || 0));
        return Math.min(getNominalTarget(p, p.age), spendableNom) / infFact;
      });
      
      const realTargets = (projections || []).filter((p) => p.isRetired).map((p) => {
        const infFact = Math.pow(1 + (profile.expectedInflationRate ?? 2.5) / 100, Math.max(0, p.age - profile.currentAge));
        return getNominalTarget(p, p.age) / infFact;
      });
      const maxRetIncReal = Math.max(35000, ...realIncomes, ...realTargets);

      doc.setDrawColor(226, 232, 240);
      doc.setFontSize(6.5);
      doc.setTextColor(100, 116, 139);

      incYSteps.forEach((stepPct) => {
        const stepY = d4BoxY + 6 + (1 - stepPct) * 40;
        doc.line(32, stepY, 186, stepY);
        const fmtVal = `£${Math.round((maxRetIncReal * stepPct) / 1000)}k`;
        doc.text(fmtVal, 16, stepY + 1.5);
      });

      // Target Requirement Line & Markers per age bar for Real Terms (Rose)
      const targetPointsReal = d3Ages.map((item) => {
        
        const p = (projections || []).find((proj) => proj.age === item.age) || retirementYear;
        const infFact = Math.pow(1 + (profile.expectedInflationRate ?? 2.5) / 100, Math.max(0, item.age - profile.currentAge));
        const targetVal = getNominalTarget(p, item.age) / infFact;
        const y = d4BoxY + 6 + (1 - Math.min(1, targetVal / (maxRetIncReal || 1))) * 40;
        return { x: item.x, y, targetVal };
      });

      doc.setDrawColor(225, 29, 72);
      doc.setLineWidth(0.9);
      for (let i = 0; i < targetPointsReal.length - 1; i++) {
        doc.line(targetPointsReal[i].x, targetPointsReal[i].y, targetPointsReal[i + 1].x, targetPointsReal[i + 1].y);
      }
      targetPointsReal.forEach((pt) => {
        doc.setFillColor(225, 29, 72);
        doc.circle(pt.x, pt.y, 1.2, 'F');
      });

      const firstRealTarget = targetPointsReal[0]?.targetVal || 0;
      const allRealTargetsEqual = targetPointsReal.every((pt) => Math.abs(pt.targetVal - firstRealTarget) < 1);

      d3Ages.forEach((item) => {
        const p = (projections || []).find((proj) => proj.age === item.age) || retirementYear;
        const pYear = p.year || (new Date().getFullYear() + (item.age - currentAge));
        const infFact = Math.pow(1 + (profile.expectedInflationRate ?? 2.5) / 100, item.age - currentAge);

        const stateIncReal = (p.statePensionReceived || 0) / infFact;
        const dbIncReal = ((p.dbPensionIncomeReceived || 0) + (p.taxableFixedIncomeReceived || 0) + (p.taxFreeFixedIncomeReceived || 0) + (p.transitionWorkingLivingSpend || 0)) / infFact;
        const annIncReal = (p.annuityIncomeReceived || 0) / infFact;
        const penDrawdownReal = Math.max(0, (p.pensionDrawdown || 0) - (p.pclsReinvestedToPots || 0)) / infFact;
        const isaCashDrawdownReal = ((p.isaDrawdown || 0) + (p.cashDrawdown || 0) + (p.giltLadderIncomeReceived || 0)) / infFact;
        const grossRealSum = stateIncReal + dbIncReal + annIncReal + penDrawdownReal + isaCashDrawdownReal;
        const spendableNom4 = p.netLivingIncome ?? Math.max(0, (p.netRetirementIncome || 0) - (p.pclsReinvestedToPots || 0));
        const spendableReal = Math.min(getNominalTarget(p, item.age), spendableNom4) / infFact;
        const netRealScale = grossRealSum > 0 && spendableReal > 0 ? Math.min(1, spendableReal / grossRealSum) : 1;

        const hState = Math.min(40, ((stateIncReal * netRealScale) / (maxRetIncReal || 1)) * 40);
        const hDb = Math.min(40, ((dbIncReal * netRealScale) / (maxRetIncReal || 1)) * 40);
        const hAnn = Math.min(40, ((annIncReal * netRealScale) / (maxRetIncReal || 1)) * 40);
        const hPenDrawdown = Math.min(40, ((penDrawdownReal * netRealScale) / (maxRetIncReal || 1)) * 40);
        const hIsaDrawdown = Math.min(40, ((isaCashDrawdownReal * netRealScale) / (maxRetIncReal || 1)) * 40);

        const barBottomY = d4BoxY + 46;
        let currentY = barBottomY;
        const barW = 12;

        if (hState > 0) {
          currentY -= hState;
          doc.setFillColor(99, 102, 241);
          doc.rect(item.x - barW / 2, currentY, barW, hState, 'F');
        }
        if (hDb > 0) {
          currentY -= hDb;
          doc.setFillColor(245, 158, 11);
          doc.rect(item.x - barW / 2, currentY, barW, hDb, 'F');
        }
        if (hAnn > 0) {
          currentY -= hAnn;
          doc.setFillColor(109, 40, 217);
          doc.rect(item.x - barW / 2, currentY, barW, hAnn, 'F');
        }
        if (hPenDrawdown > 0) {
          currentY -= hPenDrawdown;
          doc.setFillColor(16, 185, 129);
          doc.rect(item.x - barW / 2, currentY, barW, hPenDrawdown, 'F');
        }
        if (hIsaDrawdown > 0) {
          currentY -= hIsaDrawdown;
          doc.setFillColor(6, 182, 212); // Cyan for ISA/Cash Drawdown
          doc.rect(item.x - barW / 2, currentY, barW, hIsaDrawdown, 'F');
        }

        doc.setFontSize(6.5);
        doc.setTextColor(51, 65, 85);
        doc.setFont('helvetica', 'bold');
        doc.text(`Age ${item.age}`, item.x - 5, d4BoxY + 49);
        doc.setFont('helvetica', 'normal');
        doc.text(`(${pYear})`, item.x - 6, d4BoxY + 53);
      });

      // Draw Real Target Line & White-Pill Label ON TOP of bars
      doc.setDrawColor(225, 29, 72);
      doc.setLineWidth(0.9);
      for (let i = 0; i < targetPointsReal.length - 1; i++) {
        doc.line(targetPointsReal[i].x, targetPointsReal[i].y, targetPointsReal[i + 1].x, targetPointsReal[i + 1].y);
      }
      targetPointsReal.forEach((pt) => {
        doc.setFillColor(225, 29, 72);
        doc.circle(pt.x, pt.y, 1.2, 'F');
      });
      const d4LblText = allRealTargetsEqual
        ? `Target Net £${Math.round(firstRealTarget).toLocaleString()}/yr (Real)`
        : 'Target Net (Age-Phased Real)';
      doc.setFillColor(255, 255, 255);
      doc.roundedRect(126, d4BoxY + 0.5, 62, 5, 1, 1, 'F');
      doc.setTextColor(225, 29, 72);
      doc.setFontSize(6.5);
      doc.setFont('helvetica', 'bold');
      doc.text(d4LblText, 128, d4BoxY + 4);

      // Legend Inside Box 4
      let d4LgY = d4BoxY + 58;
      doc.setFontSize(6.5);
      doc.setFont('helvetica', 'bold');

      doc.setFillColor(6, 182, 212);
      doc.rect(16, d4LgY, 3, 3, 'F');
      doc.setTextColor(slateDark[0], slateDark[1], slateDark[2]);
      doc.text('ISA/Cash Drawdown', 20, d4LgY + 2.5);

      doc.setFillColor(16, 185, 129);
      doc.rect(55, d4LgY, 3, 3, 'F');
      doc.text('Pension Drawdown', 59, d4LgY + 2.5);

      doc.setFillColor(109, 40, 217);
      doc.rect(94, d4LgY, 3, 3, 'F');
      doc.text('Annuity Income', 98, d4LgY + 2.5);

      doc.setFillColor(99, 102, 241);
      doc.rect(126, d4LgY, 3, 3, 'F');
      doc.text('State Pension', 130, d4LgY + 2.5);

      doc.setFillColor(245, 158, 11);
      doc.rect(156, d4LgY, 3, 3, 'F');
      doc.text('DB & Fixed', 160, d4LgY + 2.5);

      // =========================================================================
      // DEFICIT RISK ANALYSIS & LEGAL GUIDANCE DISCLAIMER
      // =========================================================================
      doc.addPage();
      curPageNum++;
      renderPageHeader('Section 14 — Deficit Risk & Legal Guidance', curPageNum);

      let p6Y = 24;

      // DIAGRAM ILLUSTRATION 5: Annual Shortfall & Surplus Deficit Risk Analysis
      const d5BoxHeight = 80;
      doc.setFillColor(248, 250, 252);
      doc.roundedRect(14, p6Y, 182, d5BoxHeight, 3, 3, 'F');
      doc.setDrawColor(203, 213, 225);
      doc.roundedRect(14, p6Y, 182, d5BoxHeight, 3, 3, 'D');

      doc.setTextColor(slateDark[0], slateDark[1], slateDark[2]);
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(10);
      recordTocPage('s14');
      doc.text('Diagram 5: Annual Shortfall & Surplus Deficit Risk Analysis', 18, p6Y + 8);

      const d5BoxY = p6Y + 14;

      // Compute real data-driven surplus / deficit values across 7 sampled retirement ages up to horizonAge
      const diag5StartAge = Math.max(currentAge, targetAge);
      const diag5EndAge = Math.max(diag5StartAge + 1, horizonAge);
      const xAges = Array.from({ length: 7 }, (_, i) =>
        Math.round(diag5StartAge + ((diag5EndAge - diag5StartAge) * i) / 6)
      );

      // For each sampled age, compute actual real-terms annual shortfall (<0) or sustainable buffer (>0)
      const d5InfRate = (profile.expectedInflationRate ?? 2.5) / 100;
      const d5Values = xAges.map((a) => {
        const row = (projections || []).find((p) => p.age === a);
        if (!row) return 0;
        const defl = profile.adjustForInflation !== false ? Math.pow(1 + d5InfRate, Math.max(0, a - currentAge)) : 1;
        const sf = (row.incomeShortfall || 0) / defl;
        if (sf > 25) return -sf;
        const excess = (row.annualIncomeExcess || 0) / defl;
        if (excess > 50) return excess;
        // Funded year with remaining capital: show annualized remaining pot buffer (>0)
        const remYears = Math.max(1, diag5EndAge - a + 1);
        return Math.max(0, ((row.totalPot || 0) / defl) / remYears);
      });

      const maxPosVal = Math.max(10000, ...d5Values.filter((v) => v > 0));
      const maxNegVal = Math.max(10000, ...d5Values.filter((v) => v < 0).map((v) => Math.abs(v)));
      const fmtD5Scale = (v: number, sign: '+' | '-') =>
        v >= 1000000 ? `${sign}£${(v / 1000000).toFixed(1)}M` : `${sign}£${Math.round(v / 1000)}k`;

      // EXPLICIT Y-AXIS NUMERICAL SCALES (dynamic to real data)
      doc.setDrawColor(226, 232, 240);
      doc.setFontSize(6.5);
      doc.setTextColor(100, 116, 139);
      doc.setFont('helvetica', 'bold');

      doc.line(32, d5BoxY + 8, 186, d5BoxY + 8);
      doc.text(fmtD5Scale(maxPosVal, '+'), 16, d5BoxY + 9.5);

      doc.line(32, d5BoxY + 18, 186, d5BoxY + 18);
      doc.text(fmtD5Scale(maxPosVal / 2, '+'), 16, d5BoxY + 19.5);

      // ZERO BASELINE LINE (Solid Slate Line)
      doc.setDrawColor(71, 85, 105);
      doc.setLineWidth(0.8);
      doc.line(32, d5BoxY + 28, 186, d5BoxY + 28);
      doc.setTextColor(15, 23, 42);
      doc.text('£0 Baseline', 16, d5BoxY + 29.5);

      doc.setDrawColor(226, 232, 240);
      doc.setLineWidth(0.2);
      doc.line(32, d5BoxY + 37, 186, d5BoxY + 37);
      doc.setTextColor(225, 29, 72);
      doc.text(fmtD5Scale(maxNegVal / 2, '-'), 16, d5BoxY + 38.5);

      doc.line(32, d5BoxY + 44, 186, d5BoxY + 44);
      doc.text(fmtD5Scale(maxNegVal, '-'), 16, d5BoxY + 45.5);

      doc.setFontSize(6.5);
      doc.setTextColor(100, 116, 139);
      xAges.forEach((a, idx) => {
        const xPos = 38 + idx * 24;
        doc.line(xPos, d5BoxY + 27, xPos, d5BoxY + 29);
        doc.text(`Age ${a}`, xPos - 5, d5BoxY + 50);

        const val = d5Values[idx];
        if (val < -1) {
          const barH = Math.max(2, Math.min(16, (Math.abs(val) / maxNegVal) * 16));
          doc.setFillColor(225, 29, 72);
          doc.rect(xPos - 4, d5BoxY + 28, 8, barH, 'F');
        } else if (val > 1) {
          const barH = Math.max(2, Math.min(20, (val / maxPosVal) * 20));
          doc.setFillColor(16, 185, 129);
          doc.rect(xPos - 4, d5BoxY + 28 - barH, 8, barH, 'F');
        }
      });

      // LEGEND ENTIRELY INSIDE ENCLOSING BOX 5
      let d5LgY = d5BoxY + 58;
      doc.setFontSize(7);
      doc.setFont('helvetica', 'bold');

      doc.setFillColor(16, 185, 129);
      doc.rect(18, d5LgY, 3, 3, 'F');
      doc.setTextColor(slateDark[0], slateDark[1], slateDark[2]);
      doc.text('Annual Surplus Buffer (£0+)', 22, d5LgY + 2.5);

      doc.setFillColor(225, 29, 72);
      doc.rect(80, d5LgY, 3, 3, 'F');
      doc.text('Annual Deficit / Shortfall Risk', 84, d5LgY + 2.5);

      const firstShortfallAgeVal = shortfallYears[0]?.age || targetAge;
      doc.setFontSize(7);
      doc.setFont('helvetica', 'normal');
      doc.setTextColor(100, 116, 139);
      doc.text(`Status: ${isPlanFeasible ? '0% Deficit Risk.' : `Shortfall Age ${firstShortfallAgeVal}.`}`, 145, d5LgY + 2.5);

      // Regulatory Disclaimers & FCA Compliance Notice (Page 6 Bottom)
      p6Y += 88;
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(6.8);
      const disItems: Array<{ text: string; bold?: boolean; color?: [number, number, number] }> = [
        {
          text: `1. Educational Model Only: This document is generated by ${appName} for educational and planning modeling purposes only. It does not constitute formal financial, tax, or investment advice regulated by the Financial Conduct Authority (FCA).`,
        },
        {
          text: '2. UK Tax Legislation: Tax calculations reflect UK 2026/27 tax bands, Scottish tax rates (where enabled), LSA (£268,275), LSDBA (£1,073,100), and Finance Act 2026 s.71 (IHT on unused pensions from 6 April 2027). Tax treatment depends on individual circumstances and may change in future UK Finance Acts.',
        },
        {
          text: '3. FCA COBS 19.1 (Defined Benefit Transfers): Transferring safeguarded Defined Benefit pension rights valued over £30,000 legally requires regulated advice from an FCA-authorised Pension Transfer Specialist (PTS).',
        },
        {
          text: '4. Annuity Open Market Option: Before purchasing an annuity, retirees should exercise their Open Market Option (and check enhanced or impaired-life underwriting rates) rather than accepting an incumbent provider\'s default quote.',
        },
        {
          text: '5. Professional Advice: Before executing pension withdrawals, gilt trades, estate gifting, or annuity purchases, consult an FCA-regulated Independent Financial Adviser (IFA).',
        },
        ...(hasRecyclingRisk
          ? [{
              text: '6. HMRC Schedule 29 Notice: PCLS Recycling Risk detected. Review ongoing pension contributions during the PCLS extraction window.',
              bold: true,
              color: [185, 28, 28] as [number, number, number],
            }]
          : []),
      ];
      const wrappedDisItems = disItems.map((it) => {
        doc.setFont('helvetica', it.bold ? 'bold' : 'normal');
        doc.setFontSize(6.8);
        return { ...it, lines: doc.splitTextToSize(it.text, 174) as string[] };
      });
      const totalDisLines = wrappedDisItems.reduce((sum, it) => sum + it.lines.length, 0);
      const disBoxH = 12 + totalDisLines * 3.3 + wrappedDisItems.length * 1.4;
      doc.setFillColor(slateLight[0], slateLight[1], slateLight[2]);
      doc.roundedRect(14, p6Y, 182, disBoxH, 3, 3, 'F');
      doc.setDrawColor(226, 232, 240);
      doc.roundedRect(14, p6Y, 182, disBoxH, 3, 3, 'D');

      doc.setTextColor(slateDark[0], slateDark[1], slateDark[2]);
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(9);
      doc.text('Important UK Financial Planning Guidance Notice & Legal Disclaimer', 18, p6Y + 7);

      let disCursorY = p6Y + 12.5;
      wrappedDisItems.forEach((it) => {
        doc.setFont('helvetica', it.bold ? 'bold' : 'normal');
        doc.setFontSize(6.8);
        const col = it.color || [100, 116, 139];
        doc.setTextColor(col[0], col[1], col[2]);
        doc.text(it.lines, 18, disCursorY);
        disCursorY += it.lines.length * 3.3 + 1.4;
      });

      // =========================================================================
      // MONTE CARLO VOLATILITY & STRESS TEST ANALYSIS (PART 1, 2, 3)
      // =========================================================================
      const mcNormal = mcNormalPrelim;

      // PART 1: Standard Volatility
      doc.addPage();
      curPageNum++;
      renderPageHeader('Monte Carlo Volatility & Risk Simulation (Part 1)', curPageNum);

      let mcY = 24;
      doc.setTextColor(slateDark[0], slateDark[1], slateDark[2]);
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(10.5);
      recordTocPage('s15');
      doc.text('Monte Carlo Volatility & Risk Simulation (Standard Market Conditions, Nominal £)', 14, mcY);

      mcY += 5;
      // Key Metrics Box
      doc.setFillColor(248, 250, 252);
      doc.roundedRect(14, mcY, 182, 18, 3, 3, 'F');
      doc.setDrawColor(226, 232, 240);
      doc.roundedRect(14, mcY, 182, 18, 3, 3, 'D');

      doc.setFont('helvetica', 'bold');
      const normSuccess = mcNormal?.successRate ?? mcNormal?.successRateTargetAge ?? 0;
      const normMedWealth = mcNormal?.medianFinalWealth ?? mcNormal?.medianEndPot ?? 0;
      const normP10Wealth = mcNormal?.p10FinalWealth ?? mcNormal?.p10EndPot ?? 0;
      const normPercentiles = mcNormal?.percentiles || mcNormal?.agePercentiles?.map(p => ({ ...p, p10: p.p10TotalPot, p25: p.p25TotalPot, p50: p.p50TotalPot, p75: p.p75TotalPot, p90: p.p90TotalPot })) || [];

      doc.setFontSize(7.5);
      doc.setTextColor(100, 116, 139);
      doc.text('SUCCESS RATE TO AGE ' + horizonAge, 18, mcY + 5.5);
      doc.setFontSize(9);
      const mcRobustLabel =
        normSuccess >= 95
          ? hasHeadlineCaveats
            ? 'Robust — See Caveats'
            : 'Extremely Robust'
          : normSuccess >= 80
          ? 'Moderate Risk'
          : 'High Deficit Risk';
      doc.setTextColor(
        normSuccess >= 90 ? (hasHeadlineCaveats ? 180 : 16) : 225,
        normSuccess >= 90 ? (hasHeadlineCaveats ? 83 : 185) : 29,
        normSuccess >= 90 ? (hasHeadlineCaveats ? 9 : 129) : 72
      );
      const mcHeadlineText =
        mcFixedSuccessRate !== null && mcFixedSuccessRate < normSuccess - 5
          ? `${normSuccess.toFixed(1)}% Flex | ${mcFixedSuccessRate.toFixed(1)}% Fixed`
          : `${normSuccess.toFixed(1)}% (${mcRobustLabel})`;
      doc.setFontSize(mcHeadlineText.length > 26 ? 8.2 : 9);
      doc.text(mcHeadlineText, 18, mcY + 13);

      doc.setFontSize(7.5);
      doc.setTextColor(100, 116, 139);
      doc.text('MEDIAN POT AT AGE ' + horizonAge, 85, mcY + 5.5);
      doc.setFontSize(9);
      doc.setTextColor(13, 148, 136);
      doc.text(`£${Math.round(normMedWealth).toLocaleString()}`, 85, mcY + 13);

      doc.setFontSize(7.5);
      doc.setTextColor(100, 116, 139);
      doc.text('10TH PERCENTILE (WORST 10%)', 145, mcY + 5.5);
      doc.setFontSize(9);
      doc.setTextColor(225, 29, 72);
      doc.text(`£${Math.round(normP10Wealth).toLocaleString()}`, 145, mcY + 13);

      mcY += 23;

      // Standard Market Monte Carlo Fan Chart
      const mcChartY = mcY;
      const mcChartH = 62;
      doc.setFillColor(248, 250, 252);
      doc.roundedRect(14, mcChartY, 182, mcChartH, 3, 3, 'F');
      doc.setDrawColor(203, 213, 225);
      doc.roundedRect(14, mcChartY, 182, mcChartH, 3, 3, 'D');

      doc.setFont('helvetica', 'bold');
      doc.setFontSize(8);
      doc.setTextColor(30, 41, 59);
      doc.text('Monte Carlo Stochastic Fan Chart (Percentile Wealth Trajectories)', 18, mcChartY + 5.5);

      const allNormAgesData = mcNormal.agePercentiles || [];
      const normMaxVal = Math.max(1, ...allNormAgesData.map(p => p.p90TotalPot || p.p50TotalPot || 0));

      // Y-Axis Grid Lines & Scale Labels
      doc.setDrawColor(226, 232, 240);
      doc.setFontSize(6.5);
      doc.setFont('helvetica', 'normal');
      doc.setTextColor(100, 116, 139);

      const mcYSteps = [1.0, 0.75, 0.5, 0.25, 0];
      mcYSteps.forEach((stepPct) => {
        const stepY = mcChartY + 11 + (1 - stepPct) * 38;
        doc.line(32, stepY, 186, stepY);
        const lblVal = normMaxVal * stepPct;
        const fmtVal = lblVal >= 1000000 ? `£${(lblVal / 1000000).toFixed(1)}M` : `£${Math.round(lblVal / 1000)}k`;
        doc.text(fmtVal, 16, stepY + 1.5);
      });

      // X-Axis Milestone Ticks (with collision guard)
      const mcMilestoneAges = [currentAge, profile.pensionAccessAge || 57, targetAge, 65, 75, horizonAge];
      const mcUniqueMilestones = Array.from(new Set(mcMilestoneAges)).sort((a, b) => a - b);
      let lastMc1LabelX = -999;
      mcUniqueMilestones.forEach((mAge) => {
        const pct = Math.max(0, Math.min(1, (mAge - currentAge) / (horizonAge - currentAge || 1)));
        const tickX = 32 + pct * 154;
        doc.line(tickX, mcChartY + 49, tickX, mcChartY + 51);
        if (tickX - lastMc1LabelX >= 14 || mAge === horizonAge) {
          doc.text(`Age ${mAge}`, tickX - 5, mcChartY + 54.5);
          lastMc1LabelX = tickX;
        }
      });

      // Draw Trajectory Curves
      if (allNormAgesData.length > 1) {
        const totalSteps = allNormAgesData.length - 1;

        const drawNormLine = (getPVal: (p: any) => number, colorRgb: [number, number, number], lineW: number) => {
          doc.setDrawColor(colorRgb[0], colorRgb[1], colorRgb[2]);
          doc.setLineWidth(lineW);
          for (let i = 1; i < allNormAgesData.length; i++) {
            const x1 = 32 + ((i - 1) / totalSteps) * 154;
            const y1 = mcChartY + 11 + (1 - Math.max(0, getPVal(allNormAgesData[i - 1]) || 0) / normMaxVal) * 38;
            const x2 = 32 + (i / totalSteps) * 154;
            const y2 = mcChartY + 11 + (1 - Math.max(0, getPVal(allNormAgesData[i]) || 0) / normMaxVal) * 38;
            doc.line(x1, y1, x2, y2);
          }
        };

        // P90 (Violet)
        drawNormLine((p) => p.p90TotalPot ?? p.p90, [99, 102, 241], 0.6);
        // P75 (Emerald)
        drawNormLine((p) => p.p75TotalPot ?? p.p75, [16, 185, 129], 0.6);
        // P50 Median (Teal - Thick)
        drawNormLine((p) => p.p50TotalPot ?? p.p50, [13, 148, 136], 1.2);
        // P25 Cautious (Amber)
        drawNormLine((p) => p.p25TotalPot ?? p.p25, [245, 158, 11], 0.6);
        // P10 Stress (Rose - Thick)
        drawNormLine((p) => p.p10TotalPot ?? p.p10, [225, 29, 72], 0.9);

        // Highlight Target Retirement Start Point on P50 Median
        const retIdx = allNormAgesData.findIndex((p) => p.age === targetAge);
        if (retIdx >= 0) {
          const retX = 32 + (retIdx / totalSteps) * 154;
          const retY = mcChartY + 11 + (1 - Math.max(0, (allNormAgesData[retIdx].p50TotalPot ?? (allNormAgesData[retIdx] as any).p50) || 0) / normMaxVal) * 38;
          doc.setFillColor(13, 148, 136);
          doc.circle(retX, retY, 2, 'F');
        }
      }

      // Legend
      const mcLegY = mcChartY + 58;
      doc.setFontSize(6.5);
      doc.setFont('helvetica', 'normal');

      doc.setFillColor(99, 102, 241);
      doc.rect(32, mcLegY - 2, 4, 1.5, 'F');
      doc.setTextColor(51, 65, 85);
      doc.text('90th % (Best 10%)', 38, mcLegY);

      doc.setFillColor(16, 185, 129);
      doc.rect(72, mcLegY - 2, 4, 1.5, 'F');
      doc.text('75th % (Growth)', 78, mcLegY);

      doc.setFillColor(13, 148, 136);
      doc.rect(110, mcLegY - 2, 4, 2, 'F');
      doc.setFont('helvetica', 'bold');
      doc.text('50th % (Median)', 116, mcLegY);

      doc.setFont('helvetica', 'normal');
      doc.setFillColor(245, 158, 11);
      doc.rect(145, mcLegY - 2, 4, 1.5, 'F');
      doc.text('25th %', 151, mcLegY);

      doc.setFillColor(225, 29, 72);
      doc.rect(168, mcLegY - 2, 4, 2, 'F');
      doc.text('10th % (Stress)', 174, mcLegY);

      mcY += mcChartH + 5;

      // Table Header
      doc.setFillColor(30, 41, 59);
      doc.rect(14, mcY, 182, 6.5, 'F');
      doc.setTextColor(255, 255, 255);
      doc.setFontSize(7.5);
      doc.setFont('helvetica', 'bold');
      doc.text('Age', 18, mcY + 4.5);
      doc.text('10th % (Stress)', 45, mcY + 4.5);
      doc.text('25th % (Cautious)', 80, mcY + 4.5);
      doc.text('50th % (Median)', 115, mcY + 4.5);
      doc.text('75th % (Growth)', 150, mcY + 4.5);

      mcY += 6.5;
      doc.setFont('helvetica', 'normal');
      doc.setTextColor(51, 65, 85);
      doc.setFontSize(7.5);

      const mcTickAges = [currentAge, profile.pensionAccessAge || 57, targetAge, 65, 75, 85, horizonAge];
      const uniqueMcAges = Array.from(new Set(mcTickAges)).sort((a, b) => a - b);

      uniqueMcAges.forEach((a, idx) => {
        const rowData = normPercentiles.find((p) => p.age === a) || normPercentiles[normPercentiles.length - 1];
        if (idx % 2 === 1) {
          doc.setFillColor(slateLight[0], slateLight[1], slateLight[2]);
          doc.rect(14, mcY, 182, 5, 'F');
        }
        doc.text(`Age ${a}`, 18, mcY + 3.8);
        doc.text(`£${Math.round((rowData?.p10 ?? rowData?.p10TotalPot) || 0).toLocaleString()}`, 45, mcY + 3.8);
        doc.text(`£${Math.round((rowData?.p25 ?? rowData?.p25TotalPot) || 0).toLocaleString()}`, 80, mcY + 3.8);
        doc.text(`£${Math.round((rowData?.p50 ?? rowData?.p50TotalPot) || 0).toLocaleString()}`, 115, mcY + 3.8);
        doc.text(`£${Math.round((rowData?.p75 ?? rowData?.p75TotalPot) || 0).toLocaleString()}`, 150, mcY + 3.8);
        mcY += 5;
      });

      // Chart 2: Median Pot Split Breakdown Visual Chart (Standard Market)
      mcY += 6;
      const medChartY = mcY;
      const medChartH = 50;
      doc.setFillColor(248, 250, 252);
      doc.roundedRect(14, medChartY, 182, medChartH, 3, 3, 'F');
      doc.setDrawColor(203, 213, 225);
      doc.roundedRect(14, medChartY, 182, medChartH, 3, 3, 'D');

      doc.setFont('helvetica', 'bold');
      doc.setFontSize(8);
      doc.setTextColor(30, 41, 59);
      doc.text('Median Pot Trajectory & Asset Class Breakdown Chart (P50 Standard Market)', 18, medChartY + 5.5);

      const allNormP50Data = mcNormal.agePercentiles || [];
      const maxP50Val = Math.max(1, ...allNormP50Data.map(p => Math.max(p.p50TotalPot || 0, (p.p50PensionPot || 0) + (p.p50IsaPot || 0) + (p.p50CashGiaPot || 0))));

      // Y-Axis Grid Lines & Scale Labels
      doc.setDrawColor(226, 232, 240);
      doc.setFontSize(6.5);
      doc.setFont('helvetica', 'normal');
      doc.setTextColor(100, 116, 139);

      [1.0, 0.75, 0.5, 0.25, 0].forEach((stepPct) => {
        const stepY = medChartY + 10 + (1 - stepPct) * 30;
        doc.line(32, stepY, 186, stepY);
        const lblVal = maxP50Val * stepPct;
        const fmtVal = lblVal >= 1000000 ? `£${(lblVal / 1000000).toFixed(1)}M` : `£${Math.round(lblVal / 1000)}k`;
        doc.text(fmtVal, 16, stepY + 1.5);
      });

      // X-Axis Milestone Ticks (with collision guard)
      let lastMed1LabelX = -999;
      mcUniqueMilestones.forEach((mAge) => {
        const pct = Math.max(0, Math.min(1, (mAge - currentAge) / (horizonAge - currentAge || 1)));
        const tickX = 32 + pct * 154;
        doc.line(tickX, medChartY + 40, tickX, medChartY + 42);
        if (tickX - lastMed1LabelX >= 14 || mAge === horizonAge) {
          doc.text(`Age ${mAge}`, tickX - 5, medChartY + 45);
          lastMed1LabelX = tickX;
        }
      });

      // Draw Trajectory Curves for Median Pot Assets
      if (allNormP50Data.length > 1) {
        const totalSteps = allNormP50Data.length - 1;
        const drawMedLine = (getVal: (p: any) => number, colorRgb: [number, number, number], lineW: number) => {
          doc.setDrawColor(colorRgb[0], colorRgb[1], colorRgb[2]);
          doc.setLineWidth(lineW);
          for (let i = 1; i < allNormP50Data.length; i++) {
            const x1 = 32 + ((i - 1) / totalSteps) * 154;
            const y1 = medChartY + 10 + (1 - Math.max(0, getVal(allNormP50Data[i - 1]) || 0) / maxP50Val) * 30;
            const x2 = 32 + (i / totalSteps) * 154;
            const y2 = medChartY + 10 + (1 - Math.max(0, getVal(allNormP50Data[i]) || 0) / maxP50Val) * 30;
            doc.line(x1, y1, x2, y2);
          }
        };

        // P50 Pension Pot (Teal)
        drawMedLine((p) => p.p50PensionPot || 0, [13, 148, 136], 0.8);
        // P50 ISA Pot (Indigo)
        drawMedLine((p) => p.p50IsaPot || 0, [99, 102, 241], 0.8);
        // P50 Cash/GIA Pot (Amber)
        drawMedLine((p) => p.p50CashGiaPot || 0, [245, 158, 11], 0.8);
        // Total Median Pot (Slate Dark - Thick)
        drawMedLine((p) => p.p50TotalPot || 0, [30, 41, 59], 1.2);
      }

      // Legend
      const medLegY = medChartY + 48;
      doc.setFontSize(6.5);
      doc.setFont('helvetica', 'normal');

      doc.setFillColor(30, 41, 59);
      doc.rect(32, medLegY - 2, 4, 1.5, 'F');
      doc.setTextColor(51, 65, 85);
      doc.text('Total Median Pot', 38, medLegY);

      doc.setFillColor(13, 148, 136);
      doc.rect(78, medLegY - 2, 4, 1.5, 'F');
      doc.text('Median Pension Pot', 84, medLegY);

      doc.setFillColor(99, 102, 241);
      doc.rect(125, medLegY - 2, 4, 1.5, 'F');
      doc.text('Median ISA Pot', 131, medLegY);

      doc.setFillColor(245, 158, 11);
      doc.rect(162, medLegY - 2, 4, 1.5, 'F');
      doc.text('Cash / GIA Pot', 168, medLegY);

      mcY += medChartH + 5;

      // Table 2: Median Pot Split Breakdown (Standard Market)
      mcY += 6;
      doc.setTextColor(slateDark[0], slateDark[1], slateDark[2]);
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(8.5);
      doc.text('Median Pot Split Breakdown by Asset Class (P50 Trajectory)', 14, mcY);

      const hasMcGiltCol = (mcNormal.agePercentiles || []).some((p) => (p.p50GiltLadderPot || 0) > 10);
      mcY += 4.5;
      doc.setFillColor(30, 41, 59);
      doc.rect(14, mcY, 182, 6, 'F');
      doc.setTextColor(255, 255, 255);
      doc.setFontSize(7.2);
      doc.setFont('helvetica', 'bold');
      doc.text('Age', 17, mcY + 4.2);
      if (hasMcGiltCol) {
        doc.text('P50 Pension', 40, mcY + 4.2);
        doc.text('P50 ISA', 72, mcY + 4.2);
        doc.text('P50 Cash/GIA', 102, mcY + 4.2);
        doc.text('P50 Gilts', 134, mcY + 4.2);
        doc.text('Total Median', 162, mcY + 4.2);
      } else {
        doc.text('P50 Pension Pot', 45, mcY + 4.2);
        doc.text('P50 ISA Pot', 80, mcY + 4.2);
        doc.text('P50 Cash/GIA Pot', 115, mcY + 4.2);
        doc.text('Total Median Pot', 150, mcY + 4.2);
      }

      mcY += 6;
      doc.setFont('helvetica', 'normal');
      doc.setTextColor(51, 65, 85);
      doc.setFontSize(7.2);

      const cleanMcPotStr = (v?: number) => (((v ?? 0) < 5 ? 0 : Math.round(v ?? 0)).toLocaleString());
      uniqueMcAges.forEach((a, idx) => {
        const rowData = mcNormal.agePercentiles?.find((p) => p.age === a) || mcNormal.agePercentiles?.[mcNormal.agePercentiles.length - 1];
        if (idx % 2 === 1) {
          doc.setFillColor(slateLight[0], slateLight[1], slateLight[2]);
          doc.rect(14, mcY, 182, 5, 'F');
        }
        doc.text(`Age ${a}`, 17, mcY + 3.8);
        if (hasMcGiltCol) {
          doc.text(`£${cleanMcPotStr(rowData?.p50PensionPot)}`, 40, mcY + 3.8);
          doc.text(`£${cleanMcPotStr(rowData?.p50IsaPot)}`, 72, mcY + 3.8);
          doc.text(`£${cleanMcPotStr(rowData?.p50CashGiaPot)}`, 102, mcY + 3.8);
          doc.text(`£${cleanMcPotStr(rowData?.p50GiltLadderPot)}`, 134, mcY + 3.8);
          doc.setFont('helvetica', 'bold');
          doc.setTextColor(13, 148, 136);
          doc.text(`£${cleanMcPotStr(rowData?.p50TotalPot)}`, 162, mcY + 3.8);
        } else {
          doc.text(`£${cleanMcPotStr(rowData?.p50PensionPot)}`, 45, mcY + 3.8);
          doc.text(`£${cleanMcPotStr(rowData?.p50IsaPot)}`, 80, mcY + 3.8);
          doc.text(`£${cleanMcPotStr(rowData?.p50CashGiaPot)}`, 115, mcY + 3.8);
          doc.setFont('helvetica', 'bold');
          doc.setTextColor(13, 148, 136);
          doc.text(`£${cleanMcPotStr(rowData?.p50TotalPot)}`, 150, mcY + 3.8);
        }
        doc.setFont('helvetica', 'normal');
        doc.setTextColor(51, 65, 85);
        mcY += 5;
      });

      doc.setFontSize(6.3);
      doc.setFont('helvetica', 'italic');
      doc.setTextColor(100, 116, 139);
      doc.text('* Note: Each asset-class P50 column is the independent median across runs, so component medians do not sum directly to Total Median Pot.', 14, mcY + 3);
      mcY += 5;

      // PART 2: Early Crash Stress Test
      doc.addPage();
      curPageNum++;
      renderPageHeader('Monte Carlo Volatility & Risk Simulation (Part 2)', curPageNum);

      const crashDropsArr = profile.monteCarloParams?.crashYearDropsPercent;
      const crashDropLabel = Array.isArray(crashDropsArr) && crashDropsArr.length > 0
        ? crashDropsArr.map((d) => `-${Math.abs(d)}%`).join(' / ')
        : '-20%';
      let mc2Y = 24;
      doc.setTextColor(slateDark[0], slateDark[1], slateDark[2]);
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(10.5);
      doc.text(`Sequence of Returns Stress Test (${crashDropLabel} Market Crash in Early Retirement, Nominal £)`, 14, mc2Y);

      mc2Y += 5;
      // Key Metrics Box Crash
      doc.setFillColor(254, 242, 242);
      doc.roundedRect(14, mc2Y, 182, 18, 3, 3, 'F');
      doc.setDrawColor(254, 202, 202);
      doc.roundedRect(14, mc2Y, 182, 18, 3, 3, 'D');

      const crashSuccess = mcCrash?.successRate ?? mcCrash?.successRateTargetAge ?? 0;
      const crashMedWealth = mcCrash?.medianFinalWealth ?? mcCrash?.medianEndPot ?? 0;
      const crashPercentiles = mcCrash?.percentiles || mcCrash?.agePercentiles?.map(p => ({ ...p, p10: p.p10TotalPot, p25: p.p25TotalPot, p50: p.p50TotalPot, p75: p.p75TotalPot, p90: p.p90TotalPot })) || [];

      doc.setFont('helvetica', 'bold');
      doc.setFontSize(7.5);
      doc.setTextColor(153, 27, 27);
      doc.text('CRASH SCENARIO SUCCESS RATE', 18, mc2Y + 5.5);
      doc.setFontSize(9);
      doc.setTextColor(crashSuccess >= 80 ? 16 : 185, crashSuccess >= 80 ? 185 : 28, crashSuccess >= 80 ? 129 : 28);
      doc.text(`${crashSuccess.toFixed(1)}% (${crashSuccess >= 80 ? 'Resilient' : 'Vulnerable to Sequence Risk'})`, 18, mc2Y + 13);

      doc.setFontSize(7.5);
      doc.setTextColor(153, 27, 27);
      doc.text('MEDIAN FINAL WEALTH (CRASH)', 85, mc2Y + 5.5);
      doc.setFontSize(9);
      doc.setTextColor(185, 28, 28);
      doc.text(`£${Math.round(crashMedWealth).toLocaleString()}`, 85, mc2Y + 13);

      doc.setFontSize(7.5);
      doc.setTextColor(153, 27, 27);
      doc.text('SUCCESS RATE IMPACT', 145, mc2Y + 5.5);
      doc.setFontSize(9);
      doc.setTextColor(185, 28, 28);
      const diffSuccess = (crashSuccess - normSuccess).toFixed(1);
      doc.text(`${diffSuccess}% vs Standard`, 145, mc2Y + 13);

      mc2Y += 23;

      // Early Crash Stress Test Chart
      const mc2ChartY = mc2Y;
      const mc2ChartH = 62;
      doc.setFillColor(254, 242, 242);
      doc.roundedRect(14, mc2ChartY, 182, mc2ChartH, 3, 3, 'F');
      doc.setDrawColor(254, 202, 202);
      doc.roundedRect(14, mc2ChartY, 182, mc2ChartH, 3, 3, 'D');

      doc.setFont('helvetica', 'bold');
      doc.setFontSize(8);
      doc.setTextColor(153, 27, 27);
      doc.text(`Early Retirement Market Crash Stress Test Trajectory Bands (${crashDropLabel} Drop)`, 18, mc2ChartY + 5.5);

      const allCrashAgesData = mcCrash.agePercentiles || [];
      const crashMaxVal = Math.max(1, ...allCrashAgesData.map(p => p.p90TotalPot || p.p50TotalPot || 0));

      // Y-Axis Grid Lines & Scale Labels
      doc.setDrawColor(252, 165, 165);
      doc.setFontSize(6.5);
      doc.setFont('helvetica', 'normal');
      doc.setTextColor(153, 27, 27);

      const mc2YSteps = [1.0, 0.75, 0.5, 0.25, 0];
      mc2YSteps.forEach((stepPct) => {
        const stepY = mc2ChartY + 11 + (1 - stepPct) * 38;
        doc.line(32, stepY, 186, stepY);
        const lblVal = crashMaxVal * stepPct;
        const fmtVal = lblVal >= 1000000 ? `£${(lblVal / 1000000).toFixed(1)}M` : `£${Math.round(lblVal / 1000)}k`;
        doc.text(fmtVal, 16, stepY + 1.5);
      });

      // X-Axis Milestone Ticks (with collision guard)
      let lastMc2LabelX = -999;
      mcUniqueMilestones.forEach((mAge) => {
        const pct = Math.max(0, Math.min(1, (mAge - currentAge) / (horizonAge - currentAge || 1)));
        const tickX = 32 + pct * 154;
        doc.line(tickX, mc2ChartY + 49, tickX, mc2ChartY + 51);
        if (tickX - lastMc2LabelX >= 14 || mAge === horizonAge) {
          doc.text(`Age ${mAge}`, tickX - 5, mc2ChartY + 54.5);
          lastMc2LabelX = tickX;
        }
      });

      // Shaded Crash Window Band at Retirement Start (Ages targetAge to targetAge + 2)
      if (allCrashAgesData.length > 1) {
        const totalSteps = allCrashAgesData.length - 1;
        const retIdx = allCrashAgesData.findIndex((p) => p.age === targetAge);
        const crashEndIdx = allCrashAgesData.findIndex((p) => p.age === targetAge + 2);

        if (retIdx >= 0) {
          const xStart = 32 + (retIdx / totalSteps) * 154;
          const xEnd = crashEndIdx >= 0 ? 32 + (crashEndIdx / totalSteps) * 154 : xStart + 12;
          doc.setFillColor(254, 226, 226);
          doc.rect(xStart, mc2ChartY + 11, Math.max(6, xEnd - xStart), 38, 'F');
          doc.setFontSize(6);
          doc.setTextColor(185, 28, 28);
          doc.text(`Crash Window (${crashDropLabel})`, xStart + 1, mc2ChartY + 15);
        }

        const drawCrashLine = (getPVal: (p: any) => number, colorRgb: [number, number, number], lineW: number) => {
          doc.setDrawColor(colorRgb[0], colorRgb[1], colorRgb[2]);
          doc.setLineWidth(lineW);
          for (let i = 1; i < allCrashAgesData.length; i++) {
            const x1 = 32 + ((i - 1) / totalSteps) * 154;
            const y1 = mc2ChartY + 11 + (1 - Math.max(0, getPVal(allCrashAgesData[i - 1]) || 0) / crashMaxVal) * 38;
            const x2 = 32 + (i / totalSteps) * 154;
            const y2 = mc2ChartY + 11 + (1 - Math.max(0, getPVal(allCrashAgesData[i]) || 0) / crashMaxVal) * 38;
            doc.line(x1, y1, x2, y2);
          }
        };

        // P90 (Indigo)
        drawCrashLine((p) => p.p90TotalPot ?? p.p90, [99, 102, 241], 0.6);
        // P75 (Emerald)
        drawCrashLine((p) => p.p75TotalPot ?? p.p75, [16, 185, 129], 0.6);
        // P50 Median (Rose - Thick)
        drawCrashLine((p) => p.p50TotalPot ?? p.p50, [185, 28, 28], 1.2);
        // P25 Cautious (Amber)
        drawCrashLine((p) => p.p25TotalPot ?? p.p25, [245, 158, 11], 0.6);
        // P10 Stress (Dark Red - Thick)
        drawCrashLine((p) => p.p10TotalPot ?? p.p10, [153, 27, 27], 0.9);
      }

      // Legend
      const mc2LegY = mc2ChartY + 58;
      doc.setFontSize(6.5);
      doc.setFont('helvetica', 'normal');

      doc.setFillColor(99, 102, 241);
      doc.rect(32, mc2LegY - 2, 4, 1.5, 'F');
      doc.setTextColor(51, 65, 85);
      doc.text('90th % (Best 10%)', 38, mc2LegY);

      doc.setFillColor(16, 185, 129);
      doc.rect(72, mc2LegY - 2, 4, 1.5, 'F');
      doc.text('75th % (Growth)', 78, mc2LegY);

      doc.setFillColor(185, 28, 28);
      doc.rect(110, mc2LegY - 2, 4, 2, 'F');
      doc.setFont('helvetica', 'bold');
      doc.text('50th % (Median Crash)', 116, mc2LegY);

      doc.setFont('helvetica', 'normal');
      doc.setFillColor(245, 158, 11);
      doc.rect(150, mc2LegY - 2, 4, 1.5, 'F');
      doc.text('25th %', 156, mc2LegY);

      doc.setFillColor(153, 27, 27);
      doc.rect(170, mc2LegY - 2, 4, 2, 'F');
      doc.text('10th %', 176, mc2LegY);

      mc2Y += mc2ChartH + 5;

      // Table Header Crash
      doc.setFillColor(153, 27, 27);
      doc.rect(14, mc2Y, 182, 6.5, 'F');
      doc.setTextColor(255, 255, 255);
      doc.setFontSize(7.5);
      doc.setFont('helvetica', 'bold');
      doc.text('Age', 18, mc2Y + 4.5);
      doc.text('10th % (Worst)', 45, mc2Y + 4.5);
      doc.text('25th % (Cautious)', 80, mc2Y + 4.5);
      doc.text('50th % (Median)', 115, mc2Y + 4.5);
      doc.text('75th % (Growth)', 150, mc2Y + 4.5);

      mc2Y += 6.5;
      doc.setFont('helvetica', 'normal');
      doc.setTextColor(51, 65, 85);
      doc.setFontSize(7.5);

      uniqueMcAges.forEach((a, idx) => {
        const rowData = crashPercentiles.find((p) => p.age === a) || crashPercentiles[crashPercentiles.length - 1];
        if (idx % 2 === 1) {
          doc.setFillColor(254, 242, 242);
          doc.rect(14, mc2Y, 182, 5, 'F');
        }
        doc.text(`Age ${a}`, 18, mc2Y + 3.8);
        doc.text(`£${Math.round((rowData?.p10 ?? rowData?.p10TotalPot) || 0).toLocaleString()}`, 45, mc2Y + 3.8);
        doc.text(`£${Math.round((rowData?.p25 ?? rowData?.p25TotalPot) || 0).toLocaleString()}`, 80, mc2Y + 3.8);
        doc.text(`£${Math.round((rowData?.p50 ?? rowData?.p50TotalPot) || 0).toLocaleString()}`, 115, mc2Y + 3.8);
        doc.text(`£${Math.round((rowData?.p75 ?? rowData?.p75TotalPot) || 0).toLocaleString()}`, 150, mc2Y + 3.8);
        mc2Y += 5;
      });

      // Chart 2: Median Pot Split Breakdown Visual Chart (Crash Scenario)
      mc2Y += 6;
      const medChart2Y = mc2Y;
      const medChart2H = 50;
      doc.setFillColor(254, 242, 242);
      doc.roundedRect(14, medChart2Y, 182, medChart2H, 3, 3, 'F');
      doc.setDrawColor(254, 202, 202);
      doc.roundedRect(14, medChart2Y, 182, medChart2H, 3, 3, 'D');

      doc.setFont('helvetica', 'bold');
      doc.setFontSize(8);
      doc.setTextColor(153, 27, 27);
      doc.text('Median Pot Trajectory & Asset Class Breakdown Chart (P50 Early Crash)', 18, medChart2Y + 5.5);

      const allCrashP50Data = mcCrash.agePercentiles || [];
      const maxCrashP50Val = Math.max(1, ...allCrashP50Data.map(p => Math.max(p.p50TotalPot || 0, (p.p50PensionPot || 0) + (p.p50IsaPot || 0) + (p.p50CashGiaPot || 0))));

      // Y-Axis Grid Lines & Scale Labels
      doc.setDrawColor(252, 165, 165);
      doc.setFontSize(6.5);
      doc.setFont('helvetica', 'normal');
      doc.setTextColor(153, 27, 27);

      [1.0, 0.75, 0.5, 0.25, 0].forEach((stepPct) => {
        const stepY = medChart2Y + 10 + (1 - stepPct) * 30;
        doc.line(32, stepY, 186, stepY);
        const lblVal = maxCrashP50Val * stepPct;
        const fmtVal = lblVal >= 1000000 ? `£${(lblVal / 1000000).toFixed(1)}M` : `£${Math.round(lblVal / 1000)}k`;
        doc.text(fmtVal, 16, stepY + 1.5);
      });

      // X-Axis Milestone Ticks (with collision guard)
      let lastMed2LabelX = -999;
      mcUniqueMilestones.forEach((mAge) => {
        const pct = Math.max(0, Math.min(1, (mAge - currentAge) / (horizonAge - currentAge || 1)));
        const tickX = 32 + pct * 154;
        doc.line(tickX, medChart2Y + 40, tickX, medChart2Y + 42);
        if (tickX - lastMed2LabelX >= 14 || mAge === horizonAge) {
          doc.text(`Age ${mAge}`, tickX - 5, medChart2Y + 45);
          lastMed2LabelX = tickX;
        }
      });

      // Draw Trajectory Curves
      if (allCrashP50Data.length > 1) {
        const totalSteps = allCrashP50Data.length - 1;
        const drawCrashMedLine = (getVal: (p: any) => number, colorRgb: [number, number, number], lineW: number) => {
          doc.setDrawColor(colorRgb[0], colorRgb[1], colorRgb[2]);
          doc.setLineWidth(lineW);
          for (let i = 1; i < allCrashP50Data.length; i++) {
            const x1 = 32 + ((i - 1) / totalSteps) * 154;
            const y1 = medChart2Y + 10 + (1 - Math.max(0, getVal(allCrashP50Data[i - 1]) || 0) / maxCrashP50Val) * 30;
            const x2 = 32 + (i / totalSteps) * 154;
            const y2 = medChart2Y + 10 + (1 - Math.max(0, getVal(allCrashP50Data[i]) || 0) / maxCrashP50Val) * 30;
            doc.line(x1, y1, x2, y2);
          }
        };

        // P50 Pension Pot (Teal)
        drawCrashMedLine((p) => p.p50PensionPot || 0, [13, 148, 136], 0.8);
        // P50 ISA Pot (Indigo)
        drawCrashMedLine((p) => p.p50IsaPot || 0, [99, 102, 241], 0.8);
        // P50 Cash/GIA Pot (Amber)
        drawCrashMedLine((p) => p.p50CashGiaPot || 0, [245, 158, 11], 0.8);
        // Total Median Pot (Dark Red - Thick)
        drawCrashMedLine((p) => p.p50TotalPot || 0, [185, 28, 28], 1.2);
      }

      // Legend
      const med2LegY = medChart2Y + 48;
      doc.setFontSize(6.5);
      doc.setFont('helvetica', 'normal');

      doc.setFillColor(185, 28, 28);
      doc.rect(32, med2LegY - 2, 4, 1.5, 'F');
      doc.setTextColor(51, 65, 85);
      doc.text('Total Median Pot (Crash)', 38, med2LegY);

      doc.setFillColor(13, 148, 136);
      doc.rect(82, med2LegY - 2, 4, 1.5, 'F');
      doc.text('Median Pension Pot', 88, med2LegY);

      doc.setFillColor(99, 102, 241);
      doc.rect(128, med2LegY - 2, 4, 1.5, 'F');
      doc.text('Median ISA Pot', 134, med2LegY);

      doc.setFillColor(245, 158, 11);
      doc.rect(162, med2LegY - 2, 4, 1.5, 'F');
      doc.text('Cash / GIA Pot', 168, med2LegY);

      mc2Y += medChart2H + 5;

      // Table 2: Median Pot Split Breakdown (Crash Scenario)
      mc2Y += 6;
      doc.setTextColor(slateDark[0], slateDark[1], slateDark[2]);
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(8.5);
      doc.text('Median Pot Split Breakdown under Crash Scenario (P50 Trajectory)', 14, mc2Y);

      const hasCrashGiltCol = (mcCrash.agePercentiles || []).some((p) => (p.p50GiltLadderPot || 0) > 10);
      mc2Y += 4.5;
      doc.setFillColor(153, 27, 27);
      doc.rect(14, mc2Y, 182, 6, 'F');
      doc.setTextColor(255, 255, 255);
      doc.setFontSize(7.2);
      doc.setFont('helvetica', 'bold');
      doc.text('Age', 17, mc2Y + 4.2);
      if (hasCrashGiltCol) {
        doc.text('P50 Pension', 40, mc2Y + 4.2);
        doc.text('P50 ISA', 72, mc2Y + 4.2);
        doc.text('P50 Cash/GIA', 102, mc2Y + 4.2);
        doc.text('P50 Gilts', 134, mc2Y + 4.2);
        doc.text('Total Median', 162, mc2Y + 4.2);
      } else {
        doc.text('P50 Pension Pot', 45, mc2Y + 4.2);
        doc.text('P50 ISA Pot', 80, mc2Y + 4.2);
        doc.text('P50 Cash/GIA Pot', 115, mc2Y + 4.2);
        doc.text('Total Median Pot', 150, mc2Y + 4.2);
      }

      mc2Y += 6;
      doc.setFont('helvetica', 'normal');
      doc.setTextColor(51, 65, 85);
      doc.setFontSize(7.2);

      uniqueMcAges.forEach((a, idx) => {
        const rowData = mcCrash.agePercentiles?.find((p) => p.age === a) || mcCrash.agePercentiles?.[mcCrash.agePercentiles.length - 1];
        if (idx % 2 === 1) {
          doc.setFillColor(254, 242, 242);
          doc.rect(14, mc2Y, 182, 5, 'F');
        }
        doc.text(`Age ${a}`, 17, mc2Y + 3.8);
        if (hasCrashGiltCol) {
          doc.text(`£${cleanMcPotStr(rowData?.p50PensionPot)}`, 40, mc2Y + 3.8);
          doc.text(`£${cleanMcPotStr(rowData?.p50IsaPot)}`, 72, mc2Y + 3.8);
          doc.text(`£${cleanMcPotStr(rowData?.p50CashGiaPot)}`, 102, mc2Y + 3.8);
          doc.text(`£${cleanMcPotStr(rowData?.p50GiltLadderPot)}`, 134, mc2Y + 3.8);
          doc.setFont('helvetica', 'bold');
          doc.setTextColor(185, 28, 28);
          doc.text(`£${cleanMcPotStr(rowData?.p50TotalPot)}`, 162, mc2Y + 3.8);
        } else {
          doc.text(`£${cleanMcPotStr(rowData?.p50PensionPot)}`, 45, mc2Y + 3.8);
          doc.text(`£${cleanMcPotStr(rowData?.p50IsaPot)}`, 80, mc2Y + 3.8);
          doc.text(`£${cleanMcPotStr(rowData?.p50CashGiaPot)}`, 115, mc2Y + 3.8);
          doc.setFont('helvetica', 'bold');
          doc.setTextColor(185, 28, 28);
          doc.text(`£${cleanMcPotStr(rowData?.p50TotalPot)}`, 150, mc2Y + 3.8);
        }
        doc.setFont('helvetica', 'normal');
        doc.setTextColor(51, 65, 85);
        mc2Y += 5;
      });

      // PART 3: Stressed Market Model (-X% Growth Drag), Comparison & Methodology
      doc.addPage();
      curPageNum++;
      renderPageHeader('Monte Carlo Volatility & Risk Simulation (Part 3)', curPageNum);

      let mc3Y = 23;
      const stressDragPct = mcBaseParams.stressedReturnDropPercent ?? 2.0;
      const stressSuccess = mcStressed?.successRate ?? mcStressed?.successRateTargetAge ?? 0;
      const stressMedWealth = mcStressed?.medianFinalWealth ?? mcStressed?.medianEndPot ?? 0;
      const stressP10Wealth = mcStressed?.p10FinalWealth ?? mcStressed?.p10EndPot ?? 0;
      const crashP10Wealth = mcCrash?.p10FinalWealth ?? mcCrash?.p10EndPot ?? 0;

      doc.setTextColor(slateDark[0], slateDark[1], slateDark[2]);
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(10);
      doc.text(`Stressed Market Model (-${stressDragPct.toFixed(1)}% Growth Drag) & Scenario Comparison (Nominal £)`, 14, mc3Y);

      mc3Y += 4.5;
      // 3-Row Monte Carlo Scenario Comparison Table
      doc.setFillColor(30, 41, 59);
      doc.rect(14, mc3Y, 182, 6, 'F');
      doc.setTextColor(255, 255, 255);
      doc.setFontSize(7.2);
      doc.setFont('helvetica', 'bold');
      doc.text('Monte Carlo Stress Scenario', 18, mc3Y + 4.1);
      doc.text(`Success Rate (to Age ${horizonAge})`, 92, mc3Y + 4.1);
      doc.text('Median Wealth (P50)', 134, mc3Y + 4.1);
      doc.text('Pessimistic (P10)', 168, mc3Y + 4.1);
      mc3Y += 6;

      const mcCompRows = [
        { label: `1. Standard Market (${pdfMcRuns} runs)`, rate: `${normSuccess.toFixed(1)}%`, med: `£${Math.round(normMedWealth).toLocaleString()}`, p10: `£${Math.round(normP10Wealth).toLocaleString()}`, highlight: false },
        { label: `2. Stressed Market (-${stressDragPct.toFixed(1)}% p.a. Growth Drag)`, rate: `${stressSuccess.toFixed(1)}%`, med: `£${Math.round(stressMedWealth).toLocaleString()}`, p10: `£${Math.round(stressP10Wealth).toLocaleString()}`, highlight: true },
        { label: `3. Early Crash Stress (${(mcBaseParams.crashYearDropsPercent || [30, 15]).map((d: number) => `-${d}%`).join(' / ')} @ Age ${mcBaseParams.crashStartAge})`, rate: `${crashSuccess.toFixed(1)}%`, med: `£${Math.round(crashMedWealth).toLocaleString()}`, p10: `£${Math.round(crashP10Wealth).toLocaleString()}`, highlight: false },
      ];
      mcCompRows.forEach((mRow, mIdx) => {
        if (mRow.highlight) {
          doc.setFillColor(254, 243, 199);
          doc.rect(14, mc3Y, 182, 5.5, 'F');
        } else if (mIdx % 2 === 1) {
          doc.setFillColor(248, 250, 252);
          doc.rect(14, mc3Y, 182, 5.5, 'F');
        }
        doc.setFont('helvetica', mRow.highlight ? 'bold' : 'normal');
        doc.setFontSize(7);
        doc.setTextColor(30, 41, 59);
        doc.text(mRow.label, 18, mc3Y + 3.9);
        doc.text(mRow.rate, 102, mc3Y + 3.9);
        doc.text(mRow.med, 134, mc3Y + 3.9);
        doc.text(mRow.p10, 168, mc3Y + 3.9);
        mc3Y += 5.5;
      });

      // Longevity Milestone Summary (Ages 80 / 85 / 90 / 95 / 100) across Standard / Stressed / Crash
      const mcLongevityMilestones = [80, 85, 90, 95, 100];
      const getMcAgePoint = (mcObj: typeof mcNormal, targetAge: number) =>
        mcObj?.agePercentiles?.find((p) => p.age === targetAge) || null;
      const fmtCompactMoney = (val: number) => {
        const rounded = Math.round(val || 0);
        if (rounded >= 1_000_000) return `£${(rounded / 1_000_000).toFixed(2)}m`;
        if (rounded >= 10_000) return `£${Math.round(rounded / 1_000).toLocaleString()}k`;
        return `£${rounded.toLocaleString()}`;
      };
      const mcInfRate = (profile.expectedInflationRate ?? 2.5) / 100;
      const mcCurAge = profile.currentAge || 50;

      // Table A: Survival Rate (%) by Milestone Age
      mc3Y += 6;
      doc.setTextColor(slateDark[0], slateDark[1], slateDark[2]);
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(9.2);
      doc.text('Longevity Milestone Survival Probability (Ages 80 / 85 / 90 / 95 / 100)', 14, mc3Y);
      mc3Y += 4;

      doc.setFillColor(30, 41, 59);
      doc.rect(14, mc3Y, 182, 6, 'F');
      doc.setTextColor(255, 255, 255);
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(7.1);
      doc.text('Monte Carlo Model', 18, mc3Y + 4.1);
      const survColX = [98, 118, 138, 158, 178];
      mcLongevityMilestones.forEach((age, i) => {
        doc.text(`Age ${age}`, survColX[i], mc3Y + 4.1, { align: 'center' });
      });
      mc3Y += 6;

      const mcModelDefs = [
        { label: `Standard Market (${pdfMcRuns} runs)`, data: mcNormal, highlight: false },
        { label: `Stressed Market (-${stressDragPct.toFixed(1)}% p.a. Drag)`, data: mcStressed, highlight: true },
        { label: `Early Crash (${(mcBaseParams.crashYearDropsPercent || [30, 15]).map((d: number) => `-${d}%`).join(' / ')} @ Age ${mcBaseParams.crashStartAge})`, data: mcCrash, highlight: false },
      ];

      mcModelDefs.forEach((model, idx) => {
        if (model.highlight) {
          doc.setFillColor(254, 243, 199);
          doc.rect(14, mc3Y, 182, 6, 'F');
        } else if (idx % 2 === 1) {
          doc.setFillColor(248, 250, 252);
          doc.rect(14, mc3Y, 182, 6, 'F');
        }
        doc.setDrawColor(226, 232, 240);
        doc.line(14, mc3Y + 6, 196, mc3Y + 6);

        doc.setFont('helvetica', model.highlight ? 'bold' : 'normal');
        doc.setFontSize(7);
        doc.setTextColor(30, 41, 59);
        doc.text(model.label, 18, mc3Y + 4.1);

        mcLongevityMilestones.forEach((age, i) => {
          const pt = getMcAgePoint(model.data, age);
          if (!pt) {
            doc.setFont('helvetica', 'normal');
            doc.setTextColor(148, 163, 184);
            doc.text('—', survColX[i], mc3Y + 4.1, { align: 'center' });
          } else {
            const rate = pt.survivalRate ?? 0;
            doc.setFont('helvetica', 'bold');
            if (rate >= 90) {
              doc.setTextColor(5, 150, 105);
            } else if (rate >= 75) {
              doc.setTextColor(180, 83, 9);
            } else {
              doc.setTextColor(225, 29, 72);
            }
            doc.text(`${rate.toFixed(1)}%`, survColX[i], mc3Y + 4.1, { align: 'center' });
          }
        });
        mc3Y += 6;
      });

      // Table B: Milestone Portfolio Wealth (P50 Median / P10 Pessimistic) — Nominal £ & Today's Real £
      mc3Y += 6;
      doc.setTextColor(slateDark[0], slateDark[1], slateDark[2]);
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(9.2);
      doc.text("Longevity Milestone Wealth — Median (P50) / Pessimistic (P10) (Nominal £ & Today's £)", 14, mc3Y);
      mc3Y += 4;

      doc.setFillColor(30, 41, 59);
      doc.rect(14, mc3Y, 182, 6, 'F');
      doc.setTextColor(255, 255, 255);
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(7.1);
      doc.text('Age', 18, mc3Y + 4.1);
      doc.text('Standard (P50 / P10)', 36, mc3Y + 4.1);
      doc.text(`Stressed (-${stressDragPct.toFixed(1)}%) (P50 / P10)`, 90, mc3Y + 4.1);
      doc.text('Early Crash (P50 / P10)', 145, mc3Y + 4.1);
      mc3Y += 6;

      mcLongevityMilestones.forEach((age, idx) => {
        const ptNorm = getMcAgePoint(mcNormal, age);
        const ptStress = getMcAgePoint(mcStressed, age);
        const ptCrash = getMcAgePoint(mcCrash, age);
        const deflator = Math.pow(1 + mcInfRate, Math.max(0, age - mcCurAge));

        if (idx % 2 === 1) {
          doc.setFillColor(248, 250, 252);
          doc.rect(14, mc3Y, 182, 9.2, 'F');
        }
        doc.setDrawColor(226, 232, 240);
        doc.line(14, mc3Y + 9.2, 196, mc3Y + 9.2);

        doc.setFont('helvetica', 'bold');
        doc.setFontSize(7.2);
        doc.setTextColor(30, 41, 59);
        doc.text(`Age ${age}`, 18, mc3Y + 5.6);

        const renderCell = (pt: typeof ptNorm, xPos: number) => {
          if (!pt) {
            doc.setFont('helvetica', 'normal');
            doc.setFontSize(6.8);
            doc.setTextColor(148, 163, 184);
            doc.text('—', xPos, mc3Y + 5.6);
            return;
          }
          const nomP50 = pt.p50TotalPot || 0;
          const nomP10 = pt.p10TotalPot || 0;
          const realP50 = nomP50 / Math.max(0.01, deflator);
          const realP10 = nomP10 / Math.max(0.01, deflator);

          doc.setFont('helvetica', 'bold');
          doc.setFontSize(6.9);
          doc.setTextColor(30, 41, 59);
          doc.text(`${fmtCompactMoney(nomP50)} / ${fmtCompactMoney(nomP10)}`, xPos, mc3Y + 3.8);

          doc.setFont('helvetica', 'normal');
          doc.setFontSize(6.2);
          doc.setTextColor(100, 116, 139);
          doc.text(`Real: ${fmtCompactMoney(realP50)} / ${fmtCompactMoney(realP10)}`, xPos, mc3Y + 7.6);
        };

        renderCell(ptNorm, 36);
        renderCell(ptStress, 90);
        renderCell(ptCrash, 145);
        mc3Y += 9.2;
      });

      mc3Y += 5;
      const pdfRecVol = getRecommendedAllocationVolatility(profile);
      const pdfHasLowVolWarning = (mcBaseParams.decumulationVolatility ?? 8.0) < pdfRecVol.decVol - 2.0;
      const methBoxH = pdfHasLowVolWarning ? 45 : 34;
      doc.setFillColor(248, 250, 252);
      doc.roundedRect(14, mc3Y, 182, methBoxH, 3, 3, 'F');
      doc.setDrawColor(226, 232, 240);
      doc.roundedRect(14, mc3Y, 182, methBoxH, 3, 3, 'D');

      doc.setTextColor(slateDark[0], slateDark[1], slateDark[2]);
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(8);
      doc.text('Methodology & Sequence of Returns Risk Explanation', 18, mc3Y + 6);

      doc.setFont('helvetica', 'normal');
      doc.setFontSize(7);
      doc.setTextColor(100, 116, 139);
      const distLabel = mcBaseParams.useFatTails ? 'Student-t Fat-Tails (df=5)' : 'Gaussian';
      doc.text(`1. Stochastic Parameters: Accumulation volatility = ${mcBaseParams.accumulationVolatility.toFixed(1)}% p.a., Decumulation = ${mcBaseParams.decumulationVolatility.toFixed(1)}% p.a. (${pdfMcRuns} ${distLabel} runs).`, 18, mc3Y + 12.5);
      doc.text(`2. Stressed Return Model: Reduces expected nominal returns by -${stressDragPct.toFixed(1)}% p.a. across the full horizon to test lower-growth regimes.`, 18, mc3Y + 18.0);
      doc.text(`3. Model Disclosure: Returns are net of fees; CPI inflation is fixed at ${(profile.expectedInflationRate ?? 2.5).toFixed(1)}% p.a. Results are model estimates, not guarantees.`, 18, mc3Y + 23.5);
      doc.text('4. Sequence Risk Mitigation: Maintain 2-3 yrs of low-risk reserves (gilts/cash/MMF) to avoid forced equity sales in early downturns.', 18, mc3Y + 29.0);
      if (pdfHasLowVolWarning) {
        doc.setFont('helvetica', 'bold');
        doc.setTextColor(180, 83, 9);
        const volWarnLines = doc.splitTextToSize(
          `Volatility Reality Check: Decumulation volatility (${mcBaseParams.decumulationVolatility.toFixed(1)}%) is materially below the ~${pdfRecVol.decVol.toFixed(1)}% implied by your ${pdfRecVol.equityPctDecum}% equity allocation. Low volatility can overstate Monte Carlo survival; consider syncing volatility or enabling Fat-Tails.`,
          174
        );
        doc.text(volWarnLines, 18, mc3Y + 35.5);
      }

      mc3Y += methBoxH + 4;

      // 3-Tier Failure & Solvency Breakdown (Standard MC)
      const fbNorm = mcNormalPrelim?.failureBreakdown;
      if (fbNorm && mc3Y + 23 <= 282) {
        doc.setFillColor(255, 255, 255);
        doc.setDrawColor(203, 213, 225);
        doc.roundedRect(14, mc3Y, 182, 21.5, 2.5, 2.5, 'FD');
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(7.6);
        doc.setTextColor(slateDark[0], slateDark[1], slateDark[2]);
        doc.text('3-Tier Failure & Spending-Adjustment Breakdown (Standard Monte Carlo)', 17, mc3Y + 5);

        const fbCols = [
          {
            label: '1. Pre-NMPA Bridge Failure',
            val: `${fbNorm.preNmpaBridgeFailureRate.toFixed(1)}%`,
            sub: 'Accessible assets short before Age 57',
            color: fbNorm.preNmpaBridgeFailureRate > 0 ? [185, 28, 28] : [21, 128, 61],
          },
          {
            label: '2. Temp. Shortfall / GK Cut',
            val: `${fbNorm.temporaryShortfallOrCutRate.toFixed(1)}%`,
            sub: 'Adjustment needed; no full depletion',
            color: fbNorm.temporaryShortfallOrCutRate > 25 ? [180, 83, 9] : [71, 85, 105],
          },
          {
            label: '3. Complete Depletion',
            val: `${fbNorm.completeDepletionRate.toFixed(1)}%`,
            sub: `All pots exhausted before Age ${horizonAge}`,
            color: fbNorm.completeDepletionRate > 5 ? [185, 28, 28] : [21, 128, 61],
          },
          {
            label: 'Full Target Uninterrupted',
            val: `${fbNorm.fullTargetUninterruptedRate.toFixed(1)}%`,
            sub: '100% target met every yr, 0 cuts',
            color: [13, 148, 136],
          },
        ];
        const colW = 43.5;
        fbCols.forEach((fc, idx) => {
          const fx = 17 + idx * (colW + 1.5);
          doc.setFont('helvetica', 'bold');
          doc.setFontSize(6.0);
          doc.setTextColor(71, 85, 105);
          doc.text(fc.label, fx, mc3Y + 10.2);
          doc.setFontSize(8.2);
          doc.setTextColor(fc.color[0], fc.color[1], fc.color[2]);
          doc.text(fc.val, fx, mc3Y + 15.2);
          doc.setFont('helvetica', 'normal');
          doc.setFontSize(5.4);
          doc.setTextColor(100, 116, 139);
          doc.text(fc.sub, fx, mc3Y + 19.2);
        });
        mc3Y += 23.5;
      }

      // OUT-03: Spending-Reduction Severity Histogram (5 Mutually Exclusive Buckets) & 4-Metric Spending Recovery Panel
      const gkSev = mcNormalPrelim?.dynamicSpendingSummary;
      if (gkSev && gkSev.severityNoMaterialCutPct !== undefined) {
        const sevBoxH = 44;
        if (mc3Y + sevBoxH > 272) {
          doc.addPage();
          curPageNum++;
          renderPageHeader('Monte Carlo Spending-Reduction Severity & Recovery', curPageNum);
          mc3Y = 24;
        }
        doc.setFillColor(248, 250, 252);
        doc.roundedRect(14, mc3Y, 182, sevBoxH, 2.5, 2.5, 'F');
        doc.setDrawColor(203, 213, 225);
        doc.roundedRect(14, mc3Y, 182, sevBoxH, 2.5, 2.5, 'D');
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(7.4);
        doc.setTextColor(slateDark[0], slateDark[1], slateDark[2]);
        doc.text('Spending-Reduction Severity Distribution (Mutually Exclusive, 100% of Paths) & Recovery Analysis (OUT-03)', 17, mc3Y + 5);

        const buckets: Array<{ label: string; pct: number; color: [number, number, number] }> = [
          { label: 'No Material Cut (<0.5%)', pct: gkSev.severityNoMaterialCutPct ?? 0, color: [16, 185, 129] },
          { label: 'Mild (0.5% - 5%)', pct: gkSev.severityMildCutPct ?? 0, color: [14, 165, 233] },
          { label: 'Moderate (5% - 10%)', pct: gkSev.severityModerateCutPct ?? 0, color: [245, 158, 11] },
          { label: 'Significant (10% - 20%)', pct: gkSev.severitySignificantCutPct ?? 0, color: [249, 115, 22] },
          { label: 'Severe (>20% Cut)', pct: gkSev.severitySevereCutPct ?? 0, color: [225, 29, 72] },
        ];
        const barAreaW = 104;
        const barMaxW = 54;
        buckets.forEach((b, idx) => {
          const by = mc3Y + 9.2 + idx * 5.2;
          doc.setFont('helvetica', 'normal');
          doc.setFontSize(5.9);
          doc.setTextColor(51, 65, 85);
          doc.text(b.label, 17, by + 2.5);
          doc.setFillColor(226, 232, 240);
          doc.roundedRect(52, by, barMaxW, 3.4, 0.8, 0.8, 'F');
          const fillW = Math.max(0.8, (Math.min(100, b.pct) / 100) * barMaxW);
          doc.setFillColor(b.color[0], b.color[1], b.color[2]);
          doc.roundedRect(52, by, fillW, 3.4, 0.8, 0.8, 'F');
          doc.setFont('helvetica', 'bold');
          doc.setTextColor(b.color[0], b.color[1], b.color[2]);
          doc.text(`${b.pct.toFixed(1)}%`, 52 + barMaxW + 2, by + 2.5);
        });

        // Right Panel: 4-Metric Spending Recovery Analysis
        const recX = 14 + barAreaW + 6;
        const recW = 182 - barAreaW - 9;
        doc.setFillColor(255, 255, 255);
        doc.roundedRect(recX, mc3Y + 8, recW, 27.5, 1.8, 1.8, 'F');
        doc.setDrawColor(203, 213, 225);
        doc.roundedRect(recX, mc3Y + 8, recW, 27.5, 1.8, 1.8, 'D');
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(6.2);
        doc.setTextColor(30, 41, 59);
        doc.text('Spending Recovery Metrics', recX + 3, mc3Y + 12.2);

        const recItems: Array<[string, string]> = [
          ['Median Cut Duration:', `${gkSev.medianCutDurationYears ?? 0} yrs`],
          ['Longest Streak (P90 / Max):', `${gkSev.p90ConsecutiveCutYears ?? 0} / ${gkSev.maxConsecutiveCutYears ?? 0} yrs`],
          ['Prob. Recovering to Full:', `${(gkSev.pctEpisodesRecovering ?? 100).toFixed(1)}%`],
          ['Avg Lifetime Shortfall:', `£${(gkSev.avgCumulativeUnderspendReal ?? 0).toLocaleString()} (real)`],
        ];
        recItems.forEach(([k, v], idx) => {
          const ry = mc3Y + 16.8 + idx * 4.6;
          doc.setFont('helvetica', 'normal');
          doc.setFontSize(5.8);
          doc.setTextColor(71, 85, 105);
          doc.text(k, recX + 3, ry);
          doc.setFont('helvetica', 'bold');
          doc.setTextColor(30, 41, 59);
          doc.text(v, recX + recW - 3, ry, { align: 'right' });
        });

        doc.setFont('helvetica', 'italic');
        doc.setFontSize(5.3);
        doc.setTextColor(100, 116, 139);
        doc.text('Note: Buckets classify each simulation by its worst single-year real spending reduction below the original CPI-indexed target (mutually exclusive, summing to 100%).', 17, mc3Y + 41);
        mc3Y += sevBoxH + 3.5;
      }

      // Stochastic Reproducibility & Seed Specification Block (FIX-02)
      const repSpec = mcNormal?.reproducibilityMeta ?? mcNormalPrelim?.reproducibilityMeta;
      if (repSpec && mc3Y + 13 <= 275) {
        doc.setFillColor(241, 245, 249);
        doc.setDrawColor(203, 213, 225);
        doc.roundedRect(14, mc3Y, 182, 11.5, 2, 2, 'FD');
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(6.2);
        doc.setTextColor(30, 41, 59);
        doc.text(
          `Stochastic Reproducibility Specification: PRNG = ${repSpec.prngAlgorithm} (Seed ${repSpec.shockMatrixSeed})  |  Dist = ${repSpec.distribution}`,
          17,
          mc3Y + 4.2
        );
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(5.8);
        doc.setTextColor(71, 85, 105);
        doc.text(
          `Drift Eq: ${repSpec.driftEquation}  |  Net Mean (Acc/Dec): ${repSpec.accumNetMeanPct}% / ${repSpec.decumNetMeanPct}%  |  Vol (Acc/Dec): ${repSpec.accumVolPct}% / ${repSpec.decumVolPct}%  |  Full path audit in Excel 'Monte Carlo & Validation' tab.`,
          17,
          mc3Y + 8.5
        );
        mc3Y += 13.5;
      }

      // =========================================================================
      // SECTION 15a: FLEXIBLE SPENDING & GUYTON-KLINGER GUARDRAILS (WHEN ENABLED)
      // =========================================================================
      const gkRules = profile.dynamicSpendingRules;
      const gkRows = (mcNormalPrelim?.agePercentiles || []).filter(
        (r) => r.isRetired && r.p50RealSpending !== undefined
      );
      const gkSummary = mcNormalPrelim?.dynamicSpendingSummary;

      if (gkRules?.enabled && gkRows.length > 0 && gkSummary) {
        doc.addPage();
        curPageNum++;
        renderPageHeader('Flexible Spending & Guyton-Klinger Guardrails Analysis', curPageNum);
        recordTocPage('s15a');

        let gkY = 23;
        doc.setTextColor(slateDark[0], slateDark[1], slateDark[2]);
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(10.5);
        doc.text("15a. Flexible Spending & Guyton-Klinger Guardrails Analysis (Today's £ Real Terms)", 14, gkY);
        gkY += 5;

        // Rule Configuration Strip
        doc.setFillColor(241, 245, 249);
        doc.setDrawColor(203, 213, 225);
        doc.roundedRect(14, gkY, 182, 13, 2, 2, 'FD');
        doc.setFontSize(6.1);
        doc.setFont('helvetica', 'bold');
        doc.setTextColor(30, 41, 59);
        const rawFloorVal = profile.essentialRetirementIncomeAnnual ?? Math.round((gkSummary.avgBaselineRealSpending || 0) * 0.65);
        const safeFloorGateStr =
          gkRules.minSafeWithdrawalRateFloorPercent !== undefined && gkRules.minSafeWithdrawalRateFloorPercent > 0
            ? ` | Safe-Floor: >=${gkRules.minSafeWithdrawalRateFloorPercent}% SWR`
            : '';
        doc.text(
          `Active Rules: Upper +${gkRules.capitalPreservationThresholdPercent}% -> -${gkRules.capitalPreservationCutPercent}% Cut | Lower -${gkRules.prosperityThresholdPercent}% -> +${gkRules.prosperityIncreasePercent}% Raise | Skip CPI Neg. Yr: ${gkRules.skipInflationOnNegativeReturn ? 'ON' : 'OFF'}`,
          17,
          gkY + 5
        );
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(5.9);
        doc.setTextColor(71, 85, 105);
        doc.text(
          `Essential Floor: £${Math.round(rawFloorVal).toLocaleString()}/yr | Phase Re-anchor: ${gkRules.phaseAwareGuardrails ? 'ON' : 'OFF'} | Late Susp.: ${gkRules.suspendCutsInLateRetirement ? 'ON' : 'OFF'}${safeFloorGateStr} | ${pdfMcRuns.toLocaleString()} MC runs`,
          17,
          gkY + 10
        );
        gkY += 15.5;

        // 4 Executive KPI Cards + Spending Delivery Ratio
        const gkDeliveryPct =
          gkSummary.avgBaselineRealSpending > 0
            ? Math.round((gkSummary.avgLifetimeRealSpendingP50 / gkSummary.avgBaselineRealSpending) * 1000) / 10
            : 100;
        const goGoSlice = gkRows.slice(0, 15);
        const goGoBaseSum = goGoSlice.reduce((s, r) => s + (r.baselineRealSpending ?? 0), 0);
        const goGoP50Sum = goGoSlice.reduce((s, r) => s + (r.p50RealSpending ?? 0), 0);
        const goGoDeliveryPct =
          goGoBaseSum > 0 ? Math.round((goGoP50Sum / goGoBaseSum) * 1000) / 10 : gkDeliveryPct;
        const gkBelowTargetPct = gkSummary.pctRunsWithBelowTargetCut;
        const gkMaterialCutPct = gkSummary.pctRunsWithMaterialCut ?? 0;
        const gkP10SpendVal = gkSummary.avgLifetimeRealSpendingP10 ?? gkSummary.avgLifetimeRealSpendingP25;
        const gkNeedsLifestyleAlert =
          gkDeliveryPct < 90 || goGoDeliveryPct < 85 || (gkBelowTargetPct ?? gkSummary.pctRunsWithAnyCut) > 50;

        const kpiW = 43.5;
        const kpiGap = 2.66;
        const kpiCards = [
          {
            title: 'MEDIAN SPEND (P50)',
            value: `£${gkSummary.avgLifetimeRealSpendingP50.toLocaleString()}/yr`,
            sub: `Delivery: ${gkDeliveryPct}% of £${gkSummary.avgBaselineRealSpending.toLocaleString()}`,
            bg: [239, 246, 255],
            border: [191, 219, 254],
            accent: [29, 78, 216],
          },
          {
            title: 'P25 – P75 SPEND BAND',
            value: `£${Math.round(gkSummary.avgLifetimeRealSpendingP25 / 1000)}k – £${Math.round(gkSummary.avgLifetimeRealSpendingP75 / 1000)}k`,
            sub: `£${gkSummary.avgLifetimeRealSpendingP25.toLocaleString()} to £${gkSummary.avgLifetimeRealSpendingP75.toLocaleString()}/yr`,
            bg: [240, 253, 244],
            border: [187, 247, 208],
            accent: [21, 128, 61],
          },
          {
            title: gkBelowTargetPct !== undefined ? 'BELOW-TARGET CUT RISK' : 'CUT TRIGGER RISK',
            value: `${(gkBelowTargetPct ?? gkSummary.pctRunsWithAnyCut).toFixed(1)}% of Runs`,
            sub: gkBelowTargetPct !== undefined
              ? `>10% Cut: ${gkMaterialCutPct.toFixed(1)}% | Any Trim: ${gkSummary.pctRunsWithAnyCut.toFixed(0)}%`
              : `Avg ${gkSummary.avgCutsPerRun} cuts | Peak Age ${gkSummary.peakCutAge} (${gkSummary.peakCutRate}%)`,
            bg: [255, 241, 242],
            border: [254, 205, 211],
            accent: [190, 18, 60],
          },
          {
            title: 'PROSPERITY RAISES',
            value: `${gkSummary.pctRunsWithAnyRaise.toFixed(1)}% of Runs`,
            sub: `Avg ${gkSummary.avgRaisesPerRun} raises | Floor hit ${gkSummary.pctRunsWithFloorHit.toFixed(1)}%`,
            bg: [255, 251, 235],
            border: [253, 230, 138],
            accent: [180, 83, 9],
          },
        ];

        kpiCards.forEach((c, idx) => {
          const cx = 14 + idx * (kpiW + kpiGap);
          doc.setFillColor(c.bg[0], c.bg[1], c.bg[2]);
          doc.setDrawColor(c.border[0], c.border[1], c.border[2]);
          doc.roundedRect(cx, gkY, kpiW, 19, 2, 2, 'FD');
          doc.setFontSize(5.8);
          doc.setFont('helvetica', 'bold');
          doc.setTextColor(71, 85, 105);
          doc.text(c.title, cx + 3, gkY + 4.8);
          doc.setFontSize(9.0);
          doc.setTextColor(c.accent[0], c.accent[1], c.accent[2]);
          doc.text(c.value, cx + 3, gkY + 11.4);
          doc.setFontSize(5.6);
          doc.setFont('helvetica', 'normal');
          doc.setTextColor(71, 85, 105);
          doc.text(c.sub, cx + 3, gkY + 16.6);
        });
        gkY += 21.5;

        // True Cut Breakdown & Real Spend Percentiles Strip
        doc.setFillColor(248, 250, 252);
        doc.setDrawColor(203, 213, 225);
        doc.roundedRect(14, gkY, 182, 9.8, 1.5, 1.5, 'FD');
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(5.6);
        doc.setTextColor(30, 41, 59);
        doc.text(
          `Any Trim (incl. from raises): ${gkSummary.pctRunsWithAnyCut.toFixed(1)}% | Below Original Target (<100%): ${(gkBelowTargetPct ?? gkSummary.pctRunsWithAnyCut).toFixed(1)}% | Material Cut (>10%): ${gkMaterialCutPct.toFixed(1)}%`,
          17,
          gkY + 3.9
        );
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(5.7);
        doc.setTextColor(51, 65, 85);
        doc.text(
          `P50 / P25 / P10 Real Annual Spend: £${gkSummary.avgLifetimeRealSpendingP50.toLocaleString()} / £${gkSummary.avgLifetimeRealSpendingP25.toLocaleString()} / £${Math.round(gkP10SpendVal).toLocaleString()}/yr${safeFloorGateStr}`,
          17,
          gkY + 8.0
        );
        gkY += 12.0;

        if (gkNeedsLifestyleAlert || gkSummary.avgCutMagnitudePct !== undefined) {
          const noCutNote =
            mcFixedSuccessRate !== null
              ? ` Without spending cuts (Fixed Plan), survival to Age ${horizonAge} is ${mcFixedSuccessRate.toFixed(1)}%.`
              : '';
          const depthDurNote =
            gkSummary.avgCutMagnitudePct !== undefined
              ? ` Cut Magnitude, Underspend & Recovery: avg cut -${gkSummary.avgCutMagnitudePct.toFixed(1)}% (P90 worst yr: -${(gkSummary.p90WorstCutMagnitudePct ?? 0).toFixed(1)}%), avg streak ${(gkSummary.avgConsecutiveCutYears ?? 0).toFixed(1)} yrs (P90 max: ${gkSummary.p90ConsecutiveCutYears ?? 0} yrs), cumulative lifetime underspend P50 £${(gkSummary.p50CumulativeUnderspendReal ?? 0).toLocaleString()} / P90 £${(gkSummary.p90CumulativeUnderspendReal ?? 0).toLocaleString()} (Today's £), episode recovery avg ${(gkSummary.avgRecoveryYearsToTarget ?? 0).toFixed(1)} yrs (${(gkSummary.pctEpisodesRecovering ?? 100).toFixed(0)}% recovering to target). Delivery Prob: >=100% in ${(gkSummary.probMeeting100Pct ?? 0).toFixed(0)}% | >=95% in ${(gkSummary.probMeeting95Pct ?? 0).toFixed(0)}% | >=90% in ${(gkSummary.probMeeting90Pct ?? 0).toFixed(0)}%.`
              : '';
          const cutRateSummary =
            gkBelowTargetPct !== undefined
              ? `${gkBelowTargetPct.toFixed(1)}% of runs ever below original target (${gkMaterialCutPct.toFixed(1)}% >10% material cut; ${gkSummary.pctRunsWithAnyCut.toFixed(1)}% any guardrail trim; peak ${gkSummary.peakCutRate}% at Age ${gkSummary.peakCutAge})`
              : `${gkSummary.pctRunsWithAnyCut.toFixed(1)}% of runs triggering cuts (peak ${gkSummary.peakCutRate}% at Age ${gkSummary.peakCutAge})`;
          const alertText = `Spending Delivery & Cut Severity: Median (P50) real spending delivers ${gkDeliveryPct}% of your headline plan (First-15yr Go-Go Delivery: ${goGoDeliveryPct}%), with ${cutRateSummary}.${noCutNote}${depthDurNote}`;
          doc.setFont('helvetica', 'bold');
          doc.setFontSize(6.0);
          const alertLines = doc.splitTextToSize(alertText, 174);
          const alertH = alertLines.length * 3.15 + 4.0;
          doc.setFillColor(gkNeedsLifestyleAlert ? 254 : 240, gkNeedsLifestyleAlert ? 243 : 249, gkNeedsLifestyleAlert ? 199 : 255);
          doc.setDrawColor(gkNeedsLifestyleAlert ? 245 : 59, gkNeedsLifestyleAlert ? 158 : 130, gkNeedsLifestyleAlert ? 11 : 246);
          doc.roundedRect(14, gkY, 182, alertH, 2, 2, 'FD');
          doc.setTextColor(gkNeedsLifestyleAlert ? 146 : 30, gkNeedsLifestyleAlert ? 64 : 64, gkNeedsLifestyleAlert ? 14 : 175);
          doc.text(alertLines, 17, gkY + 3.6);
          gkY += alertH + 2.5;
        } else {
          gkY += 1;
        }

        // Chart 1: Dynamic Spending Fan Band (P10 / P25 / P50 / P75 / P90 + Baseline + Essential Floor)
        const c1H = 77;
        doc.setFillColor(248, 250, 252);
        doc.setDrawColor(203, 213, 225);
        doc.roundedRect(14, gkY, 182, c1H, 2.5, 2.5, 'FD');

        doc.setFont('helvetica', 'bold');
        doc.setFontSize(8.5);
        doc.setTextColor(slateDark[0], slateDark[1], slateDark[2]);
        doc.text("Chart 1: Real Annual Spending Corridor — P10 / P25 / P50 / P75 / P90 vs Baseline & Essential Floor (Today's £)", 18, gkY + 6.2);

        const c1X0 = 32;
        const c1W = 158;
        const c1YBase = gkY + 61;
        const c1HPlot = 46;
        const maxSpendVal = Math.max(
          20000,
          ...gkRows.map((r) => Math.max(r.p90RealSpending ?? 0, r.p75RealSpending ?? 0, r.baselineRealSpending ?? 0))
        ) * 1.08;

        // Horizontal Gridlines
        doc.setDrawColor(226, 232, 240);
        doc.setLineWidth(0.2);
        [0, 0.25, 0.5, 0.75, 1.0].forEach((pct) => {
          const gy = c1YBase - pct * c1HPlot;
          doc.line(c1X0, gy, c1X0 + c1W, gy);
          doc.setFontSize(6);
          doc.setFont('helvetica', 'normal');
          doc.setTextColor(100, 116, 139);
          doc.text(`£${Math.round((maxSpendVal * pct) / 1000)}k`, 16, gy + 1.5);
        });

        const drawGkSeries = (
          getter: (r: typeof gkRows[number]) => number,
          color: [number, number, number],
          width: number = 0.65
        ) => {
          if (gkRows.length < 2) return;
          doc.setDrawColor(color[0], color[1], color[2]);
          doc.setLineWidth(width);
          for (let i = 0; i < gkRows.length - 1; i++) {
            const x1 = c1X0 + (i / (gkRows.length - 1)) * c1W;
            const x2 = c1X0 + ((i + 1) / (gkRows.length - 1)) * c1W;
            const y1 = c1YBase - Math.min(1, getter(gkRows[i]) / maxSpendVal) * c1HPlot;
            const y2 = c1YBase - Math.min(1, getter(gkRows[i + 1]) / maxSpendVal) * c1HPlot;
            doc.line(x1, y1, x2, y2);
          }
        };

        drawGkSeries((r) => r.p90RealSpending ?? 0, [16, 185, 129], 0.45); // Emerald (P90)
        drawGkSeries((r) => r.p75RealSpending ?? 0, [13, 148, 136], 0.75); // Teal (P75)
        drawGkSeries((r) => r.p50RealSpending ?? 0, [37, 99, 235], 1.0);   // Blue (P50)
        drawGkSeries((r) => r.p25RealSpending ?? 0, [217, 119, 6], 0.75);  // Amber (P25)
        drawGkSeries((r) => r.p10RealSpending ?? 0, [225, 29, 72], 0.5);   // Rose (P10)
        drawGkSeries((r) => r.baselineRealSpending ?? 0, [71, 85, 105], 0.5); // Slate (Baseline)
        drawGkSeries((r) => r.essentialFloorReal ?? 0, [159, 18, 57], 0.4);   // Dark Rose (Floor)
        doc.setLineWidth(0.2);

        // X-axis age labels
        const xTickStep = Math.max(1, Math.ceil(gkRows.length / 9));
        for (let i = 0; i < gkRows.length; i += xTickStep) {
          const tx = c1X0 + (i / Math.max(1, gkRows.length - 1)) * c1W;
          doc.setFontSize(5.8);
          doc.setTextColor(100, 116, 139);
          doc.text(`Age ${gkRows[i].age}`, tx - 4, c1YBase + 4.8);
        }

        // Chart 1 Legend
        const c1Legend = [
          { label: 'P90', color: [16, 185, 129], x: 18 },
          { label: 'P75', color: [13, 148, 136], x: 38 },
          { label: 'P50 Median', color: [37, 99, 235], x: 58 },
          { label: 'P25', color: [217, 119, 6], x: 88 },
          { label: 'P10', color: [225, 29, 72], x: 108 },
          { label: 'Baseline', color: [71, 85, 105], x: 128 },
          { label: 'Essential Floor', color: [159, 18, 57], x: 156 },
        ];
        doc.setFontSize(6);
        doc.setFont('helvetica', 'bold');
        c1Legend.forEach((lg) => {
          doc.setFillColor(lg.color[0], lg.color[1], lg.color[2]);
          doc.rect(lg.x, gkY + 70.5, 2.6, 2.6, 'F');
          doc.setTextColor(51, 65, 85);
          doc.text(lg.label, lg.x + 3.6, gkY + 72.7);
        });
        gkY += c1H + 4;

        // Chart 2: Spending Rule Trigger Frequency by Age (% of Simulations)
        const c2H = 74;
        if (gkY + c2H > 278) {
          doc.addPage();
          curPageNum++;
          renderPageHeader('Flexible Spending & Guyton-Klinger Guardrails (Cont.)', curPageNum);
          gkY = 23;
        }
        doc.setFillColor(248, 250, 252);
        doc.setDrawColor(203, 213, 225);
        doc.roundedRect(14, gkY, 182, c2H, 2.5, 2.5, 'FD');

        doc.setFont('helvetica', 'bold');
        doc.setFontSize(8.5);
        doc.setTextColor(slateDark[0], slateDark[1], slateDark[2]);
        doc.text(`Chart 2: Annual Spending Rule Trigger Probability by Age (% of ${pdfMcRuns.toLocaleString()} Simulations)`, 18, gkY + 6.2);

        const c2X0 = 32;
        const c2W = 158;
        const c2YBase = gkY + 58;
        const c2HPlot = 42;
        const maxTrigPct = Math.max(
          20,
          ...gkRows.map((r) => Math.max(r.cutTriggerRate ?? 0, r.prosperityTriggerRate ?? 0, r.inflationSkipRate ?? 0))
        );
        const trigAxisMax = Math.min(100, Math.ceil(maxTrigPct / 10) * 10);

        doc.setDrawColor(226, 232, 240);
        doc.setLineWidth(0.2);
        [0, 0.25, 0.5, 0.75, 1.0].forEach((pct) => {
          const gy = c2YBase - pct * c2HPlot;
          doc.line(c2X0, gy, c2X0 + c2W, gy);
          doc.setFontSize(6);
          doc.setFont('helvetica', 'normal');
          doc.setTextColor(100, 116, 139);
          doc.text(`${Math.round(trigAxisMax * pct)}%`, 18, gy + 1.5);
        });

        const slotW = c2W / Math.max(1, gkRows.length);
        const barW = Math.max(0.7, Math.min(2.2, slotW * 0.42));
        gkRows.forEach((r, i) => {
          const bx = c2X0 + i * slotW;
          const cutH = Math.min(c2HPlot, ((r.cutTriggerRate ?? 0) / trigAxisMax) * c2HPlot);
          const raiseH = Math.min(c2HPlot, ((r.prosperityTriggerRate ?? 0) / trigAxisMax) * c2HPlot);
          if (cutH > 0) {
            doc.setFillColor(225, 29, 72); // Rose: Capital Preservation Cut
            doc.rect(bx, c2YBase - cutH, barW, cutH, 'F');
          }
          if (raiseH > 0) {
            doc.setFillColor(16, 185, 129); // Emerald: Prosperity Raise
            doc.rect(bx + barW + 0.2, c2YBase - raiseH, barW, raiseH, 'F');
          }
        });

        // Overlay Inflation Skip % curve (Amber)
        if (gkRules.skipInflationOnNegativeReturn && gkRows.length >= 2) {
          doc.setDrawColor(217, 119, 6);
          doc.setLineWidth(0.65);
          for (let i = 0; i < gkRows.length - 1; i++) {
            const x1 = c2X0 + (i + 0.5) * slotW;
            const x2 = c2X0 + (i + 1.5) * slotW;
            const y1 = c2YBase - Math.min(1, (gkRows[i].inflationSkipRate ?? 0) / trigAxisMax) * c2HPlot;
            const y2 = c2YBase - Math.min(1, (gkRows[i + 1].inflationSkipRate ?? 0) / trigAxisMax) * c2HPlot;
            doc.line(x1, y1, x2, y2);
          }
          doc.setLineWidth(0.2);
        }

        for (let i = 0; i < gkRows.length; i += xTickStep) {
          const tx = c2X0 + i * slotW;
          doc.setFontSize(5.8);
          doc.setTextColor(100, 116, 139);
          doc.text(`Age ${gkRows[i].age}`, tx - 3, c2YBase + 4.8);
        }

        const c2Legend = [
          { label: `Capital Preservation Cut (-${gkRules.capitalPreservationCutPercent}%)`, color: [225, 29, 72], x: 18 },
          { label: `Prosperity Raise (+${gkRules.prosperityIncreasePercent}%)`, color: [16, 185, 129], x: 86 },
          { label: 'Skip CPI on Negative Return', color: [217, 119, 6], x: 142 },
        ];
        doc.setFontSize(6);
        doc.setFont('helvetica', 'bold');
        c2Legend.forEach((lg) => {
          doc.setFillColor(lg.color[0], lg.color[1], lg.color[2]);
          doc.rect(lg.x, gkY + 67.5, 2.6, 2.6, 'F');
          doc.setTextColor(51, 65, 85);
          doc.text(lg.label, lg.x + 3.6, gkY + 69.7);
        });

        // Separate Individual Percentile Charts (P90, P75, P50, P25, P10) after Chart 2
        const pctChartSpecs: Array<{
          key: 'p90RealSpending' | 'p75RealSpending' | 'p50RealSpending' | 'p25RealSpending' | 'p10RealSpending';
          potKey: 'p90TotalPot' | 'p75TotalPot' | 'p50TotalPot' | 'p25TotalPot' | 'p10TotalPot';
          code: string;
          title: string;
          subtitle: string;
          color: [number, number, number];
          fillTint: [number, number, number];
        }> = [
          {
            key: 'p90RealSpending',
            potKey: 'p90TotalPot',
            code: 'P90',
            title: 'Chart 3a: P90 Real Annual Spending (90th Percentile — Top 10% Market Path)',
            subtitle: 'Optimistic',
            color: [16, 185, 129],
            fillTint: [209, 250, 229],
          },
          {
            key: 'p75RealSpending',
            potKey: 'p75TotalPot',
            code: 'P75',
            title: 'Chart 3b: P75 Real Annual Spending (75th Percentile — Above-Average Market Path)',
            subtitle: 'Upper Quartile',
            color: [13, 148, 136],
            fillTint: [204, 251, 241],
          },
          {
            key: 'p50RealSpending',
            potKey: 'p50TotalPot',
            code: 'P50',
            title: 'Chart 3c: P50 Real Annual Spending (50th Percentile — Median Expected Path)',
            subtitle: 'Median',
            color: [37, 99, 235],
            fillTint: [219, 234, 254],
          },
          {
            key: 'p25RealSpending',
            potKey: 'p25TotalPot',
            code: 'P25',
            title: 'Chart 3d: P25 Real Annual Spending (25th Percentile — Below-Average Market Path)',
            subtitle: 'Lower Quartile',
            color: [217, 119, 6],
            fillTint: [254, 243, 199],
          },
          {
            key: 'p10RealSpending',
            potKey: 'p10TotalPot',
            code: 'P10',
            title: 'Chart 3e: P10 Real Annual Spending (10th Percentile — Bottom 10% Severe Stress Path)',
            subtitle: 'Severe Stress',
            color: [225, 29, 72],
            fillTint: [255, 228, 230],
          },
        ];

        const drawSinglePercentileChart = (spec: typeof pctChartSpecs[number], startY: number, boxH: number) => {
          const vals = gkRows.map((r) => r[spec.key] ?? 0);
          const baseVals = gkRows.map((r) => r.baselineRealSpending ?? 0);
          const avgSpend = vals.length > 0 ? Math.round(vals.reduce((s, v) => s + v, 0) / vals.length) : 0;
          const baseAvg = baseVals.length > 0 ? baseVals.reduce((s, v) => s + v, 0) / baseVals.length : 0;
          const delivPct = baseAvg > 0 ? Math.round((avgSpend / baseAvg) * 1000) / 10 : 100;
          let minVal = Infinity;
          let minAge = gkRows[0]?.age ?? targetAge;
          let maxVal = -Infinity;
          let maxAge = gkRows[0]?.age ?? targetAge;
          gkRows.forEach((r) => {
            const v = r[spec.key] ?? 0;
            if (v < minVal) {
              minVal = v;
              minAge = r.age;
            }
            if (v > maxVal) {
              maxVal = v;
              maxAge = r.age;
            }
          });
          if (!Number.isFinite(minVal)) minVal = 0;
          if (!Number.isFinite(maxVal)) maxVal = 0;

          doc.setFillColor(248, 250, 252);
          doc.setDrawColor(203, 213, 225);
          doc.roundedRect(14, startY, 182, boxH, 2.5, 2.5, 'FD');

          // Top colored accent strip
          doc.setFillColor(spec.color[0], spec.color[1], spec.color[2]);
          doc.rect(15, startY, 180, 1.2, 'F');

          // Title + Right-aligned KPI stat summary
          doc.setFont('helvetica', 'bold');
          doc.setFontSize(7.9);
          doc.setTextColor(slateDark[0], slateDark[1], slateDark[2]);
          doc.text(spec.title, 18, startY + 6.4);

          doc.setFont('helvetica', 'bold');
          doc.setFontSize(6.3);
          doc.setTextColor(spec.color[0], spec.color[1], spec.color[2]);
          doc.text(
            `Avg: £${avgSpend.toLocaleString()}/yr (${delivPct.toFixed(1)}% of plan)  |  Min: £${Math.round(minVal).toLocaleString()} @ Age ${minAge}  |  Max: £${Math.round(maxVal).toLocaleString()} @ Age ${maxAge}`,
            192.5,
            startY + 11.2,
            { align: 'right' }
          );

          const px0 = 32;
          const pw = 158;
          const pYBase = startY + boxH - 14.5;
          const pHPlot = boxH - 29.5;

          // Horizontal Gridlines (shared maxSpendVal scale across all 5 charts for true apples-to-apples comparison)
          doc.setDrawColor(226, 232, 240);
          doc.setLineWidth(0.2);
          [0, 0.25, 0.5, 0.75, 1.0].forEach((pct) => {
            const gy = pYBase - pct * pHPlot;
            doc.line(px0, gy, px0 + pw, gy);
            doc.setFontSize(5.7);
            doc.setFont('helvetica', 'normal');
            doc.setTextColor(100, 116, 139);
            doc.text(`£${Math.round((maxSpendVal * pct) / 1000)}k`, 16, gy + 1.4);
          });

          // Soft pastel area bars under the percentile curve
          if (gkRows.length > 0) {
            const barStep = pw / Math.max(1, gkRows.length);
            doc.setFillColor(spec.fillTint[0], spec.fillTint[1], spec.fillTint[2]);
            gkRows.forEach((r, idx) => {
              const v = r[spec.key] ?? 0;
              const h = Math.max(0.4, Math.min(1, v / maxSpendVal) * pHPlot);
              const bx = px0 + idx * barStep;
              doc.rect(bx, pYBase - h, Math.max(0.5, barStep - 0.15), h, 'F');
            });
          }

          const drawPctCurve = (
            getter: (r: typeof gkRows[number]) => number,
            color: [number, number, number],
            width: number,
            dashPattern?: number[]
          ) => {
            if (gkRows.length < 2) return;
            doc.setDrawColor(color[0], color[1], color[2]);
            doc.setLineWidth(width);
            if (dashPattern && typeof (doc as unknown as { setLineDashPattern?: (p: number[], ph: number) => void }).setLineDashPattern === 'function') {
              (doc as unknown as { setLineDashPattern: (p: number[], ph: number) => void }).setLineDashPattern(dashPattern, 0);
            }
            for (let i = 0; i < gkRows.length - 1; i++) {
              const x1 = px0 + (i / (gkRows.length - 1)) * pw;
              const x2 = px0 + ((i + 1) / (gkRows.length - 1)) * pw;
              const y1 = pYBase - Math.min(1, getter(gkRows[i]) / maxSpendVal) * pHPlot;
              const y2 = pYBase - Math.min(1, getter(gkRows[i + 1]) / maxSpendVal) * pHPlot;
              doc.line(x1, y1, x2, y2);
            }
            if (dashPattern && typeof (doc as unknown as { setLineDashPattern?: (p: number[], ph: number) => void }).setLineDashPattern === 'function') {
              (doc as unknown as { setLineDashPattern: (p: number[], ph: number) => void }).setLineDashPattern([], 0);
            }
          };

          // Reference lines (Baseline Target & Essential Floor) + Main Percentile Curve
          drawPctCurve((r) => r.baselineRealSpending ?? 0, [71, 85, 105], 0.55, [1.5, 1.2]);
          drawPctCurve((r) => r.essentialFloorReal ?? 0, [159, 18, 57], 0.45, [1.0, 1.0]);
          drawPctCurve((r) => r[spec.key] ?? 0, spec.color, 1.15);
          doc.setLineWidth(0.2);

          // X-axis age labels
          for (let i = 0; i < gkRows.length; i += xTickStep) {
            const tx = px0 + (i / Math.max(1, gkRows.length - 1)) * pw;
            doc.setFontSize(5.6);
            doc.setFont('helvetica', 'normal');
            doc.setTextColor(100, 116, 139);
            doc.text(`Age ${gkRows[i].age}`, tx - 4, pYBase + 4.4);
          }

          // Bottom Legend
          const singleLeg = [
            { label: `${spec.code} Real Spending (${spec.subtitle})`, color: spec.color, x: 18 },
            { label: 'Baseline Target (Dashed)', color: [71, 85, 105] as [number, number, number], x: 96 },
            { label: 'Essential Floor (Dotted)', color: [159, 18, 57] as [number, number, number], x: 146 },
          ];
          doc.setFontSize(5.8);
          doc.setFont('helvetica', 'bold');
          singleLeg.forEach((lg) => {
            doc.setFillColor(lg.color[0], lg.color[1], lg.color[2]);
            doc.rect(lg.x, startY + boxH - 5.8, 2.5, 2.5, 'F');
            doc.setTextColor(51, 65, 85);
            doc.text(lg.label, lg.x + 3.5, startY + boxH - 3.7);
          });
        };

        // Page A: P90, P75, P50 separate full-width charts
        doc.addPage();
        curPageNum++;
        renderPageHeader('Section 15a — Percentile Charts: P90, P75 & P50', curPageNum);
        let pctY = 22;
        for (const spec of pctChartSpecs.slice(0, 3)) {
          drawSinglePercentileChart(spec, pctY, 79);
          pctY += 83.5;
        }

        // Page B: P25, P10 separate full-width charts + Side-by-Side Percentile Comparison Table
        doc.addPage();
        curPageNum++;
        renderPageHeader('Section 15a — Percentile Charts: P25 & P10', curPageNum);
        pctY = 22;
        for (const spec of pctChartSpecs.slice(3, 5)) {
          drawSinglePercentileChart(spec, pctY, 79);
          pctY += 83.5;
        }

        // Compact Percentile Comparison Table underneath P10 chart
        pctY += 1.5;
        doc.setTextColor(slateDark[0], slateDark[1], slateDark[2]);
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(8.5);
        doc.text("Percentile Spending & Terminal Wealth Comparison (Today's £ Real Terms)", 14, pctY + 3.5);
        pctY += 6;

        doc.setFillColor(30, 41, 59);
        doc.rect(14, pctY, 182, 6, 'F');
        doc.setTextColor(255, 255, 255);
        doc.setFontSize(6.5);
        doc.setFont('helvetica', 'bold');
        doc.text('Percentile Path', 16, pctY + 4.1);
        doc.text('Avg Real / Yr', 74, pctY + 4.1, { align: 'right' });
        doc.text('Avg / Mo', 95, pctY + 4.1, { align: 'right' });
        doc.text('% of Plan', 114, pctY + 4.1, { align: 'right' });
        doc.text('First-15yr Avg', 139, pctY + 4.1, { align: 'right' });
        doc.text('Lowest Yr (Age)', 167, pctY + 4.1, { align: 'right' });
        doc.text(`Age ${horizonAge} Real Pot`, 194.5, pctY + 4.1, { align: 'right' });
        pctY += 6;

        const lastGkRow = gkRows[gkRows.length - 1];
        const endDeflatorGk = Math.pow(1 + (profile.expectedInflationRate ?? 2.5) / 100, Math.max(0, (lastGkRow?.age ?? horizonAge) - currentAge));
        const baseAvgAll = gkRows.reduce((s, r) => s + (r.baselineRealSpending ?? 0), 0) / Math.max(1, gkRows.length);

        pctChartSpecs.forEach((spec, idx) => {
          if (idx % 2 === 1) {
            doc.setFillColor(slateLight[0], slateLight[1], slateLight[2]);
            doc.rect(14, pctY, 182, 5.8, 'F');
          }
          const avgYr = Math.round(gkRows.reduce((s, r) => s + (r[spec.key] ?? 0), 0) / Math.max(1, gkRows.length));
          const avgMo = Math.round(avgYr / 12);
          const delPct = baseAvgAll > 0 ? Math.round((avgYr / baseAvgAll) * 1000) / 10 : 100;
          const first15 = gkRows.slice(0, 15);
          const avg15 = Math.round(first15.reduce((s, r) => s + (r[spec.key] ?? 0), 0) / Math.max(1, first15.length));
          let lowV = Infinity;
          let lowA = gkRows[0]?.age ?? targetAge;
          gkRows.forEach((r) => {
            const v = r[spec.key] ?? 0;
            if (v < lowV) {
              lowV = v;
              lowA = r.age;
            }
          });
          const endPotReal = Math.round((lastGkRow?.[spec.potKey] ?? 0) / Math.max(0.01, endDeflatorGk));

          doc.setFillColor(spec.color[0], spec.color[1], spec.color[2]);
          doc.rect(16, pctY + 1.8, 2.2, 2.2, 'F');
          doc.setFont('helvetica', 'bold');
          doc.setFontSize(6.5);
          doc.setTextColor(spec.color[0], spec.color[1], spec.color[2]);
          doc.text(`${spec.code} (${spec.subtitle})`, 20, pctY + 4.1);

          doc.setFont('helvetica', spec.code === 'P50' ? 'bold' : 'normal');
          doc.setTextColor(30, 41, 59);
          doc.text(`£${avgYr.toLocaleString()}`, 74, pctY + 4.1, { align: 'right' });
          doc.text(`£${avgMo.toLocaleString()}`, 95, pctY + 4.1, { align: 'right' });
          doc.text(`${delPct.toFixed(1)}%`, 114, pctY + 4.1, { align: 'right' });
          doc.text(`£${avg15.toLocaleString()}`, 139, pctY + 4.1, { align: 'right' });
          doc.text(`£${Math.round(Number.isFinite(lowV) ? lowV : 0).toLocaleString()} (${lowA})`, 167, pctY + 4.1, { align: 'right' });
          doc.setFont('helvetica', 'bold');
          doc.text(`£${endPotReal.toLocaleString()}`, 194.5, pctY + 4.1, { align: 'right' });
          pctY += 5.8;
        });

        // Baseline reference row
        doc.setFillColor(241, 245, 249);
        doc.rect(14, pctY, 182, 5.8, 'F');
        const first15Base = Math.round(
          gkRows.slice(0, 15).reduce((s, r) => s + (r.baselineRealSpending ?? 0), 0) / Math.max(1, Math.min(15, gkRows.length))
        );
        let lowBase = Infinity;
        let lowBaseAge = gkRows[0]?.age ?? targetAge;
        gkRows.forEach((r) => {
          const v = r.baselineRealSpending ?? 0;
          if (v < lowBase) {
            lowBase = v;
            lowBaseAge = r.age;
          }
        });
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(6.5);
        doc.setTextColor(71, 85, 105);
        doc.text('Baseline Headline Target', 16, pctY + 4.1);
        doc.text(`£${Math.round(baseAvgAll).toLocaleString()}`, 74, pctY + 4.1, { align: 'right' });
        doc.text(`£${Math.round(baseAvgAll / 12).toLocaleString()}`, 95, pctY + 4.1, { align: 'right' });
        doc.text('100.0%', 114, pctY + 4.1, { align: 'right' });
        doc.text(`£${first15Base.toLocaleString()}`, 139, pctY + 4.1, { align: 'right' });
        doc.text(`£${Math.round(Number.isFinite(lowBase) ? lowBase : 0).toLocaleString()} (${lowBaseAge})`, 167, pctY + 4.1, { align: 'right' });
        doc.text('—', 194.5, pctY + 4.1, { align: 'right' });

        // Page 2+ : Yearly P25 / P50 / P75 Flexible Spending & Trigger Breakdown Table
        const gkRowsPerPage = 50;
        const gkTablePages = Math.ceil(gkRows.length / gkRowsPerPage);
        for (let pg = 0; pg < gkTablePages; pg++) {
          doc.addPage();
          curPageNum++;
          renderPageHeader(
            gkTablePages > 1
              ? `Sec. 15a — Flexible Spending Schedule (${pg + 1}/${gkTablePages})`
              : 'Sec. 15a — Flexible Spending & Trigger Schedule',
            curPageNum
          );
          let tY = 22.5;

          // Table Header Bar
          doc.setFillColor(30, 41, 59);
          doc.rect(14, tY, 182, 6.2, 'F');
          doc.setTextColor(255, 255, 255);
          doc.setFontSize(6.6);
          doc.setFont('helvetica', 'bold');
          doc.text('Age (Year)', 16, tY + 4.3);
          doc.text('Baseline', 54, tY + 4.3, { align: 'right' });
          doc.text('P25 Spend', 76, tY + 4.3, { align: 'right' });
          doc.text('P50 Median', 98, tY + 4.3, { align: 'right' });
          doc.text('P75 Spend', 120, tY + 4.3, { align: 'right' });
          doc.text('Cut %', 139, tY + 4.3, { align: 'right' });
          doc.text('Raise %', 157, tY + 4.3, { align: 'right' });
          doc.text('Skip CPI %', 176, tY + 4.3, { align: 'right' });
          doc.text('Floor %', 194, tY + 4.3, { align: 'right' });

          tY += 6.2;
          doc.setFontSize(6.2);
          const slice = gkRows.slice(pg * gkRowsPerPage, (pg + 1) * gkRowsPerPage);
          slice.forEach((r, idx) => {
            if (idx % 2 === 1) {
              doc.setFillColor(slateLight[0], slateLight[1], slateLight[2]);
              doc.rect(14, tY, 182, 4.8, 'F');
            }
            doc.setFont('helvetica', 'bold');
            doc.setTextColor(51, 65, 85);
            doc.text(`Age ${r.age} (${r.year})`, 16, tY + 3.4);

            doc.setFont('helvetica', 'normal');
            doc.text(`£${Math.round(r.baselineRealSpending ?? 0).toLocaleString()}`, 54, tY + 3.4, { align: 'right' });

            doc.setTextColor(180, 83, 9);
            doc.text(`£${Math.round(r.p25RealSpending ?? 0).toLocaleString()}`, 76, tY + 3.4, { align: 'right' });

            doc.setFont('helvetica', 'bold');
            doc.setTextColor(29, 78, 216);
            doc.text(`£${Math.round(r.p50RealSpending ?? 0).toLocaleString()}`, 98, tY + 3.4, { align: 'right' });

            doc.setFont('helvetica', 'normal');
            doc.setTextColor(15, 118, 110);
            doc.text(`£${Math.round(r.p75RealSpending ?? 0).toLocaleString()}`, 120, tY + 3.4, { align: 'right' });

            const cutR = r.cutTriggerRate ?? 0;
            doc.setTextColor(cutR >= 10 ? 190 : cutR >= 5 ? 180 : 100, cutR >= 10 ? 18 : cutR >= 5 ? 83 : 116, cutR >= 10 ? 60 : cutR >= 5 ? 9 : 139);
            doc.text(`${cutR.toFixed(1)}%`, 139, tY + 3.4, { align: 'right' });

            const raiseR = r.prosperityTriggerRate ?? 0;
            doc.setTextColor(raiseR >= 10 ? 22 : 100, raiseR >= 10 ? 101 : 116, raiseR >= 10 ? 52 : 139);
            doc.text(`${raiseR.toFixed(1)}%`, 157, tY + 3.4, { align: 'right' });

            doc.setTextColor(100, 116, 139);
            doc.text(`${(r.inflationSkipRate ?? 0).toFixed(1)}%`, 176, tY + 3.4, { align: 'right' });
            doc.text(`${(r.floorHitRate ?? 0).toFixed(1)}%`, 194, tY + 3.4, { align: 'right' });

            tY += 4.8;
          });
        }

        // Dedicated P50 (Median) Yearly Retirement Budget & Portfolio Schedule right after Trigger Schedule
        const p50RowsPerPage = 50;
        const p50TablePages = Math.ceil(gkRows.length / p50RowsPerPage);
        const p50InfRate = (profile.expectedInflationRate ?? 2.5) / 100;
        for (let pg = 0; pg < p50TablePages; pg++) {
          doc.addPage();
          curPageNum++;
          renderPageHeader(
            p50TablePages > 1
              ? `Sec. 15a — P50 (Median) Schedule (${pg + 1}/${p50TablePages})`
              : 'Sec. 15a — P50 (Median) Yearly Schedule',
            curPageNum
          );
          let p50Y = 21.5;

          doc.setFont('helvetica', 'bold');
          doc.setFontSize(8.8);
          doc.setTextColor(slateDark[0], slateDark[1], slateDark[2]);
          doc.text(
            p50TablePages > 1
              ? `P50 (Median) Yearly Retirement Budget & Portfolio Schedule (Part ${pg + 1} of ${p50TablePages})`
              : 'P50 (Median) Yearly Retirement Budget & Portfolio Schedule',
            14,
            p50Y
          );
          p50Y += 3.8;

          doc.setFont('helvetica', 'italic');
          doc.setFontSize(6.3);
          doc.setTextColor(100, 116, 139);
          doc.text(
            `P50 median spending shown in Today's £ Real (Annual & Monthly) plus projected Nominal £; pot balances deflated to Today's £ Real Terms (${(p50InfRate * 100).toFixed(1)}% CPI).`,
            14,
            p50Y
          );
          p50Y += 3.4;

          // Table Header Bar
          doc.setFillColor(30, 41, 59);
          doc.rect(14, p50Y, 182, 6.0, 'F');
          doc.setTextColor(255, 255, 255);
          doc.setFontSize(6.1);
          doc.setFont('helvetica', 'bold');
          doc.text('Age (Year)', 15.5, p50Y + 4.1);
          doc.text('Target Real', 51, p50Y + 4.1, { align: 'right' });
          doc.text('P50 Real', 70, p50Y + 4.1, { align: 'right' });
          doc.text('P50 / Mo', 85, p50Y + 4.1, { align: 'right' });
          doc.text('Delivery', 102, p50Y + 4.1, { align: 'right' });
          doc.text('P50 Nom.', 122, p50Y + 4.1, { align: 'right' });
          doc.text('P50 Pension', 146, p50Y + 4.1, { align: 'right' });
          doc.text('P50 ISA/Cash', 170, p50Y + 4.1, { align: 'right' });
          doc.text('P50 Total Pot', 194.5, p50Y + 4.1, { align: 'right' });

          p50Y += 6.0;
          doc.setFontSize(5.9);
          const p50Slice = gkRows.slice(pg * p50RowsPerPage, (pg + 1) * p50RowsPerPage);
          p50Slice.forEach((r, idx) => {
            if (idx % 2 === 1) {
              doc.setFillColor(slateLight[0], slateLight[1], slateLight[2]);
              doc.rect(14, p50Y, 182, 4.55, 'F');
            }
            const def = Math.pow(1 + p50InfRate, Math.max(0, r.age - currentAge));
            const targetReal = Math.round(r.baselineRealSpending ?? 0);
            const p50Real = Math.round(r.p50RealSpending ?? 0);
            const p50Mo = Math.round(p50Real / 12);
            const delivPctRow = targetReal > 0 ? (p50Real / targetReal) * 100 : 100;
            const p50Nom = Math.round(p50Real * def);
            const p50PenReal = Math.round((r.p50PensionPot || 0) / Math.max(0.01, def));
            const p50AccReal = Math.round(((r.p50IsaPot || 0) + (r.p50CashGiaPot || 0)) / Math.max(0.01, def));
            const p50TotReal = Math.round((r.p50TotalPot || 0) / Math.max(0.01, def));

            doc.setFont('helvetica', 'bold');
            doc.setTextColor(51, 65, 85);
            doc.text(`Age ${r.age} (${r.year})`, 15.5, p50Y + 3.25);

            doc.setFont('helvetica', 'normal');
            doc.text(`£${targetReal.toLocaleString()}`, 51, p50Y + 3.25, { align: 'right' });

            doc.setFont('helvetica', 'bold');
            doc.setTextColor(29, 78, 216);
            doc.text(`£${p50Real.toLocaleString()}`, 70, p50Y + 3.25, { align: 'right' });

            doc.setFont('helvetica', 'normal');
            doc.setTextColor(51, 65, 85);
            doc.text(`£${p50Mo.toLocaleString()}`, 85, p50Y + 3.25, { align: 'right' });

            doc.setFont('helvetica', 'bold');
            if (delivPctRow >= 98) {
              doc.setTextColor(21, 128, 61);
            } else if (delivPctRow >= 90) {
              doc.setTextColor(29, 78, 216);
            } else if (delivPctRow >= 80) {
              doc.setTextColor(180, 83, 9);
            } else {
              doc.setTextColor(190, 18, 60);
            }
            doc.text(`${delivPctRow.toFixed(1)}%`, 102, p50Y + 3.25, { align: 'right' });

            doc.setFont('helvetica', 'normal');
            doc.setTextColor(100, 116, 139);
            doc.text(`£${p50Nom.toLocaleString()}`, 122, p50Y + 3.25, { align: 'right' });

            doc.setTextColor(51, 65, 85);
            doc.text(`£${p50PenReal.toLocaleString()}`, 146, p50Y + 3.25, { align: 'right' });
            doc.text(`£${p50AccReal.toLocaleString()}`, 170, p50Y + 3.25, { align: 'right' });

            doc.setFont('helvetica', 'bold');
            doc.setTextColor(slateDark[0], slateDark[1], slateDark[2]);
            doc.text(`£${p50TotReal.toLocaleString()}`, 194.5, p50Y + 3.25, { align: 'right' });

            p50Y += 4.55;
          });

          // Summary Row on Final P50 Schedule Page
          if (pg === p50TablePages - 1 && gkRows.length > 0) {
            const avgTargetP50 = Math.round(gkRows.reduce((s, r) => s + (r.baselineRealSpending ?? 0), 0) / gkRows.length);
            const avgP50Real = Math.round(gkRows.reduce((s, r) => s + (r.p50RealSpending ?? 0), 0) / gkRows.length);
            const avgP50Mo = Math.round(avgP50Real / 12);
            const overallDeliv = avgTargetP50 > 0 ? (avgP50Real / avgTargetP50) * 100 : 100;
            const lastR = gkRows[gkRows.length - 1];
            const lastDef = Math.pow(1 + p50InfRate, Math.max(0, lastR.age - currentAge));
            const endPenR = Math.round((lastR.p50PensionPot || 0) / Math.max(0.01, lastDef));
            const endAccR = Math.round(((lastR.p50IsaPot || 0) + (lastR.p50CashGiaPot || 0)) / Math.max(0.01, lastDef));
            const endTotR = Math.round((lastR.p50TotalPot || 0) / Math.max(0.01, lastDef));

            doc.setFillColor(239, 246, 255);
            doc.rect(14, p50Y, 182, 5.8, 'F');
            doc.setDrawColor(147, 197, 253);
            doc.rect(14, p50Y, 182, 5.8, 'D');
            doc.setFont('helvetica', 'bold');
            doc.setFontSize(5.9);
            doc.setTextColor(30, 58, 138);
            doc.text(`AVG / AGE ${lastR.age}`, 15.5, p50Y + 3.9);
            doc.text(`£${avgTargetP50.toLocaleString()}`, 51, p50Y + 3.9, { align: 'right' });
            doc.text(`£${avgP50Real.toLocaleString()}`, 70, p50Y + 3.9, { align: 'right' });
            doc.text(`£${avgP50Mo.toLocaleString()}`, 85, p50Y + 3.9, { align: 'right' });
            doc.text(`${overallDeliv.toFixed(1)}%`, 102, p50Y + 3.9, { align: 'right' });
            doc.text('—', 122, p50Y + 3.9, { align: 'right' });
            doc.text(`£${endPenR.toLocaleString()}`, 146, p50Y + 3.9, { align: 'right' });
            doc.text(`£${endAccR.toLocaleString()}`, 170, p50Y + 3.9, { align: 'right' });
            doc.text(`£${endTotR.toLocaleString()}`, 194.5, p50Y + 3.9, { align: 'right' });
          }
        }

        // Start next section cleanly on a fresh page after Section 15a
        doc.addPage();
        curPageNum++;
        renderPageHeader('Sensitivity Stress Matrix & Survivor Resilience', curPageNum);
        mc3Y = 24;
      }

      // =========================================================================
      // SECTION 15b: SENSITIVITY MATRIX & SURVIVOR STRESS TEST
      // =========================================================================
      const stressPlaybook = computePlanStressPlaybookReport(profile, pots, projections || []);

      if (!(gkRules?.enabled && gkRows.length > 0 && gkSummary)) {
        doc.addPage();
        curPageNum++;
        renderPageHeader('Sensitivity Stress Matrix & Survivor Resilience', curPageNum);
      }
      recordTocPage('s15b');
      let spY = 23;

      doc.setTextColor(slateDark[0], slateDark[1], slateDark[2]);
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(10.5);
      doc.text('15b. Sensitivity & Stress Matrix ("What Breaks This Plan?")', 14, spY);
      spY += 4.5;
      doc.setFont('helvetica', 'italic');
      doc.setFontSize(7.2);
      doc.setTextColor(100, 116, 139);
      const horizonBaselineReal =
        stressPlaybook.sensitivityByAge?.find((t) => t.age === horizonAge)?.baselineRealWealth ??
        stressPlaybook.baselineFinalRealWealth;
      const mainDetFinalRow = projections && projections.length > 0 ? projections[projections.length - 1] : null;
      const mainDetFinalReal = mainDetFinalRow
        ? Math.round((mainDetFinalRow.totalPot || 0) / Math.pow(1 + (profile.expectedInflationRate ?? 2.5) / 100, Math.max(0, mainDetFinalRow.age - currentAge)))
        : horizonBaselineReal;
      const gkGapDelta = mainDetFinalReal - horizonBaselineReal;
      const gkReconcileSuffix =
        stressPlaybook.evaluatedWithoutGuardrails && Math.abs(gkGapDelta) >= 5000
          ? ` (vs £${mainDetFinalReal.toLocaleString()} in main GK-adjusted deterministic run; ${gkGapDelta >= 0 ? '+' : '-'}£${Math.abs(gkGapDelta).toLocaleString()} difference reflects deterministic GK guardrail spending adjustments).`
          : '.';
      const sensSubText = stressPlaybook.evaluatedWithoutGuardrails
        ? `Fixed Full-Target Baseline Real Wealth @ Age ${horizonAge}: £${horizonBaselineReal.toLocaleString()} (Today's £, GK guardrails suspended so negative shocks reflect true capital impact)${gkReconcileSuffix}`
        : `Baseline Final Real Wealth @ Age ${horizonAge}: £${horizonBaselineReal.toLocaleString()} (Today's £). Shown across milestone horizons (Ages 100 / 95 / 90 / 85 / 80).`;
      const sensSubLines = doc.splitTextToSize(sensSubText, 182);
      doc.text(sensSubLines, 14, spY);
      spY += sensSubLines.length * 3.6 + 2;

      const sensitivityTables =
        stressPlaybook.sensitivityByAge && stressPlaybook.sensitivityByAge.length > 0
          ? stressPlaybook.sensitivityByAge
          : [{ age: horizonAge, baselineRealWealth: stressPlaybook.baselineFinalRealWealth, rows: stressPlaybook.sensitivityRows }];

      sensitivityTables.forEach((tbl, tblIdx) => {
        const tableBlockHeight = 5 + 6 + tbl.rows.length * 5.2 + 4;
        if (tblIdx > 0 && spY + tableBlockHeight > 274) {
          doc.addPage();
          curPageNum++;
          renderPageHeader('Sensitivity Stress Matrix (Milestone Horizons)', curPageNum);
          spY = 23;
        }

        // Milestone Subheader
        doc.setTextColor(slateDark[0], slateDark[1], slateDark[2]);
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(8.5);
        doc.text(
          `Horizon: Age ${tbl.age}  —  Baseline Real Wealth: £${tbl.baselineRealWealth.toLocaleString()} (Today's £)`,
          14,
          spY + 3
        );
        spY += 5;

        // Sensitivity Table Header
        const showGkSpendCol = Boolean(stressPlaybook.evaluatedWithoutGuardrails);
        doc.setFillColor(30, 41, 59);
        doc.rect(14, spY, 182, 5.8, 'F');
        doc.setTextColor(255, 255, 255);
        doc.setFontSize(showGkSpendCol ? 6.3 : 6.8);
        doc.setFont('helvetica', 'bold');
        doc.text('Stress Scenario', 16, spY + 4);
        doc.text('Category', showGkSpendCol ? 85 : 92, spY + 4);
        doc.text(`Real £ @ ${tbl.age}`, showGkSpendCol ? 123 : 132, spY + 4, { align: 'right' });
        doc.text('Delta vs Base', showGkSpendCol ? 147 : 158, spY + 4, { align: 'right' });
        if (showGkSpendCol) {
          doc.text('GK Spend', 165, spY + 4, { align: 'right' });
        }
        doc.text('Shortfall', showGkSpendCol ? 180 : 176, spY + 4, { align: 'right' });
        doc.text('Verdict', 194.5, spY + 4, { align: 'right' });
        spY += 5.8;

        doc.setFontSize(showGkSpendCol ? 6.2 : 6.6);
        tbl.rows.forEach((row, idx) => {
          if (idx % 2 === 1) {
            doc.setFillColor(slateLight[0], slateLight[1], slateLight[2]);
            doc.rect(14, spY, 182, 5.2, 'F');
          }
          doc.setFont('helvetica', 'bold');
          doc.setTextColor(51, 65, 85);
          const lblTxt = showGkSpendCol && row.label.length > 41 ? row.label.slice(0, 39) + '..' : row.label;
          doc.text(lblTxt, 16, spY + 3.7);
          doc.setFont('helvetica', 'normal');
          doc.text(row.category, showGkSpendCol ? 85 : 92, spY + 3.7);
          doc.text(`£${row.finalRealWealth.toLocaleString()}`, showGkSpendCol ? 123 : 132, spY + 3.7, { align: 'right' });

          doc.setTextColor(row.deltaRealWealth >= 0 ? 22 : 190, row.deltaRealWealth >= 0 ? 101 : 18, row.deltaRealWealth >= 0 ? 52 : 60);
          doc.text(`${row.deltaRealWealth >= 0 ? '+' : '-'}£${Math.abs(row.deltaRealWealth).toLocaleString()}`, showGkSpendCol ? 147 : 158, spY + 3.7, { align: 'right' });

          if (showGkSpendCol) {
            doc.setTextColor(13, 148, 136);
            doc.text(row.gkDeliveryPct !== undefined ? `${row.gkDeliveryPct.toFixed(1)}%` : '100%', 165, spY + 3.7, { align: 'right' });
          }

          doc.setTextColor(71, 85, 105);
          doc.text(row.firstShortfallAge ? `Age ${row.firstShortfallAge}` : 'None', showGkSpendCol ? 180 : 176, spY + 3.7, { align: 'right' });

          doc.setFont('helvetica', 'bold');
          if (row.status === 'Resilient') doc.setTextColor(22, 101, 52);
          else if (row.status === 'Watch') doc.setTextColor(180, 83, 9);
          else doc.setTextColor(190, 18, 60);
          doc.text(row.status, 194.5, spY + 3.7, { align: 'right' });
          spY += 5.2;
        });
        spY += 5;
      });

      // Survivor / First-Death Stress Test (Couple Mode)
      if (stressPlaybook.survivorScenarios.length > 0) {
        const survivorBlockH = 26 + stressPlaybook.survivorScenarios.length * 10.5 + 16;
        if (spY + survivorBlockH > 274) {
          doc.addPage();
          curPageNum++;
          renderPageHeader('Survivor / First-Death Resilience Test', curPageNum);
          spY = 23;
        } else {
          spY += 5;
        }
        doc.setTextColor(slateDark[0], slateDark[1], slateDark[2]);
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(10);
        doc.text('Survivor / First-Death Stress Test ("The Widow\'s Tax Trap")', 14, spY);
        spY += 4.3;
        doc.setFont('helvetica', 'italic');
        doc.setFontSize(6.6);
        doc.setTextColor(100, 116, 139);
        const survSubLines: string[] = doc.splitTextToSize(
          'Models 100% couple spending until death age, then tests 75% & 85% survivor spending on a single £12,570 Personal Allowance, losing deceased State Pension, 50% DB pension & deceased fixed income/PIP. Applies UK HMRC Age-75 rule (Pre-75 inherited DC = 0% income tax FAD; Post-75 = taxable at marginal rate).',
          182
        );
        doc.text(survSubLines, 14, spY);
        spY += survSubLines.length * 3.1 + 2;

        // Structured Survivor Table Header
        doc.setFillColor(30, 41, 59);
        doc.rect(14, spY, 182, 6.2, 'F');
        doc.setTextColor(255, 255, 255);
        doc.setFontSize(6.0);
        doc.setFont('helvetica', 'bold');
        doc.text('First-Death Scenario & HMRC Rule', 15.5, spY + 4.1);
        doc.text('Lost Income / yr', 92, spY + 4.1, { align: 'right' });
        doc.text('Tax Impact', 117, spY + 4.1, { align: 'right' });
        doc.text('Real @ 75% Spend', 145, spY + 4.1, { align: 'right' });
        doc.text('Real @ 85% Spend', 172, spY + 4.1, { align: 'right' });
        doc.text('Verdict', 194.5, spY + 4.1, { align: 'right' });
        spY += 6.2;

        stressPlaybook.survivorScenarios.forEach((sc, idx) => {
          const isOk75 = sc.isSolvent;
          const isOk85 = sc.isSolvent85 ?? sc.isSolvent;
          const rowH = 9.5;
          if (idx % 2 === 1) {
            doc.setFillColor(248, 250, 252);
            doc.rect(14, spY, 182, rowH, 'F');
          }
          doc.setDrawColor(226, 232, 240);
          doc.line(14, spY + rowH, 196, spY + rowH);

          doc.setFont('helvetica', 'bold');
          doc.setFontSize(6.4);
          doc.setTextColor(30, 41, 59);
          const cleanLabel = sc.label.length > 42 ? `${sc.label.slice(0, 40)}..` : sc.label;
          doc.text(cleanLabel, 15.5, spY + 3.8);

          doc.setFont('helvetica', 'normal');
          doc.setFontSize(5.7);
          doc.setTextColor(100, 116, 139);
          doc.text(
            `${sc.pensionTaxRuleLabel || 'UK HMRC Rule'}  |  Survivor: ${sc.survivorName}`,
            15.5,
            spY + 7.6
          );

          // Lost Income / yr
          doc.setFont('helvetica', 'bold');
          doc.setFontSize(6.3);
          doc.setTextColor(190, 18, 60);
          doc.text(`-£${sc.lostGuaranteedIncomeAnnual.toLocaleString()}`, 92, spY + 3.8, { align: 'right' });
          doc.setFont('helvetica', 'normal');
          doc.setFontSize(5.3);
          doc.setTextColor(100, 116, 139);
          const lostSub = (sc.lostIncomeBreakdown || '').length > 22
            ? `${(sc.lostIncomeBreakdown || '').slice(0, 20)}..`
            : (sc.lostIncomeBreakdown || '');
          doc.text(lostSub, 92, spY + 7.6, { align: 'right' });

          // Tax Impact (Peak marginal rate + real delta vs couple)
          const peakR = sc.peakMarginalRatePct ?? 20;
          const tDelta = sc.lifetimeTaxDeltaReal ?? 0;
          doc.setFont('helvetica', 'bold');
          doc.setFontSize(6.3);
          doc.setTextColor(peakR >= 40 ? 190 : 51, peakR >= 40 ? 18 : 65, peakR >= 40 ? 60 : 85);
          doc.text(`Peak ${peakR}%`, 117, spY + 3.8, { align: 'right' });
          doc.setFont('helvetica', 'normal');
          doc.setFontSize(5.5);
          doc.setTextColor(tDelta > 5000 ? 180 : 15, tDelta > 5000 ? 83 : 118, tDelta > 5000 ? 9 : 110);
          doc.text(`${tDelta >= 0 ? '+' : '-'}£${Math.abs(Math.round(tDelta)).toLocaleString()} real`, 117, spY + 7.6, { align: 'right' });

          // Final Real @ 75% Spend
          doc.setFont('helvetica', 'bold');
          doc.setFontSize(6.4);
          doc.setTextColor(isOk75 ? 21 : 190, isOk75 ? 128 : 18, isOk75 ? 61 : 60);
          doc.text(
            isOk75 ? `£${sc.finalRealWealth.toLocaleString()}` : `Short @ ${sc.firstShortfallAge}`,
            145,
            spY + 5.6,
            { align: 'right' }
          );

          // Final Real @ 85% Spend
          doc.setFont('helvetica', 'bold');
          doc.setFontSize(6.4);
          doc.setTextColor(isOk85 ? 21 : 180, isOk85 ? 128 : 83, isOk85 ? 61 : 9);
          doc.text(
            isOk85
              ? `£${(sc.finalRealWealth85 ?? sc.finalRealWealth).toLocaleString()}`
              : `Short @ ${sc.firstShortfallAge85}`,
            172,
            spY + 5.6,
            { align: 'right' }
          );

          // Verdict
          doc.setFont('helvetica', 'bold');
          doc.setFontSize(6.2);
          if (isOk75 && isOk85) {
            doc.setTextColor(21, 128, 61);
            doc.text('RESILIENT', 194.5, spY + 5.6, { align: 'right' });
          } else if (isOk75) {
            doc.setTextColor(180, 83, 9);
            doc.text('WATCH (85%)', 194.5, spY + 5.6, { align: 'right' });
          } else {
            doc.setTextColor(190, 18, 60);
            doc.text('AT RISK', 194.5, spY + 5.6, { align: 'right' });
          }
          spY += rowH;
        });

        // UK Spouse Transfer (ISA APS) & Second-Death IHT Callout
        spY += 3;
        const spouseNoteStr =
          'UK Spousal Transfer & Estate Rules: Inter-spousal transfers are 100% IHT-exempt on first death, and ISA balances pass tax-free via Additional Permitted Subscription (APS). Unused Nil-Rate Band transfers to the survivor (£650,000 combined NRB on second death; £350,000 combined RNRB applies only where a main residence passes to direct descendants).';
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(6.0);
        const spouseNoteLines: string[] = doc.splitTextToSize(spouseNoteStr, 176);
        const spouseBoxH = spouseNoteLines.length * 3.0 + 4.5;
        doc.setFillColor(248, 250, 252);
        doc.setDrawColor(203, 213, 225);
        doc.roundedRect(14, spY, 182, spouseBoxH, 2, 2, 'FD');
        doc.setTextColor(71, 85, 105);
        doc.text(spouseNoteLines, 17, spY + 3.6);
        spY += spouseBoxH + 3;
      }

      // =========================================================================
      // SECTION 15c: LIQUIDITY & CRASH RUNWAY + CHRONOLOGICAL ACTION PLAYBOOK
      // =========================================================================
      doc.addPage();
      curPageNum++;
      renderPageHeader('Sec. 15c — Liquidity Runway & Action Playbook', curPageNum);
      recordTocPage('s15c');
      let rwY = 23;

      doc.setTextColor(slateDark[0], slateDark[1], slateDark[2]);
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(10.5);
      doc.text('15c. Liquidity & Crash Runway (Low-Risk Reserves vs Annual Cash Need)', 14, rwY);
      rwY += 4.5;
      doc.setFont('helvetica', 'italic');
      doc.setFontSize(7);
      doc.setTextColor(100, 116, 139);
      doc.text(
        `Min Full Runway: ${stressPlaybook.minRunwayYears}y @ Age ${stressPlaybook.minRunwayAge} | Min Essential Runway: ${stressPlaybook.minEssentialRunwayYears >= 25 ? '25+y (Covered)' : `${stressPlaybook.minEssentialRunwayYears}y`} @ Age ${stressPlaybook.minEssentialRunwayAge} (Essential Floor: £${stressPlaybook.essentialFloorReal.toLocaleString()}/yr Real).`,
        14,
        rwY
      );
      rwY += 4.5;

      if (profile.protectedCashBuffer?.enabled && (profile.protectedCashBuffer.ranges || []).length > 0) {
        const retiredResRows = (projections || []).filter((p) => p.isRetired);
        let checkedResYrs = 0;
        let strictPassYrs = 0;
        let minStrictNomHeadroom = Infinity;
        let minStrictRealHeadroom = Infinity;
        let minStrictAge = targetAge;
        let minZeroVolRealHeadroom = Infinity;
        const cpiResDec = (profile.expectedInflationRate ?? 2.5) / 100;

        for (const r of retiredResRows) {
          const defl = Math.pow(1 + cpiResDec, Math.max(0, r.age - currentAge));
          const reqNom = getProtectedCashBufferForAge(profile, r.age, defl);
          if (reqNom <= 0) continue;
          checkedResYrs++;
          const bankCashNom = r.cashSavingsPot ?? 0;
          const strictNomDelta = bankCashNom - reqNom;
          const strictRealDelta = strictNomDelta / Math.max(1, defl);
          if (strictNomDelta >= -1) strictPassYrs++;
          if (strictRealDelta < minStrictRealHeadroom) {
            minStrictRealHeadroom = strictRealDelta;
            minStrictNomHeadroom = strictNomDelta;
            minStrictAge = r.age;
          }
          const zeroVolNom = bankCashNom + (r.cashIsaPot ?? 0) + (r.premiumBondsPot ?? 0);
          const zeroVolRealDelta = (zeroVolNom - reqNom) / Math.max(1, defl);
          if (zeroVolRealDelta < minZeroVolRealHeadroom) minZeroVolRealHeadroom = zeroVolRealDelta;
        }

        if (checkedResYrs > 0) {
          const strictAllPass = strictPassYrs === checkedResYrs;
          const minRealDisp = Math.round(minStrictRealHeadroom === Infinity ? 0 : minStrictRealHeadroom);
          const minNomDisp = Math.round(minStrictNomHeadroom === Infinity ? 0 : minStrictNomHeadroom);
          const minZvDisp = Math.round(minZeroVolRealHeadroom === Infinity ? 0 : minZeroVolRealHeadroom);
          doc.setFillColor(strictAllPass ? 240 : 254, strictAllPass ? 253 : 243, strictAllPass ? 244 : 199);
          doc.setDrawColor(strictAllPass ? 16 : 245, strictAllPass ? 185 : 158, strictAllPass ? 129 : 11);
          doc.roundedRect(14, rwY, 182, 10.5, 1.5, 1.5, 'FD');
          doc.setFont('helvetica', 'bold');
          doc.setFontSize(6.1);
          doc.setTextColor(strictAllPass ? 6 : 146, strictAllPass ? 95 : 64, strictAllPass ? 70 : 14);
          doc.text(
            `Strict Bank Cash Reserve Audit (${strictPassYrs}/${checkedResYrs} retired yrs >= CPI floor; Excl. GIA Equities, ISAs & Gilts): Min Headroom ${minRealDisp >= 0 ? '+' : '-'}£${Math.abs(minRealDisp).toLocaleString()} Real (${minNomDisp >= 0 ? '+' : '-'}£${Math.abs(minNomDisp).toLocaleString()} Nom. @ Age ${minStrictAge})`,
            17,
            rwY + 4.0
          );
          doc.setFont('helvetica', 'normal');
          doc.setFontSize(5.7);
          doc.setTextColor(51, 65, 85);
          doc.text(
            `Zero-Volatility Sovereign/Bank Tier (Bank Cash + Cash ISA + NS&I Premium Bonds): Min Real Headroom ${minZvDisp >= 0 ? '+' : '-'}£${Math.abs(minZvDisp).toLocaleString()} Today's £. See CSV & Excel 'Reserve & Wrapper Audit' tab for annual ledger.`,
            17,
            rwY + 8.0
          );
          rwY += 12.2;
        }
      }

      if (stressPlaybook.recommendedBufferTopUp > 0) {
        const bufText = `3-Year Cash/Gilt Crash Buffer Recommendation: Retirement-start low-risk runway is below 2.5 years. Consider shifting approx. £${stressPlaybook.recommendedBufferTopUp.toLocaleString()} from equities (e.g. S&S ISA) into a Cash ISA, short-dated UK Gilt ladder, or Premium Bonds before Age ${targetAge} to establish a full 3-year sequence-risk buffer.`;
        const bufLines = doc.splitTextToSize(bufText, 174);
        const bufH = bufLines.length * 3.5 + 4.5;
        doc.setFillColor(254, 243, 199);
        doc.setDrawColor(245, 158, 11);
        doc.roundedRect(14, rwY, 182, bufH, 2, 2, 'FD');
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(6.6);
        doc.setTextColor(146, 64, 14);
        doc.text(bufLines, 17, rwY + 4);
        rwY += bufH + 3;
      }

      // Runway Table Header
      doc.setFillColor(30, 41, 59);
      doc.rect(14, rwY, 182, 5.8, 'F');
      doc.setTextColor(255, 255, 255);
      doc.setFontSize(6.0);
      doc.setFont('helvetica', 'bold');
      doc.text('Age (Year)', 15.5, rwY + 4);
      doc.text('Cash Sav.', 50, rwY + 4, { align: 'right' });
      doc.text('Prem. Bonds', 70, rwY + 4, { align: 'right' });
      doc.text('Cash ISA', 88, rwY + 4, { align: 'right' });
      doc.text('Gilts', 105, rwY + 4, { align: 'right' });
      doc.text('Total Liquid', 126, rwY + 4, { align: 'right' });
      doc.text('Cash Need', 147, rwY + 4, { align: 'right' });
      doc.text('Full Runway', 173, rwY + 4, { align: 'right' });
      doc.text('Essential', 194.5, rwY + 4, { align: 'right' });
      rwY += 5.8;

      doc.setFontSize(5.9);
      stressPlaybook.liquidityRunway.forEach((row, idx) => {
        if (idx % 2 === 1) {
          doc.setFillColor(slateLight[0], slateLight[1], slateLight[2]);
          doc.rect(14, rwY, 182, 5, 'F');
        }
        doc.setFont('helvetica', 'bold');
        doc.setTextColor(51, 65, 85);
        doc.text(`Age ${row.age} (${row.year})`, 15.5, rwY + 3.6);
        doc.setFont('helvetica', 'normal');
        doc.text(`£${row.cashSavings.toLocaleString()}`, 50, rwY + 3.6, { align: 'right' });
        doc.setTextColor(22, 101, 52);
        doc.text(`£${row.premiumBonds.toLocaleString()}`, 70, rwY + 3.6, { align: 'right' });
        doc.setTextColor(51, 65, 85);
        doc.text(`£${row.cashIsa.toLocaleString()}`, 88, rwY + 3.6, { align: 'right' });
        doc.text(`£${row.giltLadder.toLocaleString()}`, 105, rwY + 3.6, { align: 'right' });
        doc.setFont('helvetica', 'bold');
        doc.text(`£${row.totalLowRiskLiquid.toLocaleString()}`, 126, rwY + 3.6, { align: 'right' });
        doc.setFont('helvetica', 'normal');
        doc.text(`£${row.totalAnnualCashNeed.toLocaleString()}`, 147, rwY + 3.6, { align: 'right' });

        doc.setFont('helvetica', 'bold');
        if (row.status === 'Strong') doc.setTextColor(22, 101, 52);
        else if (row.status === 'Adequate') doc.setTextColor(180, 83, 9);
        else doc.setTextColor(190, 18, 60);
        doc.text(`${row.runwayYears}y (${row.status})`, 173, rwY + 3.6, { align: 'right' });

        if (row.essentialStatus === 'Strong') doc.setTextColor(22, 101, 52);
        else if (row.essentialStatus === 'Adequate') doc.setTextColor(180, 83, 9);
        else doc.setTextColor(190, 18, 60);
        const essLabel = row.essentialCoveredByGuaranteed
          ? 'Covered'
          : `${row.essentialRunwayYears >= 25 ? '25+' : row.essentialRunwayYears}y`;
        doc.text(essLabel, 194.5, rwY + 3.6, { align: 'right' });
        rwY += 5;
      });
      doc.setFont('helvetica', 'italic');
      doc.setFontSize(5.4);
      doc.setTextColor(100, 116, 139);
      doc.text('* Total Liquid strictly sums low-risk reserves (Bank Cash Savings + NS&I Premium Bonds + Cash ISA + Unmatured UK Gilts); S&S Equity ISAs & GIA Equities are excluded.', 14, rwY + 2.8);
      rwY += 3.5;

      // Essential Floor Crash Breakdown Sub-Table
      const runwayRowDetails = stressPlaybook.liquidityRunway.map((row) => {
        const projRow = (projections || []).find((p) => p.age === row.age);
        const reviewablePipInc = Math.round(projRow?.taxFreeFixedIncomeReceived || 0);
        const statutoryInc = projRow
          ? Math.round(
              (projRow.statePensionReceived || 0) +
                (projRow.dbPensionIncomeReceived || 0) +
                (projRow.annuityIncomeReceived || 0) +
                (projRow.taxableFixedIncomeReceived || 0)
            )
          : Math.max(0, row.guaranteedIncome - reviewablePipInc);
        const statOnlyCashNeed = Math.max(0, row.essentialTargetNominal - statutoryInc);
        return { row, statutoryInc, reviewablePipInc, statOnlyCashNeed };
      });
      const hasReviewablePipInRunway = runwayRowDetails.some((d) => d.reviewablePipInc > 0);

      rwY += 6;
      const essBlockH = 12 + runwayRowDetails.length * 4.8 + (hasReviewablePipInRunway ? 8 : 0);
      if (rwY + essBlockH > 274) {
        doc.addPage();
        curPageNum++;
        renderPageHeader('Liquidity Crash Runway — Essential Floor Breakdown', curPageNum);
        rwY = 23;
      }
      doc.setTextColor(slateDark[0], slateDark[1], slateDark[2]);
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(9.0);
      doc.text(
        hasReviewablePipInRunway
          ? `Essential Floor Crash Breakdown (Floor: £${stressPlaybook.essentialFloorReal.toLocaleString()}/yr Today's £; Statutory vs Reviewable PIP)`
          : `Essential Floor Crash Breakdown (Base Essential Floor: £${stressPlaybook.essentialFloorReal.toLocaleString()}/yr Today's £, Net of Statutory Income)`,
        14,
        rwY
      );
      rwY += 4.2;

      doc.setFillColor(30, 41, 59);
      doc.rect(14, rwY, 182, 5.6, 'F');
      doc.setTextColor(255, 255, 255);
      doc.setFont('helvetica', 'bold');
      if (hasReviewablePipInRunway) {
        doc.setFontSize(6.0);
        doc.text('Age (Year)', 15.5, rwY + 3.9);
        doc.text('Total Liquid', 59, rwY + 3.9, { align: 'right' });
        doc.text('Essential Floor', 84, rwY + 3.9, { align: 'right' });
        doc.text('Statutory Inc.', 109, rwY + 3.9, { align: 'right' });
        doc.text('Reviewable (PIP)', 137, rwY + 3.9, { align: 'right' });
        doc.text('Net Ess. Draw', 164, rwY + 3.9, { align: 'right' });
        doc.text('Ess. Runway', 194.5, rwY + 3.9, { align: 'right' });
      } else {
        doc.setFontSize(6.5);
        doc.text('Age (Year)', 16, rwY + 3.9);
        doc.text('Total Liquid', 66, rwY + 3.9, { align: 'right' });
        doc.text('Essential Floor', 100, rwY + 3.9, { align: 'right' });
        doc.text('Statutory Inc.', 134, rwY + 3.9, { align: 'right' });
        doc.text('Net Ess. Draw', 166, rwY + 3.9, { align: 'right' });
        doc.text('Ess. Runway', 194, rwY + 3.9, { align: 'right' });
      }
      rwY += 5.6;

      doc.setFontSize(hasReviewablePipInRunway ? 5.9 : 6.2);
      runwayRowDetails.forEach(({ row, statutoryInc, reviewablePipInc }, idx) => {
        if (idx % 2 === 1) {
          doc.setFillColor(slateLight[0], slateLight[1], slateLight[2]);
          doc.rect(14, rwY, 182, 4.8, 'F');
        }
        doc.setFont('helvetica', 'bold');
        doc.setTextColor(51, 65, 85);
        if (hasReviewablePipInRunway) {
          doc.text(`Age ${row.age} (${row.year})`, 15.5, rwY + 3.4);
          doc.setFont('helvetica', 'normal');
          doc.text(`£${row.totalLowRiskLiquid.toLocaleString()}`, 59, rwY + 3.4, { align: 'right' });
          doc.text(`£${row.essentialTargetNominal.toLocaleString()}`, 84, rwY + 3.4, { align: 'right' });
          doc.setTextColor(22, 101, 52);
          doc.text(`£${statutoryInc.toLocaleString()}`, 109, rwY + 3.4, { align: 'right' });
          doc.setTextColor(180, 83, 9);
          doc.text(`£${reviewablePipInc.toLocaleString()}`, 137, rwY + 3.4, { align: 'right' });
          doc.setTextColor(51, 65, 85);
          doc.text(`£${row.essentialCashNeed.toLocaleString()}`, 164, rwY + 3.4, { align: 'right' });
        } else {
          doc.text(`Age ${row.age} (${row.year})`, 16, rwY + 3.4);
          doc.setFont('helvetica', 'normal');
          doc.text(`£${row.totalLowRiskLiquid.toLocaleString()}`, 66, rwY + 3.4, { align: 'right' });
          doc.text(`£${row.essentialTargetNominal.toLocaleString()}`, 100, rwY + 3.4, { align: 'right' });
          doc.setTextColor(22, 101, 52);
          doc.text(`£${statutoryInc.toLocaleString()}`, 134, rwY + 3.4, { align: 'right' });
          doc.setTextColor(51, 65, 85);
          doc.text(`£${row.essentialCashNeed.toLocaleString()}`, 166, rwY + 3.4, { align: 'right' });
        }

        doc.setFont('helvetica', 'bold');
        if (row.essentialStatus === 'Strong') doc.setTextColor(22, 101, 52);
        else if (row.essentialStatus === 'Adequate') doc.setTextColor(180, 83, 9);
        else doc.setTextColor(190, 18, 60);
        const essDetailLbl = row.essentialCoveredByGuaranteed
          ? 'Covered'
          : `${row.essentialRunwayYears >= 25 ? '25+' : row.essentialRunwayYears}y (${row.essentialStatus})`;
        doc.text(essDetailLbl, hasReviewablePipInRunway ? 194.5 : 194, rwY + 3.4, { align: 'right' });
        rwY += 4.8;
      });
      if (hasReviewablePipInRunway) {
        const statOnlyCoveredCount = runwayRowDetails.filter((d) => d.statOnlyCashNeed <= 1).length;
        const inclPipCoveredCount = runwayRowDetails.filter((d) => d.row.essentialCoveredByGuaranteed).length;
        doc.setFont('helvetica', 'italic');
        doc.setFontSize(5.4);
        doc.setTextColor(100, 116, 139);
        const essFootLines: string[] = doc.splitTextToSize(
          `* Statutory Inc. (State Pension + DB + Annuity + Contractual) is separated from Reviewable (PIP) benefits (subject to DWP reassessment). Essential floor covered strictly by Statutory-only income in ${statOnlyCoveredCount}/${runwayRowDetails.length} yrs vs Incl.-PIP coverage in ${inclPipCoveredCount}/${runwayRowDetails.length} yrs; Net Ess. Draw reflects combined inflows.`,
          182
        );
        doc.text(essFootLines, 14, rwY + 2.8);
        rwY += essFootLines.length * 2.8 + 1.2;
      }

      // Automated Engineering Self-Audit Assertions & External Verification Report (PASS / WARN / FAIL / EXTERNAL — FIX-20..26)
      const auditAssertions = pdfValidationReport.assertions;
      const extChecksPdf = pdfValidationReport.externalChecks;
      const auditCheckColW = 59;
      const auditDetailColW = 94;
      doc.setFontSize(5.7);
      const preparedAuditRows = auditAssertions.map((a) => {
        doc.setFont('helvetica', 'bold');
        const checkLines: string[] = doc.splitTextToSize(a.check || '', auditCheckColW);
        doc.setFont('helvetica', 'normal');
        const detailLines: string[] = doc.splitTextToSize(a.detail || '', auditDetailColW);
        const rowH = Math.max(4.9, Math.max(1, checkLines.length, detailLines.length) * 2.65 + 2.2);
        return { a, checkLines, detailLines, rowH };
      });
      const preparedExtRows = extChecksPdf.map((ext) => {
        doc.setFont('helvetica', 'bold');
        const areaLines: string[] = doc.splitTextToSize(ext.area || '', auditCheckColW);
        doc.setFont('helvetica', 'normal');
        const reqLines: string[] = doc.splitTextToSize(ext.requirement || '', auditDetailColW);
        const rowH = Math.max(4.8, Math.max(1, areaLines.length, reqLines.length) * 2.65 + 2.1);
        return { ext, areaLines, reqLines, rowH };
      });
      const auditBlockH =
        16 +
        preparedAuditRows.reduce((s, r) => s + r.rowH, 0) +
        (preparedExtRows.length > 0 ? 4 + preparedExtRows.reduce((s, r) => s + r.rowH, 0) : 0);
      rwY += 6;
      if (rwY + Math.min(auditBlockH, 90) > 274 || (rwY > 40 && rwY + auditBlockH > 274)) {
        doc.addPage();
        curPageNum++;
        renderPageHeader('Model Validation & Protected-Reserve Audit', curPageNum);
        rwY = 23;
      }
      const passCnt = pdfValidationReport.passedCount;
      const failCnt = pdfValidationReport.failedCount;
      doc.setTextColor(slateDark[0], slateDark[1], slateDark[2]);
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(8.8);
      doc.text(`Model Validation Report (${passCnt}/${auditAssertions.length} PASS${failCnt > 0 ? `, ${failCnt} FAIL` : ''} | ${pdfValidationReport.untestedExternalCount} External Check(s) | ${pdfValidationReport.engineVersion} · ${pdfValidationReport.assumptionHash})`, 14, rwY);
      rwY += 4.2;

      const renderAuditTableHeader = () => {
        doc.setFillColor(30, 41, 59);
        doc.rect(14, rwY, 182, 5.4, 'F');
        doc.setTextColor(255, 255, 255);
        doc.setFontSize(6.2);
        doc.setFont('helvetica', 'bold');
        doc.text('ID', 16, rwY + 3.7);
        doc.text('Assertion / External Requirement', 24, rwY + 3.7);
        doc.text('Status', 85, rwY + 3.7);
        doc.text('Verification Evidence / Required Action', 100, rwY + 3.7);
        rwY += 5.4;
      };
      renderAuditTableHeader();

      doc.setFontSize(5.7);
      preparedAuditRows.forEach(({ a, checkLines, detailLines, rowH }, idx) => {
        if (rwY + rowH > 274) {
          doc.addPage();
          curPageNum++;
          renderPageHeader('Model Validation & Protected-Reserve Audit (cont.)', curPageNum);
          rwY = 23;
          renderAuditTableHeader();
          doc.setFontSize(5.7);
        }
        if (idx % 2 === 1) {
          doc.setFillColor(slateLight[0], slateLight[1], slateLight[2]);
          doc.rect(14, rwY, 182, rowH, 'F');
        }
        doc.setFont('helvetica', 'bold');
        doc.setTextColor(71, 85, 105);
        doc.text(a.id, 16, rwY + 3.4);
        doc.setTextColor(30, 41, 59);
        doc.text(checkLines, 24, rwY + 3.4);
        if (a.status === 'PASS') doc.setTextColor(22, 101, 52);
        else if (a.status === 'WARN') doc.setTextColor(180, 83, 9);
        else doc.setTextColor(190, 18, 60);
        doc.text(a.status, 85, rwY + 3.4);
        doc.setFont('helvetica', 'normal');
        doc.setTextColor(51, 65, 85);
        doc.text(detailLines, 100, rwY + 3.4);
        rwY += rowH;
      });

      if (preparedExtRows.length > 0) {
        preparedExtRows.forEach(({ ext, areaLines, reqLines, rowH }, idx) => {
          if (rwY + rowH > 274) {
            doc.addPage();
            curPageNum++;
            renderPageHeader('Model Validation & Protected-Reserve Audit (cont.)', curPageNum);
            rwY = 23;
            renderAuditTableHeader();
            doc.setFontSize(5.7);
          }
          doc.setFillColor(idx % 2 === 0 ? 255 : 254, idx % 2 === 0 ? 251 : 243, idx % 2 === 0 ? 235 : 199);
          doc.rect(14, rwY, 182, rowH, 'F');
          doc.setFont('helvetica', 'bold');
          doc.setTextColor(146, 64, 14);
          doc.text(ext.id, 16, rwY + 3.4);
          doc.text(areaLines, 24, rwY + 3.4);
          doc.text(ext.status === 'MODEL_SUPPORTED' ? 'CUSTOM SET' : 'EXTERNAL', 85, rwY + 3.4);
          doc.setFont('helvetica', 'normal');
          doc.setTextColor(120, 53, 15);
          doc.text(reqLines, 100, rwY + 3.4);
          rwY += rowH;
        });
      }

      // Chronological Action Playbook Table (below runway, or new page if needed)
      rwY += 7;
      if (rwY > 195) {
        doc.addPage();
        curPageNum++;
        renderPageHeader('Chronological Action Playbook & Tax-Year Checklist', curPageNum);
        rwY = 23;
      }

      doc.setTextColor(slateDark[0], slateDark[1], slateDark[2]);
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(10);
      doc.text('Chronological UK Tax-Year Action Playbook', 14, rwY);
      rwY += 5;

      const renderPlaybookHeader = () => {
        doc.setFillColor(30, 41, 59);
        doc.rect(14, rwY, 182, 5.8, 'F');
        doc.setTextColor(255, 255, 255);
        doc.setFontSize(6.6);
        doc.setFont('helvetica', 'bold');
        doc.text('Year (Tax Yr)', 16, rwY + 4);
        doc.text('Age / Owner', 41, rwY + 4);
        doc.text('Action Item', 67, rwY + 4);
        doc.text('Amount', 142, rwY + 4, { align: 'right' });
        doc.text('Key Note', 145, rwY + 4);
        rwY += 5.8;
      };
      renderPlaybookHeader();

      doc.setFontSize(6.0);
      stressPlaybook.playbookItems.forEach((item, idx) => {
        doc.setFont('helvetica', 'bold');
        const actLines = doc.splitTextToSize(item.action, 56);
        doc.setFont('helvetica', 'normal');
        const noteLines = doc.splitTextToSize(item.notes, 49);
        const lineCount = Math.max(1, actLines.length, noteLines.length);
        const rowH = Math.max(5.2, lineCount * 2.9 + 2.3);

        if (rwY + rowH > 274) {
          doc.addPage();
          curPageNum++;
          renderPageHeader('Chronological Action Playbook (Continued)', curPageNum);
          rwY = 23;
          renderPlaybookHeader();
          doc.setFontSize(6.0);
        }
        if (idx % 2 === 1) {
          doc.setFillColor(slateLight[0], slateLight[1], slateLight[2]);
          doc.rect(14, rwY, 182, rowH, 'F');
        }
        doc.setFont('helvetica', 'bold');
        doc.setTextColor(51, 65, 85);
        doc.text(`${item.year} (${item.ukTaxYear})`, 16, rwY + 3.4);
        doc.setFont('helvetica', 'normal');
        doc.text(`${item.ageLabel} • ${item.owner.slice(0, 8)}`, 41, rwY + 3.4);
        doc.setFont('helvetica', 'bold');
        doc.text(actLines, 67, rwY + 3.4);
        doc.setTextColor(22, 101, 52);
        doc.text(item.amountLabel, 142, rwY + 3.4, { align: 'right' });
        doc.setFont('helvetica', 'normal');
        doc.setTextColor(71, 85, 105);
        doc.text(noteLines, 145, rwY + 3.4);
        rwY += rowH;
      });

      // Start Section 16 (IHT) cleanly on a fresh page after Section 15c
      doc.addPage();
      curPageNum++;
      renderPageHeader('Inheritance Tax (IHT) & Estate Planning Analysis', curPageNum);
      mc3Y = 24;

      // =========================================================================
      // SECTION 9: INHERITANCE TAX (IHT) & ESTATE PLANNING ANALYSIS
      // =========================================================================
      doc.setTextColor(slateDark[0], slateDark[1], slateDark[2]);
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(10.5);
      recordTocPage('s16');
      doc.text('Inheritance Tax (IHT) & Estate Planning Analysis (Nominal £)', 14, mc3Y);

      mc3Y += 5;
      const ihtSettings = profile.ihtSettings || {
        primaryResidenceValue: 450000,
        annualPropertyGrowthPercent: 3.0,
        otherTaxableAssets: 50000,
        includePensionsInEstate: true,
        passMainResidenceToDescendants: true,
        annualGiftingStrategy: 0,
        annualGiftingEnabled: false,
      };

      // Build Property Upsize / Downsize summary for Section 16 transparency
      const propAdjParts: string[] = [];
      const dsPlanIht = profile.propertyDownsizePlan;
      if (dsPlanIht?.enabled) {
        propAdjParts.push(
          `Right-Size @ Age ${dsPlanIht.downsizeAge}: New Home £${Math.round(dsPlanIht.targetNewPropertyCostToday || 0).toLocaleString()} (Today's £, ${dsPlanIht.sellingCostsPercent ?? 1.5}% selling fee${dsPlanIht.stampDutySecondHomeSurcharge ? ', +5% SDLT' : ''})`
        );
      }
      const propEventRegex = /\b(house|home|property|upsize|downsize|right.?size|extension|loft|annexe|flat|cottage|bungalow)\b/i;
      const ihtInfPct = profile.expectedInflationRate ?? 2.5;
      for (const ev of profile.decumulationLifeEvents || []) {
        if (ev.enabled === false || !propEventRegex.test(ev.name || '')) continue;
        if (dsPlanIht?.enabled && ev.age === dsPlanIht.downsizeAge && ev.type === 'income') continue;
        const yrsToEv = Math.max(0, ev.age - (profile.currentAge || 35));
        const nomAtEv = Math.round((ev.amount || 0) * (ev.inflationLinked ? Math.pow(1 + ihtInfPct / 100, yrsToEv) : 1));
        const isPropUpsize = (ev.type as string) === 'expense' || (ev.type as string) === 'outflow';
        const sign = isPropUpsize ? '+' : '-';
        const cpiNote = ev.inflationLinked ? ` -> ${sign}£${nomAtEv.toLocaleString()} nom. at Age ${ev.age}` : '';
        propAdjParts.push(`${isPropUpsize ? 'Upsize' : 'Downsize'} @ Age ${ev.age}: ${sign}£${Math.round(ev.amount || 0).toLocaleString()} (Today's £${cpiNote})`);
      }
      const propAdjSummary = propAdjParts.length > 0
        ? propAdjParts.join(' | ')
        : `None (Compounds at ${ihtSettings.annualPropertyGrowthPercent ?? 3.0}% p.a.)`;

      // IHT Parameters Callout Box
      doc.setFillColor(248, 250, 252);
      doc.roundedRect(14, mc3Y, 182, 29.5, 3, 3, 'F');
      doc.setDrawColor(226, 232, 240);
      doc.roundedRect(14, mc3Y, 182, 29.5, 3, 3, 'D');

      doc.setFont('helvetica', 'bold');
      doc.setFontSize(7.8);
      doc.setTextColor(51, 65, 85);

      doc.text('Main Home Valuation:', 18, mc3Y + 5.8);
      doc.setFont('helvetica', 'normal');
      doc.text(`£${(ihtSettings.primaryResidenceValue || 0).toLocaleString()} @ ${ihtSettings.annualPropertyGrowthPercent || 3.0}% p.a.`, 58, mc3Y + 5.8);

      doc.setFont('helvetica', 'bold');
      doc.text('Finance Act 2026 s.71:', 108, mc3Y + 5.8);
      doc.setFont('helvetica', 'normal');
      doc.text(
        ihtSettings.includePensionsInEstate ? 'Pensions In Estate (6 Apr 2027)' : 'Pensions Exempt',
        192,
        mc3Y + 5.8,
        { align: 'right' }
      );

      doc.setFont('helvetica', 'bold');
      doc.text('Other Physical Assets:', 18, mc3Y + 11.8);
      doc.setFont('helvetica', 'normal');
      doc.text(`£${(ihtSettings.otherTaxableAssets || 0).toLocaleString()}`, 58, mc3Y + 11.8);

      doc.setFont('helvetica', 'bold');
      doc.text('Base Allowances (NRB + RNRB):', 108, mc3Y + 11.8);
      doc.setFont('helvetica', 'normal');
      const baseAllowances = ihtSettings.passMainResidenceToDescendants
        ? (profile.isCouplePlanning ? '£650k NRB + £350k RNRB*' : '£325k NRB + £175k RNRB*')
        : (profile.isCouplePlanning ? '£650k NRB (RNRB N/A)' : '£325k NRB (RNRB N/A)');
      doc.text(baseAllowances, 192, mc3Y + 11.8, { align: 'right' });

      doc.setFont('helvetica', 'bold');
      doc.text('Property Upsize / Downsize:', 18, mc3Y + 18.0);
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(7.3);
      doc.text(propAdjSummary.length > 92 ? propAdjSummary.substring(0, 89) + '...' : propAdjSummary, 58, mc3Y + 18.0);

      doc.setFont('helvetica', 'italic');
      doc.setFontSize(6.6);
      doc.setTextColor(71, 85, 105);
      doc.text(
        'Statutory Basis: Finance Act 2026 s.71 (unused pensions in estate from 6 Apr 2027; thresholds frozen through 2030/31).',
        18,
        mc3Y + 24.8
      );

      mc3Y += 32.5;

      // Milestone Estate Table Header (Ages 80, 90, 100)
      doc.setFillColor(30, 41, 59);
      doc.rect(14, mc3Y, 182, 6.5, 'F');
      const ihtHorizonAge = Math.min(100, projections[projections.length - 1]?.age || 100);
      const ihtHorizonLabel = ihtHorizonAge >= 100 ? 'Age 100 (Century)' : `Age ${ihtHorizonAge} (Horizon)`;
      doc.setTextColor(255, 255, 255);
      doc.setFontSize(8);
      doc.setFont('helvetica', 'bold');
      doc.text('Estate Parameter / Milestone Age', 18, mc3Y + 4.5);
      doc.text('Age 80', 115, mc3Y + 4.5, { align: 'right' });
      doc.text('Age 90', 153, mc3Y + 4.5, { align: 'right' });
      doc.text(ihtHorizonLabel, 192, mc3Y + 4.5, { align: 'right' });

      mc3Y += 6.5;
      doc.setFont('helvetica', 'normal');
      doc.setTextColor(51, 65, 85);
      doc.setFontSize(8);

      // Milestone calculations via shared calculateIhtAtAge
      const calcIhtForAge = (ageVal: number) => {
        const pObj = projections.find((p) => p.age === ageVal) || projections[projections.length - 1];
        const res = calculateIhtAtAge(profile, pObj, ageVal);
        const secondDeathRes = res.isSpouseTransfer
          ? calculateIhtAtAge(
              { ...profile, ihtSettings: { ...ihtSettings, nonPensionBeneficiary: 'descendants' } },
              pObj,
              ageVal
            )
          : null;
        return {
          prop: res.propertyValue,
          nonPen: res.grossNonPensionWealth,
          pen: res.pensionWealth,
          grossEstate: res.grossEstateValuation,
          netGross: res.netTaxableEstateBeforeAllowances,
          baseNrb: res.baseNrb,
          baseRnrb: res.baseRnrb,
          rnrbStatusLabel: res.rnrbStatusLabel,
          totAllow: res.totalAllowances,
          ihtTax: res.netIhtLiability,
          netPassed: res.netPassedToHeirs,
          cumGifting: res.cumulativeAnnualGifting,
          isSpouse: res.isSpouseTransfer,
          applicableIhtRatePct: Math.round(((secondDeathRes?.applicableIhtRate ?? res.applicableIhtRate) || 0.40) * 100),
          post75PenTax: secondDeathRes ? secondDeathRes.post75BeneficiaryIncomeTax : res.post75BeneficiaryIncomeTax,
          secondDeathIht: secondDeathRes?.netIhtLiability ?? 0,
        };
      };

      const iht80 = calcIhtForAge(80);
      const iht90 = calcIhtForAge(90);
      const iht100 = calcIhtForAge(ihtHorizonAge);

      const formatRnrbCell = (val: number, statusLabel: string): string => {
        if (val > 0) return `£${Math.round(val).toLocaleString()}`;
        const concise = (statusLabel || '')
          .replace(/^£0\s*/i, '')
          .replace(/^N\/A\s*/i, '')
          .replace(/No Direct Descendants/i, 'No Descendants')
          .replace(/Fully Tapered/i, 'Tapered')
          .replace(/Deferred \(Spousal Exemption\)/i, '(Spousal Defer.)')
          .replace(/No Main Residence/i, 'No Home')
          .trim();
        if (!concise) return '£0';
        const wrapped = concise.startsWith('(') ? concise : `(${concise})`;
        return `£0 ${wrapped}`;
      };

      const ihtInfRateDec = (profile.expectedInflationRate ?? 2.5) / 100;
      const deflateIht = (nomVal: number, milestoneAge: number) =>
        Math.round(nomVal / Math.pow(1 + ihtInfRateDec, Math.max(0, milestoneAge - (profile.currentAge || 35))));

      // For spousal 1st-death plans, evaluate ultimate heir inheritance on 2nd death
      // (deducting 2nd-death 40% IHT AND post-75 beneficiary pension tax cleanly so 1st-death & 2nd-death math are never mixed).
      const heirIht80 = iht80.isSpouse ? iht80.secondDeathIht : iht80.ihtTax;
      const heirIht90 = iht90.isSpouse ? iht90.secondDeathIht : iht90.ihtTax;
      const heirIht100 = iht100.isSpouse ? iht100.secondDeathIht : iht100.ihtTax;

      const post75RatePdf = ihtSettings.post75BeneficiaryTaxRate ?? 0.20;
      const post75BandLabelPdf = post75RatePdf >= 0.45 ? '45% Add.' : post75RatePdf >= 0.40 ? '40% Higher' : '20% Basic';
      const post75PenTax80 = iht80.post75PenTax;
      const post75PenTax90 = iht90.post75PenTax;
      const post75PenTax100 = iht100.post75PenTax;
      const ihtRateLbl = `${iht100.applicableIhtRatePct}%`;
      const showPost75PenTax =
        ihtSettings.includePensionsInEstate && (post75PenTax80 > 0 || post75PenTax90 > 0 || post75PenTax100 > 0);

      const netEstateBeforePenTax80 = Math.max(0, iht80.grossEstate - iht80.cumGifting - heirIht80);
      const netEstateBeforePenTax90 = Math.max(0, iht90.grossEstate - iht90.cumGifting - heirIht90);
      const netEstateBeforePenTax100 = Math.max(0, iht100.grossEstate - iht100.cumGifting - heirIht100);

      const trueNet80 = Math.max(0, netEstateBeforePenTax80 - (showPost75PenTax ? post75PenTax80 : 0));
      const trueNet90 = Math.max(0, netEstateBeforePenTax90 - (showPost75PenTax ? post75PenTax90 : 0));
      const trueNet100 = Math.max(0, netEstateBeforePenTax100 - (showPost75PenTax ? post75PenTax100 : 0));

      const ihtTableRows: Array<{
        label: string;
        a80: number;
        a90: number;
        a100: number;
        a80Text?: string;
        a90Text?: string;
        a100Text?: string;
        isTax?: boolean;
        isNet?: boolean;
      }> = [
        { label: 'Primary Residence Valuation', a80: iht80.prop, a90: iht90.prop, a100: iht100.prop },
        { label: 'Unused Pension Wealth (FA 2026 s.71)', a80: iht80.pen, a90: iht90.pen, a100: iht100.pen },
        { label: 'Non-Pension Financial Assets (ISA/Cash)', a80: iht80.nonPen, a90: iht90.nonPen, a100: iht100.nonPen },
        { label: 'Gross Estate Valuation (Incl. Other Assets)', a80: iht80.grossEstate, a90: iht90.grossEstate, a100: iht100.grossEstate },
        ...(iht80.cumGifting > 0 || iht90.cumGifting > 0 || iht100.cumGifting > 0
          ? [{ label: 'Less: Cumulative Annual Gifting (Exempted)', a80: -iht80.cumGifting, a90: -iht90.cumGifting, a100: -iht100.cumGifting }]
          : []),
        { label: iht80.isSpouse ? 'Taxable Estate (1st Death, Spousal)' : 'Net Taxable Estate Before Allowances', a80: iht80.netGross, a90: iht90.netGross, a100: iht100.netGross },
        { label: 'Nil-Rate Band (NRB, Frozen to 2030/31)', a80: iht80.baseNrb, a90: iht90.baseNrb, a100: iht100.baseNrb },
        {
          label: 'Residence NRB (After £2m Taper)',
          a80: iht80.baseRnrb,
          a90: iht90.baseRnrb,
          a100: iht100.baseRnrb,
          a80Text: formatRnrbCell(iht80.baseRnrb, iht80.rnrbStatusLabel),
          a90Text: formatRnrbCell(iht90.baseRnrb, iht90.rnrbStatusLabel),
          a100Text: formatRnrbCell(iht100.baseRnrb, iht100.rnrbStatusLabel),
        },
        { label: 'Total Available Allowances (NRB + RNRB)', a80: iht80.totAllow, a90: iht90.totAllow, a100: iht100.totAllow },
        ...(iht80.isSpouse
          ? [
              { label: `Est. ${ihtRateLbl} IHT (1st Death, Spousal Exempt)`, a80: iht80.ihtTax, a90: iht90.ihtTax, a100: iht100.ihtTax },
              { label: `Est. ${ihtRateLbl} IHT (2nd Death, Passing to Heirs)`, a80: iht80.secondDeathIht, a90: iht90.secondDeathIht, a100: iht100.secondDeathIht, isTax: true },
            ]
          : [
              { label: `Estimated ${ihtRateLbl} Inheritance Tax (IHT)`, a80: iht80.ihtTax, a90: iht90.ihtTax, a100: iht100.ihtTax, isTax: true },
            ]),
        ...(showPost75PenTax
          ? [{ label: `Est. Post-75 Beneficiary Pension Tax (${post75BandLabelPdf})*`, a80: post75PenTax80, a90: post75PenTax90, a100: post75PenTax100, isTax: true }]
          : []),
        { label: iht80.isSpouse ? 'True Net Estate to Heirs (2nd Death, Nom.)' : showPost75PenTax ? 'True Net Estate After IHT & Pension Tax (Nom.)' : 'Net Wealth Inherited by Heirs (Nominal £)', a80: trueNet80, a90: trueNet90, a100: trueNet100, isNet: true },
        { label: iht80.isSpouse ? "True Net Estate to Heirs (2nd Death, Today's £)" : showPost75PenTax ? "True Net Estate Inherited (Today's £ Real)" : "Net Wealth Inherited (Today's £ Real)", a80: deflateIht(trueNet80, 80), a90: deflateIht(trueNet90, 90), a100: deflateIht(trueNet100, ihtHorizonAge) },
      ];

      ihtTableRows.forEach((row, rIdx) => {
        if (row.isNet) {
          doc.setFillColor(220, 252, 231); // Green tint for Net Passed
          doc.rect(14, mc3Y, 182, 5.5, 'F');
          doc.setFont('helvetica', 'bold');
          doc.setTextColor(22, 101, 52);
        } else if (row.isTax) {
          doc.setFillColor(254, 226, 226); // Red tint for IHT Tax
          doc.rect(14, mc3Y, 182, 5.5, 'F');
          doc.setFont('helvetica', 'bold');
          doc.setTextColor(185, 28, 28);
        } else if (rIdx % 2 === 1) {
          doc.setFillColor(slateLight[0], slateLight[1], slateLight[2]);
          doc.rect(14, mc3Y, 182, 5, 'F');
          doc.setFont('helvetica', 'normal');
          doc.setTextColor(51, 65, 85);
        } else {
          doc.setFont('helvetica', 'normal');
          doc.setTextColor(51, 65, 85);
        }

        const fmtIhtGbp = (n: number) => {
          const r = Math.round(n || 0);
          return r < 0 ? `-£${Math.abs(r).toLocaleString()}` : `£${r.toLocaleString()}`;
        };
        const hasCustomStr = Boolean(row.a80Text || row.a90Text || row.a100Text);
        doc.setFontSize(8);
        doc.text(row.label, 18, mc3Y + 3.8);
        doc.setFontSize(hasCustomStr ? 6.8 : 8);
        doc.text(row.a80Text ?? fmtIhtGbp(row.a80), 115, mc3Y + 3.8, { align: 'right' });
        doc.text(row.a90Text ?? fmtIhtGbp(row.a90), 153, mc3Y + 3.8, { align: 'right' });
        doc.text(row.a100Text ?? fmtIhtGbp(row.a100), 192, mc3Y + 3.8, { align: 'right' });
        doc.setFontSize(8);

        mc3Y += row.isNet || row.isTax ? 5.5 : 5;
      });

      if (iht80.isSpouse) {
        mc3Y += 3.5;
        doc.setFont('helvetica', 'italic');
        doc.setFontSize(7.0);
        doc.setTextColor(100, 116, 139);
        const spouseNoteLines = doc.splitTextToSize(
          `* Spousal exemption applies on 1st death (£0 IHT). Estimated 2nd-death 40% IHT (passing to descendants, Nominal £): £${Math.round(iht80.secondDeathIht).toLocaleString()} (Age 80) | £${Math.round(iht90.secondDeathIht).toLocaleString()} (Age 90) | £${Math.round(iht100.secondDeathIht).toLocaleString()} (Age 100). Today's £ equivalent: £${deflateIht(iht80.secondDeathIht, 80).toLocaleString()} | £${deflateIht(iht90.secondDeathIht, 90).toLocaleString()} | £${deflateIht(iht100.secondDeathIht, 100).toLocaleString()}.`,
          182
        );
        if (mc3Y + spouseNoteLines.length * 3.6 > 276) {
          doc.addPage();
          curPageNum++;
          renderPageHeader('Inheritance Tax & Estate Planning (Continued)', curPageNum);
          mc3Y = 23;
        }
        doc.text(spouseNoteLines, 14, mc3Y);
        mc3Y += spouseNoteLines.length * 3.6 + 2;
      }

      // Post-April 2027 IHT Mitigation Trade-Off Matrix (2nd Death @ Horizon, Nominal £)
      const ihtTradeoffs = computeIhtStrategyTradeoffs(profile, projections);
      if (ihtTradeoffs.length > 0) {
        mc3Y += 3.5;
        const tradeoffEvalAge = Math.min(projections[projections.length - 1]?.age ?? horizonAge, horizonAge);
        const tradeoffBlockH = 4.6 + 5.6 + ihtTradeoffs.length * 5.2 + 3.5;
        if (mc3Y + tradeoffBlockH > 274) {
          doc.addPage();
          curPageNum++;
          renderPageHeader('Inheritance Tax & Estate Planning (Continued)', curPageNum);
          mc3Y = 23;
        }
        doc.setTextColor(slateDark[0], slateDark[1], slateDark[2]);
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(8.4);
        doc.text(
          `Post-April 2027 IHT Mitigation Trade-Off Matrix (2nd Death @ Age ${tradeoffEvalAge}, Nominal £)`,
          14,
          mc3Y
        );
        mc3Y += 4.0;

        doc.setFillColor(30, 41, 59);
        doc.rect(14, mc3Y, 182, 5.6, 'F');
        doc.setTextColor(255, 255, 255);
        doc.setFontSize(6.2);
        doc.setFont('helvetica', 'bold');
        doc.text('Strategy', 16, mc3Y + 3.9);
        doc.text('Gross Estate', 102, mc3Y + 3.9, { align: 'right' });
        doc.text('40% IHT', 123, mc3Y + 3.9, { align: 'right' });
        doc.text('Post-75 Pen. Tax', 148, mc3Y + 3.9, { align: 'right' });
        doc.text('Total Death Tax', 172, mc3Y + 3.9, { align: 'right' });
        doc.text('Tax Saved', 194, mc3Y + 3.9, { align: 'right' });
        mc3Y += 5.6;

        doc.setFontSize(6.1);
        ihtTradeoffs.forEach((tr, tIdx) => {
          if (tIdx % 2 === 1) {
            doc.setFillColor(slateLight[0], slateLight[1], slateLight[2]);
            doc.rect(14, mc3Y, 182, 5.2, 'F');
          }
          doc.setFont('helvetica', tr.id === 'baseline' ? 'bold' : 'normal');
          doc.setTextColor(51, 65, 85);
          const stratLbl = tr.strategy.length > 48 ? `${tr.strategy.slice(0, 45)}...` : tr.strategy;
          doc.text(stratLbl, 16, mc3Y + 3.6);
          doc.setFont('helvetica', 'normal');
          doc.text(`£${Math.round(tr.grossEstate).toLocaleString()}`, 102, mc3Y + 3.6, { align: 'right' });
          doc.text(`£${Math.round(tr.ihtLiability).toLocaleString()}`, 123, mc3Y + 3.6, { align: 'right' });
          doc.text(`£${Math.round(tr.post75PensionTax).toLocaleString()}`, 148, mc3Y + 3.6, { align: 'right' });
          doc.setFont('helvetica', 'bold');
          doc.setTextColor(tr.totalDeathTaxes > 0 ? 185 : 22, tr.totalDeathTaxes > 0 ? 28 : 101, tr.totalDeathTaxes > 0 ? 28 : 52);
          doc.text(`£${Math.round(tr.totalDeathTaxes).toLocaleString()}`, 172, mc3Y + 3.6, { align: 'right' });

          const savedAmt = Math.max(0, Math.round(tr.taxSavedVsBaseline || 0));
          doc.setTextColor(savedAmt > 0 ? 22 : 100, savedAmt > 0 ? 101 : 116, savedAmt > 0 ? 52 : 139);
          doc.text(
            tr.id === 'baseline' ? 'Baseline' : savedAmt > 0 ? `+£${savedAmt.toLocaleString()}` : '£0',
            194,
            mc3Y + 3.6,
            { align: 'right' }
          );
          mc3Y += 5.2;
        });
        mc3Y += 1.5;
      }

      const maxProjIht = Math.max(
        iht80.isSpouse ? iht80.secondDeathIht : iht80.ihtTax,
        iht90.isSpouse ? iht90.secondDeathIht : iht90.ihtTax,
        iht100.isSpouse ? iht100.secondDeathIht : iht100.ihtTax
      );
      if (maxProjIht > 100000 && ihtSettings.includePensionsInEstate) {
        mc3Y += 2;
        const gkParadoxPrefix = profile.dynamicSpendingRules?.enabled
          ? 'Guardrail-vs-IHT Paradox & Post-Age 75 Double-Taxation: Your Guyton-Klinger guardrails may cut your 60s–70s lifestyle while still leaving a large estate to HMRC. '
          : 'IHT Mitigation Strategy & Post-Age 75 Double-Taxation: ';
        const ihtTipText = `${gkParadoxPrefix}Under Finance Act 2026 s.71 (unused pensions in estate from 6 Apr 2027; thresholds frozen through 2030/31), unused DC pensions fall inside the estate for 40% IHT, and if death occurs at Age 75+, beneficiaries also pay Income Tax (20%–45%) on withdrawals — a combined drag of 52%–67% (*table uses ${Math.round(post75RatePdf * 100)}% beneficiary rate on post-IHT pension residual; 40%–45% higher-rate beneficiaries pay more). Consider accelerating drawdowns within ${profile.isCouplePlanning ? "both spouses'" : 'your'} 20% band during your 60s–70s for higher lifestyle spending or IHT-exempt gifts.`;
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(7);
        const ihtTipLines = doc.splitTextToSize(ihtTipText, 174);
        const tipBoxH = ihtTipLines.length * 3.6 + 5;
        if (mc3Y + tipBoxH > 276) {
          doc.addPage();
          curPageNum++;
          renderPageHeader('Inheritance Tax & Estate Planning (Continued)', curPageNum);
          mc3Y = 23;
        }
        doc.setFillColor(254, 243, 199);
        doc.roundedRect(14, mc3Y, 182, tipBoxH, 2, 2, 'F');
        doc.setDrawColor(245, 158, 11);
        doc.roundedRect(14, mc3Y, 182, tipBoxH, 2, 2, 'D');
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(7);
        doc.setTextColor(146, 64, 14);
        doc.text(ihtTipLines, 18, mc3Y + 4.2);
        mc3Y += tipBoxH + 3;
      }

      // State Pension Age (SPA) Surplus Spending & IHT Arbitrage Checkpoint
      const spaIhtCheckpoint = calculateSpaSurplusSpendingCheckpoint(profile, projections);
      if (spaIhtCheckpoint) {
        const charityTip = !spaIhtCheckpoint.charityRateAlreadyUnlocked
          ? ' (or leaving >=10% to charity to cut IHT from 40% to 36%)'
          : '';
        const capNote = spaIhtCheckpoint.wasBasicBandCapped ? ', capped within 20% basic-rate band headroom' : '';
        const mcLastPct = mcNormal.agePercentiles?.[mcNormal.agePercentiles.length - 1];
        const mcP50TermNote = mcLastPct && (mcLastPct.p50TotalPot ?? 0) > 0
          ? ` vs Monte Carlo P50 real terminal wealth of £${Math.round(mcLastPct.p50TotalPot).toLocaleString()} — treat +£${spaIhtCheckpoint.netAnnualExtraSpendReal.toLocaleString()}/yr as an illustrative deterministic ceiling, not a standing budget`
          : '; Monte Carlo median wealth is lower';
        const spaText = `State Pension Age (Age ${spaIhtCheckpoint.spaStartAge}) Surplus Spending & IHT Arbitrage Checkpoint: Stay disciplined before State Pension Age while early sequence-of-returns risk is highest. Once State Pensions lock in at Age ${spaIhtCheckpoint.spaStartAge} — if your portfolio is at or above baseline — your Age ${spaIhtCheckpoint.evalAge} deterministic terminal IHT-exposed surplus (£${spaIhtCheckpoint.spendableIhtSurplusReal.toLocaleString()} Today's £; ${spaIhtCheckpoint.pensionSharePct}% DC pension) supports up to +£${spaIhtCheckpoint.netAnnualExtraSpendReal.toLocaleString()}/yr (net Today's £, PV-discounted for lost compounding${capNote}) in extra lifestyle spending or IHT-exempt gifts across Ages ${spaIhtCheckpoint.spaStartAge}–${spaIhtCheckpoint.windowEndAge}${charityTip}, saving approx. £${spaIhtCheckpoint.estTaxSavedReal.toLocaleString()} (Today's £) vs 40%–67% death taxes. Note: IHT figures assume frozen NRB/RNRB bands (with £2m taper) under deterministic growth${mcP50TermNote} — validate actual balances at Age ${spaIhtCheckpoint.spaStartAge} before committing.`;
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(6.9);
        const spaLines = doc.splitTextToSize(spaText, 174);
        const spaBoxH = spaLines.length * 3.5 + 5;
        if (mc3Y + spaBoxH > 276) {
          doc.addPage();
          curPageNum++;
          renderPageHeader('Inheritance Tax & Estate Planning (Continued)', curPageNum);
          mc3Y = 23;
        }
        doc.setFillColor(236, 253, 245);
        doc.roundedRect(14, mc3Y, 182, spaBoxH, 2, 2, 'F');
        doc.setDrawColor(16, 185, 129);
        doc.roundedRect(14, mc3Y, 182, spaBoxH, 2, 2, 'D');
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(6.9);
        doc.setTextColor(6, 95, 70);
        doc.text(spaLines, 18, mc3Y + 4.2);
        mc3Y += spaBoxH + 3;
      }

      // Benefit / PIP Reassessment Contingency Caveat (if PIP or lifetime non-indexed disability benefit is modeled)
      const pipStreams = (profile.fixedIncomeStreams || []).filter(
        (fi) => fi.enabled !== false && /\b(pip|personal independence|disability|dla|attendance allowance)\b/i.test(fi.name || '')
      );
      if (pipStreams.length > 0) {
        const pipSummary = pipStreams.map((fi) => `${fi.name} (£${Math.round(fi.annualAmount || 0).toLocaleString()}/yr${fi.inflationLinked ? ', CPI-linked' : ', 0% inflation'})`).join('; ');
        const pipNoteText = `Benefit Longevity Caveat: ${pipSummary} is modeled as a tax-free, reviewable benefit stream (not unconditionally guaranteed for life). Because UK disability benefits (such as PIP) are subject to periodic DWP reassessments and policy reform, review the Zero-PIP Stress Test and maintain a contingency buffer in case this stream changes.`;
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(7);
        const pipLines = doc.splitTextToSize(pipNoteText, 174);
        const pipBoxH = pipLines.length * 3.6 + 5;
        if (mc3Y + pipBoxH > 276) {
          doc.addPage();
          curPageNum++;
          renderPageHeader('Inheritance Tax & Estate Planning (Continued)', curPageNum);
          mc3Y = 23;
        }
        doc.setFillColor(241, 245, 249);
        doc.roundedRect(14, mc3Y, 182, pipBoxH, 2, 2, 'F');
        doc.setDrawColor(148, 163, 184);
        doc.roundedRect(14, mc3Y, 182, pipBoxH, 2, 2, 'D');
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(7);
        doc.setTextColor(51, 65, 85);
        doc.text(pipLines, 18, mc3Y + 4.2);
        mc3Y += pipBoxH + 3;
      }

      // LSDBA (FA 2004 s.637R) Estate & Pre-75 Death Benefit Disclosure (Section 16 / IHT)
      {
        const priLsdbaCapIht = getLsdbaLimit(profile);
        const priLsaLimIht = primaryMaxPcls.lsaLimit || 268275;
        const priMinLsaIht = Math.max(
          0,
          Math.round((projections || []).reduce((m, r) => Math.min(m, r.primaryLsaRemaining ?? priLsaLimIht), priLsaLimIht))
        );
        const priTaxFreeTakenIht = Math.max(0, Math.round(priLsaLimIht - priMinLsaIht));
        const termRowIht = projections[projections.length - 1];
        const priLsdbaRemIht =
          termRowIht?.primaryLsdbaRemaining !== undefined
            ? Math.max(0, Math.round(termRowIht.primaryLsdbaRemaining))
            : Math.max(0, priLsdbaCapIht - priTaxFreeTakenIht);
        let lsdbaIhtSummary = `${primaryName} Est. Remaining LSDBA: £${priLsdbaRemIht.toLocaleString()} (Cap £${priLsdbaCapIht.toLocaleString()})`;
        if (profile.isCouplePlanning) {
          const partLsdbaCapIht = getPartnerLsdbaLimit(profile);
          const partLsaLimIht = partnerMaxPcls.lsaLimit || 268275;
          const partMinLsaIht = Math.max(
            0,
            Math.round((projections || []).reduce((m, r) => Math.min(m, r.partnerLsaRemaining ?? partLsaLimIht), partLsaLimIht))
          );
          const partTaxFreeTakenIht = Math.max(0, Math.round(partLsaLimIht - partMinLsaIht));
          const partLsdbaRemIht =
            termRowIht?.partnerLsdbaRemaining !== undefined
              ? Math.max(0, Math.round(termRowIht.partnerLsdbaRemaining))
              : Math.max(0, partLsdbaCapIht - partTaxFreeTakenIht);
          lsdbaIhtSummary += `  |  ${partnerName || 'Partner'} Est. Remaining LSDBA: £${partLsdbaRemIht.toLocaleString()} (Cap £${partLsdbaCapIht.toLocaleString()})`;
        }
        const lsdbaIhtText = `LSDBA Pre-75 Pension Death Benefit Disclosure: ${lsdbaIhtSummary} (cap reduced £1-for-£1 by lifetime tax-free lump sums). Designating pre-75 DC pension death benefits to Beneficiary Flexi-Access Drawdown (FAD) avoids LSDBA lump-sum tax testing, preserving income-tax-free beneficiary drawdown alongside Finance Act 2026 s.71 estate planning.`;
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(6.7);
        const lsdbaIhtLines: string[] = doc.splitTextToSize(lsdbaIhtText, 174);
        const lsdbaIhtBoxH = lsdbaIhtLines.length * 3.4 + 5;
        if (mc3Y + lsdbaIhtBoxH > 276) {
          doc.addPage();
          curPageNum++;
          renderPageHeader('Inheritance Tax & Estate Planning (Continued)', curPageNum);
          mc3Y = 23;
        }
        doc.setFillColor(245, 243, 255);
        doc.roundedRect(14, mc3Y, 182, lsdbaIhtBoxH, 2, 2, 'F');
        doc.setDrawColor(196, 181, 253);
        doc.roundedRect(14, mc3Y, 182, lsdbaIhtBoxH, 2, 2, 'D');
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(6.7);
        doc.setTextColor(76, 29, 149);
        doc.text(lsdbaIhtLines, 18, mc3Y + 4.0);
        mc3Y += lsdbaIhtBoxH + 3;
      }

      // Long-Term Care (LTC) Funding Risk & Shock Sensitivity Box (FCA Consumer Duty)
      {
        const termRealNetHorizon = deflateIht(trueNet100, ihtHorizonAge);
        const postLtc3Yr = Math.max(0, termRealNetHorizon - 180000);
        const postLtc5Yr = Math.max(0, termRealNetHorizon - 300000);
        const hasCareLifeEvent = (profile.decumulationLifeEvents || []).some(
          (e) => e.enabled && e.type === 'expense' && /care|nursing|assisted/i.test(e.name || '')
        );
        const careBaselineNote = hasCareLifeEvent
          ? `Age-${ihtHorizonAge} terminal wealth & IHT estimates above include your explicitly modelled care life event(s), shown alongside this additional illustrative sensitivity.`
          : `Age-${ihtHorizonAge} terminal wealth & IHT estimates above assume ZERO residential or nursing care depletion.`;
        const ltcText = `Long-Term Care (LTC) Funding Risk & Sensitivity Caveat: ${careBaselineNote} Self-funded UK residential/nursing care typically costs ~£60,000/yr (Today's £ real) — a 3-to-5 year late-life care shock represents £180,000–£300,000 (Today's £) of capital drawdown (illustrative net Age-${ihtHorizonAge} estate impact: £${termRealNetHorizon.toLocaleString()} -> £${postLtc3Yr.toLocaleString()} after 3 yrs / £${postLtc5Yr.toLocaleString()} after 5 yrs, Today's £, before any IHT reduction on spent capital). Maintain liquid reserves or consider immediate-needs care planning in later life.`;
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(6.7);
        const ltcLines: string[] = doc.splitTextToSize(ltcText, 174);
        const ltcBoxH = ltcLines.length * 3.4 + 5;
        if (mc3Y + ltcBoxH > 276) {
          doc.addPage();
          curPageNum++;
          renderPageHeader('Inheritance Tax & Estate Planning (Continued)', curPageNum);
          mc3Y = 23;
        }
        doc.setFillColor(255, 241, 242);
        doc.roundedRect(14, mc3Y, 182, ltcBoxH, 2, 2, 'F');
        doc.setDrawColor(253, 164, 175);
        doc.roundedRect(14, mc3Y, 182, ltcBoxH, 2, 2, 'D');
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(6.7);
        doc.setTextColor(159, 18, 57);
        doc.text(ltcLines, 18, mc3Y + 4.0);
        mc3Y += ltcBoxH + 3;
      }

      // =========================================================================
      // APPENDIX 1: ACCUMULATION LEDGER (CONTRIBUTIONS & POT TRANSFERS BY DATE)
      // =========================================================================
      for (let pIdx = 0; pIdx < totalAccumPages; pIdx++) {
        doc.addPage();
        curPageNum++;
        recordTocPage('s17');
        renderPageHeader(totalAccumPages > 1 ? `Appendix 1 — Accumulation Ledger (Part ${pIdx + 1} of ${totalAccumPages})` : 'Appendix 1 — Accumulation Ledger', curPageNum);

        let appY = 24;

        // Deterministic GK Guardrail Disclosure Banner on Part 1 (reconciles any <100% target spending years with Sec. 15b)
        if (pIdx === 0 && profile.dynamicSpendingRules?.enabled) {
          const gkAdjustedCount = (projections || []).filter(
            (r) => r.isRetired && (r.targetRetirementIncome || 0) > 0 && (r.netLivingIncome ?? r.netRetirementIncome ?? 0) < (r.targetRetirementIncome || 0) * 0.985
          ).length;
          if (gkAdjustedCount > 0) {
            doc.setFillColor(255, 251, 235);
            doc.roundedRect(14, appY - 1, 182, 7.5, 1.5, 1.5, 'F');
            doc.setDrawColor(245, 158, 11);
            doc.roundedRect(14, appY - 1, 182, 7.5, 1.5, 1.5, 'D');
            doc.setFont('helvetica', 'bold');
            doc.setFontSize(6.2);
            doc.setTextColor(146, 64, 14);
            doc.text(
              `Note: Deterministic Guyton-Klinger guardrails are enabled and reduced Net Income below headline target in ${gkAdjustedCount} retired year(s). See Sec. 15b for the un-cut full-target baseline (£${horizonBaselineReal.toLocaleString()} Today's £).`,
              17,
              appY + 3.6
            );
            appY += 8.5;
          }
        }

        // Header Table Bar
        doc.setFillColor(30, 41, 59);
        doc.rect(14, appY, 182, 7, 'F');
        doc.setTextColor(255, 255, 255);
        doc.setFontSize(7);
        doc.setFont('helvetica', 'bold');
        doc.text('Date / Schedule', 16, appY + 5);
        doc.text('Event Name', 52, appY + 5);
        doc.text('Member', 100, appY + 5);
        doc.text('Category', 122, appY + 5);
        doc.text('Flow / Destination', 142, appY + 5);
        doc.text('Amount (£)', 194, appY + 5, { align: 'right' });

        appY += 7;
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(6.5);

        const pageAccumItems = accumLedgerItems.slice(pIdx * accumRowsPerPage, (pIdx + 1) * accumRowsPerPage);

        pageAccumItems.forEach((item, idx) => {
          let flowText = formatPotNamePDF(item.targetPot);
          if (item.sourcePot && item.category === 'Pot Transfer') {
            flowText = `${formatPotNamePDF(item.sourcePot)} -> ${flowText}`;
          }
          // Measure with the exact bold/normal font sizes used during rendering to prevent column bleed
          doc.setFontSize(6.3);
          doc.setFont('helvetica', 'bold');
          const nameLines = doc.splitTextToSize(item.name || '', 42);
          doc.setFont('helvetica', 'normal');
          const flowLines = doc.splitTextToSize(flowText, 30);
          const accRowH = Math.max(5.5, Math.max(nameLines.length, flowLines.length) * 3.1 + 2.2);

          if (appY + accRowH > 274) {
            doc.addPage();
            curPageNum++;
            renderPageHeader('Appendix 1 — Accumulation Ledger (Cont.)', curPageNum);
            appY = 24;
          }

          if (idx % 2 === 1) {
            doc.setFillColor(slateLight[0], slateLight[1], slateLight[2]);
            doc.rect(14, appY, 182, accRowH, 'F');
          }

          doc.setTextColor(51, 65, 85);
          doc.setFont('helvetica', 'normal');
          doc.setFontSize(6.3);
          doc.text(item.dateDisplay || '', 16, appY + 3.7);

          doc.setFont('helvetica', 'bold');
          doc.text(nameLines, 52, appY + 3.7);
          doc.setFont('helvetica', 'normal');

          doc.text(item.ownerName || '', 100, appY + 3.7);
          doc.text(item.category || '', 122, appY + 3.7);
          doc.text(flowLines, 142, appY + 3.7);

          const amtText = item.isMonthly && item.monthlyAmt !== undefined
            ? `£${Math.round(item.monthlyAmt).toLocaleString()}/mo`
            : `£${Math.round(item.grossAnnual).toLocaleString()}`;

          doc.setFont('helvetica', 'bold');
          doc.setTextColor(13, 148, 136);
          doc.text(amtText, 194, appY + 3.7, { align: 'right' });
          doc.setFont('helvetica', 'normal');

          appY += accRowH;
        });

        if (pIdx === totalDecumPages - 1 && projections && projections.length > 0) {
          const lastP = projections[projections.length - 1];
          const cpiRate = (profile.expectedInflationRate ?? 2.5) / 100;
          const yrsToEnd = Math.max(0, lastP.age - (profile.currentAge || 35));
          const defl = Math.pow(1 + cpiRate, yrsToEnd);
          const realEndPot = Math.round((lastP.totalPot || 0) / defl);
          const nomEndDraw = Math.max(0, (lastP.pensionDrawdown || 0) - (lastP.pclsReinvestedToPots || 0)) + (lastP.isaDrawdown || 0) + (lastP.cashDrawdown || 0);
          const realEndDraw = Math.round(nomEndDraw / defl);
          const nomEndNet = lastP.netLivingIncome ?? lastP.netRetirementIncome ?? 0;
          const realEndNet = Math.round(nomEndNet / defl);

          appY += 4;
          doc.setFillColor(241, 245, 249);
          doc.roundedRect(14, appY, 182, 13, 2, 2, 'F');
          doc.setDrawColor(203, 213, 225);
          doc.roundedRect(14, appY, 182, 13, 2, 2, 'D');
          doc.setFont('helvetica', 'bold');
          doc.setFontSize(7);
          doc.setTextColor(30, 41, 59);
          doc.text(`Purchasing-Power Context — Age ${lastP.age} (${lastP.year}) in Today's £ (@ ${(cpiRate * 100).toFixed(1)}% p.a. CPI over ${yrsToEnd} yrs):`, 17, appY + 4.8);
          doc.setFont('helvetica', 'normal');
          doc.setFontSize(6.8);
          doc.setTextColor(51, 65, 85);
          doc.text(
            `Total Pot: £${Math.round(lastP.totalPot || 0).toLocaleString()} Nominal = £${realEndPot.toLocaleString()} Today's £  |  Drawdown: £${Math.round(nomEndDraw).toLocaleString()} Nominal = £${realEndDraw.toLocaleString()} Today's £  |  Net Income: £${Math.round(nomEndNet).toLocaleString()} Nominal = £${realEndNet.toLocaleString()} Today's £`,
            17,
            appY + 9.8
          );
        }
      }

      // =========================================================================
      // APPENDIX 2: FULL DECUMULATION SCHEDULE OUTPUT
      // =========================================================================
      for (let pIdx = 0; pIdx < totalDecumPages; pIdx++) {
        doc.addPage();
        curPageNum++;
        recordTocPage('s18');
        renderPageHeader(
          totalDecumPages > 1
            ? `Appendix 2 — Decumulation Ledger (Nom. £, ${pIdx + 1}/${totalDecumPages})`
            : 'Appendix 2 — Decumulation Ledger (Nominal £)',
          curPageNum
        );

        let appY = 22;

        // Deterministic GK Guardrail Disclosure Banner on Part 1 (reconciles any GK-adjusted years with Sec. 15b)
        if (pIdx === 0 && profile.dynamicSpendingRules?.enabled) {
          const gkCutCount = (projections || []).filter(
            (r) => r.isRetired && (r.gkSpendingAdjustment || 0) < -50
          ).length;
          const gkRaiseCount = (projections || []).filter(
            (r) => r.isRetired && (r.gkSpendingAdjustment || 0) > 50
          ).length;
          if (gkCutCount > 0 || gkRaiseCount > 0) {
            doc.setFont('helvetica', 'bold');
            doc.setFontSize(5.9);
            const gkBannerMsg =
              gkCutCount === 0 && gkRaiseCount > 0
                ? `Spending Reconciliation: GK guardrails applied 0 cuts & ${gkRaiseCount} prosperity raise(s) vs Original CPI Target (higher deterministic spend; Sec. 15b fixed-target baseline: £${horizonBaselineReal.toLocaleString()} Today's £).`
                : `Spending Reconciliation: GK guardrails applied ${gkCutCount} cut(s) & ${gkRaiseCount} raise(s) vs Original CPI Target. Fixed-target Sec. 15b baseline: £${horizonBaselineReal.toLocaleString()} Today's £.`;
            const gkBannerLines: string[] = doc.splitTextToSize(gkBannerMsg, 176);
            const gkBannerH = Math.max(6.8, gkBannerLines.length * 3.1 + 3.2);
            doc.setFillColor(255, 251, 235);
            doc.roundedRect(14, appY - 1, 182, gkBannerH, 1.5, 1.5, 'F');
            doc.setDrawColor(245, 158, 11);
            doc.roundedRect(14, appY - 1, 182, gkBannerH, 1.5, 1.5, 'D');
            doc.setTextColor(146, 64, 14);
            doc.text(gkBannerLines, 17, appY + 2.6);
            appY += gkBannerH + 1.0;
          }
        }

        // Header Table Bar (10-Column Spending-Target Reconciliation Ledger: Orig Target + GK Adj - Shortfall = Actual Spend)
        doc.setFillColor(30, 41, 59);
        doc.rect(14, appY, 182, 6.2, 'F');
        doc.setTextColor(255, 255, 255);
        doc.setFontSize(5.6);
        doc.setFont('helvetica', 'bold');
        doc.text('Age (Yr)', 15.5, appY + 4.2);
        doc.text('Pension', 51, appY + 4.2, { align: 'right' });
        doc.text('ISA', 67, appY + 4.2, { align: 'right' });
        doc.text('Cash/GIA', 83, appY + 4.2, { align: 'right' });
        doc.text('Total Pot', 101, appY + 4.2, { align: 'right' });
        doc.text('Fixed Inc', 118, appY + 4.2, { align: 'right' });
        doc.text('Orig Target', 137, appY + 4.2, { align: 'right' });
        doc.text('GK Adj', 155, appY + 4.2, { align: 'right' });
        doc.text('Actual Spend', 176, appY + 4.2, { align: 'right' });
        doc.text('Shortfall', 194.5, appY + 4.2, { align: 'right' });

        appY += 6.2;
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(5.6);

        const pageProjections = (projections || []).slice(pIdx * rowsPerPage, (pIdx + 1) * rowsPerPage);

        pageProjections.forEach((p, idx) => {
          if (idx % 2 === 1) {
            doc.setFillColor(slateLight[0], slateLight[1], slateLight[2]);
            doc.rect(14, appY, 182, 4.35, 'F');
          }

          const shortfallVal = Math.round(p.incomeShortfall || 0);
          const hasShortfall = shortfallVal > 0;
          const fixedGuarInc = (p.statePensionReceived || 0) + (p.dbPensionIncomeReceived || 0) + (p.annuityIncomeReceived || 0) + (p.taxableFixedIncomeReceived || 0) + (p.taxFreeFixedIncomeReceived || 0);
          const origTargetVal = p.isRetired ? Math.round(p.originalTargetRetirementIncome ?? p.targetRetirementIncome ?? 0) : 0;
          const gkAdjVal = p.isRetired ? Math.round(p.gkSpendingAdjustment ?? 0) : 0;
          const netSpendableRow = Math.round(p.netLivingIncome ?? Math.max(0, (p.netRetirementIncome || 0) - (p.pclsReinvestedToPots || 0)));
          // Exclude any annualIncomeExcess automatically reinvested back to ISA/Cash so Orig Target + GK Adj === Actual Spend + Shortfall
          const actualSpentVal = p.isRetired
            ? Math.max(0, Math.min(origTargetVal + gkAdjVal, netSpendableRow - Math.round(p.annualIncomeExcess || 0)))
            : netSpendableRow;

          doc.setTextColor(51, 65, 85);
          doc.text(`${p.age} (${p.year})${p.isRetired ? '' : '*'}`, 15.5, appY + 3.15);
          doc.text(`£${Math.round(p.pensionPot || 0).toLocaleString()}`, 51, appY + 3.15, { align: 'right' });
          doc.text(`£${Math.round(p.isaPot || 0).toLocaleString()}`, 67, appY + 3.15, { align: 'right' });
          doc.text(`£${Math.round(p.cashGiaPot || 0).toLocaleString()}`, 83, appY + 3.15, { align: 'right' });

          doc.setFont('helvetica', 'bold');
          doc.text(`£${Math.round(p.totalPot || 0).toLocaleString()}`, 101, appY + 3.15, { align: 'right' });
          doc.setFont('helvetica', 'normal');

          doc.text(`£${Math.round(fixedGuarInc || 0).toLocaleString()}`, 118, appY + 3.15, { align: 'right' });
          doc.text(p.isRetired ? `£${origTargetVal.toLocaleString()}` : '-', 137, appY + 3.15, { align: 'right' });

          if (!p.isRetired || Math.abs(gkAdjVal) <= 5) {
            doc.setTextColor(148, 163, 184);
            doc.text(p.isRetired ? '£0' : '-', 155, appY + 3.15, { align: 'right' });
          } else if (gkAdjVal < 0) {
            doc.setTextColor(180, 83, 9);
            doc.setFont('helvetica', 'bold');
            doc.text(`-£${Math.abs(gkAdjVal).toLocaleString()}`, 155, appY + 3.15, { align: 'right' });
            doc.setFont('helvetica', 'normal');
          } else {
            doc.setTextColor(5, 150, 105);
            doc.setFont('helvetica', 'bold');
            doc.text(`+£${gkAdjVal.toLocaleString()}`, 155, appY + 3.15, { align: 'right' });
            doc.setFont('helvetica', 'normal');
          }

          doc.setTextColor(hasShortfall ? 225 : 15, hasShortfall ? 29 : 23, hasShortfall ? 72 : 42);
          doc.setFont('helvetica', 'bold');
          doc.text(`£${actualSpentVal.toLocaleString()}`, 176, appY + 3.15, { align: 'right' });

          if (hasShortfall) {
            doc.setTextColor(225, 29, 72);
            doc.text(`£${shortfallVal.toLocaleString()}`, 194.5, appY + 3.15, { align: 'right' });
          } else {
            doc.setFont('helvetica', 'normal');
            doc.setTextColor(148, 163, 184);
            doc.text('£0', 194.5, appY + 3.15, { align: 'right' });
          }
          doc.setFont('helvetica', 'normal');

          appY += 4.35;
        });

        const retDateTimingStr = profile.targetRetirementInputMode === 'date' && profile.targetRetirementDate && /^\d{4}-\d{2}-\d{2}/.test(profile.targetRetirementDate)
          ? ` Retirement aligned to ${profile.targetRetirementDate} (${(projections[0]?.year ?? new Date().getFullYear()) + Math.max(0, targetAge - currentAge)}/${String((((projections[0]?.year ?? new Date().getFullYear()) + Math.max(0, targetAge - currentAge)) + 1) % 100).padStart(2, '0')} UK tax year).`
          : '';
        doc.setFontSize(5.2);
        doc.setFont('helvetica', 'italic');
        doc.setTextColor(100, 116, 139);
        doc.text(
          `*Accumulation year. Identity: Orig Target + GK Adj = Actual Spend + Shortfall (excess reinvested to ISA/Cash).${retDateTimingStr}`,
          14,
          appY + 2.8
        );

        if (pIdx === totalDecumPages - 1 && projections && projections.length > 0) {
          const lastP = projections[projections.length - 1];
          const cpiRate = (profile.expectedInflationRate ?? 2.5) / 100;
          const yrsToEnd = Math.max(0, lastP.age - (profile.currentAge || 35));
          const defl = Math.pow(1 + cpiRate, yrsToEnd);
          const realEndPot = Math.round((lastP.totalPot || 0) / defl);
          const nomEndDraw = Math.max(0, (lastP.pensionDrawdown || 0) - (lastP.pclsReinvestedToPots || 0)) + (lastP.isaDrawdown || 0) + (lastP.cashDrawdown || 0);
          const realEndDraw = Math.round(nomEndDraw / defl);
          const nomEndNet = lastP.netLivingIncome ?? lastP.netRetirementIncome ?? 0;
          const realEndNet = Math.round(nomEndNet / defl);

          appY += 4;
          doc.setFillColor(241, 245, 249);
          doc.roundedRect(14, appY, 182, 13, 2, 2, 'F');
          doc.setDrawColor(203, 213, 225);
          doc.roundedRect(14, appY, 182, 13, 2, 2, 'D');
          doc.setFont('helvetica', 'bold');
          doc.setFontSize(7);
          doc.setTextColor(30, 41, 59);
          doc.text(`Purchasing-Power Context — Age ${lastP.age} (${lastP.year}) in Today's £ (@ ${(cpiRate * 100).toFixed(1)}% p.a. CPI over ${yrsToEnd} yrs):`, 17, appY + 4.8);
          doc.setFont('helvetica', 'normal');
          doc.setFontSize(6.8);
          doc.setTextColor(51, 65, 85);
          doc.text(
            `Total Pot: £${Math.round(lastP.totalPot || 0).toLocaleString()} Nominal = £${realEndPot.toLocaleString()} Today's £  |  Drawdown: £${Math.round(nomEndDraw).toLocaleString()} Nominal = £${realEndDraw.toLocaleString()} Today's £  |  Net Income: £${Math.round(nomEndNet).toLocaleString()} Nominal = £${realEndNet.toLocaleString()} Today's £`,
            17,
            appY + 9.8
          );
        }
      }

      // =========================================================================
      // APPENDIX 3: HISTORIC MARKET PERFORMANCE SIMULATION (75 START YEARS)
      // =========================================================================
      await new Promise((r) => setTimeout(r, 0));
      // Part 1: Summary & Charts (historicSim already computed in parallel above)
      doc.addPage();
      curPageNum++;
      renderPageHeader('Appendix 3 — Historic Performance (Part 1)', curPageNum);

      let hY = 22;

      // Summary Header Box (Flexible + Non-Flexible Bridge Gap vs Post-NMPA Depletion Breakdown)
      const wrapCutoffYr = Math.max(1950, 2024 - Math.max(1, horizonAge - currentAge) + 1);
      const histSummaryLines: Array<{ text: string; bold?: boolean; size?: number; color?: [number, number, number] }> = [
        {
          text: `• ${historicFixedSim ? 'Flexible (GK) Survival' : 'Success Rate'}: ${historicSim.successRate.toFixed(1)}% (${histStats.passed}/${histStats.total} sustained — ${histStats.bridgeGapCount} Pre-NMPA Bridge Gap${histStats.bridgeGapCount === 1 ? '' : 's'}, ${histStats.postNmpaDepleteCount} Post-NMPA Depletion${histStats.postNmpaDepleteCount === 1 ? '' : 's'})`,
          bold: true,
          color: histStats.failedCount === 0 ? [21, 128, 61] : [51, 65, 85],
        },
      ];
      if (historicFixedSim && histFixedStats) {
        const lifetimeSolventFixed = histFixedStats.total - histFixedStats.postNmpaDepleteCount;
        const lifetimeSolventPct = Math.round((lifetimeSolventFixed / histFixedStats.total) * 1000) / 10;
        histSummaryLines.push({
          text: `• Non-Flexible (Fixed / No-Cut) Survival: ${historicFixedSim.successRate.toFixed(1)}% (${histFixedStats.passed}/${histFixedStats.total} sustained — ${histFixedStats.bridgeGapCount} Pre-NMPA Bridge Gap${histFixedStats.bridgeGapCount === 1 ? '' : 's'}, ${histFixedStats.postNmpaDepleteCount} Post-NMPA Depletion${histFixedStats.postNmpaDepleteCount === 1 ? '' : 's'} | Lifetime Solvency: ${lifetimeSolventPct.toFixed(1)}%)`,
          bold: true,
          color: histFixedStats.failedCount === 0 ? [21, 128, 61] : [180, 83, 9],
        });
        if (histFixedStats.failedRuns.length > 0) {
          const failLabels = histFixedStats.failedRuns.slice(0, 8).map((r) => {
            const isBr = (r.depletedAtAge !== null && r.depletedAtAge < primaryAccessAge) || r.minPotBalance > 1000;
            return `${r.startYear} (${isBr ? 'Bridge' : 'Depleted'} Age ${r.depletedAtAge ?? '?'})`;
          });
          const extraCnt = histFixedStats.failedRuns.length - failLabels.length;
          histSummaryLines.push({
            text: `• Non-Flexible Failed Start Years: ${failLabels.join(', ')}${extraCnt > 0 ? ` (+${extraCnt} more)` : ''}  |  Fixed Median Real: £${Math.round(historicFixedSim.medianFinalReal).toLocaleString()}`,
            size: 6.9,
            color: [71, 85, 105],
          });
        } else {
          histSummaryLines.push({
            text: `• Non-Flexible (Fixed) Median Final Real Wealth: £${Math.round(historicFixedSim.medianFinalReal).toLocaleString()} (0 failed sequences)`,
            size: 6.9,
            color: [71, 85, 105],
          });
        }
      }
      histSummaryLines.push({
        text: `• Flexible Median Final Real: £${Math.round(historicSim.medianFinalReal).toLocaleString()}  |  Worst: ${historicSim.worstStartYear.startYear} (£${Math.round(historicSim.worstStartYear.finalRealBalance).toLocaleString()})  |  Best: ${historicSim.bestStartYear.startYear} (£${Math.round(historicSim.bestStartYear.finalRealBalance).toLocaleString()})`,
      });
      const obsRunsFlex = historicSim.runResults.filter((r) => r.startYear <= wrapCutoffYr);
      const wrapRunsFlex = historicSim.runResults.filter((r) => r.startYear > wrapCutoffYr);
      const obsFlexPass = obsRunsFlex.filter((r) => r.isSuccess).length;
      const wrapFlexPass = wrapRunsFlex.filter((r) => r.isSuccess).length;
      const obsFlexPct = obsRunsFlex.length > 0 ? ((obsFlexPass / obsRunsFlex.length) * 100).toFixed(1) : '100.0';
      const wrapFlexPct = wrapRunsFlex.length > 0 ? ((wrapFlexPass / wrapRunsFlex.length) * 100).toFixed(1) : '100.0';
      const obsFixSuffix = (() => {
        if (!historicFixedSim) return '';
        const obsFix = historicFixedSim.runResults.filter((r) => r.startYear <= wrapCutoffYr);
        const wrapFix = historicFixedSim.runResults.filter((r) => r.startYear > wrapCutoffYr);
        const obsFixP = obsFix.filter((r) => r.isSuccess).length;
        const wrapFixP = wrapFix.filter((r) => r.isSuccess).length;
        return ` | Fixed: ${obsFixP}/${obsFix.length} (${obsFix.length > 0 ? ((obsFixP / obsFix.length) * 100).toFixed(1) : '100.0'}%) observed vs ${wrapFixP}/${wrapFix.length} (${wrapFix.length > 0 ? ((wrapFixP / wrapFix.length) * 100).toFixed(1) : '100.0'}%) wrapped`;
      })();
      const bridgeHorizonYrs = Math.max(1, primaryAccessAge - currentAge);
      const bridgeObsCutoffYr = Math.max(1950, 2024 - bridgeHorizonYrs + 1);
      const bridgeObsRuns = (historicFixedSim ?? historicSim).runResults.filter((r) => r.startYear <= bridgeObsCutoffYr);
      const bridgeObsPass = bridgeObsRuns.filter((r) => !(r.depletedAtAge !== null && r.depletedAtAge < primaryAccessAge)).length;

      histSummaryLines.push({
        text: `• Observed vs Circularly Extended Split: Fully Observed Full-Horizon Windows (1950–${wrapCutoffYr}, n=${obsRunsFlex.length}): Flex ${obsFlexPass}/${obsRunsFlex.length} (${obsFlexPct}%) | Circularly Wrapped (${wrapCutoffYr + 1}–2024, n=${wrapRunsFlex.length}): Flex ${wrapFlexPass}/${wrapRunsFlex.length} (${wrapFlexPct}%)${obsFixSuffix}. Fully Observed Pre-NMPA Bridge Windows (1950–${bridgeObsCutoffYr}, n=${bridgeObsRuns.length}): ${bridgeObsPass}/${bridgeObsRuns.length} (${bridgeObsRuns.length > 0 ? ((bridgeObsPass / bridgeObsRuns.length) * 100).toFixed(1) : '100.0'}%) solvent to Age ${primaryAccessAge}.`,
        size: 6.4,
        color: [71, 85, 105],
      });

      // Measure wrapped lines cleanly for dynamic box height
      const renderedHistLines: Array<{ lines: string[]; bold: boolean; size: number; color: [number, number, number] }> = [];
      let totalHistTextH = 0;
      for (const item of histSummaryLines) {
        const sz = item.size ?? 7.2;
        doc.setFont('helvetica', item.bold ? 'bold' : 'normal');
        doc.setFontSize(sz);
        const wrapped: string[] = doc.splitTextToSize(item.text, 174);
        renderedHistLines.push({ lines: wrapped, bold: Boolean(item.bold), size: sz, color: item.color ?? [51, 65, 85] });
        totalHistTextH += wrapped.length * (sz >= 7.0 ? 3.8 : 3.4) + 1.0;
      }
      const histBoxH = 11 + totalHistTextH + 2;

      doc.setFillColor(248, 250, 252);
      doc.roundedRect(14, hY, 182, histBoxH, 3, 3, 'F');
      doc.setDrawColor(226, 232, 240);
      doc.roundedRect(14, hY, 182, histBoxH, 3, 3, 'D');

      doc.setTextColor(slateDark[0], slateDark[1], slateDark[2]);
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(9.5);
      recordTocPage('s19');
      doc.text('75 Sequence Start Years Historical Stress Test (1950 - 2024 Real Data)', 18, hY + 6.2);

      let histLineY = hY + 11.5;
      for (const item of renderedHistLines) {
        doc.setFont('helvetica', item.bold ? 'bold' : 'normal');
        doc.setFontSize(item.size);
        doc.setTextColor(item.color[0], item.color[1], item.color[2]);
        doc.text(item.lines, 18, histLineY);
        histLineY += item.lines.length * (item.size >= 7.0 ? 3.8 : 3.4) + 1.0;
      }

      hY += histBoxH + 5;

      // Chart 1 & 1b: 75 Start Year Sequences Ending Wealth Distribution (Flexible Plan + Fixed Spending Plan)
      const fmtHistAxisMoney = (v: number) => {
        if (v >= 1_000_000) return `£${(v / 1_000_000).toFixed(1)}m`;
        return `£${Math.round(v / 1000)}k`;
      };

      const renderHistoric75BarChart = (
        simData: typeof historicSim,
        chartTitle: string
      ) => {
        const barBoxH = 65;
        if (hY + 6 + barBoxH > 272) {
          doc.addPage();
          curPageNum++;
          renderPageHeader('Historical Sequence Backtest Charts (1950 - 2024)', curPageNum);
          hY = 24;
        }
        doc.setFillColor(30, 41, 59);
        doc.rect(14, hY, 182, 6, 'F');
        doc.setTextColor(255, 255, 255);
        doc.setFontSize(7.6);
        doc.setFont('helvetica', 'bold');
        doc.text(chartTitle, 18, hY + 4.2);

        hY += 6;
        doc.setFillColor(255, 255, 255);
        doc.rect(14, hY, 182, barBoxH, 'F');
        doc.setDrawColor(226, 232, 240);
        doc.rect(14, hY, 182, barBoxH, 'D');

        const maxRealVal = Math.max(...simData.runResults.map((r) => r.finalRealBalance), 500000);
        const numHistoricRuns = simData.runResults.length || 75;
        const barXStart = 26;
        const barPlotW = 164;
        const barW = barPlotW / numHistoricRuns;
        const barYBase = hY + barBoxH - 12;
        const maxBarH = barBoxH - 23;

        // Gridlines & right-aligned Y-axis labels
        doc.setDrawColor(241, 245, 249);
        doc.setLineWidth(0.3);
        [0, 0.25, 0.5, 0.75, 1.0].forEach((ratio) => {
          const gridY = barYBase - ratio * maxBarH;
          doc.line(barXStart, gridY, barXStart + barPlotW, gridY);
          doc.setFontSize(5.4);
          doc.setFont('helvetica', 'normal');
          doc.setTextColor(148, 163, 184);
          doc.text(fmtHistAxisMoney(ratio * maxRealVal), barXStart - 1.5, gridY + 1.4, { align: 'right' });
        });

        // Subtle vertical divider separating Observed Complete (<= wrapCutoffYr) vs Circularly Wrapped (> wrapCutoffYr)
        const cutoffIdx = simData.runResults.findIndex((r) => r.startYear > wrapCutoffYr);
        if (cutoffIdx > 0 && cutoffIdx < numHistoricRuns) {
          const divX = barXStart + cutoffIdx * barW;
          doc.setDrawColor(148, 163, 184);
          doc.setLineWidth(0.25);
          for (let dy = barYBase - maxBarH; dy < barYBase; dy += 2.6) {
            doc.line(divX, dy, divX, Math.min(dy + 1.4, barYBase));
          }
          doc.setFontSize(4.9);
          doc.setFont('helvetica', 'italic');
          doc.setTextColor(100, 116, 139);
          doc.text('Observed', divX - 1.5, barYBase - maxBarH + 2.5, { align: 'right' });
          doc.text('Wrapped', divX + 1.5, barYBase - maxBarH + 2.5, { align: 'left' });
        }

        simData.runResults.forEach((res, i) => {
          const x = barXStart + i * barW;
          const bH = res.finalRealBalance > 0 ? Math.max(0.8, (res.finalRealBalance / maxRealVal) * maxBarH) : 0;
          const bY = barYBase - bH;

          if (bH > 0) {
            if (res.isSuccess) {
              doc.setFillColor(16, 185, 129); // emerald: Sustained
            } else if ((res.depletedAtAge !== null && res.depletedAtAge < primaryAccessAge) || res.minPotBalance > 1000) {
              doc.setFillColor(217, 119, 6); // amber: Bridge Gap
            } else {
              doc.setFillColor(225, 29, 72); // rose: Depleted
            }
            doc.rect(x + 0.12, bY, Math.max(0.4, barW - 0.24), bH, 'F');
          } else if (!res.isSuccess) {
            // Visible rose marker on baseline for £0 depleted sequences
            doc.setFillColor(225, 29, 72);
            doc.rect(x + 0.12, barYBase - 1.4, Math.max(0.5, barW - 0.24), 1.4, 'F');
          }

          // Year labels on x-axis every 10 years
          if ((i % 10 === 0 && i < numHistoricRuns - 6) || i === numHistoricRuns - 1) {
            doc.setFontSize(5.4);
            doc.setFont('helvetica', 'normal');
            doc.setTextColor(100, 116, 139);
            doc.text(`${res.startYear}`, Math.max(barXStart, Math.min(barXStart + barPlotW - 5, x)), barYBase + 4.8);
          }
        });

        // Median P50 reference line
        if (simData.medianFinalReal > 0 && simData.medianFinalReal <= maxRealVal) {
          const medY = barYBase - (simData.medianFinalReal / maxRealVal) * maxBarH;
          doc.setDrawColor(37, 99, 235);
          doc.setLineWidth(0.45);
          if (typeof (doc as unknown as { setLineDashPattern?: (p: number[], ph: number) => void }).setLineDashPattern === 'function') {
            (doc as unknown as { setLineDashPattern: (p: number[], ph: number) => void }).setLineDashPattern([1.5, 1.2], 0);
          }
          doc.line(barXStart, medY, barXStart + barPlotW, medY);
          if (typeof (doc as unknown as { setLineDashPattern?: (p: number[], ph: number) => void }).setLineDashPattern === 'function') {
            (doc as unknown as { setLineDashPattern: (p: number[], ph: number) => void }).setLineDashPattern([], 0);
          }
          doc.setLineWidth(0.2);
        }

        // Legend & Survival Badge at top-right
        const c1HistLeg = [
          { label: 'Sustained', color: [16, 185, 129] as [number, number, number], x: 76 },
          { label: 'Bridge Gap', color: [217, 119, 6] as [number, number, number], x: 98 },
          { label: 'Depleted', color: [225, 29, 72] as [number, number, number], x: 122 },
          { label: `Median (${fmtHistAxisMoney(simData.medianFinalReal)})`, color: [37, 99, 235] as [number, number, number], x: 142 },
          { label: `Surv: ${simData.successRate.toFixed(1)}%`, color: [30, 41, 59] as [number, number, number], x: 171 },
        ];
        doc.setFontSize(5.2);
        doc.setFont('helvetica', 'bold');
        c1HistLeg.forEach((lg) => {
          doc.setFillColor(lg.color[0], lg.color[1], lg.color[2]);
          doc.rect(lg.x, hY + 3.2, 2.0, 2.0, 'F');
          doc.setTextColor(51, 65, 85);
          doc.text(lg.label, lg.x + 2.8, hY + 5.0);
        });

        // Baseline
        doc.setDrawColor(100, 116, 139);
        doc.setLineWidth(0.5);
        doc.line(barXStart, barYBase, barXStart + barPlotW, barYBase);

        hY += barBoxH + 6;
      };

      renderHistoric75BarChart(
        historicSim,
        'Chart: Final Real Wealth Across 75 Historical Sequence Start Years (1950 - 2024, Flexible Plan)'
      );
      if (historicFixedSim) {
        renderHistoric75BarChart(
          historicFixedSim,
          'Chart: Final Real Wealth Across 75 Historical Sequence Start Years (1950 - 2024, Fixed Spending Plan)'
        );
      }
      if (hY + 75 > 272) {
        doc.addPage();
        curPageNum++;
        renderPageHeader('Historical Sequence Backtest Charts (1950 - 2024)', curPageNum);
        hY = 24;
      }

      // Chart 2: Trajectory Curves (using TRUE historical-inflation-adjusted real percentiles matching the matrix table!)
      doc.setFillColor(30, 41, 59);
      doc.rect(14, hY, 182, 6, 'F');
      doc.setTextColor(255, 255, 255);
      doc.setFontSize(7.6);
      doc.setFont('helvetica', 'bold');
      doc.text("Chart: Historical Percentile Wealth Trajectories (Actual Historical CPI Real £ — P10 to P90)", 18, hY + 4.2);

      hY += 6;
      const trajBoxH = 65;
      doc.setFillColor(255, 255, 255);
      doc.rect(14, hY, 182, trajBoxH, 'F');
      doc.setDrawColor(226, 232, 240);
      doc.rect(14, hY, 182, trajBoxH, 'D');

      const trajData = (historicSim.aggregateTrajectory || []).map((d) => ({
        ...d,
        p10Plot: d.p10RealPot ?? 0,
        p25Plot: d.p25RealPot ?? Math.round(((d.p10RealPot ?? 0) + (d.p50RealPot ?? 0)) / 2),
        p50Plot: d.p50RealPot ?? 0,
        p75Plot: d.p75RealPot ?? Math.round(((d.p50RealPot ?? 0) + (d.p90RealPot ?? 0)) / 2),
        p90Plot: d.p90RealPot ?? 0,
      }));
      if (trajData && trajData.length > 0) {
        const trajMaxVal = Math.max(...trajData.map((d) => d.p90Plot), 500000);
        const trajXStart = 26;
        const trajW = 164;
        const trajYBase = hY + trajBoxH - 12;
        const trajMaxH = trajBoxH - 23;

        // Gridlines & right-aligned Y-axis labels
        doc.setDrawColor(241, 245, 249);
        doc.setLineWidth(0.3);
        [0, 0.25, 0.5, 0.75, 1.0].forEach((ratio) => {
          const gridY = trajYBase - ratio * trajMaxH;
          doc.line(trajXStart, gridY, trajXStart + trajW, gridY);
          doc.setFontSize(5.4);
          doc.setFont('helvetica', 'normal');
          doc.setTextColor(148, 163, 184);
          doc.text(fmtHistAxisMoney(ratio * trajMaxVal), trajXStart - 1.5, gridY + 1.4, { align: 'right' });
        });

        const drawCurve = (key: 'p10Plot' | 'p25Plot' | 'p50Plot' | 'p75Plot' | 'p90Plot', color: [number, number, number]) => {
          doc.setDrawColor(color[0], color[1], color[2]);
          doc.setLineWidth(key === 'p50Plot' ? 1.2 : 0.7);
          for (let idx = 0; idx < trajData.length - 1; idx++) {
            const x1 = trajXStart + (idx / (trajData.length - 1)) * trajW;
            const y1 = trajYBase - (trajData[idx][key] / trajMaxVal) * trajMaxH;
            const x2 = trajXStart + ((idx + 1) / (trajData.length - 1)) * trajW;
            const y2 = trajYBase - (trajData[idx + 1][key] / trajMaxVal) * trajMaxH;
            doc.line(x1, y1, x2, y2);
          }
        };

        drawCurve('p10Plot', [225, 29, 72]); // Rose
        drawCurve('p25Plot', [217, 119, 6]); // Amber
        drawCurve('p50Plot', [37, 99, 235]); // Blue
        drawCurve('p75Plot', [13, 148, 136]); // Teal
        drawCurve('p90Plot', [16, 185, 129]); // Emerald

        // X-axis age ticks
        for (let idx = 0; idx < trajData.length; idx += 5) {
          const x = trajXStart + (idx / (trajData.length - 1)) * trajW;
          doc.setFontSize(5.4);
          doc.setFont('helvetica', 'normal');
          doc.setTextColor(100, 116, 139);
          doc.text(`Age ${trajData[idx].age}`, Math.max(trajXStart - 2, Math.min(trajXStart + trajW - 8, x - 3)), trajYBase + 4.8);
        }

        // Legend with vector boxes
        doc.setFontSize(5.8);
        doc.setFont('helvetica', 'bold');
        const lgItems = [
          { label: 'P10', color: [225, 29, 72] as [number, number, number], x: 102 },
          { label: 'P25', color: [217, 119, 6] as [number, number, number], x: 117 },
          { label: 'Median (P50)', color: [37, 99, 235] as [number, number, number], x: 132 },
          { label: 'P75', color: [13, 148, 136] as [number, number, number], x: 159 },
          { label: 'P90', color: [16, 185, 129] as [number, number, number], x: 174 },
        ];
        lgItems.forEach((lg) => {
          doc.setFillColor(lg.color[0], lg.color[1], lg.color[2]);
          doc.rect(lg.x, hY + 3.2, 2.3, 2.3, 'F');
          doc.setTextColor(51, 65, 85);
          doc.text(lg.label, lg.x + 3.2, hY + 5.1);
        });
      }

      const fixedByYear = new Map<number, typeof historicSim.runResults[number]>(
        (historicFixedSim?.runResults || []).map((r) => [r.startYear, r] as [number, typeof historicSim.runResults[number]])
      );
      const hasFixedMatrixCol = Boolean(historicFixedSim && fixedByYear.size > 0);

      const renderHistStatusCell = (res: typeof historicSim.runResults[number], xRight: number, yPos: number, compact: boolean) => {
        if (res.isSuccess) {
          doc.setTextColor(22, 101, 52);
          doc.setFont('helvetica', 'bold');
          doc.text('Sustained', xRight, yPos, { align: 'right' });
        } else if ((res.depletedAtAge !== null && res.depletedAtAge < primaryAccessAge) || res.minPotBalance > 1000) {
          doc.setTextColor(180, 83, 9);
          doc.setFont('helvetica', 'bold');
          const lbl = compact
            ? `Bridge (${res.depletedAtAge ?? '?'})`
            : `Bridge Gap${res.depletedAtAge ? ` (Age ${res.depletedAtAge})` : ''}`;
          doc.text(lbl, xRight, yPos, { align: 'right' });
        } else {
          doc.setTextColor(225, 29, 72);
          doc.setFont('helvetica', 'bold');
          const lbl = compact
            ? `Depleted (${res.depletedAtAge ?? '?'})`
            : `Depleted${res.depletedAtAge ? ` (Age ${res.depletedAtAge})` : ''}`;
          doc.text(lbl, xRight, yPos, { align: 'right' });
        }
      };

      const renderMatrixTable = (resultsChunk: typeof historicSim.runResults) => {
        let h2Y = 22;

        // Header Bar
        doc.setFillColor(30, 41, 59);
        doc.rect(14, h2Y, 182, 6, 'F');
        doc.setTextColor(255, 255, 255);
        doc.setFontSize(hasFixedMatrixCol ? 6.9 : 7.5);
        doc.setFont('helvetica', 'bold');
        doc.text('Start Year', 16, h2Y + 4.2);
        doc.text('Historical Market Context / Event', hasFixedMatrixCol ? 31 : 35, h2Y + 4.2);
        if (hasFixedMatrixCol) {
          doc.text('Final Real', 115, h2Y + 4.2, { align: 'right' });
          doc.text('Min Real', 138, h2Y + 4.2, { align: 'right' });
          doc.text('Flex Status', 166, h2Y + 4.2, { align: 'right' });
          doc.text('Fixed Status', 194.5, h2Y + 4.2, { align: 'right' });
        } else {
          doc.text('Final Real Wealth', 112, h2Y + 4.2);
          doc.text('Min Real Balance', 140, h2Y + 4.2);
          doc.text('Status', 194, h2Y + 4.2, { align: 'right' });
        }

        h2Y += 6;
        doc.setFontSize(6.4);

        resultsChunk.forEach((res, idx) => {
          if (idx % 2 === 1) {
            doc.setFillColor(slateLight[0], slateLight[1], slateLight[2]);
            doc.rect(14, h2Y, 182, 5, 'F');
          }

          doc.setTextColor(51, 65, 85);
          doc.setFont('helvetica', 'bold');
          doc.text(`${res.startYear}`, 16, h2Y + 3.8);
          doc.setFont('helvetica', 'normal');

          const maxEvtLen = hasFixedMatrixCol ? 35 : 40;
          const evtTxt = res.startEvent.length > maxEvtLen ? res.startEvent.substring(0, maxEvtLen - 2) + '...' : res.startEvent;
          doc.text(evtTxt, hasFixedMatrixCol ? 31 : 35, h2Y + 3.8);

          if (hasFixedMatrixCol) {
            doc.text(`£${Math.round(res.finalRealBalance).toLocaleString()}`, 115, h2Y + 3.8, { align: 'right' });
            doc.text(`£${Math.round(res.minRealPotBalance ?? res.minPotBalance).toLocaleString()}`, 138, h2Y + 3.8, { align: 'right' });
            renderHistStatusCell(res, 166, h2Y + 3.8, true);
            const fixRes = fixedByYear.get(res.startYear);
            if (fixRes) {
              renderHistStatusCell(fixRes, 194.5, h2Y + 3.8, true);
            } else {
              doc.setTextColor(148, 163, 184);
              doc.setFont('helvetica', 'normal');
              doc.text('—', 194.5, h2Y + 3.8, { align: 'right' });
            }
          } else {
            doc.text(`£${Math.round(res.finalRealBalance).toLocaleString()}`, 112, h2Y + 3.8);
            doc.text(`£${Math.round(res.minRealPotBalance ?? res.minPotBalance).toLocaleString()}`, 140, h2Y + 3.8);
            renderHistStatusCell(res, 194, h2Y + 3.8, false);
          }

          h2Y += 5;
        });
      };

      const chunk1 = historicSim.runResults.slice(0, 38);
      const chunk2 = historicSim.runResults.slice(38);

      const chunk1StartYear = chunk1[0]?.startYear || 1950;
      const chunk1EndYear = chunk1[chunk1.length - 1]?.startYear || 1987;
      const chunk2StartYear = chunk2[0]?.startYear || 1988;
      const chunk2EndYear = chunk2[chunk2.length - 1]?.startYear || 2024;

      // Part 2a: Historic Performance Matrix (Chunk 1)
      doc.addPage();
      curPageNum++;
      renderPageHeader(`Appendix 3 — Historic Matrix (${chunk1StartYear}–${chunk1EndYear})`, curPageNum);
      renderMatrixTable(chunk1);

      // Part 2b: Historic Performance Matrix (Chunk 2)
      doc.addPage();
      curPageNum++;
      renderPageHeader(`Appendix 3 — Historic Matrix (${chunk2StartYear}–${chunk2EndYear})`, curPageNum);
      renderMatrixTable(chunk2);

      // Part 3a & 3b: Historical Returns Dataset (1950–2024 Real Data)
      const calcRealEq = (eq: number, inf: number) => ((1 + eq / 100) / (1 + inf / 100) - 1) * 100;
      const histCount = HISTORIC_MARKET_DATA.length || 1;
      const avgHistEq = HISTORIC_MARKET_DATA.reduce((s, d) => s + d.equityReturn, 0) / histCount;
      const avgHistBond = HISTORIC_MARKET_DATA.reduce((s, d) => s + d.bondReturn, 0) / histCount;
      const avgHistCash = HISTORIC_MARKET_DATA.reduce((s, d) => s + d.cashReturn, 0) / histCount;
      const avgHistCpi = HISTORIC_MARKET_DATA.reduce((s, d) => s + d.inflation, 0) / histCount;
      const avgHistRealEq = HISTORIC_MARKET_DATA.reduce((s, d) => s + calcRealEq(d.equityReturn, d.inflation), 0) / histCount;
      const fmtPct = (v: number) => `${v >= 0 ? '+' : ''}${v.toFixed(1)}%`;

      const renderReturnsDatasetTable = (dataChunk: typeof HISTORIC_MARKET_DATA, includeSummary: boolean, includeMethodologyNote: boolean) => {
        let rY = 22;

        if (includeSummary) {
          doc.setFillColor(241, 245, 249);
          doc.setDrawColor(203, 213, 225);
          doc.roundedRect(14, rY, 182, 14, 1.5, 1.5, 'FD');

          doc.setFontSize(7.5);
          doc.setFont('helvetica', 'bold');
          doc.setTextColor(30, 41, 59);
          doc.text(`75-Year Historical Returns Dataset (${HISTORIC_MARKET_DATA[0]?.year ?? 1950}–${HISTORIC_MARKET_DATA[HISTORIC_MARKET_DATA.length - 1]?.year ?? 2024} Annual Reference Data) — Arithmetic Averages`, 17, rY + 5);

          doc.setFontSize(7);
          doc.setFont('helvetica', 'normal');
          doc.setTextColor(51, 65, 85);
          doc.text(
            `Nominal Equity: ${fmtPct(avgHistEq)}   |   Nominal Bond: ${fmtPct(avgHistBond)}   |   Cash Yield: ${fmtPct(avgHistCash)}   |   UK CPI/RPI: ${avgHistCpi.toFixed(1)}%   |   Real Equity: ${fmtPct(avgHistRealEq)}`,
            17,
            rY + 10.5
          );
          rY += 17;
        }

        // Table Header Bar
        doc.setFillColor(30, 41, 59);
        doc.rect(14, rY, 182, 6, 'F');
        doc.setTextColor(255, 255, 255);
        doc.setFontSize(7.2);
        doc.setFont('helvetica', 'bold');
        doc.text('Year', 16, rY + 4.2);
        doc.text('Equity %', 42, rY + 4.2, { align: 'right' });
        doc.text('Bond %', 58, rY + 4.2, { align: 'right' });
        doc.text('Cash %', 74, rY + 4.2, { align: 'right' });
        doc.text('UK CPI %', 92, rY + 4.2, { align: 'right' });
        doc.text('Real Eq %', 110, rY + 4.2, { align: 'right' });
        doc.text('Historical Market Context', 115, rY + 4.2);

        rY += 6;
        doc.setFontSize(6.5);

        dataChunk.forEach((row, idx) => {
          if (idx % 2 === 1) {
            doc.setFillColor(slateLight[0], slateLight[1], slateLight[2]);
            doc.rect(14, rY, 182, 5, 'F');
          }

          doc.setTextColor(51, 65, 85);
          doc.setFont('helvetica', 'bold');
          doc.text(`${row.year}`, 16, rY + 3.7);
          doc.setFont('helvetica', 'normal');

          // Equity % (color-coded)
          if (row.equityReturn >= 0) {
            doc.setTextColor(22, 101, 52);
          } else {
            doc.setTextColor(225, 29, 72);
          }
          doc.text(fmtPct(row.equityReturn), 42, rY + 3.7, { align: 'right' });

          doc.setTextColor(51, 65, 85);
          doc.text(fmtPct(row.bondReturn), 58, rY + 3.7, { align: 'right' });
          doc.text(`${row.cashReturn.toFixed(1)}%`, 74, rY + 3.7, { align: 'right' });
          doc.text(`${row.inflation.toFixed(1)}%`, 92, rY + 3.7, { align: 'right' });

          const realEq = calcRealEq(row.equityReturn, row.inflation);
          if (realEq >= 0) {
            doc.setTextColor(22, 101, 52);
          } else {
            doc.setTextColor(225, 29, 72);
          }
          doc.text(fmtPct(realEq), 110, rY + 3.7, { align: 'right' });

          doc.setTextColor(71, 85, 105);
          const ctxTxt = row.event.length > 46 ? row.event.substring(0, 44) + '...' : row.event;
          doc.text(ctxTxt, 115, rY + 3.7);

          rY += 5;
        });

        if (includeMethodologyNote) {
          rY += 5;
          doc.setFontSize(6.8);
          doc.setFont('helvetica', 'italic');
          doc.setTextColor(100, 116, 139);
          doc.text(
            'Note: Equity, Bond, and Cash figures are annual nominal total returns (%). Real Eq % is computed via the Fisher equation: ((1 + Nominal Equity) / (1 + UK CPI)) - 1.',
            14,
            rY
          );
          doc.text(
            'Each of the 75 stress-test sequences starts at its designated historical year (1950–2024) and steps sequentially through the dataset, wrapping after 2024.',
            14,
            rY + 4
          );
        }
      };

      const dataChunk1 = HISTORIC_MARKET_DATA.slice(0, 38);
      const dataChunk2 = HISTORIC_MARKET_DATA.slice(38);

      doc.addPage();
      curPageNum++;
      renderPageHeader(`Appendix 3 — Historical Returns (${dataChunk1[0]?.year ?? 1950}–${dataChunk1[dataChunk1.length - 1]?.year ?? 1987})`, curPageNum);
      renderReturnsDatasetTable(dataChunk1, true, false);

      doc.addPage();
      curPageNum++;
      renderPageHeader(`Appendix 3 — Historical Returns (${dataChunk2[0]?.year ?? 1988}–${dataChunk2[dataChunk2.length - 1]?.year ?? 2024})`, curPageNum);
      renderReturnsDatasetTable(dataChunk2, false, true);

      // =========================================================================
      // APPENDIX 4: MORTGAGE PAYOFF PROJECTION & DEBT AMORTIZATION (ONLY WHEN ACTIVE)
      // =========================================================================
      if (hasActiveMortgageForPdf) {
      doc.addPage();
      curPageNum++;
      renderPageHeader('Appendix 4 — Mortgage Payoff & Debt Amortization', curPageNum);

      let mY = 22;

      const mConfig = profile.mortgage || DEFAULT_MORTGAGE;
      const isMortgageActive = (mConfig.enabled !== false) && (mConfig.currentBalance || 0) > 0;

      const mPropName = mConfig.propertyName || 'Primary Residence';
      const ihtPropVal = profile.ihtSettings?.primaryResidenceValue || 0;
      const mPropVal = isMortgageActive ? (mConfig.propertyValue || ihtPropVal) : (ihtPropVal || mConfig.propertyValue || 0);
      const mCurBal = isMortgageActive ? (mConfig.currentBalance || 0) : 0;
      const mRatePct = isMortgageActive ? (mConfig.interestRatePercent || 0) : 0;
      const mTermYrs = isMortgageActive ? (mConfig.remainingTermYears || 0) : 0;
      const mTermMos = isMortgageActive ? (mConfig.remainingTermMonths || 0) : 0;
      const mRepType = mConfig.repaymentType || 'repayment';
      const mRegOverpay = isMortgageActive ? (mConfig.regularMonthlyOverpayment || 0) : 0;
      const mLumpSums = isMortgageActive ? (mConfig.lumpSumOverpayments || []).filter((ls) => ls.enabled) : [];

      const mLtv = (mPropVal > 0 && mCurBal > 0) ? Math.min(100, (mCurBal / mPropVal) * 100) : 0;
      const mEquity = Math.max(0, mPropVal - mCurBal);
      const mRateMo = (mRatePct / 100) / 12;
      const mTotalMos = isMortgageActive ? Math.max(1, (mTermYrs * 12) + mTermMos) : 0;

      let mStdPmt = 0;
      if (mCurBal > 0) {
        if (mRepType === 'interest_only') {
          mStdPmt = mCurBal * mRateMo;
        } else if (mRateMo === 0) {
          mStdPmt = mCurBal / mTotalMos;
        } else {
          mStdPmt = (mCurBal * mRateMo * Math.pow(1 + mRateMo, mTotalMos)) / (Math.pow(1 + mRateMo, mTotalMos) - 1);
        }
      }

      const mEffPmt = isMortgageActive ? (mConfig.customMonthlyPayment || mStdPmt) : 0;
      const mTotalOutflow = mEffPmt + mRegOverpay;

      // Amortization simulation tracking balances across ages
      let mOvBal = mCurBal;
      let mOvInterest = 0;
      let mStdInterest = 0;
      let mStdBal = mCurBal;
      let mOvAgeCleared = isMortgageActive ? (currentAge + Math.ceil(mTotalMos / 12)) : currentAge;
      let mStdAgeCleared = isMortgageActive ? (currentAge + Math.ceil(mTotalMos / 12)) : currentAge;

      let mBalAtAccessOv = 0;
      let mBalAtAccessStd = 0;
      let mBalAtRetOv = 0;
      let mBalAtRetStd = 0;
      let mBalAtSpaOv = 0;
      let mBalAtSpaStd = 0;

      const amortizationCurve: { age: number; stdBal: number; ovBal: number }[] = [];

      if (isMortgageActive && mTotalMos > 0) {
        for (let m = 1; m <= mTotalMos + 60; m++) {
          const age = currentAge + Math.floor((m - 1) / 12);
          const monthInYear = ((m - 1) % 12) + 1;

          // Standard Amortization (Without Overpayments)
          if (mStdBal > 0) {
            const interestStd = mStdBal * mRateMo;
            mStdInterest += interestStd;
            let pmt = mEffPmt;
            if (mRepType === 'interest_only') pmt = interestStd;
            let cap = Math.max(0, pmt - interestStd);
            if (cap > mStdBal) cap = mStdBal;
            mStdBal = Math.max(0, mStdBal - cap);

            if (mStdBal <= 0.01 && mStdAgeCleared === currentAge + Math.ceil(mTotalMos / 12)) {
              mStdAgeCleared = age;
            }
          }

          // Overpaid Amortization (With Overpayments)
          if (mOvBal > 0) {
            const interestOv = mOvBal * mRateMo;
            mOvInterest += interestOv;
            let stdPmt = mEffPmt;
            if (mRepType === 'interest_only') stdPmt = interestOv;

            let lsExtra = 0;
            if (monthInYear === 1) {
              mLumpSums.forEach((ls) => {
                if (ls.age === age) lsExtra += ls.amount;
              });
              if (mConfig.payoffAtRetirement && age === targetAge) {
                lsExtra += mOvBal;
              }
              if (profile.lumpSumTargetPot === 'spend_clear_debt' && age === primaryAccessAge) {
                lsExtra += mOvBal;
              }
            }

            let cap = Math.max(0, (stdPmt - interestOv) + mRegOverpay + lsExtra);
            if (cap > mOvBal) cap = mOvBal;
            mOvBal = Math.max(0, mOvBal - cap);

            if (mOvBal <= 0.01 && mOvAgeCleared === currentAge + Math.ceil(mTotalMos / 12)) {
              mOvAgeCleared = age;
            }
          }

          if (monthInYear === 12 || m === mTotalMos) {
            amortizationCurve.push({ age, stdBal: mStdBal, ovBal: mOvBal });
          }

          if (age === primaryAccessAge && monthInYear === 1) {
            mBalAtAccessOv = mOvBal;
            mBalAtAccessStd = mStdBal;
          }
          if (age === targetAge && monthInYear === 1) {
            mBalAtRetOv = mOvBal;
            mBalAtRetStd = mStdBal;
          }
          if (age === primarySpaAge && monthInYear === 1) {
            mBalAtSpaOv = mOvBal;
            mBalAtSpaStd = mStdBal;
          }
        }
      }

      const mInterestSaved = Math.max(0, mStdInterest - mOvInterest);

      // Card 1: Overview
      doc.setFillColor(248, 250, 252);
      doc.roundedRect(14, mY, 182, 38, 3, 3, 'F');
      doc.setDrawColor(226, 232, 240);
      doc.roundedRect(14, mY, 182, 38, 3, 3, 'D');

      doc.setTextColor(slateDark[0], slateDark[1], slateDark[2]);
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(9.5);
      recordTocPage('s20');
      doc.text(`Mortgage & Property Debt Overview — ${mPropName}`, 18, mY + 6.5);

      doc.setFont('helvetica', 'normal');
      doc.setFontSize(8);
      doc.setTextColor(51, 65, 85);
      doc.text(`• Property Valuation: £${mPropVal.toLocaleString()} | LTV: ${mLtv.toFixed(1)}% | Current Equity: £${mEquity.toLocaleString()}`, 18, mY + 14);
      doc.text(`• Current Debt Balance: ${isMortgageActive ? `£${mCurBal.toLocaleString()} @ ${mRatePct}% APR (${mRepType.toUpperCase()})` : '£0 (Mortgage Switched Off)'}`, 18, mY + 20);
      doc.text(`• Monthly Outflow: ${isMortgageActive ? `£${Math.round(mEffPmt).toLocaleString()}/mo standard + £${mRegOverpay.toLocaleString()}/mo overpayment = £${Math.round(mTotalOutflow).toLocaleString()}/mo` : '£0/mo'}`, 18, mY + 26);
      doc.text(`• Strategy Status: ${isMortgageActive ? `£${Math.round(mInterestSaved).toLocaleString()} interest saved | Debt Cleared Age: Age ${mOvAgeCleared} (${Math.max(0, mStdAgeCleared - mOvAgeCleared)} yrs early)` : 'No active mortgage debt. 100% Cleared.'}`, 18, mY + 32);

      mY += 44;

      // Table: Key Milestone Debt Balances (Details With & Without Overpayments)
      doc.setFillColor(30, 41, 59);
      doc.rect(14, mY, 182, 6.5, 'F');
      doc.setTextColor(255, 255, 255);
      doc.setFontSize(7.5);
      doc.setFont('helvetica', 'bold');
      doc.text('Key Milestone', 18, mY + 4.2);
      doc.text('Without Overpayments', 82, mY + 4.2);
      doc.text('With Overpayments', 132, mY + 4.2);
      doc.text('Debt Savings', 170, mY + 4.2);

      mY += 6.5;
      doc.setFontSize(7.5);
      doc.setFont('helvetica', 'normal');

      const mMilestones = [
        {
          milestone: `Private Pension Access (Age ${primaryAccessAge})`,
          stdBal: isMortgageActive ? mBalAtAccessStd : 0,
          ovBal: isMortgageActive ? mBalAtAccessOv : 0,
        },
        {
          milestone: `Target Retirement (Age ${targetAge})`,
          stdBal: isMortgageActive ? mBalAtRetStd : 0,
          ovBal: isMortgageActive ? mBalAtRetOv : 0,
        },
        {
          milestone: `State Pension Access (Age ${primarySpaAge})`,
          stdBal: isMortgageActive ? mBalAtSpaStd : 0,
          ovBal: isMortgageActive ? mBalAtSpaOv : 0,
        },
        {
          milestone: `Payoff Age (Std: Age ${mStdAgeCleared} vs Overpaid: Age ${mOvAgeCleared})`,
          stdBal: 0,
          ovBal: 0,
          isPayoffRow: true,
        },
      ];

      mMilestones.forEach((row, idx) => {
        if (idx % 2 === 1) {
          doc.setFillColor(slateLight[0], slateLight[1], slateLight[2]);
          doc.rect(14, mY, 182, 5.5, 'F');
        }
        doc.setTextColor(51, 65, 85);
        doc.setFont('helvetica', 'normal');
        doc.text(row.milestone, 18, mY + 4);

        if (row.isPayoffRow) {
          doc.setTextColor(100, 116, 139);
          doc.text(`Age ${mStdAgeCleared}`, 82, mY + 4);
          doc.setTextColor(22, 101, 52);
          doc.setFont('helvetica', 'bold');
          doc.text(`Age ${mOvAgeCleared} (${Math.max(0, mStdAgeCleared - mOvAgeCleared)} yrs early)`, 132, mY + 4);
          doc.text(`£${Math.round(mInterestSaved).toLocaleString()} saved`, 170, mY + 4);
        } else {
          // Std Bal
          if (row.stdBal <= 0) {
            doc.setTextColor(22, 101, 52);
            doc.text('£0 (Cleared)', 82, mY + 4);
          } else {
            doc.setTextColor(51, 65, 85);
            doc.text(`£${Math.round(row.stdBal).toLocaleString()}`, 82, mY + 4);
          }

          // Overpaid Bal
          if (row.ovBal <= 0) {
            doc.setTextColor(22, 101, 52);
            doc.setFont('helvetica', 'bold');
            doc.text('£0 (Cleared Early)', 132, mY + 4);
          } else {
            doc.setTextColor(225, 29, 72);
            doc.setFont('helvetica', 'bold');
            doc.text(`£${Math.round(row.ovBal).toLocaleString()}`, 132, mY + 4);
          }

          // Savings
          const diff = Math.max(0, row.stdBal - row.ovBal);
          doc.setFont('helvetica', 'bold');
          doc.setTextColor(16, 185, 129);
          doc.text(diff > 0 ? `-£${Math.round(diff).toLocaleString()}` : '£0', 170, mY + 4);
        }
        doc.setFont('helvetica', 'normal');
        mY += 5.5;
      });

      mY += 8;

      // Chart: Mortgage Payoff Projection & Debt Amortization (Only if active)
      if (isMortgageActive && mCurBal > 0) {
        doc.setFillColor(30, 41, 59);
        doc.rect(14, mY, 182, 6, 'F');
        doc.setTextColor(255, 255, 255);
        doc.setFontSize(8);
        doc.setFont('helvetica', 'bold');
        doc.text('Chart: Mortgage Payoff Projection & Debt Amortization Curve', 18, mY + 4.2);

        mY += 6;
        const mChartH = 85;
        doc.setFillColor(255, 255, 255);
        doc.rect(14, mY, 182, mChartH, 'F');
        doc.setDrawColor(226, 232, 240);
        doc.rect(14, mY, 182, mChartH, 'D');

        if (amortizationCurve.length > 0) {
          const mMaxYVal = Math.max(mCurBal, 100000);
          const mChartXStart = 26;
          const mChartW = 182 - 32;
          const mChartYBase = mY + mChartH - 14;
          const mChartMaxH = mChartH - 24;

          // Y Gridlines
          doc.setDrawColor(241, 245, 249);
          doc.setLineWidth(0.3);
          [0, 0.25, 0.5, 0.75, 1.0].forEach((ratio) => {
            const gridY = mChartYBase - ratio * mChartMaxH;
            doc.line(26, gridY, 190, gridY);
            doc.setFontSize(5.5);
            doc.setTextColor(148, 163, 184);
            doc.text(`£${Math.round((ratio * mMaxYVal) / 1000)}k`, 15, gridY + 1.5);
          });

          // Draw Standard Curve (Gray)
          doc.setDrawColor(148, 163, 184);
          doc.setLineWidth(0.8);
          for (let i = 0; i < amortizationCurve.length - 1; i++) {
            const x1 = mChartXStart + (i / (amortizationCurve.length - 1)) * mChartW;
            const y1 = mChartYBase - (amortizationCurve[i].stdBal / mMaxYVal) * mChartMaxH;
            const x2 = mChartXStart + ((i + 1) / (amortizationCurve.length - 1)) * mChartW;
            const y2 = mChartYBase - (amortizationCurve[i + 1].stdBal / mMaxYVal) * mChartMaxH;
            doc.line(x1, y1, x2, y2);
          }

          // Draw Overpaid Curve (Emerald)
          doc.setDrawColor(16, 185, 129);
          doc.setLineWidth(1.4);
          for (let i = 0; i < amortizationCurve.length - 1; i++) {
            const x1 = mChartXStart + (i / (amortizationCurve.length - 1)) * mChartW;
            const y1 = mChartYBase - (amortizationCurve[i].ovBal / mMaxYVal) * mChartMaxH;
            const x2 = mChartXStart + ((i + 1) / (amortizationCurve.length - 1)) * mChartW;
            const y2 = mChartYBase - (amortizationCurve[i + 1].ovBal / mMaxYVal) * mChartMaxH;
            doc.line(x1, y1, x2, y2);
          }

          // Dashed Vertical Reference Lines for Milestones
          const drawMilestoneLine = (age: number, label: string, color: [number, number, number]) => {
            const idx = amortizationCurve.findIndex((c) => c.age >= age);
            if (idx >= 0) {
              const x = mChartXStart + (idx / (amortizationCurve.length - 1)) * mChartW;
              doc.setDrawColor(color[0], color[1], color[2]);
              doc.setLineWidth(0.6);
              for (let ly = mChartYBase - mChartMaxH + 6; ly < mChartYBase; ly += 3) {
                doc.line(x, ly, x, Math.min(ly + 1.5, mChartYBase));
              }
              doc.setFontSize(6);
              doc.setTextColor(color[0], color[1], color[2]);
              doc.setFont('helvetica', 'bold');
              doc.text(label, Math.max(26, Math.min(160, x - 10)), mChartYBase - mChartMaxH + 4);
            }
          };

          drawMilestoneLine(primaryAccessAge, `Priv Pen (Age ${primaryAccessAge})`, [180, 83, 9]);
          drawMilestoneLine(targetAge, `Retire (Age ${targetAge})`, [16, 185, 129]);
          drawMilestoneLine(primarySpaAge, `State Pen (Age ${primarySpaAge})`, [79, 70, 229]);

          // X-axis age ticks
          for (let i = 0; i < amortizationCurve.length; i += 5) {
            const x = mChartXStart + (i / (amortizationCurve.length - 1)) * mChartW;
            doc.setFontSize(5.5);
            doc.setTextColor(100, 116, 139);
            doc.text(`Age ${amortizationCurve[i].age}`, x - 3, mChartYBase + 5);
          }

          // Legend
          doc.setFontSize(6.5);
          doc.setTextColor(148, 163, 184); doc.text('— Standard Amortization', 120, mY + 8);
            doc.setTextColor(16, 185, 129); doc.setFont('helvetica', 'bold'); doc.text('— Strategy Overpayment Balance', 152, mY + 8);
          }
          
          // =========================================================================
          // ARBITRAGE STRATEGY SECTION
          // =========================================================================
          mY += 95; // Move cursor below the chart

          const expectedInvestmentReturn = profile.potReturnOverrides?.enabled 
              ? (profile.potReturnOverrides.stocksAndSharesIsaReturn || 5.0)
              : (profile.postRetirementReturn || 5.0);
              
          const annualOverpayment = mRegOverpay * 12;
          const penaltyFreeAllowance = mConfig.ercEnabled ? mCurBal * ((mConfig.ercThresholdPercent || 10) / 100) : Infinity;
          const incursERC = mConfig.ercEnabled && annualOverpayment > penaltyFreeAllowance;
          const effectiveMortgageCost = incursERC ? mRatePct + (mConfig.ercPercent || 0) : mRatePct;
          const isBetterToInvest = expectedInvestmentReturn > effectiveMortgageCost;

          const mortgageYears = mConfig.remainingTermYears || 10;
          const years = Math.max(1, mortgageYears);
          const rMort = (effectiveMortgageCost / 100) / 12;
          const rConfig = (expectedInvestmentReturn / 100) / 12;
          const rLow = (Math.max(1, expectedInvestmentReturn - 3) / 100) / 12;
          const rHigh = ((expectedInvestmentReturn + 3) / 100) / 12;

          const hasLumpSumsWithinTerm = mLumpSums.some(ls => ls.age >= currentAge && ls.age <= currentAge + years);
          const isHypothetical = mRegOverpay === 0 && !hasLumpSumsWithinTerm;
          const monthlySurplus = isHypothetical ? 500 : mRegOverpay;

          let overpayBal = 0, configBal = 0, lowBal = 0, highBal = 0;
          for(let y = 1; y <= years; y++) {
            const currentAgeLoop = currentAge + y - 1;
            overpayBal = overpayBal * Math.pow(1 + rMort, 12);
            configBal = configBal * Math.pow(1 + rConfig, 12);
            lowBal = lowBal * Math.pow(1 + rLow, 12);
            highBal = highBal * Math.pow(1 + rHigh, 12);

            if (monthlySurplus > 0) {
              overpayBal += rMort === 0 ? monthlySurplus * 12 : monthlySurplus * ((Math.pow(1 + rMort, 12) - 1) / rMort);
              configBal += rConfig === 0 ? monthlySurplus * 12 : monthlySurplus * ((Math.pow(1 + rConfig, 12) - 1) / rConfig);
              lowBal += rLow === 0 ? monthlySurplus * 12 : monthlySurplus * ((Math.pow(1 + rLow, 12) - 1) / rLow);
              highBal += rHigh === 0 ? monthlySurplus * 12 : monthlySurplus * ((Math.pow(1 + rHigh, 12) - 1) / rHigh);
            }

            const yearLumpSums = mLumpSums.filter(ls => ls.age === currentAgeLoop).reduce((sum, ls) => sum + ls.amount, 0);
            if (yearLumpSums > 0 && !isHypothetical) {
              overpayBal += yearLumpSums;
              configBal += yearLumpSums;
              lowBal += yearLumpSums;
              highBal += yearLumpSums;
            }
          }

          const finalOverpay = Math.round(overpayBal);
          const finalInvest = Math.round(configBal);
          const difference = Math.abs(finalInvest - finalOverpay);

          doc.setFillColor(30, 41, 59);
          doc.rect(14, mY, 182, 6, 'F');
          doc.setTextColor(255, 255, 255);
          doc.setFontSize(8);
          doc.setFont('helvetica', 'bold');
          doc.text('Overpay vs Invest Arbitrage Strategy', 18, mY + 4.2);
          
          mY += 10;
          
          doc.setFont('helvetica', 'bold');
          doc.setTextColor(slateDark[0], slateDark[1], slateDark[2]);
          doc.setFontSize(9);
          doc.text(isBetterToInvest ? 'Verdict: Investing Captures the Yield Spread' : 'Verdict: Overpaying Guarantees the Best Return', 14, mY);
          
          doc.setFont('helvetica', 'normal');
          doc.setFontSize(7.5);
          doc.setTextColor(51, 65, 85);
          mY += 5;
          doc.text(`Effective mortgage cost is ${effectiveMortgageCost.toFixed(2)}%${incursERC ? ` (includes ${mConfig.ercPercent}% ERC penalty)` : ''}. Expected tax-free return is ${expectedInvestmentReturn.toFixed(2)}%.`, 14, mY);
          mY += 4;
          doc.text(isBetterToInvest 
            ? `Invest surplus to generate an extra £${difference.toLocaleString()} over ${years} years.`
            : `Overpay debt to save an extra £${difference.toLocaleString()} over ${years} years.`, 14, mY);
            
          mY += 8;
          
          // Draw the Summary Table
          doc.setFillColor(248, 250, 252);
          doc.rect(14, mY, 182, 6, 'F');
          doc.setDrawColor(226, 232, 240);
          doc.rect(14, mY, 182, 6, 'D');
          
          doc.setFont('helvetica', 'bold');
          doc.setTextColor(slateDark[0], slateDark[1], slateDark[2]);
          doc.text('Financial Strategy', 18, mY + 4.2);
          doc.text('Assumed Rate', 85, mY + 4.2);
          doc.text('Projected Value', 125, mY + 4.2);
          doc.text('Net Gain vs Overpaying', 160, mY + 4.2);
          
          const addArbitrageRow = (label, rate, val, highlight) => {
            mY += 6;
            if (highlight) {
              doc.setFillColor(238, 242, 255); // indigo-50
              doc.rect(14, mY, 182, 6, 'F');
            }
            doc.setDrawColor(226, 232, 240);
            doc.rect(14, mY, 182, 6, 'D');
            
            doc.setFont('helvetica', highlight ? 'bold' : 'normal');
            doc.setTextColor(highlight ? 79 : 51, highlight ? 70 : 65, highlight ? 229 : 85); // indigo-600 or slate-700
            doc.text(label, 18, mY + 4.2);
            doc.text(`${rate.toFixed(2)}%`, 85, mY + 4.2);
            doc.text(`£${Math.round(val).toLocaleString()}`, 125, mY + 4.2);
            
            const gain = val - finalOverpay;
            if (gain === 0) {
              doc.setTextColor(148, 163, 184);
              doc.text('Baseline', 160, mY + 4.2);
            } else {
              doc.setTextColor(gain > 0 ? 16 : 225, gain > 0 ? 185 : 29, gain > 0 ? 129 : 72); // emerald-600 or rose-600
              doc.text(`${gain > 0 ? '+' : '-'}£${Math.abs(Math.round(gain)).toLocaleString()}`, 160, mY + 4.2);
            }
          };
          
          addArbitrageRow('Overpay Debt (Guaranteed)', effectiveMortgageCost, finalOverpay, false);
          addArbitrageRow('Invest (Low Scenario)', Math.max(1, expectedInvestmentReturn - 3), lowBal, false);
          addArbitrageRow('Invest (Your Configured)', expectedInvestmentReturn, finalInvest, true);
          addArbitrageRow('Invest (High Scenario)', expectedInvestmentReturn + 3, highBal, false);
          
          mY += 10;
          doc.setFontSize(7);
          doc.setTextColor(100, 116, 139);
          doc.setFont('helvetica', 'normal');
          doc.text('Important Note: Overpaying your mortgage provides a 100% guaranteed, tax-free return equal to your mortgage interest rate.', 14, mY);
          doc.text('Investing in the stock market carries inherent risk; your capital can go down as well as up, and actual returns will fluctuate year over year.', 14, mY + 3.5);
        } else {
        doc.setFillColor(248, 250, 252);
        doc.roundedRect(14, mY, 182, 18, 3, 3, 'F');
        doc.setDrawColor(226, 232, 240);
        doc.roundedRect(14, mY, 182, 18, 3, 3, 'D');
        doc.setTextColor(51, 65, 85);
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(8.5);
        doc.text('Mortgage Debt Switched Off', 18, mY + 6.5);
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(7.5);
      }
      } // end if (hasActiveMortgageForPdf)

      // =========================================================================
      // APPENDIX 5: CASH FLOW SANKEY WATERFALL DIAGRAMS
      // =========================================================================
      sankeyMilestones.forEach((mItem, mIdx) => {
        doc.addPage();
        curPageNum++;
        recordTocPage('s21');
        const sankeyBasisShort = 'Nominal £ — CSV Reconciled';
        renderPageHeader(
          totalSankeyPages > 1
            ? `Appendix ${hasActiveMortgageForPdf ? 5 : 4} — Cash Flow Sankey (${sankeyBasisShort}, ${mIdx + 1}/${totalSankeyPages})`
            : `Appendix ${hasActiveMortgageForPdf ? 5 : 4} — Cash Flow Sankey (${sankeyBasisShort})`,
          curPageNum
        );

        let skY = 24;

        // Header Title Box
        doc.setFillColor(248, 250, 252);
        doc.roundedRect(14, skY, 182, 19, 3, 3, 'F');
        doc.setDrawColor(203, 213, 225);
        doc.roundedRect(14, skY, 182, 19, 3, 3, 'D');

        doc.setTextColor(slateDark[0], slateDark[1], slateDark[2]);
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(mItem.title.length > 52 ? 8.5 : 10);
        const cleanSankeyTitle = mItem.title.length > 62 ? `${mItem.title.slice(0, 60)}...` : mItem.title;
        doc.text(cleanSankeyTitle, 18, skY + 7);

        // Phase badge
        doc.setFillColor(241, 245, 249);
        doc.roundedRect(144, skY + 3.5, 48, 5.5, 2, 2, 'F');
        doc.setDrawColor(203, 213, 225);
        doc.roundedRect(144, skY + 3.5, 48, 5.5, 2, 2, 'D');
        doc.setTextColor(15, 118, 110);
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(6.2);
        const cleanPhaseLabel = mItem.phaseLabel.length > 32 ? `${mItem.phaseLabel.slice(0, 30)}...` : mItem.phaseLabel;
        doc.text(cleanPhaseLabel, 146, skY + 7.2);

        doc.setFont('helvetica', 'normal');
        doc.setFontSize(7.2);
        doc.setTextColor(100, 116, 139);
        const cleanSankeySub = mItem.subtitle.length > 112 ? `${mItem.subtitle.slice(0, 110)}...` : mItem.subtitle;
        doc.text(cleanSankeySub, 18, skY + 14);

        skY += 22;

        // Compute Sankey Data and Layout in Nominal £ so every figure reconciles 1-to-1 with the Annual CSV & Excel Ledger
        const sankeyNominalProfile: UserProfile = { ...profile, adjustForInflation: false };
        const sankeyData = computeCashFlowSankeyData(
          sankeyNominalProfile,
          pots,
          projections,
          mItem.age,
          mItem.viewMode
        );

        // Summary Metric Strip
        if (sankeyData) {
          const metricBoxW = 42.5;
          const metricBoxH = 15;
          const metricsStartY = skY;

          const isRetired = sankeyData.isRetired;

          const cards = isRetired
            ? [
                {
                  label: 'Gross Inflows',
                  val: `£${Math.round(sankeyData.totalGross).toLocaleString()}`,
                  sub: 'Total Cash / Drawdown',
                  color: [14, 165, 233],
                },
                {
                  label: 'Total UK Taxes',
                  val: `£${Math.round(sankeyData.totalTaxes).toLocaleString()}`,
                  sub: `Effective ${sankeyData.metrics.taxRateEffective.toFixed(1)}% Rate`,
                  color: [239, 68, 68],
                },
                {
                  label: 'Net Living Income',
                  val: `£${Math.round(sankeyData.totalNetIncome).toLocaleString()}`,
                  sub: `£${Math.round(sankeyData.totalNetIncome / 12).toLocaleString()}/month`,
                  color: [16, 185, 129],
                },
                {
                  label: 'Guaranteed Floor',
                  val: `£${Math.round(sankeyData.metrics.guaranteedFloor || 0).toLocaleString()}`,
                  sub: 'State + DB + Annuity',
                  color: [139, 92, 246],
                },
              ]
            : [
                {
                  label: 'Gross Inflows',
                  val: `£${Math.round(sankeyData.totalGross).toLocaleString()}`,
                  sub: 'Salary + Empr Pension',
                  color: [14, 165, 233],
                },
                {
                  label: 'Total UK Taxes',
                  val: `£${Math.round(sankeyData.totalTaxes).toLocaleString()}`,
                  sub: `Income Tax & NI (${sankeyData.metrics.taxRateEffective.toFixed(1)}%)`,
                  color: [239, 68, 68],
                },
                {
                  label: 'Net Take-Home Spend',
                  val: `£${Math.round(sankeyData.totalNetIncome).toLocaleString()}`,
                  sub: `£${Math.round(sankeyData.totalNetIncome / 12).toLocaleString()}/month`,
                  color: [16, 185, 129],
                },
                {
                  label: 'Invested Wealth',
                  val: `£${Math.round((sankeyData.metrics.savingsRate ? (sankeyData.totalGross * sankeyData.metrics.savingsRate) / 100 : 0)).toLocaleString()}`,
                  sub: `Savings Rate ${sankeyData.metrics.savingsRate?.toFixed(1) || 0}%`,
                  color: [99, 102, 241],
                },
              ];

          cards.forEach((card, cIdx) => {
            const cx = 14 + cIdx * (metricBoxW + 4);
            doc.setFillColor(255, 255, 255);
            doc.roundedRect(cx, metricsStartY, metricBoxW, metricBoxH, 2, 2, 'F');
            doc.setDrawColor(226, 232, 240);
            doc.roundedRect(cx, metricsStartY, metricBoxW, metricBoxH, 2, 2, 'D');

            doc.setFillColor(card.color[0], card.color[1], card.color[2]);
            doc.rect(cx, metricsStartY, 2, metricBoxH, 'F');

            doc.setFontSize(6);
            doc.setTextColor(100, 116, 139);
            doc.setFont('helvetica', 'bold');
            doc.text(card.label.toUpperCase(), cx + 5, metricsStartY + 4.2);

            doc.setFontSize(8.5);
            doc.setTextColor(slateDark[0], slateDark[1], slateDark[2]);
            doc.setFont('helvetica', 'bold');
            doc.text(card.val, cx + 5, metricsStartY + 9.5);

            doc.setFontSize(5.5);
            doc.setTextColor(148, 163, 184);
            doc.setFont('helvetica', 'normal');
            doc.text(card.sub, cx + 5, metricsStartY + 13.2);
          });

          skY += 18;
        }

        // Sankey Diagram Canvas Box
        const sankeyBoxH = 175;
        doc.setFillColor(255, 255, 255);
        doc.roundedRect(14, skY, 182, sankeyBoxH, 3, 3, 'F');
        doc.setDrawColor(203, 213, 225);
        doc.roundedRect(14, skY, 182, sankeyBoxH, 3, 3, 'D');

        // Column Titles Bar inside Sankey Box
        doc.setFontSize(6.5);
        doc.setFont('helvetica', 'bold');
        doc.setTextColor(148, 163, 184);
        doc.text('1. GROSS INFLOWS', 22, skY + 6);
        doc.text('2. GROSS INFLOW HUB', 74, skY + 6, { align: 'center' });
        doc.text('3. TAXES & NET CASH', 126, skY + 6, { align: 'center' });
        doc.text('4. ALLOCATIONS', 182, skY + 6, { align: 'right' });

        // Draw Sankey Flow Links and Nodes
        const canvasX = 14;
        const canvasY = skY + 8;
        const canvasW = 182;
        const canvasH = sankeyBoxH - 12;

        const sankeyLayout = sankeyData
          ? computeSankeyLayout(sankeyData, canvasW, canvasH, 8, 8, 5, 5, 3.5)
          : null;

        if (sankeyLayout && sankeyData && sankeyData.nodes.length > 0) {
          // 1. Draw Links / Ribbons
          sankeyLayout.linkPaths.forEach((link) => {
            const rgb = hexToRgb(link.color);
            const linkFillR = Math.round(rgb[0] * 0.35 + 255 * 0.65);
            const linkFillG = Math.round(rgb[1] * 0.35 + 255 * 0.65);
            const linkFillB = Math.round(rgb[2] * 0.35 + 255 * 0.65);

            const linkStrokeR = Math.round(rgb[0] * 0.6 + 255 * 0.4);
            const linkStrokeG = Math.round(rgb[1] * 0.6 + 255 * 0.4);
            const linkStrokeB = Math.round(rgb[2] * 0.6 + 255 * 0.4);

            if (link.coords) {
              const { x0, y0, x1, y3, y2, y1, dx } = link.coords;
              const px0 = canvasX + x0;
              const py0 = canvasY + y0;
              const px1 = canvasX + x1;
              const py3 = canvasY + y3;
              const py2 = canvasY + y2;
              const py1 = canvasY + y1;
              const pdx = dx;

              const polyPoints: { x: number; y: number }[] = [];
              const steps = 18;

              // Top Bezier curve: (px0, py0) -> (px1, py3)
              for (let s = 0; s <= steps; s++) {
                const t = s / steps;
                const mt = 1 - t;
                const mt2 = mt * mt;
                const mt3 = mt2 * mt;
                const t2 = t * t;
                const t3 = t2 * t;

                const topX = mt3 * px0 + 3 * mt2 * t * (px0 + pdx) + 3 * mt * t2 * (px1 - pdx) + t3 * px1;
                const topY = mt3 * py0 + 3 * mt2 * t * py0 + 3 * mt * t2 * py3 + t3 * py3;
                polyPoints.push({ x: topX, y: topY });
              }

              // Bottom Bezier curve: (px1, py2) -> (px0, py1)
              for (let s = 0; s <= steps; s++) {
                const t = s / steps;
                const mt = 1 - t;
                const mt2 = mt * mt;
                const mt3 = mt2 * mt;
                const t2 = t * t;
                const t3 = t2 * t;

                const botX = mt3 * px1 + 3 * mt2 * t * (px1 - pdx) + 3 * mt * t2 * (px0 + pdx) + t3 * px0;
                const botY = mt3 * py2 + 3 * mt2 * t * py2 + 3 * mt * t2 * py1 + t3 * py1;
                polyPoints.push({ x: botX, y: botY });
              }

              if (polyPoints.length > 1) {
                const startPt = polyPoints[0];
                const relativeVectors: [number, number][] = [];
                for (let k = 1; k < polyPoints.length; k++) {
                  relativeVectors.push([
                    polyPoints[k].x - polyPoints[k - 1].x,
                    polyPoints[k].y - polyPoints[k - 1].y,
                  ]);
                }

                doc.setFillColor(linkFillR, linkFillG, linkFillB);
                doc.setDrawColor(linkStrokeR, linkStrokeG, linkStrokeB);
                doc.setLineWidth(0.15);
                try {
                  doc.lines(relativeVectors, startPt.x, startPt.y, [1, 1], 'FD', true);
                } catch {
                  // Fallback
                  const fallbackLines = [
                    [px1 - px0, py3 - py0],
                    [0, py2 - py3],
                    [px0 - px1, py1 - py2],
                  ];
                  doc.lines(fallbackLines, px0, py0, [1, 1], 'FD', true);
                }
              }
            }
          });

          // 2. Draw Nodes
          sankeyLayout.nodePositions.forEach((pos) => {
            const nodeRgb = hexToRgb(pos.node.color);
            const nx = canvasX + pos.x;
            const ny = canvasY + pos.y;
            const nw = pos.width;
            const nh = pos.height;

            // Node colored rounded rectangle
            doc.setFillColor(nodeRgb[0], nodeRgb[1], nodeRgb[2]);
            doc.setDrawColor(Math.round(nodeRgb[0] * 0.7), Math.round(nodeRgb[1] * 0.7), Math.round(nodeRgb[2] * 0.7));
            doc.setLineWidth(0.3);
            doc.roundedRect(nx, ny, nw, nh, 1, 1, 'FD');

            const displayAmount = `£${Math.round(pos.node.amount).toLocaleString()}`;
            doc.setFontSize(5.0);
            doc.setFont('helvetica', 'bold');
            const labelLines = doc.splitTextToSize(pos.node.label, 42);

            // Text Labels per column
            if (pos.node.column === 0) {
              const labelX = nx + nw + 2;
              const labelY = ny + Math.max(3, nh / 2);

              doc.setFontSize(5.0);
              doc.setFont('helvetica', 'bold');
              doc.setTextColor(15, 23, 42);
              doc.text(labelLines.slice(0, 2), labelX, labelY - (labelLines.length > 1 ? 2.5 : 1));

              doc.setFontSize(4.7);
              doc.setFont('helvetica', 'normal');
              doc.setTextColor(71, 85, 105);
              doc.text(displayAmount, labelX, labelY + (labelLines.length > 1 ? 3.5 : 2.5));
            } else if (pos.node.column === 1) {
              doc.setFontSize(5.2);
              doc.setFont('helvetica', 'bold');
              doc.setTextColor(15, 23, 42);
              doc.text(pos.node.label, nx + nw / 2, ny - 2, { align: 'center' });

              // High-contrast dark value on crisp white pill centered on hub (or below if short)
              if (nh >= 12) {
                const pillW = Math.max(14, displayAmount.length * 1.45 + 3);
                const pillY = ny + nh / 2 - 2.3;
                doc.setFillColor(255, 255, 255);
                doc.roundedRect(nx + nw / 2 - pillW / 2, pillY, pillW, 4.6, 1, 1, 'F');
                doc.setTextColor(15, 23, 42);
                doc.setFontSize(4.8);
                doc.setFont('helvetica', 'bold');
                doc.text(displayAmount, nx + nw / 2, pillY + 3.2, { align: 'center' });
              } else {
                doc.setTextColor(51, 65, 85);
                doc.setFontSize(4.8);
                doc.setFont('helvetica', 'bold');
                doc.text(displayAmount, nx + nw / 2, ny + nh + 3, { align: 'center' });
              }
            } else if (pos.node.column === 2) {
              const labelX = nx + nw + 2;
              const labelY = ny + Math.max(3, nh / 2);
              const isTax = pos.node.category === 'deduction';

              doc.setFontSize(5.0);
              doc.setFont('helvetica', 'bold');
              doc.setTextColor(isTax ? 220 : 15, isTax ? 38 : 23, isTax ? 38 : 42);
              doc.text(labelLines.slice(0, 2), labelX, labelY - (labelLines.length > 1 ? 2.5 : 1));

              doc.setFontSize(4.7);
              doc.setFont('helvetica', 'normal');
              doc.setTextColor(isTax ? 185 : 71, isTax ? 28 : 85, isTax ? 28 : 105);
              doc.text(displayAmount, labelX, labelY + (labelLines.length > 1 ? 3.5 : 2.5));
            } else if (pos.node.column === 3) {
              const labelX = nx - 2;
              const labelY = ny + Math.max(3, nh / 2);

              doc.setFontSize(5.0);
              doc.setFont('helvetica', 'bold');
              doc.setTextColor(15, 23, 42);
              doc.text(labelLines.slice(0, 2), labelX, labelY - (labelLines.length > 1 ? 2.5 : 1), { align: 'right' });

              doc.setFontSize(4.7);
              doc.setFont('helvetica', 'normal');
              doc.setTextColor(71, 85, 105);
              doc.text(displayAmount, labelX, labelY + (labelLines.length > 1 ? 3.5 : 2.5), { align: 'right' });
            }
          });
        }

        skY += sankeyBoxH + 4;

        // Key Milestone Annual Ledger Reconciliation & Classification Bar
        const skRowProj = projections.find((pr) => pr.age === mItem.age);
        const skEmpNet = Math.round(skRowProj?.transitionEmploymentNetPay || 0);
        const skCons = skRowProj?.isRetired
          ? Math.round(Math.min(skRowProj.targetRetirementIncome || 0, skRowProj.netLivingIncome ?? skRowProj.netRetirementIncome ?? 0))
          : Math.round(sankeyData?.totalNetIncome || 0);
        const skTaxNom = Math.round(skRowProj?.totalTaxPaid ?? sankeyData?.totalTaxes ?? 0);
        const skPclsReinv = Math.round(skRowProj?.pclsReinvestedToPots || 0);
        const skGiltCap = Math.round(skRowProj?.giltLadderIncomeReceived || 0);
        const skPipBen = Math.round(skRowProj?.taxFreeFixedIncomeReceived || 0);
        const reconLine1 = sankeyData?.isRetired
          ? `Ledger Reconciliation (Nominal £): Gross Inflows £${Math.round(sankeyData.totalGross).toLocaleString()} - UK Taxes £${skTaxNom.toLocaleString()} = Net £${Math.round(sankeyData.totalNetIncome).toLocaleString()} | Actual Consumption £${skCons.toLocaleString()}${skEmpNet > 0 ? ` | H1 Emp. Net Pay £${skEmpNet.toLocaleString()}` : ''}${skPclsReinv > 0 ? ` | Internal PCLS->ISA £${skPclsReinv.toLocaleString()}` : ''}`
          : `Ledger Reconciliation (Nominal £): Gross Inflows £${Math.round(sankeyData?.totalGross || 0).toLocaleString()} - UK Taxes £${skTaxNom.toLocaleString()} = Net Take-Home & Savings £${Math.round(sankeyData?.totalNetIncome || 0).toLocaleString()} (exact match to Annual CSV Ledger).`;
        const reconLine2 = sankeyData?.isRetired
          ? `Classification Note: Guaranteed Floor (£${Math.round(sankeyData.metrics.guaranteedFloor || 0).toLocaleString()}) covers State + DB + Annuity ONLY. Gilt Maturities (£${skGiltCap.toLocaleString()}) are Return of Invested Capital; Tax-Free Benefits/PIP (£${skPipBen.toLocaleString()}) are Reviewable.`
          : `Classification Note: Separates earned employment income, PAYE Income Tax & National Insurance, employer/employee pension contributions, and ISA/GIA savings.`;

        doc.setFont('helvetica', 'normal');
        doc.setFontSize(5.9);
        const reconWrapped1: string[] = doc.splitTextToSize(reconLine1, 174);
        const reconWrapped2: string[] = doc.splitTextToSize(reconLine2, 174);
        const reconBoxH = 6.5 + (reconWrapped1.length + reconWrapped2.length) * 3.0 + 2.5;

        doc.setFillColor(248, 250, 252);
        doc.roundedRect(14, skY, 182, reconBoxH, 2, 2, 'F');
        doc.setDrawColor(203, 213, 225);
        doc.roundedRect(14, skY, 182, reconBoxH, 2, 2, 'D');

        doc.setFontSize(6.4);
        doc.setFont('helvetica', 'bold');
        doc.setTextColor(slateDark[0], slateDark[1], slateDark[2]);
        doc.text('Annual CSV Ledger Reconciliation & Cash-Flow Classification (Nominal £):', 18, skY + 4.3);

        doc.setFont('helvetica', 'normal');
        doc.setFontSize(5.9);
        doc.setTextColor(71, 85, 105);
        doc.text(reconWrapped1, 18, skY + 8.0);
        doc.setTextColor(100, 116, 139);
        doc.text(reconWrapped2, 18, skY + 8.0 + reconWrapped1.length * 3.0 + 0.8);
      });

      // =========================================================================
      // APPENDIX 6: VISUAL MILESTONE TIMELINE & LIFECYCLE ROADMAP
      // =========================================================================
        doc.addPage();
        curPageNum++;
        renderPageHeader(`Appendix ${hasActiveMortgageForPdf ? 6 : 5} — Visual Milestone Timeline & Roadmap`, curPageNum);

        let tmY = 24;

        // Header Title Box
        doc.setFillColor(248, 250, 252);
        doc.roundedRect(14, tmY, 182, 19, 3, 3, 'F');
        doc.setDrawColor(203, 213, 225);
        doc.roundedRect(14, tmY, 182, 19, 3, 3, 'D');

        doc.setTextColor(slateDark[0], slateDark[1], slateDark[2]);
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(10.5);
        recordTocPage('s22');
      doc.text(`Appendix ${hasActiveMortgageForPdf ? 6 : 5} — Visual Milestone Timeline & Lifecycle Roadmap`, 18, tmY + 7);

        // Phase badge
        doc.setFillColor(238, 242, 255);
        doc.roundedRect(140, tmY + 3.5, 52, 5.5, 2, 2, 'F');
        doc.setDrawColor(199, 210, 254);
        doc.roundedRect(140, tmY + 3.5, 52, 5.5, 2, 2, 'D');
        doc.setTextColor(79, 70, 229);
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(6.5);
        doc.text('Strategic Lifecycle Roadmap', 142, tmY + 7.2);

        doc.setFont('helvetica', 'normal');
        doc.setFontSize(7.5);
        doc.setTextColor(100, 116, 139);
        doc.text('Comprehensive chronological progression across accumulation, decumulation phases, and key financial gates.', 18, tmY + 14);

        tmY += 22;

        // Derive milestones for PDF
        const pdfMilestones: {
          label: string;
          shortLabel: string;
          age: number;
          displayAge?: number;
          year: number;
          color: [number, number, number];
          category: string;
          impact: string;
          owner: string;
          level: number;
        }[] = [];

        const curAge = profile.currentAge || 40;
        const maxLifeAge = Math.max(getProjectionEndAge(profile), profile.lifeExpectancyAge || 0);
        const minAgeSpan = Math.max(18, curAge - 2);
        const totalSpanYears = Math.max(1, maxLifeAge - minAgeSpan);
        const baseYear = new Date().getFullYear();

        // 1. Current Age
        pdfMilestones.push({
          label: 'Current Starting Age',
          shortLabel: 'Current Age',
          age: curAge,
          year: baseYear,
          color: [2, 132, 199],
          category: 'Core',
          impact: 'Baseline savings & asset accumulation start',
          owner: profile.name || 'Primary',
          level: 0,
        });

        // 2. Mortgage Payoff
        if (profile.mortgage?.enabled && profile.mortgage.currentBalance > 0 && profile.mortgage.remainingTermYears > 0) {
          const mPayoffAge = curAge + profile.mortgage.remainingTermYears;
          if (mPayoffAge <= maxLifeAge) {
            const mRate = (profile.mortgage.interestRatePercent || 0) / 100 / 12;
            const mMos = (profile.mortgage.remainingTermYears * 12) + (profile.mortgage.remainingTermMonths || 0);
            const mEstMonthly = profile.mortgage.customMonthlyPayment && profile.mortgage.customMonthlyPayment > 0
              ? profile.mortgage.customMonthlyPayment
              : profile.mortgage.repaymentType === 'interest_only'
              ? profile.mortgage.currentBalance * mRate
              : mRate > 0 && mMos > 0
              ? (profile.mortgage.currentBalance * mRate * Math.pow(1 + mRate, mMos)) / (Math.pow(1 + mRate, mMos) - 1)
              : mMos > 0 ? profile.mortgage.currentBalance / mMos : 0;
            pdfMilestones.push({
              label: 'Mortgage Cleared',
              shortLabel: 'Debt Free',
              age: mPayoffAge,
              year: baseYear + profile.mortgage.remainingTermYears,
              color: [14, 165, 233],
              category: 'Property',
              impact: `+£${Math.round(mEstMonthly * 12).toLocaleString()}/yr freed cash flow`,
              owner: 'Household',
              level: 1,
            });
          }
        }

        // 3. Primary Pension Access (NMPA)
        const pNmpa = getPensionAccessAge(profile);
        pdfMilestones.push({
          label: `${profile.name || 'Primary'} Pension Access (NMPA)`,
          shortLabel: 'Pension Access',
          age: pNmpa,
          year: baseYear + (pNmpa - curAge),
          color: [16, 185, 129],
          category: 'Pension',
          impact: '25% Tax-Free Cash (PCLS) & flexible drawdown unlocked',
          owner: profile.name || 'Primary',
          level: 0,
        });

        // 4. Partner Pension Access (if couple)
        if (isCouple) {
          const partNmpa = getPartnerPensionAccessAge(profile);
          const partOff = (profile.partnerCurrentAge || curAge) - curAge;
          const pAgeAtPartNmpa = partNmpa - partOff;
          pdfMilestones.push({
            label: `${profile.partnerName || 'Partner'} Pension Access`,
            shortLabel: 'Partner NMPA',
            age: pAgeAtPartNmpa,
            displayAge: partNmpa,
            year: baseYear + (pAgeAtPartNmpa - curAge),
            color: [52, 211, 153],
            category: 'Pension',
            impact: 'Partner DC pension pots & PCLS unlocked',
            owner: profile.partnerName || 'Partner',
            level: 1,
          });
        }

        // 5. Target Retirement Primary
        pdfMilestones.push({
          label: `${profile.name || 'Primary'} Target Retirement`,
          shortLabel: 'Retirement',
          age: targetAge,
          displayAge: profile.targetRetirementAge || targetAge,
          year: baseYear + (targetAge - curAge),
          color: [139, 92, 246],
          category: 'Core',
          impact: profile.targetRetirementInputMode === 'date' && profile.targetRetirementDate && /^\d{4}-\d{2}-\d{2}/.test(profile.targetRetirementDate)
            ? `Employment ceases (${profile.targetRetirementDate}); decumulation begins`
            : 'Active employment ceases; decumulation drawdown begins',
          owner: profile.name || 'Primary',
          level: 2,
        });

        // 6. Target Retirement Partner
        if (isCouple && profile.partnerTargetRetirementAge) {
          const partOff = (profile.partnerCurrentAge || curAge) - curAge;
          const pAgeAtPartRet = profile.partnerTargetRetirementAge - partOff;
          if (pAgeAtPartRet !== targetAge) {
            pdfMilestones.push({
              label: `${profile.partnerName || 'Partner'} Target Retirement`,
              shortLabel: 'Partner Retire',
              age: pAgeAtPartRet,
              displayAge: profile.partnerTargetRetirementAge,
              year: baseYear + (pAgeAtPartRet - curAge),
              color: [168, 85, 247],
              category: 'Core',
              impact: 'Partner employment ceases; combined decumulation',
              owner: profile.partnerName || 'Partner',
              level: 3,
            });
          }
        }

        // 7. Property Right-Sizing
        if (profile.propertyDownsizePlan?.enabled) {
          const dsAge = profile.propertyDownsizePlan.downsizeAge || 68;
          pdfMilestones.push({
            label: 'Property Right-Sizing',
            shortLabel: 'Downsize Home',
            age: dsAge,
            year: baseYear + (dsAge - curAge),
            color: [245, 158, 11],
            category: 'Property',
            impact: 'Net equity release injected into liquid retirement pots',
            owner: 'Household',
            level: 1,
          });
        }

        // 8. Primary State Pension
        const pDefYrs = profile.statePensionDeferralYears || 0;
        const pSpa = (profile.statePensionAge || 67) + pDefYrs;
        pdfMilestones.push({
          label: `${profile.name || 'Primary'} State Pension`,
          shortLabel: pDefYrs > 0 ? `SP (+${(pDefYrs * 5.8).toFixed(1)}%)` : 'State Pension',
          age: pSpa,
          year: baseYear + (pSpa - curAge),
          color: [99, 102, 241],
          category: 'Pension',
          impact: pDefYrs > 0 
            ? `DWP State Pension commences (deferred +${pDefYrs}y, +${(pDefYrs * 5.8).toFixed(1)}% boost)`
            : 'DWP State Pension Triple-Lock floor commences',
          owner: profile.name || 'Primary',
          level: 2,
        });

        // 9. Partner State Pension
        if (isCouple && (profile.partnerIncludeStatePension ?? true)) {
          const partDefYrs = profile.partnerStatePensionDeferralYears || 0;
          const partSpa = (profile.partnerStatePensionAge || 67) + partDefYrs;
          const partOff = (profile.partnerCurrentAge || curAge) - curAge;
          const pAgeAtPartSpa = partSpa - partOff;
          pdfMilestones.push({
            label: `${profile.partnerName || 'Partner'} State Pension`,
            shortLabel: partDefYrs > 0 ? `Part. SP (+${(partDefYrs * 5.8).toFixed(1)}%)` : 'Partner State Pen.',
            age: pAgeAtPartSpa,
            displayAge: partSpa,
            year: baseYear + (pAgeAtPartSpa - curAge),
            color: [129, 140, 248],
            category: 'Pension',
            impact: partDefYrs > 0
              ? `Partner DWP State Pension commences (deferred +${partDefYrs}y, +${(partDefYrs * 5.8).toFixed(1)}% boost)`
              : 'Partner DWP State Pension floor commences',
            owner: profile.partnerName || 'Partner',
            level: 3,
          });
        }

        // 10. UK Gilt Ladder Purchase (Primary)
        if (profile.giltLadderConfig?.enabled) {
          const gPurchaseAge = profile.giltLadderConfig.purchaseAge ?? profile.giltLadderConfig.startAge ?? targetAge;
          const gDur = profile.giltLadderConfig.durationYears || 5;
          const gAmt = profile.giltLadderConfig.targetAnnualIncome || 25000;
          pdfMilestones.push({
            label: `${isCouple ? `${profile.name || 'Primary'} ` : ''}UK Gilt Ladder Purchase`,
            shortLabel: 'Gilt Ladder',
            age: gPurchaseAge,
            year: baseYear + (gPurchaseAge - curAge),
            color: [5, 150, 105],
            category: 'Pension',
            impact: `Purchase ${gDur}-yr UK Gilt ladder (£${Math.round(gAmt).toLocaleString()}/yr 0% CGT payout from age ${gPurchaseAge + 1})`,
            owner: profile.name || 'Primary',
            level: 2,
          });
        }

        // 10b. UK Gilt Ladder Purchase (Partner)
        if (isCouple && profile.partnerGiltLadderConfig?.enabled) {
          const partGPurchaseAge = profile.partnerGiltLadderConfig.purchaseAge ?? profile.partnerGiltLadderConfig.startAge ?? (profile.partnerTargetRetirementAge ?? 60);
          const partOff = (profile.partnerCurrentAge || curAge) - curAge;
          const pAgeAtPartGilt = partGPurchaseAge - partOff;
          const gDur = profile.partnerGiltLadderConfig.durationYears || 5;
          const gAmt = profile.partnerGiltLadderConfig.targetAnnualIncome || 25000;
          pdfMilestones.push({
            label: `${profile.partnerName || 'Partner'} UK Gilt Ladder Purchase`,
            shortLabel: 'Partner Gilt',
            age: pAgeAtPartGilt,
            displayAge: partGPurchaseAge,
            year: baseYear + (pAgeAtPartGilt - curAge),
            color: [5, 150, 105],
            category: 'Pension',
            impact: `Purchase ${gDur}-yr UK Gilt ladder (£${Math.round(gAmt).toLocaleString()}/yr 0% CGT payout from ${profile.partnerName || 'Partner'} age ${partGPurchaseAge + 1})`,
            owner: profile.partnerName || 'Partner',
            level: 3,
          });
        }

        // 11. Defined Benefit (DB) Pensions Start
        (profile.dbPensions || []).filter(db => db.enabled && db.annualIncome > 0).forEach(db => {
          const isPart = db.owner === 'partner';
          const pOff = isPart ? (profile.partnerCurrentAge || curAge) - curAge : 0;
          const pAgeAtDb = db.startAge - pOff;
          pdfMilestones.push({
            label: `${db.name || 'DB Pension'} Start`,
            shortLabel: db.name && db.name.length > 14 ? db.name.substring(0, 12) + '..' : (db.name || 'DB Pension'),
            age: pAgeAtDb,
            displayAge: db.startAge,
            year: baseYear + (pAgeAtDb - curAge),
            color: [37, 99, 235],
            category: 'Pension',
            impact: `Guaranteed £${Math.round(db.annualIncome).toLocaleString()}/yr DB pension commences`,
            owner: isPart ? (profile.partnerName || 'Partner') : (profile.name || 'Primary'),
            level: 1,
          });
        });

        // 12. Annuity Purchase (Primary)
        const hasAnnuityExport =
          profile.incomeProductOption === 'annuity' ||
          profile.incomeProductOption === 'hybrid' ||
          (profile.annuityFloorMode && profile.annuityFloorMode !== 'none');

        if (hasAnnuityExport) {
          const annPurchaseAge = profile.annuityPurchaseAge || profile.annuityFloorAge || targetAge;
          const annAllocPct = profile.annuityAllocationPercent || (profile.incomeProductOption === 'hybrid' ? 50 : 100);
          pdfMilestones.push({
            label: `${profile.name || 'Primary'} Annuity Purchase`,
            shortLabel: 'Annuity Purchase',
            age: annPurchaseAge,
            year: baseYear + (annPurchaseAge - curAge),
            color: [217, 119, 6],
            category: 'Pension',
            impact: `Purchase guaranteed lifetime annuity (${annAllocPct}% of pension pot)`,
            owner: profile.name || 'Primary',
            level: 2,
          });
        }

        // 12b. Annuity Purchase (Partner)
        const hasPartAnnuityExport = isCouple && (
          profile.partnerIncomeProductOption === 'annuity' ||
          profile.partnerIncomeProductOption === 'hybrid'
        );
        if (hasPartAnnuityExport) {
          const partAnnPurchaseAge = profile.partnerAnnuityPurchaseAge || (profile.partnerTargetRetirementAge ?? 60);
          const partOff = (profile.partnerCurrentAge || curAge) - curAge;
          const pAgeAtPartAnn = partAnnPurchaseAge - partOff;
          const partAnnAllocPct = profile.partnerAnnuityAllocationPercent || (profile.partnerIncomeProductOption === 'hybrid' ? 50 : 100);
          pdfMilestones.push({
            label: `${profile.partnerName || 'Partner'} Annuity Purchase`,
            shortLabel: 'Partner Annuity',
            age: pAgeAtPartAnn,
            displayAge: partAnnPurchaseAge,
            year: baseYear + (pAgeAtPartAnn - curAge),
            color: [217, 119, 6],
            category: 'Pension',
            impact: `Purchase guaranteed lifetime annuity (${partAnnAllocPct}% of partner pension pot)`,
            owner: profile.partnerName || 'Partner',
            level: 3,
          });
        }

        // 13. Custom Decumulation Events
        const formatTimelinePotName = (rawPot?: string): string => {
          const potMap: Record<string, string> = {
            cash_savings: 'Cash Savings',
            stocks_and_shares_isa: 'S&S ISA',
            cash_isa: 'Cash ISA',
            premium_bonds: 'Premium Bonds',
            gia: 'GIA',
            sipp: 'SIPP',
            workplace_pension: 'Workplace Pension',
            lisa: 'LISA',
            general: 'General',
          };
          if (!rawPot) return 'General';
          const key = rawPot.toLowerCase();
          if (potMap[key]) return potMap[key];
          return rawPot.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
        };
        (profile.decumulationLifeEvents || []).filter(e => e.enabled).forEach(ev => {
          const isPart = ev.owner === 'partner';
          const partOff = isPart ? ((profile.partnerCurrentAge || curAge) - curAge) : 0;
          const pAgeAtEv = ev.age - partOff;
          const partLabelPrefix = profile.partnerName || 'Partner';
          const evNameClean = (ev.name || 'Life Event').trim();
          const alreadyPrefixed = isPart && evNameClean.toLowerCase().startsWith(partLabelPrefix.toLowerCase());
          const friendlyPot = formatTimelinePotName(ev.targetPot);
          pdfMilestones.push({
            label: isPart && !alreadyPrefixed ? `${partLabelPrefix}: ${evNameClean}` : evNameClean,
            shortLabel: evNameClean.length > 14 ? evNameClean.substring(0, 12) + '..' : evNameClean,
            age: pAgeAtEv,
            displayAge: ev.age,
            year: baseYear + (pAgeAtEv - curAge),
            color: ev.type === 'income' ? [16, 185, 129] : [236, 72, 153],
            category: 'Life Event',
            impact: `${ev.type === 'income' ? '+' : '-'}£${Math.round(ev.amount).toLocaleString()} (${friendlyPot} pot)`,
            owner: isPart ? partLabelPrefix : (profile.name || 'Primary'),
            level: 1,
          });
        });

        // 14. Life Expectancy Horizon
        pdfMilestones.push({
          label: 'Planning Horizon',
          shortLabel: 'Horizon',
          age: maxLifeAge,
          year: baseYear + (maxLifeAge - curAge),
          color: [239, 68, 68],
          category: 'Horizon',
          impact: 'Terminal legacy & estate wealth evaluated',
          owner: 'Household',
          level: 0,
        });

        // Sort milestones
        pdfMilestones.sort((a, b) => a.age - b.age);

        // Assign non-colliding levels alternating above (even: 0, 2, 4) and below (odd: 1, 3) the axis
        const lastPdfAgeByLvl = [-100, -100, -100, -100, -100];
        pdfMilestones.forEach((m, mIdx) => {
          const preferOdd = mIdx % 2 === 1;
          const levelOrder = preferOdd ? [1, 3, 0, 2, 4] : [0, 2, 4, 1, 3];
          let bestLvl = levelOrder[0];
          for (const l of levelOrder) {
            if (m.age - lastPdfAgeByLvl[l] >= 6) {
              bestLvl = l;
              break;
            }
          }
          lastPdfAgeByLvl[bestLvl] = m.age;
          m.level = bestLvl;
        });

        // Draw Visual Timeline Box
        const tBoxX = 14;
        const tBoxY = tmY;
        const tBoxW = 182;
        const tBoxH = 72;

        doc.setFillColor(248, 250, 252);
        doc.roundedRect(tBoxX, tBoxY, tBoxW, tBoxH, 3, 3, 'F');
        doc.setDrawColor(226, 232, 240);
        doc.roundedRect(tBoxX, tBoxY, tBoxW, tBoxH, 3, 3, 'D');

        // Timeline axis line centered vertically so badges stagger above and below
        const axisLineY = tBoxY + 38;
        const axisStart = tBoxX + 12;
        const axisEnd = tBoxX + tBoxW - 12;
        const axisLen = axisEnd - axisStart;

        doc.setDrawColor(99, 102, 241);
        doc.setLineWidth(1.2);
        doc.line(axisStart, axisLineY, axisEnd, axisLineY);
        doc.setLineWidth(0.2);

        // Decade reference gridlines
        for (let a = Math.ceil(minAgeSpan / 10) * 10; a <= maxLifeAge; a += 10) {
          const tX = axisStart + ((a - minAgeSpan) / totalSpanYears) * axisLen;
          doc.setDrawColor(203, 213, 225);
          doc.line(tX, tBoxY + 6, tX, tBoxY + tBoxH - 4);
          doc.setFontSize(5.5);
          doc.setFont('helvetica', 'normal');
          doc.setTextColor(148, 163, 184);
          doc.text(`Age ${a}`, tX, tBoxY + 4.5, { align: 'center' });
        }

        // Render each milestone pin staggered above/below with non-overlapping card X & Y placement
        const placedBoxes: Array<{ x1: number; x2: number; y1: number; y2: number }> = [];
        pdfMilestones.forEach((m, mIdx) => {
          const mX = axisStart + ((m.age - minAgeSpan) / totalSpanYears) * axisLen;
          const cardW = 24.0;
          const cardH = 5.2;
          const baseCardX = Math.max(tBoxX + 2, Math.min(tBoxX + tBoxW - cardW - 2, mX - cardW / 2));

          // Find nearest non-overlapping vertical & horizontal slot alternating above/below
          let isBelow = mIdx % 2 === 1;
          let cardX = baseCardX;
          let cardY = isBelow ? axisLineY + 4.5 : axisLineY - 4.5 - cardH;
          let placed = false;
          const xNudges = [0, 14, -14, 26, -26, 38, -38];
          for (const dx of xNudges) {
            if (placed) break;
            const tryX = Math.max(tBoxX + 2, Math.min(tBoxX + tBoxW - cardW - 2, baseCardX + dx));
            for (let attempt = 0; attempt < 10; attempt++) {
              const tryBelow = (mIdx + attempt) % 2 === 1;
              const tryTier = Math.floor(attempt / 2);
              const tryStem = 4.0 + tryTier * 5.9;
              const tryY = tryBelow ? axisLineY + tryStem : axisLineY - tryStem - cardH;
              const overlaps = placedBoxes.some(
                (b) => !(tryX + cardW + 0.8 < b.x1 || tryX - 0.8 > b.x2 || tryY + cardH + 0.6 < b.y1 || tryY - 0.6 > b.y2)
              );
              if (!overlaps && tryY >= tBoxY + 6 && tryY + cardH <= tBoxY + tBoxH - 1.5) {
                isBelow = tryBelow;
                cardX = tryX;
                cardY = tryY;
                placed = true;
                break;
              }
            }
          }
          placedBoxes.push({ x1: cardX, x2: cardX + cardW, y1: cardY, y2: cardY + cardH });

          // Stalk (connects axis dot to card edge cleanly even when nudged)
          doc.setDrawColor(m.color[0], m.color[1], m.color[2]);
          doc.setLineWidth(0.45);
          const stalkTargetX = Math.max(cardX + 2, Math.min(cardX + cardW - 2, mX));
          doc.line(mX, axisLineY, stalkTargetX, isBelow ? cardY : cardY + cardH);
          doc.setLineWidth(0.2);

          // Card Tag
          doc.setFillColor(255, 255, 255);
          doc.roundedRect(cardX, cardY, cardW, cardH, 1, 1, 'F');
          doc.setDrawColor(m.color[0], m.color[1], m.color[2]);
          doc.roundedRect(cardX, cardY, cardW, cardH, 1, 1, 'D');

          // Colored dot
          doc.setFillColor(m.color[0], m.color[1], m.color[2]);
          doc.circle(cardX + 2.0, cardY + cardH / 2, 0.85, 'F');

          // Tag Text
          doc.setFontSize(4.4);
          doc.setFont('helvetica', 'bold');
          doc.setTextColor(30, 41, 59);
          doc.text(m.shortLabel.length > 14 ? m.shortLabel.substring(0, 13) + '.' : m.shortLabel, cardX + 3.9, cardY + 2.4);

          doc.setFontSize(3.9);
          doc.setFont('helvetica', 'normal');
          doc.setTextColor(100, 116, 139);
          doc.text(`Age ${m.displayAge ?? m.age}`, cardX + 3.9, cardY + 4.4);

          // Node circle on axis
          doc.setFillColor(m.color[0], m.color[1], m.color[2]);
          doc.circle(mX, axisLineY, 1.8, 'F');
          doc.setFillColor(255, 255, 255);
          doc.circle(mX, axisLineY, 0.7, 'F');
        });

        tmY += tBoxH + 4;

        // 4 Retirement Phase Cards (dynamically synced with user's configured spending phases)
        const phaseBoxW = 43.5;
        const phaseBoxH = 17;
        const customPhases = profile.spendingPhases?.enabled && Array.isArray(profile.spendingPhases.customRanges) && profile.spendingPhases.customRanges.length >= 2
          ? profile.spendingPhases.customRanges
          : null;

        let timelinePdfPhases: Array<{ title: string; span: string; desc: string; color: [number, number, number] }>;
        if (customPhases && customPhases.length >= 3) {
          const sortedPh = [...customPhases].sort((a, b) => a.startAge - b.startAge);
          const peakPhase = sortedPh.reduce((max, curr) => (curr.annualTargetIncome > max.annualTargetIncome ? curr : max), sortedPh[0]);
          const lastPhase = sortedPh[sortedPh.length - 1];
          const firstPhase = sortedPh[0];
          const midStart = sortedPh.length >= 3 ? sortedPh[1].startAge : peakPhase.startAge;
          const midEnd = sortedPh.length >= 4 ? sortedPh[sortedPh.length - 2].endAge ?? (lastPhase.startAge - 1) : peakPhase.endAge ?? (lastPhase.startAge - 1);
          const cleanPhaseTitle = (name: string) => name.replace(/\s*\(Ages?\s*[^)]*\)\s*$/i, '').trim().slice(0, 24);
          timelinePdfPhases = [
            { title: 'Accumulation Phase', span: `Ages ${currentAge}–${targetRetireAgeVal}`, desc: 'Active savings, pension tax relief & compound growth', color: [2, 132, 199] },
            { title: cleanPhaseTitle(firstPhase.name), span: `Ages ${firstPhase.startAge}–${firstPhase.endAge ?? targetRetireAgeVal + 4}`, desc: `£${Math.round(firstPhase.annualTargetIncome).toLocaleString()}/yr Real (Early Retirement Bridge)`, color: [16, 185, 129] },
            { title: 'Peak Active / SPA Years', span: `Ages ${midStart}–${midEnd}`, desc: `Up to £${Math.round(peakPhase.annualTargetIncome).toLocaleString()}/yr Real across active & SPA phases`, color: [245, 158, 11] },
            { title: cleanPhaseTitle(lastPhase.name), span: `Ages ${lastPhase.startAge}–${lastPhase.endAge ?? maxLifeAge}`, desc: `£${Math.round(lastPhase.annualTargetIncome).toLocaleString()}/yr Real (Later-life comfort & IHT planning)`, color: [168, 85, 247] },
          ];
        } else {
          const goGoEndResolved = profile.spendingPhases?.goGoEndAge ?? 72;
          const slowGoEndResolved = profile.spendingPhases?.slowGoEndAge ?? 82;
          const p2End = Math.min(maxLifeAge, Math.max(targetRetireAgeVal, goGoEndResolved));
          const p3End = Math.min(maxLifeAge, Math.max(p2End, slowGoEndResolved));
          timelinePdfPhases = [
            { title: 'Accumulation Phase', span: `Ages ${currentAge}–${targetRetireAgeVal}`, desc: 'Active savings, pension tax relief & compound growth', color: [2, 132, 199] },
            { title: 'Go-Go Active Phase', span: `Ages ${targetRetireAgeVal}–${p2End}`, desc: 'Peak travel, hobbies, bucket list & higher spending', color: [16, 185, 129] },
            { title: 'Slow-Go Leisure', span: `Ages ${Math.min(maxLifeAge, p2End + 1)}–${p3End}`, desc: 'Moderate local living, reduced travel & lower spend', color: [245, 158, 11] },
            { title: 'No-Go Elder Care', span: `Ages ${Math.min(maxLifeAge, p3End + 1)}–${maxLifeAge}`, desc: 'Health, comfort, estate preservation & IHT planning', color: [168, 85, 247] },
          ];
        }

        timelinePdfPhases.forEach((ph, pIdx) => {
          const phX = 14 + pIdx * (phaseBoxW + 2.5);
          doc.setFillColor(248, 250, 252);
          doc.roundedRect(phX, tmY, phaseBoxW, phaseBoxH, 2, 2, 'F');
          doc.setDrawColor(ph.color[0], ph.color[1], ph.color[2]);
          doc.roundedRect(phX, tmY, phaseBoxW, phaseBoxH, 2, 2, 'D');

          doc.setFontSize(6.5);
          doc.setFont('helvetica', 'bold');
          doc.setTextColor(ph.color[0], ph.color[1], ph.color[2]);
          doc.text(ph.title, phX + 2.5, tmY + 4.5);

          doc.setFontSize(5.5);
          doc.setFont('helvetica', 'bold');
          doc.setTextColor(30, 41, 59);
          doc.text(ph.span, phX + 2.5, tmY + 8.5);

          doc.setFontSize(4.8);
          doc.setFont('helvetica', 'normal');
          doc.setTextColor(100, 116, 139);
          doc.text(doc.splitTextToSize(ph.desc, phaseBoxW - 5), phX + 2.5, tmY + 12);
        });

        tmY += phaseBoxH + 5;

        // Key Milestones Execution Schedule Table
        doc.setFillColor(30, 41, 59);
        doc.roundedRect(14, tmY, 182, 6, 1, 1, 'F');

        doc.setFontSize(6);
        doc.setFont('helvetica', 'bold');
        doc.setTextColor(255, 255, 255);
        doc.text('Milestone Event & Description', 18, tmY + 4);
        doc.text('Category', 68, tmY + 4);
        doc.text('Target Age (Year)', 92, tmY + 4);
        doc.text('Owner', 122, tmY + 4);
        doc.text('Financial & Cash Flow Impact', 145, tmY + 4);

        tmY += 6.5;

        pdfMilestones.forEach((m, mIdx) => {
          // Set exact active font before measuring splitTextToSize so bold labels never collide with Category col
          doc.setFontSize(5.7);
          doc.setFont('helvetica', 'bold');
          const labelLines = doc.splitTextToSize(m.label || '', 46);
          doc.setFontSize(5.8);
          doc.setFont('helvetica', 'normal');
          const impactLines = doc.splitTextToSize(m.impact || '', 48);
          const rowH = Math.max(5.6, Math.max(labelLines.length, impactLines.length) * 3.1 + 2.2);

          if (tmY + rowH > 274) {
            doc.addPage();
            curPageNum++;
            renderPageHeader(`Appendix ${hasActiveMortgageForPdf ? 6 : 5}: Lifecycle Timeline (Cont.)`, curPageNum);
            tmY = 22;
          }
          if (mIdx % 2 === 1) {
            doc.setFillColor(248, 250, 252);
            doc.rect(14, tmY, 182, rowH, 'F');
          }

          // Bullet dot
          doc.setFillColor(m.color[0], m.color[1], m.color[2]);
          doc.circle(16.5, tmY + 2.8, 1, 'F');

          doc.setFontSize(5.7);
          doc.setFont('helvetica', 'bold');
          doc.setTextColor(30, 41, 59);
          doc.text(labelLines, 19, tmY + 3.5);

          doc.setFont('helvetica', 'normal');
          doc.setFontSize(5.5);
          doc.setTextColor(71, 85, 105);
          doc.text(m.category, 68, tmY + 3.8);

          doc.setFont('helvetica', 'bold');
          doc.text(`Age ${m.displayAge ?? m.age} (${m.year})`, 92, tmY + 3.8);

          doc.setFont('helvetica', 'normal');
          doc.text(m.owner, 122, tmY + 3.8);

          doc.setFontSize(5.8);
          doc.setTextColor(15, 118, 110);
          doc.text(impactLines, 145, tmY + 3.6);

          tmY += rowH;
        });

        // Strategic Lifecycle Observations Box
        if (tmY < 265) {
          const obsH = Math.min(278 - tmY, 14);
          doc.setFillColor(248, 250, 252);
          doc.roundedRect(14, tmY + 2, 182, obsH, 2, 2, 'F');
          doc.setDrawColor(226, 232, 240);
          doc.roundedRect(14, tmY + 2, 182, obsH, 2, 2, 'D');

          doc.setFontSize(6.5);
          doc.setFont('helvetica', 'bold');
          doc.setTextColor(slateDark[0], slateDark[1], slateDark[2]);
          doc.text('Strategic Lifecycle Planning Observations:', 18, tmY + 6.5);

          doc.setFont('helvetica', 'normal');
          doc.setFontSize(5.5);
          doc.setTextColor(100, 116, 139);
          doc.text('• Plan milestones reflect statutory UK Normal Minimum Pension Age gates, Triple-Lock State Pension commencement, and personalized decumulation transitions.', 18, tmY + 11);
        }

      // Dynamic Two-Pass TOC Page Numbering & Footer Pass across all actual pages
      const finalTotalPages = doc.getNumberOfPages();
      if (finalTotalPages >= 2) {
        doc.setPage(2);
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(7.8);
        doc.setTextColor(16, 185, 129);
        tocRowPositions.forEach((row) => {
          const actualPage = tocPageMap[row.id];
          if (actualPage) {
            doc.text(`Page ${actualPage}`, 192, row.y, { align: 'right' });
          }
        });
      }
      for (let p = 1; p <= finalTotalPages; p++) {
        doc.setPage(p);
        doc.setFillColor(255, 255, 255);
        doc.rect(14, 283, 182, 8, 'F');
        doc.setFontSize(7.5);
        doc.setFont('helvetica', 'normal');
        doc.setTextColor(slateMuted[0], slateMuted[1], slateMuted[2]);
        doc.text(`Page ${p} of ${finalTotalPages} • ${appName} Confidential Guidance Model`, 14, 287);
        doc.text(`Generated: ${new Date().toLocaleDateString('en-GB')}`, 165, 287);
      }

      // Save PDF safely using fileNameSlug
      doc.save(`${appName.replace(/\s+/g, '_')}_PDF_Report_${fileNameSlug}.pdf`);

      showExportSuccess('Professional PDF Report generated & downloaded!', 4000);
    } catch (err) {
      console.error('PDF Report Export Error:', err);
      showExportError('Error generating PDF Report. Please check console.');
    } finally {
      setIsExportingPdf(false);
    }
  };

  useEffect(() => {
    if (
      autoExportPdfNonce > 0 &&
      lastAutoExportNonceRef.current !== autoExportPdfNonce &&
      projections &&
      projections.length > 0 &&
      !isExportingPdf
    ) {
      lastAutoExportNonceRef.current = autoExportPdfNonce;
      onAutoExportPdfHandled?.();
      void handleExportPdfReport();
    }
  }, [autoExportPdfNonce, projections, isExportingPdf]);

  if (variant === 'pdf_only') {
    return (
      <div className="bg-gradient-to-r from-primary-50 via-slate-50 to-indigo-50 dark:from-primary-950 dark:via-slate-900 dark:to-indigo-950 text-slate-900 dark:text-white rounded-3xl p-5 sm:p-6 shadow-xl border border-primary-300 dark:border-primary-500/50 space-y-4 relative overflow-hidden transition-colors">
        <div className="absolute -top-12 -right-12 w-48 h-48 bg-primary-500/10 rounded-full blur-2xl pointer-events-none" />

        {exportSuccessMsg && (
          <motion.div
            initial={{ opacity: 0, scale: 0.9 }}
            animate={{ opacity: 1, scale: 1 }}
            className="flex items-center gap-2 bg-primary-100 dark:bg-primary-500/20 text-primary-800 dark:text-primary-300 border border-primary-300 dark:border-primary-500/40 text-xs font-bold px-3.5 py-2 rounded-xl z-10 relative"
          >
            <CheckCircle2 className="w-4 h-4 text-primary-600 dark:text-primary-400" />
            <span>{exportSuccessMsg}</span>
          </motion.div>
        )}

        {exportErrorMsg && (
          <motion.div
            role="alert"
            initial={{ opacity: 0, scale: 0.95 }}
            animate={{ opacity: 1, scale: 1 }}
            className="flex items-center justify-between gap-2 bg-rose-100 dark:bg-rose-950/80 text-rose-800 dark:text-rose-200 border border-rose-300 dark:border-rose-700 text-xs font-bold px-3.5 py-2 rounded-xl z-10 relative"
          >
            <div className="flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 text-rose-600 dark:text-rose-400 shrink-0" />
              <span>{exportErrorMsg}</span>
            </div>
            <button
              type="button"
              onClick={() => setExportErrorMsg(null)}
              className="text-rose-600 dark:text-rose-300 hover:text-rose-800 dark:hover:text-rose-100 p-0.5 rounded-lg cursor-pointer"
              aria-label="Dismiss error"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </motion.div>
        )}

        <div className="flex flex-col md:flex-row items-start md:items-center justify-between gap-4 z-10 relative">
          <div className="flex items-center gap-3.5">
            <div className="w-12 h-12 rounded-2xl bg-primary-100 dark:bg-primary-500/20 text-primary-700 dark:text-primary-400 border border-primary-200 dark:border-primary-500/40 flex items-center justify-center shrink-0 shadow-inner">
              <FileText className="w-6 h-6 text-primary-600 dark:text-primary-400" />
            </div>
            <div className="space-y-1">
              <div className="flex items-center gap-2">
                <h3 className="font-extrabold text-base text-slate-900 dark:text-white tracking-tight">
                  Full Household PDF Report
                </h3>
                <span className="bg-primary-500 text-slate-950 font-black text-[9px] px-2 py-0.5 rounded-full uppercase tracking-wider">
                  Full PDF Plan
                </span>
              </div>
              <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed max-w-2xl">
                Comprehensive multi-page report including household inputs, target retirement pot breakdown, <strong>diagram illustrations</strong>, and decumulation schedule.
              </p>
            </div>
          </div>

          <div className="w-full md:w-auto flex-shrink-0">
            <button
              onClick={handleExportPdfReport}
              disabled={isExportingPdf}
              className="w-full md:w-auto flex items-center justify-center gap-2 bg-primary-500 hover:bg-primary-400 text-slate-950 font-black text-xs px-5 py-3 rounded-xl transition-all shadow-md active:scale-95 cursor-pointer disabled:opacity-50 whitespace-nowrap"
            >
              {isExportingPdf ? <RefreshCw className="w-4 h-4 animate-spin" /> : <Download className="w-4 h-4" />}
              <span>{isExportingPdf ? 'Generating PDF…' : 'Export PDF Report'}</span>
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (variant === 'data_only') {
    return (
      <div className="bg-white dark:bg-slate-900 text-slate-900 dark:text-white rounded-3xl p-6 shadow-xl border border-slate-200 dark:border-slate-800 space-y-6 transition-colors">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-slate-100 dark:border-slate-800">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-2xl bg-indigo-100 dark:bg-indigo-500/20 text-indigo-700 dark:text-indigo-400 border border-indigo-200 dark:border-indigo-500/30 flex items-center justify-center shrink-0">
              <Table className="w-5 h-5 text-indigo-600 dark:text-indigo-400" />
            </div>
            <div>
              <h3 className="font-extrabold text-base text-slate-900 dark:text-white tracking-tight">
                Data Export &amp; Backup Options
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Export projection spreadsheets for Excel or backup/restore scenario JSON settings
              </p>
            </div>
          </div>

          {exportSuccessMsg && (
            <motion.div
              initial={{ opacity: 0, scale: 0.9 }}
              animate={{ opacity: 1, scale: 1 }}
              className="flex items-center gap-2 bg-primary-100 dark:bg-primary-500/20 text-primary-800 dark:text-primary-300 border border-primary-300 dark:border-primary-500/40 text-xs font-bold px-3 py-1.5 rounded-xl"
            >
              <CheckCircle2 className="w-4 h-4 text-primary-600 dark:text-primary-400" />
              <span>{exportSuccessMsg}</span>
            </motion.div>
          )}
        </div>

        {exportErrorMsg && (
          <motion.div
            role="alert"
            initial={{ opacity: 0, scale: 0.95 }}
            animate={{ opacity: 1, scale: 1 }}
            className="flex items-center justify-between gap-2 bg-rose-100 dark:bg-rose-950/80 text-rose-800 dark:text-rose-200 border border-rose-300 dark:border-rose-700 text-xs font-bold px-3.5 py-2 rounded-xl"
          >
            <div className="flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 text-rose-600 dark:text-rose-400 shrink-0" />
              <span>{exportErrorMsg}</span>
            </div>
            <button
              type="button"
              onClick={() => setExportErrorMsg(null)}
              className="text-rose-600 dark:text-rose-300 hover:text-rose-800 dark:hover:text-rose-100 p-0.5 rounded-lg cursor-pointer"
              aria-label="Dismiss error"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </motion.div>
        )}

        {/* Export Options Grid (Formula Excel, CSV Export, JSON Backup & Restore) */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          {/* Option 1: Formula Spreadsheet Export (.xlsx) */}
          <div className="bg-slate-50 dark:bg-slate-800/90 p-4.5 rounded-2xl border-2 border-blue-500/60 space-y-3 flex flex-col justify-between shadow-md relative overflow-hidden">
            <div className="absolute top-2 right-2 bg-blue-500 text-white font-black text-[9px] px-2 py-0.5 rounded-full uppercase tracking-wider">
              Live Formulas
            </div>
            <div className="space-y-1.5 pt-1">
              <div className="flex items-center gap-2">
                <FileSpreadsheet className="w-4.5 h-4.5 text-blue-600 dark:text-blue-400" />
                <h4 className="font-extrabold text-sm text-slate-900 dark:text-white">Formula Excel (.xlsx)</h4>
              </div>
              <p className="text-[11px] text-slate-600 dark:text-slate-300 leading-relaxed">
                Native LibreOffice / Excel spreadsheet with multi-tab layout, assumptions, and <strong>live dynamic formulas</strong> (SUM, IF, Tax bands).
              </p>
            </div>

            <button
              onClick={handleExportFormulaExcel}
              disabled={isExportingExcel}
              className="w-full flex items-center justify-center gap-2 bg-blue-600 hover:bg-blue-500 text-white font-black text-xs px-4 py-2.5 rounded-xl transition-all shadow-sm active:scale-95 cursor-pointer disabled:opacity-50"
            >
              {isExportingExcel ? <RefreshCw className="w-4 h-4 animate-spin" /> : <Download className="w-4 h-4" />}
              <span>{isExportingExcel ? 'Generating Excel…' : 'Export Formula Excel'}</span>
            </button>
          </div>

          {/* Option 2: CSV Spreadsheet Export */}
          <div className="bg-slate-50 dark:bg-slate-800/80 p-4.5 rounded-2xl border border-slate-200 dark:border-slate-700 space-y-3 flex flex-col justify-between">
            <div className="space-y-1.5 pt-1">
              <div className="flex items-center gap-2">
                <Table className="w-4.5 h-4.5 text-purple-600 dark:text-purple-400" />
                <h4 className="font-extrabold text-sm text-slate-900 dark:text-white">CSV Data Export</h4>
              </div>
              <p className="text-[11px] text-slate-600 dark:text-slate-400 leading-relaxed">
                Complete spreadsheet CSV with 40 detailed columns of year-by-year pot balances, withdrawals, and tax paid for Excel/Google Sheets.
              </p>
            </div>

            <button
              onClick={handleExportCsv}
              className="w-full flex items-center justify-center gap-2 bg-purple-600 hover:bg-purple-500 text-white font-black text-xs px-4 py-2.5 rounded-xl transition-all shadow-sm active:scale-95 cursor-pointer"
            >
              <Download className="w-4 h-4" />
              <span>Export Projections CSV</span>
            </button>
          </div>

          {/* Option 2: Backup & Restore Settings (JSON Import / Export) */}
          <div className="bg-slate-50 dark:bg-slate-800/80 p-4.5 rounded-2xl border border-slate-200 dark:border-slate-700 space-y-3 flex flex-col justify-between">
            <div className="space-y-1.5 pt-1">
              <div className="flex items-center gap-2">
                <FileJson className="w-4.5 h-4.5 text-indigo-600 dark:text-indigo-400" />
                <h4 className="font-extrabold text-sm text-slate-900 dark:text-white">JSON Settings Backup</h4>
              </div>
              <p className="text-[11px] text-slate-600 dark:text-slate-400 leading-relaxed">
                Export all saved scenarios, pot balances, and custom settings to a `.json` backup file or restore previously exported files.
              </p>
            </div>

            <div className="grid grid-cols-2 gap-2">
              {/* Export JSON */}
              <button
                onClick={() => {
                  const jsonStr = JSON.stringify({
                    version: 'v2',
                    exportedAt: new Date().toISOString(),
                    scenarios: scenarios
                  }, null, 2);
                  const blob = new Blob([jsonStr], { type: 'application/json;charset=utf-8;' });
                  const url = URL.createObjectURL(blob);
                  const downloadAnchor = document.createElement('a');
                  const dateStr = new Date().toISOString().split('T')[0];
                  downloadAnchor.setAttribute("href", url);
                  downloadAnchor.setAttribute("download", `${appName.replace(/\s+/g, '_')}_Settings_Backup_${dateStr}.json`);
                  document.body.appendChild(downloadAnchor);
                  downloadAnchor.click();
                  downloadAnchor.remove();
                  URL.revokeObjectURL(url);
                  showExportSuccess('Settings exported to JSON backup file!', 4000);
                }}
                className="flex items-center justify-center gap-1.5 bg-indigo-600 hover:bg-indigo-500 text-white font-bold text-xs px-2.5 py-2 rounded-xl transition-all shadow-sm cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Export</span>
              </button>

              {/* Import JSON */}
              <label className="flex items-center justify-center gap-1.5 bg-slate-200 dark:bg-slate-700 hover:bg-slate-300 dark:hover:bg-slate-600 text-slate-800 dark:text-white font-bold text-xs px-2.5 py-2 rounded-xl transition-all shadow-sm cursor-pointer">
                <Upload className="w-3.5 h-3.5" />
                <span>Import</span>
                <input
                  type="file"
                  accept=".json"
                  className="hidden"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (!file) return;
                    if (file.size > MAX_IMPORT_FILE_BYTES) {
                      showExportError(`Import file is too large (${(file.size / (1024 * 1024)).toFixed(1)} MB). Maximum allowed size is 5 MB.`);
                      e.target.value = '';
                      return;
                    }
                    const reader = new FileReader();
                    reader.onerror = () => {
                      showExportError('Failed to read JSON settings file.');
                    };
                    reader.onload = (evt) => {
                      try {
                        const content = evt.target?.result as string;
                        const validated = parseAndValidateImportJson(content, file.size);
                        if (!validated.ok) {
                          showExportError(validated.error);
                          return;
                        }
                        const parsed = validated.data;
                        let imported: PlannerScenario[] = [];
                        if (Array.isArray(parsed)) {
                          imported = parsed;
                        } else if (parsed && Array.isArray(parsed.scenarios)) {
                          imported = parsed.scenarios;
                        } else if (parsed && parsed.profile) {
                          imported = [parsed];
                        }
                        if (imported.length > 0 && onImportScenarios) {
                          onImportScenarios(imported);
                        } else {
                          showExportError('Invalid JSON settings file format.');
                        }
                      } catch (err) {
                        showExportError('Failed to parse JSON settings file.');
                      }
                    };
                    reader.readAsText(file);
                    e.target.value = '';
                  }}
                />
              </label>
            </div>
          </div>
        </div>

        {/* Dynamic In-Browser Cinematic Documentary Video Export (Option 2) */}
        {renderDocumentaryVideoCard()}
      </div>
    );
  }

  return (
    <div className="bg-white dark:bg-slate-900 text-slate-900 dark:text-white rounded-3xl p-6 shadow-xl border border-slate-200 dark:border-slate-800 space-y-6 transition-colors">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-slate-100 dark:border-slate-800">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-2xl bg-primary-100 dark:bg-primary-500/20 text-primary-700 dark:text-primary-400 border border-primary-200 dark:border-primary-500/30 flex items-center justify-center shrink-0">
            <FileText className="w-5 h-5 text-primary-600 dark:text-primary-400" />
          </div>
          <div>
            <h3 className="font-extrabold text-base text-slate-900 dark:text-white tracking-tight">
              {appName} Summary &amp; Plan Export
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Download your complete retirement projection, diagram illustrations, tax relief analysis, and drawdown timeline
            </p>
          </div>
        </div>

        {exportSuccessMsg && (
          <motion.div
            initial={{ opacity: 0, scale: 0.9 }}
            animate={{ opacity: 1, scale: 1 }}
            className="flex items-center gap-2 bg-primary-100 dark:bg-primary-500/20 text-primary-800 dark:text-primary-300 border border-primary-300 dark:border-primary-500/40 text-xs font-bold px-3 py-1.5 rounded-xl"
          >
            <CheckCircle2 className="w-4 h-4 text-primary-600 dark:text-primary-400" />
            <span>{exportSuccessMsg}</span>
          </motion.div>
        )}
      </div>

      {exportErrorMsg && (
        <motion.div
          role="alert"
          initial={{ opacity: 0, scale: 0.95 }}
          animate={{ opacity: 1, scale: 1 }}
          className="flex items-center justify-between gap-2 bg-rose-100 dark:bg-rose-950/80 text-rose-800 dark:text-rose-200 border border-rose-300 dark:border-rose-700 text-xs font-bold px-3.5 py-2 rounded-xl"
        >
          <div className="flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 text-rose-600 dark:text-rose-400 shrink-0" />
            <span>{exportErrorMsg}</span>
          </div>
          <button
            type="button"
            onClick={() => setExportErrorMsg(null)}
            className="text-rose-600 dark:text-rose-300 hover:text-rose-800 dark:hover:text-rose-100 p-0.5 rounded-lg cursor-pointer"
            aria-label="Dismiss error"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </motion.div>
      )}

      {/* Export Options Grid (PDF Report, Formula Excel, CSV Export, JSON Backup & Restore) */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
        {/* Option 1: PDF Report (with Diagram Illustrations & Full Analysis) */}
        <div className="bg-slate-50 dark:bg-slate-800/90 p-4.5 rounded-2xl border-2 border-primary-500/60 space-y-3 flex flex-col justify-between shadow-md relative overflow-hidden">
          <div className="absolute top-2 right-2 bg-primary-500 text-slate-950 font-black text-[9px] px-2 py-0.5 rounded-full uppercase tracking-wider">
            Full PDF Plan
          </div>
          <div className="space-y-1.5 pt-1">
            <div className="flex items-center gap-2">
              <FileText className="w-4.5 h-4.5 text-primary-600 dark:text-primary-400" />
              <h4 className="font-extrabold text-sm text-slate-900 dark:text-white">PDF Report</h4>
            </div>
            <p className="text-[11px] text-slate-600 dark:text-slate-300 leading-relaxed">
              Comprehensive multi-page report including household inputs, target retirement pot breakdown, <strong>diagram illustrations</strong>, and decumulation schedule.
            </p>
          </div>

          <button
            onClick={handleExportPdfReport}
            disabled={isExportingPdf}
            className="w-full flex items-center justify-center gap-2 bg-primary-500 hover:bg-primary-400 text-slate-950 font-black text-xs px-4 py-2.5 rounded-xl transition-all shadow-sm active:scale-95 cursor-pointer disabled:opacity-50"
          >
            {isExportingPdf ? <RefreshCw className="w-4 h-4 animate-spin" /> : <Download className="w-4 h-4" />}
            <span>{isExportingPdf ? 'Generating PDF…' : 'Export PDF Report'}</span>
          </button>
        </div>

        {/* Option 2: Formula Spreadsheet Export (.xlsx) */}
        <div className="bg-slate-50 dark:bg-slate-800/90 p-4.5 rounded-2xl border-2 border-blue-500/60 space-y-3 flex flex-col justify-between shadow-md relative overflow-hidden">
          <div className="absolute top-2 right-2 bg-blue-500 text-white font-black text-[9px] px-2 py-0.5 rounded-full uppercase tracking-wider">
            Live Formulas
          </div>
          <div className="space-y-1.5 pt-1">
            <div className="flex items-center gap-2">
              <FileSpreadsheet className="w-4.5 h-4.5 text-blue-600 dark:text-blue-400" />
              <h4 className="font-extrabold text-sm text-slate-900 dark:text-white">Formula Excel (.xlsx)</h4>
            </div>
            <p className="text-[11px] text-slate-600 dark:text-slate-300 leading-relaxed">
              Native LibreOffice / Excel spreadsheet with multi-tab layout, assumptions, and <strong>live dynamic formulas</strong> (SUM, IF, Tax bands).
            </p>
          </div>

          <button
            onClick={handleExportFormulaExcel}
            disabled={isExportingExcel}
            className="w-full flex items-center justify-center gap-2 bg-blue-600 hover:bg-blue-500 text-white font-black text-xs px-4 py-2.5 rounded-xl transition-all shadow-sm active:scale-95 cursor-pointer disabled:opacity-50"
          >
            {isExportingExcel ? <RefreshCw className="w-4 h-4 animate-spin" /> : <Download className="w-4 h-4" />}
            <span>{isExportingExcel ? 'Generating Excel…' : 'Export Formula Excel'}</span>
          </button>
        </div>

        {/* Option 3: CSV Spreadsheet Export */}
        <div className="bg-slate-50 dark:bg-slate-800/80 p-4.5 rounded-2xl border border-slate-200 dark:border-slate-700 space-y-3 flex flex-col justify-between">
          <div className="space-y-1.5 pt-1">
            <div className="flex items-center gap-2">
              <Table className="w-4.5 h-4.5 text-purple-600 dark:text-purple-400" />
              <h4 className="font-extrabold text-sm text-slate-900 dark:text-white">CSV Data Export</h4>
            </div>
            <p className="text-[11px] text-slate-600 dark:text-slate-400 leading-relaxed">
              Complete spreadsheet CSV with 40 detailed columns of year-by-year pot balances, withdrawals, and tax paid for Excel/Google Sheets.
            </p>
          </div>

          <button
            onClick={handleExportCsv}
            className="w-full flex items-center justify-center gap-2 bg-purple-600 hover:bg-purple-500 text-white font-black text-xs px-4 py-2.5 rounded-xl transition-all shadow-sm active:scale-95 cursor-pointer"
          >
            <Download className="w-4 h-4" />
            <span>Export Projections CSV</span>
          </button>
        </div>

        {/* Option 3: Backup & Restore Settings (JSON Import / Export) */}
        <div className="bg-slate-50 dark:bg-slate-800/80 p-4.5 rounded-2xl border border-slate-200 dark:border-slate-700 space-y-3 flex flex-col justify-between">
          <div className="space-y-1.5 pt-1">
            <div className="flex items-center gap-2">
              <FileJson className="w-4.5 h-4.5 text-indigo-600 dark:text-indigo-400" />
              <h4 className="font-extrabold text-sm text-slate-900 dark:text-white">JSON Settings Backup</h4>
            </div>
            <p className="text-[11px] text-slate-600 dark:text-slate-400 leading-relaxed">
              Export all saved scenarios, pot balances, and custom settings to a `.json` backup file or restore previously exported files.
            </p>
          </div>

          <div className="grid grid-cols-2 gap-2">
            {/* Export JSON */}
            <button
              onClick={() => {
                const jsonStr = JSON.stringify({
                  version: 'v2',
                  exportedAt: new Date().toISOString(),
                  scenarios: scenarios
                }, null, 2);
                const blob = new Blob([jsonStr], { type: 'application/json;charset=utf-8;' });
                const url = URL.createObjectURL(blob);
                const downloadAnchor = document.createElement('a');
                const dateStr = new Date().toISOString().split('T')[0];
                downloadAnchor.setAttribute("href", url);
                downloadAnchor.setAttribute("download", `${appName.replace(/\s+/g, '_')}_Settings_Backup_${dateStr}.json`);
                document.body.appendChild(downloadAnchor);
                downloadAnchor.click();
                downloadAnchor.remove();
                URL.revokeObjectURL(url);
                showExportSuccess('Settings exported to JSON backup file!', 4000);
              }}
              className="flex items-center justify-center gap-1.5 bg-indigo-600 hover:bg-indigo-500 text-white font-bold text-xs px-2.5 py-2 rounded-xl transition-all shadow-sm cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Export</span>
            </button>

            {/* Import JSON */}
            <label className="flex items-center justify-center gap-1.5 bg-slate-200 dark:bg-slate-700 hover:bg-slate-300 dark:hover:bg-slate-600 text-slate-800 dark:text-white font-bold text-xs px-2.5 py-2 rounded-xl transition-all shadow-sm cursor-pointer">
              <Upload className="w-3.5 h-3.5" />
              <span>Import</span>
              <input
                type="file"
                accept=".json"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (!file) return;
                  if (file.size > MAX_IMPORT_FILE_BYTES) {
                    showExportError(`Import file is too large (${(file.size / (1024 * 1024)).toFixed(1)} MB). Maximum allowed size is 5 MB.`);
                    e.target.value = '';
                    return;
                  }
                  const reader = new FileReader();
                  reader.onerror = () => {
                    showExportError('Failed to read JSON settings file.');
                  };
                  reader.onload = (evt) => {
                    try {
                      const content = evt.target?.result as string;
                      const validated = parseAndValidateImportJson(content, file.size);
                      if (!validated.ok) {
                        showExportError(validated.error);
                        return;
                      }
                      const parsed = validated.data;
                      let imported: PlannerScenario[] = [];
                      if (Array.isArray(parsed)) {
                        imported = parsed;
                      } else if (parsed && Array.isArray(parsed.scenarios)) {
                        imported = parsed.scenarios;
                      } else if (parsed && parsed.profile) {
                        imported = [parsed];
                      }
                      if (imported.length > 0 && onImportScenarios) {
                        onImportScenarios(imported);
                      } else {
                        showExportError('Invalid JSON settings file format.');
                      }
                    } catch (err) {
                      showExportError('Failed to parse JSON settings file.');
                    }
                  };
                  reader.readAsText(file);
                  e.target.value = '';
                }}
              />
            </label>
          </div>
        </div>
      </div>

      {/* Dynamic In-Browser Cinematic Documentary Video Export (Option 2) */}
      {renderDocumentaryVideoCard()}
    </div>
  );
};

