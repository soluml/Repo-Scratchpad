import {
  type ExtensionContext,
  env,
  ExtensionMode,
  Uri,
  type Webview,
  type WebviewView,
  type WebviewViewProvider,
  window,
  workspace,
} from 'vscode';
import { logMessage } from './debug';
import {
  mergeNotes,
  planLegacyMigration,
  type NoteRecord,
  type NotesMap,
  sameNotes,
} from './notes';
import {
  globalScope,
  isSyncableKey,
  type NotesScope,
  resolveScope,
} from './scope';
import { NoteStore } from './store';

/** globalState key holding notes of every synced scope, see `mergeNotes` */
const SYNCED_NOTES = 'notes';
/** Local-only globalState key: last note taken in from another machine */
const RECEIVED = 'receivedNotes';
/** Local-only key used by early 0.2 builds, replaced by RECEIVED */
const OLD_SYNC_BASE = 'syncBase';
/** Prefix of keys used by version 0.1, copied to files on startup */
const LEGACY_PREFIX = 'notes:';
/** Local-only globalState key: scopes whose 0.1 notes were copied to files */
const MIGRATED = 'migratedLegacyNotes';
/** Wait for typing to pause before publishing notes for sync */
const SYNC_DELAY = 1000;

export default class ScratchpadProvider implements WebviewViewProvider {
  public static readonly viewType = 'scratchpad.scratchpadView';

  private context: ExtensionContext;
  private store: NoteStore;
  /** Running in an Extension Development Host, see the constructor */
  private development: boolean;
  /** globalState keys for sync, kept apart in development */
  private syncedNotesKey = SYNCED_NOTES;
  private receivedKey = RECEIVED;
  private migratedKey = MIGRATED;
  /** Notes of every scope, as last read from or written to disk */
  private notes: NotesMap = {};
  /** Resolves once the notes have been read for the first time */
  private loaded: Promise<void>;
  /** Labels of scopes seen in this window, used to name their files */
  private labels = new Map<string, string>();
  /** Scope of the notes currently shown */
  private scope: NotesScope = globalScope;
  /** Resolved scopes by folder path, to avoid running git on every switch */
  private scopeCache = new Map<string, Promise<NotesScope>>();
  /** Incremented on every refresh so stale resolutions are ignored */
  private refreshId = 0;
  /** Pending sync after an edit */
  private syncTimeout?: ReturnType<typeof setTimeout>;
  /** Syncs run one at a time */
  private syncing: Promise<void> = Promise.resolve();
  /** WebviewView instance */
  private webviewView?: WebviewView;

  public constructor(context: ExtensionContext) {
    this.context = context;
    // An Extension Development Host shares the profile and storage folder
    // with the installed extension, so keep its notes apart and never
    // register them for Settings Sync
    this.development = context.extensionMode !== ExtensionMode.Production;
    let folder = context.globalStorageUri.fsPath;
    if (this.development) {
      folder += '-development';
      this.syncedNotesKey += '-development';
      this.receivedKey += '-development';
      this.migratedKey += '-development';
    }
    this.store = new NoteStore(folder);
    logMessage('Notes folder:', folder);
    this.registerSyncKeys();
    this.loaded = this.load();
  }

  public resolveWebviewView(webviewView: WebviewView) {
    this.webviewView = webviewView;

    webviewView.webview.options = {
      enableScripts: true,
      localResourceRoots: [this.context.extensionUri],
    };

    webviewView.webview.html = this.getHtml(webviewView.webview);
    this.updateDescription();

    webviewView.webview.onDidReceiveMessage(
      (event: { type: string; key?: string; data?: string }) => {
        logMessage('Received event from WebView:', event.type, event.key);
        switch (event.type) {
          case 'ready': {
            void this.loaded.then(() => this.sendNotes());
            break;
          }
          // Take the value from the WebView and save it to its scope
          case 'webview->extension': {
            if (event.key) {
              void this.saveNotes(event.key, event.data ?? '');
            }
            break;
          }
        }
      },
    );

    webviewView.onDidChangeVisibility(() => {
      // Set the textarea value when the panel gets focus
      if (webviewView.visible) {
        this.sendNotes();
      }
    });
  }

  /** Forget cached scopes, e.g. after workspace trust or Git config changes */
  public clearCache() {
    this.scopeCache.clear();
  }

  /** Work out which folder is active and switch notes if needed */
  public async refresh() {
    const id = ++this.refreshId;
    const folder = this.getActiveFolder();
    let scope = globalScope;
    if (folder) {
      let pending = this.scopeCache.get(folder);
      if (!pending) {
        pending = resolveScope(folder, workspace.isTrusted);
        this.scopeCache.set(folder, pending);
      }
      scope = await pending;
    }
    await this.loaded;

    // A newer refresh started while we were waiting for git
    if (id !== this.refreshId || scope.key === this.scope.key) {
      return;
    }

    logMessage('Notes scope:', scope.key, scope.label);
    this.scope = scope;
    this.labels.set(scope.key, scope.label);
    this.updateDescription();
    this.sendNotes();
  }

  /** Register the synced notes map, or nothing if sync is off */
  public registerSyncKeys() {
    this.context.globalState.setKeysForSync(
      this.syncEnabled() && !this.development ? [SYNCED_NOTES] : [],
    );
  }

  /**
   * Re-read notes from disk (picking up other windows and hand edits),
   * merge them with notes synced from other machines, and publish the
   * result. Never deletes notes: see `mergeNotes`.
   */
  public sync(): Promise<void> {
    clearTimeout(this.syncTimeout);
    this.syncTimeout = undefined;
    this.syncing = this.syncing.then(() => this.runSync()).catch(showError);
    return this.syncing;
  }

  private async load() {
    try {
      await this.migrateLegacyNotes();
    } catch (error) {
      showError(error);
    }
    await this.sync();
  }

  private async runSync() {
    const shownBefore = this.notes[this.scope.key]?.text;
    const disk = await this.store.readAll();
    // Keep edits made while we were reading whose writes are still queued
    for (const [key, record] of Object.entries(this.notes)) {
      if (!disk[key] || record.updatedAt > disk[key].updatedAt) {
        disk[key] = record;
      }
    }
    this.notes = disk;

    if (this.syncEnabled()) {
      const state = this.context.globalState;
      const remote = state.get<NotesMap>(this.syncedNotesKey, {});
      const local: NotesMap = {};
      for (const [key, record] of Object.entries(this.notes)) {
        if (isSyncableKey(key)) {
          local[key] = record;
        }
      }

      const result = mergeNotes(
        local,
        remote,
        state.get<NotesMap>(this.receivedKey, {}),
        env.machineId,
      );
      for (const { key, record } of result.conflicts) {
        const file = await this.store.saveConflict(
          key,
          this.labels.get(key) ?? '',
          record,
        );
        logMessage('Conflicting edits, kept the older text in', file);
        void window.showWarningMessage(
          `Scratchpad notes were edited on two machines at once. The older version was kept in ${file}`,
        );
      }
      for (const [key, record] of Object.entries(result.toLocal)) {
        logMessage('Synced notes from another machine:', key);
        await this.store.write(key, this.labels.get(key) ?? '', record);
        this.notes[key] = record;
      }
      if (!sameNotes(result.published, remote)) {
        await state.update(this.syncedNotesKey, result.published);
      }
      await state.update(this.receivedKey, result.received);
      if (state.get(OLD_SYNC_BASE) !== undefined && !this.development) {
        await state.update(OLD_SYNC_BASE, undefined);
      }
      logMessage(
        'Merged synced notes:',
        Object.keys(remote).length,
        'received,',
        Object.keys(local).length,
        'local,',
        Object.keys(result.toLocal).length,
        'updated,',
        result.conflicts.length,
        'conflicts',
      );
    }

    if (this.notes[this.scope.key]?.text !== shownBefore) {
      this.sendNotes();
    }
  }

  /**
   * Copy notes kept in globalState by version 0.1 into files, once per
   * scope (see `planLegacyMigration`).
   *
   * The old keys are left untouched: the same profile can still be used by
   * 0.1 (an Extension Development Host shares it with the installed
   * extension), and Settings Sync would spread their removal to other
   * machines still on 0.1.
   */
  private async migrateLegacyNotes() {
    const state = this.context.globalState;
    const legacy: Record<string, string | undefined> = {};
    for (const legacyKey of state.keys()) {
      if (legacyKey.startsWith(LEGACY_PREFIX)) {
        legacy[legacyKey.slice(LEGACY_PREFIX.length)] =
          state.get<string>(legacyKey);
      }
    }
    const migrated = state.get<string[]>(this.migratedKey, []);
    if (Object.keys(legacy).every((key) => migrated.includes(key))) {
      return;
    }

    const plan = planLegacyMigration(
      legacy,
      await this.store.readAll(),
      migrated,
      Date.now(),
    );
    for (const { key, record } of plan.conflicts) {
      const file = await this.store.saveConflict(key, '', record);
      logMessage('Notes from version 0.1 replaced a newer file, kept it in', file);
      void window.showWarningMessage(
        `Scratchpad restored notes from the previous version. The notes they replaced were kept in ${file}`,
      );
    }
    for (const [key, record] of Object.entries(plan.toLocal)) {
      logMessage('Copying notes from version 0.1 to a file:', key);
      await this.store.write(key, '', record);
    }
    // Only mark notes as copied once their files are written
    await state.update(this.migratedKey, plan.migrated);
  }

  private syncEnabled() {
    return workspace
      .getConfiguration('scratchpad')
      .get<boolean>('syncRepositoryNotes', true);
  }

  /** Folder of the active editor, or the first workspace folder */
  private getActiveFolder(): string | undefined {
    const uri = window.activeTextEditor?.document.uri;
    const folder =
      (uri && workspace.getWorkspaceFolder(uri)) ??
      workspace.workspaceFolders?.[0];
    return folder?.uri.scheme === 'file' ? folder.uri.fsPath : undefined;
  }

  private updateDescription() {
    if (this.webviewView) {
      this.webviewView.description = this.scope.label || undefined;
    }
  }

  /** Send notes of the current scope to the WebView */
  private sendNotes() {
    const key = this.scope.key;
    void this.webviewView?.webview.postMessage({
      type: 'extension->webview',
      key,
      value: this.notes[key]?.text ?? '',
    });
  }

  private async saveNotes(scopeKey: string, text: string) {
    if ((this.notes[scopeKey]?.text ?? '') === text) {
      return;
    }
    if (text === '') {
      logMessage('Notes cleared:', scopeKey);
    }
    const record: NoteRecord = { text, updatedAt: Date.now() };
    this.notes[scopeKey] = record;
    try {
      await this.store.write(scopeKey, this.labels.get(scopeKey) ?? '', record);
    } catch (error) {
      showError(error);
      return;
    }
    if (isSyncableKey(scopeKey) && this.syncEnabled()) {
      clearTimeout(this.syncTimeout);
      this.syncTimeout = setTimeout(() => void this.sync(), SYNC_DELAY);
    }
  }

  /** Generate HTML document for the WebView */
  private getHtml(webview: Webview) {
    const styleUri = webview.asWebviewUri(
      Uri.joinPath(this.context.extensionUri, 'resources', 'style.css'),
    );
    const scriptUri = webview.asWebviewUri(
      Uri.joinPath(this.context.extensionUri, 'resources', 'script.js'),
    );

    return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src ${webview.cspSource}; style-src ${webview.cspSource};">
  <link href="${styleUri.toString()}" rel="stylesheet">
</head>
<body>
  <textarea id="textarea" disabled="disabled" aria-label="Scratchpad">Loading…</textarea>
  <script src="${scriptUri.toString()}"></script>
</body>
</html>`;
  }
}

function showError(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  logMessage('Error:', message);
  void window.showErrorMessage(`Scratchpad: cannot save notes: ${message}`);
}
