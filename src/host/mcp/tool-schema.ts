// Tool schemas handed to a model or a CLI MCP client. A tool may describe a
// property as a union with no `type` of its own, list null in an enum, or use
// `$ref`/`$defs`; strict JSON Schema validators refuse such a tool list. Every
// schema is flattened to plain JSON Schema before it leaves the host, so the
// same tool list works everywhere.

type SchemaObject = Record<string, unknown>

function scalarType(type: unknown): type is string {
  return typeof type === 'string'
}

function isSchemaObject(value: unknown): value is SchemaObject {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

const SCHEMA_UNION_KEYS = ['oneOf', 'anyOf', 'allOf']
const SCHEMA_MAP_KEYS = ['properties', 'patternProperties', 'dependentSchemas']
const SCHEMA_CHILD_KEYS = [
  'items',
  'prefixItems',
  'additionalItems',
  'additionalProperties',
  'unevaluatedProperties',
  'unevaluatedItems',
  'propertyNames',
  'contentSchema',
  'contains',
  'not',
  'if',
  'then',
  'else',
]
const REF_DEF_KEYS = ['$ref', '$defs', 'definitions', '$dynamicRef', '$recursiveRef', '$dynamicAnchor', '$recursiveAnchor']
const MAX_REF_DEPTH = 32
const MAX_REF_EXPANSIONS = 5000

// Whether a JSON value satisfies one JSON Schema primitive type name.
function matchesSchemaType(value: unknown, type: string): boolean {
  switch (type) {
    case 'string': return typeof value === 'string'
    case 'boolean': return typeof value === 'boolean'
    case 'integer': return typeof value === 'number' && Number.isInteger(value)
    case 'number': return typeof value === 'number' && Number.isFinite(value)
    case 'array': return Array.isArray(value)
    case 'object': return value !== null && typeof value === 'object' && !Array.isArray(value)
    case 'null': return value === null
    default: return false
  }
}

// A branch a union can fall back to: anything except a bare null. A null-only
// type union ("type": ["null"], or the unsatisfiable empty one) names no usable
// type either.
function nullBranch(branch: unknown): boolean {
  if (!isSchemaObject(branch))
    return false
  const type = branch.type
  if (type === 'null')
    return true
  return Array.isArray(type) && !type.some(part => typeof part === 'string' && part !== 'null')
}

// The type a non-empty enum implies, for a schema that carries none.
function enumType(values: readonly unknown[]): string | undefined {
  const kept = values.filter(value => value !== null)
  if (kept.length === 0)
    return undefined
  if (kept.every(value => typeof value === 'string'))
    return 'string'
  if (kept.every(value => typeof value === 'boolean'))
    return 'boolean'
  if (kept.every(value => typeof value === 'number'))
    return kept.every(value => typeof value === 'number' && Number.isInteger(value)) ? 'integer' : 'number'
  return undefined
}

interface TypedOptions {
  negated?: boolean
  enumValues?: readonly unknown[]
}

// A schema with a `type` on every node it can name one for, and no null left
// in a scalar enum: the two things strict validators reject in an otherwise
// valid schema. The input is never changed.
function typed(node: unknown, { negated = false, enumValues }: TypedOptions = {}): unknown {
  if (!isSchemaObject(node))
    return node
  const out: SchemaObject = { ...node }
  for (const key of REF_DEF_KEYS)
    delete out[key]
  delete out.const
  let narrowedType = false
  for (const key of SCHEMA_UNION_KEYS) {
    const list = node[key]
    const branches = Array.isArray(list) ? list : undefined
    const first = branches?.find(branch => !nullBranch(branch))
      ?? (negated && branches !== undefined
        ? branches.find(branch => isSchemaObject(branch) && (branch.type === 'null' || (Array.isArray(branch.type) && branch.type.includes('null'))))
        : undefined)
    delete out[key]
    if (first !== undefined) {
      const inheritedEnum = Array.isArray(out.enum) ? out.enum : enumValues
      const firstSchema = isSchemaObject(first) ? first : undefined
      if (Array.isArray(firstSchema?.type) && Array.isArray(inheritedEnum))
        narrowedType = true
      const merged = typed(first, {
        negated,
        enumValues: Array.isArray(firstSchema?.enum) ? undefined : inheritedEnum,
      })
      if (isSchemaObject(merged))
        Object.assign(out, merged)
    }
  }
  // A type union collapses to its first non-null type that admits an enum value
  // (or the first non-null type when no enum narrows it); a null-only union
  // disappears in positive schemas so the shape or enum below can name a type,
  // but stays `type: 'null'` inside `not` so null exclusion does not widen into
  // `not: {}` and reject every value.
  const activeEnum = Array.isArray(out.enum) ? out.enum : enumValues
  if (Array.isArray(out.type)) {
    const hasNull = out.type.includes('null')
    const named = out.type.filter((part): part is string => typeof part === 'string' && part !== 'null')
    if (named.length > 0) {
      const matched = Array.isArray(activeEnum)
        ? named.find(candidate => activeEnum.some(value => value !== null && matchesSchemaType(value, candidate)))
        : undefined
      out.type = matched ?? named[0]
      if (matched !== undefined)
        narrowedType = true
    }
    else if (negated && hasNull) {
      out.type = 'null'
    }
    else {
      delete out.type
    }
  }
  // Property names and enum/default payloads are data, not schema keywords.
  for (const key of SCHEMA_MAP_KEYS) {
    if (isSchemaObject(out[key])) {
      out[key] = Object.fromEntries(Object.entries(out[key]).map(([name, schema]) => [name, typed(schema, { negated })]))
    }
  }
  // Draft-07 `dependencies` values are either property-name arrays (data) or sub-schemas.
  if (isSchemaObject(out.dependencies)) {
    out.dependencies = Object.fromEntries(Object.entries(out.dependencies).map(([name, value]) => [
      name,
      isSchemaObject(value) ? typed(value, { negated }) : value,
    ]))
  }
  for (const key of SCHEMA_CHILD_KEYS) {
    const value = out[key]
    if (value !== undefined) {
      const childOptions = { negated: key === 'not' ? !negated : negated }
      out[key] = Array.isArray(value) ? value.map(item => typed(item, childOptions)) : typed(value, childOptions)
    }
  }
  if (out.type === undefined) {
    if (out.properties !== undefined)
      out.type = 'object'
    else if (out.items !== undefined)
      out.type = 'array'
    else if (Array.isArray(out.enum))
      out.type = enumType(out.enum)
  }
  if (Array.isArray(out.enum) && scalarType(out.type) && out.type !== 'null') {
    const typeName = out.type
    const matched = narrowedType ? out.enum.filter(value => value !== null && matchesSchemaType(value, typeName)) : []
    out.enum = matched.length > 0 ? matched : out.enum.filter(value => value !== null)
  }
  return out
}

// Whether any schema-keyword position carries a ref or definition map. Property
// names and literal payloads (default/enum/const) are data and are never inspected.
function hasSchemaRefsOrDefs(node: unknown, seen = new WeakSet<object>()): boolean {
  if (!isSchemaObject(node) || seen.has(node))
    return false
  seen.add(node)
  for (const key of REF_DEF_KEYS) {
    if (Object.hasOwn(node, key))
      return true
  }
  for (const key of SCHEMA_UNION_KEYS) {
    const list = node[key]
    if (Array.isArray(list) && list.some(branch => hasSchemaRefsOrDefs(branch, seen)))
      return true
  }
  for (const key of SCHEMA_MAP_KEYS) {
    const map = node[key]
    if (isSchemaObject(map) && Object.values(map).some(schema => hasSchemaRefsOrDefs(schema, seen)))
      return true
  }
  if (isSchemaObject(node.dependencies)) {
    for (const value of Object.values(node.dependencies)) {
      if (isSchemaObject(value) && hasSchemaRefsOrDefs(value, seen))
        return true
    }
  }
  for (const key of SCHEMA_CHILD_KEYS) {
    const value = node[key]
    if (Array.isArray(value)) {
      if (value.some(item => hasSchemaRefsOrDefs(item, seen)))
        return true
    }
    else if (isSchemaObject(value) && hasSchemaRefsOrDefs(value, seen)) {
      return true
    }
  }
  return false
}

// Resolve a local JSON Pointer (`#/...`) against the root schema without
// touching prototype properties.
function resolveLocalPointer(root: SchemaObject, ref: unknown): SchemaObject | undefined {
  if (typeof ref !== 'string' || !ref.startsWith('#/'))
    return undefined
  let current: unknown = root
  for (const segment of ref.slice(2).split('/')) {
    let decoded = segment
    try {
      decoded = decodeURIComponent(segment)
    }
    catch {}
    const token = decoded.replace(/~1/g, '/').replace(/~0/g, '~')
    if (current === null || typeof current !== 'object')
      return undefined
    if (Array.isArray(current)) {
      if (!/^(?:0|[1-9]\d*)$/.test(token) || !Object.hasOwn(current, token))
        return undefined
      current = current[Number(token)]
    }
    else {
      if (!Object.hasOwn(current, token))
        return undefined
      current = (current as SchemaObject)[token]
    }
  }
  return isSchemaObject(current) ? current : undefined
}

interface InlineContext {
  readonly root: SchemaObject
  readonly resolving: Set<string>
  readonly ancestors: WeakSet<object>
  readonly budget: { remaining: number }
}

function inlineChildren(out: SchemaObject, depth: number, context: InlineContext): SchemaObject {
  for (const key of SCHEMA_UNION_KEYS) {
    const list = out[key]
    if (Array.isArray(list))
      out[key] = list.map(branch => inlineRefs(branch, depth, context))
  }
  for (const key of SCHEMA_MAP_KEYS) {
    const map = out[key]
    if (isSchemaObject(map)) {
      out[key] = Object.fromEntries(Object.entries(map).map(([name, schema]) => [
        name,
        inlineRefs(schema, depth, context),
      ]))
    }
  }
  if (isSchemaObject(out.dependencies)) {
    out.dependencies = Object.fromEntries(Object.entries(out.dependencies).map(([name, value]) => [
      name,
      isSchemaObject(value) ? inlineRefs(value, depth, context) : value,
    ]))
  }
  for (const key of SCHEMA_CHILD_KEYS) {
    const value = out[key]
    if (Array.isArray(value))
      out[key] = value.map(item => inlineRefs(item, depth, context))
    else if (isSchemaObject(value))
      out[key] = inlineRefs(value, depth, context)
  }
  return out
}

function inlineRefs(node: unknown, depth: number, context: InlineContext): unknown {
  if (!isSchemaObject(node))
    return node
  if (context.ancestors.has(node))
    return {}
  context.ancestors.add(node)
  try {
    const ref = Object.hasOwn(node, '$ref') && typeof node.$ref === 'string' ? node.$ref : undefined
    const siblings: SchemaObject = { ...node }
    for (const key of REF_DEF_KEYS)
      delete siblings[key]
    inlineChildren(siblings, depth, context)
    if (ref === undefined)
      return siblings
    // Break recursive cycles (such as Zod's z.json() self-reference through
    // additionalProperties/items) and depth/expansion limits to an unconstrained
    // schema so strict validators never reject required `$ref` loops.
    if (ref === '#' || context.resolving.has(ref) || depth >= MAX_REF_DEPTH || context.budget.remaining <= 0)
      return siblings
    const target = resolveLocalPointer(context.root, ref)
    if (target === undefined || context.ancestors.has(target))
      return siblings
    context.budget.remaining -= 1
    context.resolving.add(ref)
    let expanded: unknown
    try {
      expanded = inlineRefs(target, depth + 1, context)
    }
    finally {
      context.resolving.delete(ref)
    }
    const expandedSchema = isSchemaObject(expanded) ? expanded : {}
    if (Object.keys(siblings).length === 0)
      return expandedSchema
    const merged: SchemaObject = { ...expandedSchema, ...siblings }
    if (isSchemaObject(expandedSchema.properties) && isSchemaObject(siblings.properties))
      merged.properties = { ...expandedSchema.properties, ...siblings.properties }
    if (Array.isArray(expandedSchema.required) && Array.isArray(siblings.required))
      merged.required = [...new Set([...expandedSchema.required, ...siblings.required])]
    return merged
  }
  finally {
    context.ancestors.delete(node)
  }
}

// Resolve local `$ref`/`$defs` and break recursive reference cycles while
// preserving unions and `const` discriminators for the schema pass that follows.
// Schemas with no refs or defs are returned unchanged.
export function inlineToolSchemaRefs(parameters: unknown): SchemaObject {
  if (!isSchemaObject(parameters))
    return {}
  if (!hasSchemaRefsOrDefs(parameters))
    return parameters
  const inlined = inlineRefs(parameters, 0, {
    root: parameters,
    resolving: new Set(['#']),
    ancestors: new WeakSet<object>(),
    budget: { remaining: MAX_REF_EXPANSIONS },
  })
  return isSchemaObject(inlined) ? inlined : parameters
}

// One tool's parameters, plain enough for any provider or CLI: unions collapsed
// to their first non-null branch, array type unions collapsed to one string, no
// refs or const, every object typed, and null out of a scalar enum.
export function plainToolSchema(parameters: unknown): SchemaObject {
  const flattened = typed(isSchemaObject(parameters) ? parameters : {})
  return isSchemaObject(flattened) ? flattened : {}
}

// Fully flattened tool parameters: local refs are inlined first so structure is
// kept, then the plain-schema pass removes everything strict validators reject.
export function flattenToolSchema(parameters: unknown): SchemaObject {
  return plainToolSchema(inlineToolSchemaRefs(parameters))
}
