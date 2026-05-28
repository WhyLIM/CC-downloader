import fs from 'fs';
import { encodeVLQ } from './utils.js';

/**
 * 修正 midi.json 中不符合标准 MIDI 长度的事件字节。
 * Program Change (0xC0-0xCF) 和 Channel Aftertouch (0xD0-0xDF)
 * 在 midi.json 中被统一存为 3 字节，但标准 MIDI 中它们只有 2 字节。
 */
function fixEventBytes(raw) {
  if (!raw || raw.length < 2) return raw;
  const statusHi = raw[0] & 0xF0;
  if ((statusHi === 0xC0 || statusHi === 0xD0) && raw.length > 2) {
    return raw.subarray(0, 2);
  }
  return raw;
}

/**
 * 将已排序的 { tick, bytes } 列表编码为一条完整的 MIDI 轨道数据
 */
function buildTrackBytes(sortedEvents) {
  const parts = [];
  let prevTick = 0;
  for (const { tick, bytes } of sortedEvents) {
    const fixed = fixEventBytes(bytes);
    const delta = tick - prevTick;
    parts.push(encodeVLQ(delta), fixed);
    prevTick = tick;
  }
  // End of Track
  parts.push(encodeVLQ(0), Buffer.from([0xFF, 0x2F, 0x00]));
  return Buffer.concat(parts);
}

/**
 * 写入大端序 32 位无符号整数
 */
function writeUInt32BE(value) {
  const buf = Buffer.alloc(4);
  buf.writeUInt32BE(value, 0);
  return buf;
}

/**
 * 写入大端序 16 位无符号整数
 */
function writeUInt16BE(value) {
  const buf = Buffer.alloc(2);
  buf.writeUInt16BE(value, 0);
  return buf;
}

/**
 * 将 v2 格式的 midi.json 数据无损写成标准 .mid 文件（Format 1）
 */
export function writeMidiFromJson(midiData, outputPath) {
  const ticksPerBeat = midiData.ticksPerBeat ?? midiData.ppq ?? 480;
  const events = midiData.events ?? [];
  const tracksInfo = midiData.tracks ?? [];
  const tempos = midiData.tempos ?? [];
  const timeSignatures = midiData.timeSignatures ?? [];

  if (!events.length) throw new Error('No event data in midi.json');

  // 计算乐器轨道数
  const maxTrack = Math.max(...events.map(e => e.track ?? 0)) + 1;
  const numTracks = Math.max(tracksInfo.length, maxTrack, 1);

  // 按轨道分组原始事件
  const trackRaw = Array.from({ length: numTracks }, () => []);
  for (const ev of events) {
    let tid = ev.track ?? 0;
    if (tid >= numTracks) tid = numTracks - 1;
    const tick = ev.tick ?? 0;
    const raw = ev.event ? Buffer.from(ev.event) : null;
    if (raw && raw.length > 0) {
      trackRaw[tid].push({ tick, bytes: raw });
    }
  }

  // 为每个乐器轨道补写轨道名元数据
  for (let idx = 0; idx < numTracks; idx++) {
    const prepend = [];
    if (idx < tracksInfo.length) {
      const name = tracksInfo[idx].name || '';
      if (name) {
        const nameBytes = Buffer.from(name, 'utf-8');
        // FF 03 <vlq len> <text>
        prepend.push({
          tick: 0,
          bytes: Buffer.concat([
            Buffer.from([0xFF, 0x03]),
            encodeVLQ(nameBytes.length),
            nameBytes,
          ]),
        });
      }
    }
    trackRaw[idx] = [...prepend, ...trackRaw[idx]];
  }

  // 排序各轨道事件
  for (const trk of trackRaw) {
    trk.sort((a, b) => a.tick - b.tick);
  }

  // 指挥轨道：速度 + 拍号
  const conductorEvents = [];

  // 速度 meta 事件: FF 51 03 <3字节 us_per_beat>
  for (const t of tempos) {
    const tick = t.tick ?? 0;
    const us = t.tempo ?? 500000;
    conductorEvents.push({
      tick,
      bytes: Buffer.from([0xFF, 0x51, 0x03, (us >> 16) & 0xFF, (us >> 8) & 0xFF, us & 0xFF]),
    });
  }

  // 拍号 meta 事件: FF 58 04 <num> <den_pow2> <clocks> <notes>
  for (const ts of timeSignatures) {
    const tick = ts.tick ?? 0;
    const num = ts.numerator ?? 4;
    const den = ts.denominator ?? 4;
    let denExp = 0, d = den;
    while (d > 1) { denExp++; d >>= 1; }
    conductorEvents.push({
      tick,
      bytes: Buffer.from([0xFF, 0x58, 0x04, num, denExp, 24, 8]),
    });
  }

  // 默认 120 BPM
  if (!conductorEvents.length) {
    conductorEvents.push({ tick: 0, bytes: Buffer.from([0xFF, 0x51, 0x03, 0x07, 0xA1, 0x20]) });
  }

  conductorEvents.sort((a, b) => a.tick - b.tick);

  // 构建 MIDI 文件 (Format 1)
  const totalTracks = 1 + numTracks;

  // MThd 头
  const header = Buffer.concat([
    Buffer.from('MThd', 'ascii'),
    writeUInt32BE(6),
    writeUInt16BE(1),              // format
    writeUInt16BE(totalTracks),
    writeUInt16BE(ticksPerBeat),
  ]);

  // 指挥轨道
  const condBytes = buildTrackBytes(conductorEvents);
  let trackChunks = Buffer.concat([
    Buffer.from('MTrk', 'ascii'),
    writeUInt32BE(condBytes.length),
    condBytes,
  ]);

  // 乐器轨道
  for (let tid = 0; tid < numTracks; tid++) {
    const trkBytes = buildTrackBytes(trackRaw[tid]);
    trackChunks = Buffer.concat([
      trackChunks,
      Buffer.from('MTrk', 'ascii'),
      writeUInt32BE(trkBytes.length),
      trkBytes,
    ]);
  }

  fs.writeFileSync(outputPath, Buffer.concat([header, trackChunks]));
}
