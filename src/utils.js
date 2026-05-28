import fs from 'fs';

const LOG_FILE = 'error_log.txt';

/**
 * 将整数编码为 MIDI 变长数量（Variable-Length Quantity）
 */
export function encodeVLQ(value) {
  if (value < 0) value = 0;
  const result = [value & 0x7F];
  value >>= 7;
  while (value) {
    result.push((value & 0x7F) | 0x80);
    value >>= 7;
  }
  return Buffer.from(result.reverse());
}

/**
 * 清理文件名中的非法字符
 */
export function sanitizeFilename(name) {
  const invalid = /[\\/:*?"<>|]/g;
  const cleaned = name.replace(invalid, '_').trim();
  return cleaned || 'Unknown';
}

/**
 * 将错误信息（带时间戳）写入日志文件
 */
export function logError(message) {
  try {
    const ts = new Date().toISOString().replace('T', ' ').slice(0, 19);
    fs.appendFileSync(LOG_FILE, `[${ts}] ${message}\n`, 'utf-8');
  } catch { /* 忽略日志写入失败 */ }
}

/**
 * XML 特殊字符转义
 */
export function escapeXml(str) {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
