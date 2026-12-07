// Minimal runtime stand-in for the `obsidian` package, which ships type declarations only.
// Tests alias 'obsidian' to this module (see vitest.config.ts) so that modules relying on
// `instanceof TFile` / `instanceof TFolder` can be imported and exercised in Node.

export class TAbstractFile {
    path = '';
    name = '';
    parent: TFolder | null = null;
}

export class TFile extends TAbstractFile {
    basename = '';
    extension = '';
    stat = { ctime: 0, mtime: 0, size: 0 };
}

export class TFolder extends TAbstractFile {
    children: TAbstractFile[] = [];

    isRoot(): boolean {
        return this.path === '/' || this.path === '';
    }
}

export class Notice {
    static messages: string[] = [];
    constructor(message: string) { Notice.messages.push(message); }
}
export class Modal {
    contentEl = document.createElement('div');
    modalEl = document.createElement('div');
    private escape?: () => unknown;
    scope = { register: (_modifiers: string[], _key: string, callback: () => unknown) => { this.escape = callback; } };
    constructor(public app: unknown) {}
    private keydown = (event: KeyboardEvent) => { if (event.key === 'Escape') this.escape?.(); };
    open() { this.modalEl.append(this.contentEl); document.body.append(this.modalEl); document.addEventListener('keydown', this.keydown); this.onOpen(); }
    close() { document.removeEventListener('keydown', this.keydown); this.onClose(); this.modalEl.remove(); }
    onOpen() {}
    onClose() {}
}
export const setIcon = (el: HTMLElement, icon: string) => { el.setAttribute('data-icon', icon); };

export class Plugin {}
export class PluginSettingTab {}
export class Setting {}

export const normalizePath = (path: string): string => path;

// JSON is valid YAML; manual frontmatter fixtures use JSON to avoid mocking the plugin's parser logic.
export const parseYaml = (value: string): unknown => JSON.parse(value);
export const getFrontMatterInfo = (content: string) => {
    const match = content.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
    return { exists: !!match, frontmatter: match?.[1] ?? '' };
};
