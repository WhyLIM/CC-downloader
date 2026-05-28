import fs from 'fs';
import { encodeVLQ, escapeXml } from './utils.js';

// 升号映射（fifths >= 0）
const NOTE_MAP_SHARP = [
  ['C', 0], ['C', 1], ['D', 0], ['D', 1], ['E', 0],
  ['F', 0], ['F', 1], ['G', 0], ['G', 1], ['A', 0], ['A', 1], ['B', 0],
];
// 降号映射（fifths < 0）
const NOTE_MAP_FLAT = [
  ['C', 0], ['D', -1], ['D', 0], ['E', -1], ['E', 0],
  ['F', 0], ['G', -1], ['G', 0], ['A', -1], ['A', 0], ['B', -1], ['B', 0],
];

// 力度 → 动态记号
const VEL_DYNAMICS = [[36, 'pp'], [48, 'p'], [60, 'mp'], [72, 'mf'], [84, 'f'], [128, 'ff']];

// ppq=480 时标准单音符时值（从大到小）
const STD_DURS = [1920, 1440, 960, 720, 480, 360, 240, 180, 120, 90, 60, 45, 30];

/**
 * 将时值分解为标准音符时值列表（用于生成带连线的音符）
 */
function decomposeDuration(dur) {
  if (STD_DURS.includes(dur)) return [dur];
  const parts = [];
  let remaining = dur;
  while (remaining > 0) {
    for (const s of STD_DURS) {
      if (s <= remaining) {
        parts.push(s);
        remaining -= s;
        break;
      }
    }
  }
  return parts;
}

/**
 * 生成 XML 元素字符串
 */
function el(tag, attrs = {}, ...children) {
  const attrStr = Object.entries(attrs)
    .filter(([, v]) => v !== undefined && v !== null)
    .map(([k, v]) => ` ${k}="${escapeXml(String(v))}"`)
    .join('');
  const inner = children.flat(Infinity).filter(Boolean).join('\n');
  return `<${tag}${attrStr}>${inner}</${tag}>`;
}

function textEl(tag, text) {
  return `<${tag}>${escapeXml(String(text))}</${tag}>`;
}

/**
 * 将 v2 格式的 midi.json 转为 MusicXML (.musicxml)
 */
export function writeMusicXmlFromJson(midiData, outputPath) {
  const ppq = midiData.ticksPerBeat ?? midiData.ppq ?? 480;
  const eventsList = midiData.events ?? [];
  const measuresInfo = midiData.measureInfos ?? [];
  const tracksInfo = midiData.tracks ?? [];
  const tempos = midiData.tempos ?? [];

  // ── 1. 计算小节边界 ──
  const measuresDict = midiData.measures ?? {};
  let measureStarts, measureLengths;

  if (measuresDict && typeof measuresDict === 'object' && !Array.isArray(measuresDict) && Object.keys(measuresDict).length > 0) {
    const sortedTicks = Object.keys(measuresDict).map(Number).sort((a, b) => a - b);
    measureStarts = sortedTicks;
    measureLengths = sortedTicks.map(t => measuresDict[String(t)]?.duration ?? ppq * 4);
  } else if (Array.isArray(measuresDict) && measuresDict.length > 0) {
    measureLengths = measuresDict.map(m => {
      const beats = m.beats ?? 4;
      const beatUnit = m.beatUnit ?? 4;
      const tpb = Math.floor(ppq * 4 / beatUnit);
      return beats * tpb;
    });
    measureStarts = [0];
    for (const ml of measureLengths) measureStarts.push(measureStarts[measureStarts.length - 1] + ml);
    measureStarts.pop();
  } else {
    measureLengths = [ppq * 4];
    measureStarts = [0];
  }

  // ── 2. 按轨道解析音符与踏板 ──
  const trackNotes = {};   // tid -> [{ startTick, noteNum, duration, velocity }]
  const trackPedals = {};  // tid -> [{ tick, type: 'start'|'stop' }]

  for (const ev of eventsList) {
    const evBytes = ev.event;
    if (!evBytes || evBytes.length < 2) continue;
    const tid = ev.track ?? 0;
    const tick = ev.tick ?? 0;
    const statusHi = evBytes[0] & 0xF0;

    if (statusHi === 0x90 && evBytes.length >= 3 && evBytes[2] > 0) {
      (trackNotes[tid] ??= []).push({
        startTick: tick, noteNum: evBytes[1], duration: ev.duration ?? ppq, velocity: evBytes[2],
      });
    } else if (statusHi === 0xB0 && evBytes.length >= 3 && evBytes[1] === 64) {
      (trackPedals[tid] ??= []).push({ tick, type: evBytes[2] >= 64 ? 'start' : 'stop' });
    }
  }

  for (const tid in trackNotes) trackNotes[tid].sort((a, b) => a.startTick - b.startTick);
  for (const tid in trackPedals) trackPedals[tid].sort((a, b) => a.tick - b.tick);

  // ── 3. 构建 MusicXML ──
  const allTids = [...new Set([...Object.keys(trackNotes), ...Object.keys(trackPedals)].map(Number))];
  const numTracks = Math.max(allTids.length > 0 ? Math.max(...allTids) + 1 : 0, tracksInfo.length, 1);

  const xmlParts = [];
  // 乐器列表
  xmlParts.push('<part-list>');
  for (let i = 0; i < numTracks; i++) {
    const name = i < tracksInfo.length ? (tracksInfo[i].name || `Track ${i + 1}`) : `Track ${i + 1}`;
    const prog = i < tracksInfo.length ? (tracksInfo[i].program ?? 0) : 0;
    xmlParts.push(
      el('score-part', { id: `P${i + 1}` },
        textEl('part-name', name),
        el('score-instrument', { id: `I${i + 1}` }, textEl('instrument-name', name)),
        el('midi-instrument', { id: `I${i + 1}` },
          textEl('midi-channel', String(i)),
          textEl('midi-program', String(prog + 1)),
        ),
      )
    );
  }
  xmlParts.push('</part-list>');

  // ── 3b. 逐轨道生成小节 ──
  for (let i = 0; i < numTracks; i++) {
    const notes = trackNotes[i] ?? [];
    const pedals = trackPedals[i] ?? [];

    xmlParts.push(`<part id="P${i + 1}">`);

    for (let mIdx = 0; mIdx < measureLengths.length; mIdx++) {
      const mStart = measureStarts[mIdx];
      const mLen = measureLengths[mIdx];
      const mEnd = mStart + mLen;

      const measParts = [];
      measParts.push(`<measure number="${mIdx + 1}">`);

      // 小节属性
      let needAttrs = mIdx === 0;
      if (i === 0 && measuresInfo.length > 0 && mIdx < measuresInfo.length) {
        if (mIdx > 0) {
          const cur = measuresInfo[mIdx];
          const prev = measuresInfo[mIdx - 1];
          if (cur.fifths !== prev.fifths || cur.beats !== prev.beats || cur.beatUnit !== prev.beatUnit) {
            needAttrs = true;
          }
        }
      }

      if (needAttrs) {
        const attrParts = [];
        if (mIdx === 0) attrParts.push(textEl('divisions', String(ppq)));
        if (measuresInfo.length > 0 && mIdx < measuresInfo.length) {
          const mi = measuresInfo[mIdx];
          attrParts.push(el('key', {}, textEl('fifths', String(mi.fifths ?? 0))));
          attrParts.push(el('time', {},
            textEl('beats', String(mi.beats ?? 4)),
            textEl('beat-type', String(mi.beatUnit ?? 4)),
          ));
        }
        if (mIdx === 0) {
          const avg = notes.length > 0
            ? notes.slice(0, 30).reduce((s, n) => s + n.noteNum, 0) / Math.min(30, notes.length)
            : 128;
          const sign = avg >= 60 ? 'G' : 'F';
          const line = avg >= 60 ? '2' : '4';
          attrParts.push(el('clef', {}, textEl('sign', sign), textEl('line', line)));
        }
        measParts.push(el('attributes', {}, ...attrParts));
      }

      // 速度（仅 P1）
      if (i === 0) {
        for (const tempoEv of tempos) {
          const tTick = tempoEv.tick ?? 0;
          if (mStart <= tTick && tTick < mEnd) {
            const us = tempoEv.tempo ?? 500000;
            const bpm = Math.round(60000000 / us);
            measParts.push(
              el('direction', { placement: 'above' },
                el('direction-type', {},
                  el('metronome', {},
                    textEl('beat-unit', 'quarter'),
                    textEl('per-minute', String(bpm)),
                  ),
                ),
                el('sound', { tempo: String(bpm) }),
              )
            );
          }
        }
      }

      // 收集本小节内的音符
      const noteStarts = {}; // offset -> [{ noteNum, tie, velocity }]
      for (const { startTick, noteNum, duration, velocity } of notes) {
        const noteEnd = startTick + duration;
        if (startTick >= mEnd) break;
        if (noteEnd <= mStart) continue;
        const offset = Math.max(startTick, mStart) - mStart;
        const hasPrev = startTick < mStart;
        const hasNext = noteEnd > mEnd;
        let tie;
        if (hasPrev && hasNext) tie = 'continue';
        else if (hasPrev) tie = 'stop';
        else if (hasNext) tie = 'start';
        else tie = null;
        (noteStarts[offset] ??= []).push({ noteNum, tie, velocity });
      }

      let notePositions = Object.keys(noteStarts).map(Number).sort((a, b) => a - b);
      if (!notePositions.length) {
        measParts.push(el('forward', {}, textEl('duration', String(mLen))));
        measParts.push('</measure>');
        xmlParts.push(measParts.join('\n'));
        continue;
      }

      // 量化音符位置
      const GRID = Math.floor(ppq / 16);
      const qNoteStarts = {};
      for (const np of notePositions) {
        const qnp = Math.max(0, Math.min(mLen, Math.round((np + GRID / 2) / GRID) * GRID));
        (qNoteStarts[qnp] ??= []).push(...noteStarts[np]);
      }
      Object.assign(noteStarts, qNoteStarts);
      // 重新合并
      const mergedStarts = {};
      for (const np of Object.keys(qNoteStarts).map(Number)) {
        (mergedStarts[np] ??= []).push(...qNoteStarts[np]);
      }
      notePositions = Object.keys(mergedStarts).map(Number).sort((a, b) => a - b);

      // 踏板吸附到最近音符位置
      const snappedPedals = {};
      for (const { tick, type: ptype } of pedals) {
        if (!(mStart <= tick && tick < mEnd)) continue;
        const pOff = tick - mStart;
        const bestNp = notePositions.reduce((best, np) =>
          Math.abs(np - pOff) < Math.abs(best - pOff) ? np : best, notePositions[0]);
        (snappedPedals[bestNp] ??= []).push(ptype);
      }

      // 预计算每个音符位置到下一个音符位置的间距
      const noteSegDur = {};
      for (let ni = 0; ni < notePositions.length; ni++) {
        noteSegDur[notePositions[ni]] = ni + 1 < notePositions.length ? notePositions[ni + 1] - notePositions[ni] : mLen;
      }

      // 当前小节调号
      let curFifths = 0;
      if (measuresInfo.length > 0 && mIdx < measuresInfo.length) {
        curFifths = measuresInfo[mIdx].fifths ?? 0;
      }
      const noteMap = curFifths < 0 ? NOTE_MAP_FLAT : NOTE_MAP_SHARP;

      // 逐音符位置输出
      let cursor = 0;
      for (const np of notePositions) {
        const gap = np - cursor;
        if (gap > 0) {
          measParts.push(el('forward', {}, textEl('duration', String(gap))));
          cursor = np;
        }

        // 踏板
        if (snappedPedals[np]) {
          for (const ptype of snappedPedals[np]) {
            measParts.push(
              el('direction', { placement: 'below' },
                el('direction-type', {}, el('pedal', { type: ptype, line: 'yes' })),
              )
            );
          }
        }

        // 音符
        const dur = noteSegDur[np];
        const subDurs = decomposeDuration(dur);
        const group = mergedStarts[np];
        const N = subDurs.length;

        for (let j = 0; j < N; j++) {
          const sd = subDurs[j];
          for (let idx = 0; idx < group.length; idx++) {
            const { noteNum, tie, velocity: vel } = group[idx];
            const noteParts = [];
            if (idx > 0) noteParts.push('<chord/>');

            const [step, alter] = noteMap[noteNum % 12];
            const octave = Math.floor(noteNum / 12) - 1;
            const pitchParts = [textEl('step', step)];
            if (alter) pitchParts.push(textEl('alter', String(alter)));
            pitchParts.push(textEl('octave', String(octave)));
            noteParts.push(el('pitch', {}, ...pitchParts));
            noteParts.push(textEl('duration', String(sd)));

            // 连线计算
            const tieTypes = new Set();
            const tiedTypes = new Set();

            if (N > 1) {
              if (j === 0) { tieTypes.add('start'); tiedTypes.add('start'); }
              else if (j === N - 1) { tieTypes.add('stop'); tiedTypes.add('stop'); }
              else { tieTypes.add('start'); tieTypes.add('stop'); tiedTypes.add('continue'); }
            }

            if (tie === 'start' && j === N - 1) { tieTypes.add('start'); tiedTypes.add('start'); }
            else if (tie === 'stop' && j === 0) { tieTypes.add('stop'); tiedTypes.add('stop'); }
            else if (tie === 'continue') {
              if (j === 0) { tieTypes.add('stop'); tiedTypes.add('stop'); }
              if (j === N - 1) { tieTypes.add('start'); tiedTypes.add('start'); }
            }

            for (const tt of [...tieTypes].sort()) {
              noteParts.push(`<tie type="${tt}"/>`);
            }

            const hasVel = vel != null && j === 0;
            if (hasVel) noteParts.push(textEl('velocity', String(vel)));

            if (hasVel || tiedTypes.size > 0) {
              const notationParts = [];
              if (hasVel) {
                const dyn = VEL_DYNAMICS.find(([threshold]) => vel < threshold)?.[1] ?? 'ff';
                notationParts.push(`<${dyn}/>`);
              }
              for (const tt of [...tiedTypes].sort()) {
                notationParts.push(`<tied type="${tt}"/>`);
              }
              noteParts.push(el('notations', {}, ...notationParts));
            }

            measParts.push(el('note', {}, ...noteParts));
          }
        }
        cursor += dur;
      }

      // 填充小节尾部
      const tail = mLen - cursor;
      if (tail > 0) {
        measParts.push(el('forward', {}, textEl('duration', String(tail))));
      }

      measParts.push('</measure>');
      xmlParts.push(measParts.join('\n'));
    }

    xmlParts.push('</part>');
  }

  // 写入文件
  const xmlStr = `<?xml version="1.0" encoding="UTF-8"?>\n` +
    `<!DOCTYPE score-partwise PUBLIC "-//Recordare//DTD MusicXML 4.0 Partwise//EN" "http://www.musicxml.org/dtds/partwise.dtd">\n` +
    `<score-partwise version="4.0">\n${xmlParts.join('\n')}\n</score-partwise>`;

  fs.writeFileSync(outputPath, xmlStr, 'utf-8');
}
