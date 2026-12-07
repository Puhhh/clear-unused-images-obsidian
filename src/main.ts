import { Notice, Plugin, TFolder } from 'obsidian';
import { OzanClearImagesSettingsTab } from './settings';
import { OzanClearImagesSettings, DEFAULT_SETTINGS, normalizeDeleteOption } from './settings';
import { LogsModal } from './modals';
import { CleanupReviewModal } from './reviewModal';
import * as Util from './util';
import { createReviewUnits, matchesSnapshot, selectedReviewUnits, type ReviewUnit } from './cleanupReview';
import { ManualCleanupGuard, type FileDeletionCheck } from './manualCleanup';
import { shouldClearEmptyFoldersAfterAttachmentCleanup } from './cleanupFlow';
import { createPeriodicCleanupScheduler, createVaultLoadCleanupScheduler } from './startupCleanup';
import {
    AtomicFolderRuleScope,
    AttachmentFolderPlan,
    deleteReviewedAttachmentFolders,
    planAttachmentFolders,
} from './attachmentFolders';

interface FolderCleanupResult {
    deletedFolders: number;
    failedFolders: number;
    skippedFolders: number;
    foundFolders: number;
    cancelled: boolean;
    logLines: string[];
}

export default class OzanClearImages extends Plugin {
    settings: OzanClearImagesSettings = { ...DEFAULT_SETTINGS };
    ribbonIconEl: HTMLElement | undefined = undefined;
    startupCleanupScheduled = false;
    periodicCleanupTimerId: number | undefined = undefined;
    periodicCleanupScheduler: ReturnType<typeof createPeriodicCleanupScheduler<number>> | undefined = undefined;
    cleanupInProgress = false;
    private vaultLayoutReady = false;
    private vaultMetadataResolved = false;
    private vaultReadyCallbacks: Array<() => void | Promise<void>> = [];
    private vaultReadyListenersRegistered = false;

    onload(): void {
        void this.initializePlugin();
    }

    private async initializePlugin(): Promise<void> {
        await this.loadSettings();
        this.addSettingTab(new OzanClearImagesSettingsTab(this.app, this));
        this.addCommand({
            id: 'clear-images-obsidian',
            name: 'Clear unused images',
            callback: () => {
                void this.clearUnusedAttachments('image', { origin: 'manual' });
            },
        });
        this.addCommand({
            id: 'clear-unused-attachments',
            name: 'Clear unused attachments',
            callback: () => {
                void this.clearUnusedAttachments('all', { origin: 'manual' });
            },
        });
        this.addCommand({
            id: 'clear-unused-folders',
            name: 'Clear unused folders',
            callback: () => {
                void this.clearUnusedFolders();
            },
        });
        this.refreshIconRibbon();
        this.scheduleVaultLoadCleanup();
        this.refreshPeriodicCleanup();
    }

    onunload() {
        this.clearPeriodicCleanupTimer();
    }

    async loadSettings() {
        const loadedSettings: unknown = await this.loadData();
        const settingsOverride = isSettingsOverride(loadedSettings) ? loadedSettings : {};
        this.settings = {
            ...DEFAULT_SETTINGS,
            ...settingsOverride,
            deleteOption: normalizeDeleteOption(settingsOverride.deleteOption),
        };
    }

    async saveSettings() {
        await this.saveData(this.settings);
    }

    refreshIconRibbon = () => {
        this.ribbonIconEl?.remove();
        if (this.settings.ribbonIcon) {
            this.ribbonIconEl = this.addRibbonIcon('image-file', 'Clear unused images', (): void => {
                void this.clearUnusedAttachments('image', { origin: 'manual' });
            });
        }
    };

    scheduleVaultLoadCleanup(): void {
        if (this.startupCleanupScheduled) {
            return;
        }

        this.startupCleanupScheduled = true;
        const scheduleCleanup = createVaultLoadCleanupScheduler(
            (callback) => this.onVaultReady(callback),
            async (type) => {
                await this.clearUnusedAttachments(type, {
                    silentIfBusy: true,
                    interactive: false,
                    origin: 'automatic',
                });
            }
        );

        void scheduleCleanup(this.settings.autoCleanOnVaultLoad);
    }

    refreshPeriodicCleanup(): void {
        if (!this.periodicCleanupScheduler) {
            this.periodicCleanupScheduler = createPeriodicCleanupScheduler<number>(
                (callback) => this.onVaultReady(callback),
                (callback, intervalMs) => {
                    this.clearPeriodicCleanupTimer();
                    const timerId = window.setInterval(callback, intervalMs);
                    this.periodicCleanupTimerId = timerId;
                    return timerId;
                },
                (timerId) => {
                    window.clearInterval(timerId);
                    if (this.periodicCleanupTimerId === timerId) {
                        this.periodicCleanupTimerId = undefined;
                    }
                },
                async (type) => {
                    await this.clearUnusedAttachments(type, {
                        silentIfBusy: true,
                        interactive: false,
                        origin: 'automatic',
                    });
                }
            );
        }

        this.periodicCleanupScheduler({
            enabled: this.settings.autoCleanEveryXMinutes,
            intervalMinutes: this.settings.autoCleanIntervalMinutes,
            canRunCleanup: () => true,
        });
    }

    onVaultReady(callback: () => void | Promise<void>): void {
        this.ensureVaultReadyListeners();

        if (this.vaultLayoutReady && this.vaultMetadataResolved) {
            void callback();
            return;
        }

        this.vaultReadyCallbacks.push(callback);
    }

    private ensureVaultReadyListeners(): void {
        if (this.vaultReadyListenersRegistered) {
            return;
        }

        this.vaultReadyListenersRegistered = true;
        this.vaultLayoutReady = this.app.workspace.layoutReady;
        this.vaultMetadataResolved = Object.keys(this.app.metadataCache.resolvedLinks).length > 0;

        this.app.workspace.onLayoutReady(() => {
            this.vaultLayoutReady = true;
            this.flushVaultReadyCallbacks();
        });

        this.registerEvent(
            this.app.metadataCache.on('resolved', () => {
                this.vaultMetadataResolved = true;
                this.flushVaultReadyCallbacks();
            })
        );

        this.flushVaultReadyCallbacks();
    }

    private flushVaultReadyCallbacks(): void {
        if (!this.vaultLayoutReady || !this.vaultMetadataResolved || this.vaultReadyCallbacks.length === 0) {
            return;
        }

        const callbacks = this.vaultReadyCallbacks.splice(0, this.vaultReadyCallbacks.length);
        for (const callback of callbacks) {
            void callback();
        }
    }

    clearPeriodicCleanupTimer(): void {
        if (this.periodicCleanupTimerId !== undefined) {
            window.clearInterval(this.periodicCleanupTimerId);
            this.periodicCleanupTimerId = undefined;
        }
    }

    // Compare Used Images with all images and return unused ones
    clearUnusedAttachments = async (
        type: 'all' | 'image',
        options: { silentIfBusy?: boolean; interactive?: boolean; origin?: 'manual' | 'automatic' } = {}
    ) => {
        const interactive = options.interactive ?? true;
        const origin = options.origin ?? 'manual';
        const folderRuleScope: AtomicFolderRuleScope = type === 'image' ? 'image' : 'attachment';
        const configuredFolderRules =
            folderRuleScope === 'image'
                ? this.settings.imageFolderRules ?? ''
                : this.settings.attachmentFolderSuffixes ?? '';
        const canProcessAtomicFolders = origin === 'manual' && interactive;
        const atomicFolderLabel = type === 'image' ? 'image folder' : 'attachment folder';
        if (this.cleanupInProgress) {
            if (!options.silentIfBusy) {
                new Notice('Cleanup is already running.');
            }
            return;
        }

        this.cleanupInProgress = true;
        const manual = origin === 'manual' && interactive;
        let guard: ManualCleanupGuard | undefined;
        try {
            guard = manual ? new ManualCleanupGuard(this.app, () => this.settings) : undefined;
            const assertInitialStable = guard?.begin();
            const reviewedEmptyFolderCleanup = this.settings.clearEmptyFoldersAfterImageCleanup;
            let attachmentFolderPlan: AttachmentFolderPlan = {
                deletableFolders: [],
                protectedFolders: [],
                candidateFolderPaths: new Set<string>(),
                normalizedRules: [],
                parentFolderPaths: [],
            };
            if (canProcessAtomicFolders && configuredFolderRules.trim() !== '') {
                attachmentFolderPlan = await planAttachmentFolders(this.app, this.settings, folderRuleScope, manual);
                if (attachmentFolderPlan.validationError) {
                    new Notice(attachmentFolderPlan.validationError);
                    return;
                }
            }
            const plannedParentFolderPaths =
                folderRuleScope === 'image' && !this.settings.clearEmptyFoldersAfterImageCleanup
                    ? []
                    : attachmentFolderPlan.parentFolderPaths;

            const { unusedAttachments, excludedAttachments } = manual
                ? await Util.getUnusedAttachments(this.app, type, this, attachmentFolderPlan.candidateFolderPaths, true)
                : await Util.getUnusedAttachments(this.app, type, this, attachmentFolderPlan.candidateFolderPaths);
            assertInitialStable?.();
            const reviewedParents = new Map<string, TFolder>();
            if (manual) {
                for (const path of plannedParentFolderPaths) {
                    const parent = this.app.vault.getAbstractFileByPath(path);
                    if (parent instanceof TFolder) reviewedParents.set(path, parent);
                }
                for (const file of unusedAttachments) if (file.parent) reviewedParents.set(file.parent.path, file.parent);
            }
            const deletableItemCount = unusedAttachments.length + attachmentFolderPlan.deletableFolders.length;
            const protectedItemCount = excludedAttachments.length + attachmentFolderPlan.protectedFolders.length;
            if (deletableItemCount > 0) {
                let selectedFiles = unusedAttachments;
                let selectedFolders = attachmentFolderPlan.deletableFolders;
                let selectedParents = plannedParentFolderPaths;
                let units: readonly ReviewUnit[] = [];
                if (manual) {
                    units = createReviewUnits(this.app, unusedAttachments, selectedFolders);
                    const decision = await new CleanupReviewModal(this.app, {
                        cleanupType: type === 'image' ? 'images' : 'attachments',
                        units,
                        emptyParentFolderPaths: plannedParentFolderPaths,
                        excludedFilePaths: excludedAttachments.map((file) => file.path),
                        protectedFolderItems: attachmentFolderPlan.protectedFolders,
                    }).prompt();
                    const selected = selectedReviewUnits(units, decision);
                    if (!selected.length) {
                        new Notice('Cleanup cancelled.');
                        return;
                    }
                    selectedFiles = selected.filter((unit) => unit.kind === 'file').map((unit) => unit.files[0].file);
                    selectedFolders = selected.flatMap((unit) => unit.folder ? [unit.folder] : []);
                    selectedParents = plannedParentFolderPaths.filter((path) => selectedFolders.some((folder) => folder.emptyParentPath === path));
                }
                const manualGuard = guard;
                const checkFile: FileDeletionCheck | undefined = manualGuard ? async (file) => {
                    const assertStable = manualGuard.begin();
                    const currentPlan = await planAttachmentFolders(this.app, this.settings, folderRuleScope, true);
                    if (currentPlan.validationError) throw new Error(currentPlan.validationError);
                    const current = await Util.getUnusedAttachments(this.app, type, this, currentPlan.candidateFolderPaths, true);
                    const unit = units.find((candidate) => candidate.kind === 'file' && candidate.files[0].file === file);
                    return () => {
                        assertStable();
                        if (!unit || !matchesSnapshot(this.app, unit.files[0])) return 'file changed since review';
                        if (!current.unusedAttachments.includes(file)) return 'file became used or protected';
                        return undefined;
                    };
                } : undefined;

                let logs: string[] = [];
                logs.push(`[+] ${Util.getFormattedDate()}: Clearing started.`);

                const { deletedImages, skippedImages, failedImages, deletedParentFolderPaths, logLines, validationError: fileValidationError } = manual
                    ? await Util.deleteFilesInTheList(selectedFiles, this, this.app, checkFile)
                    : await Util.deleteFilesInTheList(selectedFiles, this, this.app);

                logs.push(...logLines);
                logs.push(`[+] ${deletedImages.toString()} ${type === 'image' ? 'image(s)' : 'attachment(s)'} deleted.`);
                if (skippedImages > 0) {
                    logs.push(`[=] ${skippedImages.toString()} changed or protected file(s) skipped.`);
                }
                if (failedImages > 0) {
                    logs.push(`[!] ${failedImages.toString()} file(s) failed to delete.`);
                }

                const folderSettings = this.settings;
                const attachmentFolderDeletionResult =
                    canProcessAtomicFolders && selectedFolders.length > 0 && !fileValidationError
                        ? await deleteReviewedAttachmentFolders(
                              this.app,
                              folderSettings,
                              selectedFolders,
                              attachmentFolderPlan.normalizedRules,
                              selectedParents,
                              folderRuleScope,
                              manualGuard ? {
                                  begin: () => {
                                      const assertStable = manualGuard.begin();
                                      return () => {
                                          assertStable();
                                          if (folderSettings !== this.settings) throw new Error('Settings reloaded during folder cleanup; rerun cleanup.');
                                      };
                                  },
                                  parentMatches: (path) => folderSettings === this.settings && reviewedParents.get(path) === this.app.vault.getAbstractFileByPath(path),
                                  matches: (path) => {
                                      const unit = units.find((candidate) => candidate.kind === 'folder' && candidate.path === path);
                                      return !!unit && this.app.vault.getAbstractFileByPath(path) === unit.folderObject && unit.files.every((file) => matchesSnapshot(this.app, file));
                                  },
                              } : undefined
                          )
                        : {
                              deletedFolders: 0,
                              failedFolders: 0,
                              skippedFolders: 0,
                              deletedParentFolders: 0,
                              failedParentFolders: 0,
                              skippedParentFolders: 0,
                              logLines: [],
                              validationError: fileValidationError,
                          };
                const validationError = fileValidationError ?? attachmentFolderDeletionResult.validationError;
                logs.push(...attachmentFolderDeletionResult.logLines);
                if (attachmentFolderDeletionResult.deletedFolders > 0) {
                    logs.push(
                        `[+] ${attachmentFolderDeletionResult.deletedFolders.toString()} ${atomicFolderLabel}(s) deleted.`
                    );
                }
                if (attachmentFolderDeletionResult.skippedFolders > 0) {
                    logs.push(
                        `[=] ${attachmentFolderDeletionResult.skippedFolders.toString()} ${atomicFolderLabel}(s) changed or became protected before deletion.`
                    );
                }
                if (attachmentFolderDeletionResult.failedFolders > 0) {
                    logs.push(
                        `[!] ${attachmentFolderDeletionResult.failedFolders.toString()} ${atomicFolderLabel}(s) failed to delete.`
                    );
                }
                if (attachmentFolderDeletionResult.deletedParentFolders > 0) {
                    logs.push(
                        `[+] ${attachmentFolderDeletionResult.deletedParentFolders.toString()} empty ${atomicFolderLabel} parent(s) deleted.`
                    );
                }
                if (attachmentFolderDeletionResult.skippedParentFolders > 0) {
                    logs.push(
                        `[=] ${attachmentFolderDeletionResult.skippedParentFolders.toString()} ${atomicFolderLabel} parent(s) kept after revalidation.`
                    );
                }
                if (attachmentFolderDeletionResult.failedParentFolders > 0) {
                    logs.push(
                        `[!] ${attachmentFolderDeletionResult.failedParentFolders.toString()} empty ${atomicFolderLabel} parent(s) failed to delete.`
                    );
                }

                let folderCleanupResult: FolderCleanupResult | null = null;
                if (
                    !validationError && (!manual || reviewedEmptyFolderCleanup) &&
                    shouldClearEmptyFoldersAfterAttachmentCleanup({
                        cleanupType: type,
                        deletedFiles: deletedImages,
                        clearEmptyFoldersAfterImageCleanup: this.settings.clearEmptyFoldersAfterImageCleanup,
                    })
                ) {
                    folderCleanupResult = await this.deleteUnusedFolders({
                        candidateFolderPaths: new Set(deletedParentFolderPaths),
                        revalidate: manual,
                        reviewedParents,
                    });
                    logs.push(...folderCleanupResult.logLines);
                }

                logs.push(`[+] ${Util.getFormattedDate()}: Clearing completed.`);

                const deletionErrors =
                    failedImages +
                    attachmentFolderDeletionResult.failedFolders +
                    attachmentFolderDeletionResult.failedParentFolders;
                if (validationError) {
                    new Notice(`Cleanup stopped after ${deletedImages.toString()} file(s) and ${attachmentFolderDeletionResult.deletedFolders.toString()} folder(s) were deleted: ${validationError}`);
                } else if (deletionErrors > 0) {
                    new Notice(`Cleanup finished with ${deletionErrors.toString()} deletion error(s). Check logs.`);
                } else if (
                    skippedImages > 0 || attachmentFolderDeletionResult.skippedFolders > 0 ||
                    attachmentFolderDeletionResult.skippedParentFolders > 0
                ) {
                    new Notice(
                        'Cleanup finished, but a selected file, folder, or parent was kept after revalidation. Check logs and rerun cleanup.'
                    );
                } else if (folderCleanupResult?.skippedFolders) {
                    new Notice('Cleanup finished, but a parent folder was kept after revalidation. Check logs.');
                } else if (folderCleanupResult?.failedFolders) {
                    new Notice(
                        `Image cleanup finished with ${folderCleanupResult.failedFolders.toString()} folder deletion error(s). Check logs.`
                    );
                } else if (
                    deletedImages > 0 ||
                    attachmentFolderDeletionResult.deletedFolders > 0 ||
                    attachmentFolderDeletionResult.deletedParentFolders > 0
                ) {
                    const folderNotice =
                        folderCleanupResult && folderCleanupResult.deletedFolders > 0
                            ? ` and ${folderCleanupResult.deletedFolders.toString()} empty folder(s)`
                            : '';
                    const attachmentFolderNotice =
                        attachmentFolderDeletionResult.deletedFolders > 0
                            ? ` and ${attachmentFolderDeletionResult.deletedFolders.toString()} ${atomicFolderLabel}(s)`
                            : '';
                    const attachmentParentNotice =
                        attachmentFolderDeletionResult.deletedParentFolders > 0
                            ? ` and ${attachmentFolderDeletionResult.deletedParentFolders.toString()} empty ${atomicFolderLabel} parent(s)`
                            : '';
                    new Notice(
                        `Deleted ${deletedImages.toString()} unused ${
                            type === 'image' ? 'image(s)' : 'attachment(s)'
                        }${attachmentFolderNotice}${attachmentParentNotice}${folderNotice}.`
                    );
                }

                if (
                    this.settings.logsModal || validationError || skippedImages > 0 ||
                    deletionErrors > 0 ||
                    attachmentFolderDeletionResult.skippedFolders > 0 ||
                    attachmentFolderDeletionResult.skippedParentFolders > 0 ||
                    (folderCleanupResult?.failedFolders ?? 0) > 0 || (folderCleanupResult?.skippedFolders ?? 0) > 0
                ) {
                    const modal = new LogsModal(logs, this.app);
                    modal.open();
                }
            } else if (protectedItemCount > 0) {
                new Notice(
                    `All unused ${
                        type === 'image' ? 'images' : 'attachments'
                    } are protected by your exclusions or folder safety checks. Nothing was deleted.`
                );

                if (interactive) {
                    await new CleanupReviewModal(this.app, {
                        cleanupType: type === 'image' ? 'images' : 'attachments',
                        units: [],
                        excludedFilePaths: excludedAttachments.map((file) => file.path),
                        protectedFolderItems: attachmentFolderPlan.protectedFolders,
                    }).prompt();
                }
            } else {
                new Notice(`All ${type === 'image' ? 'images' : 'attachments'} are used. Nothing was deleted.`);
            }
        } catch (error) {
            console.error('Clear unused attachments failed.', error);
            new Notice(`Cleanup failed: ${error instanceof Error ? error.message : String(error)}`);
        } finally {
            guard?.dispose();
            this.cleanupInProgress = false;
        }
    };

    private deleteUnusedFolders = async (options: { candidateFolderPaths?: ReadonlySet<string>; revalidate?: boolean; reviewedParents?: ReadonlyMap<string, TFolder> } = {}): Promise<FolderCleanupResult> => {
        const { unusedFolders, skippedFolders }: { unusedFolders: TFolder[]; skippedFolders: TFolder[] } =
            options.candidateFolderPaths
                ? Util.getUnusedFoldersFromDeletedFileParents(this.app, this, options.candidateFolderPaths)
                : Util.getUnusedFolders(this.app, this);
        const len = unusedFolders.length;

        if (len === 0) {
            const noFoldersMessage = options.candidateFolderPaths
                ? '[=] No empty folders from deleted images found. No folders were deleted.'
                : '[=] No empty folders found. No folders were deleted.';
            return {
                deletedFolders: 0,
                failedFolders: 0,
                skippedFolders: skippedFolders.length,
                foundFolders: 0,
                cancelled: false,
                logLines:
                    skippedFolders.length > 0
                        ? ['[=] Only excluded empty folders were found. No folders were deleted.']
                        : [noFoldersMessage],
            };
        }

        const logs: string[] = [];
        logs.push(`[+] ${Util.getFormattedDate()}: Folder clearing started.`);
        for (const folder of skippedFolders) {
            logs.push(`[=] Skipped excluded folder: ${folder.path}`);
        }

        const { deletedFolders, failedFolders, skippedFolders: revalidatedSkips, logLines } = await Util.deleteFoldersInTheList(
            unusedFolders,
            this,
            this.app,
            options.revalidate,
            options.reviewedParents
        );

        logs.push(...logLines);
        logs.push(`[+] ${deletedFolders.toString()} empty folder(s) deleted.`);
        if (skippedFolders.length > 0) {
            logs.push(`[=] ${skippedFolders.length.toString()} excluded folder(s) skipped.`);
        }
        if (failedFolders > 0) {
            logs.push(`[!] ${failedFolders.toString()} folder(s) failed to delete.`);
        }
        logs.push(`[+] ${Util.getFormattedDate()}: Folder clearing completed.`);

        return {
            deletedFolders,
            failedFolders,
            skippedFolders: skippedFolders.length + revalidatedSkips,
            foundFolders: len,
            cancelled: false,
            logLines: logs,
        };
    };

    clearUnusedFolders = async (options: { silentIfBusy?: boolean } = {}) => {
        if (this.cleanupInProgress) {
            if (!options.silentIfBusy) {
                new Notice('Cleanup is already running.');
            }
            return;
        }

        this.cleanupInProgress = true;
        try {
            const result = await this.deleteUnusedFolders();

            if (result.cancelled) {
                return;
            }

            if (result.foundFolders > 0) {
                if (result.failedFolders > 0) {
                    new Notice(
                        `Folder cleanup finished with ${result.failedFolders.toString()} deletion error(s). Check logs.`
                    );
                } else if (result.deletedFolders > 0) {
                    new Notice(`Deleted ${result.deletedFolders.toString()} empty folder(s).`);
                }

                if (this.settings.logsModal || result.failedFolders > 0) {
                    const modal = new LogsModal(result.logLines, this.app);
                    modal.open();
                }
            } else if (result.skippedFolders > 0) {
                new Notice('Only excluded empty folders were found. Nothing was deleted.');
            } else {
                new Notice('No empty folders found. Nothing was deleted.');
            }
        } catch (error) {
            console.error('Clear unused folders failed.', error);
            new Notice(`Folder cleanup failed: ${error instanceof Error ? error.message : String(error)}`);
        } finally {
            this.cleanupInProgress = false;
        }
    };

}

const isSettingsOverride = (value: unknown): value is Partial<OzanClearImagesSettings> => {
    return typeof value === 'object' && value !== null;
};
