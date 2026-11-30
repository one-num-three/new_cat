import {defineConfig} from 'vite';
import vue from '@vitejs/plugin-vue';
export default defineConfig({plugins:[vue()],base:'./',build:{outDir:'../v2/organizer/web/map-app',emptyOutDir:true,
  license:{fileName:'licenses.json'},
  commonjsOptions:{include:[/node_modules/,/utils[\\/](display-wgs84|vendor[\\/]coordtransform)\.js$/]},
  rollupOptions:{input:'src/main.ts',output:{entryFileNames:'app.js',assetFileNames:'[name][extname]'}}}});
