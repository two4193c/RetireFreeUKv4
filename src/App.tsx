import React, { useState, useEffect, useMemo, useCallback, useRef, Component, ErrorInfo, ReactNode, lazy, Suspense } from 'react';
import { PlannerScenario, UserProfile, InvestmentPots, DrawdownStrategy, AppMode, DashboardTab } from './types';
import { STRATEGY_DEFINITIONS } from './components/QuickDrawdownStrategyBar';
import { DEFAULT_PROFILE, DEFAULT_POTS, DEFAULT_PARTNER_POTS, PRESET_SCENARIOS, sanitizePots, sanitizeProfile, createBlankScenario, ZERO_POTS } from './utils/defaultData';
import { NewPlanModal } from './components/NewPlanModal';
import { JsonImportModal } from './components/JsonImportModal';
import { DeletePlanModal } from './components/DeletePlanModal';
import type { ManagePlansTab } from './components/ManagePlansModal';
import { ResetPresetsModal } from './components/ResetPresetsModal';
import { calculateUKTax } from './utils/ukTaxEngine';
import { generateProjections, getProjectionEndAge } from './utils/projectionEngine';
import { getEffectiveRetirementAge } from './utils/dateAgeUtils';
import { solveMaximizedSpend, disableMaximizedSpend } from './utils/maximizedSpendSolver';
import { runMonteCarloSimulation, MonteCarloResult } from './utils/monteCarloEngine';
import { runMonteCarloAsync, warmSimulationWorker } from './utils/simulationWorkerClient';
import { Header } from './components/Header';
import { GuidedTour } from './components/GuidedTour';
import { ProfileInputs } from './components/ProfileInputs';
import { InvestmentContributionManager } from './components/InvestmentContributionManager';
import { CouplePlanningCard } from './components/CouplePlanningCard';
import { PotManager } from './components/PotManager';
import { StatePensionCard } from './components/StatePensionCard';
import { DbPensionManager } from './components/DbPensionManager';
import { FixedIncomeManager } from './components/FixedIncomeManager';
import { PotTransferManager } from './components/PotTransferManager';
import { OneOffContributionManager } from './components/OneOffContributionManager';
import { MonthlySavingsRateCard } from './components/MonthlySavingsRateCard';
import { SummaryCommentsCard } from './components/SummaryCommentsCard';
import { StrategySummaryCard } from './components/StrategySummaryCard';
import { IsaVsPensionEfficiencyCard } from './components/IsaVsPensionEfficiencyCard';
import { SavePlanModal } from './components/SavePlanModal';
import { DuplicateVariantConflictModal, ConflictPlanInfo } from './components/DuplicateVariantConflictModal';
import { WithdrawalGuardrailGaugeCard } from './components/WithdrawalGuardrailGaugeCard';
import { EssentialFloorSplitCard } from './components/EssentialFloorSplitCard';
import { PwrMetricBannerCard } from './components/PwrMetricBannerCard';
import { PlanManagementCard } from './components/PlanManagementCard';
import { Sparkles, ArrowUpRight, RotateCcw, Pencil, X, Check, LayoutDashboard, Wallet, Percent, LineChart, Shield, Landmark, Download, ArrowRightLeft, TrendingUp, Home, Trash2, AlertTriangle, BookOpen, Award, Scale, Heart, Users, Briefcase, Flame, ShieldAlert, Smile, Search } from 'lucide-react';
import { SidebarNav } from './components/SidebarNav';
import { AppearanceModal, ColorTheme, UiScale } from './components/AppearanceModal';
import { PlanErrorBoundary } from './components/PlanErrorBoundary';
import type { DocSubTabType } from './components/DocumentationModal';
import type { SummaryModalSubTab } from './components/SummaryModal';

// Lazy-loaded heavy tabs, modals & documentation guides to keep the initial client bundle lean
const ExportSection = lazy(() => import('./components/ExportSection').then((m) => ({ default: m.ExportSection })));
const ScenarioComparer = lazy(() => import('./components/ScenarioComparer').then((m) => ({ default: m.ScenarioComparer })));
const MonteCarloCard = lazy(() => import('./components/MonteCarloCard').then((m) => ({ default: m.MonteCarloCard })));
const HistoricModelingCard = lazy(() => import('./components/HistoricModelingCard').then((m) => ({ default: m.HistoricModelingCard })));
const IhtEstatePlanningCard = lazy(() => import('./components/IhtEstatePlanningCard').then((m) => ({ default: m.IhtEstatePlanningCard })));
const MortgageDebtCard = lazy(() => import('./components/MortgageDebtCard').then((m) => ({ default: m.MortgageDebtCard })));
const MortgageDebtModal = lazy(() => import('./components/MortgageDebtModal').then((m) => ({ default: m.MortgageDebtModal })));
const CashFlowSankeyCard = lazy(() => import('./components/CashFlowSankeyCard').then((m) => ({ default: m.CashFlowSankeyCard })));
const MaximizedSpendSolverModal = lazy(() => import('./components/MaximizedSpendSolverModal').then((m) => ({ default: m.MaximizedSpendSolverModal })));
const AiTaxAdvisorModal = lazy(() => import('./components/AiTaxAdvisorModal').then((m) => ({ default: m.AiTaxAdvisorModal })));
const ProjectionChart = lazy(() => import('./components/ProjectionChart').then((m) => ({ default: m.ProjectionChart })));
const AnnualBreakdownTable = lazy(() => import('./components/AnnualBreakdownTable').then((m) => ({ default: m.AnnualBreakdownTable })));
const DynamicSpendingCard = lazy(() => import('./components/DynamicSpendingCard').then((m) => ({ default: m.DynamicSpendingCard })));
const DrawdownPlanner = lazy(() => import('./components/DrawdownPlanner').then((m) => ({ default: m.DrawdownPlanner })));
const AccumulationLedgerCard = lazy(() => import('./components/AccumulationLedgerCard').then((m) => ({ default: m.AccumulationLedgerCard })));
const TaxOptimizerCard = lazy(() => import('./components/TaxOptimizerCard').then((m) => ({ default: m.TaxOptimizerCard })));
const SalarySacrificeOptimizerCard = lazy(() => import('./components/SalarySacrificeOptimizerCard').then((m) => ({ default: m.SalarySacrificeOptimizerCard })));
const SpendingPhasesCard = lazy(() => import('./components/SpendingPhasesCard').then((m) => ({ default: m.SpendingPhasesCard })));
const AssetLocationTaxDragCard = lazy(() => import('./components/AssetLocationTaxDragCard').then((m) => ({ default: m.AssetLocationTaxDragCard })));
const GiltLadderCard = lazy(() => import('./components/GiltLadderCard').then((m) => ({ default: m.GiltLadderCard })));
const MacroSettingsCard = lazy(() => import('./components/MacroSettingsCard').then((m) => ({ default: m.MacroSettingsCard })));
const AdvancedSettingsCard = lazy(() => import('./components/AdvancedSettingsCard').then((m) => ({ default: m.AdvancedSettingsCard })));
const PlanInsightsCard = lazy(() => import('./components/PlanInsightsCard').then((m) => ({ default: m.PlanInsightsCard })));
const PlanStressPlaybookCard = lazy(() => import('./components/PlanStressPlaybookCard').then((m) => ({ default: m.PlanStressPlaybookCard })));
const PlanAuditDashboardCard = lazy(() => import('./components/PlanAuditDashboardCard').then((m) => ({ default: m.PlanAuditDashboardCard })));
const DynamicOptimiserCard = lazy(() => import('./components/DynamicOptimiserCard').then((m) => ({ default: m.DynamicOptimiserCard })));
const TrancheCrystallisationVisualiserCard = lazy(() => import('./components/TrancheCrystallisationVisualiserCard').then((m) => ({ default: m.TrancheCrystallisationVisualiserCard })));
const RightSizingCard = lazy(() => import('./components/RightSizingCard').then((m) => ({ default: m.RightSizingCard })));
const LifeEventsDecumulationCard = lazy(() => import('./components/LifeEventsDecumulationCard').then((m) => ({ default: m.LifeEventsDecumulationCard })));
const InvestmentFeesCard = lazy(() => import('./components/InvestmentFeesCard').then((m) => ({ default: m.InvestmentFeesCard })));
const SwrMatrixCard = lazy(() => import('./components/SwrMatrixCard').then((m) => ({ default: m.SwrMatrixCard })));
const SwrTrajectoryChart = lazy(() => import('./components/SwrTrajectoryChart').then((m) => ({ default: m.SwrTrajectoryChart })));
const SwrUkUsBenchmarkCard = lazy(() => import('./components/SwrUkUsBenchmarkCard').then((m) => ({ default: m.SwrUkUsBenchmarkCard })));
const TaxGuideCard = lazy(() => import('./components/TaxGuideCard').then((m) => ({ default: m.TaxGuideCard })));
const UserGuideCard = lazy(() => import('./components/UserGuideCard').then((m) => ({ default: m.UserGuideCard })));
const FeaturesGuideCard = lazy(() => import('./components/FeaturesGuideCard').then((m) => ({ default: m.FeaturesGuideCard })));
const RetirementLivingStandardsCard = lazy(() => import('./components/RetirementLivingStandardsCard').then((m) => ({ default: m.RetirementLivingStandardsCard })));
const HealthyLifeExpectancyCard = lazy(() => import('./components/HealthyLifeExpectancyCard').then((m) => ({ default: m.HealthyLifeExpectancyCard })));
const MortgageGuideCard = lazy(() => import('./components/MortgageGuideCard').then((m) => ({ default: m.MortgageGuideCard })));
const RiskGuideCard = lazy(() => import('./components/RiskGuideCard').then((m) => ({ default: m.RiskGuideCard })));
const IhtGuideCard = lazy(() => import('./components/IhtGuideCard').then((m) => ({ default: m.IhtGuideCard })));
const FloorGuideCard = lazy(() => import('./components/FloorGuideCard').then((m) => ({ default: m.FloorGuideCard })));
const CoupleGuideCard = lazy(() => import('./components/CoupleGuideCard').then((m) => ({ default: m.CoupleGuideCard })));
const BenchmarkGuideCard = lazy(() => import('./components/BenchmarkGuideCard').then((m) => ({ default: m.BenchmarkGuideCard })));
const SippConsolidationGuideCard = lazy(() => import('./components/SippConsolidationGuideCard').then((m) => ({ default: m.SippConsolidationGuideCard })));
const WrapperGuideCard = lazy(() => import('./components/WrapperGuideCard').then((m) => ({ default: m.WrapperGuideCard })));
const SelfEmployedGuideCard = lazy(() => import('./components/SelfEmployedGuideCard').then((m) => ({ default: m.SelfEmployedGuideCard })));
const DbPensionGuideCard = lazy(() => import('./components/DbPensionGuideCard').then((m) => ({ default: m.DbPensionGuideCard })));
const DynamicWithdrawalGuideCard = lazy(() => import('./components/DynamicWithdrawalGuideCard').then((m) => ({ default: m.DynamicWithdrawalGuideCard })));
const CareCostsGuideCard = lazy(() => import('./components/CareCostsGuideCard').then((m) => ({ default: m.CareCostsGuideCard })));
const FireBridgeGuideCard = lazy(() => import('./components/FireBridgeGuideCard').then((m) => ({ default: m.FireBridgeGuideCard })));
const CgtHarvestingGuideCard = lazy(() => import('./components/CgtHarvestingGuideCard').then((m) => ({ default: m.CgtHarvestingGuideCard })));
const PensionRecyclingGuideCard = lazy(() => import('./components/PensionRecyclingGuideCard').then((m) => ({ default: m.PensionRecyclingGuideCard })));
const FourPercentRuleGuideCard = lazy(() => import('./components/FourPercentRuleGuideCard').then((m) => ({ default: m.FourPercentRuleGuideCard })));
const SpendingSmileGuideCard = lazy(() => import('./components/SpendingSmileGuideCard').then((m) => ({ default: m.SpendingSmileGuideCard })));
const SayeBayeGuideCard = lazy(() => import('./components/SayeBayeGuideCard').then((m) => ({ default: m.SayeBayeGuideCard })));
const EmergencyFundGuideCard = lazy(() => import('./components/EmergencyFundGuideCard').then((m) => ({ default: m.EmergencyFundGuideCard })));
const PensionLifestylingGuideCard = lazy(() => import('./components/PensionLifestylingGuideCard').then((m) => ({ default: m.PensionLifestylingGuideCard })));
const StatePensionNiGuideCard = lazy(() => import('./components/StatePensionNiGuideCard').then((m) => ({ default: m.StatePensionNiGuideCard })));
const UfplsSmallPotsGuideCard = lazy(() => import('./components/UfplsSmallPotsGuideCard').then((m) => ({ default: m.UfplsSmallPotsGuideCard })));
const PhasedRetirementGuideCard = lazy(() => import('./components/PhasedRetirementGuideCard').then((m) => ({ default: m.PhasedRetirementGuideCard })));
const TaperedAllowanceGuideCard = lazy(() => import('./components/TaperedAllowanceGuideCard').then((m) => ({ default: m.TaperedAllowanceGuideCard })));
const ExpatQropsGuideCard = lazy(() => import('./components/ExpatQropsGuideCard').then((m) => ({ default: m.ExpatQropsGuideCard })));
const DocumentationModal = lazy(() => import('./components/DocumentationModal').then((m) => ({ default: m.DocumentationModal })));
const SummaryModal = lazy(() => import('./components/SummaryModal').then((m) => ({ default: m.SummaryModal })));
const CompareModal = lazy(() => import('./components/CompareModal').then((m) => ({ default: m.CompareModal })));
const ManagePlansModal = lazy(() => import('./components/ManagePlansModal').then((m) => ({ default: m.ManagePlansModal })));

const STORAGE_KEY = 'uk_retirement_planner_scenarios_v2';
const THEME_STORAGE_KEY = 'retireready_theme_v1';
const WELCOME_DISMISSED_KEY = 'retireready_welcome_dismissed_v1';
const MAX_HISTORY_ENTRIES = 25;

interface QuickJumpItem {
  id: string;
  label: string;
  section: string;
  keywords: string;
  tab: DashboardTab;
  cardId: string;
  requiresAdvanced?: boolean;
}

const QUICK_JUMP_ITEMS: QuickJumpItem[] = [
  { id: 'profile', label: 'Profile & Retirement Timeline', section: 'Inputs', keywords: 'age salary income retirement timeline nmpa personal', tab: 'inputs', cardId: 'card-inputs-profile' },
  { id: 'pots', label: 'Investment Pots (Pension, ISA, GIA)', section: 'Inputs', keywords: 'sipp workplace pension isa lisa gia cash savings balances', tab: 'inputs', cardId: 'card-inputs-pots' },
  { id: 'state_pension', label: 'State Pension Forecast', section: 'Inputs', keywords: 'state pension ni national insurance triple lock', tab: 'inputs', cardId: 'card-inputs-statepension', requiresAdvanced: true },
  { id: 'db_pensions', label: 'Defined Benefit (DB) Pensions', section: 'Inputs', keywords: 'db final salary nhs teachers civil service pension', tab: 'inputs', cardId: 'card-inputs-dbpension' },
  { id: 'spending_phases', label: 'Spending Phases & Target Income', section: 'Strategy', keywords: 'spending target income phases smile go-go slow-go', tab: 'strategy', cardId: 'card-strat-phases' },
  { id: 'drawdown_strategy', label: 'Drawdown Strategy & Tax Order', section: 'Strategy', keywords: 'drawdown strategy tax optimiser isa first pension first ufpls pcls', tab: 'strategy', cardId: 'card-strat-planner' },
  { id: 'projections', label: 'Projections & Wealth Chart', section: 'Projections', keywords: 'projections chart wealth portfolio balance income', tab: 'projections', cardId: 'card-proj-chart' },
  { id: 'sankey', label: 'Cash Flow Sankey Diagram', section: 'Projections', keywords: 'sankey cashflow flow diagram tax sources', tab: 'projections', cardId: 'card-cashflow-sankey', requiresAdvanced: true },
  { id: 'monte_carlo', label: 'Monte Carlo Stress Test', section: 'Risk', keywords: 'monte carlo simulation probability success sequence risk crash', tab: 'risk', cardId: 'card-risk-monte' },
  { id: 'historic_backtest', label: 'Historic Market Backtest', section: 'Risk', keywords: 'historic backtest 1929 1970s 2000 2008 ftse s&p', tab: 'risk', cardId: 'card-risk-historic', requiresAdvanced: true },
  { id: 'iht_estate', label: 'IHT & Estate Planning', section: 'Estate', keywords: 'iht inheritance tax estate nil rate band 2027 pension', tab: 'estate', cardId: 'card-estate-iht', requiresAdvanced: true },
  { id: 'mortgage', label: 'Mortgage & Property Right-Sizing', section: 'Property', keywords: 'mortgage debt overpayment house downsize right sizing property', tab: 'mortgage', cardId: 'card-mortgage-debt', requiresAdvanced: true },
  { id: 'compare', label: 'Compare Scenarios', section: 'Compare', keywords: 'compare scenarios side by side diff benchmark', tab: 'compare', cardId: 'card-compare-scenarios', requiresAdvanced: true },
  { id: 'overview', label: 'Executive Summary & Plan Insights', section: 'Summary', keywords: 'summary overview insights scorecard', tab: 'overview', cardId: 'card-plan-insights' },
  { id: 'export', label: 'Export PDF, CSV & JSON Backup', section: 'Output', keywords: 'export pdf csv json backup print report', tab: 'output', cardId: 'card-output-pdf' },
  { id: 'advanced_settings', label: 'Advanced Settings & Macro Rates', section: 'Settings', keywords: 'advanced settings inflation cpi returns tax bands macro', tab: 'advanced_settings', cardId: 'card-advanced-settings', requiresAdvanced: true },
  { id: 'documentation', label: 'Documentation & UK Tax Guides', section: 'Help', keywords: 'docs documentation user guide tax rules help faq', tab: 'documentation', cardId: 'card-doc-userguide' },
];

interface AppErrorBoundaryProps {
  children: ReactNode;
}

interface AppErrorBoundaryState {
  hasError: boolean;
  error: Error | null;
}

class AppErrorBoundary extends Component<AppErrorBoundaryProps, AppErrorBoundaryState> {
  public props: AppErrorBoundaryProps;
  public state: AppErrorBoundaryState;

  constructor(props: AppErrorBoundaryProps) {
    super(props);
    this.props = props;
    this.state = { hasError: false, error: null };
  }

  static getDerivedStateFromError(error: Error): AppErrorBoundaryState {
    return { hasError: true, error };
  }

  componentDidCatch(error: Error, errorInfo: React.ErrorInfo) {
    console.error('App Uncaught Rendering Error:', error, errorInfo);
  }

  handleReset = () => {
    try {
      localStorage.removeItem(STORAGE_KEY);
    } catch (e) {}
    window.location.reload();
  };

  render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen bg-slate-900 text-white flex items-center justify-center p-6 font-sans">
          <div className="max-w-md w-full bg-slate-800 p-6 rounded-2xl border border-slate-700 space-y-4 shadow-2xl text-center">
            <div className="w-12 h-12 rounded-full bg-rose-500/20 text-rose-400 mx-auto flex items-center justify-center text-xl font-black">
              ⚠️
            </div>
            <h2 className="text-lg font-bold">RetireFree UK Encountered an Error</h2>
            <p className="text-xs text-slate-300 leading-relaxed">
              {this.state.error?.message || 'An unexpected rendering error occurred while loading your retirement scenario.'}
            </p>
            <div className="flex gap-3 justify-center pt-2">
              <button
                onClick={this.handleReset}
                className="px-4 py-2 bg-primary-600 hover:bg-primary-700 text-white rounded-xl text-xs font-bold transition-all cursor-pointer"
              >
                Reset Scenarios & Reload
              </button>
              <button
                onClick={() => window.location.reload()}
                className="px-4 py-2 bg-slate-700 hover:bg-slate-600 text-white rounded-xl text-xs font-bold transition-all cursor-pointer"
              >
                Reload Page
              </button>
            </div>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}


export default function AppWrapper() {
  return (
    <AppErrorBoundary>
      <App />
    </AppErrorBoundary>
  );
}

function App() {
  // Theme state persisted in localStorage (defaults to dark mode)
  const [theme, setTheme] = useState<'light' | 'dark'>(() => {
    try {
      const saved = localStorage.getItem(THEME_STORAGE_KEY);
      if (saved === 'dark' || saved === 'light') return saved;
    } catch (e) {
      console.warn('Failed to read theme from localStorage:', e);
    }
    return 'dark';
  });


  const [isAppearanceModalOpen, setIsAppearanceModalOpen] = useState(false);
  const [colorTheme, setColorTheme] = useState<ColorTheme>(() => {
    try {
      return (localStorage.getItem('retireready_colorTheme') as ColorTheme) || 'emerald';
    } catch {
      return 'emerald';
    }
  });
  const [appName, setAppName] = useState<string>(() => {
    try {
      return localStorage.getItem('retireready_appName') || 'RetireFree UK';
    } catch {
      return 'RetireFree UK';
    }
  });

  useEffect(() => {
    try {
      localStorage.setItem('retireready_appName', appName || 'RetireFree UK');
    } catch {
      // Ignore storage quota / private mode errors
    }
  }, [appName]);

  const [uiScale, setUiScale] = useState<UiScale>(() => {
    try {
      return (localStorage.getItem('retireready_uiScale') as UiScale) || 'normal';
    } catch {
      return 'normal';
    }
  });

  // Apply theme, color, and scale
  useEffect(() => {
    const root = document.documentElement;
    
    // Dark mode
    if (theme === 'dark') {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
    try {
      localStorage.setItem(THEME_STORAGE_KEY, theme);
    } catch {
      // Ignore storage quota / private mode errors
    }
    
    // Color theme
    root.setAttribute('data-theme', colorTheme);
    try {
      localStorage.setItem('retireready_colorTheme', colorTheme);
    } catch {
      // Ignore storage quota / private mode errors
    }
    
    // UI Scale
    root.setAttribute('data-ui-scale', uiScale);
    try {
      localStorage.setItem('retireready_uiScale', uiScale);
    } catch {
      // Ignore storage quota / private mode errors
    }
  }, [theme, colorTheme, uiScale]);


  const handleToggleTheme = () => {
    setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'));
  };

  // Load saved scenarios from localStorage or default to PRESET_SCENARIOS
  const [scenarios, setScenarios] = useState<PlannerScenario[]>(() => {
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed) && parsed.length > 0) {
          const validated = parsed.map((s: PlannerScenario, idx: number) => ({
            ...s,
            id: s?.id || `scenario_${idx}_${Date.now()}`,
            name: s?.name || `Plan ${idx + 1}`,
            profile: sanitizeProfile(s?.profile),
            pots: sanitizePots(s?.pots, s?.pots ? ZERO_POTS : DEFAULT_POTS),
          }));
          if (validated.length > 0) return validated;
        }
      }
    } catch (e) {
      console.warn('Failed to parse localStorage scenarios:', e);
    }
    return PRESET_SCENARIOS.map((s) => ({
      ...s,
      profile: sanitizeProfile(s.profile),
      pots: sanitizePots(s.pots, DEFAULT_POTS),
    }));
  });

  const [activeScenarioId, setActiveScenarioId] = useState<string>(() => {
    return scenarios[0]?.id || 'preset_standard';
  });

  // Ensure activeScenarioId is always valid
  useEffect(() => {
    if (scenarios.length > 0) {
      const exists = scenarios.some((s) => s.id === activeScenarioId);
      if (!exists) {
        setActiveScenarioId(scenarios[0].id);
      }
    }
  }, [scenarios, activeScenarioId]);

  const [activeTab, setActiveTab] = useState<DashboardTab>('inputs');
  const [docSubTab, setDocSubTab] = useState<DocSubTabType>('user_guide');
  const [isDocPopoutOpen, setIsDocPopoutOpen] = useState(false);
  const [isMortgagePopoutOpen, setIsMortgagePopoutOpen] = useState(false);
  const [isSummaryPopoutOpen, setIsSummaryPopoutOpen] = useState(false);
  const [isComparePopoutOpen, setIsComparePopoutOpen] = useState(false);
  const [summaryModalSubTab, setSummaryModalSubTab] = useState<SummaryModalSubTab>('all');
  const [appMode, setAppMode] = useState<AppMode>(() => {
    try {
      const saved = localStorage.getItem('retireready_mode_v1');
      if (saved === 'basic' || saved === 'advanced' || saved === 'studio') return saved;
    } catch (e) {}
    return 'basic';
  });
  const studioMode = appMode === 'studio';

  useEffect(() => {
    try {
      localStorage.setItem('retireready_mode_v1', appMode);
    } catch (e) {}
  }, [appMode]);

  // Redirect to inputs tab if switching to basic mode while on an advanced-only tab
  useEffect(() => {
    if (appMode === 'basic') {
      const advancedTabs: DashboardTab[] = ['accumulation_review', 'strategy_analysis', 'estate', 'compare', 'mortgage', 'advanced_settings'];
      if (advancedTabs.includes(activeTab)) {
        setActiveTab('inputs');
      }
      if (docSubTab !== 'user_guide' && docSubTab !== 'features_guide') {
        setDocSubTab('user_guide');
      }
    }
  }, [appMode, activeTab, docSubTab]);
  const [swrHorizonYears, setSwrHorizonYears] = useState<number>(30);
  const [swrEquityPct, setSwrEquityPct] = useState<number>(60);
  const [isSidebarCollapsed, setIsSidebarCollapsed] = useState(false);
  const [activeCardId, setActiveCardId] = useState<string>('');
  const [compareScenarioAId, setCompareScenarioAId] = useState<string>('');
  const [compareScenarioBId, setCompareScenarioBId] = useState<string>('');

  const effectiveCompareAId = compareScenarioAId && scenarios.some((s) => s.id === compareScenarioAId)
    ? compareScenarioAId
    : (scenarios.find((s) => s.id === activeScenarioId)?.id || scenarios[0]?.id || '');

  const effectiveCompareBId = compareScenarioBId && scenarios.some((s) => s.id === compareScenarioBId)
    ? compareScenarioBId
    : (scenarios.find((s) => s.id !== effectiveCompareAId)?.id || effectiveCompareAId);

  const [isCompareMode, setIsCompareMode] = useState(false);
  const [showAiModal, setShowAiModal] = useState(false);
  const [isNewPlanModalOpen, setIsNewPlanModalOpen] = useState(false);

  const handleOpenGuide = () => {
    if (appMode === 'studio') {
      setDocSubTab('tax_rules');
      setIsDocPopoutOpen(true);
    } else {
      setActiveTab('documentation');
      setDocSubTab('tax_rules');
      setTimeout(() => {
        const elem = document.getElementById('card-other-taxrules');
        if (elem) {
          elem.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }
      }, 50);
    }
  };
  const [isMaximizedSpendModalOpen, setIsMaximizedSpendModalOpen] = useState(false);
  const [planToDelete, setPlanToDelete] = useState<{ id: string; name: string } | null>(null);
  const [isManagePlansModalOpen, setIsManagePlansModalOpen] = useState(false);
  const [pendingPdfExportNonce, setPendingPdfExportNonce] = useState(0);
  const [runTour, setRunTour] = useState(false);
  const [isWelcomeDismissed, setIsWelcomeDismissed] = useState<boolean>(() => {
    try {
      return localStorage.getItem(WELCOME_DISMISSED_KEY) === 'true';
    } catch {
      return false;
    }
  });
  const handleDismissWelcome = useCallback(() => {
    setIsWelcomeDismissed(true);
    try {
      localStorage.setItem(WELCOME_DISMISSED_KEY, 'true');
    } catch {
      // Ignore storage quota / private mode errors
    }
  }, []);

  // Global Quick-Jump Palette state (Ctrl/Cmd+K)
  const [isQuickJumpOpen, setIsQuickJumpOpen] = useState(false);
  const [quickJumpQuery, setQuickJumpQuery] = useState('');
  const [quickJumpIndex, setQuickJumpIndex] = useState(0);

  const [managePlansInitialTab, setManagePlansInitialTab] = useState<ManagePlansTab>('overview');
  const [isResetPresetsModalOpen, setIsResetPresetsModalOpen] = useState(false);

  // Strategy Variant duplicate conflict modal state
  const [variantConflictState, setVariantConflictState] = useState<{
    baseScenarioId: string;
    basePlanName: string;
    strategiesToCreate: DrawdownStrategy[];
    conflictingPlans: ConflictPlanInfo[];
    allProposedVariantNames: string[];
  } | null>(null);

  // Rename plan modal & inline state
  const [renameTarget, setRenameTarget] = useState<{ id: string; name: string } | null>(null);
  const [isEditingInlineName, setIsEditingInlineName] = useState(false);
  const [inlineNameText, setInlineNameText] = useState('');
  const [storageWarning, setStorageWarning] = useState<string | null>(null);

  // Save scenarios to localStorage whenever they change
  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(scenarios));
      setStorageWarning(null);
    } catch (e) {
      console.warn('Failed to save scenarios:', e);
      const isQuotaError =
        e instanceof DOMException &&
        (e.name === 'QuotaExceededError' || e.name === 'NS_ERROR_DOM_QUOTA_REACHED' || e.code === 22);
      setStorageWarning(
        isQuotaError
          ? 'Browser storage quota exceeded — recent changes could not be saved locally. Export a JSON backup or remove unused plans to free space.'
          : 'Unable to save plans to browser storage (storage may be restricted or full). Export a JSON backup to avoid losing changes.'
      );
    }
  }, [scenarios]);

  // Current active scenario, profile & pots
  const activeScenario = scenarios.find((s) => s.id === activeScenarioId) || scenarios[0] || PRESET_SCENARIOS[0];
  const profile = useMemo(() => sanitizeProfile(activeScenario?.profile), [activeScenario?.profile]);
  const pots = useMemo(() => sanitizePots(activeScenario?.pots, activeScenario?.pots ? ZERO_POTS : DEFAULT_POTS), [activeScenario?.pots]);

  // Undo / Redo history stack (max 25 entries, reset when switching scenarios)
  const activeSnapshotRef = useRef<{ profile: UserProfile; pots: InvestmentPots }>({ profile, pots });
  activeSnapshotRef.current = { profile, pots };

  const historyRef = useRef<{
    past: Array<{ profile: UserProfile; pots: InvestmentPots }>;
    future: Array<{ profile: UserProfile; pots: InvestmentPots }>;
  }>({ past: [], future: [] });
  const [historyCounts, setHistoryCounts] = useState<{ past: number; future: number }>({ past: 0, future: 0 });

  useEffect(() => {
    historyRef.current = { past: [], future: [] };
    setHistoryCounts({ past: 0, future: 0 });
  }, [activeScenarioId]);

  const handleUndo = useCallback(() => {
    const { past, future } = historyRef.current;
    if (past.length === 0) return;
    const previous = past[past.length - 1];
    const current = activeSnapshotRef.current;
    historyRef.current = {
      past: past.slice(0, -1),
      future: [current, ...future.slice(0, MAX_HISTORY_ENTRIES - 1)],
    };
    setHistoryCounts({ past: historyRef.current.past.length, future: historyRef.current.future.length });
    activeSnapshotRef.current = previous;
    setScenarios((prev) =>
      prev.map((s) =>
        s.id === activeScenarioId
          ? { ...s, profile: previous.profile, pots: previous.pots, updatedAt: new Date().toISOString() }
          : s
      )
    );
  }, [activeScenarioId]);

  const handleRedo = useCallback(() => {
    const { past, future } = historyRef.current;
    if (future.length === 0) return;
    const next = future[0];
    const current = activeSnapshotRef.current;
    historyRef.current = {
      past: [...past.slice(-(MAX_HISTORY_ENTRIES - 1)), current],
      future: future.slice(1),
    };
    setHistoryCounts({ past: historyRef.current.past.length, future: historyRef.current.future.length });
    activeSnapshotRef.current = next;
    setScenarios((prev) =>
      prev.map((s) =>
        s.id === activeScenarioId
          ? { ...s, profile: next.profile, pots: next.pots, updatedAt: new Date().toISOString() }
          : s
      )
    );
  }, [activeScenarioId]);

  // Global keyboard shortcuts: Ctrl/Cmd+K (Quick Jump), Ctrl/Cmd+Z (Undo), Ctrl/Cmd+Y or Ctrl/Cmd+Shift+Z (Redo)
  useEffect(() => {
    const handleGlobalKeyDown = (e: KeyboardEvent) => {
      const isMod = e.ctrlKey || e.metaKey;
      if (!isMod) return;

      const key = e.key.toLowerCase();
      if (key === 'k') {
        e.preventDefault();
        setIsQuickJumpOpen((prev) => !prev);
        return;
      }

      const target = e.target as HTMLElement | null;
      const tag = target?.tagName?.toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select' || target?.isContentEditable) {
        return;
      }

      if (key === 'z' && !e.shiftKey) {
        if (historyRef.current.past.length > 0) {
          e.preventDefault();
          handleUndo();
        }
      } else if (key === 'y' || (key === 'z' && e.shiftKey)) {
        if (historyRef.current.future.length > 0) {
          e.preventDefault();
          handleRedo();
        }
      }
    };

    window.addEventListener('keydown', handleGlobalKeyDown);
    return () => window.removeEventListener('keydown', handleGlobalKeyDown);
  }, [handleUndo, handleRedo]);

  // Escape keydown listener for Rename Modal
  useEffect(() => {
    if (!renameTarget) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setRenameTarget(null);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [renameTarget]);

  // Quick-Jump filtered list & navigation handler
  const filteredQuickJumpItems = useMemo(() => {
    const q = quickJumpQuery.trim().toLowerCase();
    if (!q) return QUICK_JUMP_ITEMS;
    return QUICK_JUMP_ITEMS.filter(
      (item) =>
        item.label.toLowerCase().includes(q) ||
        item.section.toLowerCase().includes(q) ||
        item.keywords.toLowerCase().includes(q)
    );
  }, [quickJumpQuery]);

  useEffect(() => {
    if (isQuickJumpOpen) {
      setQuickJumpQuery('');
      setQuickJumpIndex(0);
    }
  }, [isQuickJumpOpen]);

  useEffect(() => {
    if (!isQuickJumpOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setIsQuickJumpOpen(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isQuickJumpOpen]);

  const handleQuickJumpSelect = useCallback((item: QuickJumpItem) => {
    setIsQuickJumpOpen(false);

    if (appMode === 'basic' && item.requiresAdvanced) {
      setAppMode('advanced');
    }

    if (appMode === 'studio') {
      if (item.tab === 'documentation') {
        setDocSubTab('user_guide');
        setIsDocPopoutOpen(true);
        return;
      }
      if (item.tab === 'compare') {
        setIsComparePopoutOpen(true);
        return;
      }
      if (item.tab === 'overview') {
        setSummaryModalSubTab('all');
        setIsSummaryPopoutOpen(true);
        return;
      }
      if (item.cardId === 'card-mortgage-debt') {
        setIsMortgagePopoutOpen(true);
        return;
      }
    }

    setActiveTab(item.tab);
    setActiveCardId(item.cardId);
    if (item.tab === 'documentation') {
      setDocSubTab('user_guide');
    }

    setTimeout(() => {
      const fallbackMap: Record<string, string> = {
        'card-advanced-settings': 'card-adv-macro',
        'card-mortgage-debt': 'card-right-sizing',
      };
      const elem =
        document.getElementById(item.cardId) ||
        (fallbackMap[item.cardId] ? document.getElementById(fallbackMap[item.cardId]) : null);
      if (elem) {
        elem.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    }, 60);
  }, [appMode]);

  // Update profile for active scenario
  const handleProfileChange = useCallback((updatedProfile: UserProfile | Partial<UserProfile>) => {
    const currentProfile = activeSnapshotRef.current.profile;
    const currentPots = activeSnapshotRef.current.pots;
    const merged = { ...currentProfile, ...updatedProfile };
    const sanitized = sanitizeProfile(merged);
    if (JSON.stringify(sanitized) === JSON.stringify(currentProfile)) {
      return;
    }

    historyRef.current = {
      past: [...historyRef.current.past.slice(-(MAX_HISTORY_ENTRIES - 1)), { profile: currentProfile, pots: currentPots }],
      future: [],
    };
    setHistoryCounts({ past: historyRef.current.past.length, future: 0 });
    activeSnapshotRef.current = { profile: sanitized, pots: currentPots };

    setScenarios((prev) =>
      prev.map((s) =>
        s.id === activeScenarioId
          ? { ...s, profile: sanitized, updatedAt: new Date().toISOString() }
          : s
      )
    );
  }, [activeScenarioId]);

  // Update pots for active scenario
  const handlePotsChange = useCallback((updatedPots: InvestmentPots | Partial<InvestmentPots>) => {
    const currentProfile = activeSnapshotRef.current.profile;
    const currentPots = activeSnapshotRef.current.pots;
    const merged = { ...currentPots, ...updatedPots };
    const sanitized = sanitizePots(merged, ZERO_POTS);
    if (JSON.stringify(sanitized) === JSON.stringify(currentPots)) {
      return;
    }

    historyRef.current = {
      past: [...historyRef.current.past.slice(-(MAX_HISTORY_ENTRIES - 1)), { profile: currentProfile, pots: currentPots }],
      future: [],
    };
    setHistoryCounts({ past: historyRef.current.past.length, future: 0 });
    activeSnapshotRef.current = { profile: currentProfile, pots: sanitized };

    setScenarios((prev) =>
      prev.map((s) =>
        s.id === activeScenarioId
          ? { ...s, pots: sanitized, updatedAt: new Date().toISOString() }
          : s
      )
    );
  }, [activeScenarioId]);

  const handlePartnerPotsChange = useCallback((updatedPartnerPots: InvestmentPots) => {
    const cleanPartnerPots = sanitizePots(updatedPartnerPots, ZERO_POTS);
    handleProfileChange({
      partnerPots: cleanPartnerPots,
      partnerWorkplacePensionBalance: cleanPartnerPots.workplacePensionBalance,
      partnerSippBalance: cleanPartnerPots.sippBalance,
      partnerIsaBalance: cleanPartnerPots.stocksAndSharesIsaBalance,
    });
  }, [handleProfileChange]);

  // Scenario management actions
  const handleSelectScenario = (id: string) => {
    setActiveScenarioId(id);
    setIsEditingInlineName(false);
  };

  const handleOpenNewPlanModal = () => {
    setIsNewPlanModalOpen(true);
  };

  const handleCreatePlan = (
    mode: 'blank' | 'clone' | 'max_spender' | 'variants',
    cloneSourceId?: string,
    customName?: string
  ) => {
    const source = scenarios.find((s) => s.id === cloneSourceId) || activeScenario;
    const baseName = source.name.replace(/\s*\([^)]*\)/g, '').trim();

    if (mode === 'variants') {
      handleCreateStrategyVariants(source.id, [
        'tax_optimizer',
        'tax_free_bracket',
        'basic_rate_bracket',
        'isa_first',
        'pension_first',
      ]);
      return;
    }

    const newId = `scenario_${Date.now()}`;

    if (mode === 'blank') {
      const newName = customName?.trim() || `Plan ${scenarios.length + 1}`;
      const newScenario = createBlankScenario(newId, newName);
      setScenarios((prev) => [...prev, newScenario]);
      setActiveScenarioId(newId);
    } else if (mode === 'max_spender') {
      const maxResult = solveMaximizedSpend({ profile: source.profile, pots: source.pots });
      const newName = customName?.trim() || `${baseName} (Max Spender - £${maxResult.maxAnnualIncome.toLocaleString()}/yr)`;
      const newScenario: PlannerScenario = {
        id: newId,
        name: newName,
        updatedAt: new Date().toISOString(),
        profile: maxResult.bestCandidateProfile,
        pots: JSON.parse(JSON.stringify(source.pots)),
      };
      setScenarios((prev) => [...prev, newScenario]);
      setActiveScenarioId(newId);
    } else {
      // Single clone
      const newName = customName?.trim() || `${baseName} (Copy)`;
      const newScenario: PlannerScenario = {
        id: newId,
        name: newName,
        updatedAt: new Date().toISOString(),
        profile: JSON.parse(JSON.stringify(source.profile)),
        pots: JSON.parse(JSON.stringify(source.pots)),
      };
      setScenarios((prev) => [...prev, newScenario]);
      setActiveScenarioId(newId);
    }
  };

  const executeCreateStrategyVariants = (
    source: PlannerScenario,
    effectiveBaseName: string,
    strategiesToCreate: DrawdownStrategy[],
    replaceMatches: ConflictPlanInfo[] = []
  ) => {
    const newVariants: PlannerScenario[] = strategiesToCreate.map((strat, idx) => {
      const def = STRATEGY_DEFINITIONS.find((s) => s.id === strat);
      const stratLabel = def ? def.shortLabel : strat;
      let newProfile = JSON.parse(JSON.stringify(source.profile));
      if (newProfile.maximizedSpendConfig?.enabled) {
        newProfile = disableMaximizedSpend(newProfile);
      }
      newProfile.drawdownStrategy = strat;
      if (newProfile.isCouplePlanning) {
        newProfile.partnerDrawdownStrategy = strat;
      }

      return {
        id: `scenario_strat_${Date.now()}_${idx}`,
        name: `${effectiveBaseName} (${stratLabel})`,
        updatedAt: new Date().toISOString(),
        profile: newProfile,
        pots: JSON.parse(JSON.stringify(source.pots)),
      };
    });

    // Solve for Max Spender plan variant
    try {
      const maxResult = solveMaximizedSpend({ profile: source.profile, pots: source.pots });
      const maxSpenderScenario: PlannerScenario = {
        id: `scenario_max_spend_${Date.now()}`,
        name: `${effectiveBaseName} (Max Spender - £${maxResult.maxAnnualIncome.toLocaleString()}/yr)`,
        updatedAt: new Date().toISOString(),
        profile: maxResult.bestCandidateProfile,
        pots: JSON.parse(JSON.stringify(source.pots)),
      };
      newVariants.push(maxSpenderScenario);
    } catch (e) {
      console.error('Failed to solve max spend for strategy variants:', e);
    }

    if (replaceMatches.length > 0) {
      // Overwrite / Replace matching plans where applicable and append new ones
      const idsToRemove = new Set(replaceMatches.map((m) => m.existingScenarioId));
      setScenarios((prev) => {
        const filtered = prev.filter((s) => !idsToRemove.has(s.id));
        return [...filtered, ...newVariants];
      });
    } else {
      setScenarios((prev) => [...prev, ...newVariants]);
    }
  };

  const handleCreateStrategyVariants = (
    baseScenarioId: string,
    strategiesToCreate: DrawdownStrategy[],
    overrideBaseName?: string
  ) => {
    const source = scenarios.find((s) => s.id === baseScenarioId) || activeScenario;
    const baseName = overrideBaseName ? overrideBaseName.trim() : source.name.replace(/\s*\([^)]*\)/g, '').trim();

    // Check if any plan already exists matching this base name and strategy patterns
    // 1. Proposed variant labels
    const proposedLabels = strategiesToCreate.map((strat) => {
      const def = STRATEGY_DEFINITIONS.find((s) => s.id === strat);
      return def ? def.shortLabel : strat;
    });

    // Check for existing plans whose names start with baseName + " (" or match Max Spender
    const conflictingPlans: ConflictPlanInfo[] = [];
    scenarios.forEach((s) => {
      if (s.id === source.id) return; // Don't replace the base plan itself
      const sName = s.name.trim();

      // Check if it matches baseName (Label) or baseName (Max Spender...
      const matchesLabel = proposedLabels.some((lbl) => sName === `${baseName} (${lbl})`);
      const matchesMax = sName.startsWith(`${baseName} (Max Spender`);

      if (matchesLabel || matchesMax) {
        conflictingPlans.push({
          existingScenarioId: s.id,
          planName: s.name,
        });
      }
    });

    if (conflictingPlans.length > 0 && !overrideBaseName) {
      // Prompt user with modal to either replace or create with new base name!
      const allProposedVariantNames = proposedLabels.map((lbl) => `${baseName} (${lbl})`);
      allProposedVariantNames.push(`${baseName} (Max Spender)`);

      setVariantConflictState({
        baseScenarioId,
        basePlanName: baseName,
        strategiesToCreate,
        conflictingPlans,
        allProposedVariantNames,
      });
      return;
    }

    // No conflict or user provided override base name
    executeCreateStrategyVariants(source, baseName, strategiesToCreate);
  };

  // Save plan modal state
  const [isSavePlanModalOpen, setIsSavePlanModalOpen] = useState(false);

  const handleOpenSavePlanModal = () => {
    setIsSavePlanModalOpen(true);
  };

  const handleOverwritePlan = (id: string, updatedName: string) => {
    setScenarios((prev) =>
      prev.map((s) =>
        s.id === id
          ? {
              ...s,
              name: updatedName.trim(),
              profile: JSON.parse(JSON.stringify(profile)),
              pots: JSON.parse(JSON.stringify(pots)),
              updatedAt: new Date().toISOString(),
            }
          : s
      )
    );
    if (id !== activeScenarioId) {
      setActiveScenarioId(id);
    }
  };

  const handleSaveAsNewPlan = (newName: string) => {
    const newId = `scenario_${Date.now()}`;
    const newScenario: PlannerScenario = {
      id: newId,
      name: newName.trim(),
      updatedAt: new Date().toISOString(),
      profile: JSON.parse(JSON.stringify(profile)),
      pots: JSON.parse(JSON.stringify(pots)),
    };
    setScenarios((prev) => [...prev, newScenario]);
    setActiveScenarioId(newId);
  };

  const handleSaveScenario = () => {
    handleOpenSavePlanModal();
  };

  const handleRenameScenario = (id: string, newName: string) => {
    const trimmed = newName.trim();
    if (!trimmed) return;

    setScenarios((prev) =>
      prev.map((s) =>
        s.id === id
          ? { ...s, name: trimmed, updatedAt: new Date().toISOString() }
          : s
      )
    );
    setRenameTarget(null);
    setIsEditingInlineName(false);
  };

  const handleDeleteScenario = (id: string) => {
    const remaining = scenarios.filter((s) => s.id !== id);
    if (remaining.length === 0) {
      const freshPlan = createBlankScenario(`scenario_${Date.now()}`, 'My Retirement Plan');
      setScenarios([freshPlan]);
      setActiveScenarioId(freshPlan.id);
    } else {
      setScenarios(remaining);
      if (activeScenarioId === id) {
        setActiveScenarioId(remaining[0].id);
      }
    }
  };

  const handleResetPlanData = (id: string) => {
    setScenarios((prev) =>
      prev.map((s) =>
        s.id === id
          ? {
              ...s,
              profile: sanitizeProfile(DEFAULT_PROFILE),
              pots: sanitizePots(DEFAULT_POTS, DEFAULT_POTS),
              updatedAt: new Date().toISOString(),
            }
          : s
      )
    );
  };

  const [pendingImportScenarios, setPendingImportScenarios] = useState<PlannerScenario[] | null>(null);

  const handleImportScenarios = (importedScenarios: PlannerScenario[]) => {
    if (Array.isArray(importedScenarios) && importedScenarios.length > 0) {
      const sanitized = importedScenarios.map((s, idx) => ({
        ...s,
        id: s?.id || `scenario_${idx}_${Date.now()}`,
        name: s?.name || `Imported Plan ${idx + 1}`,
        profile: sanitizeProfile(s?.profile),
        pots: sanitizePots(s?.pots, s?.pots ? ZERO_POTS : DEFAULT_POTS),
      }));
      setPendingImportScenarios(sanitized);
    }
  };

  const handleFinalImport = (updatedScenarios: PlannerScenario[], activeIdToSet?: string) => {
    if (Array.isArray(updatedScenarios) && updatedScenarios.length > 0) {
      setScenarios(updatedScenarios);
      if (activeIdToSet) {
        setActiveScenarioId(activeIdToSet);
      } else if (updatedScenarios[0]?.id) {
        setActiveScenarioId(updatedScenarios[0].id);
      }
    }
    setPendingImportScenarios(null);
  };

  const handleResetToPreset = () => {
    if (confirm('Reset to standard presets? Your custom modifications will be replaced.')) {
      setScenarios(PRESET_SCENARIOS);
      setActiveScenarioId('preset_standard');
    }
  };

  // 60% Tax Trap Quick Fix Action
  const handleOptimizeTaxTrap = (additionalAmount: number, target: 'primary' | 'partner' = 'primary') => {
    if (additionalAmount <= 0) return;

    const targetProfile = target === 'partner' ? {
      gross: profile.partnerGrossAnnualSalary || 0,
      method: profile.partnerPensionContributionMethod || profile.pensionContributionMethod,
      pots: sanitizePots(profile.partnerPots, DEFAULT_PARTNER_POTS),
    } : {
      gross: profile.grossAnnualSalary || 0,
      method: profile.pensionContributionMethod,
      pots: sanitizePots(pots, DEFAULT_POTS),
    };

    if (targetProfile.method === 'salary_sacrifice') {
      // Calculate additional employee % needed to sacrifice the required annual amount
      const currentMonthly = targetProfile.pots.workplacePensionMonthlyEmployee || 0;
      const grossSalary = targetProfile.gross;
      let newMonthly = currentMonthly;

      if (targetProfile.pots.workplacePensionMonthlyEmployeeType === 'percent') {
        const addPct = grossSalary > 0 ? (additionalAmount / grossSalary) * 100 : 0;
        newMonthly = Math.round((currentMonthly + addPct) * 100) / 100;
      } else {
        const addMonthlyFixed = Math.ceil(additionalAmount / 12);
        newMonthly = currentMonthly + addMonthlyFixed;
      }

      if (target === 'partner') {
        handlePartnerPotsChange({
          ...targetProfile.pots,
          workplacePensionMonthlyEmployee: newMonthly,
        });
      } else {
        handlePotsChange({
          ...pots,
          workplacePensionMonthlyEmployee: newMonthly,
        });
      }
    } else {
      // Relief at source / Net pay -> Add to SIPP (net amount = gross * 0.8)
      const additionalNetMonthly = Math.ceil((additionalAmount * 0.8) / 12);
      if (target === 'partner') {
        handlePartnerPotsChange({
          ...targetProfile.pots,
          sippMonthlyContribution: (targetProfile.pots.sippMonthlyContribution || 0) + additionalNetMonthly,
        });
      } else {
        handlePotsChange({
          ...pots,
          sippMonthlyContribution: (pots.sippMonthlyContribution || 0) + additionalNetMonthly,
        });
      }
    }
  };

  // Perform live UK tax & projection calculations safely
  const { taxResult, projections, calculationError } = useMemo(() => {
    try {
      const tax = calculateUKTax(profile, pots);
      const proj = generateProjections(profile, pots, tax);
      return { taxResult: tax, projections: proj, calculationError: null };
    } catch (err) {
      console.error('Plan calculation error:', err);
      return {
        taxResult: null,
        projections: [],
        calculationError: err instanceof Error ? err.message : 'Plan calculation failed',
      };
    }
  }, [profile, pots]);

  // Keep SWR heatmap horizon aligned with the plan's Projection Horizon
  const projectionEndAge = getProjectionEndAge(profile);
  useEffect(() => {
    const yrs = Math.max(10, Math.min(60, projectionEndAge - (profile.targetRetirementAge || 60)));
    setSwrHorizonYears((prev) => (prev === yrs ? prev : yrs));
  }, [projectionEndAge, profile.targetRetirementAge]);

  // Central live Monte Carlo simulation (computed off-thread via Web Worker in browsers; sync fallback in SSR/tests)
  const [centralMonteCarloResult, setCentralMonteCarloResult] = useState<MonteCarloResult | null>(() => {
    if (typeof window !== 'undefined' && typeof Worker !== 'undefined') {
      return null;
    }
    try {
      const tax = calculateUKTax(profile, pots);
      const resolvedMcRuns = (profile.monteCarloParams?.numSimulations && profile.monteCarloParams.numSimulations !== 500)
        ? profile.monteCarloParams.numSimulations
        : 10000;
      return runMonteCarloSimulation(profile, pots, tax, {
        numSimulations: resolvedMcRuns,
        accumulationVolatility: profile.monteCarloParams?.accumulationVolatility ?? 12.0,
        decumulationVolatility: profile.monteCarloParams?.decumulationVolatility ?? 8.0,
        maxAge: getProjectionEndAge(profile),
        marketScenario: profile.monteCarloParams?.marketScenario ?? 'standard',
        stressedReturnDropPercent: profile.monteCarloParams?.stressedReturnDropPercent ?? 2.0,
        crashStartAge: profile.monteCarloParams?.crashStartAge ?? getEffectiveRetirementAge(profile, false),
        crashDurationYears: profile.monteCarloParams?.crashDurationYears ?? 2,
        crashYearDropsPercent: profile.monteCarloParams?.crashYearDropsPercent ?? [30, 15],
        useCashBuffer: profile.monteCarloParams?.useCashBuffer ?? false,
        cashBufferYears: profile.monteCarloParams?.cashBufferYears ?? 2,
        useFatTails: profile.monteCarloParams?.useFatTails ?? false,
      });
    } catch {
      return null;
    }
  });

  const prevSimInputSigRef = useRef<string>('');

  useEffect(() => {
    if (!taxResult) {
      setCentralMonteCarloResult(null);
      return;
    }

    const currentSig = JSON.stringify({
      profile,
      pots,
      taxSummary: {
        gross: taxResult.grossIncome,
        tax: (taxResult.totalIncomeTax || 0) + (taxResult.totalNationalInsurance || 0),
      },
    });

    if (prevSimInputSigRef.current === currentSig && centralMonteCarloResult !== null) {
      return;
    }

    let cancelled = false;
    warmSimulationWorker();
    const resolvedMcRuns = (profile.monteCarloParams?.numSimulations && profile.monteCarloParams.numSimulations !== 500)
      ? profile.monteCarloParams.numSimulations
      : 10000;
    const timer = setTimeout(() => {
      runMonteCarloAsync(profile, pots, taxResult, {
        numSimulations: resolvedMcRuns,
        accumulationVolatility: profile.monteCarloParams?.accumulationVolatility ?? 12.0,
        decumulationVolatility: profile.monteCarloParams?.decumulationVolatility ?? 8.0,
        maxAge: getProjectionEndAge(profile),
        marketScenario: profile.monteCarloParams?.marketScenario ?? 'standard',
        stressedReturnDropPercent: profile.monteCarloParams?.stressedReturnDropPercent ?? 2.0,
        crashStartAge: profile.monteCarloParams?.crashStartAge ?? getEffectiveRetirementAge(profile, false),
        crashDurationYears: profile.monteCarloParams?.crashDurationYears ?? 2,
        crashYearDropsPercent: profile.monteCarloParams?.crashYearDropsPercent ?? [30, 15],
        useCashBuffer: profile.monteCarloParams?.useCashBuffer ?? false,
        cashBufferYears: profile.monteCarloParams?.cashBufferYears ?? 2,
        useFatTails: profile.monteCarloParams?.useFatTails ?? false,
      })
        .then((mc) => {
          if (cancelled) return;
          prevSimInputSigRef.current = currentSig;
          setCentralMonteCarloResult(mc);
        })
        .catch((err) => {
          if (!cancelled) console.error('Central Monte Carlo calculation error:', err);
        });
    }, 60);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [profile, pots, taxResult, centralMonteCarloResult]);

  return (
    <div className="min-h-screen bg-slate-100/70 dark:bg-slate-950 text-slate-900 dark:text-slate-100 font-sans flex flex-col lg:flex-row antialiased selection:bg-primary-500 selection:text-white transition-colors duration-200">
      
      {/* Left Collapsible Navigation Sidebar (Flush against left edge) */}
      <SidebarNav
          appName={appName || 'RetireFree UK'}
        studioMode={studioMode}
        activeTab={activeTab}
        onSelectTab={(tab) => {
          if (appMode === 'studio' && tab === 'documentation') {
            setIsDocPopoutOpen(true);
            return;
          }
          if (appMode === 'studio' && tab === 'plan_management') {
            setManagePlansInitialTab('overview');
            setIsManagePlansModalOpen(true);
            return;
          }
          if (appMode === 'studio' && tab === 'overview') {
            setSummaryModalSubTab('all');
            setIsSummaryPopoutOpen(true);
            return;
          }
          if (appMode === 'studio' && tab === 'compare') {
            setIsComparePopoutOpen(true);
            return;
          }
          setActiveTab(tab);
          setActiveCardId('');
          if (appMode === 'studio') {
            const studioTabTargetMap: Record<string, string> = {
              strategy: 'card-strat-phases',
              inputs: 'card-inputs-couple',
              mortgage: 'card-right-sizing',
              advanced_settings: 'card-adv-macro',
              accumulation_review: 'card-accum-savings',
              strategy_analysis: 'card-dynamic-optimiser',
              projections: 'card-proj-chart',
              risk: 'card-risk-monte',
              estate: 'card-estate-iht',
              output: 'card-output-pdf',
            };
            const targetId = studioTabTargetMap[tab];
            if (targetId) {
              setTimeout(() => {
                const elem = document.getElementById(targetId);
                if (elem) {
                  elem.scrollIntoView({ behavior: 'smooth', block: 'start' });
                }
              }, 50);
            }
          }
        }}
        activeCardId={activeCardId}
        onSelectCard={(tabId, cardId) => {
          if (appMode === 'studio' && (tabId === 'documentation' || cardId.startsWith('card-doc-') || cardId === 'card-other-userguide' || cardId === 'card-other-taxrules')) {
            setIsDocPopoutOpen(true);
          }
          if (appMode === 'studio' && (tabId === 'plan_management' || cardId === 'card-plan-mgmt-overview' || cardId === 'card-plan-mgmt-json')) {
            setManagePlansInitialTab(cardId === 'card-plan-mgmt-json' ? 'json_backup' : 'overview');
            setIsManagePlansModalOpen(true);
          }
          if (appMode === 'studio' && cardId === 'card-mortgage-debt') {
            setIsMortgagePopoutOpen(true);
          }
          if (appMode === 'studio' && (tabId === 'compare' || cardId.startsWith('card-compare-'))) {
            setIsComparePopoutOpen(true);
          }
          if (appMode === 'studio' && tabId === 'overview') {
            const summarySubTabMap: Record<string, SummaryModalSubTab> = {
              'card-plan-insights': 'insights',
              'card-summary-strat': 'strategy_summary',
              'card-summary-chart': 'projections_chart',
              'card-summary-monte': 'stress_testing',
              'card-summary-estate': 'iht_summary',
              'card-summary-comments': 'comments',
            };
            setSummaryModalSubTab(summarySubTabMap[cardId] || 'all');
            setIsSummaryPopoutOpen(true);
          }
          setActiveTab(tabId);
          setActiveCardId(cardId);
          if (cardId === 'card-doc-userguide' || cardId === 'card-other-userguide') {
            setDocSubTab('user_guide');
          } else if (cardId === 'card-doc-studioguide') {
            setDocSubTab('studio_guide');
          } else if (cardId === 'card-doc-featuresguide') {
            setDocSubTab('features_guide');
          } else if (cardId === 'card-doc-cashbufferguide') {
            setDocSubTab('cash_buffer_guide');
          } else if (cardId === 'card-doc-lifestylingguide') {
            setDocSubTab('lifestyling_guide');
          } else if (cardId === 'card-doc-statepensionniguide') {
            setDocSubTab('state_pension_ni_guide');
          } else if (cardId === 'card-doc-ufplssmallpotsguide') {
            setDocSubTab('ufpls_small_pots_guide');
          } else if (cardId === 'card-doc-phasedretirementguide') {
            setDocSubTab('phased_retirement_guide');
          } else if (cardId === 'card-doc-taperedallowanceguide') {
            setDocSubTab('tapered_allowance_guide');
          } else if (cardId === 'card-doc-expatqropsguide') {
            setDocSubTab('expat_qrops_guide');
          } else if (cardId === 'card-doc-livingstandards') {
            setDocSubTab('living_standards');
          } else if (cardId === 'card-doc-taxrules' || cardId === 'card-other-taxrules') {
            setDocSubTab('tax_rules');
          } else if (cardId === 'card-doc-healthylife') {
            setDocSubTab('healthy_life');
          } else if (cardId === 'card-doc-mortgageguide') {
            setDocSubTab('mortgage_guide');
          } else if (cardId === 'card-doc-riskguide') {
            setDocSubTab('risk_guide');
          } else if (cardId === 'card-doc-ihtguide') {
            setDocSubTab('iht_guide');
          } else if (cardId === 'card-doc-floorguide') {
            setDocSubTab('floor_guide');
          } else if (cardId === 'card-doc-coupleguide') {
            setDocSubTab('couple_guide');
          } else if (cardId === 'card-doc-benchmarkguide') {
            setDocSubTab('benchmark_guide');
          } else if (cardId === 'card-doc-sippguide') {
            setDocSubTab('sipp_guide');
          } else if (cardId === 'card-doc-wrapperguide') {
            setDocSubTab('wrapper_guide');
          } else if (cardId === 'card-doc-selfemployedguide') {
            setDocSubTab('self_employed_guide');
          } else if (cardId === 'card-doc-dbguide') {
            setDocSubTab('db_guide');
          } else if (cardId === 'card-doc-dynamicguide') {
            setDocSubTab('dynamic_guide');
          } else if (cardId === 'card-doc-careguide') {
            setDocSubTab('care_guide');
          } else if (cardId === 'card-doc-firebridgeguide') {
            setDocSubTab('fire_bridge_guide');
          } else if (cardId === 'card-doc-cgtharvestingguide') {
            setDocSubTab('cgt_harvesting_guide');
          } else if (cardId === 'card-doc-recyclingguide') {
            setDocSubTab('recycling_guide');
          } else if (cardId === 'card-doc-fourpercentguide') {
            setDocSubTab('four_percent_guide');
          } else if (cardId === 'card-doc-spendingsmileguide') {
            setDocSubTab('spending_smile_guide');
          } else if (cardId === 'card-doc-sayebayeguide') {
            setDocSubTab('saye_baye_guide');
          }
          setTimeout(() => {
            const aliasMap: Record<string, string> = {
              'card-strat-macro': 'card-adv-macro',
              'card-proj-macro': 'card-adv-macro',
              'card-advanced-settings': 'card-adv-macro',
              'card-mortgage-debt': 'card-right-sizing',
              'card-mortgage-downsize': 'card-right-sizing',
              'card-studio-strat-planner': 'card-strat-planner',
              'card-studio-strat-phases': 'card-strat-phases',
              'card-studio-strat-gilt-ladder': 'card-strat-gilt-ladder',
            };
            const aliasId = aliasMap[cardId];
            const elem = document.getElementById(cardId) || (aliasId ? document.getElementById(aliasId) : null);
            if (elem) {
              elem.scrollIntoView({ behavior: 'smooth', block: 'start' });
            }
          }, 50);
        }}
        isCollapsed={isSidebarCollapsed}
        onToggleCollapse={() => setIsSidebarCollapsed(!isSidebarCollapsed)}
        appMode={appMode}
        onSetAppMode={setAppMode}
        theme={theme}
        onToggleTheme={() => setIsAppearanceModalOpen(true)}
        onStartTour={() => setRunTour(true)}
        scenarios={scenarios}
        activeScenarioId={activeScenarioId}
        onSelectScenario={handleSelectScenario}
        onNewScenario={handleOpenNewPlanModal}
        onSaveScenario={handleSaveScenario}
        onOpenManagePlans={() => setIsManagePlansModalOpen(true)}
        onImportScenarios={handleImportScenarios}
        onOpenGuide={handleOpenGuide}
        onOpenAiAdvisor={() => setShowAiModal(true)}
      />

      {/* Main Right App Content Area */}
      <div className="flex-1 min-w-0 flex flex-col">

      {/* Top Navigation */}
      <Header
        scenarios={scenarios}
        activeScenarioId={activeScenarioId}
        activeTab={activeTab}
        onSelectScenario={handleSelectScenario}
        onNewScenario={handleOpenNewPlanModal}
        onSaveScenario={handleSaveScenario}
        onDeleteScenario={handleDeleteScenario}
        onRequestDeleteScenario={(id, name) => setPlanToDelete({ id, name })}
        onOpenManagePlans={() => setIsManagePlansModalOpen(true)}
        onImportScenarios={handleImportScenarios}
        onOpenGuide={handleOpenGuide}
        onOpenAiAdvisor={() => setShowAiModal(true)}
        onOpenMaximizedSpendModal={() => setIsMaximizedSpendModalOpen(true)}
        theme={theme}
        onToggleTheme={() => setIsAppearanceModalOpen(true)}
        canUndo={historyCounts.past > 0}
        canRedo={historyCounts.future > 0}
        onUndo={handleUndo}
        onRedo={handleRedo}
        onOpenQuickJump={() => setIsQuickJumpOpen(true)}
        isRealTerms={profile.adjustForInflation !== false}
      />

      {/* Main Container */}
      <Suspense fallback={<div className="flex-1 flex items-center justify-center p-8 text-xs font-semibold text-slate-400">Loading planner module...</div>}>
      <main className={`flex-1 max-w-[1600px] w-full mx-auto px-4 sm:px-6 lg:px-8 py-4 ${studioMode ? '' : 'space-y-6'}`}>
        
        {/* First-Run Dismissible Welcome Banner */}
        {!isWelcomeDismissed && (
          <div className={`bg-primary-50/90 dark:bg-primary-950/40 border border-primary-200/80 dark:border-primary-800/70 rounded-2xl px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3 shadow-2xs ${studioMode ? 'mb-4' : ''}`}>
            <div className="flex items-start sm:items-center gap-2.5 min-w-0">
              <div className="p-1.5 rounded-xl bg-primary-100 dark:bg-primary-900/70 text-primary-700 dark:text-primary-300 shrink-0">
                <Sparkles className="w-4 h-4" />
              </div>
              <p className="text-xs sm:text-sm text-slate-700 dark:text-slate-200 leading-snug">
                <span className="font-extrabold text-slate-900 dark:text-white">Sample UK retirement plan pre-loaded.</span>{' '}
                Explore the live projections, start with your own blank plan, or take a quick tour.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => {
                  handleCreatePlan('blank');
                  handleDismissWelcome();
                }}
                className="px-3 py-1.5 rounded-xl text-xs font-bold bg-primary-600 hover:bg-primary-700 text-white transition-colors shadow-2xs cursor-pointer"
              >
                Start Blank Plan
              </button>
              <button
                type="button"
                onClick={() => {
                  handleDismissWelcome();
                  setRunTour(true);
                }}
                className="px-3 py-1.5 rounded-xl text-xs font-bold bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 text-primary-700 dark:text-primary-300 border border-primary-200 dark:border-primary-800 transition-colors cursor-pointer"
              >
                Take 60-Sec Tour
              </button>
              <button
                type="button"
                onClick={handleDismissWelcome}
                className="px-2.5 py-1.5 rounded-xl text-xs font-semibold text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200 hover:bg-primary-100/60 dark:hover:bg-primary-900/40 transition-colors cursor-pointer"
              >
                Dismiss
              </button>
            </div>
          </div>
        )}
        
        
        {/* Main Dashboard Content Area */}

        {/* Main Dashboard Content Area */}
        <div className="w-full space-y-6">
            {/* Local Storage Persistence Warning Banner */}
            {storageWarning && (
              <div
                role="alert"
                className="flex items-start justify-between gap-3 bg-amber-50 dark:bg-amber-950/70 text-amber-900 dark:text-amber-200 border border-amber-300 dark:border-amber-700 px-4 py-3 rounded-2xl text-xs font-semibold shadow-xs"
              >
                <div className="flex items-start gap-2.5">
                  <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                  <span>{storageWarning}</span>
                </div>
                <button
                  type="button"
                  onClick={() => setStorageWarning(null)}
                  className="text-amber-700 dark:text-amber-300 hover:text-amber-900 dark:hover:text-amber-100 p-0.5 rounded-lg cursor-pointer shrink-0"
                  aria-label="Dismiss storage warning"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            )}

            {/* Plan Loading Failure Fallback Banner */}
            {calculationError && (
              <div className="bg-rose-50 dark:bg-rose-950/60 p-6 rounded-3xl border border-rose-300 dark:border-rose-800 space-y-4 text-center my-4">
                <div className="flex items-center justify-center gap-2 text-rose-700 dark:text-rose-300 font-extrabold text-base">
                  <AlertTriangle className="w-5 h-5" />
                  <span>Unable to Load Retirement Plan: "{activeScenario.name}"</span>
                </div>
                <p className="text-xs text-rose-600 dark:text-rose-400 max-w-xl mx-auto">
                  An error occurred while computing tax rules or financial projections for this plan: {calculationError}
                </p>
                <div className="flex items-center justify-center gap-3 pt-1">
                  <button
                    onClick={() => handleDeleteScenario(activeScenario.id)}
                    className="px-4 py-2 bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold rounded-xl flex items-center gap-1.5 transition-colors cursor-pointer shadow-xs"
                  >
                    <Trash2 className="w-4 h-4" />
                    <span>Remove Plan</span>
                  </button>
                  <button
                    onClick={() => handleResetPlanData(activeScenario.id)}
                    className="px-4 py-2 bg-slate-200 dark:bg-slate-800 hover:bg-slate-300 text-slate-800 dark:text-slate-200 text-xs font-bold rounded-xl flex items-center gap-1.5 transition-colors cursor-pointer"
                  >
                    <RotateCcw className="w-4 h-4" />
                    <span>Reset Plan Data</span>
                  </button>
                </div>
              </div>
            )}

            {/* Dashboard Content Wrapped in Plan Error Boundary */}
            <PlanErrorBoundary
              key={activeScenarioId}
              activeScenario={activeScenario}
              onDeleteScenario={handleDeleteScenario}
              onResetPlanData={handleResetPlanData}
            >
            
            {/* STUDIO MODE */}
            {studioMode && (
              <div className="flex flex-col lg:flex-row lg:h-[calc(100vh-140px)] gap-6 lg:overflow-hidden -mx-4 sm:-mx-6 lg:-mx-8 px-4 sm:px-6 lg:px-8">
                {/* Left Pane: Inputs */}
                <div className="w-full lg:w-[35%] lg:h-full lg:overflow-y-auto lg:pr-2 custom-scrollbar lg:pb-32 studio-mode-left">
                  <div className="space-y-6">
                    {/* 1. Planning mode */}
                    <div id="card-inputs-couple" className="scroll-mt-24 transition-all duration-300">
                      <div className="couple-planning-studio-wrapper"><CouplePlanningCard isStudioMode={true} profile={profile} onChange={handleProfileChange} /></div>
                    </div>
                    {/* 2. Personal profile and nmpa timeline */}
                    <div id="card-inputs-profile" className="scroll-mt-24 transition-all duration-300">
                      <ProfileInputs isStudioMode={true} profile={profile} onChange={handleProfileChange} pots={pots} />
                    </div>
                    {/* 3. Investment pot balances */}
                    <div id="card-inputs-pots" className="scroll-mt-24 transition-all duration-300">
                      <PotManager isStudioMode={true}
                        pots={pots}
                        onChange={handlePotsChange}
                        taxResult={taxResult}
                        profile={profile}
                        partnerPots={profile.partnerPots}
                        onPartnerPotsChange={handlePartnerPotsChange}
                      />
                    </div>
                    {/* 4. Contributions */}
                    <div id="card-inputs-oneoff" className="scroll-mt-24 transition-all duration-300">
                      <InvestmentContributionManager isStudioMode={true} profile={profile} onChange={handleProfileChange} />
                    </div>
                    {/* 5. Investment transfers */}
                    <div id="card-inputs-transfers" className="scroll-mt-24 transition-all duration-300">
                      <PotTransferManager isStudioMode={true} profile={profile} onChange={handleProfileChange} pots={pots} />
                    </div>
                    {/* 6. State pension forecast */}
                    <div id="card-inputs-statepension" className="scroll-mt-24 transition-all duration-300">
                      <StatePensionCard isStudioMode={true} profile={profile} onChange={handleProfileChange} />
                    </div>
                    {/* 7. Defined benefit pensions */}
                    <div id="card-inputs-dbpension" className="scroll-mt-24 transition-all duration-300">
                      <DbPensionManager isStudioMode={true} profile={profile} onChange={handleProfileChange} />
                    </div>
                    {/* 8. Fixed income & disability benefits */}
                    <div id="card-inputs-fixedincome" className="scroll-mt-24 transition-all duration-300">
                      <FixedIncomeManager isStudioMode={true} profile={profile} onChange={handleProfileChange} />
                    </div>
                    {/* 9. Life events */}
                    <div id="card-inputs-lifeevents" className="scroll-mt-24 transition-all duration-300">
                      <LifeEventsDecumulationCard isStudioMode={true} profile={profile} pots={pots} projections={projections} onChange={handleProfileChange} />
                    </div>
                    {/* 10. Investment, platform & advisor fees */}
                    <div id="card-inputs-fees" className="scroll-mt-24 transition-all duration-300">
                      <InvestmentFeesCard isStudioMode={true} profile={profile} pots={pots} onChange={handleProfileChange} />
                    </div>
                    {/* 11. Retirement income requirement */}
                    <div id="card-strat-phases" className="scroll-mt-24 transition-all duration-300">
                      <SpendingPhasesCard isStudioMode={true}
                        profile={profile}
                        onChange={handleProfileChange}
                        onOpenMaximizedSpendModal={() => setIsMaximizedSpendModalOpen(true)}
                        appMode={appMode}
                      />
                    </div>
                    {/* 12. Drawdown strategy */}
                    <div id="card-strat-planner" className="scroll-mt-24 transition-all duration-300">
                      <DrawdownPlanner isStudioMode={true}
                        profile={profile}
                        pots={pots}
                        projections={projections}
                        onChange={handleProfileChange}
                        scenarios={scenarios}
                        activeScenarioId={activeScenarioId}
                        onCreateStrategyVariants={handleCreateStrategyVariants}
                        onNavigateToCompare={() => {
                          if (appMode === 'studio') {
                            setIsComparePopoutOpen(true);
                          } else {
                            setActiveTab('compare');
                          }
                        }}
                        onOpenMaximizedSpendModal={() => setIsMaximizedSpendModalOpen(true)}
                        appMode={appMode}
                      />
                    </div>
                    {/* 13. UK gilt ladder strategy */}
                    <div id="card-strat-gilt-ladder" className="scroll-mt-24 transition-all duration-300">
                      <GiltLadderCard isStudioMode={true}
                        profile={profile}
                        pots={pots}
                        projections={projections}
                        onChange={handleProfileChange}
                      />
                    </div>
                    {/* 14. Right sizings your home */}
                    <div id="card-right-sizing" className="scroll-mt-24 transition-all duration-300">
                      <RightSizingCard isStudioMode={true} profile={profile} onChange={handleProfileChange} />
                    </div>
                    {/* 15. Asset allocation & macro settings */}
                    <div id="card-inputs-macro" className="scroll-mt-24 transition-all duration-300">
                      <div id="card-adv-macro">
                        <MacroSettingsCard isStudioMode={true} profile={profile} pots={pots} onChange={handleProfileChange} />
                      </div>
                    </div>
                    {/* 16. AI Tax & Pension Advisor */}
                    <div id="card-ai-advisor" className="scroll-mt-24 transition-all duration-300">
                      <div className={`bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 rounded-3xl p-5 shadow-xs flex flex-col justify-between gap-4 ${studioMode ? "" : "sm:flex-row sm:items-center"}`}>
                        <div className="flex items-center gap-3">
                          <div className="p-2.5 bg-indigo-100 dark:bg-indigo-950/60 text-indigo-600 dark:text-indigo-400 rounded-2xl shrink-0">
                            <Sparkles className="w-5 h-5" />
                          </div>
                          <h3 className="text-base font-extrabold text-slate-900 dark:text-slate-100">
                            AI Tax &amp; Pension Advisor
                          </h3>
                        </div>
                        <button
                          type="button"
                          onClick={() => setShowAiModal(true)}
                          className="py-2.5 px-5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl text-xs font-extrabold transition-all cursor-pointer shadow-xs flex items-center justify-center gap-2 shrink-0"
                        >
                          <Sparkles className="w-4 h-4" />
                          <span>Launch AI Tax Advisor</span>
                        </button>
                      </div>
                    </div>
                    {/* 17. Inheritance Tax & Estate Planning */}
                    <div id="card-estate-iht" className="scroll-mt-24 transition-all duration-300">
                      <IhtEstatePlanningCard isStudioMode={true} profile={profile} projections={projections} onChange={handleProfileChange} />
                    </div>
                  </div>
                </div>
                {/* Right Pane: Analysis & Strategy */}
                <div className="w-full lg:w-[65%] lg:h-full lg:overflow-y-auto space-y-6 lg:pl-2 custom-scrollbar pb-16 lg:pb-32">
                  <div className="space-y-6">
                    <div id="card-proj-chart" className="scroll-mt-24 transition-all duration-300">
                      <ProjectionChart
                        projections={projections}
                        profile={profile}
                        pots={pots}
                        onChange={handleProfileChange}
                        onPotsChange={handlePotsChange}
                        onOpenMaximizedSpendModal={() => setIsMaximizedSpendModalOpen(true)}
                        appMode={appMode}
                      />
                    </div>
                    <div id="card-cashflow-sankey" className="scroll-mt-24 transition-all duration-300">
                      <CashFlowSankeyCard
                        projections={projections}
                        profile={profile}
                        pots={pots}
                        taxResult={taxResult}
                        appMode={appMode}
                        onChange={handleProfileChange}
                      />
                    </div>
                    <div id="card-risk-monte" className="scroll-mt-24 transition-all duration-300">
                      <MonteCarloCard profile={profile} pots={pots} taxResult={taxResult} precomputedResult={centralMonteCarloResult} onChange={handleProfileChange} appMode={appMode} />
                    </div>
                    <div id="card-risk-dynamic-spending" className="scroll-mt-24 transition-all duration-300">
                      <DynamicSpendingCard profile={profile} pots={pots} projections={projections} monteCarloResult={centralMonteCarloResult} onChange={handleProfileChange} />
                    </div>
                      <div id="card-risk-historic" className="scroll-mt-24 transition-all duration-300">
                      <HistoricModelingCard profile={profile} pots={pots} taxResult={taxResult} onChange={handleProfileChange} appMode={appMode} />
                    </div>
                    {/* Drawdown Analysis Cards */}
                    <div id="card-dynamic-optimiser" className="scroll-mt-24 transition-all duration-300">
                      <DynamicOptimiserCard
                        profile={profile}
                        pots={pots}
                        taxResult={taxResult}
                        projections={projections}
                        appMode={appMode}
                        monteCarloResult={centralMonteCarloResult}
                        onRunStressTest={() => {
                          setActiveTab('risk');
                          const elem = document.getElementById('card-risk-monte');
                          if (elem) {
                            elem.scrollIntoView({ behavior: 'smooth', block: 'start' });
                          }
                        }}
                        onChange={handleProfileChange}
                      />
                    </div>
                    <div id="card-swr-trajectory-chart" className="scroll-mt-24 transition-all duration-300">
                      <SwrTrajectoryChart projections={projections} profile={profile} />
                    </div>
                    <div id="card-pwr-metric" className="scroll-mt-24 transition-all duration-300">
                      <PwrMetricBannerCard profile={profile} pots={pots} projections={projections} />
                    </div>
                    <div id="card-swr-uk-us-benchmark" className="scroll-mt-24 transition-all duration-300">
                      <SwrUkUsBenchmarkCard />
                    </div>
                    <div id="card-swr-matrix" className="scroll-mt-24 transition-all duration-300">
                      <SwrMatrixCard
                        profile={profile}
                        pots={pots}
                        horizonYears={swrHorizonYears}
                        onHorizonYearsChange={setSwrHorizonYears}
                        equityPct={swrEquityPct}
                        onEquityPctChange={setSwrEquityPct}
                      />
                    </div>
                    <div id="card-guardrail-gauge" className="scroll-mt-24 transition-all duration-300">
                      <WithdrawalGuardrailGaugeCard
                        profile={profile}
                        pots={pots}
                        projections={projections}
                        horizonYears={swrHorizonYears}
                        equityPct={swrEquityPct}
                      />
                    </div>
                    <div id="card-essential-floor-split" className="scroll-mt-24 transition-all duration-300">
                      <EssentialFloorSplitCard profile={profile} pots={pots} onChange={handleProfileChange} />
                    </div>
                    <div id="card-tranche-visualisation" className="scroll-mt-24 transition-all duration-300">
                      <TrancheCrystallisationVisualiserCard
                        profile={profile}
                        pots={pots}
                        projections={projections}
                        onChange={handleProfileChange}
                      />
                    </div>
                    {/* Asset Location & Strategy Depletion Sequence (strategy-contextualised) */}
                    <div id="card-strat-asset-location-analysis" className="scroll-mt-24 transition-all duration-300">
                      <AssetLocationTaxDragCard
                        profile={profile}
                        pots={pots}
                        projections={projections}
                        onChange={handleProfileChange}
                        drawdownStrategy={profile.drawdownStrategy}
                        partnerDrawdownStrategy={profile.partnerDrawdownStrategy}
                        basis="retirement"
                      />
                    </div>
                    {/* Monthly Savings & Capacity */}
                    <div id="card-accum-savings" className="scroll-mt-24 transition-all duration-300">
                      <MonthlySavingsRateCard profile={profile} pots={pots} />
                    </div>
                    {/* ISA vs Pension Tax Efficiency */}
                    <div id="card-accum-efficiency" className="scroll-mt-24 transition-all duration-300">
                      <IsaVsPensionEfficiencyCard
                        profile={profile}
                        pots={pots}
                        taxResult={taxResult}
                        projections={projections}
                        onChange={handleProfileChange}
                      />
                    </div>
                    {/* 60% Tax Trap Optimiser */}
                    <div id="card-accum-tax" className="scroll-mt-24 transition-all duration-300">
                      <TaxOptimizerCard
                        taxResult={taxResult}
                        profile={profile}
                        pots={pots}
                        onOptimizeTaxTrap={handleOptimizeTaxTrap}
                      />
                    </div>
                    {/* Pre-Retirement Salary Sacrifice & Employer NI Pass-Through Optimizer */}
                    <div id="card-accum-salary-sacrifice" className="scroll-mt-24 transition-all duration-300">
                      <SalarySacrificeOptimizerCard
                        profile={profile}
                        pots={pots}
                        onChange={handleProfileChange}
                      />
                    </div>
                    {/* Asset Location Treemap & Tax-Drag Ring */}
                    <div id="card-accum-asset-location" className="scroll-mt-24 transition-all duration-300">
                      <AssetLocationTaxDragCard
                        profile={profile}
                        pots={pots}
                        projections={projections}
                        onChange={handleProfileChange}
                        basis="current"
                      />
                    </div>
                    {/* Accumulation Ledger */}
                    <div id="card-accum-ledger" className="scroll-mt-24 transition-all duration-300">
                      <AccumulationLedgerCard
                        profile={profile}
                        pots={pots}
                        onChange={handleProfileChange}
                      />
                    </div>
                    {/* Year by Year Cash Flow Ledger */}
                    <div id="card-proj-table" className="scroll-mt-24 transition-all duration-300">
                      <AnnualBreakdownTable
                        projections={projections}
                        profile={profile}
                        taxResult={taxResult}
                        onChange={handleProfileChange}
                      />
                    </div>
                    {/* Full PDF Report & Export Hub */}
                    <div id="card-output-pdf" className="scroll-mt-24 transition-all duration-300">
                      <ExportSection appName={appName || "RetireFree UK"}
                        variant="all"
                        profile={profile}
                        pots={pots}
                        projections={projections}
                        taxResult={taxResult}
                        planName={activeScenario.name}
                        scenarios={scenarios}
                        onImportScenarios={handleImportScenarios}
                        autoExportPdfNonce={pendingPdfExportNonce}
                        onAutoExportPdfHandled={() => setPendingPdfExportNonce(0)}
                      />
                    </div>
                  </div>
                </div>
              </div>
            )}


            {/* Tab: Plan Management */}
            {!studioMode && activeTab === 'plan_management' && (
              <div className="space-y-6">
                <div id="card-plan-mgmt-overview" className="scroll-mt-24 transition-all duration-300">
                  <PlanManagementCard
                    scenarios={scenarios}
                    activeScenarioId={activeScenarioId}
                    onSelectScenario={handleSelectScenario}
                    onOutputPdfPlan={(id) => {
                      if (id !== activeScenarioId) {
                        handleSelectScenario(id);
                      }
                      setActiveTab('output');
                      setPendingPdfExportNonce((n) => n + 1);
                    }}
                    onSaveScenario={handleOpenSavePlanModal}
                    onNewScenario={handleOpenNewPlanModal}
                    onRequestDeleteScenario={(id, name) => setPlanToDelete({ id, name })}
                    onRenameScenario={handleRenameScenario}
                    onOpenManagePlans={() => {
                      setManagePlansInitialTab('overview');
                      setIsManagePlansModalOpen(true);
                    }}
                    onImportScenarios={handleImportScenarios}
                  />
                </div>
              </div>
            )}

            {/* Tab 1: Input & Accumulation */}
            {!studioMode && activeTab === 'inputs' && (
              <div className="space-y-6">
                <div id="card-inputs-couple" className="scroll-mt-24 transition-all duration-300">
                  <CouplePlanningCard profile={profile} onChange={handleProfileChange} />
                </div>
                <div id="card-inputs-profile" className="scroll-mt-24 transition-all duration-300">
                  <ProfileInputs profile={profile} onChange={handleProfileChange} pots={pots} />
                </div>
                <div id="card-inputs-pots" className="scroll-mt-24 transition-all duration-300">
                  <PotManager
                    pots={pots}
                    onChange={handlePotsChange}
                    taxResult={taxResult}
                    profile={profile}
                    partnerPots={profile.partnerPots}
                    onPartnerPotsChange={handlePartnerPotsChange}
                  />
                </div>
                <div id="card-inputs-oneoff" className="scroll-mt-24 transition-all duration-300">
                  <OneOffContributionManager profile={profile} onChange={handleProfileChange} />
                </div>
                {appMode === 'advanced' && (
                  <>
                    <div id="card-inputs-transfers" className="scroll-mt-24 transition-all duration-300">
                      <PotTransferManager profile={profile} onChange={handleProfileChange} pots={pots} />
                    </div>
                    <div id="card-inputs-statepension" className="scroll-mt-24 transition-all duration-300">
                      <StatePensionCard profile={profile} onChange={handleProfileChange} />
                    </div>
                  </>
                )}
                <div id="card-inputs-dbpension" className="scroll-mt-24 transition-all duration-300">
                  <DbPensionManager profile={profile} onChange={handleProfileChange} />
                </div>
                <div id="card-inputs-fixedincome" className="scroll-mt-24 transition-all duration-300">
                  <FixedIncomeManager profile={profile} onChange={handleProfileChange} />
                </div>
                {appMode === 'advanced' && (
                  <>
                    <div id="card-inputs-lifeevents" className="scroll-mt-24 transition-all duration-300">
                      <LifeEventsDecumulationCard profile={profile} pots={pots} projections={projections} onChange={handleProfileChange} />
                    </div>
                    <div id="card-inputs-fees" className="scroll-mt-24 transition-all duration-300">
                      <InvestmentFeesCard profile={profile} pots={pots} onChange={handleProfileChange} />
                    </div>
                  </>
                )}
                <div id="card-inputs-macro" className="scroll-mt-24 transition-all duration-300">
                  <MacroSettingsCard profile={profile} pots={pots} onChange={handleProfileChange} />
                </div>
              </div>
            )}

            {/* Tab 2: Drawdown Planning */}
            {!studioMode && activeTab === 'strategy' && (
              <div className="space-y-6">
                <div id="card-strat-phases" className="scroll-mt-24 transition-all duration-300">
                  <SpendingPhasesCard
                    profile={profile}
                    onChange={handleProfileChange}
                    onOpenMaximizedSpendModal={() => setIsMaximizedSpendModalOpen(true)}
                    appMode={appMode}
                  />
                </div>
                <div id="card-strat-planner" className="scroll-mt-24 transition-all duration-300">
                  <DrawdownPlanner
                    profile={profile}
                    pots={pots}
                    projections={projections}
                    onChange={handleProfileChange}
                    scenarios={scenarios}
                    activeScenarioId={activeScenarioId}
                    onCreateStrategyVariants={handleCreateStrategyVariants}
                    onNavigateToCompare={() => setActiveTab('compare')}
                    onOpenMaximizedSpendModal={() => setIsMaximizedSpendModalOpen(true)}
                    appMode={appMode}
                  />
                </div>
                {appMode === 'advanced' && (
                  <div id="card-strat-gilt-ladder" className="scroll-mt-24 transition-all duration-300">
                    <GiltLadderCard
                      profile={profile}
                      pots={pots}
                      projections={projections}
                      onChange={handleProfileChange}
                    />
                  </div>
                )}
                {appMode === 'advanced' && (
                  <div id="card-strat-macro" className="scroll-mt-24 transition-all duration-300">
                    <MacroSettingsCard profile={profile} pots={pots} onChange={handleProfileChange} />
                  </div>
                )}
              </div>
            )}

            {/* Tab 3: Property Planning */}
            {!studioMode && activeTab === 'mortgage' && (
              <div className="space-y-6">
                <div id="card-mortgage-debt" className="scroll-mt-24 transition-all duration-300">
                  <MortgageDebtCard profile={profile} onChange={handleProfileChange} />
                </div>
                <div id="card-right-sizing" className="scroll-mt-24 transition-all duration-300">
                  <RightSizingCard profile={profile} onChange={handleProfileChange} />
                </div>
              </div>
            )}

            {/* Tab 4: Accumulation Analysis (Advanced Only) */}
            {!studioMode && activeTab === 'accumulation_review' && appMode === 'advanced' && (
              <div className="space-y-6">
                <div id="card-accum-savings" className="scroll-mt-24 transition-all duration-300">
                  <MonthlySavingsRateCard profile={profile} pots={pots} />
                </div>
                <div id="card-accum-efficiency" className="scroll-mt-24 transition-all duration-300">
                  <IsaVsPensionEfficiencyCard
                    profile={profile}
                    pots={pots}
                    taxResult={taxResult}
                    projections={projections}
                    onChange={handleProfileChange}
                  />
                </div>
                <div id="card-accum-tax" className="scroll-mt-24 transition-all duration-300">
                  <TaxOptimizerCard
                    taxResult={taxResult}
                    profile={profile}
                    pots={pots}
                    onOptimizeTaxTrap={handleOptimizeTaxTrap}
                  />
                </div>
                <div id="card-accum-salary-sacrifice" className="scroll-mt-24 transition-all duration-300">
                  <SalarySacrificeOptimizerCard
                    profile={profile}
                    pots={pots}
                    onChange={handleProfileChange}
                  />
                </div>
                <div id="card-accum-asset-location" className="scroll-mt-24 transition-all duration-300">
                  <AssetLocationTaxDragCard
                    profile={profile}
                    pots={pots}
                    projections={projections}
                    onChange={handleProfileChange}
                    basis="current"
                  />
                </div>
                <div id="card-accum-ledger" className="scroll-mt-24 transition-all duration-300">
                  <AccumulationLedgerCard
                    profile={profile}
                    pots={pots}
                    onChange={handleProfileChange}
                  />
                </div>
              </div>
            )}

            {/* Tab 5: Drawdown Analysis (Advanced Mode Only) */}
            {!studioMode && activeTab === 'strategy_analysis' && (
              <div className="space-y-6">
                <div id="card-dynamic-optimiser" className="scroll-mt-24 transition-all duration-300">
                  <DynamicOptimiserCard
                    profile={profile}
                    pots={pots}
                    taxResult={taxResult}
                    projections={projections}
                    appMode={appMode}
                    monteCarloResult={centralMonteCarloResult}
                    onRunStressTest={() => setActiveTab('risk')}
                    onChange={handleProfileChange}
                  />
                </div>
                <div id="card-swr-trajectory-chart" className="scroll-mt-24 transition-all duration-300">
                  <SwrTrajectoryChart projections={projections} profile={profile} />
                </div>
                <div id="card-pwr-metric" className="scroll-mt-24 transition-all duration-300">
                  <PwrMetricBannerCard profile={profile} pots={pots} projections={projections} />
                </div>
                <div id="card-swr-uk-us-benchmark" className="scroll-mt-24 transition-all duration-300">
                  <SwrUkUsBenchmarkCard />
                </div>
                <div id="card-swr-matrix" className="scroll-mt-24 transition-all duration-300">
                  <SwrMatrixCard
                    profile={profile}
                    pots={pots}
                    horizonYears={swrHorizonYears}
                    onHorizonYearsChange={setSwrHorizonYears}
                    equityPct={swrEquityPct}
                    onEquityPctChange={setSwrEquityPct}
                  />
                </div>
                <div id="card-guardrail-gauge" className="scroll-mt-24 transition-all duration-300">
                  <WithdrawalGuardrailGaugeCard
                    profile={profile}
                    pots={pots}
                    projections={projections}
                    horizonYears={swrHorizonYears}
                    equityPct={swrEquityPct}
                  />
                </div>
                <div id="card-essential-floor-split" className="scroll-mt-24 transition-all duration-300">
                  <EssentialFloorSplitCard profile={profile} pots={pots} onChange={handleProfileChange} />
                </div>
                <div id="card-tranche-visualisation" className="scroll-mt-24 transition-all duration-300">
                  <TrancheCrystallisationVisualiserCard
                    profile={profile}
                    pots={pots}
                    projections={projections}
                    onChange={handleProfileChange}
                  />
                </div>
                {/* Asset Location & Strategy Depletion Sequence */}
                <div id="card-strat-asset-location-analysis" className="scroll-mt-24 transition-all duration-300">
                  <AssetLocationTaxDragCard
                    profile={profile}
                    pots={pots}
                    projections={projections}
                    onChange={handleProfileChange}
                    drawdownStrategy={profile.drawdownStrategy}
                    partnerDrawdownStrategy={profile.partnerDrawdownStrategy}
                    basis="retirement"
                  />
                </div>
                <div id="card-ai-advisor" className="scroll-mt-24 transition-all duration-300">
                  <div className={`bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 rounded-3xl p-5 shadow-xs flex flex-col justify-between gap-4 ${studioMode ? "" : "sm:flex-row sm:items-center"}`}>
                    <div className="flex items-center gap-3">
                      <div className="p-2.5 bg-indigo-100 dark:bg-indigo-950/60 text-indigo-600 dark:text-indigo-400 rounded-2xl shrink-0">
                        <Sparkles className="w-5 h-5" />
                      </div>
                      <h3 className="text-base font-extrabold text-slate-900 dark:text-slate-100">
                        AI Tax &amp; Pension Advisor
                      </h3>
                    </div>
                    <button
                      type="button"
                      onClick={() => setShowAiModal(true)}
                      className="py-2.5 px-5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl text-xs font-extrabold transition-all cursor-pointer shadow-xs flex items-center justify-center gap-2 shrink-0"
                    >
                      <Sparkles className="w-4 h-4" />
                      <span>Launch AI Tax Advisor</span>
                    </button>
                  </div>
                </div>
              </div>
            )}

            {/* Tab 4: Projection */}
            {!studioMode && activeTab === 'projections' && (
              <div className="space-y-6">
                <div id="card-proj-chart" className="scroll-mt-24 transition-all duration-300">
                  <ProjectionChart
                    projections={projections}
                    profile={profile}
                    pots={pots}
                    onChange={handleProfileChange}
                    onPotsChange={handlePotsChange}
                    onOpenMaximizedSpendModal={() => setIsMaximizedSpendModalOpen(true)}
                    appMode={appMode}
                  />
                </div>
                {appMode === 'advanced' && (
                  <>
                    <div id="card-cashflow-sankey" className="scroll-mt-24 transition-all duration-300">
                      <CashFlowSankeyCard
                        projections={projections}
                        profile={profile}
                        pots={pots}
                        taxResult={taxResult}
                        appMode={appMode}
                        onChange={handleProfileChange}
                      />
                    </div>
                    <div id="card-proj-macro" className="scroll-mt-24 transition-all duration-300">
                      <MacroSettingsCard profile={profile} onChange={handleProfileChange} />
                    </div>
                    <div id="card-proj-table" className="scroll-mt-24 transition-all duration-300">
                      <AnnualBreakdownTable projections={projections} profile={profile} taxResult={taxResult} onChange={handleProfileChange} />
                    </div>
                  </>
                )}
              </div>
            )}

            {/* Tab 5: Risk */}
            {!studioMode && activeTab === 'risk' && (
              <div className="space-y-6">
                <div id="card-risk-monte" className="scroll-mt-24 transition-all duration-300">
                  <MonteCarloCard profile={profile} pots={pots} taxResult={taxResult} precomputedResult={centralMonteCarloResult} onChange={handleProfileChange} appMode={appMode} />
                </div>
                <div id="card-risk-dynamic-spending" className="scroll-mt-24 transition-all duration-300">
                  <DynamicSpendingCard profile={profile} pots={pots} projections={projections} monteCarloResult={centralMonteCarloResult} onChange={handleProfileChange} />
                </div>
                  {appMode === 'advanced' && (
                  <div id="card-risk-historic" className="scroll-mt-24 transition-all duration-300">
                    <HistoricModelingCard profile={profile} pots={pots} taxResult={taxResult} onChange={handleProfileChange} appMode={appMode} />
                  </div>
                )}
              </div>
            )}

            {/* Tab 6: Estate Planning */}
            {!studioMode && activeTab === 'estate' && (
              <div className="space-y-6">
                <div id="card-estate-iht" className="scroll-mt-24 transition-all duration-300">
                  <IhtEstatePlanningCard profile={profile} projections={projections} onChange={handleProfileChange} />
                </div>
              </div>
            )}

            {/* Tab 7: Summary */}
            {!studioMode && activeTab === 'overview' && (
              <div className="space-y-6">
                <div id="card-plan-insights" className="scroll-mt-24 transition-all duration-300">
                  <PlanInsightsCard
                    profile={profile}
                    pots={pots}
                    projections={projections}
                    taxResult={taxResult}
                    onChange={handleProfileChange}
                    onOpenMaximizedSpendModal={() => setIsMaximizedSpendModalOpen(true)}
                    monteCarloResult={centralMonteCarloResult}
                  />
                </div>
                <div id="card-stress-playbook" className="scroll-mt-24 transition-all duration-300">
                  <PlanStressPlaybookCard
                    profile={profile}
                    pots={pots}
                    projections={projections}
                  />
                </div>
                <div id="card-audit-validation" className="scroll-mt-24 transition-all duration-300">
                  <PlanAuditDashboardCard
                    profile={profile}
                    pots={pots}
                    projections={projections}
                  />
                </div>
                <div id="card-summary-strat" className="scroll-mt-24 transition-all duration-300">
                  <StrategySummaryCard
                    profile={profile}
                    pots={pots}
                    taxResult={taxResult}
                    projections={projections}
                    onChange={handleProfileChange}
                    onOpenMaximizedSpendModal={() => setIsMaximizedSpendModalOpen(true)}
                  />
                </div>
                <div id="card-summary-chart" className="scroll-mt-24 transition-all duration-300">
                  <ProjectionChart projections={projections} profile={profile} pots={pots} onChange={handleProfileChange} onPotsChange={handlePotsChange} showAllCharts={true} />
                </div>
                <div id="card-summary-monte" className="scroll-mt-24 transition-all duration-300">
                  <MonteCarloCard profile={profile} pots={pots} taxResult={taxResult} precomputedResult={centralMonteCarloResult} onChange={handleProfileChange} showAllScenarios={true} appMode={appMode} />
                </div>
                <div id="card-summary-estate" className="scroll-mt-24 transition-all duration-300">
                  <IhtEstatePlanningCard profile={profile} projections={projections} onChange={handleProfileChange} hideInputs={true} />
                </div>
                <div id="card-summary-comments" className="scroll-mt-24 transition-all duration-300">
                  <SummaryCommentsCard profile={profile} taxResult={taxResult} />
                </div>
              </div>
            )}

            {/* Tab: Output */}
            {!studioMode && activeTab === 'output' && (
              <div className="space-y-6">
                <div id="card-output-pdf" className="scroll-mt-24 transition-all duration-300">
                  <ExportSection appName={appName || "RetireFree UK"}
                    variant="pdf_only"
                    profile={profile}
                    pots={pots}
                    projections={projections}
                    taxResult={taxResult}
                    planName={activeScenario.name}
                    autoExportPdfNonce={pendingPdfExportNonce}
                    onAutoExportPdfHandled={() => setPendingPdfExportNonce(0)}
                  />
                </div>

                <div id="card-output-csv" className="scroll-mt-24 transition-all duration-300">
                  <ExportSection appName={appName || "RetireFree UK"}
                    variant="data_only"
                    profile={profile}
                    pots={pots}
                    projections={projections}
                    taxResult={taxResult}
                    planName={activeScenario.name}
                    scenarios={scenarios}
                    onImportScenarios={handleImportScenarios}
                  />
                </div>
              </div>
            )}

            {/* Tab 8: Compare */}
            {!studioMode && activeTab === 'compare' && (
              <div className="space-y-6">
                <div id="card-compare-scenarios" className="scroll-mt-24 transition-all duration-300">
                  <ScenarioComparer appName={appName || "RetireFree UK"}
                    scenarios={scenarios}
                    activeScenarioId={activeScenarioId}
                    scenarioAId={effectiveCompareAId}
                    scenarioBId={effectiveCompareBId}
                    onSelectScenarioA={setCompareScenarioAId}
                    onSelectScenarioB={setCompareScenarioBId}
                    onClose={() => setActiveTab('overview')}
                  />
                </div>
              </div>
            )}

            {/* Tab: Advanced */}
            {!studioMode && activeTab === 'advanced_settings' && (
              <div className="space-y-6">
                <div id="card-advanced-settings" className="scroll-mt-24 transition-all duration-300">
                  <AdvancedSettingsCard 
                    profile={profile} 
                    onChange={handleProfileChange} 
                    onOpenAiAdvisor={() => setShowAiModal(true)} 
                  />
                </div>
                <div id="card-adv-macro" className="scroll-mt-24 transition-all duration-300">
                  <MacroSettingsCard profile={profile} pots={pots} onChange={handleProfileChange} />
                </div>
              </div>
            )}

            {/* Tab 10: Documentation */}
            {!studioMode && activeTab === 'documentation' && (
              <div className="space-y-6">
                {/* Page 1: User Guide Page */}
                {docSubTab === 'user_guide' && (
                  <UserGuideCard appMode={appMode} onToggleAppMode={setAppMode} />
                )}

                {/* Page 1a: Features Guide */}
                {docSubTab === 'features_guide' && (
                  <FeaturesGuideCard />
                )}

                {/* Page 1b: Emergency Fund & Cash Buffer Strategy Guide */}
                {docSubTab === 'cash_buffer_guide' && (
                  <EmergencyFundGuideCard />
                )}

                {/* Page 1c: Pension Lifestyling & Default Funds Guide */}
                {docSubTab === 'lifestyling_guide' && (
                  <PensionLifestylingGuideCard />
                )}

                {/* Page 1d: State Pension Maximisation & Voluntary NI Guide */}
                {docSubTab === 'state_pension_ni_guide' && (
                  <StatePensionNiGuideCard />
                )}

                {/* Page 1e: UFPLS vs PCLS & Small Pots Guide */}
                {docSubTab === 'ufpls_small_pots_guide' && (
                  <UfplsSmallPotsGuideCard />
                )}

                {/* Page 1f: Phased Retirement & Tax Cliff Guide */}
                {docSubTab === 'phased_retirement_guide' && (
                  <PhasedRetirementGuideCard />
                )}

                {/* Page 1g: Tapered Annual Allowance Guide */}
                {docSubTab === 'tapered_allowance_guide' && (
                  <TaperedAllowanceGuideCard />
                )}

                {/* Page 1h: Expat, Overseas & QROPS Pension Guide */}
                {docSubTab === 'expat_qrops_guide' && (
                  <ExpatQropsGuideCard />
                )}

                {/* Page 2: Healthy Life Expectancy vs Total Life Expectancy */}
                {docSubTab === 'healthy_life' && (
                  <HealthyLifeExpectancyCard profile={profile} />
                )}

                {/* Page 3: Retirement Living Standards */}
                {docSubTab === 'living_standards' && (
                  <RetirementLivingStandardsCard
                    profile={profile}
                    onApplyTargetIncome={(income) => {
                      handleProfileChange({
                        ...profile,
                        targetRetirementIncomeAnnual: income,
                      });
                    }}
                  />
                )}

                {/* Page 4: UK Retirement Tax Rules Cheat Sheet */}
                {docSubTab === 'tax_rules' && (
                  <TaxGuideCard />
                )}

                {/* Page 5: Mortgage & Debt Strategy Guide */}
                {docSubTab === 'mortgage_guide' && (
                  <MortgageGuideCard />
                )}

                {/* Page 6: Sequence Risk & Stress Testing Guide */}
                {docSubTab === 'risk_guide' && (
                  <RiskGuideCard />
                )}

                {/* Page 7: April 2027 Inheritance Tax Guide */}
                {docSubTab === 'iht_guide' && (
                  <IhtGuideCard />
                )}

                {/* Page 8: Guaranteed Income Safety Floor & Annuity Guide */}
                {docSubTab === 'floor_guide' && (
                  <FloorGuideCard />
                )}

                {/* Page 9: Couple & Joint Planning Guide */}
                {docSubTab === 'couple_guide' && (
                  <CoupleGuideCard />
                )}

                {/* Page 10: Scenario Benchmark & Scorecard Guide */}
                {docSubTab === 'benchmark_guide' && (
                  <BenchmarkGuideCard />
                )}

                {/* Page 11: SIPP Consolidation Guide */}
                {docSubTab === 'sipp_guide' && (
                  <SippConsolidationGuideCard />
                )}

                {/* Page 12: Workplace Pension / SIPP / ISA Guide */}
                {docSubTab === 'wrapper_guide' && (
                  <WrapperGuideCard />
                )}

                {/* Page 13: Self-Employed Tax & Pension Guide */}
                {docSubTab === 'self_employed_guide' && (
                  <SelfEmployedGuideCard />
                )}

                {/* Page 14: Defined Benefit (DB) Pension Guide */}
                {docSubTab === 'db_guide' && (
                  <DbPensionGuideCard />
                )}

                {/* Page 15: Dynamic Withdrawal Guardrails Guide */}
                {docSubTab === 'dynamic_guide' && (
                  <DynamicWithdrawalGuideCard />
                )}

                {/* Page 16: Care Costs & Equity Release Guide */}
                {docSubTab === 'care_guide' && (
                  <CareCostsGuideCard />
                )}

                {/* Page 17: FIRE Pre-57 ISA Bridge Guide */}
                {docSubTab === 'fire_bridge_guide' && (
                  <FireBridgeGuideCard />
                )}

                {/* Page 18: CGT & GIA Harvesting Guide */}
                {docSubTab === 'cgt_harvesting_guide' && (
                  <CgtHarvestingGuideCard />
                )}

                {/* Page 19: Pension Recycling & Taper Guide */}
                {docSubTab === 'recycling_guide' && (
                  <PensionRecyclingGuideCard />
                )}

                {/* Page 20: The 4% Rule vs UK Reality Guide */}
                {docSubTab === 'four_percent_guide' && (
                  <FourPercentRuleGuideCard />
                )}

                {/* Page 21: Retirement Spending Smile Guide */}
                {docSubTab === 'spending_smile_guide' && (
                  <SpendingSmileGuideCard />
                )}

                {/* Page 22: Workplace SAYE & BAYE Scheme Guide */}
                {docSubTab === 'saye_baye_guide' && (
                  <SayeBayeGuideCard />
                )}
              </div>
            )}
            </PlanErrorBoundary>
          </div>

        <NewPlanModal
        isOpen={isNewPlanModalOpen}
        onClose={() => setIsNewPlanModalOpen(false)}
        scenarios={scenarios}
        activeScenarioId={activeScenarioId}
        onCreatePlan={handleCreatePlan}
      />
    </main>

      {/* Footer */}
      <footer className="bg-white dark:bg-slate-900 border-t border-slate-200 dark:border-slate-800 mt-12 py-6 text-center text-xs text-slate-500 dark:text-slate-400 space-y-1">
        <div className="max-w-7xl mx-auto px-4 flex flex-col items-center justify-center gap-3">
          <p className="text-slate-400 dark:text-slate-500">
            Guidance model for educational purposes. Consult a regulated UK IFA for formal tax advice.
          </p>
        </div>
      </footer>

      
      <AppearanceModal 
        isOpen={isAppearanceModalOpen}
        onClose={() => setIsAppearanceModalOpen(false)}
        colorTheme={colorTheme}
        onColorThemeChange={setColorTheme}
        uiScale={uiScale}
        onUiScaleChange={setUiScale}
        theme={theme}
        onThemeChange={handleToggleTheme}
        appName={appName}
        onAppNameChange={setAppName}
      />
      {/* Modals */}
      <GuidedTour run={runTour} onFinish={() => setRunTour(false)} theme={theme} onSetTab={setActiveTab} />

        {showAiModal && (
        <AiTaxAdvisorModal
          profile={profile}
          pots={pots}
          taxResult={taxResult}
          projections={projections}
          onClose={() => setShowAiModal(false)}
        />
      )}

      {/* Global Quick-Jump Palette Modal (Ctrl/Cmd+K) */}
      {isQuickJumpOpen && (
        <div
          className="fixed inset-0 bg-slate-900/60 backdrop-blur-xs flex items-start justify-center pt-[12vh] p-4 z-50 animate-fade-in"
          role="dialog"
          aria-modal="true"
          aria-label="Quick Jump Palette"
          onClick={(e) => {
            if (e.target === e.currentTarget) {
              setIsQuickJumpOpen(false);
            }
          }}
        >
          <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-2xl max-w-lg w-full overflow-hidden">
            <div className="flex items-center gap-2.5 px-4 py-3 border-b border-slate-100 dark:border-slate-800">
              <Search className="w-4 h-4 text-slate-400 shrink-0" />
              <input
                type="text"
                value={quickJumpQuery}
                onChange={(e) => {
                  setQuickJumpQuery(e.target.value);
                  setQuickJumpIndex(0);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'ArrowDown') {
                    e.preventDefault();
                    setQuickJumpIndex((prev) =>
                      filteredQuickJumpItems.length > 0 ? (prev + 1) % filteredQuickJumpItems.length : 0
                    );
                  } else if (e.key === 'ArrowUp') {
                    e.preventDefault();
                    setQuickJumpIndex((prev) =>
                      filteredQuickJumpItems.length > 0
                        ? (prev - 1 + filteredQuickJumpItems.length) % filteredQuickJumpItems.length
                        : 0
                    );
                  } else if (e.key === 'Enter') {
                    e.preventDefault();
                    const chosen = filteredQuickJumpItems[quickJumpIndex] || filteredQuickJumpItems[0];
                    if (chosen) {
                      handleQuickJumpSelect(chosen);
                    }
                  } else if (e.key === 'Escape') {
                    e.preventDefault();
                    setIsQuickJumpOpen(false);
                  }
                }}
                autoFocus
                placeholder="Jump to a section or card (e.g. Monte Carlo, IHT, Pots)..."
                className="flex-1 bg-transparent text-sm font-medium text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none"
              />
              <button
                type="button"
                onClick={() => setIsQuickJumpOpen(false)}
                aria-label="Close Quick Jump"
                className="p-1 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 rounded-lg cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="max-h-80 overflow-y-auto p-2 space-y-1">
              {filteredQuickJumpItems.length === 0 ? (
                <div className="py-8 text-center text-xs text-slate-400 dark:text-slate-500">
                  No matching sections found for "{quickJumpQuery}".
                </div>
              ) : (
                filteredQuickJumpItems.map((item, idx) => {
                  const isSelected = idx === quickJumpIndex;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onMouseEnter={() => setQuickJumpIndex(idx)}
                      onClick={() => handleQuickJumpSelect(item)}
                      className={`w-full text-left px-3 py-2.5 rounded-xl flex items-center justify-between gap-3 transition-colors cursor-pointer ${
                        isSelected
                          ? 'bg-primary-50 dark:bg-primary-950/70 text-primary-900 dark:text-primary-100'
                          : 'text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800/70'
                      }`}
                    >
                      <div className="min-w-0 flex items-center gap-2.5">
                        <span className="text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400 shrink-0">
                          {item.section}
                        </span>
                        <span className="text-xs font-bold truncate">{item.label}</span>
                      </div>
                      <ArrowUpRight className={`w-3.5 h-3.5 shrink-0 ${isSelected ? 'text-primary-600 dark:text-primary-400' : 'text-slate-400'}`} />
                    </button>
                  );
                })
              )}
            </div>

            <div className="px-4 py-2 bg-slate-50 dark:bg-slate-800/50 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between text-[11px] text-slate-400 dark:text-slate-500">
              <span>Use ↑↓ to navigate, Enter to jump</span>
              <span>Esc to close</span>
            </div>
          </div>
        </div>
      )}

      {/* Rename Plan Modal */}
      {renameTarget && (
        <div
          className="fixed inset-0 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4 z-50 animate-fade-in"
          role="dialog"
          aria-modal="true"
          aria-labelledby="rename-plan-modal-title"
          onClick={(e) => {
            if (e.target === e.currentTarget) {
              setRenameTarget(null);
            }
          }}
        >
          <div className="bg-white dark:bg-slate-900 rounded-3xl p-6 border border-slate-200 dark:border-slate-800 shadow-2xl max-w-md w-full space-y-5 transition-colors">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100 dark:border-slate-800">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-primary-100 dark:bg-primary-950 text-primary-700 dark:text-primary-400 flex items-center justify-center">
                  <Pencil className="w-5 h-5" />
                </div>
                <div>
                  <h3 id="rename-plan-modal-title" className="font-bold text-slate-900 dark:text-white text-base">Rename Retirement Plan</h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400">Give your scenario a clear descriptive title</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setRenameTarget(null)}
                aria-label="Close rename modal"
                className="p-1 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 rounded-lg cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="space-y-3">
              <label className="text-xs font-bold text-slate-700 dark:text-slate-300">Plan Name</label>
              <input
                type="text"
                value={renameTarget.name}
                onChange={(e) => setRenameTarget({ ...renameTarget, name: e.target.value })}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') handleRenameScenario(renameTarget.id, renameTarget.name);
                  if (e.key === 'Escape') setRenameTarget(null);
                }}
                autoFocus
                placeholder="e.g. Early FIRE at 55"
                className="w-full px-4 py-2.5 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-sm font-bold text-slate-900 dark:text-white focus:bg-white dark:focus:bg-slate-900 focus:outline-none focus:ring-2 focus:ring-primary-500/20 focus:border-primary-500"
              />

              <div className="space-y-1.5 pt-1">
                <p className="text-[11px] font-semibold text-slate-400 dark:text-slate-500">Quick suggestions:</p>
                <div className="flex flex-wrap gap-1.5">
                  {['Early FIRE @ 55', 'Coast FIRE Plan', 'Conservative Growth', 'Couple Joint Strategy', 'Max Pension Sacrifice'].map((suggestion) => (
                    <button
                      key={suggestion}
                      type="button"
                      onClick={() => setRenameTarget({ ...renameTarget, name: suggestion })}
                      className="text-[11px] font-semibold px-2.5 py-1 bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 hover:bg-primary-50 dark:hover:bg-primary-950/80 hover:text-primary-700 dark:hover:text-primary-300 rounded-lg transition-colors border border-slate-200/60 dark:border-slate-700/60 cursor-pointer"
                    >
                      {suggestion}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            <div className="flex items-center justify-end gap-3 pt-3 border-t border-slate-100 dark:border-slate-800">
              <button
                type="button"
                onClick={() => setRenameTarget(null)}
                className="px-4 py-2 rounded-xl text-xs font-bold text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => handleRenameScenario(renameTarget.id, renameTarget.name)}
                disabled={!renameTarget.name.trim()}
                className="px-5 py-2 rounded-xl bg-primary-600 hover:bg-primary-700 disabled:opacity-50 text-white text-xs font-bold transition-all shadow-sm cursor-pointer"
              >
                Save Plan Name
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Maximized Spend Solver Modal */}
      <MaximizedSpendSolverModal
        isOpen={isMaximizedSpendModalOpen}
        onClose={() => setIsMaximizedSpendModalOpen(false)}
        profile={profile}
        pots={pots}
        onApplyMaximizedSpend={handleProfileChange}
      />

      {/* Delete Plan Modal */}
      <DeletePlanModal
        isOpen={Boolean(planToDelete)}
        onClose={() => setPlanToDelete(null)}
        planId={planToDelete?.id || null}
        planName={planToDelete?.name || ''}
        onConfirmDelete={(id) => handleDeleteScenario(id)}
      />

      {/* Manage Plans Modal */}
      <ManagePlansModal
        isOpen={isManagePlansModalOpen}
        onClose={() => setIsManagePlansModalOpen(false)}
        scenarios={scenarios}
        activeScenarioId={activeScenarioId}
        onSelectScenario={handleSelectScenario}
        onOutputPdfPlan={(id) => {
          if (id !== activeScenarioId) {
            handleSelectScenario(id);
          }
          setActiveTab('output');
          setPendingPdfExportNonce((n) => n + 1);
        }}
        onRequestDeleteScenario={(id, name) => setPlanToDelete({ id, name })}
        onNewScenario={handleOpenNewPlanModal}
        onRenameScenario={handleRenameScenario}
        onDuplicateScenario={(id) => {
          const source = scenarios.find((s) => s.id === id) || activeScenario;
          handleCreatePlan('clone', id, `${source.name} (Copy)`);
        }}
        onImportScenarios={handleImportScenarios}
        onOpenResetPresets={() => setIsResetPresetsModalOpen(true)}
        initialTab={managePlansInitialTab}
      />

      {/* Reset Presets Modal */}
      <ResetPresetsModal
        isOpen={isResetPresetsModalOpen}
        onClose={() => setIsResetPresetsModalOpen(false)}
        onConfirmReset={() => {
          setScenarios(PRESET_SCENARIOS);
          setActiveScenarioId('preset_standard');
        }}
      />

      {/* Duplicate Variant Conflict Modal */}
      {variantConflictState && (
        <DuplicateVariantConflictModal
          isOpen={Boolean(variantConflictState)}
          onClose={() => setVariantConflictState(null)}
          basePlanName={variantConflictState.basePlanName}
          conflictingPlans={variantConflictState.conflictingPlans}
          allProposedVariantNames={variantConflictState.allProposedVariantNames}
          onReplaceExisting={() => {
            const source = scenarios.find((s) => s.id === variantConflictState.baseScenarioId) || activeScenario;
            executeCreateStrategyVariants(
              source,
              variantConflictState.basePlanName,
              variantConflictState.strategiesToCreate,
              variantConflictState.conflictingPlans
            );
            setVariantConflictState(null);
          }}
          onCreateWithNewBaseName={(newBaseName) => {
            handleCreateStrategyVariants(
              variantConflictState.baseScenarioId,
              variantConflictState.strategiesToCreate,
              newBaseName
            );
            setVariantConflictState(null);
          }}
        />
      )}

      {/* Save Plan Prompt Modal */}
      <SavePlanModal
        isOpen={isSavePlanModalOpen}
        onClose={() => setIsSavePlanModalOpen(false)}
        activeScenario={activeScenario}
        existingScenarios={scenarios}
        onOverwritePlan={handleOverwritePlan}
        onSaveAsNewPlan={handleSaveAsNewPlan}
      />

      {/* JSON Import Modal */}
      {pendingImportScenarios && (
        <JsonImportModal
          isOpen={Boolean(pendingImportScenarios)}
          onClose={() => setPendingImportScenarios(null)}
          importedScenarios={pendingImportScenarios}
          currentScenarios={scenarios}
          onImport={handleFinalImport}
        />
      )}

      {/* Documentation Pop-Out Modal for Studio Mode */}
      <DocumentationModal
        isOpen={isDocPopoutOpen}
        onClose={() => setIsDocPopoutOpen(false)}
        docSubTab={docSubTab}
        onSelectDocSubTab={(subTab) => setDocSubTab(subTab)}
        profile={profile}
        onProfileChange={handleProfileChange}
        appMode={appMode}
        onToggleAppMode={setAppMode}
      />

      {/* Mortgage & Debt Repayment Pop-Out Modal for Studio Mode */}
      <MortgageDebtModal
        isOpen={isMortgagePopoutOpen}
        onClose={() => setIsMortgagePopoutOpen(false)}
        profile={profile}
        onChange={handleProfileChange}
      />

      {/* Executive Summary Pop-Out Modal for Studio Mode */}
      <SummaryModal
        isOpen={isSummaryPopoutOpen}
        onClose={() => setIsSummaryPopoutOpen(false)}
        profile={profile}
        pots={pots}
        projections={projections}
        taxResult={taxResult}
        onChange={handleProfileChange}
        onOpenMaximizedSpendModal={() => setIsMaximizedSpendModalOpen(true)}
        appMode={appMode}
        initialSubTab={summaryModalSubTab}
        monteCarloResult={centralMonteCarloResult}
      />

      {/* Compare Scenarios Pop-Out Modal for Studio Mode */}
      <CompareModal
        isOpen={isComparePopoutOpen}
        onClose={() => setIsComparePopoutOpen(false)}
        scenarios={scenarios}
        activeScenarioId={activeScenarioId}
        scenarioAId={effectiveCompareAId}
        scenarioBId={effectiveCompareBId}
        onSelectScenarioA={setCompareScenarioAId}
        onSelectScenarioB={setCompareScenarioBId}
      />
      </Suspense>

      </div>
    </div>
  );
}









