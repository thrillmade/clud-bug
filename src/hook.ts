// Claude Code's SubagentStop event: save the reviewer's answer, or why it doesn't count.

import { existsSync, readFileSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { type Answer, type Brief, Damaged, hashOf, homeDir, isWhole, markers, mentions, note, parseAnswer, readAnswer, readBrief, readRefused, readReview, recordDir, replace, reviewOf, type Saved, saysBlocks, write } from './record.js';
import { type Call, wroteIn } from './wrote.js';

interface Entry {
  type?: string;
  cwd?: string;
  isMeta?: boolean;
  isCompactSummary?: boolean;
  origin?: { kind?: string };
  message?: { content?: unknown; model?: string };
}
type Block = { type?: string; text?: string; name?: string; input?: Record<string, unknown> };

const blocks = (e: Entry): Block[] => {
  const c = e.message?.content;
  return typeof c === 'string' ? [{ type: 'text', text: c }] : Array.isArray(c) ? c : [];
};

/** What the chat said to the agent. Not tool output, and not the harness's own reminders. */
const chatText = (e: Entry): string =>
  e.type !== 'user' || e.isCompactSummary || (e.isMeta && e.origin?.kind !== 'coordinator')
    ? ''
    : blocks(e).flatMap((b) => (b.type === 'text' && b.text ? [b.text] : [])).join('\n');

/** The tools the agent used in `entries`, each marked as part of a review or of other work. */
function calls(entries: Entry[], cwd: string): Call[] {
  let reviewing = false;
  return entries.flatMap((e) => {
    const text = chatText(e);
    if (text) reviewing = markers(text).length > 0;
    return (e.type === 'assistant' ? blocks(e) : []).flatMap((b) =>
      b.type === 'tool_use' ? [{ name: b.name ?? '', input: b.input ?? {}, cwd: e.cwd ?? cwd, reviewing }] : []);
  });
}

export function agentFinished(input: string): void {
  let dir: string | null = null;
  // Lines written once the answer is saved, so none of them can stand in its way.
  const lines: [string, string][] = [];
  try {
    const event = JSON.parse(input);
    if (event.hook_event_name !== 'SubagentStop') return;

    // Where to leave a line when the brief itself can't lead to a repository.
    const here = () => {
      try {
        return recordDir(event.cwd);
      } catch {
        return null;
      }
    };

    let transcript: string;
    try {
      transcript = readFileSync(event.agent_transcript_path, 'utf8');
    } catch {
      const d = here();
      if (d && existsSync(d)) note(d, `agent ${event.agent_id} finished, but its transcript couldn't be read`);
      return;
    }
    if (!transcript.includes('clud-bug review cb-')) return;

    const entries = transcript.split('\n').flatMap((line): Entry[] => {
      try {
        const e = JSON.parse(line);
        return e && typeof e === 'object' ? [e] : [];
      } catch {
        return [];
      }
    });
    const texts = entries.map(chatText);

    // A review the chat spoke of but never sent as a brief would otherwise vanish without a word.
    const briefed = new Set(texts.flatMap((t) => markers(t).map((m) => m.number)));
    const unused = new Map(texts.flatMap(mentions).filter((m) => !briefed.has(m.number)).map((m) => [m.number, m.repo]));
    for (const [n, named] of unused) {
      let d = here();
      try {
        if (named && isAbsolute(named)) d = recordDir(named);
      } catch {
        // The repository it names is not there.
      }
      lines.push([d ?? homeDir(), `${n} was mentioned to agent ${event.agent_id}, but not as a brief's first line, so nothing was saved for it`]);
    }

    // The latest brief is the one the agent was asked to answer.
    let ask = texts.length - 1;
    while (ask >= 0 && !markers(texts[ask]!).length) ask--;
    if (ask < 0) return;
    const asked = markers(texts[ask]!);
    const { number, repo } = asked[0]!;

    // The folder the brief names may be gone while its repository isn't.
    let brief: Brief | null = null;
    let at = repo;
    let damaged: string | null = null;
    for (const folder of [repo, event.cwd]) {
      try {
        const d = recordDir(folder);
        dir ??= d;
        brief = readBrief(folder, number);
        if (brief) {
          dir = d;
          at = folder;
          break;
        }
      } catch (e) {
        // Anything else: not a repository.
        if (e instanceof Damaged) damaged = e.message;
      }
    }
    if (!brief || !dir) {
      lines.push([dir ?? homeDir(), `an answer for ${number} was not saved: ${damaged ?? `no such brief in ${repo}`}`]);
      return;
    }

    // A handback from before the last message belongs to an earlier turn.
    const since = texts.reduce((last, t, i) => (t ? i : last), ask);
    const handback = entries
      .slice(since)
      .flatMap((e) => (e.type === 'assistant' ? blocks(e) : []))
      .filter((b) => b.type === 'tool_use' && b.name === 'SubagentHandback')
      .pop()?.input?.message;
    const report =
      typeof handback === 'string' ? handback
      : typeof event.last_assistant_message === 'string' ? event.last_assistant_message
      : null;
    const model = entries
      .slice(ask)
      .flatMap((e) => (e.type === 'assistant' && e.message?.model && e.message.model !== '<synthetic>' ? [e.message.model] : []))
      .pop();
    const saved: Saved = {
      number,
      agent: event.agent_id || null,
      role: event.agent_type || null,
      model: model ?? null,
      asked: texts.filter(Boolean).join('\n\n'),
      report,
    };

    // Judged when the agent first got this review, however often it was sent again.
    const before = entries.slice(0, texts.findIndex((t) => markers(t).some((m) => m.number === number)));
    const isNew = !before.some((e) => e.type === 'assistant');
    const didEarlier = () => !!brief.after && !!readReview(at, brief.after)?.reviewers.some((r) => r.answer && r.agent === saved.agent);
    try {
      if (new Set(asked.map((m) => m.number)).size > 1) throw new Error('one message held more than one brief');
      if (!saved.agent) throw new Error('Claude Code gave no agent id');
      if (!texts.some((t) => isWhole(t, number, brief.text))) throw new Error("the brief isn't there whole");
      if (!isNew && !didEarlier()) {
        throw new Error(`the agent was already working on something else, and didn't do the earlier review of ${reviewOf(number)}`);
      }
      if (wroteIn(at, calls(before, event.cwd ?? at))) {
        throw new Error('the agent wrote in the repository before this, so it may have written part of the change');
      }
      if (report === null) throw new Error('there is no report');
      saved.answer = parseAnswer(report, brief);
    } catch (e) {
      saved.refused = (e as Error).message;
    }

    if (saved.answer && write(dir, `${number}.answer.json`, saved)) return;
    const holding = (a: Answer) => a.findings.some((f) => f.blocks) || a.earlier.some((e, i) => e.status === 'still open' && brief.earlier[i]!.blocks);
    let first: Answer | undefined;
    try {
      first = readAnswer(at, number)?.answer;
    } catch (e) {
      if (!(e instanceof Damaged)) throw e;
      // What the damaged one said can't be compared, so this one is kept beside it.
      if (saved.answer) {
        if (holding(saved.answer)) saved.holds = true;
        delete saved.answer;
        saved.refused = 'it already has one, which is damaged';
      }
    }
    // A refused one that says something blocks is saved below, beside the readable answer.
    if (first && (saved.answer || !saysBlocks(report ?? ''))) {
      // Only a second, different answer is worth a line. Talk after a saved one is not.
      let other = saved.answer;
      try {
        if (report !== null) other ??= parseAnswer(report, brief);
      } catch {
        return;
      }
      if (!other || isDeepStrictEqual(other, first)) return;
      if (!holding(other)) {
        lines.push([dir, `a later answer for ${number} was not saved: it already has one, which is never replaced`]);
        return;
      }
      delete saved.answer;
      saved.holds = true;
      saved.refused = 'it already has one, but this one says something blocks, so it holds the landing too';
    }
    // Each refused answer is its own file, and none is ever replaced: any of them may hold a finding.
    const hash = hashOf(report ?? '');
    for (const name of [number, `${number}.${hash}`, `${number}.${hash}holds`]) {
      if (write(dir, `${name}.refused.json`, saved)) break;
      const there = readRefused(`${dir}/${name}.refused.json`);
      // The same text saved before it counted as holding doesn't hold by itself.
      if (there && there.report === report && (there.holds || !saved.holds)) break;
    }
    lines.push([dir, `the answer for ${number} doesn't count: ${saved.refused}`]);
    replace(dir, `${number}.why.json`, saved.refused);
  } catch (e) {
    // A hook never stops the chat.
    lines.push([dir ?? homeDir(), `an answer could not be saved: ${(e as Error).message}`]);
  } finally {
    for (const [where, line] of lines) note(where, line);
  }
}
