import { describe, it, expect, beforeEach } from 'vitest';
import { FileOwnershipRegistry } from '../extension';

describe('FileOwnershipRegistry', () => {
  let reg: FileOwnershipRegistry;

  beforeEach(() => {
    reg = new FileOwnershipRegistry();
  });

  describe('checkConflict', () => {
    it('returns no conflict when no locks exist', () => {
      const r = reg.checkConflict(['src/auth/**', 'src/api/**']);
      expect(r.conflict).toBe(false);
      expect(r.conflictingAgentIds).toHaveLength(0);
    });

    it('detects conflict when candidate overlaps locked scope', () => {
      reg.acquire('agent-1', 'Auth', ['src/auth/**']);
      const r = reg.checkConflict(['src/auth/user.ts']);
      expect(r.conflict).toBe(true);
      expect(r.conflictingAgentIds).toContain('agent-1');
    });

    it('no conflict when candidate does not overlap', () => {
      reg.acquire('agent-1', 'Auth', ['src/auth/**']);
      const r = reg.checkConflict(['src/api/**']);
      expect(r.conflict).toBe(false);
    });

    it('excludes agent when excludeAgentId is passed', () => {
      reg.acquire('agent-1', 'Auth', ['src/auth/**']);
      const r = reg.checkConflict(['src/auth/**'], 'agent-1');
      expect(r.conflict).toBe(false);
    });
  });

  describe('checkBatchConflicts', () => {
    it('returns empty when no overlap in batch', () => {
      const conflicts = reg.checkBatchConflicts([
        { id: 'a1', patterns: ['src/auth/**'] },
        { id: 'a2', patterns: ['src/api/**'] },
        { id: 'a3', patterns: ['tests/**'] },
      ]);
      expect(conflicts).toHaveLength(0);
    });

    it('detects overlap when scopes overlap', () => {
      const conflicts = reg.checkBatchConflicts([
        { id: 'a1', patterns: ['src/auth/**'] },
        { id: 'a2', patterns: ['src/**'] },
      ]);
      expect(conflicts.length).toBeGreaterThan(0);
      expect(conflicts[0].a).toBe('a1');
      expect(conflicts[0].b).toBe('a2');
    });
  });

  describe('acquire and release', () => {
    it('getOwner returns agent for matching path', () => {
      reg.acquire('agent-1', 'Auth', ['src/auth/**']);
      expect(reg.getOwner('src/auth/login.ts')).toBe('agent-1');
      expect(reg.getOwner('src/api/user.ts')).toBe(null);
    });

    it('getOwner returns null after release', () => {
      reg.acquire('agent-1', 'Auth', ['src/auth/**']);
      reg.release('agent-1');
      expect(reg.getOwner('src/auth/login.ts')).toBe(null);
    });

    it('hasLock returns true when agent has lock', () => {
      reg.acquire('agent-1', 'Auth', ['src/auth/**']);
      expect(reg.hasLock('agent-1')).toBe(true);
      reg.release('agent-1');
      expect(reg.hasLock('agent-1')).toBe(false);
    });
  });

  describe('getAllLocks', () => {
    it('returns all locks', () => {
      reg.acquire('agent-1', 'Auth', ['src/auth/**']);
      reg.acquire('agent-2', 'API', ['src/api/**']);
      const locks = reg.getAllLocks();
      expect(locks).toHaveLength(2);
      expect(locks.map((l) => l.agentId).sort()).toEqual(['agent-1', 'agent-2']);
    });
  });
});
