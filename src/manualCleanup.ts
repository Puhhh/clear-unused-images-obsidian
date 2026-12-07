import { App, TFile, getFrontMatterInfo, parseYaml } from 'obsidian';
import type { EventRef } from 'obsidian';

/** Parse the current source rather than relying on possibly stale frontmatter values. */
export const manualFrontmatter = (app: App, file: TFile, content: string): unknown => {
    if (!app.metadataCache.getFileCache(file)) throw new Error(`Metadata unavailable: ${file.path}`);
    const info = getFrontMatterInfo(content);
    return info.exists ? parseYaml(info.frontmatter) as unknown : undefined;
};

/** A scan is authorization only while its vault, metadata and settings generation is stable. */
export class ManualCleanupGuard {
    private generation = 0;
    private refs: Array<{ offref: (ref: EventRef) => void; ref: EventRef }> = [];

    constructor(private app: App, private settings: () => unknown) {
        const changed = () => { this.generation++; };
        const vaultRefs = [app.vault.on('create', changed), app.vault.on('modify', changed), app.vault.on('delete', changed), app.vault.on('rename', changed)];
        const metadataRefs = [app.metadataCache.on('changed', changed), app.metadataCache.on('deleted', changed), app.metadataCache.on('resolve', changed), app.metadataCache.on('resolved', changed)];
        this.refs = [
            ...vaultRefs.map((ref) => ({ ref, offref: (ref: EventRef) => app.vault.offref(ref) })),
            ...metadataRefs.map((ref) => ({ ref, offref: (ref: EventRef) => app.metadataCache.offref(ref) })),
        ];
    }

    begin(): () => void {
        const generation = this.generation;
        const settings = JSON.stringify(this.settings());
        return () => {
            if (generation !== this.generation || settings !== JSON.stringify(this.settings())) {
                throw new Error('Vault or settings changed during reference validation; rerun cleanup.');
            }
        };
    }

    dispose(): void {
        for (const { offref, ref } of this.refs) offref(ref);
        this.refs = [];
    }
}

export type FileDeletionCheck = (file: TFile) => Promise<() => string | undefined>;

export interface FolderDeletionGuard {
    begin: () => () => void;
    matches: (path: string) => boolean;
    parentMatches: (path: string) => boolean;
}
