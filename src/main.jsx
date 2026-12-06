import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.jsx';
import './styles.css';
import { initTheme } from './lib/theme';
import { renameStorage } from './lib/renameStorage';

renameStorage(); // 예전 이름(daily-mission-)으로 저장된 값을 새 이름(woorikkiri-)으로 옮기기
initTheme(); // 저장된 화면 모드(라이트/다크) 적용

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <App />
  </StrictMode>
);
