import { App, Modal, TFile, TFolder, setIcon } from 'obsidian';
import type { AttachmentFolderReviewItem } from './attachmentFolders';
import { formatBytes, type ReviewDecision, type ReviewUnit } from './cleanupReview';
import { IMAGE_EXTENSIONS } from './referenceUtils';

export interface CleanupReviewModalOptions {
    cleanupType?: 'images' | 'attachments';
    units: readonly ReviewUnit[];
    emptyParentFolderPaths?: string[];
    excludedFilePaths?: string[];
    protectedFolderItems?: AttachmentFolderReviewItem[];
}

const PREVIEW_LIMIT = 20 * 1024 * 1024;

export class CleanupReviewModal extends Modal {
    private selected: Set<string>;
    private resolveDecision?: (decision: ReviewDecision) => void;
    private settled = false;
    private active = false;
    private observers: IntersectionObserver[] = [];
    private images = new Set<HTMLImageElement>();
    private checkboxes = new Map<string, HTMLInputElement>();
    private summary?: HTMLElement;
    private confirm?: HTMLButtonElement;
    private list?: HTMLElement;
    private preview?: HTMLElement;
    private previewOrigin?: HTMLButtonElement;

    constructor(app: App, private readonly options: CleanupReviewModalOptions) {
        super(app);
        this.selected = new Set(options.units.map((unit) => unit.id));
        this.scope.register([], 'Escape', () => {
            if (this.preview && !this.preview.hidden) this.hidePreview();
            else this.close();
            return false;
        });
    }

    prompt(): Promise<ReviewDecision> {
        return new Promise((resolve) => {
            this.resolveDecision = resolve;
            this.open();
        });
    }

    onOpen(): void {
        this.active = true;
        const el = this.contentEl;
        el.empty();
        el.addClass('unused-images-review');
        this.modalEl.addClass('unused-images-review-modal');
        el.createEl('h2', { text: `Review unused ${this.options.cleanupType ?? 'attachments'}` });
        el.createEl('p', { text: 'Choose what to move to trash. Unchecked items stay for this run.' });
        if (this.options.units.length) {
            const controls = el.createDiv({ cls: 'unused-images-review-actions' });
            this.button(controls, 'Select all', () => this.selectAll(true));
            this.button(controls, 'Clear selection', () => this.selectAll(false));
        }
        this.list = el.createDiv({ cls: 'unused-images-review-list' });
        this.preview = el.createDiv({ cls: 'unused-images-preview' });
        this.preview.hidden = true;
        for (const unit of this.options.units) this.renderUnit(this.list, unit);
        if (this.options.emptyParentFolderPaths?.length) {
            this.list.createEl('p', { text: `Conditional empty direct parents: ${this.options.emptyParentFolderPaths.join(', ')}. Only parents of successfully deleted selected folders may be removed, after checking they are empty.` });
        }
        if (this.options.excludedFilePaths?.length) {
            const details = this.list.createEl('details');
            details.open = !this.options.units.length;
            details.createEl('summary', { text: 'Files protected by exclusions' });
            for (const path of this.options.excludedFilePaths) this.renderFile(details, path);
        }
        if (this.options.protectedFolderItems?.length) {
            const details = this.list.createEl('details');
            details.open = !this.options.units.length;
            details.createEl('summary', { text: 'Protected folders' });
            for (const folder of this.options.protectedFolderItems) {
                const item = details.createEl('details');
                item.createEl('summary', { text: folder.path });
                item.createEl('p', { text: folder.protectedReason ?? 'Protected by folder safety checks.' });
                for (const path of folder.descendantPaths) this.renderFile(item, path);
            }
        }
        const footer = el.createDiv({ cls: 'unused-images-review-footer' });
        this.summary = footer.createEl('p', { cls: 'unused-images-review-summary', attr: { 'aria-live': 'polite' } });
        this.summary.title = 'Selected content size. Trash may still occupy disk space.';
        const actions = footer.createDiv({ cls: 'unused-images-review-actions' });
        this.button(actions, this.options.units.length ? 'Cancel' : 'Close', () => this.close());
        if (this.options.units.length) {
            this.confirm = this.button(actions, 'Move selected to trash', () => {
                if (!this.settled && this.selected.size) this.finish({ selectedIds: [...this.selected] });
            });
            this.confirm.addClass('mod-warning');
        }
        this.updateSummary();
    }

    private button(parent: HTMLElement, text: string, action: () => void): HTMLButtonElement {
        const button = parent.createEl('button', { text, attr: { type: 'button' } });
        button.addEventListener('click', action);
        return button;
    }

    private selectAll(selected: boolean): void {
        for (const unit of this.options.units) {
            if (selected) this.selected.add(unit.id);
            else this.selected.delete(unit.id);
            const checkbox = this.checkboxes.get(unit.id);
            if (checkbox) checkbox.checked = selected;
        }
        this.updateSummary();
    }

    private updateSummary(): void {
        const units = this.options.units.filter((unit) => this.selected.has(unit.id));
        const files = units.filter((unit) => unit.kind === 'file').length;
        const folders = units.length - files;
        const counts = [`${files.toString()} file(s)`];
        if (folders) counts.push(`${folders.toString()} folder(s)`);
        this.summary?.setText(`Selected: ${counts.join(', ')} — ${formatBytes(units.reduce((sum, unit) => sum + unit.bytes, 0))} of content`);
        if (this.confirm) this.confirm.disabled = !units.length || this.settled;
    }

    private renderUnit(parent: HTMLElement, unit: ReviewUnit): void {
        const row = parent.createDiv({ cls: 'unused-images-review-unit' });
        const entry = row.createDiv({ cls: 'unused-images-review-entry' });
        const checkbox = entry.createEl('input', { attr: { type: 'checkbox', 'aria-label': `Select ${unit.path}` } });
        checkbox.checked = true;
        checkbox.addEventListener('change', () => {
            if (checkbox.checked) this.selected.add(unit.id);
            else this.selected.delete(unit.id);
            this.updateSummary();
        });
        this.checkboxes.set(unit.id, checkbox);
        if (unit.kind === 'file') {
            this.renderFile(entry, unit.path);
        } else if (unit.folder) {
            const heading = entry.createDiv({ cls: 'unused-images-review-folder-heading' });
            heading.createSpan({ text: unit.path });
            heading.createSpan({ text: formatBytes(unit.bytes), cls: 'unused-images-review-size' });
            const details = row.createEl('details');
            details.createEl('summary', { text: `Contents (${unit.folder.descendantPaths.length.toString()} items)` });
            details.createEl('p', { text: 'Whole folder: all descendants, including Markdown notes and non-image files, move together. Individual contents cannot be selected.' });
            details.createEl('p', { text: `Matching rule: ${unit.folder.matchedRule}` });
            let rendered = false;
            details.addEventListener('toggle', () => {
                if (!details.open || rendered || !this.active) return;
                rendered = true;
                for (const path of unit.folder?.descendantPaths ?? []) this.renderFile(details, path);
            });
        }
    }

    private renderFile(parent: HTMLElement, path: string): void {
        const row = parent.createDiv({ cls: 'unused-images-review-file' });
        const file = this.app.vault.getAbstractFileByPath(path);
        const visual = row.createDiv({ cls: 'unused-images-review-visual' });
        if (file instanceof TFile) {
            const fallback = () => {
                visual.empty();
                setIcon(visual, fileIcon(file.extension));
                visual.setAttribute('aria-label', `${file.extension || 'File'}: preview unavailable`);
            };
            if (IMAGE_EXTENSIONS.has(file.extension.toLowerCase()) && file.stat.size <= PREVIEW_LIMIT) {
                const button = this.button(visual, '', () => this.showPreview(file, button));
                button.setAttribute('aria-label', `Preview ${path}`);
                this.deferImage(button, file, fallback);
            } else {
                fallback();
                if (IMAGE_EXTENSIONS.has(file.extension.toLowerCase())) visual.title = `Preview unavailable: image exceeds ${formatBytes(PREVIEW_LIMIT)}.`;
            }
        } else {
            setIcon(visual, file instanceof TFolder ? 'folder' : 'file-question');
        }
        const description = row.createDiv({ cls: 'unused-images-review-description' });
        description.title = path;
        description.createDiv({ text: file?.name ?? path.split('/').pop() ?? path, cls: 'unused-images-review-name' });
        const separator = path.lastIndexOf('/');
        if (separator >= 0) description.createDiv({ text: path.slice(0, separator + 1), cls: 'unused-images-review-path' });
        if (file instanceof TFile) row.createDiv({ text: formatBytes(file.stat.size), cls: 'unused-images-review-size' });
    }

    private deferImage(parent: HTMLElement, file: TFile, fallback: () => void): void {
        let loaded = false;
        const load = () => {
            if (loaded || !this.active || !parent.isConnected) return;
            loaded = true;
            const current = this.app.vault.getAbstractFileByPath(file.path);
            if (current !== file || file.stat.size > PREVIEW_LIMIT) { fallback(); return; }
            const img = parent.createEl('img', { attr: { alt: file.name, decoding: 'async' } });
            this.images.add(img);
            img.onerror = () => { if (this.active) fallback(); };
            img.src = this.app.vault.getResourcePath(file);
        };
        const observer = new IntersectionObserver((entries) => {
            if (entries.some((entry) => entry.isIntersecting)) {
                observer.disconnect();
                load();
            }
        }, { root: this.list, rootMargin: '200px' });
        this.observers.push(observer);
        observer.observe(parent);
    }

    private showPreview(file: TFile, origin: HTMLButtonElement): void {
        if (!this.preview || !this.list || !this.active) return;
        const current = this.app.vault.getAbstractFileByPath(file.path);
        if (current !== file || file.stat.size > PREVIEW_LIMIT) return;
        this.releasePreview();
        this.preview.hidden = false;
        this.list.hidden = true;
        this.previewOrigin = origin;
        const back = this.button(this.preview, 'Back to list', () => this.hidePreview());
        this.preview.createEl('p', { text: file.path });
        const image = this.preview.createEl('img', { attr: { alt: file.name } });
        this.images.add(image);
        image.onerror = () => {
            if (this.active) {
                image.onerror = null;
                image.removeAttribute('src');
                this.images.delete(image);
                image.remove();
                this.preview?.createEl('p', { text: 'Image preview unavailable.' });
            }
        };
        image.src = this.app.vault.getResourcePath(file);
        back.focus();
    }

    private releasePreview(): void {
        if (!this.preview) return;
        for (const image of Array.from(this.preview.querySelectorAll('img'))) {
            image.onerror = null;
            image.removeAttribute('src');
            this.images.delete(image);
        }
        this.preview.empty();
    }

    private hidePreview(): void {
        this.releasePreview();
        if (this.preview) this.preview.hidden = true;
        if (this.list) this.list.hidden = false;
        this.previewOrigin?.focus();
    }

    private finish(decision: ReviewDecision): void {
        if (this.settled) return;
        this.settled = true;
        this.updateSummary();
        this.resolveDecision?.(decision);
        this.close();
    }

    onClose(): void {
        this.active = false;
        for (const observer of this.observers) observer.disconnect();
        for (const image of this.images) { image.onerror = null; image.removeAttribute('src'); }
        this.observers = [];
        this.images.clear();
        this.checkboxes.clear();
        this.contentEl.empty();
        if (!this.settled) {
            this.settled = true;
            this.resolveDecision?.(null);
        }
        this.resolveDecision = undefined;
        this.previewOrigin = undefined;
    }
}

const fileIcon = (extension: string): string => {
    if (IMAGE_EXTENSIONS.has(extension.toLowerCase())) return 'image';
    if (extension === 'pdf') return 'file-text';
    if (['mp3', 'wav', 'ogg', 'm4a', 'flac'].includes(extension)) return 'file-audio';
    if (['mp4', 'webm', 'mov', 'mkv'].includes(extension)) return 'file-video';
    if (['zip', '7z', 'gz', 'tar'].includes(extension)) return 'file-archive';
    return 'file';
};
