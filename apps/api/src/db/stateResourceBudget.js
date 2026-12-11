let activeStateAllocation = false;

async function withBoundedStateAllocation(operation) {
  if (activeStateAllocation) {
    throw Object.assign(new Error('Authoritative state recovery is busy; retry after one second.'), {
      code: 'STATE_ALLOCATION_BUSY', status: 429
    });
  }
  activeStateAllocation = true;
  try { return await operation(); }
  finally { activeStateAllocation = false; }
}

module.exports = { withBoundedStateAllocation };
