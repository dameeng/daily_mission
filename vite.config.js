import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';

// GitHub Pages 는 https://dameeng.github.io/woorikkiri_app/ 아래에서 열리므로
// 배포용 빌드와 빌드 미리보기일 때만 경로를 /woorikkiri_app/ 로 맞춘다.
// 개발 서버(npm run dev)는 그대로 / 를 쓴다.
export default defineConfig(({ command, isPreview }) => ({
  base: command === 'build' || isPreview ? '/woorikkiri_app/' : '/',
  plugins: [
    react(),
    // 홈 화면에 추가하면 앱처럼 열리게 하는 설정 (PWA)
    VitePWA({
      registerType: 'autoUpdate', // 새로 배포하면 다음 실행 때 자동으로 최신 버전
      includeAssets: ['favicon.png', 'apple-touch-icon.png'],
      manifest: {
        name: '우리끼리',
        short_name: '우리끼리',
        description: '친구들끼리 매일 미션 인증하고, 여행도 같이 짜요',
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
