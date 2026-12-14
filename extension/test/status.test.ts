import assert from 'node:assert/strict'
import { test } from 'node:test'

import { plugin_status } from '../src/status.ts'

test('the plugin list says whether the plugin is installed, on, and which version', () => {
  assert.deepEqual(plugin_status(JSON.stringify([{ id: 'other@x', version: '1.0.0', enabled: true }])), { state: 'missing' })
  assert.deepEqual(plugin_status(JSON.stringify([{ id: 'vscode-llm-manager@vscode-llm-manager', version: '0.42.0', enabled: true }])), {
    state: 'installed',
    version: '0.42.0',
  })
  assert.deepEqual(plugin_status(JSON.stringify([{ id: 'vscode-llm-manager@local', version: '0.41.0', enabled: false }])), {
    state: 'disabled',
    version: '0.41.0',
  })
  assert.equal(plugin_status('not json'), undefined)
  assert.equal(plugin_status('{}'), undefined)
})
