import '@testing-library/jest-dom/vitest';
import { cleanup } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, vi } from 'vitest';
import { setupServer } from 'msw/node';

export const server = setupServer();

URL.createObjectURL ??= () => 'blob:preview';
URL.revokeObjectURL ??= () => {};

vi.stubGlobal(
  'ResizeObserver',
  class {
    observe() {}
    unobserve() {}
    disconnect() {}
  },
);

beforeAll(() => server.listen({ onUnhandledRequest: 'error' }));
afterEach(() => {
  cleanup();
  document.documentElement.removeAttribute('data-theme');
  server.resetHandlers();
  localStorage.clear();
});
afterAll(() => server.close());
