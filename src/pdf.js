import fs from 'fs';
import path from 'path';
import { chromium } from 'playwright';
import { sanitizeFilename, logError } from './utils.js';

/**
 * 使用 Playwright 打开 sheetplayer 页面，等待 SVG 渲染完成后生成 PDF。
 * @param {string} url - sheet player 页面完整 URL
 * @param {string} outputSuffix - 文件名后缀（"五线谱"/"简谱"）
 * @param {string} outputDir - 输出根目录
 * @param {string|null} existingFolderName - 已创建的文件夹名
 * 返回 { folderName, folderPath, pdfPath }，失败时 pdfPath 为 null。
 */
export async function savePageAsPdf(url, outputSuffix, outputDir = '.', existingFolderName = null) {
  const browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });
  const context = await browser.newContext({
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
    viewport: { width: 1280, height: 900 },
    extraHTTPHeaders: { 'Referer': 'https://www.gangqinpu.com/' },
  });
  const page = await context.newPage();
  let folderName = existingFolderName;

  try {
    console.log(`[INFO] 打开页面: ${url}`);
    await page.goto(url, { waitUntil: 'networkidle', timeout: 60_000 });

    // 等待 SVG 渲染完成
    await page.waitForFunction(() => {
      const svg = document.querySelector('svg.scorefont');
      return svg && svg.innerHTML.length > 1000;
    }, { timeout: 30_000 });

    console.log(`[INFO] SVG 已渲染，开始生成 PDF`);

    // 从 SVG 中提取标题
    const titleText = await page.evaluate(() => {
      const el = document.querySelector("svg text[text-anchor='middle']");
      return el ? el.textContent.trim() : null;
    });

    if (!folderName) {
      folderName = titleText ? sanitizeFilename(titleText) : 'Unknown';
    }

    const folderPath = path.join(outputDir, folderName);
    fs.mkdirSync(folderPath, { recursive: true });

    // 页面处理：隐藏无关元素，设置打印样式
    await page.evaluate(() => {
      // 移除 canvas 和二维码
      const canvas = document.querySelector('canvas.waterfall');
      if (canvas) canvas.remove();
      const qr = document.querySelector('#qrcode');
      if (qr) qr.remove();

      // 移除所有 .print 元素
      document.querySelectorAll('.print').forEach(el => el.remove());

      // 注入打印样式：A4 纸张，SVG 自动缩放
      const style = document.createElement('style');
      style.textContent = `
        @media print {
          * { margin: 0; padding: 0; box-sizing: border-box; }
          body { background: white !important; }
          #app { width: 100% !important; }
          #container { padding: 0 !important; margin: 0 !important; }
          svg.scorefont {
            width: 100% !important;
            max-width: 100% !important;
            height: auto !important;
            display: block !important;
            page-break-inside: avoid;
          }
        }
      `;
      document.head.appendChild(style);
    });

    const fileName = sanitizeFilename(`${folderName}-${outputSuffix}.pdf`);
    const pdfPath = path.join(folderPath, fileName);

    // 标准 A4 纸张尺寸
    await page.pdf({
      path: pdfPath,
      format: 'A4',
      margin: { top: '10mm', bottom: '10mm', left: '10mm', right: '10mm' },
      printBackground: true,
      landscape: false,
    });

    console.log(`[INFO] PDF 已生成 (A4): ${pdfPath}`);
    return { folderName, folderPath, pdfPath };
  } catch (err) {
    const msg = `PDF 生成失败 (${url}): ${err.message}`;
    console.warn(`[WARN] ${msg}`);
    logError(msg);
    return folderName
      ? { folderName, folderPath: path.join(outputDir, folderName), pdfPath: null }
      : { folderName: null, folderPath: null, pdfPath: null };
  } finally {
    await context.close();
    await browser.close();
  }
}
