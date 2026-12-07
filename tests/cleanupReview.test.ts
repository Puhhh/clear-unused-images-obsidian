import { describe, expect, it } from 'vitest';
import { TFile } from 'obsidian';
import { createReviewUnits, matchesSnapshot, selectedReviewUnits, snapshotFile } from '../src/cleanupReview';

import { reviewFixture } from './reviewFixture';

describe('review snapshots', () => {
    it('sums unique complete folder contents and omits independently listed descendants', () => {
        const f = reviewFixture();
        const units = createReviewUnits(f.app, [f.image, f.loose, f.loose], [f.folderItem]);
        expect(units.map((unit) => [unit.kind, unit.bytes])).toEqual([['folder', 30], ['file', 5]]);
        expect(Object.isFrozen(units[0].files[0])).toBe(true);
    });
    it('accepts only original unit IDs once, never protected or descendant IDs', () => {
        const f = reviewFixture();
        const units = createReviewUnits(f.app, [f.loose], [f.folderItem]);
        expect(selectedReviewUnits(units, { selectedIds: ['file:bundle/a.png', 'file:protected.png', 'unknown', 'file:loose.png', 'file:loose.png'] })).toEqual([units[1]]);
        expect(selectedReviewUnits(units, null)).toEqual([]);
    });
    it('detects mutation, replacement, and rename without following the object', () => {
        const f = reviewFixture();
        const snapshot = snapshotFile(f.loose);
        expect(matchesSnapshot(f.app, snapshot)).toBe(true);
        f.loose.stat.mtime++;
        expect(matchesSnapshot(f.app, snapshot)).toBe(false);
        f.loose.stat.mtime--;
        f.objects.set(f.loose.path, Object.assign(new TFile(), f.loose));
        expect(matchesSnapshot(f.app, snapshot)).toBe(false);
        f.objects.set(f.loose.path, f.loose);
        f.loose.path = 'renamed.png';
        expect(matchesSnapshot(f.app, snapshot)).toBe(false);
    });
});
