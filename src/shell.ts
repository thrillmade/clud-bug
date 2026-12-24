// Just enough shell to find the commands in a line: quotes, $( ), heredocs, and separators.

export interface Word {
  text: string;
  /** Holds a variable or a substitution, so its value isn't known here. */
  dynamic: boolean;
}

/** Shell words a command follows directly. */
const KEYWORDS = new Set(['then', 'do', 'else', 'elif', 'if', 'while', 'until', '!', '{']);
/** Programs that run another one, after options of their own. */
const WRAPPERS = new Set(['time', 'command', 'exec', 'nohup', 'sudo', 'env', 'nice', 'timeout', 'xargs', 'stdbuf', 'setsid']);
/** What is looked for behind a wrapper. */
const WRAPPED = /(^|\/)(git|gh|(ba|z|da)?sh|eval)$/;

/** The program a command runs and its arguments, with any `NAME=value` set in front of it. */
export function program(words: Word[]): { head: Word | undefined; args: Word[]; set: Word[] } {
  const set: Word[] = [];
  let i = 0;
  for (let wrapped = false; i < words.length; i++) {
    const { text } = words[i]!;
    if (/^\w+=/.test(text)) set.push(words[i]!);
    else if (KEYWORDS.has(text)) continue;
    else if (WRAPPERS.has(text)) {
      // Whatever options stand between, the first such program after a wrapper is the one that runs.
      const at = words.findIndex((w, j) => j > i && WRAPPED.test(w.text));
      if (at >= 0) {
        set.push(...words.slice(i + 1, at).filter((w) => /^\w+=/.test(w.text)));
        i = at;
        break;
      }
      wrapped = true;
    } else if (!(wrapped && /^-|^\d+[smh]?$/.test(text))) break;
  }
  return { head: words[i], args: words.slice(i + 1), set };
}

/** What `$(cat <<'EOF' ... )` gives, from what follows the `$(`: null when it is anything else, or could vary. */
function heredocText(inside: string): string | null {
  const m = /^[ \t]*cat[ \t]*<<(-?)[ \t]*(['"]?)(\w+)\2[ \t]*\n([\s\S]*?)\n\t*\3\n?\s*\)$/.exec(inside);
  if (!m) return null;
  const [, tabs, quoted, end, body] = m as unknown as string[];
  const lines = body!.split('\n').map((l) => (tabs ? l.replace(/^\t+/, '') : l));
  // A second command after the heredoc, or a body the shell would fill in.
  if (lines.includes(end!) || (!quoted && /[$`\\]/.test(body!))) return null;
  return lines.join('\n');
}

const isShell = (words: Word[]) => /(^|\/)(ba|z|da)?sh$/.test(program(words).head?.text ?? '');

/** Every simple command in `source`, those inside $( ) included, with '(' and ')' around each subshell. */
export function commands(source: string): (Word[] | '(' | ')')[] {
  const found: (Word[] | '(' | ')')[] = [];
  let i = 0;

  function script(until: ')' | '`' | null): void {
    let words: Word[] = [];
    let word: Word | null = null;
    let redirect = false;
    let depth = 0;
    const heredocs: { end: string; tabs: boolean; of: Word[] }[] = [];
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
    const subshell = (close: ')' | '`') => {
      found.push('(');
      script(close);
      found.push(')');
    };
    /** At a `$` or a backtick. */
    const expansion = () => {
      const c = source[i]!;
      if (c === '`' || source[i + 1] === '(') {
        i += c === '`' ? 1 : 2;
        const from = i;
        subshell(c === '`' ? '`' : ')');
        const text = c === '`' ? null : heredocText(source.slice(from, i));
        if (text !== null) return add(text);
        // The one substitution whose answer can be worked out.
        add(/^\s*git\s+rev-parse\s+--show-toplevel\s*[)`]$/.test(source.slice(from, i)) ? '$(toplevel)' : '$()', true);
        return;
      }
      const name = /^\$(\{[^}]*\}|\w+|[@*#?!$-])/.exec(source.slice(i))?.[0];
      add(name ?? '$', !!name);
      i += name?.length ?? 1;
    };
    const bodies = () => {
      for (const { end, tabs, of } of heredocs.splice(0)) {
        const from = i;
        let ended = false;
        const lines: string[] = [];
        while (i < source.length) {
          const eol = source.indexOf('\n', i);
          const line = source.slice(i, eol < 0 ? source.length : eol);
          i = eol < 0 ? source.length : eol + 1;
          if ((ended = (tabs ? line.replace(/^\t+/, '') : line) === end)) break;
          lines.push(line);
        }
        // One that never ends is read as commands.
        if (!ended) {
          i = from;
          continue;
        }
        // A heredoc is only words, unless the command it belongs to, or one it is piped to, is a shell.
        const last = found.at(-1);
        if (isShell(of) || (Array.isArray(last) && isShell(last) && program(last).args.every((w) => w.text.startsWith('-')))) {
          found.push('(', ...commands(lines.join('\n')), ')');
        }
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
      } else if (source.startsWith("$'", i)) {
        const m = /^\$'((?:\\[\s\S]|[^'\\])*)'/.exec(source.slice(i));
        if (m) add(m[1]!.replace(/\\([\s\S])/g, (_, e: string) => (e === 'n' ? '\n' : e === 't' ? '\t' : e)));
        i += m?.[0].length ?? 2;
      } else if (c === "'") {
        const close = source.indexOf("'", i + 1);
        // A quote that never ends is skipped, and the rest is read as commands.
        if (close >= 0) add(source.slice(i + 1, close));
        i = close < 0 ? i + 1 : close + 1;
      } else if (c === '"') {
        if (!/^"(?:\\[\s\S]|[^"\\])*"/.test(source.slice(i))) {
          i++;
          continue;
        }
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
        if (m) heredocs.push({ end: m[3]!, tabs: m[1] === '-', of: words });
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
        endCommand();
        if (c === '(') depth++;
        if (c === ')') depth--;
        if (c === '(' || c === ')') found.push(c);
        i++;
        if (c === '\n') bodies();
      } else {
        // Unquoted {a,b} becomes several words, so what this one says isn't known.
        add(c, c === '{' && /^\{[^\s{}'"]*,[^\s{}'"]*\}/.test(source.slice(i)));
        i++;
      }
    }
    endCommand();
  }

  script(null);
  return found;
}
