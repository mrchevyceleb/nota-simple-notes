import React, { Component, ErrorInfo, ReactNode } from 'react';

interface ErrorBoundaryProps {
  children: ReactNode;
  variant?: 'app' | 'panel';
  containerClassName?: string;
  title?: string;
  description?: string;
  resetKeys?: unknown[];
  onReset?: () => void;
  secondaryActionLabel?: string;
  onSecondaryAction?: () => void;
}

interface ErrorBoundaryState {
  hasError: boolean;
  errorMessage?: string;
}

const resetKeysChanged = (prev?: unknown[], next?: unknown[]): boolean => {
  if (!prev && !next) return false;
  if (!prev || !next || prev.length !== next.length) return true;
  for (let i = 0; i < prev.length; i++) {
    if (!Object.is(prev[i], next[i])) return true;
  }
  return false;
};

/**
 * Catches unexpected render errors so a single broken panel or action can recover
 * gracefully without taking down the entire app.
 */
class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { hasError: false };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { hasError: true, errorMessage: error?.message };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('Uncaught UI error:', error, info);
  }

  componentDidUpdate(prevProps: ErrorBoundaryProps) {
    if (this.state.hasError && resetKeysChanged(prevProps.resetKeys, this.props.resetKeys)) {
      this.setState({ hasError: false, errorMessage: undefined });
    }
  }

  handleRetry = () => {
    this.setState({ hasError: false, errorMessage: undefined });
    this.props.onReset?.();
  };

  handleSecondaryAction = () => {
    this.setState({ hasError: false, errorMessage: undefined });
    this.props.onSecondaryAction?.();
  };

  handleReload = () => {
    this.setState({ hasError: false, errorMessage: undefined });
    window.location.reload();
  };

  render() {
    if (this.state.hasError) {
      const isPanel = this.props.variant === 'panel';
      const title = this.props.title ?? 'Something went wrong';
      const description =
        this.props.description ??
        (isPanel
          ? 'This section hit an unexpected hiccup, but the rest of your notes are safe.'
          : 'Nota hit an unexpected error. Try recovering right here, or reload if it keeps happening.');

      return (
        <div
          role="alert"
          className={
            this.props.containerClassName ??
            (isPanel
              ? 'flex items-center justify-center h-full min-h-[240px] w-full p-6'
              : 'flex items-center justify-center h-[100dvh] w-full nota-ambient-bg px-6')
          }
        >
          <div className="max-w-md w-full nota-sheet-surface rounded-3xl p-6 sm:p-8 space-y-4 text-center">
            <h1 className="font-display text-xl sm:text-2xl font-bold text-coral">{title}</h1>
            <p className="text-sm text-charcoal/80 dark:text-text-dark/80 leading-relaxed">
              {description}
            </p>
            {this.state.errorMessage && (
              <p className="text-xs font-mono text-charcoal/60 dark:text-text-dark/60 break-words">
                {this.state.errorMessage}
              </p>
            )}
            <div className="flex flex-wrap items-center justify-center gap-2.5 pt-1">
              <button
                type="button"
                onClick={this.handleRetry}
                className="nota-keycap-primary min-h-[44px] px-5 py-2.5 font-semibold text-sm rounded-xl cursor-pointer"
              >
                Try Again
              </button>
              {this.props.secondaryActionLabel && this.props.onSecondaryAction ? (
                <button
                  type="button"
                  onClick={this.handleSecondaryAction}
                  className="nota-keycap-secondary min-h-[44px] px-5 py-2.5 font-semibold text-sm rounded-xl cursor-pointer"
                >
                  {this.props.secondaryActionLabel}
                </button>
              ) : !isPanel ? (
                <button
                  type="button"
                  onClick={this.handleReload}
                  className="nota-keycap-secondary min-h-[44px] px-5 py-2.5 font-semibold text-sm rounded-xl cursor-pointer"
                >
                  Reload Page
                </button>
              ) : null}
            </div>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}

export default ErrorBoundary;
