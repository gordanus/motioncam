import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import type { Plugin } from 'vite';
import { defineConfig } from 'vitest/config';

const publicDir = resolve(import.meta.dirname, 'public');

/** All files under public/, as forward-slash paths relative to it. */
function listPublic(dir = publicDir): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    return statSync(full).isDirectory()
      ? listPublic(full)
      : [relative(publicDir, full).replaceAll('\\', '/')];
  });
}

/**
 * Injects the precache list + a cache version into the built sw.js.
 *
 * The service worker source references `self.__PRECACHE__` and
 * `self.__CACHE_VERSION__`; here we swap those for literals once we know
 * every file the build emitted. The version is a hash of the file list plus
 * public-file contents, so any change produces a new cache and the SW's
 * activate handler deletes the old one.
 */
function swPrecache(): Plugin {
  return {
    name: 'motioncam-sw-precache',
    apply: 'build',
    generateBundle(_options, bundle) {
      const sw = bundle['sw.js'];
      if (!sw || sw.type !== 'chunk') this.error('sw.js chunk not found');

      const publicFiles = listPublic();
      // index.html is emitted by Vite's HTML plugin, which may run after this
      // hook, so it's listed explicitly (it embeds the hashed asset names,
      // which are already covered by the version hash below).
      const files = [
        ...new Set([
          'index.html',
          ...Object.keys(bundle).filter((f) => f !== 'sw.js' && !f.endsWith('.map')),
          ...publicFiles,
        ]),
      ].map((f) => `./${f}`);

      const hash = createHash('sha256');
      hash.update(files.join('\n'));
      for (const f of publicFiles) hash.update(readFileSync(join(publicDir, f)));
      for (const f of Object.values(bundle)) {
        hash.update(f.type === 'chunk' ? f.code : f.source);
      }
      const version = hash.digest('hex').slice(0, 12);

      const before = sw.code;
      sw.code = sw.code
        .replaceAll('self.__PRECACHE__', JSON.stringify(files))
        .replaceAll('self.__CACHE_VERSION__', JSON.stringify(version));
      if (sw.code === before) this.error('SW placeholders were not found in sw.js');
    },
  };
}

export default defineConfig({
  // Relative base so the built site works from any sub-path (e.g. GitHub Pages).
  base: './',
  // Listen on IPv4 explicitly. On Windows + recent Node, "localhost" resolves
  // to IPv6 ::1 only, but Chrome's USB port forwarding (chrome://inspect)
  // connects to 127.0.0.1 — so the phone got "This site can't be reached".
  server: { host: '127.0.0.1', port: 5173, strictPort: true },
  // Preview mimics GitHub Pages' caching (max-age=600) so service-worker
  // update problems show up locally, not only after a deploy.
  preview: { host: '127.0.0.1', port: 4173, strictPort: true, headers: { 'Cache-Control': 'max-age=600' } },
  define: {
    __APP_VERSION__: JSON.stringify(
      (JSON.parse(readFileSync(resolve(import.meta.dirname, 'package.json'), 'utf8')) as { version: string }).version,
    ),
  },
  build: {
    target: 'es2022',
    rollupOptions: {
      input: {
        main: resolve(import.meta.dirname, 'index.html'),
        sw: resolve(import.meta.dirname, 'src/pwa/sw.ts'),
      },
      output: {
        // sw.js must sit at the site root so its scope covers the whole app.
        entryFileNames: (chunk) => (chunk.name === 'sw' ? 'sw.js' : 'assets/[name]-[hash].js'),
      },
    },
  },
  plugins: [swPrecache()],
  test: {
    include: ['tests/**/*.test.ts'],
  },
});
