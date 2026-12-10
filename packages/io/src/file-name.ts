/** File extension of BP documents. */
export const FILE_EXTENSION = '.bp';

export function isBpFileName(name: string): boolean {
  return name.toLowerCase().endsWith(FILE_EXTENSION) && name.length > FILE_EXTENSION.length;
}
