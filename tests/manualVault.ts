import { TAbstractFile, TFile, TFolder, type App } from 'obsidian';
import { vi } from 'vitest';

const events = () => {
    const listeners = new Set<{ event: string; callback: () => void }>();
    return {
        on: (event: string, callback: () => void) => { const ref = { event, callback }; listeners.add(ref); return ref; },
        offref: (ref: { event: string; callback: () => void }) => { listeners.delete(ref); },
        emit: (event: string) => { for (const ref of listeners) if (ref.event === event) ref.callback(); },
        count: () => listeners.size,
    };
};
export const manualVault = (specs: Array<[string, string?]>) => {
    const objects = new Map<string, TAbstractFile>();
    const contents = new Map<string, string>();
    const vaultEvents = events(); const metadataEvents = events();
    const root = Object.assign(new TFolder(), { path: '/', name: '' });
    objects.set('/', root);
    const folder = (path: string): TFolder => {
        if (!path || path === '/') return root;
        const existing = objects.get(path);
        if (existing instanceof TFolder) return existing;
        const parent = folder(path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '/');
        const result = Object.assign(new TFolder(), { path, name: path.split('/').pop(), parent });
        parent.children.push(result); objects.set(path, result); return result;
    };
    const add = (path: string, content = '') => {
        const parent = folder(path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '/');
        const file = Object.assign(new TFile(), { path, name: path.split('/').pop(), extension: path.split('.').pop(), parent, stat: { ctime: 1, mtime: 1, size: content.length } });
        parent.children.push(file); objects.set(path, file); contents.set(path, content); vaultEvents.emit('create'); return file;
    };
    for (const [path, content] of specs) add(path, content);
    const trash = vi.fn(async (file: TAbstractFile) => {
        const path = file.path;
        for (const key of objects.keys()) if (key === path || key.startsWith(`${path}/`)) objects.delete(key);
        if (file.parent) file.parent.children = file.parent.children.filter((child) => child !== file);
        vaultEvents.emit('delete');
    });
    const read = vi.fn(async (file: TFile) => contents.get(file.path) ?? '');
    const cache = vi.fn(() => ({}));
    const app = {
        vault: { ...vaultEvents, getFiles: () => [...objects.values()].filter((file) => file instanceof TFile), getRoot: () => root, getAbstractFileByPath: (path: string) => objects.get(path) ?? null, read, cachedRead: read, getResourcePath: (file: TFile) => `app://vault/${file.path}` },
        metadataCache: { ...metadataEvents, resolvedLinks: {}, getFileCache: cache, getFirstLinkpathDest: (path: string) => objects.get(path) ?? [...objects.values()].find((file) => file.name === path) ?? null },
        fileManager: { trashFile: trash },
    } as unknown as App;
    const modify = (path: string, content: string) => {
        contents.set(path, content); const file = objects.get(path);
        if (file instanceof TFile) { file.stat.mtime++; file.stat.size = content.length; }
        vaultEvents.emit('modify');
    };
    return { app, objects, add, modify, read, cache, trash, contents, vaultEvents, metadataEvents, paths: () => trash.mock.calls.map(([file]) => file.path) };
};
