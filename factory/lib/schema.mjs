// A small JSON Schema checker (the subset plan.schema.json uses), so the kit needs no install.
// Supported: type, enum, const, required, properties, additionalProperties, items,
// minItems, minLength, minimum, pattern, $ref to "#/$defs/<name>".

function typeOf(v) {
  if (v === null) return 'null';
  if (Array.isArray(v)) return 'array';
  if (Number.isInteger(v)) return 'integer';
  return typeof v; // string, number, boolean, object
}

function typeOk(v, t) {
  const actual = typeOf(v);
  return actual === t || (t === 'number' && actual === 'integer');
}

export function validate(schema, value, root = schema, at = 'plan', errors = []) {
  if (schema.$ref) {
    const name = schema.$ref.replace('#/$defs/', '');
    const target = root.$defs && root.$defs[name];
    if (!target) { errors.push(`${at}: the schema itself is broken (unknown ${schema.$ref})`); return errors; }
    return validate(target, value, root, at, errors);
  }
  if (schema.type) {
    const types = Array.isArray(schema.type) ? schema.type : [schema.type];
    if (!types.some((t) => typeOk(value, t))) {
      errors.push(`${at}: must be ${types.join(' or ')}, but it is ${typeOf(value)}`);
      return errors;
    }
  }
  if ('const' in schema && value !== schema.const) errors.push(`${at}: must be ${JSON.stringify(schema.const)}`);
  if (schema.enum && !schema.enum.includes(value)) {
    errors.push(`${at}: must be one of ${schema.enum.map((e) => JSON.stringify(e)).join(', ')} (it is ${JSON.stringify(value)})`);
  }
  if (typeof value === 'string') {
    if (schema.minLength != null && value.trim().length < schema.minLength) errors.push(`${at}: must not be empty`);
    if (schema.pattern && !new RegExp(schema.pattern).test(value)) errors.push(`${at}: "${value}" does not have the required form (${schema.pattern})`);
  }
  if (typeof value === 'number' && schema.minimum != null && value < schema.minimum) errors.push(`${at}: must be at least ${schema.minimum}`);
  if (Array.isArray(value)) {
    if (schema.minItems != null && value.length < schema.minItems) errors.push(`${at}: needs at least ${schema.minItems} item(s)`);
    if (schema.items) value.forEach((v, i) => validate(schema.items, v, root, `${at}[${i}]`, errors));
  }
  if (typeOf(value) === 'object') {
    for (const key of schema.required || []) {
      if (!(key in value)) errors.push(`${at}: "${key}" is missing`);
    }
    const props = schema.properties || {};
    for (const [key, v] of Object.entries(value)) {
      if (props[key]) validate(props[key], v, root, `${at}.${key}`, errors);
      else if (schema.additionalProperties === false) errors.push(`${at}: "${key}" is not a known field`);
      else if (schema.additionalProperties && typeof schema.additionalProperties === 'object') {
        validate(schema.additionalProperties, v, root, `${at}.${key}`, errors);
      }
    }
  }
  return errors;
}
