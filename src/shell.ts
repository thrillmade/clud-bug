// Just enough shell to find the commands in a line: quotes, $( ), heredocs, and separators.

export interface Word {
  text: string;
  /** Holds a variable or a substitution, so its value isn't known here. */
  dynamic: boolean;
  /** The elements of `NAME=( ... )`, on its `NAME=` word. */
  list?: Word[];
}

/** Shell words a command follows directly. */
const KEYWORDS = new Set(['then', 'do', 'else', 'elif', 'if', 'while', 'until', '!', '{']);
/** Programs that run another one, after options of their own. */
const WRAPPERS = new Set(['time', 'command', 'exec', 'nohup', 'sudo', 'env', 'nice', 'timeout', 'xargs', 'stdbuf', 'setsid']);
/** What is looked for behind a wrapper. */
const WRAPPED = /(^|\/)(git|gh|(ba|z|da)?sh|eval)$/;

/** The options, by wrapper, whose value is the next word. */
const TAKES: Record<string, RegExp> = { sudo: /^-[ug]$/, nice: /^-n$/, xargs: /^-[nPILs]$/, timeout: /^-[ks]$/, stdbuf: /^-[ioe]$/ };

/** The program a command runs and its arguments, with any `NAME=value` set in front of it. */
export function program(words: Word[]): { head: Word | undefined; args: Word[]; set: Word[] } {
  const set: Word[] = [];
  let i = 0;
  let wrapper = '';
  // `timeout` takes a duration before its program.
  let timed = false;
  for (; i < words.length; i++) {
    const { text, dynamic } = words[i]!;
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
      wrapper = text;
    } else if (wrapper && /^-|^\d+[smh]?$/.test(text)) timed ||= !text.startsWith('-');
    // A variable there is that value, not the program.
    else if (dynamic && TAKES[wrapper]?.test(words[i - 1]!.text)) continue;
    else if (dynamic && wrapper === 'timeout' && !timed) timed = true;
    else break;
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

/** Where the arithmetic that opens with `((` at `from` ends, past its `))`, or -1 if these are 2 subshells. */
function arithmeticEnd(source: string, from: number): number {
  let depth = 0;
  for (let j = from + 2; j < source.length; j++) {
    const c = source[j];
    if (c === '\\') j++;
    else if (c === "'" || c === '"') {
      const close = source.indexOf(c, j + 1);
      if (close >= 0) j = close;
    } else if (c === '(') depth++;
    else if (c === ')' && depth-- === 0) return source[j + 1] === ')' ? j + 2 : -1;
  }
  return -1;
}

/** Where the `${` at `from` ends, past its `}`, or -1. */
function braceEnd(source: string, from: number): number {
  let depth = 0;
  for (let j = from + 1; j < source.length; j++) {
    const c = source[j];
    if (c === '\\') j++;
    else if (c === "'" || c === '"') {
      // A quote may be only a letter here, as in "${x:-it's}": what parts commands is never skipped.
      const close = source.indexOf(c, j + 1);
      if (close >= 0 && !/[;&|\n]/.test(source.slice(j, close))) j = close;
    } else if (c === '{') depth++;
    else if (c === '}' && --depth === 0) return j + 1;
  }
  return -1;
}

/**
 * Every simple command in `source`, those inside $( ) included, with '(' and ')' around each subshell.
 * A '?' says that a `[[`, an array, or a `case` pattern never ended, so some words may not have been read.
 */
export function commands(source: string): (Word[] | '(' | ')' | '?')[] {
  const found: (Word[] | '(' | ')' | '?')[] = [];
  let i = 0;

  function script(until: ')' | '`' | null): void {
    let words: Word[] = [];
    let word: Word | null = null;
    let redirect = false;
    let depth = 0;
    /** Inside `[[ ]]`, an array, or a `case` pattern, where no word starts a command. */
    let mode: 'test' | 'list' | 'pattern' | null = null;
    let items: Word[] = [];
    let patterns = 0;
    let cases = 0;
    const heredocs: { end: string; tabs: boolean; quoted: boolean; of: Word[] }[] = [];
    const add = (text: string, dynamic = false) => {
      word ??= { text: '', dynamic: false };
      word.text += text;
      word.dynamic ||= dynamic;
    };
    const first = () => words.findIndex((w) => !KEYWORDS.has(w.text));
    const pattern = () => {
      mode = 'pattern';
      patterns = 0;
    };
    const endWord = () => {
      const ended = word;
      word = null;
      if (!ended) return;
      if (redirect) redirect = false;
      else if (mode === 'list') items.push(ended);
      else if (mode === 'pattern') {
        if (patterns++ === 0 && ended.text === 'esac') {
          mode = null;
          cases--;
        }
      } else {
        words.push(ended);
        const at = first();
        if (mode === 'test') {
          if (ended.text === ']]') mode = null;
        } else if (ended.text === '[[' && at === words.length - 1 && source.slice(i - 2, i) === '[[') {
          // Only where it closes, so that nothing after it is taken for part of it.
          if (/\]\](?=[\s;&|)<>]|$)/.test(source.slice(i))) mode = 'test';
        } else if (ended.text === 'in' && words.length - at === 3 && words[at]!.text === 'case' && /\besac\b/.test(source.slice(i))) {
          found.push(words);
          words = [];
          cases++;
          pattern();
        }
      }
    };
    const endCommand = () => {
      endWord();
      if (!words.length) return;
      if (words[first()]?.text === 'esac') cases--;
      found.push(words);
      words = [];
    };
    /** Steps over what is only words, up to `to`, reading whatever it substitutes. */
    const substitutions = (to: number) => {
      const held: Word | null = word;
      word = null;
      while (i < to) {
        if (source[i] === '\\') i += 2;
        else if (source[i] === '`' || source.startsWith('$(', i)) expansion();
        else i++;
      }
      word = held;
    };
    /** From inside `((`, past its `))`. */
    const arithmetic = (end: number) => {
      substitutions(end - 2);
      i = Math.max(i, end);
    };
    const subshell = (close: ')' | '`') => {
      found.push('(');
      script(close);
      found.push(')');
    };
    /** At a `$` or a backtick. */
    const expansion = () => {
      const c = source[i]!;
      const sum = source.startsWith('$((', i) ? arithmeticEnd(source, i + 1) : -1;
      if (sum >= 0) {
        i += 3;
        arithmetic(sum);
        return add('$()', true);
      }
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
      const end = source.startsWith('${', i) ? braceEnd(source, i) : -1;
      if (end >= 0) {
        const text = source.slice(i, end);
        i += 2;
        substitutions(end - 1);
        i = Math.max(i, end);
        return add(text, true);
      }
      const name = /^\$(\w+|[@*#?!$-])/.exec(source.slice(i))?.[0];
      add(name ?? '$', !!name);
      i += name?.length ?? 1;
    };
    const bodies = () => {
      for (const { end, tabs, quoted, of } of heredocs.splice(0)) {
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
        } else if (!quoted) {
          // The shell runs what an unquoted one substitutes.
          const after = i;
          const to = from + lines.join('\n').length;
          i = from;
          substitutions(to);
          i = after;
        }
      }
    };

    while (i < source.length) {
      const c = source[i]!;
      // `<( )` and `>( )` run what they hold, wherever they stand.
      if ((c === '<' || c === '>') && source[i + 1] === '(') {
        i += 2;
        subshell(')');
        add('$()', true);
        continue;
      }
      // Here `;`, `|`, parentheses, and line ends only part the words.
      if (mode && ';&|\n()<>'.includes(c)) {
        endWord();
        // A `]]` or an `esac` that ends here leaves this to part what follows.
        if (!(mode as unknown)) continue;
        i++;
        if (c === ')' && (mode as string) !== 'test') mode = null;
        if (c === '\n') bodies();
        continue;
      }
      if (cases > 0 && (source.startsWith(';;', i) || source.startsWith(';&', i))) {
        endCommand();
        pattern();
        i += source.startsWith(';;&', i) ? 3 : 2;
        continue;
      }
      const sum = c === '(' && !word ? arithmeticEnd(source, i) : -1;
      if (source[i + 1] === '(' && sum >= 0) {
        endCommand();
        i += 2;
        arithmetic(sum);
        continue;
      }
      if (c === '(' && /^\w+(\[[^\]]*\])?\+?=$/.test((word as Word | null)?.text ?? '')) {
        const holder: Word = word!;
        holder.dynamic = true;
        endWord();
        holder.list = items = [];
        mode = 'list';
        i++;
        continue;
      }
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
        const m = /^<<(-?)[ \t]*(\\?)(['"]?)([^\s'"<>;&|()]+)\3/.exec(source.slice(i));
        endWord();
        if (m) heredocs.push({ end: m[4]!, tabs: m[1] === '-', quoted: !!(m[2] || m[3]), of: words });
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
    if (mode) found.push('?');
  }

  script(null);
  return found;
}
