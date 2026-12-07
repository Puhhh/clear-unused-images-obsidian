// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CleanupReviewModal } from '../src/reviewModal';
import { createReviewUnits } from '../src/cleanupReview';
import { reviewFixture } from './reviewFixture';

type ElOptions = { text?: string; cls?: string; attr?: Record<string, string> };
const create = function(this: HTMLElement, tag: string, options: ElOptions = {}) {
    const el = document.createElement(tag);
    if (options.text) el.textContent = options.text;
    if (options.cls) el.className = options.cls;
    for (const [key, value] of Object.entries(options.attr ?? {})) el.setAttribute(key, value);
    this.append(el);
    return el;
};
Object.assign(HTMLElement.prototype, {
    createEl: create,
    createDiv(this: HTMLElement, options: ElOptions = {}) { return create.call(this, 'div', options); },
    createSpan(this: HTMLElement, options: ElOptions = {}) { return create.call(this, 'span', options); },
    empty(this: HTMLElement) { this.replaceChildren(); },
    addClass(this: HTMLElement, cls: string) { this.classList.add(cls); },
    setText(this: HTMLElement, text: string) { this.textContent = text; },
});
const observers: FakeObserver[] = [];
class FakeObserver {
    targets: Element[] = [];
    disconnect = vi.fn();
    constructor(private callback: IntersectionObserverCallback) { observers.push(this); }
    observe(target: Element) { this.targets.push(target); }
    reveal() { this.callback(this.targets.map((target) => ({ target, isIntersecting: true } as IntersectionObserverEntry)), this as unknown as IntersectionObserver); }
}
const button = (text: string) => Array.from(document.querySelectorAll('button')).find((el) => el.textContent === text)!;
const checkboxes = () => Array.from(document.querySelectorAll<HTMLInputElement>('input[type=checkbox]'));
const toggle = (input: HTMLInputElement) => { input.checked = !input.checked; input.dispatchEvent(new Event('change')); };
const setup = () => {
    const f = reviewFixture();
    const units = createReviewUnits(f.app, [f.loose], [f.folderItem]);
    const modal = new CleanupReviewModal(f.app, { units, excludedFilePaths: ['protected.pdf'], emptyParentFolderPaths: ['parent'] });
    const decision = modal.prompt();
    return { ...f, modal, decision, units };
};
beforeEach(() => { observers.length = 0; vi.stubGlobal('IntersectionObserver', FakeObserver); });
afterEach(() => { document.body.replaceChildren(); vi.unstubAllGlobals(); });

describe('real cleanup review DOM', () => {
    it('starts selected, updates totals, selects only eligible objects, and returns a subset', async () => {
        const f = setup();
        expect(checkboxes()).toHaveLength(2);
        expect(checkboxes().every((input) => input.checked)).toBe(true);
        expect(document.body.textContent).toContain('35 B of content');
        toggle(checkboxes()[0]);
        expect(document.body.textContent).toContain('5 B of content');
        button('Clear selection').click();
        expect(button('Move selected to trash').disabled).toBe(true);
        button('Select all').click();
        toggle(checkboxes()[0]);
        button('Move selected to trash').click();
        expect(await f.decision).toEqual({ selectedIds: ['file:loose.png'] });
        expect(document.querySelector('input')).toBeNull();
    });
    it('expands whole-folder contents without adding selection controls and loads previews lazily', async () => {
        const f = setup();
        expect(document.querySelectorAll('img')).toHaveLength(0);
        const details = document.querySelector('details')!;
        expect(document.body.textContent).toContain('Markdown notes and non-image files');
        details.open = true; details.dispatchEvent(new Event('toggle'));
        expect(checkboxes()).toHaveLength(2);
        expect(document.body.textContent).toContain('note.md');
        expect(observers).toHaveLength(2);
        expect(document.querySelectorAll('img')).toHaveLength(0);
        observers.forEach((observer) => observer.reveal());
        expect(Array.from(document.querySelectorAll('img')).every((img) => img.src.startsWith('app://vault/'))).toBe(true);
        f.modal.close(); expect(await f.decision).toBeNull();
        expect(observers.every((observer) => observer.disconnect.mock.calls.length)).toBe(true);
        observers.forEach((observer) => observer.reveal());
        expect(document.querySelector('img')).toBeNull();
    });
    it('enlarges an image and returns with focus and selection intact', async () => {
        const f = setup();
        toggle(checkboxes()[0]);
        const preview = document.querySelector<HTMLButtonElement>('[aria-label="Preview loose.png"]')!;
        preview.click();
        expect(document.activeElement).toBe(button('Back to list'));
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
        expect(document.activeElement).toBe(preview);
        expect(checkboxes()[0].checked).toBe(false);
        button('Move selected to trash').click();
        expect(await f.decision).toEqual({ selectedIds: ['file:loose.png'] });
    });
    it.each(['Cancel', 'close', 'Escape'])('cancels without selected IDs via %s', async (action) => {
        const f = setup();
        if (action === 'close') f.modal.close();
        else if (action === 'Escape') document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
        else button(action).click();
        expect(await f.decision).toBeNull();
    });
    it('settles once even if a detached confirmation button is clicked again', async () => {
        const f = setup(); const confirm = button('Move selected to trash');
        confirm.click(); confirm.click();
        expect(await f.decision).toEqual({ selectedIds: f.units.map((unit) => unit.id) });
        expect(confirm.disabled).toBe(true);
    });
    it('uses literal text and safe fallbacks without embedding attachment markup', async () => {
        const f = reviewFixture();
        f.loose.name = '<iframe src=x>';
        f.loose.stat.size = 21 * 1024 * 1024;
        const modal = new CleanupReviewModal(f.app, { units: createReviewUnits(f.app, [f.loose], []) });
        const result = modal.prompt();
        expect(document.body.textContent).toContain('<iframe src=x>');
        expect(document.querySelector('iframe, object, img')).toBeNull();
        expect(document.querySelector('[title]')?.getAttribute('title')).toContain('20.0 MiB');
        button('Move selected to trash').click(); expect(await result).toEqual({ selectedIds: ['file:loose.png'] });
    });
    it('keeps decode failures and protected-only review read-only', async () => {
        const f = setup(); observers[0].reveal();
        document.querySelector('img')!.dispatchEvent(new Event('error'));
        expect(checkboxes().every((input) => input.checked)).toBe(true);
        f.modal.close(); await f.decision;
        const modal = new CleanupReviewModal(f.app, { units: [], excludedFilePaths: ['protected.pdf'] });
        const decision = modal.prompt();
        expect(checkboxes()).toHaveLength(0);
        expect(button('Move selected to trash')).toBeUndefined();
        button('Close').click(); expect(await decision).toBeNull();
    });
});
