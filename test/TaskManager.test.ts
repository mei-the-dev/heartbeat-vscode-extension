import { describe, it, expect, beforeEach } from 'vitest';
import { TaskManager } from '../extension';
import { createMockMemento } from './__mocks__/vscode';

describe('TaskManager', () => {
  let tm: TaskManager;
  let mockState: ReturnType<typeof createMockMemento>;

  beforeEach(() => {
    mockState = createMockMemento();
    tm = new TaskManager(mockState as any);
  });

  it('add creates task with defaults', () => {
    const task = tm.add('Fix bug');
    expect(task.title).toBe('Fix bug');
    expect(task.status).toBe('todo');
    expect(task.priority).toBe('medium');
    expect(task.id).toBeDefined();
  });

  it('add accepts priority', () => {
    const task = tm.add('Critical', { priority: 'high' });
    expect(task.priority).toBe('high');
  });

  it('getAll returns all tasks', () => {
    tm.add('A');
    tm.add('B');
    expect(tm.getAll()).toHaveLength(2);
  });

  it('getById returns task', () => {
    const t = tm.add('Find me');
    expect(tm.getById(t.id)).toEqual(t);
  });

  it('update changes task', () => {
    const t = tm.add('Original');
    tm.update(t.id, { status: 'done', title: 'Updated' });
    const got = tm.getById(t.id)!;
    expect(got.status).toBe('done');
    expect(got.title).toBe('Updated');
  });

  it('remove deletes task', () => {
    const t = tm.add('To remove');
    tm.remove(t.id);
    expect(tm.getById(t.id)).toBeUndefined();
  });

  it('clearDone removes only done tasks', () => {
    const a = tm.add('Todo');
    const b = tm.add('Done');
    tm.update(b.id, { status: 'done' });
    tm.clearDone();
    expect(tm.getById(a.id)).toBeDefined();
    expect(tm.getById(b.id)).toBeUndefined();
  });
});
