import {
  runMonteCarloSimulation,
  warmMonteCarloShockMatrix,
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
import { UserProfile, InvestmentPots, TaxCalculationResult } from '../types';

export type SimulationWorkerRequest =
  | {
      type: 'WARM';
    }
  | {
      id: number;
      type: 'RUN_MONTE_CARLO';
      payload: {
        profile: UserProfile;
        pots: InvestmentPots;
        taxResult: TaxCalculationResult;
        params?: Partial<MonteCarloParams>;
      };
    }
  | {
      id: number;
      type: 'RUN_MONTE_CARLO_BUNDLE';
      payload: {
        profile: UserProfile;
        pots: InvestmentPots;
        taxResult: TaxCalculationResult;
        activeParams: Partial<MonteCarloParams>;
        crashParams: Partial<MonteCarloParams>;
        iterationSeed: number;
      };
    }
  | {
      id: number;
      type: 'RUN_HISTORIC';
      payload: {
        profile: UserProfile;
        pots: InvestmentPots;
        taxResult: TaxCalculationResult;
        maxAge: number;
        customAllocation?: AssetAllocation;
        reverseSequence?: boolean;
      };
    }
  | {
      id: number;
      type: 'RUN_GK_OPTIMIZER';
      payload: {
        profile: UserProfile;
        pots: InvestmentPots;
        taxResult: TaxCalculationResult;
        options?: GkOptimizerOptions;
      };
    };

export type SimulationWorkerResponse =
  | { id: number; type: 'RUN_MONTE_CARLO_SUCCESS'; payload: MonteCarloResult }
  | {
      id: number;
      type: 'RUN_MONTE_CARLO_BUNDLE_SUCCESS';
      payload: {
        mcResult: MonteCarloResult;
        baseResult: MonteCarloResult;
        stressedResult: MonteCarloResult;
        crashResult: MonteCarloResult;
        fixedPlanResult: MonteCarloResult | null;
      };
    }
  | { id: number; type: 'RUN_HISTORIC_SUCCESS'; payload: HistoricSimulationSummary }
  | { id: number; type: 'RUN_GK_OPTIMIZER_SUCCESS'; payload: GkOptimizationResult }
  | { id: number; type: 'SIMULATION_ERROR'; error: string };

self.onmessage = (e: MessageEvent<SimulationWorkerRequest>) => {
  const msg = e.data;
  if (msg.type === 'WARM') {
    warmMonteCarloShockMatrix();
    return;
  }
  try {
    if (msg.type === 'RUN_MONTE_CARLO') {
      const { profile, pots, taxResult, params } = msg.payload;
      const result = runMonteCarloSimulation(profile, pots, taxResult, params);
      const response: SimulationWorkerResponse = {
        id: msg.id,
        type: 'RUN_MONTE_CARLO_SUCCESS',
        payload: result,
      };
      self.postMessage(response);
      return;
    }

    if (msg.type === 'RUN_MONTE_CARLO_BUNDLE') {
      const { profile, pots, taxResult, activeParams, crashParams, iterationSeed } = msg.payload;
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

      const response: SimulationWorkerResponse = {
        id: msg.id,
        type: 'RUN_MONTE_CARLO_BUNDLE_SUCCESS',
        payload: { mcResult, baseResult, stressedResult, crashResult, fixedPlanResult },
      };
      self.postMessage(response);
      return;
    }

    if (msg.type === 'RUN_HISTORIC') {
      const { profile, pots, taxResult, maxAge, customAllocation, reverseSequence } = msg.payload;
      const result = runHistoricModelingSimulation(
        profile,
        pots,
        taxResult,
        maxAge,
        customAllocation,
        reverseSequence
      );
      const response: SimulationWorkerResponse = {
        id: msg.id,
        type: 'RUN_HISTORIC_SUCCESS',
        payload: result,
      };
      self.postMessage(response);
      return;
    }

    if (msg.type === 'RUN_GK_OPTIMIZER') {
      const { profile, pots, taxResult, options } = msg.payload;
      const result = optimizeGuytonKlingerRules(profile, pots, taxResult, options);
      const response: SimulationWorkerResponse = {
        id: msg.id,
        type: 'RUN_GK_OPTIMIZER_SUCCESS',
        payload: result,
      };
      self.postMessage(response);
    }
  } catch (err) {
    const response: SimulationWorkerResponse = {
      id: msg.id,
      type: 'SIMULATION_ERROR',
      error: err instanceof Error ? err.message : String(err),
    };
    self.postMessage(response);
  }
};
