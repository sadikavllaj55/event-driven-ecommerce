import { useState, type FormEvent } from 'react';
import { CONDITIONS } from '../constants/product';

export interface ProductFilterValues {
  minPrice: string;
  maxPrice: string;
  condition: string;
}

interface Props {
  onApply: (filters: ProductFilterValues) => void;
  onReset: () => void;
}

const emptyFilters: ProductFilterValues = {
  minPrice: '',
  maxPrice: '',
  condition: '',
};

export default function ProductFilters({ onApply, onReset }: Props) {
  const [filters, setFilters] = useState(emptyFilters);
  const min = filters.minPrice === '' ? undefined : Number(filters.minPrice);
  const max = filters.maxPrice === '' ? undefined : Number(filters.maxPrice);
  const hasInvalidRange =
    (min !== undefined && (!Number.isFinite(min) || min < 0)) ||
    (max !== undefined && (!Number.isFinite(max) || max < 0)) ||
    (min !== undefined && max !== undefined && min > max);

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!hasInvalidRange) onApply(filters);
  }

  function handleReset() {
    setFilters(emptyFilters);
    onReset();
  }

  return (
    <form
      aria-label="Product filters"
      onSubmit={handleSubmit}
      className="mt-4 border-t border-[var(--market-border)] pt-4"
    >
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-[1fr_1fr_1.2fr_auto_auto] lg:items-end">
        <label className="text-xs font-medium text-gray-600">
          Minimum price
          <div className="mt-1 flex min-h-11 items-center gap-2 rounded-xl border border-[var(--market-border)] bg-white px-3 text-sm text-gray-500 focus-within:ring-4 focus-within:ring-[var(--market-primary)]/10">
            <span aria-hidden="true">&euro;</span>
            <input
              aria-label="Minimum price"
              type="number"
              min="0"
              step="0.01"
              inputMode="decimal"
              value={filters.minPrice}
              onChange={(event) => setFilters({ ...filters, minPrice: event.target.value })}
              className="w-full bg-transparent text-[var(--market-ink)] outline-none"
              placeholder="Any"
            />
          </div>
        </label>
        <label className="text-xs font-medium text-gray-600">
          Maximum price
          <div className="mt-1 flex min-h-11 items-center gap-2 rounded-xl border border-[var(--market-border)] bg-white px-3 text-sm text-gray-500 focus-within:ring-4 focus-within:ring-[var(--market-primary)]/10">
            <span aria-hidden="true">&euro;</span>
            <input
              aria-label="Maximum price"
              type="number"
              min="0"
              step="0.01"
              inputMode="decimal"
              value={filters.maxPrice}
              onChange={(event) => setFilters({ ...filters, maxPrice: event.target.value })}
              className="w-full bg-transparent text-[var(--market-ink)] outline-none"
              placeholder="Any"
            />
          </div>
        </label>
        <label className="text-xs font-medium text-gray-600">
          Condition
          <select
            aria-label="Condition"
            value={filters.condition}
            onChange={(event) => setFilters({ ...filters, condition: event.target.value })}
            className="mt-1 min-h-11 w-full rounded-xl border border-[var(--market-border)] bg-white px-3 text-sm text-[var(--market-ink)] focus:outline-none focus:ring-4 focus:ring-[var(--market-primary)]/10"
          >
            <option value="">Any condition</option>
            {CONDITIONS.map(({ value, label }) => (
              <option key={value} value={value}>{label}</option>
            ))}
          </select>
        </label>
        <button
          type="submit"
          disabled={hasInvalidRange}
          className="min-h-11 rounded-full bg-[var(--market-primary)] px-5 text-sm font-semibold text-white transition hover:bg-[var(--market-primary-hover)] disabled:cursor-not-allowed disabled:opacity-50"
        >
          Apply filters
        </button>
        <button
          type="button"
          onClick={handleReset}
          className="min-h-11 rounded-full border border-[var(--market-border)] bg-white px-5 text-sm font-medium text-gray-600 transition hover:bg-[var(--market-page)]"
        >
          Clear
        </button>
      </div>
      {hasInvalidRange && (
        <p role="alert" className="mt-2 text-sm text-red-700">
          Enter valid prices and make sure the minimum does not exceed the maximum.
        </p>
      )}
    </form>
  );
}
