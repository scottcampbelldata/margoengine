// The `margo-schedule` file's JSON Schema (draft 2020-12, https://json-schema.org/draft/2020-12/json-schema-core). Editors
// and asset tools validate a schedule with it; `readSchedule` checks the same rules, and more (marks, names, limits).

const finite = { type: 'number' } as const;
const name = { type: 'string', minLength: 1 } as const;
const markPlus = {
  type: 'object',
  properties: { mark: name, plus: finite },
  required: ['mark'],
  additionalProperties: false,
} as const;
const position = {
  oneOf: [
    finite,
    markPlus,
    {
      type: 'object',
      properties: { chainage: { oneOf: [finite, markPlus] } },
      required: ['chainage'],
      additionalProperties: false,
    },
  ],
} as const;
const when = {
  oneOf: [
    finite,
    { type: 'object', properties: { after: name, plus: finite }, required: ['after'], additionalProperties: false },
    { type: 'object', properties: { passes: { $ref: '#/$defs/position' }, plus: finite }, required: ['passes'], additionalProperties: false },
  ],
} as const;
const over = { type: 'number', exclusiveMinimum: 0 } as const;
const verb = (properties: Record<string, unknown>, required: string[]) => ({
  type: 'object',
  properties,
  required,
  additionalProperties: false,
});
const W = { $ref: '#/$defs/when' } as const;
const P = { $ref: '#/$defs/position' } as const;

/** Each verb of an entry and its payload's schema. */
const VERB_SCHEMAS = {
  start: verb({ time: finite, at: P, speed: finite }, ['time', 'at', 'speed']),
  change: verb({ at: finite, over, by: finite }, ['at', 'over', 'by']),
  speed: verb({ to: finite, at: W, over }, ['to', 'at']),
  stop: verb({ at: P, dwell: { type: 'number', minimum: 0 }, over }, ['at']),
  depart: verb({ speed: finite, at: W, over }, ['speed']),
  intent: verb({ group: name, open: { type: 'boolean' }, to: { type: 'number', minimum: 0, maximum: 1 }, at: W }, ['group', 'open', 'at']),
  action: verb({ who: name, do: name, at: W, until: W, where: P }, ['who', 'do', 'at']),
  damage: verb({ what: name, at: W, cause: { type: 'string' }, where: P }, ['what', 'at']),
};

/** A JSON Schema document, as plain data. */
export type JSONSchema = { readonly [key: string]: unknown };

/** The JSON Schema of a `margo-schedule` file, version 1. */
export const MARGO_SCHEDULE_SCHEMA: JSONSchema = Object.freeze({
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: 'https://margoengine.dev/schemas/margo-schedule-1.json',
  title: 'margo-schedule',
  description:
    'A vehicle schedule on a route: starts, speeds, stops with dwell, departures, intent groups opened and closed, crew and passenger actions, damage triggers.',
  type: 'object',
  properties: {
    format: { const: 'margo-schedule' },
    version: { const: 1 },
    reference: { type: 'string', minLength: 1 },
    vehicle: { type: 'string' },
    limits: {
      type: 'object',
      properties: { accel: over, decel: over, jerk: over },
      additionalProperties: false,
    },
    marks: {
      type: 'object',
      additionalProperties: {
        oneOf: [
          verb({ at: finite }, ['at']),
          verb({ nearest: { type: 'array', items: finite, minItems: 3, maxItems: 3 } }, ['nearest']),
          verb({ chainage: finite }, ['chainage']),
        ],
      },
    },
    place: { type: 'string', minLength: 1 },
    places: {
      type: 'array',
      minItems: 1,
      items: {
        type: 'object',
        properties: {
          place: { type: 'string', minLength: 1 },
          from: { oneOf: [finite, { type: 'object', properties: { mark: name, plus: finite }, required: ['mark'], additionalProperties: false }] },
          era: { type: 'string', minLength: 1 },
        },
        required: ['place'],
        additionalProperties: false,
      },
    },
    entries: {
      type: 'array',
      minItems: 1,
      items: {
        type: 'object',
        properties: { name, note: { type: 'string' }, film: true, ...VERB_SCHEMAS },
        additionalProperties: false,
        oneOf: Object.keys(VERB_SCHEMAS).map((v) => ({ required: [v] })),
      },
    },
  },
  required: ['format', 'version', 'reference', 'entries'],
  additionalProperties: false,
  $defs: { position, when },
});
