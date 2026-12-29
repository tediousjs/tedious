import { assert } from 'chai';
import { Connection, Request, TYPES, RequestError, InputError } from '../../src/tedious';
import { type DataType } from '../../src/data-type';
import { type Metadata } from '../../src/metadata-parser';
import { debugOptionsFromEnv } from '../helpers/debug-options-from-env';

import defaultConfig from '../config';

const tdsVersion = process.env.TEDIOUS_TDS_VERSION ?? defaultConfig.options?.tdsVersion ?? '7_4';

interface QueryResult {
  rows: unknown[][];
  scales: (number | undefined)[][];
  rowMetadata: Metadata[][];
  columnMetadata: Metadata[][];
  outputs: Record<string, { value: unknown, scale: number | undefined }>;
}

describe(`Temporal date and time values (TDS ${tdsVersion})`, function() {
  let connection: Connection;

  beforeEach(async function() {
    connection = new Connection({
      ...defaultConfig,
      options: { ...defaultConfig.options, debug: debugOptionsFromEnv(), tdsVersion, useTemporal: true }
    });
    await new Promise<void>((resolve, reject) => connection.connect((error) => (error ? reject(error) : resolve())));
    assert.strictEqual(connection.config.options.tdsVersion, tdsVersion, 'the requested TDS version was negotiated');
  });

  afterEach(async function() {
    if (connection && !connection.closed) {
      await new Promise<void>((resolve) => {
        connection.once('end', resolve);
        connection.close();
      });
    }
  });

  function run(sql: string, bind?: (request: Request) => void, procedure = false) {
    return new Promise<QueryResult>((resolve, reject) => {
      const rows: unknown[][] = [];
      const scales: (number | undefined)[][] = [];
      const rowMetadata: Metadata[][] = [];
      const columnMetadata: Metadata[][] = [];
      const outputs: Record<string, { value: unknown, scale: number | undefined }> = {};
      const request = new Request(sql, (error) => (error ? reject(error) : resolve({ rows, scales, rowMetadata, columnMetadata, outputs })));
      request.on('columnMetadata', (columns) => {
        if (!Array.isArray(columns)) {
          assert.fail('Expected array column metadata');
        }
        columnMetadata.push(columns);
      });
      request.on('row', (columns: { value: unknown, metadata: Metadata }[]) => {
        rows.push(columns.map((column) => column.value));
        scales.push(columns.map((column) => column.metadata.scale));
        rowMetadata.push(columns.map((column) => column.metadata));
      });
      request.on('returnValue', (name, value, metadata) => {
        assert.notProperty(outputs, name, 'each output must arrive exactly once');
        outputs[name] = { value, scale: metadata.scale };
      });
      bind?.(request);
      if (procedure) {
        connection.callProcedure(request);
      } else {
        connection.execSql(request);
      }
    });
  }

  function assertOffsetValue(actual: unknown, expected: Temporal.ZonedDateTime) {
    if (!(actual instanceof Temporal.ZonedDateTime)) {
      assert.fail('Expected a Temporal.ZonedDateTime');
    }
    assert.strictEqual(actual.epochNanoseconds, expected.epochNanoseconds);
    assert.strictEqual(actual.offsetNanoseconds, expected.offsetNanoseconds);
    assert.strictEqual(actual.timeZoneId, expected.offset);
  }

  if (tdsVersion < '7_3_A') {
    const dateTime = Temporal.PlainDateTime.from('2024-02-29T12:34:56');
    for (const [type, input] of [
      [TYPES.Date, dateTime.toPlainDate()], [TYPES.Time, dateTime.toPlainTime()],
      [TYPES.DateTime2, dateTime], [TYPES.DateTimeOffset, dateTime.toZonedDateTime('+05:30')],
      [TYPES.DateTime, dateTime], [TYPES.SmallDateTime, dateTime]
    ] as const) {
      for (const method of ['execSql', 'prepare', 'callProcedure'] as const) {
        it(`refuses ${type.name} values and typed nulls through ${method} below TDS 7.3A, preserving connection reuse`, async function() {
          for (const value of [null, input]) {
            const error = await new Promise<Error | null | undefined>((resolve) => {
              const request = new Request('SELECT @p', resolve);
              request.once('error', resolve);
              request.addParameter('p', type, value);
              connection[method](request);
              assert.isUndefined(request.connection, 'unsupported inputs must not be dispatched');
            });
            assert.instanceOf(error, method === 'prepare' ? InputError : RequestError);
            assert.instanceOf(error?.cause, TypeError);
            assert.include((error?.cause as Error).message, 'TDS 7.3.A');
            assert.deepEqual((await run('SELECT 1')).rows, [[1]]);
          }
        });
      }
    }

    it('refuses temporal bulk load columns below TDS 7.3A before INSERT BULK, preserving connection reuse', async function() {
      const error = await new Promise<Error | null | undefined>((resolve) => {
        const bulk = connection.newBulkLoad('#unused', resolve);
        bulk.addColumn('d', TYPES.DateTime, { nullable: true });
        connection.execBulkLoad(bulk, [[dateTime]]);
      });
      assert.instanceOf(error, InputError);
      assert.include((error?.cause as Error).message, 'TDS 7.3.A');
      assert.deepEqual((await run('SELECT 1')).rows, [[1]]);
    });
    return;
  }

  it('stores the first day, leap day and last day as native date parameters', async function() {
    for (const text of ['0001-01-01', '2024-02-29', '9999-12-31']) {
      const value = Temporal.PlainDate.from(text);
      const result = await run(
        'DECLARE @stored TABLE (v date); INSERT @stored VALUES (@p); SELECT v, DATEPART(year,v), DATEPART(month,v), DATEPART(day,v) FROM @stored;',
        (request) => request.addParameter('p', TYPES.Date, value)
      );
      assert.lengthOf(result.rows, 1);
      assert.instanceOf(result.rows[0][0], Temporal.PlainDate);
      assert.strictEqual(String(result.rows[0][0]), text);
      assert.deepEqual(result.rows[0].slice(1), [value.year, value.month, value.day]);
    }
  });

  for (let scale = 0; scale <= 7; scale++) {
    for (const type of [TYPES.Time, TYPES.DateTime2]) {
      it(`stores ${type.name}(${scale}) without changing native units`, async function() {
        const sqlType = `${type === TYPES.Time ? 'time' : 'datetime2'}(${scale})`;
        const fractions = ['', scale ? '.' + '1234567'.slice(0, scale) : '', scale ? '.' + '9'.repeat(scale) : ''];
        const dates = ['0001-01-01', '2024-02-29', '9999-12-31'];
        const times = ['00:00:00', '12:34:56', '23:59:59'];
        for (let i = 0; i < times.length; i++) {
          const text = times[i] + fractions[i];
          const value = type === TYPES.Time ? Temporal.PlainTime.from(text) : Temporal.PlainDateTime.from(`${dates[i]}T${text}`);
          const result = await run(
            `DECLARE @stored TABLE (v ${sqlType}); INSERT @stored VALUES (@p); SELECT v, DATEPART(nanosecond,v) FROM @stored;`,
            (request) => request.addParameter('p', type, value, { scale })
          );
          assert.lengthOf(result.rows, 1);
          assert.strictEqual(String(result.rows[0][0]), value.toString());
          assert.strictEqual(result.scales[0][0], scale);
          assert.strictEqual(result.rows[0][1], value.millisecond * 1e6 + value.microsecond * 1e3 + value.nanosecond);
        }
      });
    }
  }

  for (let scale = 0; scale <= 7; scale++) {
    it(`stores datetimeoffset(${scale}) with exact fractions, signed offsets and UTC/local day crossings`, async function() {
      const fraction = scale ? '.' + '1234567'.slice(0, scale) : '';
      for (const zone of ['UTC', '+05:30', '-07:00', '+14:00', '-14:00', '+05:45', '-05:45', '-00:01', '+00:01']) {
        for (const text of ['2024-01-01T00:15:00', '2024-12-31T23:45:00']) {
          const value = Temporal.PlainDateTime.from(text + fraction).toZonedDateTime(zone);
          const result = await run(
            `DECLARE @stored TABLE (v datetimeoffset(${scale})); INSERT @stored VALUES (@p);
             SELECT v, DATEPART(tz,v), DATEPART(nanosecond,v), DATEPART(year,v), DATEPART(month,v), DATEPART(day,v),
                    DATEPART(hour,v), DATEPART(minute,v), DATEPART(second,v) FROM @stored;`,
            (request) => request.addParameter('p', TYPES.DateTimeOffset, value, { scale })
          );
          assert.lengthOf(result.rows, 1);
          assertOffsetValue(result.rows[0][0], value);
          assert.strictEqual(result.scales[0][0], scale);
          assert.deepEqual(result.rows[0].slice(1), [
            value.offsetNanoseconds / 6e10, value.millisecond * 1e6 + value.microsecond * 1e3 + value.nanosecond,
            value.year, value.month, value.day, value.hour, value.minute, value.second
          ]);
        }
      }
    });

    it(`reads server-created datetimeoffset(${scale}) values and variants with signed minute offsets`, async function() {
      for (const [zone, minutes] of [['-05:45', -345], ['-00:01', -1], ['+00:01', 1], ['+05:45', 345]] as const) {
        for (const [hour, minute, second, baseEpoch, fraction] of [
          [0, 0, 0, 1709164800000000000n, scale === 0 ? 0 : 1],
          [23, 59, 59, 1709251199000000000n, 10 ** scale - 1]
        ] as const) {
          const epoch = baseEpoch + BigInt(fraction) * (10n ** BigInt(9 - scale)) - BigInt(minutes) * 60000000000n;
          const expected = new Temporal.ZonedDateTime(epoch, zone);
          const result = await run(
            `DECLARE @v datetimeoffset(${scale}) = DATETIMEOFFSETFROMPARTS(
               2024,2,29,${hour},${minute},${second},${fraction},${Math.trunc(minutes / 60)},${minutes % 60},${scale});
             DECLARE @variant sql_variant = @v;
             SELECT @v,@variant,DATEPART(tz,@v),DATEPART(nanosecond,@v),SQL_VARIANT_PROPERTY(@variant,'Scale');`
          );
          assert.lengthOf(result.rows, 1);
          assertOffsetValue(result.rows[0][0], expected);
          assertOffsetValue(result.rows[0][1], expected);
          assert.strictEqual(result.scales[0][0], scale);
          assert.deepEqual(result.rows[0].slice(2), [minutes, fraction * (10 ** (9 - scale)), scale]);
        }
      }
    });

    it(`reads signed datetimeoffset(${scale}) procedure/prepared outputs and typed nulls exactly once`, async function() {
      const fraction = 10 ** scale - 1;
      await run(`CREATE PROCEDURE #signed_offset_output
        @oh int, @om int, @value datetimeoffset(${scale}) OUTPUT, @empty datetimeoffset(${scale}) OUTPUT AS
        SET @value = DATETIMEOFFSETFROMPARTS(2024,2,29,23,59,59,${fraction},@oh,@om,${scale});
        SET @empty = NULL;`);
      for (const [zone, minutes] of [['-05:45', -345], ['-00:01', -1], ['+00:01', 1], ['+05:45', 345]] as const) {
        const epoch = 1709251199000000000n + BigInt(fraction) * (10n ** BigInt(9 - scale)) - BigInt(minutes) * 60000000000n;
        const expected = new Temporal.ZonedDateTime(epoch, zone);
        const procedure = await run('#signed_offset_output', (request) => {
          request.addParameter('oh', TYPES.Int, Math.trunc(minutes / 60));
          request.addParameter('om', TYPES.Int, minutes % 60);
          request.addOutputParameter('value', TYPES.DateTimeOffset, null, { scale });
          request.addOutputParameter('empty', TYPES.DateTimeOffset, null, { scale });
        }, true);
        assert.hasAllKeys(procedure.outputs, ['value', 'empty']);
        assertOffsetValue(procedure.outputs.value.value, expected);
        assert.strictEqual(procedure.outputs.value.scale, scale);
        assert.deepEqual(procedure.outputs.empty, { value: null, scale });

        const outputs = await new Promise<QueryResult['outputs']>((resolve, reject) => {
          const values: QueryResult['outputs'] = {};
          const request = new Request(
            `SET @value = DATETIMEOFFSETFROMPARTS(2024,2,29,23,59,59,${fraction},${Math.trunc(minutes / 60)},${minutes % 60},${scale}); SET @empty = NULL;`,
            (error) => (error ? reject(error) : resolve(values))
          );
          request.addOutputParameter('value', TYPES.DateTimeOffset, undefined, { scale });
          request.addOutputParameter('empty', TYPES.DateTimeOffset, undefined, { scale });
          request.once('error', reject);
          request.once('prepared', () => {
            request.on('returnValue', (name, value, metadata) => {
              assert.notProperty(values, name, 'each prepared output must arrive exactly once');
              values[name] = { value, scale: metadata.scale };
            });
            connection.execute(request, { value: null, empty: null });
          });
          connection.prepare(request);
        });
        assert.hasAllKeys(outputs, ['value', 'empty']);
        assertOffsetValue(outputs.value.value, expected);
        assert.strictEqual(outputs.value.scale, scale);
        assert.deepEqual(outputs.empty, { value: null, scale });
      }
    });
  }

  it('stores datetimeoffset local and UTC range edges without overflow or rounding', async function() {
    for (const [text, zone] of [
      ['0001-01-01T00:00:00', 'UTC'],
      ['0001-01-01T14:00:00', '+14:00'],
      ['0001-01-01T00:00:00', '-14:00'],
      ['9999-12-31T23:59:59.9999999', '+14:00'],
      ['9999-12-31T09:59:59.9999999', '-14:00'],
      ['9999-12-31T23:59:59.9999999', 'UTC']
    ]) {
      const value = Temporal.PlainDateTime.from(text).toZonedDateTime(zone);
      const result = await run(
        'DECLARE @stored TABLE (v datetimeoffset(7)); INSERT @stored VALUES (@p); SELECT v, DATEPART(tz,v) FROM @stored;',
        (request) => request.addParameter('p', TYPES.DateTimeOffset, value)
      );
      assert.lengthOf(result.rows, 1);
      assertOffsetValue(result.rows[0][0], value);
      assert.strictEqual(result.rows[0][1], value.offsetNanoseconds / 6e10);
    }
  });

  it('keeps equal datetimeoffset instants with different offsets distinguishable in SQL storage', async function() {
    const utc = Temporal.PlainDateTime.from('2024-02-29T00:00:00.1234567').toZonedDateTime('UTC');
    const east = utc.withTimeZone('+05:30');
    const result = await run(
      'DECLARE @stored TABLE (a datetimeoffset(7), b datetimeoffset(7)); INSERT @stored VALUES (@a,@b); SELECT a,b,CASE WHEN a=b THEN 1 ELSE 0 END,DATEPART(tz,a),DATEPART(tz,b) FROM @stored;',
      (request) => {
        request.addParameter('a', TYPES.DateTimeOffset, utc);
        request.addParameter('b', TYPES.DateTimeOffset, east);
      }
    );
    assert.lengthOf(result.rows, 1);
    assertOffsetValue(result.rows[0][0], utc);
    assertOffsetValue(result.rows[0][1], east);
    assert.deepEqual(result.rows[0].slice(2), [1, 0, 330]);
  });

  it('keeps scale seven for typed nulls in the SQL declaration and result metadata', async function() {
    for (const type of [TYPES.Date, TYPES.Time, TYPES.DateTime2, TYPES.DateTimeOffset]) {
      const result = await run('SELECT @p', (request) => request.addParameter('p', type, null));
      assert.deepEqual(result.rows, [[null]]);
      if (type !== TYPES.Date) {
        assert.strictEqual(result.scales[0][0], 7);
      }
    }
  });

  it('returns exact Temporal values through sql_variant', async function() {
    for (const [type, value] of [
      [TYPES.Date, Temporal.PlainDate.from('2024-02-29')],
      [TYPES.Time, Temporal.PlainTime.from('12:34:56.7891011')],
      [TYPES.DateTime2, Temporal.PlainDateTime.from('2024-02-29T12:34:56.7891011')],
      [TYPES.DateTimeOffset, Temporal.PlainDateTime.from('2024-02-29T12:34:56.7891011').toZonedDateTime('+05:30')]
    ] as const) {
      const result = await run('DECLARE @v sql_variant = @p; SELECT @v;', (request) => request.addParameter('p', type, value, { scale: 7 }));
      assert.lengthOf(result.rows, 1);
      assert.strictEqual(String(result.rows[0][0]), value.toString());
      assert.strictEqual(result.rows[0][0]!.constructor, value.constructor);
    }
  });

  it('distinguishes equal temporal variant values by their declared scale without extra metadata queries', async function() {
    const dateTime = Temporal.PlainDateTime.from('2024-02-29T12:34:56.12');
    for (const [type, value] of [
      [TYPES.Time, dateTime.toPlainTime()], [TYPES.DateTime2, dateTime],
      [TYPES.DateTimeOffset, dateTime.toZonedDateTime('+05:30')]
    ] as const) {
      const result = await run(`DECLARE @stored TABLE(i int,v sql_variant);
        INSERT @stored VALUES(2,@p2);
        INSERT @stored VALUES(7,@p7);
        SELECT v,SQL_VARIANT_PROPERTY(v,'Scale') FROM @stored ORDER BY i;`, (request) => {
        request.addParameter('p2', type, value, { scale: 2 });
        request.addParameter('p7', type, value, { scale: 7 });
      });
      assert.deepEqual(result.rows.map(([actual, scale]) => [String(actual), scale]), [[value.toString(), 2], [value.toString(), 7]]);
      assert.deepEqual(result.scales.map(([scale]) => scale), [undefined, undefined], 'column metadata describes sql_variant, not its per-row subtype');
      assert.deepEqual(result.rowMetadata.map(([metadata]) => metadata.variantMetadata), [{ type, scale: 2 }, { type, scale: 7 }]);
      assert.notProperty(result.columnMetadata[0][0], 'variantMetadata');
    }
  });

  it('preserves mixed server-created temporal variant subtype/scale metadata across rows and nulls', async function() {
    const cases: { sql: string, type: DataType, value: unknown, scale?: number }[] = [
      { sql: 'DATEFROMPARTS(1,1,1)', type: TYPES.Date, value: Temporal.PlainDate.from('0001-01-01') },
      { sql: 'DATETIMEFROMPARTS(9999,12,31,23,59,59,997)', type: TYPES.DateTime, value: Temporal.PlainDateTime.from('9999-12-31T23:59:59.9966667') },
      { sql: 'SMALLDATETIMEFROMPARTS(2079,6,6,23,59)', type: TYPES.SmallDateTime, value: Temporal.PlainDateTime.from('2079-06-06T23:59') }
    ];
    for (let scale = 0; scale <= 7; scale++) {
      const fraction = 10 ** scale - 1;
      const dateTime = Temporal.PlainDateTime.from(`2024-02-29T23:59:59${scale ? '.' + '9'.repeat(scale) : ''}`);
      cases.push(
        { sql: `TIMEFROMPARTS(23,59,59,${fraction},${scale})`, type: TYPES.Time, value: dateTime.toPlainTime(), scale },
        { sql: `DATETIME2FROMPARTS(2024,2,29,23,59,59,${fraction},${scale})`, type: TYPES.DateTime2, value: dateTime, scale },
        { sql: `DATETIMEOFFSETFROMPARTS(2024,2,29,23,59,59,${fraction},0,-1,${scale})`, type: TYPES.DateTimeOffset, value: dateTime.toZonedDateTime('-00:01'), scale }
      );
    }
    const result = await run(`DECLARE @stored TABLE(i int,v sql_variant);
      ${cases.map(({ sql }, i) => `INSERT @stored VALUES(${i},${sql});`).join('\n')}
      INSERT @stored VALUES(${cases.length},NULL);
      INSERT @stored VALUES(${cases.length + 1},42);
      INSERT @stored VALUES(${cases.length + 2},NULL);
      SELECT v,SQL_VARIANT_PROPERTY(v,'BaseType'),SQL_VARIANT_PROPERTY(v,'Scale') FROM @stored ORDER BY i;`);
    assert.lengthOf(result.rows, cases.length + 3);
    for (let i = 0; i < cases.length; i++) {
      const { type, value, scale } = cases[i];
      const metadata = result.rowMetadata[i][0];
      assert.strictEqual(String(result.rows[i][0]), String(value));
      assert.strictEqual(result.rows[i][1], type.name.toLowerCase());
      assert.strictEqual(metadata.type, TYPES.Variant);
      assert.isUndefined(metadata.scale);
      assert.deepEqual(metadata.variantMetadata, { type, scale });
      if (scale !== undefined) {
        assert.strictEqual(metadata.variantMetadata?.scale, result.rows[i][2]);
      }
      assert.notStrictEqual(metadata, result.columnMetadata[0][0]);
    }
    assert.deepEqual(result.rows.slice(cases.length).map(([value]) => value), [null, 42, null]);
    for (const [metadata] of result.rowMetadata.slice(cases.length)) {
      assert.strictEqual(metadata, result.columnMetadata[0][0]);
      assert.notProperty(metadata, 'variantMetadata');
    }
    assert.notProperty(result.columnMetadata[0][0], 'variantMetadata');
  });

  it('retains temporal variant metadata through prepared results, including nulls', async function() {
    const dateTime = Temporal.PlainDateTime.from('2024-02-29T12:34:56.12');
    for (const [type, value] of [
      [TYPES.Time, dateTime.toPlainTime()], [TYPES.DateTime2, dateTime],
      [TYPES.DateTimeOffset, dateTime.toZonedDateTime('+05:30')]
    ] as const) {
      for (const scale of [2, 7]) {
        for (const input of [value, null]) {
          const columns = await new Promise<{ value: unknown, metadata: Metadata }[]>((resolve, reject) => {
            const rows: { value: unknown, metadata: Metadata }[] = [];
            const request = new Request('DECLARE @v sql_variant = @p; SELECT @v;', (error) => (error ? reject(error) : resolve(rows)));
            request.addParameter('p', type, undefined, { scale });
            request.once('error', reject);
            request.once('prepared', () => connection.execute(request, { p: input }));
            request.on('row', (columns) => rows.push(columns[0]));
            connection.prepare(request);
          });
          assert.lengthOf(columns, 1);
          assert.strictEqual(columns[0].value === null ? null : String(columns[0].value), input === null ? null : value.toString());
          if (input === null) {
            assert.notProperty(columns[0].metadata, 'variantMetadata');
          } else {
            assert.deepEqual(columns[0].metadata.variantMetadata, { type, scale });
          }
        }
      }
    }
  });

  it('executes prepared parameters, including nulls, without requiring a value at prepare time', async function() {
    for (const [type, value] of [
      [TYPES.Date, Temporal.PlainDate.from('0001-01-01')],
      [TYPES.Time, Temporal.PlainTime.from('23:59:59.9999999')],
      [TYPES.DateTime2, Temporal.PlainDateTime.from('9999-12-31T23:59:59.9999999')],
      [TYPES.DateTimeOffset, Temporal.PlainDateTime.from('2024-02-29T12:34:56.7891011').toZonedDateTime('-07:00')],
      [TYPES.Time, null],
      [TYPES.DateTime2, null],
      [TYPES.DateTimeOffset, null]
    ] as const) {
      const rows = await new Promise<unknown[]>((resolve, reject) => {
        const values: unknown[] = [];
        const request = new Request('SELECT @p', (error) => (error ? reject(error) : resolve(values)));
        request.addParameter('p', type);
        request.once('error', reject);
        request.once('prepared', () => connection.execute(request, { p: value }));
        request.on('row', (columns) => values.push(columns[0].value));
        connection.prepare(request);
      });
      assert.lengthOf(rows, 1);
      assert.strictEqual(rows[0] === null ? null : String(rows[0]), value?.toString() ?? null);
    }
  });

  it('executes a prepared datetimeoffset output without a parameter value', async function() {
    const outputs = await new Promise<{ name: string, value: unknown }[]>((resolve, reject) => {
      const values: { name: string, value: unknown }[] = [];
      const request = new Request('SET @p = DATETIMEOFFSETFROMPARTS(2024,2,29,12,34,56,7891011,5,30,7);', (error) => (error ? reject(error) : resolve(values)));
      request.addOutputParameter('p', TYPES.DateTimeOffset);
      request.once('error', reject);
      request.once('prepared', () => {
        request.on('returnValue', (name, value) => values.push({ name, value }));
        connection.execute(request);
      });
      connection.prepare(request);
    });
    assert.lengthOf(outputs, 1);
    assert.strictEqual(outputs[0].name, 'p');
    assertOffsetValue(outputs[0].value, Temporal.PlainDateTime.from('2024-02-29T12:34:56.7891011').toZonedDateTime('+05:30'));
  });

  it('reads procedure output values and output nulls with full precision', async function() {
    await run(`CREATE PROCEDURE #temporal_output
      @d date OUTPUT, @t time(7) OUTPUT, @dt datetime2(7) OUTPUT, @empty time(7) OUTPUT,
      @dto datetimeoffset(7) OUTPUT, @dtoNull datetimeoffset(7) OUTPUT AS
      SET @d = DATEFROMPARTS(2024,2,29);
      SET @t = TIMEFROMPARTS(12,34,56,7891011,7);
      SET @dt = DATETIME2FROMPARTS(2024,2,29,12,34,56,7891011,7);
      SET @empty = NULL;
      SET @dto = DATETIMEOFFSETFROMPARTS(2024,2,29,12,34,56,7891011,5,30,7);
      SET @dtoNull = NULL;`);
    const result = await run('#temporal_output', (request) => {
      request.addOutputParameter('d', TYPES.Date, null);
      request.addOutputParameter('t', TYPES.Time, null);
      request.addOutputParameter('dt', TYPES.DateTime2, null);
      request.addOutputParameter('empty', TYPES.Time, null);
      request.addOutputParameter('dto', TYPES.DateTimeOffset, null);
      request.addOutputParameter('dtoNull', TYPES.DateTimeOffset, null);
    }, true);
    assert.hasAllKeys(result.outputs, ['d', 't', 'dt', 'empty', 'dto', 'dtoNull']);
    assert.instanceOf(result.outputs.d.value, Temporal.PlainDate);
    assert.instanceOf(result.outputs.t.value, Temporal.PlainTime);
    assert.instanceOf(result.outputs.dt.value, Temporal.PlainDateTime);
    assert.strictEqual(String(result.outputs.d.value), '2024-02-29');
    assert.strictEqual(String(result.outputs.t.value), '12:34:56.7891011');
    assert.strictEqual(String(result.outputs.dt.value), '2024-02-29T12:34:56.7891011');
    assert.deepEqual(result.outputs.empty, { value: null, scale: 7 });
    assert.strictEqual(result.outputs.t.scale, 7);
    assert.strictEqual(result.outputs.dt.scale, 7);
    assertOffsetValue(result.outputs.dto.value, Temporal.PlainDateTime.from('2024-02-29T12:34:56.7891011').toZonedDateTime('+05:30'));
    assert.strictEqual(result.outputs.dto.scale, 7);
    assert.deepEqual(result.outputs.dtoNull, { value: null, scale: 7 });
  });

  it('rejects invalid parameters before dispatch and leaves the connection reusable', async function() {
    const cases: [DataType, unknown, number | undefined][] = [
      [TYPES.Date, '2024-01-01', undefined],
      [TYPES.Date, new Date(), undefined],
      [TYPES.Date, new Temporal.PlainDate(0, 1, 1), undefined],
      [TYPES.Time, Temporal.PlainTime.from('12:34:56.0000001'), 6],
      [TYPES.DateTime2, null, 8],
      [TYPES.DateTimeOffset, Temporal.PlainDateTime.from('2024-01-01T00:00').toZonedDateTime('Asia/Kolkata'), 7],
      [TYPES.DateTimeOffset, Temporal.PlainDateTime.from('2024-01-01T00:00').toZonedDateTime('+14:01'), 7],
      [TYPES.DateTimeOffset, Temporal.PlainDateTime.from('0001-01-01T00:00').toZonedDateTime('+14:00'), 7],
      [TYPES.DateTimeOffset, Temporal.PlainDateTime.from('9999-12-31T23:59:59').toZonedDateTime('-14:00'), 7],
      [TYPES.DateTimeOffset, Temporal.PlainDateTime.from('2024-01-01T00:00:00.0000001').toZonedDateTime('+05:30'), 6]
    ];
    for (const [type, value, scale] of cases) {
      let failure: unknown;
      try {
        await run('SELECT @p', (request) => request.addParameter('p', type, value, scale === undefined ? undefined : { scale }));
      } catch (error) {
        failure = error;
      }
      assert.instanceOf(failure, RequestError);
      if (!(failure instanceof RequestError)) {
        assert.fail('Expected parameter validation failure');
      }
      assert.strictEqual(failure.code, 'EPARAM');
      assert.instanceOf(failure.cause, Error);
      assert.deepEqual((await run('SELECT 1')).rows, [[1]]);
    }
  });

  describe('table-valued parameter and bulk load columns', function() {
    const dateTime = Temporal.PlainDateTime.from('2024-02-29T12:34:56.1234567');
    const columns: [string, string, DataType, number | undefined, unknown][] = [
      ['d', 'date', TYPES.Date, undefined, dateTime.toPlainDate()],
      ['t', 'time(7)', TYPES.Time, undefined, dateTime.toPlainTime()],
      ['dt2', 'datetime2(3)', TYPES.DateTime2, 3, Temporal.PlainDateTime.from('0001-01-01T23:59:59.999')],
      ['dto', 'datetimeoffset(7)', TYPES.DateTimeOffset, undefined, dateTime.toZonedDateTime('-05:45')],
      ['dt', 'datetime', TYPES.DateTime, undefined, Temporal.PlainDateTime.from('2024-02-29T12:34:56.5')],
      ['sdt', 'smalldatetime', TYPES.SmallDateTime, undefined, Temporal.PlainDateTime.from('2079-06-06T23:59:00')]
    ];
    const values = columns.map(([, , , , value]) => value);
    const nulls = columns.map(() => null);

    function assertRows(result: QueryResult) {
      assert.lengthOf(result.rows, 2);
      assert.deepEqual(result.rows[0].map(String), values.map(String));
      assert.deepEqual(result.rows[1], nulls);
      assert.deepEqual(result.scales[0], [undefined, 7, 3, 7, undefined, undefined]);
    }

    it('reads every temporal column of a table-valued parameter with its value and scale', async function() {
      const typeName = `TemporalTvp_${process.pid}_${Date.now()}`;
      await run(`CREATE TYPE ${typeName} AS TABLE (${columns.map(([name, sqlType]) => `${name} ${sqlType}`).join(', ')})`);
      try {
        const table = {
          name: typeName,
          columns: columns.map(([name, , type, scale]) => ({ name, type, scale })),
          rows: [values, nulls]
        };
        assertRows(await run('SELECT * FROM @tvp', (request) => request.addParameter('tvp', TYPES.TVP, table)));
      } finally {
        await run(`DROP TYPE ${typeName}`);
      }
    });

    it('bulk loads every temporal column with its value and scale', async function() {
      const bulk = connection.newBulkLoad('#temporal_bulk', () => {});
      for (const [name, , type, scale] of columns) {
        bulk.addColumn(name, type, scale === undefined ? { nullable: true } : { scale, nullable: true });
      }
      await new Promise<void>((resolve, reject) => {
        connection.execSqlBatch(new Request(bulk.getTableCreationSql(), (error) => (error ? reject(error) : resolve())));
      });
      const rowCount = await new Promise<number | undefined>((resolve, reject) => {
        const load = connection.newBulkLoad('#temporal_bulk', (error, count) => (error ? reject(error) : resolve(count)));
        for (const [name, , type, scale] of columns) {
          load.addColumn(name, type, scale === undefined ? { nullable: true } : { scale, nullable: true });
        }
        connection.execBulkLoad(load, [values, nulls]);
      });
      assert.strictEqual(rowCount, 2);
      assertRows(await run('SELECT * FROM #temporal_bulk ORDER BY d DESC'));
    });
  });

  describe('datetime and smalldatetime conversion', function() {
    it('distinguishes staged native conversion from direct datetime2 minute rounding and maximum saturation', async function() {
      const result = await run(`DECLARE @fine datetime2(7)=DATETIME2FROMPARTS(2024,1,1,12,0,29,9983334,7);
        SELECT CASE WHEN CONVERT(binary(4),CONVERT(smalldatetime,CONVERT(datetime,@fine)))=
                         CONVERT(binary(4),SMALLDATETIMEFROMPARTS(2024,1,1,12,1)) THEN 1 ELSE 0 END,
               CASE WHEN CONVERT(binary(4),CONVERT(smalldatetime,@fine))=
                         CONVERT(binary(4),SMALLDATETIMEFROMPARTS(2024,1,1,12,0)) THEN 1 ELSE 0 END,
               CASE WHEN CONVERT(binary(8),CONVERT(datetime,DATETIME2FROMPARTS(9999,12,31,23,59,59,9999999,7)))=
                         CONVERT(binary(8),DATETIMEFROMPARTS(9999,12,31,23,59,59,997)) THEN 1 ELSE 0 END;`);
      assert.deepEqual(result.rows, [[1, 1, 1]]);
    });

    it('matches the native SQL datetime constructor for every input millisecond', async function() {
      const inputs = Array.from({ length: 1000 }, (_, ms) => new Temporal.PlainDateTime(2024, 1, 1, 12, 0, 0, ms));
      const result = await run(`DECLARE @stored TABLE(i int,v datetime);
        INSERT @stored SELECT i,v FROM (VALUES ${inputs.map((_, i) => `(${i},@p${i})`).join(',')}) inputs(i,v);
        SELECT COUNT(*), SUM(CASE WHEN CONVERT(binary(8),v)=
          CONVERT(binary(8),DATETIMEFROMPARTS(2024,1,1,12,0,0,i)) THEN 1 ELSE 0 END) FROM @stored;`,
                               (request) => inputs.forEach((value, i) => request.addParameter(`p${i}`, TYPES.DateTime, value)));
      assert.deepEqual(result.rows, [[1000, 1000]]);
    });

    it('matches native datetime-to-smalldatetime conversion across the entire two-second rounding boundary', async function() {
      const inputs = Array.from({ length: 2000 }, (_, i) => new Temporal.PlainDateTime(2024, 1, 1, 12, 0, 29 + Math.floor(i / 1000), i % 1000));
      const result = await run(`DECLARE @stored TABLE(i int,v smalldatetime);
        INSERT @stored SELECT i,v FROM (VALUES ${inputs.map((_, i) => `(${i},@p${i})`).join(',')}) inputs(i,v);
        SELECT COUNT(*), SUM(CASE WHEN CONVERT(binary(4),v)=CONVERT(binary(4),
          CONVERT(smalldatetime,DATETIMEFROMPARTS(2024,1,1,12,0,29+i/1000,i%1000))) THEN 1 ELSE 0 END) FROM @stored;`,
                               (request) => inputs.forEach((value, i) => request.addParameter(`p${i}`, TYPES.SmallDateTime, value)));
      assert.deepEqual(result.rows, [[2000, 2000]]);
    });

    for (const precision of [7, 9]) {
      it(`matches independent native SQL conversion at every tick boundary and neighbors with ${precision}-digit inputs`, async function() {
        const denominator = 10 ** precision;
        const fractions = [1234567 * (10 ** (precision - 7))];
        for (let tick = 0; tick < 300; tick++) {
          const boundary = Math.floor((2 * tick + 1) * denominator / 600);
          fractions.push(boundary - 1, boundary, boundary + 1);
        }
        for (const type of [TYPES.DateTime, TYPES.SmallDateTime]) {
          const sqlType = type === TYPES.DateTime ? 'datetime' : 'smalldatetime';
          const length = type === TYPES.DateTime ? 8 : 4;
          const time = type === TYPES.DateTime ? '23:59:59' : '23:59:29';
          const seconds = type === TYPES.DateTime ? 86399 : 86369;
          const inputs = fractions.map((fraction) => Temporal.PlainDateTime.from(
            `2024-02-29T${time}.${String(fraction).padStart(precision, '0')}`
          ));
          // datetime2 is only a 100ns oracle. Numeric fractional days independently
          // witness sub-100ns neighbors; exact half-tick ties use FROMPARTS because
          // floating-day conversion can bias those ties downward.
          const native = precision === 7 ?
            'CONVERT(datetime,DATETIME2FROMPARTS(1900,1,1,0,0,0,n,7))' :
            `CASE WHEN n%1000000=0 THEN DATETIMEFROMPARTS(1900,1,1,0,0,0,n/1000000)
             ELSE CONVERT(datetime,CAST(n AS float)/1000000000/86400) END`;
          const result = await run(`DECLARE @stored TABLE(n int,v ${sqlType});
            INSERT @stored VALUES ${fractions.map((n, i) => `(${n},@p${i})`).join(',')};
            SELECT COUNT(*),SUM(CASE WHEN CONVERT(binary(${length}),v)=CONVERT(binary(${length}),
              CONVERT(${sqlType},DATEADD(day,45349,DATEADD(second,${seconds},${native})))) THEN 1 ELSE 0 END) FROM @stored;`,
                                   (request) => inputs.forEach((value, i) => request.addParameter(`p${i}`, type, value)));
          assert.deepEqual(result.rows, [[inputs.length, inputs.length]]);
        }
      });
    }

    it('preserves all 300 native ticks at three times on five representative dates on a server read-write cycle', async function() {
      const source = await run(`DECLARE @stored TABLE(v datetime);
        INSERT @stored SELECT CONVERT(datetime,CONVERT(binary(4),d.d)+CONVERT(binary(4),s.s*300+t.t))
        FROM (VALUES(-53690),(-1),(0),(45349),(2958463)) d(d)
        CROSS JOIN (VALUES(0),(45296),(86399)) s(s)
        CROSS JOIN (VALUES${Array.from({ length: 300 }, (_, tick) => `(${tick})`).join(',')}) t(t);
        SELECT v,CONVERT(binary(8),v) FROM @stored;`);
      assert.lengthOf(source.rows, 4500);
      for (let offset = 0; offset < source.rows.length; offset += 1000) {
        const chunk = source.rows.slice(offset, offset + 1000);
        const result = await run(`DECLARE @stored TABLE(v datetime,b binary(8));
          INSERT @stored VALUES ${chunk.map((_, i) => `(@p${i},@b${i})`).join(',')};
          SELECT COUNT(*),SUM(CASE WHEN CONVERT(binary(8),v)=b THEN 1 ELSE 0 END) FROM @stored;`,
                                 (request) => chunk.forEach(([value, bytes], i) => {
                                   if (!(value instanceof Temporal.PlainDateTime) || !Buffer.isBuffer(bytes)) {
                                     assert.fail('Expected a native datetime and its independent server storage bytes');
                                   }
                                   request.addParameter(`p${i}`, TYPES.DateTime, value);
                                   request.addParameter(`b${i}`, TYPES.VarBinary, bytes);
                                 }));
        assert.deepEqual(result.rows, [[chunk.length, chunk.length]]);
      }
    });

    it('can rebind native datetime ticks as datetime2(7) without losing their fractional milliseconds', async function() {
      const source = await run(`SELECT DATETIMEFROMPARTS(2024,2,29,12,0,0,3),
        DATETIMEFROMPARTS(2024,2,29,12,0,0,7), DATETIMEFROMPARTS(9999,12,31,23,59,59,997)`);
      const result = await run(`SELECT
        CASE WHEN @first = DATETIME2FROMPARTS(2024,2,29,12,0,0,33333,7) THEN 1 ELSE 0 END,
        CASE WHEN @second = DATETIME2FROMPARTS(2024,2,29,12,0,0,66667,7) THEN 1 ELSE 0 END,
        CASE WHEN @last = DATETIME2FROMPARTS(9999,12,31,23,59,59,9966667,7) THEN 1 ELSE 0 END;`, (request) => {
        for (const [index, name] of ['first', 'second', 'last'].entries()) {
          request.addParameter(name, TYPES.DateTime2, source.rows[0][index], { scale: 7 });
        }
      });
      assert.deepEqual(result.rows, [[1, 1, 1]]);
    });

    for (const [type, cases] of [
      [TYPES.DateTime, [
        ['1752-12-31T23:59:59.999', '1753-01-01T00:00:00'],
        ['1752-12-31T23:59:59.998333334', '1753-01-01T00:00:00'],
        ['1753-01-01T00:00:00', '1753-01-01T00:00:00'],
        ['2024-01-01T12:00:00.1234567', '2024-01-01T12:00:00.1233333'],
        ['2024-02-29T23:59:59.999', '2024-03-01T00:00:00'],
        ['2024-02-29T23:59:59.998333334', '2024-03-01T00:00:00'],
        ['9999-12-31T23:59:59.998', '9999-12-31T23:59:59.9966667'],
        ['9999-12-31T23:59:59.998333333', '9999-12-31T23:59:59.9966667']
      ]],
      [TYPES.SmallDateTime, [
        ['1899-12-31T23:59:29.999', '1900-01-01T00:00:00'],
        ['1899-12-31T23:59:29.998333334', '1900-01-01T00:00:00'],
        ['1900-01-01T00:00:00', '1900-01-01T00:00:00'],
        ['2024-01-01T12:00:00.1234567', '2024-01-01T12:00:00'],
        ['2024-01-01T12:00:29.998', '2024-01-01T12:00:00'],
        ['2024-01-01T12:00:29.999', '2024-01-01T12:01:00'],
        ['2024-01-01T12:00:29.998333333', '2024-01-01T12:00:00'],
        ['2024-01-01T12:00:29.998333334', '2024-01-01T12:01:00'],
        ['2024-01-01T12:00:45', '2024-01-01T12:01:00'],
        ['2024-01-01T12:00:45.1234567', '2024-01-01T12:01:00'],
        ['2024-02-29T23:59:29.999', '2024-03-01T00:00:00'],
        ['2024-02-29T23:59:29.998333334', '2024-03-01T00:00:00'],
        ['2079-06-06T23:59:29.998', '2079-06-06T23:59:00'],
        ['2079-06-06T23:59:29.998333333', '2079-06-06T23:59:00']
      ]]
    ] as const) {
      it(`stores ${type.name} extrema, conversion and carry using native bound parameters`, async function() {
        for (const [input, text] of cases) {
          const value = Temporal.PlainDateTime.from(text);
          const parts = [value.year, value.month, value.day, value.hour, value.minute];
          if (type === TYPES.DateTime) {
            parts.push(value.second, value.millisecond);
          }
          const constructor = `${type === TYPES.DateTime ? 'DATETIMEFROMPARTS' : 'SMALLDATETIMEFROMPARTS'}(${parts.join(',')})`;
          const bytes = type === TYPES.DateTime ? 8 : 4;
          const result = await run(`DECLARE @stored TABLE(v ${type === TYPES.DateTime ? 'datetime' : 'smalldatetime'});
            INSERT @stored VALUES(@p);
            SELECT v,CASE WHEN CONVERT(binary(${bytes}),v)=CONVERT(binary(${bytes}),${constructor}) THEN 1 ELSE 0 END FROM @stored;`,
                                   (request) => request.addParameter('p', type, Temporal.PlainDateTime.from(input)));
          assert.lengthOf(result.rows, 1);
          assert.instanceOf(result.rows[0][0], Temporal.PlainDateTime);
          assert.strictEqual(String(result.rows[0][0]), text);
          assert.strictEqual(result.rows[0][1], 1);
        }
      });
    }

    it('executes prepared legacy parameters and nulls without values at prepare time', async function() {
      for (const [type, text, expected] of [
        [TYPES.DateTime, '2024-02-29T23:59:59.999', '2024-03-01T00:00:00'],
        [TYPES.SmallDateTime, '2024-02-29T12:00:45', '2024-02-29T12:01:00'],
        [TYPES.DateTime, '2024-02-29T12:34:56.1234567', '2024-02-29T12:34:56.1233333'],
        [TYPES.SmallDateTime, '2024-02-29T12:00:29.998333334', '2024-02-29T12:01:00'],
        [TYPES.DateTime, null, null],
        [TYPES.SmallDateTime, null, null]
      ] as const) {
        const rows = await new Promise<unknown[]>((resolve, reject) => {
          const values: unknown[] = [];
          const request = new Request('SELECT @p', (error) => (error ? reject(error) : resolve(values)));
          request.addParameter('p', type);
          request.once('error', reject);
          request.once('prepared', () => connection.execute(request, { p: text === null ? null : Temporal.PlainDateTime.from(text) }));
          request.on('row', (columns) => values.push(columns[0].value));
          connection.prepare(request);
        });
        assert.lengthOf(rows, 1);
        assert.strictEqual(rows[0] === null ? null : String(rows[0]), expected);
      }
    });

    it('delivers prepared legacy outputs and output nulls exactly once', async function() {
      for (const type of [TYPES.DateTime, TYPES.SmallDateTime]) {
        for (const nullValue of [false, true]) {
          const expression = nullValue ? 'NULL' : type === TYPES.DateTime ? 'DATETIMEFROMPARTS(9999,12,31,23,59,59,997)' : 'SMALLDATETIMEFROMPARTS(2079,6,6,23,59)';
          const outputs = await new Promise<{ name: string, value: unknown, length: number | undefined }[]>((resolve, reject) => {
            const values: { name: string, value: unknown, length: number | undefined }[] = [];
            const request = new Request(`SET @p = ${expression}`, (error) => (error ? reject(error) : resolve(values)));
            request.addOutputParameter('p', type);
            request.once('error', reject);
            request.once('prepared', () => {
              request.on('returnValue', (name, value, metadata) => values.push({ name, value, length: metadata.dataLength }));
              connection.execute(request);
            });
            connection.prepare(request);
          });
          assert.lengthOf(outputs, 1);
          assert.strictEqual(outputs[0].name, 'p');
          assert.strictEqual(outputs[0].length, type === TYPES.DateTime ? 8 : 4);
          assert.strictEqual(outputs[0].value === null ? null : String(outputs[0].value),
                             nullValue ? null : type === TYPES.DateTime ? '9999-12-31T23:59:59.9966667' : '2079-06-06T23:59:00');
        }
      }
    });

    it('delivers procedure outputs and nulls in the correct nullable legacy representations', async function() {
      await run(`CREATE PROCEDURE #legacy_temporal_output
        @dt datetime OUTPUT,@sm smalldatetime OUTPUT,@emptyDt datetime OUTPUT,@emptySm smalldatetime OUTPUT AS
        SET @dt=DATETIMEFROMPARTS(1753,1,1,0,0,0,3);
        SET @sm=CONVERT(smalldatetime,DATETIMEFROMPARTS(2024,2,29,12,0,29,999));
        SET @emptyDt=NULL; SET @emptySm=NULL;`);
      const result = await run('#legacy_temporal_output', (request) => {
        request.addOutputParameter('dt', TYPES.DateTime, null);
        request.addOutputParameter('sm', TYPES.SmallDateTime, null);
        request.addOutputParameter('emptyDt', TYPES.DateTime, null);
        request.addOutputParameter('emptySm', TYPES.SmallDateTime, null);
      }, true);
      assert.hasAllKeys(result.outputs, ['dt', 'sm', 'emptyDt', 'emptySm']);
      assert.instanceOf(result.outputs.dt.value, Temporal.PlainDateTime);
      assert.instanceOf(result.outputs.sm.value, Temporal.PlainDateTime);
      assert.strictEqual(String(result.outputs.dt.value), '1753-01-01T00:00:00.0033333');
      assert.strictEqual(String(result.outputs.sm.value), '2024-02-29T12:01:00');
      assert.deepEqual(result.outputs.emptyDt, { value: null, scale: undefined });
      assert.deepEqual(result.outputs.emptySm, { value: null, scale: undefined });
    });

    it('returns legacy sql_variant subtypes and typed nulls without Date fallback', async function() {
      for (const type of [TYPES.DateTime, TYPES.SmallDateTime]) {
        for (const nullValue of [false, true]) {
          const value = nullValue ? null : Temporal.PlainDateTime.from('2024-02-29T12:00:00');
          for (const sql of ['SELECT @p', 'DECLARE @v sql_variant=@p; SELECT @v;']) {
            const result = await run(sql, (request) => request.addParameter('p', type, value));
            assert.lengthOf(result.rows, 1);
            if (nullValue) {
              assert.isNull(result.rows[0][0]);
            } else {
              assert.instanceOf(result.rows[0][0], Temporal.PlainDateTime);
              assert.strictEqual(String(result.rows[0][0]), value!.toString());
            }
          }
        }
      }
    });

    it('rejects legacy overflow and coercion with named errors and permits finer-input connection reuse', async function() {
      for (const [type, value] of [
        [TYPES.DateTime, Temporal.PlainDateTime.from('9999-12-31T23:59:59.999')],
        [TYPES.SmallDateTime, Temporal.PlainDateTime.from('2079-06-06T23:59:29.999')],
        [TYPES.DateTime, Temporal.PlainDateTime.from('1752-12-31T23:59:59.998')],
        [TYPES.SmallDateTime, Temporal.PlainDateTime.from('1899-12-31T23:59:29.998')],
        [TYPES.DateTime, Temporal.PlainDateTime.from('9999-12-31T23:59:59.998333334')],
        [TYPES.SmallDateTime, Temporal.PlainDateTime.from('2079-06-06T23:59:29.998333334')],
        [TYPES.DateTime, Temporal.PlainDateTime.from('1752-12-31T23:59:59.998333333')],
        [TYPES.SmallDateTime, Temporal.PlainDateTime.from('1899-12-31T23:59:29.998333333')],
        [TYPES.DateTime, new Date()],
        [TYPES.SmallDateTime, '2024-01-01T00:00:00']
      ] as const) {
        let failure: unknown;
        try {
          await run('SELECT @badLegacy', (request) => request.addParameter('badLegacy', type, value));
        } catch (error) {
          failure = error;
        }
        if (!(failure instanceof RequestError)) {
          assert.fail('Expected legacy parameter validation error');
        }
        assert.strictEqual(failure.code, 'EPARAM');
        assert.include(failure.message, 'badLegacy');
        assert.instanceOf(failure.cause, value instanceof Temporal.PlainDateTime ? RangeError : TypeError);
        assert.deepEqual((await run('SELECT 1')).rows, [[1]]);
        const result = await run('SELECT @dt,@sm', (request) => {
          request.addParameter('dt', TYPES.DateTime, Temporal.PlainDateTime.from('2024-01-01T12:00:00.1234567'));
          request.addParameter('sm', TYPES.SmallDateTime, Temporal.PlainDateTime.from('2024-01-01T12:00:29.998333334'));
        });
        assert.deepEqual(result.rows.map((row) => row.map(String)), [['2024-01-01T12:00:00.1233333', '2024-01-01T12:01:00']]);
      }
    });
  });
});
