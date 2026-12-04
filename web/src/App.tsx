import { Suspense } from 'react'
import { Route, Routes } from 'react-router'
import { AccountPage } from './account/AccountPage'
import { AuthProvider } from './auth/AuthContext'
import { HomePage } from './home/HomePage'
import { AppShell } from './pages/AppShell'
import { LinkedNotePage } from './inbox/LinkedNotePage'
import { ItemPage } from './pages/ItemPage'
import { BizHomePage } from './ab/BizHome'
import { ListPage } from './pages/ListPage'
import { LoginPage } from './pages/LoginPage'
import { PasswordPage } from './pages/PasswordPage'
import { SignupPage } from './pages/SignupPage'
import { TracePage } from './pages/TracePage'
import { FeedbackPage } from './pages/admin/FeedbackPage'
import { ProjectPage } from './pages/admin/ProjectPage'
import { TemplatesPage } from './pages/admin/TemplatesPage'
import { UsagePage } from './pages/admin/UsagePage'
import { UsersPage } from './pages/admin/UsersPage'
import { lazyChunk, StaleChunkBoundary } from './staleChunk'
import { NotFound } from './ui/NotFound'

/** The import wizard, the 추적표, the baselines, 개발 명세 and 도움말 are opened now and then: their code loads when they are. */
const ImportPage = lazyChunk(() => import('./pages/ImportPage').then((m) => ({ default: m.ImportPage })))
const TraceMatrixPage = lazyChunk(() => import('./matrix/TraceMatrixPage').then((m) => ({ default: m.TraceMatrixPage })))
const BaselinesPage = lazyChunk(() => import('./baseline/BaselinesPage').then((m) => ({ default: m.BaselinesPage })))
const BaselineListPage = lazyChunk(() => import('./baseline/BaselineListPage').then((m) => ({ default: m.BaselineListPage })))
const BaselineDocumentPage = lazyChunk(() => import('./baseline/BaselineDocumentPage').then((m) => ({ default: m.BaselineDocumentPage })))
const SpecPage = lazyChunk(() => import('./spec/SpecPage').then((m) => ({ default: m.SpecPage })))
// 문서로 보기 is opened to read a list through or print it.
const DocumentPage = lazyChunk(() => import('./docview/DocumentPage').then((m) => ({ default: m.DocumentPage })))
const HelpPage = lazyChunk(() => import('./help/HelpPage'))
const StatusPage = lazyChunk(() => import('./status/StatusPage').then((m) => ({ default: m.StatusPage })))
const WeeklyPage = lazyChunk(() => import('./status/WeeklyPage').then((m) => ({ default: m.WeeklyPage })))
// The ERDs carry the diagram library, which no other page needs.
const ErdPage = lazyChunk(() => import('./erd/ErdPage').then((m) => ({ default: m.ErdPage })))
// 현행 분석 가져오기 is a BA's now and then.
const AnalysisPage = lazyChunk(() => import('./analysis/AnalysisPage').then((m) => ({ default: m.AnalysisPage })))
// 요구사항 쓰기 is the 현업's page; the other roles seldom open it.
const DecksPage = lazyChunk(() => import('./deck/DecksPage').then((m) => ({ default: m.DecksPage })))
const DeckPage = lazyChunk(() => import('./deck/DeckPage').then((m) => ({ default: m.DeckPage })))
const ComposePage = lazyChunk(() => import('./compose/ComposePage').then((m) => ({ default: m.ComposePage })))

export function App() {
  return (
    <AuthProvider>
      <Routes>
        <Route path="/login" element={<LoginPage />} />
        <Route path="/signup" element={<SignupPage />} />
        <Route element={<AppShell />}>
          <Route index element={<HomePage />} />
          <Route path="/password" element={<PasswordPage />} />
          <Route path="/account" element={<AccountPage />} />
          <Route path="/lists/:type" element={<ListPage />} />
          <Route path="/lists/:type/document" element={<StaleChunkBoundary><Suspense fallback={null}><DocumentPage /></Suspense></StaleChunkBoundary>} />
          <Route path="/write" element={<StaleChunkBoundary><Suspense fallback={null}><ComposePage /></Suspense></StaleChunkBoundary>} />
          <Route path="/write/:id" element={<StaleChunkBoundary><Suspense fallback={null}><ComposePage /></Suspense></StaleChunkBoundary>} />
          <Route path="/analysis" element={<StaleChunkBoundary><Suspense fallback={null}><AnalysisPage /></Suspense></StaleChunkBoundary>} />
          <Route path="/import" element={<StaleChunkBoundary><Suspense fallback={null}><ImportPage /></Suspense></StaleChunkBoundary>} />
          <Route path="/trace-matrix" element={<StaleChunkBoundary><Suspense fallback={null}><TraceMatrixPage /></Suspense></StaleChunkBoundary>} />
          <Route path="/erd/:kind" element={<StaleChunkBoundary><Suspense fallback={null}><ErdPage /></Suspense></StaleChunkBoundary>} />
          <Route path="/baselines" element={<StaleChunkBoundary><Suspense fallback={null}><BaselinesPage /></Suspense></StaleChunkBoundary>} />
          <Route path="/baselines/:bid/lists/:type" element={<StaleChunkBoundary><Suspense fallback={null}><BaselineListPage /></Suspense></StaleChunkBoundary>} />
          <Route path="/baselines/:bid/items/:id" element={<StaleChunkBoundary><Suspense fallback={null}><BaselineDocumentPage /></Suspense></StaleChunkBoundary>} />
          <Route path="/decks" element={<StaleChunkBoundary><Suspense fallback={null}><DecksPage /></Suspense></StaleChunkBoundary>} />
          <Route path="/decks/:id" element={<StaleChunkBoundary><Suspense fallback={null}><DeckPage /></Suspense></StaleChunkBoundary>} />
          <Route path="/items/:id" element={<ItemPage />} />
          <Route path="/biz" element={<BizHomePage />} />
          <Route path="/biz/:id" element={<BizHomePage />} />
          <Route path="/items/:id/trace" element={<TracePage />} />
          <Route path="/notes/:id" element={<LinkedNotePage />} />
          <Route path="/items/:id/spec" element={<StaleChunkBoundary><Suspense fallback={null}><SpecPage /></Suspense></StaleChunkBoundary>} />
          <Route path="/status" element={<StaleChunkBoundary><Suspense fallback={null}><StatusPage /></Suspense></StaleChunkBoundary>} />
          <Route path="/status/weekly" element={<StaleChunkBoundary><Suspense fallback={null}><WeeklyPage /></Suspense></StaleChunkBoundary>} />
          <Route path="/help" element={<StaleChunkBoundary><Suspense fallback={null}><HelpPage /></Suspense></StaleChunkBoundary>} />
          <Route path="/admin/project" element={<ProjectPage />} />
          <Route path="/admin/templates" element={<TemplatesPage />} />
          <Route path="/admin/users" element={<UsersPage />} />
          <Route path="/admin/usage" element={<UsagePage />} />
          <Route path="/admin/feedback" element={<FeedbackPage />} />
          {/* A wrong address says so (a link someone sent is broken), rather than quietly becoming 내 할 일. */}
          <Route path="*" element={<NotFound />} />
        </Route>
      </Routes>
    </AuthProvider>
  )
}
