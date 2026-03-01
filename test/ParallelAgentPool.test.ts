import { describe, it, expect, beforeEach } from 'vitest';
import { ParallelAgentPool } from '../extension';
import { createMockMemento } from './__mocks__/vscode';

describe('ParallelAgentPool', () => {
  let pool: ParallelAgentPool;
  let mockState: ReturnType<typeof createMockMemento>;

  beforeEach(() => {
    mockState = createMockMemento();
    pool = new ParallelAgentPool(mockState as any);
  });

  it('getAll returns empty initially', () => {
    expect(pool.getAll()).toEqual([]);
  });

  it('complete marks agent completed and releases scope', async () => {
    const agent = await pool.spawn(
      { title: 'T', prompt: 'P', fileScope: ['src/foo/**'] },
      1,
      async () => {}
    );
    const ok = pool.complete(agent.id, 'Done');
    expect(ok).toBe(true);
    const a = pool.getById(agent.id)!;
    expect(a.status).toBe('completed');
    expect(a.agentNotes).toBe('Done');
    expect(pool.registry.hasLock(agent.id)).toBe(false);
  });

  it('cancel marks agent cancelled', async () => {
    const agent = await pool.spawn(
      { title: 'T', prompt: 'P', fileScope: ['src/bar/**'] },
      1,
      async () => {}
    );
    const ok = pool.cancel(agent.id, 'User stopped');
    expect(ok).toBe(true);
    const a = pool.getById(agent.id)!;
    expect(a.status).toBe('cancelled');
    expect(a.agentNotes).toContain('User stopped');
  });

  it('clearCompleted removes done/failed/cancelled agents', async () => {
    const a1 = await pool.spawn(
      { title: 'A', prompt: 'P', fileScope: ['src/a/**'] },
      1,
      async () => {}
    );
    await pool.spawn(
      { title: 'B', prompt: 'P', fileScope: ['src/b/**'] },
      1,
      async () => {}
    );
    pool.complete(a1.id);
    pool.clearCompleted();
    expect(pool.getAll().length).toBe(1);
    expect(pool.getById(a1.id)).toBeUndefined();
  });
});
