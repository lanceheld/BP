/** A named, serializable intent to change the document. */
export interface Command {
  readonly type: string;
}

export function isCommand(value: unknown): value is Command {
  return typeof value === 'object' && value !== null && typeof (value as { type?: unknown }).type === 'string';
}
