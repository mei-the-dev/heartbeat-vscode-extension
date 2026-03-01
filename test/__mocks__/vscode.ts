/**
 * Minimal vscode mock for unit tests.
 */

export function createMockMemento(): { get: typeof get; update: typeof update } {
  const store: Record<string, unknown> = {};
  const get = <T>(key: string, defaultValue?: T): T | undefined => {
    const v = store[key];
    return v !== undefined ? (v as T) : defaultValue;
  };
  const update = async (key: string, value: unknown) => {
    store[key] = value;
  };
  return { get, update };
}

class MockEventEmitter<T> {
  private listeners: Array<(e: T) => void> = [];
  get event() {
    return (cb: (e: T) => void) => {
      this.listeners.push(cb);
      return { dispose: () => { this.listeners = this.listeners.filter((l) => l !== cb); } };
    };
  }
  fire(e: T) {
    this.listeners.forEach((l) => l(e));
  }
}

export const EventEmitter = MockEventEmitter as unknown as new <T>() => {
  readonly event: { (cb: (e: T) => void): { dispose: () => void } };
  fire(e: T): void;
};

export const window = {
  createOutputChannel: () => ({ appendLine: () => {}, clear: () => {} }),
  createStatusBarItem: () => ({
    text: '',
    tooltip: undefined as string | undefined,
    command: undefined as string | undefined,
    show: () => {},
  }),
  createWebviewPanel: () => ({}),
  showErrorMessage: () => {},
};

export const Uri = { file: (p: string) => ({ fsPath: p }) };

export const workspace = {
  getConfiguration: () => ({ get: () => undefined }),
  workspaceFolders: undefined as Array<{ uri: { fsPath: string } }> | undefined,
};

export const commands = { executeCommand: async () => {} };

export const ViewColumn = { Beside: 2 };

export class TreeItem {
  constructor(
    public label: string,
    public collapsibleState?: number
  ) {}
}
export const TreeItemCollapsibleState = { None: 0 };
