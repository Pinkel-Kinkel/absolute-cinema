'use strict';
// Preload runs in an isolated sandbox and exposes only a minimal desktop marker to the app.
const { contextBridge } = require('electron');

const arg = (process.argv || []).find((a) => a.startsWith('--ac-version='));
const version = arg ? arg.slice('--ac-version='.length) : '';

contextBridge.exposeInMainWorld('absolute-cinema', Object.freeze({
  desktop: true,
  version,
}));
