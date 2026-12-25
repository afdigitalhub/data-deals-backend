// Keeps the site usable when it was updated while somebody had it open: their phone still asks for page files that no
// longer exist. The page is fetched again, then the site reloads itself once, and if that fails too there is a clear button.
import { Component, lazy as reactLazy, type ComponentType, type ReactNode } from 'react';
import { useLocation } from './router';

const KEY = 'dd-reloaded-at';
/** Reloads once. Returns false when it already did so in the last minute, so it can never loop. */
export function reloadOnce(): boolean {
  try {
    if (Date.now() - Number(sessionStorage.getItem(KEY) || 0) < 60_000) return false;
    sessionStorage.setItem(KEY, String(Date.now()));
  } catch { return false; }
  location.reload();
  return true;
}
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function lazy(load: () => Promise<{ default: ComponentType<any> }>) {
  return reactLazy(() => load().catch(async () => { await wait(700); return load(); }).catch((e) => {
    // Online but the file is gone: a newer version is live. Stay on "Loading" while the page reloads.
    if (navigator.onLine !== false && reloadOnce()) return new Promise<never>(() => {});
    throw e;
  }));
}

class Guard extends Component<{ path: string; children: ReactNode }, { bad: boolean }> {
  state = { bad: false };
  static getDerivedStateFromError() { return { bad: true }; }
  componentDidUpdate(prev: { path: string }) { if (this.state.bad && prev.path !== this.props.path) this.setState({ bad: false }); }
  render() {
    if (!this.state.bad) return this.props.children;
    return (
      <div className="page-guard" role="alert">
        <h1>This page did not open</h1>
        <p>Your internet may be slow, or the site was just updated. Your orders and money are safe.</p>
        <button type="button" className="btn btn-dark btn-lg" onClick={() => location.reload()}>Refresh the page</button>
        <a href="/" className="btn btn-light btn-lg">Go to the home page</a>
      </div>
    );
  }
}
export function PageGuard({ children }: { children: ReactNode }) { const { path } = useLocation(); return <Guard path={path}>{children}</Guard>; }
