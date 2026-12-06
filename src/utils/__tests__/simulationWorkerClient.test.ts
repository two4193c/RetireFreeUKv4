import { describe, it, expect, vi, afterEach } from 'vitest';
import { DEFAULT_PROFILE, DEFAULT_POTS } from '../defaultData';
import { calculateUKTax } from '../ukTaxEngine';

describe('simulationWorkerClient', () => {
  const originalWorker = (globalThis as any).Worker;

  afterEach(() => {
    (globalThis as any).Worker = originalWorker;
    vi.resetModules();
  });

  it('falls back to main thread when Worker is unavailable for Monte Carlo, Bundle, and Historic', async () => {
    (globalThis as any).Worker = undefined;
    const mod = await import('../simulationWorkerClient');
    const tax = calculateUKTax(DEFAULT_PROFILE, DEFAULT_POTS);

    const mc = await mod.runMonteCarloAsync(DEFAULT_PROFILE, DEFAULT_POTS, tax, { numSimulations: 10 });
    expect(mc).toBeDefined();
    expect(typeof mc.successRateTargetAge).toBe('number');

    const bundle = await mod.runMonteCarloBundleAsync(
      DEFAULT_PROFILE,
      DEFAULT_POTS,
      tax,
      { numSimulations: 10, marketScenario: 'standard' },
      { numSimulations: 10, marketScenario: 'early_crash' },
      42
    );
    expect(bundle.mcResult).toBe(bundle.baseResult);
    expect(bundle.stressedResult).toBeDefined();
    expect(bundle.crashResult).toBeDefined();

    const hist = await mod.runHistoricAsync(DEFAULT_PROFILE, DEFAULT_POTS, tax, 85);
    expect(hist).toBeDefined();
    expect(typeof hist.successRate).toBe('number');
  });

  it('dispatches via Web Worker and resolves payloads, rejects SIMULATION_ERROR, and handles onerror', async () => {
    const posted: any[] = [];
    let activeInstance: any = null;

    class MockWorker {
      onmessage: ((e: any) => void) | null = null;
      onerror: ((err: any) => void) | null = null;
      terminate = vi.fn();
      constructor() {
        activeInstance = this;
      }
      postMessage = vi.fn((msg: any) => {
        posted.push(msg);
      });
    }

    (globalThis as any).Worker = MockWorker;
    const mod = await import('../simulationWorkerClient');
    const tax = calculateUKTax(DEFAULT_PROFILE, DEFAULT_POTS);

    // 1. Successful round-trip
    const p1 = mod.runMonteCarloAsync(DEFAULT_PROFILE, DEFAULT_POTS, tax, { numSimulations: 5 });
    expect(posted.length).toBe(1);
    expect(posted[0].type).toBe('RUN_MONTE_CARLO');
    activeInstance.onmessage({ data: { id: posted[0].id, type: 'MONTE_CARLO_RESULT', payload: { successRateTargetAge: 95 } } });
    await expect(p1).resolves.toEqual({ successRateTargetAge: 95 });

    // 2. SIMULATION_ERROR rejection
    const p2 = mod.runHistoricAsync(DEFAULT_PROFILE, DEFAULT_POTS, tax, 85);
    activeInstance.onmessage({ data: { id: posted[1].id, type: 'SIMULATION_ERROR', error: 'Boom' } });
    await expect(p2).rejects.toThrow('Boom');

    // 3. Worker onerror rejects pending and terminates
    const p3 = mod.runMonteCarloBundleAsync(DEFAULT_PROFILE, DEFAULT_POTS, tax, { numSimulations: 5 }, { numSimulations: 5 }, 1);
    activeInstance.onerror(new Error('Worker crashed'));
    await expect(p3).rejects.toThrow('Worker crashed');
    expect(activeInstance.terminate).toHaveBeenCalledTimes(1);

    // 4. LRU cache hit avoids redundant worker postMessage
    const cachedP1 = await mod.runMonteCarloAsync(DEFAULT_PROFILE, DEFAULT_POTS, tax, { numSimulations: 5 });
    expect(cachedP1).toEqual({ successRateTargetAge: 95 });
    expect(posted.length).toBe(3); // unchanged — served from cache
  });

  it('pre-generates a reusable 10,000 x 100 standard normal shock matrix', async () => {
    const { getPreGeneratedShockMatrix } = await import('../monteCarloEngine');
    const m1 = getPreGeneratedShockMatrix();
    const m2 = getPreGeneratedShockMatrix();
    expect(m1).toBe(m2);
    expect(m1).toBeInstanceOf(Float32Array);
    expect(m1.length).toBe(10000 * 100);
  });
});
