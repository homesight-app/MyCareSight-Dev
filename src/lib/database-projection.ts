/** Resolve legacy column-list inputs to approved identifiers, never SQL expressions. */
export function approvedProjection(input: unknown, allowed: string): string[] {
  if (typeof input !== 'string' || input.length > 2048)
    throw new Error('Invalid column selection.')
  const columns = allowed.split(',').map((column) => column.trim())
  const requested =
    input.trim() === '*'
      ? columns
      : input.split(',').map((column) => column.trim())
  if (
    !requested.length ||
    requested.length > columns.length ||
    requested.some(
      (column) => !/^[a-z][a-z0-9_]*$/.test(column) || !columns.includes(column)
    ) ||
    new Set(requested).size !== requested.length
  )
    throw new Error('Invalid column selection.')
  return requested
}
