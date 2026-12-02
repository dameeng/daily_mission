import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.jsx';
import './styles.css';
import { initTheme } from './lib/theme';

initTheme(); // 저장된 화면 모드(라이트/다크) 적용

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <App />
  </StrictMode>
);
