import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { afterEach, expect, it } from 'vitest';
import AdminSettings from './AdminSettings';
import { server } from '../../test/setup';
import { renderApp, tokenFor } from '../../test/helpers';

const base = 'http://localhost:8080';
const adminId = 'c0d36f56-c983-42a1-9c89-7851a58ff303';
const setting = {
  key: 'assistant_prompt_rollout_enabled',
  value: 'false',
  updated_at: '2026-12-08T10:00:00.000Z',
};

afterEach(() => {
  localStorage.clear();
});

it('toggles the prompt rollout feature flag in platform settings', async () => {
  let savedValue = '';
  server.use(
    http.get(`${base}/admin/settings`, () => HttpResponse.json([setting])),
    http.put(`${base}/admin/settings/assistant_prompt_rollout_enabled`, async ({ request }) => {
      savedValue = (await request.json() as { value: string }).value;
      return HttpResponse.json({ ...setting, value: savedValue });
    }),
  );
  localStorage.setItem('token', tokenFor(adminId, 'admin'));
  const { unmount, client } = renderApp(<AdminSettings />, '/admin/settings');
  const user = userEvent.setup();

  const toggle = await screen.findByRole('checkbox', { name: 'Assistant prompt rollout' });
  expect(toggle).not.toBeChecked();
  await user.click(toggle);
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(savedValue).toBe('true'));

  unmount();
  client.clear();
});
