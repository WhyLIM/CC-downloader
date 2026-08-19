import fs from 'fs';
import { escapeXml } from './utils.js';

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

// 标准时值候选（相对 ppq 的比例）: [分子, 分母, type, 附点数]
const DUR_CANDS = [
  [4, 1, 'whole', 0], [3, 1, 'half', 1], [2, 1, 'half', 0],
  [3, 2, 'quarter', 1], [1, 1, 'quarter', 0],
  [3, 4, 'eighth', 1], [1, 2, 'eighth', 0],
  [3, 8, '16th', 1], [1, 4, '16th', 0],
  [3, 16, '32nd', 1], [1, 8, '32nd', 0],
  [3, 32, '64th', 1], [1, 16, '64th', 0],
];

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
 * 按当前 ppq 构建整数 tick 的时值候选表（从大到小）
 */
function buildDurCandidates(ppq) {
  return DUR_CANDS
    .map(([num, den, type, dots]) => {
      const ticks = (ppq * num) / den;
      return Number.isInteger(ticks) ? { ticks, type, dots } : null;
    })
    .filter(Boolean)
    .sort((a, b) => b.ticks - a.ticks);
}

/**
 * 将小节内 (offset, dur) 在半小节与拍边界上切分为段，避免音符丑陋地跨拍
 */
function splitMetric(offset, dur, mLen, ppq) {
  const cuts = new Set();
  if (Number.isInteger(mLen / 2)) cuts.add(mLen / 2);
  for (let t = ppq; t < mLen; t += ppq) cuts.add(t);
  const bounds = [...cuts].filter(c => offset < c && c < offset + dur).sort((a, b) => a - b);
  const segs = [];
  let cur = offset;
  for (const b of bounds) { segs.push(b - cur); cur = b; }
  segs.push(offset + dur - cur);
  return segs;
}

/**
 * 贪心分解为标准时值段（允许附点）。余量小于最小时值时并入前一段，保证终止。
 */
function decomposeDur(dur, cands) {
  const parts = [];
  let remaining = dur;
  while (remaining > 0) {
    const c = cands.find(c => c.ticks <= remaining);
    if (!c) {
      if (parts.length) parts[parts.length - 1].ticks += remaining;
      else parts.push({ ...cands[cands.length - 1], ticks: remaining });
      break;
    }
    parts.push({ ...c });
    remaining -= c.ticks;
  }
  return parts;
}

/**
 * 贪心声部分离：重叠的音符组分到不同 voice，返回每个 voice 的 unit 列表。
 * unit = 同 start 同 dur 的音符组（和弦）。
 */
function separateVoices(units) {
  const voices = []; // { end, units }
  for (const u of [...units].sort((a, b) => a.off - b.off)) {
    let best = null;
    for (const v of voices) {
      if (v.end <= u.off && (!best || v.end > best.end)) best = v;
    }
    if (!best) { best = { end: 0, units: [] }; voices.push(best); }
    best.units.push(u);
    best.end = u.off + u.dur;
  }
  return voices.map(v => v.units);
}

/**
 * 将 v2 格式的 midi.json 转为 MusicXML (.musicxml)
 * 输出为钢琴大谱表：单 Part，右手轨 → staff 1（G 谱），左手轨 → staff 2（F 谱），
 * 每小节内按重叠关系分离声部，声部间以 <backup> 回退，空隙用休止符补满。
 */
export function writeMusicXmlFromJson(midiData, outputPath) {
  const ppq = midiData.ticksPerBeat ?? midiData.ppq ?? 480;
  const eventsList = midiData.events ?? [];
  const measuresInfo = midiData.measureInfos ?? [];
  const tracksInfo = midiData.tracks ?? [];
  const tempos = midiData.tempos ?? [];
  const GRID = Math.max(1, Math.floor(ppq / 16)); // 量化网格（64 分音符级）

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
  const numMeasures = measureLengths.length;
  const totalEnd = measureStarts[numMeasures - 1] + measureLengths[numMeasures - 1];

  // tick → 小节索引
  const tickToMeasure = (tick) => {
    for (let m = numMeasures - 1; m >= 0; m--) {
      if (tick >= measureStarts[m]) return m;
    }
    return 0;
  };

  // ── 2. 解析音符与踏板（保留原始结束时间） ──
  const trackNotes = {};   // tid -> [{ tick, noteNum, duration, velocity }]
  const trackPedals = {};  // tid -> [{ tick, type: 'start'|'stop' }]

  for (const ev of eventsList) {
    const evBytes = ev.event;
    if (!evBytes || evBytes.length < 2) continue;
    const tid = ev.track ?? 0;
    const tick = ev.tick ?? 0;
    const statusHi = evBytes[0] & 0xF0;

    if (statusHi === 0x90 && evBytes.length >= 3 && evBytes[2] > 0) {
      (trackNotes[tid] ??= []).push({
        tick, noteNum: evBytes[1], duration: ev.duration ?? ppq, velocity: evBytes[2],
      });
    } else if (statusHi === 0xB0 && evBytes.length >= 3 && evBytes[1] === 64) {
      (trackPedals[tid] ??= []).push({ tick, type: evBytes[2] >= 64 ? 'start' : 'stop' });
    }
  }
  for (const tid in trackNotes) trackNotes[tid].sort((a, b) => a.tick - b.tick);
  for (const tid in trackPedals) trackPedals[tid].sort((a, b) => a.tick - b.tick);

  // ── 3. 轨道 → 大谱表 staff 分配 ──
  const rightTrack = midiData.rightHandTrack;
  const leftTrack = midiData.leftHandTrack;
  const staffOfTrack = {};
  for (const tid of Object.keys(trackNotes).map(Number)) {
    if (tid === rightTrack) staffOfTrack[tid] = 1;
    else if (tid === leftTrack) staffOfTrack[tid] = 2;
    else {
      // 其他轨道按平均音高归入较近的 staff
      const ns = trackNotes[tid];
      const avg = ns.reduce((s, n) => s + n.noteNum, 0) / ns.length;
      staffOfTrack[tid] = avg >= 60 ? 1 : 2;
    }
  }

  // ── 4. 量化并确定乐谱时值 ──
  // 源数据 duration 为断奏式演奏时长，乐谱节奏由 onset 间隔（IOI）决定；
  // 若原始 noteEnd 明显超过下一 onset，则视为保持音（交由声部分离放入独立声部）。
  const staffNotes = { 1: [], 2: [] }; // staff -> [{ start, dur, noteNum, velocity }]
  for (const tid of Object.keys(trackNotes).map(Number)) {
    const staff = staffOfTrack[tid];
    const quantized = trackNotes[tid].map(n => {
      const start = Math.round(n.tick / GRID) * GRID;
      const end = Math.max(start + GRID, Math.ceil((n.tick + n.duration) / GRID) * GRID);
      return { start, end, noteNum: n.noteNum, velocity: n.velocity };
    });
    // 同 staff 内下一 onset（严格大于）
    for (let i = 0; i < quantized.length; i++) {
      const n = quantized[i];
      let nextOnset = totalEnd;
      for (let j = i + 1; j < quantized.length; j++) {
        if (quantized[j].start > n.start) { nextOnset = quantized[j].start; break; }
      }
      const dur = Math.max(nextOnset - n.start, n.end - n.start);
      staffNotes[staff].push({ start: n.start, dur, noteNum: n.noteNum, velocity: n.velocity });
    }
  }

  // ── 5. 切分小节（跨小节音标 tie） ──
  // segs[staff][mIdx] -> [{ off, dur, noteNum, velocity, tie }]
  const segs = { 1: {}, 2: {} };
  for (const staff of [1, 2]) {
    for (let m = 0; m < numMeasures; m++) segs[staff][m] = [];
  }
  for (const staff of [1, 2]) {
    for (const n of staffNotes[staff]) {
      const e = Math.min(n.start + n.dur, totalEnd);
      const m0 = tickToMeasure(n.start);
      const m1 = tickToMeasure(Math.max(n.start, e - 1));
      for (let m = m0; m <= m1; m++) {
        const mStart = measureStarts[m];
        const mEnd = mStart + measureLengths[m];
        const segStart = Math.max(n.start, mStart);
        const segEnd = Math.min(e, mEnd);
        const tie = (segStart > n.start)
          ? (segEnd < e ? 'continue' : 'stop')
          : (segEnd < e ? 'start' : null);
        segs[staff][m].push({
          off: segStart - mStart, dur: segEnd - segStart,
          noteNum: n.noteNum, velocity: n.velocity, tie,
        });
      }
    }
  }

  // ── 6. 踏板按 (staff, 小节) 分桶并量化 ──
  const pedalByStaffMeasure = { 1: {}, 2: {} }; // staff -> mIdx -> [{ off, type }]
  for (const tid of Object.keys(trackPedals).map(Number)) {
    const staff = staffOfTrack[tid] ?? 1;
    for (const p of trackPedals[tid]) {
      const m = tickToMeasure(p.tick);
      const mLen = measureLengths[m];
      const off = Math.max(0, Math.min(mLen - GRID, Math.round((p.tick - measureStarts[m]) / GRID) * GRID));
      (pedalByStaffMeasure[staff][m] ??= []).push({ off, type: p.type });
    }
  }
  for (const staff of [1, 2]) {
    for (const m of Object.keys(pedalByStaffMeasure[staff])) {
      pedalByStaffMeasure[staff][m].sort((a, b) => a.off - b.off);
    }
  }

  const cands = buildDurCandidates(ppq);

  // ── 7. 输出 ──
  const xmlParts = [];
  const partName = (tracksInfo[0]?.name) || 'Piano';
  const partProg = (tracksInfo[0]?.program ?? 0) + 1;
  xmlParts.push(
    '<part-list>',
    el('score-part', { id: 'P1' },
      textEl('part-name', partName),
      el('score-instrument', { id: 'I1' }, textEl('instrument-name', partName)),
      el('midi-instrument', { id: 'I1' },
        textEl('midi-channel', '1'),
        textEl('midi-program', String(partProg)),
      ),
    ),
    '</part-list>',
    '<part id="P1">'
  );

  for (let mIdx = 0; mIdx < numMeasures; mIdx++) {
    const mStart = measureStarts[mIdx];
    const mLen = measureLengths[mIdx];

    const measParts = [];
    measParts.push(`<measure number="${mIdx + 1}">`);

    // 小节属性
    let needAttrs = mIdx === 0;
    if (mIdx > 0 && measuresInfo.length > 0 && mIdx < measuresInfo.length) {
      const cur = measuresInfo[mIdx];
      const prev = measuresInfo[mIdx - 1];
      if (cur.fifths !== prev.fifths || cur.beats !== prev.beats || cur.beatUnit !== prev.beatUnit) {
        needAttrs = true;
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
        attrParts.push(textEl('staves', '2'));
        attrParts.push(el('clef', { number: 1 }, textEl('sign', 'G'), textEl('line', '2')));
        attrParts.push(el('clef', { number: 2 }, textEl('sign', 'F'), textEl('line', '4')));
      }
      measParts.push(el('attributes', {}, ...attrParts));
    }

    // 速度
    for (const tempoEv of tempos) {
      const tTick = tempoEv.tick ?? 0;
      if (mStart <= tTick && tTick < mStart + mLen) {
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

    // 力度：每小节一次，取 staff 1 首个音符的力度
    const staff1Segs = segs[1][mIdx];
    if (staff1Segs.length) {
      const minOff = Math.min(...staff1Segs.map(s => s.off));
      const vel0 = staff1Segs.find(s => s.off === minOff)?.velocity;
      if (vel0 != null) {
        const dyn = VEL_DYNAMICS.find(([threshold]) => vel0 < threshold)?.[1] ?? 'ff';
        measParts.push(
          el('direction', { placement: 'below' },
            el('direction-type', {}, el('dynamics', {}, `<${dyn}/>`)),
            textEl('staff', '1'),
          )
        );
      }
    }

    // 当前小节调号 → 音名映射
    let curFifths = 0;
    if (measuresInfo.length > 0 && mIdx < measuresInfo.length) {
      curFifths = measuresInfo[mIdx].fifths ?? 0;
    }
    const noteMap = curFifths < 0 ? NOTE_MAP_FLAT : NOTE_MAP_SHARP;

    // 逐 staff 分离声部并输出
    const voiceStreams = []; // { staff, units, pedals }
    for (const staff of [1, 2]) {
      // 声部分离单位：同 off 同 dur 的音符合并为和弦
      const unitMap = new Map(); // key -> { off, dur, notes: [] }
      for (const s of segs[staff][mIdx]) {
        const key = `${s.off}:${s.dur}`;
        if (!unitMap.has(key)) unitMap.set(key, { off: s.off, dur: s.dur, notes: [] });
        unitMap.get(key).notes.push(s);
      }
      for (const u of unitMap.values()) u.notes.sort((a, b) => a.noteNum - b.noteNum);
      const voices = separateVoices([...unitMap.values()]);
      const pedals = [...(pedalByStaffMeasure[staff][mIdx] ?? [])];
      if (!voices.length) voices.push([]); // 空小节也输出整小节休止
      for (const units of voices) voiceStreams.push({ staff, units, pedals });
    }

    voiceStreams.forEach((stream, vi) => {
      const { staff, units, pedals } = stream;
      const voiceNum = vi + 1;
      let cursor = 0;

      const flushPedals = () => {
        while (pedals.length && pedals[0].off <= cursor) {
          const p = pedals.shift();
          measParts.push(
            el('direction', { placement: 'below' },
              el('direction-type', {}, el('pedal', { type: p.type, line: 'yes' })),
              textEl('staff', String(staff)),
            )
          );
        }
      };

      const emitRests = (from, length) => {
        for (const d of splitMetric(from, length, mLen, ppq)) {
          if (d <= 0) continue;
          for (const p of decomposeDur(d, cands)) {
            const restParts = ['<rest/>', textEl('duration', String(p.ticks)),
              textEl('voice', String(voiceNum)), textEl('type', p.type)];
            for (let k = 0; k < p.dots; k++) restParts.push('<dot/>');
            restParts.push(textEl('staff', String(staff)));
            measParts.push(el('note', {}, ...restParts));
          }
        }
      };

      flushPedals();
      for (const u of units) {
        if (u.off > cursor) {
          emitRests(cursor, u.off - cursor);
          cursor = u.off;
          flushPedals();
        }
        // 音符按节拍边界切分 + 标准时值分解，段间连线
        const metricSegs = splitMetric(u.off, u.dur, mLen, ppq);
        const durParts = [];
        for (const d of metricSegs) durParts.push(...decomposeDur(d, cands));
        const n = durParts.length;
        let segOff = u.off;
        for (let j = 0; j < n; j++) {
          const p = durParts[j];
          for (let idx = 0; idx < u.notes.length; idx++) {
            const seg = u.notes[idx];
            const noteParts = [];
            if (idx > 0) noteParts.push('<chord/>');

            const [step, alter] = noteMap[seg.noteNum % 12];
            const octave = Math.floor(seg.noteNum / 12) - 1;
            const pitchParts = [textEl('step', step)];
            if (alter) pitchParts.push(textEl('alter', String(alter)));
            pitchParts.push(textEl('octave', String(octave)));
            noteParts.push(el('pitch', {}, ...pitchParts));
            noteParts.push(textEl('duration', String(p.ticks)));

            const tieStop = j > 0 || seg.tie === 'stop' || seg.tie === 'continue';
            const tieStart = j < n - 1 || seg.tie === 'start' || seg.tie === 'continue';
            if (tieStop) noteParts.push('<tie type="stop"/>');
            if (tieStart) noteParts.push('<tie type="start"/>');

            noteParts.push(textEl('voice', String(voiceNum)));
            noteParts.push(textEl('type', p.type));
            for (let k = 0; k < p.dots; k++) noteParts.push('<dot/>');
            noteParts.push(textEl('staff', String(staff)));

            if (tieStop || tieStart) {
              const notationParts = [];
              if (tieStop) notationParts.push('<tied type="stop"/>');
              if (tieStart) notationParts.push('<tied type="start"/>');
              noteParts.push(el('notations', {}, ...notationParts));
            }
            measParts.push(el('note', {}, ...noteParts));
          }
          segOff += p.ticks;
        }
        cursor = u.off + u.dur;
        flushPedals();
      }
      if (cursor < mLen) emitRests(cursor, mLen - cursor);

      // 声部间回退
      if (vi < voiceStreams.length - 1) {
        measParts.push(el('backup', {}, textEl('duration', String(mLen))));
      }
    });

    measParts.push('</measure>');
    xmlParts.push(measParts.join('\n'));
  }

  xmlParts.push('</part>');

  const xmlStr = `<?xml version="1.0" encoding="UTF-8"?>\n` +
    `<!DOCTYPE score-partwise PUBLIC "-//Recordare//DTD MusicXML 4.0 Partwise//EN" "http://www.musicxml.org/dtds/partwise.dtd">\n` +
    `<score-partwise version="4.0">\n${xmlParts.join('\n')}\n</score-partwise>`;

  fs.writeFileSync(outputPath, xmlStr, 'utf-8');
}
