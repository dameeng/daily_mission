import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';

// GitHub Pages 는 https://dameeng.github.io/daily_mission/ 아래에서 열리므로
// 배포용 빌드와 빌드 미리보기일 때만 경로를 /daily_mission/ 로 맞춘다.
// 개발 서버(npm run dev)는 그대로 / 를 쓴다.
export default defineConfig(({ command, isPreview }) => ({
  base: command === 'build' || isPreview ? '/daily_mission/' : '/',
  plugins: [
    react(),
    // 홈 화면에 추가하면 앱처럼 열리게 하는 설정 (PWA)
    VitePWA({
      registerType: 'autoUpdate', // 새로 배포하면 다음 실행 때 자동으로 최신 버전
      includeAssets: ['favicon.png', 'apple-touch-icon.png'],
      manifest: {
        name: '데일리미션',
        short_name: '데일리미션',
        description: '매일 한 가지, 친구들과 함께 사진으로 인증해요',
        lang: 'ko',
        theme_color: '#6c5ce7',
        background_color: '#f4f3fb',
        display: 'standalone',
        orientation: 'portrait',
        icons: [
          { src: 'pwa-192.png', sizes: '192x192', type: 'image/png' },
          { src: 'pwa-512.png', sizes: '512x512', type: 'image/png' },
          { src: 'maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
      workbox: {
        // 앱 화면 파일만 저장해 빠르게 열고, Supabase 데이터와 사진은 항상 새로 받는다
        globPatterns: ['**/*.{js,css,html,png}'],
        navigateFallback: 'index.html',
        // 휴대폰 푸시 알림 받기 (public/push-sw.js)
        importScripts: ['push-sw.js'],
      },
    }),
  ],
  server: { port: 5173, host: true },
}));
