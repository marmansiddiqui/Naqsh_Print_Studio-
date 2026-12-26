import { Component, type ErrorInfo, type ReactNode } from 'react';

interface ErrorBoundaryProps {
  children: ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = {
    hasError: false,
    message: '',
  };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      message: error?.message || 'An unexpected rendering error occurred.',
    };
  }

  componentDidCatch(_error: Error, _info: ErrorInfo): void {
    // Keep client-side recovery clean without leaking internal stack traces.
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="h-[100dvh] w-screen bg-studio-bg text-ink-primary flex items-center justify-center p-6">
          <div className="max-w-md w-full rounded-lg border border-studio-border bg-studio-panel p-6 space-y-4 shadow-2xl">
            <h1
              className="text-base font-semibold text-ink-primary"
              style={{ fontFamily: 'var(--font-display)' }}
            >
              NAQSH Print Studio hit an error
            </h1>
            <p className="text-xs leading-relaxed text-ink-secondary">
              {this.state.message} Your images never left your browser. Reload the page to restore the workspace.
            </p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="h-9 px-4 rounded-md bg-accent text-[#161013] text-xs font-semibold hover:bg-accent-hover transition-colors cursor-pointer"
            >
              Reload Studio
            </button>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
