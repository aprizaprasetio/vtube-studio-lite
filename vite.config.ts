import { access, cp, mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

const local = (relative: string) => fileURLToPath(new URL(relative, import.meta.url));

// Live2D's Cubism Core is proprietary and MediaPipe's wasm/model are big binaries,
// so they are fetched into public/vendor/ when missing instead of being shipped in the repo.
// A failed fetch is not fatal: the app shows where to put the file by hand.
const downloads: [url: string, file: string][] = [
  [
    'https://cubism.live2d.com/sdk-web/cubismcore/live2dcubismcore.min.js',
    'public/vendor/live2dcubismcore.min.js',
  ],
  [
    'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task',
    'public/vendor/face_landmarker.task',
  ],
];

async function exists(file: string): Promise<boolean> {
  try {
    await access(local(file));
    return true;
  } catch {
    return false;
  }
}

async function vendor(): Promise<void> {
  if (!(await exists('public/vendor/mediapipe/wasm'))) {
    await mkdir(local('public/vendor/mediapipe'), { recursive: true });
    await cp(
      local('node_modules/@mediapipe/tasks-vision/wasm'),
      local('public/vendor/mediapipe/wasm'),
      { recursive: true },
    );
  }
  for (const [url, file] of downloads) {
    if (await exists(file)) continue;
    try {
      const res = await fetch(url);
      if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
      await writeFile(local(file), new Uint8Array(await res.arrayBuffer()));
      console.log(`✓ ${file} downloaded`);
    } catch (err) {
      console.warn(`! ${file}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
}

// Tauri loads this dev server; the port must match devUrl in src-tauri/tauri.conf.json.
export default defineConfig(async () => {
  await vendor();
  return {
    clearScreen: false,
    server: {
      port: 1420,
      strictPort: true,
      // in dev the session page is served by Vite and the session server only answers these
      proxy: {
        '/api': 'http://127.0.0.1:7373',
        '/files': 'http://127.0.0.1:7373',
        '/params': 'http://127.0.0.1:7373',
      },
    },
    build: {
      rollupOptions: { input: { main: 'index.html', viewer: 'viewer.html' } },
    },
  };
});
