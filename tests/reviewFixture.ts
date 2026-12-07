import { TFile, TFolder, type App } from 'obsidian';

export const reviewFixture = () => {
    const folder = Object.assign(new TFolder(), { path: 'bundle', name: 'bundle' });
    const image = Object.assign(new TFile(), { path: 'bundle/a.png', name: 'a.png', extension: 'png', stat: { ctime: 1, mtime: 1, size: 10 } });
    const note = Object.assign(new TFile(), { path: 'bundle/nested/note.md', name: 'note.md', extension: 'md', stat: { ctime: 1, mtime: 1, size: 20 } });
    const pdf = Object.assign(new TFile(), { path: 'bundle/source.pdf', name: 'source.pdf', extension: 'pdf', stat: { ctime: 1, mtime: 1, size: 0 } });
    const loose = Object.assign(new TFile(), { path: 'loose.png', name: 'loose.png', extension: 'png', stat: { ctime: 1, mtime: 1, size: 5 } });
    const objects = new Map([folder, image, note, pdf, loose].map((file) => [file.path, file]));
    const app = { vault: { getAbstractFileByPath: (path: string) => objects.get(path), getResourcePath: (file: TFile) => `app://vault/${file.path}` } } as unknown as App;
    const folderItem = { path: 'bundle', descendantPaths: [image.path, note.path, pdf.path, image.path], matchedRule: 'bundle', fingerprint: 'snapshot' };
    return { app, objects, folder, image, note, pdf, loose, folderItem };
};
