'use strict';
// Preload runs in an isolated sandbox and exposes only a minimal desktop marker to the app.
const { contextBridge } = require('electron');

const arg = (process.argv || []).find((a) => a.startsWith('--marquee-version='));
const version = arg ? arg.slice('--marquee-version='.length) : '';

contextBridge.exposeInMainWorld('marquee', Object.freeze({
  desktop: true,
  version,
}));
