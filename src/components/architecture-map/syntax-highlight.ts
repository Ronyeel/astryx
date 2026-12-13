export type CodeTokenKind =
  | 'comment'
  | 'keyword'
  | 'string'
  | 'number'
  | 'type'
  | 'function'
  | 'constant'
  | 'operator'
  | 'plain';

export type CodeToken = { kind: CodeTokenKind; text: string };

const keywords = new Set([
  'as',
  'async',
  'await',
  'break',
  'case',
  'catch',
  'class',
  'const',
  'continue',
  'default',
  'delete',
  'do',
  'else',
  'export',
  'extends',
  'finally',
  'for',
  'from',
  'function',
  'get',
  'if',
  'implements',
  'import',
  'in',
  'instanceof',
  'interface',
  'let',
  'new',
  'of',
  'private',
  'protected',
  'public',
  'readonly',
  'return',
  'set',
  'static',
  'super',
  'switch',
  'this',
  'throw',
  'try',
  'typeof',
  'type',
  'var',
  'void',
  'while',
  'yield',
]);

const builtInTypes = new Set([
  'any',
  'Array',
  'bigint',
  'boolean',
  'Date',
  'Error',
  'Map',
  'never',
  'Number',
  'object',
  'Promise',
  'Record',
  'Set',
  'string',
  'unknown',
]);

const numberPattern = /^(?:0[xob][\da-f]+|\d+(?:\.\d+)?(?:e[+-]?\d+)?n?)/i;
const identifierPattern = /^[A-Za-z_$][\w$]*/;
const operatorPattern =
  /^(?:===|!==|=>|==|!=|<=|>=|\+\+|--|&&|\|\||\?\?|\?\.|\+=|-=|\*=|\/=|[+\-*\x2f%=&|^!~<>?:])/;

export function highlightCodeLines(lines: string[]): CodeToken[][] {
  let inBlockComment = false;
  let inTemplateString = false;

  return lines.map((line) => {
    const tokens: CodeToken[] = [];
    let index = 0;
    let previousWord = '';

    const push = (text: string, kind: CodeTokenKind = 'plain') => {
      if (!text) return;
      const last = tokens.at(-1);
      if (last?.kind === kind) last.text += text;
      else tokens.push({ kind, text });
    };

    while (index < line.length) {
      const rest = line.slice(index);

      if (inBlockComment) {
        const closeIndex = rest.indexOf('*/');
        if (closeIndex < 0) {
          push(rest, 'comment');
          index = line.length;
        } else {
          push(rest.slice(0, closeIndex + 2), 'comment');
          index += closeIndex + 2;
          inBlockComment = false;
        }
        continue;
      }

      if (inTemplateString) {
        const closeIndex = rest.indexOf('`');
        if (closeIndex < 0) {
          push(rest, 'string');
          index = line.length;
        } else {
          push(rest.slice(0, closeIndex + 1), 'string');
          index += closeIndex + 1;
          inTemplateString = false;
        }
        continue;
      }

      if (rest.startsWith('//')) {
        push(rest, 'comment');
        break;
      }
      if (rest.startsWith('/*')) {
        inBlockComment = true;
        continue;
      }

      const first = line[index];
      if (first === '"' || first === "'" || first === '`') {
        let end = index + 1;
        let escaped = false;
        while (end < line.length) {
          const character = line[end];
          if (!escaped && character === first) {
            end += 1;
            break;
          }
          if (!escaped && character === '\\') escaped = true;
          else escaped = false;
          end += 1;
        }
        push(line.slice(index, end), 'string');
        if (first === '`' && line[end - 1] !== '`') inTemplateString = true;
        index = end;
        continue;
      }

      const number = rest.match(numberPattern)?.[0];
      if (number) {
        push(number, 'number');
        index += number.length;
        previousWord = '';
        continue;
      }

      const identifier = rest.match(identifierPattern)?.[0];
      if (identifier) {
        const next = line.slice(index + identifier.length).trimStart()[0];
        const kind: CodeTokenKind = keywords.has(identifier)
          ? 'keyword'
          : builtInTypes.has(identifier) || /^[A-Z]/.test(identifier)
            ? 'type'
            : next === '(' || previousWord === 'function'
              ? 'function'
              : /^[A-Z][A-Z\d_]+$/.test(identifier)
                ? 'constant'
                : 'plain';
        push(identifier, kind);
        previousWord = identifier;
        index += identifier.length;
        continue;
      }

      const operator = rest.match(operatorPattern)?.[0];
      if (operator) {
        push(operator, 'operator');
        index += operator.length;
        previousWord = '';
        continue;
      }

      push(first);
      if (!/\s/.test(first)) previousWord = '';
      index += 1;
    }

    return tokens;
  });
}
