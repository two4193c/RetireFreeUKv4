import React, { useState, useEffect, useRef } from 'react';
import { DashboardTab, PlannerScenario, AppMode } from '../types';
import { Palette,
  Wallet,
  TrendingUp,
  Percent,
  LineChart,
  Shield,
  Landmark,
  LayoutDashboard,
  ArrowRightLeft,
  Home,
  ChevronDown,
  ChevronRight,
  ChevronsUpDown,
  ChevronsDownUp,
  PanelLeftClose,
  PanelLeftOpen,
  Layers,
  Sparkles,
  BookOpen,
  Menu,
  X,
  Target,
  Sun,
  Moon,
  FolderKanban,
  Plus,
  Save,
  Download,
  Upload,
  Zap,
  SlidersHorizontal,
  ExternalLink,
  Map
} from 'lucide-react';

export interface CardSubItem {
  id: string;
  label: string;
  badge?: string;
  category?: string;
}

export interface TabGroup {
  id: DashboardTab;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  description?: string;
  cards: CardSubItem[];
}

export const NAV_STRUCTURE: TabGroup[] = [
  {
    id: 'inputs',
    label: 'Input & Accumulation',
    icon: Wallet,
    description: 'Personal profile, income, pots, pension and lump sums',
    cards: [
      { id: 'card-inputs-couple', label: 'Planning Mode' },
      { id: 'card-inputs-profile', label: 'Profile, Salary & Target Ages' },
      { id: 'card-inputs-pots', label: 'Capital Assets & Investment Pots' },
      { id: 'card-inputs-oneoff', label: 'Contributions' },
      { id: 'card-inputs-transfers', label: 'Investment Transfers' },
      { id: 'card-inputs-statepension', label: 'State Pension Forecast' },
      { id: 'card-inputs-dbpension', label: 'Defined Benefit Pensions' },
      { id: 'card-inputs-fixedincome', label: 'Fixed Income & Annuities' },
      { id: 'card-inputs-lifeevents', label: 'Life Events' },
      { id: 'card-inputs-fees', label: 'Investment & Adviser Fees' },
      { id: 'card-inputs-macro', label: 'Asset Allocation & Macro Settings' },
    ],
  },
  {
    id: 'strategy',
    label: 'Drawdown Planning',
    icon: Percent,
    description: 'Drawdown sequencing, tax brackets, and spending phases',
    cards: [
      { id: 'card-strat-phases', label: 'Retirement Income Requirement' },
      { id: 'card-strat-planner', label: 'Drawdown Strategy Planner' },
      { id: 'card-strat-gilt-ladder', label: 'UK Gilt Ladder Strategy' },
      { id: 'card-strat-macro', label: 'Asset Allocation & Macro Settings' },
    ],
  },
  {
    id: 'mortgage',
    label: 'Property Planning',
    icon: Home,
    description: 'Mortgage payoff & right-sizing / downsizing strategy',
    cards: [
      { id: 'card-mortgage-debt', label: 'Mortgage & Debt Repayment Strategy' },
      { id: 'card-right-sizing', label: 'Right-Sizing Your Home' },
    ],
  },
  {
    id: 'accumulation_review',
    label: 'Accumulation Analysis',
    icon: TrendingUp,
    description: 'Savings rate, tax traps, and wealth accumulation',
    cards: [
      { id: 'card-accum-savings', label: 'Monthly Savings & Capacity' },
      { id: 'card-accum-efficiency', label: 'ISA vs Pension Tax Efficiency' },
      { id: 'card-accum-tax', label: '60% Tax Trap Optimizer' },
      { id: 'card-accum-salary-sacrifice', label: 'Salary Sacrifice & Employer NI Optimizer' },
      { id: 'card-accum-asset-location', label: 'Asset Location Treemap & Tax-Drag' },
      { id: 'card-accum-ledger', label: 'Accumulation Ledger' },
    ],
  },
  {
    id: 'strategy_analysis',
    label: 'Drawdown Analysis',
    icon: LineChart,
    description: 'SWR Heatmap Matrix, Dynamic Guardrails, Essential Floor Split, PWR Metric, SWR Trajectory, and Bengen UK/US Benchmarks',
    cards: [
      { id: 'card-dynamic-optimiser', label: 'Dynamic Optimiser' },
      { id: 'card-swr-trajectory-chart', label: 'Effective Withdrawal Rate Trajectory Chart' },
      { id: 'card-pwr-metric', label: 'Personalized Withdrawal Rate (PWR) Metric' },
      { id: 'card-swr-uk-us-benchmark', label: 'Bengen (US) vs UK Domestic Market Benchmark' },
      { id: 'card-swr-matrix', label: 'Safe Withdrawal Rate (SWR) Heatmap Matrix' },
      { id: 'card-guardrail-gauge', label: 'Dynamic Guardrail Threshold Gauge' },
      { id: 'card-essential-floor-split', label: 'Essential Floor vs Discretionary Split' },
      { id: 'card-tranche-visualisation', label: 'Phased Crystallisation Tranches Breakdown' },
      { id: 'card-strat-asset-location-analysis', label: 'Asset Location & Strategy Depletion Sequence' },
      { id: 'card-ai-advisor', label: 'AI Tax & Pension Advisor' },
    ],
  },
  {
    id: 'projections',
    label: 'Deterministic Projection',
    icon: TrendingUp,
    description: 'Long-term income, capital forecasts, cashflow Sankey waterfall, and year-by-year tables',
    cards: [
      { id: 'card-proj-chart', label: 'Capital & Income Growth Chart' },
      { id: 'card-cashflow-sankey', label: 'Cash Flow Waterfall & Sankey Diagram' },
      { id: 'card-proj-macro', label: 'Economic & Growth Assumptions' },
      { id: 'card-proj-table', label: 'Year-by-Year Cashflow Ledger' },
    ],
  },
  {
    id: 'risk',
    label: 'Risk Projection',
    icon: Shield,
    description: 'Monte Carlo stress tests and historic sequence of returns',
    cards: [
      { id: 'card-risk-monte', label: 'Monte Carlo Stress Simulation' },
      { id: 'card-risk-dynamic-spending', label: 'Dynamic Spending Guardrails' },
      { id: 'card-risk-historic', label: 'Historic Market Sequences' },
    ],
  },
  {
    id: 'estate',
    label: 'Estate Planning',
    icon: Landmark,
    description: 'Inheritance Tax (IHT) modeling & estate planning',
    cards: [
      { id: 'card-estate-iht', label: 'Inheritance Tax & Estate Planning' },
    ],
  },
  {
    id: 'overview',
    label: 'Summary',
    icon: LayoutDashboard,
    description: 'Executive summary dashboard, complete projections, stress testing, and comments',
    cards: [
      { id: 'card-plan-insights', label: 'Plan Insights & Opportunities' },
      { id: 'card-summary-strat', label: 'Strategy Summary Dashboard' },
      { id: 'card-summary-chart', label: 'Complete Projections Chart' },
      { id: 'card-summary-monte', label: 'Stress Testing Summary' },
      { id: 'card-summary-estate', label: 'Inheritance Tax Summary' },
      { id: 'card-summary-comments', label: 'Strategy Comments & Insights' },
    ],
  },
  {
    id: 'output',
    label: 'Output',
    icon: Download,
    description: 'Full PDF report export, live formula Excel spreadsheet, and CSV/JSON data backup',
    cards: [
      { id: 'card-output-pdf', label: 'Full PDF Report Export' },
      { id: 'card-output-csv', label: 'Data Export & Backup' },
    ],
  },
  {
    id: 'compare',
    label: 'Compare',
    icon: ArrowRightLeft,
    description: 'Side-by-side strategy variant comparisons',
    cards: [
      { id: 'card-compare-scenarios', label: 'Scenario Comparison & Scorecard' },
    ],
  },
  {
    id: 'advanced_settings',
    label: 'Assumptions',
    icon: Layers,
    description: 'Custom tax overrides, return assumptions & advanced settings',
    cards: [
      { id: 'card-advanced-settings', label: 'Assumption Settings' },
      { id: 'card-adv-macro', label: 'Asset Allocation & Macro Settings' },
    ],
  },
  {
    id: 'plan_management',
    label: 'Plan Management',
    icon: FolderKanban,
    description: 'Manage saved plans, create new, export & import JSON',
    cards: [
      { id: 'card-plan-mgmt-overview', label: 'Plan Management & JSON Backup' },
    ],
  },
  {
    id: 'documentation',
    label: 'Documentation',
    icon: BookOpen,
    description: 'Comprehensive Guides: Foundations, Tax Wrappers, Decumulation, Guaranteed Income, and Care/Estate Planning',
    cards: [
      // 1. Getting Started & Foundations
      { id: 'card-doc-userguide', label: 'Quick Start Guide', category: '1. Foundations' },
      { id: 'card-doc-featuresguide', label: 'App Features & Capabilities', category: '1. Foundations' },
      { id: 'card-doc-cashbufferguide', label: 'Emergency Fund & Cash Buffer Guide', category: '1. Foundations' },
      { id: 'card-doc-statepensionniguide', label: 'State Pension & Voluntary NI Guide', category: '1. Foundations' },
      { id: 'card-doc-livingstandards', label: 'Retirement Living Standards', category: '1. Foundations' },
      { id: 'card-doc-healthylife', label: 'Healthy Life Expectancy', category: '1. Foundations' },
      { id: 'card-doc-benchmarkguide', label: 'Scenario Benchmark & Scorecard Guide', category: '1. Foundations' },

      // 2. Tax Wrappers, Pensions & Workplace Schemes
      { id: 'card-doc-taxrules', label: 'UK Tax Guide', category: '2. Tax Wrappers & Pensions' },
      { id: 'card-doc-wrapperguide', label: 'Workplace Pension / SIPP / ISA Guide', category: '2. Tax Wrappers & Pensions' },
      { id: 'card-doc-lifestylingguide', label: 'Pension Lifestyling & Default Funds Guide', category: '2. Tax Wrappers & Pensions' },
      { id: 'card-doc-ufplssmallpotsguide', label: 'UFPLS vs PCLS & Small Pots Guide', category: '2. Tax Wrappers & Pensions' },
      { id: 'card-doc-phasedretirementguide', label: 'Phased Retirement & Tax Cliff Guide', category: '2. Tax Wrappers & Pensions' },
      { id: 'card-doc-taperedallowanceguide', label: 'Tapered Annual Allowance (TAA) Guide', category: '2. Tax Wrappers & Pensions' },
      { id: 'card-doc-sayebayeguide', label: 'Workplace SAYE & BAYE Scheme Guide', category: '2. Tax Wrappers & Pensions' },
      { id: 'card-doc-sippguide', label: 'SIPP Consolidation Guide', category: '2. Tax Wrappers & Pensions' },
      { id: 'card-doc-dbguide', label: 'Defined Benefit (DB) Pension Guide', category: '2. Tax Wrappers & Pensions' },
      { id: 'card-doc-selfemployedguide', label: 'Self-Employed Tax & Pension Guide', category: '2. Tax Wrappers & Pensions' },

      // 3. Withdrawal Strategies & Decumulation
      { id: 'card-doc-fourpercentguide', label: 'The 4% Rule vs UK Reality Guide', category: '3. Decumulation Strategies' },
      { id: 'card-doc-dynamicguide', label: 'Dynamic Withdrawal Guardrails Guide', category: '3. Decumulation Strategies' },
      { id: 'card-doc-spendingsmileguide', label: 'Retirement Spending Smile Guide', category: '3. Decumulation Strategies' },
      { id: 'card-doc-firebridgeguide', label: 'FIRE Pre-57 ISA Bridge Guide', category: '3. Decumulation Strategies' },
      { id: 'card-doc-cgtharvestingguide', label: 'CGT & GIA Harvesting Guide', category: '3. Decumulation Strategies' },
      { id: 'card-doc-recyclingguide', label: 'Pension Recycling & Taper Guide', category: '3. Decumulation Strategies' },

      // 4. Guaranteed Income & Debt Management
      { id: 'card-doc-floorguide', label: 'Guaranteed Floor & Annuity Guide', category: '4. Guaranteed Income & Debt' },
      { id: 'card-doc-mortgageguide', label: 'Mortgage & Debt Strategy Guide', category: '4. Guaranteed Income & Debt' },

      // 5. Complex Scenarios, Care & Estate Planning
      { id: 'card-doc-coupleguide', label: 'Couple & Joint Planning Guide', category: '5. Estate & Care Planning' },
      { id: 'card-doc-riskguide', label: 'Sequence Risk & Stress Test Guide', category: '5. Estate & Care Planning' },
      { id: 'card-doc-ihtguide', label: 'April 2027 IHT & Estate Guide', category: '5. Estate & Care Planning' },
      { id: 'card-doc-careguide', label: 'Care Costs & Equity Release Guide', category: '5. Estate & Care Planning' },
      { id: 'card-doc-expatqropsguide', label: 'Expat, Overseas & QROPS Pension Guide', category: '5. Estate & Care Planning' },
    ],
  },
];

export function getFilteredNavStructure(mode: AppMode = 'basic'): TabGroup[] {
  if (mode === 'advanced' || mode === 'studio') {
    return NAV_STRUCTURE;
  }

  // Hidden tabs in basic mode: accumulation_review, strategy_analysis, estate, compare, mortgage, advanced_settings
  const hiddenTabs = new Set(['accumulation_review', 'strategy_analysis', 'estate', 'compare', 'mortgage', 'advanced_settings']);

  // Hidden cards in basic mode:
  const hiddenCards = new Set([
    'card-inputs-transfers',
    'card-inputs-statepension',
    'card-inputs-lifeevents',
    'card-inputs-fees',
    'card-strat-gilt-ladder',
    'card-strat-macro',
    'card-adv-macro',
    'card-proj-macro',
    'card-cashflow-sankey',
    'card-proj-table',
    'card-risk-historic',
    // Documentation cards hidden in basic mode (only card-doc-userguide is shown)
    'card-doc-cashbufferguide',
    'card-doc-lifestylingguide',
    'card-doc-statepensionniguide',
    'card-doc-ufplssmallpotsguide',
    'card-doc-phasedretirementguide',
    'card-doc-taperedallowanceguide',
    'card-doc-expatqropsguide',
    'card-doc-livingstandards',
    'card-doc-healthylife',
    'card-doc-taxrules',
    'card-doc-mortgageguide',
    'card-doc-riskguide',
    'card-doc-ihtguide',
    'card-doc-floorguide',
    'card-doc-coupleguide',
    'card-doc-benchmarkguide',
    'card-doc-sippguide',
    'card-doc-wrapperguide',
    'card-doc-selfemployedguide',
    'card-doc-dbguide',
    'card-doc-dynamicguide',
    'card-doc-careguide',
    'card-doc-firebridgeguide',
    'card-doc-cgtharvestingguide',
    'card-doc-recyclingguide',
    'card-doc-fourpercentguide',
    'card-doc-spendingsmileguide',
    'card-doc-sayebayeguide',
  ]);

  return NAV_STRUCTURE.filter((group) => !hiddenTabs.has(group.id)).map((group) => ({
    ...group,
    cards: group.cards.filter((card) => !hiddenCards.has(card.id)),
  }));
}

interface SidebarNavProps {
  appName?: string;
  activeTab: DashboardTab;
  onSelectTab: (tab: DashboardTab) => void;
  activeCardId?: string;
  onSelectCard?: (tabId: DashboardTab, cardId: string) => void;
  isCollapsed: boolean;
  onToggleCollapse: () => void;
  appMode?: AppMode;
  onSetAppMode?: (mode: AppMode) => void;
  // Theme control props
  theme: 'light' | 'dark';
  onToggleTheme: () => void;
  onStartTour?: () => void;
  studioMode?: boolean;
  // Plan & file management props
  scenarios: PlannerScenario[];
  activeScenarioId: string;
  onSelectScenario: (id: string) => void;
  onNewScenario: () => void;
  onSaveScenario: () => void;
  onOpenManagePlans?: () => void;
  onImportScenarios?: (scenarios: PlannerScenario[]) => void;
  // Guide and AI Advisor triggers
  onOpenGuide?: () => void;
  onOpenAiAdvisor?: () => void;
}

export function SidebarNav({
  appName,
  activeTab,
  onSelectTab,
  activeCardId,
  onSelectCard,
  isCollapsed,
  onToggleCollapse,
  appMode = 'basic',
  onSetAppMode,
  theme,
  onToggleTheme,
  onStartTour,
  studioMode,
  scenarios,
  activeScenarioId,
  onSelectScenario,
  onNewScenario,
  onSaveScenario,
  onOpenManagePlans,
  onImportScenarios,
  onOpenGuide,
  onOpenAiAdvisor,
}: SidebarNavProps) {
  const filteredNavStructure = getFilteredNavStructure(appMode);

  // Track open state of collapsible tab groups (defaults to active tab open)
  const [openTabGroups, setOpenTabGroups] = useState<Record<string, boolean>>(() => {
    const initial: Record<string, boolean> = {};
    filteredNavStructure.forEach((group) => {
      initial[group.id] = group.id === activeTab;
    });
    return initial;
  });

  // Mobile drawer state
  const [isMobileMenuOpen, setIsMobileMenuOpen] = useState(false);

  // Close mobile drawer on Escape key
  useEffect(() => {
    if (!isMobileMenuOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setIsMobileMenuOpen(false);
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [isMobileMenuOpen]);

  const handleExpandAll = () => {
    const allOpen: Record<string, boolean> = {};
    filteredNavStructure.forEach((group) => {
      allOpen[group.id] = true;
    });
    setOpenTabGroups(allOpen);
  };

  const handleCollapseAll = () => {
    const allClosed: Record<string, boolean> = {};
    filteredNavStructure.forEach((group) => {
      allClosed[group.id] = false;
    });
    setOpenTabGroups(allClosed);
  };

  // Automatically collapse all sidebar menu items when switching appMode (Basic / Advanced)
  const isInitialMount = useRef(true);
  useEffect(() => {
    if (isInitialMount.current) {
      isInitialMount.current = false;
      return;
    }
    handleCollapseAll();
  }, [appMode]);

  const handleModeChange = (newMode: AppMode) => {
    if (onSetAppMode) {
      onSetAppMode(newMode);
      handleCollapseAll();
    }
  };

  const toggleGroup = (tabId: string, e?: React.MouseEvent) => {
    if (e) e.stopPropagation();
    setOpenTabGroups((prev) => ({
      ...prev,
      [tabId]: !prev[tabId],
    }));
  };

  const handleTabClick = (tabId: DashboardTab) => {
    const isCurrentlyOpen = Boolean(openTabGroups[tabId]);

    if (isCurrentlyOpen) {
      if (appMode === 'studio') {
        // In Studio mode, clicking an active or open tab header scrolls directly to that section
        onSelectTab(tabId);
      } else {
        // Collapsing the menu item - do NOT change page/tab
        setOpenTabGroups((prev) => ({
          ...prev,
          [tabId]: false,
        }));
      }
    } else {
      // Opening the menu item - switch active tab/page
      const isPageChanging = tabId !== activeTab;
      onSelectTab(tabId);
      if (isPageChanging && appMode !== 'studio') {
        window.scrollTo({ top: 0, behavior: 'smooth' });
      }
      setOpenTabGroups((prev) => ({
        ...prev,
        [tabId]: true,
      }));
    }
  };

  const handleSubCardClick = (tabId: DashboardTab, cardId: string) => {
    if (cardId === 'card-other-taxrules' && onOpenGuide) {
      onOpenGuide();
    }

    if (onSelectCard) {
      onSelectCard(tabId, cardId);
    } else {
      onSelectTab(tabId);
      setTimeout(() => {
        const elem = document.getElementById(cardId);
        if (elem) {
          elem.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }
      }, 50);
    }
    setIsMobileMenuOpen(false);
  };

  return (
    <>
      {/* Mobile Bar Toggle Button (visible on mobile screens) */}
      <div className="lg:hidden sticky top-0 z-40 flex items-center justify-between p-3 bg-white/95 dark:bg-slate-900/95 backdrop-blur-md border-b border-slate-200 dark:border-slate-800 shadow-xs">
        <button
          onClick={() => setIsMobileMenuOpen(!isMobileMenuOpen)}
          className="flex items-center gap-2 px-3 py-2 bg-slate-100 dark:bg-slate-800 text-slate-800 dark:text-slate-200 rounded-xl font-bold text-xs hover:bg-slate-200 dark:hover:bg-slate-700 transition-colors cursor-pointer"
        >
          {isMobileMenuOpen ? <X className="w-4 h-4 text-rose-500" /> : <Menu className="w-4 h-4 text-primary-500" />}
          <span>{appName || "RetireFree UK"}</span>
        </button>
        <span className="text-xs font-semibold text-slate-500 dark:text-slate-400 flex items-center gap-1.5 truncate max-w-[180px]">
          {(() => {
            const activeGroup = filteredNavStructure.find((t) => t.id === activeTab);
            const IconComp = activeGroup?.icon || Layers;
            return <IconComp className="w-3.5 h-3.5 text-primary-600 dark:text-primary-400 shrink-0" />;
          })()}
          <span className="truncate">{filteredNavStructure.find((t) => t.id === activeTab)?.label}</span>
        </span>
      </div>

      {/* Mobile Drawer Backdrop Overlay */}
      {isMobileMenuOpen && (
        <div
          onClick={() => setIsMobileMenuOpen(false)}
          className="lg:hidden fixed inset-0 bg-slate-900/60 backdrop-blur-xs z-50 animate-fade-in"
        />
      )}

      {/* Sidebar Container */}
      <aside
        role={isMobileMenuOpen ? 'dialog' : undefined}
        aria-modal={isMobileMenuOpen ? true : undefined}
        aria-label="Primary navigation"
        className={`fixed lg:sticky top-0 left-0 h-screen z-50 lg:z-30 bg-white dark:bg-slate-900/95 backdrop-blur-md border-r border-slate-200/80 dark:border-slate-800 flex flex-col transition-all duration-300 ease-in-out shadow-xl lg:shadow-none shrink-0 ${
          isCollapsed ? 'w-20' : 'w-72'
        } ${
          isMobileMenuOpen
            ? 'translate-x-0 w-80 max-w-[85vw]'
            : '-translate-x-full lg:translate-x-0'
        }`}
      >
        {/* Sidebar Header & Controls */}
        <div className="p-3.5 border-b border-slate-200/80 dark:border-slate-800 flex items-center justify-between gap-2 shrink-0">
          {!isCollapsed ? (
            <div className="flex items-center justify-between w-full min-w-0 gap-1.5">
              <div className="flex items-center gap-2 overflow-hidden shrink-0">
                <div className="w-7 h-7 rounded-xl bg-primary-600/10 dark:bg-primary-500/20 text-primary-600 dark:text-primary-400 flex items-center justify-center shrink-0">
                  <Layers className="w-4 h-4" />
                </div>
                <span className="text-xs font-extrabold text-slate-900 dark:text-white block uppercase tracking-wider truncate">{appName || "RetireFree UK"}</span>
              </div>

              {/* Icon-Only Menu Group Expand/Collapse Controls & Sidebar Collapse Toggle */}
              <div className="flex items-center gap-1 shrink-0">
                <button
                  type="button"
                  onClick={handleExpandAll}
                  className="p-1.5 rounded-xl bg-slate-100 hover:bg-slate-200 dark:bg-slate-800/80 dark:hover:bg-slate-700 text-slate-600 dark:text-slate-300 hover:text-primary-600 dark:hover:text-primary-400 transition-colors cursor-pointer"
                  title="Expand all menu groups"
                  aria-label="Expand all menu groups"
                >
                  <ChevronsUpDown className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={handleCollapseAll}
                  className="p-1.5 rounded-xl bg-slate-100 hover:bg-slate-200 dark:bg-slate-800/80 dark:hover:bg-slate-700 text-slate-600 dark:text-slate-300 hover:text-primary-600 dark:hover:text-primary-400 transition-colors cursor-pointer"
                  title="Collapse all menu groups"
                  aria-label="Collapse all menu groups"
                >
                  <ChevronsDownUp className="w-3.5 h-3.5" />
                </button>

                {/* Desktop Collapse Toggle Button */}
                <button
                  onClick={onToggleCollapse}
                  className="hidden lg:flex items-center justify-center p-1.5 rounded-xl bg-slate-100 dark:bg-slate-800/80 text-slate-500 dark:text-slate-400 hover:text-primary-600 dark:hover:text-primary-400 hover:bg-primary-50 dark:hover:bg-slate-800 border border-slate-200/60 dark:border-slate-700/60 transition-colors cursor-pointer shrink-0"
                  title="Collapse Sidebar Menu"
                  aria-label="Collapse Sidebar Menu"
                >
                  <PanelLeftClose className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          ) : (
            /* Desktop Expand Toggle Button when collapsed */
            <button
              onClick={onToggleCollapse}
              className="hidden lg:flex items-center justify-center w-8 h-8 rounded-xl bg-slate-100 dark:bg-slate-800/80 text-slate-500 dark:text-slate-400 hover:text-primary-600 dark:hover:text-primary-400 hover:bg-primary-50 dark:hover:bg-slate-800 border border-slate-200/60 dark:border-slate-700/60 transition-colors cursor-pointer shrink-0 mx-auto"
              title="Expand Sidebar Menu"
              aria-label="Expand Sidebar Menu"
            >
              <PanelLeftOpen className="w-4 h-4" />
            </button>
          )}

          {/* Mobile Close Button */}
          <button
            onClick={() => setIsMobileMenuOpen(false)}
            className="lg:hidden p-1.5 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 rounded-lg ml-auto"
            aria-label="Close Mobile Menu"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Scrollable Navigation List */}
        <div className="flex-1 overflow-y-auto px-2.5 py-3 space-y-2 custom-scrollbar">

          {/* Main Dashboard Navigation Groups */}
          {filteredNavStructure.map((group) => {
            const Icon = group.icon;
            const isTabActive = activeTab === group.id;
            const isGroupOpen = openTabGroups[group.id] || false;

            return (
              <div key={group.id} className="rounded-2xl transition-all">
                {/* Main Tab Button */}
                <div
                  className={`group relative flex items-center justify-between w-full rounded-xl text-xs font-bold transition-all ${
                    isTabActive
                      ? 'bg-primary-600 text-white shadow-xs'
                      : 'text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800/70 hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => handleTabClick(group.id)}
                    aria-current={isTabActive ? 'page' : undefined}
                    aria-expanded={!isCollapsed ? isGroupOpen : undefined}
                    title={isCollapsed ? group.label : undefined}
                    className="flex-1 flex items-center justify-between gap-2 p-2.5 text-left min-w-0 cursor-pointer rounded-xl focus:outline-none focus-visible:ring-2 focus-visible:ring-primary-500"
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <Icon className={`w-4 h-4 shrink-0 transition-transform ${isTabActive ? 'scale-110' : 'group-hover:scale-105'}`} />
                      {!isCollapsed && (
                        <div className="flex items-center gap-1.5 min-w-0">
                          <span className="truncate text-xs font-bold tracking-tight">
                            {group.label}
                          </span>
                          {(group.id === 'documentation' || group.id === 'overview' || group.id === 'compare' || group.id === 'plan_management') && appMode === 'studio' && (
                            <span title="Opens as Pop-Out Window in Studio Mode">
                              <ExternalLink className="w-3 h-3 text-primary-400 dark:text-primary-400 shrink-0 opacity-80" />
                            </span>
                          )}
                        </div>
                      )}
                    </div>

                    {!isCollapsed && (
                      <span className={`text-[10px] px-1.5 py-0.5 rounded-full font-semibold transition-colors shrink-0 ${
                        isTabActive
                          ? 'bg-primary-700/60 text-primary-100'
                          : 'bg-slate-200/70 dark:bg-slate-800 text-slate-500 dark:text-slate-400'
                      }`}>
                        {group.cards.length}
                      </span>
                    )}
                  </button>

                  {!isCollapsed && (
                    <button
                      type="button"
                      onClick={(e) => toggleGroup(group.id, e)}
                      aria-label={`${isGroupOpen ? 'Collapse' : 'Expand'} ${group.label}`}
                      aria-expanded={isGroupOpen}
                      className={`mr-1.5 p-1 rounded-lg transition-transform shrink-0 cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-primary-500 ${
                        isTabActive ? 'hover:bg-primary-700/70 text-white' : 'hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-400'
                      }`}
                    >
                      {isGroupOpen ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
                    </button>
                  )}

                  {/* Tooltip for Collapsed Sidebar */}
                  {isCollapsed && (
                    <div className="absolute left-full ml-2 px-3 py-1.5 bg-slate-900 text-white text-xs font-semibold rounded-xl opacity-0 pointer-events-none group-hover:opacity-100 transition-opacity z-50 shadow-xl whitespace-nowrap">
                      {group.label} ({group.cards.length} cards)
                    </div>
                  )}
                </div>

                {/* Sub-Items (Cards) Collapsible List */}
                {!isCollapsed && isGroupOpen && (
                  <div className="mt-1 ml-4 pl-3 border-l-2 border-slate-200 dark:border-slate-800 space-y-1 py-1 animate-fade-in">
                    {group.cards.map((card, idx) => {
                      const isCardActive = activeCardId === card.id;
                      const showCategoryHeader = card.category && (idx === 0 || group.cards[idx - 1].category !== card.category);

                      return (
                        <React.Fragment key={card.id}>
                          {showCategoryHeader && (
                            <div className="pt-2.5 pb-1 px-1 text-[9px] font-extrabold text-primary-600 dark:text-primary-400 uppercase tracking-wider flex items-center gap-1 border-b border-slate-100 dark:border-slate-800/60 mb-1">
                              <span>{card.category}</span>
                            </div>
                          )}
                          <button
                            onClick={() => handleSubCardClick(group.id, card.id)}
                            className={`flex items-center gap-2 w-full text-left px-2.5 py-1.5 rounded-lg text-[11px] font-medium transition-all cursor-pointer group ${
                              isCardActive && isTabActive
                                ? 'bg-primary-50 dark:bg-primary-950/60 text-primary-700 dark:text-primary-300 font-bold border border-primary-200 dark:border-primary-800'
                                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800/50'
                            }`}
                          >
                            <Target className={`w-3 h-3 shrink-0 transition-colors ${
                              isCardActive && isTabActive
                                ? 'text-primary-600 dark:text-primary-400'
                                : 'text-slate-400 dark:text-slate-500 group-hover:text-primary-500'
                            }`} />
                            <span className="truncate">{card.label}</span>
                            {(group.id === 'overview' || group.id === 'compare' || group.id === 'plan_management' || card.id === 'card-mortgage-debt' || card.id === 'card-plan-mgmt-overview' || card.id === 'card-plan-mgmt-json') && appMode === 'studio' && (
                              <span title="Opens as Pop-Out Window in Studio Mode" className="ml-auto shrink-0">
                                <ExternalLink className="w-3 h-3 text-primary-500 dark:text-primary-400 opacity-80" />
                              </span>
                            )}
                          </button>
                        </React.Fragment>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}
        </div>

        {/* Bottom Navigation Panel: Mode Control, Light/Dark Mode Control & Save Option */}
        <div className="p-2.5 border-t border-slate-200/80 dark:border-slate-800 shrink-0 bg-slate-50/60 dark:bg-slate-900/60 rounded-b-2xl space-y-2">
          {onSetAppMode && !isCollapsed && (
            <div id="sidebar-mode-switcher" className="flex items-center gap-1 bg-white dark:bg-slate-800 p-1 rounded-xl border border-slate-200 dark:border-slate-700 shadow-2xs">
              <button
                type="button"
                onClick={() => handleModeChange('basic')}
                className={`flex-1 flex items-center justify-center gap-1 py-1 px-2 rounded-lg text-[10px] font-bold transition-all cursor-pointer ${
                  appMode === 'basic'
                    ? 'bg-primary-600 text-white shadow-2xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                <Zap className="w-3 h-3" />
                <span>Basic</span>
              </button>
              <button
                type="button"
                onClick={() => handleModeChange('advanced')}
                className={`flex-1 flex items-center justify-center gap-1 py-1 px-2 rounded-lg text-[10px] font-bold transition-all cursor-pointer ${
                  appMode === 'advanced'
                    ? 'bg-indigo-600 text-white shadow-2xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                <SlidersHorizontal className="w-3 h-3" />
                <span>Advanced</span>
              </button>
              <button
                type="button"
                onClick={() => handleModeChange('studio')}
                className={`flex-1 flex items-center justify-center gap-1 py-1 px-2 rounded-lg text-[10px] font-bold transition-all cursor-pointer ${
                  appMode === 'studio'
                    ? 'bg-purple-600 text-white shadow-2xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                }`}
                title="Studio Mode: Split-Pane Real-Time Analysis"
              >
                <Sparkles className="w-3 h-3" />
                <span>Studio</span>
              </button>
            </div>
          )}

          {onSetAppMode && isCollapsed && (() => {
            const nextMode: AppMode = appMode === 'basic' ? 'advanced' : appMode === 'advanced' ? 'studio' : 'basic';
            const modeLabel = appMode === 'basic' ? 'Basic' : appMode === 'advanced' ? 'Advanced' : 'Studio';
            const nextLabel = nextMode === 'basic' ? 'Basic' : nextMode === 'advanced' ? 'Advanced' : 'Studio';
            const ModeIcon = appMode === 'basic' ? Zap : appMode === 'advanced' ? SlidersHorizontal : Sparkles;
            const modeColorClass =
              appMode === 'basic'
                ? 'bg-primary-600 text-white hover:bg-primary-700'
                : appMode === 'advanced'
                ? 'bg-indigo-600 text-white hover:bg-indigo-700'
                : 'bg-purple-600 text-white hover:bg-purple-700';

            return (
              <button
                id="sidebar-mode-switcher"
                type="button"
                onClick={() => handleModeChange(nextMode)}
                className={`w-full flex items-center justify-center p-2.5 rounded-xl transition-all cursor-pointer shadow-2xs ${modeColorClass}`}
                title={`Mode: ${modeLabel} — click to switch to ${nextLabel}`}
                aria-label={`Switch app mode from ${modeLabel} to ${nextLabel}`}
              >
                <ModeIcon className="w-4 h-4 shrink-0" />
              </button>
            );
          })()}

          <div className={`flex gap-2 ${isCollapsed ? 'flex-col items-center w-full' : 'items-center'}`}>
            {onStartTour && (
              <button
                onClick={onStartTour}
                className="w-8 h-8 rounded-xl flex items-center justify-center text-indigo-400 hover:text-indigo-300 hover:bg-slate-800 transition-all border border-transparent hover:border-slate-700 cursor-pointer shadow-xs"
                title="Start Guided Tour"
              >
                <Map className="w-4 h-4" />
              </button>
            )}
            
            {/* Appearance Settings Button */}
            <button
              onClick={onToggleTheme}
              className="p-2.5 rounded-xl border transition-all cursor-pointer shrink-0 shadow-2xs bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-400 border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-700/80"
              title="Appearance & Styling Options"
              aria-label="Appearance Options"
            >
              <Palette className="w-4 h-4 shrink-0" />
            </button>

            {/* Save Option Button */}
            <button
              onClick={onSaveScenario}
              className={`flex items-center justify-center gap-1.5 p-2.5 rounded-xl bg-primary-600 hover:bg-primary-700 text-white text-xs font-bold transition-all cursor-pointer shadow-2xs ${isCollapsed ? 'w-full' : 'flex-1'}`}
              title="Save active plan"
              aria-label="Save active plan"
            >
              <Save className="w-4 h-4 shrink-0" />
              {!isCollapsed && <span className="truncate">Save Plan</span>}
            </button>
          </div>

          {!isCollapsed && (
            <div className="text-[10px] text-slate-400 dark:text-slate-500 text-center leading-tight">
              Click sub-item to scroll directly to card
            </div>
          )}
        </div>
      </aside>
    </>
  );
}


