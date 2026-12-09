import StreamParser, { type ParserOptions } from '../../../src/token/stream-parser';
import { FeatureExtAckToken } from '../../../src/token/token';
import WritableTrackingBuffer from '../../../src/tracking-buffer/writable-tracking-buffer';
import { assert } from 'chai';
import Connection from '../../../src/connection';
import { Login7TokenHandler } from '../../../src/token/handler';

const options = { tdsVersion: '7_2', useUTC: false } as ParserOptions;

describe('Feature Ext Parser', () => {
  it('accepts a fragmented USERAGENT acknowledgement without UTF-8 or FedAuth acknowledgements', async function() {
    const data = Buffer.from([0xAE, 0x10, 4, 0, 0, 0, 1, 0, 0, 0, 0xFF]);
    const parser = StreamParser.parseTokens(Array.from(data, (byte) => Buffer.from([byte])), options);
    const result = await parser.next();
    assert.isFalse(result.done);
    const token = result.value;
    assert.instanceOf(token, FeatureExtAckToken);
    assert.deepEqual(token.userAgent, Buffer.from([1, 0, 0, 0]));
    assert.isUndefined(token.fedAuth);
    assert.isUndefined(token.utf8Support);
    assert.isTrue((await parser.next()).done);

    const handler = new Login7TokenHandler(new Connection({ server: 'localhost' }));
    handler.onFeatureExtAck(token);
    assert.isUndefined(handler.loginError);
  });

  it('preserves FedAuth and UTF-8 acknowledgements alongside USERAGENT', async function() {
    const data = Buffer.from([
      0xAE,
      0x10, 4, 0, 0, 0, 1, 0, 0, 0,
      0x02, 0, 0, 0, 0,
      0x0A, 1, 0, 0, 0, 1,
      0xFF
    ]);
    const parser = StreamParser.parseTokens([data], options);
    const { value: token } = await parser.next();
    assert.instanceOf(token, FeatureExtAckToken);
    assert.deepEqual(token.userAgent, Buffer.from([1, 0, 0, 0]));
    assert.deepEqual(token.fedAuth, Buffer.alloc(0));
    assert.isTrue(token.utf8Support);
    assert.isTrue((await parser.next()).done);
  });

  it('still rejects acknowledgements for unknown features', async function() {
    const parser = StreamParser.parseTokens([Buffer.from([0xAE, 0xEE, 0, 0, 0, 0, 0xFF])], options);
    const { value: token } = await parser.next();
    assert.instanceOf(token, FeatureExtAckToken);
    const handler = new Login7TokenHandler(new Connection({ server: 'localhost' }));
    handler.onFeatureExtAck(token);
    assert.strictEqual(handler.loginError?.message, 'Received acknowledgement for unknown feature');
  });

  it('should parse federated authentication token', async function() {
    const buffer = new WritableTrackingBuffer();

    buffer.writeUInt8(0xAE); // FEATUREEXTACK token header

    buffer.writeUInt8(0x01); // SESSIONRECOVERY
    buffer.writeUInt32LE(1);
    buffer.writeBuffer(Buffer.from('a'));

    buffer.writeUInt8(0x02); // FEDAUTH
    buffer.writeUInt32LE(2);
    buffer.writeBuffer(Buffer.from('bc'));

    buffer.writeUInt8(0x03); // made-up feature ext
    buffer.writeUInt32LE(0);
    buffer.writeBuffer(Buffer.from(''));

    buffer.writeUInt8(0xFF); // terminator

    const parser = StreamParser.parseTokens([buffer.data], options);
    const result = await parser.next();
    assert.isFalse(result.done);
    const token = result.value;

    assert.instanceOf(token, FeatureExtAckToken);
    assert.isDefined(token.fedAuth);
    assert.deepEqual(token.fedAuth, Buffer.from('bc'));
    assert.isUndefined(token.utf8Support); // feature ext ack for UTF8_SUPPORT was not received
    assert.isUndefined(token.userAgent);
    assert.isTrue((await parser.next()).done);
  });

  it('should parse UTF-8 support token', async function() {
    const buffer = new WritableTrackingBuffer();

    buffer.writeUInt8(0xAE); // FEATUREEXTACK token header
    buffer.writeUInt8(0x0A); // UTF8_SUPPORT feature id
    buffer.writeUInt32LE(0x00_00_00_01); // datalen
    buffer.writeUInt8(0x01); // supported

    buffer.writeUInt8(0xFF); // TERMINATOR

    const parser = StreamParser.parseTokens([buffer.data], options);
    const result = await parser.next();
    assert.isFalse(result.done);
    const token = result.value;

    assert.instanceOf(token, FeatureExtAckToken);
    assert.strictEqual(token.utf8Support, true); // feature ext ack for UTF8_SUPPORT was positive
    assert.isUndefined(token.fedAuth); // fed auth not ack'd
    assert.isUndefined(token.userAgent);

    assert.isTrue((await parser.next()).done);
  });
});
