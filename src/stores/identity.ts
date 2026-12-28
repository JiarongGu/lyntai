import { contentKey } from '../core/keys.ts'
import type { Metadata } from '../core/records.ts'

/** Only the text and occurrence identify a write within an engine, task and scope. */
export function identityOf({ content, occurrence }: { content: string; occurrence?: string; metadata?: Metadata }): string {
  return contentKey(content, occurrence)
}
