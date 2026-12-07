import path from 'path';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';

export default defineConfig(() => {
    return {
      server: {
        port: 3001,
        host: '0.0.0.0',
      },
      build: {
        outDir: 'dist',
      },
      plugins: [
        react(),
        VitePWA({
          registerType: 'autoUpdate',
          injectRegister: null,
          includeAssets: ['apple-touch-icon.png', 'icon-192.svg', 'icon-512.svg', 'icon-maskable.svg', 'icon-192.png', 'icon-512.png', 'icon-maskable-512.png'],
          manifest: false, // We use our own manifest.json in public/
          workbox: {
            cleanupOutdatedCaches: true,
            clientsClaim: true,
            navigateFallback: '/index.html',
            // Cache static build assets only (never cache authenticated API responses)
            globPatterns: ['**/*.{js,css,html,ico,png,svg,woff,woff2}'],
            importScripts: ['/sw-purge-api-cache.js'],
            runtimeCaching: [
              {
                // Cache Google Fonts stylesheets for all Theme Studio fonts
                urlPattern: /^https:\/\/fonts\.googleapis\.com\/.*/i,
                handler: 'CacheFirst',
                options: {
                  cacheName: 'google-fonts-stylesheets',
                  expiration: {
                    maxEntries: 40,
                    maxAgeSeconds: 60 * 60 * 24 * 365 // 1 year
                  }
                }
              },
              {
                urlPattern: /^https:\/\/fonts\.gstatic\.com\/.*/i,
                handler: 'CacheFirst',
                options: {
                  cacheName: 'google-fonts-webfonts',
                  expiration: {
                    maxEntries: 120,
                    maxAgeSeconds: 60 * 60 * 24 * 365 // 1 year
                  },
                  cacheableResponse: {
                    statuses: [0, 200]
                  }
                }
              },
              {
                // Lazy-cache scenic Theme Studio wallpapers on demand
                urlPattern: /\/themes\/scenes\/.*\.webp$/i,
                handler: 'CacheFirst',
                options: {
                  cacheName: 'nota-theme-scenes',
                  expiration: {
                    maxEntries: 24,
                    maxAgeSeconds: 60 * 60 * 24 * 365
                  }
                }
              },
            ]
          }
        })
      ],
      resolve: {
        alias: {
          '@': path.resolve(__dirname, '.'),
        }
      }
    };
});
