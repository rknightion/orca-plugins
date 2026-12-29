export function groupChecks<T extends { group?: string }>(checks: readonly T[]): Map<string | undefined, T[]> {
  const groups = new Map<string | undefined, T[]>();
  const ungrouped: T[] = [];
  for (const check of checks) {
    const { group } = check;
    if (!group?.trim()) ungrouped.push(check);
    else {
      const rows = groups.get(group);
      if (rows) rows.push(check);
      else groups.set(group, [check]);
    }
  }
  if (ungrouped.length) groups.set(undefined, ungrouped);
  return groups;
}
