import React, { lazy, Suspense, useCallback, useState } from 'react';
import { BrowserRouter, Navigate, Outlet, Route, Routes, useNavigate } from 'react-router-dom';
import { AppProvider, useApp } from './context/AppContext';
import Layout from './components/Layout';
import CinematicIntro from './components/CinematicIntro';
const UploadPage = lazy(() => import('./pages/UploadPage'));
const SimulationPage = lazy(() => import('./pages/SimulationPage'));
const FederatedPage = lazy(() => import('./pages/FederatedPage'));
const NegotiationPage = lazy(() => import('./pages/NegotiationPage'));
const LedgerPage = lazy(() => import('./pages/LedgerPage'));
const PoliciesPage = lazy(() => import('./pages/PoliciesPage'));

function WorkspaceLoading() {
  return (
    <Suspense fallback={<div className="workspace-loading" role="status">Loading workspace…</div>}>
      <Outlet />
    </Suspense>
  );
}

const INTRO_SEEN_KEY = 'fedgrid_intro_seen_v1';

function AppRoutes() {
  const { reducedMotion } = useApp();
  const navigate = useNavigate();

  const [showIntro, setShowIntro] = useState(() => {
    if (typeof window === 'undefined') return false;
    const params = new URLSearchParams(window.location.search);
    if (params.get('intro') === '1') return true;
    if (window.location.pathname !== '/') return false;
    return !window.localStorage.getItem(INTRO_SEEN_KEY);
  });

  const enterGrid = useCallback(
    () => {
      if (typeof window !== 'undefined') {
        window.localStorage.setItem(INTRO_SEEN_KEY, '1');
      }
      setShowIntro(false);
      navigate('/simulation', { replace: true });
    },
    [navigate]
  );

  const handleReplayIntro = useCallback(() => {
    setShowIntro(true);
  }, []);

  if (showIntro) {
    return (
      <CinematicIntro reducedMotion={reducedMotion} onEnterGrid={enterGrid} onSkipIntro={enterGrid} />
    );
  }

  return (
    <Routes>
      <Route element={<Layout onReplayIntro={handleReplayIntro} />}>
        <Route element={<WorkspaceLoading />}>
          <Route path="/" element={<Navigate to="/simulation" replace />} />
          <Route path="/simulation" element={<SimulationPage />} />
          <Route path="/upload" element={<UploadPage />} />
          <Route path="/federated" element={<FederatedPage />} />
          <Route path="/negotiation" element={<NegotiationPage />} />
          <Route path="/ledger" element={<LedgerPage />} />
          <Route path="/policies" element={<PoliciesPage />} />
          <Route path="*" element={<Navigate to="/simulation" replace />} />
        </Route>
      </Route>
    </Routes>
  );
}

export default function App() {
  return (
    <AppProvider>
      <BrowserRouter>
        <AppRoutes />
      </BrowserRouter>
    </AppProvider>
  );
}
