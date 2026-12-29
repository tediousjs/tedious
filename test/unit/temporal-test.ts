import { assert } from 'chai';
import { rejects } from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import sinon from 'sinon';

import { Connection, Request, TYPES, InputError, RequestError } from '../../src/tedious';
import { type DataType, resolveParameter } from '../../src/data-type';
import { type InternalConnectionOptions } from '../../src/connection';
import Parser, { type ParserOptions } from '../../src/token/stream-parser';
import { RowToken, NBCRowToken, ReturnValueToken } from '../../src/token/token';
import { type ColumnMetadata } from '../../src/token/colmetadata-token-parser';
import { readValue, validateValueMetadata } from '../../src/value-parser';
import WritableTrackingBuffer from '../../src/tracking-buffer/writable-tracking-buffer';
import RpcRequestPayload from '../../src/rpcrequest-payload';
import DateTimeN from '../../src/data-types/datetimen';
import { readMetadata } from '../../src/metadata-parser';
import { type Column } from '../../src/token/row-token-parser';
import { BulkLoadPayload } from '../../src/bulk-load-payload';

const options = { tdsVersion: '7_4', useTemporal: true } as InternalConnectionOptions;
const parserOptions = options as ParserOptions;

describe('global Temporal runtime', function() {
  it('uses the caller-provided global implementation without a bundled fallback', function() {
    this.timeout(30000);
    const script = `
      const assert = require('node:assert/strict');
      require('@babel/register')({ extensions: ['.js', '.ts'], plugins: ['istanbul'] });
      Object.defineProperty(globalThis, 'Temporal', { value: undefined, configurable: true, writable: true });
      const tedious = require('./src/tedious');
      const { resolveParameter } = require('./src/data-type');
      const { readValue } = require('./src/value-parser');
      const Writer = require('./src/tracking-buffer/writable-tracking-buffer');
      const options = { tdsVersion: '7_4', useTemporal: true };
      assert.equal(tedious.Temporal, undefined);
      assert.equal(globalThis.Temporal, undefined);
      assert.equal(resolveParameter({ type: tedious.TYPES.Int, name: 'i', value: 42, output: false }, undefined, options).data.value, 42);
      assert.throws(() => resolveParameter({ type: tedious.TYPES.Date, name: 'd', value: null, output: false }, undefined, options), /Temporal is required.*temporal-polyfill\\/global/);
      assert.throws(() => readValue(Buffer.from([3, 0, 0, 0]), 0, { type: tedious.TYPES.Date }, options), /Temporal is required/);
      for (const type of [tedious.TYPES.Date, tedious.TYPES.Time, tedious.TYPES.DateTime2, tedious.TYPES.DateTimeOffset]) {
        assert.equal(readValue(Buffer.from([0]), 0, { type, scale: 7 }, options).value, null);
      }
      for (const dataLength of [4, 8]) {
        assert.equal(readValue(Buffer.from([0]), 0, { type: { name: 'DateTimeN' }, dataLength }, options).value, null);
      }
      import('temporal-polyfill/global').then(() => {
        const { Temporal } = globalThis;
        const dateTime = Temporal.PlainDateTime.from('2024-02-29T12:34:56.1234567');
        const fixtures = [
          [tedious.TYPES.Date, dateTime.toPlainDate()],
          [tedious.TYPES.Time, dateTime.toPlainTime()],
          [tedious.TYPES.DateTime2, dateTime],
          [tedious.TYPES.DateTimeOffset, dateTime.toZonedDateTime('+05:45')],
          [tedious.TYPES.DateTime, dateTime.with({ millisecond: 996, microsecond: 666, nanosecond: 700 })],
          [tedious.TYPES.SmallDateTime, dateTime.with({ second: 0, millisecond: 0, microsecond: 0, nanosecond: 0 })]
        ];
        for (const [type, value] of fixtures) {
          const parameter = resolveParameter({ type, name: 'p', value, output: false }, undefined, options);
          const writer = new Writer();
          type.writeValue(writer, parameter.data, options);
          const fixed = type === tedious.TYPES.DateTime || type === tedious.TYPES.SmallDateTime;
          const decoded = readValue(fixed ? writer.data.subarray(1) : writer.data, 0, { type, scale: parameter.data.scale }, options).value;
          assert.equal(decoded.constructor, value.constructor);
          assert.equal(String(decoded), String(value));
          assert.throws(() => resolveParameter({ type, name: 'p', value: new Date(), output: false }, undefined, options), /globalThis.Temporal/);
        }
      }).catch((error) => { console.error(error); process.exitCode = 1; });
    `;
    // Do not preload test/setup: its polyfill import would invalidate the first-load scenario.
    const result = spawnSync(process.execPath, ['-e', script], {
      cwd: path.resolve(__dirname, '..', '..'), encoding: 'utf8', timeout: 25000
    });
    assert.isUndefined(result.error, result.error?.message);
    assert.strictEqual(result.status, 0, result.stderr);
  });
});

function metadata(type: DataType, scale?: number): ColumnMetadata {
  return {
    type, scale, colName: 'value', userType: 0, flags: 0,
    precision: undefined, dataLength: undefined, collation: undefined, schema: undefined, udtInfo: undefined
  };
}

function encode(type: DataType, value: unknown, scale?: number, config = options): Buffer {
  const resolved = resolveParameter({ name: 'p', type, value, scale, output: false }, undefined, config);
  const buffer = new WritableTrackingBuffer();
  type.writeValue(buffer, resolved.data, config);
  return buffer.data;
}

function variant(type: DataType, wire: Buffer, scale?: number): Buffer {
  const properties = scale === undefined ? Buffer.alloc(0) : Buffer.from([scale]);
  const body = Buffer.concat([Buffer.from([type.id, properties.length]), properties, wire.subarray(1)]);
  const length = Buffer.alloc(4);
  length.writeUInt32LE(body.length);
  return Buffer.concat([length, body]);
}

function offsetWire(epochNanoseconds: bigint, minutes: number, scale: number): Buffer {
  const timeBytes = scale <= 2 ? 3 : scale <= 4 ? 4 : 5;
  const nanosecondsPerDay = 86400000000000n;
  const sinceYearOne = epochNanoseconds + 62135596800000000000n;
  const wire = Buffer.alloc(timeBytes + 6);
  wire[0] = timeBytes + 5;
  wire.writeUIntLE(Number(sinceYearOne % nanosecondsPerDay / (10n ** BigInt(9 - scale))), 1, timeBytes);
  wire.writeUIntLE(Number(sinceYearOne / nanosecondsPerDay), timeBytes + 1, 3);
  wire.writeInt16LE(minutes, timeBytes + 4);
  return wire;
}

function assertOffsetValue(actual: unknown, expected: Temporal.ZonedDateTime) {
  if (!(actual instanceof Temporal.ZonedDateTime)) {
    assert.fail('Expected a Temporal.ZonedDateTime');
  }
  assert.strictEqual(actual.epochNanoseconds, expected.epochNanoseconds);
  assert.strictEqual(actual.offsetNanoseconds, expected.offsetNanoseconds);
  assert.strictEqual(actual.timeZoneId, expected.offset);
}

describe('Temporal sql_variant value metadata', function() {
  const fixtures: { type: DataType, value: unknown, scale?: number }[] = [
    { type: TYPES.Date, value: Temporal.PlainDate.from('0001-01-01') },
    { type: TYPES.DateTime, value: Temporal.PlainDateTime.from('9999-12-31T23:59:59.9966667') },
    { type: TYPES.SmallDateTime, value: Temporal.PlainDateTime.from('2079-06-06T23:59') }
  ];
  for (let scale = 0; scale <= 7; scale++) {
    const dateTime = Temporal.PlainDateTime.from(`2024-02-29T12:34:56${scale ? '.' + '1'.repeat(scale) : ''}`);
    fixtures.push(
      { type: TYPES.Time, value: dateTime.toPlainTime(), scale },
      { type: TYPES.DateTime2, value: dateTime, scale },
      { type: TYPES.DateTimeOffset, value: dateTime.toZonedDateTime('-00:01'), scale }
    );
  }

  it('retains the validated temporal subtype and every declared scale without wrapping the value', function() {
    for (const { type, value, scale } of fixtures) {
      const wire = variant(type, encode(type, value, scale), scale);
      const column = Object.freeze(metadata(TYPES.Variant));
      const result = readValue(wire, 0, column, parserOptions);
      assert.deepEqual(result.variantMetadata, { type, scale });
      assert.strictEqual(String(result.value), String(value));
      assert.strictEqual(result.offset, wire.length);
      assert.notProperty(column, 'variantMetadata');
      assert.notProperty(result.value, 'variantMetadata');
    }
  });

  it('keeps mixed subtypes, scales and nulls isolated across fragmented ROW/NBCROW and named columns', async function() {
    const cases = [
      ...fixtures.slice(0, 3), null,
      ...fixtures.slice(3), { type: TYPES.Int, value: 42, scale: undefined }, null
    ];

    for (const useColumnNames of [true, false]) {
      for (const marker of [0xd1, 0xd2]) {
        const column = Object.freeze({ ...metadata(TYPES.Variant), colName: 'v', dataLength: 8016 });
        const guard = Object.freeze({ ...metadata(TYPES.Int), colName: 'guard' });
        const bytes = Buffer.concat(cases.map((fixture) => Buffer.concat([
          Buffer.from(marker === 0xd1 ? [marker] : [marker, fixture === null ? 1 : 0]),
          ...(fixture === null ? (marker === 0xd1 ? [Buffer.alloc(4)] : []) :
            [variant(fixture.type, encode(fixture.type, fixture.value, fixture.scale), fixture.scale)]),
          Buffer.from([0x78, 0x56, 0x34, 0x12])
        ])));
        const rows: (RowToken | NBCRowToken)[] = [];
        for await (const token of Parser.parseTokens(Array.from(bytes, (byte) => Buffer.from([byte])),
                                                     { ...parserOptions, useColumnNames }, [column, guard])) {
          if (!(token instanceof RowToken) && !(token instanceof NBCRowToken)) {
            assert.fail('Expected a row');
          }
          rows.push(token);
        }
        assert.lengthOf(rows, cases.length);
        for (let i = 0; i < cases.length; i++) {
          const fixture = cases[i];
          const cell: Column = rows[i].columns[useColumnNames ? 'v' : 0];
          assert.strictEqual(rows[i].columns[useColumnNames ? 'guard' : 1].value, 0x12345678);
          assert.strictEqual(cell.metadata.type, TYPES.Variant);
          assert.isUndefined(cell.metadata.scale);
          if (fixture && fixture.type !== TYPES.Int) {
            assert.deepEqual(cell.metadata.variantMetadata, { type: fixture.type, scale: fixture.scale });
            assert.notStrictEqual(cell.metadata, column);
            assert.strictEqual(String(cell.value), String(fixture.value));
          } else {
            assert.strictEqual(cell.metadata, column);
            assert.notProperty(cell.metadata, 'variantMetadata');
            if (fixture === null) {
              assert.isNull(cell.value);
            } else if (fixture.type === TYPES.Int) {
              assert.strictEqual(cell.value, 42);
            }
          }
        }
        assert.notProperty(column, 'variantMetadata');
      }
    }

  });

  it('retains per-value metadata on byte-fragmented output tokens without leaking it to nulls or integers', async function() {
    const cases = [...fixtures, null, { type: TYPES.Int, value: 42, scale: undefined }, null];
    const bytes = Buffer.concat(cases.map((fixture) => {
      const output = new WritableTrackingBuffer();
      output.writeUInt8(0xac);
      output.writeUInt16LE(0);
      output.writeBVarchar('@v', 'ucs2');
      output.writeUInt8(1);
      output.writeUInt32LE(0);
      output.writeUInt16LE(0);
      output.writeUInt8(TYPES.Variant.id);
      output.writeUInt32LE(8016);
      output.writeBuffer(fixture === null ? Buffer.alloc(4) : variant(fixture.type, encode(fixture.type, fixture.value, fixture.scale), fixture.scale));
      return output.data;
    }));

    const tokens: ReturnValueToken[] = [];
    for await (const token of Parser.parseTokens(Array.from(bytes, (byte) => Buffer.from([byte])), { ...parserOptions })) {
      if (!(token instanceof ReturnValueToken)) {
        assert.fail('Expected output token');
      }
      tokens.push(token);
    }
    assert.lengthOf(tokens, cases.length);
    for (let i = 0; i < cases.length; i++) {
      const fixture = cases[i];
      const token = tokens[i];
      assert.strictEqual(token.metadata.type, TYPES.Variant);
      assert.isUndefined(token.metadata.scale);
      assert.strictEqual(token.paramName, 'v');
      if (fixture && fixture.type !== TYPES.Int) {
        assert.deepEqual(token.metadata.variantMetadata, { type: fixture.type, scale: fixture.scale });
        assert.strictEqual(String(token.value), String(fixture.value));
      } else {
        assert.notProperty(token.metadata, 'variantMetadata');
        if (fixture === null) {
          assert.isNull(token.value);
        } else if (fixture.type === TYPES.Int) {
          assert.strictEqual(token.value, 42);
        }
      }
    }

  });

  it('rejects malformed or incomplete variants without publishing provisional metadata', async function() {
    for (const { type, value, scale } of fixtures) {
      const wire = variant(type, encode(type, value, scale), scale);
      const malformed = [Buffer.from(wire), Buffer.from(wire), Buffer.from(wire)];
      malformed[0].writeUInt32LE(1);
      malformed[1][4] = 0xff;
      malformed[2][5] = 0xff;
      const oversized = Buffer.concat([wire, Buffer.from([0])]);
      oversized.writeUInt32LE(wire.readUInt32LE(0) + 1);
      malformed.push(oversized);
      if (scale !== undefined) {
        const invalidScale = Buffer.from(wire);
        invalidScale[6] = 8;
        malformed.push(invalidScale);
      }
      for (const bytes of malformed) {
        const column = Object.freeze(metadata(TYPES.Variant));
        assert.throws(() => readValue(bytes, 0, column, parserOptions), Error);
        assert.notProperty(column, 'variantMetadata');
      }
      await rejects(async () => {
        for await (const token of Parser.parseTokens([Buffer.concat([Buffer.from([0xd1]), wire.subarray(0, -1)])], parserOptions, [metadata(TYPES.Variant)])) {
          assert.fail(`Incomplete variant must not produce a ${token.name}`);
        }
      }, /unexpected end of data/i);
    }
  });
});

describe('date, time, datetime2 and datetimeoffset values', function() {
  for (const [text, days] of [['0001-01-01', 0], ['2024-02-29', 738944], ['9999-12-31', 3652058]] as const) {
    it(`date encodes independent day-count fixture ${text}`, function() {
      const wire = encode(TYPES.Date, Temporal.PlainDate.from(text));
      assert.strictEqual(wire[0], 3);
      assert.strictEqual(wire.readUIntLE(1, 3), days);
      const result = readValue(wire, 0, metadata(TYPES.Date), parserOptions);
      assert.instanceOf(result.value, Temporal.PlainDate);
      assert.strictEqual(String(result.value), text);
      assert.strictEqual(result.offset, wire.length);
      assert.deepEqual(encode(TYPES.Date, result.value), wire);
      assert.strictEqual(String(readValue(variant(TYPES.Date, wire), 0, metadata(TYPES.Variant), parserOptions).value), text);
    });
  }

  for (let scale = 0; scale <= 7; scale++) {
    for (const type of [TYPES.Time, TYPES.DateTime2, TYPES.DateTimeOffset]) {
      it(`${type.name}(${scale}) preserves fractions and boundary wire identity`, function() {
        const fraction = scale ? '.' + '1234567'.slice(0, scale) : '';
        const lastFraction = scale ? '.' + '9'.repeat(scale) : '';
        const timeTexts = ['00:00:00', `12:34:56${fraction}`, `23:59:59${lastFraction}`];
        const units = [0, 45296 * (10 ** scale) + Number('1234567'.slice(0, scale)), 86400 * (10 ** scale) - 1];
        const dates = ['0001-01-01', '2024-02-29', '9999-12-31'];
        const days = [0, 738944, 3652058];
        const timeBytes = scale <= 2 ? 3 : scale <= 4 ? 4 : 5;

        for (let i = 0; i < timeTexts.length; i++) {
          const dateTime = Temporal.PlainDateTime.from(`${dates[i]}T${timeTexts[i]}`);
          const value = type === TYPES.Time ? dateTime.toPlainTime() :
            type === TYPES.DateTimeOffset ? dateTime.toZonedDateTime('+00:00') : dateTime;
          const wire = encode(type, value, scale);
          assert.strictEqual(wire[0], timeBytes + (type === TYPES.Time ? 0 : 3) + (type === TYPES.DateTimeOffset ? 2 : 0));
          assert.strictEqual(wire.readUIntLE(1, timeBytes), units[i]);
          if (type !== TYPES.Time) {
            assert.strictEqual(wire.readUIntLE(1 + timeBytes, 3), days[i]);
          }
          if (type === TYPES.DateTimeOffset) {
            assert.strictEqual(wire.readInt16LE(1 + timeBytes + 3), 0);
          }
          const result = readValue(wire, 0, metadata(type, scale), parserOptions);
          assert.strictEqual(String(result.value), value.toString());
          assert.strictEqual(result.offset, wire.length);
          assert.deepEqual(encode(type, result.value, scale), wire);
          assert.strictEqual(String(readValue(variant(type, wire, scale), 0, metadata(TYPES.Variant), parserOptions).value), value.toString());
        }
      });
    }
  }

  it('defaults modern precision to seven, including nulls, and preserves explicit zero', function() {
    for (const type of [TYPES.Time, TYPES.DateTime2, TYPES.DateTimeOffset]) {
      for (const scale of [undefined, 0, 7]) {
        const request = new Request('SELECT @p', () => {});
        request.addParameter('p', type, null, scale === undefined ? undefined : { scale });
        request.validateParameters(undefined, options);
        assert.strictEqual(request.resolvedParameters[0].data.scale, scale ?? 7);

        const connection = new Connection({ server: 'unused', options: { useTemporal: true } });
        const send = sinon.stub(connection, 'makeRequest');
        try {
          connection.execSql(request);
          assert.isTrue(send.calledOnce);
          const payload = send.firstCall.args[2];
          if (!(payload instanceof RpcRequestPayload)) {
            assert.fail('Expected RPC payload');
          }
          const expectedScale = scale ?? 7;
          assert.strictEqual(payload.parameters.find((parameter) => parameter.name === 'params')!.data.value, `@p ${type.name.toLowerCase()}(${expectedScale})`);
          assert.strictEqual(request.parameters[0].scale, scale, 'resolution must not change caller metadata when a Request is reused');
        } finally {
          connection.close();
        }

        assert.deepEqual(encode(type, null, scale), Buffer.from([0]));
        assert.isNull(readValue(Buffer.from([0]), 0, metadata(type, scale ?? 7), parserOptions).value);
      }
    }
    assert.deepEqual(encode(TYPES.Date, null), Buffer.from([0]));
    assert.isNull(readValue(Buffer.from([0]), 0, metadata(TYPES.Date), parserOptions).value);
  });

  it('treats a null scale as the default for runtime JavaScript callers', function() {
    for (const type of [TYPES.Time, TYPES.DateTime2, TYPES.DateTimeOffset]) {
      const request = new Request('SELECT @p', () => {});
      let value: unknown;
      if (type === TYPES.Time) {
        value = Temporal.PlainTime.from('12:34:56.1234567');
      } else if (type === TYPES.DateTimeOffset) {
        value = Temporal.PlainDateTime.from('2024-02-29T12:34:56.1234567').toZonedDateTime('+05:30');
      } else {
        value = Temporal.PlainDateTime.from('2024-02-29T12:34:56.1234567');
      }
      Reflect.apply(request.addParameter, request, ['p', type, value, { scale: null }]);
      request.validateParameters(undefined, options);
      assert.strictEqual(request.resolvedParameters[0].data.scale, 7);
      assert.strictEqual(request.parameters[0].scale, null, 'resolution must not change caller metadata');
    }
  });

  it('treats undefined as null, like other data types', function() {
    for (const type of [TYPES.Date, TYPES.Time, TYPES.DateTime2, TYPES.DateTimeOffset, TYPES.DateTime, TYPES.SmallDateTime]) {
      assert.isNull(resolveParameter({ type, name: 'p', value: undefined, output: true }, undefined, options).data.value);
      assert.deepEqual(encode(type, undefined), encode(type, null));
    }
  });

  it('rejects incorrect classes, implicit parsing, range and precision loss', function() {
    for (const type of [TYPES.Date, TYPES.Time, TYPES.DateTime2, TYPES.DateTimeOffset]) {
      for (const value of [new Date(), '2023-02-29', { year: 2023, month: 2, day: 29 }, Temporal.Instant.fromEpochMilliseconds(0)]) {
        assert.throws(() => encode(type, value), TypeError);
      }
    }
    assert.throws(() => encode(TYPES.Date, new Temporal.PlainDate(0, 1, 1)), RangeError);
    assert.throws(() => encode(TYPES.Date, new Temporal.PlainDate(10000, 1, 1)), RangeError);
    assert.throws(() => encode(TYPES.DateTime2, new Temporal.PlainDateTime(0, 1, 1)), RangeError);
    assert.throws(() => encode(TYPES.DateTime2, new Temporal.PlainDateTime(10000, 1, 1)), RangeError);
    assert.throws(() => encode(TYPES.Time, Temporal.PlainDate.from('2024-01-01')), TypeError);
    assert.throws(() => encode(TYPES.DateTime2, Temporal.PlainTime.from('12:00')), TypeError);
    for (let scale = 0; scale <= 7; scale++) {
      const fraction = '0'.repeat(scale) + '1';
      assert.throws(() => encode(TYPES.Time, Temporal.PlainTime.from(`12:00:00.${fraction}`), scale), RangeError, 'precision');
      assert.throws(() => encode(TYPES.DateTime2, Temporal.PlainDateTime.from(`2024-01-01T12:00:00.${fraction}`), scale), RangeError, 'precision');
      assert.throws(() => encode(TYPES.DateTimeOffset, Temporal.PlainDateTime.from(`2024-01-01T12:00:00.${fraction}`).toZonedDateTime('+05:30'), scale), RangeError, 'precision');
    }
    for (const scale of [-1, 8, 1.5, NaN, Infinity]) {
      assert.throws(() => encode(TYPES.Time, null, scale), RangeError, 'scale');
      assert.throws(() => encode(TYPES.DateTime2, null, scale), RangeError, 'scale');
      assert.throws(() => encode(TYPES.DateTimeOffset, null, scale), RangeError, 'scale');
    }
  });

  it('preserves independent datetimeoffset UTC-wire fixtures and signed offsets', function() {
    for (const [text, zone, hex] of [
      ['2024-01-01T00:15:00.1234567', '+05:30', '0a877435299d44460b4a01'],
      ['2024-12-31T23:45:00.1234567', '-07:00', '0a8794009438b3470b5cfe'],
      ['2024-01-01T00:15:00.1234567', '+14:00', '0a870030ea5544460b4803'],
      ['2024-12-31T23:45:00.1234567', '-14:00', '0a876c5f4073b3470bb8fc']
    ]) {
      const value = Temporal.PlainDateTime.from(text).toZonedDateTime(zone);
      const wire = encode(TYPES.DateTimeOffset, value, 7);
      assert.strictEqual(wire.toString('hex'), hex);
      const result = readValue(wire, 0, metadata(TYPES.DateTimeOffset, 7), parserOptions).value;
      assert.instanceOf(result, Temporal.ZonedDateTime);
      assert.strictEqual(String(result), value.toString());
      assert.deepEqual(encode(TYPES.DateTimeOffset, result, 7), wire);
      assert.strictEqual(String(readValue(variant(TYPES.DateTimeOffset, wire, 7), 0, metadata(TYPES.Variant), parserOptions).value), value.toString());
    }
  });

  it('preserves signed sub-hour offsets and independent boundary wire units at every scale', function() {
    const first = -62135596800000000000n;
    const end = 253402300800000000000n;
    const midnight = 1704067200000000000n;
    for (const [zone, minutes] of [
      ['-14:00', -840], ['-05:45', -345], ['-00:01', -1], ['+00:00', 0],
      ['+00:01', 1], ['+05:45', 345], ['+14:00', 840]
    ] as const) {
      const shift = BigInt(minutes) * 60000000000n;
      for (let scale = 0; scale <= 7; scale++) {
        const quantum = 10n ** BigInt(9 - scale);
        const min = shift < 0n ? first - shift : first;
        const max = shift > 0n ? end - shift - quantum : end - quantum;
        for (const epoch of [min, min + quantum, max - quantum, max, midnight - quantum, midnight + quantum]) {
          const value = new Temporal.ZonedDateTime(epoch, zone);
          const expected = offsetWire(epoch, minutes, scale);

          assert.deepEqual(encode(TYPES.DateTimeOffset, value, scale, { ...options }), expected);

          const result = readValue(expected, 0, metadata(TYPES.DateTimeOffset, scale), parserOptions);
          assertOffsetValue(result.value, value);
          assert.strictEqual(result.offset, expected.length);
          assert.deepEqual(encode(TYPES.DateTimeOffset, result.value, scale), expected);
          const wrapped = variant(TYPES.DateTimeOffset, expected, scale);
          const variantResult = readValue(wrapped, 0, metadata(TYPES.Variant), parserOptions);
          assertOffsetValue(variantResult.value, value);
          assert.strictEqual(variantResult.offset, wrapped.length);
        }
        for (const epoch of [min - quantum, max + quantum]) {
          assert.throws(() => resolveParameter({
            name: 'p', type: TYPES.DateTimeOffset, value: new Temporal.ZonedDateTime(epoch, zone), scale, output: false
          }, undefined, options), RangeError);
        }
      }
    }
  });

  it('keeps non-temporal sql_variant values and nulls unchanged', function() {
    const wire = Buffer.from([6, 0, 0, 0, TYPES.Int.id, 0, 0x78, 0x56, 0x34, 0x12]);

    const result = readValue(wire, 0, metadata(TYPES.Variant), { ...parserOptions });
    assert.strictEqual(result.value, 0x12345678);
    assert.strictEqual(result.offset, wire.length);
    const empty = readValue(Buffer.alloc(4), 0, metadata(TYPES.Variant), { ...parserOptions });
    assert.isNull(empty.value);
    assert.strictEqual(empty.offset, 4);

  });

  it('transports exact offset values without legacy validation or temporal text coercion', async function() {
    const value = new Temporal.ZonedDateTime(1704067199999999900n, '-00:01');
    const expected = offsetWire(value.epochNanoseconds, -1, 7);
    const sandbox = sinon.createSandbox();
    const forbidden = new Error('Unexpected legacy or temporal text conversion');
    try {
      sandbox.stub(TYPES.DateTimeOffset, 'validate').throws(forbidden);
      sandbox.stub(Date, 'parse').throws(forbidden);
      for (const prototype of [Temporal.ZonedDateTime.prototype, Temporal.PlainDateTime.prototype, Temporal.PlainDate.prototype, Temporal.PlainTime.prototype]) {
        for (const method of ['toString', 'toJSON', 'valueOf'] as const) {
          sandbox.stub(prototype, method).throws(forbidden);
        }
      }
      const request = new Request('SELECT @p', () => {});
      request.addParameter('p', TYPES.DateTimeOffset, value, { scale: 7 });
      request.validateParameters(undefined, options);
      assert.strictEqual(request.parameters[0].value, value);
      assert.strictEqual(request.resolvedParameters[0].data.value, value);
      const chunks: Buffer[] = [];
      for await (const chunk of new RpcRequestPayload('test', request.resolvedParameters, Buffer.alloc(8), options)) {
        chunks.push(chunk);
      }
      assert.deepEqual(Buffer.concat(chunks).subarray(-expected.length), expected);
      assertOffsetValue(readValue(expected, 0, metadata(TYPES.DateTimeOffset, 7), parserOptions).value, value);
      const coercible = { toString() { throw forbidden; }, valueOf() { throw forbidden; } };
      assert.throws(() => encode(TYPES.DateTimeOffset, coercible), TypeError);
    } finally {
      sandbox.restore();
    }
  });

  it('keeps equal instants with different stored offsets distinguishable and normalizes UTC spelling only', function() {
    const utc = Temporal.PlainDateTime.from('2024-01-01T00:00:00.1234567').toZonedDateTime('UTC');
    const east = utc.withTimeZone('+05:30');
    assert.strictEqual(utc.epochNanoseconds, east.epochNanoseconds);
    const first = encode(TYPES.DateTimeOffset, utc);
    const second = encode(TYPES.DateTimeOffset, east);
    assert.deepEqual(first.subarray(0, -2), second.subarray(0, -2));
    assert.notDeepEqual(first, second);
    const decoded = readValue(first, 0, metadata(TYPES.DateTimeOffset, 7), parserOptions).value as Temporal.ZonedDateTime;
    assert.strictEqual(decoded.offset, '+00:00');
    assert.strictEqual(decoded.timeZoneId, '+00:00');
    assert.strictEqual(decoded.epochNanoseconds, utc.epochNanoseconds);
  });

  it('rejects named zones, excessive offsets and local/UTC overflow before parameter execution', function() {
    for (const [text, zone] of [
      ['2024-01-01T00:00', 'Asia/Kolkata'],
      ['2024-01-01T00:00', 'America/Los_Angeles'],
      ['2024-01-01T00:00', '+14:01'],
      ['2024-01-01T00:00', '-14:01'],
      ['0000-12-31T23:59:59', '-14:00'],
      ['+010000-01-01T00:00', '+14:00'],
      ['0001-01-01T00:00', '+14:00'],
      ['9999-12-31T23:59:59', '-14:00']
    ]) {
      const value = Temporal.PlainDateTime.from(text).toZonedDateTime(zone);
      const request = new Request('SELECT @bad', () => {});
      request.addParameter('bad', TYPES.DateTimeOffset, value);
      assert.throws(() => request.validateParameters(undefined, options), RequestError, "'bad'");
    }
    assert.throws(() => encode(TYPES.DateTimeOffset, Temporal.PlainDateTime.from('2024-01-01T00:00')), TypeError);
  });

  it('rejects malformed offset wire lengths, scales, offsets and reconstructed local ranges', function() {
    const type = TYPES.DateTimeOffset;
    const value = Temporal.PlainDateTime.from('2024-01-01T00:00').toZonedDateTime('+00:00');
    for (const minutes of [-32768, -841, 841, 32767]) {
      const wire = encode(type, value);
      wire.writeInt16LE(minutes, wire.length - 2);
      assert.throws(() => readValue(wire, 0, metadata(type, 7), parserOptions), RangeError, 'offset');
    }
    for (const [text, minutes] of [['0001-01-01T00:00', -840], ['9999-12-31T23:59:59.9999999', 840]] as const) {
      const wire = encode(type, Temporal.PlainDateTime.from(text).toZonedDateTime('+00:00'));
      wire.writeInt16LE(minutes, wire.length - 2);
      assert.throws(() => readValue(wire, 0, metadata(type, 7), parserOptions), RangeError, 'date');
    }
    const wire = encode(type, value);
    wire[0]--;
    assert.throws(() => readValue(wire, 0, metadata(type, 7), parserOptions), RangeError, 'length');
    const invalidTime = encode(type, value);
    invalidTime.writeUIntLE(864000000000, 1, 5);
    assert.throws(() => readValue(invalidTime, 0, metadata(type, 7), parserOptions), RangeError, 'time');
    const invalidDate = encode(type, value);
    invalidDate.writeUIntLE(3652059, 6, 3);
    assert.throws(() => readValue(invalidDate, 0, metadata(type, 7), parserOptions), RangeError, 'day');
    for (const scale of [undefined, -1, 8]) {
      assert.throws(() => readValue(Buffer.from([0]), 0, metadata(type, scale), parserOptions), RangeError, 'scale');
    }
    const badVariant = variant(type, encode(type, value), 7);
    badVariant[5] = 0;
    assert.throws(() => readValue(badVariant, 0, metadata(TYPES.Variant), parserOptions), Error, 'sql_variant');
  });

  it('uses the ISO calendar day rather than non-ISO calendar labels', function() {
    const iso = Temporal.PlainDate.from('2024-02-29');
    const nonIso = iso.withCalendar('hebrew');
    assert.deepEqual(encode(TYPES.Date, nonIso), encode(TYPES.Date, iso));
    const offset = Temporal.PlainDateTime.from('9999-12-31T23:59:59.9999999').toZonedDateTime('+00:00');
    assert.deepEqual(encode(TYPES.DateTimeOffset, offset.withCalendar('hebrew')), encode(TYPES.DateTimeOffset, offset));
  });

  it('rejects impossible wire lengths, scales, calendar ranges and times rather than constraining them', function() {
    for (const scale of [-1, 8, 1.5, NaN, undefined]) {
      assert.throws(() => readValue(Buffer.from([0]), 0, metadata(TYPES.Time, scale), parserOptions), RangeError);
    }
    for (const [type, wire, scale] of [
      [TYPES.Date, Buffer.from([2, 0, 0]), undefined],
      [TYPES.Time, Buffer.from([4, 0, 0, 0, 0]), 0],
      [TYPES.DateTime2, Buffer.from([7, 0, 0, 0, 0, 0, 0, 0]), 7]
    ] as const) {
      assert.throws(() => readValue(wire, 0, metadata(type, scale), parserOptions), RangeError, 'length');
    }
    const date = Buffer.alloc(4);
    date[0] = 3;
    date.writeUIntLE(3652059, 1, 3);
    assert.throws(() => readValue(date, 0, metadata(TYPES.Date), parserOptions), RangeError, 'day');
    const time = Buffer.alloc(6);
    time[0] = 5;
    time.writeUIntLE(864000000000, 1, 5);
    assert.throws(() => readValue(time, 0, metadata(TYPES.Time, 7), parserOptions), RangeError, 'time');
    const badVariant = variant(TYPES.Date, encode(TYPES.Date, Temporal.PlainDate.from('2024-01-01')));
    badVariant[5] = 1;
    assert.throws(() => readValue(badVariant, 0, metadata(TYPES.Variant), parserOptions), Error, 'sql_variant');
  });

  it('decodes row, NBC row and output tokens split at every byte', async function() {
    for (const type of [TYPES.DateTime2, TYPES.DateTimeOffset]) {
      const dateTime = Temporal.PlainDateTime.from('2024-02-29T12:34:56.7891011');
      const value = type === TYPES.DateTimeOffset ? dateTime.toZonedDateTime('+05:30') : dateTime;
      const wire = encode(type, value, 7);
      for (const tokenType of [0xd1, 0xd2]) {
        const data = Buffer.concat([Buffer.from(tokenType === 0xd1 ? [tokenType] : [tokenType, 0]), wire]);
        const tokens = [];
        for await (const token of Parser.parseTokens(Array.from(data, (byte) => Buffer.from([byte])), parserOptions, [metadata(type, 7)])) {
          tokens.push(token);
        }
        assert.lengthOf(tokens, 1);
        const token = tokens[0];
        if (!(token instanceof RowToken) && !(token instanceof NBCRowToken)) {
          assert.fail('Expected a row token');
        }
        assert.strictEqual(String(token.columns[0].value), value.toString());
      }

      const output = new WritableTrackingBuffer();
      output.writeUInt8(0xac);
      output.writeUInt16LE(0);
      output.writeBVarchar('@p', 'ucs2');
      output.writeUInt8(1);
      output.writeUInt32LE(0);
      output.writeUInt16LE(0);
      type.writeTypeInfo(output, { value, scale: 7 }, options);
      output.writeBuffer(wire);
      const tokens = [];
      for await (const token of Parser.parseTokens(Array.from(output.data, (byte) => Buffer.from([byte])), parserOptions)) {
        tokens.push(token);
      }
      assert.lengthOf(tokens, 1);
      const token = tokens[0];
      if (!(token instanceof ReturnValueToken)) {
        assert.fail('Expected an output token');
      }
      assert.strictEqual(token.paramName, 'p');
      assert.strictEqual(String(token.value), value.toString());
      assert.strictEqual(token.metadata.scale, 7);
    }
  });

  it('keeps mixed null offset rows aligned when ROW and NBCROW tokens arrive byte-by-byte', async function() {
    for (let scale = 0; scale <= 7; scale++) {
      const quantum = 10n ** BigInt(9 - scale);
      const first = new Temporal.ZonedDateTime(1704067200000000000n - quantum, '-00:01');
      const last = new Temporal.ZonedDateTime(1704067200000000000n + quantum, '+05:45');
      for (const tokenType of [0xd1, 0xd2]) {
        const row = Buffer.concat([
          Buffer.from(tokenType === 0xd1 ? [tokenType] : [tokenType, 2]),
          offsetWire(first.epochNanoseconds, -1, scale),
          ...(tokenType === 0xd1 ? [Buffer.from([0])] : []),
          offsetWire(last.epochNanoseconds, 345, scale),
          Buffer.from([0x78, 0x56, 0x34, 0x12])
        ]);
        const columns = [
          metadata(TYPES.DateTimeOffset, scale), metadata(TYPES.DateTimeOffset, scale),
          metadata(TYPES.DateTimeOffset, scale), metadata(TYPES.Int)
        ];
        const tokens = [];
        for await (const token of Parser.parseTokens(Array.from(row, (byte) => Buffer.from([byte])), parserOptions, columns)) {
          tokens.push(token);
        }
        assert.lengthOf(tokens, 1);
        const token = tokens[0];
        if (!(token instanceof RowToken) && !(token instanceof NBCRowToken)) {
          assert.fail('Expected a row token');
        }
        assert.lengthOf(token.columns, 4);
        assertOffsetValue(token.columns[0].value, first);
        assert.isNull(token.columns[1].value);
        assertOffsetValue(token.columns[2].value, last);
        assert.strictEqual(token.columns[3].value, 0x12345678);
      }
    }
  });

  it('rejects invalid temporal metadata equally for normal and bitmap null rows', async function() {
    const invalidColumns = [
      ...[TYPES.Time, TYPES.DateTime2, TYPES.DateTimeOffset].flatMap((type) =>
        [-1, 8, 1.5, NaN, undefined].map((scale) => metadata(type, scale))),
      ...[0, 3, 7, 9, undefined].map((dataLength) => ({ ...metadata(DateTimeN), dataLength }))
    ];
    for (const column of invalidColumns) {
      for (const bytes of [Buffer.from([0xd1, 0]), Buffer.from([0xd2, 1])]) {
        await rejects(async () => {
          for await (const token of Parser.parseTokens(Array.from(bytes, (byte) => Buffer.from([byte])), parserOptions, [column])) {
            assert.fail(`Invalid metadata must not produce a ${token.name} token`);
          }
        }, RangeError);
      }
    }
  });


  it('rejects an invalid parameter before starting the request or consuming an earlier streamed value', async function() {
    const connection = new Connection({ server: 'unused', options: { useTemporal: true } });
    const makeRequest = sinon.spy(connection, 'makeRequest');
    let pulled = false;
    const source = { async *[Symbol.asyncIterator]() { pulled = true; yield 'unused'; } };
    try {
      await new Promise<void>((resolve, reject) => {
        const request = new Request('SELECT @bad', (error) => {
          try {
            assert.instanceOf(error, RequestError);
            assert.strictEqual(error?.code, 'EPARAM');
            assert.instanceOf(error?.cause, RangeError);
            assert.include(error!.message, 'bad');
            assert.isFalse(pulled);
            assert.isFalse(makeRequest.called);
            resolve();
          } catch (error) {
            reject(error);
          }
        });
        request.addParameter('large', TYPES.NVarChar, source);
        request.addParameter('bad', TYPES.Time, Temporal.PlainTime.from('12:00:00.0000001'), { scale: 6 });
        connection.execSql(request);
      });
    } finally {
      connection.close();
    }
  });

  it('prepares metadata without a value and uses scale seven for a null placeholder', function() {
    const connection = new Connection({ server: 'unused', options: { useTemporal: true } });
    const makeRequest = sinon.stub(connection, 'makeRequest');
    try {
      const request = new Request('SELECT @p', () => {});
      request.addParameter('p', TYPES.DateTime2);
      connection.prepare(request);
      assert.isTrue(makeRequest.calledOnce);
      const payload = makeRequest.firstCall.args[2];
      if (!(payload instanceof RpcRequestPayload)) {
        assert.fail('Expected RPC payload');
      }
      assert.strictEqual(payload.parameters.find((parameter) => parameter.name === 'params')!.data.value, '@p datetime2(7)');
      assert.isUndefined(request.parameters[0].value);
    } finally {
      connection.close();
    }
  });

  it('refuses invalid prepare metadata and invalid execution values before sending either RPC', async function() {
    for (const prepare of [true, false]) {
      const connection = new Connection({ server: 'unused', options: { useTemporal: true } });
      const makeRequest = sinon.spy(connection, 'makeRequest');
      try {
        await new Promise<void>((resolve, reject) => {
          const onFailure = (error?: Error | null) => {
            try {
              assert.instanceOf(error, InputError);
              assert.include(error!.message, "'bad'");
              assert.instanceOf(error!.cause, prepare ? RangeError : TypeError);
              assert.isFalse(makeRequest.called);
              resolve();
            } catch (error) {
              reject(error);
            }
          };
          const request = new Request('SELECT @bad', onFailure);
          request.once('error', onFailure);
          request.addParameter('bad', TYPES.Time, undefined, prepare ? { scale: 8 } : undefined);
          if (prepare) {
            connection.prepare(request);
          } else {
            request.handle = 1;
            connection.execute(request, { bad: '12:00' });
          }
        });
      } finally {
        connection.close();
      }
    }
  });

  it('does not complete or alter an in-flight execution when a second execute has an invalid Temporal value', async function() {
    const connection = new Connection({ server: 'unused', options: { useTemporal: true } });
    const send = sinon.spy(connection, 'makeRequest');
    const callback = sinon.spy();
    const completed = sinon.spy();
    const request = new Request('SELECT @p', callback);
    request.addParameter('p', TYPES.Time);
    request.handle = 1;
    request.on('requestCompleted', completed);
    const originalError = new RequestError('active execution failed', 'EREQUEST');

    try {
      connection.request = request;
      request.error = originalError;
      request.cancel();

      connection.execute(request, { p: '12:00' });
      await new Promise<void>((resolve) => setImmediate(resolve));

      assert.isTrue(callback.calledOnce);
      assert.instanceOf(callback.firstCall.args[0], InputError);
      assert.instanceOf(callback.firstCall.args[0].cause, TypeError);
      assert.isFalse(completed.called);
      assert.isFalse(send.called);
      assert.strictEqual(connection.request, request);
      assert.strictEqual(request.error, originalError);
      assert.isTrue(request.canceled);

      connection.request = undefined;
      request.callback(request.error);
      assert.isTrue(callback.calledTwice);
      assert.strictEqual(callback.secondCall.args[0], originalError);
      assert.isTrue(completed.calledOnce);
      assert.isFalse(request.canceled);
    } finally {
      connection.close();
    }
  });

  it('rejects temporal inputs on every pre-7.3A protocol before ordinary, prepared or procedure dispatch', async function() {
    const dateTime = Temporal.PlainDateTime.from('2024-02-29T12:34:56');
    const cases = [
      [TYPES.Date, dateTime.toPlainDate()], [TYPES.Time, dateTime.toPlainTime()],
      [TYPES.DateTime2, dateTime], [TYPES.DateTimeOffset, dateTime.toZonedDateTime('+05:30')],
      [TYPES.DateTime, dateTime], [TYPES.SmallDateTime, dateTime]
    ] as const;
    for (const tdsVersion of ['7_1', '7_2']) {
      const connection = new Connection({ server: 'unused', options: { tdsVersion, useTemporal: true } });
      const makeRequest = sinon.spy(connection, 'makeRequest');
      try {
        for (const [type, input] of cases) {
          for (const value of [null, input]) {
            assert.throws(() => encode(type, value, undefined, { ...options, tdsVersion }), TypeError, 'TDS 7.3.A');
            for (const method of ['execSql', 'prepare', 'execute', 'callProcedure'] as const) {
              let failure: Error | null | undefined;
              let errors = 0;
              let callbacks = 0;
              const request = new Request('SELECT @p', (error) => { failure = error; callbacks++; });
              request.on('error', (error) => { failure = error; errors++; });
              request.addParameter('p', type, value);
              if (method === 'execute') {
                connection.execute(request, { p: value });
              } else {
                connection[method](request);
              }
              await new Promise<void>((resolve) => setImmediate(resolve));
              assert.instanceOf(failure, method === 'prepare' || method === 'execute' ? InputError : RequestError);
              assert.instanceOf(failure?.cause, TypeError);
              assert.include((failure?.cause as Error).message, 'TDS 7.3.A');
              assert.include(failure!.message, "'p'");
              assert.strictEqual(errors, 0);
              assert.strictEqual(callbacks, 1);
              assert.isFalse(makeRequest.called);
              assert.isUndefined(request.connection);
            }
          }
        }
      } finally {
        connection.close();
      }
    }
  });

  it('refuses encrypted temporal parameters and protocols before TDS 7.3.A', function() {
    assert.throws(() => resolveParameter({
      name: 'encrypted', type: TYPES.Date, value: null, output: false, forceEncrypt: true
    }, undefined, options), TypeError, 'Encrypted');
    assert.throws(() => encode(TYPES.Date, null, undefined, { ...options, tdsVersion: '7_2' }), TypeError, 'TDS');
  });

  describe('table-valued parameter and bulk load columns', function() {
    const dateTime = Temporal.PlainDateTime.from('2024-02-29T12:34:56.1234567');
    // Each column with a value and the scale it is expected to be written with.
    const fixtures: [DataType, number | undefined, unknown, number | undefined][] = [
      [TYPES.Date, undefined, dateTime.toPlainDate(), undefined],
      [TYPES.Time, undefined, dateTime.toPlainTime(), 7],
      [TYPES.DateTime2, 3, Temporal.PlainDateTime.from('2024-02-29T12:34:56.123'), 3],
      [TYPES.DateTimeOffset, undefined, dateTime.toZonedDateTime('+05:45'), 7],
      [TYPES.DateTime, undefined, dateTime, undefined],
      [TYPES.SmallDateTime, undefined, dateTime, undefined]
    ];
    const columns = () => fixtures.map(([type, scale], i) => ({ name: `c${i}`, type, scale }));
    const cells = (values: unknown[]) => Buffer.concat(fixtures.map(([type], i) => encode(type, values[i], fixtures[i][3])));
    const values = fixtures.map(([, , value]) => value);
    const nulls = fixtures.map(() => null);

    async function writeTvp(value: unknown) {
      const resolved = resolveParameter({ name: 't', type: TYPES.TVP, value, output: false }, undefined, options);
      const buffer = new WritableTrackingBuffer();
      const writing = TYPES.TVP.writeValue(buffer, resolved.data, options) as AsyncGenerator<void>;
      while (!(await writing.next()).done) { /* drain */ }
      return { resolved, data: buffer.data };
    }

    async function bulkPayload(rows: unknown[][]) {
      const connection = new Connection({ server: 'unused', options: { useTemporal: true } });
      try {
        const bulk = connection.newBulkLoad('#t', () => {});
        for (const column of columns()) {
          bulk.addColumn(column.name, column.type, column.scale === undefined ? { nullable: true } : { scale: column.scale, nullable: true });
        }
        const chunks: Buffer[] = [];
        for await (const chunk of new BulkLoadPayload(bulk, rows)) {
          chunks.push(chunk);
        }
        return { bulk, data: Buffer.concat(chunks) };
      } finally {
        connection.close();
      }
    }

    it('writes TVP cells with the parameter encoding and the parameter default scale', async function() {
      const table = { name: 'T', columns: columns(), rows: [values, nulls] };
      const { resolved, data } = await writeTvp(table);

      const expectedRows = Buffer.concat([Buffer.from([0x01]), cells(values), Buffer.from([0x01]), cells(nulls), Buffer.from([0x00])]);
      assert.deepEqual(data.subarray(data.length - expectedRows.length), expectedRows);
      assert.strictEqual(resolved.data.value, table);
      assert.deepEqual(table.columns.map((column) => column.scale), fixtures.map(([, scale]) => scale), 'the caller columns are not modified');
    });

    it('writes temporal TVP values from an async iterable with the same encoding', async function() {
      let consumed = 0;
      const table = {
        name: 'AsyncTable',
        columns: columns(),
        rows: {
          async *[Symbol.asyncIterator]() {
            consumed++;
            yield values;
            consumed++;
            yield nulls;
          }
        }
      };
      const { data } = await writeTvp(table);
      const expectedRows = Buffer.concat([Buffer.from([0x01]), cells(values), Buffer.from([0x01]), cells(nulls), Buffer.from([0x00])]);

      assert.strictEqual(consumed, 2);
      assert.deepEqual(data.subarray(data.length - expectedRows.length), expectedRows);
    });

    it('writes mixed TVPs with inherited table and column fields', async function() {
      const time = Temporal.PlainTime.from('12:34:56.1234567');
      const temporalColumn = new class {
        get name() { return 't'; }
        get type() { return TYPES.Time; }
      }();
      const integerColumn = { name: 'id', type: TYPES.Int };
      const table = new class {
        columns = [temporalColumn, integerColumn];
        get name() { return 'MixedTable'; }
        get schema() { return 'dbo'; }
        get rows() { return [[time, '7']]; }
      }();
      const expected = { name: table.name, schema: table.schema, columns: [{ name: 't', type: TYPES.Time, scale: 7 }, integerColumn], rows: [[time, 7]] };
      const { resolved, data } = await writeTvp(table);
      const actualTypeInfo = new WritableTrackingBuffer();
      const expectedTypeInfo = new WritableTrackingBuffer();
      TYPES.TVP.writeTypeInfo(actualTypeInfo, resolved.data, options);
      TYPES.TVP.writeTypeInfo(expectedTypeInfo, { value: expected }, options);

      assert.deepEqual(actualTypeInfo.data, expectedTypeInfo.data);
      assert.deepEqual(data, (await writeTvp(expected)).data);
      assert.isFalse('scale' in temporalColumn);
      assert.isFalse('scale' in integerColumn);
    });

    it('resolves current TVP rows and scales each time a request is validated', async function() {
      const request = new Request('SELECT * FROM @items', () => {});
      const column = { name: 't', type: TYPES.Time, scale: 7 };
      const table = { name: 'TimeTable', columns: [column], rows: [[Temporal.PlainTime.from('12:34:56.1234567')]] };
      request.addParameter('items', TYPES.TVP, table);
      request.validateParameters(undefined, options);

      const next = Temporal.PlainTime.from('01:02:03');
      table.rows = [[next]];
      column.scale = 0;
      request.validateParameters(undefined, options);
      const buffer = new WritableTrackingBuffer();
      const writing = TYPES.TVP.writeValue(buffer, request.resolvedParameters[0].data, options) as AsyncGenerator<void>;
      while (!(await writing.next()).done) { /* drain */ }

      const expectedRow = Buffer.concat([Buffer.from([0x01]), encode(TYPES.Time, next, 0), Buffer.from([0x00])]);
      assert.deepEqual(buffer.data.subarray(buffer.data.length - expectedRow.length), expectedRow);
      assert.strictEqual(request.parameters[0].value, table);
    });

    it('rejects invalid TVP column scales before reading rows, and invalid cells with the column and row', async function() {
      let pulled = false;
      const rows = { async *[Symbol.asyncIterator]() { pulled = true; yield [null]; } };
      assert.throws(() => resolveParameter({
        name: 't', type: TYPES.TVP, output: false, value: { name: 'T', columns: [{ name: 'd', type: TYPES.DateTime2, scale: 8 }], rows }
      }, undefined, options), RangeError, 'scale');
      assert.isFalse(pulled);
      assert.throws(() => resolveParameter({
        name: 't', type: TYPES.TVP, output: false, value: { name: 'T', columns: [{ name: 'd', type: TYPES.Date }], rows }
      }, undefined, { ...options, tdsVersion: '7_2' }), TypeError, 'TDS 7.3.A');
      assert.isFalse(pulled);

      for (const [type, value, message] of [
        [TYPES.Date, new Date(), 'globalThis.Temporal'],
        [TYPES.DateTime2, dateTime, 'fractional precision'],
        [TYPES.DateTime, dateTime.toPlainDate(), 'globalThis.Temporal']
      ] as const) {
        const error = await writeTvp({ name: 'T', columns: [{ name: 'd', type, scale: type === TYPES.DateTime2 ? 3 : undefined }], rows: [[null], [value]] }).then(() => undefined, (e) => e);
        assert.instanceOf(error, InputError, type.name);
        assert.include(error.message, "column 'd'");
        assert.include(error.message, 'row index 1');
        assert.include((error.cause as Error).message, message);
      }
    });

    it('writes bulk load cells with the parameter encoding and the parameter default scale', async function() {
      const { bulk, data } = await bulkPayload([values, nulls]);

      assert.deepEqual(bulk.columns.map((column) => column.scale), fixtures.map(([, , , scale]) => scale));
      assert.include(bulk.getBulkInsertSql(), '[c1] time(7), [c2] datetime2(3), [c3] datetimeoffset(7)');
      assert.deepEqual(data, Buffer.concat([
        bulk.getColMetaData(),
        Buffer.from([0xD1]), cells(values),
        Buffer.from([0xD1]), cells(nulls),
        bulk.createDoneToken()
      ]));
    });

    it('serializes Temporal values from bulk-load object rows using objName', async function() {
      const connection = new Connection({ server: 'unused', options: { useTemporal: true } });
      try {
        const bulk = connection.newBulkLoad('#t', () => {});
        const value = Temporal.PlainDateTime.from('2024-02-29T12:34:56.123');
        bulk.addColumn('created_at', TYPES.DateTime2, { scale: 3, objName: 'createdAt', nullable: true });

        const chunks: Buffer[] = [];
        for await (const chunk of new BulkLoadPayload(bulk, [{ createdAt: value }])) {
          chunks.push(chunk);
        }

        assert.deepEqual(Buffer.concat(chunks), Buffer.concat([
          bulk.getColMetaData(),
          Buffer.from([0xD1]),
          encode(TYPES.DateTime2, value, 3),
          bulk.createDoneToken()
        ]));
      } finally {
        connection.close();
      }
    });

    it('rejects invalid bulk load column scales when added, and invalid cells with the column and row', async function() {
      const connection = new Connection({ server: 'unused', options: { useTemporal: true } });
      try {
        const bulk = connection.newBulkLoad('#t', () => {});
        assert.throws(() => bulk.addColumn('d', TYPES.Time, { scale: 8, nullable: true }), RangeError, 'scale');
        assert.isEmpty(bulk.columns);

        bulk.addColumn('d', TYPES.Date, { nullable: true });
        assert.isUndefined(connection.checkTemporalSupport(bulk.columns));
        assert.isUndefined(connection.checkTemporalSupport([{ type: TYPES.Int }]));
        connection.config.options.tdsVersion = '7_2';
        connection.state = connection.STATE.LOGGED_IN;
        const send = sinon.stub(connection, 'makeRequest');
        const unsupported = await new Promise<Error | null | undefined>((resolve) => {
          const legacy = connection.newBulkLoad('#t', resolve);
          legacy.addColumn('d', TYPES.Date, { nullable: true });
          connection.execBulkLoad(legacy, [[null]]);
        });
        assert.instanceOf(unsupported, InputError);
        assert.include((unsupported!.cause as Error).message, 'TDS 7.3.A');
        assert.isFalse(send.called);
      } finally {
        connection.close();
      }

      const error = await bulkPayload([nulls, [new Date(), ...values.slice(1)]]).then(() => undefined, (e) => e);
      assert.instanceOf(error, InputError);
      assert.include(error.message, "Column 'c0'");
      assert.include(error.message, 'row index 1');
      assert.include((error.cause as Error).message, 'globalThis.Temporal');
    });
  });


  for (const tz of ['UTC', 'Asia/Kolkata', 'America/Los_Angeles']) {
    it(`is timezone independent in a separate ${tz} process, including DST gaps and overlaps`, function() {
      this.timeout(65000);
      const script = `
        const assert = require('node:assert/strict');
        const before = globalThis.Temporal;
        const { Temporal } = globalThis;
        const { TYPES, resolveParameter } = require('./src/data-type');
        assert.strictEqual(globalThis.Temporal, before);
        const { readValue } = require('./src/value-parser');
        const Writer = require('./src/tracking-buffer/writable-tracking-buffer');
        const values = ['2024-03-10T02:30:00.1234567', '2024-11-03T01:30:00.7654321'];
        const result = [];
        {
          for (const text of values) {
            const options = { tdsVersion: '7_4', useTemporal: true };
            const parameter = resolveParameter({ name: 'p', type: TYPES.DateTime2, value: Temporal.PlainDateTime.from(text), scale: 7, output: false }, undefined, options);
            const writer = new Writer();
            TYPES.DateTime2.writeValue(writer, parameter.data, options);
            const decoded = readValue(writer.data, 0, { type: TYPES.DateTime2, scale: 7 }, options).value;
            result.push([decoded.toString(), writer.data.toString('hex')]);
          }
        }
        const legacy = [];
        {
          for (const type of [TYPES.DateTime, TYPES.SmallDateTime]) {
            for (const text of ['2024-03-10T02:30:45.000000001', '2024-11-03T01:30:29.998333334']) {
              const options = { tdsVersion: '7_4', useTemporal: true };
              const parameter = resolveParameter({ name: 'p', type, value: Temporal.PlainDateTime.from(text), output: false }, undefined, options);
              const writer = new Writer();
              type.writeValue(writer, parameter.data, options);
              const decoded = readValue(writer.data.subarray(1), 0, { type }, options).value;
              legacy.push([decoded.toString(), writer.data.toString('hex')]);
            }
          }
        }
        for (const zone of ['UTC', '+05:30', '-07:00', '+14:00', '-14:00']) {
          for (let scale = 0; scale <= 7; scale++) {
            const text = '2024-03-10T02:30:00' + (scale ? '.' + '1234567'.slice(0, scale) : '');
            const value = Temporal.PlainDateTime.from(text).toZonedDateTime(zone);
            {
              const options = { tdsVersion: '7_4', useTemporal: true };
              const parameter = resolveParameter({ name: 'p', type: TYPES.DateTimeOffset, value, scale, output: false }, undefined, options);
              const writer = new Writer();
              TYPES.DateTimeOffset.writeValue(writer, parameter.data, options);
              const decoded = readValue(writer.data, 0, { type: TYPES.DateTimeOffset, scale }, options).value;
              assert.strictEqual(decoded.epochNanoseconds, value.epochNanoseconds);
              assert.strictEqual(decoded.offsetNanoseconds, value.offsetNanoseconds);
              const again = new Writer();
              TYPES.DateTimeOffset.writeValue(again, resolveParameter({ name: 'p', type: TYPES.DateTimeOffset, value: decoded, scale, output: false }, undefined, options).data, options);
              assert.deepEqual(again.data, writer.data);
            }
          }
        }
        process.stdout.write(JSON.stringify({ modern: result, legacy }));
      `;
      const result = spawnSync(process.execPath, ['-r', './test/setup.js', '-e', script], {
        cwd: path.resolve(__dirname, '..', '..'), env: { ...process.env, TZ: tz }, encoding: 'utf8', timeout: 60000
      });
      assert.isUndefined(result.error, result.error?.message);
      assert.isNull(result.signal);
      assert.strictEqual(result.status, 0, result.stderr);
      const { modern: actual, legacy }: { modern: string[][], legacy: string[][] } = JSON.parse(result.stdout);


      assert.strictEqual(actual[0][0], '2024-03-10T02:30:00.1234567');
      assert.strictEqual(actual[1][0], '2024-11-03T01:30:00.7654321');
      assert.strictEqual(actual[0][1], '0887da7df4148a460b');
      assert.strictEqual(actual[1][1], '08b1671b930c78470b');
      assert.lengthOf(legacy, 4);
      assert.deepEqual(legacy.slice(0, 4).map(([text]) => text), [
        '2024-03-10T02:30:45', '2024-11-03T01:30:30',
        '2024-03-10T02:31:00', '2024-11-03T01:31:00'
      ]);
      assert.deepEqual(legacy.slice(0, 4).map(([, hex]) => hex), [
        '082fb100009c672900', '081db2000048db1800', '042fb19700', '041db25b00'
      ]);
    });

  }
});

describe('datetime and smalldatetime values', function() {
  function wire(type: DataType, days: number, units: number): Buffer {
    const data = Buffer.alloc(type === TYPES.DateTime ? 9 : 5);
    data[0] = data.length - 1;
    if (type === TYPES.DateTime) {
      data.writeInt32LE(days, 1);
      data.writeUInt32LE(units, 5);
    } else {
      data.writeUInt16LE(days, 1);
      data.writeUInt16LE(units, 3);
    }
    return data;
  }

  function nullableMetadata(type: DataType): ColumnMetadata {
    return { ...metadata(DateTimeN), dataLength: type === TYPES.DateTime ? 8 : 4 };
  }

  it('preserves every one of 300 subsecond ticks over signed days, leap day, times and extrema', function() {
    this.timeout(30000);
    for (const [days, date] of [
      [-53690, '1753-01-01'], [-1, '1899-12-31'], [0, '1900-01-01'],
      [45349, '2024-02-29'], [2958463, '9999-12-31']
    ] as const) {
      for (const [base, time] of [[0, [0, 0, 0]], [13588800, [12, 34, 56]], [25919700, [23, 59, 59]]] as const) {
        for (let tick = 0; tick < 300; tick++) {
          const bytes = wire(TYPES.DateTime, days, base + tick);
          const result = readValue(bytes.subarray(1), 0, metadata(TYPES.DateTime), parserOptions);
          const value = result.value;
          if (!(value instanceof Temporal.PlainDateTime)) {
            assert.fail('Expected PlainDateTime');
          }
          assert.strictEqual(value.toPlainDate().toString(), date);
          assert.strictEqual(value.hour, time[0]);
          assert.strictEqual(value.minute, time[1]);
          assert.strictEqual(value.second, time[2]);
          assert.strictEqual(result.offset, 8);
          assert.deepEqual(encode(TYPES.DateTime, value), bytes);
          assert.strictEqual(String(readValue(bytes, 0, nullableMetadata(TYPES.DateTime), parserOptions).value), value.toString());
        }
      }
    }
    assert.strictEqual(String(readValue(wire(TYPES.DateTime, 0, 1).subarray(1), 0, metadata(TYPES.DateTime), parserOptions).value), '1900-01-01T00:00:00.0033333');
    assert.strictEqual(String(readValue(wire(TYPES.DateTime, 0, 2).subarray(1), 0, metadata(TYPES.DateTime), parserOptions).value), '1900-01-01T00:00:00.0066667');
  });

  it('rounds datetime milliseconds to native ticks, carrying seconds and days before range checks', function() {
    for (const [ms, ticks] of [
      [0, 0], [1, 0], [2, 1], [3, 1], [4, 1], [5, 2], [6, 2], [7, 2],
      [8, 2], [9, 3], [995, 299], [997, 299], [998, 299], [999, 300]
    ]) {
      const value = new Temporal.PlainDateTime(2024, 1, 1, 12, 0, 0, ms);
      assert.deepEqual(encode(TYPES.DateTime, value), wire(TYPES.DateTime, 45290, 12960000 + ticks));
    }
    for (const [input, days, ticks] of [
      ['1752-12-31T23:59:59.999', -53690, 0],
      ['2024-02-29T23:59:59.999', 45350, 0],
      ['9999-12-31T23:59:59.998', 2958463, 25919999]
    ] as const) {
      assert.deepEqual(encode(TYPES.DateTime, Temporal.PlainDateTime.from(input)), wire(TYPES.DateTime, days, ticks));
    }
  });

  it('rounds finer datetime inputs at exact rational tick boundaries without millisecond truncation', function() {
    for (const [time, base] of [['00:00:00', 0], ['12:34:56', 13588800], ['23:59:59', 25919700]] as const) {
      for (const [fraction, tick] of [
        ['000000001', 0], ['000001', 0], ['001666666', 0], ['001666667', 1],
        ['004999999', 1], ['005', 2], ['005000001', 2],
        ['014999999', 4], ['015', 5], ['015000001', 5],
        ['1234567', 37], ['984999999', 295], ['985', 296], ['985000001', 296],
        ['9983333', 299], ['998333333', 299], ['998333334', 300], ['9983334', 300], ['999999999', 300]
      ] as const) {
        const value = Temporal.PlainDateTime.from(`2024-02-29T${time}.${fraction}`);
        const units = base + tick;
        const bytes = encode(TYPES.DateTime, value);
        assert.deepEqual(bytes, wire(TYPES.DateTime, units === 25920000 ? 45350 : 45349, units % 25920000), value.toString());
        const decoded = readValue(bytes, 0, nullableMetadata(TYPES.DateTime), parserOptions).value;
        assert.deepEqual(encode(TYPES.DateTime, decoded), bytes);
      }
    }
    assert.deepEqual(encode(TYPES.DateTime, Temporal.PlainDateTime.from('1752-12-31T23:59:59.998333334')), wire(TYPES.DateTime, -53690, 0));
    assert.deepEqual(encode(TYPES.DateTime, Temporal.PlainDateTime.from('9999-12-31T23:59:59.998333333')), wire(TYPES.DateTime, 2958463, 25919999));
  });

  it('rounds smalldatetime at 29.998/29.999 and 45 seconds with minute, midnight and range carry', function() {
    for (const [input, expected, days, minutes] of [
      ['2024-01-01T12:00:29.998', '2024-01-01T12:00:00', 45290, 720],
      ['2024-01-01T12:00:29.999', '2024-01-01T12:01:00', 45290, 721],
      ['2024-01-01T12:00:45', '2024-01-01T12:01:00', 45290, 721],
      ['2024-01-01T12:00:00.1234567', '2024-01-01T12:00:00', 45290, 720],
      ['2024-01-01T12:00:29.9983333', '2024-01-01T12:00:00', 45290, 720],
      ['2024-01-01T12:00:29.998333333', '2024-01-01T12:00:00', 45290, 720],
      ['2024-01-01T12:00:29.998333334', '2024-01-01T12:01:00', 45290, 721],
      ['2024-01-01T12:00:29.9983334', '2024-01-01T12:01:00', 45290, 721],
      ['2024-01-01T12:00:45.1234567', '2024-01-01T12:01:00', 45290, 721],
      ['2024-02-29T23:59:29.999', '2024-03-01T00:00:00', 45350, 0],
      ['2024-02-29T23:59:29.998333334', '2024-03-01T00:00:00', 45350, 0],
      ['1899-12-31T23:59:29.999', '1900-01-01T00:00:00', 0, 0],
      ['1899-12-31T23:59:29.998333334', '1900-01-01T00:00:00', 0, 0],
      ['2079-06-06T23:59:29.998', '2079-06-06T23:59:00', 65535, 1439],
      ['2079-06-06T23:59:29.998333333', '2079-06-06T23:59:00', 65535, 1439]
    ] as const) {
      const bytes = encode(TYPES.SmallDateTime, Temporal.PlainDateTime.from(input));
      assert.deepEqual(bytes, wire(TYPES.SmallDateTime, days, minutes));
      const result = readValue(bytes, 0, nullableMetadata(TYPES.SmallDateTime), parserOptions);
      assert.strictEqual(String(result.value), expected);
      assert.deepEqual(encode(TYPES.SmallDateTime, result.value), bytes);
      assert.strictEqual(result.offset, bytes.length);
    }
  });

  it('rejects rounded range overflow before even a direct writer emits bytes', function() {
    for (const [type, texts] of [
      [TYPES.DateTime, ['1752-12-31T23:59:59.998', '1752-12-31T23:59:59.998333333',
                        '9999-12-31T23:59:59.999', '9999-12-31T23:59:59.998333334', '+010000-01-01T00:00']],
      [TYPES.SmallDateTime, ['1899-12-31T23:59:29.998', '1899-12-31T23:59:29.998333333',
                             '2079-06-06T23:59:29.999', '2079-06-06T23:59:29.998333334', '2079-06-07T00:00']]
    ] as const) {
      for (const text of texts) {
        const value = Temporal.PlainDateTime.from(text);
        assert.throws(() => encode(type, value), RangeError);
        const buffer = new WritableTrackingBuffer();
        assert.throws(() => type.writeValue(buffer, { value }, options), RangeError);
        assert.lengthOf(buffer.data, 0);
      }
    }
  });

  it('accepts explicit nulls and ISO-equivalent calendars, but refuses coercion and wrong classes', function() {
    const value = Temporal.PlainDateTime.from('2024-02-29T12:00:00.1234567');
    for (const type of [TYPES.DateTime, TYPES.SmallDateTime]) {
      assert.deepEqual(encode(type, null), Buffer.from([0]));
      assert.isNull(readValue(Buffer.from([0]), 0, nullableMetadata(type), parserOptions).value);
      assert.deepEqual(encode(type, value.withCalendar('hebrew')), encode(type, value));
      for (const input of ['2024-02-29T12:00:00', new Date(), {}, value.toPlainDate(), value.toPlainTime(), Temporal.Instant.fromEpochMilliseconds(0)]) {
        assert.throws(() => encode(type, input), TypeError);
      }
    }
    assert.throws(() => encode(DateTimeN, null), TypeError, 'parameter type');
  });

  it('rejects impossible nullable metadata, mismatched lengths and native day/time fields', function() {
    for (const dataLength of [0, 3, 7, 9, undefined]) {
      assert.throws(() => readValue(Buffer.from([0]), 0, { ...metadata(DateTimeN), dataLength }, parserOptions), RangeError, 'metadata');
      if (dataLength !== undefined) {
        const header = Buffer.concat([Buffer.alloc(6), Buffer.from([DateTimeN.id, dataLength])]);
        assert.throws(() => readMetadata(header, 0, parserOptions), RangeError, 'metadata');
      }
    }
    for (const [declaredType, valueType] of [[TYPES.DateTime, TYPES.SmallDateTime], [TYPES.SmallDateTime, TYPES.DateTime]]) {
      assert.throws(() => readValue(wire(valueType, 0, 0), 0, nullableMetadata(declaredType), parserOptions), RangeError, 'length');
    }
    for (const [type, bytes] of [
      [TYPES.DateTime, wire(TYPES.DateTime, -53691, 0)],
      [TYPES.DateTime, wire(TYPES.DateTime, 2958464, 0)],
      [TYPES.DateTime, wire(TYPES.DateTime, 0, 25920000)],
      [TYPES.DateTime, wire(TYPES.DateTime, 0, 0xffffffff)],
      [TYPES.SmallDateTime, wire(TYPES.SmallDateTime, 0, 1440)],
      [TYPES.SmallDateTime, wire(TYPES.SmallDateTime, 65535, 65535)]
    ] as const) {
      assert.throws(() => readValue(bytes.subarray(1), 0, metadata(type), parserOptions), RangeError);
      assert.throws(() => readValue(bytes, 0, nullableMetadata(type), parserOptions), RangeError);
    }
  });

  it('decodes fixed sql_variant subtypes and refuses properties, wrong lengths and nullable base types', function() {
    for (const type of [TYPES.DateTime, TYPES.SmallDateTime]) {
      const bytes = encode(type, Temporal.PlainDateTime.from('2024-02-29T12:00:00'));
      const wrapped = variant(type, bytes);
      const value = readValue(wrapped, 0, metadata(TYPES.Variant), parserOptions);
      assert.strictEqual(String(value.value), '2024-02-29T12:00:00');
      assert.strictEqual(value.offset, wrapped.length);
      const properties = Buffer.from(wrapped);
      properties[5] = 1;
      assert.throws(() => readValue(properties, 0, metadata(TYPES.Variant), parserOptions), Error, 'sql_variant');
      const length = Buffer.from(wrapped);
      length.writeUInt32LE(wrapped.readUInt32LE(0) - 1);
      assert.throws(() => readValue(length, 0, metadata(TYPES.Variant), parserOptions), Error, 'sql_variant');
    }
    assert.throws(() => readValue(variant(DateTimeN, wire(TYPES.DateTime, 0, 0)), 0, metadata(TYPES.Variant), parserOptions), Error, 'base type');
  });

  it('handles byte-fragmented fixed/nullable rows, NBC rows, output values and nulls', async function() {
    for (const type of [TYPES.DateTime, TYPES.SmallDateTime]) {
      const value = Temporal.PlainDateTime.from(type === TYPES.DateTime ? '9999-12-31T23:59:59.9966667' : '2079-06-06T23:59');
      const bytes = encode(type, value);
      for (const column of [metadata(type), nullableMetadata(type)]) {
        for (const marker of [0xd1, 0xd2]) {
          const body = column.type === DateTimeN ? bytes : bytes.subarray(1);
          const data = Buffer.concat([Buffer.from(marker === 0xd1 ? [marker] : [marker, 0]), body]);
          const tokens = [];
          for await (const token of Parser.parseTokens(Array.from(data, (byte) => Buffer.from([byte])), parserOptions, [column])) {
            tokens.push(token);
          }
          assert.lengthOf(tokens, 1);
          const token = tokens[0];
          if (!(token instanceof RowToken) && !(token instanceof NBCRowToken)) {
            assert.fail('Expected row token');
          }
          assert.strictEqual(String(token.columns[0].value), value.toString());
        }
      }
      for (const nullValue of [false, true]) {
        const output = new WritableTrackingBuffer();
        output.writeUInt8(0xac);
        output.writeUInt16LE(0);
        output.writeBVarchar('@p', 'ucs2');
        output.writeUInt8(1);
        output.writeUInt32LE(0);
        output.writeUInt16LE(0);
        type.writeTypeInfo(output, { value }, options);
        output.writeBuffer(nullValue ? Buffer.from([0]) : bytes);
        const tokens = [];
        for await (const token of Parser.parseTokens(Array.from(output.data, (byte) => Buffer.from([byte])), parserOptions)) {
          tokens.push(token);
        }
        assert.lengthOf(tokens, 1);
        const token = tokens[0];
        if (!(token instanceof ReturnValueToken)) {
          assert.fail('Expected output token');
        }
        assert.strictEqual(token.paramName, 'p');
        assert.strictEqual(token.value === null ? null : String(token.value), nullValue ? null : value.toString());
      }
      for (const data of [Buffer.from([0xd1, 0]), Buffer.from([0xd2, 1])]) {
        const tokens = [];
        for await (const token of Parser.parseTokens(Array.from(data, (byte) => Buffer.from([byte])), parserOptions, [nullableMetadata(type)])) {
          tokens.push(token);
        }
        const token = tokens[0];
        if (!(token instanceof RowToken) && !(token instanceof NBCRowToken)) {
          assert.fail('Expected null row token');
        }
        assert.isNull(token.columns[0].value);
      }
    }
  });

  it('preflights normal/prepared legacy failures before request or stream effects with named causes', async function() {
    for (const type of [TYPES.DateTime, TYPES.SmallDateTime]) {
      for (const prepared of [false, true]) {
        const connection = new Connection({ server: 'unused', options: { useTemporal: true } });
        const makeRequest = sinon.spy(connection, 'makeRequest');
        let pulled = false;
        const source = { async *[Symbol.asyncIterator]() { pulled = true; yield 'unused'; } };
        const bad = Temporal.PlainDateTime.from(type === TYPES.DateTime ? '9999-12-31T23:59:59.998333334' : '2079-06-06T23:59:29.998333334');
        try {
          await new Promise<void>((resolve, reject) => {
            const request = new Request('SELECT @badLegacy', (error) => {
              try {
                assert.instanceOf(error, prepared ? InputError : RequestError);
                assert.include(error!.message, 'badLegacy');
                assert.instanceOf(error!.cause, RangeError);
                assert.isFalse(makeRequest.called);
                assert.isFalse(pulled);
                resolve();
              } catch (error) {
                reject(error);
              }
            });
            request.addParameter('large', TYPES.NVarChar, source);
            request.addParameter('badLegacy', type, bad);
            if (prepared) {
              request.handle = 1;
              connection.execute(request, { large: source, badLegacy: bad });
            } else {
              connection.execSql(request);
            }
          });
        } finally {
          connection.close();
        }
      }
    }
  });

  it('retains encryption and protocol gates for both legacy types', function() {
    for (const type of [TYPES.DateTime, TYPES.SmallDateTime]) {
      assert.throws(() => resolveParameter({ name: 'p', type, value: null, output: false, forceEncrypt: true }, undefined, options), TypeError, 'Encrypted');
      assert.throws(() => encode(type, null, undefined, { ...options, tdsVersion: '7_2' }), TypeError, 'TDS');
    }
  });
});

describe('when useTemporal is not enabled', function() {
  const dateOptions = { tdsVersion: '7_4', useUTC: true } as InternalConnectionOptions;
  const dateParserOptions = dateOptions as ParserOptions;
  const date = new Date(Date.UTC(2024, 1, 29, 12, 34, 56, 789));
  const types = [TYPES.Date, TYPES.Time, TYPES.DateTime2, TYPES.DateTimeOffset, TYPES.DateTime, TYPES.SmallDateTime];

  it('encodes and decodes JavaScript Date values for every date and time type', function() {
    const expected = new Map<DataType, string>([
      [TYPES.Date, '2024-02-29T00:00:00.000Z'],
      [TYPES.Time, '1970-01-01T12:34:56.789Z'],
      [TYPES.DateTime2, '2024-02-29T12:34:56.789Z'],
      [TYPES.DateTimeOffset, '2024-02-29T12:34:56.789Z'],
      [TYPES.DateTime, '2024-02-29T12:34:56.790Z'],
      [TYPES.SmallDateTime, '2024-02-29T12:34:00.000Z']
    ]);
    for (const type of types) {
      const wire = encode(type, date, undefined, dateOptions);
      const fixed = type === TYPES.DateTime || type === TYPES.SmallDateTime;
      const { value } = readValue(fixed ? wire.subarray(1) : wire, 0, metadata(type, 7), dateParserOptions);
      assert.instanceOf(value, Date, type.name);
      assert.strictEqual((value as Date).toISOString(), expected.get(type), type.name);
    }
  });


  it('selects the encoding from the options of each connection', function() {
    assert.throws(() => encode(TYPES.DateTime2, date), TypeError, 'globalThis.Temporal');
    assert.deepEqual(encode(TYPES.DateTime2, date, undefined, dateOptions), encode(TYPES.DateTime2, date, undefined, { ...dateOptions, useTemporal: false }));
  });

  it('returns sql_variant date and time values without per-value metadata', function() {
    for (const type of types) {
      const wire = encode(type, date, undefined, dateOptions);
      const scale = type === TYPES.Time || type === TYPES.DateTime2 || type === TYPES.DateTimeOffset ? 7 : undefined;
      const result = readValue(variant(type, wire, scale), 0, metadata(TYPES.Variant), dateParserOptions);
      assert.instanceOf(result.value, Date, type.name);
      assert.isUndefined(result.variantMetadata, type.name);
    }
  });

  it('returns nullable datetime and smalldatetime values as Date objects', function() {
    for (const [type, dataLength] of [[TYPES.DateTime, 8], [TYPES.SmallDateTime, 4]] as const) {
      const wire = encode(type, date, undefined, dateOptions);
      const { value } = readValue(wire, 0, { ...metadata(DateTimeN), dataLength }, dateParserOptions);
      assert.instanceOf(value, Date, type.name);
    }
  });

  it('does not apply the Temporal-only parameter restrictions', function() {
    assert.doesNotThrow(() => encode(TYPES.DateTime, date, undefined, { ...dateOptions, tdsVersion: '7_2' }));
    assert.doesNotThrow(() => encode(TYPES.DateTime2, undefined, undefined, dateOptions));
    assert.doesNotThrow(() => resolveParameter({
      name: 'encrypted', type: TYPES.Date, value: date, output: false, forceEncrypt: true
    }, undefined, dateOptions));
    assert.doesNotThrow(() => resolveParameter({
      name: 'table', type: TYPES.TVP, output: false,
      value: { name: 'T', columns: [{ name: 'd', type: TYPES.Date }], rows: [[date]] }
    }, undefined, dateOptions));

    const connection = new Connection({ server: 'unused', options: {} });
    try {
      const bulk = connection.newBulkLoad('#unused', () => {});
      bulk.addColumn('d', TYPES.Date, { nullable: true });
      assert.lengthOf(bulk.columns, 1);
    } finally {
      connection.close();
    }
  });

  it('does not apply the Temporal-only result metadata checks', function() {
    assert.doesNotThrow(() => validateValueMetadata(metadata(TYPES.DateTime2, 8), dateParserOptions));
    assert.doesNotThrow(() => readMetadata(Buffer.from([0x00, 0x00, 0x00, 0x00, 0x00, 0x00, DateTimeN.id, 0x02]), 0, dateParserOptions));
    assert.throws(() => readMetadata(Buffer.from([0x00, 0x00, 0x00, 0x00, 0x00, 0x00, DateTimeN.id, 0x02]), 0, parserOptions), RangeError);
  });

  it('does not wrap parameter validation errors in InputError', async function() {
    for (const [useTemporal, expected] of [[false, TypeError], [true, InputError]] as const) {
      const connection = new Connection({ server: 'unused', options: { useTemporal } });
      const makeRequest = sinon.spy(connection, 'makeRequest');
      try {
        const table = { name: 'T', columns: [{ name: 'd', type: TYPES.Date }], rows: 'invalid' };
        const error = await new Promise<Error | null | undefined>((resolve) => {
          const request = new Request('SELECT 1', resolve);
          request.addParameter('t', TYPES.TVP, table);
          request.handle = 1;
          connection.execute(request, { t: table });
        });
        assert.instanceOf(error, expected);
        assert.strictEqual(error instanceof InputError, useTemporal);
        assert.isFalse(makeRequest.called);
      } finally {
        connection.close();
      }
    }
  });

  it('declares null DateTime2 parameters with the scale of the selected mode', function() {
    for (const [useTemporal, declaration] of [[false, '@p datetime2(0)'], [true, '@p datetime2(7)']] as const) {
      const connection = new Connection({ server: 'unused', options: { useTemporal } });
      const makeRequest = sinon.stub(connection, 'makeRequest');
      try {
        const request = new Request('SELECT @p', () => {});
        request.addParameter('p', TYPES.DateTime2, undefined);
        connection.execSql(request);
        const payload = makeRequest.firstCall.args[2];
        if (!(payload instanceof RpcRequestPayload)) {
          assert.fail('Expected RPC payload');
        }
        assert.strictEqual(payload.parameters.find((parameter) => parameter.name === 'params')!.data.value, declaration);
        assert.isNull(payload.parameters.find((parameter) => parameter.name === 'p')!.data.value);
      } finally {
        connection.close();
      }
    }
  });

  it('does not change non-temporal SQL declarations when resolving wire scale', function() {
    const type: DataType = {
      ...TYPES.Decimal,
      resolveScale: () => 3,
      declaration: ({ scale }) => `decimal(8,${scale ?? 2})`
    };

    for (const useTemporal of [false, true]) {
      const connection = new Connection({ server: 'unused', options: { useTemporal } });
      const send = sinon.stub(connection, 'makeRequest');
      try {
        const request = new Request('SELECT @p', () => {});
        request.addParameter('p', type, 1.25, { precision: 8 });
        connection.execSql(request);
        const payload = send.firstCall.args[2];
        if (!(payload instanceof RpcRequestPayload)) {
          assert.fail('Expected RPC payload');
        }
        assert.strictEqual(payload.parameters.find((parameter) => parameter.name === 'params')!.data.value, '@p decimal(8,2)');
        assert.strictEqual(payload.parameters.find((parameter) => parameter.name === 'p')!.data.scale, 3);
      } finally {
        connection.close();
      }
    }
  });

  it('prepares date and time parameters as before', function() {
    const connection = new Connection({ server: 'unused', options: {} });
    const makeRequest = sinon.stub(connection, 'makeRequest');
    try {
      const request = new Request('SELECT @p, * FROM @t', () => {});
      request.addParameter('p', TYPES.DateTime2);
      request.addParameter('t', TYPES.TVP, { name: 'T', columns: [{ name: 'd', type: TYPES.Date }], rows: [] });
      connection.prepare(request);
      const payload = makeRequest.firstCall.args[2];
      if (!(payload instanceof RpcRequestPayload)) {
        assert.fail('Expected RPC payload');
      }
      assert.strictEqual(payload.parameters.find((parameter) => parameter.name === 'params')!.data.value, '@p datetime2(7), @t T readonly');
    } finally {
      connection.close();
    }
  });
});
