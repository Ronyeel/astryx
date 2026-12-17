import { Component, type ErrorInfo, type ReactNode } from 'react';

type ErrorBoundaryProps = {
  children: ReactNode;
  fallbackTitle?: string;
  onReset?: () => void;
};

type ErrorBoundaryState = {
  hasError: boolean;
  message: string | null;
};

/**
 * Catches unexpected React render errors so a failure inside a single pane
 * (e.g. Map or AI) offers clean recovery instead of crashing the entire webview.
 */
export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  override state: ErrorBoundaryState = {
    hasError: false,
    message: null,
  };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      message: error?.message || 'An unexpected rendering error occurred.',
    };
  }

  override componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('ASTRYX UI ErrorBoundary caught:', error, info.componentStack);
  }

  private handleReset = () => {
    this.setState({ hasError: false, message: null });
    this.props.onReset?.();
  };

  override render() {
    if (!this.state.hasError) {
      return this.props.children;
    }

    return (
      <div className="flex min-h-[240px] flex-1 items-center justify-center bg-background p-6 text-foreground">
        <section
          role="alert"
          className="w-full max-w-md rounded-lg border border-border-strong bg-card p-5"
        >
          <h2 className="text-sm font-semibold text-foreground">
            {this.props.fallbackTitle ?? 'Something went wrong'}
          </h2>
          <p className="mt-1.5 break-words text-xs leading-5 text-muted-foreground">
            {this.state.message}
          </p>
          <div className="mt-4 flex flex-wrap items-center gap-2">
            <button type="button" className="btn btn-sm btn-primary" onClick={this.handleReset}>
              Try again
            </button>
            <button
              type="button"
              className="btn btn-sm btn-secondary"
              onClick={() => window.location.reload()}
            >
              Reload window
            </button>
          </div>
        </section>
      </div>
    );
  }
}
