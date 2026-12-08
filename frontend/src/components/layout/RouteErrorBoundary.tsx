import { Component, type ReactNode } from 'react';
import { useLocale } from '../../localization/LocaleContext';

class RouteErrorBoundaryBoundary extends Component<
  { children: ReactNode; t: (message: string) => string },
  { failed: boolean }
> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    if (this.state.failed) {
      return (
        <section role="alert">
          <h1 className="text-xl font-semibold mb-3">
            {this.props.t('This page could not be loaded')}
          </h1>
          <button
            className="text-teal-600 hover:underline"
            onClick={() => window.location.reload()}
          >
            {this.props.t('Reload page')}
          </button>
        </section>
      );
    }
    return this.props.children;
  }
}

export default function RouteErrorBoundary({ children }: { children: ReactNode }) {
  const { t } = useLocale();
  return <RouteErrorBoundaryBoundary t={t}>{children}</RouteErrorBoundaryBoundary>;
}
