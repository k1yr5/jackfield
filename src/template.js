// Template interpolation for jackfield pipelines (docs/SPEC.md §7.1). Pure functions only.
//
// Syntax: {{path}} where path is one of
//   inputs.<key>  prev  prev.text  prev.artifact  steps.<id>  steps.<id>.text  steps.<id>.artifact
// Whitespace around the path is trimmed. Unknown paths and non-string values render as "".
// Numbers and booleans render via String(). Rendering is a single pass: inserted values are
// never scanned again.

"use strict";

const REF_RE = /\{\{([^{}]*)\}\}/g;
const SINGLE_REF_RE = /^\{\{([^{}]*)\}\}$/;

function isObject(value) {
  return value !== null && typeof value === "object";
}

function hasOwn(obj, key) {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

// Leaf coercion: strings pass through, numbers and booleans become text, everything else is "".
function toText(value) {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return "";
}

function resolvePath(ctx, rawPath) {
  const path = rawPath.trim();
  if (!path) return "";
  const parts = path.split(".");
  const root = parts[0];

  if (root === "inputs") {
    if (parts.length !== 2) return "";
    if (!isObject(ctx.inputs) || !hasOwn(ctx.inputs, parts[1])) return "";
    return toText(ctx.inputs[parts[1]]);
  }

  if (root === "prev") {
    if (!isObject(ctx.prev)) return "";
    if (parts.length === 1) return toText(ctx.prev.text);
    if (parts.length === 2 && parts[1] === "text") return toText(ctx.prev.text);
    if (parts.length === 2 && parts[1] === "artifact") return toText(ctx.prev.artifact);
    return "";
  }

  if (root === "steps") {
    if (!isObject(ctx.steps)) return "";
    if (parts.length === 2) {
      const id = parts[1];
      if (!id || !hasOwn(ctx.steps, id)) return "";
      const step = ctx.steps[id];
      if (!isObject(step)) return "";
      return toText(step.text);
    }
    if (parts.length === 3 && (parts[2] === "text" || parts[2] === "artifact")) {
      const id = parts[1];
      if (!id || !hasOwn(ctx.steps, id)) return "";
      const step = ctx.steps[id];
      if (!isObject(step)) return "";
      return toText(step[parts[2]]);
    }
    return "";
  }

  return "";
}

/**
 * Render a template string against a context.
 * ctx = { inputs: {key: value}, steps: {id: {text?, artifact?}}, prev: {text?, artifact?} }
 * Non-string templates: null/undefined -> "", anything else -> String(template).
 */
function render(template, ctx) {
  if (template === null || template === undefined) return "";
  const source = typeof template === "string" ? template : String(template);
  const context = isObject(ctx) ? ctx : {};
  return source.replace(REF_RE, (match, inner) => resolvePath(context, inner));
}

/**
 * List the reference paths used by a template, in first-seen order, trimmed and distinct.
 * Non-string templates and empty {{}} placeholders yield no references.
 */
function references(template) {
  if (typeof template !== "string") return [];
  const seen = new Set();
  const out = [];
  REF_RE.lastIndex = 0;
  let match;
  while ((match = REF_RE.exec(template)) !== null) {
    const path = match[1].trim();
    if (!path || seen.has(path)) continue;
    seen.add(path);
    out.push(path);
  }
  REF_RE.lastIndex = 0;
  return out;
}

/**
 * Return the path when the template is exactly one {{path}} placeholder (trimmed, nothing
 * around it), otherwise null. Non-string templates yield null.
 */
function isSingleRef(template) {
  if (typeof template !== "string") return null;
  const match = SINGLE_REF_RE.exec(template.trim());
  if (!match) return null;
  const path = match[1].trim();
  if (!path || /\s/.test(path)) return null;
  return path;
}

module.exports = { render, references, isSingleRef };
