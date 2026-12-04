export function bossesForExactIds(catalog = [], selectedIds = []) {
  const byId = new Map(catalog.map((boss) => [boss.id, boss]));
  return [...new Set(selectedIds)].map((id) => byId.get(id)).filter(Boolean);
}

export function activeSelectionPresentation(reconciliation = null) {
  if (reconciliation?.source !== 'server') return { hidden: true, text: '' };
  const labels = Array.isArray(reconciliation.serverSelectionLabels)
    ? reconciliation.serverSelectionLabels.map(String)
    : [];
  return {
    hidden: false,
    text: `Söker efter: ${labels.join(', ') || 'okänd boss'}`
  };
}

export function pickerViewCatalog(catalog = [], selectedIds = [], { active = false } = {}) {
  return active ? bossesForExactIds(catalog, selectedIds) : [...catalog];
}

export function pickerFilterState({ query = '', rank = '0', sort = 'popularity' } = {}, { active = false } = {}) {
  return {
    filters: active ? { query: '', rank: '0' } : { query, rank },
    sort
  };
}

const LOCKED_WORKER_STATES = new Set(['starting', 'searching', 'retrying', 'joining', 'stopping', 'reconciling', 'matched']);

export function searchStartDecision(selectedIds = [], profileComplete = false) {
  const pendingIds = [...new Set(selectedIds)];
  if (!pendingIds.length) return { action: 'blocked', pendingIds };
  return { action: profileComplete ? 'start' : 'profile', pendingIds };
}

export function clearPendingProfileContinuations(pending) {
  pending.pendingStart = null;
  pending.pendingHost = false;
}

export function capturePendingProfileContinuations(pending) {
  const captured = {
    pendingStart: Array.isArray(pending.pendingStart) ? [...pending.pendingStart] : null,
    pendingHost: Boolean(pending.pendingHost)
  };
  clearPendingProfileContinuations(pending);
  return captured;
}

export function createSearchDialogReturnFocus({ popularPicker, fallback } = {}) {
  let target = null;
  return {
    capturePopular(id) {
      target = { type: 'popular', id };
    },
    captureNode(node) {
      target = { type: 'node', node };
    },
    restore() {
      const captured = target;
      target = null;
      if (!captured) return false;
      if (captured?.type === 'popular') {
        if (popularPicker?.focusOption?.(captured.id)) return true;
        fallback?.focus?.();
        return false;
      }
      if (captured?.node?.focus) {
        captured.node.focus();
        return true;
      }
      return false;
    }
  };
}

export function selectionIsLocked({ workerState, hostedLobbyActive = false, liveReadOnly = false } = {}) {
  return LOCKED_WORKER_STATES.has(workerState) || hostedLobbyActive || liveReadOnly;
}

export function createPopularPickerActivation({
  getCatalog = () => [],
  applySelection = () => {},
  persistSelection = () => {},
  openSearch = () => {}
} = {}) {
  return (id) => {
    const bosses = bossesForExactIds(getCatalog(), [id]);
    if (!bosses.length) return [];
    applySelection(bosses);
    persistSelection();
    openSearch(bosses[0].id);
    return bosses.map((boss) => boss.id);
  };
}
