import { defineConfig } from 'astro/config';
import vercel from '@astrojs/vercel';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  output: 'server',
  adapter: vercel({ maxDuration: 300 }),
  vite: {
    plugins: [tailwindcss()],
  },
  server: {
    port: 4321,
  },
});
