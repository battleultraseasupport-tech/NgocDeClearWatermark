import express from 'express';
import fs from 'fs';
import path from 'path';
import os from 'os';
import crypto from 'crypto';
import { spawn } from 'child_process';
import { once } from 'events';
import multer from 'multer';
import dotenv from 'dotenv';
import { fileURLToPath } from 'url';
import { removeWatermarksFromFrame } from './src/lib/sharpInpaint.ts';
import type {
  ProcessJobConfig,
  ProcessJobStatus,
  WatermarkRegion,
} from './src/types/video.ts';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);
const UPLOAD_DIR = path.join(os.tmpdir(), 'clearframe-uploads');
const OUTPUT_DIR = path.join(os.tmpdir(), 'clearframe-outputs');
const ARCHIVE_DIR = path.join(__dirname, '.clearframe-archive');
const SAMPLE_VIDEO_PATH = path.join(os.tmpdir(), 'clearframe-sample-v2.mp4');

fs.mkdirSync(UPLOAD_DIR, { recursive: true });
fs.mkdirSync(OUTPUT_DIR, { recursive: true });
fs.mkdirSync(ARCHIVE_DIR, { recursive: true });

const firebaseConfigPath = path.join(__dirname, 'firebase-applet-config.json');
const firebaseApiKey: string = fs.existsSync(firebaseConfigPath)
  ? JSON.parse(fs.readFileSync(firebaseConfigPath, 'utf8')).apiKey || ''
  : '';

function isSafeId(val: string): boolean {
  return typeof val === 'string' && val.length >= 1 && val.length <= 128 && /^[a-zA-Z0-9_\-]+$/.test(val);
}

async function verifyFirebaseRequest(req: express.Request): Promise<string | null> {
  const authHeader = req.headers.authorization || '';
  if (!authHeader.startsWith('Bearer ') || !firebaseApiKey) return null;
  const idToken = authHeader.slice(7).trim();
  if (!idToken) return null;

  try {
    const resp = await fetch(
      `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(firebaseApiKey)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ idToken }),
      }
    );
    if (!resp.ok) return null;
    const data = (await resp.json()) as {
      users?: Array<{ localId?: string }>;
    };
    const uid = data.users?.[0]?.localId;
    return uid && isSafeId(uid) ? uid : null;
  } catch {
    return null;
  }
}

const upload = multer({
  dest: UPLOAD_DIR,
  limits: {
    fileSize: 500 * 1024 * 1024, // 500MB max
  },
});

interface JobEntry {
  status: ProcessJobStatus;
  inputPath: string;
  outputPath: string;
  filename: string;
  cancelled: boolean;
  createdAt: number;
  cleanupTimer?: ReturnType<typeof setTimeout>;
  cancelFn?: () => void;
}

const jobs = new Map<string, JobEntry>();

function safeUnlink(filePath: string) {
  try {
    if (filePath && fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
    }
  } catch {
    // ignore cleanup error
  }
}

function scheduleCleanup(jobId: string, delayMs = 20 * 60 * 1000) {
  const entry = jobs.get(jobId);
  if (!entry) return;
  if (entry.cleanupTimer) clearTimeout(entry.cleanupTimer);
  entry.cleanupTimer = setTimeout(() => {
    safeUnlink(entry.inputPath);
    safeUnlink(entry.outputPath);
    jobs.delete(jobId);
  }, delayMs);
}

interface ProbeInfo {
  width: number;
  height: number;
  fps: number;
  duration: number;
  totalFrames: number;
  hasAudio: boolean;
}

function parseFps(rateStr: string | undefined): number {
  if (!rateStr || !rateStr.includes('/')) return 30;
  const [numStr, denStr] = rateStr.split('/');
  const num = Number(numStr);
  const den = Number(denStr);
  if (!num || !den) return 30;
  const fps = num / den;
  return fps > 0 && fps <= 240 ? fps : 30;
}

async function probeVideo(filePath: string): Promise<ProbeInfo> {
  return new Promise((resolve, reject) => {
    const proc = spawn('ffprobe', [
      '-v',
      'error',
      '-show_entries',
      'stream=codec_type,width,height,r_frame_rate,avg_frame_rate,nb_frames,duration',
      '-show_entries',
      'format=duration',
      '-of',
      'json',
      filePath,
    ]);

    let stdout = '';
    let stderr = '';
    proc.stdout.on('data', (chunk) => {
      stdout += chunk.toString();
    });
    proc.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
    });

    proc.on('close', (code) => {
      if (code !== 0) {
        return reject(new Error(stderr || 'Không thể đọc thông tin video MP4.'));
      }
      try {
        const parsed = JSON.parse(stdout);
        const streams: Array<Record<string, unknown>> = parsed.streams || [];
        const vStream = streams.find((s) => s.codec_type === 'video');
        const aStream = streams.find((s) => s.codec_type === 'audio');

        if (!vStream) {
          return reject(new Error('File không chứa luồng video hợp lệ.'));
        }

        const width = Number(vStream.width) || 1280;
        const height = Number(vStream.height) || 720;
        const fps = parseFps(
          (vStream.avg_frame_rate as string) || (vStream.r_frame_rate as string)
        );
        const duration =
          Number(vStream.duration) ||
          Number(parsed.format?.duration) ||
          5;
        const nbFrames = Number(vStream.nb_frames);
        const totalFrames =
          nbFrames > 0 ? nbFrames : Math.max(1, Math.round(duration * fps));

        resolve({
          width,
          height,
          fps,
          duration,
          totalFrames,
          hasAudio: Boolean(aStream),
        });
      } catch (err) {
        reject(err);
      }
    });
  });
}

function makeEven(n: number, min = 2): number {
  const rounded = Math.round(n);
  const even = rounded - (rounded % 2);
  return Math.max(min, even);
}

function ensureSampleVideo(): Promise<string> {
  if (fs.existsSync(SAMPLE_VIDEO_PATH)) {
    return Promise.resolve(SAMPLE_VIDEO_PATH);
  }

  return new Promise((resolve, reject) => {
    // Generate a 5-second 1280x720 30fps MP4 with crisp moving geometric patterns
    // and a corner watermark ("CLEARFRAME DEMO") for instant testing.
    const filterComplex = [
      'testsrc2=s=1280x720:r=30:d=5,' +
        'drawbox=x=980:y=44:w=252:h=56:color=#ffffff@0.28:t=fill,' +
        'drawbox=x=984:y=48:w=48:h=48:color=#ffffff@0.92:t=fill,' +
        'drawbox=x=1044:y=62:w=172:h=20:color=#ffffff@0.92:t=fill,' +
        'drawbox=x=56:y=616:w=210:h=46:color=#000000@0.55:t=fill,' +
        'drawbox=x=70:y=632:w=180:h=14:color=#ffffff@0.94:t=fill[vout]',
    ].join(';');

    const proc = spawn('ffmpeg', [
      '-y',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:duration=5',
      '-filter_complex',
      filterComplex,
      '-map',
      '[vout]',
      '-map',
      '0:a',
      '-c:v',
      'libx264',
      '-preset',
      'fast',
      '-crf',
      '18',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      '-b:a',
      '128k',
      '-movflags',
      '+faststart',
      SAMPLE_VIDEO_PATH,
    ]);

    let stderr = '';
    proc.stderr.on('data', (d) => {
      stderr += d.toString();
    });

    proc.on('close', (code) => {
      if (code === 0 && fs.existsSync(SAMPLE_VIDEO_PATH)) {
        resolve(SAMPLE_VIDEO_PATH);
      } else {
        reject(new Error(`Không thể tạo video mẫu: ${stderr.slice(-400)}`));
      }
    });
  });
}

async function runVideoJob(jobId: string, config: ProcessJobConfig) {
  const entry = jobs.get(jobId);
  if (!entry) return;

  try {
    entry.status.status = 'probing';
    entry.status.message = 'Đang phân tích luồng video & âm thanh...';
    const info = await probeVideo(entry.inputPath);

    if (entry.cancelled) return;

    const srcW = info.width;
    const srcH = info.height;

    const cropX = Math.max(0, Math.min(srcW - 2, Math.round(config.crop.x)));
    const cropY = Math.max(0, Math.min(srcH - 2, Math.round(config.crop.y)));
    const cropW = makeEven(
      Math.max(16, Math.min(srcW - cropX, config.crop.width))
    );
    const cropH = makeEven(
      Math.max(16, Math.min(srcH - cropY, config.crop.height))
    );

    const outW = makeEven(Math.max(16, config.output.width));
    const outH = makeEven(Math.max(16, config.output.height));
    const crf = Math.max(12, Math.min(32, Math.round(config.output.crf || 18)));
    const keepAudio = Boolean(config.output.keepAudio) && info.hasAudio;

    // Filter watermarks that actually intersect the crop window
    const activeWatermarks: WatermarkRegion[] = (config.watermarks || []).filter(
      (wm) =>
        wm.width >= 2 &&
        wm.height >= 2 &&
        wm.x < cropX + cropW &&
        wm.x + wm.width > cropX &&
        wm.y < cropY + cropH &&
        wm.y + wm.height > cropY
    );

    entry.status.totalFrames = info.totalFrames;

    const vfChain = `crop=${cropW}:${cropH}:${cropX}:${cropY},scale=${outW}:${outH}:flags=lanczos`;

    if (activeWatermarks.length === 0) {
      // Fast direct FFmpeg crop + scale + encode path
      entry.status.status = 'encoding';
      entry.status.message = 'Đang cắt khung hình & mã hóa MP4...';

      await new Promise<void>((resolve, reject) => {
        const args = [
          '-y',
          '-i',
          entry.inputPath,
          '-vf',
          vfChain,
          '-c:v',
          'libx264',
          '-preset',
          'fast',
          '-crf',
          String(crf),
          '-pix_fmt',
          'yuv420p',
          ...(keepAudio ? ['-c:a', 'aac', '-b:a', '192k'] : ['-an']),
          '-movflags',
          '+faststart',
          '-progress',
          'pipe:1',
          '-nostats',
          entry.outputPath,
        ];

        const proc = spawn('ffmpeg', args);
        entry.cancelFn = () => proc.kill('SIGKILL');

        let stderr = '';
        proc.stdout.on('data', (chunk) => {
          const text = chunk.toString();
          const match = text.match(/frame=(\d+)/);
          if (match) {
            const frame = Number(match[1]);
            entry.status.currentFrame = frame;
            entry.status.progress = Math.min(
              99,
              Math.round((frame / Math.max(1, info.totalFrames)) * 100)
            );
          }
        });
        proc.stderr.on('data', (d) => {
          stderr += d.toString();
        });
        proc.on('close', (code) => {
          if (entry.cancelled) return resolve();
          if (code === 0) resolve();
          else reject(new Error(stderr.slice(-500) || 'Lỗi mã hóa FFmpeg.'));
        });
      });
    } else {
      // Frame-by-frame sharp non-blurry watermark reconstruction + FFmpeg crop/scale/audio mux
      entry.status.status = 'processing';
      entry.status.message = 'Đang xóa watermark sắc nét từng khung hình...';

      const frameBytes = srcW * srcH * 3;
      const decodeProc = spawn('ffmpeg', [
        '-v',
        'error',
        '-i',
        entry.inputPath,
        '-f',
        'rawvideo',
        '-pix_fmt',
        'rgb24',
        'pipe:1',
      ]);

      const encodeArgs = [
        '-y',
        '-f',
        'rawvideo',
        '-pix_fmt',
        'rgb24',
        '-s',
        `${srcW}x${srcH}`,
        '-r',
        String(info.fps),
        '-i',
        'pipe:0',
        ...(keepAudio ? ['-i', entry.inputPath] : []),
        '-map',
        '0:v:0',
        ...(keepAudio
          ? ['-map', '1:a:0', '-c:a', 'aac', '-b:a', '192k', '-shortest']
          : ['-an']),
        '-vf',
        vfChain,
        '-c:v',
        'libx264',
        '-preset',
        'fast',
        '-crf',
        String(crf),
        '-pix_fmt',
        'yuv420p',
        '-movflags',
        '+faststart',
        entry.outputPath,
      ];

      const encodeProc = spawn('ffmpeg', encodeArgs);

      let encodeStderr = '';
      let decodeStderr = '';
      encodeProc.stderr.on('data', (d) => {
        encodeStderr += d.toString();
      });
      decodeProc.stderr.on('data', (d) => {
        decodeStderr += d.toString();
      });

      entry.cancelFn = () => {
        decodeProc.kill('SIGKILL');
        encodeProc.kill('SIGKILL');
      };

      const encodeDone = new Promise<void>((resolve, reject) => {
        encodeProc.on('close', (code) => {
          if (entry.cancelled) return resolve();
          if (code === 0) resolve();
          else
            reject(
              new Error(encodeStderr.slice(-500) || 'Lỗi đóng gói video MP4.')
            );
        });
      });

      // Sliding window of raw frames for temporal clean-plate recovery
      const windowRadius = 2; // keeps up to 5 frames in memory
      const frameQueue: Uint8Array[] = [];
      let processedCount = 0;

      const processAndWriteHead = async (targetIdx: number) => {
        const currBuf = frameQueue[targetIdx];
        const neighbors = [];
        for (let i = 0; i < frameQueue.length; i++) {
          if (i === targetIdx) continue;
          neighbors.push({
            data: frameQueue[i],
            width: srcW,
            height: srcH,
            channels: 3 as const,
          });
        }

        // Work on a copy so neighbor frames remain clean unedited references
        const outBuf = new Uint8Array(currBuf);
        removeWatermarksFromFrame(
          { data: outBuf, width: srcW, height: srcH, channels: 3 },
          activeWatermarks,
          neighbors
        );

        const ok = encodeProc.stdin.write(outBuf);
        if (!ok) {
          await once(encodeProc.stdin, 'drain');
        }

        processedCount++;
        entry.status.currentFrame = processedCount;
        entry.status.progress = Math.min(
          97,
          Math.round((processedCount / Math.max(1, info.totalFrames)) * 96)
        );
      };

      let accumulator = Buffer.alloc(0);

      for await (const chunk of decodeProc.stdout) {
        if (entry.cancelled) break;
        accumulator = Buffer.concat([accumulator, chunk as Buffer]);

        while (accumulator.length >= frameBytes) {
          if (entry.cancelled) break;
          const rawFrame = new Uint8Array(
            accumulator.subarray(0, frameBytes)
          );
          accumulator = accumulator.subarray(frameBytes);

          frameQueue.push(rawFrame);
          // Wait until we have enough lookahead frames
          if (frameQueue.length > windowRadius * 2) {
            await processAndWriteHead(windowRadius);
            frameQueue.shift();
          } else if (
            frameQueue.length > windowRadius &&
            processedCount < windowRadius
          ) {
            // Drain initial leading frames once lookahead fills past center
            await processAndWriteHead(processedCount);
          }
        }
      }

      if (!entry.cancelled) {
        // Flush remaining frames in queue
        const startIdx = Math.min(processedCount, windowRadius);
        for (let i = startIdx; i < frameQueue.length; i++) {
          if (entry.cancelled) break;
          await processAndWriteHead(i);
        }
      }

      entry.status.status = 'encoding';
      entry.status.message = 'Đang hoàn tất file MP4 & âm thanh...';
      entry.status.progress = Math.max(entry.status.progress, 97);
      encodeProc.stdin.end();

      await encodeDone;
      if (decodeStderr && !fs.existsSync(entry.outputPath)) {
        throw new Error(decodeStderr.slice(-400));
      }
    }

    if (entry.cancelled) {
      entry.status.status = 'cancelled';
      entry.status.message = 'Đã hủy xử lý video.';
      return;
    }

    const stat = fs.statSync(entry.outputPath);
    entry.status.status = 'completed';
    entry.status.progress = 100;
    entry.status.outputSizeBytes = stat.size;
    entry.status.message = 'Hoàn tất! Video đã sẵn sàng tải xuống.';
    scheduleCleanup(jobId);
  } catch (err) {
    if (entry.cancelled) {
      entry.status.status = 'cancelled';
      entry.status.message = 'Đã hủy xử lý video.';
    } else {
      entry.status.status = 'error';
      entry.status.error =
        err instanceof Error ? err.message : 'Lỗi xử lý video không xác định.';
      entry.status.message = entry.status.error;
    }
    safeUnlink(entry.inputPath);
    scheduleCleanup(jobId, 5 * 60 * 1000);
  } finally {
    // Input file no longer needed once processing finishes
    safeUnlink(entry.inputPath);
  }
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '10mb' }));

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true });
  });

  app.get('/api/sample-video', async (_req, res) => {
    try {
      const samplePath = await ensureSampleVideo();
      res.setHeader('Content-Type', 'video/mp4');
      res.setHeader(
        'Content-Disposition',
        'inline; filename="clearframe-sample.mp4"'
      );
      fs.createReadStream(samplePath).pipe(res);
    } catch (err) {
      res.status(500).json({
        error:
          err instanceof Error ? err.message : 'Không thể tạo video mẫu.',
      });
    }
  });

  app.post('/api/process-video', upload.single('video'), async (req, res) => {
    if (!req.file) {
      res.status(400).json({ error: 'Vui lòng tải lên tệp video MP4.' });
      return;
    }

    let config: ProcessJobConfig;
    try {
      config = JSON.parse(req.body.config || '{}');
      if (!config.crop || !config.output) {
        throw new Error('Thiếu cấu hình cắt khung hoặc độ phân giải.');
      }
    } catch (err) {
      safeUnlink(req.file.path);
      res.status(400).json({
        error:
          err instanceof Error ? err.message : 'Cấu hình xử lý không hợp lệ.',
      });
      return;
    }

    const jobId = crypto.randomUUID();
    const outputPath = path.join(OUTPUT_DIR, `${jobId}.mp4`);
    const baseName = path.parse(req.file.originalname || 'video').name;

    const entry: JobEntry = {
      status: {
        id: jobId,
        status: 'queued',
        progress: 0,
        currentFrame: 0,
        totalFrames: 0,
        message: 'Đang khởi tạo tác vụ xử lý...',
      },
      inputPath: req.file.path,
      outputPath,
      filename: `${baseName}-clean.mp4`,
      cancelled: false,
      createdAt: Date.now(),
    };

    jobs.set(jobId, entry);
    void runVideoJob(jobId, config);

    res.json({ jobId });
  });

  app.get('/api/jobs/:jobId', (req, res) => {
    const entry = jobs.get(req.params.jobId);
    if (!entry) {
      res.status(404).json({ error: 'Không tìm thấy tác vụ xử lý.' });
      return;
    }
    res.json(entry.status);
  });

  app.post('/api/jobs/:jobId/cancel', (req, res) => {
    const entry = jobs.get(req.params.jobId);
    if (!entry) {
      res.status(404).json({ error: 'Không tìm thấy tác vụ xử lý.' });
      return;
    }
    entry.cancelled = true;
    entry.cancelFn?.();
    entry.status.status = 'cancelled';
    entry.status.message = 'Đã hủy xử lý video.';
    res.json({ ok: true });
  });

  app.get('/api/jobs/:jobId/download', (req, res) => {
    const entry = jobs.get(req.params.jobId);
    if (
      !entry ||
      entry.status.status !== 'completed' ||
      !fs.existsSync(entry.outputPath)
    ) {
      res.status(404).json({ error: 'Video xuất chưa sẵn sàng hoặc đã hết hạn.' });
      return;
    }
    const inline = req.query.inline === '1';
    res.setHeader('Content-Type', 'video/mp4');
    res.setHeader(
      'Content-Disposition',
      `${inline ? 'inline' : 'attachment'}; filename="${encodeURIComponent(entry.filename)}"`
    );
    fs.createReadStream(entry.outputPath).pipe(res);
  });

  // --- Authenticated Persistent Video Archive Endpoints ---
  app.post('/api/archive/save-job/:jobId', async (req, res) => {
    const uid = await verifyFirebaseRequest(req);
    if (!uid) {
      res.status(401).json({ error: 'Vui lòng đăng nhập để lưu vào kho lưu trữ.' });
      return;
    }
    const entry = jobs.get(req.params.jobId);
    if (
      !entry ||
      entry.status.status !== 'completed' ||
      !fs.existsSync(entry.outputPath)
    ) {
      res.status(404).json({ error: 'Video xuất chưa sẵn sàng hoặc đã hết hạn.' });
      return;
    }

    const archiveFileId = crypto.randomUUID();
    const userDir = path.join(ARCHIVE_DIR, uid);
    fs.mkdirSync(userDir, { recursive: true });
    const destPath = path.join(userDir, `${archiveFileId}.mp4`);
    fs.copyFileSync(entry.outputPath, destPath);
    const stat = fs.statSync(destPath);
    res.json({ archiveFileId, sizeBytes: stat.size });
  });

  app.post('/api/archive/upload', upload.single('video'), async (req, res) => {
    const uid = await verifyFirebaseRequest(req);
    if (!uid) {
      if (req.file) safeUnlink(req.file.path);
      res.status(401).json({ error: 'Vui lòng đăng nhập để lưu vào kho lưu trữ.' });
      return;
    }
    const file = req.file || (req as unknown as { files?: Array<Express.Multer.File> }).files?.[0];
    if (!file) {
      res.status(400).json({ error: 'Thiếu tệp media.' });
      return;
    }

    const ext = path.extname(file.originalname || '.mp4').toLowerCase() || '.mp4';
    const archiveFileId = crypto.randomUUID();
    const userDir = path.join(ARCHIVE_DIR, uid);
    fs.mkdirSync(userDir, { recursive: true });
    const destPath = path.join(userDir, `${archiveFileId}${ext}`);
    fs.copyFileSync(file.path, destPath);
    safeUnlink(file.path);
    const stat = fs.statSync(destPath);
    res.json({ archiveFileId: `${archiveFileId}${ext}`, sizeBytes: stat.size });
  });

  app.get('/api/archive/:archiveFileId', async (req, res) => {
    const uid = await verifyFirebaseRequest(req);
    if (!uid) {
      res.status(401).json({ error: 'Không có quyền truy cập kho lưu trữ.' });
      return;
    }
    const archiveFileId = req.params.archiveFileId;
    // Allow extensions in archiveFileId (e.g. uuid.mp4 or uuid.png)
    const baseId = archiveFileId.replace(/\.[^/.]+$/, '');
    if (!isSafeId(baseId)) {
      res.status(400).json({ error: 'Mã tệp lưu trữ không hợp lệ.' });
      return;
    }

    const userDir = path.join(ARCHIVE_DIR, uid);
    let filePath = path.join(userDir, archiveFileId);
    if (!fs.existsSync(filePath)) {
      // Search for any extension matching baseId
      const files = fs.readdirSync(userDir);
      const match = files.find((f) => f.startsWith(baseId));
      if (match) {
        filePath = path.join(userDir, match);
      }
    }

    if (!fs.existsSync(filePath)) {
      res.status(404).json({ error: 'Không tìm thấy tệp trong kho lưu trữ.' });
      return;
    }

    const stat = fs.statSync(filePath);
    const ext = path.extname(filePath).toLowerCase();
    const contentType =
      ext === '.png'
        ? 'image/png'
        : ext === '.jpg' || ext === '.jpeg'
          ? 'image/jpeg'
          : ext === '.webp'
            ? 'image/webp'
            : 'video/mp4';

    res.setHeader('Content-Type', contentType);
    res.setHeader('Content-Length', stat.size);
    fs.createReadStream(filePath).pipe(res);
  });

  app.delete('/api/archive/:archiveFileId', async (req, res) => {
    const uid = await verifyFirebaseRequest(req);
    if (!uid) {
      res.status(401).json({ error: 'Không có quyền xóa tệp lưu trữ.' });
      return;
    }
    const archiveFileId = req.params.archiveFileId;
    const baseId = archiveFileId.replace(/\.[^/.]+$/, '');
    if (!isSafeId(baseId)) {
      res.status(400).json({ error: 'Mã tệp lưu trữ không hợp lệ.' });
      return;
    }
    const userDir = path.join(ARCHIVE_DIR, uid);
    if (fs.existsSync(userDir)) {
      const files = fs.readdirSync(userDir);
      for (const f of files) {
        if (f.startsWith(baseId)) {
          safeUnlink(path.join(userDir, f));
        }
      }
    }
    res.json({ ok: true });
  });

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`ClearFrame Studio server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer();
