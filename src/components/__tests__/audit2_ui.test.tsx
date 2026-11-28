import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import { DEFAULT_PROFILE, DEFAULT_POTS } from '../../utils/defaultData';
import { UserProfile, YearProjection, PlannerScenario } from '../../types';
import { computeCashFlowSankeyData } from '../../utils/sankeyEngine';
import { JsonImportModal } from '../JsonImportModal';
import { RetirementTargetInput } from '../RetirementTargetInput';
import { MacroSettingsCard } from '../MacroSettingsCard';
import { IhtEstatePlanningCard } from '../IhtEstatePlanningCard';
import { TaxOptimizerCard } from '../TaxOptimizerCard';
import { HealthyLifeExpectancyCard } from '../HealthyLifeExpectancyCard';
import { SpendingPhasesCard } from '../SpendingPhasesCard';
import { ProfileInputs } from '../ProfileInputs';
import { Header } from '../Header';
import { ALL_GUIDE_OPTIONS } from '../DocumentationModal';
import { CrystallisationTrancheManager } from '../CrystallisationTrancheManager';
import { calculateUKTax } from '../../utils/ukTaxEngine';

class MockResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}
window.ResizeObserver = MockResizeObserver;

describe('Audit 2 UI & Sankey Regression Tests', () => {
  describe('CRIT-02: JsonImportModal undefined name guard', () => {
    it('renders without crashing when an imported scenario has undefined name', () => {
      const importedWithoutName = [
        {
          id: 'imp-1',
          name: undefined as any,
          profile: DEFAULT_PROFILE,
          pots: DEFAULT_POTS,
        },
      ] as PlannerScenario[];
      const currentScenarios: PlannerScenario[] = [
        {
          id: 'cur-1',
          name: 'My Plan',
          profile: DEFAULT_PROFILE,
          pots: DEFAULT_POTS,
          updatedAt: new Date().toISOString(),
        },
      ];

      expect(() =>
        render(
          <JsonImportModal
            isOpen={true}
            onClose={vi.fn()}
            importedScenarios={importedWithoutName}
            currentScenarios={currentScenarios}
            onImport={vi.fn()}
          />
        )
      ).not.toThrow();
    });
  });

  describe('CRIT-13 & H13: Sankey conservation, PCLS reinvestment, and downsizing', () => {
    it('conserves gross_hub inflows == outflows across salary_sacrifice, net_pay, and relief_at_source', () => {
      const schemes: Array<'salary_sacrifice' | 'net_pay' | 'relief_at_source'> = [
        'salary_sacrifice',
        'net_pay',
        'relief_at_source',
      ];

      for (const scheme of schemes) {
        const profile: UserProfile = {
          ...DEFAULT_PROFILE,
          isCouplePlanning: false,
          currentAge: 40,
          targetRetirementAge: 65,
          grossAnnualSalary: 60000,
          pensionContributionMethod: scheme,
        };
        const projections: YearProjection[] = [
          {
            year: 2026,
            age: 40,
            isRetired: false,
            pensionPot: 50000,
            isaPot: 20000,
            cashGiaPot: 10000,
            totalPot: 80000,
            estimatedPotGrowth: 0,
            annualContributionTotal: 0,
            annualTaxReliefTotal: 0,
            statePensionReceived: 0,
            pensionDrawdown: 0,
            annuityIncomeReceived: 0,
          } as YearProjection,
        ];

        const data = computeCashFlowSankeyData(profile, DEFAULT_POTS, projections, 40, 'combined');
        expect(data).not.toBeNull();
        const grossIn = data!.links
          .filter((l) => l.targetId === 'gross_hub')
          .reduce((s, l) => s + l.amount, 0);
        const grossOut = data!.links
          .filter((l) => l.sourceId === 'gross_hub')
          .reduce((s, l) => s + l.amount, 0);
        expect(Math.abs(grossIn - grossOut)).toBeLessThan(1.5);
      }
    });

    it('routes upfront PCLS directed to ISA into reinvested_surplus rather than discretionary spend', () => {
      const profile: UserProfile = {
        ...DEFAULT_PROFILE,
        isCouplePlanning: false,
        currentAge: 60,
        targetRetirementAge: 60,
        lumpSumTargetPot: 'stocks_and_shares_isa',
        targetRetirementIncomeAnnual: 30000,
      };
      const proj: YearProjection = {
        year: 2026,
        age: 60,
        isRetired: true,
        statePensionReceived: 0,
        dbPensionIncomeReceived: 0,
        annuityIncomeReceived: 0,
        pensionDrawdown: 130000,
        pensionDrawdownTaxable: 30000,
        pensionDrawdownTaxFree: 100000,
        pclsTaxFreeDrawnThisYear: 100000,
        isaDrawdown: 0,
        cashDrawdown: 0,
        totalTaxPaid: 3486,
        netRetirementIncome: 126514,
      } as YearProjection;

      const data = computeCashFlowSankeyData(profile, DEFAULT_POTS, [proj], 60, 'combined');
      expect(data).not.toBeNull();
      expect(data!.metrics.reinvestedExcess).toBeGreaterThanOrEqual(100000 - 1);
      expect(data!.metrics.discretionarySpend).toBeLessThan(15000);
    });

    it('preserves living spend during downsizing year and clamps excessive lifeEventsExpense', () => {
      const profile: UserProfile = {
        ...DEFAULT_PROFILE,
        isCouplePlanning: false,
        currentAge: 65,
        targetRetirementAge: 65,
        targetRetirementIncomeAnnual: 32000,
      };
      const proj: YearProjection = {
        year: 2026,
        age: 65,
        isRetired: true,
        statePensionReceived: 12548,
        pensionDrawdown: 20000,
        pensionDrawdownTaxable: 15000,
        pensionDrawdownTaxFree: 5000,
        isaDrawdown: 10000,
        cashDrawdown: 0,
        propertyDownsizeEquityReleased: 200000,
        totalTaxPaid: 3000,
        netRetirementIncome: 39548,
        lifeEventsExpense: 0,
      } as YearProjection;

      const data = computeCashFlowSankeyData(profile, DEFAULT_POTS, [proj], 65, 'combined');
      expect(data).not.toBeNull();
      expect(data!.metrics.essentialSpend).toBeGreaterThan(0);
      expect(data!.metrics.reinvestedExcess).toBe(200000);

      // Now test clamping of excessive lifeEventsExpense
      const projWithHugeExpense: YearProjection = {
        ...proj,
        propertyDownsizeEquityReleased: 0,
        lifeEventsExpense: 999999,
      };
      const data2 = computeCashFlowSankeyData(profile, DEFAULT_POTS, [projWithHugeExpense], 65, 'combined');
      const netHubOut = data2!.links
        .filter((l) => l.sourceId === 'net_spendable_hub')
        .reduce((s, l) => s + l.amount, 0);
      const netHubNode = data2!.nodes.find((n) => n.id === 'net_spendable_hub')!;
      expect(netHubOut).toBeLessThanOrEqual(netHubNode.amount + 1);
    });
  });

  describe('H12: Controlled numeric inputs do not write empty string or NaN', () => {
    it('RetirementTargetInput does not emit empty string or NaN on clear', () => {
      const onChange = vi.fn();
      render(
        <RetirementTargetInput
          id="test-retire"
          currentAge={40}
          targetAge={60}
          onChange={onChange}
        />
      );
      const input = document.getElementById('test-retire-age') as HTMLInputElement;
      fireEvent.change(input, { target: { value: '' } });
      expect(onChange).not.toHaveBeenCalled();

      fireEvent.blur(input, { target: { value: '' } });
      expect(onChange).toHaveBeenCalledWith(41, expect.any(String), 'age');
    });

    it('MacroSettingsCard does not write empty string into assetClassReturns on clear', () => {
      const onChange = vi.fn();
      const profile: UserProfile = {
        ...DEFAULT_PROFILE,
        assetAllocationSplit: {
          enabled: true,
          accumulation: { equity: 80, bond: 15, cash: 5 },
          decumulation: { equity: 50, bond: 40, cash: 10 },
          assetClassReturns: { equityReturn: 7.5, bondReturn: 4.0, cashReturn: 2.5 },
        },
      };
      const { container } = render(<MacroSettingsCard profile={profile} onChange={onChange} />);
      const equityInput = Array.from(container.querySelectorAll('input[type="number"]')).find(
        (el) => (el as HTMLInputElement).value === '7.5'
      ) as HTMLInputElement;
      expect(equityInput).toBeTruthy();

      fireEvent.change(equityInput, { target: { value: '' } });
      expect(onChange).not.toHaveBeenCalled();

      fireEvent.blur(equityInput, { target: { value: '' } });
      expect(onChange).toHaveBeenCalledWith(
        expect.objectContaining({
          assetAllocationSplit: expect.objectContaining({
            assetClassReturns: expect.objectContaining({ equityReturn: 0 }),
          }),
        })
      );
    });
  });

  describe('H14: IhtEstatePlanningCard downsizing & currentAge > 80 fallback', () => {
    it('uses downsized home value at age >= downsizeAge and falls back to earliest projection when currentAge > 80', () => {
      const profile: UserProfile = {
        ...DEFAULT_PROFILE,
        isCouplePlanning: false,
        currentAge: 85,
        targetRetirementAge: 85,
        ihtSettings: {
          primaryResidenceValue: 1000000,
          annualPropertyGrowthPercent: 0,
          otherTaxableAssets: 0,
          includePensionsInEstate: false,
          passMainResidenceToDescendants: true,
          annualGiftingStrategy: 0,
          nonPensionBeneficiary: 'descendants',
        },
        propertyDownsizePlan: {
          enabled: true,
          currentPropertyValue: 1000000,
          expectedAnnualGrowthRate: 0,
          downsizeAge: 80,
          targetNewPropertyCostToday: 300000,
          sellingCostsPercent: 0,
          stampDutySecondHomeSurcharge: false,
          destinationPot: 'isa',
        },
      };

      const projections: YearProjection[] = [
        { age: 85, year: 2026, isRetired: true, pensionPot: 0, isaPot: 100000, cashGiaPot: 0, totalPot: 100000 } as YearProjection,
        { age: 90, year: 2031, isRetired: true, pensionPot: 0, isaPot: 200000, cashGiaPot: 0, totalPot: 200000 } as YearProjection,
        { age: 100, year: 2041, isRetired: true, pensionPot: 0, isaPot: 999000, cashGiaPot: 0, totalPot: 999000 } as YearProjection,
      ];

      const { container } = render(
        <IhtEstatePlanningCard profile={profile} projections={projections} onChange={vi.fn()} />
      );
      // Downsized home £300k (NOT £1,000,000) and Age 80 column uses earliest pot £100k (NOT Age 100 £999k)
      expect(container.textContent).not.toContain('£1,000,000');
      expect(container.textContent).toContain('£300,000');
      expect(container.textContent).toContain('£100,000');
    });
  });

  describe('Medium UI Fixes', () => {
    it('TaxOptimizerCard does not render NaN% when isaAllowanceLimit is 0', () => {
      const profile: UserProfile = {
        ...DEFAULT_PROFILE,
        customTaxBands: {
          ...DEFAULT_PROFILE.customTaxBands!,
          enabled: true,
          isaAnnualAllowance: 0,
        },
      };
      const taxRes = {
        ...calculateUKTax(profile, DEFAULT_POTS),
        isaAllowanceLimit: 0,
        isaAllowanceUsed: 0,
      };
      const { container } = render(
        <TaxOptimizerCard
          profile={profile}
          pots={DEFAULT_POTS}
          primaryTaxResult={taxRes}
          onChange={vi.fn()}
        />
      );
      expect(container.textContent).not.toContain('NaN');
    });

    it('HealthyLifeExpectancyCard avoids NaN% when currentAge >= 90 and syncs profile changes', () => {
      const oldProfile: UserProfile = { ...DEFAULT_PROFILE, currentAge: 90, targetRetirementAge: 90 };
      const { container, rerender } = render(<HealthyLifeExpectancyCard profile={oldProfile} />);
      expect(container.innerHTML).not.toContain('NaN%');

      const youngerProfile: UserProfile = { ...DEFAULT_PROFILE, currentAge: 55, targetRetirementAge: 60 };
      rerender(<HealthyLifeExpectancyCard profile={youngerProfile} />);
      expect(container.textContent).toContain('Age 60');
    });

    it('SpendingPhasesCard does not mutate input SpendingAgeRange objects in place', () => {
      const range1 = { id: 'r1', name: 'Go-Go', startAge: 60, endAge: 70, annualTargetIncome: 40000 };
      const range2 = { id: 'r2', name: 'Slow-Go', startAge: 71, endAge: undefined, annualTargetIncome: 30000 };
      Object.freeze(range1);
      Object.freeze(range2);

      const profile: UserProfile = {
        ...DEFAULT_PROFILE,
        targetRetirementAge: 60,
        spendingPhases: {
          enabled: true,
          customRanges: [range1, range2],
        },
      };
      const onChange = vi.fn();
      render(<SpendingPhasesCard profile={profile} onChange={onChange} />);

      const addBtn = screen.getByText(/Add Custom Spending Age Range/i).closest('button')!;
      expect(() => fireEvent.click(addBtn)).not.toThrow();
      expect(onChange).toHaveBeenCalled();
    });

    it('ProfileInputs shows Projection Horizon selector in Single mode', () => {
      const singleProfile: UserProfile = {
        ...DEFAULT_PROFILE,
        isCouplePlanning: false,
      };
      render(
        <ProfileInputs
          profile={singleProfile}
          onChange={vi.fn()}
        />
      );
      expect(screen.getByLabelText(/Projection Horizon/i)).toBeInTheDocument();
    });

    it('Header displays active pot count instead of 0 for InvestmentPots object', () => {
      const scenarios: PlannerScenario[] = [
        {
          id: 'p1',
          name: 'Test Plan',
          profile: { ...DEFAULT_PROFILE, isCouplePlanning: false },
          pots: {
            ...DEFAULT_POTS,
            workplacePensionBalance: 100000,
            sippBalance: 50000,
            stocksAndSharesIsaBalance: 25000,
            cashIsaBalance: 0,
            lisaBalance: 0,
            giaBalance: 0,
            cashSavingsBalance: 0,
          },
          updatedAt: new Date().toISOString(),
        },
      ];
      render(<Header scenarios={scenarios} activeScenarioId="p1" />);
      // Open plan switcher dropdown
      const trigger = screen.getByText('Test Plan').closest('button')!;
      fireEvent.click(trigger);
      expect(screen.getByText(/Pots:\s*3/i)).toBeInTheDocument();
    });

    it('DocumentationModal ALL_GUIDE_OPTIONS includes studio_guide', () => {
      expect(ALL_GUIDE_OPTIONS.some((opt) => opt.id === 'studio_guide')).toBe(true);
    });

    it('CrystallisationTrancheManager subtracts dbLumpSum and divides Max LSA by recurring years', () => {
      const onTranchesChange = vi.fn();
      render(
        <CrystallisationTrancheManager
          mode="phased_tranches"
          onModeChange={vi.fn()}
          tranches={[
            {
              id: 't1',
              name: 'Recurring',
              owner: 'primary',
              age: 60,
              endAge: 64, // 5 years
              frequency: 'recurring',
              amount: 50000,
              pclsPercent: 25,
              targetPot: 'stocks_and_shares_isa',
              enabled: true,
            },
          ]}
          onTranchesChange={onTranchesChange}
          owner="primary"
          lsaLimit={268275}
          dbLumpSum={68275} // effectiveLsaLimitForDc = 200,000
          pensionAccessAge={57}
          referencePensionPot={1000000}
        />
      );
      // Expand tranche to reveal Max DC LSA button
      fireEvent.click(screen.getByTitle('Edit Tranche Details'));
      const maxLsaBtn = screen.getByText(/Max DC LSA/i).closest('button')!;
      fireEvent.click(maxLsaBtn);
      // 200,000 / (0.25 * 5 years) = 160,000 per year
      expect(onTranchesChange).toHaveBeenCalledWith([
        expect.objectContaining({ id: 't1', amount: 160000 }),
      ]);
    });
  });
});
