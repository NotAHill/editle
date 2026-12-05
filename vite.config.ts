import { defineConfig, type Plugin } from 'vite';
import fs from 'node:fs';
import path from 'node:path';

// Photos live on the external SSD, not in the repo. The dev server serves them from
// there, and a build copies in only the photos the schedule and practice pool use.
const SSD = '/Volumes/external_ssd';
const PHOTOS_DIR = process.env.EDITLE_PHOTOS ?? `${SSD}/editle/photos/raw`;
// Builds go to the SSD too (they carry the photos); set EDITLE_OUT to override.
const OUT_DIR = process.env.EDITLE_OUT ?? (fs.existsSync(SSD) ? `${SSD}/editle/dist` : 'dist');

const PHOTO_NAME = /^[\w-]+\.jpg$/;

function photos(): Plugin {
  let outDir = OUT_DIR;
  return {
    name: 'editle-photos',
    configResolved(config) {
      outDir = config.build.outDir;
    },
    configureServer(server) {
      server.middlewares.use('/photos', (req, res, next) => {
        const name = decodeURIComponent((req.url ?? '').replace(/^\//, '').split('?')[0]);
        if (!PHOTO_NAME.test(name)) return next();
        const file = path.join(PHOTOS_DIR, name);
        if (!fs.existsSync(file)) return next();
        res.setHeader('Content-Type', 'image/jpeg');
        fs.createReadStream(file).pipe(res);
      });
    },
    closeBundle() {
      const read = (f: string) => JSON.parse(fs.readFileSync(path.resolve('public/puzzles', f), 'utf8'));
      const pool: { src: string }[] = read('pool.json');
      const schedule: { puzzles: { photo: { src: string } }[] } = read('schedule.json');
      const names = new Set([...pool.map(p => p.src), ...schedule.puzzles.map(p => p.photo.src)]
        .map(src => src.replace(/^\/photos\//, '')));
      if (!fs.existsSync(PHOTOS_DIR)) {
        throw new Error(`Photo folder ${PHOTOS_DIR} is missing. Plug in the SSD or set EDITLE_PHOTOS.`);
      }
      const dest = path.join(outDir, 'photos');
      fs.mkdirSync(dest, { recursive: true });
      let bytes = 0;
      for (const name of names) {
        if (!PHOTO_NAME.test(name)) throw new Error(`Unexpected photo path: ${name}`);
        const src = path.join(PHOTOS_DIR, name);
        if (!fs.existsSync(src)) throw new Error(`Scheduled photo ${name} is not in ${PHOTOS_DIR}.`);
        fs.copyFileSync(src, path.join(dest, name));
        bytes += fs.statSync(src).size;
      }
      console.log(`editle: copied ${names.size} photos (${(bytes / 1e6).toFixed(1)} MB) into ${dest}`);
    },
  };
}

export default defineConfig({
  plugins: [photos()],
  build: {
    outDir: OUT_DIR,
    emptyOutDir: true,
  },
});
