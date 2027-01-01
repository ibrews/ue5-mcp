// Fast input-shape checks for button readiness, not a second Blueprint parser.
// UEBlueprint still validates the full grammar when the user reads the graph.
import { nativeDump } from './native-input.js';
export const INPUT_LIMIT = 32 * 1024 * 1024;
const bytes = text => new TextEncoder().encode(text).byteLength;

export function blueprintURL(input) {
  const url = new URL(input);
  if (url.protocol !== 'https:' || !['blueprintue.com', 'www.blueprintue.com'].includes(url.hostname) ||
      url.port || url.username || url.password || !/^\/(?:blueprint|render)\/[\w-]+\/?$/.test(url.pathname)) {
    throw new Error('Expected an HTTPS blueprintue.com/blueprint/<id>/ or /render/<id>/ URL.');
  }
  url.search = ''; url.hash = '';
  return url;
}

// Only scan object contents. Quotes in surrounding document headings are prose.
export function quotedAtEnd(line, quoted) {
  for (let i = 0; i < line.length; i++) {
    if (quoted && line[i] === '\\') i++;
    else if (line[i] === '"') quoted = !quoted;
  }
  return quoted;
}

// Used for document wrappers and exact literal preservation. Node syntax is parsed
// by UEBlueprint, not by regex. Keep quoted commas and nested values intact.
export function fields(text) {
  const result = Object.create(null);
  let start = 0, quote = '', depth = 0;
  const add = end => {
    const s = text.slice(start, end).trim(), eq = s.indexOf('=');
    if (eq > 0) result[s.slice(0, eq).trim()] = s.slice(eq + 1).trim();
  };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quote) {
      if (c === '\\') i++;
      else if (c === quote) quote = '';
    } else if (c === '"' || c === "'") quote = c;
    else if (c === '(') depth++;
    else if (c === ')') depth--;
    else if (c === ',' && depth === 0) { add(i); start = i + 1; }
  }
  add(text.length);
  return result;
}

export function unquote(s = '') {
  if (!s.startsWith('"') || !s.endsWith('"')) return s;
  return s.slice(1, -1).replace(/\\([\\"'nrt])/g, (_, c) => ({ n: '\n', r: '\r', t: '\t' }[c] ?? c));
}

// Read a complete wrapper once. A quoted line can itself end in ")".
export function readWrapper(lines, start) {
  const open = lines[start].indexOf('(');
  let level = 0, quote = '';
  for (let end = start; end < lines.length; end++) {
    const line = lines[end];
    for (let i = end === start ? open : 0; i < line.length; i++) {
      const c = line[i];
      if (quote) {
        if (c === '\\') i++;
        else if (c === quote) quote = '';
      } else if (c === '"' || c === "'") quote = c;
      else if (c === '(') level++;
      else if (c === ')' && --level === 0) {
        if (line.slice(i + 1).trim()) throw new Error('Unexpected text after BPGraph at line ' + (end + 1) + '.');
        const wrapper = lines.slice(start, end + 1).join('\n').trimEnd();
        const data = fields(wrapper.slice(open + 1, -1));
        if (!data.NodesString) throw new Error('BPGraph at line ' + (start + 1) + ' has no NodesString.');
        return { data, end };
      }
    }
  }
  throw new Error('Unterminated BPGraph wrapper at line ' + (start + 1) + '.');
}

function checkShape(text, depth = 0) {
  if (typeof text !== 'string' || !text.trim() || text.length > INPUT_LIMIT || depth > 8 ||
      text.includes('\0') || text.trimStart().startsWith('{\\rtf')) return false;
  if (text.trimStart().startsWith('{')) {
    nativeDump(text); return true;
  }
  // Function exports can wrap escaped clipboard text inside BPGraph NodesString.
  let wrapped = false, nesting = 0, objects = 0, quoted = false;
  const lines = text.split(/\r\n?|\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!nesting && /^\s*BPGraph\s*\(/.test(line)) {
      const { data, end } = readWrapper(lines, i);
      if (!checkShape(unquote(data.NodesString), depth + 1)) return false;
      wrapped = true;
      i = end;
      continue;
    }
    if (nesting) {
      const continuation = quoted;
      quoted = quotedAtEnd(line, quoted);
      if (continuation) continue;
    }
    if (/^\s*Begin Object(?:\s|$)/.test(line)) {
      if (nesting === 0 && (!/\bClass=(?:"[^"\r\n]+"|\S+)/.test(line) ||
          !/\bName=(?:"[^"\r\n]+"|\S+)/.test(line))) return false;
      if (++nesting > 128) return false;
    } else if (/^\s*End Object\s*$/.test(line)) {
      if (nesting === 0) return false;
      if (--nesting === 0) objects++;
    }
  }
  return nesting === 0 && (objects > 0 || wrapped);
}

export function looksLikeBlueprint(text) {
  try { return checkShape(text); } catch { return false; }
}

export function inputProblem({ text = '', url = '', files = [] }) {
  if (url) {
    try { blueprintURL(url); }
    catch { return 'Enter a valid HTTPS BlueprintUE blueprint or render link.'; }
  }
  const sources = text.trim() ? [text] : [];
  if (files.length > 100) return 'Use at most 100 files totaling 32 MiB.';
  for (const file of files) {
    if (file.session) {
      const doc = file.session;
      if (doc.kind !== 'blueprint-reader-session' || doc.schema_version !== 1 ||
          !Array.isArray(doc.sources) || !doc.sources.length || doc.sources.length > 100) {
        return 'Choose a saved Blueprint Reader session or Blueprint text file.';
      }
      sources.push(...doc.sources.map(source => source?.text));
    } else sources.push(file.text);
  }
  if (!url && !sources.length) return 'Add Blueprint text, files or a BlueprintUE link to continue.';
  try {
    if (sources.some(source => !checkShape(source))) return 'Use complete Blueprint clipboard text, native graph JSON or a saved session.';
  } catch (error) { return error.message; }
  if (sources.length > 100 || sources.reduce((n, text) => n + bytes(text), 0) > INPUT_LIMIT) {
    return 'Use at most 100 sources totaling 32 MiB.';
  }
  return null;
}
