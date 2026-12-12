'use strict';
const { contextBridge } = require('electron');

const match = /GoliathDesktop\/([\d.]+)/.exec(navigator.userAgent);

/* Lets the dashboard show which Windows build is running. */
contextBridge.exposeInMainWorld('goliathDesktop', {
  version: match ? match[1] : '',
  platform: process.platform
});
