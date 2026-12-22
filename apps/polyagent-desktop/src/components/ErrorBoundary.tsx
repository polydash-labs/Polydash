import { Component, type ReactNode } from "react";

/**
 * Last line of defence: a render error after boot used to white-screen
 * the app with no way out but force-quitting. Show what happened and
 * offer a reload — local data is already persisted on disk.
 */
export class ErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: Error): { error: Error } {
    return { error };
  }

  componentDidCatch(error: Error): void {
    console.error("Polyagent UI error", error);
  }

  render(): ReactNode {
    if (!this.state.error) return this.props.children;
    return (
      <div className="boot">
        <p>Something went wrong in the Polyagent window.</p>
        <p>{this.state.error.message}</p>
        <p>Your chats and settings are saved on this computer.</p>
        <button className="primary" type="button" onClick={() => window.location.reload()}>
          Reload Polyagent
        </button>
      </div>
    );
  }
}
