import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { modelsFor } from '../src/scan.js';

test('finds the models that belong to each spec in a folder', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'tla-viewer-models-'));
  try {
    const files = {
      'Bank.tla': '---- MODULE Bank ----\nVARIABLE x\nInit == x = 0\nNext == x\' = x\nSpec == Init /\\ [][Next]_x\nNoOverdraft == x >= 0\n====',
      'Bank.cfg': 'SPECIFICATION Spec\nINVARIANT NoOverdraft',
      'Bank_small.cfg': 'SPECIFICATION Spec',
      'overdraft.cfg': 'SPECIFICATION Spec\nINVARIANT NoOverdraft',
      'Ledger.tla': '---- MODULE Ledger ----\nVARIABLE y\nInit == y = 0\nNext == y\' = y\nSpec == Init /\\ [][Next]_y\n====',
      'Ledger.cfg': 'SPECIFICATION Spec',
      'stray.cfg': 'SPECIFICATION Missing',
    };
    for (const [name, text] of Object.entries(files)) await writeFile(path.join(dir, name), text);
    const names = async m => (await modelsFor(path.join(dir, `${m}.tla`))).map(x => x.name);
    // Its own config first; one named after it; and one whose invariant only Bank defines.
    assert.deepEqual(await names('Bank'), ['Bank', 'Bank_small', 'overdraft']);
    assert.deepEqual(await names('Ledger'), ['Ledger']);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
