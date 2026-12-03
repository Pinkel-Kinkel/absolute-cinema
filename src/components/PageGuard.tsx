import { Component, type ReactNode } from 'react';
import { tFor } from '../i18n';
import { getState } from '../store';

/** If a page fails while drawing, show a short message and a retry instead of an empty screen. */
export class PageGuard extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch(err: unknown) { console.error('page failed:', err); }
  render() {
    if (!this.state.failed) return this.props.children;
    const lang = getState().settings.lang;
    return (
      <div className="page-error">
        <div>
          <h2>{tFor(lang, 'error')}</h2>
          <p>{lang === 'he' ? 'המסך לא נטען כמו שצריך.' : "This screen didn't load properly."}</p>
          <button className="btn btn-primary" onClick={() => this.setState({ failed: false })}>{tFor(lang, 'retry')}</button>
        </div>
      </div>
    );
  }
}
