import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TFile, TFolder } from 'obsidian';
import { Notice } from './stubs/obsidian';
import type { CleanupReviewModalOptions } from '../src/reviewModal';
import type { ReviewDecision } from '../src/cleanupReview';
import OzanClearImages from '../src/main';
import { DEFAULT_SETTINGS } from '../src/settings';
import { manualVault } from './manualVault';

const { prompt, review, logs } = vi.hoisted(() => ({
    prompt: vi.fn<(options: CleanupReviewModalOptions) => Promise<ReviewDecision>>(), review: vi.fn(), logs: vi.fn(),
}));
vi.mock('../src/reviewModal', () => ({ CleanupReviewModal: class {
    constructor(_app: unknown, private options: CleanupReviewModalOptions) { review(options); }
    prompt() { return prompt(this.options); }
} }));
vi.mock('../src/modals', () => ({ LogsModal: class { constructor(lines: string[]) { logs(lines); } open() {} } }));

beforeEach(() => {
    vi.clearAllMocks(); Notice.messages.length = 0;
    prompt.mockImplementation(async (options) => ({ selectedIds: options.units.map((unit) => unit.id) }));
});
const setup = (specs: Array<[string, string?]> = [['note.md'], ['one.png'], ['two.png']]) => {
    const f = manualVault(specs);
    const plugin = new OzanClearImages({} as never, {} as never);
    plugin.app = f.app; plugin.settings = { ...DEFAULT_SETTINGS };
    return { ...f, plugin, run: () => plugin.clearUnusedAttachments('image') };
};
const assertReleased = (f: ReturnType<typeof setup>) => {
    expect(f.plugin.cleanupInProgress).toBe(false);
    expect(f.vaultEvents.count() + f.metadataEvents.count()).toBe(0);
};

describe('reviewed manual execution and automatic isolation', () => {
    it.each(['image', 'all'] as const)('reviews every manual %s command and deletes only a valid subset', async (type) => {
        const f = setup();
        prompt.mockResolvedValue({ selectedIds: ['file:one.png', 'file:one.png', 'file:unknown', 'folder:note.md'] });
        await f.plugin.clearUnusedAttachments(type);
        expect(review).toHaveBeenCalledOnce(); expect(f.paths()).toEqual(['one.png']); assertReleased(f);
    });
    it('retains the ribbon entry point and review even with a legacy false preference', async () => {
        const f = setup(); let callback: (() => void) | undefined;
        f.plugin.settings.ribbonIcon = true;
        Object.assign(f.plugin.settings, { reviewImageFolderCleanup: false });
        f.plugin.addRibbonIcon = vi.fn((_icon, _title, action) => { callback = action as () => void; return { remove() {} } as HTMLElement; });
        f.plugin.refreshIconRibbon(); callback!();
        await vi.waitFor(() => expect(f.plugin.cleanupInProgress).toBe(false));
        expect(review).toHaveBeenCalledOnce(); expect(f.paths()).toEqual(['one.png', 'two.png']);
    });
    it.each([null, { selectedIds: [] }, { selectedIds: ['unknown'] }])('does not delete for cancelled or empty decisions %j', async (decision) => {
        const f = setup(); prompt.mockResolvedValue(decision); await f.run(); expect(f.paths()).toEqual([]); assertReleased(f);
    });
    it('protects against concurrent commands while review is pending', async () => {
        const f = setup(); let resolve!: (decision: ReviewDecision) => void;
        prompt.mockImplementation(() => new Promise((r) => { resolve = r; }));
        const first = f.run(); await vi.waitFor(() => expect(prompt).toHaveBeenCalledOnce());
        await f.run(); expect(prompt).toHaveBeenCalledOnce(); resolve(null); await first; assertReleased(f);
    });
    it('resets temporary deselection on the next run', async () => {
        const f = setup(); prompt.mockResolvedValueOnce({ selectedIds: ['file:one.png'] });
        await f.run(); await f.run(); expect(f.paths()).toEqual(['one.png', 'two.png']);
    });
    it('shows protected-only feedback and no review for all-used files', async () => {
        const f = setup(); f.plugin.settings.excludedExtensions = 'png'; await f.run();
        expect(review.mock.calls[0][0].units).toEqual([]); expect(f.paths()).toEqual([]);
        review.mockClear(); f.plugin.settings.excludedExtensions = ''; f.modify('note.md', '![[one.png]] ![[two.png]]'); await f.run();
        expect(review).not.toHaveBeenCalled(); expect(Notice.messages[Notice.messages.length - 1]).toContain('are used');
    });
    it('keeps automatic cleanup noninteractive and ignores atomic-folder rules on repeated runs', async () => {
        const f = setup([['note.md'], ['attachments/a/image.png'], ['attachments/a/note.md']]);
        f.plugin.settings.imageFolderRules = 'attachments';
        await f.plugin.clearUnusedAttachments('image', { origin: 'automatic', interactive: false });
        await f.plugin.clearUnusedAttachments('image', { origin: 'automatic', interactive: false });
        expect(review).not.toHaveBeenCalled(); expect(f.paths()).toEqual(['attachments/a/image.png']); assertReleased(f);
    });
    it.each(['markdown', 'frontmatter', 'canvas'])('retains an image newly referenced through %s', async (kind) => {
        const f = setup();
        prompt.mockImplementation(async () => {
            if (kind === 'markdown') f.modify('note.md', '![[one.png]]');
            if (kind === 'frontmatter') f.modify('note.md', '---\n{"cover":"one.png"}\n---\n');
            if (kind === 'canvas') f.add('board.canvas', JSON.stringify({ nodes: [{ type: 'file', file: 'one.png' }] }));
            return { selectedIds: ['file:one.png', 'file:two.png'] };
        });
        await f.run(); expect(f.paths()).toEqual(['two.png']); expect(logs.mock.calls.flat(2).join()).toContain('became used or protected');
    });
    it.each(['modified', 'renamed', 'replaced', 'excluded', 'folder-scope'])('retains a selected file that becomes %s', async (change) => {
        const f = setup();
        prompt.mockImplementation(async () => {
            const file = f.objects.get('one.png') as TFile;
            if (change === 'modified') f.modify('one.png', 'different');
            if (change === 'renamed') { file.path = 'renamed.png'; f.vaultEvents.emit('rename'); }
            if (change === 'replaced') f.objects.set('one.png', Object.assign(new TFile(), file));
            if (change === 'excluded') f.plugin.settings.excludedExtensions = 'png';
            if (change === 'folder-scope') { f.add('scope/image.png'); f.plugin.settings.imageFolderRules = '/^scope$/'; }
            return { selectedIds: ['file:one.png'] };
        });
        await f.run();
        expect(f.paths()).toEqual(change === 'folder-scope' ? ['one.png'] : []);
    });
    it('does not add new candidates found after review', async () => {
        const f = setup(); prompt.mockImplementation(async () => { f.add('new.png'); return { selectedIds: ['file:one.png'] }; });
        await f.run(); expect(f.paths()).toEqual(['one.png']);
    });
    it.each(['invalid canvas', 'unreadable', 'metadata'])('blocks manual planning on incomplete scans: %s', async (failure) => {
        const f = setup();
        if (failure === 'invalid canvas') f.add('bad.canvas', '{');
        if (failure === 'unreadable') f.read.mockRejectedValue(new Error('Read failed'));
        if (failure === 'metadata') f.cache.mockReturnValue(null as never);
        const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
        await f.run(); error.mockRestore();
        expect(f.paths()).toEqual([]); expect(review).not.toHaveBeenCalled(); assertReleased(f);
    });
    it('stops remaining deletion and reports partial success after a later validation failure', async () => {
        const f = setup(); const trash = f.trash.getMockImplementation()!;
        f.trash.mockImplementation(async (file) => { await trash(file); f.add('bad.canvas', '{'); });
        await f.run(); expect(f.paths()).toEqual(['one.png']);
        expect(Notice.messages[Notice.messages.length - 1]).toContain('stopped after 1 file(s)');
        expect(logs.mock.calls.flat(2).join()).toContain('Manual cleanup stopped'); assertReleased(f);
    });
    it('rejects a scan mutated during its awaited reads', async () => {
        const f = setup(); prompt.mockImplementation(async (options) => {
            let mutated = false;
            const read = f.read.getMockImplementation()!;
            f.read.mockImplementation(async (file) => {
                const content = await read(file);
                if (!mutated) { mutated = true; f.modify('note.md', '![[one.png]]'); }
                return content;
            });
            return { selectedIds: options.units.map((unit) => unit.id) };
        });
        await f.run(); expect(f.paths()).toEqual([]); expect(Notice.messages[Notice.messages.length - 1]).toContain('changed during reference validation'); assertReleased(f);
    });
    it('deletes only whole selected atomic folders and leaves an unchecked sibling and parent', async () => {
        const f = setup([['note.md'], ['attachments/a/img.png'], ['attachments/a/note.md'], ['attachments/b/img.png']]);
        f.plugin.settings.imageFolderRules = 'attachments'; f.plugin.settings.clearEmptyFoldersAfterImageCleanup = true;
        prompt.mockResolvedValue({ selectedIds: ['folder:attachments/a', 'file:attachments/b/img.png'] });
        await f.run(); expect(f.paths()).toEqual(['attachments/a']); expect(f.objects.has('attachments')).toBe(true);
    });
    it.each(['image', 'all'] as const)('removes authorized empty direct parent for %s without cascading', async (type) => {
        const f = setup([['note.md'], ['upper/attachments/a/img.png']]);
        f.plugin.settings.imageFolderRules = 'upper/attachments'; f.plugin.settings.attachmentFolderSuffixes = 'upper/attachments';
        f.plugin.settings.clearEmptyFoldersAfterImageCleanup = type === 'image';
        await f.plugin.clearUnusedAttachments(type);
        expect(f.paths()).toEqual(['upper/attachments/a', 'upper/attachments']); expect(f.objects.has('upper')).toBe(true);
    });
    it.each(['descendant', 'reference', 'rules', 'replacement', 'parent-content', 'disabled-setting', 'failed-child'])('preserves atomic safety when %s changes', async (change) => {
        const f = setup([['note.md'], ['attachments/a/img.png']]);
        f.plugin.settings.imageFolderRules = 'attachments'; f.plugin.settings.clearEmptyFoldersAfterImageCleanup = true;
        prompt.mockImplementation(async (options) => {
            if (change === 'descendant') f.add('attachments/a/new.md');
            if (change === 'reference') f.modify('note.md', '![[attachments/a/img.png]]');
            if (change === 'rules') f.plugin.settings.imageFolderRules = 'elsewhere';
            if (change === 'replacement') f.objects.set('attachments/a', Object.assign(new TFolder(), f.objects.get('attachments/a')));
            if (change === 'parent-content') f.add('attachments/keep.md');
            if (change === 'disabled-setting') f.plugin.settings.clearEmptyFoldersAfterImageCleanup = false;
            if (change === 'failed-child') f.trash.mockRejectedValue(new Error('Trash failed'));
            return { selectedIds: options.units.map((unit) => unit.id) };
        });
        await f.run(); expect(f.objects.has('attachments')).toBe(true);
        expect(f.objects.has('attachments/a')).toBe(!['parent-content', 'disabled-setting'].includes(change)); assertReleased(f);
    });
    it('does not expand parent cleanup when enabled after review', async () => {
        const f = setup([['note.md'], ['attachments/a/img.png']]); f.plugin.settings.imageFolderRules = 'attachments';
        prompt.mockImplementation(async (options) => { f.plugin.settings.clearEmptyFoldersAfterImageCleanup = true; return { selectedIds: options.units.map((unit) => unit.id) }; });
        await f.run(); expect(f.paths()).toEqual(['attachments/a']);
    });
    it('keeps unrelated empty folders when cleaning selected loose images', async () => {
        const f = setup([['note.md'], ['images/one.png'], ['unrelated/placeholder.md']]);
        const placeholder = f.objects.get('unrelated/placeholder.md')!; await f.trash(placeholder); f.trash.mockClear();
        f.plugin.settings.clearEmptyFoldersAfterImageCleanup = true;
        await f.run(); expect(f.paths()).toEqual(['images/one.png', 'images']); expect(f.objects.has('unrelated')).toBe(true);
    });
});

describe('reviewed parent identity and mutation safety', () => {
    it.each(['content', 'exclusion', 'setting', 'replacement'])('rechecks the next loose-image parent after an awaited deletion: %s', async (change) => {
        const f = setup([['note.md'], ['A/image.png'], ['B/image.png']]);
        f.plugin.settings.clearEmptyFoldersAfterImageCleanup = true;
        const trash = f.trash.getMockImplementation()!;
        f.trash.mockImplementation(async (file) => {
            await trash(file);
            if (file.path === 'A') {
                if (change === 'content') f.add('B/new-note.md');
                if (change === 'exclusion') f.plugin.settings.excludedFolders = 'B';
                if (change === 'setting') f.plugin.settings.clearEmptyFoldersAfterImageCleanup = false;
                if (change === 'replacement') f.objects.set('B', Object.assign(new TFolder(), f.objects.get('B')));
            }
        });
        await f.run(); expect(f.paths()).toEqual(['A/image.png', 'B/image.png', 'A']); expect(f.objects.has('B')).toBe(true);
    });
    it('does not delete an atomic parent replaced during review', async () => {
        const f = setup([['note.md'], ['attachments/a/image.png']]);
        f.plugin.settings.imageFolderRules = 'attachments'; f.plugin.settings.clearEmptyFoldersAfterImageCleanup = true;
        prompt.mockImplementation(async (options) => {
            f.objects.set('attachments', Object.assign(new TFolder(), f.objects.get('attachments')));
            return { selectedIds: options.units.map((unit) => unit.id) };
        });
        await f.run(); expect(f.paths()).toEqual(['attachments/a']);
    });
    it('aborts on settings object replacement between atomic deletions', async () => {
        const f = setup([['note.md'], ['attachments/a/image.png'], ['attachments/b/image.png']]);
        f.plugin.settings.imageFolderRules = 'attachments'; const trash = f.trash.getMockImplementation()!;
        f.trash.mockImplementation(async (file) => {
            await trash(file); f.plugin.settings = { ...f.plugin.settings, excludedFolders: 'attachments/b' };
        });
        await f.run(); expect(f.paths()).toEqual(['attachments/a']); expect(f.objects.has('attachments/b')).toBe(true);
    });
});

describe('last-child settings and returned deletion failures', () => {
    it.each(['disabled', 'excluded'])('retains the atomic parent when settings reload after the last child: %s', async (change) => {
        const f = setup([['note.md'], ['attachments/a/image.png']]);
        f.plugin.settings.imageFolderRules = 'attachments'; f.plugin.settings.clearEmptyFoldersAfterImageCleanup = true;
        const trash = f.trash.getMockImplementation()!;
        f.trash.mockImplementation(async (file) => {
            await trash(file);
            f.plugin.settings = { ...f.plugin.settings, ...(change === 'disabled' ? { clearEmptyFoldersAfterImageCleanup: false } : { excludedFolders: 'attachments' }) };
        });
        await f.run(); expect(f.paths()).toEqual(['attachments/a']); expect(f.objects.has('attachments')).toBe(true);
    });
    it('retains a loose file newly included in an atomic-folder rule', async () => {
        const f = setup([['note.md'], ['scope/image.png']]);
        prompt.mockImplementation(async () => { f.plugin.settings.imageFolderRules = '/^scope$/'; return { selectedIds: ['file:scope/image.png'] }; });
        await f.run(); expect(f.paths()).toEqual([]); expect(f.objects.has('scope/image.png')).toBe(true);
    });
    it.each(['file', 'folder'])('reports a false Obsidian deletion result for a %s as a failure', async (kind) => {
        const f = setup(kind === 'file' ? [['note.md'], ['one.png']] : [['note.md'], ['attachments/a/image.png']]);
        if (kind === 'folder') f.plugin.settings.imageFolderRules = 'attachments';
        f.trash.mockResolvedValue(false as never);
        await f.run(); expect(f.objects.has(kind === 'file' ? 'one.png' : 'attachments/a')).toBe(true);
        expect(logs.mock.calls.flat(2).join()).toContain('Obsidian did not remove');
        expect(Notice.messages[Notice.messages.length - 1]).toContain('deletion error');
    });
});
