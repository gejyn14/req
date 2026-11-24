import { Route, Routes } from 'react-router'

export function App() {
  return (
    <Routes>
      <Route path="*" element={<div>req</div>} />
    </Routes>
  )
}

export const buildId: string = import.meta.env.VITE_BUILD_ID ?? 'dev'
