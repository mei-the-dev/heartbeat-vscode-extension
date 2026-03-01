import { describe, it, expect } from 'vitest';
import { buildHtml } from '../dashboardHtml';

describe('buildHtml', () => {
  it('returns valid HTML string', () => {
    const html = buildHtml();
    expect(typeof html).toBe('string');
    expect(html).toContain('<!DOCTYPE html>');
    expect(html).toContain('<html');
    expect(html).toContain('</html>');
  });

  it('contains dashboard structure', () => {
    const html = buildHtml();
    expect(html).toContain('Heartbeat');
    expect(html).toContain('beat-wrap');
    expect(html).toContain('mode-grp');
  });

  it('contains message handler script', () => {
    const html = buildHtml();
    expect(html).toContain('acquireVsCodeApi');
    expect(html).toContain('postMessage');
  });

  it('contains fleet and tasks columns', () => {
    const html = buildHtml();
    expect(html).toContain('col-fleet');
    expect(html).toContain('col-tasks');
  });
});
