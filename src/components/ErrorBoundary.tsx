import { Component, type ReactNode } from "react";
import { t } from "../lib/i18n";

/** What would be an empty window says what happened, and which file if it is known (TOD-153). */
export class ErrorBoundary extends Component<{ children: ReactNode; file?: string }, { error: Error | null }> {
  state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: unknown) {
    return { error: error instanceof Error ? error : new Error(String(error)) };
  }

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    return (
      <div className="crash" role="alert">
        <h2>{t("crash.title")}</h2>
        {this.props.file && <p>{t("crash.file", { path: this.props.file })}</p>}
        <pre>{error.message}</pre>
        <button type="button" className="btn btn-primary" onClick={() => location.reload()}>
          {t("crash.reload")}
        </button>
      </div>
    );
  }
}
