import assert from 'node:assert/strict';
import test from 'node:test';
import { keyringPackage, validateNativeBinary } from '../package-component.mjs';
test('Outlook target selects exact locked native package and rejects native binaries from another OS/architecture', () => {
  assert.equal(keyringPackage('win32', 'x64'), '@napi-rs/keyring-win32-x64-msvc');
  assert.equal(keyringPackage('darwin', 'arm64'), '@napi-rs/keyring-darwin-arm64');
  assert.throws(() => keyringPackage('linux', 'x64'), /supports/);
  const pe = Buffer.alloc(128); pe.write('MZ'); pe.writeUInt32LE(64, 0x3c); pe.write('PE\0\0', 64); pe.writeUInt16LE(0x8664, 68);
  assert.doesNotThrow(() => validateNativeBinary(pe, 'win32', 'x64'));
  assert.throws(() => validateNativeBinary(pe, 'win32', 'arm64'), /architecture/);
  assert.throws(() => validateNativeBinary(pe, 'darwin', 'arm64'), /architecture/);
  assert.throws(() => validateNativeBinary(Buffer.from('DARWIN'), 'win32', 'x64'), /architecture/);
});
