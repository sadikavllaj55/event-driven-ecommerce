import { render, screen } from '@testing-library/react';
import { expect, it } from 'vitest';
import SafeMarkdown from './SafeMarkdown';

it('renders raw HTML as text and rejects unsafe Markdown link protocols', () => {
  render(
    <SafeMarkdown content={'<script>alert(1)</script> [unsafe](javascript:alert) **safe**'} />,
  );

  expect(screen.queryByRole('link')).not.toBeInTheDocument();
  expect(document.querySelector('script')).toBeNull();
  expect(document.body.textContent).toContain('<script>alert(1)</script>');
  expect(screen.getByText('safe')).toBeInTheDocument();
});
