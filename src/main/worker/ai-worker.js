'use strict'

const { answerLocal } = require('./local-ai')

const port = process.parentPort

if (port) {
  port.on('message', (event) => {
    const payload = event && Object.prototype.hasOwnProperty.call(event, 'data') ? event.data : event
    try {
      const answer = answerLocal(payload || {})
      port.postMessage({ id: payload && payload.id, answer })
    } catch (error) {
      port.postMessage({ id: payload && payload.id, error: error.message || String(error) })
    }
  })
}
