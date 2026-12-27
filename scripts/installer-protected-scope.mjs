export function compareProtectedScope(actual, expected) {
  const unexpectedProtectedScopeChanges = [];
  compare('', actual, expected, unexpectedProtectedScopeChanges);
  return {
    protectedScopeUnchanged: unexpectedProtectedScopeChanges.length === 0,
    unexpectedProtectedScopeChanges,
  };
}

export function expectedProtectedSnapshot(before, acceptance) {
  return { real: before.real, acceptance };
}

export function assertAcceptanceIdentityAvailable(acceptance) {
  const occupied = [
    'installDirectory',
    'userDataDirectory',
    'startMenuShortcut',
    'desktopShortcut',
    'uninstallEntry',
    'processCount',
  ].filter((key) => Boolean(acceptance[key]));
  if (occupied.length) {
    throw new Error(`Acceptance identity is already present: ${occupied.join(', ')}`);
  }
}

export function assertDistinctProfileNames(realName, acceptanceName) {
  if (!realName || !acceptanceName || realName === acceptanceName) {
    throw new Error('Acceptance packaged name must resolve to a distinct default profile.');
  }
}

function compare(prefix, actual, expected, differences) {
  if (expected === ANY) return;
  if (expected === null || typeof expected !== 'object') {
    if (!Object.is(actual, expected)) {
      differences.push(
        `${prefix || '<root>'}: expected ${String(expected)}, got ${String(actual)}`,
      );
    }
    return;
  }
  if (actual === null || typeof actual !== 'object') {
    differences.push(`${prefix || '<root>'}: expected an object`);
    return;
  }
  for (const [key, value] of Object.entries(expected)) {
    compare(prefix ? `${prefix}.${key}` : key, actual[key], value, differences);
  }
}

export const ANY = Symbol('any protected-scope value');
