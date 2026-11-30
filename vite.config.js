import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// GitHub Pages 는 https://dameeng.github.io/daily_mission/ 아래에서 열리므로
// 배포용 빌드와 빌드 미리보기일 때만 경로를 /daily_mission/ 로 맞춘다.
// 개발 서버(npm run dev)는 그대로 / 를 쓴다.
export default defineConfig(({ command, isPreview }) => ({
  base: command === 'build' || isPreview ? '/daily_mission/' : '/',
  plugins: [react()],
  server: { port: 5173, host: true },
}));
