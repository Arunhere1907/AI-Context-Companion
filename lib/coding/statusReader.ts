import { extractHandoffSections } from '../handoff';
import type { Conversation } from '../types';
import type { ProgressState } from './types';

const CHECKPOINT_RE = /<<<HANDOFF_STATUS>>>([\s\S]*?)<<<END_HANDOFF_STATUS>>>/;
const STALE_MESSAGE_GAP = 4;

const splitList = (val: string): string[] =>
  val
    .split(/\s*[;|]\s*|\n\s*[-*]\s*/)
    .map((s) => s.replace(/^[-*]\s*/, '').trim())
    .filter(Boolean);

export function parseCheckpointReply(
  messages: Conversation['messages'],
  now: number = Date.now(),
): ProgressState | null {
  for (let i = messages.length - 1; i >= 0; i--) {
    const msg = messages[i];
    if (msg.role !== 'assistant') continue;
    const match = msg.text.match(CHECKPOINT_RE);
    if (!match) continue;

    const body = match[1];
    const fields: Record<string, string> = {};
    let currentKey = '';
    for (const rawLine of body.split('\n')) {
      const kv = rawLine.match(/^([a-z_]+)\s*:\s*(.*)$/i);
      if (kv) {
        currentKey = kv[1].toLowerCase();
        fields[currentKey] = kv[2].trim();
      } else if (currentKey && rawLine.trim()) {
        fields[currentKey] = `${fields[currentKey]}\n${rawLine.trim()}`.trim();
      }
    }

    const parsedCount = Object.values(fields).filter(Boolean).length;
    const messagesSince = messages.length - 1 - i;

    return {
      goal: fields.goal || 'Continue coding session',
      stack: splitList(fields.stack || ''),
      done: splitList(fields.done || ''),
      inProgress: splitList(fields.in_progress || ''),
      remaining: splitList(fields.remaining || ''),
      errors: splitList(fields.known_errors || '').map((summary) => ({ summary })),
      decisions: splitList(fields.decisions || ''),
      runInstructions: splitList(fields.how_to_run || ''),
      source: 'checkpoint-reply',
      confidence: parsedCount >= 4 ? 'high' : 'medium',
      capturedAt: now,
      messagesSinceCheckpoint: messagesSince,
      isStale: messagesSince > STALE_MESSAGE_GAP,
    };
  }
  return null;
}

const RUN_EXECUTABLES = ['npm', 'pnpm', 'yarn', 'bun', 'npx', 'pytest', 'python', 'cargo', 'go'];
const RUN_EXECUTABLE_RE = new RegExp(`\\b(?:${RUN_EXECUTABLES.join('|')})\\b`, 'i');
const INLINE_PROSE_BOUNDARIES = new Set([
  'and',
  'after',
  'before',
  'because',
  'command',
  'for',
  'has',
  'have',
  'is',
  'if',
  'in',
  'installed',
  'now',
  'or',
  'please',
  'passing',
  'passed',
  'broken',
  'completed',
  'done',
  'failed',
  'successful',
  'succeeded',
  'should',
  'then',
  'to',
  'today',
  'updated',
  'using',
  'was',
  'were',
  'will',
  'with',
  'yesterday',
]);

function normalizeRunInstruction(value: string): string | null {
  let command = value
    .trim()
    .replace(/^[-*]\s*(?:\d+[.)]\s*)?/, '')
    .replace(/^[$>]\s*/, '')
    .replace(/^`+|`+$/g, '')
    .replace(/\s+(?:&&|\|\||[;|])\s*.*$/, '')
    .trim();

  command = command.replace(/[,!?]+$/, '').trim();
  if (command.endsWith('.') && !command.endsWith('...')) {
    command = command.slice(0, -1).trim();
  }
  command = command.replace(/`+$/g, '').trim();
  if (!RUN_EXECUTABLE_RE.test(command)) return null;

  const executableIndex = command.search(RUN_EXECUTABLE_RE);
  if (executableIndex > 0) {
    const prefix = command.slice(0, executableIndex).trim();
    if (prefix && !/^(?:run|execute|try|use)$/i.test(prefix)) return null;
  }

  command = command.slice(executableIndex).trim();
  const parts = command.split(/\s+/);
  const proseIndex = parts.findIndex(
    (part, index) => index > 0 && INLINE_PROSE_BOUNDARIES.has(part.toLowerCase().replace(/[.,!?]+$/, '')),
  );
  if (proseIndex > 0) {
    parts.splice(proseIndex);
  }
  while (parts.length > 1) {
    const last = parts.at(-1)!.replace(/^[([{'"]+|[\])}'".,!?:]+$/g, '').toLowerCase();
    if (!INLINE_PROSE_BOUNDARIES.has(last)) break;
    parts.pop();
  }

  command = parts.join(' ').replace(/`+$/g, '').trim();
  if (parts.length === 1) return null;
  return RUN_EXECUTABLE_RE.test(command) ? command : null;
}

function extractRunInstructions(text: string): string[] {
  const commands: string[] = [];
  const candidates: Array<{ start: number; command: string }> = [];
  const backtickRanges: Array<{ start: number; end: number }> = [];

  for (const match of text.matchAll(/`([^`\n]+)`/g)) {
    const start = match.index ?? 0;
    backtickRanges.push({ start, end: start + match[0].length });
    for (const segment of match[1].split(/\s*(?:&&|\|\||[;|])\s*/)) {
      candidates.push({ start, command: normalizeRunInstruction(segment) || '' });
    }
  }

  let segmentStart = 0;
  const separators = text.matchAll(/\r?\n|&&|\|\||[;|]/g);
  for (let separator = separators.next(); !separator.done; separator = separators.next()) {
    const segmentEnd = separator.value.index ?? segmentStart;
    const segment = text.slice(segmentStart, segmentEnd);
    const segmentOffset = segmentStart;
    for (const match of segment.matchAll(
      new RegExp(`\\b(?:${RUN_EXECUTABLES.join('|')})\\b(?:[ \\t]+[^\\s;|&\\n]+)*`, 'gi'),
    )) {
      const start = segmentOffset + (match.index ?? 0);
      const end = start + match[0].length;
      const insideBacktick = backtickRanges.some((range) => start >= range.start && end <= range.end);
      if (insideBacktick) continue;

      const prefix = segment.slice(0, match.index ?? 0).trim();
      const allowedPrefix = prefix === '' || /(?:^|\s)(?:run|execute|try|use|please)\s*$/i.test(prefix);
      if (allowedPrefix) candidates.push({ start, command: normalizeRunInstruction(match[0]) || '' });
    }
    segmentStart = segmentEnd + separator.value[0].length;
  }

  const finalSegment = text.slice(segmentStart);
  for (const match of finalSegment.matchAll(
    new RegExp(`\\b(?:${RUN_EXECUTABLES.join('|')})\\b(?:[ \\t]+[^\\s;|&\\n]+)*`, 'gi'),
  )) {
    const start = segmentStart + (match.index ?? 0);
    const end = start + match[0].length;
    const insideBacktick = backtickRanges.some((range) => start >= range.start && end <= range.end);
    if (insideBacktick) continue;

    const prefix = finalSegment.slice(0, match.index ?? 0).trim();
    const allowedPrefix = prefix === '' || /(?:^|\s)(?:run|execute|try|use|please)\s*$/i.test(prefix);
    if (allowedPrefix) candidates.push({ start, command: normalizeRunInstruction(match[0]) || '' });
  }

  candidates.sort((a, b) => a.start - b.start);
  for (const candidate of candidates) {
    if (candidate.command && !commands.includes(candidate.command)) commands.push(candidate.command);
  }

  return commands.slice(-4);
}

export function extractHeuristicProgress(
  conv: Conversation,
  now: number = Date.now(),
): ProgressState {
  const sec = extractHandoffSections(conv);
  const errors: Array<{ summary: string; lastCommand?: string }> = [];
  const runInstructions: string[] = [];

  for (const m of conv.messages.slice(-8)) {
    const errLine = m.text.match(/(?:Error|TypeError|SyntaxError|ReferenceError|Failed):\s*([^\n]{5,160})/);
    if (errLine) errors.push({ summary: errLine[0].trim() });
    for (const command of extractRunInstructions(m.text)) {
      if (!runInstructions.includes(command)) runInstructions.push(command);
    }
  }

  return {
    goal: sec.problem,
    stack: [],
    done: sec.tried.slice(0, 4),
    inProgress: sec.latest ? [sec.latest.slice(0, 180)] : [],
    remaining: sec.next,
    errors: errors.slice(-4),
    decisions: sec.decisions,
    runInstructions: runInstructions.slice(-4),
    source: 'heuristic',
    confidence: 'low',
    capturedAt: now,
  };
}

/**
 * Merge checkpoint reply, Claude TurnStatus UI reader, and heuristic fallback.
 * Precedence: checkpoint-reply (high/medium) > ui-reader (medium) > heuristic (low).
 */
export function readProgressState(
  conv: Conversation,
  now: number = Date.now(),
  uiTasks: string[] = [],
): ProgressState {
  const heuristic = extractHeuristicProgress(conv, now);
  const checkpoint = parseCheckpointReply(conv.messages, now);
  if (checkpoint) {
    return {
      ...checkpoint,
      goal: checkpoint.goal || heuristic.goal,
      done: checkpoint.done.length ? checkpoint.done : uiTasks.length ? uiTasks : heuristic.done,
      remaining: checkpoint.remaining.length ? checkpoint.remaining : heuristic.remaining,
      errors: checkpoint.errors.length ? checkpoint.errors : heuristic.errors,
      decisions: checkpoint.decisions.length ? checkpoint.decisions : heuristic.decisions,
      runInstructions: checkpoint.runInstructions.length ? checkpoint.runInstructions : heuristic.runInstructions,
    };
  }

  if (uiTasks.length > 0) {
    return {
      ...heuristic,
      done: uiTasks,
      source: 'ui-reader',
      confidence: 'medium',
    };
  }

  return heuristic;
}
