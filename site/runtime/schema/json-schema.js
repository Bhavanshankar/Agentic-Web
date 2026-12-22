// Dependency-free JSON Schema validator (draft 2020-12 subset used by agent and
// action schemas). FR-NET-007, FR-ACT-002/003, NFR-SEC-004.
//
// Supported keywords: type (incl. integer/null and type arrays), enum, const,
// properties, required, additionalProperties, minProperties, maxProperties,
// items, minItems, maxItems, uniqueItems, minLength, maxLength, pattern, format
// (date, time, date-time, email, uri), minimum, maximum, exclusiveMinimum,
// exclusiveMaximum, multipleOf, anyOf, oneOf, allOf, not.
// Annotations such as description, title, default, examples and x-* are ignored.
import { AgenticError, ErrorCode } from "../core/errors.js";

const MAX_ERRORS = 20;
const KNOWN_TYPES = new Set(["string", "number", "integer", "boolean", "object", "array", "null"]);
const FORMATS = {
  date: /^\d{4}-\d{2}-\d{2}$/,
  time: /^\d{2}:\d{2}(:\d{2})?$/,
  "date-time": /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})?$/,
  email: /^[^\s@]+@[^\s@]+\.[^\s@]+$/,
  uri: /^https?:\/\/[^\s]+$/,
};

const isPlainObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

function typeMatches(type, value) {
  switch (type) {
    case "string": return typeof value === "string";
    case "number": return typeof value === "number" && Number.isFinite(value);
    case "integer": return Number.isInteger(value);
    case "boolean": return typeof value === "boolean";
    case "object": return isPlainObject(value);
    case "array": return Array.isArray(value);
    case "null": return value === null;
    default: return false;
  }
}

export function deepEqual(a, b) {
  if (a === b) return true;
  if (typeof a !== typeof b || a === null || b === null || typeof a !== "object") return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a);
  const kb = Object.keys(b);
  return ka.length === kb.length && ka.every((k) => deepEqual(a[k], b[k]));
}

/** Validate `value` against `schema`. Returns an array of {path, message}. */
export function validate(schema, value, path = "$", errors = []) {
  if (errors.length >= MAX_ERRORS) return errors;
  if (schema === true || schema === undefined || schema === null) return errors;
  if (schema === false) {
    errors.push({ path, message: "is not allowed" });
    return errors;
  }
  const push = (message) => errors.length < MAX_ERRORS && errors.push({ path, message });

  if (schema.allOf) for (const s of schema.allOf) validate(s, value, path, errors);
  if (schema.anyOf && !schema.anyOf.some((s) => validate(s, value, path).length === 0)) push("does not match any allowed form");
  if (schema.oneOf) {
    const matches = schema.oneOf.filter((s) => validate(s, value, path).length === 0).length;
    if (matches !== 1) push(`must match exactly one allowed form (matched ${matches})`);
  }
  if (schema.not && validate(schema.not, value, path).length === 0) push("matches a forbidden form");
  if ("const" in schema && !deepEqual(value, schema.const)) push(`must equal ${JSON.stringify(schema.const)}`);
  if (Array.isArray(schema.enum) && !schema.enum.some((e) => deepEqual(e, value))) {
    push(`must be one of ${schema.enum.map((e) => JSON.stringify(e)).join(", ")}`);
  }

  if (schema.type !== undefined) {
    const types = [].concat(schema.type);
    if (!types.some((t) => typeMatches(t, value))) {
      push(`must be ${types.join(" or ")}`);
      return errors; // further keyword checks would be noise
    }
  }

  if (typeof value === "string") {
    const length = [...value].length;
    if (schema.minLength !== undefined && length < schema.minLength) push(`must have at least ${schema.minLength} characters`);
    if (schema.maxLength !== undefined && length > schema.maxLength) push(`must have at most ${schema.maxLength} characters`);
    if (schema.pattern !== undefined) {
      try {
        if (!new RegExp(schema.pattern, "u").test(value)) push(`must match pattern ${schema.pattern}`);
      } catch {
        push("has an invalid pattern in its schema");
      }
    }
    if (schema.format && FORMATS[schema.format] && !FORMATS[schema.format].test(value)) push(`must be a valid ${schema.format}`);
  }

  if (typeof value === "number") {
    if (schema.minimum !== undefined && value < schema.minimum) push(`must be >= ${schema.minimum}`);
    if (schema.maximum !== undefined && value > schema.maximum) push(`must be <= ${schema.maximum}`);
    if (schema.exclusiveMinimum !== undefined && value <= schema.exclusiveMinimum) push(`must be > ${schema.exclusiveMinimum}`);
    if (schema.exclusiveMaximum !== undefined && value >= schema.exclusiveMaximum) push(`must be < ${schema.exclusiveMaximum}`);
    if (schema.multipleOf !== undefined && Math.abs(value / schema.multipleOf - Math.round(value / schema.multipleOf)) > 1e-9) {
      push(`must be a multiple of ${schema.multipleOf}`);
    }
  }

  if (Array.isArray(value)) {
    if (schema.minItems !== undefined && value.length < schema.minItems) push(`must have at least ${schema.minItems} items`);
    if (schema.maxItems !== undefined && value.length > schema.maxItems) push(`must have at most ${schema.maxItems} items`);
    if (schema.uniqueItems && value.some((v, i) => value.findIndex((w) => deepEqual(v, w)) !== i)) push("must not contain duplicates");
    if (isPlainObject(schema.items)) value.forEach((item, i) => validate(schema.items, item, `${path}[${i}]`, errors));
  }

  if (isPlainObject(value)) {
    const props = isPlainObject(schema.properties) ? schema.properties : {};
    for (const key of Array.isArray(schema.required) ? schema.required : []) {
      if (!(key in value) || value[key] === undefined) errors.length < MAX_ERRORS && errors.push({ path: `${path}.${key}`, message: "is required" });
    }
    const keys = Object.keys(value);
    if (schema.minProperties !== undefined && keys.length < schema.minProperties) push(`must have at least ${schema.minProperties} properties`);
    if (schema.maxProperties !== undefined && keys.length > schema.maxProperties) push(`must have at most ${schema.maxProperties} properties`);
    for (const key of keys) {
      if (key in props) validate(props[key], value[key], `${path}.${key}`, errors);
      else if (schema.additionalProperties === false) errors.length < MAX_ERRORS && errors.push({ path: `${path}.${key}`, message: "is not an allowed property" });
      else if (isPlainObject(schema.additionalProperties)) validate(schema.additionalProperties, value[key], `${path}.${key}`, errors);
    }
  }
  return errors;
}

export function formatErrors(errors) {
  return errors.map((e) => `${e.path} ${e.message}`).join("; ");
}

/** Throw a SCHEMA error when invalid; return the value otherwise. */
export function assertValid(schema, value, label = "value") {
  const errors = validate(schema, value);
  if (errors.length) {
    throw new AgenticError(ErrorCode.SCHEMA, `${label}: ${formatErrors(errors)}`, { details: { errors } });
  }
  return value;
}

/**
 * Check that `schema` itself is a well-formed schema of the supported subset.
 * Used by the network validator and tools/validate.mjs (17.1 "valid JSON Schema").
 */
export function checkSchemaDefinition(schema, path = "$schema", errors = []) {
  if (typeof schema === "boolean") return errors;
  if (!isPlainObject(schema)) {
    errors.push(`${path} must be an object`);
    return errors;
  }
  if (schema.type !== undefined) {
    for (const t of [].concat(schema.type)) if (!KNOWN_TYPES.has(t)) errors.push(`${path}.type has unknown type "${t}"`);
  }
  if (schema.properties !== undefined) {
    if (!isPlainObject(schema.properties)) errors.push(`${path}.properties must be an object`);
    else for (const [k, sub] of Object.entries(schema.properties)) checkSchemaDefinition(sub, `${path}.properties.${k}`, errors);
  }
  if (schema.required !== undefined) {
    if (!Array.isArray(schema.required) || schema.required.some((r) => typeof r !== "string")) errors.push(`${path}.required must be an array of strings`);
    else if (isPlainObject(schema.properties)) {
      for (const r of schema.required) if (!(r in schema.properties)) errors.push(`${path}.required names "${r}" which is not in properties`);
    }
  }
  if (schema.enum !== undefined && (!Array.isArray(schema.enum) || schema.enum.length === 0)) errors.push(`${path}.enum must be a non-empty array`);
  if (schema.pattern !== undefined) {
    try {
      new RegExp(schema.pattern, "u");
    } catch {
      errors.push(`${path}.pattern is not a valid regular expression`);
    }
  }
  if (schema.items !== undefined) checkSchemaDefinition(schema.items, `${path}.items`, errors);
  if (isPlainObject(schema.additionalProperties)) checkSchemaDefinition(schema.additionalProperties, `${path}.additionalProperties`, errors);
  for (const key of ["anyOf", "oneOf", "allOf"]) {
    if (schema[key] !== undefined) {
      if (!Array.isArray(schema[key])) errors.push(`${path}.${key} must be an array`);
      else schema[key].forEach((s, i) => checkSchemaDefinition(s, `${path}.${key}[${i}]`, errors));
    }
  }
  for (const key of ["minLength", "maxLength", "minItems", "maxItems", "minimum", "maximum"]) {
    if (schema[key] !== undefined && typeof schema[key] !== "number") errors.push(`${path}.${key} must be a number`);
  }
  return errors;
}

/** Deterministic JSON serialization (sorted keys) for hashing and idempotency keys. */
export function stableStringify(value) {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  if (isPlainObject(value)) {
    return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${stableStringify(value[k])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}
