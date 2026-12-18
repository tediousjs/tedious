import { assert } from 'chai';
import { spawnSync } from 'node:child_process';
import path from 'node:path';

import { typeByName as TYPES, type DataType, resolveParameter } from '../../src/data-type';
import { type InternalConnectionOptions } from '../../src/connection';
import { type Metadata } from '../../src/metadata-parser';
import { type ParserOptions } from '../../src/token/stream-parser';
import { readValue } from '../../src/value-parser';
import WritableTrackingBuffer from '../../src/tracking-buffer/writable-tracking-buffer';

const options = { tdsVersion: '7_4', useTemporal: true } as InternalConnectionOptions;
const parserOptions = { useTemporal: true } as ParserOptions;
const ticks = 452967891011; // 12:34:56.7891011 at scale 7.
const days = (Date.parse('2024-01-15T00:00:00Z') - Date.parse('2000-01-01T00:00:00Z')) / 86400000 + 730119;

function metadata(type: DataType, scale?: number): Metadata {
  return {
    userType: 0,
    flags: 0,
    type,
    collation: undefined,
    precision: undefined,
    scale,
    dataLength: undefined,
    schema: undefined,
    udtInfo: undefined
  };
}

function timeWire(type: DataType, timeTicks: number, offsetMinutes = 0): Buffer {
  const length = type === TYPES.Time ? 5 : type === TYPES.DateTime2 ? 8 : 10;
  const wire = Buffer.alloc(length + 1);
  wire[0] = length;
  wire.writeUIntLE(timeTicks, 1, 5);
  if (length >= 8) {
    wire.writeUIntLE(days, 6, 3);
  }
  if (length === 10) {
    wire.writeInt16LE(offsetMinutes, 9);
  }
  return wire;
}

function resolvedWire(type: DataType, value: unknown): Buffer {
  const resolved = resolveParameter({ type, name: 'p', value, scale: 7, output: false }, undefined, options);
  const buffer = new WritableTrackingBuffer();
  type.writeValue(buffer, resolved.data, options);
  return buffer.data;
}

function runInTimezone(tz: string, script: string): unknown {
  const child = spawnSync(process.execPath, ['-r', './test/setup.js', '-e', script], {
    cwd: path.resolve(__dirname, '..', '..'),
    env: { ...process.env, TZ: tz },
    encoding: 'utf8',
    timeout: 25000
  });
  assert.isUndefined(child.error, child.error?.message);
  assert.isNull(child.signal, 'child must finish, not time out');
  assert.strictEqual(child.status, 0, child.stderr);
  return JSON.parse(child.stdout);
}

describe('Temporal wire fidelity regressions', function() {
  for (const type of [TYPES.Time, TYPES.DateTime2, TYPES.DateTimeOffset]) {
    it(`${type.name}: resolves all seven fractional digits`, function() {
      const dateTime = Temporal.PlainDateTime.from('2024-01-15T12:34:56.7891011');
      const input = type === TYPES.Time ? dateTime.toPlainTime() :
        type === TYPES.DateTimeOffset ? dateTime.toZonedDateTime('+00:00') : dateTime;
      const wire = resolvedWire(type, input);
      assert.strictEqual(wire.readUIntLE(1, 5), ticks);
    });

    it(`${type.name}: parser results retain exact wire identity`, function() {
      const source = timeWire(type, ticks);
      const result = readValue(source, 0, metadata(type, 7), parserOptions);
      assert.strictEqual(result.offset, source.length);
      assert.deepEqual(resolvedWire(type, result.value), source);
    });
  }

  it('DateTimeOffset: preserves distinct signed offsets for the same instant', function() {
    // TDS datetimeoffset carries UTC date/time fields and a separate signed offset.
    const observations = [330, -480].map((offset) => {
      const source = timeWire(TYPES.DateTimeOffset, 452960000000, offset);
      const result = readValue(source, 0, metadata(TYPES.DateTimeOffset, 7), parserOptions);
      assert.strictEqual(result.offset, source.length);
      assert.deepEqual(resolvedWire(TYPES.DateTimeOffset, result.value), source);
      return result.value as Temporal.ZonedDateTime;
    });
    assert.strictEqual(observations[0].toInstant().toString(), '2024-01-15T12:34:56Z');
    assert.strictEqual(observations[1].epochNanoseconds, observations[0].epochNanoseconds);
    assert.deepEqual(observations.map((value) => value.offset), ['+05:30', '-08:00']);
  });

  for (const tz of ['UTC', 'Asia/Kolkata', 'America/Los_Angeles']) {
    it(`DateTimeOffset: host-independent round trip with TZ=${tz}`, function() {
      this.timeout(30000);
      const source = timeWire(TYPES.DateTimeOffset, 452960000000, 330);
      const script = `
        const { typeByName: TYPES, resolveParameter } = require('./src/data-type');
        const { readValue } = require('./src/value-parser');
        const BufferWriter = require('./src/tracking-buffer/writable-tracking-buffer');
        const source = Buffer.from('${source.toString('hex')}', 'hex');
        const options = { tdsVersion: '7_4', useTemporal: true };
        const value = readValue(source, 0, { type: TYPES.DateTimeOffset, scale: 7 }, options).value;
        const resolved = resolveParameter({ type: TYPES.DateTimeOffset, name: 'p', value, scale: 7, output: false }, undefined, options);
        const writer = new BufferWriter();
        TYPES.DateTimeOffset.writeValue(writer, resolved.data, options);
        process.stdout.write(JSON.stringify({ iso: value.toInstant().toString(), offset: value.offset, wire: writer.data.toString('hex') }));
      `;
      const actual = runInTimezone(tz, script);
      assert.deepEqual(actual, {
        iso: '2024-01-15T12:34:56Z',
        offset: '+05:30',
        wire: source.toString('hex')
      });
    });
  }

  for (const [seconds, expectedMinute] of [['29.998', 754], ['29.998333333', 754], ['29.998333334', 755], ['29.999', 755], ['45.000', 755]] as const) {
    it(`SmallDateTime: 12:34:${seconds} ${expectedMinute === 754 ? 'stays at 12:34' : 'should round to 12:35'}`, function() {
      const wire = resolvedWire(TYPES.SmallDateTime, Temporal.PlainDateTime.from(`2024-01-15T12:34:${seconds}`));
      assert.strictEqual(wire[0], 4);
      assert.strictEqual(wire.readUInt16LE(1), days - 693595);
      assert.strictEqual(wire.readUInt16LE(3), expectedMinute);
    });
  }

  it('DateTime: native 1/300-second ticks retain wire identity at 100 ns precision', function() {
    for (const second of [0, 45296, 86399]) {
      for (let tick = 0; tick < 300; tick++) {
        const source = Buffer.alloc(9);
        source[0] = 8;
        source.writeInt32LE(days - 693595, 1);
        source.writeUInt32LE(second * 300 + tick, 5);
        const result = readValue(source, 1, metadata(TYPES.DateTime), parserOptions);
        assert.strictEqual(result.offset, source.length);
        const time = result.value as Temporal.PlainDateTime;
        const nanoseconds = time.millisecond * 1000000 + time.microsecond * 1000 + time.nanosecond;
        assert.strictEqual(nanoseconds, Math.floor(tick / 3) * 10000000 + [0, 3333300, 6666700][tick % 3]);
        assert.deepEqual(resolvedWire(TYPES.DateTime, result.value), source, `native tick ${second * 300 + tick}`);
      }
    }
  });

  it('DateTime: accepts the final tick and rejects rounding beyond SQL Server year 9999', function() {
    for (const fraction of ['997', '998', '998333333']) {
      const wire = resolvedWire(TYPES.DateTime, Temporal.PlainDateTime.from(`9999-12-31T23:59:59.${fraction}`));
      assert.strictEqual(wire.readInt32LE(1), 2958463);
      assert.strictEqual(wire.readUInt32LE(5), 25919999);
      const decoded = readValue(wire, 1, metadata(TYPES.DateTime), parserOptions).value as Temporal.PlainDateTime;
      assert.strictEqual(decoded.toString(), '9999-12-31T23:59:59.9966667');
    }
    for (const fraction of ['998333334', '999']) {
      assert.throws(() => resolvedWire(TYPES.DateTime, Temporal.PlainDateTime.from(`9999-12-31T23:59:59.${fraction}`)), RangeError, /out of range/);
    }
  });
});
