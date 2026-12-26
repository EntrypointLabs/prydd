/** Whether a comma-separated list of Consumer ids includes this one; `*` includes everyone. */
export function listsConsumer(
  list: string | undefined,
  userId: string,
): boolean {
  const ids = consumerIds(list);
  return ids.includes('*') || ids.includes(userId);
}

export function consumerIds(list: string | undefined): string[] {
  return (list ?? '')
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);
}
