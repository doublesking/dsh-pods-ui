import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const patchPath = path.join(root, 'deploy/dsh-auth-gate/patches/dsh-auth-gate@0.23.1.patch')

test('dsh-auth-gate@0.23.1.patch includes navigation fallback and in-process host-cookie bridge', () => {
  const patch = fs.readFileSync(patchPath, 'utf8')
  const files = [...patch.matchAll(/^diff --git a\/(.+?) b\/(.+?)$/gm)].map((m) => m[2])
  assert.equal(new Set(files).size, files.length, 'patch should not duplicate file entries')

  for (const expected of [
    'lib/host/shared/guard/guard.js',
    'lib/host/shared/guard/http.js',
    'lib/host/shared/guard/rebridge.js',
    'lib/host/shared/guard/resource.js',
    'lib/launch-token-bridge.js',
    'lib/rebridge-wiring.js',
  ]) {
    assert.ok(files.includes(expected), `patch should cover ${expected}`)
  }

  assert.match(patch, /function mintHostCookie\(/)
  assert.match(patch, /function withInjectedCookie\(/)
  assert.match(patch, /typeof connection\.authorizeIndex === "function"/)
  assert.match(patch, /accept\.startsWith\("text\/html"\)/)
  assert.doesNotMatch(patch, /ds\.uraid\.eu\.org|168\.110\.113\.60/)
})
