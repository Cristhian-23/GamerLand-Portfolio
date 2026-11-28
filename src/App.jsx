import React, { Suspense, lazy, useLayoutEffect } from 'react';
import { Spinner } from './components/UI.jsx';
const AdminApp = lazy(() => import('./admin/AdminApp.jsx'));
const PublicApp = lazy(() => import('./public/PublicApp.jsx'));
class ErrorBoundary extends React.Component {
  state = { error: false };
  static getDerivedStateFromError() { return { error: true }; }
  render() { return this.state.error ? <div className="boot-error"><h1>No pudimos mostrar esta pantalla.</h1><p>Recarga la página para intentarlo nuevamente. Tus registros guardados siguen seguros.</p><button className="btn primary" onClick={() => window.location.reload()}>Volver a cargar</button></div> : this.props.children; }
}
export default function App() {
  const admin = window.location.pathname.startsWith('/admin');
  useLayoutEffect(() => {
    document.documentElement.dataset.appView = admin ? 'owner' : 'customer';
    document.documentElement.removeAttribute('data-reading-size');
    document.documentElement.style.removeProperty('--reading-bar-height');
  }, [admin]);
  return <ErrorBoundary><p className="portfolio-demo-note" role="note">Demostración de portafolio · Usa datos ficticios. No se reciben pagos ni se envían mensajes reales.</p><Suspense fallback={<div className="boot-loading"><Spinner /><span>Preparando Gamerland…</span></div>}>{admin ? <AdminApp /> : <PublicApp />}</Suspense></ErrorBoundary>;
}
