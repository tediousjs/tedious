import { assert } from 'chai';
import { typeByName as TYPES } from '../../src/data-type';

import async from 'async';
import Connection, { type ConnectionOptions } from '../../src/connection';
import Request, { type ParameterOptions } from '../../src/request';
import { debugOptionsFromEnv } from '../helpers/debug-options-from-env';
import { requireVectorSupport } from '../helpers/vector-support';

import defaultConfig from '../config';

function getConfig() {
  const config = {
    ...defaultConfig,
    options: {
      ...defaultConfig.options,
      debug: debugOptionsFromEnv(),
      tdsVersion: process.env.TEDIOUS_TDS_VERSION
    }
  };

  return config;
}

type DataType = typeof TYPES[keyof typeof TYPES];
type TdsVersion = '7_0' | '7_1' | '7_2' | '7_3_A' | '7_4' | null | undefined;

function execSql(
  done: Mocha.Done,
  type: DataType,
  value: unknown,
  tdsVersion?: TdsVersion,
  options?: ParameterOptions | null,
  expectedValue?: unknown,
  cast?: boolean,
  connectionOptions?: ConnectionOptions
): void {
  const config = getConfig();
  // config.options.packetSize = 32768

  if (tdsVersion && process.env.TEDIOUS_TDS_VERSION && tdsVersion > process.env.TEDIOUS_TDS_VERSION) {
    done();
    return;
  }

  let rows = 0;

  const request = new Request(cast ? 'select CAST(@param as varchar(max))' : 'select @param', function(err) {
    assert.ifError(err);
    assert.strictEqual(rows, 1);

    connection.close();
  });

  request.addParameter('param', type, value, options);

  request.on('doneInProc', function(rowCount, more) {
    assert.isTrue(more);
    assert.strictEqual(rowCount, 1);
  });

  request.on('row', function(columns) {
    rows++;

    assert.strictEqual(columns.length, 1);

    if (!expectedValue) {
      expectedValue = value;
    }

    if (expectedValue === null) {
      assert.isNull(columns[0].value);
    } else if (cast) {
      assert.strictEqual(columns[0].value, expectedValue);
    } else if (expectedValue instanceof Date) {
      assert.strictEqual(columns[0].value.getTime(), expectedValue.getTime());
    } else if (type === TYPES.BigInt) {
      assert.strictEqual(columns[0].value, String(expectedValue));
    } else if (type === TYPES.UniqueIdentifier || Buffer.isBuffer(expectedValue)) {
      assert.deepEqual(columns[0].value, expectedValue);
    } else {
      assert.strictEqual(columns[0].value, expectedValue);
    }
  });

  const connectionConfig = Object.assign({}, config, { options: Object.assign({}, config.options, connectionOptions) });
  const connection = new Connection(connectionConfig);

  connection.connect(function(err) {
    assert.ifError(err);
    connection.execSql(request);
  });

  connection.on('end', function() {
    done();
  });

  connection.on('errorMessage', function(error) {
    console.log(`${error.number} : ${error.message}`);
  });

  if (process.env.TEDIOUS_DEBUG) {
    connection.on('debug', console.log);
  }
}

function execSqlOutput(
  done: Mocha.Done,
  type: DataType,
  value: unknown,
  expectedValue?: unknown,
  connectionOptions?: ConnectionOptions,
  options?: ParameterOptions
): void {
  const config = getConfig();

  let returnValues = 0;

  const request = new Request('set @paramOut = @paramIn', function(err) {
    assert.ifError(err);
    assert.strictEqual(returnValues, 1);

    connection.close();
  });

  request.addParameter('paramIn', type, value, options);
  request.addOutputParameter('paramOut', type, undefined, options);

  request.on('doneInProc', function(rowCount, more) {
    assert.isTrue(more);
    assert.strictEqual(rowCount, 1);
  });

  request.on('returnValue', function(name, returnValue, metadata) {
    returnValues++;

    assert.strictEqual(name, 'paramOut');

    if (!expectedValue) {
      expectedValue = value;
    }

    if (expectedValue instanceof Date && returnValue instanceof Date) {
      assert.strictEqual(returnValue.getTime(), expectedValue.getTime());
    } else if (type === TYPES.BigInt) {
      assert.strictEqual(returnValue, String(expectedValue));
    } else if (type === TYPES.UniqueIdentifier) {
      assert.deepEqual(returnValue, expectedValue);
    } else {
      assert.strictEqual(returnValue, expectedValue);
    }

    assert.isDefined(metadata);
  });

  const connectionConfig = Object.assign({}, config, { options: Object.assign({}, config.options, connectionOptions) });
  const connection = new Connection(connectionConfig);

  connection.connect(function(err) {
    assert.ifError(err);
    connection.execSql(request);
  });

  connection.on('end', function() {
    done();
  });

  if (process.env.TEDIOUS_DEBUG) {
    connection.on('debug', console.log);
  }
}

describe('Parameterised Statements Test', function() {
  it('should test bit True', function(done) {
    execSql(done, TYPES.Bit, true);
  });

  it('should test bit False', function(done) {
    execSql(done, TYPES.Bit, false);
  });

  it('should test bit null', function(done) {
    execSql(done, TYPES.Bit, null);
  });

  it('should test tiny int', function(done) {
    execSql(done, TYPES.TinyInt, 8);
  });

  it('should test tiny int zero', function(done) {
    execSql(done, TYPES.TinyInt, 0);
  });

  it('should test tiny int large', function(done) {
    execSql(done, TYPES.TinyInt, 252);
  });

  it('should test tiny int null', function(done) {
    execSql(done, TYPES.TinyInt, null);
  });

  it('should test small int', function(done) {
    execSql(done, TYPES.SmallInt, 8);
  });

  it('should test small int zero', function(done) {
    execSql(done, TYPES.SmallInt, 0);
  });

  it('should test small int null', function(done) {
    execSql(done, TYPES.SmallInt, null);
  });

  it('should test in', function(done) {
    execSql(done, TYPES.Int, 8);
  });

  it('should test big int', function(done) {
    execSql(done, TYPES.BigInt, 9007199254740991);
  });

  it('should test biging1', function(done) {
    execSql(done, TYPES.BigInt, 1);
  });

  it('should test big int small', function(done) {
    execSql(done, TYPES.BigInt, -9007199254740991);
  });

  it('should test big int small1', function(done) {
    execSql(done, TYPES.BigInt, -1);
  });

  it('should test real', function(done) {
    execSql(done, TYPES.Real, 9654.2529296875);
  });

  it('should test float', function(done) {
    execSql(done, TYPES.Float, 9654.2546456567565767644);
  });

  it('should test numeric', function(done) {
    execSql(done, TYPES.Numeric, 5555);
  });

  it('should test numeric large value', function(done) {
    execSql(done, TYPES.Numeric, 5.555555555555553333, null, {
      precision: 19,
      scale: 18,
    });
  });

  it('should test numeric negative', function(done) {
    execSql(done, TYPES.Numeric, -5555.55, null, {
      precision: 6,
      scale: 2,
    });
  });

  it('should test decimal', function(done) {
    execSql(done, TYPES.Decimal, 5555);
  });

  it('should test decimal large value', function(done) {
    execSql(done, TYPES.Decimal, 5.555555555555553333, null, {
      precision: 19,
      scale: 18,
    });
  });

  it('should test decimal negative', function(done) {
    execSql(done, TYPES.Decimal, -5555.55, null, {
      precision: 6,
      scale: 2,
    });
  });

  it('should test small money', function(done) {
    execSql(done, TYPES.SmallMoney, 9842.4566);
  });

  it('should test money', function(done) {
    execSql(done, TYPES.Money, 956455842.4566);
  });

  describe('decimal strings', function() {
    const decimalAsString = { decimalAsString: true };

    it('should send a decimal string exactly', function(done) {
      execSql(done, TYPES.Decimal, '12345678901234567.123456789', null, { precision: 38, scale: 9 }, '12345678901234567.123456789', true);
    });

    it('should send a numeric string exactly', function(done) {
      execSql(done, TYPES.Numeric, '-99999999999999999999999999999999999999', null, { precision: 38, scale: 0 }, '-99999999999999999999999999999999999999', true);
    });

    it('should round a decimal string half away from zero to the scale', function(done) {
      execSql(done, TYPES.Decimal, '-0.145', null, { precision: 5, scale: 2 }, '-0.15', true);
    });

    it('should send a money string exactly', function(done) {
      execSql(done, TYPES.Money, '922337203685477.5807', null, null, '922337203685477.5807', false, decimalAsString);
    });

    it('should send a smallmoney string exactly', function(done) {
      execSql(done, TYPES.SmallMoney, '-214748.3648', null, null, '-214748.3648', false, decimalAsString);
    });

    it('should read a decimal parameter back as a string with `decimalAsString`', function(done) {
      execSql(done, TYPES.Decimal, '12345678901234567.123456789', null, { precision: 38, scale: 9 }, '12345678901234567.123456789', false, decimalAsString);
    });

    it('should read a decimal number back as a string with `decimalAsString`', function(done) {
      execSql(done, TYPES.Decimal, -5555.55, null, { precision: 6, scale: 2 }, '-5555.55', false, decimalAsString);
    });

    it('should read a decimal string back as a number without `decimalAsString`', function(done) {
      execSql(done, TYPES.Decimal, '-5555.55', null, { precision: 6, scale: 2 }, -5555.55);
    });

    it('should read a decimal output parameter as a string with `decimalAsString`', function(done) {
      execSqlOutput(done, TYPES.Decimal, '12345678901234567.123456789', '12345678901234567.123456789', decimalAsString, { precision: 38, scale: 9 });
    });

    it('should read a null decimal parameter back as null with `decimalAsString`', function(done) {
      execSql(done, TYPES.Decimal, null, null, { precision: 38, scale: 9 }, null, false, decimalAsString);
    });

    it('should read a money output parameter as a string with `decimalAsString`', function(done) {
      execSqlOutput(done, TYPES.Money, '-922337203685477.5808', '-922337203685477.5808', decimalAsString);
    });
  });

  it('UniqueIdentifier when `lowerCaseGuids` option is `false`', function(done) {
    execSql(
      done,
      TYPES.UniqueIdentifier,
      '01234567-89AB-CDEF-0123-456789ABCDEF',
      undefined,
      undefined,
      undefined,
      undefined,
      { lowerCaseGuids: false }
    );
  });

  it('UniqueIdentifier when `lowerCaseGuids` option is `true`', function(done) {
    execSql(
      done,
      TYPES.UniqueIdentifier,
      '01234567-89ab-cdef-0123-456789abcdef',
      undefined,
      undefined,
      undefined,
      undefined,
      { lowerCaseGuids: true }
    );
  });

  it('should test int zero', function(done) {
    execSql(done, TYPES.Int, 0);
  });

  it('should test int null', function(done) {
    execSql(done, TYPES.Int, null);
  });

  it('should test var char', function(done) {
    execSql(done, TYPES.VarChar, 'qaz');
  });

  /* Per 2.2.5.4.3, lengths greater than 8000 only supported version 7.2 and beyond. */
  it('should test var char N', function(done) {
    execSql(done, TYPES.VarChar, 'qaz', null, { length: 8000 });
  });

  it('should test var char N_7_2 and later', function(done) {
    execSql(done, TYPES.VarChar, 'qaz', '7_2', { length: 8001 });
  });

  it('should test var char empty string', function(done) {
    execSql(done, TYPES.VarChar, '');
  });

  it('should test var char null', function(done) {
    execSql(done, TYPES.VarChar, null);
  });

  it('should test varchar max', function(done) {
    let longString = '';
    for (
      let i = 1, end = 10 * 1000, asc = 1 <= end;
      asc ? i <= end : i >= end;
      asc ? i++ : i--
    ) {
      longString += 'x';
    }

    execSql(done, TYPES.VarChar, longString, '7_2');
  });

  it('should test varchar max empty string', function(done) {
    execSql(done, TYPES.VarChar, '', null, { length: 8000 });
  });

  it('should test varchar max empty string 7_2 and later', function(done) {
    execSql(done, TYPES.VarChar, '', '7_2', { length: 8001 });
  });

  it('should test nvarchar', function(done) {
    execSql(done, TYPES.NVarChar, 'qaz');
  });

  /*
  Per 2.2.5.4.3, lengths greater than 8000 only supported version 7.2 and
  beyond. Since NVarChar is unicode, that'd be 4000. More explict in:
  https://msdn.microsoft.com/en-us/library/ms186939.aspx
  */
  it('should test nvarcharN', function(done) {
    execSql(done, TYPES.NVarChar, 'qaz', null, { length: 4000 });
  });

  it('should test nvarcharN 7_2 and later', function(done) {
    execSql(done, TYPES.NVarChar, 'qaz', '7_2', { length: 4001 });
  });

  it('should test nvarchar empty string', function(done) {
    execSql(done, TYPES.NVarChar, '');
  });

  it('should test nvarchar null', function(done) {
    execSql(done, TYPES.NVarChar, null);
  });

  it('should test nvarchar max', function(done) {
    let longString = '';
    for (
      let i = 1, end = 10 * 1000, asc = 1 <= end;
      asc ? i <= end : i >= end;
      asc ? i++ : i--
    ) {
      longString += 'x';
    }

    execSql(done, TYPES.NVarChar, longString, '7_2');
  });

  it('should test nvarchar max emtpy string', function(done) {
    execSql(done, TYPES.NVarChar, '', null, { length: 4000 });
  });

  it('should test nvarchar max empty string 7_2 and later', function(done) {
    execSql(done, TYPES.NVarChar, '', '7_2', { length: 4001 });
  });

  it('should test char', function(done) {
    execSql(done, TYPES.Char, 'qaz');
  });

  it('should test charN', function(done) {
    execSql(done, TYPES.Char, 'qaz', null, { length: 3 });
  });

  it('should test charNull', function(done) {
    execSql(done, TYPES.Char, null);
  });

  it('should test NChar', function(done) {
    execSql(done, TYPES.NChar, 'qaz');
  });

  it('should test NCharN', function(done) {
    execSql(done, TYPES.NChar, 'qaz', null, { length: 3 });
  });

  it('should test NCharNull', function(done) {
    execSql(done, TYPES.NChar, null);
  });

  describe('`ntext`', function() {
    it('should handle `null` values', function(done) {
      execSql(done, TYPES.NText, null);
    });

    it('should handle empty strings', function(done) {
      execSql(done, TYPES.NText, '');
    });

    it('should handle short strings', function(done) {
      execSql(done, TYPES.NText, 'small');
    });

    it('should handle large strings', function(done) {
      execSql(done, TYPES.NText, new Array(500000).join('x'));
    });

    it('should handle multibyte characters', function(done) {
      execSql(done, TYPES.NText, 'some text 中文');
    });
  });

  it('should test textNull', function(done) {
    execSql(done, TYPES.Text, null);
  });

  it('should test textEmtpy', function(done) {
    execSql(done, TYPES.Text, '');
  });

  it('should test text small', function(done) {
    execSql(done, TYPES.Text, 'small');
  });

  it('should test text large', function(done) {
    const dBuf = Buffer.alloc(500000);
    dBuf.fill('x');
    execSql(done, TYPES.Text, dBuf.toString());
  });

  describe('´time´', function() {
    it('should handle `null` values', function(done) {
      execSql(done, TYPES.Time, null, '7_3_A', null);
    });

    it('ignores the date part of given `Date` values', function(done) {
      execSql(done, TYPES.Time, new Date('2000-02-19T12:34:56Z'), '7_3_A', null, new Date('1970-01-01T12:34:56Z'));
    });

    it('should handle `string` values', function(done) {
      execSql(done, TYPES.Time, '1970-01-01T12:34:56Z', '7_3_A', null, '12:34:56.0000000', true);
    });

    const testTime = Object.assign(new Date('1970-01-01T00:00:00Z'), { nanosecondDelta: 0.1111111 });

    it('should test time', function(done) {
      execSql(done, TYPES.Time, testTime, '7_3_A', null, '00:00:00.1111111', true);
    });

    it('should test time1', function(done) {
      execSql(done, TYPES.Time, testTime, '7_3_A', { scale: 1 }, '00:00:00.1', true);
    });

    it('should test time2', function(done) {
      execSql(done, TYPES.Time, testTime, '7_3_A', { scale: 2 }, '00:00:00.11', true);
    });

    it('should test time3', function(done) {
      execSql(done, TYPES.Time, testTime, '7_3_A', { scale: 3 }, '00:00:00.111', true);
    });

    it('should test time4', function(done) {
      execSql(done, TYPES.Time, testTime, '7_3_A', { scale: 4 }, '00:00:00.1111', true);
    });

    it('should test time5', function(done) {
      execSql(done, TYPES.Time, testTime, '7_3_A', { scale: 5 }, '00:00:00.11111', true);
    });

    it('should test time 6', function(done) {
      execSql(done, TYPES.Time, testTime, '7_3_A', { scale: 6 }, '00:00:00.111111', true);
    });

    it('should test time7', function(done) {
      execSql(done, TYPES.Time, testTime, '7_3_A', { scale: 7 }, '00:00:00.1111111', true);
    });
  });

  describe('`smalldatetime`', function() {
    it('should handle `Date` values', function(done) {
      execSql(
        done,
        TYPES.SmallDateTime,
        new Date('December 4, 2011 10:04:00')
      );
    });

    it('should handle `null` values', function(done) {
      execSql(done, TYPES.SmallDateTime, null);
    });

    it('should handle `string` values', function(done) {
      execSql(done, TYPES.SmallDateTime, '2015-10-31 00:00:00', undefined, undefined, new Date('2015-10-31 00:00:00'));
    });
  });

  describe('`datetime`', function() {
    it('should handle `Date` values', function(done) {
      execSql(done, TYPES.DateTime, new Date('December 4, 2011 10:04:23'));
    });

    it('should handle `null` values', function(done) {
      execSql(done, TYPES.DateTime, null);
    });

    it('should handle `string` values', function(done) {
      execSql(done, TYPES.DateTime, '2015-10-31 00:00:00', undefined, undefined, new Date('2015-10-31 00:00:00'));
    });

    // The tests below validate DateTime precision on the input side, as described in
    //  the section "Rounding of datetime Fractional Second Precision" from
    // https://msdn.microsoft.com/en-us/library/ms187819.aspx
    it('should test date time precision_0', function(done) {
      execSql(
        done,
        TYPES.DateTime,
        new Date('January 1, 1998 23:59:59.990'),
        null,
        null,
        new Date('January 1, 1998 23:59:59.990')
      );
    });

    it('should test date time precision_1', function(done) {
      execSql(
        done,
        TYPES.DateTime,
        new Date('January 1, 1998 23:59:59.991'),
        null,
        null,
        new Date('January 1, 1998 23:59:59.990')
      );
    });

    it('should test date time precision_2', function(done) {
      execSql(
        done,
        TYPES.DateTime,
        new Date('January 1, 1998 23:59:59.992'),
        null,
        null,
        new Date('January 1, 1998 23:59:59.993')
      );
    });

    it('should test date time precision_3', function(done) {
      execSql(
        done,
        TYPES.DateTime,
        new Date('January 1, 1998 23:59:59.993'),
        null,
        null,
        new Date('January 1, 1998 23:59:59.993')
      );
    });

    it('should test date time precision_4', function(done) {
      execSql(
        done,
        TYPES.DateTime,
        new Date('January 1, 1998 23:59:59.994'),
        null,
        null,
        new Date('January 1, 1998 23:59:59.993')
      );
    });

    it('should test date time precision_5', function(done) {
      execSql(
        done,
        TYPES.DateTime,
        new Date('January 1, 1998 23:59:59.995'),
        null,
        null,
        new Date('January 1, 1998 23:59:59.997')
      );
    });

    it('should test date time precision_6', function(done) {
      execSql(
        done,
        TYPES.DateTime,
        new Date('January 1, 1998 23:59:59.996'),
        null,
        null,
        new Date('January 1, 1998 23:59:59.997')
      );
    });

    it('should test date time precision_7', function(done) {
      execSql(
        done,
        TYPES.DateTime,
        new Date('January 1, 1998 23:59:59.997'),
        null,
        null,
        new Date('January 1, 1998 23:59:59.997')
      );
    });

    it('should test date time precison_8', function(done) {
      execSql(
        done,
        TYPES.DateTime,
        new Date('January 1, 1998 23:59:59.998'),
        null,
        null,
        new Date('January 1, 1998 23:59:59.997')
      );
    });

    it('should test date time precision_9 sec flip', function(done) {
      execSql(
        done,
        TYPES.DateTime,
        new Date('January 1, 1998 23:59:58.999'),
        null,
        null,
        new Date('January 1, 1998 23:59:59.000')
      );
    });

    it('should test date time precision_9 min flip', function(done) {
      execSql(
        done,
        TYPES.DateTime,
        new Date('January 1, 1998 23:58:59.999'),
        null,
        null,
        new Date('January 1, 1998 23:59:00.000')
      );
    });

    it('should test date time precision_9 hr flip', function(done) {
      execSql(
        done,
        TYPES.DateTime,
        new Date('January 1, 1998 22:59:59.999'),
        null,
        null,
        new Date('January 1, 1998 23:00:00.000')
      );
    });

    it('should test date time precision_9 hr flip', function(done) {
      execSql(
        done,
        TYPES.DateTime,
        new Date('January 1, 1998 23:59:59.999'),
        null,
        null,
        new Date('January 2, 1998 00:00:00.000')
      );
    });
  });

  describe('`datetime2`', function() {
    it('should handle `Date` values', function(done) {
      execSql(
        done,
        TYPES.DateTime2,
        new Date('December 4, 2011 10:04:23'),
        '7_3_A'
      );
    });

    it('should handle `null` values', function(done) {
      execSql(done, TYPES.DateTime2, null, '7_3_A');
    });

    it('should correctly handle `Date` values with high precision', function(done) {
      const value = new Date(2019, 11, 19, 23, 59, 59, 997);
      execSql(done, TYPES.DateTime2, value, '7_3_A', undefined, '2019-12-19 23:59:59.9970000', true, { useUTC: false });
    });

    it('should correctly handle `Date` values with high precision', function(done) {
      const value = new Date(2019, 11, 19, 23, 59, 59, 997);
      execSql(done, TYPES.DateTime2, value, '7_3_A', undefined, undefined, undefined, { useUTC: false });
    });

    it('should correctly handle `Date` values with high precision', function(done) {
      const value = new Date(2019, 11, 19, 23, 59, 59, 998);
      execSql(done, TYPES.DateTime2, value, '7_3_A', undefined, '2019-12-19 23:59:59.9980000', true, { useUTC: false });
    });

    it('should correctly handle `Date` values with high precision', function(done) {
      const value = new Date(2019, 11, 19, 23, 59, 59, 998);
      execSql(done, TYPES.DateTime2, value, '7_3_A', undefined, undefined, undefined, { useUTC: false });
    });

    it('should handle `string` values', function(done) {
      execSql(
        done,
        TYPES.DateTime2,
        'December 4, 2011 10:04:23',
        '7_3_A',
        null,
        new Date('December 4, 2011 10:04:23')
      );
    });
  });

  describe('`datetimeoffset`', function() {
    it('should handle `Date` values', function(done) {
      execSql(
        done,
        TYPES.DateTimeOffset,
        new Date(Date.UTC(2014, 1, 14, 17, 59, 59, 999)),
        '7_3_A'
      );
    });

    it('should handle `null` values', function(done) {
      execSql(done, TYPES.DateTimeOffset, null, '7_3_A');
    });

    it('should handle `string` values', function(done) {
      execSql(
        done,
        TYPES.DateTimeOffset,
        'December 4, 2011 10:04:23',
        '7_3_A',
        null,
        new Date('December 4, 2011 10:04:23')
      );
    });
  });

  it('should test output bit true', function(done) {
    execSqlOutput(done, TYPES.Bit, true);
  });

  it('should test output bit false', function(done) {
    execSqlOutput(done, TYPES.Bit, false);
  });

  it('should test ouput bit null', function(done) {
    execSqlOutput(done, TYPES.Bit, null);
  });

  it('should test output tiny int', function(done) {
    execSqlOutput(done, TYPES.TinyInt, 3);
  });

  it('should test output tiny int large', function(done) {
    execSqlOutput(done, TYPES.TinyInt, 252);
  });

  it('should test output tiny int null', function(done) {
    execSqlOutput(done, TYPES.TinyInt, null);
  });

  it('should test output small int', function(done) {
    execSqlOutput(done, TYPES.SmallInt, 3);
  });

  it('should test output small int null', function(done) {
    execSqlOutput(done, TYPES.SmallInt, null);
  });

  it('should test output int', function(done) {
    execSqlOutput(done, TYPES.Int, 3);
  });

  it('should test output big int', function(done) {
    execSqlOutput(done, TYPES.BigInt, 9007199254740991);
  });

  it('should test output big int 1', function(done) {
    execSqlOutput(done, TYPES.BigInt, 1);
  });

  it('should test output big int small', function(done) {
    execSqlOutput(done, TYPES.BigInt, -9007199254740991);
  });

  it('should test output big int small 1', function(done) {
    execSqlOutput(done, TYPES.BigInt, -1);
  });


  it('should test output float', function(done) {
    execSqlOutput(done, TYPES.Float, 9654.2546456567565767644);
  });

  it('UniqueIdentifier as output parameter when `lowerCaseGuids` option is `false`', function(done) {
    execSqlOutput(done, TYPES.UniqueIdentifier, '01234567-89AB-CDEF-0123-456789ABCDEF', undefined, { lowerCaseGuids: false });
  });

  it('UniqueIdentifier as output parameter when `lowerCaseGuids` option is `true`', function(done) {
    execSqlOutput(done, TYPES.UniqueIdentifier, '01234567-89ab-cdef-0123-456789abcdef', undefined, { lowerCaseGuids: true });
  });

  it('should output int null', function(done) {
    execSqlOutput(done, TYPES.Int, null);
  });

  it('should output varchar', function(done) {
    execSqlOutput(done, TYPES.VarChar, 'qwerty');
  });

  it('should output var char null', function(done) {
    execSqlOutput(done, TYPES.VarChar, null);
  });

  it('should output NVarChar', function(done) {
    execSqlOutput(done, TYPES.NVarChar, 'qwerty');
  });

  it('should output NVarChar null', function(done) {
    execSqlOutput(done, TYPES.NVarChar, null);
  });

  it('should output small date time', function(done) {
    execSqlOutput(
      done,
      TYPES.SmallDateTime,
      new Date('December 4, 2011 10:04:00')
    );
  });

  it('should output small date time null', function(done) {
    execSqlOutput(done, TYPES.SmallDateTime, null);
  });

  it('should output date time', function(done) {
    execSqlOutput(
      done,
      TYPES.DateTime,
      new Date('December 4, 2011 10:04:23')
    );
  });

  it('should output date time null', function(done) {
    execSqlOutput(done, TYPES.DateTime, null);
  });

  // The tests below validate DateTime precision on the output side, as described in
  //  the section "Rounding of datetime Fractional Second Precision" from
  // https://msdn.microsoft.com/en-us/library/ms187819.aspx
  it('should output date precision_0', function(done) {
    execSqlOutput(
      done,
      TYPES.DateTime,
      new Date('January 1, 1998 23:59:59.990'),
      new Date('January 1, 1998 23:59:59.990')
    );
  });

  it('should output date precision_1', function(done) {
    execSqlOutput(
      done,
      TYPES.DateTime,
      new Date('January 1, 1998 23:59:59.991'),
      new Date('January 1, 1998 23:59:59.990')
    );
  });

  it('should output date precision_2', function(done) {
    execSqlOutput(
      done,
      TYPES.DateTime,
      new Date('January 1, 1998 23:59:59.992'),
      new Date('January 1, 1998 23:59:59.993')
    );
  });

  it('should output date precision_3', function(done) {
    execSqlOutput(
      done,
      TYPES.DateTime,
      new Date('January 1, 1998 23:59:59.993'),
      new Date('January 1, 1998 23:59:59.993')
    );
  });

  it('should output date precision_4', function(done) {
    execSqlOutput(
      done,
      TYPES.DateTime,
      new Date('January 1, 1998 23:59:59.994'),
      new Date('January 1, 1998 23:59:59.993')
    );
  });

  it('should output date precision_5', function(done) {
    execSqlOutput(
      done,
      TYPES.DateTime,
      new Date('January 1, 1998 23:59:59.995'),
      new Date('January 1, 1998 23:59:59.997')
    );
  });

  it('should output date precision_6', function(done) {
    execSqlOutput(
      done,
      TYPES.DateTime,
      new Date('January 1, 1998 23:59:59.996'),
      new Date('January 1, 1998 23:59:59.997')
    );
  });

  it('should output date precision_7', function(done) {
    execSqlOutput(
      done,
      TYPES.DateTime,
      new Date('January 1, 1998 23:59:59.997'),
      new Date('January 1, 1998 23:59:59.997')
    );
  });

  it('should test output date precision_8', function(done) {
    execSqlOutput(
      done,
      TYPES.DateTime,
      new Date('January 1, 1998 23:59:59.998'),
      new Date('January 1, 1998 23:59:59.997')
    );
  });

  it('should output date precision_9_sec_flip', function(done) {
    execSqlOutput(
      done,
      TYPES.DateTime,
      new Date('January 1, 1998 23:59:58.999'),
      new Date('January 1, 1998 23:59:59.000')
    );
  });

  it('should output date precision_9_min_flip', function(done) {
    execSqlOutput(
      done,
      TYPES.DateTime,
      new Date('January 1, 1998 23:58:59.999'),
      new Date('January 1, 1998 23:59:00.000')
    );
  });

  it('should output date precision_9_hr_flip', function(done) {
    execSqlOutput(
      done,
      TYPES.DateTime,
      new Date('January 1, 1998 22:59:59.999'),
      new Date('January 1, 1998 23:00:00.000')
    );
  });

  it('supports TVP values', function(done) {
    const config = getConfig();

    if (process.env.TEDIOUS_TDS_VERSION && process.env.TEDIOUS_TDS_VERSION < '7_3_A') {
      this.skip();
    }

    const connection = new Connection(config);

    if (process.env.TEDIOUS_DEBUG) {
      connection.on('debug', console.log);
    }

    connection.connect(function(err) {
      if (err) {
        return done(err);
      }

      async.series([
        (next: (err?: Error | null) => void) => {
          connection.execSqlBatch(new Request(`
            BEGIN TRY
              DROP TYPE TediousTestType
            END TRY
            BEGIN CATCH
            END CATCH
          `, next));
        },
        (next: (err?: Error | null) => void) => {
          connection.execSqlBatch(new Request(`
            CREATE TYPE TediousTestType AS TABLE (
              a bit,
              b tinyint,
              c smallint,
              d int,
              e bigint,
              f real,
              g float,
              h varchar(100),
              i nvarchar(100),
              j datetime
            )
          `, next));
        }
      ], (err) => {
        if (err) {
          return done(err);
        }

        const request = new Request('select * from @param', function(err) {
          if (err) {
            return done(err);
          }

          connection.close();
        });

        request.addParameter('param', TYPES.TVP, {
          name: 'TediousTestType',

          columns: [
            {
              name: 'a',
              type: TYPES.Bit
            },
            {
              name: 'b',
              type: TYPES.TinyInt
            },
            {
              name: 'c',
              type: TYPES.SmallInt
            },
            {
              name: 'd',
              type: TYPES.Int
            },
            {
              name: 'e',
              type: TYPES.BigInt
            },
            {
              name: 'f',
              type: TYPES.Real
            },
            {
              name: 'g',
              type: TYPES.Float
            },
            {
              name: 'h',
              type: TYPES.VarChar,
              length: 100
            },
            {
              name: 'i',
              type: TYPES.NVarChar,
              length: 100
            },
            {
              name: 'j',
              type: TYPES.DateTime,
              length: 100
            }
          ],
          rows: [
            [
              false,
              1,
              2,
              3,
              4,
              5.5,
              6.6,
              'asdf',
              'asdf',
              new Date(Date.UTC(2014, 0, 1))
            ]
          ]
        });

        request.on('doneInProc', function(rowCount, more) {
          assert.isTrue(more);
          assert.strictEqual(rowCount, 1);
        });

        request.on('row', function(columns) {
          assert.strictEqual(columns.length, 10);
          assert.strictEqual(columns[0].value, false);
          assert.strictEqual(columns[1].value, 1);
          assert.strictEqual(columns[2].value, 2);
          assert.strictEqual(columns[3].value, 3);
          assert.strictEqual(columns[4].value, '4');
          assert.strictEqual(columns[5].value, 5.5);
          assert.strictEqual(columns[6].value, 6.6);
          assert.strictEqual(columns[7].value, 'asdf');
          assert.strictEqual(columns[8].value, 'asdf');
          assert.deepEqual(columns[9].value, new Date(Date.UTC(2014, 0, 1)));
        });

        connection.on('end', function() {
          done();
        });

        connection.execSql(request);
      });
    });
  });

  // This test fails on the version of SQL Server in AppVeyor.
  // exports.outputDatePrecision_9_day_flip = (test) ->
  //  execSqlOutput(test, TYPES.DateTime, new Date('January 1, 1998 23:59:59.999'), new Date('January 2, 1998 00:00:00.000'))
  it('should test multiple parameters', function(done) {
    const config = getConfig();

    const request = new Request('select @param1, @param2', function(err) {
      assert.ifError(err);

      connection.close();
    });

    request.addParameter('param1', TYPES.Int, 3);
    request.addParameter('param2', TYPES.VarChar, 'qwerty');

    request.on('doneInProc', function(rowCount, more) {
      assert.isTrue(more);
      assert.strictEqual(rowCount, 1);
    });

    request.on('row', function(columns) {
      assert.strictEqual(columns.length, 2);
      assert.strictEqual(columns[0].value, 3);
      assert.strictEqual(columns[1].value, 'qwerty');
    });

    const connection = new Connection(config);

    connection.connect(function(err) {
      assert.ifError(err);
      connection.execSql(request);
    });

    connection.on('end', function() {
      done();
    });

    if (process.env.TEDIOUS_DEBUG) {
      connection.on('debug', console.log);
    }
  });

  it('should call procedure with parameters', function(done) {
    const config = getConfig();

    const setupSql = `\
exec('create procedure #__test5
  @in BINARY(4),
  @in2 BINARY(4) = NULL,
  @in3 VARBINARY(MAX),
  @in4 VARBINARY(MAX) = NULL,
  @in5 IMAGE,
  @in6 IMAGE = NULL,
  @out BINARY(4) = NULL OUTPUT,
  @out2 VARBINARY(MAX) = NULL OUTPUT
as
begin

  set nocount on

  select CAST( 123456 AS BINARY(4) ) as ''bin'', @in as ''in'', @in2 as ''in2'', @in3 as ''in3'', @in4 as ''in4'', @in5 as ''in5'', @in6 as ''in6''

  set @out = @in
  set @out2 = @in3

  return 0

end')\
`;

    let request = new Request(setupSql, function(err) {
      assert.ifError(err);

      request = new Request('#__test5', function(err) {
        assert.ifError(err);

        connection.close();
      });

      const sample = Buffer.from([0x00, 0x01, 0xe2, 0x40]);

      request.addParameter('in', TYPES.Binary, sample);
      request.addParameter('in2', TYPES.Binary, null);
      request.addParameter('in3', TYPES.VarBinary, sample);
      request.addParameter('in4', TYPES.VarBinary, null);
      request.addParameter('in5', TYPES.Image, sample);
      request.addParameter('in6', TYPES.Image, null);
      request.addOutputParameter('out', TYPES.Binary, null, { length: 4 });
      request.addOutputParameter('out2', TYPES.VarBinary);

      request.on('doneInProc', function(rowCount, more) {
        assert.strictEqual(rowCount, undefined);
        assert.isTrue(more);
      });

      request.on('row', function(columns) {
        assert.strictEqual(columns.length, 7);
        assert.deepEqual(columns[0].value, sample);
        assert.deepEqual(columns[1].value, sample);
        assert.strictEqual(columns[2].value, null);
        assert.deepEqual(columns[3].value, sample);
        assert.strictEqual(columns[4].value, null);
        assert.deepEqual(columns[5].value, sample);
        assert.strictEqual(columns[6].value, null);
      });

      connection.callProcedure(request);
    });

    const connection = new Connection(config);

    connection.connect(function(err) {
      assert.ifError(err);
      connection.execSqlBatch(request);
    });

    connection.on('end', function() {
      done();
    });

    if (process.env.TEDIOUS_DEBUG) {
      connection.on('debug', console.log);
    }
  });

  describe('`binary`', function() {
    // https://github.com/tediousjs/tedious/issues/1812
    it('infers the length from the value when the length is 0', function(done) {
      execSql(done, TYPES.Binary, Buffer.from('JP'), undefined, { length: 0 });
    });

    it('infers the length from the value when the length is NaN', function(done) {
      execSql(done, TYPES.Binary, Buffer.from('JP'), undefined, { length: NaN });
    });

    it('pads a value shorter than the declared length', function(done) {
      execSql(done, TYPES.Binary, Buffer.from('JP'), undefined, { length: 4 }, Buffer.from('4a500000', 'hex'));
    });

    it('truncates a value longer than the declared length', function(done) {
      execSql(done, TYPES.Binary, Buffer.from('JP'), undefined, { length: 1 }, Buffer.from('J'));
    });

    it('sends an empty value', function(done) {
      execSql(done, TYPES.Binary, Buffer.alloc(0), undefined, undefined, Buffer.from([0x00]));
    });
  });
});

describe('`vector` parameters', function() {
  const Float16Array = (globalThis as { Float16Array?: new (values: number[]) => ArrayLike<number> }).Float16Array;
  let connection: Connection;

  function connect(options = {}): Promise<Connection> {
    return new Promise((resolve, reject) => {
      const config = getConfig();
      const newConnection = new Connection({ ...config, options: { ...config.options, vectorTypeSupport: 'v2', ...options } });
      newConnection.connect((err) => (err ? reject(err) : resolve(newConnection)));
    });
  }

  function execSqlRequest(connection: Connection, sql: string, addParameters: (request: Request) => void) {
    return new Promise<{ row: Array<{ value: any, metadata: any }>, outputs: { [name: string]: { value: any, metadata: any } } }>((resolve, reject) => {
      let row: Array<{ value: any, metadata: any }> = [];
      const outputs: { [name: string]: { value: any, metadata: any } } = {};
      const request = new Request(sql, (err) => (err ? reject(err) : resolve({ row, outputs })));
      request.on('row', (columns) => {
        row = columns;
      });
      request.on('returnValue', (name, value, metadata) => {
        outputs[name] = { value, metadata };
      });
      addParameters(request);
      connection.execSql(request);
    });
  }

  function close(connection: Connection): Promise<void> {
    return new Promise((resolve) => {
      connection.on('end', () => resolve());
      connection.close();
    });
  }

  beforeEach(async function() {
    connection = await connect();
  });

  afterEach(async function() {
    await close(connection);
  });

  it('rejects vector parameters without negotiated vector support', async function() {
    const off = await connect({ vectorTypeSupport: 'off' });
    try {
      let error: any;
      try {
        await execSqlRequest(off, 'SELECT @v', (request) => request.addParameter('v', TYPES.Vector, new Float32Array([1, 2, 3])));
      } catch (err) {
        error = err;
      }

      assert.strictEqual(error?.code, 'EVECTORNOTSUPPORTED');
    } finally {
      await close(off);
    }
  });

  it('rejects invalid vector parameters without sending them', async function() {
    for (const [value, options, message] of [
      [new Float32Array([1, NaN, 3]), undefined, 'the element at index 1 is not a finite number'],
      [null, undefined, 'must be specified with the `length` option'],
      [[1, 2, 3], undefined, 'must be a Float32Array or a Float16Array']
    ] as const) {
      let error: any;
      try {
        await execSqlRequest(connection, 'SELECT @v', (request) => request.addParameter('v', TYPES.Vector, value, options));
      } catch (err) {
        error = err;
      }

      assert.strictEqual(error?.code, 'EPARAM');
      assert.include(error.message, message);
    }

    // The connection is still usable.
    const { row } = await execSqlRequest(connection, 'SELECT @v', (request) => request.addParameter('v', TYPES.Int, 1));
    assert.strictEqual(row[0].value, 1);
  });

  describe('with vector support negotiated', function() {
    beforeEach(async function() {
      await requireVectorSupport(this, connection);
    });

    it('sends float32 vectors', async function() {
      const { row } = await execSqlRequest(connection, 'SELECT @v, @n', (request) => {
        request.addParameter('v', TYPES.Vector, new Float32Array([0.1, 2.5, -3]));
        // A `null` vector needs its number of dimensions.
        request.addParameter('n', TYPES.Vector, null, { length: 3 });
      });

      assert.instanceOf(row[0].value, Float32Array);
      assert.deepEqual(Array.from(row[0].value), [Math.fround(0.1), 2.5, -3]);
      assert.isNull(row[1].value);
      assert.strictEqual(row[0].metadata.baseType, 'float32');
      assert.strictEqual(row[0].metadata.dimensions, 3);
      assert.isUndefined(row[0].metadata.precision);
    });

    it('returns vector output parameters', async function() {
      const { outputs } = await execSqlRequest(connection, 'SET @out = @in', (request) => {
        request.addParameter('in', TYPES.Vector, new Float32Array([1, 2.5, -3]));
        request.addOutputParameter('out', TYPES.Vector, null, { length: 3 });
      });

      assert.instanceOf(outputs.out.value, Float32Array);
      assert.deepEqual(Array.from(outputs.out.value), [1, 2.5, -3]);
      assert.strictEqual(outputs.out.metadata.baseType, 'float32');
      assert.strictEqual(outputs.out.metadata.dimensions, 3);
    });

    it('sends float16 vectors', async function() {
    // `float16` vectors require vector support version 2 and `Float16Array`.
      if (connection.vectorSupportVersion < 2 || !Float16Array) {
        this.skip();
      }

      const { row, outputs } = await execSqlRequest(connection, 'SELECT @v; SET @out = @v', (request) => {
        request.addParameter('v', TYPES.Vector, new Float16Array([1, 2.5, -3]));
        request.addOutputParameter('out', TYPES.Vector, null, { length: 3, baseType: 'float16' });
      });

      assert.instanceOf(row[0].value, Float16Array);
      assert.deepEqual(Array.from(row[0].value), [1, 2.5, -3]);
      assert.strictEqual(row[0].metadata.baseType, 'float16');
      assert.instanceOf(outputs.out.value, Float16Array);
      assert.deepEqual(Array.from(outputs.out.value), [1, 2.5, -3]);
      assert.strictEqual(outputs.out.metadata.baseType, 'float16');
    });

    it('rejects float16 vector parameters with `vectorTypeSupport: \'v1\'`', async function() {
      const v1 = await connect({ vectorTypeSupport: 'v1' });
      try {
        assert.strictEqual(v1.vectorSupportVersion, 1);
        let error: any;
        try {
          await execSqlRequest(v1, 'SELECT @v', (request) => request.addParameter('v', TYPES.Vector, null, { length: 3, baseType: 'float16' }));
        } catch (err) {
          error = err;
        }

        assert.strictEqual(error?.code, 'EVECTORNOTSUPPORTED');
      } finally {
        await close(v1);
      }
    });
  });
});
