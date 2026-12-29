import { assert } from 'chai';
import * as net from 'net';
import { getEventListeners, once } from 'node:events';
import * as sinon from 'sinon';
import type { AccessToken, GetTokenOptions, TokenCredential } from '@azure/core-auth';
import { Connection, ConnectionError, Request, RequestError } from '../../src/tedious';
import IncomingMessageStream from '../../src/incoming-message-stream';
import OutgoingMessageStream from '../../src/outgoing-message-stream';
import Debug from '../../src/debug';
import PreloginPayload from '../../src/prelogin-payload';
import Message from '../../src/message';
import WritableTrackingBuffer from '../../src/tracking-buffer/writable-tracking-buffer';

function buildLoginAckToken(): Buffer {
  const progname = 'Tedious SQL Server';

  const buffer = Buffer.from([
    0xAD, // Type
    0x00, 0x00, // Length
    0x00, // interface number - SQL
    0x74, 0x00, 0x00, 0x04, // TDS version number
    Buffer.byteLength(progname, 'ucs2') / 2, ...Buffer.from(progname, 'ucs2'), // Progname
    0x00, // major
    0x00, // minor
    0x00, 0x00, // buildNum
  ]);

  buffer.writeUInt16LE(buffer.length - 3, 1);

  return buffer;
}

describe('Closing a connection while connecting', function() {
  let server: net.Server;
  let _connections: net.Socket[];

  beforeEach(function(done) {
    _connections = [];
    server = net.createServer((connection) => {
      _connections.push(connection);
    });
    server.listen(0, '127.0.0.1', done);
  });

  afterEach(function(done) {
    _connections.forEach((connection) => {
      connection.destroy();
    });

    server.close(done);
  });

  it('should abort the connection process when `close` is called immediately after `connect`', function(done) {
    // A server that responds to the full login sequence. Without aborting
    // the connection process, the connection will happily continue to log
    // in and end up in the `LoggedIn` state, despite being closed.
    server.on('connection', async (connection) => {
      const debug = new Debug();
      const incomingMessageStream = new IncomingMessageStream(debug);
      const outgoingMessageStream = new OutgoingMessageStream(debug, { packetSize: 4 * 1024 });

      connection.pipe(incomingMessageStream);
      outgoingMessageStream.pipe(connection);

      try {
        const messageIterator = incomingMessageStream[Symbol.asyncIterator]();

        // PRELOGIN
        {
          const { value: message, done } = await messageIterator.next();
          if (done) {
            return;
          }
          assert.strictEqual(message.type, 0x12);

          const chunks: Buffer[] = [];
          for await (const data of message) {
            chunks.push(data);
          }

          const responsePayload = new PreloginPayload({ encrypt: false, version: { major: 1, minor: 2, build: 3, subbuild: 0 } });
          const responseMessage = new Message({ type: 0x12 });
          responseMessage.end(responsePayload.data);
          outgoingMessageStream.write(responseMessage);
        }

        // LOGIN7
        {
          const { value: message, done } = await messageIterator.next();
          if (done) {
            return;
          }
          assert.strictEqual(message.type, 0x10);

          const chunks: Buffer[] = [];
          for await (const data of message) {
            chunks.push(data);
          }

          const responseMessage = new Message({ type: 0x04 });
          responseMessage.end(buildLoginAckToken());
          outgoingMessageStream.write(responseMessage);
        }

        // SQL Batch (Initial SQL)
        {
          const { value: message, done } = await messageIterator.next();
          if (done) {
            return;
          }
          assert.strictEqual(message.type, 0x01);

          const chunks: Buffer[] = [];
          for await (const data of message) {
            chunks.push(data);
          }

          const responseMessage = new Message({ type: 0x04 });
          responseMessage.end();
          outgoingMessageStream.write(responseMessage);
        }
      } catch (err) {
        console.log(err);
      }
    });

    const connection = new Connection({
      server: (server.address() as net.AddressInfo).address,
      options: {
        port: (server.address() as net.AddressInfo).port,
        encrypt: false
      }
    });

    let endCount = 0;
    connection.on('end', () => {
      endCount += 1;
    });

    connection.connect((err) => {
      assert.instanceOf(err, ConnectionError);
      assert.strictEqual(err.code, 'ECLOSE');
      assert.strictEqual(err.message, 'Connection closed before the connection was established.');

      assert.strictEqual(endCount, 1);

      // Ensure no additional `end` event is emitted afterwards.
      setImmediate(() => {
        assert.strictEqual(endCount, 1);

        done();
      });
    });

    connection.close();
  });

  it('should abort the connection process when `close` is called while the connection is being established', function(done) {
    // A server that accepts connections but never responds.
    server.on('connection', () => {
      setImmediate(() => {
        connection.close();
      });
    });

    const connection = new Connection({
      server: (server.address() as net.AddressInfo).address,
      options: {
        port: (server.address() as net.AddressInfo).port,
        encrypt: false,
        connectTimeout: 1000
      }
    });

    let endCount = 0;
    connection.on('end', () => {
      endCount += 1;
    });

    connection.connect((err) => {
      assert.instanceOf(err, ConnectionError);
      assert.strictEqual(err.code, 'ECLOSE');

      assert.strictEqual(endCount, 1);

      // Ensure no additional `end` event is emitted afterwards.
      setImmediate(() => {
        assert.strictEqual(endCount, 1);

        done();
      });
    });
  });
});

describe('Cancelling token acquisition during federated login', function() {
  const scope = 'https://database.windows.net/.default';
  const token: AccessToken = { token: 'test-login-token', expiresOnTimestamp: Date.now() + 60_000 };
  let server: net.Server;
  let sockets: net.Socket[];
  let connections: Connection[];
  let exchanges: Promise<void>[];
  let serverFailure: ReturnType<typeof Promise.withResolvers<never>>;
  let receivedTokens: string[];

  async function serve(socket: net.Socket) {
    const debug = new Debug();
    const incoming = new IncomingMessageStream(debug);
    const outgoing = new OutgoingMessageStream(debug, { packetSize: 4 * 1024 });
    socket.pipe(incoming);
    outgoing.pipe(socket);
    socket.once('close', () => incoming.end());
    const messages = incoming[Symbol.asyncIterator]();

    async function read(type: number): Promise<Buffer | undefined> {
      const { value: message, done } = await messages.next();
      if (done) return;
      assert.strictEqual(message.type, type);
      const chunks: Buffer[] = [];
      for await (const chunk of message) chunks.push(chunk);
      return Buffer.concat(chunks);
    }

    function respond(type: number, data: Buffer) {
      const message = new Message({ type });
      message.end(data);
      outgoing.write(message);
    }

    if (!await read(0x12)) return;
    respond(0x12, new PreloginPayload().data);
    if (!await read(0x10)) return;

    const spn = Buffer.from('https://database.windows.net/', 'ucs2');
    const stsurl = Buffer.from('https://login.microsoftonline.com/test-tenant', 'ucs2');
    const fedauth = new WritableTrackingBuffer();
    fedauth.writeUInt8(0xEE);
    fedauth.writeUInt32LE(22 + spn.length + stsurl.length);
    fedauth.writeUInt32LE(2);
    fedauth.writeUInt8(2);
    fedauth.writeUInt32LE(spn.length);
    fedauth.writeUInt32LE(22);
    fedauth.writeUInt8(1);
    fedauth.writeUInt32LE(stsurl.length);
    fedauth.writeUInt32LE(22 + spn.length);
    fedauth.writeBuffer(spn);
    fedauth.writeBuffer(stsurl);
    respond(0x04, fedauth.data);

    const supplied = await read(0x08);
    if (!supplied) return;
    receivedTokens.push(supplied.subarray(8).toString('ucs2'));
    respond(0x04, buildLoginAckToken());
    if (!await read(0x01)) return;
    respond(0x04, Buffer.alloc(0));
  }

  beforeEach(async function() {
    sockets = [];
    connections = [];
    exchanges = [];
    receivedTokens = [];
    serverFailure = Promise.withResolvers<never>();
    serverFailure.promise.catch(() => {});
    server = net.createServer((socket) => {
      sockets.push(socket);
      const exchange = serve(socket);
      exchanges.push(exchange);
      exchange.catch(serverFailure.reject);
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  });

  afterEach(async function() {
    try {
      for (const connection of connections) connection.close();
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
      await Promise.all(exchanges);
    } finally {
      sinon.restore();
    }
  });

  function start(credential: TokenCredential) {
    const address = server.address() as net.AddressInfo;
    const connection = new Connection({
      server: address.address,
      authentication: { type: 'token-credential', options: { credential } },
      options: { port: address.port, encrypt: false, connectTimeout: 1_000 }
    });
    connections.push(connection);
    const sent = sinon.spy(connection, 'sendFedAuthTokenMessage');
    const callback = sinon.spy();
    const end = sinon.spy();
    const errors: Error[] = [];
    connection.on('end', end);
    connection.on('error', (error) => errors.push(error));
    const ended = once(connection, 'end');
    const opening = new Promise<Error | undefined>((resolve) => {
      connection.connect((error) => {
        callback(error);
        resolve(error);
      });
    });
    return { connection, sent, callback, end, errors, ended, opening: Promise.race([opening, serverFailure.promise]) };
  }

  function pending(cooperative: boolean) {
    const entered = Promise.withResolvers<{ scopes: string | string[], options: GetTokenOptions | undefined }>();
    const delivery = Promise.withResolvers<AccessToken | null>();
    let aborts = 0;
    const credential: TokenCredential = {
      getToken(scopes, options) {
        entered.resolve({ scopes, options });
        if (!cooperative) return delivery.promise;
        const signal = options?.abortSignal;
        if (!(signal instanceof AbortSignal)) return Promise.reject(new Error('Missing login AbortSignal'));
        return new Promise((resolve, reject) => {
          const onAbort = () => {
            signal.removeEventListener('abort', onAbort);
            aborts++;
            reject(signal.reason);
          };
          signal.addEventListener('abort', onAbort);
        });
      }
    };
    const login = start(credential);
    return { ...login, entered, delivery, aborts: () => aborts };
  }

  function nativeSocket(connection: Connection): net.Socket {
    if (!connection.socket) throw new Error('Expected an allocated login socket');
    return connection.socket;
  }

  async function assertClosed(login: ReturnType<typeof start>, code: string, closed: Promise<unknown>) {
    const error = await login.opening;
    assert.instanceOf(error, ConnectionError);
    assert.strictEqual((error as ConnectionError).code, code);
    await Promise.all([login.ended, closed]);
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.strictEqual(login.callback.callCount, 1);
    assert.strictEqual(login.end.callCount, 1);
    assert.strictEqual(login.connection.state, login.connection.STATE.FINAL);
    assert.isTrue(nativeSocket(login.connection).destroyed);
    assert.deepEqual(login.errors, []);
  }

  it('does not invoke the credential when closed before the socket connects', async function() {
    const getToken = sinon.spy(async () => token);
    const login = start({ getToken });
    login.connection.close();
    const error = await login.opening;
    await login.ended;
    assert.instanceOf(error, ConnectionError);
    assert.strictEqual((error as ConnectionError).code, 'ECLOSE');
    assert.strictEqual(getToken.callCount, 0);
    assert.strictEqual(login.callback.callCount, 1);
    assert.strictEqual(login.end.callCount, 1);
  });

  it('does not invoke the credential when closed after FEDAUTHINFO parsing but before acquisition', async function() {
    const getToken = sinon.spy(async () => token);
    const login = start({ getToken });
    const createParser = login.connection.createTokenStreamParser.bind(login.connection);
    sinon.stub(login.connection, 'createTokenStreamParser').callsFake((message, handler) => {
      const parser = createParser(message, handler);
      const emit = parser.emit.bind(parser);
      sinon.stub(parser, 'emit').callsFake((event, ...args) => {
        const emitted = emit(event, ...args);
        // Let parsing complete first, then close before credential acquisition resumes.
        if (event === 'end') queueMicrotask(() => login.connection.close());
        return emitted;
      });
      return parser;
    });
    const error = await login.opening;
    await login.ended;
    assert.instanceOf(error, ConnectionError);
    assert.strictEqual((error as ConnectionError).code, 'ECLOSE');
    assert.strictEqual(getToken.callCount, 0);
    assert.strictEqual(login.sent.callCount, 0);
    assert.strictEqual(login.callback.callCount, 1);
    assert.strictEqual(login.end.callCount, 1);
  });

  it('propagates login socket loss to a cooperative credential', async function() {
    const login = pending(true);
    const { options } = await Promise.race([login.entered.promise, serverFailure.promise]);
    const signal = options?.abortSignal;
    if (!(signal instanceof AbortSignal)) throw new Error('Missing login AbortSignal');
    const closed = once(nativeSocket(login.connection), 'close');
    sockets[0].end();
    await assertClosed(login, 'ESOCKET', closed);
    assert.isTrue(signal.aborted);
    assert.strictEqual(login.aborts(), 1);
    assert.strictEqual(login.sent.callCount, 0);
    assert.isEmpty(getEventListeners(signal, 'abort'));
  });

  for (const action of ['close', 'timeout'] as const) {
    it(`propagates ${action} to a cooperative credential and cleans up the login`, async function() {
      const clock = sinon.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const login = pending(true);
      const { scopes, options } = await Promise.race([login.entered.promise, serverFailure.promise]);
      assert.strictEqual(scopes, scope);
      const signal = options?.abortSignal;
      assert.instanceOf(signal, AbortSignal);
      if (!(signal instanceof AbortSignal)) throw new Error('Missing login AbortSignal');
      assert.isFalse(signal.aborted);
      const closed = once(nativeSocket(login.connection), 'close');
      if (action === 'close') login.connection.close();
      else await clock.tickAsync(1_000);
      await assertClosed(login, action === 'close' ? 'ECLOSE' : 'ETIMEOUT', closed);
      assert.isTrue(signal.aborted);
      assert.strictEqual(login.aborts(), 1);
      assert.strictEqual(login.sent.callCount, 0);
      assert.isEmpty(getEventListeners(signal, 'abort'));
      assert.strictEqual(clock.countTimers(), 0);
    });

    for (const outcome of ['success', 'failure', 'pending'] as const) {
      it(`bounds ${action} for an ignoring credential with ${outcome} after cancellation`, async function() {
        const clock = sinon.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        const login = pending(false);
        await Promise.race([login.entered.promise, serverFailure.promise]);
        const closed = once(nativeSocket(login.connection), 'close');
        if (action === 'close') login.connection.close();
        else await clock.tickAsync(1_000);
        await assertClosed(login, action === 'close' ? 'ECLOSE' : 'ETIMEOUT', closed);
        if (outcome === 'success') login.delivery.resolve(token);
        else if (outcome === 'failure') login.delivery.reject(new Error('late-test-token-secret'));
        await new Promise<void>((resolve) => setImmediate(resolve));
        assert.strictEqual(login.connection.state, login.connection.STATE.FINAL);
        assert.strictEqual(login.sent.callCount, 0);
        assert.strictEqual(login.callback.callCount, 1);
        assert.strictEqual(login.end.callCount, 1);
        assert.deepEqual(login.errors, []);
        assert.deepEqual(receivedTokens, []);
        assert.strictEqual(clock.countTimers(), 0);
      });
    }

    it(`does not send a token when completion wins the promise race but ${action} runs before delivery`, async function() {
      const clock = sinon.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const login = pending(false);
      await Promise.race([login.entered.promise, serverFailure.promise]);
      const closed = once(nativeSocket(login.connection), 'close');
      // Settle the token race first, then abort before its await continuation resumes.
      login.delivery.resolve(token);
      queueMicrotask(() => {
        if (action === 'close') login.connection.close();
        else clock.tick(1_000);
      });
      await assertClosed(login, action === 'close' ? 'ECLOSE' : 'ETIMEOUT', closed);
      assert.strictEqual(login.sent.callCount, 0);
      assert.deepEqual(receivedTokens, []);
      assert.strictEqual(clock.countTimers(), 0);
    });
  }

  it('closes the socket and reports provider rejection once', async function() {
    const failure = new Error('test provider failure');
    const login = pending(false);
    await Promise.race([login.entered.promise, serverFailure.promise]);
    const closed = once(nativeSocket(login.connection), 'close');
    login.delivery.reject(failure);
    const error = await login.opening;
    assert.instanceOf(error, AggregateError);
    if (!(error instanceof AggregateError)) throw new Error('Expected federated authentication failure');
    assert.strictEqual(error.errors[0].code, 'EFEDAUTH');
    assert.strictEqual(error.errors[1], failure);
    await Promise.all([login.ended, closed]);
    assert.isTrue(nativeSocket(login.connection).destroyed);
    assert.strictEqual(login.callback.callCount, 1);
    assert.strictEqual(login.end.callCount, 1);
    assert.strictEqual(login.sent.callCount, 0);
  });

  it('invokes the explicit credential for each fresh login and keeps credentials isolated', async function() {
    let current = 'first-test-token';
    const credential: TokenCredential = {
      async getToken(scopes, options) {
        assert.strictEqual(this, credential);
        assert.strictEqual(scopes, scope);
        assert.instanceOf(options?.abortSignal, AbortSignal);
        assert.isFalse(options!.abortSignal!.aborted);
        return { ...token, token: current };
      }
    };
    const getToken = sinon.spy(credential, 'getToken');
    for (const value of ['first-test-token', 'rotated-test-token', 'isolated-test-token']) {
      current = value;
      const selected = value === 'isolated-test-token' ? { getToken: async () => ({ ...token, token: value }) } : credential;
      const login = start(selected);
      assert.isUndefined(await login.opening);
      const closed = once(nativeSocket(login.connection), 'close');
      login.connection.close();
      await Promise.all([login.ended, closed]);
      assert.strictEqual(login.callback.callCount, 1);
      assert.strictEqual(login.end.callCount, 1);
    }
    assert.strictEqual(getToken.callCount, 2);
    assert.deepEqual(receivedTokens, ['first-test-token', 'rotated-test-token', 'isolated-test-token']);
  });
});

describe('Closing a connection with an active request', function() {
  let server: net.Server;
  let _connections: net.Socket[];

  beforeEach(function(done) {
    _connections = [];
    server = net.createServer((connection) => {
      _connections.push(connection);
    });
    server.listen(0, '127.0.0.1', done);
  });

  afterEach(function(done) {
    _connections.forEach((connection) => {
      connection.destroy();
    });

    server.close(done);
  });

  it('should complete the request with `ECLOSE` exactly once, even when the request callback calls `close` again', function(done) {
    // A server that responds to the full login sequence, but not to any
    // requests made afterwards.
    server.on('connection', async (connection) => {
      const debug = new Debug();
      const incomingMessageStream = new IncomingMessageStream(debug);
      const outgoingMessageStream = new OutgoingMessageStream(debug, { packetSize: 4 * 1024 });

      connection.pipe(incomingMessageStream);
      outgoingMessageStream.pipe(connection);

      try {
        const messageIterator = incomingMessageStream[Symbol.asyncIterator]();

        // PRELOGIN
        {
          const { value: message, done } = await messageIterator.next();
          if (done) {
            return;
          }
          assert.strictEqual(message.type, 0x12);

          const chunks: Buffer[] = [];
          for await (const data of message) {
            chunks.push(data);
          }

          const responsePayload = new PreloginPayload({ encrypt: false, version: { major: 1, minor: 2, build: 3, subbuild: 0 } });
          const responseMessage = new Message({ type: 0x12 });
          responseMessage.end(responsePayload.data);
          outgoingMessageStream.write(responseMessage);
        }

        // LOGIN7
        {
          const { value: message, done } = await messageIterator.next();
          if (done) {
            return;
          }
          assert.strictEqual(message.type, 0x10);

          const chunks: Buffer[] = [];
          for await (const data of message) {
            chunks.push(data);
          }

          const responseMessage = new Message({ type: 0x04 });
          responseMessage.end(buildLoginAckToken());
          outgoingMessageStream.write(responseMessage);
        }

        // SQL Batch (Initial SQL)
        {
          const { value: message, done } = await messageIterator.next();
          if (done) {
            return;
          }
          assert.strictEqual(message.type, 0x01);

          const chunks: Buffer[] = [];
          for await (const data of message) {
            chunks.push(data);
          }

          const responseMessage = new Message({ type: 0x04 });
          responseMessage.end();
          outgoingMessageStream.write(responseMessage);
        }
      } catch (err) {
        console.log(err);
      }
    });

    const connection = new Connection({
      server: (server.address() as net.AddressInfo).address,
      options: {
        port: (server.address() as net.AddressInfo).port,
        encrypt: false
      }
    });

    let endCount = 0;
    connection.on('end', () => {
      endCount += 1;
    });

    connection.connect((err) => {
      assert.isUndefined(err);

      let callCount = 0;
      const request = new Request('select 1', (err) => {
        callCount += 1;

        assert.instanceOf(err, RequestError);
        assert.strictEqual((err as RequestError).code, 'ECLOSE');

        // Calling `close` from a request callback that is invoked as part
        // of the connection cleanup must not re-enter the cleanup logic
        // and complete the request a second time.
        connection.close();
      });

      connection.execSqlBatch(request);
      connection.close();

      setImmediate(() => {
        assert.strictEqual(callCount, 1);
        assert.strictEqual(endCount, 1);

        done();
      });
    });
  });
});
