import { assert } from 'chai';
import * as net from 'net';
import { Connection, ConnectionError } from '../../src/tedious';
import IncomingMessageStream from '../../src/incoming-message-stream';
import OutgoingMessageStream from '../../src/outgoing-message-stream';
import Debug from '../../src/debug';
import PreloginPayload from '../../src/prelogin-payload';
import Message from '../../src/message';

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

/**
 * Builds a final `DONE` token, optionally with the `DONE_ERROR` status bit.
 */
function buildDoneToken(error = false): Buffer {
  const buffer = Buffer.alloc(13);

  let offset = 0;
  offset = buffer.writeUInt8(0xFD, offset); // DONE
  offset = buffer.writeUInt16LE(error ? 0x0002 : 0x0000, offset); // status
  offset = buffer.writeUInt16LE(0x0000, offset); // curCmd
  buffer.writeBigUInt64LE(0n, offset); // rowCount

  return buffer;
}

/**
 * Builds an `ERROR` (0xAA) or `INFO` (0xAB) token.
 */
function buildMessageToken(type: 0xAA | 0xAB, number: number, messageClass: number, message: string): Buffer {
  const messageData = Buffer.from(message, 'ucs2');

  const data = Buffer.alloc(4 + 1 + 1 + 2 + messageData.length + 1 + 1 + 4);

  let offset = 0;
  offset = data.writeUInt32LE(number, offset); // number
  offset = data.writeUInt8(1, offset); // state
  offset = data.writeUInt8(messageClass, offset); // class
  offset = data.writeUInt16LE(message.length, offset); // message length (in characters)
  offset += messageData.copy(data, offset); // message
  offset = data.writeUInt8(0, offset); // server name length
  offset = data.writeUInt8(0, offset); // proc name length
  data.writeUInt32LE(1, offset); // line number (TDS 7.2+)

  const buffer = Buffer.alloc(3 + data.length);
  buffer.writeUInt8(type, 0);
  buffer.writeUInt16LE(data.length, 1); // token length
  data.copy(buffer, 3);

  return buffer;
}

async function drainMessage(message: Message): Promise<void> {
  const iterator = message[Symbol.asyncIterator]();
  while (!(await iterator.next()).done) {
    // Discard the data.
  }
}

/**
 * Serves the prelogin / login exchange and answers the initial SQL batch
 * with `initialSqlResponse`.
 */
function serveLogin(server: net.Server, initialSqlResponse: Buffer, onError: (err: Error) => void) {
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
        const { value: message } = await messageIterator.next();
        assert.strictEqual(message.type, 0x12);

        await drainMessage(message);

        const responsePayload = new PreloginPayload({ encrypt: false, version: { major: 1, minor: 2, build: 3, subbuild: 0 } });
        const responseMessage = new Message({ type: 0x12 });
        responseMessage.end(responsePayload.data);
        outgoingMessageStream.write(responseMessage);
      }

      // LOGIN7
      {
        const { value: message } = await messageIterator.next();
        assert.strictEqual(message.type, 0x10);

        await drainMessage(message);

        const responseMessage = new Message({ type: 0x04 });
        responseMessage.end(Buffer.concat([buildLoginAckToken(), buildDoneToken()]));
        outgoingMessageStream.write(responseMessage);
      }

      // SQL Batch (Initial SQL)
      {
        const { value: message } = await messageIterator.next();
        assert.strictEqual(message.type, 0x01);

        await drainMessage(message);

        const responseMessage = new Message({ type: 0x04 });
        responseMessage.end(initialSqlResponse);
        outgoingMessageStream.write(responseMessage);
      }
    } catch (err: any) {
      onError(err);
    }
  });
}

describe('Initial SQL batch', function() {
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

  function createConnection() {
    return new Connection({
      server: (server.address() as net.AddressInfo).address,
      options: {
        port: (server.address() as net.AddressInfo).port,
        encrypt: false
      }
    });
  }

  it('fails the connection when the server rejects the initial SQL batch', function(done) {
    const serverMessage = 'xact_abort is not supported for SET.';
    serveLogin(server, Buffer.concat([
      buildMessageToken(0xAA, 15869, 16, serverMessage),
      buildDoneToken(true)
    ]), done);

    const connection = createConnection();
    const errorMessages: string[] = [];
    connection.on('errorMessage', (token) => {
      errorMessages.push(token.message);
    });

    connection.connect((err) => {
      assert.instanceOf(err, ConnectionError);
      assert.strictEqual((err as ConnectionError).code, 'EINITIALSQL');
      assert.include(err!.message, serverMessage);

      // The `errorMessage` event is still emitted, as before.
      assert.deepEqual(errorMessages, [serverMessage]);

      connection.close();
      done();
    });
  });

  it('keeps the first error when the server returns several', function(done) {
    serveLogin(server, Buffer.concat([
      buildMessageToken(0xAA, 15869, 16, 'first error'),
      buildMessageToken(0xAA, 15869, 16, 'second error'),
      buildDoneToken(true)
    ]), done);

    const connection = createConnection();
    connection.connect((err) => {
      assert.instanceOf(err, ConnectionError);
      assert.include(err!.message, 'first error');
      assert.notInclude(err!.message, 'second error');

      connection.close();
      done();
    });
  });

  it('connects when the initial SQL batch only returns informational messages', function(done) {
    serveLogin(server, Buffer.concat([
      buildMessageToken(0xAB, 5701, 0, 'Changed database context.'),
      buildDoneToken()
    ]), done);

    const connection = createConnection();
    connection.connect((err) => {
      assert.isUndefined(err);

      connection.close();
      done();
    });
  });
});
