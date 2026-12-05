import React, { Component, ErrorInfo, ReactNode } from 'react';

interface ErrorBoundaryProps {
  children: ReactNode;
  resetKey?: string | number | null;
  fallback?: (props: { errorMessage?: string; reset: () => void }) => ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
  errorMessage?: string;
}

/**
 * Catches unexpected runtime errors so the app can render a friendly fallback
 * instead of leaving users with a blank screen.
 */
class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { hasError: false };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { hasError: true, errorMessage: error?.message };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('Uncaught app error:', error, info);
  }

  componentDidUpdate(prevProps: ErrorBoundaryProps) {
    if (this.state.hasError && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ hasError: false, errorMessage: undefined });
    }
  }

  handleReset = () => {
    this.setState({ hasError: false, errorMessage: undefined });
  };

  handleReload = () => {
    this.handleReset();
    window.location.reload();
  };

  render() {
    if (this.state.hasError) {
      if (this.props.fallback) {
        return this.props.fallback({
          errorMessage: this.state.errorMessage,
          reset: this.handleReset,
        });
      }
      return (
        <div className="flex items-center justify-center h-[100dvh] w-full nota-ambient-bg px-6">
          <div className="max-w-lg w-full nota-sheet-surface rounded-3xl p-8 space-y-4 text-center">
            <h1 className="font-display text-2xl font-bold text-coral">Something went wrong</h1>
            <p className="text-sm text-charcoal/80 dark:text-text-dark/80 leading-relaxed">
              The app hit an unexpected error. Please reload the page. If the problem
              continues, check your connection and try clearing cached data.
            </p>
            {this.state.errorMessage && (
              <p className="text-xs font-mono text-charcoal/60 dark:text-text-dark/60 break-words">
                {this.state.errorMessage}
              </p>
            )}
            <button
              onClick={this.handleReload}
              className="mt-2 nota-keycap-primary min-h-[46px] px-6 py-2.5 font-semibold rounded-xl cursor-pointer"
            >
              Reload
            </button>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}

export default ErrorBoundary;

