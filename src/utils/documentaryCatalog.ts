/**
 * Lightweight standalone catalog of documentary video chapters.
 * Kept separate from documentaryScriptEngine.ts so UI components (e.g. ExportSection)
 * can render the chapter picker without eagerly bundling the full telemetry/script engine.
 */

export interface DocumentaryChapterCatalogItem {
  id: string;
  label: string;
  group: 'Overview' | 'Bridge & Cash' | 'Tax & Cash Flows' | 'Risk & History' | 'Horizon';
  inExecutive: boolean;
  isChart: boolean;
  estDurationSec: number;
}

export const DOCUMENTARY_CHAPTER_CATALOG: DocumentaryChapterCatalogItem[] = [
  { id: '01_opening_sunrise', label: 'Opening & Spending Targets', group: 'Overview', inExecutive: true, isChart: false, estDurationSec: 22 },
  { id: '01b_starting_assets', label: 'Starting Balance Sheet & Launchpad', group: 'Overview', inExecutive: false, isChart: true, estDurationSec: 19 },
  { id: '02_exec_dashboard', label: 'Executive Decision Dashboard', group: 'Overview', inExecutive: true, isChart: true, estDurationSec: 25 },
  { id: '03_bridge_scene', label: 'Pre-Pension Bridge Scene', group: 'Bridge & Cash', inExecutive: false, isChart: false, estDurationSec: 16 },
  { id: '04_bridge_chart', label: 'Bridge & Protected Cash Reserve', group: 'Bridge & Cash', inExecutive: true, isChart: true, estDurationSec: 22 },
  { id: '05_vault_scene', label: 'Pension Access & Wrapper Scene', group: 'Tax & Cash Flows', inExecutive: false, isChart: false, estDurationSec: 20 },
  { id: '05b_dynamic_optimiser', label: 'Dynamic Drawdown Optimiser', group: 'Tax & Cash Flows', inExecutive: false, isChart: true, estDurationSec: 24 },
  { id: '05c_withdrawal_streamgraph', label: 'Optimal Withdrawal Streamgraph', group: 'Tax & Cash Flows', inExecutive: false, isChart: true, estDurationSec: 20 },
  { id: '05d_consumption_mix', label: 'Consumption by Funding Source', group: 'Tax & Cash Flows', inExecutive: false, isChart: true, estDurationSec: 20 },
  { id: '05e_sankey_animation', label: 'Multi-Year Cash-Flow Sankey', group: 'Tax & Cash Flows', inExecutive: false, isChart: true, estDurationSec: 22 },
  { id: '05f_pot_balances', label: 'Deterministic Pot Balances', group: 'Tax & Cash Flows', inExecutive: false, isChart: true, estDurationSec: 22 },
  { id: '05g_tax_lsa', label: 'Annual Tax & Lump Sum Allowance', group: 'Tax & Cash Flows', inExecutive: false, isChart: true, estDurationSec: 20 },
  { id: '06_swr_chart', label: 'Three-Series Withdrawal Rate', group: 'Tax & Cash Flows', inExecutive: true, isChart: true, estDurationSec: 25 },
  { id: '07_storm_scene', label: 'Stochastic Stress Scene', group: 'Risk & History', inExecutive: false, isChart: false, estDurationSec: 15 },
  { id: '07b_p50_real_spending', label: 'P50 Real Annual Spending Path', group: 'Risk & History', inExecutive: false, isChart: true, estDurationSec: 28 },
  { id: '08_severity_chart', label: 'Spending-Cut Severity & Recovery', group: 'Risk & History', inExecutive: true, isChart: true, estDurationSec: 30 },
  { id: '09_historic_chart', label: '75-Year Historical Backtest', group: 'Risk & History', inExecutive: false, isChart: true, estDurationSec: 24 },
  { id: '09b_sensitivity_matrix', label: 'What-If Stress Matrix', group: 'Risk & History', inExecutive: false, isChart: true, estDurationSec: 26 },
  { id: '09c_retirement_age_lever', label: 'Retirement Age Lever (−1 / +1 / +2 Yrs)', group: 'Risk & History', inExecutive: false, isChart: true, estDurationSec: 23 },
  { id: '10_wealth_fan', label: 'Real Portfolio Wealth Fan', group: 'Horizon', inExecutive: true, isChart: true, estDurationSec: 22 },
  { id: '10b_survivor_iht', label: "Survivor Stress & Post-2027 IHT", group: 'Horizon', inExecutive: false, isChart: true, estDurationSec: 22 },
  { id: '10c_action_roadmap', label: 'Year-by-Year Execution Roadmap', group: 'Horizon', inExecutive: false, isChart: true, estDurationSec: 20 },
  { id: '11_closing_horizon', label: 'Closing & Readiness Gate', group: 'Horizon', inExecutive: true, isChart: false, estDurationSec: 20 },
  { id: '12_disclaimer', label: 'Important Disclaimer & Legal Notice', group: 'Horizon', inExecutive: true, isChart: false, estDurationSec: 14 },
];
