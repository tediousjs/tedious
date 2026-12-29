import { assert } from 'chai';
import { randomUUID } from 'node:crypto';

import Connection from '../../src/connection';
import Request from '../../src/request';
import { typeByName as TYPES } from '../../src/data-type';

import { debugOptionsFromEnv } from '../helpers/debug-options-from-env';
import { requireVectorSupport, serverHasVectorType } from '../helpers/vector-support';

import defaultConfig from '../config';

const config = {
  ...defaultConfig,
  options: {
    ...defaultConfig.options,
    textsize: 8 * 1024,
    debug: debugOptionsFromEnv(),
    tdsVersion: process.env.TEDIOUS_TDS_VERSION
  }
};

describe('Datatypes in results test', function() {
  function testDataType(expectedType: typeof TYPES[keyof typeof TYPES], cases: { [key: string]: [string, any] | [string, any, string] }, options: Partial<typeof config.options> = {}) {
    describe(expectedType.name, function() {
      let connection: Connection;

      beforeEach(function(done) {
        connection = new Connection({ ...config, options: { ...config.options, ...options } });

        connection.on('errorMessage', function(error) {
          console.log(`${error.number} : ${error.message}`);
        });

        if (process.env.TEDIOUS_DEBUG) {
          connection.on('debug', console.log);
        }

        connection.connect(done);
      });

      afterEach(function(done) {
        if (!connection.closed) {
          connection.on('end', done);
          connection.close();
        } else {
          done();
        }
      });

      for (const description in cases) {
        if (!cases.hasOwnProperty(description)) {
          continue;
        }

        const [sql, expectedValue, tdsVersion] = cases[description];

        if (tdsVersion && process.env.TEDIOUS_TDS_VERSION && tdsVersion > process.env.TEDIOUS_TDS_VERSION) {
          it.skip(description);
          continue;
        }

        it(description, function(done) {
          let rowProcessed = 0;
          const request = new Request(sql, done);

          request.on('row', function(columns) {
            const expectedRowVal = (expectedValue instanceof Array) ? expectedValue[rowProcessed++] : expectedValue;
            if (expectedRowVal instanceof Date) {
              assert.strictEqual(columns[0].value.getTime(), expectedRowVal.getTime());
            } else if (
              expectedRowVal instanceof Array ||
              expectedRowVal instanceof Buffer
            ) {
              assert.deepEqual(columns[0].value, expectedRowVal);
            } else {
              assert.strictEqual(columns[0].value, expectedRowVal);
            }
          });

          connection.execSqlBatch(request);
        });
      }
    });
  }

  describe('with `decimalAsString`', function() {
    const options = { decimalAsString: true };

    testDataType(TYPES.Decimal, {
      'should return a value beyond the precision of a number exactly': ["select cast('12345678901234567.123456789' as decimal(38, 9))", '12345678901234567.123456789'],
      'should return a value of scale 28 exactly': ["select cast('0.9999999999999999999999999999' as decimal(28, 28))", '0.9999999999999999999999999999'],
      'should return an integer above 2^53 exactly': ['select cast(9007199254740993 as decimal(19, 0))', '9007199254740993'],
      'should keep trailing zeros of the scale': ['select cast(0.5 as decimal(10, 2))', '0.50'],
      'should return negative zero as zero': ['select cast(-0.0 as decimal(5, 2))', '0.00'],
      'should return a value rounded by the server to scale 0': ['select cast(1.5 as decimal(9, 0))', '2'],
      'should return null': ['select cast(null as decimal(10, 2))', null]
    }, options);

    testDataType(TYPES.Numeric, {
      'should return the smallest value of precision 38 exactly': ["select cast('-99999999999999999999999999999999999999' as numeric(38, 0))", '-99999999999999999999999999999999999999'],
      'should return null': ['select cast(null as numeric(10, 2))', null]
    }, options);

    testDataType(TYPES.Money, {
      'should return the largest value exactly': ["select cast('922337203685477.5807' as money)", '922337203685477.5807'],
      'should return the smallest value exactly': ["select cast('-922337203685477.5808' as money)", '-922337203685477.5808'],
      'should return a negative value below one': ['select cast(-0.0001 as money)', '-0.0001'],
      'should return null': ['select cast(null as money)', null]
    }, options);

    testDataType(TYPES.SmallMoney, {
      'should return the smallest value exactly': ["select cast('-214748.3648' as smallmoney)", '-214748.3648'],
      'should return null': ['select cast(null as smallmoney)', null]
    }, options);

    testDataType(TYPES.Variant, {
      'should return a decimal inside a variant exactly': ["select cast(cast('-1234.5678' as decimal(20, 4)) as sql_variant)", '-1234.5678'],
      'should return money inside a variant exactly': ['select cast(cast(12.5 as money) as sql_variant)', '12.5000']
    }, options);
  });

  testDataType(TYPES.TinyInt, {
    'should handle small value': ['select cast(8 as tinyint)', 8],
    'should handle large value': ['select cast(252 as tinyint)', 252],
    'should handle null value': ['select cast(null as tinyint)', null]
  });

  testDataType(TYPES.SmallInt, {
    'should test small value': ['select cast(8 as smallint)', 8],
    'should test negative value': ['select cast(-8 as smallint)', -8],
    'should test large value': ['select cast(1443 as smallint)', 1443],
    'should test null value': ['select cast(null as smallint)', null]
  });

  testDataType(TYPES.Int, {
    'should test int': ['select cast(8 as int)', 8],
    'should test int null': ['select cast(null as int)', null]
  });

  testDataType(TYPES.Real, {
    'should test real': ['select cast(9.5 as real)', 9.5],
    'should test real null': ['select cast(null as real)', null]
  });

  testDataType(TYPES.Float, {
    'should test float': ['select cast(9.5 as float)', 9.5],
    'should test float null': ['select cast(null as float)', null]
  });

  testDataType(TYPES.BigInt, {
    'should test big int': ['select cast(8 as bigint)', '8'],
    'should test negative big int': ['select cast(-8 as bigint)', '-8'],
    'should test big int null': ['select cast(null as bigint)', null],
  });

  testDataType(TYPES.Bit, {
    'should test bit false': ["select cast('false' as bit)", false],
    'should test bit true': ["select cast('true' as bit)", true],
    'should test bit null': ['select cast(null as bit)', null]
  });

  testDataType(TYPES.DateTime, {
    'should test date time': [
      "select cast('2011-12-4 10:04:23' as datetime)",
      new Date('December 4, 2011 10:04:23 GMT')
    ],

    'should test date time null': ['select cast(null as datetime)', null],

    // The tests below validates DateTime precision as described in the section
    // "Rounding of datetime Fractional Second Precision" from
    // https://msdn.microsoft.com/en-us/library/ms187819.aspx
    'should test date time precision_0': [
      "select cast('1998-1-1 23:59:59.990' as datetime)",
      new Date('January 1, 1998 23:59:59.990 GMT')
    ],

    'should test date time precision_1': [
      "select cast('1998-1-1 23:59:59.991' as datetime)",
      new Date('January 1, 1998 23:59:59.990 GMT')
    ],

    'should test date time precision_2': [
      "select cast('1998-1-1 23:59:59.992' as datetime)",
      new Date('January 1, 1998 23:59:59.993 GMT')
    ],

    'should test date time precision_3': [
      "select cast('1998-1-1 23:59:59.993' as datetime)",
      new Date('January 1, 1998 23:59:59.993 GMT')
    ],

    'should test date time precision_4': [
      "select cast('1998-1-1 23:59:59.994' as datetime)",
      new Date('January 1, 1998 23:59:59.993 GMT')
    ],

    'should test date time precision_5': [
      "select cast('1998-1-1 23:59:59.995' as datetime)",
      new Date('January 1, 1998 23:59:59.997 GMT')
    ],

    'should test date time precision_6': [
      "select cast('1998-1-1 23:59:59.996' as datetime)",
      new Date('January 1, 1998 23:59:59.997 GMT')
    ],

    'should test date time precision_7': [
      "select cast('1998-1-1 23:59:59.997' as datetime)",
      new Date('January 1, 1998 23:59:59.997 GMT')
    ],

    'should test date time precision_8': [
      "select cast('1998-1-1 23:59:59.998' as datetime)",
      new Date('January 1, 1998 23:59:59.997 GMT')
    ],

    'should test date time precision_9': [
      "select cast('1998-1-1 23:59:59.999' as datetime)",
      new Date('January 2, 1998 00:00:00.000 GMT')
    ]
  });

  testDataType(TYPES.SmallDateTime, {
    'should test small date time': [
      "select cast('2011-12-4 10:04:23' as smalldatetime)",
      new Date('December 4, 2011 10:04:00 GMT')
    ],

    'should test small date time null': [
      'select cast(null as smalldatetime)', null
    ]
  });

  testDataType(TYPES.DateTime2, {
    'should test datetime2': [
      "select cast('2011-12-4 10:04:23' as datetime2)",
      new Date('December 4, 2011 10:04:23 +00'),
      '7_3_A'
    ],

    'should test datetime2 null': [
      'select cast(null as datetime2)', null, '7_3_A'
    ]
  });

  testDataType(TYPES.Time, {
    'should test time': [
      "select cast('10:04:23' as time)",
      new Date(Date.UTC(1970, 0, 1, 10, 4, 23)),
      '7_3_A'
    ],

    'should test time null': [
      'select cast(null as time)', null, '7_3_A'
    ]
  });

  testDataType(TYPES.Date, {
    'should test date': [
      "select cast('2014-03-08' as date)",
      new Date(Date.UTC(2014, 2, 8)),
      '7_3_A'
    ],

    'should test date null': [
      'select cast(null as date)', null, '7_3_A'
    ]
  });

  testDataType(TYPES.DateTimeOffset, {
    'should test datetimeoffset': [
      "select cast('2014-02-14 22:59:59.9999999 +05:00' as datetimeoffset)",
      new Date(Date.UTC(2014, 1, 14, 17, 59, 59, 999)),
      '7_3_A'
    ],

    'should test datetimeoffset null': [
      'select cast(null as datetimeoffset)', null
    ]
  });

  testDataType(TYPES.Numeric, {
    'should test numeric small value': [
      'select cast(9.3 as numeric(3,2))', 9.3
    ],

    'should test numeric large value': [
      'select cast(9876543.3456 as numeric(12,5))', 9876543.3456
    ],

    'should test numeric very large value': [
      'select cast(9876543219876543.3456 as numeric(25,5))',
      9876543219876543.3456
    ],

    'should test numeric extremely large value': [
      'select cast(98765432198765432198765432.3456 as numeric(35,5))',
      98765432198765432198765432.3456
    ],

    'should test numeric null': [
      'select cast(null as numeric(3,2))', null
    ]
  });

  testDataType(TYPES.SmallMoney, {
    'should test small money': ['select cast(1.22229 as smallmoney)', 1.2223],
    'should test small money negative': ['select cast(-1.22229 as smallmoney)', -1.2223],
    'should test small money null': ['select cast(null as smallmoney)', null]
  });

  testDataType(TYPES.Money, {
    'should test money': [
      'select cast(1.22229 as money)',
      1.2223
    ],

    'should test money negative': [
      'select cast(-1.22229 as money)',
      -1.2223
    ],

    'should test money large': [
      'select cast(123456789012345.11 as money)',
      123456789012345.11
    ],

    'should test money large negative': [
      'select cast(-123456789012345.11 as money)',
      -123456789012345.11
    ],

    'should test money null': [
      'select cast(null as money)',
      null
    ]
  });

  testDataType(TYPES.VarChar, {
    'should test varchar': ["select cast('abcde' as varchar(10))", 'abcde'],
    'should test varchar empty': ["select cast('' as varchar(10))", ''],
    'should test varchar null': ['select cast(null as varchar(10))', null],

    // The codepage used is WINDOWS-1251.
    'should test varchar collation': [
      `create table #tab1 (col1 nvarchar(10) collate Cyrillic_General_CS_AS);
       insert into #tab1 values(N'abcdШ');
       select cast(col1 as varchar(10)) from #tab1`,
      'abcdШ'
    ],

    'should test varchar(max)': [
      "select cast('abc' as varchar(max))",
      'abc',
      '7_2'
    ],

    'should test varchar(max) null': [
      'select cast(null as varchar(max))',
      null,
      '7_2'
    ],

    'should test varchar(max) long as text size': [
      `select cast('${'x'.repeat(config.options.textsize)}' as varchar(max))`,
      'x'.repeat(config.options.textsize),
      '7_2'
    ],

    'should test varchar(max) larger than text size': [
      `select cast('${'x'.repeat(config.options.textsize + 10)}' as varchar(max))`,
      'x'.repeat(config.options.textsize),
      '7_2'
    ]
  });

  testDataType(TYPES.NVarChar, {
    'should test nvarchar': [
      "select cast('abc' as nvarchar(10))",
      'abc'
    ],

    'should test nvarchar null': [
      'select cast(null as nvarchar(10))',
      null
    ],

    'should test nvarchar(max)': [
      "select cast('abc' as nvarchar(max))", 'abc', '7_2'
    ],

    'should test nvarchar(max) null': [
      'select cast(null as nvarchar(max))', null, '7_2'
    ]
  });

  testDataType(TYPES.VarBinary, {
    'should test varbinary': [
      'select cast(0x1234 as varbinary(4))',
      Buffer.from([0x12, 0x34])
    ],

    'should test varbinary null': [
      'select cast(null as varbinary(10))', null
    ],

    'should test varbinary(max)': [
      'select cast(0x1234 as varbinary(max))',
      Buffer.from([0x12, 0x34]),
      '7_2'
    ],

    'should test varbinary(max) null': [
      'select cast(null as varbinary(max))', null, '7_2'
    ]
  });

  testDataType(TYPES.Binary, {
    'should test binary': [
      'select cast(0x1234 as binary(4))',
      Buffer.from([0x12, 0x34, 0x00, 0x00])
    ],

    'should test binary null': [
      'select cast(null as binary(10))', null
    ]
  });

  testDataType(TYPES.Char, {
    'should test char': [
      "select cast('abc' as char(5))", 'abc  '
    ],

    'should test char null': [
      'select cast(null as char(5))', null
    ]
  });

  testDataType(TYPES.NChar, {
    'should test nchar': [
      "select cast('abc' as nchar(5))", 'abc  '
    ],

    'should test nchar null': [
      'select cast(null as nchar(5))', null
    ]
  });

  testDataType(TYPES.Text, {
    'should test text': [
      "select cast('abc' as text) as text", 'abc'
    ],

    'should test text emtpy': [
      "select cast('' as text) as text", ''
    ],

    'should test text null': [
      'select cast(null as text) as text', null
    ]
  });

  testDataType(TYPES.NText, {
    'should test text': [
      "select cast('abc' as ntext) as text", 'abc'
    ],

    'should test text emtpy': [
      "select cast('' as ntext) as text", ''
    ],

    'should test text null': [
      'select cast(null as ntext) as text', null
    ]
  });

  testDataType(TYPES.Image, {
    'should test image': ['select cast(0x1234 as image)', Buffer.from([0x12, 0x34])],
    'should test image null': ['select cast(null as image)', null]
  });

  testDataType(TYPES.UniqueIdentifier, {
    'should test guid': [
      "select cast('01234567-89AB-CDEF-0123-456789ABCDEF' as uniqueidentifier)",
      '01234567-89AB-CDEF-0123-456789ABCDEF'
    ],

    'should test guid null': [
      'select cast(null as uniqueidentifier)', null
    ]
  });

  testDataType(TYPES.Variant, {
    'should test variant int': [
      'select cast(11 as sql_variant)', 11, '7_2'
    ],

    'should test variant numeric': [
      'select cast(11.16 as sql_variant)', 11.16, '7_2'
    ],

    'should test variant varchar': [
      "select cast('abc' as sql_variant)", 'abc', '7_2'
    ],

    'should test variant varbinary': [
      'select cast(cast(0x1234 as varbinary(16)) as sql_variant)',
      Buffer.from([0x12, 0x34]),
      '7_2'
    ],

    'should test variant datetimeoffset': [
      "select cast(cast('2014-02-14 22:59:59.9999999 +05:00' as datetimeoffset) as sql_variant)",
      new Date(Date.UTC(2014, 1, 14, 17, 59, 59, 999)),
      '7_3_A'
    ],

    'should test variant nvarchar': [
      "select N'abcdШ' as sql_variant",
      'abcdШ'
    ],

    'should test variant decimal': [
      'select cast(cast(3148.29 as decimal(20,8)) as sql_variant)',
      3148.29
    ],

    'should test variant uniqueidentifier': [
      "select cast(cast('01234567-89AB-CDEF-0123-456789ABCDEF' as uniqueidentifier) as sql_variant)",
      '01234567-89AB-CDEF-0123-456789ABCDEF'
    ],

    'should test variant datetime': [
      "select cast(cast('2011-12-4 10:04:23' as datetime) as sql_variant)",
      new Date('December 4, 2011 10:04:23 GMT')
    ],

    'should test variant null': [
      'select cast(null as sql_variant)', null, '7_2'
    ]
  });

  testDataType(TYPES.Xml, {
    'should test xml': (() => {
      const xml = '<root><child attr="attr-value"/></root>';
      return [`select cast('${xml}' as xml)`, xml, '7_2'] as [string, string, string];
    })(),

    'should test xml null': [
      'select cast(null as xml)', null, '7_2'
    ],

    'should test xml with schema': (() => {
      // Cannot use temp tables, as schema collections as not available to them.
      // Schema must be created manually in database in order to make this done work properly (sql 2012)

      const xml = '<root/>';

      const schemaName = 'test_tedious_schema';
      const tableName = 'test_tedious_table';

      const schema = `
        <xsd:schema xmlns:xsd="http://www.w3.org/2001/XMLSchema">
          <xsd:element name="root">
          </xsd:element>
        </xsd:schema>
      `;

      const sql = `
        -- Check if we have permissions to create schema collections
        IF HAS_PERMS_BY_NAME(db_name(), 'DATABASE', 'CREATE XML SCHEMA COLLECTION') = 1
        BEGIN
          IF OBJECT_ID('${tableName}', 'U') IS NOT NULL
            DROP TABLE [${tableName}];

          IF EXISTS (SELECT * FROM [sys].[xml_schema_collections] WHERE [name] = '${schemaName}' AND [schema_id] = SCHEMA_ID())
            DROP XML SCHEMA COLLECTION [${schemaName}];

          CREATE XML SCHEMA COLLECTION [${schemaName}] AS N'${schema}';

          EXEC('CREATE TABLE [${tableName}] ([xml] [xml]([${schemaName}]))');

          INSERT INTO [${tableName}] ([xml]) VALUES ('${xml}');

          SELECT [xml] FROM [${tableName}];\
        END
        ELSE
        BEGIN
          SELECT '<root/>'
        END
      `;

      return [sql, xml, '7_2'] as [string, string, string];
    })()
  });

  testDataType(TYPES.UDT, {
    'should test udt': [
      "select geography::STGeomFromText('LINESTRING(-122.360 47.656, -122.343 47.656 )', 4326) as geo",
      Buffer.from([
        230, 16, 0, 0, 1, 20, 135, 22, 217, 206, 247, 211, 71, 64, 215, 163, 112, 61, 10, 151, 94, 192, 135, 22, 217, 206, 247, 211, 71, 64, 203, 161, 69, 182, 243, 149, 94, 192
      ]),
      '7_2'
    ],

    'should test udt null': [
      'select cast(null as geography)', null, '7_2'
    ]
  });
});

describe('Vector in results', function() {
  const Float16Array = (globalThis as { Float16Array?: new (values: number[]) => ArrayLike<number> }).Float16Array;
  let connection: Connection;

  function connect(options = {}): Promise<Connection> {
    return new Promise((resolve, reject) => {
      const newConnection = new Connection({ ...config, options: { ...config.options, vectorTypeSupport: 'v2', ...options } });
      newConnection.connect((err) => (err ? reject(err) : resolve(newConnection)));
    });
  }

  function query(connection: Connection, sql: string): Promise<Array<Array<{ value: any, metadata: any }>>> {
    return new Promise((resolve, reject) => {
      const rows: Array<Array<{ value: any, metadata: any }>> = [];
      const request = new Request(sql, (err) => (err ? reject(err) : resolve(rows)));
      request.on('row', (columns) => rows.push(columns));
      connection.execSqlBatch(request);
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

  it('returns vector columns as JSON text by default', async function() {
    if (!await serverHasVectorType(connection)) {
      this.skip();
    }

    const off = await new Promise<Connection>((resolve, reject) => {
      const defaultConnection = new Connection(config);
      defaultConnection.connect((err) => (err ? reject(err) : resolve(defaultConnection)));
    });
    try {
      const [[vector]] = await query(off, "SELECT CAST('[1, 2.5, -3]' AS vector(3))");
      assert.isString(vector.value);
      assert.deepEqual(JSON.parse(vector.value), [1, 2.5, -3]);
    } finally {
      await close(off);
    }
  });

  describe('with vector support negotiated', function() {
    beforeEach(async function() {
      await requireVectorSupport(this, connection);
    });

    it('returns float32 vector columns as Float32Array', async function() {
      const [[vector, nullVector]] = await query(connection, "SELECT CAST('[1, 2.5, -3]' AS vector(3)), CAST(NULL AS vector(3))");

      assert.instanceOf(vector.value, Float32Array);
      assert.deepEqual(Array.from(vector.value), [1, 2.5, -3]);
      assert.strictEqual(vector.metadata.type, TYPES.Vector);
      assert.strictEqual(vector.metadata.baseType, 'float32');
      assert.strictEqual(vector.metadata.dimensions, 3);
      assert.isUndefined(vector.metadata.precision);
      assert.isNull(nullVector.value);
    });

    it('returns float16 vector columns as Float16Array', async function() {
    // `float16` vectors are sent in binary form from vector support version 2.
      if (connection.vectorSupportVersion < 2 || !Float16Array) {
        this.skip();
      }

      const [[vector]] = await query(connection, "SELECT CAST('[1, 2.5, -3]' AS vector(3, float16))");
      assert.instanceOf(vector.value, Float16Array);
      assert.deepEqual(Array.from(vector.value), [1, 2.5, -3]);
      assert.strictEqual(vector.metadata.baseType, 'float16');
      assert.strictEqual(vector.metadata.dimensions, 3);
    });

    it('returns float16 as varchar(max) and float32 natively on SQL Server 2025 with version 1', async function() {
      const [[majorVersion, engineEdition]] = await query(connection, `
      SELECT CAST(SERVERPROPERTY('ProductMajorVersion') AS int), CAST(SERVERPROPERTY('EngineEdition') AS int)
    `);
      // Float16 is a preview feature on boxed SQL Server 2025. Azure SQL and Managed Instance do not use the boxed
      // SQL Server versioning scheme.
      if (majorVersion.value !== 17 || engineEdition.value === 5 || engineEdition.value === 8) {
        this.skip();
      }

      const v1 = await connect({ vectorTypeSupport: 'v1' });
      const database = `[tedious_vector_${randomUUID().replace(/-/g, '')}]`;
      try {
        assert.strictEqual(v1.vectorSupportVersion, 1);
        const [[originalDatabase]] = await query(v1, 'SELECT DB_NAME()');
        await query(v1, `CREATE DATABASE ${database}`);
        try {
          await query(v1, `USE ${database}; ALTER DATABASE SCOPED CONFIGURATION SET PREVIEW_FEATURES = ON;`);
          const [[float16, float32]] = await query(v1, `
          SELECT CAST('[1, 2.5, -3]' AS vector(3, float16)), CAST('[1, 2.5, -3]' AS vector(3))
        `);

          assert.strictEqual(float16.metadata.type, TYPES.VarChar);
          assert.strictEqual(float16.metadata.dataLength, 0xFFFF);
          assert.isString(float16.value);
          assert.deepEqual(JSON.parse(float16.value), [1, 2.5, -3]);
          assert.strictEqual(float32.metadata.type, TYPES.Vector);
          assert.strictEqual(float32.metadata.baseType, 'float32');
          assert.instanceOf(float32.value, Float32Array);
          assert.deepEqual(Array.from(float32.value), [1, 2.5, -3]);
        } finally {
          await query(v1, `USE [${String(originalDatabase.value).replace(/]/g, ']]')}]`);
          await query(v1, `DROP DATABASE ${database}`);
        }
      } finally {
        await close(v1);
      }
    });
  });
});
