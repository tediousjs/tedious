import { assert } from 'chai';

import { type InternalConnectionOptions } from '../../src/connection';
import { resolveParameter, type Parameter, type ParameterData } from '../../src/data-type';
import Vector, { decodeVector, validateVectorColumn, vectorBaseTypeFromDimensionType, vectorDimensionsFromTypeInfo } from '../../src/data-types/vector';
import WritableTrackingBuffer from '../../src/tracking-buffer/writable-tracking-buffer';

const options = { tdsVersion: '7_4' } as InternalConnectionOptions;
const Float16Array = (globalThis as { Float16Array?: new (values: number[]) => ArrayLike<number> }).Float16Array;

function resolve(value: unknown, details: Pick<Parameter, 'baseType' | 'length'> = {}) {
  return resolveParameter({ type: Vector, name: 'v', output: false, value, ...details }, undefined, options).data;
}

function serialize(parameter: ParameterData) {
  const buffer = new WritableTrackingBuffer();
  Vector.writeTypeInfo(buffer, parameter, options);
  Vector.writeValue(buffer, parameter, options);
  return buffer.data;
}

describe('Vector data type', function() {
  it('writes and reads float32 values', function() {
    const value = new Float32Array([1, 2.5, -3]);
    const data = serialize(resolve(value));

    assert.strictEqual(data.toString('hex'), 'f51400001400a9010300000000000000803f00002040000040c0');
    assert.strictEqual(vectorBaseTypeFromDimensionType(data[3]), 'float32');
    assert.strictEqual(vectorDimensionsFromTypeInfo(data.readUInt16LE(1), data[3]), 3);

    const decoded = decodeVector(data.subarray(6), 'float32');
    assert.instanceOf(decoded, Float32Array);
    assert.deepEqual(Array.from(decoded), [1, 2.5, -3]);
  });

  it('writes and reads float16 values', function() {
    if (!Float16Array) {
      this.skip();
    }

    const value = new Float16Array([1, 2.5, -3]);
    const data = serialize(resolve(value));

    assert.strictEqual(data.toString('hex'), 'f50e00010e00a901030001000000003c004100c2');
    assert.strictEqual(vectorBaseTypeFromDimensionType(data[3]), 'float16');
    assert.strictEqual(vectorDimensionsFromTypeInfo(data.readUInt16LE(1), data[3]), 3);

    const decoded = decodeVector(data.subarray(6), 'float16');
    assert.instanceOf(decoded, Float16Array);
    assert.deepEqual(Array.from(decoded), [1, 2.5, -3]);
  });

  it('writes NULL vectors using the base type option', function() {
    assert.strictEqual(serialize(resolve(null, { length: 3 })).toString('hex'), 'f5140000ffff');
    assert.strictEqual(serialize(resolve(null, { length: 3, baseType: 'float16' })).toString('hex'), 'f50e0001ffff');
  });

  for (const dimensions of [1, 1998]) {
    it(`round-trips an offset float32 view with ${dimensions} dimensions`, function() {
      const backing = new Float32Array(dimensions + 2).fill(-99);
      const value = backing.subarray(1, dimensions + 1);
      for (let i = 0; i < dimensions; i++) {
        value[i] = i / 2;
      }
      const data = serialize(resolve(value));
      assert.strictEqual(vectorDimensionsFromTypeInfo(data.readUInt16LE(1), data[3]), dimensions);
      assert.deepEqual(Array.from(decodeVector(data.subarray(6), 'float32')), Array.from(value));
      assert.strictEqual(backing[0], -99);
      assert.strictEqual(backing[dimensions + 1], -99);
    });
  }

  it('round-trips a maximum-size offset float16 view and rejects an oversized view', function() {
    const Float16Array = (globalThis as {
      Float16Array?: new (buffer: ArrayBuffer, offset: number, length: number) => ArrayLike<number> & ArrayBufferView;
    }).Float16Array;
    if (!Float16Array) {
      this.skip();
    }
    const buffer = new ArrayBuffer(4000 * 2);
    const words = new Uint16Array(buffer);
    words.fill(0x3C00);
    words[0] = 0x4000;
    words[3997] = 0x4000;
    const value = new Float16Array(buffer, 2, 3996);
    const data = serialize(resolve(value));
    assert.strictEqual(vectorDimensionsFromTypeInfo(data.readUInt16LE(1), data[3]), 3996);
    assert.deepEqual(Array.from(decodeVector(data.subarray(6), 'float16')), Array.from(value));
    assert.strictEqual(words[0], 0x4000);
    assert.strictEqual(words[3997], 0x4000);
    assert.throws(() => resolve(new Float16Array(buffer, 2, 3997)), TypeError, 'at most 3996 dimensions');
  });

  for (const [name, data, message] of [
    ['truncated header', 'a901', 'expected at least 8 bytes'],
    ['unknown layout', 'a8010100000000000000803f', 'Unsupported vector layout'],
    ['unknown layout version', 'a9020100000000000000803f', 'Unsupported vector layout'],
    ['mismatched dimension type', 'a901010001000000003c', 'does not match the column\'s dimension type'],
    ['truncated elements', 'a9010200000000000000803f', 'require 16 bytes, but got 12'],
    ['trailing bytes', 'a9010100000000000000803f00', 'require 12 bytes, but got 13']
  ]) {
    it(`rejects a value with ${name}`, function() {
      assert.throws(() => decodeVector(Buffer.from(data, 'hex'), 'float32'), message);
    });
  }

  it('rejects invalid TYPE_INFO', function() {
    assert.throws(() => vectorBaseTypeFromDimensionType(2), 'Unsupported vector dimension type');
    assert.throws(() => vectorDimensionsFromTypeInfo(8, 0), 'Invalid vector TYPE_INFO');
    assert.throws(() => vectorDimensionsFromTypeInfo(11, 1), 'Invalid vector TYPE_INFO');
  });

  const invalidParameters: Array<[string, unknown, Pick<Parameter, 'baseType' | 'length'>, string]> = [
    ['number array', [1, 2], {}, 'must be a Float32Array or a Float16Array'],
    ['other typed array', new Float64Array([1]), {}, 'must be a Float32Array or a Float16Array'],
    ['empty vector', new Float32Array(), {}, 'must have at least one dimension'],
    ['NaN element', new Float32Array([NaN]), {}, 'not a finite number'],
    ['infinite element', new Float32Array([Infinity]), {}, 'not a finite number'],
    ['missing dimensions for NULL', null, {}, 'must be specified with the `length` option when its value is null'],
    ['non-integer length', null, { length: 1.5 }, '`length` must be an integer between 1 and 1998'],
    ['NaN length', null, { length: NaN }, '`length` must be an integer between 1 and 1998'],
    ['infinite length', null, { length: Infinity }, '`length` must be an integer between 1 and 1998'],
    ['string length', null, { length: '3' as unknown as number }, '`length` must be an integer between 1 and 1998'],
    ['mismatched dimension count', new Float32Array([1, 2]), { length: 3 }, 'the value has 2 dimension(s), but 3 were declared'],
    ['too many float32 dimensions', new Float32Array(1999), {}, 'at most 1998 dimensions'],
    ['too large float16 length', null, { length: 3997, baseType: 'float16' }, '`length` must be an integer between 1 and 3996'],
    ['mismatched base type', new Float32Array([1]), { baseType: 'float16' }, 'a float32 value does not match the float16 base type']
  ];

  for (const [name, value, details, message] of invalidParameters) {
    it(`rejects a parameter with ${name}`, function() {
      assert.throws(() => resolve(value, details), TypeError, message);
    });
    it(`rejects a declaration with ${name}`, function() {
      assert.throws(() => Vector.declaration({ type: Vector, name: 'v', output: false, value, ...details }), TypeError, message);
    });
  }

  it('rejects an invalid base type at runtime', function() {
    assert.throws(() => resolve(new Float32Array([1]), { baseType: 'float64' as Parameter['baseType'] }), TypeError, 'Invalid vector base type');
  });

  it('validates bulk load and TVP column options', function() {
    assert.deepEqual(validateVectorColumn(undefined, 3), { baseType: 'float32', length: 3 });
    assert.deepEqual(validateVectorColumn('float16', 3996), { baseType: 'float16', length: 3996 });
    assert.throws(() => validateVectorColumn(undefined, undefined), TypeError, 'The number of dimensions of a vector column must be specified with the `length` option.');
    for (const length of [0, 1.5, 1999, '3']) {
      assert.throws(() => validateVectorColumn(undefined, length), TypeError, '`length` must be an integer between 1 and 1998');
    }
    assert.throws(() => validateVectorColumn('float64', 3), TypeError, 'Invalid vector base type');
  });

  it('validates bulk and TVP cells against the column dimensions and base type', function() {
    const buffer = new WritableTrackingBuffer();

    assert.throws(() => Vector.writeValue(buffer, { value: new Float32Array([1, 2]), length: 1 }, options), TypeError, 'but 1 were declared');
    assert.throws(() => Vector.writeValue(buffer, { value: new Float32Array([1]), length: 1, baseType: 'float16' }, options), TypeError, 'a float32 value does not match the column\'s float16 base type');
    if (Float16Array) {
      assert.throws(() => Vector.writeValue(buffer, { value: new Float16Array([1]), length: 1 }, options), TypeError, 'Set `baseType: \'float16\'` on the column');
    }
    assert.lengthOf(buffer.data, 0);
  });
});
