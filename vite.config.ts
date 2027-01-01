import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

function updateManifestPlugin(): Plugin {
  let rootDir = process.cwd();
  let outDir = path.resolve(rootDir, 'dist');

  return {
    name: 'ac-update-manifest',
    apply: 'build',
    configResolved(cfg) {
      rootDir = cfg.root;
      outDir = path.resolve(cfg.root, cfg.build.outDir);
    },
    closeBundle() {
      if (!fs.existsSync(outDir)) return;
      let version = '0.0.0';
      try {
        const pkg = JSON.parse(fs.readFileSync(path.resolve(rootDir, 'package.json'), 'utf8'));
        if (typeof pkg.version === 'string' && pkg.version) version = pkg.version;
      } catch { /* fallback to 0.0.0 */ }

      const meta = {
        version,
        build: new Date().toISOString(),
        commit: process.env.GITHUB_SHA || 'local',
      };
      fs.writeFileSync(path.join(outDir, 'version.json'), JSON.stringify(meta, null, 2) + '\n', 'utf8');

      const files: { path: string; sha256: string }[] = [];
      const walk = (dir: string) => {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
          const full = path.join(dir, entry.name);
          if (entry.isDirectory()) {
            walk(full);
          } else if (entry.isFile()) {
            const rel = path.relative(outDir, full).split(path.sep).join('/');
            if (rel === 'files.json') continue;
            const sha256 = crypto.createHash('sha256').update(fs.readFileSync(full)).digest('hex');
            files.push({ path: rel, sha256 });
          }
        }
      };
      walk(outDir);
      files.sort((a, b) => a.path.localeCompare(b.path));

      fs.writeFileSync(
        path.join(outDir, 'files.json'),
        JSON.stringify({ ...meta, files }, null, 2) + '\n',
        'utf8',
      );
    },
  };
}

/** The letters are fetched together with the page, not after the styles were read. */
export function preloadFontsPlugin(): Plugin {
  return {
    name: 'ac-preload-fonts',
    apply: 'build',
    transformIndexHtml: {
      order: 'post',
      handler(_html, ctx) {
        return Object.keys(ctx.bundle || {})
          .filter((f) => /(heebo-(hebrew|latin)|inter-latin)-wght-normal-[^/]*\.woff2$/.test(f))
          .map((f) => ({ tag: 'link', attrs: { rel: 'preload', as: 'font', type: 'font/woff2', href: './' + f, crossorigin: '' }, injectTo: 'head' as const }));
      },
    },
  };
}

export default defineConfig({
  base: './', // works from any folder: the computer, the Android app and a web host
  plugins: [react(), preloadFontsPlugin(), updateManifestPlugin()],
  server: { port: 7172, proxy: { '/api': 'http://127.0.0.1:7171' } },
  build: { chunkSizeWarningLimit: 1500 },
});
