import { Navigate, Route, Routes } from 'react-router'
import { AuthProvider } from './auth/AuthContext'
import { AppShell } from './pages/AppShell'
import { ListPage } from './pages/ListPage'
import { LoginPage } from './pages/LoginPage'
import { PasswordPage } from './pages/PasswordPage'
import { ProjectPage } from './pages/admin/ProjectPage'
import { TemplatesPage } from './pages/admin/TemplatesPage'
import { UsersPage } from './pages/admin/UsersPage'

function Home() {
  return <p className="meta">왼쪽 메뉴에서 목록을 고르세요.</p>
}

export function App() {
  return (
    <AuthProvider>
      <Routes>
        <Route path="/login" element={<LoginPage />} />
        <Route element={<AppShell />}>
          <Route index element={<Home />} />
          <Route path="/password" element={<PasswordPage />} />
          <Route path="/lists/:type" element={<ListPage />} />
          <Route path="/admin/project" element={<ProjectPage />} />
          <Route path="/admin/templates" element={<TemplatesPage />} />
          <Route path="/admin/users" element={<UsersPage />} />
        </Route>
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </AuthProvider>
  )
}
