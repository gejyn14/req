import { Navigate, Route, Routes } from 'react-router'
import { AuthProvider } from './auth/AuthContext'
import { AppShell } from './pages/AppShell'
import { LoginPage } from './pages/LoginPage'
import { PasswordPage } from './pages/PasswordPage'
import { ProjectPage } from './pages/admin/ProjectPage'
import { TemplatesPage } from './pages/admin/TemplatesPage'
import { UsersPage } from './pages/admin/UsersPage'

function Home() {
  return <p className="meta">목록 화면은 이후 단계에서 추가됩니다.</p>
}

export function App() {
  return (
    <AuthProvider>
      <Routes>
        <Route path="/login" element={<LoginPage />} />
        <Route element={<AppShell />}>
          <Route index element={<Home />} />
          <Route path="/password" element={<PasswordPage />} />
          <Route path="/admin/project" element={<ProjectPage />} />
          <Route path="/admin/templates" element={<TemplatesPage />} />
          <Route path="/admin/users" element={<UsersPage />} />
        </Route>
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </AuthProvider>
  )
}
