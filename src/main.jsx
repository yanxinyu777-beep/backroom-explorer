import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App.minimal';
import './styles.minimal.css';

class RootErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { error: null };
  }

  static getDerivedStateFromError(error) {
    return { error };
  }

  componentDidCatch(error, info) {
    console.error('[ui] uncaught render error', error, info);
  }

  render() {
    if (this.state.error) {
      return (
        <main className="minimal-shell intro-shell">
          <section className="intro-card" role="alert">
            <h1>界面加载失败</h1>
            <p>当前进度仍保存在浏览器中。刷新页面后可重试。</p>
            <button type="button" className="primary-button" onClick={() => window.location.reload()}>
              重新加载
            </button>
          </section>
        </main>
      );
    }
    return this.props.children;
  }
}

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <RootErrorBoundary>
      <App />
    </RootErrorBoundary>
  </React.StrictMode>,
);
