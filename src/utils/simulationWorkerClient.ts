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

export function runMonteCarloAsync(
  profile: UserProfile,
  pots: InvestmentPots,
  taxResult: TaxCalculationResult,
  params?: Partial<MonteCarloParams>
): Promise<MonteCarloResult> {
  const worker = getOrCreateWorker();
  if (!worker) {
    return Promise.resolve(runMonteCarloSimulation(profile, pots, taxResult, params));
  }
  const id = nextRequestId++;
  return new Promise<MonteCarloResult>((resolve, reject) => {
    pendingRequests.set(id, { resolve, reject });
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
}

export function runMonteCarloBundleAsync(
  profile: UserProfile,
  pots: InvestmentPots,
  taxResult: TaxCalculationResult,
  activeParams: Partial<MonteCarloParams>,
  crashParams: Partial<MonteCarloParams>,
  iterationSeed: number
): Promise<MonteCarloBundleResult> {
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
    return Promise.resolve({ mcResult, baseResult, stressedResult, crashResult });
  }
  const id = nextRequestId++;
  return new Promise<MonteCarloBundleResult>((resolve, reject) => {
    pendingRequests.set(id, { resolve, reject });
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
