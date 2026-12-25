import { Navigate, Route, Routes } from 'react-router-dom';
import Layout from './components/Layout.jsx';
import Intro from './pages/Intro.jsx';
import Home from './pages/Home.jsx';
import Login from './pages/Login.jsx';
import Students from './pages/Students.jsx';

export default function App() {
  return (
    <Routes>
      <Route index element={<Intro />} />
      <Route element={<Layout />}>
        <Route path="home" element={<Home />} />
        <Route path="students" element={<Students />} />
        <Route path="login" element={<Login />} />
      </Route>
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}
