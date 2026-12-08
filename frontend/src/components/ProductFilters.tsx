import { useState, type FormEvent } from 'react';
import {
  Field,
  Label,
  Listbox,
  ListboxButton,
  ListboxOption,
  ListboxOptions,
} from '@headlessui/react';
import { CONDITIONS } from '../constants/product';
import { useLocale } from '../localization/LocaleContext';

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
  const { t } = useLocale();
  const [filters, setFilters] = useState(emptyFilters);
  const selectedCondition = CONDITIONS.find(({ value }) => value === filters.condition);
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
      aria-label={t('Product filters')}
      onSubmit={handleSubmit}
      className="mt-4 border-t border-[var(--market-border)] pt-4"
    >
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-[1fr_1fr_1.2fr_auto_auto] lg:items-end">
        <label className="text-xs font-medium text-gray-600">
          {t('Minimum price')}
          <div className="mt-1 flex min-h-11 items-center gap-2 rounded-xl border border-[var(--market-border)] bg-white px-3 text-sm text-gray-500 focus-within:ring-4 focus-within:ring-[var(--market-primary)]/10">
            <span aria-hidden="true">&euro;</span>
            <input
              aria-label={t('Minimum price')}
              type="number"
              min="0"
              step="0.01"
              inputMode="decimal"
              value={filters.minPrice}
              onChange={(event) => setFilters({ ...filters, minPrice: event.target.value })}
              className="w-full bg-transparent text-[var(--market-ink)] outline-none"
              placeholder={t('Any')}
            />
          </div>
        </label>
        <label className="text-xs font-medium text-gray-600">
          {t('Maximum price')}
          <div className="mt-1 flex min-h-11 items-center gap-2 rounded-xl border border-[var(--market-border)] bg-white px-3 text-sm text-gray-500 focus-within:ring-4 focus-within:ring-[var(--market-primary)]/10">
            <span aria-hidden="true">&euro;</span>
            <input
              aria-label={t('Maximum price')}
              type="number"
              min="0"
              step="0.01"
              inputMode="decimal"
              value={filters.maxPrice}
              onChange={(event) => setFilters({ ...filters, maxPrice: event.target.value })}
              className="w-full bg-transparent text-[var(--market-ink)] outline-none"
              placeholder={t('Any')}
            />
          </div>
        </label>
        <Field className="min-w-0">
          <Label className="text-xs font-medium text-gray-600">{t('Condition')}</Label>
          <Listbox
            value={filters.condition}
            onChange={(condition) => setFilters({ ...filters, condition })}
          >
            {({ open }) => (
              <>
                <ListboxButton className="mt-1 flex min-h-11 w-full items-center justify-between gap-3 rounded-xl border border-[var(--market-border)] bg-white px-3 text-left text-sm font-medium text-[var(--market-ink)] transition-colors hover:border-[var(--market-primary)]/40 focus:outline-none focus-visible:border-[var(--market-primary)] focus-visible:ring-4 focus-visible:ring-[var(--market-primary)]/10">
                  <span className={`flex min-w-0 items-center gap-2 ${selectedCondition ? '' : 'text-gray-500'}`}>
                    {selectedCondition && (
                      <span aria-hidden="true" className="inline-flex h-5 w-5 shrink-0 items-center justify-center">
                        {selectedCondition.icon}
                      </span>
                    )}
                    <span className="truncate">{t(selectedCondition?.label ?? 'Any condition')}</span>
                  </span>
                  <span
                    aria-hidden="true"
                    className={`block h-2 w-2 translate-y-[-2px] rotate-45 border-b-2 border-r-2 border-gray-400 transition-transform duration-150 motion-reduce:transition-none ${open ? 'rotate-[225deg]' : ''}`}
                  />
                </ListboxButton>
                <ListboxOptions
                  anchor={{ to: 'bottom', gap: 6 }}
                  transition
                  className="z-50 w-[var(--button-width)] origin-top rounded-xl border border-[var(--market-border)] bg-white p-1.5 shadow-lg outline-none transition duration-150 ease-out data-[closed]:-translate-y-1 data-[closed]:scale-[.98] data-[closed]:opacity-0 motion-reduce:transition-none"
                >
                  {[{ value: '', label: 'Any condition', icon: '' }, ...CONDITIONS].map((option) => (
                    <ListboxOption
                      key={option.value || 'any'}
                      value={option.value}
                      className="group flex min-h-10 cursor-pointer select-none items-center justify-between gap-3 rounded-lg px-3 py-2 text-sm text-gray-700 outline-none data-[focus]:bg-[var(--market-primary-soft)] data-[focus]:text-[var(--market-ink)] data-[selected]:font-semibold data-[selected]:text-[var(--market-primary)]"
                    >
                      <span className="flex min-w-0 items-center gap-2">
                        {option.icon && (
                          <span aria-hidden="true" className="inline-flex h-5 w-5 shrink-0 items-center justify-center">
                            {option.icon}
                          </span>
                        )}
                        <span>{t(option.label)}</span>
                      </span>
                      <span aria-hidden="true" className="hidden text-[var(--market-primary)] group-data-[selected]:block">
                        ✓
                      </span>
                    </ListboxOption>
                  ))}
                </ListboxOptions>
              </>
            )}
          </Listbox>
        </Field>
        <button
          type="submit"
          disabled={hasInvalidRange}
          className="min-h-11 rounded-full bg-[var(--market-primary)] px-5 text-sm font-semibold text-white transition hover:bg-[var(--market-primary-hover)] disabled:cursor-not-allowed disabled:opacity-50"
        >
          {t('Apply filters')}
        </button>
        <button
          type="button"
          onClick={handleReset}
          className="min-h-11 rounded-full border border-[var(--market-border)] bg-white px-5 text-sm font-medium text-gray-600 transition hover:bg-[var(--market-page)]"
        >
          {t('Clear')}
        </button>
      </div>
      {hasInvalidRange && (
        <p role="alert" className="mt-2 text-sm text-red-700">
          {t('Enter valid prices and make sure the minimum does not exceed the maximum.')}
        </p>
      )}
    </form>
  );
}
