import { App, TFile, TFolder } from 'obsidian';
import type { AttachmentFolderReviewItem } from './attachmentFolders';

export interface ReviewFile {
    readonly path: string;
    readonly file: TFile;
    readonly extension: string;
    readonly ctime: number;
    readonly mtime: number;
    readonly size: number;
}

export interface ReviewUnit {
    readonly id: string;
    readonly path: string;
    readonly kind: 'file' | 'folder';
    readonly bytes: number;
    readonly files: readonly ReviewFile[];
    readonly folder?: AttachmentFolderReviewItem;
    readonly folderObject?: TFolder;
}

export type ReviewDecision = { selectedIds: string[] } | null;

export const snapshotFile = (file: TFile): ReviewFile => Object.freeze({
    path: file.path, file, extension: file.extension,
    ctime: file.stat.ctime, mtime: file.stat.mtime, size: file.stat.size,
});

export const matchesSnapshot = (app: App, snapshot: ReviewFile): boolean => {
    const file = app.vault.getAbstractFileByPath(snapshot.path);
    return file === snapshot.file && file instanceof TFile && file.path === snapshot.path &&
        file.extension === snapshot.extension && file.stat.ctime === snapshot.ctime &&
        file.stat.mtime === snapshot.mtime && file.stat.size === snapshot.size;
};

export const createReviewUnits = (
    app: App, files: readonly TFile[], folders: readonly AttachmentFolderReviewItem[]
): readonly ReviewUnit[] => {
    const units: ReviewUnit[] = [];
    const claimed = new Set<string>();
    for (const folder of folders) {
        const object = app.vault.getAbstractFileByPath(folder.path);
        if (!(object instanceof TFolder)) throw new Error(`Folder changed before review: ${folder.path}`);
        const snapshots: ReviewFile[] = [];
        for (const path of new Set(folder.descendantPaths)) {
            const file = app.vault.getAbstractFileByPath(path);
            if (!file) throw new Error(`Folder contents changed before review: ${path}`);
            if (file instanceof TFile && !claimed.has(path)) {
                snapshots.push(snapshotFile(file));
                claimed.add(path);
            }
        }
        units.push(Object.freeze({
            id: `folder:${folder.path}`, path: folder.path, kind: 'folder',
            bytes: snapshots.reduce((sum, file) => sum + file.size, 0),
            files: Object.freeze(snapshots), folderObject: object,
            folder: Object.freeze({ ...folder, descendantPaths: [...new Set(folder.descendantPaths)] }),
        }));
    }
    for (const file of files) {
        if (claimed.has(file.path) || folders.some((folder) => file.path.startsWith(`${folder.path}/`))) continue;
        claimed.add(file.path);
        const snapshot = snapshotFile(file);
        units.push(Object.freeze({
            id: `file:${file.path}`, path: file.path, kind: 'file', bytes: snapshot.size,
            files: Object.freeze([snapshot]),
        }));
    }
    return Object.freeze(units);
};

export const selectedReviewUnits = (units: readonly ReviewUnit[], decision: ReviewDecision): ReviewUnit[] => {
    if (!decision || !Array.isArray(decision.selectedIds)) return [];
    const ids = new Set(decision.selectedIds);
    return units.filter((unit) => ids.has(unit.id));
};

export const formatBytes = (bytes: number): string => {
    if (bytes < 1024) return `${bytes.toString()} B`;
    const index = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), 4);
    return `${(bytes / 1024 ** index).toFixed(1)} ${['B', 'KiB', 'MiB', 'GiB', 'TiB'][index]}`;
};
