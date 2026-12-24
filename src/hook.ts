// Claude Code's SubagentStop event: save the reviewer's answer, or why it doesn't count.

import { existsSync, readFileSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { type Brief, isWhole, markers, mentions, note, parseAnswer, readBrief, readReview, recordDir, reviewOf, type Saved, write } from './record.js';

interface Entry {
  type?: string;
  isMeta?: boolean;
  isCompactSummary?: boolean;
  origin?: { kind?: string };
  message?: { content?: unknown; model?: string };
}
type Block = { type?: string; text?: string; name?: string; input?: { message?: unknown } };

const blocks = (e: Entry): Block[] => {
  const c = e.message?.content;
  return typeof c === 'string' ? [{ type: 'text', text: c }] : Array.isArray(c) ? c : [];
};

/** What the chat said to the agent. Not tool output, and not the harness's own reminders. */
const chatText = (e: Entry): string =>
  e.type !== 'user' || e.isCompactSummary || (e.isMeta && e.origin?.kind !== 'coordinator')
    ? ''
    : blocks(e).flatMap((b) => (b.type === 'text' && b.text ? [b.text] : [])).join('\n');

export function agentFinished(input: string): void {
  let dir: string | null = null;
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
      if (d) note(d, `${n} was mentioned to agent ${event.agent_id}, but not as a brief's first line, so nothing was saved for it`);
    }
    // The latest brief is the one the agent was asked to answer.
    let ask = texts.length - 1;
    while (ask >= 0 && !markers(texts[ask]!).length) ask--;
    if (ask < 0) return;
    const asked = markers(texts[ask]!);
    const { number, repo } = asked[0]!;

    let brief: Brief | null = null;
    try {
      dir = recordDir(repo);
      brief = readBrief(repo, number);
    } catch {
      dir = here();
    }
    if (!brief || !dir) {
      if (dir) note(dir, `an answer for ${number} was not saved: no such brief in ${repo}`);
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
      asked: texts.slice(ask).filter(Boolean).join('\n\n'),
      report,
    };

    const isNew = !entries.slice(0, ask).some((e) => e.type === 'assistant');
    const didEarlier = () => !!brief.after && !!readReview(repo, brief.after)?.reviewers.some((r) => r.answer && r.agent === saved.agent);
    try {
      if (new Set(asked.map((m) => m.number)).size > 1) throw new Error('one message held more than one brief');
      if (!saved.agent) throw new Error('Claude Code gave no agent id');
      if (!isWhole(texts[ask]!, brief.text)) throw new Error("the brief isn't there whole");
      if (!isNew && !didEarlier()) {
        throw new Error(`the agent was already working on something else, and didn't do the earlier review of ${reviewOf(number)}`);
      }
      if (report === null) throw new Error('there is no report');
      saved.answer = parseAnswer(report, brief);
    } catch (e) {
      saved.refused = (e as Error).message;
    }

    const path = `${dir}/${number}.answer.json`;
    if (saved.answer && write(dir, `${number}.answer.json`, saved, true)) return;
    if (existsSync(path)) {
      // Only a second, different answer is worth a line. Talk after a saved one is not.
      let other = saved.answer;
      try {
        if (report !== null) other ??= parseAnswer(report, brief);
      } catch {
        return;
      }
      if (other && !isDeepStrictEqual(other, (JSON.parse(readFileSync(path, 'utf8')) as Saved).answer)) {
        note(dir, `a later answer for ${number} was not saved: it already has one, which is never replaced`);
      }
      return;
    }
    write(dir, `${number}.refused.json`, saved, false);
    note(dir, `the answer for ${number} doesn't count: ${saved.refused}`);
  } catch (e) {
    // A hook never stops the chat.
    try {
      if (dir) note(dir, `an answer could not be saved: ${(e as Error).message}`);
    } catch {
      // Nowhere left to say so.
    }
  }
}
