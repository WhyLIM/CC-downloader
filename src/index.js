import fs from 'fs';
import path from 'path';
import { getHtmlAndExtractIframeSrc, extractCcmzUrl } from './scraper.js';
import { parseCcmzAndSaveMidi } from './ccmz.js';
import { savePageAsPdf } from './pdf.js';
import { logError, sanitizeFilename } from './utils.js';

const BASE_URL = 'https://www.gangqinpu.com';

/**
 * 处理单个链接：抓取页面 → 生成 PDF → 下载解析 ccmz。
 * 返回结果对象 { success, folderName, files, error }。
 */
export async function processLink(link, outputDir = '.') {
  const result = { success: false, folderName: null, url: link, files: [], error: null };

  try {
    // 1. 获取 iframe src 和标题
    const pageData = await getHtmlAndExtractIframeSrc(link);
    if (!pageData) {
      result.error = '无法获取页面内容，请检查链接是否正确';
      logError(`Failed to extract iframe src for ${link}`);
      return result;
    }

    const { iframeSrc, title } = pageData;

    // 2. 提取 ccmz 下载地址
    const ccmzUrl = extractCcmzUrl(iframeSrc);
    if (ccmzUrl) {
      console.log(`[INFO] ccmz 地址: ${ccmzUrl}`);
    } else {
      console.warn('[WARN] 未能从 iframe src 中提取 ccmz 地址');
    }

    // 3. 创建输出文件夹
    result.folderName = sanitizeFilename(title);
    const folderPath = path.join(outputDir, result.folderName);
    fs.mkdirSync(folderPath, { recursive: true });

    // 4. 生成五线谱 PDF（尽力而为）
    const fullUrl = BASE_URL + iframeSrc;
    try {
      const staffResult = await savePageAsPdf(fullUrl, '五线谱', outputDir, result.folderName);
      if (staffResult?.pdfPath) {
        result.files.push(staffResult.pdfPath);
        console.log(`[INFO] 五线谱 PDF 已生成`);
      }
    } catch (err) {
      console.warn(`[WARN] 五线谱 PDF 生成失败: ${err.message}`);
    }

    // 5. 生成简谱 PDF（尽力而为）
    try {
      let simplifiedUrl;
      if (fullUrl.includes('jianpuMode=0')) {
        simplifiedUrl = fullUrl.replace('jianpuMode=0', 'jianpuMode=1');
      } else {
        const sep = fullUrl.includes('?') ? '&' : '?';
        simplifiedUrl = fullUrl + `${sep}jianpuMode=1`;
      }
      const jianpuResult = await savePageAsPdf(simplifiedUrl, '简谱', outputDir, result.folderName);
      if (jianpuResult?.pdfPath) {
        result.files.push(jianpuResult.pdfPath);
        console.log(`[INFO] 简谱 PDF 已生成`);
      }
    } catch (err) {
      console.warn(`[WARN] 简谱 PDF 生成失败: ${err.message}`);
    }

    // 6. 下载并解析 ccmz（生成 MIDI / MusicXML）
    if (ccmzUrl) {
      const midiResult = await parseCcmzAndSaveMidi(ccmzUrl, folderPath, result.folderName);
      if (midiResult) {
        Object.values(midiResult).forEach(p => result.files.push(p));
      }
    }

    // 只要有文件生成就算成功
    result.success = result.files.length > 0;
    if (!result.success) {
      result.error = '未能生成任何文件';
    }
  } catch (err) {
    result.error = err.message;
    const msg = `Error while processing link: ${link}\n${err.stack || err.message}`;
    console.error(msg);
    logError(msg);
  }

  return result;
}

/**
 * 批量处理多个链接。
 */
export async function processLinks(links, outputDir = '.') {
  const results = [];
  for (const link of links) {
    console.log(`\n${'='.repeat(60)}`);
    console.log(`[INFO] Processing ${link}`);
    console.log('='.repeat(60));
    results.push(await processLink(link, outputDir));
  }
  return results;
}
