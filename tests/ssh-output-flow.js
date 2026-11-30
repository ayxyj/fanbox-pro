'use strict';
const assert = require('node:assert/strict');
const { generateKeyPairSync } = require('node:crypto');
const { EventEmitter, once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');
const { Server } = require('ssh2');
const { SSHService } = require('../electron/ssh-service');

const hostname = '127.0.0.1';
const key = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs1', format: 'pem' });
const payload = 'SSH transcript 中文\r\n'.repeat(55000) + 'STDOUT END\r\n';
const peers = new Set();
const server = new Server({ hostKeys: [key] }, peer => {
  peers.add(peer);
  peer.on('error', () => {});
  peer.on('close', () => peers.delete(peer));
  peer.on('authentication', request => request.accept());
  peer.on('ready', () => peer.on('session', accept => {
    const session = accept();
    session.on('pty', accept => accept());
    session.on('shell', accept => {
      const stream = accept();
      stream.once('data', () => stream.write(payload, () => {
        stream.stderr.write('STDERR END\r\n', () => stream.close());
      }));
    });
  }));
});

(async () => {
  server.listen(0, hostname);
  await once(server, 'listening');
  const profile = { host: hostname, port: server.address().port, username: 'fixture', auth: 'password', password: 'fixture' };
  const events = new EventEmitter();
  const ssh = new SSHService({
    store: { get: () => profile, data: { fingerprints: {} }, persist() {} },
    confirm: async () => true,
    emit: (event, value) => events.emit(event, value),
    outputFlowControl: true,
  });
  let generation;
  try {
    for (let attempt = 0; attempt < 2; attempt++) {
      await ssh.connect('terminal', 'fixture', 80, 24);
      const session = ssh.get('terminal');
      const previousGeneration = generation;
      generation = session.outputGeneration;
      assert.notEqual(generation, previousGeneration);
      const data = [];
      const receive = event => data.push(event.data);
      events.on('pty:data', receive);
      const exited = once(events, 'pty:exit', { signal: AbortSignal.timeout(5000) });
      ssh.input('terminal', 'start');
      for (let count = 0; count < 100 && !session.outputPaused; count++) await delay(10);
      assert.ok(session.outputPaused);
      const inFlight = session.outputInFlight;
      assert.ok(inFlight >= 256 * 1024 && inFlight < 288 * 1024);
      ssh.acknowledgeOutput('terminal', inFlight, previousGeneration);
      ssh.acknowledgeOutput('terminal', inFlight + 1, generation);
      assert.equal(session.outputInFlight, inFlight, 'Stale and excessive acknowledgements are ignored');
      await delay(20);
      assert.equal(session.outputInFlight, inFlight, 'No unbounded output is sent while the parser is busy');
      const acknowledge = ({ data }) => ssh.acknowledgeOutput('terminal', data.length, generation);
      events.on('pty:data', acknowledge);
      ssh.acknowledgeOutput('terminal', inFlight, generation);
      await exited;
      events.off('pty:data', receive);
      events.off('pty:data', acknowledge);
      assert.equal(data.join('').replace('STDERR END\r\n', ''), payload, 'Output drained without losing text at channel close');
      assert.ok(data.join('').includes('STDERR END\r\n'));
    }
    const exits = [];
    const trackExit = event => exits.push(event);
    events.on('pty:exit', trackExit);
    const badProfile = { ...profile, port: 1 };
    const origGet = ssh.store.get;
    ssh.store.get = () => badProfile;
    await assert.rejects(ssh.connect('bad', 'fixture', 80, 24));
    ssh.store.get = origGet;
    events.off('pty:exit', trackExit);
    assert.equal(exits.length, 0, 'Failed initial SSH connect must not emit pty:exit');
    console.log('PASS SSH output backpressure, UTF-8 transcript and stderr drain, stale generation on reconnect');
  } finally {
    ssh.disconnect('terminal');
  }
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
}).finally(() => {
  for (const peer of peers) peer.end();
  server.close();
});
