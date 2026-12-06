import tsparser from '@typescript-eslint/parser';
import { defineConfig } from 'eslint/config';
import obsidianmd from 'eslint-plugin-obsidianmd';

export default defineConfig([
    {
        ignores: ['main.js', '.obsidian/**', 'node_modules/**'],
    },
    ...obsidianmd.configs.recommended,
    {
        files: ['manifest.json'],
        rules: { 'obsidianmd/validate-manifest': 'error' },
    },
    {
        files: ['LICENSE'],
        rules: { 'obsidianmd/validate-license': 'error' },
    },
    {
        files: ['src/**/*.ts', 'tests/**/*.ts'],
        languageOptions: {
            parser: tsparser,
            parserOptions: {
                project: './tsconfig.json',
            },
        },
        rules: {
            // Preserve the effective pre-upgrade lint policy, including renamed timers.
            "no-undef": [
                2,
                {
                    "typeof": false
                }
            ],
            "@typescript-eslint/no-explicit-any": [
                2,
                {
                    "fixToUnknown": true
                }
            ],
            "no-implied-eval": 'error',
            "@typescript-eslint/no-misused-promises": 'error',
            "@typescript-eslint/no-unused-expressions": [
                2,
                {
                    "allowShortCircuit": false,
                    "allowTaggedTemplates": false,
                    "allowTernary": false
                }
            ],
            "@typescript-eslint/no-unused-vars": [
                1,
                {
                    "args": "all",
                    "argsIgnorePattern": "^_",
                    "caughtErrors": "all",
                    "caughtErrorsIgnorePattern": "^_",
                    "destructuredArrayIgnorePattern": "^_",
                    "varsIgnorePattern": "^_",
                    "ignoreRestSiblings": true
                }
            ],
            "no-implicit-globals": [
                2,
                {
                    "lexicalBindings": false
                }
            ],
            "no-restricted-globals": [
                2,
                {
                    "name": "app",
                    "message": "Avoid using the global app object. Instead use the reference provided by your plugin instance."
                },
                "warn",
                {
                    "name": "fetch",
                    "message": "Use the built-in `requestUrl` function instead of `fetch` for network requests in Obsidian."
                },
                {
                    "name": "localStorage",
                    "message": "Prefer `App#saveLocalStorage` / `App#loadLocalStorage` functions to write / read localStorage data that's unique to a vault."
                }
            ],
            "no-restricted-imports": [
                2,
                {
                    "name": "axios",
                    "message": "Use the built-in `requestUrl` function instead of `axios`."
                },
                {
                    "name": "superagent",
                    "message": "Use the built-in `requestUrl` function instead of `superagent`."
                },
                {
                    "name": "got",
                    "message": "Use the built-in `requestUrl` function instead of `got`."
                },
                {
                    "name": "ofetch",
                    "message": "Use the built-in `requestUrl` function instead of `ofetch`."
                },
                {
                    "name": "ky",
                    "message": "Use the built-in `requestUrl` function instead of `ky`."
                },
                {
                    "name": "node-fetch",
                    "message": "Use the built-in `requestUrl` function instead of `node-fetch`."
                },
                {
                    "name": "moment",
                    "message": "The 'moment' package is bundled with Obsidian. Please import it from 'obsidian' instead."
                }
            ],
            "no-alert": 'error',
            "@typescript-eslint/no-deprecated": [
                2,
                {
                    "allow": []
                }
            ],
            "@microsoft/sdl/no-document-write": 'error',
            "@microsoft/sdl/no-inner-html": 'error',
            "obsidianmd/no-nodejs-modules": 'error',
            "import/no-extraneous-dependencies": 'error',
            "obsidianmd/commands/no-command-in-command-id": 'error',
            "obsidianmd/commands/no-command-in-command-name": 'error',
            "obsidianmd/commands/no-default-hotkeys": 'error',
            "obsidianmd/commands/no-plugin-id-in-command-id": 'error',
            "obsidianmd/commands/no-plugin-name-in-command-name": 'error',
            "obsidianmd/vault/iterate": 'error',
            "obsidianmd/editor-drop-paste": 'error',
            "obsidianmd/hardcoded-config-path": 'error',
            "obsidianmd/no-tfile-tfolder-cast": 'error',
            "obsidianmd/object-assign": 'error',
            "obsidianmd/prefer-get-language": 'error',
            "obsidianmd/prefer-abstract-input-suggest": 'error',
            "obsidianmd/prefer-window-timers": 'error',
            "obsidianmd/prefer-active-doc": 'error',
            "obsidianmd/prefer-create-el": 'error',
            "obsidianmd/ui/sentence-case": [
                2,
                {
                    "enforceCamelCaseLower": true
                }
            ],
            "obsidianmd/prefer-instanceof": 'error',
            'obsidianmd/sample-names': 'off',
        },
    },
]);