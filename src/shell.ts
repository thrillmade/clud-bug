// Just enough shell to find the commands in a line: quotes, $( ), heredocs, and separators.

export interface Word {
  text: string;
  /** Holds a variable or a substitution, so its value isn't known here. */
  dynamic: boolean;
}

/** Words that stand in front of a command without being it. */
const WRAPPERS = new Set(['then', 'do', 'else', 'elif', 'if', 'while', 'until', '!', '{', 'time', 'command', 'exec', 'nohup', 'sudo', 'env', 'nice', 'timeout', 'xargs']);

/** The program a command runs and its arguments, with any `NAME=value` set in front of it. */
export function program(words: Word[]): { head: Word | undefined; args: Word[]; set: Word[] } {
  const set: Word[] = [];
  let i = 0;
  for (let wrapped = false; i < words.length; i++) {
    const { text } = words[i]!;
    if (/^\w+=/.test(text)) set.push(words[i]!);
    else if (WRAPPERS.has(text)) wrapped = true;
    else if (!(wrapped && /^-|^\d+[smh]?$/.test(text))) break;
  }
  return { head: words[i], args: words.slice(i + 1), set };
}

/** Every simple command in `source`, those inside $( ) included. */
export function commands(source: string): Word[][] {
  const found: Word[][] = [];
  let i = 0;

  function script(until: ')' | '`' | null): void {
    let words: Word[] = [];
    let word: Word | null = null;
    let redirect = false;
    let depth = 0;
    const heredocs: { end: string; tabs: boolean }[] = [];
    const add = (text: string, dynamic = false) => {
      word ??= { text: '', dynamic: false };
      word.text += text;
      word.dynamic ||= dynamic;
    };
    const endWord = () => {
      if (word && !redirect) words.push(word);
      if (word) redirect = false;
      word = null;
    };
    const endCommand = () => {
      endWord();
      if (words.length) found.push(words);
      words = [];
    };
    /** At a `$` or a backtick. */
    const expansion = () => {
      const c = source[i]!;
      if (c === '`' || source[i + 1] === '(') {
        i += c === '`' ? 1 : 2;
        script(c === '`' ? '`' : ')');
        add('$()', true);
        return;
      }
      const name = /^\$(\{[^}]*\}|\w+|[@*#?!$-])/.exec(source.slice(i))?.[0];
      add(name ?? '$', !!name);
      i += name?.length ?? 1;
    };
    const bodies = () => {
      for (const { end, tabs } of heredocs.splice(0)) {
        const lines: string[] = [];
        while (i < source.length) {
          const eol = source.indexOf('\n', i);
          const line = source.slice(i, eol < 0 ? source.length : eol);
          i = eol < 0 ? source.length : eol + 1;
          if ((tabs ? line.replace(/^\t+/, '') : line) === end) break;
          lines.push(line);
        }
        // A heredoc is only words, unless a shell reads it.
        const reader = found.at(-1)?.[0]?.text.split('/').pop();
        if (reader && /^(ba|z|da)?sh$/.test(reader)) found.push(...commands(lines.join('\n')));
      }
    };

    while (i < source.length) {
      const c = source[i]!;
      if (c === until && depth === 0) {
        i++;
        break;
      }
      if (c === '\\') {
        if (source[i + 1] !== '\n') add(source[i + 1] ?? '');
        i += 2;
      } else if (c === "'") {
        const close = source.indexOf("'", i + 1);
        add(source.slice(i + 1, close < 0 ? source.length : close));
        i = close < 0 ? source.length : close + 1;
      } else if (c === '"') {
        add('');
        for (i++; i < source.length && source[i] !== '"'; ) {
          if (source[i] === '\\' && '"\\$`\n'.includes(source[i + 1] ?? '')) {
            if (source[i + 1] !== '\n') add(source[i + 1]!);
            i += 2;
          } else if (source[i] === '$' || source[i] === '`') expansion();
          else add(source[i++]!);
        }
        i++;
      } else if (c === '$' || c === '`') {
        expansion();
      } else if (c === '#' && !word) {
        while (i < source.length && source[i] !== '\n') i++;
      } else if (source.startsWith('<<', i) && source[i + 2] !== '<') {
        const m = /^<<(-?)[ \t]*\\?(['"]?)([^\s'"<>;&|()]+)\2/.exec(source.slice(i));
        endWord();
        if (m) heredocs.push({ end: m[3]!, tabs: m[1] === '-' });
        i += m?.[0].length ?? 2;
      } else if (c === '<' || c === '>' || (c === '&' && source[i + 1] === '>')) {
        // `2>` belongs to the redirect, not to the command.
        if (/^\d+$/.test((word as Word | null)?.text ?? '')) word = null;
        endWord();
        redirect = true;
        i += /^[<>&|]+/.exec(source.slice(i))![0].length;
      } else if (c === ' ' || c === '\t' || c === '\r') {
        endWord();
        i++;
      } else if (';&|\n()'.includes(c)) {
        if (c === '(') depth++;
        if (c === ')') depth--;
        endCommand();
        i++;
        if (c === '\n') bodies();
      } else {
        add(c);
        i++;
      }
    }
    endCommand();
  }

  script(null);
  return found;
}
