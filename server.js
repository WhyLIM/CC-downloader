import express from 'express';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import JSZip from 'jszip';
import { processLinks } from './src/index.js';
import { logError } from './src/utils.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
const PORT = 3000;

// 输出目录
const OUTPUT_DIR = path.join(__dirname, 'downloads');

// 记录每个文件夹的过期时间: { folderName: expireTimestamp }
const expiryRegistry = new Map();

app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));
// 静态服务 downloads 目录，使文件可通过 /downloads/... 直接下载
app.use('/downloads', express.static(OUTPUT_DIR));

// ─── 首页 ───
app.get('/', (_req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

// ─── POST /api/download ───
// 请求体: { urls, types, cleanupMinutes }
app.post('/api/download', async (req, res) => {
  const { urls, types = ['staff', 'jianpu', 'midi', 'musicxml'], cleanupMinutes = 60 } = req.body;
  if (!urls || !Array.isArray(urls) || urls.length === 0) {
    return res.status(400).json({ error: '请提供 urls 数组' });
  }

  fs.mkdirSync(OUTPUT_DIR, { recursive: true });

  try {
    const rawResults = await processLinks(urls, OUTPUT_DIR);

    // 组装前端需要的格式
    const results = rawResults.map(r => {
      const item = {
        success: r.success,
        folder: r.folderName,
        url: r.url || null,
        error: r.error || null,
        files: [],
      };

      if (r.success && r.folderName) {
        const folderPath = path.join(OUTPUT_DIR, r.folderName);
        if (fs.existsSync(folderPath)) {
          const allFiles = fs.readdirSync(folderPath);

          // 根据用户选择的类型过滤文件
          const filtered = allFiles.filter(f => {
            if (types.includes('staff') && f.includes('五线谱') && f.endsWith('.pdf')) return true;
            if (types.includes('jianpu') && f.includes('简谱') && f.endsWith('.pdf')) return true;
            if (types.includes('midi') && f.endsWith('.mid')) return true;
            if (types.includes('musicxml') && f.endsWith('.musicxml')) return true;
            // json 附属于 midi
            if (types.includes('midi') && f.endsWith('.json')) return true;
            return false;
          });

          item.files = filtered.map(f => ({
            name: f,
            url: `/downloads/${encodeURIComponent(r.folderName)}/${encodeURIComponent(f)}`,
            size: fs.statSync(path.join(folderPath, f)).size,
          }));
        }

        // 注册过期时间
        if (cleanupMinutes > 0) {
          expiryRegistry.set(r.folderName, Date.now() + cleanupMinutes * 60_000);
        }
      }

      return item;
    });

    res.json({ results });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message });
  }
});

// ─── POST /api/cleanup — 手动清理全部文件 ───
app.post('/api/cleanup', (_req, res) => {
  let removed = 0;
  try {
    if (fs.existsSync(OUTPUT_DIR)) {
      const folders = fs.readdirSync(OUTPUT_DIR);
      for (const f of folders) {
        const fp = path.join(OUTPUT_DIR, f);
        const stat = fs.statSync(fp);
        if (stat.isDirectory()) {
          fs.rmSync(fp, { recursive: true, force: true });
          removed++;
        }
      }
    }
    expiryRegistry.clear();
    console.log(`[CLEANUP] 手动清理: 删除 ${removed} 个文件夹`);
    res.json({ removed });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message });
  }
});

// ─── GET /api/download/:folder — 文件列表 ───
app.get('/api/download/:folder', (req, res) => {
  const folderPath = path.join(OUTPUT_DIR, req.params.folder);
  if (!fs.existsSync(folderPath)) {
    return res.status(404).json({ error: '文件夹不存在' });
  }
  const files = fs.readdirSync(folderPath).map(f => ({
    name: f,
    size: fs.statSync(path.join(folderPath, f)).size,
    url: `/downloads/${encodeURIComponent(req.params.folder)}/${encodeURIComponent(f)}`,
  }));
  res.json({ folder: req.params.folder, files });
});

// ─── GET /api/download/:folder/zip — 单个文件夹打包下载 ───
// 查询参数 types=staff,jianpu,midi,musicxml 控制包含哪些文件
app.get('/api/download/:folder/zip', async (req, res) => {
  const folderPath = path.join(OUTPUT_DIR, req.params.folder);
  if (!fs.existsSync(folderPath)) {
    return res.status(404).json({ error: '文件夹不存在' });
  }

  const types = (req.query.types || '').split(',').filter(Boolean);
  const allTypes = ['staff', 'jianpu', 'midi', 'musicxml'];

  try {
    const zip = new JSZip();
    const files = fs.readdirSync(folderPath).filter(f => {
      if (types.length === 0) return true; // 未指定则全部
      return filterFileByType(f, types);
    });

    for (const f of files) {
      const filePath = path.join(folderPath, f);
      const stat = fs.statSync(filePath);
      if (stat.isFile()) {
        zip.file(f, fs.readFileSync(filePath));
      }
    }

    const zipBuffer = await zip.generateAsync({ type: 'nodebuffer' });
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(req.params.folder)}.zip"`);
    res.send(zipBuffer);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message });
  }
});

// ─── POST /api/zip-all — 全部曲谱打包下载 ───
// 请求体: { folders: ['folder1', 'folder2'], types: ['staff', 'musicxml'] }
app.post('/api/zip-all', async (req, res) => {
  const { folders, types = [] } = req.body;
  if (!folders || !Array.isArray(folders) || folders.length === 0) {
    return res.status(400).json({ error: '请提供 folders 数组' });
  }

  try {
    const zip = new JSZip();
    for (const folder of folders) {
      const folderPath = path.join(OUTPUT_DIR, folder);
      if (!fs.existsSync(folderPath)) continue;

      const files = fs.readdirSync(folderPath).filter(f => {
        if (types.length === 0) return true;
        return filterFileByType(f, types);
      });

      for (const f of files) {
        const filePath = path.join(folderPath, f);
        const stat = fs.statSync(filePath);
        if (stat.isFile()) {
          zip.file(`${folder}/${f}`, fs.readFileSync(filePath));
        }
      }
    }

    const zipBuffer = await zip.generateAsync({ type: 'nodebuffer' });
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="scores.zip"`);
    res.send(zipBuffer);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message });
  }
});

// 根据文件类型过滤文件名
function filterFileByType(filename, types) {
  if (types.includes('staff') && filename.includes('五线谱') && filename.endsWith('.pdf')) return true;
  if (types.includes('jianpu') && filename.includes('简谱') && filename.endsWith('.pdf')) return true;
  if (types.includes('midi') && (filename.endsWith('.mid') || filename.endsWith('.json'))) return true;
  if (types.includes('musicxml') && filename.endsWith('.musicxml')) return true;
  return false;
}

// ─── 文件自动清理 ───
function cleanupExpiredFiles() {
  const now = Date.now();
  for (const [folder, expireAt] of expiryRegistry) {
    if (now >= expireAt) {
      const folderPath = path.join(OUTPUT_DIR, folder);
      try {
        if (fs.existsSync(folderPath)) {
          fs.rmSync(folderPath, { recursive: true, force: true });
          console.log(`[CLEANUP] 已清理过期文件夹: ${folder}`);
        }
        expiryRegistry.delete(folder);
      } catch (err) {
        console.error(`[CLEANUP] 清理失败: ${folder}`, err.message);
        logError(`清理失败: ${folder}\n${err.stack}`);
      }
    }
  }
}

// 每 5 分钟检查一次过期文件
setInterval(cleanupExpiredFiles, 5 * 60_000);

app.listen(PORT, () => {
  console.log(`[INFO] 服务已启动: http://localhost:${PORT}`);
  console.log(`[INFO] API: POST http://localhost:${PORT}/api/download`);
  console.log(`[INFO] 文件浏览: http://localhost:${PORT}/downloads/`);
  console.log(`[INFO] 过期文件每 5 分钟自动检查清理`);
});
