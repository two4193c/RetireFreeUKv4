import { AssetAllocationConfig, AssetClassReturns, AssetAllocationSplit, InvestmentFeeConfig, SinglePotFeeConfig, PerPersonPotFees, InvestmentPots } from '../types';

export function getTotalFeePercent(fees?: InvestmentFeeConfig, balances?: InvestmentPots): number {
  if (!fees || !fees.enabled) return 0;
  if (fees.perPotFeesEnabled && fees.primaryPots) {
    const potEntries: Array<{ cfg?: SinglePotFeeConfig; bal: number }> = [
      { cfg: fees.primaryPots.workplacePension, bal: balances?.workplacePensionBalance ?? 0 },
      { cfg: fees.primaryPots.sipp, bal: balances?.sippBalance ?? 0 },
      { cfg: fees.primaryPots.stocksAndSharesIsa, bal: (balances?.stocksAndSharesIsaBalance ?? 0) + (balances?.lisaBalance ?? 0) },
      { cfg: fees.primaryPots.cashIsa, bal: (balances?.cashIsaBalance ?? 0) + (balances?.cashSavingsBalance ?? 0) },
      { cfg: fees.primaryPots.gia, bal: balances?.giaBalance ?? 0 },
    ].filter((e) => Boolean(e.cfg));

    if (potEntries.length > 0) {
      if (balances) {
        const totalBal = potEntries.reduce((acc, e) => acc + Math.max(0, e.bal), 0);
        if (totalBal > 0) {
          const weighted = potEntries.reduce((acc, e) => {
            const fee = Math.max(0, (e.cfg?.platformFeePercent ?? 0) + (e.cfg?.fundFeePercent ?? 0) + (e.cfg?.advisorFeePercent ?? 0));
            return acc + Math.max(0, e.bal) * fee;
          }, 0);
          return Math.max(0, Math.round((weighted / totalBal) * 100) / 100);
        }
      }
      const sum = potEntries.reduce(
        (acc, e) => acc + Math.max(0, (e.cfg?.platformFeePercent ?? 0) + (e.cfg?.fundFeePercent ?? 0) + (e.cfg?.advisorFeePercent ?? 0)),
        0
      );
      return Math.max(0, Math.round((sum / potEntries.length) * 100) / 100);
    }
  }
  const platform = fees.platformFeePercent ?? 0;
  const fund = fees.fundFeePercent ?? 0;
  const advisor = fees.advisorFeePercent ?? 0;
  return Math.max(0, platform + fund + advisor);
}

export function getPotFeePercent(
  fees?: InvestmentFeeConfig,
  owner: 'primary' | 'partner' = 'primary',
  potType?: 'workplacePension' | 'sipp' | 'stocksAndSharesIsa' | 'cashIsa' | 'gia' | 'pension' | 'lisa' | 'cashSavings',
  pensionBalances?: { workplacePensionBalance?: number; sippBalance?: number }
): number {
  if (!fees || !fees.enabled) return 0;

  if (fees.perPotFeesEnabled && potType) {
    const personPots = owner === 'partner' ? fees.partnerPots : fees.primaryPots;
    if (personPots) {
      if (potType === 'pension') {
        const wpConfig = personPots.workplacePension;
        const sippConfig = personPots.sipp;
        const globalFee = Math.max(0, (fees.platformFeePercent ?? 0) + (fees.fundFeePercent ?? 0) + (fees.advisorFeePercent ?? 0));
        const wpFee = wpConfig ? Math.max(0, (wpConfig.platformFeePercent ?? 0) + (wpConfig.fundFeePercent ?? 0) + (wpConfig.advisorFeePercent ?? 0)) : globalFee;
        const sippFee = sippConfig ? Math.max(0, (sippConfig.platformFeePercent ?? 0) + (sippConfig.fundFeePercent ?? 0) + (sippConfig.advisorFeePercent ?? 0)) : globalFee;

        if (pensionBalances) {
          const wpBal = Math.max(0, pensionBalances.workplacePensionBalance || 0);
          const sippBal = Math.max(0, pensionBalances.sippBalance || 0);
          const total = wpBal + sippBal;
          if (total > 0) {
            return (wpBal * wpFee + sippBal * sippFee) / total;
          }
        }
        if (wpConfig && !sippConfig) return wpFee;
        if (!wpConfig && sippConfig) return sippFee;
        return (wpFee + sippFee) / 2;
      }

      const potKey = potType === 'lisa' ? 'stocksAndSharesIsa' : (potType === 'cashSavings' ? 'cashIsa' : potType);
      const potConfig = personPots[potKey as keyof PerPersonPotFees];

      if (potConfig) {
        const platform = potConfig.platformFeePercent ?? 0;
        const fund = potConfig.fundFeePercent ?? 0;
        const advisor = potConfig.advisorFeePercent ?? 0;
        return Math.max(0, platform + fund + advisor);
      }
    }
  }

  const platform = fees.platformFeePercent ?? 0;
  const fund = fees.fundFeePercent ?? 0;
  const advisor = fees.advisorFeePercent ?? 0;
  return Math.max(0, platform + fund + advisor);
}

export function calculateWeightedAssetReturn(
  allocation?: AssetAllocationConfig,
  returns?: AssetClassReturns
): number {
  if (!allocation || !returns) return 6.5;

  const eq = (allocation.equity ?? 0) * (returns.equityReturn ?? 8.0);
  const bd = (allocation.bond ?? 0) * (returns.bondReturn ?? 4.0);
  const cs = (allocation.cash ?? 0) * (returns.cashReturn ?? 2.0);

  const totalWeight = (allocation.equity ?? 0) + (allocation.bond ?? 0) + (allocation.cash ?? 0);
  if (totalWeight <= 0) return 6.5;

  return Math.round(((eq + bd + cs) / totalWeight) * 100) / 100;
}

export function getEffectiveAccumulationReturn(
  expectedInvestmentReturn: number,
  aaSplit?: AssetAllocationSplit,
  fees?: InvestmentFeeConfig
): number {
  let grossReturn = expectedInvestmentReturn;
  if (aaSplit && aaSplit.enabled) {
    grossReturn = calculateWeightedAssetReturn(aaSplit.accumulation, aaSplit.assetClassReturns);
  }
  const feePercent = getTotalFeePercent(fees);
  return grossReturn - feePercent;
}

export function getEffectiveDecumulationReturn(
  postRetirementReturn: number,
  aaSplit?: AssetAllocationSplit,
  fees?: InvestmentFeeConfig
): number {
  let grossReturn = postRetirementReturn;
  if (aaSplit && aaSplit.enabled) {
    grossReturn = calculateWeightedAssetReturn(aaSplit.decumulation, aaSplit.assetClassReturns);
  }
  const feePercent = getTotalFeePercent(fees);
  return grossReturn - feePercent;
}

export function getPotAssetAllocation(
  aaSplit?: AssetAllocationSplit,
  owner: 'primary' | 'partner' = 'primary',
  potType?: 'workplacePension' | 'sipp' | 'stocksAndSharesIsa' | 'cashIsa' | 'gia' | 'pension' | 'lisa' | 'cashSavings',
  phase: 'accumulation' | 'decumulation' = 'accumulation'
): AssetAllocationConfig {
  if (aaSplit?.enabled && aaSplit?.perPotAllocationsEnabled && potType) {
    const personPots = owner === 'partner' ? aaSplit.partnerPots : aaSplit.primaryPots;
    if (personPots) {
      const potKey = potType === 'lisa' ? 'stocksAndSharesIsa' : (potType === 'cashSavings' ? 'cashIsa' : potType);
      const potPhases = potKey === 'pension' ? (personPots.workplacePension || personPots.sipp) : personPots[potKey as keyof typeof personPots];
      if (potPhases) {
        const config = phase === 'decumulation' ? potPhases.decumulation : potPhases.accumulation;
        if (config) return config;
      }
    }
  }
  if (aaSplit?.enabled) {
    return phase === 'decumulation' ? aaSplit.decumulation : aaSplit.accumulation;
  }
  return phase === 'decumulation' ? { equity: 40, bond: 50, cash: 10 } : { equity: 80, bond: 15, cash: 5 };
}

export function getPotGrossReturn(
  aaSplit?: AssetAllocationSplit,
  owner: 'primary' | 'partner' = 'primary',
  potType?: 'workplacePension' | 'sipp' | 'stocksAndSharesIsa' | 'cashIsa' | 'gia' | 'pension' | 'lisa' | 'cashSavings',
  phase: 'accumulation' | 'decumulation' = 'accumulation',
  fallbackReturn?: number
): number {
  if (aaSplit?.enabled) {
    const alloc = getPotAssetAllocation(aaSplit, owner, potType, phase);
    return calculateWeightedAssetReturn(alloc, aaSplit.assetClassReturns);
  }
  return fallbackReturn ?? (phase === 'decumulation' ? 4.5 : 6.5);
}
