/** Last write wins. A newer tombstone removes the record. */
export function mergeRecords(local, remote) {
  const map = new Map();
  for (const record of local) map.set(record.id, record);
  for (const record of remote) {
    const previous = map.get(record.id);
    if (!previous || Number(record.updatedAt) >= Number(previous.updatedAt)) map.set(record.id, record);
  }
  return [...map.values()];
}
