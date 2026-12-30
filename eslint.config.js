import js from '@eslint/js'
import globals from 'globals'
import { defineConfig } from 'eslint/config'

export default defineConfig([
    {
        files: ['**/*.{js,mjs,cjs}'],
        plugins: { js },
        extends: ['js/recommended'],
        languageOptions: { globals: globals.node },
        ignores: ['public/*.js'],
    },
    { files: ['**/*.js'], languageOptions: { sourceType: 'module' } },
    {
        // The ingest folder reaches the file system only through the read-only port.
        files: ['agm/src/ingest/**/*.js'],
        ignores: ['agm/src/ingest/readOnlyFs.js'],
        rules: {
            'no-restricted-imports': [
                'error',
                {
                    paths: ['fs', 'node:fs', 'fs/promises', 'node:fs/promises'].map((name) => ({
                        name,
                        message: 'Use the read-only port from readOnlyFs.js.',
                    })),
                },
            ],
        },
    },
    {
        // Track_List text must have no path to a model request (Requirement 27.9).
        files: ['agm/src/providers/**/*.js'],
        rules: {
            'no-restricted-imports': [
                'error',
                {
                    patterns: [
                        {
                            group: ['**/audio/trackMatcher.js', '**/trackMatcher.js'],
                            message: 'Providers must not import the Track_List matcher.',
                        },
                    ],
                },
            ],
        },
    },
    {
        // Local model providers must send requests through the guarded transport only.
        files: ['agm/src/providers/model/local-*.js'],
        rules: {
            'no-restricted-imports': [
                'error',
                {
                    paths: ['http', 'https', 'node:http', 'node:https', 'node-fetch', 'undici'].map(
                        (name) => ({
                            name,
                            message: 'Use the guarded transport from localHostGuard.js.',
                        })
                    ),
                    // Repeated here: a later rule block replaces the earlier options.
                    patterns: [
                        {
                            group: ['**/audio/trackMatcher.js', '**/trackMatcher.js'],
                            message: 'Providers must not import the Track_List matcher.',
                        },
                    ],
                },
            ],
            'no-restricted-globals': [
                'error',
                { name: 'fetch', message: 'Use the guarded transport from localHostGuard.js.' },
            ],
        },
    },
    {
        // Region and calibration code has no remote client (Requirements 35.9, 40.7).
        // The calibration server may import node:http for createServer; region code may not.
        // No existing block matches these folders, so no earlier restriction is replaced.
        files: ['agm/src/region/**/*.js', 'agm/src/calibration/**/*.js'],
        rules: {
            'no-restricted-imports': [
                'error',
                {
                    paths: [
                        'https',
                        'node:https',
                        'node-fetch',
                        'undici',
                        'axios',
                        'got',
                        'superagent',
                        'request',
                        'ws',
                        'node:net',
                        'net',
                        'node:http2',
                        'http2',
                    ].map((name) => ({
                        name,
                        message: 'Region and calibration code must not use a remote client.',
                    })),
                },
            ],
            'no-restricted-globals': [
                'error',
                { name: 'fetch', message: 'Region and calibration code must not use the network.' },
                { name: 'XMLHttpRequest', message: 'Region and calibration code must not use the network.' },
                { name: 'WebSocket', message: 'Region and calibration code must not use the network.' },
            ],
        },
    },
    {
        // Region code may not use node:http at all.
        files: ['agm/src/region/**/*.js'],
        rules: {
            'no-restricted-imports': [
                'error',
                {
                    paths: [
                        'https',
                        'node:https',
                        'node-fetch',
                        'undici',
                        'axios',
                        'got',
                        'superagent',
                        'request',
                        'ws',
                        'node:net',
                        'net',
                        'node:http2',
                        'http2',
                        'http',
                        'node:http',
                    ].map((name) => ({
                        name,
                        message: 'Region code must not use a remote client or an HTTP server.',
                    })),
                },
            ],
        },
    },
    {
        // Gesture code keeps frames in memory only and has no storage or network path
        // (Requirements 29.2 to 29.5). hintRouter.js receives its log port by injection.
        files: ['agm/src/gesture/**/*.js', 'agm/src/providers/pose/**/*.js'],
        rules: {
            'no-restricted-imports': [
                'error',
                {
                    paths: [
                        'fs',
                        'node:fs',
                        'fs/promises',
                        'node:fs/promises',
                        'fetch',
                        'http',
                        'node:http',
                        'https',
                        'node:https',
                        'net',
                        'node:net',
                    ].map((name) => ({
                        name,
                        message: 'Gesture code must not touch files or the network.',
                    })),
                    patterns: [
                        {
                            group: ['**/frameStore.js', '**/decisionLog.js'],
                            message: 'Gesture code must not store frames or write the Decision_Log directly.',
                        },
                        // Repeated here: a later rule block replaces the earlier options.
                        {
                            group: ['**/audio/trackMatcher.js', '**/trackMatcher.js'],
                            message: 'Providers must not import the Track_List matcher.',
                        },
                    ],
                },
            ],
            'no-restricted-globals': [
                'error',
                { name: 'fetch', message: 'Gesture code must not use the network.' },
            ],
        },
    },
    {
        // The Calibration_Tool page runs in the browser and talks only to its own origin.
        files: ['agm/src/calibration/ui/**/*.js'],
        languageOptions: { sourceType: 'script', globals: { ...globals.browser } },
        rules: {
            'no-restricted-globals': [
                'error',
                { name: 'XMLHttpRequest', message: 'The page uses same-origin fetch only.' },
                { name: 'WebSocket', message: 'The page uses same-origin fetch only.' },
            ],
        },
    },
])
