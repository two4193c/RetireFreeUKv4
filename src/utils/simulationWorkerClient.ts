import {
  runMonteCarloSimulation,
  MonteCarloParams,
  MonteCarloResult,
} from '../utils/monteCarloEngine';
import {
  runHistoricModelingSimulation,
  HistoricSimulationSummary,
  AssetAllocation,
} from '../utils/historicModelingEngine';
import {
  optimizeGuytonKlingerRules,
  GkOptimizationResult,
  GkOptimizerOptions,
} from '../utils/gkRulesOptimizer';
import type { SimulationWorkerResponse } from '../workers/simulationWorker';
import { UserProfile, InvestmentPots, TaxCalculationResult } from '../types';

let sharedWorker: Worker | null = null;
let nextRequestId = 1;
const pendingRequests = new Map<
  number,
  { resolve: (value: any) => void; reject: (reason?: any) => void }
>();

function getOrCreateWorker(): Worker | null {
  if (typeof window === 'undefined' || typeof Worker === 'undefined') {
    return null;
  }
  if (!sharedWorker) {
    try {
      sharedWorker = new Worker(new URL('../workers/simulationWorker.ts', import.meta.url), {
        type: 'module',
      });
      sharedWorker.onmessage = (e: MessageEvent<SimulationWorkerResponse>) => {
        const msg = e.data;
        const entry = pendingRequests.get(msg.id);
        if (!entry) return;
        pendingRequests.delete(msg.id);
        if (msg.type === 'SIMULATION_ERROR') {
          entry.reject(new Error(msg.error));
        } else {
          entry.resolve(msg.payload);
        }
      };
      sharedWorker.onerror = (err) => {
        pendingRequests.forEach((entry) => entry.reject(err));
        pendingRequests.clear();
        sharedWorker?.terminate();
        sharedWorker = null;
      };
    } catch {
      sharedWorker = null;
    }
  }
  return sharedWorker;
}

const MAX_CACHE_ENTRIES = 24;
const mcSingleCache = new Map<string, MonteCarloResult>();
const mcBundleCache = new Map<string, MonteCarloBundleResult>();

function setLru<T>(cache: Map<string, T>, key: string, value: T): void {
  if (cache.has(key)) {
    cache.delete(key);
  } else if (cache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = cache.keys().next().value;
    if (oldestKey !== undefined) cache.delete(oldestKey);
  }
  cache.set(key, value);
}

function buildMcCacheKey(
  profile: UserProfile,
  pots: InvestmentPots,
  taxResult: TaxCalculationResult,
  params?: Partial<MonteCarloParams>
): string {
  return JSON.stringify({
    profile,
    pots,
    taxSummary: {
      gross: taxResult.grossIncome,
      tax: (taxResult.totalIncomeTax || 0) + (taxResult.totalNationalInsurance || 0),
      pen: taxResult.totalPensionContributionsAnnual,
      isa: taxResult.totalIsaContributionsAnnual,
    },
    params: params ?? {},
  });
}

export function clearSimulationCache(): void {
  mcSingleCache.clear();
  mcBundleCache.clear();
}

export function warmSimulationWorker(): void {
  const worker = getOrCreateWorker();
  if (worker) {
    worker.postMessage({ type: 'WARM' });
  }
}

export function runMonteCarloAsync(
  profile: UserProfile,
  pots: InvestmentPots,
  taxResult: TaxCalculationResult,
  params?: Partial<MonteCarloParams>
): Promise<MonteCarloResult> {
  const cacheKey = buildMcCacheKey(profile, pots, taxResult, params);
  const cached = mcSingleCache.get(cacheKey);
  if (cached) {
    return Promise.resolve(cached);
  }

  const worker = getOrCreateWorker();
  if (!worker) {
    const res = runMonteCarloSimulation(profile, pots, taxResult, params);
    setLru(mcSingleCache, cacheKey, res);
    return Promise.resolve(res);
  }
  const id = nextRequestId++;
  return new Promise<MonteCarloResult>((resolve, reject) => {
    pendingRequests.set(id, {
      resolve: (res: MonteCarloResult) => {
        setLru(mcSingleCache, cacheKey, res);
        resolve(res);
      },
      reject,
    });
    worker.postMessage({
      id,
      type: 'RUN_MONTE_CARLO',
      payload: { profile, pots, taxResult, params },
    });
  });
}

export interface MonteCarloBundleResult {
  mcResult: MonteCarloResult;
  baseResult: MonteCarloResult;
  stressedResult: MonteCarloResult;
  crashResult: MonteCarloResult;
  fixedPlanResult: MonteCarloResult | null;
}

export function runMonteCarloBundleAsync(
  profile: UserProfile,
  pots: InvestmentPots,
  taxResult: TaxCalculationResult,
  activeParams: Partial<MonteCarloParams>,
  crashParams: Partial<MonteCarloParams>,
  iterationSeed: number
): Promise<MonteCarloBundleResult> {
  const bundleKey = buildMcCacheKey(profile, pots, taxResult, {
    ...activeParams,
    crashParams,
    iterationSeed,
    _bundle: true,
  } as any);
  const cachedBundle = mcBundleCache.get(bundleKey);
  if (cachedBundle) {
    return Promise.resolve(cachedBundle);
  }

  const worker = getOrCreateWorker();
  if (!worker) {
    const mcResult = runMonteCarloSimulation(profile, pots, taxResult, {
      ...activeParams,
      iterationSeed,
    });
    const baseResult =
      activeParams.marketScenario === 'standard'
        ? mcResult
        : runMonteCarloSimulation(profile, pots, taxResult, {
            ...activeParams,
            marketScenario: 'standard',
            iterationSeed,
          });
    const stressedResult =
      activeParams.marketScenario === 'stressed'
        ? mcResult
        : runMonteCarloSimulation(profile, pots, taxResult, {
            ...activeParams,
            marketScenario: 'stressed',
            iterationSeed,
          });
    const crashResult = runMonteCarloSimulation(profile, pots, taxResult, {
      ...crashParams,
      marketScenario: 'early_crash',
      iterationSeed,
    });
    const fixedPlanResult = profile.dynamicSpendingRules?.enabled
      ? runMonteCarloSimulation(
          {
            ...profile,
            dynamicSpendingRules: { ...profile.dynamicSpendingRules, enabled: false },
          },
          pots,
          taxResult,
          {
            ...activeParams,
            numSimulations: Math.min(2000, activeParams.numSimulations || 2000),
            iterationSeed,
          }
        )
      : null;
    const bundle = { mcResult, baseResult, stressedResult, crashResult, fixedPlanResult };
    setLru(mcBundleCache, bundleKey, bundle);
    return Promise.resolve(bundle);
  }
  const id = nextRequestId++;
  return new Promise<MonteCarloBundleResult>((resolve, reject) => {
    pendingRequests.set(id, {
      resolve: (bundle: MonteCarloBundleResult) => {
        setLru(mcBundleCache, bundleKey, bundle);
        resolve(bundle);
      },
      reject,
    });
    worker.postMessage({
      id,
      type: 'RUN_MONTE_CARLO_BUNDLE',
      payload: { profile, pots, taxResult, activeParams, crashParams, iterationSeed },
    });
  });
}

export function runHistoricAsync(
  profile: UserProfile,
  pots: InvestmentPots,
  taxResult: TaxCalculationResult,
  maxAge: number,
  customAllocation?: AssetAllocation,
  reverseSequence?: boolean
): Promise<HistoricSimulationSummary> {
  const worker = getOrCreateWorker();
  if (!worker) {
    return Promise.resolve(
      runHistoricModelingSimulation(
        profile,
        pots,
        taxResult,
        maxAge,
        customAllocation,
        reverseSequence
      )
    );
  }
  const id = nextRequestId++;
  return new Promise<HistoricSimulationSummary>((resolve, reject) => {
    pendingRequests.set(id, { resolve, reject });
    worker.postMessage({
      id,
      type: 'RUN_HISTORIC',
      payload: { profile, pots, taxResult, maxAge, customAllocation, reverseSequence },
    });
  });
}

export function runGkOptimizerAsync(
  profile: UserProfile,
  pots: InvestmentPots,
  taxResult: TaxCalculationResult,
  options?: GkOptimizerOptions
): Promise<GkOptimizationResult> {
  const worker = getOrCreateWorker();
  if (!worker) {
    return Promise.resolve(optimizeGuytonKlingerRules(profile, pots, taxResult, options));
  }
  const id = nextRequestId++;
  return new Promise<GkOptimizationResult>((resolve, reject) => {
    pendingRequests.set(id, { resolve, reject });
    worker.postMessage({
      id,
      type: 'RUN_GK_OPTIMIZER',
      payload: { profile, pots, taxResult, options },
    });
  });
}
