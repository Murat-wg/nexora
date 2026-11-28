'use strict'

const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('suggest', {
  onRender: (cb) => ipcRenderer.on('render', (_e, payload) => cb(payload)),
  onSelect: (cb) => ipcRenderer.on('select', (_e, index) => cb(index)),
  pick: (index) => ipcRenderer.send('chrome:omnibox-accept', { index })
})
