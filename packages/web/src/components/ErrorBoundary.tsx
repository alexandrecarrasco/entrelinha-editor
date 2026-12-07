import { Component, type ErrorInfo, type ReactNode } from "react";

/** Catches an error anywhere in the page and offers a reload, instead of a blank screen. */
export class ErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  override state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  override componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("entrelinha crashed:", error, info.componentStack);
  }

  override render() {
    if (!this.state.error) return this.props.children;
    return (
      <main className="page-message" role="alert">
        <h1>Something went wrong</h1>
        <p className="meta">Your saved changes are safe on the server. Reloading usually fixes this.</p>
        <p className="error">{this.state.error.message}</p>
        <button type="button" className="primary" onClick={() => location.reload()}>
          Reload
        </button>
      </main>
    );
  }
}
