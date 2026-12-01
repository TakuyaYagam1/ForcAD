export interface SlaCheckCount {
  checks: number;
  checksPassed: number;
}

export function getSlaPercent(
  checks: number,
  checksPassed: number,
): number | null {
  if (
    !Number.isSafeInteger(checks) ||
    checks < 0 ||
    !Number.isSafeInteger(checksPassed)
  ) {
    return null;
  }

  if (checks === 0) {
    return checksPassed === 0 ? 100 : null;
  }

  const passed = Math.min(checks, Math.max(0, checksPassed));
  return (100 * passed) / checks;
}

export function getCombinedSlaPercent(
  cells: readonly SlaCheckCount[],
): number | null {
  let checks = 0;
  let checksPassed = 0;
  let hasUnobservedCell = false;

  for (const cell of cells) {
    if (
      !Number.isSafeInteger(cell.checks) ||
      cell.checks < 0 ||
      !Number.isSafeInteger(cell.checksPassed)
    ) {
      continue;
    }

    if (cell.checks === 0) {
      hasUnobservedCell ||= cell.checksPassed === 0;
      continue;
    }

    checks += cell.checks;
    checksPassed += Math.min(cell.checks, Math.max(0, cell.checksPassed));
  }

  if (checks === 0) {
    return hasUnobservedCell ? 100 : null;
  }

  return getSlaPercent(checks, checksPassed);
}
