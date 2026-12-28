import type { Cancel } from './core/models.ts'

/**
 * Provider-independent tool definition and local handler. Only send the name, description and schema to the
 * model.
 */
export interface Tool {
  name: string
  /** Instructions for the model. */
  description: string
  /** JSON Schema for the arguments object. */
  parameters: { type: 'object'; properties: Record<string, unknown>; required?: string[] }
  /**
   * Accept an object or its JSON text. Return text for the model. Invalid arguments typically produce JSON with an
   * `error` field.
   */
  run(given: unknown, cancel?: Cancel): Promise<string>
}
