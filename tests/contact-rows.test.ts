import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInThisContext } from 'node:vm';

const source = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
const line = source.split('\n').find(l => l.startsWith('function collectContactRows'));
if (!line) throw new Error('collectContactRows not found in public/app.js');
const collectContactRows: any = runInThisContext(`(${line.replace(/^function collectContactRows/, 'function')})`);

test('drops fully blank rows, keeps valid ones, rejects half-filled rows', () => {
  assert.deepStrictEqual(collectContactRows([{ label: '', phoneNumber: '', isPrimary: false }]), []);
  assert.deepStrictEqual(collectContactRows([{ label: 'Phone Number', phoneNumber: '123', isPrimary: true }]), [{ label: 'Phone Number', phoneNumber: '123', isPrimary: true }]);
  assert.deepStrictEqual(collectContactRows([{ label: 'Phone Number', phoneNumber: '', isPrimary: false }]), []);
  assert.throws(() => collectContactRows([{ label: '', phoneNumber: '123', isPrimary: false }]));
  assert.deepStrictEqual(collectContactRows([
    { label: '  Phone Number  ', phoneNumber: ' 123 ', isPrimary: false },
    { label: '', phoneNumber: '', isPrimary: false },
    { label: 'Office', phoneNumber: '456', isPrimary: true },
  ]), [
    { label: 'Phone Number', phoneNumber: '123', isPrimary: false },
    { label: 'Office', phoneNumber: '456', isPrimary: true },
  ]);
});
