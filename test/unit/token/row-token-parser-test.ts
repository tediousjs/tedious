import { assert } from 'chai';
import MoneyN from '../../../src/data-types/moneyn';
import Money from '../../../src/data-types/money';
import SmallMoney from '../../../src/data-types/smallmoney';
import IntN from '../../../src/data-types/intn';
import FloatN from '../../../src/data-types/floatn';
import DateTimeN from '../../../src/data-types/datetimen';
import NumericN from '../../../src/data-types/numericn';

import Parser, { type ParserOptions } from '../../../src/token/stream-parser';
import { RowToken } from '../../../src/token/token';
import { type ColumnMetadata } from '../../../src/token/colmetadata-token-parser';
import { typeByName as dataTypeByName } from '../../../src/data-type';
import WritableTrackingBuffer from '../../../src/tracking-buffer/writable-tracking-buffer';
import { Collation } from '../../../src/collation';

const options = {
  useUTC: false,
  tdsVersion: '7_2'
} as ParserOptions;

describe('Row Token Parser', function() {
  describe('parsing a row with many columns', function() {
    it('should parse them correctly', async function() {
      const buffer = new WritableTrackingBuffer();
      buffer.writeUInt8(0xd1);

      const colMetadata: ColumnMetadata[] = [];
      for (let i = 0; i < 1024; i += 1) {
        colMetadata.push({
          colName: `col${i}`,
          userType: 0,
          flags: 0,
          precision: undefined,
          scale: undefined,
          dataLength: undefined,
          schema: undefined,
          udtInfo: undefined,
          type: dataTypeByName.VarChar,
          collation: new Collation(1033, 0, 0, 52)
        });
        buffer.writeUsVarchar(i.toString(), 'ascii');
      }

      const parser = Parser.parseTokens([buffer.data], options, colMetadata);
      const result = await parser.next();
      assert.isFalse(result.done);
      const token = result.value;

      assert.instanceOf(token, RowToken);
      assert.strictEqual(token.columns.length, 1024);

      for (let i = 0; i < 1024; i += 1) {
        assert.strictEqual(token.columns[i].value, i.toString());
        assert.strictEqual(token.columns[i].metadata, colMetadata[i]);
      }

      assert.isTrue((await parser.next()).done);
    });
  });

  describe('parsing a row delivered one byte at a time', function() {
    it('should parse it correctly', async function() {
      const colMetadata: ColumnMetadata[] = [
        {
          colName: 'col0',
          userType: 0,
          flags: 0,
          precision: undefined,
          scale: undefined,
          dataLength: undefined,
          schema: undefined,
          udtInfo: undefined,
          type: dataTypeByName.VarChar,
          collation: new Collation(1033, 0, 0, 52)
        },
        {
          colName: 'col1',
          userType: 0,
          flags: 0,
          precision: undefined,
          scale: undefined,
          dataLength: undefined,
          schema: undefined,
          udtInfo: undefined,
          type: dataTypeByName.Int,
          collation: undefined
        }
      ];

      const buffer = new WritableTrackingBuffer();
      buffer.writeUInt8(0xd1);
      buffer.writeUsVarchar('hello world', 'ascii');
      buffer.writeUInt32LE(1234);

      const chunks = Array.from(buffer.data, (byte) => Buffer.from([byte]));

      const parser = Parser.parseTokens(chunks, options, colMetadata);
      const result = await parser.next();
      assert.isFalse(result.done);
      const token = result.value;

      assert.instanceOf(token, RowToken);
      assert.strictEqual(token.columns.length, 2);
      assert.strictEqual(token.columns[0].value, 'hello world');
      assert.strictEqual(token.columns[1].value, 1234);

      assert.isTrue((await parser.next()).done);
    });
  });

  it('should parse int', async function() {
    const colMetadata: ColumnMetadata[] = [{
      colName: 'col0',
      userType: 0,
      flags: 0,
      precision: undefined,
      scale: undefined,
      dataLength: undefined,
      schema: undefined,
      udtInfo: undefined,
      type: dataTypeByName.Int,
      collation: undefined
    }];
    const value = 3;

    const buffer = new WritableTrackingBuffer();
    buffer.writeUInt8(0xd1);
    buffer.writeUInt32LE(value);

    const parser = Parser.parseTokens([buffer.data], options, colMetadata);
    const result = await parser.next();
    assert.isFalse(result.done);
    const token = result.value;

    assert.instanceOf(token, RowToken);
    assert.strictEqual(token.columns.length, 1);
    assert.strictEqual(token.columns[0].value, value);
    assert.strictEqual(token.columns[0].metadata, colMetadata[0]);
    assert.isTrue((await parser.next()).done);
  });

  it('should parse bigint', async function() {
    const colMetadata: ColumnMetadata[] = [
      {
        colName: 'col0',
        userType: 0,
        flags: 0,
        precision: undefined,
        scale: undefined,
        dataLength: undefined,
        schema: undefined,
        udtInfo: undefined,
        type: dataTypeByName.BigInt,
        collation: undefined
      },
      {
        colName: 'col1',
        userType: 0,
        flags: 0,
        precision: undefined,
        scale: undefined,
        dataLength: undefined,
        schema: undefined,
        udtInfo: undefined,
        type: dataTypeByName.BigInt,
        collation: undefined
      }
    ];

    const buffer = new WritableTrackingBuffer();
    buffer.writeUInt8(0xd1);
    buffer.writeBuffer(
      Buffer.from([1, 0, 0, 0, 0, 0, 0, 0, 255, 255, 255, 255, 255, 255, 255, 127])
    );

    const parser = Parser.parseTokens([buffer.data], options, colMetadata);
    const result = await parser.next();
    assert.isFalse(result.done);
    const token = result.value;

    assert.instanceOf(token, RowToken);
    assert.strictEqual(token.columns.length, 2);
    assert.strictEqual('1', token.columns[0].value);
    assert.strictEqual('9223372036854775807', token.columns[1].value);
    assert.isTrue((await parser.next()).done);
  });

  it('should parse real', async function() {
    const colMetadata: ColumnMetadata[] = [{
      colName: 'col0',
      userType: 0,
      flags: 0,
      precision: undefined,
      scale: undefined,
      dataLength: undefined,
      schema: undefined,
      udtInfo: undefined,
      type: dataTypeByName.Real,
      collation: undefined
    }];
    const value = 9.5;

    const buffer = new WritableTrackingBuffer();
    buffer.writeUInt8(0xd1);
    buffer.writeBuffer(Buffer.from([0x00, 0x00, 0x18, 0x41]));

    const parser = Parser.parseTokens([buffer.data], options, colMetadata);
    const result = await parser.next();
    assert.isFalse(result.done);
    const token = result.value;

    assert.instanceOf(token, RowToken);
    // console.log(token)
    assert.strictEqual(token.columns.length, 1);
    assert.strictEqual(token.columns[0].value, value);
    assert.strictEqual(token.columns[0].metadata, colMetadata[0]);
    assert.isTrue((await parser.next()).done);
  });

  it('should parse float', async function() {
    const colMetadata: ColumnMetadata[] = [{
      colName: 'col0',
      userType: 0,
      flags: 0,
      precision: undefined,
      scale: undefined,
      dataLength: undefined,
      schema: undefined,
      udtInfo: undefined,
      type: dataTypeByName.Float,
      collation: undefined
    }];
    const value = 9.5;

    const buffer = new WritableTrackingBuffer();
    buffer.writeUInt8(0xd1);
    buffer.writeBuffer(
      Buffer.from([0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x23, 0x40])
    );

    const parser = Parser.parseTokens([buffer.data], options, colMetadata);
    const result = await parser.next();
    assert.isFalse(result.done);
    const token = result.value;

    assert.instanceOf(token, RowToken);
    assert.strictEqual(token.columns.length, 1);
    assert.strictEqual(token.columns[0].value, value);
    assert.strictEqual(token.columns[0].metadata, colMetadata[0]);
    assert.isTrue((await parser.next()).done);
  });

  it('should parse Money', async function() {
    const baseMetadata = {
      userType: 0,
      flags: 0,
      precision: undefined,
      scale: undefined,
      dataLength: undefined,
      schema: undefined,
      udtInfo: undefined,
      collation: undefined
    };
    const colMetadata: ColumnMetadata[] = [
      { ...baseMetadata, colName: 'col0', type: SmallMoney },
      { ...baseMetadata, colName: 'col1', type: Money },
      { ...baseMetadata, colName: 'col2', type: MoneyN },
      { ...baseMetadata, colName: 'col3', type: MoneyN },
      { ...baseMetadata, colName: 'col4', type: MoneyN },
      { ...baseMetadata, colName: 'col5', type: MoneyN }
    ];
    const value = 123.456;
    const valueLarge = 123456789012345.11;

    const buffer = new WritableTrackingBuffer();
    buffer.writeUInt8(0xd1);
    buffer.writeBuffer(Buffer.from([0x80, 0xd6, 0x12, 0x00]));
    buffer.writeBuffer(
      Buffer.from([0x00, 0x00, 0x00, 0x00, 0x80, 0xd6, 0x12, 0x00])
    );
    buffer.writeBuffer(Buffer.from([0x00]));
    buffer.writeBuffer(Buffer.from([0x04, 0x80, 0xd6, 0x12, 0x00]));
    buffer.writeBuffer(
      Buffer.from([0x08, 0x00, 0x00, 0x00, 0x00, 0x80, 0xd6, 0x12, 0x00])
    );
    buffer.writeBuffer(
      Buffer.from([0x08, 0xf4, 0x10, 0x22, 0x11, 0xdc, 0x6a, 0xe9, 0x7d])
    );

    const parser = Parser.parseTokens([buffer.data], options, colMetadata);
    const result = await parser.next();
    assert.isFalse(result.done);
    const token = result.value;

    assert.instanceOf(token, RowToken);
    assert.strictEqual(token.columns.length, 6);
    assert.strictEqual(token.columns[0].value, value);
    assert.strictEqual(token.columns[1].value, value);
    assert.strictEqual(token.columns[2].value, null);
    assert.strictEqual(token.columns[3].value, value);
    assert.strictEqual(token.columns[4].value, value);
    assert.strictEqual(token.columns[5].value, valueLarge);
    assert.isTrue((await parser.next()).done);
  });

  it('should parse varchar without code page', async function() {
    const colMetadata: ColumnMetadata[] = [
      {
        colName: 'col0',
        userType: 0,
        flags: 0,
        precision: undefined,
        scale: undefined,
        dataLength: undefined,
        schema: undefined,
        udtInfo: undefined,
        type: dataTypeByName.VarChar,
        collation: new Collation(1033, 0, 0, 52)
      }
    ];
    const value = 'abcde';

    const buffer = new WritableTrackingBuffer();
    buffer.writeUInt8(0xd1);
    buffer.writeUsVarchar(value, 'ascii');
    // console.log(buffer.data)


    const parser = Parser.parseTokens([buffer.data], options, colMetadata);
    const result = await parser.next();
    assert.isFalse(result.done);
    const token = result.value;

    assert.instanceOf(token, RowToken);
    assert.strictEqual(token.columns.length, 1);
    assert.strictEqual(token.columns[0].value, value);
    assert.strictEqual(token.columns[0].metadata, colMetadata[0]);
    assert.isTrue((await parser.next()).done);
  });

  it('should parse varchar with code page', async function() {
    const colMetadata: ColumnMetadata[] = [
      {
        colName: 'col0',
        userType: 0,
        flags: 0,
        precision: undefined,
        scale: undefined,
        dataLength: undefined,
        schema: undefined,
        udtInfo: undefined,
        type: dataTypeByName.VarChar,
        collation: Collation.fromBuffer(Buffer.from([0x09, 0x04, 0xD0, 0x00, 0x34]))
      }
    ];
    const value = 'abcdé';

    const buffer = new WritableTrackingBuffer();
    buffer.writeUInt8(0xd1);
    buffer.writeUsVarchar(value, 'ascii');
    // console.log(buffer.data)


    const parser = Parser.parseTokens([buffer.data], options, colMetadata);
    const result = await parser.next();
    assert.isFalse(result.done);
    const token = result.value;

    assert.instanceOf(token, RowToken);
    assert.strictEqual(token.columns.length, 1);
    assert.strictEqual(token.columns[0].value, value);
    assert.strictEqual(token.columns[0].metadata, colMetadata[0]);
    assert.isTrue((await parser.next()).done);
  });

  it('should parse varchar sql_variant with code page', async function() {
    const colMetadata: ColumnMetadata[] = [
      {
        colName: 'col0',
        userType: 0,
        flags: 0,
        precision: undefined,
        scale: undefined,
        dataLength: undefined,
        schema: undefined,
        udtInfo: undefined,
        type: dataTypeByName.Variant,
        collation: undefined
      }
    ];
    const value = 'für';
    const data = Buffer.from([0x66, 0xFC, 0x72]);

    const buffer = new WritableTrackingBuffer();
    buffer.writeUInt8(0xd1);
    // length: base type, prop bytes count, 7 prop bytes, data
    buffer.writeUInt32LE(2 + 7 + data.length);
    // VARIANT_BASETYPE: BIGVARCHARTYPE
    buffer.writeUInt8(0xA7);
    // VARIANT_PROPBYTES
    buffer.writeUInt8(7);
    // VARIANT_PROPERTIES: 5-byte collation (SQL_Latin1_General_CP1_CI_AS), then 2-byte max length
    buffer.writeBuffer(Buffer.from([0x09, 0x04, 0xD0, 0x00, 0x34]));
    buffer.writeUInt16LE(30);
    buffer.writeBuffer(data);

    const parser = Parser.parseTokens([buffer.data], options, colMetadata);
    const result = await parser.next();
    assert.isFalse(result.done);
    const token = result.value;

    assert.instanceOf(token, RowToken);
    assert.strictEqual(token.columns.length, 1);
    assert.strictEqual(token.columns[0].value, value);
    assert.isTrue((await parser.next()).done);
  });

  it('should parse nvarchar', async function() {
    const colMetadata: ColumnMetadata[] = [{
      colName: 'col0',
      userType: 0,
      flags: 0,
      precision: undefined,
      scale: undefined,
      dataLength: undefined,
      schema: undefined,
      udtInfo: undefined,
      type: dataTypeByName.NVarChar,
      collation: new Collation(1033, 0, 0, 52)
    }];
    const value = 'abc';

    const buffer = new WritableTrackingBuffer();
    buffer.writeUInt8(0xd1);
    buffer.writeUInt16LE(value.length * 2);
    buffer.writeString(value, 'ucs2');
    // console.log(buffer.data)

    const parser = Parser.parseTokens([buffer.data], options, colMetadata);
    const result = await parser.next();
    assert.isFalse(result.done);
    const token = result.value;

    assert.instanceOf(token, RowToken);
    assert.strictEqual(token.columns.length, 1);
    assert.strictEqual(token.columns[0].value, value);
    assert.strictEqual(token.columns[0].metadata, colMetadata[0]);
    assert.isTrue((await parser.next()).done);
  });

  it('should parse varBinary', async function() {
    const colMetadata: ColumnMetadata[] = [{
      colName: 'col0',
      userType: 0,
      flags: 0,
      precision: undefined,
      scale: undefined,
      dataLength: undefined,
      schema: undefined,
      udtInfo: undefined,
      type: dataTypeByName.VarBinary,
      collation: undefined
    }];
    const value = Buffer.from([0x12, 0x34]);

    const buffer = new WritableTrackingBuffer();
    buffer.writeUInt8(0xd1);
    buffer.writeUInt16LE(value.length);
    buffer.writeBuffer(Buffer.from(value));
    // console.log(buffer.data)

    const parser = Parser.parseTokens([buffer.data], options, colMetadata);
    const result = await parser.next();
    assert.isFalse(result.done);
    const token = result.value;

    assert.instanceOf(token, RowToken);
    assert.strictEqual(token.columns.length, 1);
    assert.deepEqual(token.columns[0].value, value);
    assert.strictEqual(token.columns[0].metadata, colMetadata[0]);
    assert.isTrue((await parser.next()).done);
  });

  it('should parse binary', async function() {
    const colMetadata: ColumnMetadata[] = [{
      colName: 'col0',
      userType: 0,
      flags: 0,
      precision: undefined,
      scale: undefined,
      dataLength: undefined,
      schema: undefined,
      udtInfo: undefined,
      type: dataTypeByName.Binary,
      collation: undefined
    }];
    const value = Buffer.from([0x12, 0x34]);

    const buffer = new WritableTrackingBuffer();
    buffer.writeUInt8(0xd1);
    buffer.writeUInt16LE(value.length);
    buffer.writeBuffer(Buffer.from(value));
    // console.log(buffer.data)

    const parser = Parser.parseTokens([buffer.data], options, colMetadata);
    const result = await parser.next();
    assert.isFalse(result.done);
    const token = result.value;

    assert.instanceOf(token, RowToken);
    assert.strictEqual(token.columns.length, 1);
    assert.deepEqual(token.columns[0].value, value);
    assert.strictEqual(token.columns[0].metadata, colMetadata[0]);
    assert.isTrue((await parser.next()).done);
  });

  it('should parse varcharMaxNull', async function() {
    const colMetadata: ColumnMetadata[] = [
      {
        colName: 'col0',
        userType: 0,
        flags: 0,
        precision: undefined,
        scale: undefined,
        dataLength: 65535,
        schema: undefined,
        udtInfo: undefined,
        type: dataTypeByName.VarChar,
        collation: new Collation(1033, 0, 0, 52)
      }
    ];

    const buffer = new WritableTrackingBuffer();
    buffer.writeUInt8(0xd1);
    buffer.writeBuffer(
      Buffer.from([0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff])
    );
    // console.log(buffer.data)

    const parser = Parser.parseTokens([buffer.data], options, colMetadata);
    const result = await parser.next();
    assert.isFalse(result.done);
    const token = result.value;

    assert.instanceOf(token, RowToken);
    assert.strictEqual(token.columns.length, 1);
    assert.strictEqual(token.columns[0].value, null);
    assert.strictEqual(token.columns[0].metadata, colMetadata[0]);
    assert.isTrue((await parser.next()).done);
  });

  it('should parse varcharMaxUnknownLength', async function() {
    const colMetadata: ColumnMetadata[] = [
      {
        colName: 'col0',
        userType: 0,
        flags: 0,
        precision: undefined,
        scale: undefined,
        dataLength: 65535,
        schema: undefined,
        udtInfo: undefined,
        type: dataTypeByName.VarChar,
        collation: new Collation(1033, 0, 0, 52)
      }
    ];
    const value = 'abcdef';

    const buffer = new WritableTrackingBuffer();
    buffer.writeUInt8(0xd1);
    buffer.writeBuffer(
      Buffer.from([0xfe, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff])
    );
    buffer.writeUInt32LE(3);
    buffer.writeString(value.slice(0, 3), 'ascii');
    buffer.writeUInt32LE(3);
    buffer.writeString(value.slice(3, 6), 'ascii');
    buffer.writeUInt32LE(0);
    // console.log(buffer.data)

    const parser = Parser.parseTokens([buffer.data], options, colMetadata);
    const result = await parser.next();
    assert.isFalse(result.done);
    const token = result.value;

    assert.instanceOf(token, RowToken);
    assert.strictEqual(token.columns.length, 1);
    assert.strictEqual(token.columns[0].value, value);
    assert.strictEqual(token.columns[0].metadata, colMetadata[0]);
    assert.isTrue((await parser.next()).done);
  });

  it('should parse varcharMaxKnownLength', async function() {
    const colMetadata: ColumnMetadata[] = [
      {
        colName: 'col0',
        userType: 0,
        flags: 0,
        precision: undefined,
        scale: undefined,
        dataLength: 65535,
        schema: undefined,
        udtInfo: undefined,
        type: dataTypeByName.VarChar,
        collation: new Collation(1033, 0, 0, 52)
      }
    ];
    const value = 'abcdef';

    const buffer = new WritableTrackingBuffer();
    buffer.writeUInt8(0xd1);
    buffer.writeUInt64LE(value.length);
    buffer.writeUInt32LE(3);
    buffer.writeString(value.slice(0, 3), 'ascii');
    buffer.writeUInt32LE(3);
    buffer.writeString(value.slice(3, 6), 'ascii');
    buffer.writeUInt32LE(0);
    // console.log(buffer.data)


    const parser = Parser.parseTokens([buffer.data], options, colMetadata);
    const result = await parser.next();
    assert.isFalse(result.done);
    const token = result.value;

    assert.instanceOf(token, RowToken);
    assert.strictEqual(token.columns.length, 1);
    assert.strictEqual(token.columns[0].value, value);
    assert.strictEqual(token.columns[0].metadata, colMetadata[0]);
    assert.isTrue((await parser.next()).done);
  });

  it('should parse varcharmaxWithCodePage', async function() {
    const colMetadata: ColumnMetadata[] = [
      {
        colName: 'col0',
        userType: 0,
        flags: 0,
        precision: undefined,
        scale: undefined,
        dataLength: 65535,
        schema: undefined,
        udtInfo: undefined,
        type: dataTypeByName.VarChar,
        collation: Collation.fromBuffer(Buffer.from([0x09, 0x04, 0xD0, 0x00, 0x34]))
      }
    ];
    const value = 'abcdéf';

    const buffer = new WritableTrackingBuffer();
    buffer.writeUInt8(0xd1);
    buffer.writeUInt64LE(value.length);
    buffer.writeUInt32LE(3);
    buffer.writeString(value.slice(0, 3), 'ascii');
    buffer.writeUInt32LE(3);
    buffer.writeString(value.slice(3, 6), 'ascii');
    buffer.writeUInt32LE(0);
    // console.log(buffer.data)

    const parser = Parser.parseTokens([buffer.data], options, colMetadata);
    const result = await parser.next();
    assert.isFalse(result.done);
    const token = result.value;

    assert.instanceOf(token, RowToken);
    assert.strictEqual(token.columns.length, 1);
    assert.strictEqual(token.columns[0].value, value);
    assert.strictEqual(token.columns[0].metadata, colMetadata[0]);
    assert.isTrue((await parser.next()).done);
  });

  it('should error on varcharMaxKnownLength mismatch', async function() {
    const colMetadata: ColumnMetadata[] = [
      {
        colName: 'col0',
        userType: 0,
        flags: 0,
        precision: undefined,
        scale: undefined,
        dataLength: 65535,
        schema: undefined,
        udtInfo: undefined,
        type: dataTypeByName.VarChar,
        collation: Collation.fromBuffer(Buffer.from([0x09, 0x04, 0xD0, 0x00, 0x34]))
      }
    ];
    const value = 'abcdef';

    const buffer = new WritableTrackingBuffer();
    buffer.writeUInt8(0xd1);
    buffer.writeUInt64LE(value.length + 1);
    buffer.writeUInt32LE(3);
    buffer.writeString(value.slice(0, 3), 'ascii');
    buffer.writeUInt32LE(3);
    buffer.writeString(value.slice(3, 6), 'ascii');
    buffer.writeUInt32LE(0);
    // console.log(buffer.data)

    const parser = Parser.parseTokens([buffer.data], options, colMetadata);

    let error;
    try {
      await parser.next();
    } catch (err) {
      error = err;
    }

    assert.instanceOf(error, Error);
    assert.strictEqual(error.message, 'Partially Length-prefixed Bytes unmatched lengths : expected 7, but got 6 bytes');
    assert.isTrue((await parser.next()).done);
  });

  it('should parse varBinaryMaxNull', async function() {
    const colMetadata: ColumnMetadata[] = [
      {
        colName: 'col0',
        userType: 0,
        flags: 0,
        precision: undefined,
        scale: undefined,
        dataLength: 65535,
        schema: undefined,
        udtInfo: undefined,
        type: dataTypeByName.VarBinary,
        collation: undefined
      }
    ];

    const buffer = new WritableTrackingBuffer();
    buffer.writeUInt8(0xd1);
    buffer.writeBuffer(
      Buffer.from([0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff])
    );
    // console.log(buffer.data)

    const parser = Parser.parseTokens([buffer.data], options, colMetadata);
    const result = await parser.next();
    assert.isFalse(result.done);
    const token = result.value;

    assert.instanceOf(token, RowToken);
    assert.strictEqual(token.columns.length, 1);
    assert.strictEqual(token.columns[0].value, null);
    assert.strictEqual(token.columns[0].metadata, colMetadata[0]);
    assert.isTrue((await parser.next()).done);
  });

  it('should parse varBinaryMaxUnknownLength', async function() {
    const colMetadata: ColumnMetadata[] = [
      {
        colName: 'col0',
        userType: 0,
        flags: 0,
        precision: undefined,
        scale: undefined,
        dataLength: 65535,
        schema: undefined,
        udtInfo: undefined,
        type: dataTypeByName.VarBinary,
        collation: undefined
      }
    ];
    const value = Buffer.from([0x12, 0x34, 0x56, 0x78]);

    const buffer = new WritableTrackingBuffer();
    buffer.writeUInt8(0xd1);
    buffer.writeBuffer(
      Buffer.from([0xfe, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff])
    );
    buffer.writeUInt32LE(2);
    buffer.writeBuffer(Buffer.from(value.slice(0, 2)));
    buffer.writeUInt32LE(2);
    buffer.writeBuffer(Buffer.from(value.slice(2, 4)));
    buffer.writeUInt32LE(0);
    // console.log(buffer.data)
    const parser = Parser.parseTokens([buffer.data], options, colMetadata);
    const result = await parser.next();
    assert.isFalse(result.done);
    const token = result.value;

    assert.instanceOf(token, RowToken);
    assert.strictEqual(token.columns.length, 1);
    assert.deepEqual(token.columns[0].value, value);
    assert.strictEqual(token.columns[0].metadata, colMetadata[0]);
    assert.isTrue((await parser.next()).done);
  });

  it('should parse intN', async function() {
    const baseMetadata = {
      userType: 0,
      flags: 0,
      precision: undefined,
      scale: undefined,
      dataLength: undefined,
      schema: undefined,
      udtInfo: undefined,
      collation: undefined
    };
    const colMetadata: ColumnMetadata[] = [
      { ...baseMetadata, colName: 'col0', type: IntN },
      { ...baseMetadata, colName: 'col1', type: IntN },
      { ...baseMetadata, colName: 'col2', type: IntN },
      { ...baseMetadata, colName: 'col3', type: IntN },
      { ...baseMetadata, colName: 'col4', type: IntN },
      { ...baseMetadata, colName: 'col5', type: IntN },
      { ...baseMetadata, colName: 'col6', type: IntN },
      { ...baseMetadata, colName: 'col7', type: IntN },
      { ...baseMetadata, colName: 'col8', type: IntN },
      { ...baseMetadata, colName: 'col9', type: IntN },
      { ...baseMetadata, colName: 'col10', type: IntN },
      { ...baseMetadata, colName: 'col11', type: IntN }
    ];

    const buffer = new WritableTrackingBuffer();
    buffer.writeUInt8(0xd1);
    buffer.writeBuffer(
      Buffer.from([
        0,
        8,
        0,
        0,
        0,
        0,
        0,
        0,
        0,
        0,
        8,
        1,
        0,
        0,
        0,
        0,
        0,
        0,
        0,
        8,
        255,
        255,
        255,
        255,
        255,
        255,
        255,
        255,
        8,
        2,
        0,
        0,
        0,
        0,
        0,
        0,
        0,
        8,
        254,
        255,
        255,
        255,
        255,
        255,
        255,
        255,
        8,
        255,
        255,
        255,
        255,
        255,
        255,
        255,
        127,
        8,
        0,
        0,
        0,
        0,
        0,
        0,
        0,
        128,
        8,
        10,
        0,
        0,
        0,
        0,
        0,
        0,
        0,
        8,
        100,
        0,
        0,
        0,
        0,
        0,
        0,
        0,
        8,
        232,
        3,
        0,
        0,
        0,
        0,
        0,
        0,
        8,
        16,
        39,
        0,
        0,
        0,
        0,
        0,
        0
      ])
    );
    // console.log(buffer.data)

    const parser = Parser.parseTokens([buffer.data], options, colMetadata);
    const result = await parser.next();
    assert.isFalse(result.done);
    const token = result.value;

    assert.instanceOf(token, RowToken);
    assert.strictEqual(token.columns.length, 12);
    assert.strictEqual(token.columns[0].value, null);
    assert.strictEqual('0', token.columns[1].value);
    assert.strictEqual('1', token.columns[2].value);
    assert.strictEqual('-1', token.columns[3].value);
    assert.strictEqual('2', token.columns[4].value);
    assert.strictEqual('-2', token.columns[5].value);
    assert.strictEqual('9223372036854775807', token.columns[6].value);
    assert.strictEqual('-9223372036854775808', token.columns[7].value);
    assert.strictEqual('10', token.columns[8].value);
    assert.strictEqual('100', token.columns[9].value);
    assert.strictEqual('1000', token.columns[10].value);
    assert.strictEqual('10000', token.columns[11].value);
    assert.isTrue((await parser.next()).done);
  });

  it('parsing a UniqueIdentifier value when `lowerCaseGuids` option is `false`', async function() {
    const baseMetadata = {
      userType: 0,
      flags: 0,
      precision: undefined,
      scale: undefined,
      dataLength: undefined,
      schema: undefined,
      udtInfo: undefined,
      collation: undefined
    };
    const colMetadata: ColumnMetadata[] = [
      { ...baseMetadata, colName: 'col0', type: dataTypeByName.UniqueIdentifier },
      { ...baseMetadata, colName: 'col1', type: dataTypeByName.UniqueIdentifier }
    ];

    const buffer = new WritableTrackingBuffer();
    buffer.writeUInt8(0xd1);
    buffer.writeBuffer(
      Buffer.from([
        0,
        16,
        0x01,
        0x23,
        0x45,
        0x67,
        0x89,
        0xab,
        0xcd,
        0xef,
        0x01,
        0x23,
        0x45,
        0x67,
        0x89,
        0xab,
        0xcd,
        0xef
      ])
    );
    // console.log(buffer.data)


    const parser = Parser.parseTokens([buffer.data], { ...options, lowerCaseGuids: false }, colMetadata);
    const result = await parser.next();
    assert.isFalse(result.done);
    const token = result.value;

    assert.instanceOf(token, RowToken);
    assert.strictEqual(token.columns.length, 2);
    assert.strictEqual(token.columns[0].value, null);
    assert.deepEqual(
      '67452301-AB89-EFCD-0123-456789ABCDEF',
      token.columns[1].value
    );
    assert.isTrue((await parser.next()).done);

  });

  it('parsing a UniqueIdentifier value when `lowerCaseGuids` option is `true`', async function() {
    const baseMetadata = {
      userType: 0,
      flags: 0,
      precision: undefined,
      scale: undefined,
      dataLength: undefined,
      schema: undefined,
      udtInfo: undefined,
      collation: undefined
    };
    const colMetadata: ColumnMetadata[] = [
      { ...baseMetadata, colName: 'col0', type: dataTypeByName.UniqueIdentifier },
      { ...baseMetadata, colName: 'col1', type: dataTypeByName.UniqueIdentifier }
    ];

    const buffer = new WritableTrackingBuffer();
    buffer.writeUInt8(0xd1);
    buffer.writeBuffer(
      Buffer.from([
        0,
        16,
        0x01,
        0x23,
        0x45,
        0x67,
        0x89,
        0xab,
        0xcd,
        0xef,
        0x01,
        0x23,
        0x45,
        0x67,
        0x89,
        0xab,
        0xcd,
        0xef
      ])
    );

    const parser = Parser.parseTokens([buffer.data], { ...options, lowerCaseGuids: true }, colMetadata);
    const result = await parser.next();
    assert.isFalse(result.done);
    const token = result.value;

    assert.instanceOf(token, RowToken);
    assert.strictEqual(token.columns.length, 2);
    assert.strictEqual(token.columns[0].value, null);
    assert.deepEqual(
      '67452301-ab89-efcd-0123-456789abcdef',
      token.columns[1].value
    );
    assert.isTrue((await parser.next()).done);
  });

  it('should parse floatN', async function() {
    const baseMetadata = {
      userType: 0,
      flags: 0,
      precision: undefined,
      scale: undefined,
      dataLength: undefined,
      schema: undefined,
      udtInfo: undefined,
      collation: undefined
    };
    const colMetadata: ColumnMetadata[] = [
      { ...baseMetadata, colName: 'col0', type: FloatN },
      { ...baseMetadata, colName: 'col1', type: FloatN },
      { ...baseMetadata, colName: 'col2', type: FloatN }
    ];

    const buffer = new WritableTrackingBuffer();
    buffer.writeUInt8(0xd1);
    buffer.writeBuffer(
      Buffer.from([
        0,
        4,
        0x00,
        0x00,
        0x18,
        0x41,
        8,
        0x00,
        0x00,
        0x00,
        0x00,
        0x00,
        0x00,
        0x23,
        0x40
      ])
    );
    // console.log(buffer.data)

    const parser = Parser.parseTokens([buffer.data], options, colMetadata);
    const result = await parser.next();
    assert.isFalse(result.done);
    const token = result.value;

    assert.instanceOf(token, RowToken);
    assert.strictEqual(token.columns.length, 3);
    assert.strictEqual(token.columns[0].value, null);
    assert.strictEqual(9.5, token.columns[1].value);
    assert.strictEqual(9.5, token.columns[2].value);
    assert.isTrue((await parser.next()).done);
  });

  it('should parse datetime', async function() {
    const colMetadata: ColumnMetadata[] = [{
      colName: 'col0',
      userType: 0,
      flags: 0,
      precision: undefined,
      scale: undefined,
      dataLength: undefined,
      schema: undefined,
      udtInfo: undefined,
      type: dataTypeByName.DateTime,
      collation: undefined
    }];

    const days = 2; // 3rd January 1900
    const threeHundredthsOfSecond = 45 * 300; // 45 seconds

    const buffer = new WritableTrackingBuffer();
    buffer.writeUInt8(0xd1);

    buffer.writeInt32LE(days);
    buffer.writeUInt32LE(threeHundredthsOfSecond);
    // console.log(buffer)

    {
      const parser = Parser.parseTokens([buffer.data], { ...options, useUTC: false }, colMetadata);

      let result = await parser.next();
      assert.isFalse(result.done);

      const token = result.value;
      assert.instanceOf(token, RowToken);
      assert.strictEqual(token.columns.length, 1);
      assert.strictEqual(
        token.columns[0].value.getTime(),
        new Date('January 3, 1900 00:00:45').getTime()
      );

      result = await parser.next();
      assert.isTrue(result.done);
      assert.isTrue((await parser.next()).done);
    }

    {
      const parser = Parser.parseTokens([buffer.data], { ...options, useUTC: true }, colMetadata);

      let result = await parser.next();
      assert.isFalse(result.done);

      const token = result.value;
      assert.instanceOf(token, RowToken);
      assert.strictEqual(token.columns.length, 1);
      assert.strictEqual(
        token.columns[0].value.getTime(),
        new Date('January 3, 1900 00:00:45 GMT').getTime()
      );

      result = await parser.next();
      assert.isTrue(result.done);
      assert.isTrue((await parser.next()).done);
    }
  });

  it('should parse datetimeN', async function() {
    const colMetadata: ColumnMetadata[] = [{
      colName: 'col0',
      userType: 0,
      flags: 0,
      precision: undefined,
      scale: undefined,
      dataLength: undefined,
      schema: undefined,
      udtInfo: undefined,
      type: DateTimeN,
      collation: undefined
    }];

    const buffer = new WritableTrackingBuffer();
    buffer.writeUInt8(0xd1);

    buffer.writeUInt8(0);
    // console.log(buffer)

    const parser = Parser.parseTokens([buffer.data], options, colMetadata);
    const result = await parser.next();
    assert.isFalse(result.done);
    const token = result.value;

    assert.instanceOf(token, RowToken);
    // console.log(token)
    assert.strictEqual(token.columns.length, 1);
    assert.strictEqual(token.columns[0].value, null);
    assert.isTrue((await parser.next()).done);
  });

  it('should parse numeric4Bytes', async function() {
    const colMetadata: ColumnMetadata[] = [
      {
        colName: 'col0',
        userType: 0,
        flags: 0,
        precision: 3,
        scale: 1,
        dataLength: undefined,
        schema: undefined,
        udtInfo: undefined,
        type: NumericN,
        collation: undefined
      }
    ];

    const value = 9.3;

    const buffer = new WritableTrackingBuffer();
    buffer.writeUInt8(0xd1);

    buffer.writeUInt8(1 + 4);
    buffer.writeUInt8(1); // positive
    buffer.writeUInt32LE(93);
    // console.log(buffer)

    const parser = Parser.parseTokens([buffer.data], options, colMetadata);
    const result = await parser.next();
    assert.isFalse(result.done);
    const token = result.value;

    assert.instanceOf(token, RowToken);
    // console.log(token)
    assert.strictEqual(token.columns.length, 1);
    assert.strictEqual(token.columns[0].value, value);
    assert.isTrue((await parser.next()).done);
  });

  it('should parse numeric4BytesNegative', async function() {
    const colMetadata: ColumnMetadata[] = [
      {
        colName: 'col0',
        userType: 0,
        flags: 0,
        precision: 3,
        scale: 1,
        dataLength: undefined,
        schema: undefined,
        udtInfo: undefined,
        type: NumericN,
        collation: undefined
      }
    ];

    const value = -9.3;

    const buffer = new WritableTrackingBuffer();
    buffer.writeUInt8(0xd1);

    buffer.writeUInt8(1 + 4);
    buffer.writeUInt8(0); // negative
    buffer.writeUInt32LE(93);
    // console.log(buffer)

    const parser = Parser.parseTokens([buffer.data], options, colMetadata);
    const result = await parser.next();
    assert.isFalse(result.done);
    const token = result.value;

    assert.instanceOf(token, RowToken);
    assert.strictEqual(token.columns.length, 1);
    assert.strictEqual(token.columns[0].value, value);
    assert.isTrue((await parser.next()).done);
  });

  it('should parse numeric8Bytes', async function() {
    const colMetadata: ColumnMetadata[] = [
      {
        colName: 'col0',
        userType: 0,
        flags: 0,
        precision: 13,
        scale: 1,
        dataLength: undefined,
        schema: undefined,
        udtInfo: undefined,
        type: NumericN,
        collation: undefined
      }
    ];

    const value = (0x100000000 + 93) / 10;

    const buffer = new WritableTrackingBuffer();
    buffer.writeUInt8(0xd1);

    buffer.writeUInt8(1 + 8);
    buffer.writeUInt8(1); // positive
    buffer.writeUInt32LE(93);
    buffer.writeUInt32LE(1);
    // console.log(buffer)

    const parser = Parser.parseTokens([buffer.data], options, colMetadata);
    const result = await parser.next();
    assert.isFalse(result.done);
    const token = result.value;

    assert.instanceOf(token, RowToken);
    // console.log(token)
    assert.strictEqual(token.columns.length, 1);
    assert.strictEqual(token.columns[0].value, value);
    assert.isTrue((await parser.next()).done);
  });

  it('should parse numeric12Bytes', async function() {
    const colMetadata: ColumnMetadata[] = [
      {
        colName: 'col0',
        userType: 0,
        flags: 0,
        precision: 23,
        scale: 1,
        dataLength: undefined,
        schema: undefined,
        udtInfo: undefined,
        type: NumericN,
        collation: undefined
      }
    ];

    const value = (0x100000000 * 0x100000000 + 0x200000000 + 93) / 10;

    const buffer = new WritableTrackingBuffer();
    buffer.writeUInt8(0xd1);

    buffer.writeUInt8(1 + 12);
    buffer.writeUInt8(1); // positive
    buffer.writeUInt32LE(93);
    buffer.writeUInt32LE(2);
    buffer.writeUInt32LE(1);
    // console.log(buffer)

    const parser = Parser.parseTokens([buffer.data], options, colMetadata);
    const result = await parser.next();
    // console.log(token)
    assert.isFalse(result.done);
    const token = result.value;

    assert.instanceOf(token, RowToken);
    assert.strictEqual(token.columns.length, 1);
    assert.strictEqual(token.columns[0].value, value);
    assert.isTrue((await parser.next()).done);
  });

  it('should parse numeric16Bytes', async function() {
    const colMetadata: ColumnMetadata[] = [
      {
        colName: 'col0',
        userType: 0,
        flags: 0,
        precision: 33,
        scale: 1,
        dataLength: undefined,
        schema: undefined,
        udtInfo: undefined,
        type: NumericN,
        collation: undefined
      }
    ];

    const value =
      (0x100000000 * 0x100000000 * 0x100000000 +
        0x200000000 * 0x100000000 +
        0x300000000 +
        93) /
      10;

    const buffer = new WritableTrackingBuffer();
    buffer.writeUInt8(0xd1);

    buffer.writeUInt8(1 + 16);
    buffer.writeUInt8(1); // positive
    buffer.writeUInt32LE(93);
    buffer.writeUInt32LE(3);
    buffer.writeUInt32LE(2);
    buffer.writeUInt32LE(1);
    // console.log(buffer)

    const parser = Parser.parseTokens([buffer.data], options, colMetadata);
    const result = await parser.next();
    // console.log(token)
    assert.isFalse(result.done);
    const token = result.value;

    assert.instanceOf(token, RowToken);
    assert.strictEqual(token.columns.length, 1);
    assert.strictEqual(token.columns[0].value, value);
    assert.isTrue((await parser.next()).done);
  });

  it('should parse numericNull', async function() {
    const colMetadata: ColumnMetadata[] = [
      {
        colName: 'col0',
        userType: 0,
        flags: 0,
        precision: 3,
        scale: 1,
        dataLength: undefined,
        schema: undefined,
        udtInfo: undefined,
        type: NumericN,
        collation: undefined
      }
    ];

    const buffer = new WritableTrackingBuffer();
    buffer.writeUInt8(0xd1);
    buffer.writeUInt8(0);
    // console.log(buffer)

    const parser = Parser.parseTokens([buffer.data], options, colMetadata);
    const result = await parser.next();
    // console.log(token)
    assert.isFalse(result.done);
    const token = result.value;

    assert.instanceOf(token, RowToken);
    assert.strictEqual(token.columns.length, 1);
    assert.strictEqual(token.columns[0].value, null);
    assert.isTrue((await parser.next()).done);
  });

  describe('parsing a `sql_variant` value', function() {
    const colMetadata: ColumnMetadata[] = [{
      colName: 'col0',
      userType: 0,
      flags: 0,
      precision: undefined,
      scale: undefined,
      dataLength: 8016,
      schema: undefined,
      udtInfo: undefined,
      type: dataTypeByName.Variant,
      collation: undefined
    }];

    const done = [0xFD, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00];

    async function parseVariant(bytes: number[]) {
      const parser = Parser.parseTokens([Buffer.from([0xD1, ...bytes, ...done])], options, colMetadata);
      const result = await parser.next();
      assert.isFalse(result.done);
      assert.instanceOf(result.value, RowToken);
      return (result.value as RowToken).columns[0].value;
    }

    async function assertRejects(bytes: number[], message: RegExp) {
      let error;
      try {
        await parseVariant(bytes);
      } catch (err) {
        error = err;
      }

      assert.instanceOf(error, Error);
      assert.match((error as Error).message, message);
    }

    it('parses an Int value', async function() {
      assert.strictEqual(await parseVariant([0x06, 0x00, 0x00, 0x00, 0x38, 0x00, 0x2A, 0x00, 0x00, 0x00]), 42);
    });

    it('parses a VarChar value', async function() {
      assert.strictEqual(await parseVariant([0x0B, 0x00, 0x00, 0x00, 0xA7, 0x07, 0x08, 0x00, 0x09, 0x04, 0xD0, 0x00, 0x34, 0x41, 0x42]), 'AB');
    });

    it('parses an NVarChar value', async function() {
      assert.strictEqual(await parseVariant([0x0D, 0x00, 0x00, 0x00, 0xE7, 0x07, 0x08, 0x00, 0x09, 0x04, 0xD0, 0x00, 0x34, 0x41, 0x00, 0x42, 0x00]), 'AB');
    });

    it('parses a VarBinary value', async function() {
      assert.deepEqual(await parseVariant([0x07, 0x00, 0x00, 0x00, 0xA5, 0x02, 0x08, 0x00, 0x01, 0x02, 0x03]), Buffer.from([0x01, 0x02, 0x03]));
    });

    it('parses a Decimal value', async function() {
      assert.strictEqual(await parseVariant([0x09, 0x00, 0x00, 0x00, 0x6A, 0x02, 0x05, 0x01, 0x01, 0x0F, 0x00, 0x00, 0x00]), 1.5);
    });

    it('parses a Char value', async function() {
      assert.strictEqual(await parseVariant([0x0B, 0x00, 0x00, 0x00, 0xAF, 0x07, 0x02, 0x00, 0x09, 0x04, 0xD0, 0x00, 0x34, 0x41, 0x42]), 'AB');
    });

    it('parses an NChar value', async function() {
      assert.strictEqual(await parseVariant([0x0D, 0x00, 0x00, 0x00, 0xEF, 0x07, 0x04, 0x00, 0x09, 0x04, 0xD0, 0x00, 0x34, 0x41, 0x00, 0x42, 0x00]), 'AB');
    });

    it('parses a Time value', async function() {
      // 1 second at scale 7.
      const value = await parseVariant([0x08, 0x00, 0x00, 0x00, 0x29, 0x01, 0x07, 0x80, 0x96, 0x98, 0x00, 0x00]) as Date;
      assert.instanceOf(value, Date);
      assert.strictEqual(value.getHours(), 0);
      assert.strictEqual(value.getMinutes(), 0);
      assert.strictEqual(value.getSeconds(), 1);
    });

    it('parses a DateTime2 value', async function() {
      // 2000-01-01 00:00:00 at scale 7.
      const value = await parseVariant([0x0B, 0x00, 0x00, 0x00, 0x2A, 0x01, 0x07, 0x00, 0x00, 0x00, 0x00, 0x00, 0x07, 0x24, 0x0B]) as Date;
      assert.instanceOf(value, Date);
      assert.strictEqual(value.getFullYear(), 2000);
      assert.strictEqual(value.getMonth(), 0);
      assert.strictEqual(value.getDate(), 1);
    });

    it('parses a DateTimeOffset value', async function() {
      // 2000-01-01 00:00:00 UTC at scale 7, with an offset of 0 minutes.
      const value = await parseVariant([0x0D, 0x00, 0x00, 0x00, 0x2B, 0x01, 0x07, 0x00, 0x00, 0x00, 0x00, 0x00, 0x07, 0x24, 0x0B, 0x00, 0x00]) as Date;
      assert.instanceOf(value, Date);
      assert.strictEqual(value.getTime(), Date.UTC(2000, 0, 1));
    });

    it('parses a value delivered one byte at a time', async function() {
      const bytes = [0xD1, 0x0D, 0x00, 0x00, 0x00, 0xE7, 0x07, 0x08, 0x00, 0x09, 0x04, 0xD0, 0x00, 0x34, 0x41, 0x00, 0x42, 0x00, ...done];
      const parser = Parser.parseTokens(bytes.map((byte) => Buffer.from([byte])), options, colMetadata);
      const result = await parser.next();
      assert.isFalse(result.done);
      assert.instanceOf(result.value, RowToken);
      assert.strictEqual((result.value as RowToken).columns[0].value, 'AB');
    });

    it('rejects a data length that is longer than the value', async function() {
      // TinyInt with a declared length of 7 bytes, which leaves 5 bytes for its 1 byte value.
      await assertRejects([0x07, 0x00, 0x00, 0x00, 0x30, 0x00, 0x05, 0x2A, 0x00, 0x00, 0x00], /does not match its data length/);
    });

    it('rejects a data length that is shorter than the value', async function() {
      // Int with a declared length that leaves only 2 bytes for its 4 byte value.
      await assertRejects([0x04, 0x00, 0x00, 0x00, 0x38, 0x00, 0x2A, 0x00, 0x00, 0x00], /does not match its data length/);
    });

    it('rejects an unexpected number of property bytes', async function() {
      await assertRejects([0x05, 0x00, 0x00, 0x00, 0xAD, 0x00, 0x01, 0x02, 0x03], /property byte count of 0 does not match the 2 expected for base type Binary/);
    });

    it('rejects too few property bytes without reading past the value', async function() {
      // NVarChar needs 7 property bytes. No data follows the value, so reading
      // the properties anyway would wait for more data instead of failing.
      const parser = Parser.parseTokens([Buffer.from([0xD1, 0x02, 0x00, 0x00, 0x00, 0xE7, 0x00])], options, colMetadata);

      let error;
      try {
        await parser.next();
      } catch (err) {
        error = err;
      }

      assert.instanceOf(error, Error);
      assert.match((error as Error).message, /property byte count of 0 does not match the 7 expected for base type NVarChar/);
    });

    it('rejects property bytes on a base type without properties', async function() {
      await assertRejects([0x07, 0x00, 0x00, 0x00, 0x38, 0x01, 0x00, 0x2A, 0x00, 0x00, 0x00], /property byte count of 1 does not match the 0 expected for base type Int/);
    });

    it('rejects a data length that exceeds the maximum length', async function() {
      await assertRejects([0xF0, 0xFF, 0xFF, 0xFF, 0x38, 0x00, 0x01, 0x00, 0x00, 0x00], /exceeds the maximum length of 8016 bytes/);
    });

    it('rejects a property byte count that does not match the base type (Decimal)', async function() {
      await assertRejects([0x08, 0x00, 0x00, 0x00, 0x6A, 0x01, 0x05, 0x01, 0x0F, 0x00, 0x00, 0x00], /property byte count of 1 does not match the 2 expected for base type DecimalN/);
    });

    it('rejects a property byte count that does not match the base type (DateTime2)', async function() {
      await assertRejects([0x0B, 0x00, 0x00, 0x00, 0x2A, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x07, 0x24, 0x0B], /property byte count of 0 does not match the 1 expected for base type DateTime2/);
    });

    it('rejects a data length too short for the base type and property byte count', async function() {
      await assertRejects([0x01, 0x00, 0x00, 0x00, 0x38], /data length of 1 bytes is too short/);
    });

    it('waits until the whole value has been received', async function() {
      // Int value, split so that the base type and property count arrive
      // before the value.
      const chunks = [[0xD1, 0x06, 0x00, 0x00, 0x00, 0x38, 0x00], [0x2A, 0x00], [0x00, 0x00, ...done]];
      const parser = Parser.parseTokens(chunks.map((chunk) => Buffer.from(chunk)), options, colMetadata);
      const result = await parser.next();
      assert.isFalse(result.done);
      assert.instanceOf(result.value, RowToken);
      assert.strictEqual((result.value as RowToken).columns[0].value, 42);
    });

    // The total data length is smaller than the property bytes plus the
    // 2 byte header, which would result in a negative value length.
    const cases: [string, number[]][] = [
      ['Binary', [0xAD, 0x08, 0x00, 0x00]],
      ['VarChar', [0xA7, 0x08, 0x00, 0x00, 0x09, 0x04, 0xD0, 0x00, 0x34]],
      ['NVarChar', [0xE7, 0x08, 0x00, 0x00, 0x09, 0x04, 0xD0, 0x00, 0x34]]
    ];

    for (const [name, bytes] of cases) {
      it(`rejects more property bytes than fit in the data length (${name})`, async function() {
        const buffer = Buffer.from([0xD1, 0x03, 0x00, 0x00, 0x00, ...bytes, ...done]);

        const parser = Parser.parseTokens([buffer], options, colMetadata);

        let rows = 0;
        let error;
        try {
          for await (const token of parser) {
            if (token instanceof RowToken && ++rows > 1) {
              break;
            }
          }
        } catch (err) {
          error = err;
        }

        assert.strictEqual(rows, 0);
        assert.instanceOf(error, Error);
        assert.match((error as Error).message, /property bytes exceed the data length/);
      });
    }

    it('rejects an unsupported base type', async function() {
      await assertRejects([0x03, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00], /unsupported base type 0x0/);
    });
  });
});
