import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { productApi } from '../api/products';
import { profileApi } from '../api/profile';
import { queryKeys } from '../api/queryKeys';
import type { PagedProducts, ProductCardData } from '../types';
import Hero from '../components/Hero';
import CategoryNav from '../components/CategoryNav';
import DepartmentTabs from '../components/DepartmentTabs';
import { useDebounce } from '../hooks/useDebounce';
import { PRODUCTS_PER_PAGE } from '../constants/product';
import BrowseSearchBar, {
  type SearchMode,
} from '../components/BrowseSearchBar';
import MemberSearchResults from '../components/MemberSearchResults';
import CatalogueResults from '../components/CatalogueResults';
import ProductFilters, {
  type ProductFilterValues,
} from '../components/ProductFilters';
import { useLocale } from '../localization/LocaleContext';

type ProductSort = 'newest' | 'cheapest' | 'most_expensive';
const productSortOptions: ProductSort[] = ['newest', 'cheapest', 'most_expensive'];

type ProductResults = Omit<PagedProducts, 'products'> & {
  products: ProductCardData[];
};

export default function ProductsPage() {
  const { t } = useLocale();
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState('');
  const [searchMode, setSearchMode] = useState<SearchMode>('Catalogue');
  const [category, setCategory] = useState<string | null>(null);
  const [department, setDepartment] = useState<string | null>(null);
  const [sort, setSort] = useState<ProductSort>('newest');
  const [filters, setFilters] = useState<ProductFilterValues>({
    minPrice: '',
    maxPrice: '',
    condition: '',
  });
  const debouncedSearch = useDebounce(search, 400);
  const searchingMembers = searchMode === 'Members';
  const memberSearch = debouncedSearch.trim();
  const membersQuery = useQuery({
    queryKey: ['members', memberSearch],
    queryFn: () => profileApi.search(memberSearch),
    enabled: searchingMembers && memberSearch !== '',
  });

  const hasPriceFilter = filters.minPrice !== '' || filters.maxPrice !== '';
  const isFiltering =
    debouncedSearch.trim() !== '' ||
    category !== null ||
    department !== null ||
    hasPriceFilter ||
    filters.condition !== '';
  const useSearch = isFiltering || sort !== 'newest';

  const { data, isLoading, isError, isFetching } = useQuery<ProductResults>({
    enabled: !searchingMembers,
    queryKey: [
      ...queryKeys.products,
      { page, search: debouncedSearch, category, department, filters, sort },
    ],
    queryFn: async () => {
      if (useSearch) {
        const results = await productApi.search(
          debouncedSearch,
          category ?? undefined,
          department ?? undefined,
          {
            minPrice: filters.minPrice ? Math.round(Number(filters.minPrice) * 100) : undefined,
            maxPrice: filters.maxPrice ? Math.round(Number(filters.maxPrice) * 100) : undefined,
            condition: filters.condition || undefined,
            page,
            limit: PRODUCTS_PER_PAGE,
            sort,
          },
        );
        return {
          products: results.products,
          total: results.total,
          page: results.page,
          limit: results.limit,
        };
      }
      return productApi.list(page, PRODUCTS_PER_PAGE);
    },
  });

  const totalPages =
    data ? Math.ceil(data.total / PRODUCTS_PER_PAGE) : 1;

  return (
    <>
      <Hero />
      <div className="mx-auto max-w-6xl px-3 py-5 sm:px-5 sm:py-8">
        {!searchingMembers && (
          <section aria-label={t('Shop by department')} className="mb-7">
            <div className="mb-3 flex items-end justify-between gap-4">
              <div>
                <p className="text-xs font-semibold uppercase tracking-[0.14em] text-[var(--market-primary)]">
                  {t('Start exploring')}
                </p>
                <h2 className="mt-1 text-lg font-semibold tracking-tight text-[var(--market-ink)]">
                  {t('Shop by department')}
                </h2>
              </div>
            </div>
            <DepartmentTabs
              selected={department}
              onSelect={(d) => {
                setDepartment(d);
                setPage(1);
              }}
            />
          </section>
        )}

        <section className="mb-9 rounded-2xl border border-[var(--market-border)] bg-white p-4 shadow-sm sm:p-5">
          <div className="mb-3">
            <p className="text-xs font-semibold uppercase tracking-[0.14em] text-[var(--market-primary)]">
              {t('Your next favorite is out there')}
            </p>
          </div>
          <BrowseSearchBar
            mode={searchMode}
            search={search}
            onModeChange={(mode) => {
              setSearchMode(mode);
              setPage(1);
            }}
            onSearchChange={(value) => {
              setSearch(value);
              setPage(1);
            }}
          />
          {!searchingMembers && (
            <div className="mt-4 border-t border-[var(--market-border)] pt-4">
              <p className="mb-3 text-xs font-medium text-gray-500">
                {t('Explore categories')}
              </p>
              <CategoryNav
                selected={category}
                onSelect={(c) => {
                  setCategory(c);
                  setPage(1);
                }}
              />
            </div>
          )}
          {!searchingMembers && (
            <ProductFilters
              onApply={(nextFilters) => {
                setFilters(nextFilters);
                setPage(1);
              }}
              onReset={() => {
                setFilters({ minPrice: '', maxPrice: '', condition: '' });
                setPage(1);
              }}
            />
          )}
        </section>

        <div id="browse" className="mb-5 flex scroll-mt-24 flex-wrap items-end justify-between gap-2">
          <div>
            <p className="mb-1 text-xs font-semibold uppercase tracking-[0.14em] text-[var(--market-primary)]">
              {searchingMembers ? t('Community') : t('Thoughtfully re-loved')}
            </p>
            <h2 className="text-2xl font-semibold tracking-tight text-[var(--market-ink)] sm:text-3xl">
              {debouncedSearch
                ? t('Results for "{query}"', { query: debouncedSearch })
                : searchingMembers
                  ? t('Members')
                  : t('Browse items')}
            </h2>
          </div>
          {!searchingMembers && data?.total !== undefined && (
            <p className="pb-1 text-sm text-gray-500">
              {t(
                data.total === 1
                  ? '{count} piece to discover'
                  : '{count} pieces to discover',
                { count: data.total },
              )}
            </p>
          )}
        </div>

        {searchingMembers ? (
          <MemberSearchResults
            search={memberSearch}
            members={membersQuery.data}
            isLoading={membersQuery.isLoading}
            isError={membersQuery.isError}
            isFetching={membersQuery.isFetching}
          />
        ) : (
          <>
            <div className="mb-4 flex justify-end">
              <label className="flex items-center gap-2 text-sm text-gray-600">
                <span>{t('Sort by')}</span>
                <select
                  aria-label={t('Sort products')}
                  value={sort}
                  onChange={(event) => {
                    const nextSort = productSortOptions.find(
                      (option) => option === event.currentTarget.value,
                    );
                    if (nextSort) {
                      setSort(nextSort);
                      setPage(1);
                    }
                  }}
                  className="min-h-10 rounded-xl border border-[var(--market-border)] bg-white px-3 text-sm font-medium text-[var(--market-ink)] focus:outline-none focus:ring-4 focus:ring-[var(--market-primary)]/10"
                >
                  <option value="newest">{t('Newest')}</option>
                  <option value="cheapest">{t('Cheapest')}</option>
                  <option value="most_expensive">{t('Most expensive')}</option>
                </select>
              </label>
            </div>
            <CatalogueResults
              products={data?.products}
              isLoading={isLoading}
              isError={isError}
              isFetching={isFetching}
              page={page}
              totalPages={totalPages}
              showPagination={!!data && totalPages > 1}
              onPrevious={() => setPage((current) => Math.max(1, current - 1))}
              onNext={() => setPage((current) => Math.min(totalPages, current + 1))}
            />
          </>
        )}
      </div>
    </>
  );
}
