import { Component, type ErrorInfo, type ReactNode } from "react";

type Props = { children: ReactNode };
type State = { error: Error | null };

/** 渲染异常兜底，避免 React 卸载整棵树后出现空白窗口。 */
export default class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("界面渲染异常:", error, info.componentStack);
  }

  render() {
    const { error } = this.state;
    if (error) {
      return (
        <div className="fatal">
          <h2>界面出现异常</h2>
          <pre>{`${error.name}: ${error.message}\n\n${error.stack ?? ""}`}</pre>
          <div className="fatal-actions">
            <button onClick={() => this.setState({ error: null })}>尝试恢复</button>
            <button className="primary" onClick={() => window.location.reload()}>
              重新加载
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
