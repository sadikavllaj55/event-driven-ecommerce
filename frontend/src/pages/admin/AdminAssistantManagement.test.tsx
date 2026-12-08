import { fireEvent, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { afterEach, expect, it } from 'vitest';
import AdminAssistantManagement from './AdminAssistantManagement';
import { server } from '../../test/setup';
import { renderApp, tokenFor } from '../../test/helpers';

const base = 'http://localhost:8080';
const adminId = 'c0d36f56-c983-42a1-9c89-7851a58ff303';
const baselineId = '0e956e0d-f862-477d-99d8-a7eaa27c5531';
const markdown = `---
title: Account guide
lang: en
audience: all
updated_at: 2026-12-07
source: Verified account help
---

## Sign in

Use the email address linked to your account to sign in.
`;

afterEach(() => {
  localStorage.clear();
});

it('versions prompt variants, saves traffic splits, and re-indexes knowledge Markdown', async () => {
  const promptRows: Array<Record<string, unknown>> = [
    { id: baselineId, name: 'baseline', version: 1, instructions: '', trafficPercent: 100, messages: 10, answered: 8, handoffs: 2, positiveRatings: 4, negativeRatings: 1 },
  ];
  let newInstructions = '';
  let savedAllocations: unknown;
  let savedMarkdown = '';
  const document = {
    id: 'cb795ad1-dd57-481d-b1ab-f1b2ea98adf4',
    slug: 'account-guide',
    title: 'Account guide',
    source: 'Verified account help',
    lang: 'en',
    audience: 'all',
    url: null,
    version: 2,
    updated_at: '2026-12-07',
    ingested_at: '2026-12-07T10:00:00.000Z',
    enabled: true,
    chunk_count: 1,
  };
  server.use(
    http.get(`${base}/admin/assistant-prompts`, () => HttpResponse.json({ variants: promptRows })),
    http.post(`${base}/admin/assistant-prompts`, async ({ request }) => {
      const body = await request.json() as { name: string; instructions: string };
      newInstructions = body.instructions;
      promptRows.push({
        id: '318ae878-f1cd-43c5-9425-c220ccdfb084',
        name: body.name,
        version: 1,
        instructions: body.instructions,
        trafficPercent: 0,
        messages: 0,
        answered: 0,
        handoffs: 0,
        positiveRatings: 0,
        negativeRatings: 0,
      });
      return HttpResponse.json(promptRows[1], { status: 201 });
    }),
    http.put(`${base}/admin/assistant-prompts/traffic`, async ({ request }) => {
      savedAllocations = (await request.json() as { allocations: unknown }).allocations;
      return new HttpResponse(null, { status: 204 });
    }),
    http.get(`${base}/admin/knowledge-documents`, () => HttpResponse.json({ documents: [document] })),
    http.get(`${base}/admin/knowledge-documents/account-guide`, () => HttpResponse.json({ ...document, markdown })),
    http.put(`${base}/admin/knowledge-documents/account-guide`, async ({ request }) => {
      savedMarkdown = (await request.json() as { markdown: string }).markdown;
      return HttpResponse.json({ ...document, markdown: savedMarkdown });
    }),
  );
  localStorage.setItem('token', tokenFor(adminId, 'admin'));
  const { unmount, client } = renderApp(<AdminAssistantManagement />, '/admin/assistant-management');
  const user = userEvent.setup();

  expect(await screen.findByText('baseline@v1')).toBeInTheDocument();
  await user.type(screen.getByLabelText('Variant name'), 'friendly');
  await user.type(screen.getByLabelText('Additional style and structure guidance'), 'Use a warm, concise tone.');
  await user.click(screen.getByRole('button', { name: 'Save as new version' }));
  expect(await screen.findByText('friendly@v1')).toBeInTheDocument();
  expect(newInstructions).toBe('Use a warm, concise tone.');

  const trafficInputs = screen.getAllByLabelText('Traffic %');
  await user.clear(trafficInputs[0]);
  await user.type(trafficInputs[0], '50');
  await user.clear(trafficInputs[1]);
  await user.type(trafficInputs[1], '50');
  await user.click(screen.getByRole('button', { name: 'Save traffic allocation' }));
  await waitFor(() => expect(savedAllocations).toEqual([
    { id: baselineId, trafficPercent: 50 },
    { id: '318ae878-f1cd-43c5-9425-c220ccdfb084', trafficPercent: 50 },
  ]));

  await user.click(await screen.findByRole('button', { name: /Account guide/ }));
  const markdownInput = await screen.findByLabelText('Markdown with required front matter');
  await waitFor(() => expect(markdownInput).toHaveValue(markdown));
  const updatedMarkdown = markdown.replace('Use the email address', 'Sign in with the email address');
  fireEvent.change(markdownInput, { target: { value: updatedMarkdown } });
  await user.click(screen.getByRole('button', { name: 'Validate and index' }));
  await waitFor(() => expect(savedMarkdown).toBe(updatedMarkdown));

  unmount();
  client.clear();
});

it('loads a Markdown file into a new knowledge document draft for indexing', async () => {
  let saved: { slug: string; markdown: string } | undefined;
  const document = {
    id: 'cb795ad1-dd57-481d-b1ab-f1b2ea98adf4',
    slug: 'marketplace-guide',
    title: 'Marketplace guide',
    source: 'Verified business source',
    lang: 'en',
    audience: 'all',
    url: null,
    version: 1,
    updated_at: '2026-12-07',
    ingested_at: '2026-12-07T10:00:00.000Z',
    enabled: true,
    chunk_count: 1,
  };
  server.use(
    http.get(`${base}/admin/assistant-prompts`, () => HttpResponse.json({ variants: [] })),
    http.get(`${base}/admin/knowledge-documents`, () => HttpResponse.json({ documents: [] })),
    http.put(`${base}/admin/knowledge-documents/:slug`, async ({ request, params }) => {
      saved = {
        slug: String(params.slug),
        markdown: (await request.json() as { markdown: string }).markdown,
      };
      return HttpResponse.json({ ...document, ...saved });
    }),
  );
  localStorage.setItem('token', tokenFor(adminId, 'admin'));
  renderApp(<AdminAssistantManagement />, '/admin/assistant-management');
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: /New document/ }));

  const fileContents = `---
title: Marketplace guide
lang: en
audience: all
updated_at: 2026-12-07
source: Verified business source
---

## Overview

Verified marketplace facts.
`;
  await user.upload(
    screen.getByLabelText('Upload Markdown file (.md, max 60 KB)'),
    new File([fileContents], 'marketplace-guide.md', { type: 'text/markdown' }),
  );
  await waitFor(() => {
    expect(screen.getByLabelText('Document slug')).toHaveValue('marketplace-guide');
    expect(screen.getByLabelText('Markdown with required front matter')).toHaveValue(fileContents);
  });
  await user.click(screen.getByRole('button', { name: 'Validate and index' }));
  await waitFor(() => expect(saved).toEqual({ slug: 'marketplace-guide', markdown: fileContents }));
});
