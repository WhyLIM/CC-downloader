import fs from 'fs';
import path from 'path';
import JSZip from 'jszip';
import { writeMidiFromJson } from './midi.js';
import { writeMusicXmlFromJson } from './musicxml.js';
import { logError } from './utils.js';

/**
 * 下载 ccmz 文件，解析其中的 MIDI 数据，保存为 .mid / .json / .musicxml 文件。
 * 返回 { midPath, jsonPath, musicxmlPath }，失败返回 null。
 */
export async function parseCcmzAndSaveMidi(ccmzUrl, outputDir, fileBaseName) {
  try {
    // 下载 ccmz 文件
    const resp = await fetch(ccmzUrl, { signal: AbortSignal.timeout(30_000) });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const buffer = Buffer.from(await resp.arrayBuffer());

    if (!buffer || buffer.length < 2) {
      console.warn('[WARN] ccmz 文件为空或过小');
      return null;
    }

    const version = buffer[0];
    const data = buffer.subarray(1);

    if (version === 1) {
      // v1: 直接是 zip，内含 data.mid
      const zip = await JSZip.loadAsync(data);
      const midData = await zip.file('data.mid')?.async('uint8array');
      if (!midData) throw new Error('v1 zip 中未找到 data.mid');

      const midPath = path.join(outputDir, `${fileBaseName}.mid`);
      fs.writeFileSync(midPath, Buffer.from(midData));
      console.log(`[INFO] MIDI 已保存 (v1): ${midPath}`);
      return { midPath };
    }

    if (version === 2) {
      // v2: 简单异或混淆后是 zip，内含 midi.json
      const decoded = Buffer.from(
        Array.from(data).map(v => v % 2 === 0 ? v + 1 : v - 1)
      );
      const zip = await JSZip.loadAsync(decoded);
      const midiJsonStr = await zip.file('midi.json')?.async('string');
      if (!midiJsonStr) throw new Error('v2 zip 中未找到 midi.json');

      const midiData = JSON.parse(midiJsonStr);

      const midPath = path.join(outputDir, `${fileBaseName}.mid`);
      writeMidiFromJson(midiData, midPath);
      console.log(`[INFO] MIDI 已保存 (v2): ${midPath}`);

      const jsonPath = path.join(outputDir, `${fileBaseName}.json`);
      fs.writeFileSync(jsonPath, JSON.stringify(midiData, null, 2), 'utf-8');
      console.log(`[INFO] JSON 已保存 (v2): ${jsonPath}`);

      const musicxmlPath = path.join(outputDir, `${fileBaseName}.musicxml`);
      writeMusicXmlFromJson(midiData, musicxmlPath);
      console.log(`[INFO] MusicXML 已保存 (v2): ${musicxmlPath}`);

      return { midPath, jsonPath, musicxmlPath };
    }

    console.warn(`[WARN] 未知的 ccmz 版本号: ${version}`);
    return null;
  } catch (err) {
    const msg = `解析 ccmz / 生成 MIDI 失败: ${ccmzUrl}\n${err.stack || err.message}`;
    console.error(msg);
    logError(msg);
    return null;
  }
}
