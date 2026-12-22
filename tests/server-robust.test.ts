import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-srv-'));
process.env.AC_DATA = dir;
process.env.AC_NO_UPDATE = '1';
const { handler, saveJson } = await import('../server/server.mjs');

test('a malformed address gets an error and the server keeps answering', async () => {
  const srv = http.createServer(handler).listen(0, '127.0.0.1');
  await new Promise((r) => srv.once('listening', r));
  const port = (srv.address() as { port: number }).port;
  const get = (p: string) => new Promise<number>((ok, no) => http.get({ host: '127.0.0.1', port, path: p }, (r) => { r.resume(); ok(r.statusCode!); }).on('error', no));
  assert.equal(await get('/%zz'), 400);
  assert.equal(await get('/api/torrent/stats/%zz'), 400);
  assert.equal(await get('/api/ping'), 200);
  srv.closeAllConnections();
  srv.close();
});

test('saves at the same moment never mix: the newest value ends up on disk', async () => {
  const f = path.join(dir, 'x.json');
  for (let i = 0; i < 30; i++) saveJson(f, { i, pad: 'z'.repeat((30 - i) * 50_000) });
  let last: { i: number } | null = null;
  for (let n = 0; n < 100 && last?.i !== 29; n++) {
    await new Promise((r) => setTimeout(r, 30));
    try { last = JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { assert.equal((e as NodeJS.ErrnoException).code, 'ENOENT'); }
  }
  assert.equal(last?.i, 29);
  fs.rmSync(dir, { recursive: true, force: true });
});
