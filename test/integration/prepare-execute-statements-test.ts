import { assert } from 'chai';
import { typeByName as TYPES } from '../../src/data-type';

import Connection from '../../src/connection';
import Request from '../../src/request';
import { RequestError } from '../../src/errors';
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

describe('Prepare Execute Statement', function() {
  it('should prepare execute', function(done) {
    const value = 8;

    const config = getConfig();

    const request = new Request('select @param', function(err) {
      assert.ifError(err);
      connection.close();
    });
    request.addParameter('param', TYPES.Int);

    const connection = new Connection(config);

    request.on('prepared', function() {
      assert.isDefined(request.handle);
      connection.execute(request, { param: value });
    });

    request.on('row', function(columns) {
      assert.strictEqual(columns.length, 1);
      assert.strictEqual(columns[0].value, value);
    });

    connection.connect(function(err) {
      assert.ifError(err);
      connection.prepare(request);
    });

    connection.on('end', function() {
      done();
    });

    if (process.env.TEDIOUS_DEBUG) {
      connection.on('debug', console.log);
    }
  });

  it('does not cause unexpected `returnValue` events to be emitted', function(done) {
    const config = getConfig();

    const connection = new Connection(config);
    if (process.env.TEDIOUS_DEBUG) {
      connection.on('debug', console.log);
    }
    connection.connect(function(err) {
      if (err) {
        return done(err);
      }

      const returnValues: { parameterName: string, value: unknown, metadata: import('../../src/metadata-parser').Metadata }[] = [];

      const request = new Request('select @param', function(err) {
        if (err) {
          return done(err);
        }

        assert.lengthOf(returnValues, 1);

        connection.close();
      });
      request.addParameter('param', TYPES.Int);

      request.on('prepared', function() {
        assert.isDefined(request.handle);

        assert.lengthOf(returnValues, 1);
        assert.strictEqual(returnValues[0].parameterName, 'handle');

        connection.execute(request, { param: 8 });
      });

      request.on('returnValue', (parameterName, value, metadata) => {
        returnValues.push({ parameterName, value, metadata });
      });

      connection.prepare(request);
    });

    connection.on('end', function() {
      done();
    });
  });

  it('returns output parameters of executions', function(done) {
    const config = getConfig();

    const connection = new Connection(config);
    if (process.env.TEDIOUS_DEBUG) {
      connection.on('debug', console.log);
    }

    const outputs: unknown[] = [];
    let executions = 0;

    const request = new Request('SET @out = @in * 2', function(err) {
      if (err) {
        return done(err);
      }

      if (++executions < 2) {
        connection.execute(request, { in: 21 });
      } else {
        assert.deepEqual(outputs, [20, 42]);
        connection.close();
      }
    });
    request.addParameter('in', TYPES.Int);
    request.addOutputParameter('out', TYPES.Int);

    request.on('returnValue', (parameterName, value) => {
      if (parameterName === 'out') {
        outputs.push(value);
      }
    });

    request.on('prepared', function() {
      connection.execute(request, { in: 10 });
    });

    connection.connect(function(err) {
      if (err) {
        return done(err);
      }

      connection.prepare(request);
    });

    connection.on('end', function() {
      done();
    });
  });

  it('executes exact decimal strings and nulls with `decimalAsString`', function(done) {
    const config = getConfig();

    const connection = new Connection({ ...config, options: { ...config.options, decimalAsString: true } });
    if (process.env.TEDIOUS_DEBUG) {
      connection.on('debug', console.log);
    }

    const values = ['12345678901234567.123456789', '-0.000000001', null];
    const rows: unknown[] = [];
    let executions = 0;

    const request = new Request('select @param', function(err) {
      if (err) {
        return done(err);
      }

      if (++executions < values.length) {
        connection.execute(request, { param: values[executions] });
      } else {
        assert.deepEqual(rows, values);
        connection.close();
      }
    });
    request.addParameter('param', TYPES.Decimal, undefined, { precision: 38, scale: 9 });

    request.on('row', function(columns) {
      rows.push(columns[0].value);
    });

    request.on('prepared', function() {
      connection.execute(request, { param: values[0] });
    });

    connection.connect(function(err) {
      if (err) {
        return done(err);
      }

      connection.prepare(request);
    });

    connection.on('end', function() {
      done();
    });
  });

  it('does not add `returnValue` listeners when preparing a request', function(done) {
    const config = getConfig();

    const connection = new Connection(config);
    if (process.env.TEDIOUS_DEBUG) {
      connection.on('debug', console.log);
    }

    let preparations = 0;

    const request = new Request('select 1', function(err) {
      if (err) {
        return done(err);
      }

      // `unprepare` completed.
      if (preparations < 3) {
        connection.prepare(request);
      } else {
        assert.strictEqual(request.listenerCount('returnValue'), 0);
        connection.close();
      }
    });

    request.on('prepared', function() {
      preparations += 1;
      connection.unprepare(request);
    });

    connection.connect(function(err) {
      if (err) {
        return done(err);
      }

      connection.prepare(request);
    });

    connection.on('end', function() {
      done();
    });
  });

  it('allows executing a prepared statement again after an execution was canceled', function(done) {
    const config = getConfig();

    const connection = new Connection(config);
    if (process.env.TEDIOUS_DEBUG) {
      connection.on('debug', console.log);
    }

    let executions = 0;
    const request = new Request('select @param', function(err, rowCount) {
      executions += 1;

      if (executions === 1) {
        assert.instanceOf(err, Error);
        assert.strictEqual((err as any).code, 'ECANCEL');

        connection.execute(request, { param: 2 });
      } else if (executions === 2) {
        assert.ifError(err);
        assert.strictEqual(rowCount, 1);

        connection.unprepare(request);
      } else {
        // `unprepare` completed.
        assert.ifError(err);
        connection.close();
      }
    });
    request.addParameter('param', TYPES.Int);

    request.on('prepared', function() {
      connection.execute(request, { param: 1 });
      request.cancel();
    });

    connection.connect(function(err) {
      if (err) {
        return done(err);
      }

      connection.prepare(request);
    });

    connection.on('end', function() {
      done();
    });
  });

  it('does not leak memory via EventEmitter listeners when reusing a request many times', function(done) {
    const config = getConfig();

    let eventEmitterLeak = false;

    const onWarning: NodeJS.WarningListener = (warning) => {
      if (warning.name === 'MaxListenersExceededWarning') {
        eventEmitterLeak = true;
      }
    };
    process.on('warning', onWarning);

    let count = 0;
    const request = new Request('select 1', function(err) {
      assert.ifError(err);

      if (count < 20) {
        count += 1;

        connection.execute(request);
      } else {
        connection.close();
      }
    });

    const connection = new Connection(config);
    if (process.env.TEDIOUS_DEBUG) {
      connection.on('debug', console.log);
    }
    request.on('prepared', function() {
      connection.execute(request);
    });

    connection.connect(function(err) {
      if (err) {
        return done(err);
      }

      connection.prepare(request);
    });

    connection.on('end', function() {
      process.removeListener('warning', onWarning);

      if (eventEmitterLeak) {
        assert.fail('EventEmitter memory leak detected');
      }

      done();
    });
  });

  it('should not persist error state between executions of prepared statement', function(done) {
    const config = getConfig();

    const connection = new Connection(config);
    if (process.env.TEDIOUS_DEBUG) {
      connection.on('debug', console.log);
    }

    // Prepare a statement that can cause a divide by zero error depending on the parameter
    const request = new Request('select 1 / @divisor as result', function() {});
    request.addParameter('divisor', TYPES.Int);

    let executionCount = 0;
    const results: (number | null)[] = [];
    const errors: (Error | undefined)[] = [];

    request.on('row', function(columns) {
      results.push(columns[0].value);
    });

    request.on('prepared', function() {
      assert.ok(request.handle);

      // First execution: should succeed with divisor = 1
      request.once('requestCompleted', function() {
        executionCount++;
        errors.push(request.error);

        // Second execution: should fail with divisor = 0 (divide by zero)
        request.once('requestCompleted', function() {
          executionCount++;
          errors.push(request.error);

          // Third execution: should succeed with divisor = 2
          // Before the fix, this would report the error from the second execution
          request.once('requestCompleted', function() {
            executionCount++;
            errors.push(request.error);

            // Unprepare the statement and wait for it to complete before closing
            request.once('requestCompleted', function() {
              connection.close();
            });
            connection.unprepare(request);
          });

          connection.execute(request, { divisor: 2 });
        });

        connection.execute(request, { divisor: 0 });
      });

      connection.execute(request, { divisor: 1 });
    });

    connection.connect(function(err) {
      if (err) {
        return done(err);
      }

      connection.prepare(request);
    });

    connection.on('end', function() {
      // Verify the behavior
      assert.strictEqual(executionCount, 3, 'Should have completed 3 executions');

      // First execution succeeded
      assert.isUndefined(errors[0], 'First execution should have no error');
      assert.strictEqual(results[0], 1, 'First execution should return 1');

      // Second execution failed with divide by zero
      assert.isDefined(errors[1], 'Second execution should have an error');
      assert.include(errors[1]!.message, 'Divide by zero', 'Error should be divide by zero');

      // Third execution succeeded - this is the key assertion for GH#1712
      assert.isUndefined(errors[2], 'Third execution should have no error (error state should be cleared)');
      assert.strictEqual(results[1], 0, 'Third execution should return 0 (1/2 truncated to int)');

      done();
    });
  });

  it('should not persist parameter validation errors between executions of prepared statement', function(done) {
    const config = getConfig();

    const connection = new Connection(config);
    if (process.env.TEDIOUS_DEBUG) {
      connection.on('debug', console.log);
    }

    const errors: (Error | null | undefined)[] = [];
    const results: (number | null)[] = [];

    const request = new Request('select 1 / @divisor as result', function(err) {
      errors.push(err ?? undefined);
    });
    request.addParameter('divisor', TYPES.Int);

    request.on('row', function(columns) {
      results.push(columns[0].value);
    });

    request.on('prepared', function() {
      assert.ok(request.handle);

      // First execution: fails client-side parameter validation,
      // `request.error` is set without the request ever being sent
      request.once('requestCompleted', function() {
        // Second execution: should succeed with a valid parameter value.
        // Before the fix, this would report the stale validation error.
        request.once('requestCompleted', function() {
          request.once('requestCompleted', function() {
            connection.close();
          });
          connection.unprepare(request);
        });

        connection.execute(request, { divisor: 1 });
      });

      connection.execute(request, { divisor: 'not a number' });
    });

    connection.connect(function(err) {
      if (err) {
        return done(err);
      }

      connection.prepare(request);
    });

    connection.on('end', function() {
      // First execution failed with a validation error
      assert.isDefined(errors[0], 'First execution should have a validation error');
      assert.include(errors[0]!.message, 'Invalid number', 'Error should be the validation error');

      // Second execution succeeded and the validation error was not re-reported
      assert.isUndefined(errors[1], 'Second execution should have no error (error state should be cleared)');
      assert.strictEqual(results[0], 1, 'Second execution should return 1');

      done();
    });
  });

  it('should not report a stale error when execution is rejected on a closed connection', function(done) {
    const config = getConfig();

    const connection = new Connection(config);
    if (process.env.TEDIOUS_DEBUG) {
      connection.on('debug', console.log);
    }

    const errors: (Error | null | undefined)[] = [];

    const request = new Request('select 1 / @divisor as result', function(err) {
      errors.push(err ?? undefined);
    });
    request.addParameter('divisor', TYPES.Int);

    request.on('prepared', function() {
      assert.ok(request.handle);

      // First execution: fails with a divide by zero error
      request.once('requestCompleted', function() {
        assert.isDefined(request.error, 'First execution should have set an error');

        connection.close();
      });

      connection.execute(request, { divisor: 0 });
    });

    connection.connect(function(err) {
      if (err) {
        return done(err);
      }

      connection.prepare(request);
    });

    connection.on('end', function() {
      // Second execution: rejected because the connection is closed.
      // The callback receives an `EINVALIDSTATE` error, and the stale
      // divide by zero error from the first execution should be cleared.
      request.once('requestCompleted', function() {
        assert.isDefined(errors[1], 'Rejected execution should have an error');
        assert.include(errors[1]!.message, 'Requests can only be made in the LoggedIn state', 'Error should be the invalid state error');
        assert.isUndefined(request.error, 'Stale error from the previous execution should be cleared');

        done();
      });

      connection.execute(request, { divisor: 1 });
    });
  });

  it('should test unprepare', function(done) {
    const config = getConfig();
    const request = new Request('select 3', function(err) {
      assert.ifError(err);
      connection.close();
    });

    const connection = new Connection(config);

    request.on('prepared', function() {
      assert.isDefined(request.handle);
      connection.unprepare(request);
    });

    connection.connect(function(err) {
      assert.ifError(err);
      connection.prepare(request);
    });

    connection.on('end', function() {
      done();
    });

    if (process.env.TEDIOUS_DEBUG) {
      connection.on('debug', console.log);
    }
  });

  it('should prepare execute with vector parameters', async function() {
    const config = getConfig();
    const connection = new Connection({ ...config, options: { ...config.options, vectorTypeSupport: 'v2' } });
    await new Promise<void>((resolve, reject) => connection.connect((err) => (err ? reject(err) : resolve())));

    try {
      await requireVectorSupport(this, connection);

      const values: unknown[] = [];
      await new Promise<void>((resolve, reject) => {
        let executions = 0;
        const request = new Request('select @param', (err) => {
          executions++;
          if (executions === 3) {
            try {
              assert.instanceOf(err, RequestError);
              assert.strictEqual((err as RequestError).code, 'EPARAM');
              assert.include(err!.message, 'but 3 were declared');
            } catch (error) {
              return reject(error);
            }
          } else if (err) {
            return reject(err);
          }

          if (executions === 4) {
            return resolve();
          }

          const next = executions === 1 ? null : executions === 2 ? new Float32Array([1, 2]) : new Float32Array([7, 8, 9]);
          connection.execute(request, { param: next });
        });

        request.addParameter('param', TYPES.Vector, new Float32Array([1, 2, 3]));
        request.on('row', (columns) => values.push(columns[0].value));
        request.on('error', reject);
        request.on('prepared', () => connection.execute(request, { param: new Float32Array([1, 2.5, -3]) }));
        connection.prepare(request);
      });

      assert.instanceOf(values[0], Float32Array);
      assert.deepEqual(values.map((value) => (value === null ? null : Array.from(value as Float32Array))), [[1, 2.5, -3], null, [7, 8, 9]]);
    } finally {
      await new Promise<void>((resolve) => {
        connection.on('end', () => resolve());
        connection.close();
      });
    }
  });

  it('reports a vector declaration error from prepare through the callback', async function() {
    const connection = new Connection(getConfig());
    await new Promise<void>((resolve, reject) => connection.connect((err) => (err ? reject(err) : resolve())));

    try {
      let request!: Request;
      const callbackError = new Promise<Error | null | undefined>((resolve) => {
        request = new Request('select @param', resolve);
      });
      request.addParameter('param', TYPES.Vector);

      assert.doesNotThrow(() => connection.prepare(request));
      const error = await callbackError;
      assert.instanceOf(error, RequestError);
      assert.strictEqual((error as RequestError).code, 'EPARAM');
      assert.include(error!.message, 'Validation failed for parameter \'param\'.');
      assert.include(error!.message, 'must be specified with the `length` option');
    } finally {
      await new Promise<void>((resolve) => {
        connection.on('end', () => resolve());
        connection.close();
      });
    }
  });
});
