// Shared intake contract for native dump_blueprint_graph JSON. This is data,
// never executable code or Blueprint clipboard text to paste back into Unreal.
const object = x => x && typeof x === 'object' && !Array.isArray(x);
const string = x => typeof x === 'string' && x.length > 0;
export const guidKey = id => id.replaceAll('-', '').toUpperCase();
// Validate before folding. Stripping arbitrary dashes can alias a broken link to a real pin.
// Keep the four-word (8-8-8-8) spelling previously accepted alongside compact and UUID forms.
const guidFormat = /^(?:[a-f0-9]{32}|[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}|(?:[a-f0-9]{8}-){3}[a-f0-9]{8})$/i;
const guid = x => string(x) && guidFormat.test(x) && !/^0+$/.test(guidKey(x));
const textValue = x => typeof x === 'string';
const boolean = x => typeof x === 'boolean';
const nullable = valid => x => x === null || valid(x);
const count = x => Number.isSafeInteger(x) && x >= 0;

function require(condition, message) { if (!condition) throw new Error(`Native graph JSON: ${message}`); }
function optional(record, keys, valid, expected, path) {
  for (const key of keys) {
    if (record[key] !== undefined) require(valid(record[key]), `${path}.${key} must be ${expected}.`);
  }
}
function parseJSON(text, label) {
  try { return JSON.parse(text); }
  catch { throw new Error(`Native graph JSON: ${label} must contain complete JSON.`); }
}
function complete(value) {
  require(object(value), 'expected an object.');
  require(!value.isError && !value.error && value.success !== false, 'the tool returned an error.');
  require(!value.truncated && !value._truncated && !value._continuation_token &&
    !value.continuation_token && !value._meta?.continuation_token,
  'response is incomplete; retrieve and reassemble every continuation chunk first.');
}
export function nativeDump(text) {
  let value = parseJSON(text, 'input');
  for (let depth = 0; depth < 4; depth++) {
    complete(value);
    if (Array.isArray(value.graphs)) break;
    if (object(value.structuredContent)) value = value.structuredContent;
    else if (object(value.result)) value = value.result; // JSON-RPC envelope
    else if (Array.isArray(value.content)) {
      require(value.content.every(block => object(block) && string(block.type)), 'invalid content block.');
      const blocks = value.content.filter(x => x.type === 'text');
      require(blocks.length === 1 && textValue(blocks[0].text), 'content must include one complete JSON text block.');
      value = parseJSON(blocks[0].text, 'content text');
    } else break;
  }
  complete(value);
  require(string(value.blueprint_path) && Array.isArray(value.graphs) && value.graphs.length > 0,
    'expected a dump_blueprint_graph result with blueprint_path and graphs.');
  require(value.reader_schema_version === undefined || value.reader_schema_version === 1,
    'unsupported reader_schema_version.');
  const modern = value.reader_schema_version === 1;
  const validId = modern ? guid : string;
  const idType = modern ? 'a valid GUID' : 'a nonempty pin identifier';
  optional(value, ['package_dirty'], nullable(boolean), 'a boolean', 'dump');
  optional(value, ['compilation_status'], nullable(textValue), 'a string', 'dump');
  for (const [gi, g] of value.graphs.entries()) {
    const graph = `graphs[${gi}]`;
    require(object(g) && string(g.name) && Array.isArray(g.nodes), `invalid graph at ${graph}.`);
    optional(g, ['path', 'clipboard_text'], nullable(textValue), 'a string', graph);
    optional(g, ['connection_count', 'child_graph_count'], nullable(count), 'a nonnegative integer', graph);
    if (g.node_count !== undefined) require(g.node_count === g.nodes.length, `${graph}.node_count mismatch.`);
    const nodes = new Set();
    for (const [ni, n] of g.nodes.entries()) {
      const node = `${graph}.nodes[${ni}]`;
      require(object(n) && string(n.node_id) && string(n.node_class) && Array.isArray(n.pins), `invalid node at ${node}.`);
      require(validId(n.node_id), `${node}.node_id must be a valid GUID.`);
      const nodeKey = modern ? guidKey(n.node_id) : n.node_id;
      require(!nodes.has(nodeKey), `duplicate node_id at ${node}; cannot resolve links safely.`);
      nodes.add(nodeKey);
      optional(n, ['node_title', 'node_path', 'function_name', 'function_owner', 'variable_name',
        'variable_scope', 'macro_path', 'comment'], nullable(textValue), 'a string', node);
      optional(n, ['x', 'y'], nullable(Number.isFinite), 'a finite number', node);
      optional(n, ['is_pure'], nullable(boolean), 'a boolean', node);
      const pins = new Set();
      for (const [pi, p] of n.pins.entries()) {
        const pin = `${node}.pins[${pi}]`;
        require(object(p) && textValue(p.name) && ['Input', 'Output'].includes(p.direction) &&
          textValue(p.type), `invalid pin at ${pin}.`);
        if (modern || p.pin_id != null) require(validId(p.pin_id), `${pin}.pin_id must be ${idType}.`);
        optional(p, ['default_value', 'default_object', 'default_text', 'internal_name'], textValue, 'a string', pin);
        optional(p, ['sub_type', 'sub_type_object', 'container'], nullable(textValue), 'a string', pin);
        optional(p, ['is_reference', 'is_const', 'is_hidden', 'is_orphaned'], nullable(boolean), 'a boolean', pin);
        if (p.parent_pin_id != null && p.parent_pin_id !== '')
          require(validId(p.parent_pin_id), `${pin}.parent_pin_id must be ${idType}.`);
        optional(p, ['sub_pin_ids', 'connected_to'], Array.isArray, 'an array', pin);
        for (const child of p.sub_pin_ids ?? []) require(validId(child), `${pin}.sub_pin_ids entries must be ${idType}.`);
        const key = modern ? guidKey(p.pin_id) : (p.pin_id ?? JSON.stringify([p.direction, p.internal_name ?? p.name]));
        require(!pins.has(key), `ambiguous/duplicate pin identity at ${pin}.`);
        pins.add(key);
        for (const [li, link] of (p.connected_to ?? []).entries()) {
          const endpoint = `${pin}.connected_to[${li}]`;
          require(object(link), `invalid link endpoint at ${endpoint}.`);
          require(validId(link.node_id), `invalid ${endpoint}.node_id.`);
          if (modern || link.pin_id != null) require(validId(link.pin_id), `invalid ${endpoint}.pin_id.`);
          if (!modern || link.pin_name !== undefined) require(textValue(link.pin_name), `invalid ${endpoint}.pin_name.`);
        }
      }
    }
  }
  return value;
}

export function fileInput(name, text) {
  if (name.toLowerCase().endsWith('.json')) {
    const doc = JSON.parse(text);
    if (doc?.kind === 'blueprint-reader-session') return { session: doc };
  }
  return { name, text };
}
