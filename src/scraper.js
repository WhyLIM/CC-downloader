import * as cheerio from 'cheerio';

/**
 * 使用 fetch 获取 HTML，解析 iframe#ai-score 的 src 和页面标题。
 * 返回 { iframeSrc, title }，失败返回 null。
 */
export async function getHtmlAndExtractIframeSrc(link, maxRetries = 3) {
  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    try {
      const resp = await fetch(link, {
        signal: AbortSignal.timeout(20_000),
        redirect: 'follow',
      });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const html = await resp.text();
      const $ = cheerio.load(html);

      // 提取标题：优先 h1，其次 title 标签
      let title = $('h1').first().text().trim();
      if (!title) {
        title = $('title').text().trim();
        // title 格式通常是 "xxx钢琴谱-yyy-虫虫钢琴"，取第一段
        if (title.includes('钢琴谱')) {
          title = title.split('钢琴谱')[0].trim();
        }
      }

      const src = $('iframe#ai-score').attr('src');
      if (src) {
        return { iframeSrc: src, title: title || 'Unknown' };
      }
      console.warn(`[WARN] 未找到 id='ai-score' 的 iframe：${link}`);
      return null;
    } catch (err) {
      const name = err.name || err.constructor?.name || 'Error';
      console.warn(`[WARN] ${name} (尝试 ${attempt}/${maxRetries}): ${link}`);
      if (attempt < maxRetries) {
        await new Promise(r => setTimeout(r, 3000));
        continue;
      }
      console.error(`[ERROR] ${name}，重试 ${maxRetries} 次后仍失败: ${link}`);
      return null;
    }
  }
  return null;
}

/**
 * 从 iframe src 中提取 ccmz 文件的实际下载地址。
 * iframe src 形如: /sheetplayer/web.html?jianpuMode=0&url=https://...xxx.ccmz
 */
export function extractCcmzUrl(iframeSrc) {
  if (!iframeSrc) return null;
  try {
    const url = new URL(iframeSrc, 'https://example.com');
    return url.searchParams.get('url') || null;
  } catch {
    return null;
  }
}
