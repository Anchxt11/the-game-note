import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

/**
 * WebKit (the app's web view on Linux) only knows `-webkit-user-select`. The production build adds
 * that prefix by itself but the dev server serves the CSS as written, so without this, dragging a
 * card in a dev run selects the text of the cards around it.
 */
const prefixUserSelect = {
  postcssPlugin: 'prefix-user-select',
  Declaration(decl: any) {
    if (decl.prop !== 'user-select') return;
    const prefixed = decl.parent.some((d: any) => d.prop === '-webkit-user-select');
    if (!prefixed) decl.cloneBefore({ prop: '-webkit-user-select' });
  },
};

export default defineConfig({
  plugins: [react()],
  css: { postcss: { plugins: [prefixUserSelect] } },
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    watch: {
      ignored: ["**/src-tauri/**", "**/crates/**", "**/target/**"]
    }
  }
});
