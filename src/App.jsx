import React, { lazy, Suspense, useCallback, useLayoutEffect, useState } from 'react';
import { BrowserRouter, Navigate, Outlet, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { AppProvider, useApp } from './context/AppContext';
import Layout from './components/Layout';
import CinematicIntro from './components/CinematicIntro';
const WorkspaceHome = lazy(() => import('./pages/WorkspaceHome'));
const ChargePass = lazy(() => import('./pages/ChargePass'));
const ComparisonLab = lazy(() => import('./pages/ComparisonLab'));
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
const researchPaths = new Set(['/simulation','/upload','/federated','/negotiation','/ledger','/policies']);

function Workspaces({ onReplayIntro }) {
  const location = useLocation();
  const isResearchPage = researchPaths.has(location.pathname);
  const isResearch = isResearchPage || location.pathname === '/research';
  const [lastResearch, setLastResearch] = useState(null);
  const researchLocation = isResearchPage ? location : lastResearch;
  useLayoutEffect(() => {
    if (isResearchPage) setLastResearch(location);
  }, [isResearchPage, location]);

  return <>
    {!isResearch && <Routes>
      <Route element={<WorkspaceLoading />}>
        <Route path="/workspaces" element={<WorkspaceHome />} />
        <Route path="/ev" element={<WorkspaceHome key="ev" portal="ev" />} />
        <Route path="/admin" element={<WorkspaceHome key="admin" portal="admin" />} />
        <Route path="/chargepass" element={<ChargePass />} />
        <Route path="/comparison" element={<ComparisonLab />} />
      </Route>
      <Route path="*" element={<Navigate to="/workspaces" replace />} />
    </Routes>}
    {isResearch && !researchLocation && <Navigate to="/simulation" replace />}
    {researchLocation && <div inert={!isResearch || undefined} aria-hidden={!isResearch || undefined}
      className={isResearch ? undefined : 'workspace-background-research'}>
      <Routes location={researchLocation}>
        <Route element={<Layout onReplayIntro={onReplayIntro} />}>
          <Route element={<WorkspaceLoading />}>
            <Route path="/simulation" element={<SimulationPage />} />
            <Route path="/upload" element={<UploadPage />} />
            <Route path="/federated" element={<FederatedPage />} />
            <Route path="/negotiation" element={<NegotiationPage />} />
            <Route path="/ledger" element={<LedgerPage />} />
            <Route path="/policies" element={<PoliciesPage />} />
          </Route>
        </Route>
      </Routes>
    </div>}
  </>;
}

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
      navigate('/workspaces', { replace: true });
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

  return <Workspaces onReplayIntro={handleReplayIntro} />;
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
