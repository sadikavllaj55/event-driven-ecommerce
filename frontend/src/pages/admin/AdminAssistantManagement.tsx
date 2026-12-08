import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, Navigate } from 'react-router-dom';
import toast from 'react-hot-toast';
import { adminApi, type KnowledgeDocumentDetail, type PromptVariant } from '../../api/admin';
import { queryKeys } from '../../api/queryKeys';
import { useAuth } from '../../auth/AuthContext';
import { ROUTES } from '../../constants/routes';
import { useLocale } from '../../localization/LocaleContext';
import { getErrorMessage } from '../../utils/errors';

const initialMarkdown = `---
title: New knowledge document
lang: en
audience: all
updated_at: ${new Date().toISOString().slice(0, 10)}
source: Verified business source
---

## Overview

Add verified facts here.
`;

export default function AdminAssistantManagement() {
  const { user } = useAuth();
  const { t } = useLocale();
  const queryClient = useQueryClient();
  const [name, setName] = useState('');
  const [instructions, setInstructions] = useState('');
  const [trafficDraft, setTrafficDraft] = useState<Record<string, string>>({});
  const [selectedSlug, setSelectedSlug] = useState<string>();
  const [documentSlug, setDocumentSlug] = useState('');
  const [markdownDraft, setMarkdownDraft] = useState<{ slug: string | null; value: string } | undefined>({ slug: null, value: initialMarkdown });

  const promptsQuery = useQuery({
    queryKey: queryKeys.adminPromptVariants(user?.sub),
    queryFn: adminApi.listPromptVariants,
    enabled: user?.role === 'admin',
  });
  const documentsQuery = useQuery({
    queryKey: queryKeys.adminKnowledgeDocuments(user?.sub),
    queryFn: adminApi.listKnowledgeDocuments,
    enabled: user?.role === 'admin',
  });
  const documentQuery = useQuery({
    queryKey: queryKeys.adminKnowledgeDocument(user?.sub, selectedSlug),
    queryFn: () => adminApi.getKnowledgeDocument(selectedSlug!),
    enabled: user?.role === 'admin' && Boolean(selectedSlug),
  });

  const refreshPrompts = async () => {
    await queryClient.invalidateQueries({ queryKey: queryKeys.adminPromptVariants(user?.sub) });
  };
  const refreshDocuments = async (slug?: string) => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: queryKeys.adminKnowledgeDocuments(user?.sub) }),
      slug ? queryClient.invalidateQueries({ queryKey: queryKeys.adminKnowledgeDocument(user?.sub, slug) }) : Promise.resolve(),
    ]);
  };
  const loadMarkdownFile = async (file: File) => {
    if (!file.name.toLowerCase().endsWith('.md')) {
      toast.error(t('Choose a Markdown .md file'));
      return;
    }
    if (file.size > 60_000) {
      toast.error(t('Markdown file must be 60 KB or smaller'));
      return;
    }
    try {
      const value = await file.text();
      setMarkdownDraft({ slug: selectedSlug ?? null, value });
      if (!selectedSlug) {
        const fileSlug = file.name
          .replace(/\.md$/i, '')
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/^-+|-+$/g, '')
          .slice(0, 80)
          .replace(/-+$/g, '');
        setDocumentSlug((current) => current.trim() || fileSlug);
      }
      toast.success(t('Markdown file loaded into draft'));
    } catch (err) {
      toast.error(t(getErrorMessage(err, t('Could not read Markdown file'))));
    }
  };

  const createVariant = useMutation({
    mutationFn: () => adminApi.createPromptVariant(name, instructions),
    onSuccess: async (created) => {
      setName('');
      setInstructions('');
      await refreshPrompts();
      toast.success(`${created.name}@v${created.version} ${t('saved as a new version')}`);
    },
    onError: (err) => toast.error(t(getErrorMessage(err, t('Could not save prompt variant')))),
  });
  const saveTraffic = useMutation({
    mutationFn: (allocations: Array<{ id: string; trafficPercent: number }>) => adminApi.setPromptTraffic(allocations),
    onSuccess: async (_result, savedAllocations) => {
      setTrafficDraft(Object.fromEntries(savedAllocations.map((allocation) => [allocation.id, String(allocation.trafficPercent)])));
      await refreshPrompts();
      toast.success(t('Prompt traffic allocation saved'));
    },
    onError: (err) => toast.error(t(getErrorMessage(err, t('Could not save prompt traffic allocation')))),
  });
  const saveDocument = useMutation({
    mutationFn: () => adminApi.saveKnowledgeDocument(documentSlug, markdown),
    onSuccess: async (document) => {
      setSelectedSlug(document.slug);
      setDocumentSlug(document.slug);
      setMarkdownDraft({ slug: document.slug, value: document.markdown });
      queryClient.setQueryData(queryKeys.adminKnowledgeDocument(user?.sub, document.slug), document);
      await refreshDocuments(document.slug);
      toast.success(t('Knowledge document indexed'));
    },
    onError: (err) => toast.error(t(getErrorMessage(err, t('Could not save knowledge document')))),
  });
  const toggleDocument = useMutation({
    mutationFn: ({ slug, enabled }: { slug: string; enabled: boolean }) => adminApi.setKnowledgeDocumentEnabled(slug, enabled),
    onSuccess: async (_result, variables) => {
      await refreshDocuments(variables.slug);
      toast.success(t(variables.enabled ? 'Knowledge document enabled' : 'Knowledge document disabled'));
    },
    onError: (err) => toast.error(t(getErrorMessage(err, t('Could not update knowledge document')))),
  });

  const variants = promptsQuery.data ?? [];
  const selectedDocument: KnowledgeDocumentDetail | undefined = documentQuery.data;
  const markdown = markdownDraft?.slug === (selectedSlug ?? null) ? markdownDraft.value : selectedDocument?.markdown ?? '';
  const totalTraffic = variants.reduce((sum, variant) => sum + (Number(trafficDraft[variant.id] ?? variant.trafficPercent) || 0), 0);
  const allocations = variants.map((variant) => ({
    id: variant.id,
    trafficPercent: Number(trafficDraft[variant.id] ?? variant.trafficPercent) || 0,
  }));

  if (user?.role !== 'admin') return <Navigate to={ROUTES.home} replace />;

  return (
    <div className="w-full min-w-0">
      <div className="mb-6 flex flex-wrap items-center gap-3">
        <Link to={ROUTES.adminDashboard} className="text-teal-600 hover:underline text-sm">
          ← {t('Dashboard')}
        </Link>
        <h1 className="text-xl font-bold text-gray-900 sm:text-2xl">{t('Prompt & KB management')}</h1>
      </div>

      <section id="prompt-variants" className="mb-10 scroll-mt-6">
        <h2 className="mb-2 text-lg font-semibold text-gray-800">{t('Prompt variants')}</h2>
        <p className="mb-4 text-sm text-gray-600">{t('Traffic splits are assigned consistently by user. The built-in safety and privacy rules are not editable.')}</p>
        {promptsQuery.isLoading && <p className="text-gray-500">{t('Loading prompt variants…')}</p>}
        {promptsQuery.isError && <p role="alert" className="text-red-700">{t(getErrorMessage(promptsQuery.error, t('Could not load prompt variants')))}</p>}
        {promptsQuery.data && (
          <>
            <div className="mb-4 space-y-3">
              {variants.map((variant) => (
                <PromptVariantCard
                  key={variant.id}
                  variant={variant}
                  traffic={trafficDraft[variant.id] ?? '0'}
                  onTrafficChange={(value) => setTrafficDraft((current) => ({ ...current, [variant.id]: value }))}
                  t={t}
                />
              ))}
            </div>
            <div className="mb-6 flex flex-wrap items-center gap-3">
              <span className={`text-sm ${totalTraffic === 100 ? 'text-green-700' : 'text-amber-700'}`}>
                {t('Total traffic')}: {totalTraffic}%
              </span>
              <button
                type="button"
                disabled={totalTraffic !== 100 || saveTraffic.isPending}
                onClick={() => saveTraffic.mutate(allocations)}
                className="rounded-lg bg-teal-600 px-4 py-2 text-sm font-medium text-white hover:bg-teal-700 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {saveTraffic.isPending ? t('Saving…') : t('Save traffic allocation')}
              </button>
              <button
                type="button"
                disabled={saveTraffic.isPending}
                onClick={() => saveTraffic.mutate([])}
                className="rounded-lg border border-gray-300 bg-white px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50"
              >
                {t('Pause experiment')}
              </button>
            </div>
          </>
        )}

        <form
          className="rounded-xl border border-gray-200 bg-white p-4 sm:p-5"
          onSubmit={(event) => {
            event.preventDefault();
            createVariant.mutate();
          }}
        >
          <h3 className="mb-3 font-semibold text-gray-800">{t('Create a prompt variant or version')}</h3>
          <div className="grid gap-3 sm:grid-cols-[minmax(12rem,0.6fr)_minmax(0,1.4fr)]">
            <label className="text-sm text-gray-700">
              {t('Variant name')}
              <input
                required
                maxLength={40}
                pattern="[A-Za-z0-9][A-Za-z0-9_-]*"
                value={name}
                onChange={(event) => setName(event.target.value)}
                className="mt-1 w-full rounded border border-gray-300 px-3 py-2"
                placeholder="concise-style"
              />
            </label>
            <label className="text-sm text-gray-700">
              {t('Additional style and structure guidance')}
              <textarea
                required
                maxLength={6000}
                rows={4}
                value={instructions}
                onChange={(event) => setInstructions(event.target.value)}
                className="mt-1 w-full rounded border border-gray-300 px-3 py-2"
              />
            </label>
          </div>
          <button
            type="submit"
            disabled={createVariant.isPending || !name.trim() || !instructions.trim()}
            className="mt-3 rounded-lg bg-teal-600 px-4 py-2 text-sm font-medium text-white hover:bg-teal-700 disabled:opacity-50"
          >
            {createVariant.isPending ? t('Saving…') : t('Save as new version')}
          </button>
        </form>
      </section>

      <section id="knowledge-documents" className="scroll-mt-6">
        <h2 className="mb-2 text-lg font-semibold text-gray-800">{t('Knowledge documents')}</h2>
        <p className="mb-4 text-sm text-gray-600">{t('Only add verified business facts. Saving validates and re-indexes the Markdown document.')}</p>
        {documentsQuery.isLoading && <p className="text-gray-500">{t('Loading knowledge documents…')}</p>}
        {documentsQuery.isError && <p role="alert" className="text-red-700">{t(getErrorMessage(documentsQuery.error, t('Could not load knowledge documents')))}</p>}

        <div className="grid min-w-0 gap-4 lg:grid-cols-[minmax(14rem,0.65fr)_minmax(0,1.35fr)]">
          <aside className="min-w-0 rounded-xl border border-gray-200 bg-white p-3">
            <button
              type="button"
              onClick={() => {
                setSelectedSlug(undefined);
                setDocumentSlug('');
                setMarkdownDraft({ slug: null, value: initialMarkdown });
              }}
              className="mb-3 w-full rounded-lg bg-teal-600 px-3 py-2 text-sm font-medium text-white hover:bg-teal-700"
            >
              + {t('New document')}
            </button>
            <ul className="space-y-1">
              {(documentsQuery.data ?? []).map((document) => (
                <li key={document.slug}>
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedSlug(document.slug);
                      setDocumentSlug(document.slug);
                      setMarkdownDraft(undefined);
                    }}
                    className={`w-full rounded-lg px-3 py-2 text-left text-sm ${selectedSlug === document.slug ? 'bg-teal-50 text-teal-800' : 'text-gray-700 hover:bg-gray-50'}`}
                  >
                    <span className="block truncate font-medium">{document.title}</span>
                    <span className="block text-xs text-gray-500">{document.slug} · v{document.version} · {document.chunk_count} {t('chunks')}</span>
                    {!document.enabled && <span className="text-xs text-amber-700">{t('Disabled')}</span>}
                  </button>
                </li>
              ))}
            </ul>
          </aside>

          <div className="min-w-0 rounded-xl border border-gray-200 bg-white p-4 sm:p-5">
            <label className="mb-3 block text-sm text-gray-700">
              {t('Document slug')}
              <input
                required
                maxLength={80}
                pattern="[a-z0-9]+(-[a-z0-9]+)*"
                value={documentSlug}
                onChange={(event) => setDocumentSlug(event.target.value)}
                disabled={Boolean(selectedDocument)}
                className="mt-1 w-full rounded border border-gray-300 px-3 py-2 disabled:bg-gray-50"
                placeholder="buyer-shipping-guide"
              />
            </label>
            <div className="mb-3 text-sm text-gray-700">
              <label htmlFor="knowledge-markdown-file">{t('Upload Markdown file (.md, max 60 KB)')}</label>
              <input
                id="knowledge-markdown-file"
                type="file"
                accept=".md,text/markdown"
                onChange={(event) => {
                  const file = event.currentTarget.files?.[0];
                  event.currentTarget.value = '';
                  if (file) void loadMarkdownFile(file);
                }}
                className="mt-1 block w-full text-sm text-gray-600 file:mr-3 file:rounded-md file:border-0 file:bg-gray-100 file:px-3 file:py-2 file:text-sm file:font-medium file:text-gray-700 hover:file:bg-gray-200"
              />
            </div>
            <label className="block text-sm text-gray-700">
              {t('Markdown with required front matter')}
              <textarea
                required
                maxLength={60_000}
                rows={18}
                value={markdown}
                onChange={(event) => setMarkdownDraft({ slug: selectedSlug ?? null, value: event.target.value })}
                className="mt-1 w-full rounded border border-gray-300 px-3 py-2 font-mono text-xs"
              />
            </label>
            {documentQuery.isError && <p role="alert" className="mt-2 text-sm text-red-700">{t(getErrorMessage(documentQuery.error, t('Could not load knowledge document')))}</p>}
            <div className="mt-3 flex flex-wrap gap-3">
              <button
                type="button"
                disabled={saveDocument.isPending || !documentSlug.trim() || !markdown.trim()}
                onClick={() => saveDocument.mutate()}
                className="rounded-lg bg-teal-600 px-4 py-2 text-sm font-medium text-white hover:bg-teal-700 disabled:opacity-50"
              >
                {saveDocument.isPending ? t('Indexing…') : t('Validate and index')}
              </button>
              {selectedDocument && (
                <button
                  type="button"
                  disabled={toggleDocument.isPending}
                  onClick={() => toggleDocument.mutate({ slug: selectedDocument.slug, enabled: !selectedDocument.enabled })}
                  className="rounded-lg border border-gray-300 bg-white px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50"
                >
                  {selectedDocument.enabled ? t('Disable document') : t('Enable document')}
                </button>
              )}
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}

function PromptVariantCard({
  variant,
  traffic,
  onTrafficChange,
  t,
}: {
  variant: PromptVariant;
  traffic: string;
  onTrafficChange: (value: string) => void;
  t: (key: string) => string;
}) {
  return (
    <article className="rounded-xl border border-gray-200 bg-white p-4">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0 flex-1">
          <h3 className="font-semibold text-gray-800">{variant.name}@v{variant.version}</h3>
          <p className="mt-1 whitespace-pre-wrap text-sm text-gray-600">
            {variant.name === 'baseline' ? t('Built-in prompt; its safety rules remain fixed.') : variant.instructions}
          </p>
        </div>
        <label className="w-28 shrink-0 text-sm text-gray-700">
          {t('Traffic %')}
          <input
            type="number"
            min={0}
            max={100}
            step={1}
            value={traffic}
            onChange={(event) => onTrafficChange(event.target.value)}
            className="mt-1 w-full rounded border border-gray-300 px-2 py-2"
          />
        </label>
      </div>
      <p className="mt-3 text-xs text-gray-500">
        {t('Responses')}: {variant.messages} · {t('Answered')}: {variant.answered} · {t('Handed off')}: {variant.handoffs} · 👍 {variant.positiveRatings} / 👎 {variant.negativeRatings}
      </p>
    </article>
  );
}
